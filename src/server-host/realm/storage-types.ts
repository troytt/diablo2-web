/**
 * Pure domain record types, storage interfaces, injected runtime contracts, and deterministic
 * encoding helpers for the closed-realm server (`src/server-host/realm/storage-types.ts`).
 *
 * Strictly isomorphic and deterministic: zero Node builtins, zero DOM globals, and zero
 * ambient wall-clock or PRNG calls (time, entropy, and password hashing are all injected).
 */

import type { CharClassId, CharSummary } from '../../netproto/index.ts'
import type { RealmFileTime113c } from '../realm-join-113c.ts'

// ─── Injected Runtime Ports ──────────────────────────────────────────────────

export interface RealmClock {
  /** Current epoch time in milliseconds. */
  nowMs(): number
}

export interface RealmRandom {
  /** Generates `length` cryptographically secure (or deterministic in tests) random bytes. */
  randomBytes(length: number): Uint8Array
}

// ─── Password Hash Representation & Port ─────────────────────────────────────

export interface RealmScryptParams {
  readonly N: number
  readonly r: number
  readonly p: number
}

export interface RealmScryptPasswordHash {
  readonly scheme: 'scrypt-v1'
  readonly saltHex: string
  readonly hashHex: string
  readonly params: RealmScryptParams
  /**
   * True when transparently upgraded from a case-insensitive legacy PvPGN `xsha1-v1` hash.
   * Subsequent logins lowercase the candidate password before running scrypt so returning
   * players are never locked out; newly registered accounts and admin password resets use `false`.
   */
  readonly caseInsensitiveLegacy?: boolean | undefined
}

export interface RealmXsha1PasswordHash {
  readonly scheme: 'xsha1-v1'
  /** 40-char lowercase PvPGN big-endian-word hex (`%08x` × 5 of `xsha1Words(password.toLowerCase())`). */
  readonly hex: string
}

export type RealmPasswordHash = RealmScryptPasswordHash | RealmXsha1PasswordHash

export interface RealmPasswordVerifyResult {
  readonly ok: boolean
  /** True when the candidate matched a legacy `xsha1-v1` hash and should be upgraded to `scrypt-v1`. */
  readonly needsUpgrade: boolean
}

export interface RealmHashModernOptions {
  readonly caseInsensitiveLegacy?: boolean | undefined
}

export interface RealmPasswordHasher {
  hashModern(password: string, options?: RealmHashModernOptions): Promise<RealmScryptPasswordHash>
  verifyPassword(password: string, stored: RealmPasswordHash): Promise<RealmPasswordVerifyResult>
}

// ─── Typed Domain Errors ─────────────────────────────────────────────────────

export type RealmDomainErrorCode =
  | 'ACCOUNT_ALREADY_EXISTS'
  | 'ACCOUNT_TOO_SHORT'
  | 'INVALID_ACCOUNT_NAME'
  | 'INVALID_PASSWORD'
  | 'INVALID_CREDENTIALS'
  | 'ACCOUNT_NOT_FOUND'
  | 'ACCOUNT_BANNED'
  | 'UNAUTHENTICATED'
  | 'SESSION_EXPIRED'
  | 'FORBIDDEN'
  | 'CHARACTER_ALREADY_EXISTS'
  | 'INVALID_CHARACTER_NAME'
  | 'INVALID_CHARACTER_CLASS'
  | 'CHARACTER_NOT_FOUND'
  | 'CHARACTER_LIMIT_REACHED'
  | 'CHARACTER_ALREADY_EXPANSION'
  | 'CHARACTER_LOCKED'
  | 'CHARACTER_DEAD'
  | 'CORRUPT_SAVE'
  | 'BACKUP_NOT_FOUND'
  | 'LOCK_TOKEN_MISMATCH'
  | 'STALE_EPOCH'
  | 'GAME_ALREADY_EXISTS'
  | 'INVALID_GAME_NAME'
  | 'GAME_NOT_FOUND'
  | 'GAME_FULL'
  | 'GAME_WRONG_PASSWORD'
  | 'GAME_LEVEL_RESTRICTION'
  | 'GAME_DIFFICULTY_LOCKED'
  | 'GAME_HARDCORE_MISMATCH'
  | 'GAME_EXPANSION_MISMATCH'
  | 'GAME_LADDER_MISMATCH'
  | 'INVALID_GAME_TICKET'
  | 'GAME_TICKET_EXPIRED'
  | 'FRIEND_LIMIT_REACHED'
  | 'FRIEND_ALREADY_ADDED'
  | 'FRIEND_NOT_FOUND'
  | 'SQUELCH_LIMIT_REACHED'
  | 'SQUELCH_ALREADY_ADDED'
  | 'SQUELCH_NOT_FOUND'
  | 'SERVER_FULL'
  | 'BAD_REQUEST'
  | 'STORAGE_ERROR'
  | 'INTERNAL_ERROR'

