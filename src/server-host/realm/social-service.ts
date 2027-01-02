/**
 * Pure closed-realm Friends list, Squelch/Ignore list, and Lobby MOTD domain services
 * (`src/server-host/realm/social-service.ts`).
 *
 * Strictly isomorphic and deterministic: zero `node:*` imports, zero DOM globals, and zero
 * `Date.now()` / `performance.now()` / `Math.random()` calls (time comes solely from `RealmClock`).
 */

import {
  RealmDomainError,
  canonicalRealmKey,
  isValidLegacyAccountName,
  type AccountStore,
  type MotdStore,
  type RealmClock,
  type RealmMotdRecord,
  type RealmSocialRecord,
  type SocialStore,
} from './storage-types.ts'

export const DEFAULT_MAX_FRIENDS = 25
export const DEFAULT_MAX_SQUELCHED = 50
export const DEFAULT_MAX_MOTD_LENGTH = 2048
export const MAX_MOTD_LINES = 20
export const MAX_MOTD_LINE_LEN = 255

const MIN_FRIENDS_CAP = 1
const MAX_FRIENDS_CAP = 100
const MIN_SQUELCHED_CAP = 1
const MAX_SQUELCHED_CAP = 200
const MAX_REFLECTED_TARGET_LEN = 31

// Linear-time ECMA-48 ANSI escape, C0/DEL/C1 control, and Diablo II 1.13c 0xFF color-escape strippers.
const ANSI_OSC_7BIT_RE = /\x1b\][^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c)/g
const ANSI_OSC_8BIT_RE = /\x9d[^\x07\x1b\x9c\x9d]*(?:\x07|\x1b\\|\x9c)/g
const ANSI_STR_7BIT_RE = /\x1b[PX^_][^\x1b\x9c]*(?:\x1b\\|\x9c)/g
const ANSI_CSI_7BIT_RE = /\x1b\[[0-?]*[ -/]*[@-~]/g
const ANSI_CSI_8BIT_RE = /\x9b[0-?]*[ -/]*[@-~]/g
const ANSI_ESC_OTHER_RE = /\x1b[ -/]*[@-~]/g
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f-\x9f]/g
const D2_COLOR_ESCAPE_ANY_RE = /\xffc./g
const D2_COLOR_SENTINEL_RE = /\xff/g

function stripUnsafeSequences(text: string): string {
  let current = text
  for (let pass = 0; pass < 4; pass++) {
    const next = current
      .replace(ANSI_OSC_7BIT_RE, '')
      .replace(ANSI_OSC_8BIT_RE, '')
      .replace(ANSI_STR_7BIT_RE, '')
      .replace(ANSI_CSI_7BIT_RE, '')
      .replace(ANSI_CSI_8BIT_RE, '')
    if (next === current) break
    current = next
  }
  return current
    .replace(ANSI_ESC_OTHER_RE, '')
    .replace(CONTROL_CHARS_RE, '')
    .replace(D2_COLOR_ESCAPE_ANY_RE, '')
    .replace(D2_COLOR_SENTINEL_RE, '')
}

function stripLoneSurrogates(text: string): string {
  let hasSurrogate = false
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdfff) {
      hasSurrogate = true
      break
    }
  }
  if (!hasSurrogate) return text

  let out = ''
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 < text.length) {
        const next = text.charCodeAt(i + 1)
        if (next >= 0xdc00 && next <= 0xdfff) {
          out += text[i]! + text[i + 1]!
          i++
          continue
        }
      }
      continue
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      continue
    }
    out += text[i]!
  }
  return out
}

function truncateWellFormedUtf16(wellFormed: string, maxLen: number): string {
  if (maxLen <= 0 || wellFormed.length === 0) return ''
  if (wellFormed.length <= maxLen) return wellFormed
  let end = maxLen
  const lastCode = wellFormed.charCodeAt(end - 1)
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end--
  }
  return wellFormed.slice(0, end)
}

function sanitizeReflectedTarget(raw: string): string {
  if (raw.length === 0) return ''
  const stripped = stripLoneSurrogates(stripUnsafeSequences(raw)).trim()
  if (stripped.length === 0) return ''
  return truncateWellFormedUtf16(stripped, MAX_REFLECTED_TARGET_LEN).trimEnd()
}

