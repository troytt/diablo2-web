/**
 * Skill tree, hotkey bar, granted/charged skills, and pending cursor-item assignment synchronization.
 */

import { isTownLevel } from '../../../common/world/scene-population.ts'
import { SKILLS_BY_ID } from '../../../common/data/skills-catalog.ts'
import { isItemInactive113c } from '../../../common/items/item-types.ts'
import { extractItemChargedSkills113c } from '../../../common/items/charged-skill.ts'
import type { DecodedChargedSkillEntry } from '../../../common/items/charged-skill.ts'
import { MAX_EFFECTIVE_SKILL_LEVEL_113C } from '../../../common/skills/skill-bonus-113c.ts'
import { calculateManaCost } from '../../../common/skills/skill-calc-engine.ts'
import {
  canUseSkillWithWeapon,
  getSkillName,
  getSkillTableMeta,
  handsGrantThrowSkill113c,
  isAuraSkill,
  isLeftUsableSkill,
  isPassiveSkill,
} from '../../../common/skills/skills-meta.ts'
import type { ItemData } from '../../../netproto/index.ts'
import { getCharSheetSkillBlockName } from '../character-sheet-helpers.ts'
import { createCanonicalGenericSkillEntry } from '../generic-skill-entry.ts'
import type { GrantedSkillEntry } from '../../ui/hotkeys.ts'
import type { HudManager } from '../../ui/hud-manager.ts'
import type { UiInventoryItem } from '../../ui/inventory.ts'
import { D2StatId } from '../../world/stat-list.ts'
import {
  computeTotalSkillBonus,
  preaggregateEquipmentSkillBonuses,
  resolvePreaggregatedSkillBonus,
} from '../../world/hud-skill-bonuses.ts'
import type {
  HudItemCompat,
  HudItemStatCompat,
  HudModelContext,
  HudUiItemCompat,
} from '../hud-model-context.ts'
import type { DirtyCombatSyncState, HudCharAttrs, HudPlayerStats, HudWorldSelf } from './sync-shared.ts'

type EqItemStatsSource = {
  readonly rawItem?:
    | {
        readonly stats?: readonly { readonly statId?: number; readonly id?: number; readonly value?: number }[]
        readonly quantity?: number
        readonly base?: { readonly type?: string }
      }
    | undefined
  readonly stats?:
    | readonly { readonly statId?: number; readonly id?: number; readonly value?: number }[]
    | readonly { text: string }[]
    | undefined
  readonly quantity?: number | undefined
}

type MergedSkillEntry = { level: number; baseLevel?: number | undefined; bonus?: number | undefined }

const ZERO_SKILL_ENTRY: MergedSkillEntry = { level: 0, baseLevel: 0, bonus: 0 }
const EMPTY_NUM_SET: ReadonlySet<number> = new Set<number>()

interface SkillsSyncScratch {
  readonly activeChargedBySkill: Map<number, DecodedChargedSkillEntry>
  readonly depletedChargedBySkill: Map<number, DecodedChargedSkillEntry>
  readonly depletedChargedSkillIds: Set<number>
  readonly mergedSkillEntries: Map<number, MergedSkillEntry>
  chargedValid: boolean
  chargedWeaponSet: number
  chargedDeactivatedRef: ReadonlySet<number> | undefined
  chargedDeactivatedSeq: number
  chargedDeactivatedSize: number
}

const skillsSyncScratchByModel = new WeakMap<HudModelContext, SkillsSyncScratch>()

function getSkillsSyncScratch(model: HudModelContext): SkillsSyncScratch {
  let scratch = skillsSyncScratchByModel.get(model)
  if (scratch === undefined) {
    scratch = {
      activeChargedBySkill: new Map<number, DecodedChargedSkillEntry>(),
      depletedChargedBySkill: new Map<number, DecodedChargedSkillEntry>(),
      depletedChargedSkillIds: new Set<number>(),
      mergedSkillEntries: new Map<number, MergedSkillEntry>(),
      chargedValid: false,
      chargedWeaponSet: -1,
      chargedDeactivatedRef: undefined,
      chargedDeactivatedSeq: -1,
      chargedDeactivatedSize: -1,
    }
    skillsSyncScratchByModel.set(model, scratch)
  }
  return scratch
}

function readEqItemStat(eqItem: UiInventoryItem | null | undefined, statId: number): number {
  const src = eqItem as EqItemStatsSource | null | undefined
  const statsList = src?.rawItem?.stats ?? src?.stats
  if (!Array.isArray(statsList)) return 0
  let sum = 0
  for (let i = 0; i < statsList.length; i++) {
    const entry = statsList[i] as { readonly statId?: number; readonly id?: number; readonly value?: number } | undefined
    if ((entry?.statId ?? entry?.id) === statId) sum += Number(entry?.value) || 0
  }
  return sum
}

function readEqItemQty(eqItem: UiInventoryItem | null | undefined): number | undefined {
  if (!eqItem) return undefined
  const src = eqItem as EqItemStatsSource
  const statsList = src.rawItem?.stats ?? src.stats
  if (Array.isArray(statsList)) {
    for (let i = 0; i < statsList.length; i++) {
      const entry = statsList[i] as { readonly statId?: number; readonly id?: number; readonly value?: number } | undefined
      if ((entry?.statId ?? entry?.id) === 70) return Number(entry?.value) || 0
    }
  }
  if (typeof eqItem.quantity === 'number') return eqItem.quantity
  if (typeof src.rawItem?.quantity === 'number') return src.rawItem.quantity
  return undefined
}

