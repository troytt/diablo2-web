/**
 * Death/flag state, mercenary, summon portraits, hireling list, and party roster synchronization.
 */

import { isTownLevel } from '../../../common/world/scene-population.ts'
import { mulDiv113c } from '../../../common/data/mul-div-113c.ts'
import { resolveHirelingCandidates, resolveHirelingName } from '../../../common/units/hireling-table.ts'
import {
  resolveMercPortraitIcon,
  resolvePetPortraitInfo,
  resolvePlayerClassPortraitIcon,
} from '../../../common/units/pet-type-table.ts'
import {
  resolveMinionKeyForMonsterClassId,
  resolvePlayerClassTokenForUnit,
} from '../../../common/units/character-skin.ts'
import type { MinionPortraitDrawable } from '../../render/character-skin-cache.ts'
import type { ItemData } from '../../../netproto/index.ts'
import type { D2ColorCode } from '../../ui/font.ts'
import type { HudManager } from '../../ui/hud-manager.ts'
import type { UiInventoryItem } from '../../ui/inventory.ts'
import type { StatList } from '../../world/stat-list.ts'
import { computeEffectiveMercenaryStats } from '../../world/derived-stats.ts'
import { computeEquippedItemsSignature } from '../hud-item-adapter.ts'
import { aggregateUnit, stateColorFlags, type UnitAggregate } from '../../world/stat-engine.ts'
import type {
  HudMercStatsLike,
  HudMercView,
  HudModelContext,
  HudPartyMemberCompat,
  HudPrevPartyEntry,
  HudWorldPanelsCompat,
} from '../hud-model-context.ts'
import { EMPTY_HIRE_CANDIDATES, readHudLangCompat } from './sync-shared.ts'

const EMPTY_MERC_STATS: HudMercStatsLike = {
  get: () => 0,
  getBase: () => 0,
  has: () => false,
  entries: () => [],
}

const EMPTY_NUMBER_SET: ReadonlySet<number> = new Set<number>()
const EMPTY_CLOSED_HIRE_PANEL = { open: false, candidates: EMPTY_HIRE_CANDIDATES }
const EMPTY_MERC_EQUIPPED = {
  head: null,
  helm: null,
  torso: null,
  armor: null,
  rightHand: null,
  weapon1: null,
  leftHand: null,
  weapon2: null,
}

function findMercSlotItem(
  containers: HudModelContext['world']['containers'],
  slotNum: number,
): ItemData | undefined {
  const bySlot = containers.mercBySlot?.get(slotNum) ?? containers.merc.get(slotNum)
  if (bySlot && (bySlot.bodyLoc || bySlot.equippedSlot || slotNum) === slotNum) {
    return bySlot
  }
  for (const it of containers.merc.values()) {
    if ((it.bodyLoc || it.equippedSlot) === slotNum) return it
  }
  return undefined
}

function mapMercNumericItem(ui: UiInventoryItem | null, it: ItemData | undefined) {
  return ui && it ? { ...ui, id: it.id } : null
}

function mapMercStringItem(ui: UiInventoryItem | null, it: ItemData | undefined) {
  return ui && it ? { ...ui, id: String(it.id) } : null
}

function isRealMercName(s: unknown): s is string {
  return typeof s === 'string' && s.length > 0 && !s.startsWith('Mercenary #') && !s.startsWith('Merc #')
}

function getMercStatColor(mercAgg: UnitAggregate, id: number): D2ColorCode {
  const total = id === 6 || id === 7 ? Math.floor(mercAgg.total(id) / 256) : mercAgg.total(id)
  const base = id === 6 || id === 7 ? Math.floor(mercAgg.base(id) / 256) : mercAgg.base(id)
  if (total > base) return 'blue'
  if (total < base) return 'red'
  return 'white'
}

function getMercResColor(val: number, maxCap: number): D2ColorCode {
  return val < 0 ? 'red' : val >= maxCap ? 'gold' : 'white'
}

function computeMercAggDefense(
  mercStats: StatList | HudMercStatsLike,
  mercAgg: UnitAggregate,
  effectiveDefense: number | undefined,
): number {
  if (!mercStats.has(31)) return effectiveDefense !== undefined ? effectiveDefense : (mercAgg.total(31) || 0)
  const baseDef = mercAgg.total(31) + Math.floor(mercAgg.total(2) / 4)
  const defPct = mercAgg.total(171) + mercAgg.base(16) + mercAgg.flatSum(16, 0, ['state', 'passive'])
  let def = baseDef + mulDiv113c(defPct, baseDef, 100)
  const overrideDefPct = mercAgg.total(182)
  if (overrideDefPct !== 0) def += mulDiv113c(overrideDefPct, def, 100)
  return Math.max(0, def)
}