function sanitizeMetadataText(raw: string, maxLen = 128): string {
  if (raw.length === 0) return ''
  const stripped = stripLoneSurrogates(stripUnsafeSequences(raw)).trim()
  if (stripped.length === 0) return ''
  return truncateWellFormedUtf16(stripped, maxLen).trimEnd()
}

function isSafeLookupKey(name: string): boolean {
  if (name.length < 1 || name.length > 64) return false
  if (name === '.' || name === '..' || name.includes('..')) return false
  for (let i = 0; i < name.length; i++) {
    const code = name.charCodeAt(i)
    if (code <= 0x20 || code >= 0x7f) return false
    if (code === 0x2f || code === 0x5c || code === 0x3a) return false
  }
  return true
}

function clampCap(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === undefined || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(value)))
}

function cloneSocialRecord(record: RealmSocialRecord): RealmSocialRecord {
  return {
    accountName: record.accountName,
    friends: [...record.friends],
    squelched: [...record.squelched],
    updatedAt: record.updatedAt,
  }
}

// ─── MOTD Sanitization Helpers ───────────────────────────────────────────────

/**
 * Sanitizes multi-line Lobby MOTD text:
 * 1. Normalizes `\r\n` and `\r` to `\n`.
 * 2. Splits on `\n`, taking at most `MAX_MOTD_LINES` (20) lines.
 * 3. Per line: replaces `\t` with `' '`, strips ECMA-48 ANSI OSC/CSI/ESC/STR sequences,
 *    C0/DEL/C1 control chars, D2 `0xFF` color escapes (`\xffc.` and bare `\xff`), and lone
 *    UTF-16 surrogates; trims trailing whitespace; truncates well-formed UTF-16 to
 *    `MAX_MOTD_LINE_LEN` (255).
 * 4. Drops empty leading/trailing lines, joins with `\n`, and truncates well-formed UTF-16
 *    to `maxLength` (default `2048`). Empty / whitespace-only input returns `''`.
 */
export function sanitizeMotdText(raw: string, maxLength = DEFAULT_MAX_MOTD_LENGTH): string {
  if (typeof raw !== 'string' || raw.length === 0) return ''
  const effectiveMaxLen =
    Number.isFinite(maxLength) && maxLength > 0 ? Math.trunc(maxLength) : DEFAULT_MAX_MOTD_LENGTH
  const normalized = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const rawLines = normalized.split('\n').slice(0, MAX_MOTD_LINES)
  const cleanedLines: string[] = []
  for (const rawLine of rawLines) {
    const withSpaces = rawLine.replace(/\t/g, ' ')
    const stripped = stripLoneSurrogates(stripUnsafeSequences(withSpaces)).trimEnd()
    const bounded = truncateWellFormedUtf16(stripped, MAX_MOTD_LINE_LEN).trimEnd()
    cleanedLines.push(bounded)
  }

  let start = 0
  while (start < cleanedLines.length && cleanedLines[start]!.length === 0) {
    start++
  }
  let end = cleanedLines.length
  while (end > start && cleanedLines[end - 1]!.length === 0) {
    end--
  }
  if (start >= end) return ''

  const joined = cleanedLines.slice(start, end).join('\n')
  const truncated = truncateWellFormedUtf16(joined, effectiveMaxLen)
  return truncated.trimEnd()
}

/** Splits sanitized MOTD text into non-empty display lines for `/ws/chat` delivery. */
export function splitMotdLines(text: string): readonly string[] {
  if (typeof text !== 'string' || text.length === 0) return []
  return text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0)
}

// ─── Pure In-Memory Stores ───────────────────────────────────────────────────

/** Pure in-memory `SocialStore` implementation with FIFO per-account `withSocialLock`. */
export class InMemorySocialStore implements SocialStore {
  private readonly records = new Map<string, RealmSocialRecord>()
  private readonly lockTails = new Map<string, Promise<void>>()

  async withSocialLock<T>(accountName: string, fn: () => Promise<T>): Promise<T> {
    const key = canonicalRealmKey(accountName)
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

  async get(accountName: string): Promise<RealmSocialRecord | null> {
    const rec = this.records.get(canonicalRealmKey(accountName))
    return rec !== undefined ? cloneSocialRecord(rec) : null
  }

  async save(record: RealmSocialRecord): Promise<RealmSocialRecord> {
    const copy = cloneSocialRecord(record)
    this.records.set(canonicalRealmKey(copy.accountName), copy)
    return cloneSocialRecord(copy)
  }

  async listAll(): Promise<readonly RealmSocialRecord[]> {
    return Array.from(this.records.values())
      .map((rec) => cloneSocialRecord(rec))
      .sort((a, b) => {
        const ak = a.accountName.toLowerCase()
        const bk = b.accountName.toLowerCase()
        return ak < bk ? -1 : ak > bk ? 1 : 0
      })
  }
}

/** Pure in-memory `MotdStore` implementation. */
export class InMemoryMotdStore implements MotdStore {
  private record: RealmMotdRecord | null = null

