/** Battle.net lobby chat, create/join game validation, game list sync, and recent realm games cache. */

import { CHAR_CLASS_ID_TO_CAMPFIRE } from './campfire-layout.ts'
import {
  isChiFrontendActive,
  resolveClassNameByTbl,
  resolveStringByTblId,
} from './localization.ts'
import { isDifficultyUnlocked } from './shared.ts'
import {
  LOBBY_CHAT_MAX_ENTRIES,
  type BnetFlowState,
  type IncomingLobbyChatEntryInput,
  type JoinGameDetailLine,
  type LobbyChatEntry,
  type LobbyJoinGameInfo,
  type RosterCharacter,
} from './types.ts'

/**
 * Check whether the `CREATE GAME` button should be enabled per `D2Multi.dll` (`0x6f9e3af0..0x6f9e3c49`).
 */
export function canSubmitCreateGame(state: BnetFlowState): boolean {
  const trimmedGame = state.gameName.trim()
  if (trimmedGame.length < 1 || trimmedGame.length > 15) return false
  const maxP = Number.parseInt(state.maxPlayers.trim(), 10)
  if (!Number.isFinite(maxP) || maxP < 1 || maxP > 8) return false
  if (state.charDifferenceEnabled) {
    const diff = Number.parseInt(state.charDifference.trim(), 10)
    if (!Number.isFinite(diff) || diff < 1 || diff > 99) return false
  }
  const selectedChar = state.roster[state.selectedSlotIndex]
  if (selectedChar && !isDifficultyUnlocked(selectedChar, state.difficulty)) return false
  return true
}

/**
 * Check whether the `JOIN GAME` button should be enabled per `D2Multi.dll` (`0x6f9e1870`):
 * enabled iff `gameName` has length >= 1 (`cmp byte [eax], 0; sete al; not al; and al, 1`).
 */
export function canSubmitJoinGame(state: BnetFlowState): boolean {
  const trimmedGame = state.gameName.trim()
  return trimmedGame.length >= 1 && trimmedGame.length <= 15
}

const JOIN_GAME_CLASS_NAMES_113C: Readonly<Record<number, string>> = {
  0: 'Amazon',
  1: 'Sorceress',
  2: 'Necromancer',
  3: 'Paladin',
  4: 'Barbarian',
  5: 'Druid',
  6: 'Assassin',
} as const

/**
 * Format right-hand Game Details TextBox lines for a selected realm game in the Join Game sub-panel
 * per `D2Multi.dll` `0x6f9e3280` (`.rdata` format strings `0x6f9e7504..0x6f9e75d7`):
 * 1. If `description` is non-empty: `description` (color 0 White), then blank line `""`.
 * 2. `"Elapsed Time: %d:%02d:%02d"` (`0x6f9e75bc`, color 0).
 * 3. If `levelDiff < 100` (`0x64`):
 *    - `levelDiff === 0`: `"Level %d"` (`0x6f9e75a0`, `creatorLevel`, color 0).
 *    - `1 <= levelDiff < 100`: `"Level %d to %d"` (`0x6f9e75ac`, `max(1, creatorLevel - levelDiff)`..`min(99, creatorLevel + levelDiff)`, color 0).
 * 4. If `1 <= maxPlayers < 8`: `"Up to %d Players"` (`0x6f9e758c`, color 0).
 * 5. Blank line `""` (`0x6f9e75d7`).
 * 6. For each player with non-empty `name`:
 *    - `player.name` (color 0 White).
 *    - `"Level %d <ClassName>"` (`0x6f9e7504..0x6f9e757c`, color 5 DarkGray per `push 0x5; call 0x6f9d7c5c` @ `0x6f9e347f`).
 */
