/**
 * `HudModel` dirty-mask coalescing, world-change subscription dispatch, HUD callback
 * binding, attach/dispose lifecycle, snapshot building, and panel toggles.
 *
 * Preserves Rule 15: zero upward value imports from `ui-model/`.
 */

import { decideUiOpen113c, UI_113C } from '../../../common/ui/ui-policy-113c.ts'
import type { TownNpcServiceDescriptor } from '../../../common/units/npc-table.ts'
import type { ServerEvent } from '../../../netproto/index.ts'
import type { HudManager } from '../../ui/hud-manager.ts'
import { aggregateUnit } from '../../world/stat-engine.ts'
import { D2StatId } from '../../world/stat-list.ts'
import {
  ackQuestAnimationImpl,
  flushQuestAnimationsImpl,
  priorityQuestIndexImpl,
} from '../hud-command-actions.ts'
import { resolveClassCode } from '../hud-item-adapter.ts'
import type {
  HudManagerCallbacksCompat,
  HudNpcSpeechCompat,
} from '../hud-model-context.ts'
import type {
  HudModelHostContext,
  HudModelSnapshot,
} from './hud-model-host-context.ts'

export const HUD_DIRTY_NONE = 0
export const HUD_DIRTY_VITALS = 1 << 0
export const HUD_DIRTY_TARGET = 1 << 1
export const HUD_DIRTY_MERC = 1 << 2
export const HUD_DIRTY_PETS = 1 << 3
export const HUD_DIRTY_CONTAINERS = 1 << 4
export const HUD_DIRTY_COMBAT = 1 << 5
export const HUD_DIRTY_SKILLS = 1 << 6
export const HUD_DIRTY_PARTY = 1 << 7
export const HUD_DIRTY_FULL = 1 << 8

export function handleHudModelWorldChange(host: HudModelHostContext, ev: ServerEvent): void {
    host.applyQuestEventToPlayerQuests(ev)
    host.handleAutoPartyEvent(ev)
    if (host.suppressAutoSync) {
      return
    }
    if (ev.type === 'OpenUi' && ev.uiId === 4) {
      host.clearArtisanWaitState()
      return
    }
    // D2Client.dll 0x6FB50300 -> 0x6FB502D4: S2C 0x58 actions 6 & 7 unconditionally close UI 0x0E +
    // Inventory UI 0x01 and cancel NPC interaction (C2S 0x30) regardless of unitType padding.
    if (ev.type === 'OpenUi' && (ev.uiId === 6 || ev.uiId === 7)) {
      host.completeArtisanUi(ev.uiId, host.pendingArtisanConfirmNpcId ?? ev.unitId)
      return
    }
    if (host.inSyncBatch) {
      if (host.isFastPathMonsterEvent(ev)) {
        host.markDirty(HUD_DIRTY_TARGET, host.extractEventUnitId(ev))
      } else {
        const mercPetKind = host.isFastPathMercOrPetEvent(ev)
        if (mercPetKind !== null) {
          host.markDirty(mercPetKind === 'merc' ? HUD_DIRTY_MERC : HUD_DIRTY_PETS)
        } else if (host.isFastPathVitalsEvent(ev)) {
          host.markDirty(HUD_DIRTY_VITALS)
        } else {
          host.markDirty(HUD_DIRTY_FULL)
        }
      }
      return
    }
    if (host.isFastPathMonsterEvent(ev)) {
      host.syncTargetMonsterFromWorld(ev)
    } else if (host.isFastPathMercOrPetEvent(ev) !== null) {
      host.syncMercAndPetsFromWorld()
    } else if (host.isFastPathVitalsEvent(ev)) {
      host.syncVitalsFromWorld()
    } else {
      host.syncFromWorld()
    }
}

/**
 * Fast O(1) update of player vitals (HP/Mana/Stamina globes, regen percentages, and active states)
 * without rebuilding containers, character sheet, or skill tree (#940).
 */
export function extractHudEventUnitId(ev: unknown): number | null {
  if (!ev || typeof ev !== 'object') return null
  const e = ev as {
    readonly id?: number | undefined
    readonly unitId?: number | undefined
    readonly npcId?: number | undefined
    readonly npcUnitId?: number | undefined
    readonly unit?: { readonly id?: number | undefined } | undefined
  }
  const id = e.id ?? e.unitId ?? e.npcId ?? e.npcUnitId ?? e.unit?.id
  return typeof id === 'number' && Number.isFinite(id) ? id : null
}

