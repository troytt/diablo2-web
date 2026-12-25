/**
 * Pure closed-realm session & single-use game join token service
 * (`src/server-host/realm/session-service.ts`).
 *
 * Issues opaque 256-bit base64url bearer tokens and single-use game join tickets carrying
 * `(gameId, gameToken u32, gameSessionId UUIDv4 / 16B, playerData u32)`.
 * Strictly deterministic: all time and entropy come from injected `RealmClock` / `RealmRandom`.
 */

import {
  RealmDomainError,
  buildUuidV4FromBytes,
  canonicalRealmKey,
  encodeBytesBase64Url,
  type RealmClock,
  type RealmGameJoinToken,
  type RealmRandom,
  type RealmSessionRecord,
  type SessionStore,
} from './storage-types.ts'

export const DEFAULT_SESSION_TTL_MS = 24 * 60 * 60 * 1000
export const DEFAULT_JOIN_TOKEN_TTL_MS = 30_000
const SESSION_TOKEN_BYTES = 32 // 256-bit opaque token

/** Pure in-memory `SessionStore` implementation (zero Node/DOM deps). */
export class InMemorySessionStore implements SessionStore {
  private readonly byToken = new Map<string, RealmSessionRecord>()

  async get(token: string): Promise<RealmSessionRecord | null> {
    return this.byToken.get(token) ?? null
  }

  async set(record: RealmSessionRecord): Promise<void> {
    this.byToken.set(record.token, record)
  }

  async delete(token: string): Promise<boolean> {
    return this.byToken.delete(token)
  }

  async deleteAllForAccount(accountName: string): Promise<number> {
    const key = canonicalRealmKey(accountName)
    let count = 0
    for (const [token, rec] of this.byToken.entries()) {
      if (canonicalRealmKey(rec.accountName) === key) {
        this.byToken.delete(token)
        count++
      }
    }
    return count
  }

  async listByAccount(accountName: string): Promise<readonly RealmSessionRecord[]> {
    const key = canonicalRealmKey(accountName)
    const out: RealmSessionRecord[] = []
    for (const rec of this.byToken.values()) {
      if (canonicalRealmKey(rec.accountName) === key) {
        out.push(rec)
      }
    }
    return out
  }

  async pruneExpired(nowMs: number): Promise<number> {
    let removed = 0
    for (const [token, rec] of this.byToken.entries()) {
      if (nowMs >= rec.expiresAt) {
        this.byToken.delete(token)
        removed++
      }
    }
    return removed
  }
}

export interface SessionServiceOptions {
  readonly store?: SessionStore | undefined
  readonly clock: RealmClock
  readonly random: RealmRandom
  readonly sessionTtlMs?: number | undefined
  readonly slidingExpiration?: boolean | undefined
  readonly joinTokenTtlMs?: number | undefined
}

export interface IssueGameJoinTokenInput {
  readonly gameId: number
  readonly gameName: string
  readonly charName: string
  readonly accountName: string
  readonly ttlMs?: number | undefined
}

export interface RevokeAccountResult {
  readonly revokedSessions: number
  readonly revokedJoinTokens: number
}

/** Redacted active session view for diagnostics/admin inspection (never exposes raw `token`). */
export interface RealmSessionInfo {
  readonly accountName: string
  readonly createdAt: number
  readonly expiresAt: number
  readonly lastSeenAt: number
  readonly selectedCharName?: string | undefined
}

function readNonZeroU32(random: RealmRandom): number {
  const buf = random.randomBytes(4)
  if (buf.byteLength < 4) {
    throw new RangeError(`Expected 4 random bytes for u32, got ${buf.byteLength}`)
  }
  const view = new DataView(buf.buffer, buf.byteOffset, 4)
  const val = view.getUint32(0, true) >>> 0
  return val === 0 ? 1 : val
}

function assertPositiveFiniteTtl(value: number, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new RealmDomainError(
      'BAD_REQUEST',
      `${label} must be a positive finite number`,
      400,
    )
  }
  return value
}

