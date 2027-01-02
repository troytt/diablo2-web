/**
 * Session in-game chat parsing, history navigation, `/players` persistence,
 * and outbound `ClientCommand` forwarding (`src/client/session/events/session-chat.ts`).
 *
 * Strict import boundary: imports only from `src/netproto/index.ts`.
 */

import {
  ClickButtonId,
  getLocalLobbyProvider,
  type ClientCommand,
} from '../../../netproto/index.ts'
import {
  extractBncsReplyTarget113c,
  extractPlayersCommandCount,
  isLocalPlayersAllowed113c,
  isWhisperTargetInGameRoster113c,
  parseInGameChatInput,
  playersSetChatText113c,
  resolveChatTblIndex,
  sanitizePrintableText113c,
} from '../../../common/chat/chat-113c.ts'
import { getTblLang } from '../../i18n/lang.ts'
import { classifyClientCommand } from '../rate-limiter.ts'
import type { SessionCommandInput, SessionEventProcessorHost } from '../session-context.ts'

function syncPersistedPlayersXToLocalServer(
  host: Pick<SessionEventProcessorHost, 'gameAdapter'>,
  count: number,
  _isInitialAttach = false,
): void {
  getLocalLobbyProvider()?.setPersistedPlayersX?.(count)
  const adapter = host.gameAdapter as {
    getPlayersX?: () => number
    setPlayersX?: (n: number) => number
  } | null
  if (!adapter) return
  if (typeof adapter.setPlayersX === 'function' && adapter.getPlayersX?.() !== count) {
    adapter.setPlayersX(count)
  }
}

function effectivePlayersGameType(
  host: Pick<SessionEventProcessorHost, 'world' | 'flow'>,
): number | undefined {
  return host.flow != null ? 3 : host.world.gameType
}

export function isSessionLocalPlayersAllowed(
  host: Pick<SessionEventProcessorHost, 'world' | 'flow'>,
): boolean {
  return isLocalPlayersAllowed113c(effectivePlayersGameType(host))
}

export function dispatchSessionCommand(
  host: SessionEventProcessorHost,
  cmd: SessionCommandInput,
  nowMs = performance.now(),
): boolean {
  if (!cmd || typeof cmd !== 'object') return false
  let normalized: ClientCommand
  if (cmd.type === 'PlayerMove') {
    normalized = {
      type: 'RunToLocation',
      x: Number(cmd['targetX'] ?? cmd['x'] ?? 0),
      y: Number(cmd['targetY'] ?? cmd['y'] ?? 0),
    }
  } else {
    normalized = cmd as ClientCommand
  }
  if (
    normalized.type === 'Chat' &&
    typeof normalized.text === 'string' &&
    isSessionLocalPlayersAllowed(host)
  ) {
    const playersCount = extractPlayersCommandCount(normalized.text, host.world.gameType)
    if (playersCount !== null) {
      host.persistedPlayersCount = playersCount
      host.appliedPersistedPlayersForGame = true
      getLocalLobbyProvider()?.setPersistedPlayersX?.(playersCount)
    }
  }
  const category = classifyClientCommand(normalized)
  // Non-movement commands (interaction, skill, UI) bypass generic rate limiter per 1.13c parity (#575)
  // to prevent player clicks and interactions from being silently swallowed.
  if (category !== 'movement') {
    host.forwardCommandToAdapter(normalized, nowMs)
    return true
  }
  const res = host.rateLimiter.tryAcquire(normalized, nowMs)
  if (res.allowed) {
    host.forwardCommandToAdapter(normalized, nowMs)
    return true
  }
  console.warn(
    `[OnlineSession] Outbound command throttled: ${normalized.type} (${res.reason ?? 'unknown'})`,
  )
  return false
}

export function navigateSessionChatInputHistory(
  host: SessionEventProcessorHost,
  direction: 'up' | 'down',
): string {
  if (host.chatInputHistory.length === 0) return ''
  if (direction === 'up') {
    host.chatInputHistoryIndex = Math.max(0, host.chatInputHistoryIndex - 1)
    return host.chatInputHistory[host.chatInputHistoryIndex] ?? ''
  }
  host.chatInputHistoryIndex = Math.min(
    host.chatInputHistory.length,
    host.chatInputHistoryIndex + 1,
  )
  if (host.chatInputHistoryIndex >= host.chatInputHistory.length) {
    return ''
  }
  return host.chatInputHistory[host.chatInputHistoryIndex] ?? ''
}