/** Mark granular HUD dirty bits for deferred coalesced flush (or immediate flush via `flushPendingHudSync`). */
export function markHudModelDirty(host: HudModelHostContext, mask: number, targetEventId?: number | null): void {
  if (mask === 0) return
  if ((mask & HUD_DIRTY_TARGET) !== 0) {
    if (targetEventId === undefined || targetEventId === null) {
      host.pendingTargetAll = true
    } else if (host.hoveredMonsterId === null || targetEventId !== host.hoveredMonsterId) {
      mask &= ~HUD_DIRTY_TARGET
      if (mask === 0) return
    } else if (host.pendingTargetEventId === null || host.pendingTargetEventId === targetEventId) {
      host.pendingTargetEventId = targetEventId
    } else {
      host.pendingTargetAll = true
    }
  }
  host.pendingDirtyMask |= mask
}

/** Immediately apply any accumulated dirty HUD sync bits (no-op when clean). */
export function flushHudModelPendingSync(host: HudModelHostContext): void {
  const mask = host.pendingDirtyMask
  if (mask === 0) return
  const targetAll = host.pendingTargetAll
  const targetId = host.pendingTargetEventId
  host.pendingDirtyMask = 0
  host.pendingTargetAll = false
  host.pendingTargetEventId = null
  if (
    (mask &
      (HUD_DIRTY_FULL |
        HUD_DIRTY_CONTAINERS |
        HUD_DIRTY_COMBAT |
        HUD_DIRTY_SKILLS |
        HUD_DIRTY_PARTY)) !==
    0
  ) {
    host.syncFromWorld()
    return
  }
  if ((mask & HUD_DIRTY_VITALS) !== 0) {
    host.syncVitalsFromWorld()
  }
  if ((mask & (HUD_DIRTY_MERC | HUD_DIRTY_PETS)) !== 0) {
    host.syncMercAndPetsFromWorld()
  }
  if ((mask & HUD_DIRTY_TARGET) !== 0) {
    host.syncTargetMonsterFromWorld(targetAll ? undefined : targetId)
  }
}

