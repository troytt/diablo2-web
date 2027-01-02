/**
 * `WorldPanelsHud` default state factories, NPC dialogs/scrolls, close/waypoint
 * release latches, player-context sync, unified test render, and snapshot builder.
 */

import { DRLG_GetActNoFromLevelId } from '../../../common/drlg/drlg-drlg.ts'
import { getLocalizedNpcName } from '../../../common/units/npc-table.ts'
import { lookupTbl } from '../../i18n/lang.ts'
import {
  createDefaultKeyBindings,
  DEFAULT_AUDIO_MUTED,
  DEFAULT_MASTER_VOLUME,
  DEFAULT_MUSIC_VOLUME,
  DEFAULT_NPC_SPEECH_MODE_113C,
  DEFAULT_VIEWPORT_RESOLUTION,
} from '../../settings/client-settings.ts'
import { isQuestActTabUnlocked113c } from '../../world/quest-log-state.ts'
import type { D2FontRenderer } from '../font.ts'
import { nextPlayerContextSeq, type PlayerItemRequirementContext } from '../inventory.ts'
import type { NpcMenuState } from '../panels/npc-dialog-menu.ts'
import { initNpcGossipRotation113c } from '../panels/npc-dialog-menu.ts'
import {
  ACT_TAB_LAYOUT,
  CLASSIC_WAYPOINT_TAB_LAYOUT,
  isEligibleArtisanItem,
} from '../panels/panel-layout-constants.ts'
import { ACT_QUESTS, ACT_WAYPOINTS, questFlagWordIndex, type QuestEntry } from '../panels/quest-waypoint-data.ts'
import type {
  EscapeMenuFallbackSettings,
  NpcConfirmDialogType113c,
} from '../world-panels-context.ts'
import type { WorldPanelsHostContext } from './world-panels-host-context.ts'

export function createDefaultEscapeMenuFallbackSettings(): EscapeMenuFallbackSettings {
  return {
    masterVolume: DEFAULT_MASTER_VOLUME,
    musicVolume: DEFAULT_MUSIC_VOLUME,
    npcSpeech: DEFAULT_NPC_SPEECH_MODE_113C,
    audioMuted: DEFAULT_AUDIO_MUTED,
    automapSize: 'full',
    automapFade: 'no',
    automapCenter: true,
    automapParty: true,
    automapNames: true,
    viewport: DEFAULT_VIEWPORT_RESOLUTION,
    worldRenderFps: 60,
    keyBindings: createDefaultKeyBindings(),
    fullscreenActive: false,
    fullscreenSupported: true,
  }
}

/** `D2Client.dll 0x6FAF6E00`: initialize per-game randomized gossip rotation once per game seed. */
export function ensureNpcGossipRotationForGameImpl(host: WorldPanelsHostContext, seedLo: number, seedHi = 0): void {
  const key = `${seedLo >>> 0}:${seedHi >>> 0}`
  if (host._npcGossipSeedKey === key) return
  host._npcGossipSeedKey = key
  initNpcGossipRotation113c(host._npcGossipCursor, seedLo, seedHi)
}

/** `D2Client.dll 0x6FAF7500`: open cursor-anchored transaction confirmation modal (types 1..5). */
export function openNpcConfirmDialogImpl(
  host: WorldPanelsHostContext,
  opts: {
    readonly type: NpcConfirmDialogType113c
    readonly itemName?: string | undefined
    readonly cost?: number | undefined
    readonly anchorX?: number | undefined
    readonly anchorY?: number | undefined
    readonly onConfirm?: (() => void) | undefined
    readonly onCancel?: (() => void) | undefined
  },
): void {
  host.npcConfirmDialog = {
    type: opts.type,
    itemName: opts.itemName,
    cost: opts.cost,
    anchorX: opts.anchorX,
    anchorY: opts.anchorY,
    hoveredOption: null,
    onConfirm: opts.onConfirm,
    onCancel: opts.onCancel,
  }
}

/** `D2Client.dll 0x6FAF8523..0x6FAF8567`: dismiss any open transaction confirm dialog. */
export function dismissNpcConfirmDialogsImpl(host: WorldPanelsHostContext): void {
  if (host.replaceMercConfirmOpen) {
    host.replaceMercConfirmOpen = false
    host.replaceMercConfirmAnchor = null
    host.pendingHireCandidate = null
    host.hireConfirmHoveredOption = null
  }
  if (host.npcConfirmDialog) {
    const dlg = host.npcConfirmDialog
    host.npcConfirmDialog = null
    dlg.onCancel?.()
  }
}

