/**
 * Session Battle.net lobby/in-game chat commands, game completion / D2S save callbacks,
 * and display refresh / resync helpers (`src/client/session/session-commands.ts`).
 *
 * Strict import boundary: imports only from `src/netproto/index.ts`.
 */

import {
  CHAT_INPUT_MAX_CHARS,
  extractBncsReplyTarget113c,
  formatBncsChatEvent113c,
  formatInGameBncsChatEvent113c,
  rewriteLobbyChatCommand113c,
  unwrapStormWin1252GbkString,
  type BncsChatEventFormatInput,
} from '../../common/chat/chat-113c.ts'
import type { ChatLogEntry } from '../world/client-world.ts'
import {
  computeClassicGameCompletion113c,
  computeGameCompletion113c,
  packCharacterFlagsWord113c,
  type GameCompletionCharacter,
} from './game-completion-113c.ts'
import type { SessionContext } from './session-context.ts'

function getEffectiveLastWhisperTarget(ctx: SessionContext): string | null {
  return (
    ctx.world.lastIncomingWhisperTarget ??
    ctx.lastIncomingWhisperTargetValue ??
    ctx.world.lastOutgoingWhisperTarget ??
    ctx.lastOutgoingWhisperTargetValue
  )
}

export async function sendSessionLobbyChat(ctx: SessionContext, text: string): Promise<void> {
  const rewritten = rewriteLobbyChatCommand113c(
    text,
    getEffectiveLastWhisperTarget(ctx),
    ctx.world.lang,
  )
  if (rewritten.kind === 'noop') return
  if (rewritten.kind === 'local_error') {
    const entry = ctx.world.addSystemChatMessage(rewritten.text, rewritten.color)
    ctx.hudModel.syncFromWorld()
    const bncsEntry: ChatLogEntry = { ...entry, source: 'bncs' }
    for (const listener of ctx.chatListeners) {
      listener(bncsEntry)
    }
    return
  }
  const outgoing = rewritten.text
  if (rewritten.whisperTarget) {
    ctx.lastOutgoingWhisperTargetValue = rewritten.whisperTarget
    ctx.world.recordOutgoingWhisperTarget(rewritten.whisperTarget)
  }
  if (outgoing.startsWith('/')) {
    ctx.outboundBncsChatLog.push(outgoing)
    if (ctx.outboundBncsChatLog.length > 512) {
      ctx.outboundBncsChatLog.shift()
    }
  }
  await ctx.lobbyOp('sendLobbyChat', 'bncs', (flow) => flow.sendChat(outgoing))
  // Slash commands (e.g. /ann, /w, /whoami, /friends) are BNCS server commands (`SID_CHATCOMMAND 0x0E`)
  // whose responses arrive asynchronously via `SID_CHATEVENT (0x0F)`; do not echo them as local room speech.
  if (outgoing.startsWith('/')) return
  const prevLastChatId = ctx.world.chatLog.at(-1)?.id ?? 0
  ctx.world.apply({
    type: 'Chat',
    kind: 'say',
    from: ctx.selectedCharValue || ctx.usernameValue || 'Player',
    text: outgoing,
  })
  const entry = ctx.world.chatLog.at(-1)
  if (entry && (entry.id ?? 0) > prevLastChatId) {
    const bncsEntry: ChatLogEntry = { ...entry, source: 'bncs' }
    for (const listener of ctx.chatListeners) {
      listener(bncsEntry)
    }
  }
}

  /**
   * Send a Battle.net slash command (`SID_CHATCOMMAND 0x0E`, e.g. `/ann <msg>`, `/whoami`, `/f l`, `/time`)
   * from in-game chat (`D2Client.dll` `0x6fb20c27` -> `D2Multi.dll` `0x6f9db090` -> `Bnclient.dll` `0x6ff2c400`).
   */