  async get(): Promise<RealmMotdRecord | null> {
    if (this.record === null) return null
    return {
      text: this.record.text,
      updatedAt: this.record.updatedAt,
      ...(this.record.updatedBy !== undefined ? { updatedBy: this.record.updatedBy } : {}),
    }
  }

  async set(record: RealmMotdRecord): Promise<RealmMotdRecord> {
    const copy: RealmMotdRecord = {
      text: record.text,
      updatedAt: record.updatedAt,
      ...(record.updatedBy !== undefined ? { updatedBy: record.updatedBy } : {}),
    }
    this.record = copy
    return { ...copy }
  }
}

// ─── SocialService Contracts & Implementation ────────────────────────────────

export interface SocialServiceOptions {
  readonly store?: SocialStore | undefined
  readonly accounts: AccountStore
  readonly clock: RealmClock
  readonly maxFriends?: number | undefined
  readonly maxSquelched?: number | undefined
  /** Optional character-name -> accountName resolver for offline `/squelch <charName>` / `/unsquelch <charName>`. */
  readonly resolveCharToAccount?: ((charName: string) => Promise<string | null>) | undefined
  /**
   * Optional synchronous post-save callback invoked INSIDE `withSocialLock` immediately after
   * `store.save(...)` succeeds on squelch/unsquelch mutations, guaranteeing disk order ===
   * in-memory `ChatChannelService` order === `userFlags` broadcast order across concurrent
   * HTTP & multi-socket `/ws/chat` callers.
   */
  readonly onSquelchChanged?:
    | ((ownerAccount: string, action: 'add' | 'remove', targetAccount: string) => void)
    | undefined
}

export interface FriendWithMutuality {
  readonly username: string
  readonly slot: number
  readonly mutual: boolean
}

export interface AddFriendResult {
  readonly added: string
  readonly slot: number
  readonly mutual: boolean
  readonly friends: readonly string[]
}

export interface RemoveFriendResult {
  readonly removed: string
  readonly friends: readonly string[]
}

export interface ReorderFriendResult {
  readonly target: string
  readonly moved: boolean
  readonly slot: number
  readonly friends: readonly string[]
}

export interface SquelchResult {
  readonly squelchedAccount: string
  readonly alreadySquelched: boolean
  readonly squelched: readonly string[]
}

export interface UnsquelchResult {
  readonly removed: string
  readonly squelched: readonly string[]
}

export class SocialService {
  readonly maxFriends: number
  readonly maxSquelched: number
  readonly hasSquelchChangeListener: boolean

  private readonly store: SocialStore
  private readonly accounts: AccountStore
  private readonly clock: RealmClock
  private readonly resolveCharToAccount: ((charName: string) => Promise<string | null>) | undefined
  private readonly onSquelchChanged:
    | ((ownerAccount: string, action: 'add' | 'remove', targetAccount: string) => void)
    | undefined
  private readonly fallbackLockTails = new Map<string, Promise<void>>()

  constructor(options: SocialServiceOptions) {
    this.store = options.store ?? new InMemorySocialStore()
    this.accounts = options.accounts
    this.clock = options.clock
    this.maxFriends = clampCap(
      options.maxFriends,
      DEFAULT_MAX_FRIENDS,
      MIN_FRIENDS_CAP,
      MAX_FRIENDS_CAP,
    )
    this.maxSquelched = clampCap(
      options.maxSquelched,
      DEFAULT_MAX_SQUELCHED,
      MIN_SQUELCHED_CAP,
      MAX_SQUELCHED_CAP,
    )
    this.resolveCharToAccount = options.resolveCharToAccount
    this.onSquelchChanged = options.onSquelchChanged
    this.hasSquelchChangeListener = options.onSquelchChanged !== undefined
  }

