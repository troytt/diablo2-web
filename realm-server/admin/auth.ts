/**
 * Multi-admin credential hashing, hardened external accounts-file loading, and
 * constant-time Bearer authentication (`realm-server/admin/auth.ts`, Issue #2209).
 *
 * Security invariants:
 * - Zero plaintext multi-admin credentials: only salted `scrypt-v1` (default) and
 *   `sha256-salted-v1` (HMAC-SHA256) secret hashes are accepted; account entries
 *   containing plaintext keys (`token`, `secret`, `password`, `passwd`, `pass`, `bearer`)
 *   are rejected fail-closed.
 * - Hardened `accountsFile` loading: parent-directory `lstat` symlink rejection,
 *   `openSync(..., O_RDONLY | O_NOFOLLOW | O_NONBLOCK)` (blocks symlinks & FIFO hangs),
 *   `fstatSync().isFile()` check, bounded `readSync` loop capped at `256 KiB + 1` bytes
 *   (closes TOCTOU growth windows), and `(mode & 0o027) !== 0` permission warning signal.
 * - Constant-time authentication (`crypto.timingSafeEqual`), `MAX_ADMIN_CREDENTIAL_LENGTH = 512`,
 *   empty-secret guard BEFORE account lookup, fast `legacyTokenSha256` check BEFORE dummy
 *   `scrypt` (so legacy tokens containing `:` work cleanly in hybrid mode), dummy-hash
 *   anti-enumeration on unknown/disabled accounts, ephemeral per-instance HMAC cache with
 *   `clearCache()`, and bounded `scrypt` concurrency queue (`MAX_CONCURRENT_SCRYPT = 4`,
 *   `MAX_QUEUED_SCRYPT = 64`) with dequeue-time `beforeScrypt` rate-limiter re-check.
 *
 * Strictly erasable TypeScript (Boundary Rule 13).
 */

import { createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
} from 'node:fs'
import { dirname, resolve } from 'node:path'
import type { RealmScryptParams } from '../../src/server-host/index.ts'
import {
  ADMIN_PERMISSIONS,
  isAdminRole,
  resolveEffectivePermissions,
  type AdminPermission,
  type AdminRole,
} from './rbac.ts'

export const DEFAULT_ADMIN_SCRYPT_PARAMS: RealmScryptParams = {
  N: 16384,
  r: 8,
  p: 1,
}

export const ADMIN_SCRYPT_SALT_BYTES = 16
export const ADMIN_SCRYPT_KEY_BYTES = 32
export const MIN_ADMIN_SECRET_SALT_BYTES = 16
export const MAX_ADMIN_SECRET_SALT_BYTES = 64
export const MIN_ADMIN_SECRET_LENGTH = 12
export const MAX_ADMIN_SECRET_LENGTH = 256
export const MAX_ADMIN_SCRYPT_MEM_BYTES = 128 * 1024 * 1024
export const MAX_ADMIN_SCRYPT_WORK = 1_048_576

export const LEGACY_ADMIN_PRINCIPAL_ID = 'legacy-admin'
export const RESERVED_ADMIN_IDS: ReadonlySet<string> = new Set<string>([
  'system',
  'unauthenticated',
  'legacy-admin',
])
export const MAX_ADMIN_ACCOUNTS = 256
export const MAX_ADMIN_ACCOUNTS_FILE_BYTES = 256 * 1024
export const MAX_ADMIN_CREDENTIAL_LENGTH = 512
export const MAX_ADMIN_DISPLAY_NAME_LENGTH = 64
export const ADMIN_ID_RE = /^[A-Za-z0-9._@-]{1,64}$/

export const MAX_CONCURRENT_SCRYPT = 4
export const MAX_QUEUED_SCRYPT = 64
export const DEFAULT_AUTH_CACHE_TTL_MS = 60_000
export const MAX_AUTH_CACHE_ENTRIES = 1024

const HEX_EVEN_RE = /^[0-9a-fA-F]+$/
// eslint-disable-next-line no-control-regex
const CTRL_CHAR_RE = /[\x00-\x1f\x7f]/
const MAX_PLAINTEXT_SCAN_DEPTH = 16
const MAX_PLAINTEXT_SCAN_NODES = 4096
const FORBIDDEN_PLAINTEXT_SECRET_KEYS: ReadonlySet<string> = new Set<string>([
  'token',
  'admintoken',
  'accesstoken',
  'bearertoken',
  'secret',
  'adminsecret',
  'rawsecret',
  'plaintextsecret',
  'plainsecret',
  'plaintext',
  'password',
  'adminpassword',
  'rawpassword',
  'plaintextpassword',
  'passwd',
  'pass',
  'bearer',
  'apikey',
  'credential',
  'credentials',
])

const NOFOLLOW_FLAG = typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0
const NONBLOCK_FLAG = typeof fsConstants.O_NONBLOCK === 'number' ? fsConstants.O_NONBLOCK : 0
const HARDENED_READ_FLAGS = fsConstants.O_RDONLY | NOFOLLOW_FLAG | NONBLOCK_FLAG

const SUPERADMIN_PERM_LIST: readonly AdminPermission[] = [...ADMIN_PERMISSIONS]
const SUPERADMIN_PERM_SET: ReadonlySet<AdminPermission> = new Set<AdminPermission>(ADMIN_PERMISSIONS)