function accumulateScrollCounts(items: Iterable<ItemData>, scrollCounts: Map<number, number>): void {
  for (const item of items) {
    const code = (item.code ?? '').trim().toLowerCase()
    const scrollSkillId =
      code === 'isc' ? 217 : code === 'ibk' ? 218 : code === 'tsc' ? 219 : code === 'tbk' ? 220 : null
    if (scrollSkillId === null) continue
    const extItem = item as HudItemCompat
    let qty: number | undefined
    if (typeof item.quantity === 'number') {
      qty = item.quantity
    } else if (typeof extItem.stack === 'number') {
      qty = extItem.stack
    } else if (item.stats) {
      for (let i = 0; i < item.stats.length; i++) {
        const s = item.stats[i]!
        if ((s.statId ?? (s as HudItemStatCompat).id) === 70) {
          qty = s.value
          break
        }
      }
    }
    const finalQty = qty !== undefined ? qty : 1
    if (finalQty > 0) {
      scrollCounts.set(scrollSkillId, (scrollCounts.get(scrollSkillId) ?? 0) + finalQty)
    }
  }
}

function collectChargedFromItem(
  item: ItemData,
  activeChargedBySkill: Map<number, DecodedChargedSkillEntry>,
  depletedChargedBySkill: Map<number, DecodedChargedSkillEntry>,
  depletedChargedSkillIds: Set<number>,
): void {
  const list = extractItemChargedSkills113c(item)
  for (let i = 0; i < list.length; i++) {
    const cs = list[i]!
    if (cs.charges <= 0) {
      if (!activeChargedBySkill.has(cs.skillId)) {
        depletedChargedSkillIds.add(cs.skillId)
        const prevDep = depletedChargedBySkill.get(cs.skillId)
        if (!prevDep || cs.level > prevDep.level) {
          depletedChargedBySkill.set(cs.skillId, cs)
        }
      }
      continue
    }
    if (depletedChargedSkillIds.size > 0) {
      depletedChargedSkillIds.delete(cs.skillId)
      depletedChargedBySkill.delete(cs.skillId)
    }
    const prev = activeChargedBySkill.get(cs.skillId)
    if (!prev || cs.level > prev.level || (cs.level === prev.level && cs.charges > prev.charges)) {
      activeChargedBySkill.set(cs.skillId, cs)
    }
  }
}

