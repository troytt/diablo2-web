/**
 * Weapon/hand selection, stat-list view composition, weapon mastery, block, and attack-rating calculations.
 */

import { resolveCharacterClass } from '../../../common/units/classes.ts'
import type { CharacterClassCode } from '../../../common/units/classes.ts'
import { computeDiminishingReturns } from '../../../common/data/calc-ast.ts'
import { mulDiv113c } from '../../../common/data/mul-div-113c.ts'
import { getItemTypeCodeById113c } from '../../../common/items/item-types.ts'
import {
  ITEM_PER_LEVEL_SHIFT,
  MAX_DAMAGE_STATS,
  S,
  UNIT_PER_LEVEL_OPS,
  WEAPON_DAMAGE_STATS,
  WEAPON_LOCAL_OP_STATS,
  assertInt,
  calculatePercentage,
  computeStatPercentage,
  idiv,
} from './combat-stats-types.ts'
import type {
  CombatArmItem,
  CombatBlockInput,
  CombatColor,
  CombatInput,
  CombatSkillInput,
  CombatWeaponRow,
  LayeredStatEntry113c,
  Side,
  StatReader,
} from './combat-stats-types.ts'

/** UNITS_CanDualWield (Units.cpp:3541): barbarian and assassin only. */
export function canDualWield(cls: CharacterClassCode | number): boolean {
  return cls === 'bar' || cls === 'ass' || cls === 4 || cls === 6
}

export function arm(input: CombatInput, side: Side): CombatArmItem | null {
  return side === 'right' ? input.rightArm : input.leftArm
}

export function isWeaponItem(item: CombatArmItem | null): item is CombatArmItem & { readonly weapon: CombatWeaponRow } {
  return item !== null && item.weapon !== null
}

/** ITEMS_Is1Or2Handed (Items.cpp:3670-3690): Items.txt `1or2handed`, barbarians only. */
function is1Or2Handed(cls: CharacterClassCode | number, item: CombatArmItem): boolean {
  return (cls === 'bar' || cls === 4) && item.weapon !== null && item.weapon.oneOrTwoHanded
}

function isClawItem(item: CombatArmItem): boolean {
  if (item.weapon === null) return false
  const wc = item.weapon.weaponClass
  if (wc === 'ht1' || wc === 'ht2' || wc === 'h2h' || wc === 'h2h2') return true
  return typeof item.isType === 'function' && (item.isType('h2h') || item.isType('h2h2'))
}

function isAssassinDualClaw(cls: CharacterClassCode | number, left: CombatArmItem, right: CombatArmItem): boolean {
  return (cls === 'ass' || cls === 6) && isClawItem(left) && isClawItem(right)
}

/** ITEMS_CheckWeaponIfTwoHanded (Items.cpp:1573-1581): Items.txt `2handed`. */
function isTwoHanded(item: CombatArmItem): boolean {
  return item.weapon !== null && item.weapon.twoHanded
}

/** INVENTORY_GetWieldType (D2Inventory.cpp:2390-2466): -1, 1 (barbarian 1-or-2-handed pair or assassin dual-claw) or 2. */
export function wieldType(input: CombatInput): -1 | 1 | 2 {
  const right = input.rightArm
  const left = input.leftArm
  if (!left) {
    if (!right) return -1
    return isTwoHanded(right) || is1Or2Handed(input.charClass, right) ? 2 : -1
  }
  if (!right) return isTwoHanded(left) || is1Or2Handed(input.charClass, left) ? 2 : -1
  if (is1Or2Handed(input.charClass, left) || is1Or2Handed(input.charClass, right)) return 1
  if (isAssassinDualClaw(input.charClass, left, right)) return 1
  if (isTwoHanded(left)) return 2
  return isTwoHanded(right) ? 2 : -1
}

/** INVENTORY_GetLeftHandWeapon (D2Inventory.cpp:1388-1411): the primary weapon if it is a weapon. */
export function primaryWeaponSide(input: CombatInput): Side | null {
  const anyWeapon = isWeaponItem(input.rightArm) || isWeaponItem(input.leftArm)
  if (input.primaryArm === null) {
    if (anyWeapon) throw new Error('combat-stats: primaryArm is required when an arm holds a weapon')
    return null
  }
  if (!isWeaponItem(arm(input, input.primaryArm))) {
    throw new Error(`combat-stats: primaryArm '${input.primaryArm}' does not hold a weapon`)
  }
  return input.primaryArm
}