export class SessionService {
  private readonly store: SessionStore
  private readonly clock: RealmClock
  private readonly random: RealmRandom
  private readonly sessionTtlMs: number
  private readonly slidingExpiration: boolean
  private readonly joinTokenTtlMs: number
  private readonly joinTokens = new Map<string, RealmGameJoinToken>()
  private readonly consumedSessionIds = new Set<string>()
  private readonly tokenLockTails = new Map<string, Promise<void>>()
  private readonly accountRevokeEpoch = new Map<string, number>()
  private readonly activeTokensByAccount = new Map<string, Set<string>>()
  private readonly revokingTokenCounts = new Map<string, number>()

  constructor(options: SessionServiceOptions) {
    this.store = options.store ?? new InMemorySessionStore()
    this.clock = options.clock
    this.random = options.random
    this.sessionTtlMs = assertPositiveFiniteTtl(
      options.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS,
      'sessionTtlMs',
    )
    this.slidingExpiration = options.slidingExpiration ?? false
    this.joinTokenTtlMs = assertPositiveFiniteTtl(
      options.joinTokenTtlMs ?? DEFAULT_JOIN_TOKEN_TTL_MS,
      'joinTokenTtlMs',
    )
  }

  private async runTokenSerialized<T>(token: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.tokenLockTails.get(token)
    let release!: () => void
    const gate = new Promise<void>((res) => {
      release = res
    })
    const tail = prev !== undefined ? prev.then(() => gate, () => gate) : gate
    this.tokenLockTails.set(token, tail)
    if (prev !== undefined) {
      await prev.catch(() => {})
    }
    try {
      return await fn()
    } finally {
      release()
      if (this.tokenLockTails.get(token) === tail) {
        this.tokenLockTails.delete(token)
      }
    }
  }

  private trackAccountToken(accountName: string, token: string): void {
    const key = canonicalRealmKey(accountName)
    let set = this.activeTokensByAccount.get(key)
    if (set === undefined) {
      set = new Set()
      this.activeTokensByAccount.set(key, set)
    }
    set.add(token)
  }

  private untrackAccountToken(accountName: string, token: string): void {
    const key = canonicalRealmKey(accountName)
    const set = this.activeTokensByAccount.get(key)
    if (set === undefined) return
    set.delete(token)
    if (set.size === 0) this.activeTokensByAccount.delete(key)
  }

  private isTokenRevoking(token: string): boolean {
    return (this.revokingTokenCounts.get(token) ?? 0) > 0
  }

  /** Creates a new 256-bit base64url opaque bearer session token for `accountName`. */
  async createSession(accountName: string): Promise<RealmSessionRecord> {
    const now = this.clock.nowMs()
    const raw = this.random.randomBytes(SESSION_TOKEN_BYTES)
    if (raw.byteLength !== SESSION_TOKEN_BYTES) {
      throw new RangeError(
        `Session token requires ${SESSION_TOKEN_BYTES} random bytes, got ${raw.byteLength}`,
      )
    }
    const token = encodeBytesBase64Url(raw)
    const record: RealmSessionRecord = {
      token,
      accountName,
      createdAt: now,
      expiresAt: now + this.sessionTtlMs,
      lastSeenAt: now,
    }
    await this.runTokenSerialized(token, async () => {
      await this.store.set(record)
      this.trackAccountToken(accountName, token)
    })
    return record
  }

