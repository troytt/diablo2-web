/**
 * Structured JSON logger with automatic secret/credential redaction (`realm-server/logger.ts`).
 *
 * Emits one JSON object per line (`level`, `ts`, `component`, `msg`, plus sanitized metadata such
 * as `gameId`, `clientId`, `workerId`, `reqId`). Never emits passwords, bearer tokens, hashes, or
 * Authorization headers.
 *
 * Strictly erasable TypeScript (Boundary Rule 13).
 */

export type RealmLogLevel = 'debug' | 'info' | 'warn' | 'error' | 'silent'

export interface RealmLogEntry {
  readonly level: Exclude<RealmLogLevel, 'silent'>
  readonly ts: string
  readonly component: string
  readonly msg: string
  readonly gameId?: number | undefined
  readonly clientId?: number | undefined
  readonly workerId?: number | undefined
  readonly reqId?: string | undefined
  readonly [key: string]: unknown
}

export interface RealmLoggerOptions {
  readonly level?: RealmLogLevel | undefined
  readonly sink?: ((entry: RealmLogEntry, line: string) => void) | undefined
}

const LEVEL_WEIGHT: Readonly<Record<RealmLogLevel, number>> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100,
}

const REDACTED = '[REDACTED]'
const SENSITIVE_STEM_RE =
  /(?:password|passhash|passwd|token|secret|authorization|cookie|credential|privatekey|apikey|tlskey|hashhex|salthex)/i
const SENSITIVE_KEY_SUFFIX_RE = /(?:^|[_-])(?:key|pwd)$|[a-z]Key$/
const BEARER_VALUE_RE = /\bBearer\s+\S+/gi
const QUERY_TOKEN_RE =
  /([?&](?:token|sessiontoken|access_token|auth|authorization|bearer|apikey|password|passwd|secret|key)=)[^&\s#]+/gi
const MAX_SANITIZE_DEPTH = 4

function isSensitiveKey(key: string): boolean {
  const normalized = key.replace(/[_-]/g, '')
  return SENSITIVE_STEM_RE.test(normalized) || SENSITIVE_KEY_SUFFIX_RE.test(key)
}

function sanitizeString(value: string): string {
  return value.replace(BEARER_VALUE_RE, `Bearer ${REDACTED}`).replace(QUERY_TOKEN_RE, `$1${REDACTED}`)
}

function sanitizeValue(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (value === null || value === undefined) return value
  if (typeof value === 'string') return sanitizeString(value)
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (typeof value === 'bigint') return value.toString()
  if (value instanceof Error) {
    return {
      name: value.name,
      message: sanitizeString(value.message),
    }
  }
  if (value instanceof Uint8Array) {
    return `[Uint8Array(${value.byteLength})]`
  }
  if (typeof value === 'object') {
    if (seen.has(value)) return '[Circular]'
    if (depth >= MAX_SANITIZE_DEPTH) return '[Truncated]'
    seen.add(value)
    try {
      if (Array.isArray(value)) {
        return value.slice(0, 64).map((item) => sanitizeValue(item, depth + 1, seen))
      }
      const out: Record<string, unknown> = {}
      const entries = Object.entries(value as Record<string, unknown>)
      for (let i = 0; i < entries.length && i < 64; i++) {
        const [k, v] = entries[i]!
        if (v === undefined) continue
        if (isSensitiveKey(k)) {
          out[k] = REDACTED
        } else {
          out[k] = sanitizeValue(v, depth + 1, seen)
        }
      }
      return out
    } finally {
      seen.delete(value)
    }
  }
  return String(value)
}

/** Redacts sensitive keys (incl. camelCase), bearer/query tokens, and circular references. */
export function redactLogFields(
  fields: Readonly<Record<string, unknown>> | undefined,
): Record<string, unknown> {
  if (fields === undefined) return {}
  return sanitizeValue(fields, 0, new WeakSet<object>()) as Record<string, unknown>
}

export class RealmLogger {
  private readonly minWeight: number
  private readonly sink: (entry: RealmLogEntry, line: string) => void

  constructor(options: RealmLoggerOptions = {}) {
    const level = options.level ?? 'info'
    this.minWeight = LEVEL_WEIGHT[level]
    this.sink =
      options.sink ??
      ((entry, line) => {
        if (entry.level === 'error' || entry.level === 'warn') {
          process.stderr.write(`${line}\n`)
        } else {
          process.stdout.write(`${line}\n`)
        }
      })
  }

  log(
    level: Exclude<RealmLogLevel, 'silent'>,
    component: string,
    msg: string,
    fields?: Readonly<Record<string, unknown>>,
  ): void {
    if (LEVEL_WEIGHT[level] < this.minWeight) return
    const safeFields = redactLogFields(fields)
    const entry: RealmLogEntry = {
      ...safeFields,
      level,
      ts: new Date().toISOString(),
      component,
      msg: sanitizeString(msg),
    }
    let line: string
    try {
      line = JSON.stringify(entry)
    } catch {
      line = JSON.stringify({
        level: entry.level,
        ts: entry.ts,
        component: entry.component,
        msg: entry.msg,
      })
    }
    this.sink(entry, line)
  }

  debug(component: string, msg: string, fields?: Readonly<Record<string, unknown>>): void {
    this.log('debug', component, msg, fields)
  }

  info(component: string, msg: string, fields?: Readonly<Record<string, unknown>>): void {
    this.log('info', component, msg, fields)
  }

  warn(component: string, msg: string, fields?: Readonly<Record<string, unknown>>): void {
    this.log('warn', component, msg, fields)
  }

  error(component: string, msg: string, fields?: Readonly<Record<string, unknown>>): void {
    this.log('error', component, msg, fields)
  }
}

export function createRealmLogger(options?: RealmLoggerOptions): RealmLogger {
  return new RealmLogger(options)
}