export function bindHudModelCallbacks(host: HudModelHostContext, hud: HudManager): void {
  host.boundHudInstance = hud
  hud.commandSink = host
  hud.resolveGroundItem = (unitId) => host.world.containers.ground.get(unitId)
  hud.resolveBuild = () => ({
    classIndex: host.world.self.charClass ?? -1,
    level: host.world.self.level,
    skillPoints: new Map([...host.world.self.skillEntries.values()].map((s) => [s.skillId, s.baseLevel ?? s.level])),
  })
  hud.questAlert = host.world.questLog
  if (host.uiSound) {
    const forwardSound = (soundId: number) => {
      if (typeof soundId === 'number') {
        host.uiSound?.(soundId)
      }
    }
    hud.onPlayUiSound = forwardSound
    hud.worldPanels.onPlayUiSound = forwardSound
  }
  hud.hotkeys.onSelectSkill = (side, skillId) => {
    host.selectSkill(side, skillId)
  }
  hud.hotkeys.onAssignHotkey = (slot, side, skillId, itemId) => {
    host.assignSkillHotkey(slot, side, skillId, itemId)
  }
  hud.onWeaponSwitch = () => {
    host.swapWeapons()
  }
  hud.onMercEquipSlotClick = (slot: number) => host.mercItem(slot)
  hud.onHireMercClick = (npcId: number, mercId: number) =>
    host.hireMerc(
      npcId ||
        host.world.npcInteraction.npcId ||
        hud.worldPanels.activeNpcId ||
        hud.worldPanels.vendorNpcId ||
        0,
      mercId,
    )
  hud.onPartyActionClick = (action: number, targetPlayerId: number) =>
    host.partyAction(action, targetPlayerId)
  hud.onHostileToggleClick = (targetPlayerId: number, hostile: boolean, button?: number) =>
    host.setHostile(targetPlayerId, hostile, button)
  hud.onSquelchToggle = (targetPlayerId: number, squelched: boolean) => {
    host.world.setPlayerSquelched(targetPlayerId, squelched)
    host.notifySquelchToBncs(targetPlayerId, squelched)
    host.syncFromWorld()
  }
  hud.onIgnoreToggle = (targetPlayerId: number, ignored: boolean) => {
    host.world.setPlayerIgnored(targetPlayerId, ignored)
    host.syncFromWorld()
  }
  hud.onClearMessages = () => {
    host.world.clearMessageLog()
    host.syncFromWorld()
  }
  hud.onTradeButtonClick = (buttonId: number, complement?: number) =>
    host.clickButton(buttonId, complement ?? 0)
  hud.onConfirmQuestRewardClick = (itemId: number, npcId?: number) =>
    host.confirmQuestReward(itemId, npcId)
  const wp = hud.worldPanels
  wp.onQuestActTabSelected = (act0: number) =>
    host.world.questLog.selectActTab(
      act0,
      () => host.firstActiveQuestIndex(act0),
      () => priorityQuestIndexImpl(host, act0),
    )
  wp.onFlushQuestAnimations = (act0: number) => flushQuestAnimationsImpl(host, act0)
  wp.onQuestAnimationAck = (fidx: number) => ackQuestAnimationImpl(host, fidx)
  wp.onQuestSlotSelected = (act0: number, slot: number) =>
    host.world.questLog.rememberSelection(act0, slot)
  wp.onQuestMessage = (npcId: number, messageId = 0) => host.questMessage(npcId, messageId)
  wp.onReplayQuestSpeech = (speechKey: string) => host.replayQuestSpeech(speechKey)
  wp.onNpcEntityAction = (action: number, npcId: number, complement?: number) =>
    host.npcEntityAction(action, npcId, complement ?? 0)
  wp.onNpcCancel = (npcId?: number) => host.cancelNpcSession(npcId)
  wp.onHireMerc = (npcId: number, mercId: number) =>
    host.hireMerc(
      npcId ||
        host.world.npcInteraction.npcId ||
        wp.activeNpcId ||
        wp.vendorNpcId ||
        0,
      mercId,
    )
  wp.onResurrectMerc = (npcId?: number) => host.resurrectMerc(npcId)
  wp.onMercItem = (slot: number) => host.mercItem(slot)
  wp.onPartyAction = (action: number, targetPlayerId: number) => host.partyAction(action, targetPlayerId)
  wp.onHostile = (targetPlayerId: number, hostile: boolean, button?: number) =>
    host.setHostile(targetPlayerId, hostile, button)
  wp.onSetHostile = (targetPlayerId: number, hostile: boolean, button?: number) =>
    host.setHostile(targetPlayerId, hostile, button)
  wp.onSquelchToggle = (targetPlayerId: number, squelched: boolean) => {
    host.world.setPlayerSquelched(targetPlayerId, squelched)
    host.notifySquelchToBncs(targetPlayerId, squelched)
    host.syncFromWorld()
  }
  wp.onIgnoreToggle = (targetPlayerId: number, ignored: boolean) => {
    host.world.setPlayerIgnored(targetPlayerId, ignored)
    host.syncFromWorld()
  }
  wp.onClearMessages = () => {
    host.world.clearMessageLog()
    host.syncFromWorld()
  }
  wp.onClickButton = (buttonId: number, complement?: number) => host.clickButton(buttonId, complement ?? 0)
  wp.onConfirmQuestReward = (itemId: number, npcId?: number) =>
    host.confirmQuestReward(itemId, typeof npcId === 'number' ? npcId : undefined)
  wp.onMercEquipSlotClick = (slot: number) => host.mercItem(slot)
  wp.onHireMercClick = (npcId: number, mercId: number) =>
    host.hireMerc(
      npcId ||
        (host.world.npcInteraction.npcId ?? 0) ||
        wp.activeNpcId ||
        wp.vendorNpcId ||
        0,
      mercId,
    )
  wp.onPartyActionClick = (action: number, targetPlayerId: number) =>
    host.partyAction(action, targetPlayerId)
  wp.onHostileToggleClick = (targetPlayerId: number, hostile: boolean, button?: number) =>
    host.setHostile(targetPlayerId, hostile, button)
  wp.onTradeButtonClick = (buttonId: number, complement = 0) =>
    host.clickButton(buttonId, complement)
  wp.onConfirmQuestRewardClick = (itemId: number, npcIdOrPanel?: number | string) =>
    host.confirmQuestReward(
      itemId,
      typeof npcIdOrPanel === 'number' ? npcIdOrPanel : undefined,
    )
  wp.onNpcMenuAction = (actionId: string, npcId?: number, descriptor?: TownNpcServiceDescriptor) =>
    host.handleNpcMenuAction(actionId, npcId, descriptor)
  wp.onCloseNpcPanel = () => host.closeActiveNpcPanel()
  wp.resolveNpcScreenPosition = (npcId: number) => host.resolveNpcScreenPosition(npcId, hud)
}

