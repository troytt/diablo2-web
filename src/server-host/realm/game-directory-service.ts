/**
 * Pure closed-realm game room directory service (`src/server-host/realm/game-directory-service.ts`).
 *
 * Tracks active games with case-insensitive unique names, validates creation/join eligibility
 * directly against `validateCharacterStatusForGame_6FD0BAF0_113c` (exact 1.13c Exp/HC/Ladder/
 * dead-HC/difficulty progression rules), enforces password, max players (<= 8), and level diff.
 */

import type { CharClassId, GameInfoDetail, GameListEntry } from '../../netproto/index.ts'
import {
  compareFileTime113c,
  validateCharacterStatusForGame_6FD0BAF0_113c,
  type RealmFileTime113c,
} from '../realm-join-113c.ts'
import {
  RealmDomainError,
  canonicalRealmKey,
  constantTimeStringEquals,
  type RealmClock,
  type RealmDomainErrorCode,
} from './storage-types.ts'

export const DEFAULT_MAX_GAMES = 1000
export const MAX_PLAYERS_PER_GAME = 8
const MAX_GAME_NAME_LEN = 15
const MAX_GAME_DESC_LEN = 31
const MAX_GAME_PASSWORD_LEN = 15

export interface RealmGamePlayer {
  readonly name: string
  readonly accountName: string
  readonly charClass: CharClassId
  readonly level: number
  readonly joinedAt: number
}

/**
 * Read-only snapshot of a player's active game room presence (for `/whois` & `/where`).
 * Strictly omits game passwords; callers must also withhold `gameName` whenever `hasPassword` is true.
 */
export interface RealmPlayerGamePresence {
  readonly charName: string
  readonly accountName: string
  readonly charClass: CharClassId
  readonly level: number
  readonly gameId: number
  readonly gameName: string
  readonly hasPassword: boolean
  readonly difficulty: 0 | 1 | 2
  readonly expansion: boolean
  readonly hardcore: boolean
  readonly ladder: boolean
}

export interface RealmGameCharacterDescriptor {
  readonly charName: string
  readonly accountName: string
  readonly charClass: CharClassId
  readonly level: number
  /** `.d2s` byte `0x24`: `0x04` HC, `0x08` dead, `0x20` Exp, `0x40` Ladder. */
  readonly statusFlags: number
  /** `.d2s` byte `0x25`: act/difficulty progression (`0..31`). */
  readonly progression: number
  readonly playerInfoFileTime: RealmFileTime113c
}

export interface RealmGameRecord {
  readonly gameId: number
  readonly name: string
  readonly description: string
  readonly hasPassword: boolean
  readonly difficulty: 0 | 1 | 2
  readonly expansion: boolean
  readonly hardcore: boolean
  readonly ladder: boolean
  readonly maxPlayers: number
  readonly locked: boolean
  readonly levelDiff?: number | undefined
  readonly creatorName: string
  readonly creatorAccount: string
  readonly creatorLevel: number
  readonly createdAt: number
  readonly status: number
  readonly workerId?: number | undefined
  readonly players: readonly RealmGamePlayer[]
}

interface InternalGameEntry {
  readonly gameId: number
  readonly name: string
  readonly description: string
  readonly password?: string | undefined
  readonly difficulty: 0 | 1 | 2
  readonly expansion: boolean
  readonly hardcore: boolean
  readonly ladder: boolean
  maxPlayers: number
  locked: boolean
  readonly levelDiff?: number | undefined
  readonly creatorName: string
  readonly creatorAccount: string
  readonly creatorLevel: number
  readonly createdAt: number
  readonly status: number
  workerId?: number | undefined
  readonly players: Map<string, RealmGamePlayer>
}

export interface CreateRealmGameInput {
  readonly name: string
  readonly password?: string | undefined
  readonly description?: string | undefined
  readonly difficulty?: 0 | 1 | 2 | undefined
  readonly maxPlayers?: number | undefined
  readonly levelDiff?: number | undefined
  readonly creator: RealmGameCharacterDescriptor
  readonly workerId?: number | undefined
}

export interface ListRealmGamesFilter {
  readonly filter?: string | undefined
  readonly difficulty?: 0 | 1 | 2 | undefined
  readonly hardcore?: boolean | undefined
  readonly expansion?: boolean | undefined
  readonly ladder?: boolean | undefined
  readonly includeFull?: boolean | undefined
  readonly includePassworded?: boolean | undefined
}

