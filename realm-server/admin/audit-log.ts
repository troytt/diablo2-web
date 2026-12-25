/**
 * Append-only durable JSONL audit log for the closed-realm Admin Management API
 * (`realm-server/admin/audit-log.ts`, SPEC.md §7.2).
 *
 * Durability & security invariants:
 * - Directory created with mode `0o700` (and tightened via `chmod(0o700)` if pre-existing with
 *   group/other permissions); log file opened with `0o600` (enforced via `fchmod`) and
 *   `O_NOFOLLOW` + `lstat()` symlink rejection on both parent directory and file.
 * - Strictly serialized async FIFO append queue: `open -> write(line + '\n') -> fd.sync() -> close`
 *   so every mutating admin request flushes to disk BEFORE returning its HTTP response.
 * - Automatic cycle-safe, prototype-safe recursive redaction of secrets (normalizing `_`/`-` so
 *   `api_key`, `private_key`, `salt_hex`, `hash_hex`, `d2s_base64`, `newPassword`, `token`,
 *   `authorization`, Bearer `\S+`, and query-string secrets are always redacted) + CR/LF hygiene.
 * - `readRecent(limit)` opens directly with `O_RDONLY | O_NOFOLLOW` (verifying `fstat().isFile()`,
 *   zero `lstat`->`readFile` TOCTOU) and scans bounded backwards 64 KiB byte chunks (capped at
 *   8 MiB, splitting on raw `0x0A` for exact UTF-8 safety) returning entries newest-first
 *   (clamped `1..1000`) while tolerating corrupt or partial lines gracefully.
 *
 * Strictly erasable TypeScript (Boundary Rule 13).
 */

import { constants as fsConstants } from 'node:fs'
import { chmod, lstat, mkdir, open } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

export interface AdminAuditEntry {
  readonly ts: string
  readonly actor: string
  /** Authenticated RBAC role when emitted by an authenticated admin request (optional for legacy NDJSON lines and `'system'` entries). */
  readonly role?: string | undefined
  /** Optional required RBAC permission recorded on authorization denials. */
  readonly requiredPermission?: string | undefined
  readonly method: string
  readonly path: string
  readonly params: Record<string, unknown>
  readonly ok: boolean
  readonly statusCode: number
  readonly summary: string
}

export interface AdminAuditAppendInput {
  readonly ts?: string | undefined
  readonly actor: string
  readonly role?: string | undefined
  readonly requiredPermission?: string | undefined
  readonly method: string
  readonly path: string
  readonly params?: Readonly<Record<string, unknown>> | undefined
  readonly ok: boolean
  readonly statusCode: number
  readonly summary: string
}

export interface AdminAuditLogOptions {
  /** Best-effort post-fsync hook (e.g. SQLite `audit_log` mirror for Litestream replication). */
  readonly onAppended?: ((entry: AdminAuditEntry) => void) | undefined
}

export const DEFAULT_AUDIT_READ_LIMIT = 100
export const MAX_AUDIT_READ_LIMIT = 1000

const REDACTED = '[REDACTED]'
const MAX_SANITIZE_DEPTH = 4
const MAX_ENTRIES_PER_OBJECT = 64
const MAX_STRING_LENGTH = 512
const READ_CHUNK_BYTES = 64 * 1024
const MAX_TAIL_READ_BYTES = 8 * 1024 * 1024

// Tested against `key.replace(/[_-]/g, '')` to catch camelCase, snake_case, and kebab-case secrets.
const SENSITIVE_AUDIT_KEY_RE =
  /(password|passwd|pwd|token|authorization|secret|passhash|hashhex|salthex|d2sbase64|rawbase64|cookie|credential|privatekey|apikey)/i