export class RealmDomainError extends Error {
  override readonly name = 'RealmDomainError'
  readonly code: RealmDomainErrorCode
  readonly httpStatus: number
  readonly details?: Readonly<Record<string, string | number | boolean>> | undefined

  constructor(
    code: RealmDomainErrorCode,
    message: string,
    httpStatus = 400,
    details?: Readonly<Record<string, string | number | boolean>>,
  ) {
    super(message)
    this.code = code
    this.httpStatus = httpStatus
    if (details !== undefined) {
      this.details = details
    }
  }
}

// ─── Account Records ─────────────────────────────────────────────────────────

export interface RealmAccountRecord {
  readonly username: string
  readonly passwordHash: RealmPasswordHash
  readonly banned: boolean
  readonly banReason?: string | undefined
  readonly legacyUserId?: number | undefined
  readonly createdAt: number
  readonly lastLoginAt?: number | undefined
  readonly passwordUpgradedAt?: number | undefined
  readonly flags?: number | undefined
  readonly role?: string | undefined
}

/** Public/admin account projection — NEVER contains `passwordHash`. */
export interface RealmAccountInfo {
  readonly username: string
  readonly createdAt: number
  readonly lastLoginAt?: number | undefined
  readonly banned: boolean
  readonly banReason?: string | undefined
  readonly flags?: number | undefined
  readonly role?: string | undefined
}

export function toRealmAccountInfo(record: RealmAccountRecord): RealmAccountInfo {
  return {
    username: record.username,
    createdAt: record.createdAt,
    banned: record.banned,
    ...(record.lastLoginAt !== undefined ? { lastLoginAt: record.lastLoginAt } : {}),
    ...(record.banReason !== undefined ? { banReason: record.banReason } : {}),
    ...(record.flags !== undefined ? { flags: record.flags } : {}),
    ...(record.role !== undefined ? { role: record.role } : {}),
  }
}

// ─── Character Records & Backups ─────────────────────────────────────────────

export interface RealmCharacterSummaryJson {
  readonly name: string
  readonly charClass: CharClassId
  readonly level: number
  readonly hardcore: boolean
  readonly dead: boolean
  readonly expansion: boolean
  readonly ladder: boolean
  readonly act: number
  readonly difficulty: 0 | 1 | 2
  readonly progression?: number | undefined
  readonly expiresAt: number
  /** Base64-encoded 9-byte equipment graphics component slice. */
  readonly equipmentGraphics: string
  /** Base64-encoded 33-byte 1.13c character stat string. */
  readonly rawStatString: string
}

export interface RealmCharacterMeta {
  readonly charName: string
  readonly accountName: string
  readonly createdAt: number
  readonly updatedAt: number
  readonly playerInfoFileTime: RealmFileTime113c
  readonly summary: RealmCharacterSummaryJson
  readonly selectedAt?: number | undefined
  readonly fencingEpoch?: number | undefined
}

export interface RealmCharacterRecord {
  readonly meta: RealmCharacterMeta
  readonly d2sBytes: Uint8Array
}

export type RealmSaveReason =
  | 'create'
  | 'leave'
  | 'periodic'
  | 'kick'
  | 'shutdown'
  | 'upgrade'
  | 'admin_import'
  | 'rollback'
  | 'pre_rollback'
  | 'pvpgn_import'
  | (string & {})

export interface RealmBackupInfo {
  readonly versionId: string
  readonly charName: string
  readonly timestampMs: number
  readonly seq: number
  readonly reason: string
  readonly sizeBytes: number
}

export interface CreateCharacterStoreOptions {
  /** When set, atomically enforces max characters owned by `meta.accountName`. */
  readonly maxCharsPerAccount?: number | undefined
}

export interface SaveCharacterD2sOptions {
  /** Atomically enforces `characters.fencing_epoch === expectedFencingEpoch` (rejects with `409 STALE_EPOCH`). */
  readonly expectedFencingEpoch?: number | undefined
  /** When provided alongside an active lock, enforces `character_locks.lock_token === expectedLockToken` and `state !== 'admin_maintenance'`. */
  readonly expectedLockToken?: string | undefined
}

