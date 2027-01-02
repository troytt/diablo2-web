/**
 * Phase 6 Admin Management System v1 integration tests (`tests/realm-server/admin-api.test.ts`,
 * SPEC.md §§7.2–7.3).
 *
 * Exercises the real `startRealmServer` (full 5-Act SharedArrayBuffer DRLG, atomic
 * `FileRealmStorage`) + `startAdminServer` (localhost-only HTTP listener, Bearer auth,
 * security headers, append-only fsynced JSONL audit log, TOCTOU-free `kickFirst` save
 * import/rollback, real-DLL-parity `S2C 0x26` broadcasts, account ban/unban/reset-password,
 * worker telemetry histogram, and standalone dark Admin UI HTML).
 */

import { existsSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http'
import { join, resolve } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { WebSocket, type RawData } from 'ws'
import {
  D2gsS2cFramer,
  RealmGameFrameType,
  createRealmOnlineFlow,
  decodeRealmGameFrame,
  getDefault113cItemDataTables,
  readD2sSave113c,
  verifyD2sChecksum,
  writeD2sSave113c,
  type ChatEvent,
  type RealmOnlineFlow,
  type RealmWebSocketCtor,
  type RealmWebSocketLike,
  type ServerEvent,
} from '../../src/netproto/index.ts'
import type { CharacterLockInfo, RealmStorage } from '../../src/server-host/index.ts'
import {
  ADMIN_SECURITY_HEADERS,
  AdminAuditLog,
  loadRealmServerConfigFromCli,
  resolveAdminServerConfig,
  sanitizeAuditParams,
  sanitizeAuditText,
  startAdminServer,
  startRealmServer,
  type AdminAuditEntry,
  type AdminServerHandle,
  type RealmServerHandle,
} from '../../realm-server/index.ts'
import { FileRealmStorage } from '../../realm-server/storage/file-storage.ts'
import { formatPvpgnPasshash1 } from '../../realm-server/storage/password-hasher.ts'
import {
  FAST_SCRYPT_PARAMS,
  createTestRealmFlow,
  makeTempRealmDir,
  openRawWsProbe,
  removeTempRealmDir,
  seedCharacterAttributes,
  waitUntil,
} from './daemon-test-helpers.ts'

const DRLG_DIR = resolve(process.cwd(), 'public', 'act-packs', 'tiles')
const BROADCAST_FIXTURE_PATH = resolve(
  process.cwd(),
  'tests',
  'fixtures',
  'oracle',
  'realm',
  'broadcast-0x26.json',
)
const ADMIN_TOKEN = 'test-admin-secret-token-phase6-9f4c2a1b'
const FORBIDDEN_ACCOUNT_KEYS = ['passwordHash', 'passhash1', 'saltHex', 'hashHex'] as const

function rawHttpGet(
  port: number,
  rawPath: string,
  token: string,
): Promise<{ readonly status: number; readonly headers: IncomingHttpHeaders; readonly body: string }> {
  return new Promise((resolveReq, rejectReq) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port,
        method: 'GET',
        path: rawPath,
        headers: { Authorization: `Bearer ${token}` },
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => {
          resolveReq({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          })
        })
      },
    )
    req.on('error', rejectReq)
    req.end()
  })
}

async function spendOneStrengthAndWait(
  realmServer: RealmServerHandle,
  charName: string,
  adapter: {
    send(cmd: { readonly type: 'AddStatPoint'; readonly statId: number; readonly count: number }): void
    onEvent(cb: (ev: ServerEvent) => void): () => void
  },
  expectedStatPts: number,
): Promise<void> {
  await waitUntil(
    async () => (await realmServer.storage.locks.getCharLock(charName))?.state === 'ingame',
    5_000,
    20,
    `${charName} ingame lock`,
  )
  let updated = false
  const off = adapter.onEvent((ev) => {
    if (ev.type === 'StatSet' && ev.stat === 4 && ev.value === expectedStatPts) {
      updated = true
    }
  })
  try {
    adapter.send({ type: 'AddStatPoint', statId: 0, count: 1 })
    await waitUntil(() => updated, 5_000, 20, `${charName} statpts=${expectedStatPts} S2C update`)
  } finally {
    off()
  }
}

function assertSecurityHeaders(res: Response): void {
  expect(res.headers.get('content-security-policy')).toBe(
    ADMIN_SECURITY_HEADERS['Content-Security-Policy'],
  )
  expect(res.headers.get('referrer-policy')).toBe('no-referrer')
  expect(res.headers.get('x-content-type-options')).toBe('nosniff')
  expect(res.headers.get('cache-control')).toBe('no-store')
  expect(res.headers.get('access-control-allow-origin')).toBeNull()
}

function assertNoPasswordHashFields(obj: unknown): void {
  const text = JSON.stringify(obj)
  for (const key of FORBIDDEN_ACCOUNT_KEYS) {
    expect(text).not.toContain(`"${key}"`)
  }
}

function readDiskAuditEntries(auditPath: string): AdminAuditEntry[] {
  if (!existsSync(auditPath)) return []
  const raw = readFileSync(auditPath, 'utf8')
  const out: AdminAuditEntry[] = []
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (trimmed.length === 0) continue
    out.push(JSON.parse(trimmed) as AdminAuditEntry)
  }
  return out
}

function makePatchedD2s(
  baseBytes: Uint8Array,
  patch: { readonly gold?: number; readonly statpts?: number; readonly strength?: number },
): Uint8Array {
  const tables = getDefault113cItemDataTables()
  const decoded = readD2sSave113c(baseBytes, tables)
  const statpts = patch.statpts ?? decoded.attributes.statpts
  return writeD2sSave113c(
    {
      ...decoded,
      attributes: {
        ...decoded.attributes,
        gold: patch.gold ?? decoded.attributes.gold,
        strength: patch.strength ?? decoded.attributes.strength,
        statPts: statpts,
        statpts,
      },
    },
    tables,
  )
}

function rawDataToUint8(data: RawData): Uint8Array {
  if (Buffer.isBuffer(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice()
  }
  if (Array.isArray(data)) {
    const merged = Buffer.concat(data)
    return new Uint8Array(merged.buffer, merged.byteOffset, merged.byteLength).slice()
  }
  return new Uint8Array(data.slice(0))
}

/** Creates a real `RealmOnlineFlow` that also frames and records raw decompressed S2C packets. */
function createS2cSniffingFlow(
  baseUrl: string,
  opts?: { readonly onSocketClose?: (url: string, code: number, reason: string) => void },
): { readonly flow: RealmOnlineFlow; readonly s2cPackets: Uint8Array[] } {
  const s2cPackets: Uint8Array[] = []
  const WebSocketCtor: RealmWebSocketCtor = class SniffingWs implements RealmWebSocketLike {
    binaryType = 'arraybuffer'
    onopen: ((ev: unknown) => void) | null = null
    onmessage: ((ev: { readonly data: unknown }) => void) | null = null
    onerror: ((ev: unknown) => void) | null = null
    onclose: ((ev: { readonly code?: number; readonly reason?: string }) => void) | null = null
    private readonly ws: WebSocket
    private readonly framer: D2gsS2cFramer | null

    constructor(url: string, protocols?: string | string[]) {
      this.framer = url.endsWith('/ws/game') ? new D2gsS2cFramer() : null
      this.ws = protocols !== undefined ? new WebSocket(url, protocols) : new WebSocket(url)
      this.ws.on('open', () => {
        this.onopen?.({})
      })
      this.ws.on('message', (data: RawData, isBinary: boolean) => {
        if (isBinary) {
          const bytes = rawDataToUint8(data)
          if (this.framer !== null) {
            try {
              const frame = decodeRealmGameFrame(bytes)
              if (frame.frameType === RealmGameFrameType.DATA && frame.payload.byteLength > 0) {
                const packets = this.framer.push(frame.payload)
                for (const pkt of packets) {
                  s2cPackets.push(pkt.bytes.slice())
                }
              }
            } catch {
              // Ignore non-DATA / teardown chunks.
            }
          }
          const copy = new Uint8Array(bytes.byteLength)
          copy.set(bytes)
          this.onmessage?.({ data: copy.buffer })
        } else {
          const text = Buffer.from(rawDataToUint8(data)).toString('utf8')
          this.onmessage?.({ data: text })
        }
      })
      this.ws.on('error', (err: Error) => {
        this.onerror?.(err)
      })
      this.ws.on('close', (code: number, reasonBuf: Buffer) => {
        const reason = reasonBuf.toString('utf8')
        opts?.onSocketClose?.(url, code, reason)
        this.onclose?.({ code, reason })
      })
    }

    get readyState(): number {
      return this.ws.readyState
    }

    get bufferedAmount(): number {
      return this.ws.bufferedAmount
    }

    send(data: string | Uint8Array): void {
      this.ws.send(data)
    }

    close(code?: number, reason?: string): void {
      if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
        if (code !== undefined) this.ws.close(code, reason)
        else this.ws.close()
      }
    }
  }

  const flow = createRealmOnlineFlow({
    baseUrl,
    itemTables: getDefault113cItemDataTables(),
    WebSocketCtor,
    requestTimeoutMs: 15_000,
    wsConnectTimeoutMs: 15_000,
    gameHandshakeTimeoutMs: 15_000,
  })
  return { flow, s2cPackets }
}

/** Wraps `FileRealmStorage.locks` to record every lock mutation & verify zero unlock gaps. */
function createLockObservingStorage(inner: FileRealmStorage): {
  readonly storage: RealmStorage
  readonly events: Array<{
    readonly op: string
    readonly charName: string
    readonly stateAfter: string | null
    readonly deleted?: boolean
  }>
} {
  const events: Array<{
    readonly op: string
    readonly charName: string
    readonly stateAfter: string | null
    readonly deleted?: boolean
  }> = []
  const locks: RealmStorage['locks'] = {
    getCharLock: (charName) => inner.locks.getCharLock(charName),
    acquireCharLock: async (charName, input) => {
      const res = await inner.locks.acquireCharLock(charName, input)
      events.push({ op: 'acquire', charName: res.charName, stateAfter: res.state })
      return res
    },
    transitionCharLock: async (charName, expectedToken, nextState) => {
      const res = await inner.locks.transitionCharLock(charName, expectedToken, nextState)
      events.push({ op: 'transition', charName: res.charName, stateAfter: res.state })
      return res
    },
    setPendingAdminHold: async (charName, pending, adminHoldToken) => {
      const res = await inner.locks.setPendingAdminHold(charName, pending, adminHoldToken)
      events.push({
        op: pending ? 'arm_hold' : 'cancel_hold',
        charName: res.charName,
        stateAfter: res.state,
      })
      return res
    },
    releaseCharLock: async (charName, ownerToken) => {
      const deleted = await inner.locks.releaseCharLock(charName, ownerToken)
      const after: CharacterLockInfo | null = await inner.locks.getCharLock(charName)
      events.push({
        op: 'release',
        charName,
        stateAfter: after !== null ? after.state : null,
        deleted,
      })
      return deleted
    },
    listLocks: () => inner.locks.listLocks(),
    recoverStaleLocks: (bootId) => inner.locks.recoverStaleLocks(bootId),
  }
  return {
    storage: {
      accounts: inner.accounts,
      characters: inner.characters,
      locks,
      ladder: inner.ladder,
      sessions: inner.sessions,
      stats: inner.stats,
    },
    events,
  }
}

