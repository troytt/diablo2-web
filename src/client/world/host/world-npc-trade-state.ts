/**
 * NPC interaction, item-accept window, trade state/timeout, whisper, and shop helpers for `ClientWorld`.
 */

import { extractBncsReplyTarget113c } from '../../../common/chat/chat-113c.ts'
import { MONSTATS_HCIDX_COUNT } from '../../../netproto/index.ts'
import type { Quest50SideEffects, Quest5DSideEffects } from '../quest-log-state.ts'
import { ACT_UNLOAD_TIMEOUT_MS_113C, type SaveChunkReassemblyState } from '../world-skill-state-tables.ts'
import type { ClientWorldHostContext } from './world-host-context.ts'

/** Marks whether an offline capture stream observed C2S `0x38` (trade/gamble shop open, `[0x6fbc9721]`). */
export function setReplayShopOpen(ctx: ClientWorldHostContext, open: boolean): void {
  ctx._s2cReplayShopOpen = open
}

export function getNpcMessages(ctx: ClientWorldHostContext, npcId: number): readonly { readonly menu: number; readonly stringId: number }[] | undefined {
  return ctx._npcInfoByUnitId.get(npcId)?.messages ?? (ctx._npcInteraction.npcId === npcId ? ctx._npcInteraction.messages : undefined)
}

/**
 * One-shot read of `NpcInteractionState.hadWantsInteract`: true when the NPC the client just
 * `NpcInit`'d carried the S2C 0x8A overhead `!` flag. Reading clears it so the auto-greeting
 * fires exactly once per interaction.
 */
export function consumeNpcInitWantsInteract(ctx: ClientWorldHostContext): boolean {
  if (ctx._npcInteraction.hadWantsInteract !== true) return false
  ctx._npcInteraction = { ...ctx._npcInteraction, hadWantsInteract: undefined }
  return true
}

export function consumePendingGambleIdentifyItems(ctx: ClientWorldHostContext): number[] {
  if (ctx._pendingGambleIdentifyItemIds.length === 0) return []
  return ctx._pendingGambleIdentifyItemIds.splice(0, ctx._pendingGambleIdentifyItemIds.length)
}

/** Consumes the most recent S2C 0x3F AssignCursorItem UI notification (`D2Client.dll 0x6fb36a40`). */
export function consumePendingCursorItemAssign(ctx: ClientWorldHostContext): {
  readonly cancelled: boolean
  readonly icon: number
  readonly itemId: number
  readonly skillId: number
  readonly autoOpenInventory: boolean
  readonly itemFound: boolean
} | null {
  const cur = ctx._pendingCursorItemAssign
  ctx._pendingCursorItemAssign = null
  return cur
}

/** Clear an active `UNIT_OBJECT` (`unitType === 2`) `S2C 0x27` quest speech interaction once dismissed. */
export function clearObjectNpcInteraction(ctx: ClientWorldHostContext, unitId?: number): void {
  if (
    ctx._npcInteraction.unitType === 2 &&
    (unitId === undefined || ctx._npcInteraction.npcId === unitId)
  ) {
    ctx._npcInteraction = {
      ...ctx._npcInteraction,
      npcId: null,
      infoNpcId: null,
      unitType: undefined,
      messages: undefined,
      allMessages: undefined,
    }
  }
  if (unitId !== undefined) {
    ctx._npcInfoByUnitId.delete(unitId)
  }
}

/**
 * `D2Client.dll 0x6FAF5DD0` (`[0x6FBA37A8 + i*0x16 + 0x12]`): returns whether S2C `0x91` flagged
 * a pending one-shot welcome-back return greeting (mode 2) for this NPC classId (distinct from intro-played).
 */
export function hasNpcWelcomeBack(ctx: ClientWorldHostContext, npcClassId: number): boolean {
  const cleanIdx = Math.floor(npcClassId)
  if (!Number.isFinite(cleanIdx) || cleanIdx < 0 || cleanIdx >= MONSTATS_HCIDX_COUNT) {
    return false
  }
  return ctx._npcWelcomeBackFlags.has(cleanIdx)
}

/**
 * Returns whether NPC `hcIdx` has its intro-played flag set (independent of S2C 0x91 welcome-back).
 */
export function hasNpcIntroPlayed(ctx: ClientWorldHostContext, _act: number, npcIndexOrHcIdx: number): boolean {
  const cleanIdx = Math.floor(npcIndexOrHcIdx)
  if (!Number.isFinite(cleanIdx) || cleanIdx < 0 || cleanIdx >= MONSTATS_HCIDX_COUNT) {
    return false
  }
  return ctx._npcIntroPlayedIds.has(cleanIdx)
}