export interface CheckJoinGameInput {
  readonly password?: string | undefined
  readonly character: RealmGameCharacterDescriptor
}

export interface GameDirectoryServiceOptions {
  readonly clock: RealmClock
  readonly maxGames?: number | undefined
  readonly ladderSeasonStart?: RealmFileTime113c | undefined
}

function isValidGameName(name: string): boolean {
  if (name.length < 1 || name.length > MAX_GAME_NAME_LEN) return false
  for (let i = 0; i < name.length; i++) {
    const ch = name.charCodeAt(i)
    if (ch < 0x20 || ch >= 0x7f) return false
  }
  return true
}

function buildGameStatusFlags(opts: {
  readonly hasPassword: boolean
  readonly difficulty: 0 | 1 | 2
  readonly expansion: boolean
  readonly hardcore: boolean
  readonly ladder: boolean
}): number {
  let flags = 0x00000004 // open/valid
  if (opts.hasPassword) flags |= 0x00000002
  if (opts.hardcore) flags |= 0x00000800
  if (opts.difficulty === 1) flags |= 0x00001000
  if (opts.difficulty === 2) flags |= 0x00002000
  if (opts.expansion) flags |= 0x00100000
  if (opts.ladder) flags |= 0x00200000
  return flags >>> 0
}

function mapStatusErrorToDomainError(internalCode: number): {
  readonly code: RealmDomainErrorCode
  readonly message: string
} {
  switch (internalCode) {
    case 0x08:
      return {
        code: 'GAME_EXPANSION_MISMATCH',
        message: 'Expansion characters cannot join Classic games',
      }
    case 0x09:
      return {
        code: 'GAME_EXPANSION_MISMATCH',
        message: 'Classic characters cannot join Expansion games',
      }
    case 0x19:
      return {
        code: 'GAME_LADDER_MISMATCH',
        message: 'Ladder characters cannot join Non-Ladder games',
      }
    case 0x1a:
      return {
        code: 'GAME_LADDER_MISMATCH',
        message: 'Non-Ladder characters cannot join Ladder games',
      }
    case 0x0a:
      return {
        code: 'CHARACTER_DEAD',
        message: 'Dead Hardcore characters cannot enter games',
      }
    case 0x0b:
      return {
        code: 'GAME_HARDCORE_MISMATCH',
        message: 'Hardcore characters cannot join Softcore games',
      }
    case 0x0c:
      return {
        code: 'GAME_HARDCORE_MISMATCH',
        message: 'Softcore characters cannot join Hardcore games',
      }
    case 0x0d:
      return {
        code: 'GAME_DIFFICULTY_LOCKED',
        message: 'Character has not unlocked Nightmare difficulty',
      }
    case 0x0e:
    default:
      return {
        code: 'GAME_DIFFICULTY_LOCKED',
        message: 'Character has not unlocked Hell difficulty',
      }
  }
}

export class GameDirectoryService {
  private readonly clock: RealmClock
  private readonly maxGames: number
  private readonly ladderSeasonStart: RealmFileTime113c
  private readonly byName = new Map<string, InternalGameEntry>()
  private readonly byId = new Map<number, InternalGameEntry>()
  private nextGameId = 1

  constructor(options: GameDirectoryServiceOptions) {
    this.clock = options.clock
    this.maxGames = options.maxGames ?? DEFAULT_MAX_GAMES
    this.ladderSeasonStart = options.ladderSeasonStart ?? { lo: 0, hi: 0 }
  }

  private allocateGameId(): number {
    for (let attempt = 0; attempt < 0xffff; attempt++) {
      const candidate = this.nextGameId
      this.nextGameId = candidate >= 0xffff ? 1 : candidate + 1
      if (!this.byId.has(candidate)) {
        return candidate
      }
    }
    throw new RealmDomainError('SERVER_FULL', 'No free game IDs available', 503)
  }