  /** Verifies a bearer token, returning `null` if unknown or expired (auto-evicts expired). */
  async verifySession(token: string): Promise<RealmSessionRecord | null> {
    if (typeof token !== 'string' || token.length === 0) return null
    return this.runTokenSerialized(token, async () => {
      const existing = await this.store.get(token)
      if (existing === null) return null
      if (this.isTokenRevoking(token)) {
        this.untrackAccountToken(existing.accountName, token)
        return null
      }
      const acctKey = canonicalRealmKey(existing.accountName)
      const epochBefore = this.accountRevokeEpoch.get(acctKey) ?? 0
      this.trackAccountToken(existing.accountName, token)
      const now = this.clock.nowMs()
      if (!Number.isFinite(existing.expiresAt) || now >= existing.expiresAt) {
        await this.store.delete(token)
        this.untrackAccountToken(existing.accountName, token)
        return null
      }
      if (this.slidingExpiration) {
        if ((this.accountRevokeEpoch.get(acctKey) ?? 0) !== epochBefore) {
          this.untrackAccountToken(existing.accountName, token)
          return null
        }
        if (this.isTokenRevoking(token)) {
          this.untrackAccountToken(existing.accountName, token)
          return null
        }
        const refreshed: RealmSessionRecord = {
          ...existing,
          lastSeenAt: now,
          expiresAt: now + this.sessionTtlMs,
        }
        await this.store.set(refreshed)
        // If revokeAllForAccount fired while set() was awaiting, ensure we don't resurrect it.
        if ((this.accountRevokeEpoch.get(acctKey) ?? 0) !== epochBefore) {
          await this.store.delete(token)
          this.untrackAccountToken(existing.accountName, token)
          return null
        }
        // If revokeOtherSessionsForAccount fired while set() was awaiting, leave the queued
        // store.delete(token) to perform authoritative deletion and count revokedSessions.
        if (this.isTokenRevoking(token)) {
          this.untrackAccountToken(existing.accountName, token)
          return null
        }
        return refreshed
      }
      return existing
    })
  }

  /** Verifies a bearer token or throws `UNAUTHENTICATED` / `SESSION_EXPIRED`. */
  async requireSession(token: string): Promise<RealmSessionRecord> {
    if (typeof token !== 'string' || token.length === 0) {
      throw new RealmDomainError('UNAUTHENTICATED', 'Missing session token', 401)
    }
    return this.runTokenSerialized(token, async () => {
      const existing = await this.store.get(token)
      if (existing === null) {
        throw new RealmDomainError('UNAUTHENTICATED', 'Invalid session token', 401)
      }
      if (this.isTokenRevoking(token)) {
        this.untrackAccountToken(existing.accountName, token)
        throw new RealmDomainError('UNAUTHENTICATED', 'Session has been revoked', 401)
      }
      const acctKey = canonicalRealmKey(existing.accountName)
      const epochBefore = this.accountRevokeEpoch.get(acctKey) ?? 0
      this.trackAccountToken(existing.accountName, token)
      const now = this.clock.nowMs()
      if (!Number.isFinite(existing.expiresAt) || now >= existing.expiresAt) {
        await this.store.delete(token)
        this.untrackAccountToken(existing.accountName, token)
        throw new RealmDomainError('SESSION_EXPIRED', 'Session has expired', 401)
      }
      if (this.slidingExpiration) {
        if ((this.accountRevokeEpoch.get(acctKey) ?? 0) !== epochBefore) {
          await this.store.delete(token)
          this.untrackAccountToken(existing.accountName, token)
          throw new RealmDomainError('UNAUTHENTICATED', 'Session has been revoked', 401)
        }
        if (this.isTokenRevoking(token)) {
          this.untrackAccountToken(existing.accountName, token)
          throw new RealmDomainError('UNAUTHENTICATED', 'Session has been revoked', 401)
        }
        const refreshed: RealmSessionRecord = {
          ...existing,
          lastSeenAt: now,
          expiresAt: now + this.sessionTtlMs,
        }
        await this.store.set(refreshed)
        if ((this.accountRevokeEpoch.get(acctKey) ?? 0) !== epochBefore) {
          await this.store.delete(token)
          this.untrackAccountToken(existing.accountName, token)
          throw new RealmDomainError('UNAUTHENTICATED', 'Session has been revoked', 401)
        }
        if (this.isTokenRevoking(token)) {
          this.untrackAccountToken(existing.accountName, token)
          throw new RealmDomainError('UNAUTHENTICATED', 'Session has been revoked', 401)
        }
        return refreshed
      }
      return existing
    })
  }