export function syncSkillsAndHotkeys(
  model: HudModelContext,
  hud: HudManager,
  self: HudWorldSelf,
  stats: HudPlayerStats,
  attrs: HudCharAttrs,
  containersDirty: boolean,
  dirty: DirtyCombatSyncState,
): void {
  const { classCode, combatStatRev, statesAndSkillsHash, isActivelyRunning } = dirty
  const eqW1 = hud.inventory.equipped.weapon1
  const eqW2 = hud.inventory.equipped.weapon2
  const weaponState = {
    rightHandCode: eqW1?.code ?? null,
    rightHandType: eqW1?.rawItem?.base?.type ?? (eqW1 as HudUiItemCompat | null | undefined)?.subType ?? null,
    leftHandCode: eqW2?.code ?? null,
    leftHandType: eqW2?.rawItem?.base?.type ?? (eqW2 as HudUiItemCompat | null | undefined)?.subType ?? null,
    rightHandQuantity: readEqItemQty(eqW1),
    leftHandQuantity: readEqItemQty(eqW2),
    rightHandHasMagicArrow: readEqItemStat(eqW1, 157) > 0,
    leftHandHasMagicArrow: readEqItemStat(eqW2, 157) > 0,
    rightHandHasThrowableStat: readEqItemStat(eqW1, 125) > 0,
    leftHandHasThrowableStat: readEqItemStat(eqW2, 125) > 0,
    charClass: self.charClass,
  }

  if (containersDirty) {
    const scrollCounts = model.cachedScrollCounts
    if (scrollCounts.size > 0) scrollCounts.clear()
    accumulateScrollCounts(model.world.containers.inventory.values(), scrollCounts)
    accumulateScrollCounts(model.world.containers.belt.values(), scrollCounts)
  }
  const scrollCounts: Map<number, number> = model.cachedScrollCounts

  const prevUnspent = hud.skillTree.unspentSkillPoints
  const nextUnspent = stats.get(D2StatId.NewSkills)
  hud.skillTree.unspentSkillPoints = nextUnspent
  if (nextUnspent !== prevUnspent && model.world?.waitingForSkillUpdate) {
    model.world.waitingForSkillUpdate = false
  }
  hud.skillTree.characterLevel = self.level
  hud.skillTree.difficulty = model.world.difficulty
  hud.hotkeys.characterLevel = self.level
  hud.hotkeys.difficulty = model.world.difficulty
  hud.skillTree.hardPoints.clear()
  hud.skillTree.bonusLevels.clear()
  hud.hotkeys.setAvailableSkills([])
  hud.hotkeys.weaponEquipState = weaponState
  hud.hotkeys.setActiveStates?.(self.states)
  hud.hotkeys.clearWeaponUsability?.()
  const selfUnit =
    typeof model.world.getUnit === 'function' && model.world.selfId !== 0
      ? model.world.getUnit('player', model.world.selfId)
      : undefined
  const selfDeactivatedSkills = selfUnit?.deactivatedItemIds
  const preaggSkillBonuses =
    classCode &&
    (self.skillEntries.size > 0 ||
      (self.defaultSkills?.size ?? 0) > 0 ||
      model.world.containers.equipment.size > 0 ||
      model.world.containers.inventory.size > 0)
      ? preaggregateEquipmentSkillBonuses(
          model.world.containers,
          stats,
          self.weaponSet === 1 ? 1 : 0,
          self.level,
          classCode,
          selfDeactivatedSkills,
        )
      : null

  // 1.13c Equipment Charged Skills (`stat 204` / `Properties.txt` `charged`, `D2Client.dll` `0x6FAC8D31` / `0x6FAEE7F0`):
  // Player stat-giving body locations are 1..10; 11/12 (inactive weapon-swap set) never grant charged skills.
  // Per `D2Client.dll 0x6FAEE7F0`, 0-charge equipped item skills remain on the skill list and render
  // red-tinted in Speedbar Row 4 (`0x6FAEDA60`), while `depletedChargedSkillIds` tracks 0-charge skills.
  const scratch = getSkillsSyncScratch(model)
  const activeChargedBySkill = scratch.activeChargedBySkill
  const depletedChargedBySkill = scratch.depletedChargedBySkill
  const depletedChargedSkillIds = scratch.depletedChargedSkillIds
  const deactSeq = selfUnit?.itemStatSyncSeq ?? -1
  const deactSize = selfDeactivatedSkills?.size ?? 0
  const weaponSet = self.weaponSet === 1 ? 1 : 0
  const canReuseCharged =
    !containersDirty &&
    scratch.chargedValid &&
    scratch.chargedWeaponSet === weaponSet &&
    scratch.chargedDeactivatedRef === selfDeactivatedSkills &&
    scratch.chargedDeactivatedSeq === deactSeq &&
    scratch.chargedDeactivatedSize === deactSize
  if (!canReuseCharged) {
    if (activeChargedBySkill.size > 0) activeChargedBySkill.clear()
    if (depletedChargedBySkill.size > 0) depletedChargedBySkill.clear()
    if (depletedChargedSkillIds.size > 0) depletedChargedSkillIds.clear()
    for (const item of model.world.containers.equipment.values()) {
      if (item.identified === false || isItemInactive113c(item) || selfDeactivatedSkills?.has(item.id)) continue
      const bodyLoc = item.bodyLoc || item.equippedSlot || 0
      if (bodyLoc === 11 || bodyLoc === 12) continue
      collectChargedFromItem(item, activeChargedBySkill, depletedChargedBySkill, depletedChargedSkillIds)
      const socketChildren = model.world.containers.sockets?.get(item.id)
      if (socketChildren) {
        for (let i = 0; i < socketChildren.length; i++) {
          const child = socketChildren[i]!
          if (child.identified === false || isItemInactive113c(child)) continue
          collectChargedFromItem(child, activeChargedBySkill, depletedChargedBySkill, depletedChargedSkillIds)
        }
      }
    }
    scratch.chargedValid = true
    scratch.chargedWeaponSet = weaponSet
    scratch.chargedDeactivatedRef = selfDeactivatedSkills
    scratch.chargedDeactivatedSeq = deactSeq
    scratch.chargedDeactivatedSize = deactSize
  }

  const prevEquipmentChargedSkills: ReadonlySet<number> =
    model.lastEquipmentChargedSkills instanceof Set
      ? model.lastEquipmentChargedSkills
      : EMPTY_NUM_SET
  if (prevEquipmentChargedSkills.size > 0) {
    for (const oldSkillId of prevEquipmentChargedSkills) {
      if (!activeChargedBySkill.has(oldSkillId)) {
        if (self.skillCharges instanceof Map) {
          self.skillCharges.delete(oldSkillId)
        }
        hud.hotkeys.deleteSkillCharges?.(oldSkillId)
      }
    }
  }
  if (depletedChargedSkillIds.size > 0) {
    for (const depSkillId of depletedChargedSkillIds) {
      if (!activeChargedBySkill.has(depSkillId)) {
        if (self.skillCharges instanceof Map) {
          self.skillCharges.delete(depSkillId)
        }
        hud.hotkeys.deleteSkillCharges?.(depSkillId)
      }
    }
  }
  const nextEquipmentChargedSkills = new Set<number>()
  if (activeChargedBySkill.size > 0) {
    for (const [chgSkillId, cs] of activeChargedBySkill) {
      nextEquipmentChargedSkills.add(chgSkillId)
      if (self.skillCharges instanceof Map) {
        self.skillCharges.set(chgSkillId, cs.charges)
      }
    }
  }
  model.lastEquipmentChargedSkills = nextEquipmentChargedSkills

  const prevItemGrantedSkills: ReadonlySet<number> =
    model.lastItemGrantedSkills instanceof Set
      ? model.lastItemGrantedSkills
      : EMPTY_NUM_SET
  const nextItemGrantedSkills = new Set<number>()
  const mergedSkillEntries = scratch.mergedSkillEntries
  if (mergedSkillEntries.size > 0) mergedSkillEntries.clear()
  for (const [skillId, sl] of self.skillEntries) {
    mergedSkillEntries.set(skillId, sl)
  }
  if (preaggSkillBonuses && classCode) {
    for (const [oskillId, val] of preaggSkillBonuses.oskills) {
      if (val > 0 && SKILLS_BY_ID[oskillId]) {
        nextItemGrantedSkills.add(oskillId)
        if (!mergedSkillEntries.has(oskillId)) {
          mergedSkillEntries.set(oskillId, ZERO_SKILL_ENTRY)
        }
      }
    }
    for (const [singleId, val] of preaggSkillBonuses.singleSkills) {
      if (val > 0 && SKILLS_BY_ID[singleId]?.classCode === classCode) {
        nextItemGrantedSkills.add(singleId)
        if (!mergedSkillEntries.has(singleId)) {
          mergedSkillEntries.set(singleId, ZERO_SKILL_ENTRY)
        }
      }
    }
  }
  for (const [scrollSkillId, qty] of scrollCounts.entries()) {
    if (qty > 0) nextItemGrantedSkills.add(scrollSkillId)
  }
  model.lastItemGrantedSkills = nextItemGrantedSkills

  // Enhancement row (display only): equipment-granted non-class passives (oskill, stat 97) and item auras
  // (stat 151) that the 1.13c Speedbar never lists. See `GrantedSkillEntry` in ui/hotkeys.ts.
  // State +All Skills not mirrored in the stat list: Skill Shrine (+2) and Battle Command (+1), as for default skills.
  const grantedStateAllSkills =
    (self.states.has(134) && !(self.stats.getStateStats(134)?.some((s) => s.statId === 127)) ? 2 : 0) +
    (self.states.has(51) && !(self.stats.getStateStats(51)?.some((s) => s.statId === 127)) ? 1 : 0)
  const grantedPassives: GrantedSkillEntry[] = []
  for (const [skillId, sl] of mergedSkillEntries.entries()) {
    const tableMeta = getSkillTableMeta(skillId)
    if (!tableMeta || !tableMeta.skilldesc) {
      throw new Error(`[hud-model] Missing canonical skills.txt/skilldesc.txt metadata for skillId=${skillId}`)
    }
    const hard = Math.max(0, sl.baseLevel ?? sl.level)
    const hasDirectSkillGrant =
      (sl.bonus ?? 0) > 0 ||
      Boolean(
        preaggSkillBonuses &&
          ((classCode &&
            SKILLS_BY_ID[skillId]?.classCode === classCode &&
            (preaggSkillBonuses.singleSkills.get(skillId) ?? 0) > 0) ||
            (preaggSkillBonuses.oskills.get(skillId) ?? 0) > 0),
      ) ||
      Boolean(
        stats &&
          ((classCode &&
            SKILLS_BY_ID[skillId]?.classCode === classCode &&
            stats.get(107, skillId) > 0) ||
            stats.get(97, skillId) > 0),
      )
    const equipBonus =
      classCode && preaggSkillBonuses && (hard > 0 || hasDirectSkillGrant || skillId < 6)
        ? resolvePreaggregatedSkillBonus(skillId, classCode, preaggSkillBonuses, stats)
        : 0
    const rawBonus =
      hard > 0 || hasDirectSkillGrant || skillId < 6
        ? computeTotalSkillBonus(sl.bonus, equipBonus + grantedStateAllSkills)
        : 0
    const bonus = Math.max(0, Math.min(MAX_EFFECTIVE_SKILL_LEVEL_113C - hard, rawBonus))
    if (hard > 0) hud.skillTree.hardPoints.set(skillId, hard)
    if (bonus > 0) hud.skillTree.bonusLevels.set(skillId, bonus)
    if (isPassiveSkill(skillId)) {
      // Non-class passive granted by equipment (`item_nonclassskill`): level = hard + bonus
      // (`grantedStateAllSkills` is already folded into `bonus` above).
      const oskillGrant = (preaggSkillBonuses?.oskills.get(skillId) ?? 0) + Math.max(0, stats?.get(97, skillId) ?? 0)
      const grantedLevel = hard + bonus
      if (grantedLevel > 0 && oskillGrant > 0 && SKILLS_BY_ID[skillId]?.classCode !== classCode) {
        grantedPassives.push({
          skillId,
          level: grantedLevel,
          kind: 'item-passive',
          name: getSkillName(skillId, 'ENG'),
          nameZh: getSkillName(skillId, 'CHI'),
        })
      }
      continue
    }
    if (tableMeta.listRow < 0) continue
    const weaponOnlyUsable = canUseSkillWithWeapon(skillId, weaponState)
    const weaponUsable = canUseSkillWithWeapon(skillId, weaponState, self.states)
    hud.hotkeys.setSkillWeaponUsable?.(skillId, weaponUsable)
    if ((skillId === 2 || skillId === 4) && !weaponOnlyUsable) continue
    const effSkillLevel = hard + bonus
    if (effSkillLevel <= 0 && activeChargedBySkill.has(skillId)) continue
    // Equipment charges (`stat 204`) belong to the item's own skill node, never to the player's learned skill:
    // the native entry only carries scroll/tome counts, the charged copy is emitted separately below (issue #289).
    const isEquipmentChargedSkill =
      activeChargedBySkill.has(skillId) ||
      depletedChargedSkillIds.has(skillId) ||
      prevEquipmentChargedSkills.has(skillId)
    const charges =
      self.skillQuantities?.get(skillId) ??
      (isEquipmentChargedSkill ? undefined : self.skillCharges?.get(skillId)) ??
      scrollCounts.get(skillId)
    if (effSkillLevel <= 0 && (charges === undefined || charges <= 0)) continue
    const genericEntry = createCanonicalGenericSkillEntry(skillId, charges)
    if (genericEntry) {
      hud.hotkeys.addOrUpdateSkill(genericEntry)
      if (charges !== undefined) {
        hud.hotkeys.setSkillCharges(skillId, charges)
      }
      continue
    }
    const catalogEntry = SKILLS_BY_ID[skillId]
    if (!catalogEntry) continue
    const isStandaloneCharged = effSkillLevel <= 0 && charges !== undefined && charges > 0
    hud.hotkeys.addOrUpdateSkill({
      skillId,
      name: getSkillName(skillId, 'ENG'),
      nameZh: getSkillName(skillId, 'CHI'),
      level: effSkillLevel > 0 ? effSkillLevel : 1,
      manaCost: effSkillLevel > 0 ? calculateManaCost(catalogEntry, effSkillLevel) : 0,
      leftUsable: isLeftUsableSkill(skillId),
      rightUsable: true,
      isAura: isAuraSkill(skillId),
      listRow: isStandaloneCharged ? 4 : tableMeta.listRow,
      reqlevel: catalogEntry.reqlevel,
      ...(isStandaloneCharged ? { isItemSkill: true } : {}),
      ...(charges !== undefined ? { charges } : {}),
    })
    if (charges !== undefined) {
      hud.hotkeys.setSkillCharges(skillId, charges)
    }
  }

  // D2Common.#10506 (0x6FDA2660) + #10306 (0x6FDA05C0): client default skills (0..5, 217..220)
  // are initialized with nSkillLevel = 1 and nCharges = -1, so SKILLS_GetSkillLevel(bTotal = 1)
  // adds item_allskills (127, incl. Battle Command state 51) + Skill Shrine state 134 (+2) + oskill/singleSkill.
  if (self.defaultSkills) {
    const shrineBonus = self.states.has(134) ? 2 : 0
    const bcFallbackBonus =
      self.states.has(51) && !(self.stats.getStateStats(51)?.some((s) => s.statId === 127))
        ? 1
        : 0
    for (const [defId, defLvl] of self.defaultSkills.entries()) {
      if (defLvl <= 0 || hud.skillTree.hardPoints.has(defId)) continue
      hud.skillTree.hardPoints.set(defId, defLvl)
      const defEquipBonus =
        classCode && preaggSkillBonuses
          ? resolvePreaggregatedSkillBonus(defId, classCode, preaggSkillBonuses, stats)
          : 0
      const defBonus = Math.max(0, defEquipBonus + shrineBonus + bcFallbackBonus)
      if (defBonus > 0) {
        hud.skillTree.bonusLevels.set(defId, defBonus)
      }
    }
  }

  // 1.13c keeps an item's charged skill as its own `D2SkillStrc` node (`dwOwnerGUID` = item GUID), separate from
  // the player's learned skill of the same id. Per `D2Client.dll 0x6FAEE7F0`, ALL equipped charged skills
  // (including 0-charge depleted items, which `0x6FAEDA60` tints red) render in Speedbar Row 4.
  const allEquippedChargedEntries: DecodedChargedSkillEntry[] = [
    ...activeChargedBySkill.values(),
    ...depletedChargedBySkill.values(),
  ]
  for (const cs of allEquippedChargedEntries) {
    if (isPassiveSkill(cs.skillId)) continue
    const tableMeta = getSkillTableMeta(cs.skillId)
    if (tableMeta && tableMeta.listRow < 0) continue
    const weaponUsable = canUseSkillWithWeapon(cs.skillId, weaponState, self.states)
    hud.hotkeys.setSkillWeaponUsable?.(cs.skillId, weaponUsable)
    hud.hotkeys.deleteSkillCharges?.(cs.skillId)
    // A charged copy without a real owner GUID would alias the native `(skillId, 0xFFFFFFFF)` key.
    if (((cs.itemId ?? 0xffffffff) >>> 0) === 0xffffffff && hud.hotkeys.findNativeSkillEntry?.(cs.skillId)) continue
    const catalogEntry = SKILLS_BY_ID[cs.skillId]
    if (!catalogEntry) continue
    hud.hotkeys.addOrUpdateSkill({
      skillId: cs.skillId,
      name: getSkillName(cs.skillId, 'ENG'),
      nameZh: getSkillName(cs.skillId, 'CHI'),
      level: cs.level,
      manaCost: 0,
      leftUsable: isLeftUsableSkill(cs.skillId),
      rightUsable: true,
      isAura: isAuraSkill(cs.skillId),
      charges: cs.charges,
      maxCharges: cs.maxCharges,
      listRow: 4,
      reqlevel: catalogEntry.reqlevel,
      isItemSkill: true,
      itemId: cs.itemId,
    })
  }

  // Item auras (`item_aura`, stat 151): same-aura grants from several items stack, and the level is the item
  // level only — never raised by +All Skills / +Class Skills / oskill bonuses.
  const grantedAuras: GrantedSkillEntry[] = []
  for (const [auraSkillId, auraLevel] of preaggSkillBonuses?.itemAuras ?? new Map<number, number>()) {
    if (auraLevel <= 0) continue
    grantedAuras.push({
      skillId: auraSkillId,
      level: auraLevel,
      kind: 'item-aura',
      name: getSkillName(auraSkillId, 'ENG'),
      nameZh: getSkillName(auraSkillId, 'CHI'),
    })
  }
  grantedAuras.sort((a, b) => a.skillId - b.skillId)
  grantedPassives.sort((a, b) => a.skillId - b.skillId)
  hud.hotkeys.setGrantedSkills?.([...grantedAuras, ...grantedPassives])

  const hasEquippedThrowing =
    Boolean(weaponState.rightHandCode || weaponState.leftHandCode) &&
    handsGrantThrowSkill113c(2, weaponState)
  if (
    mergedSkillEntries.size > 0 ||
    activeChargedBySkill.size > 0 ||
    scrollCounts.size > 0 ||
    hasEquippedThrowing
  ) {
    if (!hud.hotkeys.availableSkills.some((s) => s.skillId === 0)) {
      const atkEntry = createCanonicalGenericSkillEntry(0)
      if (atkEntry) hud.hotkeys.addOrUpdateSkill(atkEntry)
    }
    if (hasEquippedThrowing) {
      // D2Client.dll 0x6FAEE6AC..0x6FAEE757: read STAT_QUANTITY (70 / 0x46) from equipped throwing weapon
      const equippedItems113c = Array.from(
        (model.world.containers.equipment as ReadonlyMap<number, ItemData>).values(),
      )
      const rhThrowItem = equippedItems113c.find(
        (it: ItemData) => (it.bodyLoc === 4 || it.equippedSlot === 4) && it.code,
      )
      const lhThrowItem = equippedItems113c.find(
        (it: ItemData) => (it.bodyLoc === 5 || it.equippedSlot === 5) && it.code,
      )
      const getItemQty = (it: ItemData | undefined): number | undefined => {
        if (!it) return undefined
        const qStat = it.stats?.find((s) => s.statId === 70)?.value
        const q = qStat ?? it.quantity
        return typeof q === 'number' && q >= 0 ? q : undefined
      }
      const primaryThrowQty = getItemQty(rhThrowItem) ?? getItemQty(lhThrowItem)
      const throwEntry = createCanonicalGenericSkillEntry(2, primaryThrowQty)
      if (throwEntry) {
        hud.hotkeys.addOrUpdateSkill(throwEntry)
        if (primaryThrowQty !== undefined) hud.hotkeys.setSkillCharges(2, primaryThrowQty)
      }
    }
    if (
      self.charClass === 4 &&
      Boolean(weaponState.leftHandCode) &&
      handsGrantThrowSkill113c(4, weaponState)
    ) {
      const lhThrowItem = Array.from(
        (model.world.containers.equipment as ReadonlyMap<number, ItemData>).values(),
      ).find((it: ItemData) => (it.bodyLoc === 5 || it.equippedSlot === 5) && it.code)
      const lhQtyStat = lhThrowItem?.stats?.find((s) => s.statId === 70)?.value
      const lhQty = lhQtyStat ?? lhThrowItem?.quantity
      const lhtEntry = createCanonicalGenericSkillEntry(4, typeof lhQty === 'number' && lhQty >= 0 ? lhQty : undefined)
      if (lhtEntry) {
        hud.hotkeys.addOrUpdateSkill(lhtEntry)
        if (typeof lhQty === 'number' && lhQty >= 0) hud.hotkeys.setSkillCharges(4, lhQty)
      }
    }
    for (const [scrollSkillId, qty] of scrollCounts.entries()) {
      const scrollEntry = createCanonicalGenericSkillEntry(scrollSkillId, qty)
      if (scrollEntry) {
        hud.hotkeys.addOrUpdateSkill(scrollEntry)
        hud.hotkeys.setSkillCharges(scrollSkillId, qty)
      }
    }
  }

  // D2Client.dll 0x6FAD8CFC..0x6FAD8D98 (`DrawSkillIcons`): any active hand whose skill level drops to <= 0
  // (including unequipped/weapon-swapped oskills stat 97, staffmods stat 107, and exhausted scroll skills 217..220)
  // must reset to `SKILL_ATTACK (0)` with owner `0xFFFFFFFF`.
  const isScrollSkillId = (skillId: number): boolean =>
    skillId === 217 || skillId === 218 || skillId === 219 || skillId === 220
  const isTrackedSkillForAvailability = (skillId: number): boolean =>
    mergedSkillEntries.has(skillId) ||
    prevEquipmentChargedSkills.has(skillId) ||
    prevItemGrantedSkills.has(skillId) ||
    isScrollSkillId(skillId) ||
    depletedChargedSkillIds.has(skillId) ||
    activeChargedBySkill.has(skillId)
  const hasTrackedSkills =
    mergedSkillEntries.size > 0 ||
    prevEquipmentChargedSkills.size > 0 ||
    prevItemGrantedSkills.size > 0 ||
    scrollCounts.size > 0 ||
    depletedChargedSkillIds.size > 0 ||
    activeChargedBySkill.size > 0 ||
    isScrollSkillId(self.leftSkill) ||
    isScrollSkillId(self.rightSkill)
  // Only positive-charge / native skills count as active selectable IDs for hand availability
  // (0-charge equipped skills stay visible red-tinted in Speedbar Row 4 per 0x6FAEE7F0,
  // but a hand pointing at a depleted charged skill still resets to Attack or native fallback).
  const availableIds = hasTrackedSkills
    ? new Set<number>(
        hud.hotkeys.availableSkills
          .filter((s) => !(s.isItemSkill && s.charges !== undefined && s.charges <= 0))
          .map((s) => s.skillId),
      )
    : null
  // Only prune hotkey slots when an explicitly tracked learned skill was zeroed out (e.g. Akara respec),
  // NEVER when an off-swap oskill or temporarily depleted charged-item skill is absent (`0x6FAED5B0`).
  const isRespeccedLearnedSkill = (skillId: number): boolean =>
    mergedSkillEntries.has(skillId) &&
    !activeChargedBySkill.has(skillId) &&
    !prevEquipmentChargedSkills.has(skillId) &&
    !prevItemGrantedSkills.has(skillId) &&
    !nextItemGrantedSkills.has(skillId) &&
    !depletedChargedSkillIds.has(skillId)
  if (availableIds && model.world.skillHotkeys.size > 0) {
    for (const [slot, binding] of model.world.skillHotkeys.entries()) {
      if (
        binding.skill > 0 &&
        (binding.itemId === undefined || (binding.itemId >>> 0) === 0xffffffff) &&
        isRespeccedLearnedSkill(binding.skill) &&
        !availableIds.has(binding.skill)
      ) {
        model.world.skillHotkeys.delete(slot)
        model.emitCommand?.({
          type: 'AssignSkillHotkey',
          slot,
          hand: binding.hand,
          skill: 0xffff,
          itemId: 0xffffffff,
        })
      }
    }
  }
  if (model.world.skillHotkeys.size > 0 || model.hadWorldSkillHotkeys) {
    model.hadWorldSkillHotkeys = true
    hud.hotkeys.bindings.clear()
    for (const [slot, binding] of model.world.skillHotkeys.entries()) {
      const fKey = slot < 8 ? `F${slot + 1}` : `SKILL${slot + 1}`
      // Pass deduplicate=false so multi-slot S2C 0x7B (0x6fb5c6d0) bindings survive HUD sync.
      hud.hotkeys.bindHotkey(fKey, binding.hand, binding.skill, binding.itemId, false)
    }
  }
  if (availableIds && hud.hotkeys.bindings.size > 0) {
    for (const [fKey, binding] of Array.from(hud.hotkeys.bindings.entries())) {
      if (
        binding.skillId > 0 &&
        (binding.itemId === undefined || (binding.itemId >>> 0) === 0xffffffff) &&
        isRespeccedLearnedSkill(binding.skillId) &&
        !availableIds.has(binding.skillId)
      ) {
        hud.hotkeys.bindings.delete(fKey)
      }
    }
  }
  if (availableIds) {
    // Issue #289: a hand still pointing at an item's charged copy that ran dry / was unequipped falls back to the
    // player's own learned skill of the same id (`0xFFFFFFFF` owner) instead of going dead.
    for (const hand of ['left', 'right'] as const) {
      const handSkill = hand === 'left' ? self.leftSkill : self.rightSkill
      const handItemId = hand === 'left' ? self.leftSkillItemId : self.rightSkillItemId
      if (handSkill <= 0 || handItemId === undefined || (handItemId >>> 0) === 0xffffffff) continue
      if (hud.hotkeys.findChargedSkillEntry?.(handSkill, handItemId)) continue
      if (!hud.hotkeys.findNativeSkillEntry?.(handSkill)) continue
      if (hand === 'left') self.leftSkillItemId = undefined
      else self.rightSkillItemId = undefined
      model.emitCommand?.({ type: 'SelectSkill', hand, skill: handSkill, itemId: 0xffffffff })
    }
    if (
      self.leftSkill > 0 &&
      isTrackedSkillForAvailability(self.leftSkill) &&
      !availableIds.has(self.leftSkill)
    ) {
      self.leftSkill = 0
      self.leftSkillItemId = undefined
    }
    if (
      self.rightSkill > 0 &&
      isTrackedSkillForAvailability(self.rightSkill) &&
      !availableIds.has(self.rightSkill)
    ) {
      self.rightSkill = 0
      self.rightSkillItemId = undefined
    }
  }
  // D2Client.dll 0x6FAD8C0E..0x6FAD8C1A: D2Common.#10057(GetRoom(pUnit)) (`IsTownLevel`)
  hud.hotkeys.inTown = isTownLevel(model.world.areaId)
  hud.hotkeys.leftSkillId = self.leftSkill
  hud.hotkeys.rightSkillId = self.rightSkill
  hud.hotkeys.leftSkillItemId = self.leftSkillItemId
  hud.hotkeys.rightSkillItemId = self.rightSkillItemId
  hud.hotkeys.setSkillWeaponUsable?.(0, canUseSkillWithWeapon(0, weaponState, self.states))
  hud.hotkeys.setSkillWeaponUsable?.(self.leftSkill, canUseSkillWithWeapon(self.leftSkill, weaponState, self.states))
  hud.hotkeys.setSkillWeaponUsable?.(self.rightSkill, canUseSkillWithWeapon(self.rightSkill, weaponState, self.states))
  if (self.states.has(121)) {
    const remMs = model.world.getSkillCooldownRemainingMs(self.rightSkill) || model.world.getSkillCooldownRemainingMs(self.leftSkill) || 1000
    hud.hotkeys.setGlobalSkillDelay(remMs)
  } else {
    hud.hotkeys.setGlobalSkillDelay(0)
  }

  const tblLang = (hud.charSheet.lang as string) === 'en' || hud.charSheet.lang === 'ENG' ? 'ENG' : 'CHI'
  // D2Client.dll 0x6FADFD30: SkillDesc `str alt`, upper-cased (0x6FB6E800).
  attrs.leftSkillName = getCharSheetSkillBlockName(self.leftSkill, tblLang)
  attrs.rightSkillName = getCharSheetSkillBlockName(self.rightSkill, tblLang)
  // D2Client.dll 0x6FADFD30 -> D2Common.#10787 (`CanUseSkill`) switch table `0x6FAE0258`:
  // suppresses BOTH descdam and descatt for ALL weapon-mismatched, shape-restricted,
  // 0-charge, passive, or level-0 skills (allowing only return codes {0, 1, 6, 8}).
  const isSkillBlockEmpty113c = (skillId: number, itemId?: number): boolean => {
    if (isPassiveSkill(skillId)) return true
    if (!canUseSkillWithWeapon(skillId, weaponState, self.states)) return true
    const hasOwner = itemId !== undefined && (itemId >>> 0) !== 0xffffffff
    if (hasOwner) {
      const charged = Array.from(activeChargedBySkill.values()).find(
        (c) => c.skillId === skillId && (c.itemId >>> 0) === (itemId >>> 0),
      )
      if (!charged || charged.charges <= 0) return true
      return false
    }
    if (skillId > 5 && skillId !== 217 && skillId !== 218 && skillId !== 219 && skillId !== 220) {
      const hardLvl = hud.skillTree.hardPoints.get(skillId) ?? 0
      const bonusLvl = hud.skillTree.bonusLevels.get(skillId) ?? 0
      const effLvl = Math.max(hardLvl + bonusLvl, mergedSkillEntries.get(skillId)?.level ?? 0)
      const hasCharges =
        (self.skillQuantities?.get(skillId) ?? self.skillCharges?.get(skillId) ?? scrollCounts.get(skillId) ?? 0) > 0
      if (effLvl <= 0 && !hasCharges) return true
    }
    return false
  }
  attrs.leftSkillBlockEmpty = isSkillBlockEmpty113c(self.leftSkill, self.leftSkillItemId)
  attrs.rightSkillBlockEmpty = isSkillBlockEmpty113c(self.rightSkill, self.rightSkillItemId)
  if (self.charClass === null && !attrs.leftSkillBlockEmpty && (!attrs.leftSkillDmg || attrs.leftSkillDmg === '--')) {
    attrs.leftSkillDmg = model.computeSkillDamageString(self.leftSkill, hud)
  }
  if (self.charClass === null && !attrs.rightSkillBlockEmpty && (!attrs.rightSkillDmg || attrs.rightSkillDmg === '--')) {
    attrs.rightSkillDmg = model.computeSkillDamageString(self.rightSkill, hud)
  }
  model.lastCombatSyncedHudRef = hud
  model.lastCombatSyncedStatRev = combatStatRev
  model.lastCombatSyncedCharClass = self.charClass
  model.lastCombatSyncedLevel = self.level
  model.lastCombatSyncedMaxLife = self.maxLife
  model.lastCombatSyncedMaxMana = self.maxMana
  model.lastCombatSyncedMaxStamina = self.maxStamina
  model.lastCombatSyncedWeaponSet = self.weaponSet
  model.lastCombatSyncedLeftSkill = self.leftSkill
  model.lastCombatSyncedRightSkill = self.rightSkill
  model.lastCombatSyncedDifficulty = model.world.difficulty
  model.lastCombatSyncedRunning = isActivelyRunning
  model.lastCombatSyncedLang = hud.charSheet.lang
  model.lastCombatSyncedStatesSkillsHash = statesAndSkillsHash
  model.lastCombatSyncedEqW1 = eqW1
  model.lastCombatSyncedEqW2 = eqW2
}

