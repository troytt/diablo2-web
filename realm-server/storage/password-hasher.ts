/**
 * Node.js password hashing & legacy PvPGN XSha1 verifier
 * (`realm-server/storage/password-hasher.ts`).
 *
 * Uses strictly `node:crypto` (`scrypt`, `randomBytes`, `timingSafeEqual`) and `xsha1Words`
 * from `src/netproto/index.ts` (zero extra dependencies, strictly erasable TypeScript).
 *
 * CRITICAL PvPGN word-endianness contract:
 * `xsha1()` serializes `H0..H4` as 5 little-endian 32-bit words, whereas PvPGN `bnetd`
 * (`hash_get_str` / `BNET\\acct\\passhash1`) formats each 32-bit word as big-endian hex
 * (`%08x%08x%08x%08x%08x`). `formatPvpgnPasshash1()` uses `xsha1Words()` directly to match
 * PvPGN verbatim.
 */

import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { xsha1Words } from '../../src/netproto/index.ts'
import type {
  RealmHashModernOptions,
  RealmPasswordHash,
  RealmPasswordHasher,
  RealmPasswordVerifyResult,
  RealmScryptParams,
  RealmScryptPasswordHash,
} from '../../src/server-host/index.ts'

export const DEFAULT_SCRYPT_PARAMS: RealmScryptParams = {
  N: 16384,
  r: 8,
  p: 1,
}

export const SCRYPT_SALT_BYTES = 16
export const SCRYPT_KEY_BYTES = 64
export const MAX_SCRYPT_MEM_BYTES = 128 * 1024 * 1024 // 128 MiB hard memory ceiling
export const MAX_SCRYPT_WORK = 1_048_576 // bounds N * r * p against CPU/mem DoS
const MIN_SCRYPT_SALT_BYTES = 8
const MAX_SCRYPT_SALT_BYTES = 64

const HEX_40_RE = /^[0-9a-fA-F]{40}$/
const HEX_EVEN_RE = /^[0-9a-fA-F]+$/

/** Lowercases ASCII uppercase letters (`A`–`Z`) only; never folds non-ASCII code points (e.g. U+212A). */
function asciiLower(input: string): string {
  let out = ''
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i)
    out += code >= 0x41 && code <= 0x5a ? String.fromCharCode(code + 0x20) : input[i]!
  }
  return out
}

/**
 * Formats a plaintext password into canonical PvPGN `bnetd` `BNET\\acct\\passhash1` hex:
 * ASCII-lowercased (`A`–`Z` only) and UTF-8 encoded (byte-identical for ASCII `0x00..0x7f`
 * while preventing non-ASCII UTF-16 mod-256 truncation collisions), hashed via Broken SHA-1
 * (`xsha1Words`), printed as 5 big-endian `%08x` words.
 */
export function formatPvpgnPasshash1(password: string): string {
  const lower = asciiLower(password)
  const buf = Buffer.from(lower, 'utf8')
  const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
  const words = xsha1Words(bytes)
  return Array.from(words, (w) => (w >>> 0).toString(16).padStart(8, '0')).join('')
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isValidScryptParams(params: unknown): params is RealmScryptParams {
  if (!isPlainRecord(params)) return false
  const N = params.N
  const r = params.r
  const p = params.p
  if (typeof N !== 'number' || typeof r !== 'number' || typeof p !== 'number') return false
  if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p)) return false
  if (N < 1024 || N > 1_048_576 || (N & (N - 1)) !== 0) return false
  if (r < 1 || r > 64) return false
  if (p < 1 || p > 16) return false
  // Hard memory ceiling: 128 * N * r <= 128 MiB, and bounded total work N * r * p.
  if (128 * N * r > MAX_SCRYPT_MEM_BYTES) return false
  if (N * r * p > MAX_SCRYPT_WORK) return false
  return true
}

function scryptAsync(
  password: string,
  salt: Uint8Array,
  keyLen: number,
  params: RealmScryptParams,
): Promise<Uint8Array> {
  // OpenSSL scrypt needs ~128 * (N + p + 2) * r bytes; cap strictly to MAX_SCRYPT_MEM_BYTES + 4 MiB headroom.
  const required = 128 * (params.N + params.p + 2) * params.r
  const maxmem = Math.min(MAX_SCRYPT_MEM_BYTES + 4 * 1024 * 1024, Math.max(32 * 1024 * 1024, required))
  return new Promise((resolvePromise, rejectPromise) => {
    scrypt(
      password,
      salt,
      keyLen,
      { N: params.N, r: params.r, p: params.p, maxmem },
      (err, derivedKey) => {
        if (err !== null) {
          rejectPromise(err)
          return
        }
        resolvePromise(
          new Uint8Array(derivedKey.buffer, derivedKey.byteOffset, derivedKey.byteLength).slice(),
        )
      },
    )
  })
}

