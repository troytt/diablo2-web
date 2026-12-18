#!/usr/bin/env npx tsx
/**
 * Phase 7 Headless Chromium Multi-Resolution Realm Client E2E Verifier (SPEC.md §8.2).
 *
 * Starts a real full 5-Act DRLG `startRealmServer` (plus localhost Admin API), spawns Vite dev
 * server on `127.0.0.1:<port>` (strictPort — fails cleanly if occupied), drives `play.html`
 * through headless Chromium CDP across register -> login -> Sorceress create -> lobby `/ws/chat`
 * -> create & enter Act 1 Rogue Encampment -> move + cast -> multi-resolution screenshot checks
 * (`800x600`, `1068x600`, `1280x720`) -> Save & Exit -> `.d2s` checksum/parse & lock verification
 * -> `/admin/api/status` health check.
 *
 * Usage:
 *   ./node_modules/.bin/tsx tools/verify-realm-client-browser.ts [--out-dir=<dir>] [--port=<port>]
 *
 * Defaults:
 *   --out-dir=<os.tmpdir()>/d2-realm-browser-e2e   (never writes into repository)
 *   --port=8080
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  getDefault113cItemDataTables,
  readD2sSave113c,
  tryReadD2sSave113c,
  verifyD2sChecksum,
} from '../src/netproto/index.ts'
import { startRealmServer, type RealmServerHandle } from '../realm-server/index.ts'
import { findChromeBinary } from './find-chrome.ts'

const REPO_ROOT = process.cwd()
const DRLG_DIR = resolve(REPO_ROOT, 'public', 'act-packs', 'tiles')
const FORBIDDEN_WS_QUERY_KEYS = new Set<string>([
  'token',
  'sessiontoken',
  'access_token',
  'auth',
  'authorization',
  'bearer',
])
const RESOLUTIONS: ReadonlyArray<{ readonly width: number; readonly height: number; readonly file: string }> = [
  { width: 800, height: 600, file: 'ingame-800x600.png' },
  { width: 1068, height: 600, file: 'ingame-1068x600.png' },
  { width: 1280, height: 720, file: 'ingame-1280x720.png' },
]

interface CliOptions {
  readonly outDir: string
  readonly port: number
}

function parseCliArgs(argv: readonly string[]): CliOptions {
  let outDir = join(tmpdir(), 'd2-realm-browser-e2e')
  let port = 8080
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: tsx tools/verify-realm-client-browser.ts [--out-dir=<dir>] [--port=<port>]\n' +
          '  --out-dir  Directory for captured PNG screenshots (default: <tmpdir>/d2-realm-browser-e2e)\n' +
          '  --port     Local Vite dev server port (default: 8080; fails if already occupied)',
      )
      process.exit(0)
    }
    if (arg.startsWith('--out-dir=')) {
      const val = arg.slice('--out-dir='.length).trim()
      if (val.length === 0) throw new Error('--out-dir cannot be empty')
      outDir = resolve(val)
      continue
    }
    if (arg === '--out-dir') {
      const next = argv[++i]?.trim()
      if (!next) throw new Error('Missing value for --out-dir')
      outDir = resolve(next)
      continue
    }
    if (arg.startsWith('--port=')) {
      port = parsePort(arg.slice('--port='.length))
      continue
    }
    if (arg === '--port') {
      port = parsePort(argv[++i] ?? '')
      continue
    }
    throw new Error(`Unknown CLI argument: ${arg}`)
  }
  return { outDir, port }
}

function parsePort(raw: string): number {
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid --port="${raw}": expected integer in 1..65535`)
  }
  const n = Number.parseInt(trimmed, 10)
  if (n < 1 || n > 65535) {
    throw new Error(`Invalid --port=${n}: expected integer in 1..65535`)
  }
  return n
}

function sleep(ms: number): Promise<void> {
  return new Promise((res) => setTimeout(res, ms))
}

function assertCondition(cond: unknown, message: string): asserts cond {
  if (!cond) {
    throw new Error(`Assertion failed: ${message}`)
  }
}

async function assertPortAvailable(host: string, port: number): Promise<void> {
  await new Promise<void>((resolveOk, rejectBusy) => {
    const probe = createNetServer()
    probe.once('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE') {
        rejectBusy(
          new Error(`Port ${port} on ${host} is already in use; stop the existing process or pass --port=<freePort>`),
        )
        return
      }
      rejectBusy(err)
    })
    probe.once('listening', () => {
      probe.close(() => resolveOk())
    })
    probe.listen(port, host)
  })
}

function isProcessExited(proc: ChildProcess): boolean {
  return proc.exitCode !== null || proc.signalCode !== null
}

function signalProcessGroup(proc: ChildProcess, sig: NodeJS.Signals): void {
  if (proc.pid !== undefined && process.platform !== 'win32') {
    try {
      process.kill(-proc.pid, sig)
      return
    } catch {
      // Fall through to direct child signal if process group already gone.
    }
  }
  try {
    proc.kill(sig)
  } catch {
    // Ignore already-exited process.
  }
}

async function waitForHttpReady(url: string, proc: ChildProcess, getStderr: () => string, timeoutMs = 25_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (isProcessExited(proc)) {
      throw new Error(
        `Vite exited early (code=${String(proc.exitCode)}, signal=${String(proc.signalCode)}): ${getStderr().slice(-800)}`,
      )
    }
    try {
      const res = await fetch(url)
      if (res.status === 200) return
    } catch {
      // Wait for listener bind.
    }
    await sleep(150)
  }
  throw new Error(`Timed out waiting for Vite server at ${url}: ${getStderr().slice(-800)}`)
}

async function terminateProcess(proc: ChildProcess | null): Promise<void> {
  if (proc === null || isProcessExited(proc)) return
  await new Promise<void>((resolveExit) => {
    let settled = false
    let sigkillTimer: ReturnType<typeof setTimeout> | null = null
    let giveUpTimer: ReturnType<typeof setTimeout> | null = null
    const done = (): void => {
      if (settled) return
      settled = true
      if (sigkillTimer !== null) {
        clearTimeout(sigkillTimer)
        sigkillTimer = null
      }
      if (giveUpTimer !== null) {
        clearTimeout(giveUpTimer)
        giveUpTimer = null
      }
      proc.removeListener('exit', done)
      proc.removeListener('close', done)
      resolveExit()
    }
    proc.once('exit', done)
    proc.once('close', done)
    signalProcessGroup(proc, 'SIGTERM')
    sigkillTimer = setTimeout(() => {
      sigkillTimer = null
      if (!isProcessExited(proc)) {
        signalProcessGroup(proc, 'SIGKILL')
      }
      giveUpTimer = setTimeout(done, 1_000)
      giveUpTimer.unref()
    }, 1_500)
    sigkillTimer.unref()
  })
}

function tryParseUrl(rawUrl: string): URL | null {
  try {
    return new URL(rawUrl)
  } catch {
    return null
  }
}

function isSameOrigin(rawUrl: string, expectedOrigin: string): boolean {
  const parsed = tryParseUrl(rawUrl)
  return parsed !== null && parsed.origin === expectedOrigin
}

function listLockFilesOnDisk(dataDir: string): string[] {
  const locksDir = join(dataDir, 'locks')
  if (!existsSync(locksDir)) return []
  return readdirSync(locksDir).filter((name) => name.endsWith('.lock.json'))
}

function hasForbiddenWsQueryToken(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    for (const key of parsed.searchParams.keys()) {
      if (FORBIDDEN_WS_QUERY_KEYS.has(key.trim().toLowerCase())) {
        return true
      }
    }
    return false
  } catch {
    return /token=/i.test(rawUrl)
  }
}

interface CdpMessage {
  readonly id?: number
  readonly method?: string
  readonly params?: Record<string, unknown>
  readonly result?: Record<string, unknown>
  readonly error?: { readonly message?: string }
}

const CDP_CONNECT_TIMEOUT_MS = 30_000
const CDP_CALL_TIMEOUT_MS = 30_000

interface PendingCall {
  readonly resolve: (value: Record<string, unknown>) => void
  readonly reject: (err: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
}

interface RealmNetworkFailure {
  readonly url: string
  readonly reason: string
}

class CdpClient {
  private readonly ws: WebSocket
  private readonly realmHttpOrigin: string
  private readonly outDir: string
  private nextId = 0
  private closedReason: string | null = null
  private readonly pending = new Map<number, PendingCall>()
  private readonly requestUrlById = new Map<string, string>()

  readonly consoleErrors: string[] = []
  readonly ignoredConsoleMessages: string[] = []
  readonly pageExceptions: string[] = []
  readonly realmApiRequests: Array<{ readonly method: string; readonly url: string; readonly pathname: string }> = []
  readonly realmNetworkFailures: RealmNetworkFailure[] = []
  readonly allWsUrls: string[] = []

  private constructor(ws: WebSocket, realmHttpOrigin: string, outDir: string) {
    this.ws = ws
    this.realmHttpOrigin = new URL(realmHttpOrigin).origin
    this.outDir = outDir
    ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data)) as CdpMessage
      if (typeof msg.id === 'number') {
        const call = this.pending.get(msg.id)
        if (call !== undefined) {
          this.pending.delete(msg.id)
          clearTimeout(call.timer)
          if (msg.error !== undefined) {
            call.reject(new Error(msg.error.message ?? JSON.stringify(msg.error)))
          } else {
            call.resolve(msg.result ?? {})
          }
        }
        return
      }
      this.handleEvent(msg.method ?? '', msg.params ?? {})
    }
    ws.onclose = (ev) => {
      this.rejectAllPending(new Error(`CDP WebSocket closed (code=${String(ev.code)}, reason=${String(ev.reason)})`))
    }
    ws.onerror = (ev) => {
      this.rejectAllPending(new Error(`CDP WebSocket error: ${String(ev)}`))
    }
  }

  private rejectAllPending(err: Error): void {
    if (this.closedReason === null) {
      this.closedReason = err.message
    }
    const calls = Array.from(this.pending.values())
    this.pending.clear()
    for (const call of calls) {
      clearTimeout(call.timer)
      call.reject(err)
    }
  }

  private handleEvent(method: string, params: Record<string, unknown>): void {
    if (method === 'Network.requestWillBeSent') {
      const reqId = typeof params.requestId === 'string' ? params.requestId : ''
      const req = params.request as { readonly url?: unknown; readonly method?: unknown } | undefined
      const reqUrl = typeof req?.url === 'string' ? req.url : ''
      if (reqId.length > 0 && reqUrl.length > 0) {
        this.requestUrlById.set(reqId, reqUrl)
      }
      const parsed = tryParseUrl(reqUrl)
      if (parsed !== null && parsed.origin === this.realmHttpOrigin && parsed.pathname.startsWith('/api/v1/')) {
        this.realmApiRequests.push({
          method: typeof req?.method === 'string' ? req.method : 'GET',
          url: reqUrl,
          pathname: parsed.pathname,
        })
      }
      return
    }
    if (method === 'Network.responseReceived') {
      const resp = params.response as { readonly url?: unknown; readonly status?: unknown; readonly statusText?: unknown } | undefined
      const respUrl = typeof resp?.url === 'string' ? resp.url : ''
      const status = typeof resp?.status === 'number' ? resp.status : 0
      if (isSameOrigin(respUrl, this.realmHttpOrigin) && status >= 400) {
        this.realmNetworkFailures.push({
          url: respUrl,
          reason: `HTTP ${status} ${typeof resp?.statusText === 'string' ? resp.statusText : ''}`.trim(),
        })
      }
      return
    }
    if (method === 'Network.loadingFailed') {
      const reqId = typeof params.requestId === 'string' ? params.requestId : ''
      const reqUrl = this.requestUrlById.get(reqId) ?? ''
      const canceled = params.canceled === true
      if (!canceled && isSameOrigin(reqUrl, this.realmHttpOrigin)) {
        const errText = typeof params.errorText === 'string' ? params.errorText : 'loadingFailed'
        const corsErr = params.corsErrorStatus !== undefined ? ` cors=${JSON.stringify(params.corsErrorStatus)}` : ''
        this.realmNetworkFailures.push({ url: reqUrl, reason: `${errText}${corsErr}` })
      }
      return
    }
    if (method === 'Network.webSocketCreated') {
      const wsUrl = typeof params.url === 'string' ? params.url : ''
      if (wsUrl.length > 0) {
        this.allWsUrls.push(wsUrl)
      }
      return
    }
    if (method === 'Runtime.consoleAPICalled' && params.type === 'error') {
      const args = Array.isArray(params.args)
        ? (params.args as Array<{ readonly value?: unknown; readonly description?: unknown }>)
        : []
      const text = args
        .map((a) => (a.value !== undefined ? String(a.value) : typeof a.description === 'string' ? a.description : ''))
        .join(' ')
      // Filter only benign local static dev-server favicon/optional pre-baked art notices if encountered.
      if (
        text.includes('favicon.ico') ||
        text.includes('unavailable in pre-baked packs') ||
        text.includes('[D2MissingArt]')
      ) {
        this.ignoredConsoleMessages.push(text)
      } else {
        this.consoleErrors.push(text)
      }
      return
    }
    if (method === 'Runtime.exceptionThrown') {
      const details = params.exceptionDetails as
        | { readonly text?: unknown; readonly exception?: { readonly description?: unknown } }
        | undefined
      this.pageExceptions.push(
        String(details?.exception?.description ?? details?.text ?? JSON.stringify(details)),
      )
    }
  }

  static async connect(wsUrl: string, realmHttpOrigin: string, outDir: string): Promise<CdpClient> {
    const ws = new WebSocket(wsUrl)
    await new Promise<void>((resolveOpen, rejectOpen) => {
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        try {
          ws.close()
        } catch {
          // ignore
        }
        rejectOpen(new Error(`Timed out after ${CDP_CONNECT_TIMEOUT_MS}ms connecting to CDP WebSocket`))
      }, CDP_CONNECT_TIMEOUT_MS)
      timer.unref()
      ws.onopen = () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolveOpen()
      }
      ws.onerror = (ev) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        rejectOpen(new Error(`CDP WebSocket error: ${String(ev)}`))
      }
      ws.onclose = (ev) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        rejectOpen(new Error(`CDP WebSocket closed before open (code=${String(ev.code)})`))
      }
    })
    const client = new CdpClient(ws, realmHttpOrigin, outDir)
    await client.send('Runtime.enable')
    await client.send('Page.enable')
    await client.send('Network.enable')
    return client
  }

  send(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = CDP_CALL_TIMEOUT_MS,
  ): Promise<Record<string, unknown>> {
    if (this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(
        new Error(
          `Cannot send CDP "${method}": WebSocket not open (readyState=${this.ws.readyState}, reason=${String(this.closedReason)})`,
        ),
      )
    }
    const id = ++this.nextId
    return new Promise((resolveCall, rejectCall) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        rejectCall(new Error(`CDP call "${method}" (id=${id}) timed out after ${timeoutMs}ms`))
      }, timeoutMs)
      timer.unref()
      this.pending.set(id, { resolve: resolveCall, reject: rejectCall, timer })
      try {
        this.ws.send(JSON.stringify({ id, method, params }))
      } catch (err) {
        this.pending.delete(id)
        clearTimeout(timer)
        rejectCall(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  async evaluate<T>(expression: string): Promise<T> {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    })
    const exc = res.exceptionDetails as
      | { readonly text?: unknown; readonly exception?: { readonly description?: unknown } }
      | undefined
    if (exc !== undefined) {
      throw new Error(String(exc.exception?.description ?? exc.text ?? 'Runtime.evaluate exception'))
    }
    const resultObj = res.result as { readonly value?: T } | undefined
    return resultObj?.value as T
  }

  async setViewport(width: number, height: number): Promise<void> {
    await this.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    })
    await this.evaluate<void>(`(() => { window.dispatchEvent(new Event('resize')); })()`)
    await sleep(350)
  }

  async capturePng(fileName: string): Promise<{ readonly path: string; readonly bytes: number }> {
    const res = await this.send('Page.captureScreenshot', { format: 'png' })
    const data = typeof res.data === 'string' ? res.data : ''
    const buf = Buffer.from(data, 'base64')
    mkdirSync(this.outDir, { recursive: true })
    const fullPath = join(this.outDir, fileName)
    writeFileSync(fullPath, buf)
    return { path: fullPath, bytes: buf.byteLength }
  }

  close(): void {
    this.rejectAllPending(new Error('CDP client closed locally'))
    try {
      this.ws.close()
    } catch {
      // ignore
    }
  }
}

interface CanvasCheckResult {
  readonly innerWidth: number
  readonly innerHeight: number
  readonly viewWidth: number
  readonly viewHeight: number
  readonly rectWidth: number
  readonly rectHeight: number
  readonly nonBlackRatio: number
  readonly distinctColorBuckets: number
  readonly hudWidth: number
  readonly hudHeight: number
  readonly hudNonTransparentRatio: number
}

async function run(): Promise<void> {
  const opts = parseCliArgs(process.argv.slice(2))
  assertCondition(existsSync(DRLG_DIR), `Missing full 5-Act DRLG directory: ${DRLG_DIR}`)
  const viteBin = resolve(REPO_ROOT, 'node_modules', '.bin', 'vite')
  assertCondition(existsSync(viteBin), `Missing Vite CLI binary: ${viteBin}`)
  const chromeBin = findChromeBinary()

  // Fail cleanly if requested port is occupied instead of silently hitting an unrelated server.
  await assertPortAvailable('127.0.0.1', opts.port)

  const dataDir = mkdtempSync(join(tmpdir(), 'd2-realm-browser-data-'))
  const chromeUserDataDir = mkdtempSync(join(tmpdir(), 'd2-realm-browser-chrome-'))
  const adminToken = `browser-e2e-${randomBytes(16).toString('hex')}`
  const accountName = 'browsere2e'
  const accountPassword = 'BrowserE2ePass123!'
  const charName = 'BrowserSorc'
  const gameName = 'BrowserTownOne'

  let realm: RealmServerHandle | null = null
  let viteProc: ChildProcess | null = null
  let chromeProc: ChildProcess | null = null
  let cdp: CdpClient | null = null
  let cleanupPromise: Promise<void> | null = null
  const cleanup = (): Promise<void> => {
    if (cleanupPromise !== null) return cleanupPromise
    cleanupPromise = (async () => {
      cdp?.close()
      cdp = null
      await terminateProcess(chromeProc)
      chromeProc = null
      await terminateProcess(viteProc)
      viteProc = null
      const r = realm
      realm = null
      if (r !== null) {
        await r.close().catch(() => {})
      }
      rmSync(chromeUserDataDir, { recursive: true, force: true })
      rmSync(dataDir, { recursive: true, force: true })
    })()
    return cleanupPromise
  }
  const onSigInt = (): void => {
    void cleanup().finally(() => process.exit(130))
  }
  const onSigTerm = (): void => {
    void cleanup().finally(() => process.exit(143))
  }
  process.once('SIGINT', onSigInt)
  process.once('SIGTERM', onSigTerm)

  try {
    const viteOrigin = `http://127.0.0.1:${opts.port}`
    realm = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir,
      drlgBundleDir: DRLG_DIR,
      workerMode: 'inline',
      tickIntervalMs: 40,
      corsAllowedOrigins: [viteOrigin, `http://localhost:${opts.port}`],
      logLevel: 'warn',
      scryptParams: { N: 1024, r: 8, p: 1 },
      admin: {
        enabled: true,
        host: '127.0.0.1',
        port: 0,
        token: adminToken,
      },
      limits: {
        maxConnectionsPerIp: 64,
        rateLimit: {
          register: { maxRequests: 50, windowMs: 60_000, burst: 50 },
          login: { maxRequests: 50, windowMs: 60_000, burst: 50 },
          api: { maxRequests: 500, windowMs: 60_000, burst: 500 },
        },
      },
    })
    assertCondition(realm.sharedDrlg !== null, 'Full 5-Act DRLG bundle failed to load')
    assertCondition(realm.admin !== null, 'Admin HTTP server failed to start')

    // Spawn Vite CLI subprocess in its own process group (keeps tool free of loader/vite imports).
    let viteStderr = ''
    viteProc = spawn(
      viteBin,
      ['--host', '127.0.0.1', '--port', String(opts.port), '--strictPort', '--clearScreen', 'false'],
      { cwd: REPO_ROOT, detached: process.platform !== 'win32', stdio: ['ignore', 'ignore', 'pipe'] },
    )
    viteProc.stderr?.on('data', (chunk: Buffer) => {
      viteStderr += chunk.toString('utf8')
    })

    await waitForHttpReady(`${viteOrigin}/play.html`, viteProc, () => viteStderr, 30_000)

    const pageUrl = `${viteOrigin}/play.html?realmUrl=${encodeURIComponent(realm.url)}`

    const chromeEnv: NodeJS.ProcessEnv = { ...process.env }
    delete chromeEnv.DISPLAY
    delete chromeEnv.WAYLAND_DISPLAY
    let chromeStderr = ''
    chromeProc = spawn(
      chromeBin,
      [
        '--headless=new',
        '--no-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu-sandbox',
        '--use-angle=swiftshader',
        '--use-gl=angle',
        '--enable-unsafe-swiftshader',
        '--ignore-gpu-blocklist',
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows',
        '--no-proxy-server',
        '--password-store=basic',
        '--disable-extensions',
        '--no-first-run',
        '--no-default-browser-check',
        '--force-device-scale-factor=1',
        '--window-size=1280,960',
        `--user-data-dir=${chromeUserDataDir}`,
        '--remote-debugging-port=0',
        'about:blank',
      ],
      { detached: process.platform !== 'win32', stdio: ['ignore', 'ignore', 'pipe'], env: chromeEnv },
    )
    chromeProc.stderr?.on('data', (chunk: Buffer) => {
      chromeStderr += chunk.toString('utf8')
    })

    let cdpPort: string | null = null
    for (let i = 0; i < 120 && cdpPort === null; i++) {
      if (isProcessExited(chromeProc)) {
        throw new Error(
          `Chrome exited early while waiting for DevToolsActivePort (code=${String(chromeProc.exitCode)}, signal=${String(chromeProc.signalCode)}): ${chromeStderr.slice(-600)}`,
        )
      }
      await sleep(150)
      try {
        const firstLine = readFileSync(join(chromeUserDataDir, 'DevToolsActivePort'), 'utf8')
          .trim()
          .split('\n')[0]
        if (firstLine && firstLine.length > 0) cdpPort = firstLine
      } catch {
        // Wait for DevToolsActivePort.
      }
    }
    assertCondition(cdpPort !== null, `Chrome DevTools port failed to appear: ${chromeStderr.slice(-600)}`)

    let pageWsUrl: string | null = null
    for (let i = 0; i < 100 && pageWsUrl === null; i++) {
      if (isProcessExited(chromeProc)) {
        throw new Error(
          `Chrome exited early while waiting for CDP page target (code=${String(chromeProc.exitCode)}, signal=${String(chromeProc.signalCode)}): ${chromeStderr.slice(-600)}`,
        )
      }
      await sleep(150)
      try {
        const targets = (await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json()) as Array<{
          readonly type?: string
          readonly webSocketDebuggerUrl?: string
        }>
        pageWsUrl = targets.find((t) => t.type === 'page')?.webSocketDebuggerUrl ?? null
      } catch {
        // Wait for page target.
      }
    }
    assertCondition(pageWsUrl !== null, 'No Chromium CDP page target found')

    cdp = await CdpClient.connect(pageWsUrl, realm.url, opts.outDir)
    await cdp.setViewport(800, 600)
    await cdp.send('Page.navigate', { url: pageUrl })

    // Wait for __d2Play controller + frontend asyncHandlers + baked asset boot.
    let appReady = false
    for (let i = 0; i < 240; i++) {
      const ok = await cdp.evaluate<boolean>(
        `Boolean(window.__d2Play && window.__d2Play.ready && window.__d2Play.frontendRenderer && window.__d2Play.frontendRenderer.asyncHandlers)`,
      )
      if (ok) {
        appReady = true
        break
      }
      await sleep(500)
    }
    assertCondition(appReady, 'Timed out waiting for window.__d2Play to become ready')
    await cdp.evaluate<void>(`window.__d2Play.assetsReadyPromise.catch(() => {})`)
    await sleep(400)

    // 1. Connect & register + login.
    const loginStage = await cdp.evaluate<string>(`(async () => {
      const app = window.__d2Play
      app.flowState.stage = 'bnet_connecting'
      await app.frontendRenderer.asyncHandlers.onConnect(app.flowState)
      app.flowState.accountName = ${JSON.stringify(accountName)}
      app.flowState.accountPassword = ${JSON.stringify(accountPassword)}
      app.frontendRenderer.render(performance.now())
      return app.flowState.stage
    })()`)
    assertCondition(loginStage === 'bnet_login', `Expected bnet_login stage, got ${loginStage}`)

    const afterLogin = await cdp.evaluate<{ readonly stage: string; readonly err: string | null }>(`(async () => {
      const app = window.__d2Play
      app.flowState.playMode = 'bnet'
      await app.frontendRenderer.asyncHandlers.onLogin(app.flowState, true)
      app.frontendRenderer.render(performance.now())
      return {
        stage: app.flowState.stage,
        err: app.flowState.loginError || app.flowState.lastError || null,
      }
    })()`)
    assertCondition(afterLogin.err === null, `Register/login failed: ${String(afterLogin.err)}`)
    assertCondition(
      afterLogin.stage === 'char_select' || afterLogin.stage === 'char_create',
      `Unexpected post-login stage: ${afterLogin.stage}`,
    )

    // 2. Create Sorceress character (`selectedClass='so'`).
    const afterCreate = await cdp.evaluate<{
      readonly stage: string
      readonly chars: readonly string[]
      readonly err: string | null
    }>(`(async () => {
      const app = window.__d2Play
      app.flowState.stage = 'char_create'
      app.flowState.selectedClass = 'so'
      app.flowState.charName = ${JSON.stringify(charName)}
      app.flowState.isExpansion = true
      app.flowState.isHardcore = false
      app.flowState.isLadder = false
      await app.frontendRenderer.asyncHandlers.onCreateCharacter(app.flowState)
      app.frontendRenderer.render(performance.now())
      return {
        stage: app.flowState.stage,
        chars: (app.flowState.roster || []).map((c) => c.name),
        err: app.flowState.charCreateError || app.flowState.lastError || null,
      }
    })()`)
    assertCondition(
      afterCreate.err === null && afterCreate.chars.includes(charName),
      `Character creation failed: ${JSON.stringify(afterCreate)}`,
    )

    // 3. Select character -> Lobby -> verify /ws/chat & send lobby chat message -> capture lobby screenshot.
    const lobbyChatText = 'Hello closed realm from browser E2E!'
    const afterLobby = await cdp.evaluate<{
      readonly stage: string
      readonly channel: string
      readonly hasOnSendChat: boolean
      readonly lobbyChatRecorded: boolean
      readonly chatMessageCount: number
      readonly err: string | null
    }>(`(async () => {
      const app = window.__d2Play
      app.flowState.selectedSlotIndex = 0
      await app.frontendRenderer.asyncHandlers.onSelectCharacter(app.flowState)
      await new Promise((r) => setTimeout(r, 400))
      const hasOnSendChat = typeof app.frontendRenderer.asyncHandlers.onSendChat === 'function'
      if (hasOnSendChat) {
        await app.frontendRenderer.asyncHandlers.onSendChat(app.flowState, ${JSON.stringify(lobbyChatText)})
        await new Promise((r) => setTimeout(r, 300))
      }
      const msgs = Array.isArray(app.flowState.chatMessages) ? app.flowState.chatMessages : []
      const entries = Array.isArray(app.flowState.chatEntries) ? app.flowState.chatEntries : []
      const lobbyChatRecorded =
        msgs.some((m) => String(m).includes(${JSON.stringify(lobbyChatText)})) ||
        entries.some((e) => String(e && (e.text || e.message || '')).includes(${JSON.stringify(lobbyChatText)}))
      app.flowState.lobbySubPanel = 'create'
      app.flowState.gameName = ${JSON.stringify(gameName)}
      app.flowState.gamePassword = ''
      app.flowState.maxPlayers = '8'
      app.frontendRenderer.render(performance.now())
      return {
        stage: app.flowState.stage,
        channel: app.flowState.channelName || app.flowState.currentChannel || '',
        hasOnSendChat,
        lobbyChatRecorded,
        chatMessageCount: msgs.length,
        err: app.flowState.lastError || null,
      }
    })()`)
    assertCondition(afterLobby.stage === 'bnet_lobby', `Expected bnet_lobby, got ${JSON.stringify(afterLobby)}`)
    assertCondition(afterLobby.err === null, `Lobby error: ${String(afterLobby.err)}`)
    assertCondition(afterLobby.hasOnSendChat, 'Missing frontendRenderer.asyncHandlers.onSendChat handler')
    assertCondition(afterLobby.lobbyChatRecorded, `Lobby chat line not recorded in flowState: ${JSON.stringify(afterLobby)}`)
    assertCondition(realm.chatWs.connectionCount >= 1, 'Expected active /ws/chat connection on realm server')

    const lobbyShot = await cdp.capturePng('lobby-800x600.png')
    assertCondition(lobbyShot.bytes > 2_000, `Lobby screenshot suspiciously small: ${lobbyShot.bytes} bytes`)

    // 4. Create & enter full-DRLG Act 1 Rogue Encampment game.
    await cdp.evaluate<void>(`(async () => {
      const app = window.__d2Play
      await app.frontendRenderer.asyncHandlers.onCreateGame(app.flowState)
    })()`)

    let enteredInGame = false
    for (let i = 0; i < 80; i++) {
      const st = await cdp.evaluate<{
        readonly inGame: boolean
        readonly areaId: number
        readonly selfX: number
        readonly selfY: number
        readonly err: string | null
      }>(`(() => {
        const app = window.__d2Play
        const w = app.session && app.session.world
        return {
          inGame: Boolean(app.isInGameView()),
          areaId: w ? (w.areaId || 0) : 0,
          selfX: w && w.self ? (w.self.x || 0) : 0,
          selfY: w && w.self ? (w.self.y || 0) : 0,
          err: app.flowState.createGameError || app.flowState.lastError || null,
        }
      })()`)
      if (st.err !== null) {
        throw new Error(`Create/join game error: ${st.err}`)
      }
      if (st.inGame && st.areaId === 1 && st.selfX > 0 && st.selfY > 0) {
        enteredInGame = true
        break
      }
      await sleep(250)
    }
    assertCondition(enteredInGame, 'Timed out waiting for in-game Act 1 Rogue Encampment')
    assertCondition(realm.listRooms()[0]?.hasFullDrlg === true, 'Game room must have full 5-Act DRLG')

    // Let tiles and entity sprites finish hydrating.
    await cdp.evaluate<void>(`(async () => {
      const app = window.__d2Play
      if (app.session && app.session.mapService && app.session.mapService.getLevelViewAsync) {
        await app.session.mapService.getLevelViewAsync(1).catch(() => {})
      }
      for (let i = 0; i < 12; i++) {
        app.renderFrame(performance.now())
        await new Promise((r) => setTimeout(r, 120))
        if (app.tileGpuCache && app.tileGpuCache.loadedPageCount > 0 && i >= 4) break
      }
      if (app.entityArtCache && app.entityArtCache.waitForInflight) {
        await app.entityArtCache.waitForInflight().catch(() => {})
      }
      app.renderFrame(performance.now())
    })()`)

    // 5. Perform real in-game move + cast action + in-game chat and verify packet counters & chat delivery.
    const inGameChatText = 'Browser E2E town check'
    const actionResult = await cdp.evaluate<{
      readonly areaId: number
      readonly beforeX: number
      readonly beforeY: number
      readonly afterX: number
      readonly afterY: number
      readonly movedDist: number
      readonly moveSent: boolean
      readonly castSent: boolean
      readonly inGameChatSeen: boolean
      readonly stillInGame: boolean
      readonly targetX: number
      readonly targetY: number
      readonly phase: string
      readonly packetsInBefore: number
      readonly packetsOutBefore: number
      readonly packetsInAfter: number
      readonly packetsOutAfter: number
    }>(`(async () => {
      const app = window.__d2Play
      const world = app.session.world
      const readStats = () => {
        const ad = app.session.gameAdapter
        const s = ad && ad.stats ? ad.stats : null
        return {
          packetsIn: s && typeof s.packetsIn === 'number' ? s.packetsIn : -1,
          packetsOut: s && typeof s.packetsOut === 'number' ? s.packetsOut : -1,
        }
      }
      const statsBefore = readStats()
      const beforeX = world.self.x
      const beforeY = world.self.y
      const view = app.session.mapService.getActiveLevelView ? app.session.mapService.getActiveLevelView() : null
      const isClearRay = (dx, dy) => {
        if (!view || !view.walkable) return true
        const steps = Math.max(Math.abs(dx), Math.abs(dy))
        for (let s = 1; s <= steps; s++) {
          const wx = Math.round(beforeX + (dx * s) / steps)
          const wy = Math.round(beforeY + (dy * s) / steps)
          const lx = wx - view.subOriginX
          const ly = wy - view.subOriginY
          if (lx < 0 || ly < 0 || lx >= view.subWidth || ly >= view.subHeight || view.walkable[ly * view.subWidth + lx] === 0) {
            return false
          }
          for (const u of world.units.values()) {
            if (u.id === world.selfId && u.unitType === 'player') continue
            if ((u.unitType === 'object' || u.unitType === 'monster') && Math.hypot(u.x - wx, u.y - wy) < 2.2) {
              return false
            }
          }
        }
        return true
      }
      const allDirs = [[0, 7], [-7, 0], [0, -7], [7, 0], [6, 6], [-6, 6], [6, -6], [-6, -6]]
      const clearDirs = allDirs.filter(([dx, dy]) => isClearRay(dx, dy))
      const tryDirs = clearDirs.length > 0 ? clearDirs : allDirs
      let targetX = Math.round(beforeX + tryDirs[0][0])
      let targetY = Math.round(beforeY + tryDirs[0][1])
      let moveSent = false

      for (const [dx, dy] of tryDirs.slice(0, 4)) {
        targetX = Math.round(beforeX + dx)
        targetY = Math.round(beforeY + dy)
        const now = performance.now()
        const sent = Boolean(
          app.session.sendCommand({ type: 'Move', run: true, to: { x: targetX, y: targetY }, x: targetX, y: targetY }, now),
        )
        if (sent) moveSent = true
        if (app.commandMapper && app.commandMapper.assists && app.commandMapper.assists.stepTo) {
          app.commandMapper.assists.stepTo(targetX, targetY, now + 100)
        }
        for (let i = 0; i < 18; i++) {
          await new Promise((r) => setTimeout(r, 80))
          app.renderFrame(performance.now())
          if (Math.hypot(world.self.x - beforeX, world.self.y - beforeY) > 1.0) break
        }
        if (Math.hypot(world.self.x - beforeX, world.self.y - beforeY) > 1.0) break
      }

      // Issue authentic skill cast command (C2S 0x0C right skill on location) + in-game chat (C2S 0x15).
      const castNow = performance.now() + 200
      const castSent = Boolean(
        app.session.sendCommand({ type: 'CastRightSkillOnLocation', x: targetX + 1, y: targetY }, castNow) !== false,
      )
      app.sendChat(${JSON.stringify(inGameChatText)})
      let inGameChatSeen = false
      for (let i = 0; i < 12; i++) {
        await new Promise((r) => setTimeout(r, 60))
        app.renderFrame(performance.now())
        const log = Array.isArray(world.chatLog) ? world.chatLog : []
        if (log.some((e) => String(e && (e.text || e.message || '')).includes(${JSON.stringify(inGameChatText)}))) {
          inGameChatSeen = true
          break
        }
      }
      const afterX = world.self.x
      const afterY = world.self.y
      const statsAfter = readStats()
      return {
        areaId: world.areaId,
        beforeX,
        beforeY,
        afterX,
        afterY,
        movedDist: Math.round(Math.hypot(afterX - beforeX, afterY - beforeY) * 100) / 100,
        moveSent,
        castSent,
        inGameChatSeen,
        stillInGame: Boolean(app.isInGameView()),
        targetX,
        targetY,
        phase: String(app.session.phase || ''),
        packetsInBefore: statsBefore.packetsIn,
        packetsOutBefore: statsBefore.packetsOut,
        packetsInAfter: statsAfter.packetsIn,
        packetsOutAfter: statsAfter.packetsOut,
      }
    })()`)
    assertCondition(actionResult.stillInGame, 'Disconnected during in-game move/cast action')
    assertCondition(actionResult.areaId === 1, `Expected areaId=1 in town, got ${actionResult.areaId}`)
    assertCondition(actionResult.moveSent, `Move command was not sent: ${JSON.stringify(actionResult)}`)
    assertCondition(actionResult.movedDist > 0.5, `Expected player movement > 0.5 subtiles, got ${JSON.stringify(actionResult)}`)
    assertCondition(actionResult.castSent, 'Skill cast command failed to send')
    assertCondition(actionResult.inGameChatSeen, `In-game chat not observed in world.chatLog: ${JSON.stringify(actionResult)}`)
    assertCondition(
      actionResult.packetsOutBefore >= 0 && actionResult.packetsOutAfter >= actionResult.packetsOutBefore + 3,
      `Expected packetsOut to increase by >= 3 (move+cast+chat), got ${JSON.stringify(actionResult)}`,
    )
    assertCondition(
      actionResult.packetsInBefore >= 0 && actionResult.packetsInAfter > actionResult.packetsInBefore,
      `Expected packetsIn to increase after actions, got ${JSON.stringify(actionResult)}`,
    )

    // 6. Multi-resolution screenshot capture & non-blank pixel variance checks (800x600, 1068x600, 1280x720).
    const screenshots: Array<{
      readonly resolution: string
      readonly path: string
      readonly bytes: number
      readonly canvas: CanvasCheckResult
    }> = []

    for (const resSpec of RESOLUTIONS) {
      await cdp.setViewport(resSpec.width, resSpec.height)
      const canvasCheck = await cdp.evaluate<CanvasCheckResult>(`(async () => {
        const app = window.__d2Play
        for (let i = 0; i < 3; i++) {
          app.renderFrame(performance.now())
          await new Promise((r) => setTimeout(r, 80))
        }
        const viewCanvas = document.getElementById('view')
        const hudCanvas = document.getElementById('d2-hud-canvas')
        const rect = viewCanvas ? viewCanvas.getBoundingClientRect() : { width: 0, height: 0 }
        let nonBlackRatio = 0
        let distinctColorBuckets = 0
        if (viewCanvas instanceof HTMLCanvasElement && viewCanvas.width > 0 && viewCanvas.height > 0) {
          const gl = viewCanvas.getContext('webgl2') || viewCanvas.getContext('webgl')
          if (gl) {
            app.renderFrame(performance.now())
            const w = viewCanvas.width
            const h = viewCanvas.height
            const px = new Uint8Array(w * h * 4)
            gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px)
            const buckets = new Set()
            let sampled = 0
            let nonBlack = 0
            const stride = 4 * 17
            for (let i = 0; i < px.length; i += stride) {
              const r = px[i] || 0
              const g = px[i + 1] || 0
              const b = px[i + 2] || 0
              sampled++
              if (r > 10 || g > 10 || b > 12) nonBlack++
              buckets.add(((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4))
            }
            nonBlackRatio = sampled > 0 ? Math.round((nonBlack / sampled) * 10000) / 10000 : 0
            distinctColorBuckets = buckets.size
          }
        }
        let hudNonTransparentRatio = 0
        if (hudCanvas instanceof HTMLCanvasElement && hudCanvas.width > 0 && hudCanvas.height > 0) {
          const ctx = hudCanvas.getContext('2d')
          if (ctx) {
            const img = ctx.getImageData(0, 0, hudCanvas.width, hudCanvas.height).data
            let sampled = 0
            let visible = 0
            for (let i = 3; i < img.length; i += 4 * 23) {
              sampled++
              if ((img[i] || 0) > 20) visible++
            }
            hudNonTransparentRatio = sampled > 0 ? Math.round((visible / sampled) * 10000) / 10000 : 0
          }
        }
        return {
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight,
          viewWidth: viewCanvas instanceof HTMLCanvasElement ? viewCanvas.width : 0,
          viewHeight: viewCanvas instanceof HTMLCanvasElement ? viewCanvas.height : 0,
          rectWidth: Math.round(rect.width),
          rectHeight: Math.round(rect.height),
          nonBlackRatio,
          distinctColorBuckets,
          hudWidth: hudCanvas instanceof HTMLCanvasElement ? hudCanvas.width : 0,
          hudHeight: hudCanvas instanceof HTMLCanvasElement ? hudCanvas.height : 0,
          hudNonTransparentRatio,
        }
      })()`)

      const shot = await cdp.capturePng(resSpec.file)
      assertCondition(shot.bytes > 5_000, `${resSpec.file} too small (${shot.bytes} bytes)`)
      assertCondition(
        canvasCheck.innerWidth === resSpec.width && canvasCheck.innerHeight === resSpec.height,
        `Viewport mismatch at ${resSpec.width}x${resSpec.height}: got ${canvasCheck.innerWidth}x${canvasCheck.innerHeight}`,
      )
      assertCondition(
        canvasCheck.viewWidth > 0 && canvasCheck.viewHeight > 0 && canvasCheck.rectWidth > 0 && canvasCheck.rectHeight > 0,
        `Invalid canvas dimensions at ${resSpec.width}x${resSpec.height}: ${JSON.stringify(canvasCheck)}`,
      )
      assertCondition(
        canvasCheck.nonBlackRatio > 0.05 && canvasCheck.distinctColorBuckets >= 8,
        `Blank or flat scene render at ${resSpec.width}x${resSpec.height}: ${JSON.stringify(canvasCheck)}`,
      )
      assertCondition(
        canvasCheck.hudWidth > 0 && canvasCheck.hudHeight > 0 && canvasCheck.hudNonTransparentRatio > 0.01,
        `HUD canvas invisible or empty at ${resSpec.width}x${resSpec.height}: ${JSON.stringify(canvasCheck)}`,
      )
      screenshots.push({
        resolution: `${resSpec.width}x${resSpec.height}`,
        path: shot.path,
        bytes: shot.bytes,
        canvas: canvasCheck,
      })
    }
    // Verify canvas layout actually adapted across 800x600 -> 1068x600 -> 1280x720.
    assertCondition(
      screenshots.length === 3 &&
        screenshots[0]!.canvas.rectWidth < screenshots[1]!.canvas.rectWidth &&
        screenshots[1]!.canvas.rectWidth < screenshots[2]!.canvas.rectWidth &&
        screenshots[0]!.canvas.rectHeight < screenshots[1]!.canvas.rectHeight &&
        screenshots[1]!.canvas.rectHeight < screenshots[2]!.canvas.rectHeight,
      `Canvas bounding box did not scale across viewports: ${JSON.stringify(screenshots.map((s) => ({ res: s.resolution, rect: [s.canvas.rectWidth, s.canvas.rectHeight], view: [s.canvas.viewWidth, s.canvas.viewHeight] })))}`,
    )

    // 7. Save & exit cleanly via session.leaveGame() + returnToLobby(), wait for /ws/game close & lock release.
    await cdp.evaluate<void>(`(async () => {
      const app = window.__d2Play
      await app.session.leaveGame()
      if (app.isInGameView()) {
        app.returnToLobby()
      }
      app.frontendRenderer.render(performance.now())
    })()`)

    const exitDeadline = Date.now() + 10_000
    while (Date.now() < exitDeadline) {
      const lockFiles = listLockFilesOnDisk(dataDir)
      const activeLocks = await realm.storage.locks.listLocks()
      if (realm.gameWs.connectionCount === 0 && lockFiles.length === 0 && activeLocks.length === 0) {
        break
      }
      await sleep(50)
    }
    assertCondition(
      realm.gameWs.connectionCount === 0,
      `Expected 0 active /ws/game connections after Save & Exit, got ${realm.gameWs.connectionCount}`,
    )

    // 8. Verify <char>.d2s exists on disk, checksum + parse valid, and locks/ empty!
    const d2sPath = join(dataDir, 'chars', `${charName.toLowerCase()}.d2s`)
    assertCondition(existsSync(d2sPath), `Missing persisted save on disk: ${d2sPath}`)
    const d2sBytes = new Uint8Array(readFileSync(d2sPath))
    const tables = getDefault113cItemDataTables()
    assertCondition(verifyD2sChecksum(d2sBytes), '.d2s checksum verification failed')
    const parsedSave = tryReadD2sSave113c(d2sBytes, tables)
    assertCondition(parsedSave.ok, `.d2s parse failed: ${parsedSave.ok ? '' : `${parsedSave.errorCode}: ${parsedSave.reason}`}`)
    const decodedSave = readD2sSave113c(d2sBytes, tables)
    assertCondition(decodedSave.name === charName && decodedSave.classId === 1, 'Saved char identity mismatch')

    const remainingLocks = listLockFilesOnDisk(dataDir)
    assertCondition(remainingLocks.length === 0, `Leftover lock files in locks/: ${remainingLocks.join(', ')}`)

    assertCondition(
      realm.saveCoordinator.totalSucceeded >= 1,
      `Expected >= 1 persisted SaveCoordinator write on Save & Exit, got ${realm.saveCoordinator.totalSucceeded}`,
    )

    // 9. Verify GET /admin/api/status reports storageErrorCount === 0, workerCrashCount === 0, onlinePlayers === 0.
    const adminRes = await fetch(`${realm.admin.url}/admin/api/status`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    })
    assertCondition(adminRes.status === 200, `Admin status returned HTTP ${adminRes.status}`)
    const adminJson = (await adminRes.json()) as {
      readonly ok: boolean
      readonly status: {
        readonly storageErrorCount: number
        readonly workerCrashCount: number
        readonly onlinePlayers: number
      }
    }
    assertCondition(adminJson.ok === true, 'Admin status ok !== true')
    assertCondition(adminJson.status.storageErrorCount === 0, `storageErrorCount=${adminJson.status.storageErrorCount}`)
    assertCondition(adminJson.status.workerCrashCount === 0, `workerCrashCount=${adminJson.status.workerCrashCount}`)
    assertCondition(adminJson.status.onlinePlayers === 0, `onlinePlayers=${adminJson.status.onlinePlayers}`)

    // 10. Assert strict network, exact-origin/exact-pathname WS token hygiene, and zero-error invariants!
    const realmWsOrigin = new URL(realm.wsBaseUrl).origin
    const parsedRealmWs = cdp.allWsUrls
      .map((raw) => ({ raw, parsed: tryParseUrl(raw) }))
      .filter((item): item is { readonly raw: string; readonly parsed: URL } => item.parsed !== null && item.parsed.origin === realmWsOrigin)
    const realmWsUrls = parsedRealmWs.map((item) => item.raw)
    assertCondition(
      parsedRealmWs.some((item) => item.parsed.pathname === '/ws/chat'),
      `Missing /ws/chat in ${JSON.stringify(realmWsUrls)}`,
    )
    assertCondition(
      parsedRealmWs.some((item) => item.parsed.pathname === '/ws/game'),
      `Missing /ws/game in ${JSON.stringify(realmWsUrls)}`,
    )
    const wsTokenViolations = realmWsUrls.filter((u) => hasForbiddenWsQueryToken(u))
    assertCondition(
      wsTokenViolations.length === 0,
      `Forbidden auth token query parameter on realm WS URL(s): ${JSON.stringify(wsTokenViolations)}`,
    )
    assertCondition(
      cdp.realmApiRequests.some((r) => r.pathname === '/api/v1/auth/register'),
      'Missing /api/v1/auth/register request',
    )
    assertCondition(
      cdp.realmApiRequests.some((r) => r.pathname === '/api/v1/auth/login'),
      'Missing /api/v1/auth/login request',
    )
    assertCondition(
      cdp.realmApiRequests.some((r) => r.pathname === '/api/v1/characters'),
      'Missing /api/v1/characters request',
    )
    assertCondition(
      cdp.realmApiRequests.some((r) => r.pathname === '/api/v1/games'),
      'Missing /api/v1/games request',
    )
    assertCondition(
      cdp.realmNetworkFailures.length === 0,
      `Failed realm network/CORS requests: ${JSON.stringify(cdp.realmNetworkFailures)}`,
    )
    assertCondition(
      cdp.pageExceptions.length === 0,
      `Uncaught page exceptions: ${JSON.stringify(cdp.pageExceptions)}`,
    )
    assertCondition(
      cdp.consoleErrors.length === 0,
      `Console errors: ${JSON.stringify(cdp.consoleErrors)}`,
    )

    const summary = {
      ok: true,
      port: opts.port,
      outDir: opts.outDir,
      realmUrl: realm.url,
      character: {
        name: decodedSave.name,
        classId: decodedSave.classId,
        level: decodedSave.attributes.level,
        d2sBytes: d2sBytes.byteLength,
        checksumValid: true,
        itemsCount: decodedSave.items.length,
      },
      lobby: {
        channel: afterLobby.channel,
        screenshot: lobbyShot,
      },
      action: actionResult,
      screenshots,
      realmApiRequestCount: cdp.realmApiRequests.length,
      realmWsUrls,
      wsTokenViolations: wsTokenViolations.length,
      realmNetworkFailures: cdp.realmNetworkFailures.length,
      consoleErrors: cdp.consoleErrors.length,
      ignoredConsoleMessages: cdp.ignoredConsoleMessages.length,
      pageExceptions: cdp.pageExceptions.length,
      remainingLocks: remainingLocks.length,
      saveCoordinatorSucceeded: realm.saveCoordinator.totalSucceeded,
      adminStatus: {
        storageErrorCount: adminJson.status.storageErrorCount,
        workerCrashCount: adminJson.status.workerCrashCount,
        onlinePlayers: adminJson.status.onlinePlayers,
      },
    }

    console.log(JSON.stringify(summary, null, 2))
    console.log('VERIFY_REALM_CLIENT_BROWSER_OK')
  } finally {
    await cleanup()
    process.removeListener('SIGINT', onSigInt)
    process.removeListener('SIGTERM', onSigTerm)
  }
}

void run().catch((err: unknown) => {
  console.error(
    `[verify-realm-client-browser] FAILED: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`,
  )
  process.exit(1)
})