export interface AdminScryptSecretHash {
  readonly scheme: 'scrypt-v1'
  readonly saltHex: string
  readonly hashHex: string
  readonly params: RealmScryptParams
}

export interface AdminSha256SaltedSecretHash {
  readonly scheme: 'sha256-salted-v1'
  readonly saltHex: string
  readonly hashHex: string
}

export type AdminSecretHash = AdminScryptSecretHash | AdminSha256SaltedSecretHash
export type AdminSecretScheme = AdminSecretHash['scheme']

export interface AdminAccountConfigInput {
  readonly id: string
  readonly role: AdminRole
  readonly secretHash: AdminSecretHash
  readonly displayName?: string | undefined
  readonly enabled?: boolean | undefined
  readonly allowPermissions?: readonly AdminPermission[] | undefined
  readonly denyPermissions?: readonly AdminPermission[] | undefined
}

export interface ResolvedAdminAccount {
  readonly id: string
  readonly canonicalId: string
  readonly role: AdminRole
  readonly secretHash: AdminSecretHash
  readonly displayName?: string | undefined
  readonly enabled: boolean
  readonly permissions: ReadonlySet<AdminPermission>
  readonly permissionsList: readonly AdminPermission[]
}

export interface AuthenticatedAdminPrincipal {
  readonly id: string
  readonly role: AdminRole
  readonly permissions: ReadonlySet<AdminPermission>
  readonly permissionsList: readonly AdminPermission[]
  readonly legacySingleToken: boolean
  readonly displayName?: string | undefined
}

export interface LoadAdminAccountsFileResult {
  readonly accounts: readonly AdminAccountConfigInput[]
  readonly insecurePermissions: boolean
}

export interface HashAdminSecretScryptOptions {
  readonly params?: RealmScryptParams | undefined
  readonly keyLength?: 32 | 64 | undefined
  readonly saltLength?: number | undefined
}

export interface HashAdminSecretSha256Options {
  readonly saltLength?: number | undefined
}

export interface HashAdminSecretOptions {
  readonly scheme?: AdminSecretScheme | undefined
  readonly params?: RealmScryptParams | undefined
  readonly keyLength?: 32 | 64 | undefined
  readonly saltLength?: number | undefined
}

export interface AdminAuthRateLimitState {
  readonly blocked: boolean
  readonly retryAfterSec: number
}

export type AdminAuthRateLimitCheck = () => AdminAuthRateLimitState

export interface AdminAuthenticateOptions {
  readonly beforeScrypt?: AdminAuthRateLimitCheck | undefined
}

export interface AdminAuthenticatorOptions {
  readonly accounts?: readonly ResolvedAdminAccount[] | undefined
  readonly legacyTokenSha256?: Buffer | null | undefined
  readonly cacheTtlMs?: number | undefined
  readonly maxCacheEntries?: number | undefined
  readonly maxConcurrentScrypt?: number | undefined
  readonly maxQueuedScrypt?: number | undefined
}

/** Thrown when the bounded `scrypt` verification queue is full or rate-limited at dequeue time. */
export class AdminAuthBusyError extends Error {
  readonly code = 'RATE_LIMITED'
  readonly retryAfterSec: number

  constructor(retryAfterSec = 1, message = 'Too many concurrent authentication attempts') {
    super(message)
    this.name = 'AdminAuthBusyError'
    this.retryAfterSec =
      typeof retryAfterSec === 'number' && Number.isFinite(retryAfterSec)
        ? Math.max(1, Math.trunc(retryAfterSec))
        : 1
  }
}

interface ScryptQueueWaiter {
  readonly resolve: () => void
  readonly reject: (err: unknown) => void
}

interface EphemeralCacheEntry {
  readonly digest: Buffer
  readonly expiresAtMs: number
}

function getErrCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { readonly code?: unknown }).code
    return typeof code === 'string' ? code : undefined
  }
  return undefined
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isForbiddenPlaintextCredentialKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[_-]/g, '')
  return FORBIDDEN_PLAINTEXT_SECRET_KEYS.has(normalized)
}

/**
 * Bounded, cycle-safe recursive scanner rejecting plaintext credential keys at any depth
 * inside admin account configs, `secretHash` objects, or `accountsFile` wrappers.
 */
function assertNoPlaintextCredentialKeys(root: unknown, rootLabel: string): void {
  const ancestors = new WeakSet<object>()
  const scanned = new WeakSet<object>()
  let visitedNodes = 0

  const visit = (value: unknown, path: string, depth: number): void => {
    if (typeof value !== 'object' || value === null) return
    const obj = value as object
    if (ancestors.has(obj)) {
      throw new RangeError(`${path} contains a circular reference (rejected fail-closed)`)
    }
    if (scanned.has(obj)) return
    if (depth > MAX_PLAINTEXT_SCAN_DEPTH) {
      throw new RangeError(
        `${path} exceeds maximum allowed nesting depth (${MAX_PLAINTEXT_SCAN_DEPTH})`,
      )
    }
    visitedNodes++
    if (visitedNodes > MAX_PLAINTEXT_SCAN_NODES) {
      throw new RangeError(
        `${rootLabel} exceeds maximum allowed object/array nodes (${MAX_PLAINTEXT_SCAN_NODES})`,
      )
    }

    ancestors.add(obj)
    try {
      if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) {
          visit(value[i], `${path}[${i}]`, depth + 1)
        }
        return
      }
      const record = value as Record<string, unknown>
      const ownKeys = Object.keys(record)
      for (let i = 0; i < ownKeys.length; i++) {
        const key = ownKeys[i]!
        if (!Object.hasOwn(record, key)) continue
        if (isForbiddenPlaintextCredentialKey(key)) {
          throw new RangeError(
            `${path} contains forbidden plaintext credential field "${key}"; use hashed "secretHash" instead`,
          )
        }
        visit(record[key], `${path}.${key}`, depth + 1)
      }
    } finally {
      ancestors.delete(obj)
    }
    scanned.add(obj)
  }

  visit(root, rootLabel, 0)
}