export interface SaveCharacterD2sResult {
  readonly meta: RealmCharacterMeta
  readonly backupVersionId: string | null
  readonly fencingEpoch?: number | undefined
}

// ─── Character Lock Records ──────────────────────────────────────────────────

export type RealmCharLockState = 'pending' | 'ingame' | 'admin_maintenance'
export type RealmCharLockOwnerKind = 'game' | 'admin_maintenance'

export interface CharacterLockInfo {
  readonly charName: string
  readonly accountName: string
  readonly state: RealmCharLockState
  readonly owner: RealmCharLockOwnerKind
  readonly bootId: string
  readonly lockToken: string
  readonly acquiredAt: number
  readonly gameId?: number | undefined
  readonly workerId?: number | undefined
  readonly nodeId?: string | undefined
  readonly fencingEpoch?: number | undefined
  readonly expiresAt?: number | undefined
  readonly leaseExpiresAt?: number | undefined
  /**
   * When set on an active `pending`/`ingame` lock, releasing the lock transitions it in-place
   * to `admin_maintenance` (with `adminHoldToken` if provided) instead of deleting the lock file,
   * eliminating any TOCTOU window between admin kick and `.d2s` import/rollback.
   */
  readonly pendingAdminHold?: boolean | undefined
  readonly adminHoldToken?: string | undefined
}

export interface AcquireCharLockInput {
  readonly accountName: string
  readonly state: RealmCharLockState
  readonly owner?: RealmCharLockOwnerKind | undefined
  readonly bootId: string
  readonly lockToken: string
  readonly acquiredAt: number
  readonly gameId?: number | undefined
  readonly workerId?: number | undefined
  readonly nodeId?: string | undefined
  readonly fencingEpoch?: number | undefined
  readonly expiresAt?: number | undefined
  readonly leaseExpiresAt?: number | undefined
}

export interface TransitionCharLockInput {
  readonly state: RealmCharLockState
  readonly owner?: RealmCharLockOwnerKind | undefined
  readonly lockToken?: string | undefined
  readonly acquiredAt?: number | undefined
  readonly gameId?: number | undefined
  readonly workerId?: number | undefined
  readonly nodeId?: string | undefined
  readonly fencingEpoch?: number | undefined
  readonly expiresAt?: number | undefined
  readonly leaseExpiresAt?: number | undefined
  readonly pendingAdminHold?: boolean | undefined
  readonly adminHoldToken?: string | undefined
}

export interface RenewCharLockBatchItem {
  readonly charName: string
  readonly lockToken: string
  readonly fencingEpoch?: number | undefined
  readonly nodeId?: string | undefined
  readonly newLeaseExpiresAt: number
}

export interface RenewCharLockBatchResult {
  readonly charName: string
  readonly ok: boolean
  readonly code?:
    | 'STALE_EPOCH'
    | 'LOCK_MISSING'
    | 'LOCK_TOKEN_MISMATCH'
    | 'ADMIN_HOLD'
    | 'NODE_MISMATCH'
    | undefined
  readonly fencingEpoch?: number | undefined
  readonly leaseExpiresAt?: number | undefined
}

export interface ReclaimLocksFilter {
  /** When provided, matches locks owned by `nodeId`. Combined with `expiredBeforeMs` via strict **AND** (Audit C4). */
  readonly nodeId?: string | undefined
  /** Matches locks where `lease_expires_at IS NOT NULL AND lease_expires_at <= expiredBeforeMs`. */
  readonly expiredBeforeMs?: number | undefined
  /**
   * Explicit bypass of `lease_expires_at` check when `nodeId` is specified.
   * MUST ONLY be set `true` when the node has been verified dead/rebooted via a NEW `nodeBootId`
   * (proving the prior node process and all its rooms are dead). NEVER set on heartbeat timeout!
   */
  readonly ignoreLeaseExpiry?: boolean | undefined
  readonly nowMs: number
}

export interface ReclaimedLockEntry {
  readonly charName: string
  readonly accountName: string
  readonly lockToken: string
  readonly nodeId?: string | undefined
  readonly gameId?: number | undefined
  readonly previousEpoch: number
  readonly newEpoch: number
  /** True when the reclaimed lock had `pendingAdminHold === true` and transitioned in-place to `admin_maintenance` (Audit C4). */
  readonly handedOffToAdmin: boolean
  readonly adminHoldToken?: string | undefined
}

