/**
 * Per-IP token-bucket rate limiter & concurrent TCP connection tracker (`realm-server/rate-limit.ts`).
 *
 * Implements SPEC.md §6.2 defaults:
 * - `register`: 5 req / 60s (burst 5)
 * - `login`: 15 req / 60s (burst 10)
 * - `changePassword`: 5 req / 60s (burst 5)
 * - `api`: 120 req / 60s (burst 40)
 * - `maxConnectionsPerIp`: 20, `maxGlobalConnections`: 2000
 * - Periodic stale-bucket eviction to keep memory strictly bounded.
 * - Safe client IP extraction honoring `X-Forwarded-For` ONLY when `trustProxy === true`.
 *
 * Strictly erasable TypeScript (Boundary Rule 13).
 */

import type { IncomingMessage } from 'node:http'
import { isIP } from 'node:net'
import type { RealmRateBucketConfig, RealmRateLimitConfig } from './config.ts'

export type RateLimitBucketName = 'register' | 'login' | 'changePassword' | 'api'

export interface RateLimitConsumeResult {
  readonly allowed: boolean
  readonly remaining: number
  readonly retryAfterMs: number
}

interface BucketState {
  tokens: number
  lastRefillMs: number
  lastSeenMs: number
}

const MIN_STALE_EVICT_MS = 120_000
const MAX_KEYS_PER_BUCKET = 50_000

/** Normalizes IPv4-mapped IPv6 addresses (`::ffff:127.0.0.1` / `::FFFF:127.0.0.1` -> `127.0.0.1`). */
export function normalizeIpAddress(raw: string | undefined): string {
  if (typeof raw !== 'string') return 'unknown'
  let trimmed = raw.trim()
  if (trimmed.length === 0) return 'unknown'
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    trimmed = trimmed.slice(1, -1)
  }
  if (/^::ffff:/i.test(trimmed)) {
    return trimmed.slice(7)
  }
  return trimmed
}

/**
 * Extracts client IP for rate-limiting / logging.
 * NEVER trusts `X-Forwarded-For` unless `trustProxy === true`.
 * When `trustProxy === true`, picks the entry `trustedProxyHops` (default `1`, i.e. rightmost)
 * from the right of `X-Forwarded-For` so clients cannot spoof earlier entries, validates it with
 * `node:net` `isIP()`, and falls back to `req.socket.remoteAddress` if absent/invalid.
 */
export function extractClientIp(
  req: IncomingMessage,
  trustProxy: boolean,
  trustedProxyHops = 1,
): string {
  if (trustProxy) {
    const xff = req.headers['x-forwarded-for']
    const rawValues = typeof xff === 'string' ? [xff] : Array.isArray(xff) ? xff : []
    const entries: string[] = []
    for (const raw of rawValues) {
      for (const part of raw.split(',')) {
        const trimmed = part.trim()
        if (trimmed.length > 0 && trimmed.length <= 64) {
          entries.push(trimmed)
        }
      }
    }
    if (entries.length > 0) {
      const hops =
        typeof trustedProxyHops === 'number' && Number.isInteger(trustedProxyHops) && trustedProxyHops >= 1
          ? trustedProxyHops
          : 1
      const targetIdx = Math.max(0, entries.length - hops)
      const candidate = normalizeIpAddress(entries[targetIdx])
      if (isIP(candidate) !== 0) {
        return candidate
      }
    }
  }
  return normalizeIpAddress(req.socket.remoteAddress)
}

export class TokenBucketRateLimiter {
  private readonly configs: Readonly<Record<RateLimitBucketName, RealmRateBucketConfig>>
  private readonly buckets: Readonly<Record<RateLimitBucketName, Map<string, BucketState>>>

  constructor(config: RealmRateLimitConfig) {
    this.configs = {
      register: { ...config.register },
      login: { ...config.login },
      changePassword: { ...(config.changePassword ?? config.register) },
      api: { ...config.api },
    }
    this.buckets = {
      register: new Map(),
      login: new Map(),
      changePassword: new Map(),
      api: new Map(),
    }
  }