  private toPublicRecord(entry: InternalGameEntry): RealmGameRecord {
    return {
      gameId: entry.gameId,
      name: entry.name,
      description: entry.description,
      hasPassword: entry.password !== undefined && entry.password.length > 0,
      difficulty: entry.difficulty,
      expansion: entry.expansion,
      hardcore: entry.hardcore,
      ladder: entry.ladder,
      maxPlayers: entry.maxPlayers,
      locked: entry.locked,
      ...(entry.levelDiff !== undefined ? { levelDiff: entry.levelDiff } : {}),
      creatorName: entry.creatorName,
      creatorAccount: entry.creatorAccount,
      creatorLevel: entry.creatorLevel,
      createdAt: entry.createdAt,
      status: entry.status,
      ...(entry.workerId !== undefined ? { workerId: entry.workerId } : {}),
      players: Array.from(entry.players.values()),
    }
  }

  private resolveEntry(gameIdOrName: number | string): InternalGameEntry | undefined {
    if (typeof gameIdOrName === 'number') {
      return this.byId.get(gameIdOrName)
    }
    return this.byName.get(canonicalRealmKey(gameIdOrName))
  }

  /** Registers a new realm game whose Exp/HC/Ladder flags derive directly from its creator. */
  createGame(input: CreateRealmGameInput): RealmGameRecord {
    const name = typeof input.name === 'string' ? input.name.trim() : ''
    if (!isValidGameName(name)) {
      throw new RealmDomainError(
        'INVALID_GAME_NAME',
        `Game name must be 1–${MAX_GAME_NAME_LEN} printable ASCII characters`,
        400,
      )
    }
    const key = canonicalRealmKey(name)
    if (this.byName.has(key)) {
      throw new RealmDomainError('GAME_ALREADY_EXISTS', `Game "${name}" already exists`, 409)
    }
    if (this.byName.size >= this.maxGames) {
      throw new RealmDomainError('SERVER_FULL', 'Maximum active game count reached', 503)
    }

    if (
      input.difficulty !== undefined &&
      input.difficulty !== 0 &&
      input.difficulty !== 1 &&
      input.difficulty !== 2
    ) {
      throw new RealmDomainError(
        'BAD_REQUEST',
        `Invalid game difficulty ${String(input.difficulty)} (expected 0, 1, or 2)`,
        400,
      )
    }
    const difficulty: 0 | 1 | 2 = input.difficulty ?? 0
    if (input.password !== undefined && typeof input.password !== 'string') {
      throw new RealmDomainError('BAD_REQUEST', 'Game password must be a string', 400)
    }
    if (typeof input.password === 'string' && input.password.length > MAX_GAME_PASSWORD_LEN) {
      throw new RealmDomainError(
        'BAD_REQUEST',
        `Game password must be at most ${MAX_GAME_PASSWORD_LEN} characters`,
        400,
      )
    }
    const rawPassword =
      typeof input.password === 'string' && input.password.length > 0 ? input.password : undefined
    const description =
      typeof input.description === 'string' ? input.description.slice(0, MAX_GAME_DESC_LEN) : ''
    const maxPlayers =
      input.maxPlayers !== undefined && Number.isFinite(input.maxPlayers)
        ? Math.max(1, Math.min(MAX_PLAYERS_PER_GAME, Math.trunc(input.maxPlayers)))
        : MAX_PLAYERS_PER_GAME
    let levelDiff: number | undefined
    // 1.13c MCP 0x03 CreateGame uses 0xFF (255) as the "no level-difference restriction" sentinel.
    if (input.levelDiff !== undefined && input.levelDiff !== 0xff) {
      if (
        typeof input.levelDiff !== 'number' ||
        !Number.isFinite(input.levelDiff) ||
        !Number.isInteger(input.levelDiff) ||
        input.levelDiff < 0 ||
        input.levelDiff > 99
      ) {
        throw new RealmDomainError(
          'BAD_REQUEST',
          'levelDiff must be an integer between 0 and 99 (or 255 for unrestricted)',
          400,
        )
      }
      if (input.levelDiff < 99) {
        levelDiff = input.levelDiff
      }
    }

    const creator = input.creator
    if (
      typeof creator.level !== 'number' ||
      !Number.isFinite(creator.level) ||
      creator.level < 1 ||
      creator.level > 99
    ) {
      throw new RealmDomainError('BAD_REQUEST', 'Creator character level must be 1..99', 400)
    }
    const statusWord = ((creator.statusFlags & 0xff) | ((creator.progression & 0x1f) << 8)) & 0xffff
    const expansion = (creator.statusFlags & 0x20) !== 0
    const hardcore = (creator.statusFlags & 0x04) !== 0
    const ladder =
      (creator.statusFlags & 0x40) !== 0 &&
      compareFileTime113c(creator.playerInfoFileTime, this.ladderSeasonStart) > 0

    // Enforce dead-HC and difficulty progression via canonical 1.13c rule.
    const check = validateCharacterStatusForGame_6FD0BAF0_113c({
      statusWord,
      gameExpansion: expansion,
      gameLadder: ladder,
      gameHardcore: hardcore,
      difficulty,
      realm: true,
      playerInfo: creator.playerInfoFileTime,
      ladderSeasonStart: this.ladderSeasonStart,
    })
    if (check !== 0) {
      const mapped = mapStatusErrorToDomainError(check)
      throw new RealmDomainError(mapped.code, mapped.message, 403)
    }

    const gameId = this.allocateGameId()
    const entry: InternalGameEntry = {
      gameId,
      name,
      description,
      ...(rawPassword !== undefined ? { password: rawPassword } : {}),
      difficulty,
      expansion,
      hardcore,
      ladder,
      maxPlayers,
      locked: false,
      ...(levelDiff !== undefined ? { levelDiff } : {}),
      creatorName: creator.charName,
      creatorAccount: creator.accountName,
      creatorLevel: Math.max(1, Math.min(99, Math.trunc(creator.level))),
      createdAt: this.clock.nowMs(),
      status: buildGameStatusFlags({
        hasPassword: rawPassword !== undefined,
        difficulty,
        expansion,
        hardcore,
        ladder,
      }),
      ...(input.workerId !== undefined ? { workerId: input.workerId } : {}),
      players: new Map(),
    }
    this.byName.set(key, entry)
    this.byId.set(gameId, entry)
    return this.toPublicRecord(entry)
  }