function decodeHexSafe(hex: unknown): Uint8Array | null {
  if (typeof hex !== 'string' || hex.length === 0 || (hex.length & 1) !== 0 || !HEX_EVEN_RE.test(hex)) {
    return null
  }
  const buf = Buffer.from(hex, 'hex')
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength).slice()
}

export interface NodeRealmPasswordHasherOptions {
  readonly params?: RealmScryptParams | undefined
  readonly keyLength?: 32 | 64 | undefined
  readonly saltLength?: number | undefined
}

export class NodeRealmPasswordHasher implements RealmPasswordHasher {
  private readonly params: RealmScryptParams
  private readonly keyLength: 32 | 64
  private readonly saltLength: number

  constructor(options: NodeRealmPasswordHasherOptions = {}) {
    const params = options.params ?? DEFAULT_SCRYPT_PARAMS
    if (!isValidScryptParams(params)) {
      throw new RangeError('Invalid scrypt params (must satisfy 128*N*r <= 128 MiB and bounded N*r*p)')
    }
    const keyLength = options.keyLength ?? SCRYPT_KEY_BYTES
    if (keyLength !== 32 && keyLength !== 64) {
      throw new RangeError(`Invalid scrypt keyLength ${String(keyLength)} (expected 32 or 64)`)
    }
    const saltLength = options.saltLength ?? SCRYPT_SALT_BYTES
    if (
      typeof saltLength !== 'number' ||
      !Number.isInteger(saltLength) ||
      saltLength < MIN_SCRYPT_SALT_BYTES ||
      saltLength > MAX_SCRYPT_SALT_BYTES
    ) {
      throw new RangeError(
        `Invalid scrypt saltLength ${String(saltLength)} (expected integer ${MIN_SCRYPT_SALT_BYTES}..${MAX_SCRYPT_SALT_BYTES})`,
      )
    }
    this.params = { N: params.N, r: params.r, p: params.p }
    this.keyLength = keyLength
    this.saltLength = saltLength
  }

  async hashModern(
    password: string,
    options?: RealmHashModernOptions,
  ): Promise<RealmScryptPasswordHash> {
    if (typeof password !== 'string') {
      throw new TypeError('Password must be a string')
    }
    const saltBuf = randomBytes(this.saltLength)
    const salt = new Uint8Array(saltBuf.buffer, saltBuf.byteOffset, saltBuf.byteLength).slice()
    const derived = await scryptAsync(password, salt, this.keyLength, this.params)
    return {
      scheme: 'scrypt-v1',
      saltHex: Buffer.from(salt).toString('hex'),
      hashHex: Buffer.from(derived).toString('hex'),
      params: { N: this.params.N, r: this.params.r, p: this.params.p },
      caseInsensitiveLegacy: options?.caseInsensitiveLegacy === true,
    }
  }

  async verifyPassword(
    password: string,
    stored: RealmPasswordHash,
  ): Promise<RealmPasswordVerifyResult> {
    if (typeof password !== 'string' || !isPlainRecord(stored)) {
      return { ok: false, needsUpgrade: false }
    }

    if (stored.scheme === 'xsha1-v1') {
      const hex = stored.hex
      if (typeof hex !== 'string' || !HEX_40_RE.test(hex)) {
        return { ok: false, needsUpgrade: false }
      }
      const computed = Buffer.from(formatPvpgnPasshash1(password), 'ascii')
      const expected = Buffer.from(hex.toLowerCase(), 'ascii')
      if (computed.byteLength !== expected.byteLength) {
        return { ok: false, needsUpgrade: false }
      }
      const ok = timingSafeEqual(computed, expected)
      return { ok, needsUpgrade: ok }
    }

    if (stored.scheme === 'scrypt-v1') {
      if (!isValidScryptParams(stored.params)) {
        return { ok: false, needsUpgrade: false }
      }
      const salt = decodeHexSafe(stored.saltHex)
      const expected = decodeHexSafe(stored.hashHex)
      if (
        salt === null ||
        expected === null ||
        salt.byteLength < MIN_SCRYPT_SALT_BYTES ||
        salt.byteLength > MAX_SCRYPT_SALT_BYTES
      ) {
        return { ok: false, needsUpgrade: false }
      }
      if (expected.byteLength !== 32 && expected.byteLength !== 64) {
        return { ok: false, needsUpgrade: false }
      }
      const effectivePassword =
        stored.caseInsensitiveLegacy === true ? asciiLower(password) : password
      try {
        const derived = await scryptAsync(
          effectivePassword,
          salt,
          expected.byteLength,
          stored.params,
        )
        if (derived.byteLength !== expected.byteLength) {
          return { ok: false, needsUpgrade: false }
        }
        return { ok: timingSafeEqual(derived, expected), needsUpgrade: false }
      } catch {
        return { ok: false, needsUpgrade: false }
      }
    }

    return { ok: false, needsUpgrade: false }
  }
}

export function createNodeRealmPasswordHasher(
  options?: NodeRealmPasswordHasherOptions,
): NodeRealmPasswordHasher {
  return new NodeRealmPasswordHasher(options)
}