const PROTO_POLLUTION_KEY_RE = /^(?:__proto__|constructor|prototype)$/i
const BEARER_VALUE_RE = /\bBearer\s+\S+/gi
const QUERY_SECRET_RE = /([?&][^=&\s#]*(?:token|password|passwd|pwd|secret|auth|key)=)[^&\s#]+/gi
// eslint-disable-next-line no-control-regex
const CTRL_AND_NEWLINE_RE = /[\x00-\x1f\x7f]+/g

const NOFOLLOW_FLAG = typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0
const APPEND_FLAGS = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_APPEND | NOFOLLOW_FLAG
const READ_FLAGS = fsConstants.O_RDONLY | NOFOLLOW_FLAG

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

function isSensitiveAuditKey(key: string): boolean {
  const normalized = key.replace(/[_-]/g, '')
  return SENSITIVE_AUDIT_KEY_RE.test(normalized)
}

/** Strips CR/LF/control bytes, scrubs inline bearer/query tokens, and bounds text length without splitting UTF-16 surrogate pairs. */
export function sanitizeAuditText(raw: string, maxLength = MAX_STRING_LENGTH): string {
  const scrubbed = raw
    .replace(CTRL_AND_NEWLINE_RE, ' ')
    .replace(BEARER_VALUE_RE, `Bearer ${REDACTED}`)
    .replace(QUERY_SECRET_RE, `$1${REDACTED}`)
    .trim()
  if (scrubbed.length <= maxLength) return scrubbed
  let cut = Math.max(0, maxLength - 3)
  while (cut > 0) {
    const code = scrubbed.charCodeAt(cut - 1)
    if (code >= 0xd800 && code <= 0xdbff) {
      cut--
    } else {
      break
    }
  }
  return `${scrubbed.slice(0, cut)}...`
}

function sanitizeAuditValue(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (value === null || value === undefined) return value
  if (typeof value === 'string') return sanitizeAuditText(value)
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value)
  if (typeof value === 'boolean') return value
  if (typeof value === 'bigint') return value.toString()
  if (value instanceof Uint8Array) return `[Uint8Array(${value.byteLength})]`
  if (value instanceof Error) {
    return {
      name: sanitizeAuditText(value.name, 64),
      message: sanitizeAuditText(value.message, 256),
    }
  }
  if (typeof value === 'object') {
    const obj = value as object
    if (seen.has(obj)) return '[Circular]'
    if (depth >= MAX_SANITIZE_DEPTH) return '[Truncated]'
    seen.add(obj)
    try {
      if (Array.isArray(value)) {
        const limit = Math.min(value.length, MAX_ENTRIES_PER_OBJECT)
        const out: unknown[] = []
        for (let i = 0; i < limit; i++) {
          out.push(sanitizeAuditValue(value[i], depth + 1, seen))
        }
        return out
      }
      const safeEntries: Array<[string, unknown]> = []
      const entries = Object.entries(value as Record<string, unknown>)
      for (let i = 0; i < entries.length && safeEntries.length < MAX_ENTRIES_PER_OBJECT; i++) {
        const [key, val] = entries[i]!
        if (val === undefined) continue
        const safeKey = sanitizeAuditText(key, 64)
        if (safeKey.length === 0 || PROTO_POLLUTION_KEY_RE.test(safeKey)) continue
        if (isSensitiveAuditKey(safeKey)) {
          safeEntries.push([safeKey, REDACTED])
        } else {
          safeEntries.push([safeKey, sanitizeAuditValue(val, depth + 1, seen)])
        }
      }
      return Object.fromEntries(safeEntries)
    } finally {
      seen.delete(obj)
    }
  }
  return sanitizeAuditText(String(value))
}

/** Recursively redacts sensitive fields (cycle-safe & prototype-safe) and strips CR/LF. */
export function sanitizeAuditParams(
  params: Readonly<Record<string, unknown>> | undefined,
): Record<string, unknown> {
  if (!isPlainObject(params)) return {}
  return sanitizeAuditValue(params, 0, new WeakSet<object>()) as Record<string, unknown>
}

async function assertRegularFileOrAbsent(filePath: string): Promise<boolean> {
  try {
    const st = await lstat(filePath)
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new Error('Audit log target must be a regular file (symlinks rejected)')
    }
    return true
  } catch (err) {
    if (getErrCode(err) === 'ENOENT') return false
    throw err
  }
}

async function ensureSecureAuditDir(dirPath: string): Promise<void> {
  await mkdir(dirPath, { recursive: true, mode: 0o700 })
  const st = await lstat(dirPath)
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new Error('Audit log directory must be a real directory (symlinks rejected)')
  }
  if ((st.mode & 0o077) !== 0) {
    await chmod(dirPath, 0o700).catch(() => {})
  }
}