  consume(bucketName: RateLimitBucketName, ip: string, nowMs = Date.now()): RateLimitConsumeResult {
    const cfg = this.configs[bucketName]
    const map = this.buckets[bucketName]
    const key = normalizeIpAddress(ip)
    const refillPerMs = cfg.maxRequests / cfg.windowMs

    let state = map.get(key)
    if (state === undefined) {
      if (map.size >= MAX_KEYS_PER_BUCKET) {
        this.pruneBucket(bucketName, nowMs)
        if (map.size >= MAX_KEYS_PER_BUCKET) {
          const oldest = map.keys().next()
          if (!oldest.done) map.delete(oldest.value)
        }
      }
      state = {
        tokens: cfg.burst,
        lastRefillMs: nowMs,
        lastSeenMs: nowMs,
      }
      map.set(key, state)
    } else {
      const elapsed = Math.max(0, nowMs - state.lastRefillMs)
      if (elapsed > 0) {
        state.tokens = Math.min(cfg.burst, state.tokens + elapsed * refillPerMs)
        state.lastRefillMs = nowMs
      }
      state.lastSeenMs = nowMs
      // Refresh Map insertion order so cap eviction is true LRU rather than FIFO.
      map.delete(key)
      map.set(key, state)
    }

    if (state.tokens >= 1) {
      state.tokens -= 1
      return {
        allowed: true,
        remaining: Math.floor(state.tokens),
        retryAfterMs: 0,
      }
    }

    const deficit = 1 - state.tokens
    const retryAfterMs = Math.max(1, Math.ceil(deficit / refillPerMs))
    return {
      allowed: false,
      remaining: 0,
      retryAfterMs,
    }
  }

  private pruneBucket(bucketName: RateLimitBucketName, nowMs: number): number {
    const cfg = this.configs[bucketName]
    const map = this.buckets[bucketName]
    const staleAfterMs = Math.max(MIN_STALE_EVICT_MS, cfg.windowMs * 2)
    let removed = 0
    for (const [key, state] of map.entries()) {
      if (nowMs - state.lastSeenMs >= staleAfterMs) {
        map.delete(key)
        removed++
      }
    }
    return removed
  }

  /** Evicts stale per-IP entries across all buckets; returns count removed. */
  pruneStale(nowMs = Date.now()): number {
    return (
      this.pruneBucket('register', nowMs) +
      this.pruneBucket('login', nowMs) +
      this.pruneBucket('changePassword', nowMs) +
      this.pruneBucket('api', nowMs)
    )
  }

  getTrackedKeyCount(): number {
    return (
      this.buckets.register.size +
      this.buckets.login.size +
      this.buckets.changePassword.size +
      this.buckets.api.size
    )
  }
}

export interface ConnectionAcquireResult {
  readonly allowed: boolean
  readonly reason?: 'global_limit' | 'per_ip_limit' | undefined
  readonly release: () => void
}

/** Tracks concurrent TCP connections against per-IP and global ceilings. */
export class ConnectionTracker {
  private readonly maxPerIp: number
  private readonly maxGlobal: number
  private readonly perIp = new Map<string, number>()
  private total = 0

  constructor(maxPerIp: number, maxGlobal: number) {
    this.maxPerIp = maxPerIp
    this.maxGlobal = maxGlobal
  }

  tryAcquire(rawIp: string | undefined): ConnectionAcquireResult {
    if (this.total >= this.maxGlobal) {
      return { allowed: false, reason: 'global_limit', release: () => {} }
    }
    const ip = normalizeIpAddress(rawIp)
    const current = this.perIp.get(ip) ?? 0
    if (current >= this.maxPerIp) {
      return { allowed: false, reason: 'per_ip_limit', release: () => {} }
    }
    this.total++
    this.perIp.set(ip, current + 1)
    let released = false
    return {
      allowed: true,
      release: () => {
        if (released) return
        released = true
        this.total = Math.max(0, this.total - 1)
        const count = this.perIp.get(ip) ?? 0
        if (count <= 1) {
          this.perIp.delete(ip)
        } else {
          this.perIp.set(ip, count - 1)
        }
      },
    }
  }

  get totalConnections(): number {
    return this.total
  }

  getIpConnectionCount(rawIp: string | undefined): number {
    return this.perIp.get(normalizeIpAddress(rawIp)) ?? 0
  }
}