export function markNpcIntroPlayed(ctx: ClientWorldHostContext, _act: number, npcIndexOrHcIdx: number): void {
  const cleanIdx = Math.floor(npcIndexOrHcIdx)
  if (!Number.isFinite(cleanIdx) || cleanIdx < 0 || cleanIdx >= MONSTATS_HCIDX_COUNT) {
    return
  }
  ctx._npcIntroPlayedIds.add(cleanIdx)
}

/** One-shot consumer read by HUD sync to close all cancelable UI panels silently after server S2C 0x62. */
export function consumePendingCloseCancelablePanels(ctx: ClientWorldHostContext): boolean {
  if (!ctx._pendingCloseCancelablePanels) return false
  ctx._pendingCloseCancelablePanels = false
  return true
}

/**
 * Clears all world-tracked cancelable interaction/UI panel states and queues a HUD close pass.
 * Mirrors `D2Client.dll 0x6faf941a -> 0x6fb6e350(1, 0)` (table `0x6fb809d8`).
 */
export function closeCancelablePanels(ctx: ClientWorldHostContext): void {
  const cur = ctx._npcInteraction
  if (cur.npcId !== null) ctx.npcMotion.setNpcInteractionLock(cur.npcId, false)
  ctx._containers.clearShop()
  ctx._containers.clearTrade()
  ctx._npcInteraction = {
    ...cur,
    npcId: null,
    infoNpcId: null,
    unitType: undefined,
    window: 'none',
    activeWindow: 'none',
    stashOpen: false,
    cubeOpen: false,
    npcInfoRaw: undefined,
    npcTalkRaw: undefined,
    messages: undefined,
    allMessages: undefined,
    hadWantsInteract: undefined,
  }
  ctx._awaitingArtisanConfirmNpcId = null
  ctx._pendingQuestObjectInteract = null
  ctx._waypointOpen = false
  ctx._waypointUnitId = null
  ctx._trade.active = false
  ctx._trade.panelOpen = false
  ctx._trade.tradeState = 0
  ctx._trade.pendingModal = null
  ctx._trade.selfAccepted = false
  ctx._trade.partnerAccepted = false
  ctx._trade.acceptDisabled = false
  ctx._trade.partnerGold = 0
  ctx._trade.selfGold = 0
  ctx._trade.cancelPending = false
  ctx._trade.cancelStartedAtMs = undefined
  ctx._itemAcceptState = 0
  ctx._inventoryMode = 0
  ctx._pendingCloseCancelablePanels = true
  ctx._closeCancelablePanelsSeq++
}

/** Current `S2C 0xB3 SaveChunk` reassembly status (`D2Client.dll 0x6fb5cd70`). */
export function getSaveChunkState(ctx: ClientWorldHostContext): SaveChunkReassemblyState {
  return {
    inProgress: ctx._saveChunkBuf !== null,
    offset: ctx._saveChunkOffset,
    totalSize: ctx._saveChunkTotalSize,
    completedSeq: ctx._completedSaveSeq,
    lastCompletedSize: ctx._lastCompletedSave?.byteLength ?? 0,
    lastCompletedValidD2s: ctx._lastCompletedSaveValidD2s,
  }
}

/**
 * Item-accept window opened (`D2Client.dll 0x6FB4FF70`): state 1 (`0x6FB4FF7E`) and inventory mode
 * `0x13` (`0x6FB4FFED`).
 */
export function noteItemAcceptWindowOpened(ctx: ClientWorldHostContext): void {
  ctx._itemAcceptState = 1
  ctx._inventoryMode = 0x13
}

/**
 * Local item-accept window close (`D2Client.dll 0x6FB4F9E0`, e.g. player death at `0x6FB4FB1F`):
 * resets `[0x6FBBB214] = 0`, clears pending artisan confirm wait, and restores inventory mode if `0x13`.
 */
export function noteItemAcceptWindowClosed(ctx: ClientWorldHostContext): void {
  ctx._itemAcceptState = 0
  ctx._awaitingArtisanConfirmNpcId = null
  if (ctx._inventoryMode === 0x13) {
    ctx._inventoryMode = 0
  }
  const curW = ctx._npcInteraction.window
  const curAw = ctx._npcInteraction.activeWindow ?? curW
  if (
    curW === 'orifice' ||
    curW === 'imbue' ||
    curW === 'add_sockets' ||
    curW === 'personalize' ||
    curAw === 'orifice' ||
    curAw === 'imbue' ||
    curAw === 'add_sockets' ||
    curAw === 'personalize'
  ) {
    ctx._npcInteraction = {
      ...ctx._npcInteraction,
      window: 'none',
      activeWindow: 'none',
    }
  }
}