/** `D2Client.dll 0x6FAFB420`/`0x6FAFB5D0`: open red S2C 0x2A error popup with Continue (`0x0D4B`). */
export function openNpcTransactionErrorModalImpl(
  host: WorldPanelsHostContext,
  text: string,
  opts?: {
      readonly anchorX?: number | undefined
      readonly anchorY?: number | undefined
      readonly fromShop?: boolean | undefined
      readonly onDismiss?: (() => void) | undefined
    },
): void {
  host.npcTransactionErrorModal = {
    text,
    anchorX: opts?.anchorX,
    anchorY: opts?.anchorY,
    fromShop: Boolean(opts?.fromShop),
    hoveredContinue: false,
    onDismiss: opts?.onDismiss,
  }
}

export function setWorldPanelsNpcMenu(host: WorldPanelsHostContext, val: NpcMenuState | null): void {
  if (val) {
    const unitId = val.npcUnitId ?? val.npcId ?? 0
    if (unitId > 0) host.activeNpcId = unitId
    if (val.npcUnitId === undefined) {
      host._npcMenu = { ...val, npcUnitId: unitId }
    } else {
      host._npcMenu = val
    }
  } else {
    host._npcMenu = null
  }
}

/**
 * Mouse-up: pops the close-button latch. Returns `true` (and runs the captured close
 * action) only when the release lands back inside the latched button; an outside
 * release cancels it (button pops back up, nothing fires).
 */
export function releaseWorldPanelsCloseButton(host: WorldPanelsHostContext, dockX: number, dockY: number, viewportX = dockX, viewportY = dockY): boolean {
  const latch = host.pendingCloseRelease
  host.pendingCloseRelease = null
  host.pressedCloseKind = null
  host.pressedUseItemButton = null
  host.pressedQuestButton = null
  host.pressedQuestSlot = null
  host.pressedPartyButton = null
  host.pressedStashGoldButton = false
  host.messageLogPressedArrow = null
  host.messageLogRepeatCounter = 0
  if (!latch) return false
  const x = latch.space === 'dock' ? dockX : viewportX
  const y = latch.space === 'dock' ? dockY : viewportY
  if (!latch.contains(x, y)) return false
  latch.fire()
  return true
}

/**
 * Drops any latched close button without firing it — used when the panel closes
 * through another path (hotkey / ESC) while its `X` is still held down.
 */
export function cancelWorldPanelsCloseButton(host: WorldPanelsHostContext): void {
  host.pendingCloseRelease = null
  host.pressedCloseKind = null
  host.pressedUseItemButton = null
  host.pressedQuestButton = null
  host.pressedQuestSlot = null
  host.pressedPartyButton = null
  host.pendingWaypointRelease = null
  host.pressedWaypointIdx = null
  host.messageLogPressedArrow = null
  host.messageLogRepeatCounter = 0
}

/**
 * `D2Client.dll 0x6FACF0BC..0x6FACF153`: whether Quest Log act tab `act1Based` (`1..5`) is drawn.
 * Act I and the currently selected tab are always drawn; Acts II..V independently test bit 0 of
 * quest records `7`, `15`, `23`, and `26 && gameExpansion`.
 */
export function isQuestActTabVisibleImpl(host: WorldPanelsHostContext, act1Based: number): boolean {
  if (act1Based < 1 || act1Based > 5) return false
  if (act1Based === 5 && !host.gameExpansion) return false
  if (act1Based === host.selectedActTab || act1Based === 1) return true
  return isQuestActTabUnlocked113c(act1Based - 1, host.serverQuestFlags, host.gameExpansion)
}

/** `D2Client.dll 0x6FACCE00` `[esi+0x266]`: display state (`0` animating, `1` done, `2` locked, `3` active). */
export function getQuestDisplayStateImpl(host: WorldPanelsHostContext, quest: QuestEntry): 0 | 1 | 2 | 3 {
  const explicit = host.questDisplayStates.get(quest.id)
  if (explicit !== undefined) return explicit
  const st = host.getQuestStatus(quest)
  if (st === 'completed') return 1
  if (st === 'active') return 3
  return 2
}