function isValidScryptParams(params: unknown): params is RealmScryptParams {
  if (!isPlainObject(params)) return false
  const N = params.N
  const r = params.r
  const p = params.p
  if (typeof N !== 'number' || typeof r !== 'number' || typeof p !== 'number') return false
  if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p)) return false
  if (N < 1024 || N > 1_048_576 || (N & (N - 1)) !== 0) return false
  if (r < 1 || r > 64) return false
  if (p < 1 || p > 16) return false
  if (128 * N * r > MAX_ADMIN_SCRYPT_MEM_BYTES) return false
  if (N * r * p > MAX_ADMIN_SCRYPT_WORK) return false
  return true
}

function decodeHexSafe(hex: unknown): Buffer | null {
  if (
    typeof hex !== 'string' ||
    hex.length === 0 ||
    (hex.length & 1) !== 0 ||
    !HEX_EVEN_RE.test(hex)
  ) {
    return null
  }
  return Buffer.from(hex, 'hex')
}

function assertValidSaltLength(saltLength: number): void {
  if (
    typeof saltLength !== 'number' ||
    !Number.isInteger(saltLength) ||
    saltLength < MIN_ADMIN_SECRET_SALT_BYTES ||
    saltLength > MAX_ADMIN_SECRET_SALT_BYTES
  ) {
    throw new RangeError(
      `Invalid admin secret saltLength ${String(saltLength)} (expected integer in [${MIN_ADMIN_SECRET_SALT_BYTES}, ${MAX_ADMIN_SECRET_SALT_BYTES}])`,
    )
  }
}

function assertValidNewAdminSecret(secret: string): void {
  if (typeof secret !== 'string') {
    throw new TypeError('Admin secret must be a string')
  }
  if (
    secret.length < MIN_ADMIN_SECRET_LENGTH ||
    secret.length > MAX_ADMIN_SECRET_LENGTH ||
    Buffer.byteLength(secret, 'utf8') > MAX_ADMIN_SECRET_LENGTH
  ) {
    throw new RangeError(
      `Admin secret must be between ${MIN_ADMIN_SECRET_LENGTH} and ${MAX_ADMIN_SECRET_LENGTH} characters/bytes`,
    )
  }
  if (/\s/.test(secret) || CTRL_CHAR_RE.test(secret)) {
    throw new RangeError('Admin secret must not contain whitespace or control characters')
  }
}

function scryptAsync(
  secret: string,
  salt: Buffer,
  keyLen: number,
  params: RealmScryptParams,
): Promise<Buffer> {
  const required = 128 * (params.N + params.p + 2) * params.r
  const maxmem = Math.min(
    MAX_ADMIN_SCRYPT_MEM_BYTES + 4 * 1024 * 1024,
    Math.max(32 * 1024 * 1024, required),
  )
  return new Promise((resolvePromise, rejectPromise) => {
    scrypt(
      secret,
      salt,
      keyLen,
      { N: params.N, r: params.r, p: params.p, maxmem },
      (err, derivedKey) => {
        if (err !== null) {
          rejectPromise(err)
          return
        }
        resolvePromise(Buffer.from(derivedKey))
      },
    )
  })
}

/** Computes the raw 32-byte SHA-256 digest of a legacy single Bearer token. */
export function hashAdminTokenSha256(token: string): Buffer {
  return createHash('sha256').update(token, 'utf8').digest()
}

/** Hashes a new admin secret using salted `scrypt-v1` (`DEFAULT_ADMIN_SCRYPT_PARAMS`). */
export async function hashAdminSecretScrypt(
  secret: string,
  opts: HashAdminSecretScryptOptions = {},
): Promise<AdminScryptSecretHash> {
  assertValidNewAdminSecret(secret)
  const params = opts.params ?? DEFAULT_ADMIN_SCRYPT_PARAMS
  if (!isValidScryptParams(params)) {
    throw new RangeError(
      'Invalid admin scrypt params (must satisfy N power-of-2 in [1024, 1048576], 128*N*r <= 128 MiB, N*r*p <= 1048576)',
    )
  }
  const keyLength = opts.keyLength ?? ADMIN_SCRYPT_KEY_BYTES
  if (keyLength !== 32 && keyLength !== 64) {
    throw new RangeError(`Invalid admin scrypt keyLength ${String(keyLength)} (expected 32 or 64)`)
  }
  const saltLength = opts.saltLength ?? ADMIN_SCRYPT_SALT_BYTES
  assertValidSaltLength(saltLength)

  const salt = randomBytes(saltLength)
  const derived = await scryptAsync(secret, salt, keyLength, params)
  return {
    scheme: 'scrypt-v1',
    saltHex: salt.toString('hex'),
    hashHex: derived.toString('hex'),
    params: { N: params.N, r: params.r, p: params.p },
  }
}