  /** Records the currently selected character on an active session (serialized with revocation). */
  async setSelectedCharacter(token: string, charName: string): Promise<RealmSessionRecord> {
    if (typeof token !== 'string' || token.length === 0) {
      throw new RealmDomainError('UNAUTHENTICATED', 'Missing session token', 401)
    }
    return this.runTokenSerialized(token, async () => {
      const existing = await this.store.get(token)
      if (existing === null) {
        throw new RealmDomainError('UNAUTHENTICATED', 'Invalid session token', 401)
      }
      if (this.isTokenRevoking(token)) {
        this.untrackAccountToken(existing.accountName, token)
        throw new RealmDomainError('UNAUTHENTICATED', 'Session has been revoked', 401)
      }
      const acctKey = canonicalRealmKey(existing.accountName)
      const epochBefore = this.accountRevokeEpoch.get(acctKey) ?? 0
      this.trackAccountToken(existing.accountName, token)
      const now = this.clock.nowMs()
      if (!Number.isFinite(existing.expiresAt) || now >= existing.expiresAt) {
        await this.store.delete(token)
        this.untrackAccountToken(existing.accountName, token)
        throw new RealmDomainError('SESSION_EXPIRED', 'Session has expired', 401)
      }
      if ((this.accountRevokeEpoch.get(acctKey) ?? 0) !== epochBefore) {
        await this.store.delete(token)
        this.untrackAccountToken(existing.accountName, token)
        throw new RealmDomainError('UNAUTHENTICATED', 'Session has been revoked', 401)
      }
      if (this.isTokenRevoking(token)) {
        this.untrackAccountToken(existing.accountName, token)
        throw new RealmDomainError('UNAUTHENTICATED', 'Session has been revoked', 401)
      }
      const updated: RealmSessionRecord = {
        ...existing,
        selectedCharName: charName,
        lastSeenAt: now,
        ...(this.slidingExpiration ? { expiresAt: now + this.sessionTtlMs } : {}),
      }
      await this.store.set(updated)
      if ((this.accountRevokeEpoch.get(acctKey) ?? 0) !== epochBefore) {
        await this.store.delete(token)
        this.untrackAccountToken(existing.accountName, token)
        throw new RealmDomainError('UNAUTHENTICATED', 'Session has been revoked', 401)
      }
      if (this.isTokenRevoking(token)) {
        this.untrackAccountToken(existing.accountName, token)
        throw new RealmDomainError('UNAUTHENTICATED', 'Session has been revoked', 401)
      }
      return updated
    })
  }

  /** Revokes a single bearer token (serialized with sliding refresh / character selection). */
  async revokeSession(token: string): Promise<boolean> {
    if (typeof token !== 'string' || token.length === 0) return false
    return this.runTokenSerialized(token, async () => {
      const existing = await this.store.get(token)
      const deleted = await this.store.delete(token)
      if (existing !== null) {
        this.untrackAccountToken(existing.accountName, token)
      }
      return deleted
    })
  }

  /** Revokes ALL active bearer sessions and pending single-use game join tokens for an account. */
  async revokeAllForAccount(accountName: string): Promise<RevokeAccountResult> {
    const key = canonicalRealmKey(accountName)
    this.accountRevokeEpoch.set(key, (this.accountRevokeEpoch.get(key) ?? 0) + 1)
    let revokedJoinTokens = 0
    for (const [sessionId, ticket] of this.joinTokens.entries()) {
      if (canonicalRealmKey(ticket.accountName) === key) {
        this.joinTokens.delete(sessionId)
        revokedJoinTokens++
      }
    }
    // Wait for any in-flight per-token writes on known tokens for this account so none resurrect.
    const known = new Set<string>(this.activeTokensByAccount.get(key) ?? [])
    for (const rec of await this.store.listByAccount(accountName)) {
      known.add(rec.token)
    }
    let revokedSessions = 0
    for (const token of known) {
      const deleted = await this.runTokenSerialized(token, () => this.store.delete(token))
      if (deleted) revokedSessions++
    }
    // Sweep any remaining rows directly in store (e.g. external persistence).
    revokedSessions += await this.store.deleteAllForAccount(accountName)
    this.activeTokensByAccount.delete(key)
    return { revokedSessions, revokedJoinTokens }
  }