/** Set inventory mode (`[0x6fbcbc34]`, e.g. `0x0D` while stash gold transfer dialog is open). */
export function setInventoryMode(ctx: ClientWorldHostContext, mode: number): void {
  ctx._inventoryMode = mode & 0xff
}

/** Restore trade state machine value (`[0x6fbcc2cc]`, e.g. keeping state `7` after `0x6fb09650` cancel send). */
export function setTradeState(ctx: ClientWorldHostContext, state: number): void {
  ctx._trade.tradeState = state
}

/** Set whether incoming `S2C 0x77 0x01` trade request must auto-reject (`C2S 0x4F subcmd=2`) due to chat/menu/dialog/cursor. */
export function setTradeIncomingBlocked(ctx: ClientWorldHostContext, blocked: boolean): void {
  ctx._tradeIncomingBlocked = blocked
}

/** Provide currently open 1.13c UI IDs & NPC speech flag (`[0x6fbc3a68]`) for `S2C 0x77 0x00/0x01` UI `0x17` conflict walk. */
export function setPendingTradeOpenUiIds(ctx: ClientWorldHostContext, openUiIds: readonly number[] | null, policy?: ((openUiId: number) => number) | null, speechOpen = false): void {
  ctx._pendingTradeOpenUiIds = openUiIds
  ctx._pendingTradeUiConflictPolicy = policy ?? null
  ctx._pendingTradeSpeechOpen = speechOpen
}

/** Consume UI close/NPC-cancel side effects collected by `S2C 0x77 0x00/0x01` UI `0x17` conflict walk. */
export function consumePendingTradeUiEffects(ctx: ClientWorldHostContext): {
  readonly uiCloseIds: readonly number[]
  readonly uiCancelNpc: boolean
} | null {
  const fx = ctx._pendingTradeUiEffects
  ctx._pendingTradeUiEffects = null
  return fx
}

/** Drain queued `C2S 0x4F ClickButton` replies emitted by `S2C 0x77` (`0x01`/`0x02`/`0x06`/error-cancel). */
export function drainPendingTradeReplies(ctx: ClientWorldHostContext): Array<{
  readonly buttonId: number
  readonly amount: number
  readonly preserveTradeState7?: boolean | undefined
}> {
  if (ctx._pendingTradeReplies.length === 0) return []
  return ctx._pendingTradeReplies.splice(0, ctx._pendingTradeReplies.length)
}

/** Provide currently open 1.13c UI IDs for the `S2C 0x5D` `alertState===0` conflict walk (`0x6face42e`). */
export function setPendingQuestOpenUiIds(ctx: ClientWorldHostContext, openUiIds: readonly number[] | null, policy?: ((openUiId: number) => number) | null): void {
  ctx._pendingQuestOpenUiIds = openUiIds
  ctx._pendingQuestUiConflictPolicy = policy ?? null
}

/** Consume side effects from the latest `S2C 0x50` event (`openMercIconUi`, `sendLeaveGame0x69`). */
export function consumePendingQuest50Effects(ctx: ClientWorldHostContext): Quest50SideEffects | null {
  const fx = ctx._pendingQuest50Effects
  ctx._pendingQuest50Effects = null
  return fx
}

/** Consume side effects from the latest `S2C 0x5D` event (`triggerEclipse`, `uiCloseIds`, `uiCancelNpc`, etc.). */
export function consumePendingQuest5DEffects(ctx: ClientWorldHostContext): Quest5DSideEffects | null {
  const fx = ctx._pendingQuest5DEffects
  ctx._pendingQuest5DEffects = null
  return fx
}

/**
 * Records an aborted or desynced NPC shop transaction (`D2Client.dll 0x6faf71b6..0x6faf71d6` missing item,
 * or `0x6faf8542..0x6faf8562` unexpected cursor item), stamping `[0x6fbd2301]` and incrementing `[0x6fbd2305]`.
 */
export function noteNpcShopTxAbort(ctx: ClientWorldHostContext, nowMs?: number): void {
  ctx._npcShopLastAbortMs = ctx.resolveEventNowMs(nowMs)
  ctx._npcShopAbortCount++
}