/** INVENTORY_GetSecondaryWeapon (D2Inventory.cpp:1413-1446): the other arm's weapon. */
export function secondaryWeaponSide(input: CombatInput, primary: Side | null): Side | null {
  if (primary === null) return null
  const other: Side = primary === 'right' ? 'left' : 'right'
  return isWeaponItem(arm(input, other)) ? other : null
}

/** One-handed weapon classes mapped through the primary weapon (D2Inventory.cpp:1466). */
const ONE_HAND_CLASSES: ReadonlySet<string> = new Set(['1hs', '1ht', 'ht1', 'ht2', 'h2h', 'h2h2'])

/** INVENTORY_GetCompositItem for COMPOSIT_RIGHTHAND (5) / COMPOSIT_LEFTHAND (6), D2Inventory.cpp:1448-1491. */
function compositItem(input: CombatInput, component: 5 | 6, primary: Side | null): Side | null {
  // Body locs are scanned in order (i < 11): 4 (right arm) before 5 (left arm).
  for (const side of ['right', 'left'] as const) {
    const item = arm(input, side)
    if (!item) continue
    if (item.weapon !== null && ONE_HAND_CLASSES.has(item.weapon.weaponClass)) {
      if (component === 6) {
        if (side !== primary) return side
      } else if (side === primary) {
        return side
      }
    } else if (item.component === component) {
      return side
    }
  }
  return null
}

/** INVENTORY_GetEquippedWeapon (D2Inventory.cpp:1923-1970). */
export function equippedWeaponSide(input: CombatInput): Side | null {
  for (const side of ['right', 'left'] as const) {
    const item = arm(input, side)
    if (item && item.canBeEquipped && item.weapon !== null) return side
  }
  return null
}

/**
 * D2Game `sub_6FC7C7B0` (Player.cpp:824-904): the weapon a skill uses. Runtime-only inputs are taken
 * at rest: skill flag 0x2000 (weapsel 2) clear, sequence frame 0 (weapsel 3 → right-hand composit).
 */
export function selectSkillWeapon(input: CombatInput, skill: CombatSkillInput): Side | null {
  const equipped = equippedWeaponSide(input)
  if (!canDualWield(input.charClass)) return equipped
  const primary = primaryWeaponSide(input)
  let candidate: Side | null
  switch (skill.weapSel) {
    case 2: {
      candidate = compositItem(input, 5, primary)
      const other = compositItem(input, 6, primary)
      if (candidate === null || !isWeaponItem(arm(input, candidate))) candidate = other
      break
    }
    case 3:
      candidate = compositItem(input, 5, primary)
      break
    case 4:
      return null
    case 1:
      candidate = compositItem(input, 6, primary)
      break
    default:
      candidate = compositItem(input, 5, primary)
      if (candidate === null || !isWeaponItem(arm(input, candidate))) candidate = compositItem(input, 6, primary)
      break
  }
  if (candidate !== null) {
    const item = arm(input, candidate)
    if (isWeaponItem(item) && item.canBeEquipped) {
      if (skill.itypeA1IsThrown && skill.weapSel !== 1 && !item.weapon.throwable) {
        const other: Side = candidate === 'right' ? 'left' : 'right'
        const otherItem = arm(input, other)
        if (isWeaponItem(otherItem) && otherItem.canBeEquipped && otherItem.weapon.throwable) {
          return other
        }
      }
      return candidate
    }
  }
  return equipped
}

/**
 * `SkillDesc.txt` `descatt == 2` (`D2Client.dll 0x6FAE0DB0` -> `0x6FADD500`): all 16 skills that
 * display stacked dual-hand Attack Rating whenever `CanDualWield` (`D2Common.#10747`) is true.
 */
const DUAL_WIELD_AR_SKILL_IDS_113C: ReadonlySet<number> = new Set([
  0, 106, 107, 133, 140, 143, 147, 152, 232, 233, 238, 248, 259, 260, 269, 274,
])

/**
 * `Skills.txt` `finishing == 1` (`D2Client.dll 0x6FADC58F..0x6FADC5B5`): skills that consume
 * Assassin charge-up `progressive_tohit` (stat `325 / 0x145`) into `%AR` and blue AR color.
 */
const FINISHING_SKILL_IDS_113C: ReadonlySet<number> = new Set([0, 255, 260, 270, 275])