function isValidAuditEntry(value: unknown): value is AdminAuditEntry {
  if (!isPlainObject(value)) return false
  return (
    typeof value.ts === 'string' &&
    typeof value.actor === 'string' &&
    (value.role === undefined || typeof value.role === 'string') &&
    (value.requiredPermission === undefined || typeof value.requiredPermission === 'string') &&
    typeof value.method === 'string' &&
    typeof value.path === 'string' &&
    isPlainObject(value.params) &&
    typeof value.ok === 'boolean' &&
    typeof value.statusCode === 'number' &&
    typeof value.summary === 'string'
  )
}

function tryParseAuditLine(lineBytes: Buffer): AdminAuditEntry | null {
  if (lineBytes.byteLength === 0) return null
  const trimmed = lineBytes.toString('utf8').trim()
  if (trimmed.length === 0) return null
  try {
    const parsed: unknown = JSON.parse(trimmed)
    return isValidAuditEntry(parsed) ? parsed : null
  } catch {
    return null
  }
}

async function readExactRange(
  handle: Awaited<ReturnType<typeof open>>,
  fileOffset: number,
  length: number,
): Promise<Buffer> {
  const buf = Buffer.allocUnsafe(length)
  let filled = 0
  while (filled < length) {
    const res = await handle.read(buf, filled, length - filled, fileOffset + filled)
    if (res.bytesRead <= 0) break
    filled += res.bytesRead
  }
  return filled === length ? buf : buf.subarray(0, filled)
}

/** Serialized, fsync-backed append-only JSONL audit log for mutating admin operations. */
export class AdminAuditLog {
  readonly filePath: string
  private readonly dirPath: string
  private readonly onAppended?: ((entry: AdminAuditEntry) => void) | undefined
  private tail: Promise<void> = Promise.resolve()

  constructor(filePath: string, options?: AdminAuditLogOptions) {
    if (typeof filePath !== 'string' || filePath.trim().length === 0) {
      throw new RangeError('AdminAuditLog requires a non-empty filePath')
    }
    this.filePath = resolve(filePath.trim())
    this.dirPath = dirname(this.filePath)
    this.onAppended = options?.onAppended
  }

  /** Appends and `fsync`s a single sanitized JSONL audit entry in strict FIFO order. */
  append(input: AdminAuditAppendInput): Promise<AdminAuditEntry> {
    const sanitizedRole =
      input.role !== undefined ? sanitizeAuditText(input.role, 32) : ''
    const sanitizedRequiredPermission =
      input.requiredPermission !== undefined
        ? sanitizeAuditText(input.requiredPermission, 64)
        : ''
    const entry: AdminAuditEntry = {
      ts: sanitizeAuditText(input.ts ?? new Date().toISOString(), 64),
      actor: sanitizeAuditText(input.actor || 'admin', 64) || 'admin',
      ...(sanitizedRole.length > 0 ? { role: sanitizedRole } : {}),
      ...(sanitizedRequiredPermission.length > 0
        ? { requiredPermission: sanitizedRequiredPermission }
        : {}),
      method: sanitizeAuditText(input.method.toUpperCase(), 16) || 'POST',
      path: sanitizeAuditText(input.path.split('?')[0] ?? '/', 256) || '/',
      params: sanitizeAuditParams(input.params),
      ok: Boolean(input.ok),
      statusCode: Math.trunc(input.statusCode),
      summary: sanitizeAuditText(input.summary, 320),
    }
    const line = `${JSON.stringify(entry)}\n`

    const runWrite = async (): Promise<AdminAuditEntry> => {
      await ensureSecureAuditDir(this.dirPath)
      await assertRegularFileOrAbsent(this.filePath)
      const handle = await open(this.filePath, APPEND_FLAGS, 0o600)
      try {
        // Re-check file mode and tighten permissions even under permissive umasks.
        const st = await handle.stat()
        if (!st.isFile()) {
          throw new Error('Audit log fd is not a regular file')
        }
        if ((st.mode & 0o077) !== 0) {
          await handle.chmod(0o600).catch(() => {})
        }
        const buf = Buffer.from(line, 'utf8')
        let offset = 0
        while (offset < buf.byteLength) {
          const written = await handle.write(buf, offset, buf.byteLength - offset)
          if (written.bytesWritten <= 0) {
            throw new Error('Short write while appending audit log entry')
          }
          offset += written.bytesWritten
        }
        await handle.sync()
      } finally {
        await handle.close()
      }
      if (this.onAppended !== undefined) {
        try {
          const hookResult: unknown = this.onAppended(entry)
          if (
            hookResult !== null &&
            (typeof hookResult === 'object' || typeof hookResult === 'function') &&
            'then' in hookResult &&
            typeof (hookResult as PromiseLike<unknown>).then === 'function'
          ) {
            void Promise.resolve(hookResult).catch(() => {})
          }
        } catch {
          // Best-effort secondary mirror (e.g. SQLite) must never break primary fsynced JSONL durability.
        }
      }
      return entry
    }

    const op = this.tail.then(runWrite, runWrite)
    this.tail = op.then(
      () => undefined,
      () => undefined,
    )
    return op
  }