/**
 * Parse and execute an in-game chat input line (`Enter` key bar):
 * - `!text` -> `C2S 0x14` `OverheadChat` + local overhead speech bubble (`10,000 ms` TTL)
 * - `%<target> <msg>`, `/w <target> <msg>`, `/whisper <target> <msg>`, `/msg <target> <msg>` -> `C2S 0x15` (`type=0x02`)
 * - `/r <msg>`, `/reply <msg>` -> whispers `world.lastWhisperTarget`
 * - `/clear` -> clears active top-left overlay messages while preserving Message Log (`M`)
 * - `/fps` -> toggles FPS / Ping readout
 * - `/players N` -> sets player count and prints local confirmation
 * - Regular text -> `C2S 0x15` (`type=0x01`)
 */
export function submitSessionChatInput(
  host: SessionEventProcessorHost,
  rawInput: string,
  nowMs = performance.now(),
): boolean {
  const sanitized = sanitizePrintableText113c(rawInput)
  const trimmed = sanitized.trim()
  if (!trimmed) return false
  if (host.chatInputHistory[host.chatInputHistory.length - 1] !== trimmed) {
    host.chatInputHistory.push(trimmed)
    if (host.chatInputHistory.length > 32) {
      host.chatInputHistory.shift()
    }
  }
  host.chatInputHistoryIndex = host.chatInputHistory.length

  const parsed = parseInGameChatInput(
    sanitized,
    host.world.lastWhisperTarget,
    effectivePlayersGameType(host),
  )
  switch (parsed.kind) {
    case 'noop':
      return false
    case 'say':
      return host.dispatchCommand({ type: 'Chat', text: parsed.text }, nowMs)
    case 'overhead':
      return host.dispatchCommand({ type: 'OverheadChat', text: parsed.text }, nowMs)
    case 'whisper': {
      if (parsed.command !== undefined) {
        // D2Client.dll 0x6FB2060A..0x6FB20671: only a name found in the game roster (roster+0x66) is
        // whispered in game; any other name goes to Battle.net as "<command> <name> <message>".
        const rosterNames: string[] = []
        for (const member of host.world.party.values()) {
          const name = member.displayName ?? member.charName
          if (name) rosterNames.push(name)
        }
        if (!isWhisperTargetInGameRoster113c(parsed.target, rosterNames)) {
          const bncsTarget = extractBncsReplyTarget113c(parsed.target)
          if (!parsed.isReply) {
            host.world.recordOutgoingWhisperTarget(bncsTarget)
          }
          return host.sendBncsChatCommand(`${parsed.command} ${bncsTarget} ${parsed.text}`)
        }
      }
      return host.dispatchCommand(
        { type: 'Chat', text: parsed.text, whisperTo: parsed.target },
        nowMs,
      )
    }
    case 'bncs_command':
      return host.sendBncsChatCommand(parsed.command)
    case 'local_clear':
      host.world.clearActiveScreenMessages()
      host.hudModel.syncFromWorld()
      return true
    case 'local_usage':
      // D2Client.dll 0x6FB205A4..0x6FB205AC (whisper usage) and 0x6FB2078C..0x6FB20791 (/help usage):
      // chat type 4, colour 3.
      host.world.addSystemChatMessage(parsed.text, 3, nowMs)
      host.hudModel.syncFromWorld()
      return false
    case 'local_nopickup':
      host.world.noPickup = !host.world.noPickup
      return true
    case 'local_fps': {
      // D2Client.dll 0x6FB20935 -> 0x6FB0A5E0 (`/framerate`, full): unconditionally toggles
      // `[0x6FBCC2C0]` off when already visible and clears `[0x6FBCC2C8] = 0`.
      // D2Client.dll 0x6FB20837..0x6FB20855 (`/fps`, compact): switches full -> compact while
      // staying visible, and toggles off when already compact.
      const prevMode = host.hudManager.fpsMode
      if (parsed.mode === 'full') {
        host.hudManager.fpsMode = 'full'
        host.hudManager.showFps = !host.hudManager.showFps
      } else if (host.hudManager.showFps && prevMode !== 'full') {
        host.hudManager.showFps = false
      } else {
        host.hudManager.fpsMode = 'compact'
        host.hudManager.showFps = true
      }
      return true
    }
    case 'local_soundchaosdebug':
      // D2Client.dll 0x6FB20ADB -> 0x6FB38D00 (bare `soundchaosdebug` with no leading slash).
      if (host.hudManager.onSoundChaosDebug) {
        host.hudManager.onSoundChaosDebug()
      } else {
        host.hudManager.soundChaosDebug = !host.hudManager.soundChaosDebug
      }
      return true
    case 'local_players': {
      if (parsed.valid && parsed.count !== null) {
        host.persistedPlayersCount = parsed.count
        host.appliedPersistedPlayersForGame = true
        // D2Client.dll 0x6FB20A94..0x6FB20A96: call D2Game.#10049 (0x6FC57430) directly in-process
        // to update gdwDifficultyPlayers (0x6FD31C1C), then send `"players set to %d"` as ordinary
        // C2S 0x15 chat (`0x6FB20A9B..0x6FB20B75`). D2Game:0x6FCEDBB0 never parses `/players` chat.
        syncPersistedPlayersXToLocalServer(host, parsed.count)
        host.dispatchCommand({ type: 'Chat', text: playersSetChatText113c(parsed.count) }, nowMs)
        host.hudModel.syncFromWorld()
        return true
      }
      host.world.addSystemChatMessage('Usage: /players 1-8', 1, nowMs)
      host.hudModel.syncFromWorld()
      return false
    }
    case 'local_error': {
      const lang = getTblLang()
      const errMsg =
        parsed.errorKey === 'noReplyTarget'
          ? (resolveChatTblIndex(0x0f8a, lang) || 'No one has whispered you yet.')
          : parsed.errorKey === 'announceUsage'
            ? 'Usage: /ann <message>'
            : (resolveChatTblIndex(0x0f89, lang) || 'Usage: /w <name> <message>')
      host.world.addSystemChatMessage(errMsg, 1, nowMs)
      host.hudModel.syncFromWorld()
      return false
    }
  }
}