export function sendSessionBncsChatCommand(ctx: SessionContext, command: string): boolean {
  const trimmed = command.trim().slice(0, CHAT_INPUT_MAX_CHARS)
  if (!trimmed) return false
  const whisperMatch = /^\/(?:whisper|msg|w|m)\s+(\S+)\s+[\s\S]+$/i.exec(trimmed)
  if (whisperMatch?.[1]) {
    const target = extractBncsReplyTarget113c(whisperMatch[1])
    if (target) {
      ctx.lastOutgoingWhisperTargetValue = target
      ctx.world.recordOutgoingWhisperTarget(target)
    }
  }
  ctx.outboundBncsChatLog.push(trimmed)
  if (ctx.outboundBncsChatLog.length > 512) {
    ctx.outboundBncsChatLog.shift()
  }
  if (ctx.flow) {
    void ctx.flow.sendChat(trimmed).catch((err: unknown) => {
      const reason = err instanceof Error ? err.message : String(err)
      const errText =
        ctx.world.lang === 'CHI'
          ? `戰網命令發送失敗：${reason}`
          : `Battle.net command failed: ${reason}`
      const entry = ctx.world.addSystemChatMessage(errText, 1)
      ctx.hudModel.syncFromWorld()
      const bncsEntry: ChatLogEntry = { ...entry, source: 'bncs' }
      for (const listener of ctx.chatListeners) {
        listener(bncsEntry)
      }
    })
  }
  return true
}

  /**
   * Ingest an incoming Battle.net `SID_CHATEVENT (0x0F)` packet (e.g. `EID_BROADCAST 0x06` from `/ann`,
   * `EID_INFO 0x12`, `EID_ERROR 0x13`, `EID_WHISPER 0x04`, `EID_WHISPERSENT 0x0A`, `EID_TALK 0x05`,
   * `EID_CHANNEL 0x07`) into `ClientWorld`, `HudModel`, and `onChatMessage` listeners (`D2Client.dll` `0x6fb1fce0`).
   */
export function handleSessionBncsChatEvent(
  ctx: SessionContext,
  ev: BncsChatEventFormatInput,
  nowMs = performance.now(),
): ChatLogEntry | null {
  const isIncomingWhisper = ev.kind === 'whisper' || ev.eventId === 0x04
  const isOutgoingWhisper = ev.kind === 'whisperSent' || ev.eventId === 0x0a
  // In a game the event goes through D2Client.dll 0x6FB1FCE0 (jump table 0x6FB1FFD8): one finished
  // line in colour 2 or 3, or nothing. The lobby formatting below belongs to the D2Multi chat box.
  if (ctx.phaseValue === 'ingame' && ev.eventId !== undefined) {
    // Never allow squelched/ignored senders to display or hijack /r on the in-game system-line path.
    if (
      isIncomingWhisper &&
      ev.username &&
      (ctx.world.isPlayerSquelched(ev.username) || ctx.world.isPlayerIgnored(ev.username))
    ) {
      return null
    }
    const line = formatInGameBncsChatEvent113c(
      ev.eventId,
      ev.username ?? '',
      unwrapStormWin1252GbkString(ev.text ?? ''),
      ctx.world.lang,
    )
    const recordInGameTarget = (): void => {
      const replyTarget = extractBncsReplyTarget113c(ev.username ?? '')
      if (!replyTarget) return
      if (isIncomingWhisper) {
        ctx.lastIncomingWhisperTargetValue = replyTarget
        ctx.world.recordIncomingWhisperTarget(replyTarget)
      } else if (isOutgoingWhisper) {
        ctx.lastOutgoingWhisperTargetValue = replyTarget
        ctx.world.recordOutgoingWhisperTarget(replyTarget)
      }
    }
    if (!line) {
      recordInGameTarget()
      return null
    }
    const prevLastChatId = ctx.world.chatLog.at(-1)?.id ?? 0
    ctx.world.apply({ type: 'Chat', kind: 'system', eventType: 0x04, text: line.text, color: line.color }, nowMs)
    ctx.hudModel.syncFromWorld()
    const entry = ctx.world.chatLog.at(-1)
    if (entry && (entry.id ?? 0) > prevLastChatId) {
      recordInGameTarget()
      const bncsEntry: ChatLogEntry = { ...entry, source: 'bncs' }
      for (const listener of ctx.chatListeners) {
        listener(bncsEntry)
      }
      return bncsEntry
    }
    return null
  }
  const formatted = formatBncsChatEvent113c(ev, ctx.world.lang)
  if (!formatted) return null
  const prevLastChatId = ctx.world.chatLog.at(-1)?.id ?? 0
  if (formatted.kind === 'whisper') {
    ctx.world.apply(
      {
        type: 'Chat',
        kind: 'whisper',
        eventType: formatted.eventType,
        from: formatted.sender,
        text: formatted.rawMessage,
        color: formatted.color,
      },
      nowMs,
    )
  } else if (formatted.kind === 'say') {
    ctx.world.apply(
      {
        type: 'Chat',
        kind: 'say',
        from: formatted.sender,
        text: formatted.rawMessage,
        color: formatted.color,
      },
      nowMs,
    )
  } else {
    ctx.world.apply(
      {
        type: 'Chat',
        kind: 'system',
        eventType: formatted.eventType,
        ...(formatted.sender ? { from: formatted.sender } : {}),
        text: formatted.text,
        color: formatted.color,
      },
      nowMs,
    )
  }
  ctx.hudModel.syncFromWorld()
  const entry = ctx.world.chatLog.at(-1)
  if (entry && (entry.id ?? 0) > prevLastChatId) {
    // Only update /r reply targets once world.apply accepts the whisper (never for squelched/ignored senders).
    if (isIncomingWhisper) {
      const replyTarget = extractBncsReplyTarget113c(ev.username ?? formatted.sender)
      if (replyTarget) {
        ctx.lastIncomingWhisperTargetValue = replyTarget
      }
    } else if (isOutgoingWhisper) {
      const replyTarget = extractBncsReplyTarget113c(ev.username ?? formatted.sender)
      if (replyTarget) {
        ctx.lastOutgoingWhisperTargetValue = replyTarget
      }
    }
    const bncsEntry: ChatLogEntry = {
      ...entry,
      source: 'bncs',
      ...(formatted.channelName ? { channelName: formatted.channelName } : {}),
    }
    for (const listener of ctx.chatListeners) {
      listener(bncsEntry)
    }
    return bncsEntry
  }
  return null
}

  /**
   * S2C `0x61 07` after the Bink `D2X_OUT` video: D2Client `0x6fb39e4d` flags the game as completed and
   * `0x6faf2850` sends C2S `0x69` LeaveGame. After the game loop, `0x6faf52b3` rewrites the cached character
   * progression and decides whether the victory screen `0x6faf3a70` runs (`computeGameCompletion113c`).
   */