/**
 * Mouse-up over the waypoint panel: pops the waypoint-row latch. Returns `true` (and
 * runs the captured teleport) only when the release lands back on the pressed row;
 * releasing elsewhere cancels it (icon pops back up, nothing fires).
 */
export function releaseWorldPanelsWaypointButton(host: WorldPanelsHostContext, dockX: number, dockY: number): boolean {
  const latch = host.pendingWaypointRelease
  host.pendingWaypointRelease = null
  host.pressedWaypointIdx = null
  if (!latch) return false
  if (!latch.contains(dockX, dockY)) return false
  latch.fire()
  return true
}

/**
 * How many act tabs (1..N) the Quest Log and Waypoint panels may show (issue #933).
 *
 * 1.13c hides the `Act II..V` tabs until the player has reached those acts in the
 * current difficulty. The server has no dedicated "act reached" packet — `0x28/0x29`
 * only carry the flat 48-word quest bitfield — so visibility derives from what the
 * client already mirrors:
 * - the act the player currently stands in (`currentLevelId`, always visible), or
 * - any unlocked waypoint in the act (evidence the act was previously entered), or
 * - any non-zero quest-flag word in the act (a quest was started there).
 */
export function visibleActTabCountImpl(host: WorldPanelsHostContext): number {
  let count = 1
  if (host.currentLevelId !== null && host.currentLevelId > 0) {
    count = Math.max(count, DRLG_GetActNoFromLevelId(host.currentLevelId) + 1)
  }
  for (const [actKey, list] of Object.entries(ACT_WAYPOINTS)) {
    const act = Number(actKey)
    if (act <= count) continue
    if (list.some(wp => host.isWaypointUnlocked(wp.waypointId))) count = act
  }
  for (const [actKey, quests] of Object.entries(ACT_QUESTS)) {
    const act = Number(actKey)
    if (act <= count) continue
    if (quests.some(q => (host.serverQuestFlags[questFlagWordIndex(q)] ?? 0) !== 0)) count = act
  }
  return Math.min(host.gameExpansion ? ACT_TAB_LAYOUT.count : CLASSIC_WAYPOINT_TAB_LAYOUT.count, count)
}

export function setWorldPanelsPlayerContext(host: WorldPanelsHostContext, ctx: Partial<PlayerItemRequirementContext>): void {
  const nextLevel = ctx.level !== undefined ? Math.max(1, ctx.level) : Math.max(1, host.vendorCharLevel)
  host.vendorCharLevel = nextLevel
  host.vendorPlayerStats = {
    level: nextLevel,
    str: ctx.str !== undefined ? Math.max(0, ctx.str) : host.vendorPlayerStats.str,
    dex: ctx.dex !== undefined ? Math.max(0, ctx.dex) : host.vendorPlayerStats.dex,
    classCode: ctx.classCode ?? host.vendorPlayerStats.classCode,
    gameDifficulty:
      ctx.gameDifficulty !== undefined ? ctx.gameDifficulty : host.vendorPlayerStats.gameDifficulty,
  }
  const seq = nextPlayerContextSeq()
  host.playerContextSeq = seq
  if (host.activePlayerInventory) {
    host.activePlayerInventory.playerContext = { ...host.vendorPlayerStats }
    host.activePlayerInventory.playerContextSeq = seq
  }
}

export function getWorldPanelsEffectivePlayerContext(host: WorldPanelsHostContext): PlayerItemRequirementContext {
  if (
    host.activePlayerInventory &&
    host.activePlayerInventory.playerContextSeq > host.playerContextSeq
  ) {
    return {
      ...host.activePlayerInventory.playerContext,
    }
  }
  return {
    ...host.vendorPlayerStats,
    level: Math.max(1, host.vendorCharLevel),
  }
}

/**
 * D2Client.dll `0x6fb2cf10` (`BARKSCROLL_OpenUndeciphered`) & `0x6fb2cf50` (`BARKSCROLL_OpenDeciphered`):
 * Opens the Scroll of Inifuss left-dock panel (`scroin.dc6`).
 */