export function syncPendingCursorAssign(model: HudModelContext, hud: HudManager): void {
  // S2C 0x3F AssignCursorItem (D2Client.dll 0x6fb5f910 -> 0x6fb36a40):
  // - Cancel strictly on `skillId === 0xFFFF && icon === 0xFF` (`cancelled === true`).
  // - Auto-open inventory ONLY for `icon` in `{0, 2}` (`0x6FBA9E94`/`0x6FBA9E98`), respecting blocking
  //   panels and canceling active NPC dialog menus (`0x6FB36FE0`/`0x6FB36FF4` panel type 4).
  // - Look up item globally across all containers (`allById`, matching `0x6FBBAE08`) including cube/stash.
  // - Always store generic cursor target mode 6 + icon (`[0x6FBCB854/58]`), and also enter identify
  //   UI mode when the referenced item is a Scroll/Tome of Identify (`isc`/`ibk`).
  const pendingCursor = model.world.consumePendingCursorItemAssign?.()
  if (pendingCursor) {
    if (pendingCursor.cancelled) {
      hud.clearCursorTargetState()
      if (hud.pendingIdentifyScrollId !== null || hud.inventory.isIdentifyMode()) {
        hud.pendingIdentifyScrollId = null
        hud.inventory.cancelIdentifyMode()
      }
    } else {
      // D2Client.dll 0x6FB36A40 (`0x6FB36AB4..0x6FB36B36`, `0x6FB36DA3..0x6FB36F82`):
      // block auto-open while scrolling NPC speech is active (`[0x6FBC3A68] != 0`), and evaluate
      // UI policy column `0x01` (Inventory) without forcibly dismissing `npcMenu` (`UI[0x08]` has
      // policy 2 = REFUSE in column `0x01`, NOT policy 4 = cancel NPC).
      if (
        pendingCursor.autoOpenInventory &&
        hud.rightPanel !== 'inv' &&
        !model.world.isSelfDead &&
        !hud.worldPanels?.npcSpeech &&
        !hud.worldPanels?.escapeMenuOpen &&
        !hud.escapeMenuOpen &&
        !hud.helpOverlayOpen
      ) {
        hud.toggleRightPanel('inv')
      }
      if (pendingCursor.itemFound) {
        const containers = model.world.containers
        const worldItem =
          containers.allById.get(pendingCursor.itemId) ??
          containers.inventory.get(pendingCursor.itemId) ??
          containers.belt.get(pendingCursor.itemId) ??
          containers.cube.get(pendingCursor.itemId) ??
          containers.stash.get(pendingCursor.itemId) ??
          containers.equipment.get(pendingCursor.itemId)
        if (worldItem) {
          hud.cursorTargetMode = 6
          hud.cursorTargetIcon = pendingCursor.icon
          hud.cursorTargetItemId = pendingCursor.itemId
          hud.cursorTargetSkillId = pendingCursor.skillId
          const matchPlaced = hud.inventory.gridItems.find(
            (p) =>
              String(p.item.id) === String(pendingCursor.itemId) ||
              (p.item as { serverId?: number }).serverId === pendingCursor.itemId,
          )
          const srcContainer: 'inventory' | 'stash' | 'cube' | 'belt' = containers.belt.has(
            pendingCursor.itemId,
          )
            ? 'belt'
            : containers.cube.has(pendingCursor.itemId)
              ? 'cube'
              : containers.stash.has(pendingCursor.itemId)
                ? 'stash'
                : 'inventory'
          const codeLower = (worldItem.code ?? '').trim().toLowerCase()
          if (codeLower === 'isc' || codeLower === 'ibk') {
            const uiSource: UiInventoryItem =
              matchPlaced?.item ??
              {
                id: String(worldItem.id),
                code: worldItem.code,
                invFile: '',
                name: worldItem.code.toUpperCase(),
                nameZh: worldItem.code.toUpperCase(),
                baseNameZh: worldItem.code.toUpperCase(),
                quality: 'normal',
                invWidth: worldItem.invWidth ?? 1,
                invHeight: worldItem.invHeight ?? 1,
                allowedSlots: [],
                stats: [],
                quantity:
                  worldItem.quantity ??
                  worldItem.stats?.find((s) => s.statId === 70)?.value ??
                  1,
              }
            if (hud.inventory.startIdentifyMode(uiSource, matchPlaced ? 'inventory' : srcContainer)) {
              hud.pendingIdentifyScrollId = pendingCursor.itemId
            }
          } else if (hud.pendingIdentifyScrollId !== null || hud.inventory.isIdentifyMode()) {
            hud.pendingIdentifyScrollId = null
            hud.inventory.cancelIdentifyMode()
          }
        }
      }
    }
  }
}