/** Hashes a new admin secret using salted HMAC-SHA256 (`sha256-salted-v1`). */
export function hashAdminSecretSaltedSha256(
  secret: string,
  opts: HashAdminSecretSha256Options = {},
): AdminSha256SaltedSecretHash {
  assertValidNewAdminSecret(secret)
  const saltLength = opts.saltLength ?? ADMIN_SCRYPT_SALT_BYTES
  assertValidSaltLength(saltLength)

  const salt = randomBytes(saltLength)
  const digest = createHmac('sha256', salt).update(secret, 'utf8').digest()
  return {
    scheme: 'sha256-salted-v1',
    saltHex: salt.toString('hex'),
    hashHex: digest.toString('hex'),
  }
}

/** Hashes a new admin secret using `scrypt-v1` (default) or `sha256-salted-v1`. */
export async function hashAdminSecret(
  secret: string,
  opts: HashAdminSecretOptions = {},
): Promise<AdminSecretHash> {
  const scheme = opts.scheme ?? 'scrypt-v1'
  if (scheme === 'scrypt-v1') {
    return hashAdminSecretScrypt(secret, {
      ...(opts.params !== undefined ? { params: opts.params } : {}),
      ...(opts.keyLength !== undefined ? { keyLength: opts.keyLength } : {}),
      ...(opts.saltLength !== undefined ? { saltLength: opts.saltLength } : {}),
    })
  }
  if (scheme === 'sha256-salted-v1') {
    return hashAdminSecretSaltedSha256(secret, {
      ...(opts.saltLength !== undefined ? { saltLength: opts.saltLength } : {}),
    })
  }
  throw new RangeError(
    `Unsupported admin secret hash scheme "${String(scheme)}" (expected "scrypt-v1" or "sha256-salted-v1")`,
  )
}

/** Validates an `AdminSecretHash` object fail-closed (`RangeError` on any invalid field). */
export function validateAdminSecretHash(raw: unknown, label = 'secretHash'): AdminSecretHash {
  if (!isPlainObject(raw)) {
    throw new RangeError(`Invalid ${label}: expected a secretHash object`)
  }
  assertNoPlaintextCredentialKeys(raw, label)
  const scheme = raw.scheme
  if (scheme === 'scrypt-v1') {
    if (!isValidScryptParams(raw.params)) {
      throw new RangeError(
        `Invalid ${label}.params: must satisfy N power-of-2 in [1024, 1048576], 128*N*r <= 128 MiB, N*r*p <= 1048576`,
      )
    }
    const salt = decodeHexSafe(raw.saltHex)
    const hash = decodeHexSafe(raw.hashHex)
    if (
      salt === null ||
      salt.byteLength < MIN_ADMIN_SECRET_SALT_BYTES ||
      salt.byteLength > MAX_ADMIN_SECRET_SALT_BYTES
    ) {
      throw new RangeError(
        `Invalid ${label}.saltHex: expected ${MIN_ADMIN_SECRET_SALT_BYTES}..${MAX_ADMIN_SECRET_SALT_BYTES} bytes of hex`,
      )
    }
    if (hash === null || (hash.byteLength !== 32 && hash.byteLength !== 64)) {
      throw new RangeError(`Invalid ${label}.hashHex: expected 32 or 64 bytes of hex`)
    }
    return {
      scheme: 'scrypt-v1',
      saltHex: (raw.saltHex as string).toLowerCase(),
      hashHex: (raw.hashHex as string).toLowerCase(),
      params: { N: raw.params.N, r: raw.params.r, p: raw.params.p },
    }
  }

  if (scheme === 'sha256-salted-v1') {
    const salt = decodeHexSafe(raw.saltHex)
    const hash = decodeHexSafe(raw.hashHex)
    if (
      salt === null ||
      salt.byteLength < MIN_ADMIN_SECRET_SALT_BYTES ||
      salt.byteLength > MAX_ADMIN_SECRET_SALT_BYTES
    ) {
      throw new RangeError(
        `Invalid ${label}.saltHex: expected ${MIN_ADMIN_SECRET_SALT_BYTES}..${MAX_ADMIN_SECRET_SALT_BYTES} bytes of hex`,
      )
    }
    if (hash === null || hash.byteLength !== 32) {
      throw new RangeError(`Invalid ${label}.hashHex: expected 32 bytes (64 hex chars)`)
    }
    return {
      scheme: 'sha256-salted-v1',
      saltHex: (raw.saltHex as string).toLowerCase(),
      hashHex: (raw.hashHex as string).toLowerCase(),
    }
  }

  throw new RangeError(
    `Invalid ${label}.scheme: expected "scrypt-v1" or "sha256-salted-v1", got "${String(scheme)}"`,
  )
}