export function openWorldPanelsBarkscroll(host: WorldPanelsHostContext, deciphered: boolean, stoneOrder?: readonly number[] | null): void {
  host.barkscrollDeciphered = deciphered
  if (stoneOrder && stoneOrder.length >= 5) {
    host.cairnStoneOrder = [
      stoneOrder[0]! | 0,
      stoneOrder[1]! | 0,
      stoneOrder[2]! | 0,
      stoneOrder[3]! | 0,
      stoneOrder[4]! | 0,
    ]
  } else if (!host.cairnStoneOrder) {
    host.cairnStoneOrder = [0, 1, 2, 3, 4]
  }
  host.barkscrollAnimFrame = 0
  host.barkscrollLastTickMs = null
  host.barkscrollSoundPlayedMask = 0
  host._activePanel = 'barkscroll'
}

/**
 * D2Client.dll `0x6FB47A70` (`OpenRecipeScroll`, UI `0x25` `[0x6FBAAE14]`):
 * Updates stored scroll text & wire color (`[0x6FBCBEF4]`) without mutating `_activePanel`,
 * returning `true` iff Expansion (`[0x6FBC9854] != 0`) is active and no scrolling speech (`[0x6FBC3A68]`) is open.
 */
export function prepareWorldPanelsRecipeScrollText(host: WorldPanelsHostContext, text?: string, color?: number): boolean {
  const raw =
    text && text.trim().length > 0
      ? text.trim()
      : host.lookupQuestString('a2q2scroll', host.lang) ??
        host.resolveCanonicalQuestStateText('A2Q2EarlyReturnScrollCain', host.lang)
  const resolved = raw.replace(/^\d+\r?\n/, '').trim()
  host.recipeScrollText = resolved.length > 0 ? resolved : null
  if (color !== undefined && Number.isFinite(color)) {
    host.recipeScrollColor = color & 0xff
  }
  return Boolean(host.gameExpansion) && host._npcSpeech === null
}

/**
 * D2Client.dll `0x6FB47A70` (`OpenRecipeScroll`, UI `0x25` `[0x6FBAAE14]`, drawn by `0x6FB3E770`):
 * Saves text & wire color (`[0x6FBCBEF4]`), gates opening on Expansion (`[0x6FBC9854] != 0`, `0x6FB47A9B`)
 * AND no active scrolling speech (`[0x6FBC3A68] == 0`, `0x6FB47AD3`). Returns `true` if opened.
 */
export function openWorldPanelsRecipeScroll(host: WorldPanelsHostContext, text?: string, color?: number): boolean {
  if (!host.prepareRecipeScrollText(text, color)) {
    return false
  }
  host._activePanel = 'recipescroll'
  return true
}

export function confirmWorldPanelsQuestReward(
  host: WorldPanelsHostContext,
  arg0?: number | 'imbue' | 'add_sockets' | 'personalize' | 'orifice',
  arg1?: number,
): boolean {
  const itemId = typeof arg0 === 'number' ? arg0 : arg1
  const rewardItem = host.questRewardItem
  const qItem = rewardItem as { id?: string | number; itemId?: number } | null
  const resolvedId =
    itemId ??
    (qItem ? Number(qItem.id ?? qItem.itemId ?? 0) : 0)
  if (!resolvedId || resolvedId <= 0 || Number.isNaN(resolvedId)) return false

  const panel =
    typeof arg0 === 'string'
      ? arg0
      : (host._activePanel === 'imbue' ||
        host._activePanel === 'add_sockets' ||
        host._activePanel === 'personalize' ||
        host._activePanel === 'orifice'
          ? host._activePanel
          : null)
  if (panel && rewardItem && !isEligibleArtisanItem(panel, rewardItem)) {
    return false
  }

  const npcId = host._npcMenu?.npcUnitId ?? host._npcMenu?.npcId ?? host.activeNpcId ?? host.vendorNpcId ?? 0
  // D2Client.dll 0x6FB4F830: state 3 ignores a second confirm (0x6FB4F83E), and the confirm itself
  // neither clears the slot nor closes the window; S2C 0x58 does that.
  if (host.itemAcceptWaiting) return false
  if (host.onConfirmQuestReward) {
    host.onConfirmQuestReward(resolvedId, npcId)
  } else {
    host.onNpcEntityAction?.(0, npcId, resolvedId)
  }
  return true
}

/**
 * `D2Client.dll 0x6FB6E38D..0x6FB6E3D5`: clears Stash/container hover pointers when closing
 * Inventory (`0x01`) or Stash (`0x19`) via `CloseCancelableUI`.
 */