  /** Waits for all queued append operations to flush to disk. */
  async flush(): Promise<void> {
    await this.tail
  }

  /**
   * Reads up to `limit` (clamped `1..1000`, default `100`) recent valid audit entries,
   * ordered **newest-first**, using `O_RDONLY | O_NOFOLLOW` and bounded backwards tail chunks
   * (64 KiB chunks up to 8 MiB). Returns `[]` if absent and safely skips corrupt/partial lines.
   */
  async readRecent(limit = DEFAULT_AUDIT_READ_LIMIT): Promise<readonly AdminAuditEntry[]> {
    const clamped = Number.isFinite(limit)
      ? Math.max(1, Math.min(MAX_AUDIT_READ_LIMIT, Math.trunc(limit)))
      : DEFAULT_AUDIT_READ_LIMIT

    await this.tail

    let handle: Awaited<ReturnType<typeof open>>
    try {
      handle = await open(this.filePath, READ_FLAGS)
    } catch (err) {
      const code = getErrCode(err)
      if (code === 'ENOENT') return []
      if (code === 'ELOOP') {
        throw new Error('Audit log target must be a regular file (symlinks rejected)')
      }
      throw err
    }

    try {
      const st = await handle.stat()
      if (!st.isFile()) {
        throw new Error('Audit log target must be a regular file')
      }
      const newestFirst: AdminAuditEntry[] = []
      let pos = st.size
      let bytesReadTotal = 0
      let carry: Buffer = Buffer.alloc(0)

      // Split strictly on raw 0x0A byte before UTF-8 decoding (0x0A never appears inside multi-byte UTF-8).
      while (pos > 0 && bytesReadTotal < MAX_TAIL_READ_BYTES && newestFirst.length < clamped) {
        const toRead = Math.min(READ_CHUNK_BYTES, pos, MAX_TAIL_READ_BYTES - bytesReadTotal)
        pos -= toRead
        const chunk = await readExactRange(handle, pos, toRead)
        if (chunk.byteLength === 0) break
        bytesReadTotal += chunk.byteLength

        const combined = carry.byteLength > 0 ? Buffer.concat([chunk, carry]) : chunk
        let lineEnd = combined.byteLength
        while (lineEnd > 0 && newestFirst.length < clamped) {
          const nlIdx = combined.lastIndexOf(0x0a, lineEnd - 1)
          if (nlIdx < 0) break
          const parsed = tryParseAuditLine(combined.subarray(nlIdx + 1, lineEnd))
          if (parsed !== null) {
            newestFirst.push(parsed)
          }
          lineEnd = nlIdx
        }
        carry = lineEnd > 0 ? Buffer.from(combined.subarray(0, lineEnd)) : Buffer.alloc(0)
      }

      // Only parse the remaining leading slice if we actually reached byte 0 (not truncated by tail cap).
      if (pos === 0 && carry.byteLength > 0 && newestFirst.length < clamped) {
        const parsed = tryParseAuditLine(carry)
        if (parsed !== null) {
          newestFirst.push(parsed)
        }
      }

      return newestFirst
    } finally {
      await handle.close()
    }
  }
}