/** `D2Client.dll 0x6FADD542` / `0x6FADD570` / `0x6FADC31A` / `0x6FADC54E`: `ITEMSIsA(item, 0x26)` (`tpot`). */
function isThrowingPotionItem(item: CombatArmItem | null): boolean {
  return Boolean(item && item.isType('tpot'))
}

function resolveDualWieldPair113c(
  input: CombatInput,
  skill: CombatSkillInput,
): readonly [Side, Side] | null {
  if (!canDualWield(input.charClass)) return null
  const r = input.rightArm
  const l = input.leftArm
  // D2Client.dll 0x6FADD535..0x6FADD580 (`EvalDualWieldPair`): rejects broken/disabled items
  // (`D2Common.#11006`) AND throwing potions (`ITEMSIsA(item, 0x26)` via `D2Common.#10744`).
  if (
    !isWeaponItem(r) ||
    !r.canBeEquipped ||
    isThrowingPotionItem(r) ||
    !isWeaponItem(l) ||
    !l.canBeEquipped ||
    isThrowingPotionItem(l)
  ) {
    return null
  }
  const id = skill.id
  if (id === 140) {
    if (!r.weapon.throwable || !l.weapon.throwable) return null
  }
  if (
    input.charClass === 'ass' ||
    (input.charClass as unknown) === 6 ||
    id === 259 ||
    id === 260 ||
    id === 269 ||
    id === 274
  ) {
    if (!isClawItem(r) || !isClawItem(l)) return null
  }
  const primary = primaryWeaponSide(input) ?? 'right'
  const secondary: Side = primary === 'right' ? 'left' : 'right'
  return [primary, secondary]
}

/**
 * Ground Truth (`D2Client.dll 0x6FAE0B40` & `0x6FADD500`, `descdam = 1, 13, 19, 20`):
 * Returns `[primarySide, secondarySide]` when the player is dual-wielding two valid non-potion weapons
 * for a skill that evaluates and displays both weapons' damage separately.
 */
export function resolveDualWieldArms(input: CombatInput, skill: CombatSkillInput): readonly [Side, Side] | null {
  const id = skill.id
  const isDualDmgSkill =
    id === 0 ||
    id === 133 ||
    id === 140 ||
    id === 147 ||
    id === 151 ||
    id === 233 ||
    id === 259 ||
    id === 260 ||
    id === 269 ||
    id === 274
  if (!isDualDmgSkill) return null
  return resolveDualWieldPair113c(input, skill)
}

/**
 * Ground Truth (`D2Client.dll 0x6FAE0DB0` -> `0x6FADD500`, `descatt = 2`):
 * Returns `[primarySide, secondarySide]` for all 16 `SkillDesc.txt descatt=2` skills whenever
 * `CanDualWield` holds with two valid non-potion weapons.
 */
export function resolveDualWieldArArms(input: CombatInput, skill: CombatSkillInput): readonly [Side, Side] | null {
  if (!DUAL_WIELD_AR_SKILL_IDS_113C.has(skill.id)) return null
  return resolveDualWieldPair113c(input, skill)
}

/**
 * D2Game `sub_6FC7C900` (Player.cpp:906-967): which arm weapons stay merged (damagerelated stats
 * count) for the attack. `a2` = 1 for kicks (SkillAss.cpp:1240), 0 otherwise. For a weapon-less
 * dual-wield selection the secondary keeps its previous state; the sheet takes it as un-merged.
 */
export function mergedArms(input: CombatInput, skill: CombatSkillInput, selected: Side | null): Record<Side, boolean> {
  const merged: Record<Side, boolean> = { right: true, left: true }
  const primary = primaryWeaponSide(input)
  const secondary = secondaryWeaponSide(input, primary)
  if (skill.kick) {
    if (primary !== null) merged[primary] = false
    if (secondary !== null) merged[secondary] = false
  }
  if (canDualWield(input.charClass)) {
    if (selected !== null) {
      merged[selected] = true
      if (selected === primary) {
        if (secondary !== null) merged[secondary] = false
      } else if (primary !== null) {
        merged[primary] = false
      }
    } else if (primary !== null) {
      merged[primary] = true
      if (secondary !== null) merged[secondary] = false
    }
  }
  return merged
}

// ─── Stat views ───────────────────────────────────────────────────────────────────────────────────