/**
 * Detach the world listener when disposing the session.
 */
export function disposeHudModel(host: HudModelHostContext): void {
  if (host.hudManager?.commandSink === host) {
    host.hudManager.commandSink = null
    host.hudManager.questAlert = null
    host.hudManager.onPlayUiSound = undefined
    host.hudManager.worldPanels.onPlayUiSound = null
  }
  host.boundHudInstance = null
  host.lastSyncedHudRef = null
  host.cachedMercEquipped = null
  host.cachedMercEquipment = null
  host.pendingSkillBatch = null
  if (host.hudManager) {
    host.hudManager.skillTree.pendingAllocationLock = false
  }
  host.lastTickNowMs = null
  host.uiItemCacheById.clear()
  if (host.unsubWorld) {
    host.unsubWorld()
    host.unsubWorld = null
  }
}

/**
 * Bind or replace the active `HudManager` instance and synchronize immediately.
 */
export function attachHudModelManager(host: HudModelHostContext, hudManager: HudManager | null): void {
  if (host.hudManager && host.hudManager !== hudManager && host.hudManager.commandSink === host) {
    host.hudManager.commandSink = null
    host.hudManager.questAlert = null
    host.hudManager.onPlayUiSound = undefined
    host.hudManager.worldPanels.onPlayUiSound = null
  }
  if (host.hudManager !== hudManager) {
    host.boundHudInstance = null
  }
  host.hudManager = hudManager
  if (hudManager) {
    host.bindHudCallbacks(hudManager)
    hudManager.escapeMenuOpen = host.escapeMenuOpen
    host.syncFromWorld()
  }
}

/**
 * Build a pure snapshot of the HUD state derived from `ClientWorld`.
 */