  private async runSocialSerialized<T>(accountName: string, fn: () => Promise<T>): Promise<T> {
    if (this.store.withSocialLock !== undefined) {
      return this.store.withSocialLock(accountName, fn)
    }
    const key = canonicalRealmKey(accountName)
    const prev = this.fallbackLockTails.get(key)
    let release!: () => void
    const gate = new Promise<void>((res) => {
      release = res
    })
    const tail = prev !== undefined ? prev.then(() => gate, () => gate) : gate
    this.fallbackLockTails.set(key, tail)
    if (prev !== undefined) {
      await prev.catch(() => {})
    }
    try {
      return await fn()
    } finally {
      release()
      if (this.fallbackLockTails.get(key) === tail) {
        this.fallbackLockTails.delete(key)
      }
    }
  }

  private parseFriendAccountTarget(rawTarget: string): string {
    if (typeof rawTarget !== 'string') {
      throw new RealmDomainError('INVALID_ACCOUNT_NAME', 'Invalid account name.', 400)
    }
    const trimmed = rawTarget.trim()
    const stripped = trimmed.startsWith('*') ? trimmed.slice(1) : trimmed
    if (!isValidLegacyAccountName(stripped)) {
      throw new RealmDomainError('INVALID_ACCOUNT_NAME', 'Invalid account name.', 400)
    }
    return stripped
  }

  /**
   * Fault-isolated peer mutuality check: returns `false` if the peer's social file raises
   * `STORAGE_ERROR` (store already incremented `storageErrorCount`), preventing a single corrupt
   * peer file from failing healthy callers with HTTP 500 or aborting presence broadcasts.
   */
  private async safeIsPeerFriend(peerAccount: string, ownerAccount: string): Promise<boolean> {
    try {
      const peerRecord = await this.store.get(peerAccount)
      if (peerRecord === null) return false
      const ownerKey = canonicalRealmKey(ownerAccount)
      return peerRecord.friends.some((f) => canonicalRealmKey(f) === ownerKey)
    } catch (err) {
      if (err instanceof RealmDomainError && err.code === 'STORAGE_ERROR') {
        return false
      }
      throw err
    }
  }

  // ─── Friend Mutations ────────────────────────────────────────────────────

  async addFriend(ownerAccount: string, rawTarget: string): Promise<AddFriendResult> {
    const stripped = this.parseFriendAccountTarget(rawTarget)
    const ownerKey = canonicalRealmKey(ownerAccount)
    if (canonicalRealmKey(stripped) === ownerKey) {
      throw new RealmDomainError(
        'BAD_REQUEST',
        'You cannot add yourself to your friends list.',
        400,
      )
    }

    const targetAcc = await this.accounts.getByUsername(stripped)
    if (targetAcc === null) {
      throw new RealmDomainError('ACCOUNT_NOT_FOUND', 'That user does not exist.', 404)
    }
    const targetUsername = targetAcc.username
    const targetKey = canonicalRealmKey(targetUsername)
    if (targetKey === ownerKey) {
      throw new RealmDomainError(
        'BAD_REQUEST',
        'You cannot add yourself to your friends list.',
        400,
      )
    }

    return this.runSocialSerialized(ownerAccount, async () => {
      const existing = await this.store.get(ownerAccount)
      const ownerDisplay = existing?.accountName ?? ownerAccount
      const friends = existing !== null ? [...existing.friends] : []
      const squelched = existing !== null ? [...existing.squelched] : []

      if (friends.some((f) => canonicalRealmKey(f) === targetKey)) {
        throw new RealmDomainError(
          'FRIEND_ALREADY_ADDED',
          `${targetUsername} is already on your friends list.`,
          409,
        )
      }
      if (friends.length >= this.maxFriends) {
        throw new RealmDomainError(
          'FRIEND_LIMIT_REACHED',
          `Your friends list is full (max ${this.maxFriends}).`,
          409,
        )
      }

      const nextFriends = [...friends, targetUsername]
      await this.store.save({
        accountName: ownerDisplay,
        friends: nextFriends,
        squelched,
        updatedAt: this.clock.nowMs(),
      })

      const mutual = await this.safeIsPeerFriend(targetUsername, ownerDisplay)
      return {
        added: targetUsername,
        slot: nextFriends.length,
        mutual,
        friends: nextFriends,
      }
    })
  }