  /**
   * Revokes all active bearer sessions for `accountName` EXCEPT `keepToken`.
   * Preserves `keepToken` and pending game join tokens (`revokedJoinTokens: 0`).
   */
  async revokeOtherSessionsForAccount(
    accountName: string,
    keepToken: string,
  ): Promise<RevokeAccountResult> {
    if (typeof keepToken !== 'string' || keepToken.length === 0) {
      return this.revokeAllForAccount(accountName)
    }
    const key = canonicalRealmKey(accountName)
    const known = new Set<string>(this.activeTokensByAccount.get(key) ?? [])
    for (const rec of await this.store.listByAccount(accountName)) {
      known.add(rec.token)
    }
    for (const token of this.activeTokensByAccount.get(key) ?? []) {
      known.add(token)
    }
    const targets = Array.from(known).filter((token) => token !== keepToken)
    if (targets.length === 0) {
      return { revokedSessions: 0, revokedJoinTokens: 0 }
    }

    for (const token of targets) {
      this.revokingTokenCounts.set(token, (this.revokingTokenCounts.get(token) ?? 0) + 1)
    }

    let revokedSessions = 0
    let hasError = false
    let firstError: unknown = null
    try {
      for (const token of targets) {
        try {
          const deleted = await this.runTokenSerialized(token, () => this.store.delete(token))
          this.untrackAccountToken(accountName, token)
          if (deleted) revokedSessions++
        } catch (err) {
          if (!hasError) {
            hasError = true
            firstError = err
          }
        }
      }
    } finally {
      for (const token of targets) {
        const next = (this.revokingTokenCounts.get(token) ?? 1) - 1
        if (next <= 0) {
          this.revokingTokenCounts.delete(token)
        } else {
          this.revokingTokenCounts.set(token, next)
        }
      }
    }
    if (hasError) {
      throw firstError
    }

    return { revokedSessions, revokedJoinTokens: 0 }
  }

  /** Issues a single-use game join token bound to `(gameId, charName, accountName)`. */
  issueGameJoinToken(input: IssueGameJoinTokenInput): RealmGameJoinToken {
    const now = this.clock.nowMs()
    const ttl = assertPositiveFiniteTtl(input.ttlMs ?? this.joinTokenTtlMs, 'joinTokenTtlMs')
    const { bytes: gameSessionIdBytes, uuid: gameSessionId } = buildUuidV4FromBytes(
      this.random.randomBytes(16),
    )
    const gameToken = readNonZeroU32(this.random)
    const playerData = readNonZeroU32(this.random)
    const record: RealmGameJoinToken = {
      gameId: input.gameId,
      gameName: input.gameName,
      gameToken,
      gameSessionId,
      gameSessionIdBytes,
      charName: input.charName,
      accountName: input.accountName,
      playerData,
      createdAt: now,
      expiresAt: now + ttl,
    }
    this.joinTokens.set(gameSessionId, record)
    return record
  }

  /**
   * Atomically consumes a single-use game join token by `gameSessionId`.
   * Throws `INVALID_GAME_TICKET` if missing/already consumed or `GAME_TICKET_EXPIRED` if expired.
   */
  consumeGameJoinToken(
    gameSessionId: string,
    expected?: {
      readonly gameId?: number | undefined
      readonly gameToken?: number | undefined
      readonly charName?: string | undefined
      readonly accountName?: string | undefined
    },
  ): RealmGameJoinToken {
    const ticket = this.joinTokens.get(gameSessionId)
    if (ticket === undefined) {
      const msg = this.consumedSessionIds.has(gameSessionId)
        ? 'Game join ticket has already been consumed'
        : 'Invalid game join ticket'
      throw new RealmDomainError('INVALID_GAME_TICKET', msg, 401)
    }
    const now = this.clock.nowMs()
    if (now >= ticket.expiresAt) {
      this.joinTokens.delete(gameSessionId)
      throw new RealmDomainError('GAME_TICKET_EXPIRED', 'Game join ticket has expired', 401)
    }
    if (expected !== undefined) {
      if (expected.gameId !== undefined && ticket.gameId !== expected.gameId) {
        throw new RealmDomainError('INVALID_GAME_TICKET', 'Game join ticket gameId mismatch', 401)
      }
      if (expected.gameToken !== undefined && (ticket.gameToken >>> 0) !== (expected.gameToken >>> 0)) {
        throw new RealmDomainError('INVALID_GAME_TICKET', 'Game join ticket token mismatch', 401)
      }
      if (
        expected.charName !== undefined &&
        canonicalRealmKey(ticket.charName) !== canonicalRealmKey(expected.charName)
      ) {
        throw new RealmDomainError('INVALID_GAME_TICKET', 'Game join ticket character mismatch', 401)
      }
      if (
        expected.accountName !== undefined &&
        canonicalRealmKey(ticket.accountName) !== canonicalRealmKey(expected.accountName)
      ) {
        throw new RealmDomainError('INVALID_GAME_TICKET', 'Game join ticket account mismatch', 401)
      }
    }
    this.joinTokens.delete(gameSessionId)
    this.consumedSessionIds.add(gameSessionId)
    // Bound replay-diagnostic memory while keeping deletion authoritative.
    if (this.consumedSessionIds.size > 4096) {
      const first = this.consumedSessionIds.values().next()
      if (!first.done) {
        this.consumedSessionIds.delete(first.value)
      }
    }
    return ticket
  }