/** Weapons.txt base value of a damage stat (Low Quality 3/4 + ethereal 3/2). */
function weaponBaseDamage(item: CombatArmItem & { readonly weapon: CombatWeaponRow }, stat: number): number {
  const row = item.weapon
  let base: number
  switch (stat) {
    case S.MINDAMAGE: base = row.minDam; break
    case S.MAXDAMAGE: base = row.maxDam; break
    case S.SECONDARY_MINDAMAGE: base = row.twoHandMinDam; break
    case S.SECONDARY_MAXDAMAGE: base = row.twoHandMaxDam; break
    // Throw damage is only set on throwable items (ITEMS_CheckIfThrowable, ItemMods.cpp:927/948).
    case S.ITEM_THROW_MINDAMAGE: base = row.throwable ? row.minMisDam : 0; break
    case S.ITEM_THROW_MAXDAMAGE: base = row.throwable ? row.maxMisDam : 0; break
    default: throw new Error(`combat-stats: stat ${stat} has no Weapons.txt base`)
  }
  if (item.lowQuality && base > 0) {
    const lowFloor = MAX_DAMAGE_STATS.has(stat) ? 2 : 1
    base = Math.max(lowFloor, idiv(3 * base, 4))
  }
  return item.ethereal ? idiv(3 * base, 2) : base
}

export function readMinEdPct(get: StatReader, has?: ((statId: number) => boolean) | undefined): number {
  const has18 = has ? has(S.ITEM_MINDAMAGE_PERCENT) : get(S.ITEM_MINDAMAGE_PERCENT) !== 0
  return has18 ? get(S.ITEM_MINDAMAGE_PERCENT) : get(S.ITEM_MAXDAMAGE_PERCENT)
}

/**
 * Value of a damage stat inside a weapon's own stat list (sub_6FDB5830 on the item list): base +
 * local flats, then the ops in ItemStatCost row order — 17/18 op 13 (% of the base), 218 op 4
 * (`(clvl·v) >> 3`, max only), 219 op 5 (`base · ((clvl·v) >> 3) / 100.0`, max only).
 */
export function weaponLocalDamage(item: CombatArmItem & { readonly weapon: CombatWeaponRow }, stat: number, clvl: number): number {
  const base = weaponBaseDamage(item, stat)
  const local = item.localRaw
  let localFlat = local(stat)
  if (localFlat === 0) {
    if (
      (stat === S.SECONDARY_MINDAMAGE && (item.weapon.twoHandMinDam !== 0 || item.weapon.minDam === 0)) ||
      (stat === S.ITEM_THROW_MINDAMAGE && item.weapon.throwable)
    ) {
      localFlat = local(S.MINDAMAGE)
    } else if (
      (stat === S.SECONDARY_MAXDAMAGE && (item.weapon.twoHandMaxDam !== 0 || item.weapon.maxDam === 0)) ||
      (stat === S.ITEM_THROW_MAXDAMAGE && item.weapon.throwable)
    ) {
      localFlat = local(S.MAXDAMAGE)
    }
  }
  let value = base + localFlat
  const isMax = MAX_DAMAGE_STATS.has(stat)
  // op 13 (D2StatList.cpp:414-428): previous-op value = the item's base stat.
  // Server wire items encode `dmg%` as statId 17 (`ITEM_MAXDAMAGE_PERCENT`), so fall back to 17 when 18 is 0.
  const edPct = isMax
    ? local(S.ITEM_MAXDAMAGE_PERCENT)
    : readMinEdPct(local, item.localHas)
  if (base !== 0) value += computeStatPercentage(base, edPct)
  if (isMax && clvl > 0) {
    // op 4 (D2StatList.cpp:286-307).
    const perLevel = local(S.ITEM_MAXDAMAGE_PERLEVEL)
    if (perLevel !== 0) value += Math.imul(clvl, perLevel) >> ITEM_PER_LEVEL_SHIFT
    // op 5 (D2StatList.cpp:309-331): integer mulDiv113c.
    const pctPerLevel = local(S.ITEM_MAXDAMAGE_PERCENT_PERLEVEL)
    if (pctPerLevel !== 0) {
      const t = Math.imul(clvl, pctPerLevel) >> ITEM_PER_LEVEL_SHIFT
      value += mulDiv113c(t, base, 100)
    }
  }
  return value
}

