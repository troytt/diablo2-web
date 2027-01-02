/**
 * Hovered item tooltip refresh and hovered monster target plaque synchronization.
 */

import { isTownLevel } from '../../../common/world/scene-population.ts'
import { getMonsterKindByHcIdx } from '../../../common/units/monsters-data.ts'
import { MONSTATS_113C_ROWS } from '../../../common/units/monstats-113c-data.ts'
import { isTownNpcHcIdx } from '../../../common/units/npc-table.ts'
import {
  resolvePlayerClassTokenForUnit,
  shouldMinionSkinApply,
} from '../../../common/units/character-skin.ts'
import { lookupTbl } from '../../i18n/lang.ts'
import {
  computeMonsterHoverCombatStats113c,
  shouldTrackDefenseMonster113c,
  shouldTrackHoveredMonster113c,
} from '../character-sheet-helpers.ts'
import type { HudManager } from '../../ui/hud-manager.ts'
import type { UiInventoryItem } from '../../ui/inventory.ts'
import { clientUnitToMonsterTargetInfo } from '../hud-item-adapter.ts'
import type { HudModelContext, HudUnitCompat } from '../hud-model-context.ts'
import { readHudLangCompat } from './sync-shared.ts'

export function refreshHoveredItemsImpl(hud: HudManager): void {
  const findFreshUiItem = (prevItem: UiInventoryItem): UiInventoryItem | null => {
    const prevId = String(prevItem.id)
    const prevServerId = (prevItem as { serverId?: number }).serverId
    const matchId = (cand: UiInventoryItem): boolean => {
      if (String(cand.id) === prevId) return true
      const candSid = (cand as { serverId?: number }).serverId
      return prevServerId !== undefined && candSid !== undefined && candSid === prevServerId
    }
    const rawPrev = prevItem.rawItem as
      | { gridX?: number; gridY?: number; x?: number; y?: number; storePage?: number; container?: string }
      | undefined
    const isShopItem = rawPrev?.container === 'shop' || prevItem.buyCost !== undefined
    if (isShopItem) {
      for (const p of hud.worldPanels.getActiveVendorPlacements()) {
        if (matchId(p.item)) return p.item
      }
      return null
    }
    for (const p of hud.inventory.gridItems) {
      if (matchId(p.item)) return p.item
    }
    for (const eq of Object.values(hud.inventory.equipped)) {
      if (eq && typeof eq === 'object' && matchId(eq)) return eq
    }
    if (hud.inventory.swapWeapons.weapon1 && matchId(hud.inventory.swapWeapons.weapon1)) {
      return hud.inventory.swapWeapons.weapon1
    }
    if (hud.inventory.swapWeapons.weapon2 && matchId(hud.inventory.swapWeapons.weapon2)) {
      return hud.inventory.swapWeapons.weapon2
    }
    if (hud.worldPanels.merc?.equipped) {
      for (const eq of Object.values(
        hud.worldPanels.merc.equipped as Record<string, UiInventoryItem | null | undefined>,
      )) {
        if (eq && typeof eq === 'object' && matchId(eq)) return eq
      }
    }
    if (hud.worldPanels.merc?.equipment) {
      for (const eq of Object.values(
        hud.worldPanels.merc.equipment as Record<string, UiInventoryItem | null | undefined>,
      )) {
        if (eq && typeof eq === 'object' && matchId(eq)) return eq
      }
    }
    for (const p of hud.worldPanels.stashItems) {
      if (matchId(p.item)) return p.item
    }
    for (const p of hud.worldPanels.cubeItems) {
      if (matchId(p.item)) return p.item
    }
    for (const p of hud.worldPanels.getActiveVendorPlacements()) {
      if (matchId(p.item)) return p.item
    }
    const prevCol = rawPrev?.gridX ?? rawPrev?.x
    const prevRow = rawPrev?.gridY ?? rawPrev?.y
    if (typeof prevCol === 'number' && typeof prevRow === 'number') {
      const list =
        rawPrev?.container === 'stash' || rawPrev?.storePage === 5
          ? hud.worldPanels.stashItems
          : rawPrev?.container === 'cube' || rawPrev?.storePage === 4
            ? hud.worldPanels.cubeItems
            : hud.inventory.gridItems
      const slotMatch = list.find(
        (p) => p.col === prevCol && p.row === prevRow && p.item.code === prevItem.code,
      )
      if (slotMatch) return slotMatch.item
    }
    return null
  }
  if (hud.inventory.hoveredItem) {
    const fresh = findFreshUiItem(hud.inventory.hoveredItem.item)
    if (fresh) {
      hud.inventory.hoveredItem = { ...hud.inventory.hoveredItem, item: fresh }
    }
  }
  if (hud.worldPanels.hoveredVendorItem) {
    const fresh = findFreshUiItem(hud.worldPanels.hoveredVendorItem.item)
    if (fresh) {
      hud.worldPanels.hoveredVendorItem = { ...hud.worldPanels.hoveredVendorItem, item: fresh }
    }
  }
  if (hud.worldPanels.hoveredStashItem) {
    const fresh = findFreshUiItem(hud.worldPanels.hoveredStashItem.item)
    if (fresh) {
      hud.worldPanels.hoveredStashItem = { ...hud.worldPanels.hoveredStashItem, item: fresh }
    }
  }
  if (hud.worldPanels.hoveredCubeItem) {
    const fresh = findFreshUiItem(hud.worldPanels.hoveredCubeItem.item)
    if (fresh) {
      hud.worldPanels.hoveredCubeItem = { ...hud.worldPanels.hoveredCubeItem, item: fresh }
    }
  }
  if (hud.worldPanels.hoveredMercItem) {
    const fresh = findFreshUiItem(hud.worldPanels.hoveredMercItem.item)
    if (fresh) {
      hud.worldPanels.hoveredMercItem = { ...hud.worldPanels.hoveredMercItem, item: fresh }
    }
  }
  if (hud.worldPanels.hoveredQuestRewardItem) {
    const fresh =
      findFreshUiItem(hud.worldPanels.hoveredQuestRewardItem.item) ??
      (hud.worldPanels.questRewardItem &&
      hud.worldPanels.questRewardItem.id === hud.worldPanels.hoveredQuestRewardItem.item.id
        ? hud.worldPanels.questRewardItem
        : null)
    if (fresh) {
      hud.worldPanels.hoveredQuestRewardItem = {
        ...hud.worldPanels.hoveredQuestRewardItem,
        item: fresh,
      }
    }
  }
  const wpAny = hud.worldPanels as {
    hoveredItem?: { item: UiInventoryItem; x: number; y: number } | null
  }
  if (wpAny.hoveredItem) {
    const fresh = findFreshUiItem(wpAny.hoveredItem.item)
    if (fresh) {
      wpAny.hoveredItem = { ...wpAny.hoveredItem, item: fresh }
    }
  }
}