  async removeFriend(ownerAccount: string, rawTarget: string): Promise<RemoveFriendResult> {
    const stripped = this.parseFriendAccountTarget(rawTarget)
    const targetKey = canonicalRealmKey(stripped)

    return this.runSocialSerialized(ownerAccount, async () => {
      const existing = await this.store.get(ownerAccount)
      const ownerDisplay = existing?.accountName ?? ownerAccount
      const friends = existing !== null ? [...existing.friends] : []
      const squelched = existing !== null ? [...existing.squelched] : []

      const idx = friends.findIndex((f) => canonicalRealmKey(f) === targetKey)
      if (idx < 0) {
        const safeTarget = sanitizeReflectedTarget(stripped)
        throw new RealmDomainError(
          'FRIEND_NOT_FOUND',
          `${safeTarget} is not on your friends list.`,
          404,
        )
      }

      const removed = friends[idx]!
      const nextFriends = friends.filter((_entry, i) => i !== idx)
      await this.store.save({
        accountName: ownerDisplay,
        friends: nextFriends,
        squelched,
        updatedAt: this.clock.nowMs(),
      })
      return {
        removed,
        friends: nextFriends,
      }
    })
  }

  async promoteFriend(ownerAccount: string, rawTarget: string): Promise<ReorderFriendResult> {
    const stripped = this.parseFriendAccountTarget(rawTarget)
    const targetKey = canonicalRealmKey(stripped)

    return this.runSocialSerialized(ownerAccount, async () => {
      const existing = await this.store.get(ownerAccount)
      const ownerDisplay = existing?.accountName ?? ownerAccount
      const friends = existing !== null ? [...existing.friends] : []
      const squelched = existing !== null ? [...existing.squelched] : []

      const idx = friends.findIndex((f) => canonicalRealmKey(f) === targetKey)
      if (idx < 0) {
        const safeTarget = sanitizeReflectedTarget(stripped)
        throw new RealmDomainError(
          'FRIEND_NOT_FOUND',
          `${safeTarget} is not on your friends list.`,
          404,
        )
      }

      const target = friends[idx]!
      if (idx === 0) {
        return {
          target,
          moved: false,
          slot: 1,
          friends,
        }
      }

      const nextIndex = idx - 1
      friends[idx] = friends[nextIndex]!
      friends[nextIndex] = target
      await this.store.save({
        accountName: ownerDisplay,
        friends,
        squelched,
        updatedAt: this.clock.nowMs(),
      })
      return {
        target,
        moved: true,
        slot: nextIndex + 1,
        friends,
      }
    })
  }

  async demoteFriend(ownerAccount: string, rawTarget: string): Promise<ReorderFriendResult> {
    const stripped = this.parseFriendAccountTarget(rawTarget)
    const targetKey = canonicalRealmKey(stripped)

    return this.runSocialSerialized(ownerAccount, async () => {
      const existing = await this.store.get(ownerAccount)
      const ownerDisplay = existing?.accountName ?? ownerAccount
      const friends = existing !== null ? [...existing.friends] : []
      const squelched = existing !== null ? [...existing.squelched] : []

      const idx = friends.findIndex((f) => canonicalRealmKey(f) === targetKey)
      if (idx < 0) {
        const safeTarget = sanitizeReflectedTarget(stripped)
        throw new RealmDomainError(
          'FRIEND_NOT_FOUND',
          `${safeTarget} is not on your friends list.`,
          404,
        )
      }

      const target = friends[idx]!
      if (idx === friends.length - 1) {
        return {
          target,
          moved: false,
          slot: idx + 1,
          friends,
        }
      }

      const nextIndex = idx + 1
      friends[idx] = friends[nextIndex]!
      friends[nextIndex] = target
      await this.store.save({
        accountName: ownerDisplay,
        friends,
        squelched,
        updatedAt: this.clock.nowMs(),
      })
      return {
        target,
        moved: true,
        slot: nextIndex + 1,
        friends,
      }
    })
  }

  // ─── Squelch Mutations ───────────────────────────────────────────────────

