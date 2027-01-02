/**
 * Server/Deployment Site Configuration Middleware (`src/baker/io/site-config.ts`).
 *
 * Exposes `GET /site-config.json` (and `/diablo2/site-config.json`) with `Cache-Control: no-store`
 * so administrators can control global site switches (such as `singlePlayerEnabled`) via either:
 * 1. Environment variable `VITE_ENABLE_SINGLE_PLAYER` (`true`/`1` or `false`/`0`), or
 * 2. Server-local `public/site-config.json` (`{ "singlePlayerEnabled": boolean }`), git-ignored.
 *
 * Single player is ON by default (`singlePlayerEnabled: true`) when neither is configured or valid;
 * an explicit `false` (env or `public/site-config.json`) disables it.
 */

import { existsSync, readFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { resolve } from 'node:path'

export interface SiteDeploymentConfig {
  readonly singlePlayerEnabled: boolean
  readonly singlePlayerBackend?: 'd2kern-113c' | undefined
}

export interface SiteConfigMiddlewareOptions {
  readonly publicDir: string
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
}

export const DEFAULT_SITE_DEPLOYMENT_CONFIG: SiteDeploymentConfig = Object.freeze({
  singlePlayerEnabled: true,
})

/**
 * Parses an explicit boolean flag from an environment variable or JSON field.
 * Returns `undefined` when unset or unrecognized so callers can fall through or fail closed.
 */
export function parseExplicitBooleanFlag(raw: unknown): boolean | undefined {
  if (typeof raw === 'boolean') return raw
  if (typeof raw === 'string') {
    const norm = raw.trim().toLowerCase()
    if (norm === 'true' || norm === '1') return true
    if (norm === 'false' || norm === '0') return false
  }
  return undefined
}

/**
 * Parses an explicit Single-Player backend mode (`'d2kern-113c'`) from env or JSON.
 * Returns `undefined` when omitted or empty; throws an explicit `Error` on retired `'legacy'`
 * or any other unsupported backend value.
 */
export function parseExplicitSinglePlayerBackend(raw: unknown): 'd2kern-113c' | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'string') {
    throw new Error(
      `Unsupported singlePlayerBackend "${String(raw)}": legacy server has been retired; only "d2kern-113c" is supported`,
    )
  }
  const norm = raw.trim().toLowerCase()
  if (norm === '') return undefined
  if (norm === 'd2kern-113c' || norm === 'd2kern') return 'd2kern-113c'
  throw new Error(
    `Unsupported singlePlayerBackend "${raw.trim()}": legacy server has been retired; only "d2kern-113c" is supported`,
  )
}

/**
 * Resolves the active deployment configuration from environment variables and `public/site-config.json`.
 * Precedence: explicit `VITE_ENABLE_SINGLE_PLAYER` env var > `public/site-config.json` > `true`.
 */
export function resolveServerSiteConfig(options: SiteConfigMiddlewareOptions): SiteDeploymentConfig {
  const env = options.env ?? process.env
  const envFlag = parseExplicitBooleanFlag(env.VITE_ENABLE_SINGLE_PLAYER)
  const envBackend = parseExplicitSinglePlayerBackend(env.VITE_SINGLE_PLAYER_BACKEND)

  const configFile = resolve(options.publicDir, 'site-config.json')
  let diskFlag: boolean | undefined
  let diskBackend: 'd2kern-113c' | undefined
  let parsed: unknown
  if (existsSync(configFile)) {
    try {
      parsed = JSON.parse(readFileSync(configFile, 'utf8')) as unknown
    } catch {
      // Malformed JSON falls back to the default (singlePlayerEnabled: true)
    }
  }
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const obj = parsed as Record<string, unknown>
    diskFlag = parseExplicitBooleanFlag(obj.singlePlayerEnabled)
    diskBackend = parseExplicitSinglePlayerBackend(obj.singlePlayerBackend)
  }

  const effectiveEnabled = envFlag !== undefined ? envFlag : diskFlag !== undefined ? diskFlag : true
  const effectiveBackend = envBackend !== undefined ? envBackend : diskBackend
  if (effectiveBackend !== undefined) {
    return {
      singlePlayerEnabled: effectiveEnabled,
      singlePlayerBackend: effectiveBackend,
    }
  }
  if (effectiveEnabled === false) {
    return { singlePlayerEnabled: false }
  }
  return { singlePlayerEnabled: true }
}

/**
 * Vite dev/preview HTTP middleware serving `/site-config.json` and `/diablo2/site-config.json`.
 */
export function createSiteConfigHttpMiddleware(options: SiteConfigMiddlewareOptions) {
  return (req: IncomingMessage, res: ServerResponse, next: () => void): void => {
    if (
      (req.method !== 'GET' && req.method !== 'HEAD') ||
      !req.url ||
      !/^\/(?:diablo2\/)?site-config\.json(?:\?.*)?$/.test(req.url)
    ) {
      next()
      return
    }

    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate')
    let config: SiteDeploymentConfig
    try {
      config = resolveServerSiteConfig(options)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      res.statusCode = 500
      if (req.method === 'HEAD') {
        res.end()
        return
      }
      res.end(`${JSON.stringify({ singlePlayerEnabled: false, error: message })}\n`)
      return
    }
    const body = `${JSON.stringify(config)}\n`
    res.statusCode = 200
    if (req.method === 'HEAD') {
      res.end()
      return
    }
    res.end(body)
  }
}