/** Verifies a candidate admin secret against a stored `AdminSecretHash` in constant time. */
export async function verifyAdminSecret(
  secret: string,
  stored: AdminSecretHash,
): Promise<boolean> {
  if (typeof secret !== 'string' || secret.length === 0 || !isPlainObject(stored)) {
    return false
  }
  if (stored.scheme === 'sha256-salted-v1') {
    const salt = decodeHexSafe(stored.saltHex)
    const expected = decodeHexSafe(stored.hashHex)
    if (
      salt === null ||
      expected === null ||
      salt.byteLength < MIN_ADMIN_SECRET_SALT_BYTES ||
      salt.byteLength > MAX_ADMIN_SECRET_SALT_BYTES ||
      expected.byteLength !== 32
    ) {
      return false
    }
    const actual = createHmac('sha256', salt).update(secret, 'utf8').digest()
    if (actual.byteLength !== expected.byteLength) return false
    return timingSafeEqual(actual, expected)
  }

  if (stored.scheme === 'scrypt-v1') {
    if (!isValidScryptParams(stored.params)) return false
    const salt = decodeHexSafe(stored.saltHex)
    const expected = decodeHexSafe(stored.hashHex)
    if (
      salt === null ||
      expected === null ||
      salt.byteLength < MIN_ADMIN_SECRET_SALT_BYTES ||
      salt.byteLength > MAX_ADMIN_SECRET_SALT_BYTES ||
      (expected.byteLength !== 32 && expected.byteLength !== 64)
    ) {
      return false
    }
    try {
      const derived = await scryptAsync(secret, salt, expected.byteLength, stored.params)
      if (derived.byteLength !== expected.byteLength) return false
      return timingSafeEqual(derived, expected)
    } catch {
      return false
    }
  }

  return false
}

/** Alias for `verifyAdminSecret`. */
export const verifyAdminSecretHash = verifyAdminSecret

/**
 * Fail-closed validator for multi-admin account definitions.
 * Rejects plaintext secret keys, invalid/reserved/duplicate IDs, unknown roles/permissions,
 * invalid `secretHash` objects, and accounts exceeding `MAX_ADMIN_ACCOUNTS`.
 */
export function validateAdminAccounts(rawAccounts: unknown): readonly ResolvedAdminAccount[] {
  if (!Array.isArray(rawAccounts)) {
    throw new RangeError('admin.accounts must be an array')
  }
  if (rawAccounts.length > MAX_ADMIN_ACCOUNTS) {
    throw new RangeError(
      `admin.accounts exceeds maximum supported count of ${MAX_ADMIN_ACCOUNTS}`,
    )
  }

  const seenCanonicalIds = new Set<string>()
  const resolved: ResolvedAdminAccount[] = []

  for (let i = 0; i < rawAccounts.length; i++) {
    const entry = rawAccounts[i]
    const label = `admin.accounts[${i}]`
    if (!isPlainObject(entry)) {
      throw new RangeError(`${label} must be a plain object`)
    }

    // Reject plaintext credential keys fail-closed recursively across the entire account object.
    assertNoPlaintextCredentialKeys(entry, label)

    if (typeof entry.id !== 'string' || !ADMIN_ID_RE.test(entry.id)) {
      throw new RangeError(
        `${label}.id must be a non-empty string matching ${ADMIN_ID_RE.source}`,
      )
    }
    const id = entry.id
    const canonicalId = id.toLowerCase()
    if (RESERVED_ADMIN_IDS.has(canonicalId)) {
      throw new RangeError(`${label}.id "${id}" is reserved and cannot be used as an admin ID`)
    }
    if (seenCanonicalIds.has(canonicalId)) {
      throw new RangeError(`Duplicate admin account ID (case-insensitive): "${id}"`)
    }
    seenCanonicalIds.add(canonicalId)

    if (!isAdminRole(entry.role)) {
      throw new RangeError(
        `${label}.role must be one of "viewer", "moderator", "superadmin"; got "${String(entry.role)}"`,
      )
    }
    const role = entry.role

    const secretHash = validateAdminSecretHash(entry.secretHash, `${label}.secretHash`)

    if (entry.enabled !== undefined && typeof entry.enabled !== 'boolean') {
      throw new TypeError(`${label}.enabled must be a boolean`)
    }
    const enabled = entry.enabled !== false

    let displayName: string | undefined
    if (entry.displayName !== undefined) {
      if (typeof entry.displayName !== 'string') {
        throw new RangeError(`${label}.displayName must be a string`)
      }
      if (CTRL_CHAR_RE.test(entry.displayName)) {
        throw new RangeError(`${label}.displayName must not contain control characters`)
      }
      const trimmed = entry.displayName.trim()
      if (trimmed.length > MAX_ADMIN_DISPLAY_NAME_LENGTH) {
        throw new RangeError(
          `${label}.displayName must be at most ${MAX_ADMIN_DISPLAY_NAME_LENGTH} characters`,
        )
      }
      if (trimmed.length > 0) {
        displayName = trimmed
      }
    }

    const allowRaw = entry.allowPermissions as readonly unknown[] | undefined
    const denyRaw = entry.denyPermissions as readonly unknown[] | undefined
    const effective = resolveEffectivePermissions(role, allowRaw, denyRaw)

    resolved.push({
      id,
      canonicalId,
      role,
      secretHash,
      enabled,
      permissions: effective.permissions,
      permissionsList: effective.permissionsList,
      ...(displayName !== undefined ? { displayName } : {}),
    })
  }

  return resolved
}

/**
 * Loads and validates an external multi-admin accounts JSON file (`{ version?: 1, accounts: [...] }`)
 * using hardened symlink-rejecting, non-blocking, bounded-size synchronous I/O.
 */