  async squelch(
    ownerAccount: string,
    rawTarget: string,
    hintAccountName?: string,
  ): Promise<SquelchResult> {
    if (typeof rawTarget !== 'string') {
      throw new RealmDomainError('INVALID_ACCOUNT_NAME', 'Invalid account name.', 400)
    }
    const trimmed = rawTarget.trim()
    const isAccountStrict = trimmed.startsWith('*')
    const stripped = isAccountStrict ? trimmed.slice(1) : trimmed

    let targetAcc = null
    if (isAccountStrict) {
      if (!isValidLegacyAccountName(stripped)) {
        throw new RealmDomainError('INVALID_ACCOUNT_NAME', 'Invalid account name.', 400)
      }
      targetAcc = await this.accounts.getByUsername(stripped)
    } else {
      if (trimmed.length === 0 || !isSafeLookupKey(trimmed)) {
        throw new RealmDomainError(
          'INVALID_ACCOUNT_NAME',
          'Invalid account or character name.',
          400,
        )
      }
      const trimmedHint = hintAccountName !== undefined ? hintAccountName.trim() : ''
      if (trimmedHint.length > 0 && isValidLegacyAccountName(trimmedHint)) {
        targetAcc = await this.accounts.getByUsername(trimmedHint)
      } else if (isValidLegacyAccountName(trimmed)) {
        targetAcc = await this.accounts.getByUsername(trimmed)
        if (targetAcc === null && this.resolveCharToAccount !== undefined) {
          const resolvedCharAcct = await this.resolveCharToAccount(trimmed)
          if (resolvedCharAcct !== null) {
            const cleanResolved = resolvedCharAcct.trim()
            if (isValidLegacyAccountName(cleanResolved)) {
              targetAcc = await this.accounts.getByUsername(cleanResolved)
            }
          }
        }
      } else if (this.resolveCharToAccount !== undefined) {
        const resolvedCharAcct = await this.resolveCharToAccount(trimmed)
        if (resolvedCharAcct !== null) {
          const cleanResolved = resolvedCharAcct.trim()
          if (isValidLegacyAccountName(cleanResolved)) {
            targetAcc = await this.accounts.getByUsername(cleanResolved)
          }
        }
      }
    }

    if (targetAcc === null) {
      const safeTarget = sanitizeReflectedTarget(trimmed)
      throw new RealmDomainError(
        'ACCOUNT_NOT_FOUND',
        `That user (${safeTarget}) does not exist.`,
        404,
      )
    }

    const resolved = targetAcc.username
    const ownerKey = canonicalRealmKey(ownerAccount)
    const targetKey = canonicalRealmKey(resolved)
    if (targetKey === ownerKey) {
      throw new RealmDomainError('BAD_REQUEST', 'You cannot squelch yourself.', 400)
    }

    return this.runSocialSerialized(ownerAccount, async () => {
      const existing = await this.store.get(ownerAccount)
      const ownerDisplay = existing?.accountName ?? ownerAccount
      const friends = existing !== null ? [...existing.friends] : []
      const squelched = existing !== null ? [...existing.squelched] : []

      const existingMatch = squelched.find((s) => canonicalRealmKey(s) === targetKey)
      if (existingMatch !== undefined) {
        return {
          squelchedAccount: existingMatch,
          alreadySquelched: true,
          squelched,
        }
      }
      if (squelched.length >= this.maxSquelched) {
        throw new RealmDomainError(
          'SQUELCH_LIMIT_REACHED',
          `Your squelch list is full (max ${this.maxSquelched}).`,
          409,
        )
      }

      const nextSquelched = [...squelched, resolved]
      await this.store.save({
        accountName: ownerDisplay,
        friends,
        squelched: nextSquelched,
        updatedAt: this.clock.nowMs(),
      })
      this.onSquelchChanged?.(ownerDisplay, 'add', resolved)
      return {
        squelchedAccount: resolved,
        alreadySquelched: false,
        squelched: nextSquelched,
      }
    })
  }