export function buildHudModelSnapshot(host: HudModelHostContext): HudModelSnapshot {
  const self = host.world.self
  const stats = self.stats
  const classCode = self.charClass === null ? null : resolveClassCode(self.charClass)

  const invItems = [...host.world.containers.inventory.values()]
  const eqItems = [...host.world.containers.equipment.values()]
  const beltItems = [...host.world.containers.belt.values()]
  const stashItems = [...host.world.containers.stash.values()]
  const cubeItems = [...host.world.containers.cube.values()]
  const cursorItem = host.world.containers.cursor
  const leftPanel = (host.hudManager?.leftPanel ?? 'none') as string
  const rightPanel = (host.hudManager?.rightPanel ?? 'none') as string
  const escapeMenuOpen = host.hudManager ? host.hudManager.escapeMenuOpen : host.escapeMenuOpen
  host.escapeMenuOpen = escapeMenuOpen

  let snapMaxHp = self.maxLife
  let snapMaxMana = self.maxMana
  let snapMaxStamina = self.maxStamina
  if (host.hudManager && host.hudManager.maxHp > 0) {
    snapMaxHp = host.hudManager.maxHp
    snapMaxMana = host.hudManager.maxMana
    snapMaxStamina = host.hudManager.maxStamina
  } else if (self.charClass !== null) {
    const selfDeactivated =
      host.world.selfId !== 0
        ? host.world.getUnit('player', host.world.selfId)?.deactivatedItemIds
        : undefined
    const agg = aggregateUnit({
      kind: 'player',
      stats: self.stats,
      level: self.level > 0 ? self.level : undefined,
      activeStates: self.states,
      classId: self.charClass,
      hardSkillLevels: self.skills,
      containers: host.world.containers,
      deactivatedItemIds: selfDeactivated,
    })
    const baseHp = agg.base(7)
    snapMaxHp =
      baseHp > 0
        ? Math.max(1, Math.floor(agg.total(7) / 256))
        : self.maxLife + Math.max(0, Math.floor(agg.total(7) / 256))
    const baseMana = agg.base(9)
    snapMaxMana =
      baseMana > 0
        ? Math.max(0, Math.floor(agg.total(9) / 256))
        : self.maxMana + Math.max(0, Math.floor(agg.total(9) / 256))
    const baseStam = agg.base(11)
    snapMaxStamina =
      baseStam > 0
        ? Math.max(0, Math.floor(agg.total(11) / 256))
        : self.maxStamina + Math.max(0, Math.floor(agg.total(11) / 256))
  }

  return {
    charName: self.name,
    charClass: self.charClass,
    classCode,
    level: self.level,
    xp: self.experience,
    hp: snapMaxHp > 0 ? Math.max(0, Math.min(snapMaxHp, self.life)) : self.life,
    maxHp: snapMaxHp,
    mana: snapMaxMana > 0 ? Math.max(0, Math.min(snapMaxMana, self.mana)) : self.mana,
    maxMana: snapMaxMana,
    stamina: snapMaxStamina > 0 ? Math.max(0, Math.min(snapMaxStamina, self.stamina)) : self.stamina,
    maxStamina: snapMaxStamina,
    str: stats.get(D2StatId.Strength),
    dex: stats.get(D2StatId.Dexterity),
    vit: stats.get(D2StatId.Vitality),
    ene: stats.get(D2StatId.Energy),
    statPoints: stats.get(D2StatId.StatPts),
    skillPoints: stats.get(D2StatId.NewSkills),
    gold: stats.get(D2StatId.Gold),
    stashGold: stats.get(D2StatId.GoldBank),
    leftSkillId: self.leftSkill,
    rightSkillId: self.rightSkill,
    isRunning: host.hudManager
      ? host.hudManager.isRunning
      : host.predictor
        ? typeof host.predictor.x === 'number'
          ? host.predictor.isRunning
          : host.predictor.getSnapshot().running
        : true,
    weaponSet: self.weaponSet,
    inventoryCount: invItems.length,
    equippedCount: eqItems.length,
    beltCount: beltItems.length,
    stashCount: stashItems.length,
    cubeCount: cubeItems.length,
    cursorItemId: cursorItem ? cursorItem.id : null,
    unlockedWaypoints: [...host.world.waypoints].sort((a, b) => a - b),
    arenaFlags: host.world.arenaFlags,
    portalFlags: host.world.portalFlags,
    panels: {
      inventory: rightPanel === 'inv' || rightPanel === 'inventory',
      inv: rightPanel === 'inv' || rightPanel === 'inventory',
      skill: rightPanel === 'skill',
      skillTree: rightPanel === 'skill',
      char: leftPanel === 'char',
      character: leftPanel === 'char',
      quest: leftPanel === 'quest',
      questLog: leftPanel === 'quest',
      waypoint: leftPanel === 'waypoint',
      party: leftPanel === 'party' || leftPanel === 'waypoint',
      merc: leftPanel === 'merc',
      msg: leftPanel === 'msg',
      messageLog: leftPanel === 'msg',
      hire: leftPanel === 'hire',
      trade: leftPanel === 'trade',
      imbue: leftPanel === 'imbue',
      add_sockets: leftPanel === 'add_sockets',
      personalize: leftPanel === 'personalize',
      stash: leftPanel === 'stash',
      cube: leftPanel === 'cube',
      vendor: leftPanel === 'vendor',
      automap: host.automap ? host.automap.getMode() !== 'off' : false,
      escapeMenu: escapeMenuOpen,
    },
  }
}

/**
 * Toggle a left or right HUD panel (`inventory`, `character`, `skillTree`, `quest`/`questLog`,
 * `waypoint`/`party`, `merc`, `msg`/`messageLog`, `automap`, `escapeMenu`).
 */
