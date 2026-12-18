/**
 * Pure closed-realm account lifecycle & authentication service
 * (`src/server-host/realm/account-service.ts`).
 *
 * Implements:
 * - Register (creates account only — never mints an orphan session; `caseInsensitiveLegacy: false`).
 * - Login with transparent one-time upgrade from PvPGN `xsha1-v1` to `scrypt-v1` hashing
 *   `password.toLowerCase()` with `caseInsensitiveLegacy: true` so returning players using mixed
 *   case on login #1 and lowercase on login #2 are never locked out.
 * - Logout, lookup, list, search, ban (with session & join-token revocation), unban, and
 *   admin password reset (clears `caseInsensitiveLegacy`, revokes active sessions).
 */

import type { SessionService } from './session-service.ts'
import {
  RealmDomainError,
  canonicalRealmKey,
  isValidLegacyAccountName,
  isValidNewAccountName,
  toRealmAccountInfo,
  type AccountStore,
  type RealmAccountInfo,
  type RealmAccountRecord,
  type RealmClock,
  type RealmPasswordHasher,
  type RealmSessionRecord,
} from './storage-types.ts'

export const DEFAULT_MIN_PASSWORD_LENGTH = 3
export const DEFAULT_MAX_PASSWORD_LENGTH = 128

export interface AccountServiceOptions {
  readonly accounts: AccountStore
  readonly hasher: RealmPasswordHasher
  readonly clock: RealmClock
  readonly sessions?: SessionService | undefined
  readonly minPasswordLength?: number | undefined
  readonly maxPasswordLength?: number | undefined
}

export interface RegisterAccountInput {
  readonly username: string
  readonly password: string
}

export interface LoginAccountInput {
  readonly username: string
  readonly password: string
}

export interface LoginAccountResult {
  readonly account: RealmAccountInfo
  readonly upgradedFromLegacyHash: boolean
  readonly session?: RealmSessionRecord | undefined
  readonly sessionToken?: string | undefined
  readonly expiresAt?: number | undefined
}

/** Pure in-memory `AccountStore` implementation for tests and embedded use. */
export class InMemoryAccountStore implements AccountStore {
  private readonly records = new Map<string, RealmAccountRecord>()
  private readonly lockTails = new Map<string, Promise<void>>()

  async withAccountLock<T>(username: string, fn: () => Promise<T>): Promise<T> {
    const key = canonicalRealmKey(username)
    const prev = this.lockTails.get(key)
    let release!: () => void
    const gate = new Promise<void>((res) => {
      release = res
    })
    const tail = prev !== undefined ? prev.then(() => gate, () => gate) : gate
    this.lockTails.set(key, tail)
    if (prev !== undefined) {
      await prev.catch(() => {})
    }
    try {
      return await fn()
    } finally {
      release()
      if (this.lockTails.get(key) === tail) {
        this.lockTails.delete(key)
      }
    }
  }

  async getByUsername(username: string): Promise<RealmAccountRecord | null> {
    return this.records.get(canonicalRealmKey(username)) ?? null
  }

  async create(record: RealmAccountRecord): Promise<RealmAccountRecord> {
    const key = canonicalRealmKey(record.username)
    if (this.records.has(key)) {
      throw new RealmDomainError(
        'ACCOUNT_ALREADY_EXISTS',
        `Account "${record.username}" already exists`,
        409,
      )
    }
    this.records.set(key, record)
    return record
  }

  async update(record: RealmAccountRecord): Promise<RealmAccountRecord> {
    const key = canonicalRealmKey(record.username)
    if (!this.records.has(key)) {
      throw new RealmDomainError(
        'ACCOUNT_NOT_FOUND',
        `Account "${record.username}" not found`,
        404,
      )
    }
    this.records.set(key, record)
    return record
  }