export function applyPersistedPlayersToCurrentGame(
  host: SessionEventProcessorHost,
  nowMs = performance.now(),
): boolean {
  if (!isSessionLocalPlayersAllowed(host)) {
    return false
  }
  const count = host.persistedPlayersCount
  if (count === null || count < 1 || count > 8 || host.appliedPersistedPlayersForGame) {
    return false
  }
  host.appliedPersistedPlayersForGame = true
  syncPersistedPlayersXToLocalServer(host, count, true)
  const msgText = `players set to ${count}`
  const alreadyShown = host.world.activeChatOverlayEntries.some(
    (m) => m.kind === 'system' && m.text.toLowerCase() === msgText.toLowerCase(),
  )
  if (!alreadyShown) {
    host.world.addSystemChatMessage(msgText, 0, nowMs)
  }
  host.dispatchCommand({ type: 'Chat', text: playersSetChatText113c(count) }, nowMs)
  host.hudModel.syncFromWorld()
  return true
}

/**
 * Emit a protocol-level C2S reply packet through `D2Client 0x6fac43e0` identical-packet dedupe,
 * `outboundCommandsLog`, and `gameAdapter.send` WITHOUT invoking `world.noteOutgoingCommand` or
 * mutating predictor state. Used where `world.apply(ev)` has already established the authoritative
 * v1.13c post-state (e.g. `S2C 0x77` `0x6fb09650` error-cancel preserving `panelOpen`/gold/items/state 7,
 * `0x77 0x06` gold echo, and `S2C 0x28` miss `C2S 0x30(u32(pkt[6]), id)` preserving unrelated NPC sessions).
 */
export function sendWireCommandWithoutWorldNote(
  host: SessionEventProcessorHost,
  cmd: ClientCommand,
  nowMs?: number,
): boolean {
  if (!host.c2sDedupe.admitCommand(cmd, nowMs ?? performance.now())) {
    return false
  }
  host.outboundCommandsLog.push(cmd)
  if (host.outboundCommandsLog.length > 512) {
    host.outboundCommandsLog.shift()
  }
  if (host.gameAdapter && host.gameAdapter.state !== 'closed') {
    try {
      host.gameAdapter.send(cmd)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      host.handleUnexpectedDisconnect(`Failed to send command ${cmd.type}: ${msg}`, 'error', true)
      return false
    }
  }
  return true
}

