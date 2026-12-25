/**
 * Diablo II v1.13c active-weapon selection and ammunition primitives (`D2Common.dll` / `D2Client.dll`).
 *
 * Everything here is data-driven from the canonical MPQ tables (`Weapons.txt` / `Armor.txt` / `Misc.txt` /
 * `ItemTypes.txt`); no item names or hand-written code lists are consulted.
 *
 * Ported routines (all verified against the v1.13c disassembly):
 * - `D2Common 0x6FD74430` (`#10744`) item-type equivalence test (`type` / `type2` vs `ItemTypes.txt` Equiv chain).
 * - `D2Common 0x6FD73EF0` usable test: `!(itemFlags & 0x100 BROKEN) && !(itemFlags & 0x4000)`.
 * - `D2Common 0x6FD72E20` (`#10048`): `Items.txt +0x132` = `stackable`.
 * - `D2Common 0x6FD74C30` (`#10711`): `ItemTypes.txt +0x10` = `Throwable` of the item's own `type` row.
 * - `D2Common 0x6FD74EB0` (`#10543`): `ItemTypes.txt +0x0C` = `Shoots` of the item's own `type` row.
 * - `D2Common 0x6FD72F50` (`#10321`): `Items.txt` `missiletype`.
 * - `D2Common 0x6FD7A170` (`#10104`) "has usable quantity".
 * - `D2Common 0x6FD70620` / `0x6FD6FC70`: inventory weapon-GUID (`pInventory+0x1C`) maintenance on arm insert/removal.
 * - `D2Common 0x6FD70320` / `0x6FD70700` / `0x6FD70830` / `0x6FD81B90` (`#10641`): composit / default / per-hand /
 *   skill-`weapsel` active weapon.
 * - `D2Client 0x6FB50A30` ammunition check shared by `SkillCltStFunc[1/2/11/13]`.
 */

import { RAW_ARMOR, RAW_ITEM_TYPES, RAW_MISC, RAW_WEAPONS } from '../data/canonical-drop-data.ts'
import { isItemInactive113c, itemTypeIsA } from './item-types.ts'

/** Minimal equipped-item view needed by the active-weapon routines (structurally satisfied by `ItemData`). */
export interface HandItem113c {
  readonly id: number
  readonly code?: string | undefined
  readonly broken?: boolean | undefined
  readonly rawFlags?: number | undefined
  readonly flags?: unknown
  /** Stack quantity decoded from the item bitstream (`ItemStatCost` stat 70 `quantity`). */
  readonly quantity?: number | undefined
  readonly stats?:
    | ReadonlyArray<{ readonly statId?: number | undefined; readonly id?: number | undefined; readonly value: number }>
    | undefined
}

/** Per-base facts read from `Weapons.txt` / `Armor.txt` / `Misc.txt`. */
export interface ItemBaseFacts113c {
  readonly code: string
  readonly table: 'weapons' | 'armor' | 'misc'
  readonly type: string
  readonly type2: string
  readonly stackable: boolean
  readonly maxstack: number
  readonly missiletype: number
  /** `Weapons.txt` `wclass` (`1hs`, `1ht`, `ht1`, `bow`, `xbw`, `stf`, `2hs`, `2ht`), empty outside `Weapons.txt`. */
  readonly wclass: string
  /** `component` column (5 = right-hand layer, 6 = left-hand layer, 7 = shield, ...). */
  readonly component: number
}

interface ItemTypeFacts113c {
  readonly shoots: string
  readonly throwable: boolean
}

let cachedBaseFacts: Map<string, ItemBaseFacts113c> | null = null
let cachedTypeFacts: Map<string, ItemTypeFacts113c> | null = null

function parseTsv(raw: string): { readonly header: readonly string[]; readonly rows: readonly string[][] } {
  const lines = raw.split(/\r?\n/)
  const header = (lines[0] ?? '').split('\t').map((h) => h.trim())
  const rows: string[][] = []
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]!
    if (line === '') continue
    rows.push(line.split('\t'))
  }
  return { header, rows }
}

function toInt(cellValue: string | undefined): number {
  const n = Number.parseInt((cellValue ?? '').trim(), 10)
  return Number.isFinite(n) ? n : 0
}

