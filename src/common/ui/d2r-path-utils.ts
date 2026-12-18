/**
 * Shared pure deterministic path & JSON validation helpers for D2R asset packs
 * (`src/common/ui/d2r-path-utils.ts`).
 *
 * Zero DOM globals, zero `node:*` imports, zero wall-clock or RNG calls.
 */

/**
 * Validates that `path` is a safe relative asset path under a D2R public root.
 * Rejects empty strings, leading/trailing `/`, `..` traversal, backslashes,
 * query/hash, scheme colons, whitespace padding, and ASCII control chars.
 */
export function isValidD2rRelativeFile(path: string): boolean {
  if (typeof path !== 'string') return false
  if (path.length === 0 || path.length > 260) return false
  if (path.trim() !== path) return false
  if (/[\u0000-\u001f\u007f]/.test(path)) return false
  if (path.startsWith('/') || path.endsWith('/')) return false
  if (
    path.includes('\\') ||
    path.includes('..') ||
    path.includes('?') ||
    path.includes('#') ||
    path.includes(':')
  ) {
    return false
  }
  const segments = path.split('/')
  for (const seg of segments) {
    if (seg.length === 0 || seg === '.' || seg === '..') return false
  }
  return true
}

export function asPlainObject(raw: unknown, label: string): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`Invalid ${label}: expected JSON object`)
  }
  return raw as Record<string, unknown>
}

export function requireSchema1(obj: Record<string, unknown>, label: string): void {
  if (obj.schema !== 1) {
    throw new Error(`Unsupported ${label} schema=${String(obj.schema)} (expected 1)`)
  }
}

export function requireNonEmptyString(raw: unknown, label: string): string {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new Error(`Invalid ${label}: expected non-empty string`)
  }
  return raw.trim()
}

export function requireRelativeFile(raw: unknown, label: string): string {
  if (typeof raw !== 'string' || !isValidD2rRelativeFile(raw)) {
    throw new Error(`Invalid ${label}: "${String(raw)}" is not a safe relative file path`)
  }
  return raw
}

export function requireFiniteNumber(raw: unknown, label: string): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    throw new Error(`Invalid ${label}: expected finite number, got ${String(raw)}`)
  }
  return raw
}

export function requirePositiveInt(raw: unknown, label: string, max = 16384): number {
  const n = requireFiniteNumber(raw, label)
  if (!Number.isInteger(n) || n < 1 || n > max) {
    throw new Error(`Invalid ${label}=${String(raw)} (expected integer 1..${String(max)})`)
  }
  return n
}