/** Item-level op 4 of 218 on a NON-weapon list (adds to its 22/24/160; D2StatList.cpp:286-307). */
function listStat(get: StatReader, stat: number, clvl: number, isFullStats = false): number {
  let value = get(stat)
  if (value === 0) {
    if (stat === S.SECONDARY_MINDAMAGE || stat === S.ITEM_THROW_MINDAMAGE) {
      value = get(S.MINDAMAGE)
    } else if (stat === S.SECONDARY_MAXDAMAGE || stat === S.ITEM_THROW_MAXDAMAGE) {
      value = get(S.MAXDAMAGE)
    }
  }
  if (!isFullStats && MAX_DAMAGE_STATS.has(stat) && clvl > 0) {
    const perLevel = get(S.ITEM_MAXDAMAGE_PERLEVEL)
    if (perLevel !== 0) value += Math.imul(clvl, perLevel) >> ITEM_PER_LEVEL_SHIFT
  }
  return value
}

const UNIT_PER_LEVEL_OPS_BY_TARGET: ReadonlyMap<
  number,
  readonly { readonly source: number; readonly target: number; readonly shift: number }[]
> = (() => {
  const map = new Map<number, { readonly source: number; readonly target: number; readonly shift: number }[]>()
  for (let i = 0; i < UNIT_PER_LEVEL_OPS.length; i++) {
    const op = UNIT_PER_LEVEL_OPS[i]!
    const arr = map.get(op.target)
    if (arr !== undefined) arr.push(op)
    else map.set(op.target, [op])
  }
  return map
})()

function isListStatSpecial(stat: number): boolean {
  return (
    stat === S.MAXDAMAGE ||
    stat === S.SECONDARY_MINDAMAGE ||
    stat === S.SECONDARY_MAXDAMAGE ||
    stat === S.ITEM_THROW_MINDAMAGE ||
    stat === S.ITEM_THROW_MAXDAMAGE
  )
}

function armHasStat(
  input: CombatInput,
  item: CombatArmItem | null,
  isMerged: boolean,
  statId: number,
): boolean {
  if (!item || !item.canBeEquipped) return false
  if (isWeaponItem(item)) {
    if (WEAPON_LOCAL_OP_STATS.has(statId)) return false
    if (!isMerged && input.isDamageRelated(statId)) return false
  }
  return item.localHas ? item.localHas(statId) : item.localRaw(statId) !== 0
}

function armStatValue(
  input: CombatInput,
  item: CombatArmItem | null,
  isMerged: boolean,
  stat: number,
  clvl: number,
  special: boolean,
): number {
  // Broken / unequippable items contribute nothing (rule 15).
  if (!item || !item.canBeEquipped) return 0
  if (!isWeaponItem(item)) {
    return special ? listStat(item.localRaw, stat, clvl) : item.localRaw(stat)
  }
  if (WEAPON_LOCAL_OP_STATS.has(stat)) return 0
  if (!isMerged && input.isDamageRelated(stat)) return 0
  return WEAPON_DAMAGE_STATS.has(stat) ? weaponLocalDamage(item, stat, clvl) : item.localRaw(stat)
}

/**
 * The unit's total of a stat for one attack (STATLIST_UnitGetStatValue after `sub_6FC7C900`): Σ of
 * the non-arm lists + arm items, where an un-merged weapon (STATLIST_DYNAMIC) contributes no
 * damagerelated stat (D2StatList.cpp:183-191), then the unit-level op 2 per-level stats.
 */
export function makeUnitHas(input: CombatInput, merged: Record<Side, boolean>, withStates: boolean): (statId: number) => boolean {
  const lists = input.lists
  const rightArm = input.rightArm
  const leftArm = input.leftArm
  const rightMerged = merged.right
  const leftMerged = merged.left
  return (statId: number): boolean => {
    for (let i = 0; i < lists.length; i++) {
      const list = lists[i]!
      if (!withStates && list.kind === 'state') continue
      if (list.has ? list.has(statId) : list.get(statId) !== 0) return true
    }
    return (
      armHasStat(input, rightArm, rightMerged, statId) ||
      armHasStat(input, leftArm, leftMerged, statId)
    )
  }
}