export function loadAdminAccountsFileSync(filePath: string): LoadAdminAccountsFileResult {
  if (typeof filePath !== 'string' || filePath.trim().length === 0 || CTRL_CHAR_RE.test(filePath)) {
    throw new RangeError('admin.accountsFile must be a non-empty path without control characters')
  }

  const resolvedPath = resolve(filePath.trim())
  const parentDir = dirname(resolvedPath)
  const parentStat = lstatSync(parentDir)
  if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) {
    throw new RangeError(
      'Admin accounts file parent directory must be a real directory (symlinks rejected)',
    )
  }

  let fd: number
  try {
    fd = openSync(resolvedPath, HARDENED_READ_FLAGS)
  } catch (err) {
    const code = getErrCode(err)
    if (code === 'ELOOP') {
      throw new RangeError('Admin accounts file must be a regular file (symlinks rejected)')
    }
    if (code === 'ENXIO') {
      throw new RangeError('Admin accounts file must be a regular file (special files rejected)')
    }
    throw err
  }

  try {
    const st = fstatSync(fd)
    if (!st.isFile()) {
      throw new RangeError('Admin accounts file must be a regular file')
    }
    if (st.size > MAX_ADMIN_ACCOUNTS_FILE_BYTES) {
      throw new RangeError(
        `Admin accounts file exceeds maximum size of ${MAX_ADMIN_ACCOUNTS_FILE_BYTES} bytes`,
      )
    }

    // Bounded readSync loop capped at MAX_ADMIN_ACCOUNTS_FILE_BYTES + 1 closes TOCTOU growth races.
    const maxBuf = Buffer.allocUnsafe(MAX_ADMIN_ACCOUNTS_FILE_BYTES + 1)
    let totalRead = 0
    while (totalRead <= MAX_ADMIN_ACCOUNTS_FILE_BYTES) {
      const bytesRead = readSync(
        fd,
        maxBuf,
        totalRead,
        MAX_ADMIN_ACCOUNTS_FILE_BYTES + 1 - totalRead,
        null,
      )
      if (bytesRead <= 0) break
      totalRead += bytesRead
    }
    if (totalRead > MAX_ADMIN_ACCOUNTS_FILE_BYTES) {
      throw new RangeError(
        `Admin accounts file exceeds maximum size of ${MAX_ADMIN_ACCOUNTS_FILE_BYTES} bytes`,
      )
    }

    const insecurePermissions = (st.mode & 0o027) !== 0
    const rawText = maxBuf.subarray(0, totalRead).toString('utf8')

    let parsed: unknown
    try {
      parsed = JSON.parse(rawText)
    } catch {
      throw new RangeError('Admin accounts file contains malformed JSON')
    }
    if (!isPlainObject(parsed)) {
      throw new RangeError('Admin accounts file must contain a JSON object')
    }
    // Reject plaintext credential keys anywhere in the file (top-level wrapper or nested).
    assertNoPlaintextCredentialKeys(parsed, 'admin.accountsFile')
    if (parsed.version !== undefined && parsed.version !== 1) {
      throw new RangeError(`Unsupported admin accountsFile version: ${String(parsed.version)}`)
    }
    if (!Array.isArray(parsed.accounts)) {
      throw new RangeError('Admin accounts file must contain an "accounts" array')
    }

    // Validate every account fail-closed before returning.
    validateAdminAccounts(parsed.accounts)

    return {
      accounts: parsed.accounts as readonly AdminAccountConfigInput[],
      insecurePermissions,
    }
  } finally {
    closeSync(fd)
  }
}

/**
 * Extracts a canonical lowercase principal key from a raw Bearer credential when formatted
 * as `<adminId>:<secret>` with a valid `ADMIN_ID_RE` prefix; otherwise returns `null`.
 */
export function extractCandidatePrincipalKey(rawCredential: string): string | null {
  if (typeof rawCredential !== 'string') return null
  const colonIdx = rawCredential.indexOf(':')
  if (colonIdx <= 0 || colonIdx > 64) return null
  const prefix = rawCredential.slice(0, colonIdx)
  if (!ADMIN_ID_RE.test(prefix)) return null
  return prefix.toLowerCase()
}

function buildDummySecretHash(accounts: readonly ResolvedAdminAccount[]): AdminSecretHash {
  for (let i = 0; i < accounts.length; i++) {
    const hash = accounts[i]!.secretHash
    if (hash.scheme === 'scrypt-v1') {
      const keyBytes = hash.hashHex.length / 2
      return {
        scheme: 'scrypt-v1',
        saltHex: randomBytes(ADMIN_SCRYPT_SALT_BYTES).toString('hex'),
        hashHex: randomBytes(keyBytes === 64 ? 64 : 32).toString('hex'),
        params: { N: hash.params.N, r: hash.params.r, p: hash.params.p },
      }
    }
  }
  return {
    scheme: 'sha256-salted-v1',
    saltHex: randomBytes(ADMIN_SCRYPT_SALT_BYTES).toString('hex'),
    hashHex: randomBytes(32).toString('hex'),
  }
}

function toAuthenticatedPrincipal(account: ResolvedAdminAccount): AuthenticatedAdminPrincipal {
  return {
    id: account.id,
    role: account.role,
    permissions: account.permissions,
    permissionsList: account.permissionsList,
    legacySingleToken: false,
    ...(account.displayName !== undefined ? { displayName: account.displayName } : {}),
  }
}