function getBaseFactsMap(): Map<string, ItemBaseFacts113c> {
  if (cachedBaseFacts) return cachedBaseFacts
  const map = new Map<string, ItemBaseFacts113c>()
  const sources: ReadonlyArray<readonly [ItemBaseFacts113c['table'], string]> = [
    ['weapons', RAW_WEAPONS],
    ['armor', RAW_ARMOR],
    ['misc', RAW_MISC],
  ]
  for (const [table, raw] of sources) {
    const { header, rows } = parseTsv(raw)
    const col = (name: string): number => header.indexOf(name)
    const iCode = col('code')
    const iType = col('type')
    const iType2 = col('type2')
    const iStackable = col('stackable')
    const iMaxstack = col('maxstack')
    const iMissile = col('missiletype')
    const iWclass = col('wclass')
    const iComponent = col('component')
    if (iCode < 0) continue
    for (const row of rows) {
      const code = (row[iCode] ?? '').trim().toLowerCase()
      if (!code || map.has(code)) continue
      map.set(code, {
        code,
        table,
        type: iType >= 0 ? (row[iType] ?? '').trim().toLowerCase() : '',
        type2: iType2 >= 0 ? (row[iType2] ?? '').trim().toLowerCase() : '',
        stackable: iStackable >= 0 && (row[iStackable] ?? '').trim() === '1',
        maxstack: iMaxstack >= 0 ? toInt(row[iMaxstack]) : 0,
        missiletype: iMissile >= 0 ? toInt(row[iMissile]) : 0,
        wclass: iWclass >= 0 ? (row[iWclass] ?? '').trim().toLowerCase() : '',
        component: iComponent >= 0 ? toInt(row[iComponent]) : 0,
      })
    }
  }
  cachedBaseFacts = map
  return map
}

function getTypeFactsMap(): Map<string, ItemTypeFacts113c> {
  if (cachedTypeFacts) return cachedTypeFacts
  const map = new Map<string, ItemTypeFacts113c>()
  const { header, rows } = parseTsv(RAW_ITEM_TYPES)
  const iCode = header.indexOf('Code')
  const iShoots = header.indexOf('Shoots')
  const iThrowable = header.indexOf('Throwable')
  for (const row of rows) {
    const code = (row[iCode] ?? '').trim().toLowerCase()
    if (!code || map.has(code)) continue
    map.set(code, {
      shoots: iShoots >= 0 ? (row[iShoots] ?? '').trim().toLowerCase() : '',
      throwable: iThrowable >= 0 && (row[iThrowable] ?? '').trim() === '1',
    })
  }
  cachedTypeFacts = map
  return map
}

/** Resolves the `Weapons.txt` / `Armor.txt` / `Misc.txt` row facts of an item code. */
export function resolveItemBaseFacts113c(code: string | null | undefined): ItemBaseFacts113c | undefined {
  const norm = (code ?? '').trim().toLowerCase()
  if (!norm) return undefined
  return getBaseFactsMap().get(norm)
}

/** `D2Common 0x6FD74430` (`#10744`): `Items.txt` `type` or `type2` equals / inherits `typeCode` (`ItemTypes.txt`). */
export function itemIsType0x6FD74430(item: HandItem113c | null | undefined, typeCode: string): boolean {
  const facts = resolveItemBaseFacts113c(item?.code)
  if (!facts) return false
  return itemTypeIsA(facts.type, typeCode) || (facts.type2 !== '' && itemTypeIsA(facts.type2, typeCode))
}

/** `D2Common 0x6FD74430(pItem, 0x2D)`: item type `weap`. */
export function isWeaponItem113c(item: HandItem113c | null | undefined): boolean {
  return itemIsType0x6FD74430(item, 'weap')
}

/** `D2Common 0x6FD730F0` (`#11088`) `== 0x26`: the item's own `type` column is exactly `tpot`. */
export function isThrowingPotionType0x6FD730F0(item: HandItem113c | null | undefined): boolean {
  return resolveItemBaseFacts113c(item?.code)?.type === 'tpot'
}

/** `D2Common 0x6FD73EF0`: item is neither broken (`0x100`) nor flagged `0x4000`. */
export function isItemUsable0x6FD73EF0(item: HandItem113c | null | undefined): boolean {
  if (!item) return false
  return !isItemInactive113c(item)
}

/** `D2Common 0x6FD72E20` (`#10048`): `Items.txt` `stackable`. */
export function isItemStackable0x6FD72E20(item: HandItem113c | null | undefined): boolean {
  return resolveItemBaseFacts113c(item?.code)?.stackable === true
}