export function resetWorldPanelsContainerHoverState113c(host: WorldPanelsHostContext): void {
  host.hoveredStashItem = null
  host.hoveredStashButton = null
  host.hoveredCubeItem = null
  host.hoveredCubeButton = null
  host.hoveredTradeItem = null
  host.hoveredTradeButton = null
  host.hoveredVendorItem = null
  host.hoveredVendorButtonSlot = null
  host.hoveredMercItem = null
  host.hoveredMercBodyLoc = null
  host.hoveredQuestRewardItem = null
}

/**
 * Convenience unified render entrypoint for headless/unit test verification.
 */
export function renderWorldPanelsUnified(host: WorldPanelsHostContext, ctx: CanvasRenderingContext2D, _font?: D2FontRenderer | null): void {
  const isEn = host.lang === 'ENG' || host.language === 'en'
  const fillTextSafe = (text: string, x: number, y: number, color = '#e8d090') => {
    ctx.fillStyle = color
    if (typeof ctx.fillText === 'function') {
      ctx.fillText(text, x, y)
    }
  }

  if (host._activePanel !== 'none') {
    host.renderActiveLeftPanel(ctx, host._activePanel, _font)
  }

  const npcSpeechMode =
    host.getEscapeMenuSettings?.().npcSpeech ?? host.escapeMenuFallbackSettings.npcSpeech
  const hideNpcSpeechText =
    npcSpeechMode === 'audioOnly' && host._npcSpeech?.standaloneMode === undefined
  if (host._npcSpeech && !hideNpcSpeechText) {
    ctx.fillStyle = 'rgba(12, 10, 8, 0.92)'
    ctx.fillRect(230, 140, 340, 156)
    ctx.strokeStyle = '#6c5838'
    ctx.strokeRect(230, 140, 340, 156)
    fillTextSafe(host._npcSpeech.npcName, 400, 164, '#e8c26b')
    for (let i = 0; i < host._npcSpeech.lines.length; i++) {
      fillTextSafe(host._npcSpeech.lines[i]!, 248, 190 + i * 18, '#ffffff')
    }
  } else if (host._npcMenu) {
    const menuOpts = host._npcMenu.options ?? []
    ctx.fillStyle = 'rgba(12, 10, 8, 0.92)'
    ctx.fillRect(300, 140, 200, 40 + menuOpts.length * 22)
    ctx.strokeStyle = '#6c5838'
    ctx.strokeRect(300, 140, 200, 40 + menuOpts.length * 22)
    const headerName = host._npcMenu.descriptor
      ? getLocalizedNpcName(host._npcMenu.descriptor, host.lang)
      : host._npcMenu.npcName
    fillTextSafe(headerName, 400, 162, '#e8c26b')
    for (let i = 0; i < menuOpts.length; i++) {
      const opt = menuOpts[i]!
      fillTextSafe(isEn ? opt.labelEn : opt.labelZh, 400, 186 + i * 21, '#ffffff')
    }
  }

  if (host.isDead) {
    ctx.fillStyle = 'rgba(0, 0, 0, 0.7)'
    ctx.fillRect(160, 220, 480, 120)
    fillTextSafe(
      lookupTbl('strYouHaveDied', host.lang) ?? (isEn ? 'YOU HAVE DIED' : '你已經死亡'),
      400,
      280,
      '#d02020',
    )
  }
}

export function buildWorldPanelsSnapshot(host: WorldPanelsHostContext) {
  return {
    activePanel: host._activePanel,
    isDead: host.isDead,
    npcMenu: host._npcMenu
      ? {
          npcUnitId: host._npcMenu.npcUnitId ?? host._npcMenu.npcId ?? 0,
          npcHcIdx: host._npcMenu.descriptor?.hcIdx ?? 0,
          npcName: host._npcMenu.npcName,
          x: host._npcMenu.x,
          y: host._npcMenu.y,
          options: (host._npcMenu.options ?? []).map(o => o.id),
          talking: host._npcMenu.talking,
        }
      : null,
    npcSpeech: host._npcSpeech
      ? {
          npcHcIdx: host._npcSpeech.descriptor?.hcIdx ?? 0,
          text: host._npcSpeech.text,
          lines: host._npcSpeech.lines,
        }
      : null,
    merc: host.merc,
    mercHireList: host.mercHireList,
    partyMembers: host.partyMembers,
    trade: host.trade,
    questRewardItem: host.questRewardItem,
    language: host.language,
  }
}