export function toggleHudModelPanel(host: HudModelHostContext, panel: string): boolean {
  host.flushPendingHudSync()
  if (panel === 'escapeMenu') {
    if (host.hudManager) {
      host.escapeMenuOpen = host.hudManager.toggleEscapeMenu()
      return host.escapeMenuOpen
    }
    host.escapeMenuOpen = !host.escapeMenuOpen
    return host.escapeMenuOpen
  }
  if (panel === 'automap') {
    host.toggleAutomap()
    return host.automap ? host.automap.getMode() !== 'off' : false
  }
  if (!host.hudManager) return false
  switch (panel) {
    case 'inventory':
    case 'inv':
      host.hudManager.toggleRightPanel('inv')
      return host.hudManager.rightPanel === 'inv'
    case 'skill':
    case 'skillTree':
      host.hudManager.toggleRightPanel('skill')
      return host.hudManager.rightPanel === 'skill'
    case 'char':
    case 'character':
      host.hudManager.toggleLeftPanel('char')
      if (host.hudManager.leftPanel === 'char') {
        host.flushDeferredCombatStats()
      }
      return host.hudManager.leftPanel === 'char'
    case 'quest':
    case 'questLog':
      host.hudManager.toggleLeftPanel('quest')
      return host.hudManager.leftPanel === 'quest'
    case 'waypoint':
      host.hudManager.toggleLeftPanel('waypoint')
      return host.hudManager.leftPanel === 'waypoint'
    case 'party':
      host.hudManager.toggleLeftPanel('party')
      return host.hudManager.leftPanel === 'party'
    case 'merc':
      // D2Client.dll 0x6FAEAEE0: hireling screen UI[0x24] requires bExpansion ([0x6FBC9854] != 0)
      // in addition to a living petType-7 mercenary.
      if (host.world.expansion === false || !host.world.merc || host.world.merc.isDead) {
        if (host.hudManager.leftPanel === 'merc') {
          host.hudManager.leftPanel = 'none'
        }
        return false
      }
      host.hudManager.toggleLeftPanel('merc')
      return host.hudManager.leftPanel === 'merc'
    case 'msg':
    case 'messageLog':
      host.hudManager.toggleLeftPanel('msg')
      return (host.hudManager.leftPanel as string) === 'msg'
    default:
      return false
  }
}

export function closeAllHudModelPanels(
  host: HudModelHostContext,
  options?: {
    readonly closeAutomap?: boolean | undefined
    readonly setUiArg?: boolean | undefined
  },
): boolean {
  // D2Client.dll 0x6FB4FD70..0x6FB4FD82 (`UI_CloseItemAccept`): state 3 ("Waiting for confirmation...")
  // blocks closing panels, emitting C2S 0x30 NpcCancel, or closing Automap until S2C 0x58 resolves it.
  if ((host.hudManager?.worldPanels as { itemAcceptWaiting?: boolean } | undefined)?.itemAcceptWaiting) {
    return false
  }
  const prevEscape = host.escapeMenuOpen
  host.escapeMenuOpen = false
  const wp = host.hudManager?.worldPanels
  const npcSpeech = wp?.npcSpeech as HudNpcSpeechCompat | null | undefined
  const npcId =
    host.world.npcInteraction.npcId ??
    wp?.npcMenu?.npcUnitId ??
    wp?.npcMenu?.npcId ??
    npcSpeech?.npcUnitId ??
    npcSpeech?.npcId ??
    wp?.activeNpcId ??
    null
  if (npcId !== null && npcId > 0) {
    host.closeNpc(npcId)
  }
  // Pass closeAutomap=false into hudManager so closeAutomap() handles Automap (UI 0x0A) cleanly once.
  const hudClosed =
    host.hudManager?.closeAllPanels({
      closeAutomap: false,
      ...(options?.setUiArg !== undefined ? { setUiArg: options.setUiArg } : {}),
    }) ?? false
  let automapClosed = false
  if (options?.closeAutomap === true) {
    automapClosed = host.closeAutomap()
  }
  return prevEscape || (npcId !== null && npcId > 0) || hudClosed || automapClosed
}

/**
 * `D2Client.dll 0x6FB6E350(bCloseAutomap=1, ...)`: closes the Automap overlay (`UI 0x0A`)
 * without overwriting the automap-reveal plugin mode (`'off' | 'level' | 'act'`).
 */