export interface StaleLockRecoveryEntry {
  readonly charName: string
  readonly oldBootId: string
  readonly state: RealmCharLockState
  readonly gameId?: number | undefined
  readonly acquiredAt: number
  readonly d2sValid: boolean
  readonly restoredBackupId?: string | undefined
  readonly warning: string
}

// ─── Session & Join Token Records ────────────────────────────────────────────

export interface RealmSessionRecord {
  readonly token: string
  readonly accountName: string
  readonly createdAt: number
  readonly expiresAt: number
  readonly lastSeenAt: number
  readonly selectedCharName?: string | undefined
}

export interface RealmGameJoinToken {
  readonly gameId: number
  readonly gameName: string
  readonly gameToken: number
  readonly gameSessionId: string
  readonly gameSessionIdBytes: Uint8Array
  readonly charName: string
  readonly accountName: string
  readonly playerData: number
  readonly createdAt: number
  readonly expiresAt: number
}

// ─── Ladder Records ──────────────────────────────────────────────────────────

export type RealmLadderMode = 'sc_exp' | 'hc_exp' | 'sc_classic' | 'hc_classic'

export const REALM_LADDER_MODES: readonly RealmLadderMode[] = [
  'sc_exp',
  'hc_exp',
  'sc_classic',
  'hc_classic',
] as const

export interface RealmLadderStoredEntry {
  readonly mode: RealmLadderMode
  readonly name: string
  readonly charClass: CharClassId
  readonly level: number
  readonly experience: number
  readonly hardcore: boolean
  readonly dead: boolean
  readonly expansion: boolean
  readonly ladder: boolean
  readonly progression?: number | undefined
  readonly updatedAt: number
}

export interface RealmLadderEntry {
  readonly rank: number
  readonly name: string
  readonly charClass: CharClassId
  readonly level: number
  readonly experience: number
  readonly hardcore: boolean
  readonly dead: boolean
  readonly expansion: boolean
  readonly ladder: boolean
  readonly title?: string | undefined
  readonly updatedAt: number
}

export interface RealmLadderQuery {
  readonly mode: RealmLadderMode
  readonly charClass?: CharClassId | undefined
  readonly offset?: number | undefined
  readonly limit?: number | undefined
}

export interface RealmLadderQueryResult {
  readonly entries: readonly RealmLadderEntry[]
  readonly total: number
}

// ─── Storage Interfaces ──────────────────────────────────────────────────────

export interface AccountStore {
  getByUsername(username: string): Promise<RealmAccountRecord | null>
  create(record: RealmAccountRecord): Promise<RealmAccountRecord>
  update(record: RealmAccountRecord): Promise<RealmAccountRecord>
  list(offset?: number, limit?: number): Promise<readonly RealmAccountRecord[]>
  search(query: string, limit?: number): Promise<readonly RealmAccountRecord[]>
  /** Optional per-account serialization hook for atomic read-modify-write sequences. */
  withAccountLock?<T>(username: string, fn: () => Promise<T>): Promise<T>
}

export interface CharacterStore {
  listByAccount(accountName: string): Promise<readonly RealmCharacterMeta[]>
  listAll(): Promise<readonly RealmCharacterMeta[]>
  get(charName: string): Promise<RealmCharacterRecord | null>
  getMeta(charName: string): Promise<RealmCharacterMeta | null>
  create(
    meta: RealmCharacterMeta,
    d2sBytes: Uint8Array,
    options?: CreateCharacterStoreOptions,
  ): Promise<RealmCharacterRecord>
  saveD2s(
    charName: string,
    d2sBytes: Uint8Array,
    summary: RealmCharacterSummaryJson,
    reason: RealmSaveReason,
    updatedAt: number,
    options?: SaveCharacterD2sOptions,
  ): Promise<SaveCharacterD2sResult>
  updateMeta(meta: RealmCharacterMeta): Promise<RealmCharacterMeta>
  /** Atomically updates `selectedAt` after verifying character existence & account ownership. */
  touchSelectedAt?(
    charName: string,
    accountName: string,
    selectedAt: number,
  ): Promise<RealmCharacterMeta>
  delete(charName: string): Promise<boolean>
  listBackups(charName: string): Promise<readonly RealmBackupInfo[]>
  readBackup(charName: string, versionId: string): Promise<Uint8Array>
  restoreBackup(
    charName: string,
    versionId: string,
    restoredAt: number,
  ): Promise<SaveCharacterD2sResult>
}