function nowNpcTxnClockMs(nowMs?: number): number {
  if (nowMs !== undefined && Number.isFinite(nowMs)) return nowMs
  return typeof performance !== 'undefined' ? performance.now() : Date.now()
}

/** `D2Client.dll 0x6FAF6B49..0x6FAF6B65`: arm NPC transaction wait dialog `[0x6FBC975F]` with 60s (`0xEA60`) hard timeout and zero stale retry cooldown `[0x6FBC974F]`. */
export function armNpcTransactionWait113c(ctx: ClientWorldHostContext, nowMs?: number, hardTimeoutMs = 0xea60): void {
  const tNow = nowNpcTxnClockMs(nowMs)
  ctx._npcShopCooldownUntilMs = 0
  ctx._npcTxnWaitActive = true
  ctx._npcTxnHardTimeoutMs = tNow + hardTimeoutMs
}

/** `D2Client.dll 0x6FAFB420`/`0x6FAFB5D0`/`0x6FAF7B20`: clear active NPC transaction wait dialog. */
export function clearNpcTransactionWait113c(ctx: ClientWorldHostContext): void {
  ctx._npcTxnWaitActive = false
  ctx._npcTxnHardTimeoutMs = 0
}

/**
 * `D2Client.dll 0x6FAF84C4..0x6FAF850D`: per-frame NPC transaction wait timeout check.
 * - If retry cooldown `[0x6FBC974F]` elapsed while waiting (`0x6FAF84D8`), unlocks shop (`0x6FAF7920`) and returns `'retry_unlock'`.
 * - If hard timeout `[0x6FBC974B]` (60s = `0xEA60`) elapsed (`0x6FAF84EA`), clears wait and returns `'leave_game'` (`0x6FAC4660`).
 */
export function pollNpcTransactionTimeout113c(ctx: ClientWorldHostContext, nowMs?: number): 'none' | 'retry_unlock' | 'leave_game' {
  if (!ctx._npcTxnWaitActive) return 'none'
  const tNow = nowNpcTxnClockMs(nowMs)
  if (ctx._npcShopCooldownUntilMs > 0 && tNow > ctx._npcShopCooldownUntilMs) {
    ctx._npcShopCooldownUntilMs = 0
    ctx._npcTxnWaitActive = false
    ctx._npcTxnHardTimeoutMs = 0
    ctx._npcShopPendingTx = { awaitingRemoval: false, result: 0, itemId: 0 }
    ctx._npcShopRefreshSeq++
    return 'retry_unlock'
  }
  if (ctx._npcTxnHardTimeoutMs !== 0 && tNow > ctx._npcTxnHardTimeoutMs) {
    ctx._npcTxnWaitActive = false
    ctx._npcTxnHardTimeoutMs = 0
    ctx._npcShopPendingTx = { awaitingRemoval: false, result: 0, itemId: 0 }
    return 'leave_game'
  }
  return 'none'
}

/** Reset Nihlathak (`0x202`) idle hurry-up timer (`0x6FAF8457..0x6FAF84C3`). */
export function resetNihlathakIdleTimer113c(ctx: ClientWorldHostContext): void {
  ctx._nihlathakIdlePlayed = false
  ctx._nihlathakIdleArmed = false
  ctx._nihlathakIdleDeadlineMs = 0
}

/**
 * `D2Client.dll 0x6FAF8457..0x6FAF84C3`: while interacting with Nihlathak (`classId === 0x202` = 514),
 * arms a one-shot `(120 + rand(30)) * 1000` ms timer and returns sound `0x11D0` (4560 `nihlathak_hurryup`) once.
 */
export function pollNihlathakIdleSound113c(ctx: ClientWorldHostContext, nowMs: number, activeNpcClassId: number | null, rand30?: number): number | null {
  if (activeNpcClassId !== 0x202) {
    return null
  }
  if (ctx._nihlathakIdlePlayed) {
    return null
  }
  if (!ctx._nihlathakIdleArmed) {
    const jitter =
      rand30 !== undefined
        ? Math.max(0, Math.min(29, Math.floor(rand30)))
        : Math.floor((((ctx.mapSeed ^ nowMs) >>> 0) % 30))
    ctx._nihlathakIdleArmed = true
    ctx._nihlathakIdleDeadlineMs = nowMs + (0x78 + jitter) * 0x3e8
    return null
  }
  if (nowMs >= ctx._nihlathakIdleDeadlineMs) {
    ctx._nihlathakIdlePlayed = true
    return 0x11d0
  }
  return null
}