export function closeHudModelAutomap(host: HudModelHostContext): boolean {
  const wasOpen =
    typeof host.getAutomapVisible === 'function'
      ? host.getAutomapVisible() || Boolean(host.hudManager?.automapOpen)
      : Boolean(host.hudManager?.automapOpen)
  if (host.automap && typeof host.automap.requestClose === 'function') {
    host.automap.requestClose()
  }
  if (host.hudManager) {
    host.hudManager.automapOpen = false
    const hudObj: object = host.hudManager
    ;(hudObj as HudManagerCallbacksCompat).callbacks?.onCloseAutomap?.()
  }
  return wasOpen
}

/**
 * Toggle Automap overlay visibility (`Tab` key / HUD MiniPanel Automap button)
 * without overwriting the `automap-reveal` plugin reveal mode (`'off' | 'level' | 'act'`).
 */
export function toggleHudModelAutomap(host: HudModelHostContext): void {
  if (!host.automap) return
  // D2Client.dll 0x6FAEB8B0 (automap command): opening consults the UI policy column 0x0A of every
  // open UI (desc[i] + 0x28); policy 2/3 (stash, cube, trade, game menu, help) skips the toggle.
  // 0x6faeb95a: the automap command does nothing while the player is dead (IsUnitDead 0x6FB55440).
  if (host.hudManager?.isSelfDeadUiLocked113c()) return
  const isCurrentlyOpen =
    typeof host.getAutomapVisible === 'function'
      ? host.getAutomapVisible()
      : Boolean(host.hudManager?.automapOpen)
  if (!isCurrentlyOpen && host.hudManager) {
    const ctx = host.hudManager.getUiOpenContext113c?.()
    if (!decideUiOpen113c(host.hudManager.getOpenUiIds113c(), UI_113C.automap, ctx).allowed) return
  }
  host.automap.requestVisibilityToggle()
  if (host.hudManager) {
    host.hudManager.automapOpen = !isCurrentlyOpen
  }
}

/**
 * Synchronize `ClientWorld` state into `HudManager` (vitals, character sheet, skills,
 * inventory/equipment/stash/cube/belt containers, waypoints, death, mercenary, party, trade, and NPC state).
 */
export function syncHudModelFromWorld(host: HudModelHostContext): void {
  host.pendingDirtyMask = 0
  host.pendingTargetAll = false
  host.pendingTargetEventId = null
  host.syncPlayerQuestsFromWorld()
  const hud = host.hudManager
  if (!hud) return

  if (host.boundHudInstance !== hud || hud.commandSink !== host) {
    host.bindHudCallbacks(hud)
  }

  const eqCtx = host.resolveEquippedContext()
  host.activeSyncEquippedItems = eqCtx.equippedItems
  host.activeSyncEquippedSig = eqCtx.equippedSig
  try {
    host.syncFromWorldImpl(hud)
  } finally {
    host.activeSyncEquippedItems = null
    host.activeSyncEquippedSig = null
  }
}

/**
 * Lightweight target-monster-only HUD refresh for high-frequency non-self monster packets
 * (`UnitMove`, `UnitMode`, `UnitOverlay`). Avoids rebuilding inventory, skills, quests, and
 * party views when only a monster's HP/position/mode changed.
 */
export function syncHudModelTargetMonsterFromWorld(
  host: HudModelHostContext,
  evOrUnitId?:
      | number
      | null
      | ServerEvent
      | {
          readonly type?: string | undefined
          readonly id?: number | undefined
          readonly unitId?: number | undefined
          readonly npcId?: number | undefined
          readonly npcUnitId?: number | undefined
          readonly unit?: { readonly id?: number | undefined } | undefined
        },
): void {
  if (host.hoveredMonsterId === null) return
  if (evOrUnitId !== undefined && evOrUnitId !== null) {
    const id =
      typeof evOrUnitId === 'number' ? evOrUnitId : (host.extractEventUnitId(evOrUnitId) ?? -1)
    if (id > 0 && id !== host.hoveredMonsterId) return
  }
  host.syncHoveredMonsterTarget()
  host.hudManager?.syncPublishedState()
}