export function completeSessionGame(ctx: SessionContext): void {
  const name = ctx.selectedCharValue
  const character = name === null ? undefined : ctx.charactersValue.find((c) => c.name === name)
  if (!character) {
    ctx.handleUnexpectedDisconnect(
      `S2C 0x61 7 (game completed): no realm character summary for ${name ?? '(no character selected)'}`,
    )
    return
  }
  if (character.progression === undefined) {
    ctx.handleUnexpectedDisconnect(
      `S2C 0x61 7 (game completed): realm character summary for ${character.name} has no progression`,
    )
    return
  }
  const completion = computeGameCompletion113c(ctx.world.difficulty, {
    name: character.name,
    charClass: character.charClass,
    hardcore: character.hardcore,
    expansion: character.expansion,
    progression: character.progression,
  })
  // 0x6faf52fd writes the new progression into the client's cached character info.
  ctx.charactersValue = ctx.charactersValue.map((c) =>
    c === character ? { ...c, progression: completion.newProgression } : c,
  )
  ctx.pendingGameCompletionValue = completion
  // Single Player: the cached char info is the local `.d2s` header, so the rewrite is persisted once the
  // local game has been saved and closed (realm characters are persisted by the realm instead).
  const writeProgression = ctx.localProgressionWriter
  void ctx.leaveGame(
    writeProgression
      ? () => writeProgression(character.name, completion.newProgression)
      : undefined,
  )
}

  /**
   * Seeds `QuestLogState.classicEndgameTitleBits` (`WORD [pGameInfo + 0x1EB]`) from the currently
   * selected character's flags & progression on game entry so `0x6FAF2BD0` preserves low/upper flags.
   */