describe('Phase 6: Admin Management System v1', () => {
  let mainDir = ''
  let server!: RealmServerHandle
  let admin!: AdminServerHandle
  let lockEvents: Array<{
    readonly op: string
    readonly charName: string
    readonly stateAfter: string | null
    readonly deleted?: boolean
  }> = []
  const capturedLogLines: string[] = []
  const extraAdmins: AdminServerHandle[] = []
  const extraServers: RealmServerHandle[] = []
  const extraDirs: string[] = []
  const openFlows: RealmOnlineFlow[] = []
  const observedSecrets: string[] = [ADMIN_TOKEN]

  function adminFetch(
    path: string,
    init?: RequestInit & { readonly actor?: string; readonly skipAuth?: boolean },
  ): Promise<Response> {
    const headers = new Headers(init?.headers)
    if (!init?.skipAuth && !headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${ADMIN_TOKEN}`)
    }
    if (init?.actor !== undefined) {
      headers.set('X-Admin-Actor', init.actor)
    }
    return fetch(`${admin.url}${path}`, {
      ...init,
      headers,
    })
  }

  beforeAll(async () => {
    mainDir = makeTempRealmDir('d2realm-admin-main-')
    const fileStorage = new FileRealmStorage({
      dataDir: mainDir,
      tables: getDefault113cItemDataTables(),
    })
    await fileStorage.init('pre-boot')
    const observed = createLockObservingStorage(fileStorage)
    lockEvents = observed.events

    server = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir: mainDir,
      drlgBundleDir: DRLG_DIR,
      workerMode: 'inline',
      persistSessions: true,
      logLevel: 'info',
      logSink: (_entry, line) => {
        capturedLogLines.push(line)
      },
      scryptParams: FAST_SCRYPT_PARAMS,
      storageOverride: observed.storage,
      limits: {
        maxConnectionsPerIp: 64,
        rateLimit: {
          register: { maxRequests: 100, windowMs: 60_000, burst: 100 },
          login: { maxRequests: 100, windowMs: 60_000, burst: 100 },
          api: { maxRequests: 500, windowMs: 60_000, burst: 500 },
        },
      },
      admin: {
        enabled: true,
        host: '127.0.0.1',
        port: 0,
        token: ADMIN_TOKEN,
      },
    })
    expect(server.admin).not.toBeNull()
    admin = server.admin!
  }, 30_000)

  afterEach(async () => {
    while (openFlows.length > 0) {
      await openFlows.pop()!.close().catch(() => {})
    }
    for (const room of server.listRooms()) {
      await server.scheduler.endGame(room.gameId).catch(() => {})
    }
    while (extraAdmins.length > 0) {
      await extraAdmins.pop()!.close().catch(() => {})
    }
    while (extraServers.length > 0) {
      await extraServers.pop()!.close().catch(() => {})
    }
    while (extraDirs.length > 0) {
      removeTempRealmDir(extraDirs.pop()!)
    }
  }, 20_000)

  afterAll(async () => {
    if (server !== undefined) {
      await server.close()
    }
    removeTempRealmDir(mainDir)
  }, 20_000)

  it('enforces fail-closed token, loopback-only host bind, CLI parsing, security headers, zero-CDN UI, constant-time Bearer auth, and failed-auth 429', async () => {
    // Fail-closed on empty / whitespace token.
    await expect(startAdminServer(server, { token: '', port: 0 })).rejects.toThrow(/token/i)
    await expect(startAdminServer(server, { token: '   \t  ', port: 0 })).rejects.toThrow(/token/i)

    // Refuse non-loopback host unless allowNonLocalhostAdmin === true.
    await expect(
      startAdminServer(server, { host: '0.0.0.0', port: 0, token: ADMIN_TOKEN }),
    ).rejects.toThrow(/allowNonLocalhostAdmin/)
    await expect(
      startAdminServer(server, { host: '::', port: 0, token: ADMIN_TOKEN }),
    ).rejects.toThrow(/allowNonLocalhostAdmin/)
    await expect(
      startAdminServer(server, { host: '192.168.1.50', port: 0, token: ADMIN_TOKEN }),
    ).rejects.toThrow(/allowNonLocalhostAdmin/)

    // CLI / env parsing for admin options.
    const cliCfg = loadRealmServerConfigFromCli(
      ['--dev-no-tls', '--admin-host=127.0.0.1', '--admin-port=9095', '--admin-token=cli-tok-1'],
      {},
    )
    expect(cliCfg.admin).toMatchObject({
      enabled: true,
      host: '127.0.0.1',
      port: 9095,
      allowNonLocalhostAdmin: false,
      token: 'cli-tok-1',
    })
    const envCfg = loadRealmServerConfigFromCli(['--dev-no-tls'], {
      REALM_ADMIN_HOST: '0.0.0.0',
      REALM_ADMIN_PORT: '9096',
      REALM_ADMIN_TOKEN: 'env-tok-2',
      REALM_ADMIN_ALLOW_NON_LOCALHOST: 'true',
    })
    expect(envCfg.admin).toMatchObject({
      enabled: true,
      host: '0.0.0.0',
      port: 9096,
      allowNonLocalhostAdmin: true,
      token: 'env-tok-2',
    })

    // Redirects / and /admin -> /admin/ with security headers.
    const rRoot = await fetch(`${admin.url}/`, { redirect: 'manual' })
    expect(rRoot.status).toBe(302)
    expect(rRoot.headers.get('location')).toBe('/admin/')
    assertSecurityHeaders(rRoot)

    const rAdminNoSlash = await fetch(`${admin.url}/admin`, { redirect: 'manual' })
    expect(rAdminNoSlash.status).toBe(302)
    expect(rAdminNoSlash.headers.get('location')).toBe('/admin/')
    assertSecurityHeaders(rAdminNoSlash)

    const rFavicon = await fetch(`${admin.url}/favicon.ico`)
    expect(rFavicon.status).toBe(204)
    expect(rFavicon.headers.get('content-length')).toBeNull()
    assertSecurityHeaders(rFavicon)
    const rFaviconHead = await fetch(`${admin.url}/favicon.ico`, { method: 'HEAD' })
    expect(rFaviconHead.status).toBe(204)
    expect(rFaviconHead.headers.get('content-length')).toBeNull()
    assertSecurityHeaders(rFaviconHead)
    const rFaviconPost = await fetch(`${admin.url}/favicon.ico`, { method: 'POST' })
    expect(rFaviconPost.status).toBe(404)
    assertSecurityHeaders(rFaviconPost)

    // GET /admin/ serves self-contained dark HTML UI with zero external URLs or localStorage token.
    const uiRes = await fetch(`${admin.url}/admin/`)
    expect(uiRes.status).toBe(200)
    expect(uiRes.headers.get('content-type')).toContain('text/html')
    assertSecurityHeaders(uiRes)
    const html = await uiRes.text()
    expect(html).not.toMatch(/https?:\/\//i)
    expect(html).not.toContain('innerHTML')
    expect(html).toContain('sessionStorage')
    // localStorage is strictly allowlisted to UI language preference (LANG_STORAGE_KEY only).
    expect(html).toContain("LANG_STORAGE_KEY = 'd2realm_admin_lang'")
    const lsCalls = [...html.matchAll(/localStorage\.(getItem|setItem)\(([^)]*)\)/g)]
    expect(lsCalls.length).toBe(2)
    for (const m of lsCalls) {
      expect(m[2].split(',')[0]?.trim()).toBe('LANG_STORAGE_KEY')
    }
    expect(html.match(/localStorage/g)?.length).toBe(lsCalls.length)
    expect(html).not.toMatch(/localStorage\s*\[/i)
    expect(html).toContain('data-tab="status"')
    expect(html).toContain('data-tab="rooms"')
    expect(html).toContain('data-tab="players"')
    expect(html).toContain('data-tab="saves"')
    expect(html).toContain('data-tab="broadcast"')
    expect(html).toContain('data-tab="accounts"')
    expect(html).toContain('data-tab="audit"')
    // Bilingual ZH/EN toggle & i18n wiring.
    expect(html).toContain('id="lang-toggle-btn"')
    expect(html).toContain('id="auth-lang-toggle-btn"')
    expect(html).toContain('data-i18n=')
    expect(html).toContain('中 / EN')
    expect(html).toContain('EN / 中')
    expect(html).toContain('战网管理')
    // Mock room controls panel (pure frontend preview).
    expect(html).toContain('id="btn-load-mock-room"')
    expect(html).toContain('id="room-mock-card"')
    expect(html).toContain('id="mock-active-chips"')
    expect(html).toContain('id="mock-log-list"')
    expect(html).toContain('MOCK')
    expect(html).toContain('preset_cow_fiesta')
    expect(html).toContain('ctrl_pause')
    expect(html).toContain('boost_drop_rate')
    expect(html).toContain('fun_all_cows')
    expect(html).toContain('fun_all_diablos')
    // Issue #2202 Drain card & Force-Close room modal controls (SPEC_2202.md §§4.2–4.3).
    for (const requiredId of [
      'drain-control-card',
      'drain-status-badge',
      'drain-active-banner',
      'drain-reason-input',
      'drain-timeout-select',
      'drain-custom-timeout-input',
      'drain-broadcast-toggle',
      'btn-drain-enable',
      'btn-drain-update',
      'btn-drain-disable',
      'btn-room-force-close',
      'force-close-modal',
      'fc-reason-input',
      'fc-broadcast-toggle',
      'fc-broadcast-input',
      'fc-broadcast-byte-counter',
      'btn-fc-cancel',
      'btn-fc-ok',
    ]) {
      expect(html, `admin-ui.html missing id="${requiredId}"`).toContain(`id="${requiredId}"`)
    }
    expect(html).toContain('colspan="10"')
    // Inline script safety & syntax validity.
    const scriptMatches = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
    expect(scriptMatches.length).toBe(1)
    expect(scriptMatches[0]![1]!.trim()).toBe('')
    const inlineScript = scriptMatches[0]![2]!
    expect(inlineScript).not.toMatch(/\beval\s*\(/)
    expect(inlineScript).not.toMatch(/\bnew\s+Function\b/)
    expect(inlineScript).not.toMatch(/\bFunction\s*\(/)
    expect(inlineScript).not.toMatch(/\bwith\s*\(/)
    expect(inlineScript).not.toMatch(/\.constructor\b/)
    expect(inlineScript).not.toMatch(/\b__proto__\b/)
    expect(inlineScript).not.toContain('Object.defineProperty')
    expect(inlineScript).not.toMatch(/\bReflect\b/)
    expect(inlineScript).not.toMatch(/\bProxy\b/)
    expect(inlineScript).not.toContain('outerHTML')
    expect(inlineScript).not.toContain('insertAdjacentHTML')
    expect(inlineScript).not.toContain('document.write')
    const markupOnly = html
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    expect(markupOnly).not.toMatch(/\bon[a-z]+\s*=/i)
    // Verify embedded JS compiles cleanly (no syntax errors) using TypeScript's pure parser.
    const ts = await import('typescript')
    const parsed = ts.createSourceFile(
      'admin-ui-inline.js',
      inlineScript,
      ts.ScriptTarget.ES2020,
      true,
      ts.ScriptKind.JS,
    )
    const parseDiagnostics = (parsed as unknown as { parseDiagnostics?: readonly unknown[] })
      .parseDiagnostics
    expect(Array.isArray(parseDiagnostics)).toBe(true)
    expect(parseDiagnostics).toHaveLength(0)

    // Verify full symmetric ZH/EN I18N keys for Drain & Force-Close controls (SPEC_2202.md §4.4).
    const i18nMaps: Record<'en' | 'zh', Map<string, string>> = {
      en: new Map<string, string>(),
      zh: new Map<string, string>(),
    }
    const visitI18n = (node: import('typescript').Node): void => {
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.name.text === 'I18N' &&
        node.initializer !== undefined &&
        ts.isObjectLiteralExpression(node.initializer)
      ) {
        for (const langProp of node.initializer.properties) {
          if (
            ts.isPropertyAssignment(langProp) &&
            ts.isIdentifier(langProp.name) &&
            (langProp.name.text === 'en' || langProp.name.text === 'zh') &&
            ts.isObjectLiteralExpression(langProp.initializer)
          ) {
            const target = i18nMaps[langProp.name.text]
            for (const kv of langProp.initializer.properties) {
              if (
                ts.isPropertyAssignment(kv) &&
                (ts.isStringLiteral(kv.name) || ts.isIdentifier(kv.name)) &&
                ts.isStringLiteral(kv.initializer)
              ) {
                target.set(kv.name.text, kv.initializer.text)
              }
            }
          }
        }
      }
      ts.forEachChild(node, visitI18n)
    }
    visitI18n(parsed)
    const enKeys = [...i18nMaps.en.keys()].sort()
    const zhKeys = [...i18nMaps.zh.keys()].sort()
    expect(enKeys.length).toBeGreaterThan(500)
    expect(zhKeys).toEqual(enKeys)
    for (const key of [
      'conn.draining',
      'status.stateOk',
      'status.stateDraining',
      'status.stateShuttingDown',
      'rooms.forceCloseBtn',
      'rooms.forceCloseTitle',
      'rooms.forceCloseWarnNormal',
      'rooms.forceCloseWarnSandbox',
      'rooms.forceCloseReasonLabel',
      'rooms.forceCloseReasonDefault',
      'rooms.forceCloseBroadcastToggle',
      'rooms.forceCloseBroadcastPh',
      'rooms.forceCloseConfirmOk',
      'rooms.forceCloseSuccess',
      'rooms.forceCloseMockToast',
    ]) {
      expect(i18nMaps.en.get(key)?.trim().length ?? 0, `I18N.en["${key}"]`).toBeGreaterThan(0)
      expect(i18nMaps.zh.get(key)?.trim().length ?? 0, `I18N.zh["${key}"]`).toBeGreaterThan(0)
    }
    const enDrainKeys = enKeys.filter((k) => k.startsWith('drain.'))
    const zhDrainKeys = zhKeys.filter((k) => k.startsWith('drain.'))
    expect(enDrainKeys.length).toBeGreaterThanOrEqual(10)
    expect(zhDrainKeys).toEqual(enDrainKeys)
    // Every data-i18n* attribute in HTML must resolve in both I18N.en and I18N.zh.
    for (const m of markupOnly.matchAll(/data-i18n(?:-[a-z]+)?="([^"]+)"/g)) {
      const k = m[1]!
      expect(i18nMaps.en.has(k), `missing I18N.en["${k}"]`).toBe(true)
      expect(i18nMaps.zh.has(k), `missing I18N.zh["${k}"]`).toBe(true)
    }

    // /admin/api/** rejects missing, wrong, and ?token= query string with 401 + WWW-Authenticate.
    const noAuth = await fetch(`${admin.url}/admin/api/status`)
    expect(noAuth.status).toBe(401)
    expect(noAuth.headers.get('www-authenticate')).toBe('Bearer')
    assertSecurityHeaders(noAuth)
    expect(await noAuth.json()).toEqual({
      ok: false,
      code: 'UNAUTHENTICATED',
      message: 'Unauthorized',
    })

    const wrongAuth = await fetch(`${admin.url}/admin/api/status`, {
      headers: { Authorization: 'Bearer wrong-short' },
    })
    expect(wrongAuth.status).toBe(401)
    expect(wrongAuth.headers.get('www-authenticate')).toBe('Bearer')
    assertSecurityHeaders(wrongAuth)

    const queryTok = await fetch(
      `${admin.url}/admin/api/status?token=${encodeURIComponent(ADMIN_TOKEN)}`,
    )
    expect(queryTok.status).toBe(401)
    assertSecurityHeaders(queryTok)

    // Dot-segment & encoded slash/NUL path traversal rejection -> 400 (raw httpRequest avoids WHATWG URL normalization).
    for (const badPath of [
      '/admin/api/saves/%2e%2e',
      '/admin/api/saves/../status',
      '/admin/api/saves/..%2ffoo',
      '/admin/api/saves/bad%00char',
    ]) {
      const travRes = await rawHttpGet(admin.port, badPath, ADMIN_TOKEN)
      expect(travRes.status).toBe(400)
      expect(travRes.headers['content-security-policy']).toBe(
        ADMIN_SECURITY_HEADERS['Content-Security-Policy'],
      )
      expect(travRes.headers['x-content-type-options']).toBe('nosniff')
      expect(travRes.headers['access-control-allow-origin']).toBeUndefined()
    }

    // Non-integer gameId -> 400; missing room -> 404.
    expect((await adminFetch('/admin/api/rooms/abc')).status).toBe(400)
    expect((await adminFetch('/admin/api/rooms/99999')).status).toBe(404)

    // Dedicated admin listener verifies brute-force failed-auth rate limit (429).
    const rlAdmin = await startAdminServer(server, {
      host: '127.0.0.1',
      port: 0,
      token: ADMIN_TOKEN,
      maxFailedAuthPerMinute: 2,
    })
    extraAdmins.push(rlAdmin)
    expect(
      (await fetch(`${rlAdmin.url}/admin/api/status`, { headers: { Authorization: 'Bearer bad1' } }))
        .status,
    ).toBe(401)
    expect(
      (await fetch(`${rlAdmin.url}/admin/api/status`, { headers: { Authorization: 'Bearer bad2' } }))
        .status,
    ).toBe(401)
    const blocked = await fetch(`${rlAdmin.url}/admin/api/status`, {
      headers: { Authorization: 'Bearer bad3' },
    })
    expect(blocked.status).toBe(429)
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThanOrEqual(1)
    assertSecurityHeaders(blocked)

    // Startup logs must NEVER include the admin token!
    expect(capturedLogLines.join('\n')).not.toContain(ADMIN_TOKEN)
  })

  it('lists rooms/room detail/online players and kicks player with save-on-leave + durable audit entry', async () => {
    const flow = createTestRealmFlow(server.url)
    openFlows.push(flow)
    await flow.createAccount('kickacct', 'PassKick123!')
    await flow.login('kickacct', 'PassKick123!')
    await flow.enterRealm()
    await flow.createCharacter({ name: 'KickSorc', classId: 1, expansion: true, ladder: true })
    const seeded = await seedCharacterAttributes(server, 'KickSorc', { statpts: 5, gold: 420 })
    await flow.selectCharacter('KickSorc')
    await flow.createGame({ name: 'KickRoom', difficulty: 0 })
    const adapter = await flow.joinGame('KickRoom')

    await waitUntil(() => server.listRooms().some((r) => r.name === 'KickRoom' && r.playerCount === 1))

    // GET /admin/api/rooms
    const roomsRes = await adminFetch('/admin/api/rooms')
    expect(roomsRes.status).toBe(200)
    assertSecurityHeaders(roomsRes)
    const roomsBody = (await roomsRes.json()) as {
      readonly ok: true
      readonly rooms: readonly Record<string, unknown>[]
    }
    const room = roomsBody.rooms.find((r) => r.name === 'KickRoom')
    expect(room).toBeDefined()
    expect(room).toMatchObject({
      name: 'KickRoom',
      difficulty: 0,
      expansion: true,
      hardcore: false,
      ladder: true,
      playerCount: 1,
      maxPlayers: 8,
      hasPassword: false,
      workerId: 0,
    })
    const gameId = room!.gameId as number
    expect(room!.id).toBe(gameId)
    expect(typeof room!.uptimeSec).toBe('number')
    expect(typeof room!.tickAvgMs).toBe('number')
    expect(typeof room!.tickP99Ms).toBe('number')

    // GET /admin/api/rooms/:gameId
    const detailRes = await adminFetch(`/admin/api/rooms/${gameId}`)
    expect(detailRes.status).toBe(200)
    const detailBody = (await detailRes.json()) as {
      readonly ok: true
      readonly room: { readonly gameId: number; readonly players: readonly Record<string, unknown>[] }
    }
    expect(detailBody.room.gameId).toBe(gameId)
    expect(detailBody.room.players.length).toBe(1)
    expect(detailBody.room.players[0]).toMatchObject({
      charName: 'KickSorc',
      accountName: 'kickacct',
      classId: 1,
      level: 1,
      areaId: 1,
    })
    expect(typeof detailBody.room.players[0]!.rttMs).toBe('number')

    // GET /admin/api/players
    const playersRes = await adminFetch('/admin/api/players')
    expect(playersRes.status).toBe(200)
    const playersBody = (await playersRes.json()) as {
      readonly ok: true
      readonly players: readonly Record<string, unknown>[]
    }
    expect(playersBody.players.some((p) => p.charName === 'KickSorc' && p.classId === 1)).toBe(true)

    // Spend 1 stat point before kick (awaiting S2C StatSet confirm) so we prove kernel #10003 saves BEFORE removal!
    await spendOneStrengthAndWait(server, 'KickSorc', adapter, seeded.initialStatPts - 1)

    // POST /admin/api/players/:charName/kick
    const kickRes = await adminFetch('/admin/api/players/KickSorc/kick', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      actor: 'op-lead@realm',
      body: JSON.stringify({ reason: 'Scheduled reboot' }),
    })
    expect(kickRes.status).toBe(200)
    expect(await kickRes.json()).toMatchObject({
      ok: true,
      charName: 'KickSorc',
      kicked: true,
      reason: 'Scheduled reboot',
    })

    // Audit entry MUST already be flushed on disk BEFORE the HTTP response resolved!
    // Unforgeable actor is bound strictly to authenticated principal ('legacy-admin'), ignoring spoofed X-Admin-Actor.
    const diskEntries = readDiskAuditEntries(admin.auditLog.filePath)
    const last = diskEntries[diskEntries.length - 1]!
    expect(last).toMatchObject({
      actor: 'legacy-admin',
      role: 'superadmin',
      method: 'POST',
      path: '/admin/api/players/KickSorc/kick',
      ok: true,
      statusCode: 200,
    })

    // Lock released & modified stat persisted!
    expect(await server.storage.locks.getCharLock('KickSorc')).toBeNull()
    const saved = await server.storage.characters.get('KickSorc')
    const decoded = readD2sSave113c(saved!.d2sBytes, getDefault113cItemDataTables())
    expect(decoded.attributes.strength).toBe(seeded.initialStrength + 1)
    expect(decoded.attributes.statpts).toBe(seeded.initialStatPts - 1)

    // Kicking an offline player returns 404 PLAYER_NOT_ONLINE and is ALSO audited!
    const kickOffline = await adminFetch('/admin/api/players/KickSorc/kick', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'Already gone' }),
    })
    expect(kickOffline.status).toBe(404)
    expect(await kickOffline.json()).toMatchObject({ ok: false, code: 'PLAYER_NOT_ONLINE' })
    const afterOffline = readDiskAuditEntries(admin.auditLog.filePath)
    expect(afterOffline[afterOffline.length - 1]).toMatchObject({
      method: 'POST',
      path: '/admin/api/players/KickSorc/kick',
      ok: false,
      statusCode: 404,
    })
  }, 25_000)

  it('enforces save summary/export, 32 KiB cap (413), corrupt reject before kick (400), 409 CHAR_ONLINE, TOCTOU-free kickFirst import & rollback, and raw binary import', async () => {
    const tables = getDefault113cItemDataTables()
    const flow = createTestRealmFlow(server.url)
    openFlows.push(flow)
    await flow.createAccount('saveacct', 'PassSave123!')
    await flow.login('saveacct', 'PassSave123!')
    await flow.enterRealm()
    await flow.createCharacter({ name: 'SavePal', classId: 3, expansion: true, ladder: true })
    await seedCharacterAttributes(server, 'SavePal', { gold: 111, statpts: 2 })
    await flow.selectCharacter('SavePal')

    // Summary & raw .d2s export while offline.
    const sumOffline = await adminFetch('/admin/api/saves/SavePal')
    expect(sumOffline.status).toBe(200)
    const sumBody = (await sumOffline.json()) as Record<string, unknown>
    expect(sumBody).toMatchObject({
      ok: true,
      locked: false,
      lock: null,
      validChecksum: true,
      validStructure: true,
    })
    expect(sumBody.sizeBytes as number).toBeGreaterThanOrEqual(0x2fd)
    expect(sumBody.backupCount as number).toBeGreaterThanOrEqual(1)

    const expRes = await adminFetch('/admin/api/saves/SavePal/export')
    expect(expRes.status).toBe(200)
    assertSecurityHeaders(expRes)
    expect(expRes.headers.get('content-type')).toBe('application/octet-stream')
    expect(expRes.headers.get('content-disposition')).toBe('attachment; filename="SavePal.d2s"')
    const exportedBytes = new Uint8Array(await expRes.arrayBuffer())
    expect(verifyD2sChecksum(exportedBytes)).toBe(true)
    expect(readD2sSave113c(exportedBytes, tables).attributes.gold).toBe(111)

    // Prepare valid replacement saves (gold=777 for JSON kickFirst import, gold=888 for binary import).
    const gold777Bytes = makePatchedD2s(exportedBytes, { gold: 777, statpts: 9 })
    const gold777B64 = Buffer.from(gold777Bytes).toString('base64')
    const gold888Bytes = makePatchedD2s(exportedBytes, { gold: 888, statpts: 12 })
    // Record a distinctive slice to assert raw base64 never lands in audit log.
    observedSecrets.push(gold777B64.slice(0, 64))

    // Put SavePal online in a full-DRLG room.
    await flow.createGame({ name: 'SaveRoom', difficulty: 0 })
    await flow.joinGame('SaveRoom')
    await waitUntil(async () => (await server.storage.locks.getCharLock('SavePal'))?.state === 'ingame')

    // Summary while online shows lock metadata WITHOUT leaking lockToken!
    const sumOnline = await (await adminFetch('/admin/api/saves/SavePal')).json()
    expect(sumOnline).toMatchObject({ ok: true, locked: true, lock: { state: 'ingame' } })
    expect(JSON.stringify(sumOnline)).not.toContain('lockToken')

    // 1. Import WITHOUT kickFirst while online -> 409 CHAR_ONLINE, save untouched!
    const conflictImport = await adminFetch('/admin/api/saves/SavePal/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ d2sBase64: gold777B64 }),
    })
    expect(conflictImport.status).toBe(409)
    expect(await conflictImport.json()).toMatchObject({ ok: false, code: 'CHAR_ONLINE' })
    expect(readD2sSave113c((await server.storage.characters.get('SavePal'))!.d2sBytes, tables).attributes.gold).toBe(111)

    // 2. Rollback WITHOUT kickFirst while online -> 409 CHAR_ONLINE!
    const backupsRes1 = (await (await adminFetch('/admin/api/saves/SavePal/backups')).json()) as {
      readonly ok: true
      readonly backups: readonly { readonly versionId: string }[]
    }
    expect(backupsRes1.backups.length).toBeGreaterThanOrEqual(1)
    const conflictRollback = await adminFetch('/admin/api/saves/SavePal/rollback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ versionId: backupsRes1.backups[0]!.versionId }),
    })
    expect(conflictRollback.status).toBe(409)
    expect(await conflictRollback.json()).toMatchObject({ ok: false, code: 'CHAR_ONLINE' })

    // 3. Corrupt .d2s WITH kickFirst: true -> 400 CORRUPT_SAVE WITHOUT kicking online player!
    const badBytes = exportedBytes.slice()
    badBytes[0x30] = (badBytes[0x30]! ^ 0xff) & 0xff // invalidates rotating checksum
    const corruptRes = await adminFetch('/admin/api/saves/SavePal/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ d2sBase64: Buffer.from(badBytes).toString('base64'), kickFirst: true }),
    })
    expect(corruptRes.status).toBe(400)
    expect(await corruptRes.json()).toMatchObject({ ok: false, code: 'CORRUPT_SAVE' })
    expect(server.listOnlinePlayers().some((p) => p.charName === 'SavePal')).toBe(true)
    expect((await server.storage.locks.getCharLock('SavePal'))?.state).toBe('ingame')

    // Missing backup WITH kickFirst: true -> 404 BACKUP_NOT_FOUND WITHOUT kicking online player!
    const missingBkRes = await adminFetch('/admin/api/saves/SavePal/rollback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ versionId: '000000000000001-000001-missing.d2s', kickFirst: true }),
    })
    expect(missingBkRes.status).toBe(404)
    expect(server.listOnlinePlayers().some((p) => p.charName === 'SavePal')).toBe(true)

    // 4. > 32 KiB body -> 413 PAYLOAD_TOO_LARGE (and player stays online!).
    const oversized = Buffer.alloc(33 * 1024, 0x41)
    const tooBigRes = await adminFetch('/admin/api/saves/SavePal/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: oversized,
    })
    expect(tooBigRes.status).toBe(413)
    expect(await tooBigRes.json()).toMatchObject({ ok: false, code: 'PAYLOAD_TOO_LARGE' })
    expect(server.listOnlinePlayers().some((p) => p.charName === 'SavePal')).toBe(true)

    // 5. Valid import WITH { kickFirst: true } while online: atomic pendingAdminHold -> admin_maintenance!
    lockEvents.length = 0
    // Login a second session to verify a concurrent join attempt during kickFirst never sneaks in.
    const raceLoginRes = await fetch(`${server.url}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'saveacct', password: 'PassSave123!' }),
    })
    const raceToken = ((await raceLoginRes.json()) as { readonly sessionToken: string }).sessionToken
    const importPromise = adminFetch('/admin/api/saves/SavePal/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ d2sBase64: gold777B64, kickFirst: true, reason: 'Support restore' }),
    })
    // Race a join request immediately against the in-flight kickFirst handoff.
    const raceJoinPromise = fetch(`${server.url}/api/v1/games/SaveRoom/join`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${raceToken}`,
      },
      body: JSON.stringify({ charName: 'SavePal' }),
    })
    const [impRes, raceJoinRes] = await Promise.all([importPromise, raceJoinPromise])
    expect(impRes.status).toBe(200)
    const impBody = (await impRes.json()) as {
      readonly ok: true
      readonly kicked: boolean
      readonly backupVersionId: string | null
      readonly sha256: string
    }
    expect(impBody.ok).toBe(true)
    expect(impBody.kicked).toBe(true)
    expect(impBody.backupVersionId).not.toBeNull()
    expect(impBody.sha256).toMatch(/^[0-9a-f]{64}$/)

    // Assert ZERO unlock gap in recorded lock events: arm_hold -> release(deleted=false, stateAfter='admin_maintenance') -> release(deleted=true, stateAfter=null)!
    const palEvents = lockEvents.filter((e) => e.charName === 'SavePal')
    const armIdx = palEvents.findIndex((e) => e.op === 'arm_hold' && e.stateAfter === 'ingame')
    const handoffIdx = palEvents.findIndex(
      (e, idx) => idx > armIdx && e.op === 'release' && e.deleted === false && e.stateAfter === 'admin_maintenance',
    )
    const finalReleaseIdx = palEvents.findIndex(
      (e, idx) => idx > handoffIdx && e.op === 'release' && e.deleted === true && e.stateAfter === null,
    )
    expect(armIdx).toBeGreaterThanOrEqual(0)
    expect(handoffIdx).toBeGreaterThan(armIdx)
    expect(finalReleaseIdx).toBeGreaterThan(handoffIdx)
    for (let i = armIdx; i < finalReleaseIdx; i++) {
      expect(palEvents[i]!.stateAfter).not.toBeNull()
    }

    // If the raced join happened AFTER finalRelease, cancel it cleanly; if during hold it was 409!
    if (raceJoinRes.status === 200) {
      await server.kickPlayer('SavePal', 'Cleanup post-import race')
    } else {
      expect(raceJoinRes.status).toBe(409)
    }

    // Lock is released and live save has gold=777, statpts=9!
    expect(await server.storage.locks.getCharLock('SavePal')).toBeNull()
    const afterImport = readD2sSave113c(
      (await server.storage.characters.get('SavePal'))!.d2sBytes,
      tables,
    )
    expect(afterImport.attributes.gold).toBe(777)
    expect(afterImport.attributes.statpts).toBe(9)

    // Rejoin game, spend 1 stat point -> confirms imported statpts=9 loaded cleanly in kernel!
    const rejoinFlow = createTestRealmFlow(server.url)
    openFlows.push(rejoinFlow)
    await rejoinFlow.login('saveacct', 'PassSave123!')
    await rejoinFlow.enterRealm()
    await rejoinFlow.selectCharacter('SavePal')
    const adapter2 = await rejoinFlow.joinGame('SaveRoom')
    await spendOneStrengthAndWait(server, 'SavePal', adapter2, 8)

    // 6. Rollback WITH { kickFirst: true } while online -> restores prior gold=111 backup!
    const preImportBackupId = impBody.backupVersionId!
    const rbRes = await adminFetch('/admin/api/saves/SavePal/rollback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ versionId: preImportBackupId, kickFirst: true }),
    })
    expect(rbRes.status).toBe(200)
    expect(await rbRes.json()).toMatchObject({
      ok: true,
      charName: 'SavePal',
      restoredVersionId: preImportBackupId,
      kicked: true,
    })
    expect(await server.storage.locks.getCharLock('SavePal')).toBeNull()
    const afterRb = readD2sSave113c(
      (await server.storage.characters.get('SavePal'))!.d2sBytes,
      tables,
    )
    expect(afterRb.attributes.gold).toBe(111)
    expect(afterRb.attributes.statpts).toBe(2)

    // Verify the kick during rollback saved statpts=8 (9 - 1) in a backup snapshot, proving imported stats ran in kernel!
    const backupsAfterRb = (await (await adminFetch('/admin/api/saves/SavePal/backups')).json()) as {
      readonly ok: true
      readonly backups: readonly { readonly versionId: string; readonly reason: string }[]
    }
    const preRollbackBk = backupsAfterRb.backups.find((b) => b.reason === 'pre_rollback')
    expect(preRollbackBk).toBeDefined()
    const preRollbackBytes = await server.storage.characters.readBackup(
      'SavePal',
      preRollbackBk!.versionId,
    )
    const preRollbackDecoded = readD2sSave113c(preRollbackBytes, tables)
    expect(preRollbackDecoded.attributes.gold).toBe(777)
    expect(preRollbackDecoded.attributes.statpts).toBe(8)

    // 7. Raw application/octet-stream import also succeeds cleanly!
    const rawImpRes = await adminFetch('/admin/api/saves/SavePal/import?reason=raw-upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: Buffer.from(gold888Bytes),
    })
    expect(rawImpRes.status).toBe(200)
    expect(await rawImpRes.json()).toMatchObject({
      ok: true,
      charName: 'SavePal',
      kicked: false,
      sizeBytes: gold888Bytes.byteLength,
    })
    expect(readD2sSave113c((await server.storage.characters.get('SavePal'))!.d2sBytes, tables).attributes.gold).toBe(888)
  }, 30_000)

  it('delivers room (exact real-DLL S2C 0x26 bytes, isolated to target room), channel, and global broadcasts', async () => {
    const fixture = JSON.parse(readFileSync(BROADCAST_FIXTURE_PATH, 'utf8')) as {
      readonly cases: readonly {
        readonly chatType: number
        readonly color: number
        readonly senderName: string
        readonly message: string
        readonly apiReturnLen: number
        readonly wireHex: string
      }[]
    }
    const oracleCase = fixture.cases[0]!
    const expectedHex = oracleCase.wireHex.slice(0, oracleCase.apiReturnLen * 2)

    const s1 = createS2cSniffingFlow(server.url)
    const s2 = createS2cSniffingFlow(server.url)
    openFlows.push(s1.flow, s2.flow)

    await s1.flow.createAccount('bcacct1', 'PassBc123!')
    await s2.flow.createAccount('bcacct2', 'PassBc123!')
    await s1.flow.login('bcacct1', 'PassBc123!')
    await s2.flow.login('bcacct2', 'PassBc123!')
    await s1.flow.enterRealm()
    await s2.flow.enterRealm()
    await s1.flow.createCharacter({ name: 'BcAmazon', classId: 0 })
    await s2.flow.createCharacter({ name: 'BcBarb', classId: 4 })
    await s1.flow.selectCharacter('BcAmazon')
    await s2.flow.selectCharacter('BcBarb')

    const chat1: ChatEvent[] = []
    const chat2: ChatEvent[] = []
    s1.flow.onChatEvent((e) => chat1.push(e))
    s2.flow.onChatEvent((e) => chat2.push(e))
    await s1.flow.enterChat()
    await s2.flow.enterChat()
    await s2.flow.sendChat('/join Trade')
    await waitUntil(() => chat2.some((e) => e.kind === 'channel' && e.text === 'Trade'))

    await s1.flow.createGame({ name: 'BcRoomOne', difficulty: 0 })
    await s2.flow.createGame({ name: 'BcRoomTwo', difficulty: 0 })
    await s1.flow.joinGame('BcRoomOne')
    await s2.flow.joinGame('BcRoomTwo')
    await waitUntil(() => server.listOnlinePlayers().length === 2)

    const room1 = server.listRooms().find((r) => r.name === 'BcRoomOne')!
    const room2 = server.listRooms().find((r) => r.name === 'BcRoomTwo')!
    expect(room1.gameId).not.toBe(room2.gameId)

    // 1. Room broadcast -> exact oracle S2C 0x26 bytes ONLY in room1!
    s1.s2cPackets.length = 0
    s2.s2cPackets.length = 0
    const roomBc = await adminFetch('/admin/api/broadcast', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scope: 'room',
        gameId: room1.gameId,
        message: oracleCase.message,
        color: oracleCase.color,
        chatType: oracleCase.chatType,
        senderName: oracleCase.senderName,
      }),
    })
    expect(roomBc.status).toBe(200)
    expect(await roomBc.json()).toMatchObject({
      ok: true,
      scope: 'room',
      deliveredInGame: 1,
      deliveredChat: 0,
    })
    await waitUntil(() => s1.s2cPackets.some((p) => p[0] === 0x26))
    const p1 = s1.s2cPackets.find((p) => p[0] === 0x26)!
    expect(Buffer.from(p1).toString('hex')).toBe(expectedHex)
    await new Promise<void>((res) => setTimeout(res, 100))
    expect(s2.s2cPackets.some((p) => p[0] === 0x26)).toBe(false)

    // 2. Channel broadcast -> delivered ONLY to Trade channel!
    const chBc = await adminFetch('/admin/api/broadcast', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scope: 'channel',
        channel: 'Trade',
        message: 'Trade channel alert!',
      }),
    })
    expect(chBc.status).toBe(200)
    expect(await chBc.json()).toMatchObject({
      ok: true,
      scope: 'channel',
      deliveredInGame: 0,
      deliveredChat: 1,
    })
    await waitUntil(() => chat2.some((e) => e.kind === 'broadcast' && e.text === 'Trade channel alert!'))
    await new Promise<void>((res) => setTimeout(res, 80))
    expect(chat1.some((e) => e.kind === 'broadcast' && e.text === 'Trade channel alert!')).toBe(false)

    // 3. Global broadcast -> delivered to BOTH rooms (S2C 0x26) AND BOTH chat clients!
    s1.s2cPackets.length = 0
    s2.s2cPackets.length = 0
    const globBc = await adminFetch('/admin/api/broadcast', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scope: 'global',
        message: 'Global shutdown notice',
      }),
    })
    expect(globBc.status).toBe(200)
    expect(await globBc.json()).toMatchObject({
      ok: true,
      scope: 'global',
      deliveredInGame: 2,
      deliveredChat: 2,
    })
    await waitUntil(() => s1.s2cPackets.some((p) => p[0] === 0x26))
    await waitUntil(() => s2.s2cPackets.some((p) => p[0] === 0x26))
    await waitUntil(() => chat1.some((e) => e.kind === 'broadcast' && e.text === 'Global shutdown notice'))
    await waitUntil(() => chat2.some((e) => e.kind === 'broadcast' && e.text === 'Global shutdown notice'))

    // Verify default chatType=4, color=4, senderName='Server' wire header on global S2C 0x26.
    const gPkt = s2.s2cPackets.find((p) => p[0] === 0x26)!
    const expectedGlobal = Buffer.concat([
      Buffer.from([0x26, 0x04, 0x00, 0x02, 0, 0, 0, 0, 0x04, 0x00]),
      Buffer.from('Server\0Global shutdown notice\0', 'utf8'),
    ])
    expect(Buffer.from(gPkt).equals(expectedGlobal)).toBe(true)

    // Validation rejects invalid scope, empty/control message, missing room gameId.
    expect(
      (
        await adminFetch('/admin/api/broadcast', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ scope: 'room', message: 'missing gameId' }),
        })
      ).status,
    ).toBe(400)
    expect(
      (
        await adminFetch('/admin/api/broadcast', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ scope: 'global', message: 'bad\x00nul' }),
        })
      ).status,
    ).toBe(400)
  }, 30_000)

  it('manages accounts without leaking password hashes, resets legacy xsha1 password to case-sensitive scrypt-v1, and bans (kicks + closes chat + revokes bearer & join tokens) + unbans', async () => {
    // Seed a legacy PvPGN xsha1-v1 account directly in storage (case-insensitive login).
    await server.storage.accounts.create({
      username: 'legacyBob',
      passwordHash: { scheme: 'xsha1-v1', hex: formatPvpgnPasshash1('OldLegacyPass') },
      banned: false,
      createdAt: Date.now() - 10_000,
    })

    // Login #1 with mixed case -> upgrades to scrypt-v1 with caseInsensitiveLegacy: true!
    const oldLoginRes = await fetch(`${server.url}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'legacyBob', password: 'OLDLEGACYPASS' }),
    })
    expect(oldLoginRes.status).toBe(200)
    const oldLogin = (await oldLoginRes.json()) as {
      readonly sessionToken: string
      readonly upgradedFromLegacyHash?: boolean
    }
    expect(oldLogin.upgradedFromLegacyHash).toBe(true)
    const upgradedRec = await server.storage.accounts.getByUsername('legacyBob')
    expect(upgradedRec?.passwordHash.scheme).toBe('scrypt-v1')
    if (upgradedRec?.passwordHash.scheme === 'scrypt-v1') {
      expect(upgradedRec.passwordHash.caseInsensitiveLegacy).toBe(true)
    }

    // Open /ws/chat on legacyBob so reset-password must disconnect it too.
    let resetChatClosed = false
    const bobFlow = createTestRealmFlow(server.url, {
      onSocketClose: (u) => {
        if (u.endsWith('/ws/chat')) resetChatClosed = true
      },
    })
    openFlows.push(bobFlow)
    await bobFlow.login('legacyBob', 'oldlegacypass') // still case-insensitive pre-reset
    await bobFlow.enterChat()

    // Search & detail must NEVER leak passwordHash / passhash1 / saltHex / hashHex!
    const searchRes = await adminFetch('/admin/api/accounts?q=legacy&limit=10&offset=0')
    expect(searchRes.status).toBe(200)
    const searchBody = (await searchRes.json()) as {
      readonly ok: true
      readonly total: number
      readonly accounts: readonly { readonly username: string }[]
    }
    expect(searchBody.total).toBe(1)
    expect(searchBody.accounts[0]!.username).toBe('legacyBob')
    assertNoPasswordHashFields(searchBody)

    const detailRes = await adminFetch('/admin/api/accounts/legacyBob')
    expect(detailRes.status).toBe(200)
    const detailBody = (await detailRes.json()) as Record<string, unknown>
    expect(detailBody.ok).toBe(true)
    expect((detailBody.account as { readonly username: string }).username).toBe('legacyBob')
    expect(detailBody.chatConnected).toBe(true)
    expect(Array.isArray(detailBody.activeSessions)).toBe(true)
    expect((detailBody.activeSessions as unknown[]).length).toBeGreaterThanOrEqual(1)
    // Never leak password hash OR raw session bearer tokens!
    assertNoPasswordHashFields(detailBody)
    expect(JSON.stringify(detailBody)).not.toContain(oldLogin.sessionToken)

    // POST /admin/api/accounts/legacyBob/reset-password
    const newSecretPw = 'NewExactCasePw#77!'
    observedSecrets.push(newSecretPw)
    const resetRes = await adminFetch('/admin/api/accounts/legacyBob/reset-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ newPassword: newSecretPw }),
    })
    expect(resetRes.status).toBe(200)
    const resetBody = (await resetRes.json()) as {
      readonly ok: true
      readonly closedChatSockets: number
    }
    expect(resetBody.closedChatSockets).toBe(1)
    assertNoPasswordHashFields(resetBody)

    // Old bearer token revoked (401), /ws/chat closed!
    await waitUntil(() => resetChatClosed)
    const oldMe = await fetch(`${server.url}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${oldLogin.sessionToken}` },
    })
    expect(oldMe.status).toBe(401)

    // Stored hash cleared caseInsensitiveLegacy: false!
    const afterResetRec = await server.storage.accounts.getByUsername('legacyBob')
    expect(afterResetRec?.passwordHash.scheme).toBe('scrypt-v1')
    if (afterResetRec?.passwordHash.scheme === 'scrypt-v1') {
      expect(afterResetRec.passwordHash.caseInsensitiveLegacy).toBe(false)
    }

    // Wrong case fails login; exact case succeeds!
    const wrongCase = await fetch(`${server.url}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'legacyBob', password: newSecretPw.toLowerCase() }),
    })
    expect(wrongCase.status).toBe(401)
    const exactCase = await fetch(`${server.url}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'legacyBob', password: newSecretPw }),
    })
    expect(exactCase.status).toBe(200)
    const liveBearer = ((await exactCase.json()) as { readonly sessionToken: string }).sessionToken

    // Connect /ws/chat, join full-DRLG room with char #1, AND hold a pending join ticket on char #2!
    let banChatClosed = false
    let banGameClosed = false
    const banFlow = createTestRealmFlow(server.url, {
      onSocketClose: (u) => {
        if (u.endsWith('/ws/chat')) banChatClosed = true
        if (u.endsWith('/ws/game')) banGameClosed = true
      },
    })
    openFlows.push(banFlow)
    await banFlow.login('legacyBob', newSecretPw)
    await banFlow.enterRealm()
    await banFlow.createCharacter({ name: 'BobNecro', classId: 2 })
    await banFlow.createCharacter({ name: 'BobDruid', classId: 5 })
    const seededNecro = await seedCharacterAttributes(server, 'BobNecro', { statpts: 3 })
    await banFlow.selectCharacter('BobNecro')
    await banFlow.enterChat()
    await banFlow.createGame({ name: 'BobRoom', difficulty: 0 })
    const adapter = await banFlow.joinGame('BobRoom')
    await spendOneStrengthAndWait(server, 'BobNecro', adapter, seededNecro.initialStatPts - 1)

    // Mint pending join token for BobDruid (unconsumed) to assert ban revokes it too!
    const pendingJoinRes = await fetch(`${server.url}/api/v1/games/BobRoom/join`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${liveBearer}`,
      },
      body: JSON.stringify({ charName: 'BobDruid' }),
    })
    expect(pendingJoinRes.status).toBe(200)
    const pendingTicket = (await pendingJoinRes.json()) as { readonly gameSessionId: string }

    // POST /admin/api/accounts/legacyBob/ban
    const banRes = await adminFetch('/admin/api/accounts/legacyBob/ban', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'Botting violation' }),
    })
    expect(banRes.status).toBe(200)
    const banBody = (await banRes.json()) as {
      readonly ok: true
      readonly account: { readonly banned: boolean; readonly banReason: string }
      readonly closedChatSockets: number
      readonly kickedCharacters: number
    }
    expect(banBody.account).toMatchObject({ banned: true, banReason: 'Botting violation' })
    expect(banBody.closedChatSockets).toBe(1)
    expect(banBody.kickedCharacters).toBe(2) // BobNecro (in-game) + BobDruid (pending ticket)
    assertNoPasswordHashFields(banBody)

    // Both sockets closed, both locks released, bearer token revoked, pending join ticket revoked, BobNecro saved!
    await waitUntil(() => banChatClosed && banGameClosed)
    await waitUntil(async () => (await server.storage.locks.getCharLock('BobNecro')) === null)
    await waitUntil(async () => (await server.storage.locks.getCharLock('BobDruid')) === null)

    expect(
      (
        await fetch(`${server.url}/api/v1/auth/me`, {
          headers: { Authorization: `Bearer ${liveBearer}` },
        })
      ).status,
    ).toBe(401)
    expect(
      server.services.sessions
        .listPendingJoinTokens()
        .some((t) => t.gameSessionId === pendingTicket.gameSessionId),
    ).toBe(false)
    const savedNecro = readD2sSave113c(
      (await server.storage.characters.get('BobNecro'))!.d2sBytes,
      getDefault113cItemDataTables(),
    )
    expect(savedNecro.attributes.statpts).toBe(seededNecro.initialStatPts - 1)

    // Banned login rejected with 403.
    const bannedLogin = await fetch(`${server.url}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'legacyBob', password: newSecretPw }),
    })
    expect(bannedLogin.status).toBe(403)

    // Unban restores login!
    const unbanRes = await adminFetch('/admin/api/accounts/legacyBob/unban', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    expect(unbanRes.status).toBe(200)
    expect(await unbanRes.json()).toMatchObject({
      ok: true,
      account: { username: 'legacyBob', banned: false },
    })
    const postUnbanLogin = await fetch(`${server.url}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'legacyBob', password: newSecretPw }),
    })
    expect(postUnbanLogin.status).toBe(200)
  }, 30_000)

  it('exposes full status telemetry (7-bucket tick histogram) and secure, symlink-rejecting, secret-free JSONL audit log', async () => {
    const statusRes = await adminFetch('/admin/api/status')
    expect(statusRes.status).toBe(200)
    assertSecurityHeaders(statusRes)
    const statusBody = (await statusRes.json()) as {
      readonly ok: true
      readonly status: {
        readonly status: string
        readonly draining: boolean
        readonly drain: {
          readonly enabled: boolean
          readonly reason: string | null
          readonly startedAt: number | null
          readonly deadlineMs: number | null
          readonly remainingMs: number | null
          readonly expiredAt: number | null
          readonly autoClosing: boolean
          readonly autoClosedRooms: number
        }
        readonly uptimeSec: number
        readonly bootId: string
        readonly connections: { readonly total: number; readonly http: number; readonly chatWs: number; readonly gameWs: number }
        readonly activeGames: number
        readonly onlinePlayers: number
        readonly onlineChatUsers: number
        readonly workerCrashCount: number
        readonly storageErrorCount: number
        readonly tickHistogram: {
          readonly labels: readonly string[]
          readonly counts: readonly number[]
          readonly buckets: readonly { readonly label: string; readonly count: number }[]
          readonly p50Ms: number
          readonly p95Ms: number
          readonly p99Ms: number
          readonly maxMs: number
          readonly overrunCount: number
        }
        readonly workers: readonly Record<string, unknown>[]
        readonly memoryUsage: { readonly rss: number; readonly heapUsed: number }
      }
    }
    const st = statusBody.status
    expect(st.status).toBe('ok')
    expect(st.draining).toBe(false)
    expect(st.drain).toEqual({
      enabled: false,
      reason: null,
      startedAt: null,
      deadlineMs: null,
      remainingMs: null,
      expiredAt: null,
      autoClosing: false,
      autoClosedRooms: 0,
    })
    expect(st.bootId).toBe(server.bootId)
    expect(typeof st.uptimeSec).toBe('number')
    expect(typeof st.connections.total).toBe('number')
    expect(typeof st.connections.http).toBe('number')
    expect(typeof st.connections.chatWs).toBe('number')
    expect(typeof st.connections.gameWs).toBe('number')
    expect(st.workerCrashCount).toBe(0)
    expect(st.storageErrorCount).toBe(0)
    expect(st.tickHistogram.labels.length).toBe(7)
    expect(st.tickHistogram.counts.length).toBe(7)
    expect(st.tickHistogram.buckets.length).toBe(7)
    expect(typeof st.tickHistogram.p50Ms).toBe('number')
    expect(typeof st.tickHistogram.p95Ms).toBe('number')
    expect(typeof st.tickHistogram.p99Ms).toBe('number')
    expect(typeof st.tickHistogram.maxMs).toBe('number')
    expect(typeof st.tickHistogram.overrunCount).toBe('number')
    expect(st.workers.length).toBeGreaterThanOrEqual(1)
    expect(st.memoryUsage.rss).toBeGreaterThan(0)

    // GET /admin/api/audit matches disk JSONL, contains both ok:true and ok:false, and NEVER leaks secrets!
    const auditRes = await adminFetch('/admin/api/audit?limit=100')
    expect(auditRes.status).toBe(200)
    assertSecurityHeaders(auditRes)
    const auditBody = (await auditRes.json()) as {
      readonly ok: true
      readonly entries: readonly AdminAuditEntry[]
    }
    const diskRaw = readFileSync(admin.auditLog.filePath, 'utf8')
    const diskEntries = readDiskAuditEntries(admin.auditLog.filePath)
    expect(auditBody.entries.length).toBe(diskEntries.length)
    expect(auditBody.entries.length).toBeGreaterThanOrEqual(10)
    expect(auditBody.entries.some((e) => e.ok === true)).toBe(true)
    expect(auditBody.entries.some((e) => e.ok === false && e.statusCode === 409)).toBe(true)
    expect(auditBody.entries.some((e) => e.ok === false && e.statusCode === 400)).toBe(true)
    expect(auditBody.entries.some((e) => e.ok === false && e.statusCode === 404)).toBe(true)
    expect(auditBody.entries.some((e) => e.ok === false && e.statusCode === 413)).toBe(true)

    // Confirm file permissions are 0o600 (owner rw only).
    const fileMode = statSync(admin.auditLog.filePath).mode & 0o777
    expect(fileMode).toBe(0o600)

    // Zero raw tokens, passwords, or base64 save dumps anywhere on disk!
    for (const secret of observedSecrets) {
      expect(diskRaw).not.toContain(secret)
    }
    expect(diskRaw).not.toContain('"newPassword"')
    expect(diskRaw).not.toContain('"d2sBase64"')

    // Standalone AdminAuditLog checks: redaction, CR/LF strip, corrupt trailing line tolerance, symlink rejection.
    const tmpAuditDir = makeTempRealmDir('d2realm-audit-unit-')
    extraDirs.push(tmpAuditDir)
    const logPath = join(tmpAuditDir, 'audit', 'admin-audit.ndjson')
    const log = new AdminAuditLog(logPath)
    expect(await log.readRecent(10)).toEqual([])
    await log.append({
      actor: 'alice\r\ninjected',
      method: 'POST',
      path: '/admin/api/test?token=SHOULD_NOT_APPEAR',
      params: {
        newPassword: 'secret-value-1',
        d2sBase64: 'AAAA_RAW_BASE64',
        authorization: 'Bearer secret-value-2',
        safe: 'ok',
      },
      ok: true,
      statusCode: 200,
      summary: 'line1\nline2',
    })
    // Append a corrupt partial line to ensure readRecent tolerates it cleanly.
    writeFileSync(logPath, `${readFileSync(logPath, 'utf8')}{"truncated":`, 'utf8')
    const readBack = await log.readRecent(10)
    expect(readBack.length).toBe(1)
    expect(readBack[0]!.actor).toBe('alice injected')
    expect(readBack[0]!.path).toBe('/admin/api/test')
    expect(readBack[0]!.summary).toBe('line1 line2')
    expect(readBack[0]!.params).toEqual({
      newPassword: '[REDACTED]',
      d2sBase64: '[REDACTED]',
      authorization: '[REDACTED]',
      safe: 'ok',
    })
    const unitRaw = readFileSync(logPath, 'utf8')
    expect(unitRaw).not.toContain('SHOULD_NOT_APPEAR')
    expect(unitRaw).not.toContain('secret-value-1')
    expect(unitRaw).not.toContain('secret-value-2')
    expect(unitRaw).not.toContain('AAAA_RAW_BASE64')

    // Symlink target MUST be rejected!
    const targetFile = join(tmpAuditDir, 'real.txt')
    const symPath = join(tmpAuditDir, 'sym.ndjson')
    writeFileSync(targetFile, '', 'utf8')
    symlinkSync(targetFile, symPath)
    const symLog = new AdminAuditLog(symPath)
    await expect(
      symLog.append({
        actor: 'admin',
        method: 'POST',
        path: '/admin/api/x',
        ok: true,
        statusCode: 200,
        summary: 'should fail',
      }),
    ).rejects.toThrow()
    // readRecent must also reject symlink targets via O_RDONLY | O_NOFOLLOW (I1).
    await expect(symLog.readRecent(10)).rejects.toThrow()
  })

  it('covers Gate 2 security & correctness regressions (C2, C4, I1, I2, I3, I4, I5, I7, I8, M1-M5)', async () => {
    const tables = getDefault113cItemDataTables()

    // C2: Strict file < env < CLI precedence with `??`, space-separated value flags, and `=false` not activating admin.
    const cfgDir = makeTempRealmDir('d2realm-admin-cli-')
    extraDirs.push(cfgDir)
    const cfgPath = join(cfgDir, 'realm.json')
    writeFileSync(
      cfgPath,
      JSON.stringify({
        tls: false,
        dataDir: cfgDir,
        admin: { enabled: true, token: 'file-tok', allowNonLocalhostAdmin: true },
      }),
      'utf8',
    )
    const cliOverridesEnvAndFile = loadRealmServerConfigFromCli(
      [
        `--config=${cfgPath}`,
        '--admin-host',
        '127.0.0.1',
        '--admin-port',
        '9191',
        '--allow-non-localhost-admin=false',
      ],
      { REALM_ADMIN_ALLOW_NON_LOCALHOST: 'true' },
    )
    expect(cliOverridesEnvAndFile.admin).toMatchObject({
      enabled: true,
      host: '127.0.0.1',
      port: 9191,
      token: 'file-tok',
      allowNonLocalhostAdmin: false,
    })
    const envOverridesFile = loadRealmServerConfigFromCli([`--config=${cfgPath}`], {
      REALM_ADMIN_ALLOW_NON_LOCALHOST: 'false',
    })
    expect(envOverridesFile.admin?.allowNonLocalhostAdmin).toBe(false)
    // REALM_ADMIN_ALLOW_NON_LOCALHOST=false alone must NOT activate admin with an empty token.
    const falseEnvOnly = loadRealmServerConfigFromCli(['--dev-no-tls'], {
      REALM_ADMIN_ALLOW_NON_LOCALHOST: 'false',
    })
    expect(falseEnvOnly.admin).toBeUndefined()
    const falseCliOnly = loadRealmServerConfigFromCli([
      '--dev-no-tls',
      '--allow-non-localhost-admin=false',
    ], {})
    expect(falseCliOnly.admin).toBeUndefined()

    // I5 + M1: Reject whitespace anywhere in token and empty bracketed host '[]'.
    expect(() => resolveAdminServerConfig({ token: 'bad token' }, cfgDir)).toThrow(/token/i)
    expect(() => resolveAdminServerConfig({ token: ' leading' }, cfgDir)).toThrow(/token/i)
    expect(() => resolveAdminServerConfig({ token: 'trailing ' }, cfgDir)).toThrow(/token/i)
    expect(() =>
      resolveAdminServerConfig({ host: '[]', allowNonLocalhostAdmin: true, token: 'valid-tok' }, cfgDir),
    ).toThrow(/host/i)

    // C4: Reject protocol-relative //, duplicate //, encoded backslash/control chars (400),
    // and case-insensitive query-string token variants (401 + WWW-Authenticate, even with valid Bearer!).
    for (const badRawPath of [
      '//evil.example/admin/api/status',
      '/admin//api/status',
      '/admin/api/saves/foo%5cbar',
      '/admin/api/saves/foo%0abar',
    ]) {
      const r = await rawHttpGet(admin.port, badRawPath, ADMIN_TOKEN)
      expect(r.status).toBe(400)
      expect(r.headers['content-security-policy']).toBe(
        ADMIN_SECURITY_HEADERS['Content-Security-Policy'],
      )
    }
    for (const qs of [
      '?TOKEN=x',
      '?access_token=x',
      '?adminToken=x',
      '?admin_token=x',
      '?sessionToken=x',
      '?Authorization=x',
      '?bearer=x',
    ]) {
      const r = await adminFetch(`/admin/api/status${qs}`)
      expect(r.status).toBe(401)
      expect(r.headers.get('www-authenticate')).toBe('Bearer')
      assertSecurityHeaders(r)
    }

    // M2: Reject non-canonical multi-space Bearer header & non-digit Content-Length.
    const multiSpaceBearer = await fetch(`${admin.url}/admin/api/status`, {
      headers: { Authorization: `Bearer  ${ADMIN_TOKEN}` },
    })
    expect(multiSpaceBearer.status).toBe(401)

    // I4: Reject non-canonical / over-padded base64 with 400 BAD_REQUEST.
    for (const badB64 of ['AAAA========', 'AB==', 'not-valid-base64!', '']) {
      const r = await adminFetch('/admin/api/saves/SavePal/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ d2sBase64: badB64 }),
      })
      expect(r.status).toBe(400)
      expect(await r.json()).toMatchObject({ ok: false, code: 'BAD_REQUEST' })
    }

    // M4: Reject whitespace-only senderName in broadcast.
    const blankSender = await adminFetch('/admin/api/broadcast', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope: 'global', message: 'hello', senderName: '   ' }),
    })
    expect(blankSender.status).toBe(400)

    // I1: Circular object safety, normalized snake_case redaction, Bearer \S+, query secret regex,
    // and multi-chunk (>64 KiB) backwards tail readRecent(5) preserving UTF-8 across chunk splits.
    const circular: Record<string, unknown> = {
      safe: 'ok',
      api_key: 'sk-secret-1',
      private_key: 'pk-secret-2',
      d2s_base64: 'RAW_B64_SECRET',
      salt_hex: 'deadbeef',
      hash_hex: 'cafebabe',
      note: 'Bearer abc$SECRET!@# and https://example.invalid/x?access_token=qsecret&ok=1',
    }
    circular.self = circular
    const cleaned = sanitizeAuditParams(circular)
    expect(cleaned.self).toBe('[Circular]')
    expect(cleaned.api_key).toBe('[REDACTED]')
    expect(cleaned.private_key).toBe('[REDACTED]')
    expect(cleaned.d2s_base64).toBe('[REDACTED]')
    expect(cleaned.salt_hex).toBe('[REDACTED]')
    expect(cleaned.hash_hex).toBe('[REDACTED]')
    expect(String(cleaned.note)).not.toContain('SECRET')
    expect(String(cleaned.note)).not.toContain('qsecret')
    expect(sanitizeAuditText('GET /x?my_password=pw123&a=1')).not.toContain('pw123')

    const tailLogPath = join(cfgDir, 'audit', 'tail.ndjson')
    const tailLog = new AdminAuditLog(tailLogPath)
    const pad = 'é'.repeat(200) // multi-byte UTF-8 across 64 KiB chunk boundary
    const lines: string[] = []
    for (let i = 0; i < 300; i++) {
      lines.push(
        JSON.stringify({
          ts: `2026-01-01T00:00:${String(i % 60).padStart(2, '0')}Z`,
          actor: 'admin',
          method: 'POST',
          path: `/admin/api/item/${i}`,
          params: { seq: i, pad },
          ok: true,
          statusCode: 200,
          summary: `entry-${i}`,
        }),
      )
    }
    await tailLog.append({
      actor: 'admin',
      method: 'POST',
      path: '/admin/api/seed',
      ok: true,
      statusCode: 200,
      summary: 'seed',
    })
    writeFileSync(tailLogPath, `${lines.join('\n')}\n{"partial":`, 'utf8')
    expect(statSync(tailLogPath).size).toBeGreaterThan(128 * 1024)
    const recent5 = await tailLog.readRecent(5)
    expect(recent5.map((e) => e.summary)).toEqual([
      'entry-299',
      'entry-298',
      'entry-297',
      'entry-296',
      'entry-295',
    ])
    expect(recent5[0]!.params.pad).toBe(pad)

    // Dedicated lightweight server with default `persistSessions: false` (I8) and `maxBackupsPerChar: 2` (I2) + `I3`/`M3`/`M5`.
    const regDir = makeTempRealmDir('d2realm-admin-g2-')
    extraDirs.push(regDir)
    const regServer = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir: regDir,
      drlgBundleDir: null,
      allowSyntheticWorldForTests: true,
      workerMode: 'inline',
      persistSessions: false,
      maxBackupsPerChar: 2,
      logLevel: 'silent',
      scryptParams: FAST_SCRYPT_PARAMS,
      limits: {
        rateLimit: {
          register: { maxRequests: 100, windowMs: 60_000, burst: 100 },
          login: { maxRequests: 100, windowMs: 60_000, burst: 100 },
          api: { maxRequests: 500, windowMs: 60_000, burst: 500 },
        },
      },
      admin: {
        enabled: true,
        host: '127.0.0.1',
        port: 0,
        token: ADMIN_TOKEN,
      },
    })
    extraServers.push(regServer)
    const regAdminUrl = regServer.admin!.url
    const regAdminFetch = (p: string, init?: RequestInit) => {
      const h = new Headers(init?.headers)
      h.set('Authorization', `Bearer ${ADMIN_TOKEN}`)
      return fetch(`${regAdminUrl}${p}`, { ...init, headers: h })
    }

    const f = createTestRealmFlow(regServer.url)
    openFlows.push(f)
    await f.createAccount('g2user', 'InitPass123!')
    const rawLogin = (await (
      await fetch(`${regServer.url}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'g2user', password: 'InitPass123!' }),
      })
    ).json()) as { readonly sessionToken: string }

    // I8: With default persistSessions: false, GET /admin/api/accounts/:username still reports live activeSessions without leaking token!
    const acctRes = await regAdminFetch('/admin/api/accounts/g2user')
    expect(acctRes.status).toBe(200)
    const acctBody = (await acctRes.json()) as {
      readonly ok: true
      readonly activeSessionCount: number
      readonly activeSessions: readonly Record<string, unknown>[]
    }
    expect(acctBody.activeSessionCount).toBeGreaterThanOrEqual(1)
    expect(acctBody.activeSessions.length).toBe(acctBody.activeSessionCount)
    expect(JSON.stringify(acctBody)).not.toContain(rawLogin.sessionToken)
    assertNoPasswordHashFields(acctBody)

    // I2: Rollback with kickFirst: true targeting the oldest backup when backup ring is FULL (maxBackupsPerChar=2)!
    await f.login('g2user', 'InitPass123!')
    await f.enterRealm()
    await f.createCharacter({ name: 'RingHero', classId: 1 })
    await f.createCharacter({ name: 'PendingHero', classId: 2 })
    // 3 writes with maxBackupsPerChar=2 -> live=300, backups=[200, 100]; oldest is 100!
    await seedCharacterAttributes(regServer, 'RingHero', { gold: 100, statpts: 1 })
    await seedCharacterAttributes(regServer, 'RingHero', { gold: 200, statpts: 2 })
    await seedCharacterAttributes(regServer, 'RingHero', { gold: 300, statpts: 4 })
    const fullBackups = (await (await regAdminFetch('/admin/api/saves/RingHero/backups')).json()) as {
      readonly backups: readonly { readonly versionId: string }[]
    }
    expect(fullBackups.backups.length).toBe(2)
    const oldestVersionId = fullBackups.backups[fullBackups.backups.length - 1]!.versionId
    const oldestBytes = await regServer.storage.characters.readBackup('RingHero', oldestVersionId)
    expect(readD2sSave113c(oldestBytes, tables).attributes.gold).toBe(100)

    await f.selectCharacter('RingHero')
    await f.createGame({ name: 'RingRoom', difficulty: 0 })
    const ringAdapter = await f.joinGame('RingRoom')
    await spendOneStrengthAndWait(regServer, 'RingHero', ringAdapter, 3)

    // I7: GET /admin/api/players refreshes live worker stats cleanly.
    const livePlayers = (await (await regAdminFetch('/admin/api/players')).json()) as {
      readonly players: readonly { readonly charName: string; readonly areaId: number; readonly rttMs: number }[]
    }
    const ringPlr = livePlayers.players.find((p) => p.charName === 'RingHero')
    expect(ringPlr).toBeDefined()
    expect(typeof ringPlr!.areaId).toBe('number')
    expect(typeof ringPlr!.rttMs).toBe('number')

    // Now rollback to `oldestVersionId` with kickFirst: true — kick save rotates & evicts oldestVersionId on disk,
    // yet rollback succeeds using pre-read validated backupBytes!
    const ringRb = await regAdminFetch('/admin/api/saves/RingHero/rollback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ versionId: oldestVersionId, kickFirst: true }),
    })
    expect(ringRb.status).toBe(200)
    expect(await ringRb.json()).toMatchObject({ ok: true, kicked: true, restoredVersionId: oldestVersionId })
    const restoredSave = readD2sSave113c(
      (await regServer.storage.characters.get('RingHero'))!.d2sBytes,
      tables,
    )
    expect(restoredSave.attributes.gold).toBe(100)
    expect(restoredSave.attributes.statpts).toBe(1)

    // M3: When already in admin_maintenance, import without kickFirst returns 409 CHAR_LOCKED without misleading hint.
    await regServer.storage.locks.acquireCharLock('RingHero', {
      accountName: 'g2user',
      state: 'admin_maintenance',
      owner: 'admin_maintenance',
      bootId: regServer.bootId,
      lockToken: 'other-admin-hold-1',
      acquiredAt: Date.now(),
    })
    try {
      const maintRes = await regAdminFetch('/admin/api/saves/RingHero/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: Buffer.from(oldestBytes),
      })
      expect(maintRes.status).toBe(409)
      const maintBody = (await maintRes.json()) as { readonly code: string; readonly message: string }
      expect(maintBody.code).toBe('CHAR_LOCKED')
      expect(maintBody.message).not.toContain('kickFirst')
    } finally {
      await regServer.storage.locks.releaseCharLock('RingHero', 'other-admin-hold-1')
    }

    // I3 + M5: reset-password sends /ws/chat error code 'UNAUTHENTICATED' (NOT 'ACCOUNT_BANNED')
    // and cancels unconsumed pending join tickets & releases their locks!
    const chatProbe = await openRawWsProbe(`${regServer.wsBaseUrl}/ws/chat`)
    chatProbe.ws.send(JSON.stringify({ type: 'auth', token: rawLogin.sessionToken }))
    await waitUntil(() =>
      chatProbe.messages.some((m) => m.text !== undefined && m.text.includes('"auth_ok"')),
    )
    // Mint an unconsumed pending join ticket for PendingHero.
    const pendRes = await fetch(`${regServer.url}/api/v1/games/RingRoom/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rawLogin.sessionToken}` },
      body: JSON.stringify({ charName: 'PendingHero' }),
    })
    expect(pendRes.status).toBe(200)
    expect((await regServer.storage.locks.getCharLock('PendingHero'))?.state).toBe('pending')

    const pwResetRes = await regAdminFetch('/admin/api/accounts/g2user/reset-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ newPassword: 'FreshResetPw#99!' }),
    })
    expect(pwResetRes.status).toBe(200)
    expect(await pwResetRes.json()).toMatchObject({
      ok: true,
      closedChatSockets: 1,
      cancelledPendingJoins: 1,
    })
    const closeInfo = await chatProbe.closed
    expect(closeInfo.code).toBe(4001)
    const errFrames = chatProbe.messages
      .filter((m) => m.text !== undefined)
      .map((m) => JSON.parse(m.text!) as { readonly type?: string; readonly code?: string })
      .filter((m) => m.type === 'error')
    expect(errFrames.length).toBeGreaterThanOrEqual(1)
    expect(errFrames[errFrames.length - 1]!.code).toBe('UNAUTHENTICATED')
    expect(errFrames.some((e) => e.code === 'ACCOUNT_BANNED')).toBe(false)
    expect(await regServer.storage.locks.getCharLock('PendingHero')).toBeNull()
  }, 30_000)
})