function createLegacyPrincipal(): AuthenticatedAdminPrincipal {
  return {
    id: LEGACY_ADMIN_PRINCIPAL_ID,
    role: 'superadmin',
    permissions: SUPERADMIN_PERM_SET,
    permissionsList: SUPERADMIN_PERM_LIST,
    legacySingleToken: true,
  }
}

/**
 * Multi-admin & backward-compatible legacy-token Bearer authenticator with constant-time
 * comparison, dummy-hash anti-enumeration, ephemeral per-instance HMAC cache, and bounded
 * `scrypt` concurrency queue.
 */
export class AdminAuthenticator {
  readonly accountCount: number
  readonly enabledAccountCount: number
  readonly legacySingleTokenEnabled: boolean

  private readonly accountsByCanonicalId: ReadonlyMap<string, ResolvedAdminAccount>
  private readonly legacyTokenSha256: Buffer | null
  private readonly dummySecretHash: AdminSecretHash
  private readonly cacheKey: Buffer
  private readonly cache = new Map<string, EphemeralCacheEntry>()
  private readonly cacheTtlMs: number
  private readonly maxCacheEntries: number
  private readonly maxConcurrentScrypt: number
  private readonly maxQueuedScrypt: number
  private activeScrypt = 0
  private readonly scryptQueue: ScryptQueueWaiter[] = []

  constructor(options: AdminAuthenticatorOptions) {
    const accounts = options.accounts ?? []
    const byId = new Map<string, ResolvedAdminAccount>()
    let enabledCount = 0
    for (let i = 0; i < accounts.length; i++) {
      const acct = accounts[i]!
      const key = acct.canonicalId.toLowerCase()
      if (byId.has(key)) {
        throw new RangeError(`Duplicate admin account ID: "${acct.id}"`)
      }
      byId.set(key, acct)
      if (acct.enabled) enabledCount++
    }

    let legacySha256: Buffer | null = null
    if (options.legacyTokenSha256 !== undefined && options.legacyTokenSha256 !== null) {
      if (!Buffer.isBuffer(options.legacyTokenSha256) || options.legacyTokenSha256.byteLength !== 32) {
        throw new RangeError('legacyTokenSha256 must be a 32-byte Buffer')
      }
      legacySha256 = Buffer.from(options.legacyTokenSha256)
    }

    const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_AUTH_CACHE_TTL_MS
    if (typeof cacheTtlMs !== 'number' || !Number.isFinite(cacheTtlMs) || cacheTtlMs < 0) {
      throw new RangeError('cacheTtlMs must be a non-negative finite number')
    }
    const maxCacheEntries = options.maxCacheEntries ?? MAX_AUTH_CACHE_ENTRIES
    if (
      typeof maxCacheEntries !== 'number' ||
      !Number.isInteger(maxCacheEntries) ||
      maxCacheEntries < 0
    ) {
      throw new RangeError('maxCacheEntries must be a non-negative integer')
    }
    const maxConcurrentScrypt = options.maxConcurrentScrypt ?? MAX_CONCURRENT_SCRYPT
    if (
      typeof maxConcurrentScrypt !== 'number' ||
      !Number.isInteger(maxConcurrentScrypt) ||
      maxConcurrentScrypt < 1
    ) {
      throw new RangeError('maxConcurrentScrypt must be an integer >= 1')
    }
    const maxQueuedScrypt = options.maxQueuedScrypt ?? MAX_QUEUED_SCRYPT
    if (
      typeof maxQueuedScrypt !== 'number' ||
      !Number.isInteger(maxQueuedScrypt) ||
      maxQueuedScrypt < 0
    ) {
      throw new RangeError('maxQueuedScrypt must be an integer >= 0')
    }

    this.accountsByCanonicalId = byId
    this.accountCount = byId.size
    this.enabledAccountCount = enabledCount
    this.legacyTokenSha256 = legacySha256
    this.legacySingleTokenEnabled = legacySha256 !== null
    this.dummySecretHash = buildDummySecretHash(accounts)
    this.cacheKey = randomBytes(32)
    this.cacheTtlMs = cacheTtlMs
    this.maxCacheEntries = maxCacheEntries
    this.maxConcurrentScrypt = maxConcurrentScrypt
    this.maxQueuedScrypt = maxQueuedScrypt
  }

  /** Clears the ephemeral in-memory HMAC verification cache (called on server shutdown). */
  clearCache(): void {
    this.cache.clear()
  }

  private tryVerifyLegacyToken(rawCredential: string): AuthenticatedAdminPrincipal | null {
    if (this.legacyTokenSha256 === null) return null
    const actual = hashAdminTokenSha256(rawCredential)
    if (actual.byteLength !== this.legacyTokenSha256.byteLength) return null
    return timingSafeEqual(actual, this.legacyTokenSha256) ? createLegacyPrincipal() : null
  }

  private checkEphemeralCache(
    canonicalId: string,
    candidateDigest: Buffer,
    nowMs: number,
  ): boolean {
    if (this.cacheTtlMs <= 0 || this.maxCacheEntries <= 0) return false
    const cached = this.cache.get(canonicalId)
    if (cached === undefined) return false
    if (cached.expiresAtMs <= nowMs) {
      this.cache.delete(canonicalId)
      return false
    }
    if (
      cached.digest.byteLength === candidateDigest.byteLength &&
      timingSafeEqual(candidateDigest, cached.digest)
    ) {
      // Refresh LRU insertion order on hit.
      this.cache.delete(canonicalId)
      this.cache.set(canonicalId, cached)
      return true
    }
    return false
  }