/** `D2Common 0x6FD74C30` (`#10711`): `ItemTypes.txt` `Throwable` of the item's own `type` row (no Equiv walk). */
export function isItemTypeThrowable0x6FD74C30(item: HandItem113c | null | undefined): boolean {
  const facts = resolveItemBaseFacts113c(item?.code)
  if (!facts) return false
  return getTypeFactsMap().get(facts.type)?.throwable === true
}

/** `D2Common 0x6FD74EB0` (`#10543`): `ItemTypes.txt` `Shoots` of the item's own `type` row is set (bow / crossbow). */
export function doesItemTypeShoot0x6FD74EB0(item: HandItem113c | null | undefined): boolean {
  const facts = resolveItemBaseFacts113c(item?.code)
  if (!facts) return false
  return (getTypeFactsMap().get(facts.type)?.shoots ?? '') !== ''
}

/** `D2Common 0x6FD72F50` (`#10321`): `Items.txt` `missiletype` (0 when the row has none). */
export function resolveItemMissileTypeId0x6FD72F50(item: HandItem113c | null | undefined): number {
  return resolveItemBaseFacts113c(item?.code)?.missiletype ?? 0
}

/** Sum of an item's own stat-list entries for `statId` (an absent stat reads 0, as `STATLIST_GetUnitStat` does). */
export function readItemStat113c(item: HandItem113c | null | undefined, statId: number): number {
  if (!item?.stats) return 0
  let total = 0
  for (const st of item.stats) {
    if ((st.statId ?? st.id) === statId) total += st.value
  }
  return total
}

/**
 * Stat 70 (`quantity`) of an item: the stat-list entry when present, else the bitstream `quantity` field the
 * item decoder stores for stackable bases. An item carrying neither reads 0 (absent stat).
 */
export function readItemQuantityStat113c(item: HandItem113c | null | undefined): number {
  if (!item) return 0
  if (item.stats) {
    for (const st of item.stats) {
      if ((st.statId ?? st.id) === 70) return st.value
    }
  }
  return typeof item.quantity === 'number' ? item.quantity : 0
}

/**
 * `D2Common 0x6FD7A170` (`#10104`):
 * - `NULL` -> 0;
 * - stat 70 (`quantity`) > 0 -> 1;
 * - else stat 125 (`item_throwable`) != 0 -> 1 (0x6FD7A1B2..0x6FD7A1E6);
 * - else `0x6FD760F0` (`Items.txt maxstack` + stat 254 `item_extra_stack`, capped 511) `<= 0` -> 1
 *   (the base is not a stack at all);
 * - else 0 (an empty stack).
 */
export function hasItemQuantity0x6FD7A170(item: HandItem113c | null | undefined): boolean {
  if (!item) return false
  if (readItemQuantityStat113c(item) > 0) return true
  if (readItemStat113c(item, 125) !== 0) return true
  const maxStack = Math.min(
    0x1ff,
    (resolveItemBaseFacts113c(item.code)?.maxstack ?? 0) + readItemStat113c(item, 254),
  )
  return maxStack <= 0
}

/** The two arm body locations of one inventory plus its weapon GUID (`pInventory+0x1C`, `-1` when unset). */
export interface ArmInventory113c<T extends HandItem113c = HandItem113c> {
  /** Body location 4 (right arm). */
  readonly rightArm: T | undefined
  /** Body location 5 (left arm). */
  readonly leftArm: T | undefined
  readonly weaponGuid: number
}

/**
 * `D2Common 0x6FD70620`: weapon-GUID update when `item` is inserted into arm `bodyLoc` (4 / 5).
 * Returns the new GUID. `other` arms are read through `inv` (the composit weapon lookup `0x6FD70320`).
 */
export function updateWeaponGuidOnInsert0x6FD70620(
  inv: ArmInventory113c,
  item: HandItem113c,
  bodyLoc: number,
): number {
  let guid = inv.weaponGuid
  if (!isWeaponItem113c(item)) return guid
  if (bodyLoc !== 4 && bodyLoc !== 5) return guid
  if (!isItemUsable0x6FD73EF0(item)) {
    return guid === item.id ? -1 : guid
  }
  const comp = resolveCompositWeapon0x6FD70320(inv)
  if (!comp || !isWeaponItem113c(comp) || itemIsType0x6FD74430(comp, 'tpot')) {
    return item.id
  }
  if (guid === item.id) guid = -1
  return guid
}