  async list(offset = 0, limit = 100): Promise<readonly RealmAccountRecord[]> {
    const all = Array.from(this.records.values()).sort((a, b) => {
      const ak = a.username.toLowerCase()
      const bk = b.username.toLowerCase()
      return ak < bk ? -1 : ak > bk ? 1 : 0
    })
    const start = Math.max(0, Math.trunc(offset))
    const count = Math.max(0, Math.trunc(limit))
    return all.slice(start, start + count)
  }

  async search(query: string, limit = 50): Promise<readonly RealmAccountRecord[]> {
    const needle = query.trim().toLowerCase()
    const cap = Math.max(1, Math.trunc(limit))
    const all = Array.from(this.records.values()).sort((a, b) => {
      const ak = a.username.toLowerCase()
      const bk = b.username.toLowerCase()
      return ak < bk ? -1 : ak > bk ? 1 : 0
    })
    const out: RealmAccountRecord[] = []
    for (const rec of all) {
      if (needle.length === 0 || rec.username.toLowerCase().includes(needle)) {
        out.push(rec)
        if (out.length >= cap) break
      }
    }
    return out
  }
}

export class AccountService {
  private readonly accounts: AccountStore
  private readonly hasher: RealmPasswordHasher
  private readonly clock: RealmClock
  private readonly sessions?: SessionService | undefined
  private readonly minPasswordLength: number
  private readonly maxPasswordLength: number

  constructor(options: AccountServiceOptions) {
    this.accounts = options.accounts
    this.hasher = options.hasher
    this.clock = options.clock
    this.sessions = options.sessions
    this.minPasswordLength = options.minPasswordLength ?? DEFAULT_MIN_PASSWORD_LENGTH
    this.maxPasswordLength = options.maxPasswordLength ?? DEFAULT_MAX_PASSWORD_LENGTH
  }

  private runAccountSerialized<T>(username: string, fn: () => Promise<T>): Promise<T> {
    if (this.accounts.withAccountLock !== undefined) {
      return this.accounts.withAccountLock(username, fn)
    }
    return fn()
  }

  private validatePassword(password: string): void {
    if (typeof password !== 'string') {
      throw new RealmDomainError('INVALID_PASSWORD', 'Password must be a string', 400)
    }
    if (password.length < this.minPasswordLength) {
      throw new RealmDomainError(
        'INVALID_PASSWORD',
        `Password must be at least ${this.minPasswordLength} characters`,
        400,
      )
    }
    if (password.length > this.maxPasswordLength) {
      throw new RealmDomainError(
        'INVALID_PASSWORD',
        `Password must be at most ${this.maxPasswordLength} characters`,
        400,
      )
    }
    if (password.includes('\0')) {
      throw new RealmDomainError('INVALID_PASSWORD', 'Password contains invalid NUL byte', 400)
    }
  }

  /** Registers a new account (case-sensitive `scrypt-v1`, does NOT mint a session token). */
  async register(input: RegisterAccountInput): Promise<RealmAccountInfo> {
    const username = typeof input.username === 'string' ? input.username.trim() : ''
    if (username.length < 2) {
      throw new RealmDomainError(
        'ACCOUNT_TOO_SHORT',
        'Account name must be at least 2 characters',
        400,
      )
    }
    if (!isValidNewAccountName(username)) {
      throw new RealmDomainError(
        'INVALID_ACCOUNT_NAME',
        'Account name must be 2–15 characters using A-Z, a-z, 0-9, _, ., or -',
        400,
      )
    }
    this.validatePassword(input.password)

    const passwordHash = await this.hasher.hashModern(input.password, {
      caseInsensitiveLegacy: false,
    })
    const now = this.clock.nowMs()
    const created = await this.accounts.create({
      username,
      passwordHash,
      banned: false,
      createdAt: now,
    })
    return toRealmAccountInfo(created)
  }