export function makeUnitView(input: CombatInput, merged: Record<Side, boolean>, withStates: boolean): StatReader {
  const cache = new Map<number, number>()
  const preOpCache = new Map<number, number>()
  const lists = input.lists
  const clvl = input.clvl
  const rightArm = input.rightArm
  const leftArm = input.leftArm
  const rightMerged = merged.right
  const leftMerged = merged.left
  const computePreOp = (stat: number): number => {
    const cached = preOpCache.get(stat)
    if (cached !== undefined) return cached
    const special = stat >= S.MINDAMAGE && isListStatSpecial(stat)
    let total = 0
    for (let i = 0; i < lists.length; i++) {
      const list = lists[i]!
      if (!withStates && list.kind === 'state') continue
      total += special ? listStat(list.get, stat, clvl, list.isFullStats === true) : list.get(stat)
    }
    total += armStatValue(input, rightArm, rightMerged, stat, clvl, special)
    total += armStatValue(input, leftArm, leftMerged, stat, clvl, special)
    const checked = assertInt(total, `stat ${stat}`)
    preOpCache.set(stat, checked)
    return checked
  }
  return (stat: number): number => {
    const hit = cache.get(stat)
    if (hit !== undefined) return hit
    let value = computePreOp(stat)
    if (clvl > 0) {
      const ops = UNIT_PER_LEVEL_OPS_BY_TARGET.get(stat)
      if (ops !== undefined) {
        for (let i = 0; i < ops.length; i++) {
          const op = ops[i]!
          const source = computePreOp(op.source)
          if (source !== 0) value += Math.imul(clvl, source) >> op.shift
        }
      }
    }
    cache.set(stat, value)
    return value
  }
}

// ─── Masteries ────────────────────────────────────────────────────────────────────────────────────

/** D2Common_11024 predicate (D2Skills.cpp:3036-3037): throwable item + thrown-type skill + range rng. */
export function isThrowAttack(item: CombatArmItem & { readonly weapon: CombatWeaponRow }, skill: CombatSkillInput): boolean {
  return item.weapon.throwable && skill.itypeA1IsThrown && skill.range === 'rng'
}

/** SKILLS_GetWeaponMasteryBonus (D2Skills.cpp:3073-3110): max matching layer value, floor 0. */
export function weaponMasteryBonus(
  input: Pick<CombatInput, 'masteries'>,
  item: CombatArmItem & { readonly weapon: CombatWeaponRow },
  skill: CombatSkillInput,
  kind: 'tohit' | 'damage' | 'crit',
): number {
  const thrown = isThrowAttack(item, skill)
  const statId = thrown
    ? kind === 'tohit'
      ? S.PASSIVE_MASTERY_THROW_TH
      : kind === 'damage'
        ? S.PASSIVE_MASTERY_THROW_DMG
        : S.PASSIVE_MASTERY_THROW_CRIT
    : kind === 'tohit'
      ? S.PASSIVE_MASTERY_MELEE_TH
      : kind === 'damage'
        ? S.PASSIVE_MASTERY_MELEE_DMG
        : S.PASSIVE_MASTERY_MELEE_CRIT
  let best = 0
  for (const m of input.masteries) {
    if (m.statId === statId && item.isType(m.itemType) && m.value > best) best = m.value
  }
  return best
}

/**
 * 1.13c `D2Client.dll` `0x6FB6C430` (Assassin dual-claw Weapon Block):
 * Copies up to 32 `(layer = itemTypeId, value)` entries of stat `0x15c` (`348` = `passive_weaponblock`) via
 * `D2Common.#10702` and iterates them with `result = 0`:
 * - `layer <= 0`: unconditionally overwrites `result = value` (`0x6FB6C49B -> 0x6FB6C4C7`).
 * - `layer > 0`: checks `ITEMS_CheckItemTypeId(bodyLoc 5, layer) || ITEMS_CheckItemTypeId(bodyLoc 4, layer)`
 *   (`0x6FB6C4A7`/`0x6FB6C4BA`); if matched and `value > result`, assigns `result = value` (MAX, never sum).
 * Never adds `STAT_TOBLOCK` (stat 20).
 */
export function resolveWeaponBlock0x6FB6C430(
  entries: readonly LayeredStatEntry113c[],
  rightArm: CombatArmItem | null,
  leftArm: CombatArmItem | null,
  resolveItemTypeCode: (typeId: number) => string | undefined = getItemTypeCodeById113c,
): number {
  const limit = Math.min(entries.length, 32)
  let result = 0
  for (let i = 0; i < limit; i++) {
    const { layer, value } = entries[i]!
    if (layer <= 0) {
      result = value
    } else {
      const typeCode = resolveItemTypeCode(layer)
      if (!typeCode) continue
      const leftMatch = Boolean(leftArm && leftArm.canBeEquipped !== false && leftArm.isType(typeCode))
      const rightMatch = Boolean(rightArm && rightArm.canBeEquipped !== false && rightArm.isType(typeCode))
      if ((leftMatch || rightMatch) && value > result) {
        result = value
      }
    }
  }
  return result
}