  private storeEphemeralCache(canonicalId: string, digest: Buffer, nowMs: number): void {
    if (this.cacheTtlMs <= 0 || this.maxCacheEntries <= 0) return
    if (!this.cache.has(canonicalId) && this.cache.size >= this.maxCacheEntries) {
      for (const [k, v] of this.cache.entries()) {
        if (v.expiresAtMs <= nowMs) {
          this.cache.delete(k)
        }
      }
      if (this.cache.size >= this.maxCacheEntries) {
        const oldest = this.cache.keys().next()
        if (!oldest.done) {
          this.cache.delete(oldest.value)
        }
      }
    }
    this.cache.delete(canonicalId)
    this.cache.set(canonicalId, {
      digest: Buffer.from(digest),
      expiresAtMs: nowMs + this.cacheTtlMs,
    })
  }

  private async runWithScryptGate<T>(
    beforeScrypt: AdminAuthRateLimitCheck | undefined,
    fn: () => Promise<T>,
  ): Promise<T> {
    if (this.activeScrypt >= this.maxConcurrentScrypt) {
      if (this.scryptQueue.length >= this.maxQueuedScrypt) {
        throw new AdminAuthBusyError(1)
      }
      await new Promise<void>((resolveWaiter, rejectWaiter) => {
        this.scryptQueue.push({ resolve: resolveWaiter, reject: rejectWaiter })
      })
    } else {
      this.activeScrypt++
    }

    try {
      if (beforeScrypt !== undefined) {
        const limitState = beforeScrypt()
        if (limitState.blocked) {
          throw new AdminAuthBusyError(limitState.retryAfterSec)
        }
      }
      return await fn()
    } finally {
      const next = this.scryptQueue.shift()
      if (next !== undefined) {
        // Hand off the active slot directly to the next queued waiter to keep
        // activeScrypt strictly <= maxConcurrentScrypt with zero burst gap.
        next.resolve()
      } else {
        this.activeScrypt--
      }
    }
  }

  /**
   * Authenticates a raw Bearer credential (`<adminId>:<secret>` or legacy `<token>`).
   * Returns an `AuthenticatedAdminPrincipal` on success, `null` on failure, or throws
   * `AdminAuthBusyError` when the bounded `scrypt` queue overflows or `beforeScrypt`
   * reports a tripped rate limiter at dequeue time.
   */
  async authenticate(
    rawCredential: string,
    opts?: AdminAuthenticateOptions | undefined,
  ): Promise<AuthenticatedAdminPrincipal | null> {
    if (
      typeof rawCredential !== 'string' ||
      rawCredential.length === 0 ||
      Buffer.byteLength(rawCredential, 'utf8') > MAX_ADMIN_CREDENTIAL_LENGTH
    ) {
      return null
    }

    const colonIdx = rawCredential.indexOf(':')
    if (this.accountsByCanonicalId.size > 0 && colonIdx > 0) {
      const id = rawCredential.slice(0, colonIdx)
      const secret = rawCredential.slice(colonIdx + 1)

      // Empty-secret timing-oracle guard: check BEFORE account lookup so existing and
      // unknown IDs follow the exact same fast path when secret is empty.
      if (secret.length > 0) {
        const account = this.accountsByCanonicalId.get(id.toLowerCase())

        if (account !== undefined && account.enabled) {
          if (account.secretHash.scheme === 'scrypt-v1') {
            const candidateDigest = createHmac('sha256', this.cacheKey)
              .update(secret, 'utf8')
              .digest()
            const nowMs = Date.now()
            if (this.checkEphemeralCache(account.canonicalId, candidateDigest, nowMs)) {
              return toAuthenticatedPrincipal(account)
            }
            const verified = await this.runWithScryptGate(opts?.beforeScrypt, () =>
              verifyAdminSecret(secret, account.secretHash),
            )
            if (verified) {
              this.storeEphemeralCache(account.canonicalId, candidateDigest, Date.now())
              return toAuthenticatedPrincipal(account)
            }
          } else {
            const verified = await verifyAdminSecret(secret, account.secretHash)
            if (verified) {
              return toAuthenticatedPrincipal(account)
            }
          }

          // Fall through to legacy single-token check if configured (hybrid mode).
          return this.tryVerifyLegacyToken(rawCredential)
        }

        // Fast legacy check BEFORE dummy scrypt so valid legacy tokens containing ':'
        // authenticate immediately in hybrid mode without paying dummy scrypt cost.
        const legacyPrincipal = this.tryVerifyLegacyToken(rawCredential)
        if (legacyPrincipal !== null) {
          return legacyPrincipal
        }

        // Constant-time dummy verification mitigates principal-existence & disabled-account oracles.
        if (this.dummySecretHash.scheme === 'scrypt-v1') {
          await this.runWithScryptGate(opts?.beforeScrypt, () =>
            verifyAdminSecret(secret, this.dummySecretHash),
          )
        } else {
          await verifyAdminSecret(secret, this.dummySecretHash)
        }
        return null
      }
    }

    return this.tryVerifyLegacyToken(rawCredential)
  }
}