  getGame(name: string): RealmGameRecord | null {
    const entry = this.byName.get(canonicalRealmKey(name))
    return entry !== undefined ? this.toPublicRecord(entry) : null
  }

  getGameById(gameId: number): RealmGameRecord | null {
    const entry = this.byId.get(gameId)
    return entry !== undefined ? this.toPublicRecord(entry) : null
  }

  getGameInfoDetail(name: string): GameInfoDetail | null {
    const entry = this.byName.get(canonicalRealmKey(name))
    if (entry === undefined) return null
    const uptimeSec = Math.max(0, Math.floor((this.clock.nowMs() - entry.createdAt) / 1000))
    return {
      name: entry.name,
      status: entry.status,
      uptimeSec,
      creatorLevel: entry.creatorLevel,
      ...(entry.levelDiff !== undefined ? { levelDiff: entry.levelDiff } : {}),
      maxPlayers: entry.maxPlayers,
      description: entry.description,
      players: Array.from(entry.players.values()).map((p) => ({
        name: p.name,
        charClass: p.charClass,
        level: p.level,
      })),
    }
  }

  /** Returns full public records matching `query`, sorted by `createdAt desc, gameId asc`. */
  listGameRecords(query: ListRealmGamesFilter = {}): readonly RealmGameRecord[] {
    const needle = query.filter !== undefined ? query.filter.trim().toLowerCase() : ''
    const includeFull = query.includeFull ?? true
    const includePassworded = query.includePassworded ?? true
    const matched: InternalGameEntry[] = []
    for (const entry of this.byName.values()) {
      if (query.difficulty !== undefined && entry.difficulty !== query.difficulty) continue
      if (query.hardcore !== undefined && entry.hardcore !== query.hardcore) continue
      if (query.expansion !== undefined && entry.expansion !== query.expansion) continue
      if (query.ladder !== undefined && entry.ladder !== query.ladder) continue
      if (!includeFull && entry.players.size >= entry.maxPlayers) continue
      if (!includePassworded && entry.password !== undefined) continue
      if (
        needle.length > 0 &&
        !entry.name.toLowerCase().includes(needle) &&
        !entry.description.toLowerCase().includes(needle)
      ) {
        continue
      }
      matched.push(entry)
    }
    matched.sort((a, b) => (b.createdAt !== a.createdAt ? b.createdAt - a.createdAt : a.gameId - b.gameId))
    return matched.map((e) => this.toPublicRecord(e))
  }