  /**
   * Authenticates an account, transparently upgrading legacy PvPGN `xsha1-v1` hashes to
   * `scrypt-v1` (with `password.toLowerCase()` and `caseInsensitiveLegacy: true`).
   */
  async login(input: LoginAccountInput): Promise<LoginAccountResult> {
    const username = typeof input.username === 'string' ? input.username.trim() : ''
    const password = typeof input.password === 'string' ? input.password : ''
    if (
      !isValidLegacyAccountName(username) ||
      password.length === 0 ||
      password.length > this.maxPasswordLength ||
      password.includes('\0')
    ) {
      throw new RealmDomainError('INVALID_CREDENTIALS', 'Invalid username or password', 401)
    }

    return this.runAccountSerialized(username, async () => {
      const account = await this.accounts.getByUsername(username)
      if (account === null) {
        throw new RealmDomainError('INVALID_CREDENTIALS', 'Invalid username or password', 401)
      }
      if (account.banned) {
        const msg =
          account.banReason !== undefined && account.banReason.length > 0
            ? `Account is banned: ${account.banReason}`
            : 'Account is banned'
        throw new RealmDomainError('ACCOUNT_BANNED', msg, 403)
      }

      const verify = await this.hasher.verifyPassword(password, account.passwordHash)
      if (!verify.ok) {
        throw new RealmDomainError('INVALID_CREDENTIALS', 'Invalid username or password', 401)
      }

      const now = this.clock.nowMs()
      let nextHash = account.passwordHash
      let upgradedFromLegacyHash = false
      let passwordUpgradedAt = account.passwordUpgradedAt

      if (verify.needsUpgrade) {
        // PvPGN XSha1 hashes are case-insensitive: hash `password.toLowerCase()` and set
        // `caseInsensitiveLegacy: true` so mixed-case login #1 never locks out lowercase login #2.
        nextHash = await this.hasher.hashModern(password.toLowerCase(), {
          caseInsensitiveLegacy: true,
        })
        upgradedFromLegacyHash = true
        passwordUpgradedAt = now
      }

      const updated: RealmAccountRecord = {
        ...account,
        passwordHash: nextHash,
        lastLoginAt: now,
        ...(passwordUpgradedAt !== undefined ? { passwordUpgradedAt } : {}),
      }
      const saved = await this.accounts.update(updated)
      const info = toRealmAccountInfo(saved)
      if (this.sessions !== undefined) {
        const session = await this.sessions.createSession(info.username)
        return {
          account: info,
          upgradedFromLegacyHash,
          session,
          sessionToken: session.token,
          expiresAt: session.expiresAt,
        }
      }
      return { account: info, upgradedFromLegacyHash }
    })
  }

  /** Revokes a bearer session token (returns `false` when unknown or no `SessionService` wired). */
  async logout(sessionToken: string): Promise<boolean> {
    if (this.sessions === undefined) return false
    return this.sessions.revokeSession(sessionToken)
  }

  /** Looks up public account info (never returns `passwordHash`). */
  async getAccount(username: string): Promise<RealmAccountInfo | null> {
    const trimmed = username.trim()
    if (!isValidLegacyAccountName(trimmed)) return null
    const rec = await this.accounts.getByUsername(trimmed)
    return rec !== null ? toRealmAccountInfo(rec) : null
  }

  /** Lists accounts with pagination (never returns `passwordHash`). */
  async listAccounts(offset = 0, limit = 100): Promise<readonly RealmAccountInfo[]> {
    const rows = await this.accounts.list(offset, limit)
    return rows.map((r) => toRealmAccountInfo(r))
  }

  /** Searches accounts by case-insensitive substring (never returns `passwordHash`). */
  async searchAccounts(query: string, limit = 50): Promise<readonly RealmAccountInfo[]> {
    const rows = await this.accounts.search(query, limit)
    return rows.map((r) => toRealmAccountInfo(r))
  }