/**
 * `D2Common 0x6FD6FC70`: weapon-GUID update when `item` leaves arm `bodyLoc` (4 / 5); `otherArm` is the item
 * still held in the opposite arm.
 */
export function updateWeaponGuidOnRemoval0x6FD6FC70(
  weaponGuid: number,
  item: HandItem113c,
  bodyLoc: number,
  otherArm: HandItem113c | undefined,
): number {
  let guid = weaponGuid
  if (!isWeaponItem113c(item)) return guid
  if (guid === item.id) guid = -1
  if (bodyLoc !== 4 && bodyLoc !== 5) return guid
  if (!otherArm) return guid
  if (!isItemUsable0x6FD73EF0(otherArm)) return guid
  return otherArm.id
}

/**
 * Weapon GUID an inventory ends up with when its arm items are inserted in body-location order (4 then 5) —
 * the order `0x6FD70620` sees for a freshly streamed inventory. Used for arm snapshots that carry no insert
 * history of their own.
 */
export function deriveWeaponGuidInBodyLocOrder113c(
  rightArm: HandItem113c | undefined,
  leftArm: HandItem113c | undefined,
): number {
  let guid = -1
  if (rightArm) {
    guid = updateWeaponGuidOnInsert0x6FD70620({ rightArm, leftArm: undefined, weaponGuid: guid }, rightArm, 4)
  }
  if (leftArm) {
    guid = updateWeaponGuidOnInsert0x6FD70620({ rightArm, leftArm, weaponGuid: guid }, leftArm, 5)
  }
  return guid
}

/**
 * `D2Common 0x6FD70320`: the arm item (left arm tested first, then right arm) that is a weapon and whose unit id
 * equals the inventory weapon GUID; `undefined` when the GUID is unset (`-1`).
 */
export function resolveCompositWeapon0x6FD70320<T extends HandItem113c>(inv: ArmInventory113c<T>): T | undefined {
  if (inv.weaponGuid === -1) return undefined
  if (inv.leftArm && isWeaponItem113c(inv.leftArm) && inv.leftArm.id === inv.weaponGuid) return inv.leftArm
  if (inv.rightArm && isWeaponItem113c(inv.rightArm) && inv.rightArm.id === inv.weaponGuid) return inv.rightArm
  return undefined
}

/**
 * `D2Common 0x6FD70700` item out-param: the right-arm item when usable and a weapon, else the left-arm item when
 * usable and a weapon, else none.
 */
export function resolveDefaultActiveWeapon0x6FD70700<T extends HandItem113c>(inv: ArmInventory113c<T>): T | undefined {
  if (inv.rightArm && isItemUsable0x6FD73EF0(inv.rightArm) && isWeaponItem113c(inv.rightArm)) return inv.rightArm
  if (inv.leftArm && isItemUsable0x6FD73EF0(inv.leftArm) && isWeaponItem113c(inv.leftArm)) return inv.leftArm
  return undefined
}

/** `D2Common 0x6FD72430` weapon-class ids `2` (`1hs`), `3` (`1ht`) and `0x0C` (`ht1`) (table at `0x6FDEF028`). */
function isOneHandedWeaponClass113c(item: HandItem113c): boolean {
  const wclass = resolveItemBaseFacts113c(item.code)?.wclass ?? ''
  return wclass === '1hs' || wclass === '1ht' || wclass === 'ht1'
}

/**
 * `D2Common 0x6FD70830(pInventory, hand)` with `hand` 5 / 6, walking the body grid in slot order:
 * - one-handed weapon classes (`1hs` / `1ht` / `ht1`): hand 5 returns the composit weapon (`0x6FD70320`),
 *   hand 6 the one that is NOT the composit weapon;
 * - every other item: returned when its `component` column equals `hand`.
 * Only the two arm slots can match (no `Armor.txt` row has `component` 5 or 6).
 */
export function resolveWeaponByHand0x6FD70830<T extends HandItem113c>(
  inv: ArmInventory113c<T>,
  hand: 5 | 6,
): T | undefined {
  const comp = resolveCompositWeapon0x6FD70320(inv)
  for (const item of [inv.rightArm, inv.leftArm]) {
    if (!item) continue
    if (isOneHandedWeaponClass113c(item)) {
      if (hand === 6) {
        if (item !== comp) return item
      } else if (item === comp) {
        return item
      }
    } else if ((resolveItemBaseFacts113c(item.code)?.component ?? -1) === hand) {
      return item
    }
  }
  return undefined
}