  async unsquelch(
    ownerAccount: string,
    rawTarget: string,
    hintAccountName?: string,
  ): Promise<UnsquelchResult> {
    if (typeof rawTarget !== 'string' || rawTarget.trim().length === 0) {
      throw new RealmDomainError('BAD_REQUEST', 'Target user is required.', 400)
    }
    const trimmed = rawTarget.trim()
    const isAccountStrict = trimmed.startsWith('*')
    const stripped = isAccountStrict ? trimmed.slice(1) : trimmed

    if (isAccountStrict) {
      if (!isValidLegacyAccountName(stripped)) {
        throw new RealmDomainError('INVALID_ACCOUNT_NAME', 'Invalid account name.', 400)
      }
    } else if (!isSafeLookupKey(trimmed)) {
      throw new RealmDomainError(
        'INVALID_ACCOUNT_NAME',
        'Invalid account or character name.',
        400,
      )
    }

    const strippedKey = canonicalRealmKey(stripped)

    return this.runSocialSerialized(ownerAccount, async () => {
      const existing = await this.store.get(ownerAccount)
      const ownerDisplay = existing?.accountName ?? ownerAccount
      const friends = existing !== null ? [...existing.friends] : []
      const squelched = existing !== null ? [...existing.squelched] : []

      let idx = squelched.findIndex((s) => canonicalRealmKey(s) === strippedKey)
      if (idx < 0 && !isAccountStrict && squelched.length > 0) {
        if (hintAccountName !== undefined && hintAccountName.trim().length > 0) {
          const hintKey = canonicalRealmKey(hintAccountName)
          idx = squelched.findIndex((s) => canonicalRealmKey(s) === hintKey)
        }
        if (idx < 0 && this.resolveCharToAccount !== undefined) {
          const resolvedAcct = await this.resolveCharToAccount(trimmed)
          if (resolvedAcct !== null && resolvedAcct.trim().length > 0) {
            const resolvedKey = canonicalRealmKey(resolvedAcct)
            idx = squelched.findIndex((s) => canonicalRealmKey(s) === resolvedKey)
          }
        }
      }

      if (idx < 0) {
        const safeTarget = sanitizeReflectedTarget(trimmed)
        throw new RealmDomainError(
          'SQUELCH_NOT_FOUND',
          `${safeTarget} is not on your squelch list.`,
          404,
        )
      }

      const removed = squelched[idx]!
      const nextSquelched = squelched.filter((_entry, i) => i !== idx)
      await this.store.save({
        accountName: ownerDisplay,
        friends,
        squelched: nextSquelched,
        updatedAt: this.clock.nowMs(),
      })
      this.onSquelchChanged?.(ownerDisplay, 'remove', removed)
      return {
        removed,
        squelched: nextSquelched,
      }
    })
  }

  // ─── Queries & Forward-Compatibility Hooks ───────────────────────────────

  async getSocialRecord(accountName: string): Promise<RealmSocialRecord> {
    const existing = await this.store.get(accountName)
    if (existing === null) {
      return {
        accountName,
        friends: [],
        squelched: [],
        updatedAt: 0,
      }
    }
    return cloneSocialRecord(existing)
  }

  async listFriendsWithMutuality(ownerAccount: string): Promise<readonly FriendWithMutuality[]> {
    const existing = await this.store.get(ownerAccount)
    if (existing === null || existing.friends.length === 0) return []
    const ownerDisplay = existing.accountName
    const out: FriendWithMutuality[] = []
    for (let i = 0; i < existing.friends.length; i++) {
      const friendName = existing.friends[i]!
      const mutual = await this.safeIsPeerFriend(friendName, ownerDisplay)
      out.push({
        username: friendName,
        slot: i + 1,
        mutual,
      })
    }
    return out
  }

  async listSquelched(ownerAccount: string): Promise<readonly string[]> {
    const existing = await this.store.get(ownerAccount)
    return existing !== null ? [...existing.squelched] : []
  }

  async isFriend(ownerAccount: string, targetAccount: string): Promise<boolean> {
    const existing = await this.store.get(ownerAccount)
    if (existing === null) return false
    const targetKey = canonicalRealmKey(targetAccount)
    return existing.friends.some((f) => canonicalRealmKey(f) === targetKey)
  }

  async isMutualFriend(accountA: string, accountB: string): Promise<boolean> {
    const aHasB = await this.safeIsPeerFriend(accountA, accountB)
    if (!aHasB) return false
    return this.safeIsPeerFriend(accountB, accountA)
  }

  async isSquelched(ownerAccount: string, senderAccount: string): Promise<boolean> {
    const existing = await this.store.get(ownerAccount)
    if (existing === null) return false
    const senderKey = canonicalRealmKey(senderAccount)
    return existing.squelched.some((s) => canonicalRealmKey(s) === senderKey)
  }