/**
 * 1.13c Chance to Block (`UNITS_GetBlockRate` / `D2Client.dll 0x6FB6C430` Weapon Block):
 * - When dual-wielding claws (`h2h` / `h2h2` x2) without a shield, evaluates layered stat `348` (`passive_weaponblock`)
 *   via {@link resolveWeaponBlock0x6FB6C430} (MAX across matching item-type layers, overwrite on `layer <= 0`,
 *   never scaled by Dexterity, never adds stat `20` `toBlock`, and `0%` while walking or running).
 * - When equipping a shield, returns `clamp(floor((shieldBlock + toblock) * (dex - 15) / (2 * clvl)), 0, 75)`
 *   (reduced to 1/3 while running).
 */
export function chanceToBlock(
  input: CombatBlockInput,
  options?: { isWalking?: boolean; isRunning?: boolean; isMoving?: boolean },
): number {
  const isWalking = Boolean(options?.isWalking ?? input.isWalking)
  const isRunning = Boolean(options?.isRunning ?? input.isRunning)
  const isMoving = Boolean(options?.isMoving ?? input.isMoving)

  const right = input.rightArm ?? null
  const left = input.leftArm ?? null
  const isClawArm = (item: CombatArmItem | null): boolean =>
    Boolean(item && item.canBeEquipped !== false && item.weapon !== null && (item.isType('h2h') || item.isType('h2h2')))
  const isShieldArm = (item: CombatArmItem | null): boolean =>
    Boolean(item && item.canBeEquipped !== false && item.weapon === null && (item.component === 7 || item.isType('shie') || item.isType('shld') || item.isType('ashd') || item.isType('pala') || item.isType('head')))

  const hasShield = input.hasShield ?? (isShieldArm(right) || isShieldArm(left) || (input.shieldBlock ?? 0) > 0)
  const dualClaw = input.isDualClaw ?? (!hasShield && isClawArm(right) && isClawArm(left))

  let listToBlock = 0
  const wbEntries: LayeredStatEntry113c[] = []
  if (input.passiveWeaponBlock !== undefined && input.passiveWeaponBlock !== 0) {
    wbEntries.push({ layer: 0, value: input.passiveWeaponBlock })
  }
  if (input.passiveWeaponBlockEntries) {
    for (const entry of input.passiveWeaponBlockEntries) {
      wbEntries.push(entry)
    }
  }
  if (input.lists) {
    for (const l of input.lists) {
      if (typeof l.entries === 'function') {
        for (const entry of l.entries(S.PASSIVE_WEAPONBLOCK)) {
          wbEntries.push(entry)
        }
      } else {
        const val = l.get(S.PASSIVE_WEAPONBLOCK)
        if (val !== 0) {
          wbEntries.push({ layer: 0, value: val })
        }
      }
      listToBlock += l.get(S.TOBLOCK)
    }
  }

  if (dualClaw && !hasShield) {
    if (isWalking || isRunning || isMoving) return 0
    let wb =
      wbEntries.length > 0
        ? resolveWeaponBlock0x6FB6C430(wbEntries, right, left, input.resolveItemTypeCode)
        : 0
    if (wb <= 0 && (input.weaponBlockSlvl ?? 0) > 0) {
      const slvl = input.weaponBlockSlvl!
      // Weapon Block #263 passivecalc1 = dm12 (Param1=20, Param2=65) -> D2Common 0x6FD9DC30 (issue #1678).
      wb = computeDiminishingReturns(20, 65, slvl)
    }
    if (wb <= 0) return 0
    // D2Client.dll 0x6FB6C430: Weapon Block reads ONLY layered stat 348 (`passive_weaponblock`), NEVER STAT_TOBLOCK (20).
    return Math.min(75, Math.max(0, wb))
  }

  if (!hasShield) return 0
  const shieldArm = isShieldArm(left) ? left : isShieldArm(right) ? right : null
  const shieldBaseBlock = input.shieldBlock ?? (shieldArm ? shieldArm.localRaw(S.TOBLOCK) : 0)
  const classBlockFactor =
    input.blockFactor ?? (input.charClass ? resolveCharacterClass(input.charClass).blockFactor : 0)
  const totalBlock = shieldBaseBlock + classBlockFactor + (input.toBlock ?? 0) + listToBlock
  if (totalBlock <= 0) return 0
  let raw: number
  if (input.isExpansion === false) {
    // Classic (`bExpansion == 0`, D2Common.#10212): shield block is NOT scaled by (dex - 15) / (2 * clvl)
    raw = Math.min(75, Math.max(0, totalBlock))
  } else {
    const dex = input.dexterity ?? 15
    const clvl = Math.max(1, input.clvl ?? 1)
    raw = Math.min(75, Math.max(0, idiv(totalBlock * Math.max(0, dex - 15), 2 * clvl)))
  }
  return isRunning ? idiv(raw, 3) : raw
}