export interface CharacterLockStore {
  getCharLock(charName: string): Promise<CharacterLockInfo | null>
  acquireCharLock(charName: string, input: AcquireCharLockInput): Promise<CharacterLockInfo>
  transitionCharLock(
    charName: string,
    expectedToken: string,
    nextState: TransitionCharLockInput,
  ): Promise<CharacterLockInfo>
  setPendingAdminHold(
    charName: string,
    pending: boolean,
    adminHoldToken?: string,
  ): Promise<CharacterLockInfo>
  releaseCharLock(charName: string, ownerToken: string): Promise<boolean>
  listLocks(): Promise<readonly CharacterLockInfo[]>
  recoverStaleLocks(currentProcessBootId: string): Promise<readonly StaleLockRecoveryEntry[]>
  renewCharLock?(
    charName: string,
    ownerToken: string,
    newLeaseExpiresAt: number,
    expectedFencingEpoch?: number,
    nodeId?: string,
  ): Promise<CharacterLockInfo>
  renewCharLocksBatch?(
    items: readonly RenewCharLockBatchItem[],
  ): Promise<readonly RenewCharLockBatchResult[]>
  forceReclaimExpiredOrNodeLocks?(
    filter: ReclaimLocksFilter,
  ): Promise<readonly ReclaimedLockEntry[]>
}

export interface SessionStore {
  get(token: string): Promise<RealmSessionRecord | null>
  set(record: RealmSessionRecord): Promise<void>
  delete(token: string): Promise<boolean>
  deleteAllForAccount(accountName: string): Promise<number>
  listByAccount(accountName: string): Promise<readonly RealmSessionRecord[]>
  pruneExpired(nowMs: number): Promise<number>
}

export interface LadderStore {
  upsertEntry(entry: RealmLadderStoredEntry): Promise<void>
  removeEntry(charName: string, mode?: RealmLadderMode): Promise<number>
  query(filter: RealmLadderQuery): Promise<RealmLadderQueryResult>
  replaceAll(entries: readonly RealmLadderStoredEntry[]): Promise<void>
  getAll(): Promise<readonly RealmLadderStoredEntry[]>
}

export interface RealmSocialRecord {
  /** Canonical display username of the owner account. */
  readonly accountName: string
  /** Ordered list of friend display account names (1-based Battle.net slot order). */
  readonly friends: readonly string[]
  /** Ordered list of squelched/ignored display account names. */
  readonly squelched: readonly string[]
  /** Last modification epoch ms. */
  readonly updatedAt: number
}

export interface SocialStore {
  get(accountName: string): Promise<RealmSocialRecord | null>
  /** Persists the social record for `record.accountName` atomically. */
  save(record: RealmSocialRecord): Promise<RealmSocialRecord>
  /** Lists all persisted social records (for recovery / SQLite migration). */
  listAll(): Promise<readonly RealmSocialRecord[]>
  /** Optional per-account serialization hook for atomic read-modify-write sequences. */
  withSocialLock?<T>(accountName: string, fn: () => Promise<T>): Promise<T>
}

export interface RealmMotdRecord {
  /** Sanitized multi-line MOTD text (`''` means explicitly cleared / disabled). */
  readonly text: string
  readonly updatedAt: number
  readonly updatedBy?: string | undefined
}

export interface MotdStore {
  get(): Promise<RealmMotdRecord | null>
  set(record: RealmMotdRecord): Promise<RealmMotdRecord>
}

export interface RealmStorageStats {
  getStorageErrorCount(): number
}

export interface RealmStorage {
  readonly accounts: AccountStore
  readonly characters: CharacterStore
  readonly locks: CharacterLockStore
  readonly ladder: LadderStore
  readonly sessions?: SessionStore | undefined
  readonly social?: SocialStore | undefined
  readonly motd?: MotdStore | undefined
  readonly stats: RealmStorageStats
  close?(): void
}

// ─── Pure Deterministic Helpers ──────────────────────────────────────────────

const WINDOWS_EPOCH_DIFF_SEC = 11644473600n
const FILETIME_TICKS_PER_SEC = 10_000_000n

/**
 * Converts a 32-bit unsigned Unix epoch timestamp (`time_t`, seconds since 1970-01-01)
 * to a Windows 64-bit `FILETIME` (100-ns intervals since 1601-01-01) split into `{ lo, hi }`.
 */