export function seedClassicEndgameFlagsFromSelectedChar(ctx: SessionContext): void {
  const name = ctx.selectedCharValue
  const character = name === null ? undefined : ctx.charactersValue.find((c) => c.name === name)
  if (!character) return
  const flagsWord = packCharacterFlagsWord113c({
    hardcore: character.hardcore,
    expansion: character.expansion,
    progression: character.progression,
  })
  ctx.world.questLog.seedClassicEndgameFlags113c(flagsWord)
}

  /**
   * `D2Client.dll 0x6FAF2BD0` (`TriggerClassicEndgame`): immediately writes updated Classic
   * progression `((classicEndgameTitleBits >> 8) & 0x1f)` (`(difficulty + 1) * 4`) back into the
   * cached character info when S2C `0x5D` (`flags & 2`, quest 23) fires on a Classic character.
   */
export function onSessionClassicEndgameTriggered(ctx: SessionContext): void {
  const name = ctx.selectedCharValue
  const character = name === null ? undefined : ctx.charactersValue.find((c) => c.name === name)
  if (!character) return
  const newProg = (ctx.world.questLog.classicEndgameTitleBits >> 8) & 0x1f
  if (newProg > 0 && character.progression !== newProg) {
    ctx.charactersValue = ctx.charactersValue.map((c) =>
      c === character ? { ...c, progression: newProg } : c,
    )
  }
}

  /**
   * `D2Client.dll 0x6FB5C530` (`SaveCharacterD2S`): updates the cached character entry from the
   * extracted `u16` `WORD [pGameInfo + 0x1EB]` flags/progression word (`+0x18` for `version <= 0x5B`,
   * `+0x24` for `version > 0x5B`) and forwards the validated `.d2s` payload to `onSaveCharacterD2s`.
   */
export function onSessionCompletedSaveD2s(
  ctx: SessionContext,
  bytes: Uint8Array,
  flagsWord: number,
): void {
  const charName = ctx.selectedCharValue ?? (ctx.world.self.name || '')
  if (!charName) return
  const word = flagsWord & 0xffff
  const character = ctx.charactersValue.find((c) => c.name === charName)
  if (character) {
    const nextHardcore = (word & 0x04) !== 0
    const nextDead = (word & 0x08) !== 0
    const nextExpansion = (word & 0x20) !== 0
    const nextLadder = (word & 0x40) !== 0
    const nextProgression = (word >> 8) & 0x1f
    if (
      character.hardcore !== nextHardcore ||
      character.dead !== nextDead ||
      character.expansion !== nextExpansion ||
      character.ladder !== nextLadder ||
      character.progression !== nextProgression
    ) {
      ctx.charactersValue = ctx.charactersValue.map((c) =>
        c === character
          ? {
              ...c,
              hardcore: nextHardcore,
              dead: nextDead,
              expansion: nextExpansion,
              ladder: nextLadder,
              progression: nextProgression,
            }
          : c,
      )
    }
  }
  if (ctx.onSaveCharacterD2sSink !== null) {
    void ctx.onSaveCharacterD2sSink(charName, bytes, word)
  }
}

  /**
   * Builds and records the Classic victory-screen completion (`0x6FAF51E3..0x6FAF5287 -> 0x6FAF3A70`)
   * when exiting a game with `classicEndgameTitleFlag` (`[0x6FBCC388]`) set.
   */