// ─── Attack rating ────────────────────────────────────────────────────────────────────────────────

function isFinishingSkill113c(skill: CombatSkillInput): boolean {
  return skill.finishing ?? (skill.kick || FINISHING_SKILL_IDS_113C.has(skill.id))
}

export function attackRatingFor(
  input: CombatInput,
  skill: CombatSkillInput,
  selected: Side | null,
  unit: StatReader,
  dexterity: number,
  options?: {
    readonly baseUnit?: StatReader | undefined
    readonly pctUnit?: StatReader | undefined
  },
): number {
  const baseReader = options?.baseUnit ?? unit
  const pctReader = options?.pctUnit ?? unit
  const item = !skill.kick && selected !== null ? arm(input, selected) : null
  // D2Client.dll 0x6FADC31A (`descatt[3]` Throw) & 0x6FADC54E (`descatt[1]`/`descatt[2]`):
  // throwing potions (`GetItemType(wep) == 0x26`, `tpot`) zero base AR -> total AR is 0.
  if (isWeaponItem(item) && isThrowingPotionItem(item)) {
    return 0
  }
  // UNITS_GetAttackRate (1.13c D2Common #10621 @ 0x6FD81EA0).
  const base = baseReader(S.TOHIT) + 5 * (dexterity - 7) + input.toHitFactor
  // D2Client.dll 0x6FADC330..0x6FADC34C (`descatt[3]` #2 Throw): throwing-mastery AR bonus is gated
  // on `STATE_THROWINGMASTERY` (`0x4E = 78`). `descatt[4]` (#4 Left Hand Throw, `0x6FADF260 -> 0x6FADC4F0`)
  // and other weapon attacks call `D2Common.#10804` directly without checking state 78.
  const isThrowDescAtt = skill.id === 2
  const allowMastery = !isThrowDescAtt || !input.hasState || input.hasState(78)
  const mastery = allowMastery && isWeaponItem(item) ? weaponMasteryBonus(input, item, skill, 'tohit') : 0
  // D2Client.dll 0x6FADC3D0 (descatt[5] kicks) & 0x6FADC58F..0x6FADC5B5:
  // finishing moves add `stat 325` (`progressive_tohit`) to %AR.
  const progToHit = isFinishingSkill113c(skill) ? pctReader(S.PROGRESSIVE_TOHIT) : 0
  const pct = mastery + skill.toHitPercent + pctReader(S.ITEM_TOHIT_PERCENT) + progToHit
  return base + calculatePercentage(base, pct, 100)
}

export function resolveAttackRatingColor113c(
  input: CombatInput,
  skill: CombatSkillInput,
  selected: Side | null,
  unit: StatReader,
): CombatColor {
  const item = !skill.kick && selected !== null ? arm(input, selected) : null
  let color: CombatColor = 'white'
  // D2Client.dll 0x6FADC3D0 (0x6FADC494..0x6FADC4E6) & 0x6FADC599..0x6FADC5B5:
  // finishing skill with non-zero `stat 325` sets AR color to blue (`3`) before `attblue`/`attred` checks.
  if (!(isWeaponItem(item) && isThrowingPotionItem(item)) && isFinishingSkill113c(skill) && unit(S.PROGRESSIVE_TOHIT) !== 0) {
    color = 'blue'
  }
  if (input.hasStateColorFlag('attblue')) color = 'blue'
  if (input.hasStateColorFlag('attred')) color = 'red'
  return color
}