export function unixSecondsToWindowsFileTime(unixSec: number): RealmFileTime113c {
  const sec = Number.isFinite(unixSec) && unixSec > 0 ? Math.trunc(unixSec) >>> 0 : 0
  const ft = (BigInt(sec) + WINDOWS_EPOCH_DIFF_SEC) * FILETIME_TICKS_PER_SEC
  return {
    lo: Number(ft & 0xffffffffn),
    hi: Number((ft >> 32n) & 0xffffffffn),
  }
}

/** Converts epoch milliseconds to a Windows `FILETIME`. */
export function epochMsToWindowsFileTime(epochMs: number): RealmFileTime113c {
  return unixSecondsToWindowsFileTime(Math.floor(epochMs / 1000))
}

/** Canonical case-insensitive lookup key for accounts, characters, channels, and games. */
export function canonicalRealmKey(name: string): string {
  return name.trim().toLowerCase()
}

const NEW_ACCOUNT_NAME_RE = /^[A-Za-z0-9_.-]{2,15}$/

/** Validates a newly registered realm account name (`2..15` chars from `[A-Za-z0-9_.-]`). */
export function isValidNewAccountName(name: string): boolean {
  if (!NEW_ACCOUNT_NAME_RE.test(name)) return false
  if (name === '.' || name === '..' || name.includes('..')) return false
  return true
}

/**
 * Validates a legacy PvPGN / Battle.net account name (`1..15` printable ASCII bytes, allowing
 * punctuation like `[clan]bob`, `{tag}`, `^name` while rejecting control bytes, NUL, spaces,
 * `/`, `\`, `:`, and `..` traversal).
 */
export function isValidLegacyAccountName(name: string): boolean {
  if (name.length < 1 || name.length > 15) return false
  if (name === '.' || name === '..' || name.includes('..')) return false
  for (let i = 0; i < name.length; i++) {
    const code = name.charCodeAt(i)
    if (code <= 0x20 || code >= 0x7f) return false
    if (code === 0x2f || code === 0x5c || code === 0x3a) return false // '/', '\', ':'
  }
  return true
}

const WINDOWS_RESERVED_STEM_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/

/**
 * Deterministically and bijectively encodes a lowercase storage key for safe filesystem filenames.
 * Characters in `[a-z0-9._-]` pass through verbatim except:
 * - leading/trailing `.` are encoded as `%2e` (prevents hidden dotfiles / Windows trailing-dot strip);
 * - the first byte of Windows reserved device stems (`con`, `prn`, `aux`, `nul`, `com1`–`com9`,
 *   `lpt1`–`lpt9`, including `<reserved>.*`) is percent-encoded (e.g. `con` -> `%63on`).
 * All other printable ASCII bytes (including `%`, `[`, `]`, `{`, `}`, `^`, `*`) are encoded as
 * lowercase `%xx` hex (e.g. `[clan]bob` -> `%5bclan%5dbob`). Rejects empty strings, control chars,
 * NUL, `/`, `\`, `:`, and `..` traversal.
 */
export function encodeSafeStorageKey(rawKey: string): string {
  const lower = rawKey.toLowerCase()
  if (lower.length === 0 || lower.length > 64) {
    throw new RealmDomainError('BAD_REQUEST', 'Invalid storage key length', 400)
  }
  if (lower === '.' || lower === '..' || lower.includes('..')) {
    throw new RealmDomainError('BAD_REQUEST', 'Path traversal rejected in storage key', 400)
  }
  const firstDot = lower.indexOf('.')
  const stem = firstDot >= 0 ? lower.slice(0, firstDot) : lower
  const isReservedWinStem = WINDOWS_RESERVED_STEM_RE.test(stem)
  let out = ''
  for (let i = 0; i < lower.length; i++) {
    const ch = lower.charCodeAt(i)
    if (ch < 0x20 || ch >= 0x7f || ch === 0x2f || ch === 0x5c || ch === 0x3a) {
      throw new RealmDomainError('BAD_REQUEST', 'Forbidden character in storage key', 400)
    }
    const isEdgeDot = ch === 0x2e && (i === 0 || i === lower.length - 1)
    const isReservedLead = i === 0 && isReservedWinStem
    const isSafePlain =
      !isEdgeDot &&
      !isReservedLead &&
      ((ch >= 0x61 && ch <= 0x7a) || // a-z
        (ch >= 0x30 && ch <= 0x39) || // 0-9
        ch === 0x2e || // .
        ch === 0x5f || // _
        ch === 0x2d) // -
    if (isSafePlain) {
      out += lower[i]!
    } else {
      out += `%${ch.toString(16).padStart(2, '0')}`
    }
  }
  return out
}