  /** Returns lobby `GameListEntry[]` matching `query`. */
  listGames(query: ListRealmGamesFilter = {}): readonly GameListEntry[] {
    return this.listGameRecords(query).map((g) => ({
      name: g.name,
      description: g.description,
      playerCount: g.players.length,
      index: g.gameId,
      status: g.status,
    }))
  }

  /**
   * Validates password, capacity, level difference, and exact 1.13c Exp/HC/Ladder/dead/difficulty
   * compatibility (`0x6FD0BAF0`). Throws a typed `RealmDomainError` if joining is rejected.
   */
  assertCanJoin(name: string, input: CheckJoinGameInput): RealmGameRecord {
    const entry = this.byName.get(canonicalRealmKey(name))
    if (entry === undefined) {
      throw new RealmDomainError('GAME_NOT_FOUND', `Game "${name}" does not exist`, 404)
    }
    if (entry.locked) {
      throw new RealmDomainError(
        'BAD_REQUEST',
        `Game "${entry.name}" is locked by administrator`,
        409,
        { apiCode: 'ROOM_LOCKED' },
      )
    }
    if (entry.password !== undefined) {
      const supplied = typeof input.password === 'string' ? input.password : ''
      if (!constantTimeStringEquals(supplied, entry.password)) {
        throw new RealmDomainError('GAME_WRONG_PASSWORD', 'Incorrect game password', 403)
      }
    }
    if (entry.players.size >= entry.maxPlayers) {
      throw new RealmDomainError('GAME_FULL', `Game "${entry.name}" is full`, 409)
    }
    const char = input.character
    const statusWord = ((char.statusFlags & 0xff) | ((char.progression & 0x1f) << 8)) & 0xffff
    const statusErr = validateCharacterStatusForGame_6FD0BAF0_113c({
      statusWord,
      gameExpansion: entry.expansion,
      gameLadder: entry.ladder,
      gameHardcore: entry.hardcore,
      difficulty: entry.difficulty,
      realm: true,
      playerInfo: char.playerInfoFileTime,
      ladderSeasonStart: this.ladderSeasonStart,
    })
    if (statusErr !== 0) {
      const mapped = mapStatusErrorToDomainError(statusErr)
      throw new RealmDomainError(mapped.code, mapped.message, 403)
    }
    if (
      typeof char.level !== 'number' ||
      !Number.isFinite(char.level) ||
      char.level < 1 ||
      char.level > 99
    ) {
      throw new RealmDomainError('BAD_REQUEST', 'Character level must be 1..99', 400)
    }
    if (
      entry.levelDiff !== undefined &&
      Math.abs(Math.trunc(char.level) - entry.creatorLevel) > entry.levelDiff
    ) {
      throw new RealmDomainError(
        'GAME_LEVEL_RESTRICTION',
        `Character level ${char.level} outside allowed range (${entry.creatorLevel} ± ${entry.levelDiff})`,
        403,
      )
    }
    return this.toPublicRecord(entry)
  }

  /** Updates the assigned worker shard ID for a game. */
  setWorkerId(gameIdOrName: number | string, workerId: number): void {
    const entry = this.resolveEntry(gameIdOrName)
    if (entry !== undefined) {
      entry.workerId = workerId
    }
  }

  /** Locks or unlocks a game room against new player joins (admin `ctrl_lock_room`). */
  setLocked(gameIdOrName: number | string, locked: boolean): RealmGameRecord | null {
    const entry = this.resolveEntry(gameIdOrName)
    if (entry === undefined) return null
    entry.locked = Boolean(locked)
    return this.toPublicRecord(entry)
  }

  /**
   * Updates the room player capacity (`1..8`, admin `ctrl_max_players`).
   * Never kicks already-joined players if lowered below `entry.players.size`.
   */
  setMaxPlayers(gameIdOrName: number | string, maxPlayers: number): RealmGameRecord | null {
    if (typeof maxPlayers !== 'number' || !Number.isFinite(maxPlayers)) {
      throw new RealmDomainError('BAD_REQUEST', 'maxPlayers must be a finite number in [1, 8]', 400)
    }
    const entry = this.resolveEntry(gameIdOrName)
    if (entry === undefined) return null
    entry.maxPlayers = Math.max(1, Math.min(MAX_PLAYERS_PER_GAME, Math.trunc(maxPlayers)))
    return this.toPublicRecord(entry)
  }