export function forwardSessionCommandToAdapter(
  host: SessionEventProcessorHost,
  cmd: ClientCommand,
  nowMs?: number,
): void {
  // 1.13c D2Client 0x6fac43e0 SendPacket: drop byte-identical wire repeats inside the 50/200 ms window,
  // while still keeping local interaction state & predictor stop synchronized.
  if (!host.c2sDedupe.admitCommand(cmd, nowMs ?? performance.now())) {
    if (cmd.type === 'NpcInit' || cmd.type === 'Interact' || cmd.type === 'OperateObject') {
      const predSnap = host.predictor.getSnapshot()
      const selfX = predSnap.x !== 0 || predSnap.y !== 0 ? predSnap.x : undefined
      const selfY = predSnap.x !== 0 || predSnap.y !== 0 ? predSnap.y : undefined
      host.world.noteOutgoingCommand(cmd, nowMs, selfX, selfY)
      const selfUnit = host.world.getUnit('player', host.world.selfId || 1)
      if (selfUnit) {
        host.predictor.stop()
        host.predictor.setTargetDirection(selfUnit.targetDirection, false)
      }
      if (cmd.type === 'NpcInit') {
        host.hudModel.syncFromWorld()
      }
      host.drainWorldSoundRequests()
    }
    return
  }
  host.outboundCommandsLog.push(cmd)
  if (host.outboundCommandsLog.length > 512) {
    host.outboundCommandsLog.shift()
  }
  if (host.gameAdapter && host.gameAdapter.state !== 'closed') {
    try {
      host.gameAdapter.send(cmd)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      host.handleUnexpectedDisconnect(`Failed to send command ${cmd.type}: ${msg}`, 'error', true)
      return
    }
  }
  if (host.worldPaused === true) {
    // Authoritative room pause: skip local movement/cast/interact prediction while keeping chat notes live.
    if (cmd.type === 'Chat' || cmd.type === 'OverheadChat') {
      host.world.noteOutgoingCommand(cmd, nowMs)
    }
    return
  }
  const predSnap = host.predictor.getSnapshot()
  const selfX = predSnap.x !== 0 || predSnap.y !== 0 ? predSnap.x : undefined
  const selfY = predSnap.x !== 0 || predSnap.y !== 0 ? predSnap.y : undefined
  host.world.noteOutgoingCommand(cmd, nowMs, selfX, selfY)
  if (host.world.selfId !== 0) {
    const selfUnit = host.world.getUnit('player', host.world.selfId)
    if (selfUnit?.castState && !host.predictor.getSnapshot().moving) {
      host.predictor.setTargetDirection(selfUnit.targetDirection, false)
    }
  }
  if (
    cmd.type === 'SkillAt' ||
    cmd.type === 'SkillOn' ||
    cmd.type === 'CastLeftSkillOnLocation' ||
    cmd.type === 'CastRightSkillOnLocation' ||
    cmd.type === 'CastLeftSkillOnTarget' ||
    cmd.type === 'CastRightSkillOnTarget' ||
    cmd.type === 'Interact' ||
    cmd.type === 'OperateObject' ||
    cmd.type === 'NpcInit'
  ) {
    const isPendingMeleeChase =
      (cmd.type === 'SkillOn' ||
        cmd.type === 'CastLeftSkillOnTarget' ||
        cmd.type === 'CastRightSkillOnTarget') &&
      host.world.pendingMeleeAttack !== null
    if (isPendingMeleeChase) {
      host.commandMapper.syncPendingMeleeChasePath()
    } else {
      const selfUnit = host.world.getUnit('player', host.world.selfId || 1)
      if (selfUnit) {
        host.predictor.stop()
        host.predictor.setTargetDirection(selfUnit.targetDirection, false)
      }
    }
  }
  if (cmd.type === 'NpcCancel') {
    host.audioRuntime.stopSpeech()
  }
  if (
    cmd.type === 'NpcInit' ||
    cmd.type === 'NpcCancel' ||
    cmd.type === 'OverheadChat' ||
    cmd.type === 'Chat' ||
    (cmd.type === 'ClickButton' &&
      (cmd.buttonId === ClickButtonId.CloseStash || cmd.button === ClickButtonId.CloseStash))
  ) {
    host.hudModel.syncFromWorld()
  }
  host.drainWorldSoundRequests()
}