  /** Lists active (non-expired) redacted sessions for `accountName` (never exposes bearer tokens). */
  async listSessionsForAccount(accountName: string): Promise<readonly RealmSessionInfo[]> {
    const key = canonicalRealmKey(accountName)
    const now = this.clock.nowMs()
    const known = new Set<string>(this.activeTokensByAccount.get(key) ?? [])
    for (const rec of await this.store.listByAccount(accountName)) {
      known.add(rec.token)
    }
    const active: RealmSessionInfo[] = []
    for (const token of known) {
      const rec = await this.runTokenSerialized(token, async () => {
        const existing = await this.store.get(token)
        if (existing === null) {
          this.untrackAccountToken(accountName, token)
          return null
        }
        if (this.isTokenRevoking(token)) {
          this.untrackAccountToken(existing.accountName, token)
          return null
        }
        if (!Number.isFinite(existing.expiresAt) || now >= existing.expiresAt) {
          await this.store.delete(token)
          this.untrackAccountToken(existing.accountName, token)
          return null
        }
        if (canonicalRealmKey(existing.accountName) !== key) {
          return null
        }
        this.trackAccountToken(existing.accountName, token)
        return existing
      })
      if (rec !== null) {
        active.push({
          accountName: rec.accountName,
          createdAt: rec.createdAt,
          expiresAt: rec.expiresAt,
          lastSeenAt: rec.lastSeenAt,
          ...(rec.selectedCharName !== undefined ? { selectedCharName: rec.selectedCharName } : {}),
        })
      }
    }
    active.sort((a, b) => (a.createdAt !== b.createdAt ? a.createdAt - b.createdAt : a.lastSeenAt - b.lastSeenAt))
    return active
  }

  /** Lists currently active (non-expired, unconsumed) join tokens. */
  listPendingJoinTokens(): readonly RealmGameJoinToken[] {
    const now = this.clock.nowMs()
    const out: RealmGameJoinToken[] = []
    for (const ticket of this.joinTokens.values()) {
      if (now < ticket.expiresAt) {
        out.push(ticket)
      }
    }
    return out
  }

  /** Revokes a single pending game join token by `gameSessionId` (if still unconsumed). */
  revokeGameJoinToken(gameSessionId: string): boolean {
    return this.joinTokens.delete(gameSessionId)
  }

  /** Removes expired bearer sessions, stale account-token index entries, and expired pending join tokens. */
  async pruneExpired(): Promise<{ readonly sessions: number; readonly joinTokens: number }> {
    const now = this.clock.nowMs()
    const sessions = await this.store.pruneExpired(now)
    for (const [acctKey, tokens] of Array.from(this.activeTokensByAccount.entries())) {
      for (const token of Array.from(tokens)) {
        const rec = await this.store.get(token)
        if (rec === null || !Number.isFinite(rec.expiresAt) || now >= rec.expiresAt) {
          tokens.delete(token)
        }
      }
      if (tokens.size === 0 && this.activeTokensByAccount.get(acctKey) === tokens) {
        this.activeTokensByAccount.delete(acctKey)
      }
    }
    let joinTokens = 0
    for (const [sessionId, ticket] of this.joinTokens.entries()) {
      if (now >= ticket.expiresAt) {
        this.joinTokens.delete(sessionId)
        joinTokens++
      }
    }
    return { sessions, joinTokens }
  }
}