  /**
   * Returns all mutual friends of `accountName`. Bounded by `<= maxFriends` peer reads and
   * resilient to corrupt peer social files (`STORAGE_ERROR` -> treated as non-mutual).
   */
  async getMutualFriendsFor(accountName: string): Promise<readonly string[]> {
    const existing = await this.store.get(accountName)
    if (existing === null || existing.friends.length === 0) return []
    const ownerDisplay = existing.accountName
    const mutuals: string[] = []
    for (const friendName of existing.friends) {
      if (await this.safeIsPeerFriend(friendName, ownerDisplay)) {
        mutuals.push(friendName)
      }
    }
    return mutuals
  }
}

// ─── MotdService Contracts & Implementation ──────────────────────────────────

export type MotdSource = 'persisted' | 'config' | 'default'

export interface MotdSnapshot {
  readonly text: string
  readonly lines: readonly string[]
  readonly source: MotdSource
  readonly updatedAt: number | null
  readonly updatedBy?: string | undefined
}

export interface MotdServiceOptions {
  readonly store?: MotdStore | undefined
  readonly clock: RealmClock
  readonly initialMotd?: string | undefined
  readonly maxLength?: number | undefined
}

export class MotdService {
  readonly maxLength: number

  private readonly store: MotdStore | undefined
  private readonly clock: RealmClock
  private readonly sanitizedInitialMotd: string
  private snapshot: MotdSnapshot
  private setTail: Promise<void> = Promise.resolve()

  constructor(options: MotdServiceOptions) {
    this.store = options.store
    this.clock = options.clock
    this.maxLength =
      options.maxLength !== undefined &&
      Number.isFinite(options.maxLength) &&
      options.maxLength > 0
        ? Math.trunc(options.maxLength)
        : DEFAULT_MAX_MOTD_LENGTH
    this.sanitizedInitialMotd = sanitizeMotdText(options.initialMotd ?? '', this.maxLength)
    this.snapshot = this.buildFallbackSnapshot()
  }

  private buildFallbackSnapshot(): MotdSnapshot {
    if (this.sanitizedInitialMotd.length > 0) {
      return {
        text: this.sanitizedInitialMotd,
        lines: splitMotdLines(this.sanitizedInitialMotd),
        source: 'config',
        updatedAt: null,
      }
    }
    return {
      text: '',
      lines: [],
      source: 'default',
      updatedAt: null,
    }
  }

  /**
   * Loads any persisted MOTD record from `store`. Propagates storage errors (e.g. corrupt or
   * symlinked `meta/motd.json`) so server boot fails fast.
   */
  async init(): Promise<MotdSnapshot> {
    if (this.store !== undefined) {
      const persisted = await this.store.get()
      if (persisted !== null) {
        const clean = sanitizeMotdText(persisted.text, this.maxLength)
        const cleanUpdatedBy =
          persisted.updatedBy !== undefined ? sanitizeMetadataText(persisted.updatedBy) : ''
        this.snapshot = {
          text: clean,
          lines: splitMotdLines(clean),
          source: 'persisted',
          updatedAt: persisted.updatedAt,
          ...(cleanUpdatedBy.length > 0 ? { updatedBy: cleanUpdatedBy } : {}),
        }
        return this.getMotd()
      }
    }
    this.snapshot = this.buildFallbackSnapshot()
    return this.getMotd()
  }

  /** Returns the current cached MOTD snapshot synchronously (zero-latency `/ws/chat` delivery). */
  getMotd(): MotdSnapshot {
    return {
      text: this.snapshot.text,
      lines: [...this.snapshot.lines],
      source: this.snapshot.source,
      updatedAt: this.snapshot.updatedAt,
      ...(this.snapshot.updatedBy !== undefined ? { updatedBy: this.snapshot.updatedBy } : {}),
    }
  }

  /** Sanitizes, persists (when `store` is configured), caches, and returns the updated MOTD. */
  setMotd(rawText: string, updatedBy?: string): Promise<MotdSnapshot> {
    const run = async (): Promise<MotdSnapshot> => {
      const clean = sanitizeMotdText(rawText, this.maxLength)
      const now = this.clock.nowMs()
      const cleanUpdatedBy = updatedBy !== undefined ? sanitizeMetadataText(updatedBy) : ''
      const record: RealmMotdRecord = {
        text: clean,
        updatedAt: now,
        ...(cleanUpdatedBy.length > 0 ? { updatedBy: cleanUpdatedBy } : {}),
      }
      if (this.store !== undefined) {
        await this.store.set(record)
      }
      this.snapshot = {
        text: clean,
        lines: splitMotdLines(clean),
        source: 'persisted',
        updatedAt: now,
        ...(cleanUpdatedBy.length > 0 ? { updatedBy: cleanUpdatedBy } : {}),
      }
      return this.getMotd()
    }
    const op = this.setTail.then(run, run)
    this.setTail = op.then(
      () => undefined,
      () => undefined,
    )
    return op
  }
}