export function formatJoinGameDetailLines(
  info: LobbyJoinGameInfo | null | undefined,
  strings?: Readonly<Record<string, unknown>>,
): readonly JoinGameDetailLine[] {
  if (!info) {
    return []
  }
  // Per D2MCPClient.dll (0x6fa26280) & D2Multi.dll (0x6f9e3280):
  // Live d2cs MCP_GAMEINFO (0x06) sets `status` to the game status bitmask
  // (e.g. 0x00300004 where bit 0x04 = GAME_STAT_OPEN), whereas 0xffffffff / 0xfffffffe
  // or closed status ((status & 0x04) === 0 when status !== 0) indicates an unavailable game.
  const statusU32 = (info.status ?? 0) >>> 0
  if (
    statusU32 === 0xffffffff ||
    statusU32 === 0xfffffffe ||
    (statusU32 !== 0 && (statusU32 & 0x04) === 0) ||
    (statusU32 === 0 && info.maxPlayers === 0 && info.players.length === 0)
  ) {
    return []
  }
  const useChi = isChiFrontendActive()
  const lines: JoinGameDetailLine[] = []
  const desc = info.description ?? ''
  if (desc.length > 0) {
    lines.push({ text: desc, color: 0 })
    lines.push({ text: '', color: 0 })
  }

  const totalSec = Math.max(0, Math.floor(info.uptimeSec || 0))
  const hours = Math.floor(totalSec / 3600)
  const minutes = Math.floor((totalSec % 3600) / 60)
  const seconds = totalSec % 60
  const elapsedFormatted = `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
  lines.push({
    text: useChi ? `已進行時間：${elapsedFormatted}` : `Elapsed Time: ${elapsedFormatted}`,
    color: 0,
  })

  if (
    info.levelDiff !== undefined &&
    info.creatorLevel !== undefined &&
    info.levelDiff >= 0 &&
    info.levelDiff < 100
  ) {
    if (info.levelDiff === 0) {
      lines.push({
        text: useChi ? `等級 ${info.creatorLevel}` : `Level ${info.creatorLevel}`,
        color: 0,
      })
    } else {
      const minLvl = Math.max(1, info.creatorLevel - info.levelDiff)
      const maxLvl = Math.min(99, info.creatorLevel + info.levelDiff)
      lines.push({
        text: useChi ? `等級 ${minLvl} 到 ${maxLvl}` : `Level ${minLvl} to ${maxLvl}`,
        color: 0,
      })
    }
  }

  if (info.maxPlayers >= 1 && info.maxPlayers < 8) {
    lines.push({
      text: useChi ? `最多 ${info.maxPlayers} 位玩者` : `Up to ${info.maxPlayers} Players`,
      color: 0,
    })
  }

  lines.push({ text: '', color: 0 })

  for (const p of info.players) {
    if (!p.name) continue
    lines.push({ text: p.name, color: 0 })
    const campfireId = CHAR_CLASS_ID_TO_CAMPFIRE[p.charClass]
    const className = campfireId
      ? resolveClassNameByTbl(campfireId, strings)
      : JOIN_GAME_CLASS_NAMES_113C[p.charClass]
    lines.push({
      text: useChi
        ? className
          ? `等級 ${p.level} ${className}`
          : `等級 ${p.level}`
        : className
          ? `Level ${p.level} ${className}`
          : `Level ${p.level}`,
      color: 5,
    })
  }

  return lines
}

/**
 * Reset the Battle.net Lobby Create/Join Game form fields (`D2Multi.dll` `0x6f9e4bc0` & `0x6f9e533f..0x6f9e535c`)
 * when entering the lobby from Character Select or returning from an in-game session, preventing
 * stale `gameName` or `gamePassword` values from leaking into subsequent room creations.
 */
export function resetLobbyGameFormState(state: BnetFlowState): void {
  state.gameName = ''
  state.gamePassword = ''
  state.gameDescription = ''
  state.selectedGameName = ''
  state.selectedGameInfo = null
  state.joinGameListScroll = 0
  state.joinGameDetailsScroll = 0
  state.createGameError = null
}

/**
 * Toggle the iconic Battle.net Lobby Chat Gem (`gembutton.dc6` at `(398, 474)`).
 * Resolves `.tbl` `5334` (`Gem Activated`), `5335` (`Gem Deactivated`), or `5336` (`Perfect Gem Activated`)
 * (`D2Multi.dll` @ `0x6f9dc660`) and records a structured chat entry with `color: 3` (Blue).
 */
export function toggleChatGem(
  state: BnetFlowState,
  strings?: Readonly<Record<string, unknown>>,
  options?: { readonly perfect?: boolean | undefined } | boolean,
): LobbyChatEntry | null {
  if (state.stage !== 'bnet_lobby') return null
  state.gemActivated = !state.gemActivated
  const isPerfect = typeof options === 'boolean' ? options : Boolean(options?.perfect)
  const tblId: 5334 | 5335 | 5336 = state.gemActivated
    ? isPerfect
      ? 5336
      : 5334
    : 5335
  const fallbackKey =
    tblId === 5336
      ? 'lobby.perfectGemActivated'
      : tblId === 5334
        ? 'lobby.gemActivated'
        : 'lobby.gemDeactivated'
  const text = resolveStringByTblId(strings, tblId, fallbackKey)
  const entry: LobbyChatEntry = {
    text,
    color: 3,
    kind: 'gem',
    tblId,
  }
  state.chatMessages.push(text)
  state.chatEntries.push(entry)
  while (state.chatMessages.length > LOBBY_CHAT_MAX_ENTRIES) {
    state.chatMessages.shift()
  }
  while (state.chatEntries.length > LOBBY_CHAT_MAX_ENTRIES) {
    state.chatEntries.shift()
  }
  return entry
}

/**
 * Append a Battle.net channel message (`SID_CHATEVENT 0x0F`, `D2Multi.dll` `0x6f9ea120`) into the
 * Battle.net Lobby chat window (`state.chatMessages` / `state.chatEntries`), while strictly rejecting:
 * - Any D2GS in-game packet (`entry.source === 'd2gs'`, `D2Client.dll` `0x6fb2dee0` `S2C 0x26` /
 *   `0x6fb2e200` `S2C 0x5A`, including `earlyEvents` drained before `inGameAssetsPromise` resolves).
 * - Any message arriving while entering a game, in-game, or replaying (`D2Multi` lobby dialog closed).
 *
 * Clamps out-of-range color indices (`< 0` or `>= 13`) to `0` (White) per `D2Win.dll` `0x6f8f283a`.
 */
export function appendIncomingLobbyChatMessage(
  state: BnetFlowState,
  entry: IncomingLobbyChatEntryInput,
  context: {
    readonly inGameView: boolean
    readonly sessionPhase: string
  },
): boolean {
  if (context.inGameView) return false
  if (entry.source === 'd2gs') return false
  if (
    context.sessionPhase === 'ingame' ||
    context.sessionPhase === 'entering-game' ||
    context.sessionPhase === 'replay'
  ) {
    return false
  }
  if (state.stage === 'in_game') return false

  if (entry.channelName && entry.channelName.trim()) {
    state.channelName = entry.channelName.trim()
  }

  const lobbyText =
    entry.kind === 'say' && entry.from && !entry.text.startsWith('<')
      ? `<${entry.from}> ${entry.rawText ?? entry.text}`
      : entry.text
  if (!lobbyText) return false
  // Only dedup consecutive identical local `say` echoes; never drop repeated BNCS `/f l` / `/help` system lines.
  if (entry.kind === 'say' && state.chatMessages[state.chatMessages.length - 1] === lobbyText) {
    return false
  }
  const normalizedColor =
    typeof entry.color === 'number' &&
    Number.isInteger(entry.color) &&
    entry.color >= 0 &&
    entry.color < 13
      ? entry.color
      : 0

  state.chatMessages.push(lobbyText)
  state.chatEntries.push({
    text: lobbyText,
    color: normalizedColor,
    kind:
      entry.kind === 'whisper'
        ? 'whisper'
        : entry.kind === 'system'
          ? 'system'
          : 'chat',
  })
  while (state.chatMessages.length > LOBBY_CHAT_MAX_ENTRIES) {
    state.chatMessages.shift()
  }
  while (state.chatEntries.length > LOBBY_CHAT_MAX_ENTRIES) {
    state.chatEntries.shift()
  }
  state.lobbyChatScroll = 0
  return true
}

/**
 * Click `CREATE GAME` on Stage 5 Battle.net Lobby -> transitions to Stage 6 (`door_loading`).
 */
export function submitCreateGame(state: BnetFlowState): boolean {
  if (state.stage !== 'bnet_lobby') return false
  if (!canSubmitCreateGame(state)) {
    return false
  }
  const trimmedGame = state.gameName.trim()
  const maxP = Number.parseInt(state.maxPlayers.trim(), 10)
  if (state.charDifferenceEnabled) {
    const diff = Number.parseInt(state.charDifference.trim(), 10)
    state.charDifference = String(diff)
  }
  state.gameName = trimmedGame
  state.maxPlayers = String(maxP)
  state.createGameError = null
  state.stage = 'door_loading'
  state.stageTicks = 0
  state.doorFrame = 0
  state.sceneReady = false
  state.activeInput = null
  return true
}

const RECENT_REALM_GAMES_STORAGE_KEY = 'd2_recent_realm_games_v1'

const RECENT_REALM_GAMES_TTL_MS = 30 * 60 * 1000

const RECENT_REALM_GAMES_MAX = 12

interface RecentRealmGameRecord {
  readonly name: string
  readonly host: string
  readonly updatedAt: number
}

const memoryRecentRealmGames: RecentRealmGameRecord[] = []

function readRecentRealmGameRecords(nowMs = Date.now()): RecentRealmGameRecord[] {
  const byKey = new Map<string, RecentRealmGameRecord>()
  const addRecord = (rec: RecentRealmGameRecord) => {
    const trimmed = rec.name.trim()
    if (!trimmed || nowMs - rec.updatedAt > RECENT_REALM_GAMES_TTL_MS) return
    const hostKey = (rec.host || 'default').trim().toLowerCase()
    const key = `${hostKey}::${trimmed.toLowerCase()}`
    const prev = byKey.get(key)
    if (!prev || rec.updatedAt >= prev.updatedAt) {
      byKey.set(key, { name: trimmed, host: hostKey, updatedAt: rec.updatedAt })
    }
  }
  for (const rec of memoryRecentRealmGames) {
    addRecord(rec)
  }
  try {
    if (typeof globalThis.localStorage !== 'undefined') {
      const raw = globalThis.localStorage.getItem(RECENT_REALM_GAMES_STORAGE_KEY)
      if (raw) {
        const parsed = JSON.parse(raw) as unknown
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (
              item &&
              typeof item === 'object' &&
              typeof (item as { name?: unknown }).name === 'string' &&
              typeof (item as { updatedAt?: unknown }).updatedAt === 'number'
            ) {
              addRecord({
                name: (item as { name: string }).name,
                host:
                  typeof (item as { host?: unknown }).host === 'string'
                    ? (item as { host: string }).host
                    : 'default',
                updatedAt: (item as { updatedAt: number }).updatedAt,
              })
            }
          }
        }
      }
    }
  } catch {
    // Ignore storage access errors in headless/restricted environments
  }
  return [...byKey.values()].sort((a, b) => b.updatedAt - a.updatedAt)
}

function writeRecentRealmGameRecords(records: readonly RecentRealmGameRecord[]): void {
  const capped = records.slice(0, RECENT_REALM_GAMES_MAX * 2)
  memoryRecentRealmGames.length = 0
  memoryRecentRealmGames.push(...capped)
  try {
    if (typeof globalThis.localStorage !== 'undefined') {
      globalThis.localStorage.setItem(RECENT_REALM_GAMES_STORAGE_KEY, JSON.stringify(capped))
    }
  } catch {
    // Ignore storage access errors
  }
}

/**
 * Record a known/recent realm room name (created, joined, or discovered via `0x1F` / `MCP_GAMEINFO`)
 * so `refreshJoinGameList` can probe `MCP_GAMEINFO (0x06)` for rooms that are still open on `d2cs`
 * (`GAME_STAT_OPEN = 0x04`) even when PvPGN `d2cs_gamelist_cb` omits `0`-player or passworded rooms
 * from `MCP_GAMELIST (0x05)`.
 */
export function recordRecentRealmGameName(
  gameName: string,
  host: string | null | undefined = 'default',
  nowMs = Date.now(),
): void {
  const trimmed = gameName.trim()
  if (!trimmed) return
  const hostKey = (host || 'default').trim().toLowerCase()
  const records = readRecentRealmGameRecords(nowMs).filter(
    (r) => !(r.host === hostKey && r.name.toLowerCase() === trimmed.toLowerCase()),
  )
  records.unshift({ name: trimmed, host: hostKey, updatedAt: nowMs })
  writeRecentRealmGameRecords(records)
}

export function removeRecentRealmGameName(
  gameName: string,
  host: string | null | undefined = 'default',
  nowMs = Date.now(),
): void {
  const trimmed = gameName.trim()
  if (!trimmed) return
  const hostKey = (host || 'default').trim().toLowerCase()
  const records = readRecentRealmGameRecords(nowMs).filter(
    (r) =>
      !(
        (r.host === hostKey || r.host === 'default') &&
        r.name.toLowerCase() === trimmed.toLowerCase()
      ),
  )
  writeRecentRealmGameRecords(records)
}

export function getRecentRealmGameNames(
  host: string | null | undefined = 'default',
  nowMs = Date.now(),
): readonly string[] {
  const hostKey = (host || 'default').trim().toLowerCase()
  const seen = new Set<string>()
  const out: string[] = []
  for (const r of readRecentRealmGameRecords(nowMs)) {
    if (r.host !== hostKey && r.host !== 'default') continue
    const k = r.name.toLowerCase()
    if (seen.has(k)) continue
    seen.add(k)
    out.push(r.name)
    if (out.length >= RECENT_REALM_GAMES_MAX) break
  }
  return out
}

/**
 * Returns `true` when an `MCP_GAMEINFO (0x06)` response represents an open game on `d2cs`
 * (`GAME_STAT_OPEN = 0x04` bit set, or `status === 0` with valid `maxPlayers > 0`).
 */
export function isRealmGameInfoOpen(info: LobbyJoinGameInfo | null | undefined): boolean {
  if (!info) return false
  const statusU32 = (info.status ?? 0) >>> 0
  if (statusU32 === 0xffffffff || statusU32 === 0xfffffffe) return false
  if (statusU32 !== 0) {
    return (statusU32 & 0x04) !== 0
  }
  return info.maxPlayers > 0 || info.players.length > 0
}

/**
 * Check whether an `MCP_GAMEINFO (0x06)` game status bitmask is compatible with the active
 * character's Hardcore (`0x00000800`) and Expansion (`0x00100000`) flags per `d2cs_gamelist_cb`.
 */
export function isRealmGameStatusCompatibleWithCharacter(
  status: number,
  char: Pick<RosterCharacter, 'isHardcore' | 'isExpansion'> | null | undefined,
): boolean {
  const statusU32 = status >>> 0
  if (statusU32 === 0 || !char) return true
  const gameIsHardcore = (statusU32 & 0x00000800) !== 0
  if (gameIsHardcore !== Boolean(char.isHardcore)) return false
  const gameIsExpansion = (statusU32 & 0x00100000) !== 0
  if (gameIsExpansion !== Boolean(char.isExpansion)) return false
  return true
}

/**
 * Apply an incoming or finalized `MCP_GAMELIST (0x05)` game list to `BnetFlowState`
 * (`D2Multi.dll` `0x6f9e2120` & `0x6f9e1f80`):
 * - Deduplicates games by `index` (when `index > 0`) and case-insensitive `name`.
 * - During incremental streaming (`finalized === false`), preserves existing `realmGames`
 *   entries that have not yet been replaced so periodic background refreshes never flicker.
 * - When `finalized` is true (`0x6f9e1f80` on end-of-list sentinel):
 *   - If `selectedGameName` is still present in the refreshed list, preserves it.
 *   - If `selectedGameName` is no longer present in the refreshed list, clears `selectedGameName`
 *     and `selectedGameInfo` (and clears `gameName` if it still held the vanished `selectedGameName`).
 * - If no game is currently selected (`selectedGameName === ''`) and `gameName` input is empty,
 *   auto-selects the first available game and sets `gameName` to it.
 */
export function applyRealmGamesToFlowState(
  state: BnetFlowState,
  games: readonly {
    readonly index?: number | undefined
    readonly name: string
    readonly description: string
    readonly playerCount: number
    readonly status?: number | undefined
    readonly flags?: number | undefined
  }[],
  options?: {
    readonly finalized?: boolean | undefined
  },
): {
  readonly selectedGameName: string
  readonly shouldFetchGameInfo: boolean
} {
  const finalized = options?.finalized ?? true
  const deduped: {
    readonly index: number
    readonly name: string
    readonly description: string
    readonly playerCount: number
    readonly flags: number
  }[] = []

  const addOrUpdate = (
    g: {
      readonly index?: number | undefined
      readonly name: string
      readonly description: string
      readonly playerCount: number
      readonly status?: number | undefined
      readonly flags?: number | undefined
    },
    fallbackIdx: number,
  ): void => {
    if (!g.name || g.playerCount < 0) return
    const rawFlags = (g.status ?? g.flags ?? 0) >>> 0
    if (rawFlags !== 0 && (rawFlags & 0x04) === 0) return
    const idxVal = g.index ?? fallbackIdx
    const lower = g.name.toLowerCase()
    const existingIdx = deduped.findIndex(
      (item) => (idxVal !== 0 && item.index === idxVal) || item.name.toLowerCase() === lower,
    )
    const entry = {
      index: idxVal,
      name: g.name,
      description: g.description,
      playerCount: g.playerCount,
      flags: rawFlags,
    }
    if (existingIdx >= 0) {
      deduped[existingIdx] = entry
    } else {
      deduped.push(entry)
    }
  }

  for (let i = 0; i < games.length; i++) {
    addOrUpdate(games[i]!, i)
  }

  if (!finalized && state.realmGames.length > 0) {
    for (let i = 0; i < state.realmGames.length; i++) {
      const prev = state.realmGames[i]!
      const lower = prev.name.toLowerCase()
      const alreadyInNew = deduped.some(
        (item) => (prev.index !== 0 && item.index === prev.index) || item.name.toLowerCase() === lower,
      )
      if (!alreadyInNew) {
        deduped.push(prev)
      }
    }
  }

  state.realmGames = deduped
  const maxListScroll = Math.max(0, deduped.length - 11)
  state.joinGameListScroll = Math.max(0, Math.min(state.joinGameListScroll, maxListScroll))

  const prevSelected = state.selectedGameName
  let shouldFetchGameInfo = false

  if (prevSelected !== '') {
    const matched = deduped.find((g) => g.name.toLowerCase() === prevSelected.toLowerCase())
    if (matched) {
      state.selectedGameName = matched.name
      if (
        state.lobbySubPanel === 'join' &&
        state.gameName.trim().toLowerCase() === prevSelected.toLowerCase()
      ) {
        state.gameName = matched.name
      }
      if (finalized) {
        shouldFetchGameInfo = true
      }
    } else if (finalized) {
      const wasMatchingInput = state.gameName.trim().toLowerCase() === prevSelected.toLowerCase()
      state.selectedGameName = ''
      state.selectedGameInfo = null
      state.joinGameDetailsScroll = 0
      if (wasMatchingInput && state.lobbySubPanel === 'join') {
        state.gameName = ''
      }
    }
  }

  if (state.selectedGameName === '') {
    const typedName = state.gameName.trim()
    if (typedName !== '') {
      const matchedByInput = deduped.find(
        (g) => g.name.toLowerCase() === typedName.toLowerCase(),
      )
      if (matchedByInput) {
        state.selectedGameName = matchedByInput.name
        state.selectedGameInfo = null
        state.joinGameDetailsScroll = 0
        if (state.lobbySubPanel === 'join') {
          state.gameName = matchedByInput.name
        }
        shouldFetchGameInfo = true
      }
    } else if (deduped[0]) {
      const firstName = deduped[0].name
      state.selectedGameName = firstName
      state.selectedGameInfo = null
      state.joinGameDetailsScroll = 0
      if (state.lobbySubPanel === 'join') {
        state.gameName = firstName
      }
      shouldFetchGameInfo = true
    }
  }

  return {
    selectedGameName: state.selectedGameName,
    shouldFetchGameInfo,
  }
}