  /** Bans an account and revokes all active sessions & pending game join tokens atomically. */
  async banAccount(username: string, reason?: string): Promise<RealmAccountInfo> {
    const trimmed = username.trim()
    if (!isValidLegacyAccountName(trimmed)) {
      throw new RealmDomainError('ACCOUNT_NOT_FOUND', `Account "${username}" not found`, 404)
    }
    return this.runAccountSerialized(trimmed, async () => {
      const existing = await this.accounts.getByUsername(trimmed)
      if (existing === null) {
        throw new RealmDomainError('ACCOUNT_NOT_FOUND', `Account "${username}" not found`, 404)
      }
      const cleanReason = reason !== undefined ? reason.trim() : undefined
      // Re-banning without a reason explicitly clears any prior banReason.
      const updated: RealmAccountRecord = {
        username: existing.username,
        passwordHash: existing.passwordHash,
        banned: true,
        createdAt: existing.createdAt,
        ...(cleanReason !== undefined && cleanReason.length > 0 ? { banReason: cleanReason } : {}),
        ...(existing.legacyUserId !== undefined ? { legacyUserId: existing.legacyUserId } : {}),
        ...(existing.lastLoginAt !== undefined ? { lastLoginAt: existing.lastLoginAt } : {}),
        ...(existing.passwordUpgradedAt !== undefined
          ? { passwordUpgradedAt: existing.passwordUpgradedAt }
          : {}),
        ...(existing.flags !== undefined ? { flags: existing.flags } : {}),
        ...(existing.role !== undefined ? { role: existing.role } : {}),
      }
      const saved = await this.accounts.update(updated)
      if (this.sessions !== undefined) {
        await this.sessions.revokeAllForAccount(saved.username)
      }
      return toRealmAccountInfo(saved)
    })
  }

  /** Clears the ban flag and reason on an account. */
  async unbanAccount(username: string): Promise<RealmAccountInfo> {
    const trimmed = username.trim()
    if (!isValidLegacyAccountName(trimmed)) {
      throw new RealmDomainError('ACCOUNT_NOT_FOUND', `Account "${username}" not found`, 404)
    }
    return this.runAccountSerialized(trimmed, async () => {
      const existing = await this.accounts.getByUsername(trimmed)
      if (existing === null) {
        throw new RealmDomainError('ACCOUNT_NOT_FOUND', `Account "${username}" not found`, 404)
      }
      const updated: RealmAccountRecord = {
        username: existing.username,
        passwordHash: existing.passwordHash,
        banned: false,
        createdAt: existing.createdAt,
        ...(existing.legacyUserId !== undefined ? { legacyUserId: existing.legacyUserId } : {}),
        ...(existing.lastLoginAt !== undefined ? { lastLoginAt: existing.lastLoginAt } : {}),
        ...(existing.passwordUpgradedAt !== undefined
          ? { passwordUpgradedAt: existing.passwordUpgradedAt }
          : {}),
        ...(existing.flags !== undefined ? { flags: existing.flags } : {}),
        ...(existing.role !== undefined ? { role: existing.role } : {}),
      }
      const saved = await this.accounts.update(updated)
      return toRealmAccountInfo(saved)
    })
  }

  /**
   * Resets an account password to a fresh case-sensitive `scrypt-v1` hash
   * (`caseInsensitiveLegacy: false`) and revokes all active sessions for that account.
   */
  async resetPassword(username: string, newPassword: string): Promise<RealmAccountInfo> {
    const trimmed = username.trim()
    if (!isValidLegacyAccountName(trimmed)) {
      throw new RealmDomainError('ACCOUNT_NOT_FOUND', `Account "${username}" not found`, 404)
    }
    this.validatePassword(newPassword)
    const newHash = await this.hasher.hashModern(newPassword, {
      caseInsensitiveLegacy: false,
    })
    return this.runAccountSerialized(trimmed, async () => {
      const existing = await this.accounts.getByUsername(trimmed)
      if (existing === null) {
        throw new RealmDomainError('ACCOUNT_NOT_FOUND', `Account "${username}" not found`, 404)
      }
      const updated: RealmAccountRecord = {
        ...existing,
        passwordHash: newHash,
        passwordUpgradedAt: this.clock.nowMs(),
      }
      const saved = await this.accounts.update(updated)
      if (this.sessions !== undefined) {
        await this.sessions.revokeAllForAccount(saved.username)
      }
      return toRealmAccountInfo(saved)
    })
  }
}