/** Inverse of `encodeSafeStorageKey`. */
export function decodeSafeStorageKey(encoded: string): string {
  let out = ''
  for (let i = 0; i < encoded.length; i++) {
    if (encoded[i] === '%') {
      const hex = encoded.slice(i + 1, i + 3)
      if (!/^[0-9a-fA-F]{2}$/.test(hex)) {
        throw new RealmDomainError('BAD_REQUEST', 'Invalid percent escape in storage key', 400)
      }
      out += String.fromCharCode(parseInt(hex, 16))
      i += 2
    } else {
      out += encoded[i]!
    }
  }
  return out
}

/** Constant-time ASCII string comparison for pure domain checks (no Node builtin required). */
export function constantTimeStringEquals(a: string, b: string): boolean {
  const maxLen = Math.max(a.length, b.length)
  let diff = a.length ^ b.length
  for (let i = 0; i < maxLen; i++) {
    const ca = i < a.length ? a.charCodeAt(i) : 0
    const cb = i < b.length ? b.charCodeAt(i) : 0
    diff |= ca ^ cb
  }
  return diff === 0
}

const BASE64_STD = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const BASE64_URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
const BASE64_DEC = new Int16Array(128).fill(-1)
for (let i = 0; i < BASE64_STD.length; i++) {
  BASE64_DEC[BASE64_STD.charCodeAt(i)] = i
}
BASE64_DEC[0x2d] = 62 // '-'
BASE64_DEC[0x5f] = 63 // '_'

export function encodeBytesBase64(bytes: Uint8Array): string {
  const len = bytes.byteLength
  if (len === 0) return ''
  let out = ''
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i]!
    const has1 = i + 1 < len
    const has2 = i + 2 < len
    const b1 = has1 ? bytes[i + 1]! : 0
    const b2 = has2 ? bytes[i + 2]! : 0
    const triple = (b0 << 16) | (b1 << 8) | b2
    out += BASE64_STD[(triple >>> 18) & 0x3f]!
    out += BASE64_STD[(triple >>> 12) & 0x3f]!
    out += has1 ? BASE64_STD[(triple >>> 6) & 0x3f]! : '='
    out += has2 ? BASE64_STD[triple & 0x3f]! : '='
  }
  return out
}

export function encodeBytesBase64Url(bytes: Uint8Array): string {
  const len = bytes.byteLength
  if (len === 0) return ''
  let out = ''
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i]!
    const has1 = i + 1 < len
    const has2 = i + 2 < len
    const b1 = has1 ? bytes[i + 1]! : 0
    const b2 = has2 ? bytes[i + 2]! : 0
    const triple = (b0 << 16) | (b1 << 8) | b2
    out += BASE64_URL[(triple >>> 18) & 0x3f]!
    out += BASE64_URL[(triple >>> 12) & 0x3f]!
    if (has1) out += BASE64_URL[(triple >>> 6) & 0x3f]!
    if (has2) out += BASE64_URL[triple & 0x3f]!
  }
  return out
}

export function decodeBytesBase64(input: string): Uint8Array {
  if (input.length === 0) return new Uint8Array(0)
  const trimmed = input.replace(/=+$/, '')
  const rem = trimmed.length % 4
  if (rem === 1) {
    throw new RangeError('Invalid base64 string length')
  }
  const outLen = Math.floor((trimmed.length * 3) / 4)
  const out = new Uint8Array(outLen)
  let outIdx = 0
  for (let i = 0; i < trimmed.length; i += 4) {
    const c0 = trimmed.charCodeAt(i)
    const c1 = trimmed.charCodeAt(i + 1)
    const has2 = i + 2 < trimmed.length
    const has3 = i + 3 < trimmed.length
    const c2 = has2 ? trimmed.charCodeAt(i + 2) : 0
    const c3 = has3 ? trimmed.charCodeAt(i + 3) : 0
    const v0 = c0 < 128 ? BASE64_DEC[c0]! : -1
    const v1 = c1 < 128 ? BASE64_DEC[c1]! : -1
    const v2 = has2 ? (c2 < 128 ? BASE64_DEC[c2]! : -1) : 0
    const v3 = has3 ? (c3 < 128 ? BASE64_DEC[c3]! : -1) : 0
    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) {
      throw new RangeError(`Invalid base64 character at offset ${i}`)
    }
    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3
    if (outIdx < outLen) out[outIdx++] = (triple >>> 16) & 0xff
    if (outIdx < outLen) out[outIdx++] = (triple >>> 8) & 0xff
    if (outIdx < outLen) out[outIdx++] = triple & 0xff
  }
  return out
}