/**
 * `Skills.txt` `weapsel` (`+0x168`) of every v1.13c row with a non-zero value; all other rows are 0.
 */
export const SKILL_WEAPSEL_113C: Readonly<Record<number, number>> = Object.freeze({
  1: 4, 4: 1, 5: 1, 97: 4, 133: 3, 140: 3, 147: 3, 151: 2, 255: 4, 259: 3, 260: 3, 269: 3, 270: 4, 274: 3, 275: 4,
})

export interface ActiveWeaponQuery113c {
  /** `D2Common 0x6FD80530`: Barbarian (4) / Assassin (6) players (and monster classes 417 / 418). */
  readonly canDualWield: boolean
  /** Skill id of the unit's used skill (`pSkills+0x10`), `undefined` when the unit has none. */
  readonly usedSkillId: number | undefined
  /** Second argument of `#10641` (only consulted by `weapsel` 3). */
  readonly checkSkill: boolean
  /** Integer animation frame (`[unit+0x38] >> 8`). */
  readonly seqFrame: number
  /** Used-skill flag `0x2000` (`0x6FD9DE40`), consulted by `weapsel` 2. */
  readonly skillFlag2000?: boolean | undefined
}

/**
 * `D2Common 0x6FD81B90` (`#10641`): the weapon a unit attacks with.
 * Units that cannot dual wield, or have no used skill, get the default weapon (`0x6FD70700`). Otherwise the used
 * skill's `weapsel` picks a hand (`0x6FD70830`): 0 -> hand 5 if a weapon else hand 6; 1 -> hand 6; 2 -> hand 5
 * unless both hands hold weapons and skill flag `0x2000` is set; 3 -> hand 6 once `seqFrame != 0` and
 * (`!checkSkill` or `seqFrame > 5`), else hand 5 (unit flag `0x04000000` is only ever set by the game server,
 * so the client always takes the `seqFrame > 5` test); 4 -> no weapon at all. A hand result that is not a usable
 * weapon falls back to the default weapon (none for `weapsel` 4).
 */
export function resolveActiveWeapon0x6FD81B90<T extends HandItem113c>(
  inv: ArmInventory113c<T>,
  query: ActiveWeaponQuery113c,
): T | undefined {
  let fallback = resolveDefaultActiveWeapon0x6FD70700(inv)
  if (!query.canDualWield || query.usedSkillId === undefined) return fallback
  const weapsel = SKILL_WEAPSEL_113C[query.usedSkillId] ?? 0
  let pick: T | undefined
  switch (weapsel) {
    case 1:
      pick = resolveWeaponByHand0x6FD70830(inv, 6)
      break
    case 2: {
      pick = resolveWeaponByHand0x6FD70830(inv, 5)
      const left = resolveWeaponByHand0x6FD70830(inv, 6)
      if (!pick || !isWeaponItem113c(pick)) {
        pick = left
      } else if (left && isWeaponItem113c(left) && query.skillFlag2000 === true) {
        pick = left
      }
      break
    }
    case 3: {
      const frame = Math.trunc(query.seqFrame)
      const pastFrame5 = frame > 5
      pick =
        frame !== 0 && (!query.checkSkill || pastFrame5)
          ? resolveWeaponByHand0x6FD70830(inv, 6)
          : resolveWeaponByHand0x6FD70830(inv, 5)
      break
    }
    case 4:
      fallback = undefined
      pick = undefined
      break
    default:
      pick = resolveWeaponByHand0x6FD70830(inv, 5)
      if (!pick || !isWeaponItem113c(pick)) pick = resolveWeaponByHand0x6FD70830(inv, 6)
      break
  }
  if (pick && isWeaponItem113c(pick) && isItemUsable0x6FD73EF0(pick)) return pick
  return fallback
}

/**
 * `D2Client 0x6FB50A30` for a player unit (callers handle the non-player `return 1` at 0x6FB50A3E):
 * - no active weapon (`#10641(unit, 0) == NULL`) -> 1;
 * - a shooting weapon (`#10543`) with used skill id 0 and item stat 157 (`item_magicarrow`) != 0 -> 1;
 * - then body locations 4 and 5 in that order: for a non-shooting weapon only the active weapon itself is
 *   inspected; the first inspected item that is stackable (`#10048`), type-throwable (`#10711`) or carries stat
 *   125 (`item_throwable`) decides with `#10104`; nothing found -> 0.
 */