/**
 * True when an act unload initiated by `S2C 0x05 UnloadDone` has been pending strictly longer than
 * `ACT_UNLOAD_TIMEOUT_MS_113C` (`0x2BF20` = 180,000 ms, `D2Client.dll 0x6faf361d..0x6faf3633`: `cmp eax, 0x2bf20; jbe`).
 */
export function isActUnloadTimedOut(ctx: ClientWorldHostContext, nowMs?: number): boolean {
  if (
    !ctx._unloading ||
    ctx._unloadStartedAtMs === null ||
    !Number.isFinite(ctx._unloadStartedAtMs)
  ) {
    return false
  }
  const tNow = (ctx).resolveEventNowMs(nowMs)
  return tNow - ctx._unloadStartedAtMs > ACT_UNLOAD_TIMEOUT_MS_113C
}

/**
 * `D2Client.dll 0x6FB09830..0x6FB09899`: polls the 30-second (`0x7530` ms) timeout while
 * `gTradeState ([0x6FBCC2CC]) === 7` awaits server `S2C 0x77 0x0C` ack.
 * When expired, clears trade state/items/gold (`0x6FB09740(0)`) and returns `true` so the caller
 * emits `C2S 0x69 LeaveGame` (`0x6FAC4660`).
 */
export function pollTradeCancelTimeout113c(ctx: ClientWorldHostContext, nowMs: number = Date.now()): boolean {
  if (ctx._trade.tradeState !== 7) return false
  const startedAt = ctx._trade.cancelStartedAtMs
  if (startedAt === undefined) return false
  if (nowMs - startedAt <= 0x7530) return false
  ctx._trade.tradeState = 0
  ctx._trade.pendingModal = null
  ctx._trade.active = false
  ctx._trade.panelOpen = false
  ctx._trade.acceptDisabled = false
  ctx._trade.selfAccepted = false
  ctx._trade.partnerAccepted = false
  ctx._trade.partnerGold = 0
  ctx._trade.selfGold = 0
  ctx._trade.cancelPending = false
  ctx._trade.cancelStartedAtMs = undefined
  ctx._trade.lastCloseResult = 0
  if (ctx._inventoryMode === 0x0a || ctx._inventoryMode === 0x0b) {
    ctx._inventoryMode = 0
  }
  ctx._containers.clearTrade()
  return true
}

export function setLastWhisperTarget(ctx: ClientWorldHostContext, target: string | null): void {
  const normalized = target ? extractBncsReplyTarget113c(target) : ''
  ctx._lastWhisperTarget = normalized || null
  if (!normalized) {
    ctx._lastOutgoingWhisperTarget = null
  }
}

export function recordIncomingWhisperTarget(ctx: ClientWorldHostContext, target: string | null | undefined): void {
  const normalized = target ? extractBncsReplyTarget113c(target) : ''
  if (normalized) {
    ctx._lastWhisperTarget = normalized
  }
}

export function recordOutgoingWhisperTarget(ctx: ClientWorldHostContext, target: string | null | undefined): void {
  const normalized = target ? extractBncsReplyTarget113c(target) : ''
  if (normalized) {
    ctx._lastOutgoingWhisperTarget = normalized
  }
}

export function emitQuestQolHint(ctx: ClientWorldHostContext, text: string, nowMs?: number): boolean {
  if (!text) return false
  const tNow = (ctx).resolveEventNowMs(nowMs)
  const prev = ctx._lastQuestQolHint
  if (prev && prev.text === text && tNow >= prev.atMs && tNow - prev.atMs < 3000) {
    return false
  }
  ctx._lastQuestQolHint = { text, atMs: tNow }
  // Client-only QoL hint overlay (not a v1.13c 0x6FB2D950 chat message): suppress cursor_switch sound 6.
  ctx.addLocalSystemMessage(text, 1, tNow, true)
  return true
}

export function togglePlayerSquelched(ctx: ClientWorldHostContext, unitId: number): boolean {
  const next = !ctx.isPlayerSquelched(unitId, ctx._party.get(unitId)?.charName)
  ctx.setPlayerSquelched(unitId, next)
  return next
}

export function togglePlayerIgnored(ctx: ClientWorldHostContext, unitId: number): boolean {
  const next = !ctx.isPlayerIgnored(unitId, ctx._party.get(unitId)?.charName)
  ctx.setPlayerIgnored(unitId, next)
  return next
}