  /** Adds a player to a game's active roster (enforces `maxPlayers`). */
  addPlayer(
    gameIdOrName: number | string,
    player: Omit<RealmGamePlayer, 'joinedAt'>,
  ): RealmGameRecord {
    const entry = this.resolveEntry(gameIdOrName)
    if (entry === undefined) {
      throw new RealmDomainError('GAME_NOT_FOUND', `Game "${String(gameIdOrName)}" not found`, 404)
    }
    const key = canonicalRealmKey(player.name)
    if (!entry.players.has(key) && entry.players.size >= entry.maxPlayers) {
      throw new RealmDomainError('GAME_FULL', `Game "${entry.name}" is full`, 409)
    }
    if (typeof player.level !== 'number' || !Number.isFinite(player.level)) {
      throw new RealmDomainError('BAD_REQUEST', 'Player level must be finite', 400)
    }
    entry.players.set(key, {
      name: player.name,
      accountName: player.accountName,
      charClass: player.charClass,
      level: Math.max(1, Math.min(99, Math.trunc(player.level))),
      joinedAt: this.clock.nowMs(),
    })
    return this.toPublicRecord(entry)
  }

  /** Updates a player's level inside an active game (e.g. from kernel `UpdateGameInformation`). */
  updatePlayerLevel(gameIdOrName: number | string, charName: string, level: number): boolean {
    if (typeof level !== 'number' || !Number.isFinite(level)) return false
    const entry = this.resolveEntry(gameIdOrName)
    if (entry === undefined) return false
    const key = canonicalRealmKey(charName)
    const existing = entry.players.get(key)
    if (existing === undefined) return false
    entry.players.set(key, {
      ...existing,
      level: Math.max(1, Math.min(99, Math.trunc(level))),
    })
    return true
  }

  /** Removes a player from a game's active roster. */
  removePlayer(gameIdOrName: number | string, charName: string): RealmGameRecord | null {
    const entry = this.resolveEntry(gameIdOrName)
    if (entry === undefined) return null
    entry.players.delete(canonicalRealmKey(charName))
    return this.toPublicRecord(entry)
  }

  /** Removes a game from the directory. */
  removeGame(gameIdOrName: number | string): boolean {
    const entry = this.resolveEntry(gameIdOrName)
    if (entry === undefined) return false
    this.byName.delete(canonicalRealmKey(entry.name))
    this.byId.delete(entry.gameId)
    return true
  }

  private toPlayerPresence(
    entry: InternalGameEntry,
    player: RealmGamePlayer,
  ): RealmPlayerGamePresence {
    return {
      charName: player.name,
      accountName: player.accountName,
      charClass: player.charClass,
      level: player.level,
      gameId: entry.gameId,
      gameName: entry.name,
      hasPassword: entry.password !== undefined && entry.password.length > 0,
      difficulty: entry.difficulty,
      expansion: entry.expansion,
      hardcore: entry.hardcore,
      ladder: entry.ladder,
    }
  }

  /**
   * Read-only lookup of a player currently entered in any active game.
   * Supports `*accountName` (strict account match) or `charName` / `accountName`
   * (case-insensitive; exact character name match takes precedence over account match).
   * NEVER exposes game passwords.
   */
  findPlayerGame(targetQuery: string): RealmPlayerGamePresence | null {
    const trimmed = targetQuery.trim()
    const isAccountStrict = trimmed.startsWith('*')
    const stripped = isAccountStrict ? trimmed.slice(1) : trimmed
    const key = canonicalRealmKey(stripped)
    if (key.length === 0) return null

    let accountFallback: RealmPlayerGamePresence | null = null
    for (const entry of this.byId.values()) {
      for (const player of entry.players.values()) {
        if (isAccountStrict) {
          if (canonicalRealmKey(player.accountName) === key) {
            return this.toPlayerPresence(entry, player)
          }
          continue
        }
        if (canonicalRealmKey(player.name) === key) {
          return this.toPlayerPresence(entry, player)
        }
        if (accountFallback === null && canonicalRealmKey(player.accountName) === key) {
          accountFallback = this.toPlayerPresence(entry, player)
        }
      }
    }
    return accountFallback
  }

  /** Total active games currently registered. */
  get size(): number {
    return this.byName.size
  }
}