export function checkAmmo0x6FB50A30<T extends HandItem113c>(
  inv: ArmInventory113c<T>,
  activeWeapon: T | undefined,
  usedSkillId: number | undefined,
): boolean {
  if (!activeWeapon) return true
  let onlyActiveWeapon = true
  if (doesItemTypeShoot0x6FD74EB0(activeWeapon)) {
    onlyActiveWeapon = false
    if (usedSkillId === 0 && readItemStat113c(activeWeapon, 157) !== 0) return true
  }
  for (const item of [inv.rightArm, inv.leftArm]) {
    if (!item) continue
    if (onlyActiveWeapon && item !== activeWeapon) continue
    if (
      isItemStackable0x6FD72E20(item) ||
      isItemTypeThrowable0x6FD74C30(item) ||
      readItemStat113c(item, 125) !== 0
    ) {
      return hasItemQuantity0x6FD7A170(item)
    }
  }
  return false
}

/** Who is starting the skill, for the `SkillCltStFunc[1/2/11/13]` weapon gates of a player unit. */
export interface WeaponStartQuery113c {
  readonly canDualWield: boolean
  /** The skill being started (already installed as the unit's used skill when `SkillCltStFunc` runs). */
  readonly skillId: number
}

function activeWeaponAtStart<T extends HandItem113c>(inv: ArmInventory113c<T>, q: WeaponStartQuery113c): T | undefined {
  return resolveActiveWeapon0x6FD81B90(inv, {
    canDualWield: q.canDualWield,
    usedSkillId: q.skillId,
    checkSkill: false,
    seqFrame: 0,
  })
}

/** `D2Client 0x6FAC4F30` (`SkillCltStFunc[11]`) / `0x6FAC5500` ammunition part (`[13]`): `0x6FB50A30(unit) != 0`. */
export function passesAmmoStart0x6FB50A30(inv: ArmInventory113c, q: WeaponStartQuery113c): boolean {
  return checkAmmo0x6FB50A30(inv, activeWeaponAtStart(inv, q), q.skillId)
}

/**
 * `D2Client 0x6FB50EA0` (`SkillCltStFunc[1]`, `#0 Attack`) for a player unit:
 * - `D2Common #10889` (`0x6FD94350`: the unit's weapon class is `bow` (1) or `xbw` (7)) -> `0x6FB50A30 != 0`;
 * - else an active weapon (`#10641(unit, 0)`) of item type `tpot` (`0x26`, `#10744`) -> 0; anything else -> 1.
 */
export function passesAttackStart0x6FB50EA0(inv: ArmInventory113c, q: WeaponStartQuery113c): boolean {
  const activeWeapon = activeWeaponAtStart(inv, q)
  const wclass = resolveItemBaseFacts113c(activeWeapon?.code)?.wclass
  if (wclass === 'bow' || wclass === 'xbw') return checkAmmo0x6FB50A30(inv, activeWeapon, q.skillId)
  if (activeWeapon && itemIsType0x6FD74430(activeWeapon, 'tpot')) return false
  return true
}

/**
 * `D2Client 0x6FB50E70` (`SkillCltStFunc[2]`, `#2 Throw` / `#4 Left Hand Throw`): `0x6FB50A30` must pass and
 * `D2Common #10641(unit, 0)` must be non-`NULL` (0x6FB50E82..0x6FB50E8E).
 */
export function passesThrowStart0x6FB50E70(inv: ArmInventory113c, q: WeaponStartQuery113c): boolean {
  const activeWeapon = activeWeaponAtStart(inv, q)
  if (!checkAmmo0x6FB50A30(inv, activeWeapon, q.skillId)) return false
  return activeWeapon !== undefined
}

/**
 * Weapon / ammunition start gate of a player unit for the `SkillCltStFunc` slots that have one
 * (1 `0x6FB50EA0`, 2 `0x6FB50E70`, 11 `0x6FAC4F30`, 13 `0x6FAC5500`); every other slot has no such gate.
 */
export function passesWeaponCltSt113c(cltStFunc: number, inv: ArmInventory113c, q: WeaponStartQuery113c): boolean {
  if (cltStFunc === 1) return passesAttackStart0x6FB50EA0(inv, q)
  if (cltStFunc === 2) return passesThrowStart0x6FB50E70(inv, q)
  if (cltStFunc === 11 || cltStFunc === 13) return passesAmmoStart0x6FB50A30(inv, q)
  return true
}