/** Stamps RFC 4122 v4 bits onto a copy of 16 random bytes and formats canonical lowercase UUID. */
export function buildUuidV4FromBytes(random16: Uint8Array): {
  readonly bytes: Uint8Array
  readonly uuid: string
} {
  if (random16.byteLength < 16) {
    throw new RangeError(`UUIDv4 requires 16 random bytes, got ${random16.byteLength}`)
  }
  const bytes = new Uint8Array(16)
  bytes.set(random16.subarray(0, 16))
  bytes[6] = (bytes[6]! & 0x0f) | 0x40
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  let hex = ''
  for (let i = 0; i < 16; i++) {
    hex += bytes[i]!.toString(16).padStart(2, '0')
  }
  const uuid =
    `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
  return { bytes, uuid }
}

/** Converts a binary `CharSummary` to JSON-safe `RealmCharacterSummaryJson`. */
export function charSummaryToJson(summary: CharSummary): RealmCharacterSummaryJson {
  return {
    name: summary.name,
    charClass: summary.charClass,
    level: summary.level,
    hardcore: Boolean(summary.hardcore),
    dead: Boolean(summary.dead),
    expansion: Boolean(summary.expansion),
    ladder: Boolean(summary.ladder),
    act: summary.act,
    difficulty: summary.difficulty,
    ...(summary.progression !== undefined ? { progression: summary.progression } : {}),
    expiresAt: summary.expiresAt,
    equipmentGraphics: encodeBytesBase64(summary.equipmentGraphics),
    rawStatString: encodeBytesBase64(summary.rawStatString),
  }
}

/** Hydrates a `RealmCharacterSummaryJson` back to `CharSummary` with binary byte slices. */
export function jsonToCharSummary(json: RealmCharacterSummaryJson): CharSummary {
  const difficulty: 0 | 1 | 2 = json.difficulty === 1 || json.difficulty === 2 ? json.difficulty : 0
  return {
    name: json.name,
    charClass: json.charClass,
    classId: json.charClass,
    level: json.level,
    hardcore: Boolean(json.hardcore),
    dead: Boolean(json.dead),
    expansion: Boolean(json.expansion),
    ladder: Boolean(json.ladder),
    act: json.act,
    difficulty,
    ...(json.progression !== undefined ? { progression: json.progression } : {}),
    expiresAt: json.expiresAt,
    equipmentGraphics: decodeBytesBase64(json.equipmentGraphics),
    rawStatString: decodeBytesBase64(json.rawStatString),
  }
}

/**
 * Deterministic ladder sort order per SPEC.md §5.5:
 * `level DESC`, then `experience DESC`, then `updatedAt ASC` (first-to-level-99 tiebreaker),
 * then lowercase `name ASC`.
 */
export function compareLadderStoredEntries(
  a: RealmLadderStoredEntry,
  b: RealmLadderStoredEntry,
): number {
  const lvlDiff = b.level - a.level
  if (lvlDiff !== 0) return lvlDiff
  const expDiff = (b.experience >>> 0) - (a.experience >>> 0)
  if (expDiff !== 0) return expDiff
  const tsDiff = a.updatedAt - b.updatedAt
  if (tsDiff !== 0) return tsDiff
  const aName = a.name.toLowerCase()
  const bName = b.name.toLowerCase()
  if (aName < bName) return -1
  if (aName > bName) return 1
  return 0
}

/** Maps `.d2s` status word (`0x04` HC, `0x20` Exp) to one of the 4 canonical 1.13c ladder modes. */
export function resolveLadderModeFromStatus(statusFlags: number): RealmLadderMode {
  const isExpansion = (statusFlags & 0x20) !== 0
  const isHardcore = (statusFlags & 0x04) !== 0
  if (isExpansion) {
    return isHardcore ? 'hc_exp' : 'sc_exp'
  }
  return isHardcore ? 'hc_classic' : 'sc_classic'
}