export function syncDeathMercPetsAndParty(
  model: HudModelContext,
  hud: HudManager,
  containersDirty: boolean,
  containersRev: number,
): number {
  const self = model.world.self
  // 5b. Death state & 0x6FB6EE60 / 0x6FAD8DC0 / 0x6FB28C50 flags
  hud.isDead = model.world.isDead
  hud.selfMode = model.world.self?.mode
  hud.worldPanels.isDead = model.world.isDead
  hud.isHardcore = Boolean(model.world.hardcore ?? (hud.worldPanels as HudWorldPanelsCompat).gameHardcore)
  hud.difficulty = (Number(model.world.difficulty ?? 0) || 0) as 0 | 1 | 2
  hud.goldLost = Number(model.world.self?.stats?.get?.(175) ?? 0) || 0
  const selfUninterruptable = Boolean(model.world.self?.states?.has?.(54))
  hud.uninterruptableState = selfUninterruptable
  hud.skillTree.uninterruptableState = selfUninterruptable
  hud.skillTree.pendingAllocationLock = Boolean(model.world.waitingForSkillUpdate)
  hud.inventory.uninterruptableState = selfUninterruptable
  hud.worldPanels.uninterruptableState = selfUninterruptable
  hud.inventory.questFlags = model.world.quests
  const prevSimFrame = hud.simFrame
  hud.simFrame = model.world.frameCount
  if (
    prevSimFrame !== undefined &&
    model.world.frameCount <= 1 &&
    prevSimFrame > model.world.frameCount
  ) {
    hud.resetVitalSmoothers?.()
    model.resetTrackedMonsters?.()
  }
  // D2Client.dll 0x6FB6E350: `hud.automapOpen` tracks Automap overlay visibility (`UI 0x0A` / `minimap.visible`),
  // NEVER the `automap-reveal` plugin mode (`automap.getMode()`).
  if (
    typeof model.getAutomapVisible === 'function' &&
    !(model.automap as { hasPendingVisibilityCommand?: () => boolean } | null)?.hasPendingVisibilityCommand?.()
  ) {
    hud.automapOpen = model.getAutomapVisible()
  }
  hud.syncBeltHotkeyLabels?.()
  if (model.world.isDead) {
    model.world.questLog.notePlayerDead()
    // D2Client.dll 0x6FB4FB10..0x6FB4FB27: auto-close UseItem panel via local UseItem_Close (0x6FB4F9E0)
    // whenever pPlayer is dead (`mode == 0x11`).
    const lp = hud.leftPanel as string
    const wpa = hud.worldPanels.activePanel as string
    const hasOpenUseItem =
      lp === 'orifice' ||
      lp === 'imbue' ||
      lp === 'add_sockets' ||
      lp === 'personalize' ||
      wpa === 'orifice' ||
      wpa === 'imbue' ||
      wpa === 'add_sockets' ||
      wpa === 'personalize' ||
      model.world.itemAcceptState > 0
    if (hasOpenUseItem) {
      model.world.noteItemAcceptWindowClosed?.()
      model.pendingArtisanConfirmNpcId = null
      hud.worldPanels.itemAcceptWaiting = false
      hud.worldPanels.questRewardItem = null
      hud.worldPanels.hoveredQuestRewardItem = null
      if (lp === 'orifice' || lp === 'imbue' || lp === 'add_sockets' || lp === 'personalize') {
        hud.leftPanel = 'none'
      }
      if (wpa === 'orifice' || wpa === 'imbue' || wpa === 'add_sockets' || wpa === 'personalize') {
        hud.worldPanels.activePanel = 'none'
      }
      if (hud.rightPanel === 'inv') {
        hud.rightPanel = 'none'
        if (hud.inventory) hud.inventory.visible = false
      }
    }
  }

  // 5c. Mercenary state & equipment (slots 1=head/helm, 3=torso/armor, 4=rightHand/weapon1, 5=leftHand/weapon2)
  const mercRaw: HudMercView | null = model.world.merc
  if (mercRaw == null) {
    if (hud.merc !== null) hud.merc = null
    if (hud.worldPanels.merc !== null) hud.worldPanels.merc = null
    if (model._mercSyncCache !== null) model._mercSyncCache = null
    if (model.cachedMercEquipped !== EMPTY_MERC_EQUIPPED) {
      model.cachedMercEquipped = EMPTY_MERC_EQUIPPED
      model.lastSyncedMercLevel = -1
    }
    if (model.cachedMercEquipment !== EMPTY_MERC_EQUIPPED) {
      model.cachedMercEquipment = EMPTY_MERC_EQUIPPED
      model.lastSyncedMercLevel = -1
    }
  } else {
  const mUnit = model.world.getUnit ? model.world.getUnit('monster', mercRaw.mercId) : undefined
  const mercStats: StatList | HudMercStatsLike = (mUnit?.hasStats ? mUnit.stats : undefined) ?? (mercRaw.stats ?? EMPTY_MERC_STATS)
  const mercLang = hud.lang === 'ENG' ? 'ENG' : 'CHI'
  const mercPanelOpen = (hud.leftPanel as string) === 'merc'
  const mercIdForGate = Number(mercRaw?.mercId ?? mercRaw?.unitId ?? 0)
  const mercCombatRevForGate =
    typeof mercStats.combatRevision === 'number'
      ? mercStats.combatRevision
      : typeof mercStats.revision === 'number'
        ? mercStats.revision
        : -1
  const mercHpStatForGate = typeof mercStats.has === 'function' && mercStats.has(6) ? mercStats.get(6) : -1
  const mercExpStatForGate =
    mercRaw?.exp ?? mercRaw?.experience ?? (typeof mercStats.get === 'function' ? mercStats.get(13) : -1)
  const mercStatesRevForGate =
    mUnit?.stateRevision ?? (mercRaw?.states instanceof Set ? mercRaw.states.size : -1)
  const mercLifePctForGate = Number(mercRaw?.lifePct ?? mUnit?.lifePct ?? -1)
  const mercDeadFlagForGate = Boolean(
    mercRaw?.isDead || mercLifePctForGate <= 0 || mercRaw?.mode === 12 || (mercRaw?.mode === 0 && mercLifePctForGate === 0),
  )
  const mercGate = model._mercSyncCache
  const mercCacheHit =
    Boolean(model.world.merc) &&
    !containersDirty &&
    model.cachedMercEquipped !== null &&
    model.cachedMercEquipment !== null &&
    mercCombatRevForGate >= 0 &&
    mercGate !== undefined &&
    mercGate !== null &&
    mercGate.hud === hud &&
    mercGate.mercRaw === mercRaw &&
    mercGate.mUnit === mUnit &&
    mercGate.mercId === mercIdForGate &&
    mercGate.combatRev === mercCombatRevForGate &&
    mercGate.hpStat === mercHpStatForGate &&
    mercGate.expStat === mercExpStatForGate &&
    mercGate.statesRev === mercStatesRevForGate &&
    mercGate.lifePct === mercLifePctForGate &&
    mercGate.isDead === mercDeadFlagForGate &&
    mercGate.mode === (mercRaw?.mode ?? -1) &&
    mercGate.classId === Number(mercRaw?.classId ?? mercRaw?.hcIdx ?? 0) &&
    mercGate.nameId === mercRaw?.nameId &&
    mercGate.name === mercRaw?.name &&
    mercGate.level === mercRaw?.level &&
    mercGate.selfLevel === self.level &&
    mercGate.containersRev === containersRev &&
    mercGate.difficulty === model.world.difficulty &&
    mercGate.expansion === (model.world.expansion !== false) &&
    mercGate.lang === mercLang &&
    mercGate.panelOpen === mercPanelOpen

  if (mercCacheHit) {
    hud.merc = mercGate.syncedMerc
    hud.worldPanels.merc = mercGate.syncedMerc
  } else {
  const mercIconKey = resolveMercPortraitIcon(model.world.merc?.classId ?? mercRaw?.classId)
  const effectiveMerc = model.world.merc ? computeEffectiveMercenaryStats(model.world, mercLang) : null
  const mercUnitLevel = Math.max(
    1,
    Math.trunc(
      Number(
        effectiveMerc?.level ||
          (typeof mercStats.get === 'function' ? mercStats.get(12) : 0) ||
          mercRaw?.level ||
          model.world.self.level ||
          model.world.self.stats?.get?.(12) ||
          1,
      ) || 1,
    ),
  )

  if (
    containersDirty ||
    !model.cachedMercEquipped ||
    !model.cachedMercEquipment ||
    model.lastSyncedMercLevel !== mercUnitLevel
  ) {
    const mercContainers = model.world.containers
    const rawMerc1 = findMercSlotItem(mercContainers, 1)
    const rawMerc3 = findMercSlotItem(mercContainers, 3)
    const rawMerc4 = findMercSlotItem(mercContainers, 4)
    const rawMerc5 = findMercSlotItem(mercContainers, 5)
    const mercEquippedRawItems = [rawMerc1, rawMerc3, rawMerc4, rawMerc5].filter(
      (x): x is ItemData => Boolean(x),
    )
    const mercEquippedSig = 'merc:' + computeEquippedItemsSignature(mercEquippedRawItems)
    const mercUiOpts = {
      unitLevel: mercUnitLevel,
      equippedItems: mercEquippedRawItems,
      equippedSig: mercEquippedSig,
    }
    const uiMerc1 = rawMerc1 ? model.toUiItem(rawMerc1, mercUiOpts) : null
    const uiMerc3 = rawMerc3 ? model.toUiItem(rawMerc3, mercUiOpts) : null
    const uiMerc4 = rawMerc4 ? model.toUiItem(rawMerc4, mercUiOpts) : null
    const uiMerc5 = rawMerc5 ? model.toUiItem(rawMerc5, mercUiOpts) : null
    const mercHeadNum = mapMercNumericItem(uiMerc1, rawMerc1)
    const mercTorsoNum = mapMercNumericItem(uiMerc3, rawMerc3)
    const mercRightNum = mapMercNumericItem(uiMerc4, rawMerc4)
    const mercLeftNum = mapMercNumericItem(uiMerc5, rawMerc5)
    model.cachedMercEquipped = {
      head: mercHeadNum,
      helm: mercHeadNum,
      torso: mercTorsoNum,
      armor: mercTorsoNum,
      rightHand: mercRightNum,
      weapon1: mercRightNum,
      leftHand: mercLeftNum,
      weapon2: mercLeftNum,
    }
    const mercHeadUi = mapMercStringItem(uiMerc1, rawMerc1)
    const mercTorsoUi = mapMercStringItem(uiMerc3, rawMerc3)
    const mercRightUi = mapMercStringItem(uiMerc4, rawMerc4)
    const mercLeftUi = mapMercStringItem(uiMerc5, rawMerc5)
    model.cachedMercEquipment = {
      head: mercHeadUi,
      helm: mercHeadUi,
      torso: mercTorsoUi,
      armor: mercTorsoUi,
      rightHand: mercRightUi,
      weapon1: mercRightUi,
      leftHand: mercLeftUi,
      weapon2: mercLeftUi,
    }
    model.lastSyncedMercLevel = mercUnitLevel
  }
  const mercEquipped = model.cachedMercEquipped!
  const mercEquipment = model.cachedMercEquipment!
  const mercHeadUi = mercEquipment.head
  const mercTorsoUi = mercEquipment.torso
  const mercRightUi = mercEquipment.rightHand
  const mercLeftUi = mercEquipment.leftHand

  const rawMercClassId = Number(mercRaw?.classId ?? mercRaw?.hcIdx ?? 0)
  const normMercClassId = rawMercClassId === 560 ? 561 : (rawMercClassId || 338)
  const hasMercNameId =
    typeof mercRaw?.nameId === 'number' &&
    mercRaw.nameId >= 0 &&
    (rawMercClassId > 0 || mercRaw.nameId >= 1000)
  const tblMercNameEn = hasMercNameId
    ? resolveHirelingName(normMercClassId, mercRaw.nameId, 'ENG')
    : ''
  const tblMercNameZh = hasMercNameId
    ? resolveHirelingName(normMercClassId, mercRaw.nameId, 'CHI')
    : ''
  const mercNameEn: string | undefined =
    (isRealMercName(mercRaw?.name) ? mercRaw.name : undefined) ||
    (isRealMercName(tblMercNameEn) ? tblMercNameEn : undefined)
  const mercNameZh: string | undefined =
    (isRealMercName(mercRaw?.nameZh) ? mercRaw.nameZh : undefined) ||
    (isRealMercName(tblMercNameZh) ? tblMercNameZh : undefined)

  if (model.world.merc && mercRaw && mercStats.has(12) && mercStats.has(0) && mercStats.has(2)) {
    const mercAgg = aggregateUnit({
      kind: 'merc',
      stats: mercStats as StatList,
      activeStates: mUnit?.states ? new Set(mUnit.states) : (mercRaw.states ?? EMPTY_NUMBER_SET),
      classId: null,
      hardSkillLevels: null,
      containers: model.world.containers,
      deactivatedItemIds: mUnit?.deactivatedItemIds,
    })

    const mercLifePct = Number(mercRaw?.lifePct ?? 0)
    const isMercDead = Boolean(mercRaw?.isDead || mercLifePct <= 0 || mercRaw?.mode === 12 || (mercRaw?.mode === 0 && mercLifePct === 0))

    const aggMaxHp = Math.floor(mercAgg.total(7) / 256)
    const aggHp = Math.floor(mercAgg.total(6) / 256)
    const hasExplicitMercHpStats = mercAgg.base(7) > 0 && mercStats.has(6)
    const mercMaxHp = isMercDead
      ? 0
      : hasExplicitMercHpStats
        ? aggMaxHp
        : (effectiveMerc?.maxHp ?? aggMaxHp)
    const mercHp = isMercDead
      ? 0
      : hasExplicitMercHpStats
        ? aggHp
        : (effectiveMerc?.hp ?? aggHp)

    const isMercExpansion = model.world.expansion !== false
    const diffPenalty =
      model.world.difficulty === 2
        ? isMercExpansion
          ? -100
          : -50
        : model.world.difficulty === 1
          ? isMercExpansion
            ? -40
            : -20
          : 0
    const maxFireCap = Math.min(95, 75 + mercAgg.total(40))
    const maxLightCap = Math.min(95, 75 + mercAgg.total(42))
    const maxColdCap = Math.min(95, 75 + mercAgg.total(44))
    const maxPoisonCap = Math.min(95, 75 + mercAgg.total(46))
    const fireRes = Math.max(-100, Math.min(maxFireCap, mercAgg.total(39) + diffPenalty))
    const lightRes = Math.max(-100, Math.min(maxLightCap, mercAgg.total(41) + diffPenalty))
    const coldRes = Math.max(-100, Math.min(maxColdCap, mercAgg.total(43) + diffPenalty))
    const poisonRes = Math.max(-100, Math.min(maxPoisonCap, mercAgg.total(45) + diffPenalty))
    const mercAggDefense = computeMercAggDefense(mercStats, mercAgg, effectiveMerc?.defense)

    const mercName =
      mercLang === 'CHI'
        ? (mercNameZh ||
            effectiveMerc?.name ||
            mercNameEn ||
            (mercRaw?.mercId ? `佣兵 #${mercRaw.mercId}` : '佣兵'))
        : (mercNameEn ||
            effectiveMerc?.name ||
            (mercRaw?.mercId ? `Merc #${mercRaw.mercId}` : 'Mercenary'))

    const mercActiveStates = mUnit?.states ?? (mercRaw?.states ?? EMPTY_NUMBER_SET)
    const mercColorFlags: ReadonlySet<string> = stateColorFlags(mercActiveStates)
    const defColor = getMercStatColor(mercAgg, 31)

    const syncedMerc = {
      ...model.world.merc,
      unitId: mercRaw.unitId ?? model.world.merc.mercId,
      iconKey: mercIconKey,
      name: mercName,
      ...(mercNameEn !== undefined ? { nameEn: mercNameEn } : {}),
      ...(mercNameZh !== undefined ? { nameZh: mercNameZh } : {}),
      level: mercAgg.total(12),
      hp: mercHp,
      maxHp: mercMaxHp,
      life: mercHp,
      maxLife: mercMaxHp,
      lifePct: isMercDead ? 0 : mercLifePct,
      isDead: isMercDead,
      experience: mercStats.has(13) ? mercAgg.total(13) : (effectiveMerc?.experience ?? 0),
      nextExp: mercStats.has(30) ? mercAgg.total(30) : (effectiveMerc?.nextLevelXp ?? 0),
      hpColor: mercColorFlags.has('hpred') ? 'red' : mercColorFlags.has('hpblue') ? 'blue' : getMercStatColor(mercAgg, 7),
      strength: mercAgg.total(0),
      baseStrength: mercAgg.base(0),
      dexterity: mercAgg.total(2),
      baseDexterity: mercAgg.base(2),
      strengthColor: getMercStatColor(mercAgg, 0),
      dexterityColor: getMercStatColor(mercAgg, 2),
      minDamage: effectiveMerc ? effectiveMerc.minDamage : (mercAgg.total(21) || 0),
      maxDamage: effectiveMerc ? effectiveMerc.maxDamage : (mercAgg.total(22) || 0),
      damageColor: mercColorFlags.has('damred') ? 'red' : mercColorFlags.has('damblue') ? 'blue' : (effectiveMerc?.damageColor ?? (mercAgg.total(21) > mercAgg.base(21) ? 'blue' : 'white')),
      defense: mercAggDefense,
      defenseColor: defColor !== 'white' ? defColor : (effectiveMerc?.defenseColor ?? 'white'),
      fireResist: fireRes,
      lightResist: lightRes,
      coldResist: coldRes,
      poisonResist: poisonRes,
      fireResistColor: mercColorFlags.has('rfred') ? 'red' : mercColorFlags.has('rfblue') ? 'blue' : getMercResColor(fireRes, maxFireCap),
      lightResistColor: mercColorFlags.has('rlred') ? 'red' : mercColorFlags.has('rlblue') ? 'blue' : getMercResColor(lightRes, maxLightCap),
      coldResistColor: mercColorFlags.has('rcred') ? 'red' : mercColorFlags.has('rcblue') ? 'blue' : getMercResColor(coldRes, maxColdCap),
      poisonResistColor: mercColorFlags.has('rpred') ? 'red' : mercColorFlags.has('rpblue') ? 'blue' : getMercResColor(poisonRes, maxPoisonCap),
      equipped: mercEquipment,
      equipment: mercEquipped,
      headItem: mercHeadUi,
      bodyItem: mercTorsoUi,
      weaponItem: mercRightUi,
      shieldItem: mercLeftUi,
      stats: mercStats,
    }
    hud.merc = syncedMerc
    hud.worldPanels.merc = syncedMerc
  } else if (model.world.merc && mercRaw && effectiveMerc) {
    const mercLifePct = Number(mercRaw?.lifePct ?? effectiveMerc.lifePct ?? 128)
    const isMercDead = Boolean(mercRaw?.isDead || mercLifePct <= 0 || mercRaw?.mode === 12 || (mercRaw?.mode === 0 && mercLifePct === 0))
    const mercActiveStates = mUnit?.states ?? (mercRaw?.states ?? EMPTY_NUMBER_SET)
    const mercColorFlags: ReadonlySet<string> = stateColorFlags(mercActiveStates)
    const fallbackMercName =
      mercLang === 'CHI'
        ? (mercNameZh || effectiveMerc.name || mercNameEn || '佣兵')
        : (mercNameEn || effectiveMerc.name || 'Mercenary')
    const syncedMerc = {
      ...model.world.merc,
      unitId: mercRaw.unitId ?? model.world.merc.mercId,
      iconKey: mercIconKey,
      name: fallbackMercName,
      ...(mercNameEn !== undefined ? { nameEn: mercNameEn } : {}),
      ...(mercNameZh !== undefined ? { nameZh: mercNameZh } : {}),
      level: effectiveMerc.level,
      hp: isMercDead ? 0 : effectiveMerc.hp,
      maxHp: isMercDead ? 0 : effectiveMerc.maxHp,
      life: isMercDead ? 0 : effectiveMerc.hp,
      maxLife: isMercDead ? 0 : effectiveMerc.maxHp,
      lifePct: isMercDead ? 0 : mercLifePct,
      isDead: isMercDead,
      experience: effectiveMerc.experience,
      nextExp: effectiveMerc.nextLevelXp,
      hpColor: (mercColorFlags.has('hpred') ? 'red' : mercColorFlags.has('hpblue') ? 'blue' : 'white') as D2ColorCode,
      strength: effectiveMerc.str,
      baseStrength: effectiveMerc.baseStr,
      dexterity: effectiveMerc.dex,
      baseDexterity: effectiveMerc.baseDex,
      strengthColor: effectiveMerc.strColor,
      dexterityColor: effectiveMerc.dexColor,
      minDamage: effectiveMerc.minDamage,
      maxDamage: effectiveMerc.maxDamage,
      damageColor: mercColorFlags.has('damred') ? 'red' : mercColorFlags.has('damblue') ? 'blue' : effectiveMerc.damageColor,
      defense: effectiveMerc.defense,
      baseDefense: effectiveMerc.baseDefense,
      defenseColor: effectiveMerc.defenseColor,
      fireResist: effectiveMerc.fireResist,
      lightResist: effectiveMerc.lightResist,
      coldResist: effectiveMerc.coldResist,
      poisonResist: effectiveMerc.poisonResist,
      fireResistColor: mercColorFlags.has('rfred') ? 'red' : mercColorFlags.has('rfblue') ? 'blue' : effectiveMerc.fireResistColor,
      lightResistColor: mercColorFlags.has('rlred') ? 'red' : mercColorFlags.has('rlblue') ? 'blue' : effectiveMerc.lightResistColor,
      coldResistColor: mercColorFlags.has('rcred') ? 'red' : mercColorFlags.has('rcblue') ? 'blue' : effectiveMerc.coldResistColor,
      poisonResistColor: mercColorFlags.has('rpred') ? 'red' : mercColorFlags.has('rpblue') ? 'blue' : effectiveMerc.poisonResistColor,
      equipped: mercEquipment,
      equipment: mercEquipped,
      headItem: mercHeadUi,
      bodyItem: mercTorsoUi,
      weaponItem: mercRightUi,
      shieldItem: mercLeftUi,
      stats: mercStats,
    }
    hud.merc = syncedMerc
    hud.worldPanels.merc = syncedMerc
  } else {
    hud.merc = null
    hud.worldPanels.merc = null
  }
  model._mercSyncCache = model.world.merc
    ? {
        hud,
        mercRaw,
        mUnit,
        mercId: mercIdForGate,
        combatRev: mercCombatRevForGate,
        hpStat: mercHpStatForGate,
        expStat: mercExpStatForGate,
        statesRev: mercStatesRevForGate,
        lifePct: mercLifePctForGate,
        isDead: mercDeadFlagForGate,
        mode: mercRaw?.mode ?? -1,
        classId: Number(mercRaw?.classId ?? mercRaw?.hcIdx ?? 0),
        nameId: mercRaw?.nameId,
        name: mercRaw?.name,
        level: mercRaw?.level,
        selfLevel: self.level,
        containersRev,
        difficulty: model.world.difficulty,
        expansion: model.world.expansion !== false,
        lang: mercLang,
        panelOpen: mercPanelOpen,
        syncedMerc: hud.merc,
      }
    : null
  }
  }
  if (!model.world.merc || Boolean(hud.merc?.isDead)) {
    hud.mercPortraitIconOpen113c = false
    if ((hud.leftPanel as string) === 'merc') {
      hud.leftPanel = 'none'
    }
  } else if (hud.worldPanels.gameExpansion === false) {
    hud.mercPortraitIconOpen113c = false
  } else {
    hud.mercPortraitIconOpen113c = true
  }

  // 5c2. Summoned Minions (PetType.txt & Hireables.cpp)
  if (!model.world.pets || model.world.pets.size === 0) {
    if (hud.summonPortraits.length > 0) hud.summonPortraits = []
  } else {
  const summonPortraits: Array<{
    readonly petType: number
    readonly iconKey: string
    readonly label: string
    readonly count: number
    readonly lifePct: number
    readonly drawHp: boolean
    readonly iconType: number
    readonly customPortrait?: MinionPortraitDrawable | undefined
    readonly customSkinKey?: string | undefined
  }> = []

  if (model.world.pets.size > 0) {
    const activePets = [...model.world.pets.values()].filter(
      (p) => !p.isDead && (p.ownerId === model.world.selfId || model.world.selfId === 0),
    )
    const byType = new Map<number, typeof activePets>()
    for (const p of activePets) {
      if (p.petType === 7) continue // Mercenary handled separately
      const arr = byType.get(p.petType) ?? []
      arr.push(p)
      byType.set(p.petType, arr)
    }
    const selfClassTok =
      typeof model.world.self?.charClass === 'number'
        ? resolvePlayerClassTokenForUnit(model.world.self.charClass, '')
        : null
    const skinService = model.skinService
    const isChi = hud.lang === 'CHI' || readHudLangCompat(hud)._lang === 'CHI'
    for (const [petTypeIdx, pets] of byType.entries()) {
      const first = pets[0]!
      const effectiveMonClassId =
        typeof first.classId === 'number' && first.classId > 0
          ? first.classId
          : petTypeIdx === 4
            ? 363
            : petTypeIdx === 5
              ? 364
              : petTypeIdx === 3
                ? 289
                : undefined
      const portInfo = resolvePetPortraitInfo(petTypeIdx, effectiveMonClassId)
      if (!portInfo) continue
      const count = pets.length
      const avgLifePct = Math.round(
        pets.reduce((sum: number, p) => {
          const rawPct = typeof p.lifePct === 'number' ? p.lifePct : 100
          const scale =
            p.lifePctScale === 100
              ? 100
              : p.lifePctScale === 128 || rawPct > 100
                ? 128
                : 100
          const pct100 = Math.max(0, Math.min(100, Math.round((rawPct * 100) / scale)))
          return sum + pct100
        }, 0) / count,
      )
      const minionKey =
        petTypeIdx !== 6 && selfClassTok !== null && effectiveMonClassId !== undefined
          ? resolveMinionKeyForMonsterClassId(selfClassTok, effectiveMonClassId)
          : null
      const minionSpec =
        minionKey && selfClassTok && skinService ? skinService.getSelectedMinionSpec(selfClassTok, minionKey) : null
      const customPortrait =
        minionKey && selfClassTok && skinService ? skinService.getMinionPortraitImage(selfClassTok, minionKey) : null
      const selectedSkinId = selfClassTok && skinService ? skinService.getSelectedSkinId(selfClassTok) : null
      const label = minionSpec
        ? (isChi ? minionSpec.name.zh : minionSpec.name.en)
        : (isChi ? portInfo.nameZh : portInfo.nameEn)
      summonPortraits.push({
        petType: petTypeIdx,
        iconKey: portInfo.iconKey,
        label,
        count,
        lifePct: avgLifePct,
        drawHp: portInfo.meta.drawHp,
        iconType: portInfo.meta.iconType,
        ...(customPortrait ? { customPortrait } : {}),
        ...(minionSpec || customPortrait
          ? { customSkinKey: `${selectedSkinId ?? ''}:${minionKey ?? ''}:${customPortrait ? 1 : 0}` }
          : {}),
      })
    }
  }
  hud.summonPortraits = summonPortraits
  }

  const rawHireList =
    model.world.mercHireList && model.world.mercHireList.length > 0
      ? model.world.mercHireList
      : model.world.merc?.hireList
  const hireLang = (hud.lang === 'ENG' || readHudLangCompat(hud).language === 'en') ? 'ENG' : 'CHI'
  let hireCandidates = EMPTY_HIRE_CANDIDATES
  if (rawHireList && rawHireList.length > 0) {
    const playerLevel = Math.max(1, model.world.self.level ?? model.world.self.stats?.get?.(12) ?? 1)
    const difficulty = model.world.difficulty ?? 0
    const activeNpcDesc = hud.worldPanels.npcMenu?.descriptor ?? (model.world.npcInteraction.npcId ? model.tryNpcDescriptor(model.world.npcInteraction.npcId) : undefined)
    const actIndex = activeNpcDesc ? activeNpcDesc.actIndex : model.world.act ?? 0
    hireCandidates = resolveHirelingCandidates(
      rawHireList,
      playerLevel,
      difficulty,
      actIndex,
      model.world.expansion ?? true,
      hireLang,
    )
  }
  const wpCompat = hud.worldPanels as HudWorldPanelsCompat
  hud.hireList = hireCandidates
  hud.mercHireList = hireCandidates
  hud.worldPanels.hireList = hireCandidates
  hud.worldPanels.mercHireList = hireCandidates
  hud.worldPanels.playerGold = model.world.self.gold ?? 0
  hud.worldPanels.stashGold = model.world.self.stashGold ?? 0
  const hirePanelOpen = hud.leftPanel === 'hire' || hud.worldPanels.activePanel === 'hire'
  wpCompat.hireMercPanel =
    !hirePanelOpen && hireCandidates === EMPTY_HIRE_CANDIDATES
      ? EMPTY_CLOSED_HIRE_PANEL
      : { open: hirePanelOpen, candidates: hireCandidates }
  // D2Client.dll 0x6fafa603..0x6fafa6a2: NPC Resurrect is gated only by the 0x9B dead-hireling record.
  const hasDeadMercenary = model.world.hasDeadMercenary
  const deadMercenaryReviveCost = model.world.deadMercReviveCost
  hud.worldPanels.hasDeadMercenary = hasDeadMercenary
  hud.worldPanels.deadMercenaryReviveCost = deadMercenaryReviveCost
  const deadMercName =
    hireLang === 'ENG'
      ? (model.world.merc?.name ??
          (model.world.merc?.nameId !== undefined
            ? resolveHirelingName(model.world.merc?.classId ?? 0, model.world.merc.nameId, 'ENG')
            : undefined))
      : (model.world.merc?.nameZh ??
          (model.world.merc?.nameId !== undefined
            ? resolveHirelingName(model.world.merc?.classId ?? 0, model.world.merc.nameId, 'CHI')
            : undefined))
  wpCompat.deadMercenaryName = deadMercName
  if (containersDirty) {
    model.cachedHasUnidentifiedItems = model.hasUnidentifiedItems()
  }
  wpCompat.hasUnidentifiedItems = model.cachedHasUnidentifiedItems

  // 5d. Party state (1.13c D2Client.dll 0x6fb4e5ae: ONLY 0xFFFF is no-party; partyId === 0 is valid!)
  const hasSelfPlayer = model.world.selfId !== 0 || model.world.controlledUnit !== null
  const selfRoster = hasSelfPlayer ? model.world.findRosterEntry(model.world.selfId) : undefined
  const selfPartyId =
    selfRoster?.partyId !== undefined && selfRoster.partyId !== 0xffff && selfRoster.partyId >= 0
      ? selfRoster.partyId
      : 0xffff
  const selfDisplayName = hasSelfPlayer ? model.world.getPlayerDisplayName(model.world.selfId) : undefined
  hud.worldPanels.localPlayerId = hasSelfPlayer ? model.world.selfId : 1
  hud.worldPanels.localPlayerName =
    selfDisplayName || model.world.self.name || hud.charSheet?.attrs?.name || 'Hero'
  hud.worldPanels.localPlayerClass =
    selfRoster?.charClass ?? model.world.self.charClass ?? 0
  hud.worldPanels.localPlayerLevel =
    selfRoster?.charLevel ?? Math.max(1, model.world.self.level || 1)
  hud.worldPanels.localPartyId = selfPartyId
  hud.worldPanels.arenaFlags = model.world.arenaFlags
  wpCompat.isHardcore = Boolean(model.world.hardcore)
  hud.worldPanels.isInTown = isTownLevel(model.world.areaId)
  hud.worldPanels.partySelfLevel = selfRoster?.charLevel

  if (model.world.party.size === 0) {
    if (!hud.partyMembers || hud.partyMembers.length > 0) hud.partyMembers = []
    if (!hud.worldPanels.partyMembers || hud.worldPanels.partyMembers.length > 0) {
      hud.worldPanels.partyMembers = []
    }
    return 0
  }

  const prevPartyUiById = new Map<number, HudPrevPartyEntry>()
  const prevPartyEntries = hud.worldPanels.partyMembers as readonly (HudPrevPartyEntry | null | undefined)[] | undefined
  if (prevPartyEntries) {
    for (let i = 0; i < prevPartyEntries.length; i++) {
      const prevEntry = prevPartyEntries[i]
      const id = prevEntry?.unitId ?? prevEntry?.playerId
      if (typeof id === 'number' && id !== 0xffffffff && prevEntry) prevPartyUiById.set(id >>> 0, prevEntry)
    }
  }

  const partyList: NonNullable<HudManager['partyMembers']> = []
  const selfIdU32 = model.world.selfId >>> 0
  for (const rawMember of model.world.party.values()) {
    const m = rawMember as HudPartyMemberCompat
    const rawPid = m.unitId ?? m.playerId
    if (typeof rawPid !== 'number') continue
    const pid = rawPid >>> 0
    if (pid === 0xffffffff) continue
    if (hasSelfPlayer && pid === selfIdU32) continue
    const prevUi = prevPartyUiById.get(pid)
      const playerUnit = model.world.getUnit('player', pid)
      const prevValidName =
        typeof prevUi?.charName === 'string' &&
        prevUi.charName.length > 0 &&
        !prevUi.charName.startsWith('Player #')
          ? prevUi.charName
          : typeof prevUi?.name === 'string' &&
              prevUi.name.length > 0 &&
              !prevUi.name.startsWith('Player #')
            ? prevUi.name
            : undefined
      const resolvedDisplayName =
        model.world.getPlayerDisplayName(pid) ||
        m.displayName ||
        m.name ||
        m.charName ||
        playerUnit?.name ||
        prevValidName ||
        `Player #${pid}`
      const resolvedCharName =
        m.charName || m.name || playerUnit?.name || prevValidName || resolvedDisplayName
      const unitClass =
        playerUnit && playerUnit.classId >= 0 && playerUnit.classId <= 6
          ? playerUnit.classId
          : undefined
      const resolvedClass = m.charClass ?? unitClass ?? prevUi?.charClass ?? 0
      const unitLevel = playerUnit?.stats?.get(12)
      const resolvedLevel =
        m.level ??
        m.charLevel ??
        (unitLevel !== undefined && unitLevel > 0 ? unitLevel : undefined) ??
        prevUi?.charLevel ??
        prevUi?.level ??
        1
      // D2Client.dll 0x6FB26850 / 0x6FB4E120: preserve explicit `partyId === 0xffff` (including after
      // local hostile leave where `partyState === 1, partyId === 0xffff`) instead of rewriting to 1.
      const resolvedPartyId =
        m.partyId !== undefined
          ? m.partyId
          : (m.partyState === 'in_party' || m.relationship === 'in_party') && selfPartyId !== 0xffff
            ? selfPartyId
            : 0xffff
      let normalizedState: string
      if (typeof m.partyState === 'string' && m.partyState.length > 0) {
        normalizedState = m.partyState === 'hostile' ? 'none' : m.partyState
      } else if (typeof m.relationship === 'string' && m.relationship.length > 0) {
        normalizedState = m.relationship === 'hostile' ? 'none' : m.relationship
      } else if (m.partyState === 2 || m.partyState === 3) {
        normalizedState = 'invited_me'
      } else if (m.partyState === 4) {
        normalizedState = 'invited'
      } else if (m.partyState === 1) {
        normalizedState =
          selfPartyId !== 0xffff && resolvedPartyId === selfPartyId
            ? 'in_party'
            : 'none'
      } else if (m.partyState === 0) {
        normalizedState =
          selfPartyId !== 0xffff && resolvedPartyId === selfPartyId ? 'in_party' : 'none'
      } else {
        // D2Client.dll 0x6FB0BA90: another player in a DIFFERENT party is NOT 'in_party' when selfPartyId == 0xFFFF
        normalizedState =
          selfPartyId !== 0xffff && resolvedPartyId !== 0xffff && resolvedPartyId === selfPartyId
            ? 'in_party'
            : 'none'
      }
      const resolvedPartyState = normalizedState
      const resolvedRelationship = normalizedState
      const mx = m.x ?? playerUnit?.x ?? prevUi?.x ?? 0
      const my = m.y ?? playerUnit?.y ?? prevUi?.y ?? 0
      let resolvedAreaId = m.levelId ?? m.areaId ?? 0
      if (!resolvedAreaId || resolvedAreaId === 0) {
        if (mx > 0 || my > 0) {
          const roomArea = model.world.resolveAreaFromRevealedRooms(mx, my)
          if (roomArea > 0) {
            resolvedAreaId = roomArea
          }
        }
        if ((!resolvedAreaId || resolvedAreaId === 0) && playerUnit && model.world.areaId > 0) {
          resolvedAreaId = model.world.areaId
        }
        if (!resolvedAreaId || resolvedAreaId === 0) {
          resolvedAreaId = prevUi?.areaId ?? prevUi?.levelId ?? 0
        }
      }
      // D2Client.dll 0x6FAFFD90: directed relation flags self -> member (`roster+0x34`)
      const relMask: number =
        model.world.selfId !== 0 ? model.world.getPlayerRelationFlags(model.world.selfId, pid) : 0
      const incomingRelMask: number =
        model.world.selfId !== 0 ? model.world.getPlayerRelationFlags(pid, model.world.selfId) : 0
      // Drive directly from roster fields / directed relation mask (no sticky-true prevUi fallback,
      // and do not fold `m.ignored` into `squelchedFlag` per D2Client.dll 0x6FB4DD80 / 0x6FB4DDD0).
      const lootFlag = Boolean(m.lootPermit ?? m.lootAllowed ?? (relMask & 0x01) !== 0)
      const mutedFlag = Boolean(m.muted ?? (relMask & 0x02) !== 0)
      const squelchedFlag = Boolean(m.squelched ?? (relMask & 0x04) !== 0)
      partyList.push({
        unitId: pid,
        playerId: pid,
        name: resolvedDisplayName,
        displayName: resolvedDisplayName,
        charName: resolvedCharName,
        killCount: m.killCount ?? 0,
        charClass: resolvedClass,
        portraitIcon: resolvePlayerClassPortraitIcon(resolvedClass),
        level: resolvedLevel,
        charLevel: resolvedLevel,
        partyId: resolvedPartyId,
        relationship: resolvedRelationship,
        partyState: resolvedPartyState,
        // Relation bit 8 of the local player towards this member (D2Client.dll 0x6FB4E56D..0x6FB4E573).
        hostile: (relMask & 0x08) !== 0,
        // Incoming relation bit 8 (member -> local player), used for row red color (D2Client.dll 0x6FB268B8..0x6FB268FA).
        incomingHostile: (incomingRelMask & 0x08) !== 0,
        // Incoming relation bit 1 (member -> local player), used for HC name-hover loot line (D2Client.dll 0x6FB26518).
        incomingLootPermit: (incomingRelMask & 0x01) !== 0,
        lootPermit: lootFlag,
        lootAllowed: lootFlag,
        muted: mutedFlag,
        squelched: squelchedFlag,
        ignored: squelchedFlag,
        lifePct: m.lifePct ?? 100,
        areaId: resolvedAreaId,
        levelId: resolvedAreaId,
        x: mx,
        y: my,
      })
  }
  hud.partyMembers = partyList
  hud.worldPanels.partyMembers = partyList
  return partyList.length
}
