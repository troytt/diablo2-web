#!/usr/bin/env npx tsx
/**
 * Layer 2 Dual-Resolution Headless Chromium Multiplayer Golden E2E Verifier.
 *
 * Starts a real full 5-Act DRLG `startRealmServer`, spawns Vite on an ephemeral localhost
 * port (never touching port 8080), drives `play.html` in headless Chromium as Player 1
 * alongside 7 live Node WebSocket peers across all 7 1.13c classes, enforces mandatory
 * `0 missingArt` (`window.__d2MissingArt`), `0 consoleErrors`, `0 pageExceptions`, and
 * `0 httpFailures`, and verifies 4 multiplayer UI states at BOTH `800x600` AND `1280x720`:
 *   1. 8-Player Party Screen (`P` key, all 7 peers across all 7 classes, mutual party IDs)
 *   2. Live Trade Window (item + gold offer active from both players)
 *   3. Hostile / PvP Relation State (`S2C 0x8C` hostile icon + flags in Party Screen)
 *   4. Post-`0x5C` Peer Leave Cleanup (5 peers exit cleanly via `C2S 0x69`, zero ghost entries)
 *
 * Usage:
 *   npx tsx tools/verify-mp-golden-browser.ts [--out-dir=<dir>] [--port=<port>]
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocket as NodeWebSocket, type RawData } from 'ws'
import {
  D2gsS2cFramer,
  RealmGameFrameType,
  createRealmOnlineFlow,
  decodeD2gsItemPacket,
  decodeRealmGameFrame,
  getDefault113cItemDataTables,
  verifyD2sChecksum,
  writeD2sChecksum,
  type CharClassId,
  type GameServerAdapter,
  type RealmOnlineFlow,
  type RealmWebSocketCtor,
  type RealmWebSocketLike,
} from '../src/netproto/index.ts'
import { startRealmServer, type RealmServerHandle } from '../realm-server/index.ts'
import { findChromeBinary } from './find-chrome.ts'

const REPO_ROOT = process.cwd()
const DRLG_DIR = resolve(REPO_ROOT, 'public', 'act-packs', 'tiles')
const REALM_SAVES_DIR = resolve(REPO_ROOT, 'tests', 'fixtures', 'oracle', 'realm', 'saves')
const TABLES = getDefault113cItemDataTables()

const RESOLUTIONS: ReadonlyArray<{ readonly width: number; readonly height: number; readonly tag: string }> = [
  { width: 800, height: 600, tag: '800x600' },
  { width: 1280, height: 720, tag: '1280x720' },
]

const PEER_SPECS: ReadonlyArray<{
  readonly username: string
  readonly charName: string
  readonly classId: CharClassId
}> = [
  { username: 'mppeer1', charName: 'PeerPaladin', classId: 3 },
  { username: 'mppeer2', charName: 'PeerAmazon', classId: 0 },
  { username: 'mppeer3', charName: 'PeerNecro', classId: 2 },
  { username: 'mppeer4', charName: 'PeerBarb', classId: 4 },
  { username: 'mppeer5', charName: 'PeerDruid', classId: 5 },
  { username: 'mppeer6', charName: 'PeerSin', classId: 6 },
  { username: 'mppeer7', charName: 'PeerSorcTwo', classId: 1 },
]

interface CliOptions {
  readonly outDir: string
  readonly port: number
}

function parseCliArgs(argv: readonly string[]): CliOptions {
  let outDir = join(tmpdir(), 'd2-mp-golden-browser-e2e')
  let port = 0
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg.startsWith('--out-dir=')) {
      outDir = resolve(arg.slice('--out-dir='.length).trim())
      continue
    }
    if (arg === '--out-dir') {
      outDir = resolve((argv[++i] ?? '').trim())
      continue
    }
    if (arg.startsWith('--port=')) {
      port = Number.parseInt(arg.slice('--port='.length), 10)
      continue
    }
    if (arg === '--port') {
      port = Number.parseInt(argv[++i] ?? '0', 10)
      continue
    }
    throw new Error(`Unknown CLI argument: ${arg}`)
  }
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid --port value: ${String(port)}`)
  }
  if (port === 8080) {
    throw new Error('Port 8080 is forbidden for browser verification; use ephemeral port 0')
  }
  return { outDir, port }
}

function sleep(ms: number): Promise<void> {
  return new Promise((res) => setTimeout(res, ms))
}

function assertCondition(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`Assertion failed: ${msg}`)
}

async function waitUntil(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs: number,
  intervalMs: number,
  label: string,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    await sleep(intervalMs)
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`)
}

export const FORBIDDEN_PNG_METADATA_CHUNKS: ReadonlySet<string> = new Set([
  'tEXt',
  'iTXt',
  'zTXt',
  'eXIf',
  'caBX',
  'c2pa',
])
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

export function stripPngMetadataChunks(buf: Buffer): Buffer {
  assertCondition(
    buf.byteLength >= 8 && buf.subarray(0, 8).equals(PNG_SIGNATURE),
    `Invalid PNG buffer (length=${buf.byteLength})`,
  )
  const kept: Buffer[] = [buf.subarray(0, 8)]
  let offset = 8
  while (offset < buf.byteLength) {
    assertCondition(offset + 12 <= buf.byteLength, `Truncated PNG chunk header at offset ${offset}`)
    const dataLen = buf.readUInt32BE(offset)
    const chunkType = buf.subarray(offset + 4, offset + 8).toString('ascii')
    const chunkEnd = offset + 12 + dataLen
    assertCondition(chunkEnd <= buf.byteLength, `Truncated PNG chunk ${chunkType} at offset ${offset}`)
    if (!FORBIDDEN_PNG_METADATA_CHUNKS.has(chunkType)) {
      kept.push(buf.subarray(offset, chunkEnd))
    }
    offset = chunkEnd
  }
  return Buffer.concat(kept)
}

async function pickFreePort(preferredPort: number): Promise<number> {
  if (preferredPort === 8080) {
    throw new Error('Port 8080 is forbidden for browser verification; use ephemeral port 0')
  }
  for (let attempt = 0; attempt < 5; attempt++) {
    const port = await new Promise<number>((resolvePort, rejectPort) => {
      const srv = createNetServer()
      srv.once('error', rejectPort)
      srv.once('listening', () => {
        const addr = srv.address()
        const boundPort = typeof addr === 'object' && addr !== null ? addr.port : 0
        srv.close(() => resolvePort(boundPort))
      })
      srv.listen(preferredPort, '127.0.0.1')
    })
    if (port > 0 && port !== 8080) return port
  }
  throw new Error('Failed to acquire a non-8080 ephemeral localhost port')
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
      // fall through
    }
  }
  try {
    proc.kill(sig)
  } catch {
    // ignore
  }
}

async function terminateProcess(proc: ChildProcess | null): Promise<void> {
  if (proc === null || isProcessExited(proc)) return
  await new Promise<void>((resolveExit) => {
    let settled = false
    let killTimer: ReturnType<typeof setTimeout> | null = null
    const done = (): void => {
      if (settled) return
      settled = true
      if (killTimer !== null) clearTimeout(killTimer)
      proc.removeListener('exit', done)
      proc.removeListener('close', done)
      resolveExit()
    }
    proc.once('exit', done)
    proc.once('close', done)
    signalProcessGroup(proc, 'SIGTERM')
    killTimer = setTimeout(() => {
      if (!isProcessExited(proc)) signalProcessGroup(proc, 'SIGKILL')
      setTimeout(done, 800).unref()
    }, 1500)
    killTimer.unref()
  })
}

async function waitForHttpReady(url: string, proc: ChildProcess, getStderr: () => string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (isProcessExited(proc)) {
      throw new Error(`Vite exited early: ${getStderr().slice(-800)}`)
    }
    try {
      const res = await fetch(url)
      if (res.status === 200) return
    } catch {
      // wait
    }
    await sleep(150)
  }
  throw new Error(`Timed out waiting for ${url}`)
}

function patchD2sCharName(baseBytes: Uint8Array, charName: string): Uint8Array {
  const out = baseBytes.slice()
  for (let i = 0; i < 16; i++) {
    out[0x14 + i] = i < charName.length ? charName.charCodeAt(i) & 0xff : 0
  }
  writeD2sChecksum(out)
  assertCondition(verifyD2sChecksum(out), `D2S checksum failed for ${charName}`)
  return out
}

function rawDataToUint8(data: RawData): Uint8Array {
  if (Buffer.isBuffer(data)) {
    const out = new Uint8Array(data.byteLength)
    out.set(data)
    return out
  }
  if (Array.isArray(data)) {
    const merged = Buffer.concat(data)
    const out = new Uint8Array(merged.byteLength)
    out.set(merged)
    return out
  }
  return new Uint8Array(data.slice(0))
}

interface NodePeer {
  readonly spec: (typeof PEER_SPECS)[number]
  readonly flow: RealmOnlineFlow
  readonly itemsByCode: Map<string, number>
  readonly tradeActions: number[]
  selfId: number
  adapter: GameServerAdapter | null
}

function createNodePeer(baseUrl: string, spec: (typeof PEER_SPECS)[number]): NodePeer {
  const peer: NodePeer = {
    spec,
    flow: null as unknown as RealmOnlineFlow,
    itemsByCode: new Map<string, number>(),
    tradeActions: [],
    selfId: 0,
    adapter: null,
  }
  const WebSocketCtor: RealmWebSocketCtor = class PeerWs implements RealmWebSocketLike {
    binaryType = 'arraybuffer'
    onopen: ((ev: unknown) => void) | null = null
    onmessage: ((ev: { readonly data: unknown }) => void) | null = null
    onerror: ((ev: unknown) => void) | null = null
    onclose: ((ev: { readonly code?: number; readonly reason?: string }) => void) | null = null
    private readonly ws: NodeWebSocket
    private readonly framer: D2gsS2cFramer | null

    constructor(url: string, protocols?: string | string[]) {
      this.framer = url.endsWith('/ws/game') ? new D2gsS2cFramer() : null
      this.ws = protocols !== undefined ? new NodeWebSocket(url, protocols) : new NodeWebSocket(url)
      this.ws.on('open', () => this.onopen?.({}))
      this.ws.on('message', (data: RawData, isBinary: boolean) => {
        if (isBinary) {
          const bytes = rawDataToUint8(data)
          if (this.framer !== null) {
            try {
              const frame = decodeRealmGameFrame(bytes)
              if (frame.frameType === RealmGameFrameType.DATA && frame.payload.byteLength > 0) {
                for (const p of this.framer.push(frame.payload)) {
                  if (p.bytes.byteLength > 0 && (p.bytes[0] === 0x9c || p.bytes[0] === 0x9d)) {
                    try {
                      const dec = decodeD2gsItemPacket(p.bytes, TABLES)
                      if (dec.container === 'inventory') peer.itemsByCode.set(dec.code.trim(), dec.id >>> 0)
                    } catch {
                      // ignore
                    }
                  }
                }
              }
            } catch {
              // ignore
            }
          }
          const copy = new Uint8Array(bytes.byteLength)
          copy.set(bytes)
          this.onmessage?.({ data: copy.buffer })
        } else {
          this.onmessage?.({ data: Buffer.from(rawDataToUint8(data)).toString('utf8') })
        }
      })
      this.ws.on('error', (err: Error) => this.onerror?.(err))
      this.ws.on('close', (code: number, reason: Buffer) =>
        this.onclose?.({ code, reason: reason.toString('utf8') }),
      )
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
      if (this.ws.readyState === NodeWebSocket.OPEN || this.ws.readyState === NodeWebSocket.CONNECTING) {
        if (code !== undefined) this.ws.close(code, reason)
        else this.ws.close()
      }
    }
  }
  ;(peer as { flow: RealmOnlineFlow }).flow = createRealmOnlineFlow({
    baseUrl,
    itemTables: TABLES,
    WebSocketCtor,
    requestTimeoutMs: 20_000,
    wsConnectTimeoutMs: 20_000,
    gameHandshakeTimeoutMs: 20_000,
  })
  return peer
}

class CdpClient {
  private readonly ws: WebSocket
  private readonly outDir: string
  private nextId = 0
  private readonly pending = new Map<
    number,
    { readonly resolve: (v: Record<string, unknown>) => void; readonly reject: (e: Error) => void; readonly timer: ReturnType<typeof setTimeout> }
  >()
  readonly consoleErrors: string[] = []
  readonly ignoredConsoleMessages: string[] = []
  readonly pageExceptions: string[] = []
  readonly httpFailures: Array<{ readonly url: string; readonly status: number }> = []

  private constructor(ws: WebSocket, outDir: string) {
    this.ws = ws
    this.outDir = outDir
    ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data)) as {
        readonly id?: number
        readonly method?: string
        readonly params?: Record<string, unknown>
        readonly result?: Record<string, unknown>
        readonly error?: { readonly message?: string }
      }
      if (typeof msg.id === 'number') {
        const call = this.pending.get(msg.id)
        if (call !== undefined) {
          this.pending.delete(msg.id)
          clearTimeout(call.timer)
          if (msg.error !== undefined) call.reject(new Error(msg.error.message ?? JSON.stringify(msg.error)))
          else call.resolve(msg.result ?? {})
        }
        return
      }
      const method = msg.method ?? ''
      const params = msg.params ?? {}
      if (method === 'Network.responseReceived') {
        const resp = params.response as { readonly url?: unknown; readonly status?: unknown } | undefined
        const url = typeof resp?.url === 'string' ? resp.url : ''
        const status = typeof resp?.status === 'number' ? resp.status : 0
        if (status >= 400 && !url.includes('favicon.ico')) {
          this.httpFailures.push({ url, status })
        }
      } else if (method === 'Runtime.consoleAPICalled' && params.type === 'error') {
        const args = Array.isArray(params.args)
          ? (params.args as Array<{ readonly value?: unknown; readonly description?: unknown }>)
          : []
        const text = args
          .map((a) => (a.value !== undefined ? String(a.value) : typeof a.description === 'string' ? a.description : ''))
          .join(' ')
        if (text.includes('favicon.ico')) {
          this.ignoredConsoleMessages.push(text)
        } else {
          this.consoleErrors.push(text)
        }
      } else if (method === 'Runtime.exceptionThrown') {
        const details = params.exceptionDetails as
          | { readonly text?: unknown; readonly exception?: { readonly description?: unknown } }
          | undefined
        this.pageExceptions.push(String(details?.exception?.description ?? details?.text ?? JSON.stringify(details)))
      }
    }
  }

  static async connect(wsUrl: string, outDir: string): Promise<CdpClient> {
    const ws = new WebSocket(wsUrl)
    await new Promise<void>((res, rej) => {
      const t = setTimeout(() => rej(new Error('CDP connect timeout')), 30_000)
      t.unref()
      ws.onopen = () => {
        clearTimeout(t)
        res()
      }
      ws.onerror = (e) => {
        clearTimeout(t)
        rej(new Error(`CDP connect error: ${String(e)}`))
      }
    })
    const cdp = new CdpClient(ws, outDir)
    await cdp.send('Runtime.enable')
    await cdp.send('Page.enable')
    await cdp.send('Network.enable')
    return cdp
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const id = ++this.nextId
    return new Promise((resolveCall, rejectCall) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        rejectCall(new Error(`CDP timeout on ${method}`))
      }, 30_000)
      timer.unref()
      this.pending.set(id, { resolve: resolveCall, reject: rejectCall, timer })
      this.ws.send(JSON.stringify({ id, method, params }))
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
    return (res.result as { readonly value?: T } | undefined)?.value as T
  }

  async setViewport(width: number, height: number): Promise<void> {
    await this.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    })
    await this.evaluate<void>(`(() => { window.dispatchEvent(new Event('resize')); })()`)
    await sleep(300)
  }

  async capturePng(fileName: string): Promise<{ readonly path: string; readonly bytes: number }> {
    const res = await this.send('Page.captureScreenshot', { format: 'png' })
    const rawBuf = Buffer.from(typeof res.data === 'string' ? res.data : '', 'base64')
    const cleanBuf = stripPngMetadataChunks(rawBuf)
    mkdirSync(this.outDir, { recursive: true })
    const fullPath = join(this.outDir, fileName)
    writeFileSync(fullPath, cleanBuf)
    return { path: fullPath, bytes: cleanBuf.byteLength }
  }

  close(): void {
    try {
      this.ws.close()
    } catch {
      // ignore
    }
  }
}

async function readMissingArt(cdp: CdpClient): Promise<string[] | null> {
  return await cdp.evaluate<string[] | null>(
    `(() => { const a = window.__d2MissingArt; return Array.isArray(a) ? a.map((e) => JSON.stringify(e)) : null; })()`,
  )
}

function assertZeroMissingArt(missingArt: string[] | null, context: string): asserts missingArt is string[] {
  assertCondition(
    missingArt !== null,
    `${context}: window.__d2MissingArt is uninitialized (not an array)`,
  )
  assertCondition(
    missingArt.length === 0,
    `${context}: expected 0 missingArt entries, got ${missingArt.length}: ${JSON.stringify(missingArt)}`,
  )
}

interface DualResShotSummary {
  readonly tag: string
  readonly path: string
  readonly bytes: number
  readonly hudRatio: number
  readonly sceneRatio: number
  readonly missingArtCount: number
}

async function captureDualRes(
  cdp: CdpClient,
  prefix: string,
): Promise<DualResShotSummary[]> {
  const out: DualResShotSummary[] = []
  for (const r of RESOLUTIONS) {
    await cdp.setViewport(r.width, r.height)
    const check = await cdp.evaluate<{ readonly hudRatio: number; readonly sceneRatio: number }>(`(async () => {
      const app = window.__d2Play
      for (let i = 0; i < 3; i++) {
        app.renderFrame(performance.now())
        await new Promise((res) => setTimeout(res, 70))
      }
      if (app.entityArtCache && app.entityArtCache.waitForInflight) {
        await app.entityArtCache.waitForInflight().catch(() => {})
        app.renderFrame(performance.now())
      }
      const viewCanvas = document.getElementById('view')
      const hudCanvas = document.getElementById('d2-hud-canvas')
      let sceneRatio = 0
      if (viewCanvas instanceof HTMLCanvasElement && viewCanvas.width > 0 && viewCanvas.height > 0) {
        const gl = viewCanvas.getContext('webgl2') || viewCanvas.getContext('webgl')
        if (gl) {
          app.renderFrame(performance.now())
          const px = new Uint8Array(viewCanvas.width * viewCanvas.height * 4)
          gl.readPixels(0, 0, viewCanvas.width, viewCanvas.height, gl.RGBA, gl.UNSIGNED_BYTE, px)
          let sampled = 0
          let nonBlack = 0
          for (let i = 0; i < px.length; i += 4 * 23) {
            sampled++
            if ((px[i] || 0) > 10 || (px[i + 1] || 0) > 10 || (px[i + 2] || 0) > 12) nonBlack++
          }
          sceneRatio = sampled > 0 ? Math.round((nonBlack / sampled) * 10000) / 10000 : 0
        }
      }
      let hudRatio = 0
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
          hudRatio = sampled > 0 ? Math.round((visible / sampled) * 10000) / 10000 : 0
        }
      }
      return { hudRatio, sceneRatio }
    })()`)
    const shot = await cdp.capturePng(`${prefix}-${r.tag}.png`)
    const missingArt = await readMissingArt(cdp)
    assertCondition(shot.bytes > 5_000, `${prefix}-${r.tag}.png too small (${shot.bytes} bytes)`)
    assertCondition(check.sceneRatio > 0.05, `${prefix}-${r.tag} blank WebGL scene (${check.sceneRatio})`)
    assertCondition(check.hudRatio > 0.01, `${prefix}-${r.tag} invisible HUD canvas (${check.hudRatio})`)
    assertZeroMissingArt(missingArt, `${prefix}-${r.tag}`)
    out.push({
      tag: r.tag,
      path: shot.path,
      bytes: shot.bytes,
      hudRatio: check.hudRatio,
      sceneRatio: check.sceneRatio,
      missingArtCount: missingArt.length,
    })
  }
  return out
}

async function run(): Promise<void> {
  const opts = parseCliArgs(process.argv.slice(2))
  assertCondition(existsSync(DRLG_DIR), `Missing full 5-Act DRLG directory: ${DRLG_DIR}`)
  const viteBin = resolve(REPO_ROOT, 'node_modules', '.bin', 'vite')
  const chromeBin = findChromeBinary()
  const vitePort = await pickFreePort(opts.port)
  const viteOrigin = `http://127.0.0.1:${vitePort}`

  const dataDir = mkdtempSync(join(tmpdir(), 'd2-mp-browser-data-'))
  const chromeUserDataDir = mkdtempSync(join(tmpdir(), 'd2-mp-browser-chrome-'))
  const heroSave = new Uint8Array(readFileSync(join(REALM_SAVES_DIR, 'RealmHero.d2s')))
  const mateSave = new Uint8Array(readFileSync(join(REALM_SAVES_DIR, 'RealmMate.d2s')))

  let realm: RealmServerHandle | null = null
  let viteProc: ChildProcess | null = null
  let chromeProc: ChildProcess | null = null
  let cdp: CdpClient | null = null
  const peers: NodePeer[] = []

  const cleanup = async (): Promise<void> => {
    await Promise.all(peers.map((p) => p.flow.close().catch(() => {})))
    cdp?.close()
    cdp = null
    await terminateProcess(chromeProc)
    chromeProc = null
    await terminateProcess(viteProc)
    viteProc = null
    if (realm !== null) {
      await realm.close().catch(() => {})
      realm = null
    }
    rmSync(chromeUserDataDir, { recursive: true, force: true })
    rmSync(dataDir, { recursive: true, force: true })
  }

  try {
    realm = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir,
      drlgBundleDir: DRLG_DIR,
      workerMode: 'inline',
      tickIntervalMs: 40,
      corsAllowedOrigins: [viteOrigin, `http://localhost:${vitePort}`],
      logLevel: 'warn',
      scryptParams: { N: 1024, r: 8, p: 1 },
      limits: {
        maxConnectionsPerIp: 64,
        rateLimit: {
          register: { maxRequests: 200, windowMs: 60_000, burst: 200 },
          login: { maxRequests: 200, windowMs: 60_000, burst: 200 },
          api: { maxRequests: 2_000, windowMs: 60_000, burst: 2_000 },
        },
      },
    })

    let viteStderr = ''
    viteProc = spawn(
      viteBin,
      ['--host', '127.0.0.1', '--port', String(vitePort), '--strictPort', '--clearScreen', 'false'],
      { cwd: REPO_ROOT, detached: process.platform !== 'win32', stdio: ['ignore', 'ignore', 'pipe'] },
    )
    viteProc.stderr?.on('data', (chunk: Buffer) => {
      viteStderr += chunk.toString('utf8')
    })
    await waitForHttpReady(`${viteOrigin}/play.html`, viteProc, () => viteStderr, 30_000)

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
      await sleep(150)
      try {
        const line = readFileSync(join(chromeUserDataDir, 'DevToolsActivePort'), 'utf8').trim().split('\n')[0]
        if (line && line.length > 0) cdpPort = line
      } catch {
        // wait
      }
    }
    assertCondition(cdpPort !== null, `Chrome DevTools port failed: ${chromeStderr.slice(-500)}`)

    let pageWsUrl: string | null = null
    for (let i = 0; i < 100 && pageWsUrl === null; i++) {
      await sleep(150)
      try {
        const targets = (await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json()) as Array<{
          readonly type?: string
          readonly webSocketDebuggerUrl?: string
        }>
        pageWsUrl = targets.find((t) => t.type === 'page')?.webSocketDebuggerUrl ?? null
      } catch {
        // wait
      }
    }
    assertCondition(pageWsUrl !== null, 'No CDP page target')

    cdp = await CdpClient.connect(pageWsUrl, opts.outDir)
    await cdp.setViewport(800, 600)
    await cdp.send('Page.navigate', { url: `${viteOrigin}/play.html?realmUrl=${encodeURIComponent(realm.url)}` })

    await waitUntil(
      () =>
        cdp!.evaluate<boolean>(
          `Boolean(window.__d2Play && window.__d2Play.ready && window.__d2Play.frontendRenderer && window.__d2Play.frontendRenderer.asyncHandlers)`,
        ),
      150_000,
      500,
      'window.__d2Play ready',
    )
    await cdp.evaluate<void>(`window.__d2Play.assetsReadyPromise.catch(() => {})`)

    // 1. Register & create BrowserHost (Sorceress), import RealmHero save (r01 + 5000g), enter game!
    const hostChar = 'BrowserHost'
    const gameName = 'MpBrowserGolden'
    await cdp.evaluate<void>(`(async () => {
      const app = window.__d2Play
      app.flowState.stage = 'bnet_connecting'
      await app.frontendRenderer.asyncHandlers.onConnect(app.flowState)
      app.flowState.accountName = 'mphostbrowser'
      app.flowState.accountPassword = 'MpBrowserPass123!'
      app.flowState.playMode = 'bnet'
      await app.frontendRenderer.asyncHandlers.onLogin(app.flowState, true)
      app.flowState.stage = 'char_create'
      app.flowState.selectedClass = 'so'
      app.flowState.charName = ${JSON.stringify(hostChar)}
      app.flowState.isExpansion = true
      await app.frontendRenderer.asyncHandlers.onCreateCharacter(app.flowState)
    })()`)
    await realm.services.characters.importD2s(hostChar, patchD2sCharName(heroSave, hostChar), {
      reason: 'admin_import',
    })
    await cdp.evaluate<void>(`(async () => {
      const app = window.__d2Play
      app.flowState.selectedSlotIndex = 0
      await app.frontendRenderer.asyncHandlers.onSelectCharacter(app.flowState)
      await new Promise((r) => setTimeout(r, 250))
      app.flowState.lobbySubPanel = 'create'
      app.flowState.gameName = ${JSON.stringify(gameName)}
      app.flowState.gamePassword = ''
      app.flowState.maxPlayers = '8'
      await app.frontendRenderer.asyncHandlers.onCreateGame(app.flowState)
    })()`)

    await waitUntil(
      () =>
        cdp!.evaluate<boolean>(
          `Boolean(window.__d2Play.isInGameView() && window.__d2Play.session && window.__d2Play.session.world && window.__d2Play.session.world.areaId === 1 && window.__d2Play.session.world.selfId > 0)`,
        ),
      25_000,
      200,
      'BrowserHost enters Act 1 Rogue Encampment',
    )

    // Hydrate town tiles & entity art.
    await cdp.evaluate<void>(`(async () => {
      const app = window.__d2Play
      if (app.session.mapService && app.session.mapService.getLevelViewAsync) {
        await app.session.mapService.getLevelViewAsync(1).catch(() => {})
      }
      for (let i = 0; i < 8; i++) {
        app.renderFrame(performance.now())
        await new Promise((r) => setTimeout(r, 100))
      }
      if (app.entityArtCache && app.entityArtCache.waitForInflight) {
        await app.entityArtCache.waitForInflight().catch(() => {})
      }
      app.renderFrame(performance.now())
    })()`)

    const hostSelfId = await cdp.evaluate<number>(`window.__d2Play.session.world.selfId`)
    assertCondition(hostSelfId > 0, 'Invalid hostSelfId')

    // 2. Join 7 live Node peers across all 7 1.13c classes + form 8P party!
    for (let i = 0; i < PEER_SPECS.length; i++) {
      const spec = PEER_SPECS[i]!
      const peer = createNodePeer(realm.url, spec)
      peers.push(peer)
      await peer.flow.createAccount(spec.username, 'MpPeerPass123!')
      await peer.flow.login(spec.username, 'MpPeerPass123!')
      await peer.flow.enterRealm()
      await peer.flow.createCharacter({ name: spec.charName, classId: spec.classId, expansion: true })
      if (i === 0) {
        await realm.services.characters.importD2s(spec.charName, patchD2sCharName(mateSave, spec.charName), {
          reason: 'admin_import',
        })
      }
      await peer.flow.selectCharacter(spec.charName)
      const adapter = await peer.flow.joinGame(gameName)
      peer.adapter = adapter
      adapter.onEvent((ev) => {
        if (ev.type === 'PlayerAssign' && (ev.charName ?? ev.name) === spec.charName) {
          peer.selfId = ev.unitId
        } else if (
          ev.type === 'UnitAssign' &&
          (ev.unit.unitType === 'player' || ev.unit.unitType === 0) &&
          ev.unit.name === spec.charName
        ) {
          peer.selfId = ev.unit.id
        } else if (ev.type === 'Trade' && ev.source === 0x77 && typeof ev.action === 'number') {
          peer.tradeActions.push(ev.action)
        }
      })
    }

    await waitUntil(
      () => peers.every((p) => p.selfId > 0) && peers[0]!.itemsByCode.has('r02'),
      12_000,
      50,
      'all 7 Node peers assigned in game',
    )

    // Form 8-player party: BrowserHost invites all 7 peers, each peer accepts.
    for (const p of peers) {
      await cdp.evaluate<void>(
        `window.__d2Play.session.sendCommand({ type: 'PartyAction', action: 0x06, targetPlayerId: ${p.selfId} }, performance.now())`,
      )
      await sleep(80)
      p.adapter!.send({ type: 'PartyAction', action: 0x08, targetPlayerId: hostSelfId })
      await sleep(80)
    }

    await waitUntil(
      () =>
        cdp!.evaluate<boolean>(
          `(() => {
            const w = window.__d2Play.session.world
            let count = 0
            for (const m of w.party.values()) {
              if (m.partyId !== 0xffff && m.partyId !== undefined) count++
            }
            return w.party.size >= 8 && count >= 8
          })()`,
        ),
      10_000,
      100,
      'all 8 players in BrowserHost world.party',
    )

    // STATE 1: 8P Party Screen (`P` key / togglePanel('party')) at 800x600 & 1280x720!
    await cdp.evaluate<void>(`(() => {
      const app = window.__d2Play
      app.hudModel.syncFromWorld()
      app.hudModel.togglePanel('party')
      app.renderFrame(performance.now())
    })()`)
    const partyShots = await captureDualRes(cdp, '01-party-8p')

    // STATE 2: Live Trade Window (BrowserHost r01 + 250g <-> PeerPaladin r02 + 100g) at 800x600 & 1280x720!
    await cdp.evaluate<void>(`(() => {
      const app = window.__d2Play
      app.hudModel.togglePanel('party')
      app.renderFrame(performance.now())
    })()`)
    const tradePartner = peers[0]!
    await cdp.evaluate<void>(
      `window.__d2Play.session.sendCommand({ type: 'InteractEntity', targetType: 'player', targetId: ${tradePartner.selfId} }, performance.now())`,
    )
    await waitUntil(() => tradePartner.tradeActions.includes(0x01), 6_000, 30, 'PeerPaladin trade invite 0x01')
    tradePartner.adapter!.send({ type: 'ClickButton', buttonId: 0x03, amount: 0 })
    await waitUntil(
      () => cdp!.evaluate<boolean>(`window.__d2Play.session.world.trade.active === true`),
      6_000,
      50,
      'BrowserHost trade window open',
    )

    // Both players place a rune & offer gold into the live trade window!
    const hostRuneId = await cdp.evaluate<number>(`(() => {
      const items = window.__d2Play.session.world.containers.inventory
      for (const it of items.values()) {
        if ((it.code || '').trim() === 'r01') return it.id >>> 0
      }
      return 0
    })()`)
    const peerRuneId = tradePartner.itemsByCode.get('r02')!
    assertCondition(hostRuneId > 0 && peerRuneId > 0, `Missing trade runes: host=${hostRuneId}, peer=${peerRuneId}`)

    await cdp.evaluate<void>(`(async () => {
      const app = window.__d2Play
      app.session.sendCommand({ type: 'ItemToCursor', itemId: ${hostRuneId} }, performance.now())
      await new Promise((r) => setTimeout(r, 150))
      app.session.sendCommand({ type: 'ItemPlace', itemId: ${hostRuneId}, x: 0, y: 0, buffer: 2 }, performance.now())
      await new Promise((r) => setTimeout(r, 150))
      app.session.sendCommand({ type: 'ClickButton', buttonId: 0x08, amount: 250 }, performance.now())
    })()`)
    tradePartner.adapter!.send({ type: 'ItemToCursor', itemId: peerRuneId })
    await sleep(150)
    tradePartner.adapter!.send({ type: 'ItemPlace', itemId: peerRuneId, x: 0, y: 0, buffer: 2 })
    await sleep(150)
    tradePartner.adapter!.send({ type: 'ClickButton', buttonId: 0x08, amount: 100 })
    await waitUntil(
      () =>
        cdp!.evaluate<boolean>(
          `window.__d2Play.session.world.trade.partnerGold === 100 && window.__d2Play.session.world.trade.selfGold === 250`,
        ),
      6_000,
      50,
      'Trade window active gold & rune offers synced',
    )
    const tradeShots = await captureDualRes(cdp, '02-trade-active')

    // Cancel trade cleanly before hostility check.
    await cdp.evaluate<void>(
      `window.__d2Play.session.sendCommand({ type: 'ClickButton', buttonId: 0x02, amount: 0 }, performance.now())`,
    )
    await waitUntil(
      () => cdp!.evaluate<boolean>(`window.__d2Play.session.world.trade.active === false`),
      6_000,
      50,
      'Trade window closed',
    )

    // STATE 3: Hostile / PvP Relation State (BrowserHost hostiles PeerPaladin -> S2C 0x8C) at 800x600 & 1280x720!
    tradePartner.adapter!.send({ type: 'PartyAction', action: 0x09, targetPlayerId: tradePartner.selfId })
    await sleep(150)
    await cdp.evaluate<void>(
      `window.__d2Play.session.sendCommand({ type: 'Hostile', targetPlayerId: ${tradePartner.selfId}, hostile: true }, performance.now())`,
    )
    await waitUntil(
      () =>
        cdp!.evaluate<boolean>(
          `(() => {
            const m = window.__d2Play.session.world.party.get(${tradePartner.selfId})
            return Boolean(m && (m.hostile || ((m.relationFlags || 0) & 0x08) !== 0))
          })()`,
        ),
      6_000,
      50,
      'BrowserHost sees hostile flag on PeerPaladin',
    )
    await cdp.evaluate<void>(`(() => {
      const app = window.__d2Play
      app.hudModel.syncFromWorld()
      app.hudModel.togglePanel('party')
      app.renderFrame(performance.now())
    })()`)
    const hostileShots = await captureDualRes(cdp, '03-hostile-pvp')

    // STATE 4: Post-`0x5C` Peer Leave Cleanup (5 peers leave cleanly via C2S 0x69; 2 peers remain)!
    for (const departing of peers.slice(2)) {
      await departing.flow.leaveToLobby()
    }
    await waitUntil(
      () =>
        cdp!.evaluate<boolean>(
          `(() => {
            const w = window.__d2Play.session.world
            return w.party.size <= 3 && !w.party.has(${peers[6]!.selfId}) && !w.party.has(${peers[2]!.selfId})
          })()`,
        ),
      10_000,
      50,
      'BrowserHost cleaned up 5 departed peers after S2C 0x5C',
    )
    await cdp.evaluate<void>(`(() => {
      const app = window.__d2Play
      app.hudModel.syncFromWorld()
      app.renderFrame(performance.now())
    })()`)
    const postLeaveShots = await captureDualRes(cdp, '04-post-leave-0x5c')

    const finalCheck = await cdp.evaluate<{
      readonly partySize: number
      readonly protocolErrors: number
    }>(`(() => {
      const app = window.__d2Play
      return {
        partySize: app.session.world.party.size,
        protocolErrors: app.session.gameAdapter && app.session.gameAdapter.stats ? app.session.gameAdapter.stats.protocolErrors : -1,
      }
    })()`)

    const finalMissingArt = await readMissingArt(cdp)

    assertCondition(finalCheck.partySize === 3, `Expected 3 players remaining (self + 2 peers), got ${finalCheck.partySize}`)
    assertCondition(finalCheck.protocolErrors === 0, `Protocol errors: ${finalCheck.protocolErrors}`)
    assertZeroMissingArt(finalMissingArt, 'finalCheck')
    assertCondition(cdp.consoleErrors.length === 0, `Console errors: ${JSON.stringify(cdp.consoleErrors)}`)
    assertCondition(cdp.pageExceptions.length === 0, `Page exceptions: ${JSON.stringify(cdp.pageExceptions)}`)
    assertCondition(cdp.httpFailures.length === 0, `HTTP failures: ${JSON.stringify(cdp.httpFailures)}`)

    // Cleanly exit remaining peers and browser host.
    for (const p of peers.slice(0, 2)) {
      await p.flow.leaveToLobby()
    }
    await cdp.evaluate<void>(`window.__d2Play.session.leaveGame()`)

    console.log(
      JSON.stringify(
        {
          ok: true,
          vitePort,
          outDir: opts.outDir,
          states: {
            party8p: partyShots,
            tradeActive: tradeShots,
            hostilePvp: hostileShots,
            postLeave0x5c: postLeaveShots,
          },
          finalCheck,
          missingArtCount: finalMissingArt.length,
          missingArt: finalMissingArt,
          consoleErrors: cdp.consoleErrors.length,
          pageExceptions: cdp.pageExceptions.length,
          httpFailures: cdp.httpFailures.length,
        },
        null,
        2,
      ),
    )
    console.log('VERIFY_MP_GOLDEN_BROWSER_OK')
  } catch (err) {
    if (cdp !== null) {
      const diagMissingArt = await readMissingArt(cdp).catch(() => null)
      console.error(
        '[verify-mp-golden-browser] CDP diagnostics:',
        JSON.stringify(
          {
            missingArtCount: diagMissingArt === null ? -1 : diagMissingArt.length,
            missingArt: diagMissingArt,
            consoleErrors: cdp.consoleErrors,
            pageExceptions: cdp.pageExceptions,
            httpFailures: cdp.httpFailures,
          },
          null,
          2,
        ),
      )
    }
    throw err
  } finally {
    await cleanup()
  }
}

function isMainEntrypoint(): boolean {
  const entry = process.argv[1]
  if (typeof entry !== 'string' || entry.length === 0) return false
  const selfPath = fileURLToPath(import.meta.url)
  if (resolve(entry) === selfPath) return true
  try {
    return realpathSync(entry) === realpathSync(selfPath)
  } catch {
    return false
  }
}

if (isMainEntrypoint()) {
  void run().catch((err: unknown) => {
    console.error(
      `[verify-mp-golden-browser] FAILED: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`,
    )
    process.exit(1)
  })
}