export function prepareClassicEndgameCompletionOnLeave(
  ctx: SessionContext,
): (() => void) | undefined {
  if (ctx.pendingGameCompletionValue !== null || !ctx.world.questLog.classicEndgameTitleFlag) {
    return undefined
  }
  ctx.world.questLog.classicEndgameTitleFlag = false
  const diff = ctx.world.difficulty
  if (!Number.isInteger(diff) || diff < 0 || diff > 2) {
    return undefined
  }
  const name = ctx.selectedCharValue ?? (ctx.world.self.name || null)
  const character = name === null ? undefined : ctx.charactersValue.find((c) => c.name === name)
  const bits = ctx.world.questLog.classicEndgameTitleBits
  const charSummary = character
    ? {
        name: character.name,
        charClass: character.charClass,
        hardcore: character.hardcore,
        expansion: false,
        progression: character.progression ?? ((bits >> 8) & 0x1f),
      }
    : {
        name: name ?? '',
        charClass: (ctx.world.self.charClass ?? 0) as GameCompletionCharacter['charClass'],
        hardcore: (bits & 0x04) !== 0,
        expansion: false,
        progression: (bits >> 8) & 0x1f,
      }
  const completion = computeClassicGameCompletion113c(diff, charSummary)
  if (character) {
    ctx.charactersValue = ctx.charactersValue.map((c) =>
      c === character ? { ...c, progression: completion.newProgression } : c,
    )
  }
  ctx.pendingGameCompletionValue = completion
  const writeProgression = ctx.localProgressionWriter
  return writeProgression && charSummary.name
    ? () => writeProgression(charSummary.name, completion.newProgression)
    : undefined
}

  /**
   * Refresh frontend input/HUD display state, snap local movement predictor & camera to the
   * latest known server position, and (when in-game, throttled to 1000ms) request authoritative
   * server position resync via C2S `0x4B RequestEntityUpdate` (D2Game `Rcv0x4B_RequestEntityUpdate`
   * `0x6FCEC6E0` -> S2C `0x15 ReassignPlayer`).
   */
export function refreshSessionDisplayAndResync(
  ctx: SessionContext,
  nowMs: number = performance.now(),
): { readonly sentNetworkResync: boolean } {
  ctx.commandMapper.resetInputState()
  if (ctx.world.self.x > 0 && ctx.world.self.y > 0) {
    ctx.predictor.setPosition(ctx.world.self.x, ctx.world.self.y)
    ctx.camera.snapTo(ctx.world.self.x, ctx.world.self.y)
    ctx.syncActiveAreaFromPlayerPosition({ emitHudSync: true })
  }
  ctx.hudModel.syncFromWorld()
  ctx.hudManager.refreshDisplayState(nowMs)

  let sentNetworkResync = false
  if (
    ctx.phaseValue === 'ingame' &&
    ctx.gameAdapter !== null &&
    nowMs - ctx.lastResyncNetworkAtMs >= 1000
  ) {
    ctx.lastResyncNetworkAtMs = nowMs
    // 1.13c D2Client.dll 0x6FADB1E0..0x6FADB240 (Issue #1712):
    // C2S 0x4B RequestEntityUpdate is NEVER sent for the local player (`cmp [0x6FBCBBFC], esi ; je` @ 0x6FADB1EC);
    // it is only sent for non-local units (e.g. non-local merc or units with unit+0xC4 bit 0x00800000 & unit+0xC8 bit 0x20).
    const selfUnitId = ctx.world.self.unitId || ctx.world.selfId || 0
    const sentKeys = new Set<string>()
    const mercUnitId = ctx.world.merc?.mercId || ctx.world.self.mercId || 0
    if (mercUnitId > 0 && !ctx.world.merc?.isDead) {
      ctx.dispatchCommand(
        { type: 'RequestEntityUpdate', unitType: 1, unitId: mercUnitId },
        nowMs,
      )
      sentKeys.add(`1:${mercUnitId}`)
      sentNetworkResync = true
    }
    for (const u of ctx.world.units.values()) {
      if (u.unitType === 'player' && u.id === selfUnitId) {
        continue
      }
      const uAny = u as { flags?: number; flagsEx?: number }
      if (((uAny.flags ?? 0) & 0x00800000) !== 0 && ((uAny.flagsEx ?? 0) & 0x00000020) !== 0) {
        uAny.flags = (uAny.flags! & ~0x00800000) >>> 0
        uAny.flagsEx = (uAny.flagsEx! & ~0x00000020) >>> 0
        const uTypeId =
          u.unitType === 'player'
            ? 0
            : u.unitType === 'monster'
              ? 1
              : u.unitType === 'object'
                ? 2
                : u.unitType === 'missile'
                  ? 3
                  : u.unitType === 'item'
                    ? 4
                    : 5
        const key = `${uTypeId}:${u.id}`
        if (!sentKeys.has(key)) {
          ctx.dispatchCommand(
            { type: 'RequestEntityUpdate', unitType: uTypeId, unitId: u.id },
            nowMs,
          )
          sentKeys.add(key)
          sentNetworkResync = true
        }
      }
    }
  }

  return { sentNetworkResync }
}