export function syncHoveredMonsterTargetImpl(model: HudModelContext): void {
  const hud = model.hudManager
  if (!hud) return
  if (model.hoveredMonsterId === null) {
    hud.targetMonster = null
    hud.worldPanels.hoveredMonster = null
    return
  }
  const unit = model.world.getUnit('monster', model.hoveredMonsterId)
  // D2Client.dll 0x6FB70986..0x6FB70ABD: dead monster corpses (mode === 12) show a red hover bar outside town.
  const isCorpse = Boolean(unit && unit.mode === 12 && !isTownLevel(model.world.areaId))
  if (
    !unit ||
    unit.isNpc ||
    isTownNpcHcIdx(unit.classId) ||
    ((unit.flags ?? 0) & 0x200000) !== 0 ||
    (!isCorpse && (unit.lifePct <= 0 || unit.mode === 0 || unit.mode === 12))
  ) {
    hud.targetMonster = null
    hud.worldPanels.hoveredMonster = null
    return
  }
  // D2Client.dll 0x6FB01A2A..0x6FB01A75: update [0x6FBA2188] (last hovered) and [0x6FBA218C] (last defense),
  // and immediately refresh characterSheet.attrs so Defense/AR tooltips do not read stale monster stats.
  if (!isCorpse && shouldTrackHoveredMonster113c(unit.classId)) {
    const hoverChanged = model.lastHoveredMonsterClassId !== unit.classId
    model.lastHoveredMonsterClassId = unit.classId
    const trackDef = shouldTrackDefenseMonster113c(unit.classId)
    const defChanged = trackDef && model.lastDefenseMonsterClassId !== unit.classId
    if (trackDef) {
      model.lastDefenseMonsterClassId = unit.classId
    }
    const sheetAttrs = (hud.charSheet ?? (hud as { characterSheet?: HudManager['charSheet'] }).characterSheet)?.attrs
    if ((hoverChanged || defChanged) && sheetAttrs) {
      const sheetLang = hud.lang === 'ENG' ? 'ENG' : 'CHI'
      const monOpts = {
        expansion: model.world.expansion !== false,
        ladder: Boolean(model.world.ladder),
        gameType: model.world.gameType,
      }
      if (hoverChanged) {
        const hs = computeMonsterHoverCombatStats113c(unit.classId, model.world.difficulty, monOpts)
        const monRow = MONSTATS_113C_ROWS[unit.classId]
        sheetAttrs.lastMonsterClassId = unit.classId
        sheetAttrs.lastMonsterIsDemon = Boolean(monRow?.isDemon)
        sheetAttrs.lastMonsterIsUndead = Boolean(monRow?.isLUndead || monRow?.isHUndead)
        const uAny = unit as HudUnitCompat
        const isMercUnit = Boolean(
          uAny.isHireling || uAny.isMerc || (model.world.merc && unit.id === model.world.merc.mercId),
        )
        sheetAttrs.lastMonsterIsMerc = isMercUnit
        sheetAttrs.lastMonsterIsBossOrUnique = Boolean(
          monRow?.boss ||
            monRow?.primeevil ||
            isMercUnit ||
            uAny.isUnique ||
            uAny.isChampion ||
            uAny.isSuperUnique ||
            (typeof uAny.monsterTypeFlags === 'number' && (uAny.monsterTypeFlags & 0x0a) !== 0),
        )
        sheetAttrs.lastMonsterIsPlayer = false
        sheetAttrs.lastMonsterIsRunning = false
        if (hs) {
          sheetAttrs.lastMonsterName = lookupTbl(hs.nameKey, sheetLang) ?? ''
          sheetAttrs.lastMonsterLevel = hs.level
          sheetAttrs.lastMonsterDefense = hs.defense
        }
      }
      if (defChanged) {
        const ds = computeMonsterHoverCombatStats113c(unit.classId, model.world.difficulty, monOpts)
        sheetAttrs.lastDefenseMonsterClassId = unit.classId
        if (ds) {
          sheetAttrs.lastDefenseMonsterName = lookupTbl(ds.nameKey, sheetLang) ?? ''
          sheetAttrs.lastDefenseMonsterLevel = ds.level
          sheetAttrs.lastMonsterAttackRating = ds.attackRating
        }
      }
    }
  }
  let customMinionName: { readonly zh: string; readonly en: string } | undefined
  const skinService = model.skinService
  const skinCfg = skinService ? skinService.getConfig() : null
  if (skinService && skinCfg && skinCfg.enabled && skinCfg.minionsEnabled && !unit.states.has(96)) {
    const petState = model.world.pets?.get?.(unit.id)
    const resolvedOwnerType = unit.ownerType ?? (petState ? 'player' : undefined)
    const resolvedOwnerId = unit.ownerId ?? petState?.ownerId
    const selfId: number | undefined =
      model.world.selfId > 0 ? model.world.selfId : petState?.ownerId
    let ownerClassTok = null
    if (resolvedOwnerType === 'player' && typeof resolvedOwnerId === 'number' && resolvedOwnerId > 0) {
      if (selfId !== undefined && resolvedOwnerId === selfId && typeof model.world.self?.charClass === 'number') {
        ownerClassTok = resolvePlayerClassTokenForUnit(model.world.self.charClass, '')
      } else {
        const ownerPlayer = model.world.getUnit?.('player', resolvedOwnerId)
        if (ownerPlayer) {
          ownerClassTok = resolvePlayerClassTokenForUnit(ownerPlayer.classId, '')
        }
      }
    }
    const match = shouldMinionSkinApply({
      config: skinCfg,
      monsterClassId: unit.classId,
      ownerType: resolvedOwnerType,
      ownerId: resolvedOwnerId,
      localPlayerId: selfId,
      ownerClassToken: ownerClassTok,
      isRevive: false,
    })
    if (match) {
      const minionSpec = skinService.getSelectedMinionSpec(match.ownerClassToken, match.minionKey)
      if (minionSpec) {
        customMinionName = minionSpec.name
      }
    }
  }

  // D2Client.dll 0x6fb708a3..0x6fb708c4: skip town NPCs, non-killable units, and empty NameStr
  // (Skinned player summons have `MonStats.inTown = 1` so they can walk in town; allow them when skinned.)
  const kind = getMonsterKindByHcIdx(unit.classId, model.world.difficulty)
  if (
    kind &&
    ((kind.inTown && !customMinionName) || kind.npc || kind.interact || !kind.killable || !kind.nameKey)
  ) {
    hud.targetMonster = null
    hud.worldPanels.hoveredMonster = null
    return
  }
  let targetInfo = clientUnitToMonsterTargetInfo(unit, model.world.difficulty)
  if (customMinionName) {
    const isChi = hud.lang === 'CHI' || readHudLangCompat(hud)._lang === 'CHI'
    targetInfo = {
      ...targetInfo,
      name: isChi ? customMinionName.zh : customMinionName.en,
      customDisplayName: customMinionName,
    }
  }
  hud.targetMonster = targetInfo
  hud.worldPanels.hoveredMonster = hud.targetMonster
}
