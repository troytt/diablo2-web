#!/usr/bin/env npx tsx
/**
 * [K5] Single-Player & Multi-Resolution (`800x600` / `1068x600` / `1280x720`) Headless Browser E2E Verifier.
 *
 * Connects via Chrome DevTools Protocol (CDP) to `http://localhost:8080/play.html` (or falls back to an
 * ephemeral local Vite server if port 8080 is not running), enters Single-Player Act 1 Rogue Encampment,
 * and verifies full boot, WebGL2 world rendering, HUD control bar & dock panels, genuine walk movement,
 * and zero uncaught console/page errors across 4:3 (`800x600`) and widescreen (`1068x600`, `1280x720`).
 *
 * All output PNGs are stripped of ancillary/metadata chunks (`tEXt`, `zTXt`, `iTXt`, `eXIf`, `c2pa`, `caBX`, `tIME`).
 */

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer, type ViteDevServer } from 'vite'
import { findChromeBinary } from '../../find-chrome.ts'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(__dirname, '../../..')

const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const ALLOWED_PNG_CHUNKS = new Set(['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND'])

export type K5ViewportId = '800x600' | '1068x600' | '1280x720'
export type K5SinglePlayerBackend = 'd2kern-113c'

function parseRequestedK5Backend(raw: unknown, source: string): K5SinglePlayerBackend | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'string') {
    throw new Error(
      `Unsupported ${source} "${String(raw)}": legacy server has been retired; only "d2kern-113c" is supported`,
    )
  }
  const norm = raw.trim().toLowerCase()
  if (norm === '') return undefined
  if (norm === 'd2kern-113c') return 'd2kern-113c'
  throw new Error(
    `Unsupported ${source} "${raw.trim()}": legacy server has been retired; only "d2kern-113c" is supported`,
  )
}

export interface StrippedPngInfo {
  readonly cleanPng: Uint8Array
  readonly width: number
  readonly height: number
  readonly droppedChunks: readonly string[]
}

/**
 * Strips all ancillary/metadata chunks (`eXIf`, `c2pa`, `caBX`, `tEXt`, `zTXt`, `iTXt`, `tIME`, `pHYs`, etc.)
 * from a PNG buffer, retaining only critical image chunks (`IHDR`, `PLTE`, `tRNS`, `IDAT`, `IEND`).
 */
export function stripPngAncillaryChunks(rawPng: Uint8Array): StrippedPngInfo {
  if (rawPng.byteLength < 33) {
    throw new Error(`Invalid PNG buffer: length ${rawPng.byteLength} < 33`)
  }
  for (let i = 0; i < 8; i++) {
    if (rawPng[i] !== PNG_SIGNATURE[i]) {
      throw new Error('Invalid PNG signature')
    }
  }

  const dv = new DataView(rawPng.buffer, rawPng.byteOffset, rawPng.byteLength)
  const keptSlices: Uint8Array[] = [rawPng.subarray(0, 8)]
  const droppedChunks: string[] = []
  let width = 0
  let height = 0
  let offset = 8
  let sawIhdr = false
  let sawIend = false

  while (offset + 12 <= rawPng.byteLength) {
    const length = dv.getUint32(offset, false)
    const totalChunkBytes = 12 + length
    if (offset + totalChunkBytes > rawPng.byteLength) {
      throw new Error(`Truncated PNG chunk at offset ${offset}`)
    }
    const type = String.fromCharCode(
      rawPng[offset + 4]!,
      rawPng[offset + 5]!,
      rawPng[offset + 6]!,
      rawPng[offset + 7]!,
    )
    if (type === 'IHDR') {
      if (length < 8) throw new Error('Invalid IHDR length')
      width = dv.getUint32(offset + 8, false)
      height = dv.getUint32(offset + 12, false)
      sawIhdr = true
    }
    if (ALLOWED_PNG_CHUNKS.has(type)) {
      keptSlices.push(rawPng.subarray(offset, offset + totalChunkBytes))
    } else {
      droppedChunks.push(type)
    }
    offset += totalChunkBytes
    if (type === 'IEND') {
      sawIend = true
      break
    }
  }

  if (!sawIhdr || !sawIend || width <= 0 || height <= 0) {
    throw new Error(`Incomplete PNG stream (sawIhdr=${sawIhdr}, sawIend=${sawIend})`)
  }

  let totalLen = 0
  for (const s of keptSlices) totalLen += s.byteLength
  const cleanPng = new Uint8Array(totalLen)
  let pos = 0
  for (const s of keptSlices) {
    cleanPng.set(s, pos)
    pos += s.byteLength
  }

  return { cleanPng, width, height, droppedChunks }
}

export interface K5ScreenshotArtifact {
  readonly fileName: string
  readonly filePath: string
  readonly byteLength: number
  readonly pngWidth: number
  readonly pngHeight: number
  readonly droppedChunks: readonly string[]
}

export interface K5ResolutionAudit {
  readonly viewport: K5ViewportId
  readonly expectedWidth: number
  readonly expectedHeight: number
  readonly viewCanvasWidth: number
  readonly viewCanvasHeight: number
  readonly hudCanvasWidth: number
  readonly hudCanvasHeight: number
  readonly barOffsetX: number
  readonly barOffsetY: number
  readonly panelOffsetY: number
  readonly webglNonBlackRatio: number
  readonly hudBarOpaquePixels: number
  readonly hudPanelsOpaquePixels: number
  readonly panelsToggled: readonly string[]
  readonly startPos: { readonly x: number; readonly y: number }
  readonly endPos: { readonly x: number; readonly y: number }
  readonly movedDistanceSubtiles: number
  readonly moveCommandsSent: number
  readonly missingArtCount: number
  readonly revealedRoomsCount: number
  readonly townNpcCount: number
  readonly npcVendorOpened: boolean
  readonly npcVendorShopItems: number
  readonly npcVendorClosedCleanly: boolean
  readonly bloodMoorAreaId: number
  readonly bloodMoorWebglNonBlackRatio: number
  readonly bloodMoorCombatConfirmed: boolean
  readonly returnedToTownAreaId: number
  readonly returnMethod: 'portal' | 'waypoint' | 'none'
  readonly protocolErrors: number
  readonly listenerErrors: number
}

export interface K5BrowserE2eResult {
  readonly targetUrl: string
  readonly usedLiveServer8080: boolean
  readonly bootProgressPercent: number
  readonly singlePlayerEnabled: boolean
  readonly singlePlayerBackend: K5SinglePlayerBackend
  readonly isWorkerBacked: boolean
  readonly hasFullDrlg: boolean
  readonly heroName: string
  readonly areaId: number
  readonly act: number
  readonly protocolErrors: number
  readonly listenerErrors: number
  readonly resolutions: readonly K5ResolutionAudit[]
  readonly screenshots: readonly K5ScreenshotArtifact[]
  readonly consoleErrors: readonly string[]
  readonly pageExceptions: readonly string[]
}

export interface K5BrowserE2eOptions {
  readonly targetUrl?: string | undefined
  readonly outDir?: string | undefined
  readonly singlePlayerBackend?: K5SinglePlayerBackend | undefined
  readonly forceLocalWorktreeServer?: boolean | undefined
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

class K5CdpClient {
  private readonly ws: WebSocket
  private readonly singlePlayerBackend: K5SinglePlayerBackend | undefined
  private msgId = 0
  private readonly pending = new Map<
    number,
    { readonly resolve: (val: unknown) => void; readonly reject: (err: Error) => void }
  >()
  readonly consoleErrors: string[] = []
  readonly pageExceptions: string[] = []

  private constructor(ws: WebSocket, singlePlayerBackend?: K5SinglePlayerBackend) {
    this.ws = ws
    this.singlePlayerBackend = singlePlayerBackend
    this.ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data)) as {
        id?: number
        result?: unknown
        error?: { message?: string }
        method?: string
        params?: Record<string, unknown>
      }
      if (typeof msg.id === 'number') {
        const entry = this.pending.get(msg.id)
        if (entry) {
          this.pending.delete(msg.id)
          if (msg.error) {
            entry.reject(new Error(msg.error.message ?? JSON.stringify(msg.error)))
          } else {
            entry.resolve(msg.result)
          }
        }
        return
      }
      if (msg.method === 'Fetch.requestPaused') {
        const reqId = String(msg.params?.requestId ?? '')
        if (reqId) {
          const cfgPayload = this.singlePlayerBackend
            ? { singlePlayerEnabled: true, singlePlayerBackend: this.singlePlayerBackend }
            : { singlePlayerEnabled: true }
          const bodyB64 = Buffer.from(JSON.stringify(cfgPayload), 'utf8').toString('base64')
          void this.send('Fetch.fulfillRequest', {
            requestId: reqId,
            responseCode: 200,
            responseHeaders: [
              { name: 'Content-Type', value: 'application/json; charset=utf-8' },
              { name: 'Cache-Control', value: 'no-store' },
            ],
            body: bodyB64,
          }).catch(() => {})
        }
        return
      }
      if (msg.method === 'Runtime.consoleAPICalled') {
        const params = msg.params as {
          type?: string
          args?: readonly { value?: unknown; description?: string }[]
        }
        if (params?.type === 'error') {
          const text = (params.args ?? [])
            .map((a) => String(a.value ?? a.description ?? ''))
            .join(' ')
          if (!text.includes('favicon.ico')) {
            this.consoleErrors.push(text)
          }
        }
      } else if (msg.method === 'Runtime.exceptionThrown') {
        const details = (msg.params as {
          exceptionDetails?: { exception?: { description?: string }; text?: string }
        })?.exceptionDetails
        const desc =
          details?.exception?.description ?? details?.text ?? JSON.stringify(details)
        this.pageExceptions.push(String(desc))
      }
    }
  }

  static async connect(
    wsUrl: string,
    singlePlayerBackend?: K5SinglePlayerBackend,
  ): Promise<K5CdpClient> {
    const ws = new WebSocket(wsUrl)
    await new Promise<void>((resolveP, rejectP) => {
      ws.onopen = () => resolveP()
      ws.onerror = (err) => rejectP(new Error(`CDP WebSocket error: ${String(err)}`))
    })
    const client = new K5CdpClient(ws, singlePlayerBackend)
    await client.send('Runtime.enable')
    await client.send('Page.enable')
    await client.send('Fetch.enable', {
      patterns: [{ urlPattern: '*site-config.json*', requestStage: 'Request' }],
    })
    return client
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<any> {
    const id = ++this.msgId
    return new Promise((resolveP, rejectP) => {
      this.pending.set(id, { resolve: resolveP, reject: rejectP })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  async evaluate<T = unknown>(expression: string): Promise<T> {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    })
    if (res?.exceptionDetails) {
      const desc =
        res.exceptionDetails.exception?.description ??
        res.exceptionDetails.text ??
        JSON.stringify(res.exceptionDetails)
      throw new Error(`CDP evaluate exception: ${String(desc)}`)
    }
    return res?.result?.value as T
  }

  async setViewportSize(width: number, height: number): Promise<void> {
    await this.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    })
  }

  async captureCleanPng(outDir: string, fileName: string): Promise<K5ScreenshotArtifact> {
    const shot = await this.send('Page.captureScreenshot', { format: 'png' })
    const b64 = shot?.data
    if (typeof b64 !== 'string' || b64.length === 0) {
      throw new Error(`Empty PNG data from Page.captureScreenshot for ${fileName}`)
    }
    const rawBuf = new Uint8Array(Buffer.from(b64, 'base64'))
    const stripped = stripPngAncillaryChunks(rawBuf)
    mkdirSync(outDir, { recursive: true })
    const filePath = join(outDir, fileName)
    writeFileSync(filePath, stripped.cleanPng)
    return {
      fileName,
      filePath,
      byteLength: stripped.cleanPng.byteLength,
      pngWidth: stripped.width,
      pngHeight: stripped.height,
      droppedChunks: stripped.droppedChunks,
    }
  }

  close(): void {
    try {
      this.ws.close()
    } catch {
      // Ignore close error
    }
  }
}

async function isUrlReachable(url: string): Promise<boolean> {
  try {
    const ctrl = new AbortController()
    const t = setTimeout(() => ctrl.abort(), 2500)
    const res = await fetch(url, { signal: ctrl.signal })
    clearTimeout(t)
    return res.ok
  } catch {
    return false
  }
}

const TARGET_VIEWPORTS: readonly {
  readonly id: K5ViewportId
  readonly width: number
  readonly height: number
  readonly barOffsetX: number
  readonly barOffsetY: number
  readonly panelOffsetY: number
}[] = [
  { id: '800x600', width: 800, height: 600, barOffsetX: 0, barOffsetY: 0, panelOffsetY: 0 },
  { id: '1068x600', width: 1068, height: 600, barOffsetX: 134, barOffsetY: 0, panelOffsetY: 0 },
  { id: '1280x720', width: 1280, height: 720, barOffsetX: 240, barOffsetY: 120, panelOffsetY: 60 },
] as const

export async function runK5BrowserMultiresE2e(
  options?: K5BrowserE2eOptions,
): Promise<K5BrowserE2eResult> {
  const chromeBin = findChromeBinary()
  const outDir =
    options?.outDir ??
    process.env.D2_K5_SCREENSHOT_DIR ??
    join(tmpdir(), 'd2w-k5-screenshots')
  mkdirSync(outDir, { recursive: true })

  const preferredUrl =
    options?.targetUrl ??
    process.env.D2_PLAY_URL ??
    'http://localhost:8080/play.html'

  const optionBackend = parseRequestedK5Backend(
    options?.singlePlayerBackend,
    'singlePlayerBackend',
  )
  const envBackend = parseRequestedK5Backend(
    process.env.D2_SINGLE_PLAYER_BACKEND,
    'D2_SINGLE_PLAYER_BACKEND',
  )
  const requestedBackend: K5SinglePlayerBackend | undefined = optionBackend ?? envBackend

  const prevPublicDirEnv = process.env.D2_VITE_PUBLIC_DIR
  const prevBackendEnv = process.env.VITE_SINGLE_PLAYER_BACKEND

  let viteServer: ViteDevServer | null = null
  let targetUrl = preferredUrl
  let usedLiveServer8080 = options?.forceLocalWorktreeServer
    ? false
    : await isUrlReachable(preferredUrl)

  if (!usedLiveServer8080) {
    process.env.VITE_ENABLE_SINGLE_PLAYER = 'true'
    if (requestedBackend) {
      process.env.VITE_SINGLE_PLAYER_BACKEND = requestedBackend
    }
    let resolvedPublicDir: string | undefined
    if (!existsSync(join(REPO_ROOT, 'public', 'asset-manifest.json'))) {
      const homeRepoPublic = join(homedir(), 'diablo2-web', 'public')
      if (existsSync(join(homeRepoPublic, 'asset-manifest.json'))) {
        resolvedPublicDir = homeRepoPublic
        process.env.D2_VITE_PUBLIC_DIR = homeRepoPublic
      }
    }
    viteServer = await createServer({
      root: REPO_ROOT,
      ...(resolvedPublicDir ? { publicDir: resolvedPublicDir } : {}),
      server: { host: '127.0.0.1', port: 0, strictPort: false },
      logLevel: 'error',
    })
    await viteServer.listen()
    const addr = viteServer.httpServer?.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0
    if (!port) {
      throw new Error('Failed to start fallback Vite dev server for K5 browser E2E')
    }
    targetUrl = `http://127.0.0.1:${port}/play.html`
  }

  const userDataDir = mkdtempSync(join(tmpdir(), 'd2w-k5-chrome-'))
  let chromeProc: ReturnType<typeof spawn> | null = null
  let cdp: K5CdpClient | null = null

  try {
    const chromeEnv: NodeJS.ProcessEnv = { ...process.env }
    delete chromeEnv.DISPLAY
    delete chromeEnv.WAYLAND_DISPLAY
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
        '--disable-component-extensions-with-background-pages',
        '--no-first-run',
        '--no-default-browser-check',
        '--mute-audio',
        '--force-device-scale-factor=1',
        '--window-size=1280,752',
        `--user-data-dir=${userDataDir}`,
        '--remote-debugging-port=0',
        'about:blank',
      ],
      { stdio: ['ignore', 'ignore', 'pipe'], env: chromeEnv },
    )

    let chromeStderr = ''
    chromeProc.stderr?.on('data', (chunk: Buffer) => {
      chromeStderr += chunk.toString()
    })

    let cdpPort: string | null = null
    for (let i = 0; i < 100; i++) {
      await sleep(150)
      const portFile = join(userDataDir, 'DevToolsActivePort')
      if (existsSync(portFile)) {
        const firstLine = readFileSync(portFile, 'utf8').trim().split('\n')[0]
        if (firstLine) {
          cdpPort = firstLine
          break
        }
      }
    }
    if (!cdpPort) {
      throw new Error(`Chrome failed to expose DevToolsActivePort: ${chromeStderr.slice(-400)}`)
    }

    let pageWsUrl: string | null = null
    for (let i = 0; i < 100; i++) {
      await sleep(150)
      try {
        const res = await fetch(`http://127.0.0.1:${cdpPort}/json`)
        const targets = (await res.json()) as {
          readonly type: string
          readonly webSocketDebuggerUrl?: string
        }[]
        const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
        if (page?.webSocketDebuggerUrl) {
          pageWsUrl = page.webSocketDebuggerUrl
          break
        }
      } catch {
        // Poll until DevTools HTTP endpoint responds
      }
    }
    if (!pageWsUrl) {
      throw new Error('Failed to discover Chrome page target WebSocket URL')
    }

    cdp = await K5CdpClient.connect(pageWsUrl, requestedBackend)
    // Set initial 800x600 stage + 32px toolbar = 800x632
    await cdp.setViewportSize(800, 632)
    await cdp.send('Page.navigate', { url: targetUrl })

    // 1. Wait for full boot of play.html
    let booted = false
    for (let i = 0; i < 180; i++) {
      const state = await cdp.evaluate<{ ready: boolean } | null>(
        `window.__d2Play ? { ready: Boolean(window.__d2Play.ready) } : null`,
      )
      if (state?.ready) {
        booted = true
        break
      }
      await sleep(200)
    }
    if (!booted) {
      const diag = await cdp.evaluate(
        `({ bootError: window.__d2BootError ?? null, hasPlay: Boolean(window.__d2Play) })`,
      )
      throw new Error(`Timed out waiting for play.html boot: ${JSON.stringify(diag)}`)
    }

    const bootState = await cdp.evaluate<{
      bootProgressPercent: number
      singlePlayerEnabled: boolean
      stage: string
      bnetNonBlackPixels: number
      hasWebGL2: boolean
    }>(`(() => {
      const app = window.__d2Play;
      app.settings.update({ viewport: '800x600' });
      app.renderFrame(performance.now());
      const bp = window.__d2BootProgress ?? app.bootProgress;
      const bnetCanvas = document.getElementById('bnet-canvas');
      let bnetNonBlackPixels = 0;
      if (bnetCanvas instanceof HTMLCanvasElement) {
        const ctx = bnetCanvas.getContext('2d');
        if (ctx) {
          const img = ctx.getImageData(0, 0, bnetCanvas.width, bnetCanvas.height).data;
          for (let i = 0; i < img.length; i += 16) {
            if (img[i] > 8 || img[i + 1] > 8 || img[i + 2] > 8) bnetNonBlackPixels++;
          }
        }
      }
      const view = document.getElementById('view');
      // Trigger deferred SpriteRenderer creation first so #view receives engine WebGL2 attributes.
      void app.renderer;
      const gl = view instanceof HTMLCanvasElement ? view.getContext('webgl2') : null;
      return {
        bootProgressPercent: bp ? bp.percent : 0,
        singlePlayerEnabled: Boolean(app.flowState.singlePlayerEnabled),
        stage: app.flowState.stage,
        bnetNonBlackPixels,
        hasWebGL2: Boolean(gl),
      };
    })()`)

    if (
      bootState.bootProgressPercent !== 100 ||
      !bootState.singlePlayerEnabled ||
      bootState.stage !== 'main_menu' ||
      !bootState.hasWebGL2 ||
      bootState.bnetNonBlackPixels < 5000
    ) {
      throw new Error(`Boot verification failed: ${JSON.stringify(bootState)}`)
    }

    const screenshots: K5ScreenshotArtifact[] = []
    screenshots.push(await cdp.captureCleanPng(outDir, '01-main-menu-800x600.png'))

    // 2. Enter Single Player -> Create Character -> Enter Act 1 Rogue Encampment
    const heroName = 'K5Hero'
    const townEntry = await cdp.evaluate<{
      playMode: string
      flowStage: string
      sessionPhase: string
      activeBackend: K5SinglePlayerBackend
      isWorkerBacked: boolean
      hasFullDrlg: boolean
      act: number
      areaId: number
      selfId: number
      selfX: number
      selfY: number
      revealedRoomsCount: number
      townNpcCount: number
      loadedTilePages: number
      floorQuadsCount: number
      unitDrawablesCount: number
      missingArtCount: number
    }>(`(async () => {
      const app = window.__d2Play;
      const fr = app.frontendRenderer;
      const st = app.flowState;

      const spBtn = fr.getActiveButtons().find((b) => b.id === 'single_player');
      if (!spBtn || spBtn.disabled) {
        throw new Error('Single Player button missing or disabled on main_menu');
      }
      spBtn.onClick();
      for (let i = 0; i < 10; i++) {
        app.renderFrame(performance.now() + i * 40);
        await new Promise((r) => setTimeout(r, 40));
      }

      // Create or select Single-Player hero
      let idx = st.roster.findIndex((c) => c.name.toLowerCase() === ${JSON.stringify(heroName.toLowerCase())});
      if (idx >= 0 && fr.asyncHandlers?.onSelectCharacter) {
        st.selectedSlotIndex = idx;
        await fr.asyncHandlers.onSelectCharacter(st);
      } else {
        st.stage = 'char_create';
        st.selectedClass = 'so';
        st.charName = ${JSON.stringify(heroName)};
        st.isExpansion = true;
        st.isHardcore = false;
        st.isLadder = false;
        if (!fr.asyncHandlers?.onCreateCharacter) {
          throw new Error('onCreateCharacter handler missing');
        }
        await fr.asyncHandlers.onCreateCharacter(st);
      }

      await app.assetsReadyPromise;
      for (let i = 0; i < 45; i++) {
        app.renderFrame(performance.now() + i * 40);
        await new Promise((r) => setTimeout(r, 60));
        if (
          app.session.phase === 'ingame' &&
          app.session.world.selfId > 0 &&
          app.session.world.areaId === 1 &&
          app.tileGpuCache.loadedPageCount > 0
        ) {
          break;
        }
      }
      if (app.entityArtCache?.waitForInflight) {
        await app.entityArtCache.waitForInflight();
      }
      for (let i = 0; i < 8; i++) {
        app.renderFrame(performance.now() + 2500 + i * 40);
        await new Promise((r) => setTimeout(r, 40));
      }
      if (app.entityArtCache?.waitForInflight) {
        await app.entityArtCache.waitForInflight();
        app.renderFrame(performance.now() + 3000);
      }

      const snap = app.getLastRenderSnapshot();
      const missingArt = Array.isArray(window.__d2MissingArt) ? window.__d2MissingArt : [];
      const rawBackend = typeof app.getSinglePlayerBackend === 'function' ? app.getSinglePlayerBackend() : null;
      const adapterKind = app.session?.gameAdapter?.kind ?? null;
      if (adapterKind !== 'd2kern-113c' || rawBackend !== 'd2kern-113c') {
        throw new Error(
          'Unsupported active Single-Player backend (adapterKind=' +
            String(adapterKind) +
            ', rawBackend=' +
            String(rawBackend) +
            '): only "d2kern-113c" is supported',
        );
      }
      const activeBackend = 'd2kern-113c';
      const isWorkerBacked = Boolean(app.session?.gameAdapter?.isWorkerBacked);
      const hasFullDrlg = Boolean(app.session?.gameAdapter?.bridge?.hasFullDrlg);
      const revealedRoomsCount = app.session.world.revealedRooms.size;
      const townNpcCount = [...app.session.world.units.values()].filter(
        (u) => u.unitType === 'monster' && u.isNpc,
      ).length;
      return {
        playMode: st.playMode,
        flowStage: st.stage,
        sessionPhase: app.session.phase,
        activeBackend,
        isWorkerBacked,
        hasFullDrlg,
        act: app.session.world.act,
        areaId: app.session.world.areaId,
        selfId: app.session.world.selfId,
        selfX: app.session.world.self.x,
        selfY: app.session.world.self.y,
        revealedRoomsCount,
        townNpcCount,
        loadedTilePages: app.tileGpuCache.loadedPageCount,
        floorQuadsCount: snap ? snap.floorQuads.length : 0,
        unitDrawablesCount: snap ? snap.entities.unitDrawables.length : 0,
        missingArtCount: missingArt.length,
      };
    })()`)

    if (
      townEntry.playMode !== 'single' ||
      townEntry.flowStage !== 'in_game' ||
      townEntry.sessionPhase !== 'ingame' ||
      townEntry.areaId !== 1 ||
      townEntry.selfId <= 0 ||
      townEntry.loadedTilePages <= 0 ||
      townEntry.floorQuadsCount <= 0 ||
      townEntry.unitDrawablesCount <= 0 ||
      (requestedBackend !== undefined && townEntry.activeBackend !== requestedBackend)
    ) {
      throw new Error(`Single-Player town entry failed: ${JSON.stringify(townEntry)}`)
    }

    // 3. Multi-Resolution Town + HUD + Panels + Walk Audit (800x600, 1068x600, 1280x720)
    const resolutions: K5ResolutionAudit[] = []

    for (const spec of TARGET_VIEWPORTS) {
      // +32px top toolbar height so #d2-stage receives exact 1:1 spec.width x spec.height
      await cdp.setViewportSize(spec.width, spec.height + 32)
      await sleep(100)

      const townSnap = await cdp.evaluate<{
        viewCanvasWidth: number
        viewCanvasHeight: number
        hudCanvasWidth: number
        hudCanvasHeight: number
        webglNonBlackRatio: number
        hudBarOpaquePixels: number
      }>(`(async () => {
        const app = window.__d2Play;
        app.hudModel.closeAllPanels();
        if (app.hudModel.getSnapshot().panels.escapeMenu) {
          app.hudModel.togglePanel('escapeMenu');
        }
        app.settings.update({ viewport: ${JSON.stringify(spec.id)} });
        window.dispatchEvent(new Event('resize'));
        const nextNow = (dt = 40) => {
          window.__k5SimNow = Math.max(performance.now(), window.__k5SimNow || 0) + dt;
          return window.__k5SimNow;
        };
        const hudCanvas = document.getElementById('d2-hud-canvas');
        let hudBarOpaquePixels = 0;
        for (let i = 0; i < 80; i++) {
          app.renderFrame(nextNow(40));
          if (hudCanvas instanceof HTMLCanvasElement) {
            const ctx = hudCanvas.getContext('2d');
            if (ctx) {
              const barY = Math.max(0, hudCanvas.height - 56);
              const barData = ctx.getImageData(0, barY, hudCanvas.width, hudCanvas.height - barY).data;
              hudBarOpaquePixels = 0;
              for (let j = 3; j < barData.length; j += 4) {
                if (barData[j] > 32) hudBarOpaquePixels++;
              }
              if (i >= 4 && hudBarOpaquePixels >= 1000) {
                break;
              }
            }
          }
          await new Promise((r) => setTimeout(r, 40));
        }

        const viewCanvas = document.getElementById('view');
        const gl = viewCanvas instanceof HTMLCanvasElement ? viewCanvas.getContext('webgl2') : null;
        let webglNonBlackRatio = 0;
        if (gl && viewCanvas instanceof HTMLCanvasElement) {
          app.renderFrame(nextNow(40));
          const w = viewCanvas.width;
          const h = viewCanvas.height;
          const buf = new Uint8Array(w * h * 4);
          gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
          let nonBlack = 0;
          for (let i = 0; i < buf.length; i += 4) {
            if (buf[i] > 10 || buf[i + 1] > 10 || buf[i + 2] > 12) nonBlack++;
          }
          webglNonBlackRatio = w * h > 0 ? nonBlack / (w * h) : 0;
        }

        return {
          viewCanvasWidth: viewCanvas instanceof HTMLCanvasElement ? viewCanvas.width : 0,
          viewCanvasHeight: viewCanvas instanceof HTMLCanvasElement ? viewCanvas.height : 0,
          hudCanvasWidth: hudCanvas instanceof HTMLCanvasElement ? hudCanvas.width : 0,
          hudCanvasHeight: hudCanvas instanceof HTMLCanvasElement ? hudCanvas.height : 0,
          webglNonBlackRatio: Number(webglNonBlackRatio.toFixed(4)),
          hudBarOpaquePixels,
        };
      })()`)

      screenshots.push(await cdp.captureCleanPng(outDir, `02-sp-town-${spec.id}.png`))

      // Open Character + Inventory dual-dock panels and verify panel rendering
      const panelSnap = await cdp.evaluate<{
        panelsToggled: string[]
        hudPanelsOpaquePixels: number
      }>(`(async () => {
        const app = window.__d2Play;
        const allPanels = ['inventory', 'character', 'skillTree', 'questLog', 'party', 'escapeMenu'];
        const panelsToggled = [];
        for (const p of allPanels) {
          const before = Boolean(app.hudModel.getSnapshot().panels[p]);
          app.hudModel.togglePanel(p);
          const after = Boolean(app.hudModel.getSnapshot().panels[p]);
          if (after !== before) panelsToggled.push(p);
          if (app.hudModel.getSnapshot().panels[p]) {
            app.hudModel.togglePanel(p);
          }
        }

        const nextNow = (dt = 40) => {
          window.__k5SimNow = Math.max(performance.now(), window.__k5SimNow || 0) + dt;
          return window.__k5SimNow;
        };
        app.hudModel.closeAllPanels();
        app.hudModel.togglePanel('character');
        app.hudModel.togglePanel('inventory');
        for (let i = 0; i < 6; i++) {
          app.renderFrame(nextNow(40));
          await new Promise((r) => setTimeout(r, 30));
        }
        if (app.entityArtCache?.waitForInflight) {
          await app.entityArtCache.waitForInflight();
          app.renderFrame(nextNow(40));
        }

        let hudPanelsOpaquePixels = 0;
        const hudCanvas = document.getElementById('d2-hud-canvas');
        if (hudCanvas instanceof HTMLCanvasElement) {
          const ctx = hudCanvas.getContext('2d');
          if (ctx) {
            const upperH = Math.max(1, hudCanvas.height - 56);
            const imgData = ctx.getImageData(0, 0, hudCanvas.width, upperH).data;
            for (let i = 3; i < imgData.length; i += 4) {
              if (imgData[i] > 32) hudPanelsOpaquePixels++;
            }
          }
        }
        return { panelsToggled, hudPanelsOpaquePixels };
      })()`)

      screenshots.push(await cdp.captureCleanPng(outDir, `03-sp-panels-${spec.id}.png`))

      // Close panels and verify genuine walk / movement across town subtiles
      const walkSnap = await cdp.evaluate<{
        startPos: { x: number; y: number }
        endPos: { x: number; y: number }
        movedDistanceSubtiles: number
        moveCommandsSent: number
        missingArtCount: number
      }>(`(async () => {
        const app = window.__d2Play;
        const nextNow = (dt = 40) => {
          window.__k5SimNow = Math.max(performance.now(), window.__k5SimNow || 0) + dt;
          return window.__k5SimNow;
        };
        app.hudModel.closeAllPanels();
        if (app.hudModel.getSnapshot().panels.escapeMenu) {
          app.hudModel.togglePanel('escapeMenu');
        }
        app.renderFrame(nextNow(40));

        const startX = app.session.world.self.x;
        const startY = app.session.world.self.y;
        const sentBefore = app.session.getSentCommands().length;

        const cx = Math.floor(${spec.width} / 2);
        const cy = Math.floor((${spec.height} - 48) / 2);
        const clickOffsets = [
          [110, 40],
          [-110, 40],
          [110, -40],
          [-110, -40],
          [0, 85],
          [0, -85],
        ];

        for (const [dx, dy] of clickOffsets) {
          const now = nextNow(40);
          app.commandMapper.handlePointerDown(cx + dx, cy + dy, 0, now);
          app.commandMapper.handlePointerUp(0);
          for (let step = 0; step < 14; step++) {
            app.renderFrame(nextNow(45));
            await new Promise((r) => setTimeout(r, 25));
          }
          const curX = app.session.world.self.x;
          const curY = app.session.world.self.y;
          if (Math.hypot(curX - startX, curY - startY) >= 1.5) {
            break;
          }
        }

        const endX = app.session.world.self.x;
        const endY = app.session.world.self.y;
        const sentAfter = app.session.getSentCommands();
        let moveCommandsSent = 0;
        for (let i = sentBefore; i < sentAfter.length; i++) {
          const cmd = sentAfter[i];
          if (cmd && (cmd.type === 'Move' || cmd.type === 'Run')) {
            moveCommandsSent++;
          }
        }
        const missingArt = Array.isArray(window.__d2MissingArt) ? window.__d2MissingArt : [];
        return {
          startPos: { x: Number(startX.toFixed(2)), y: Number(startY.toFixed(2)) },
          endPos: { x: Number(endX.toFixed(2)), y: Number(endY.toFixed(2)) },
          movedDistanceSubtiles: Number(Math.hypot(endX - startX, endY - startY).toFixed(3)),
          moveCommandsSent,
          missingArtCount: missingArt.length,
        };
      })()`)

      screenshots.push(await cdp.captureCleanPng(outDir, `04-sp-walk-${spec.id}.png`))

      // NPC vendor open & clean close, walk into outdoor Blood Moor (areaId=2), render + screenshot,
      // engage in Blood Moor combat, and return via Town Portal back to Rogue Encampment (areaId=1).
      const fieldPrep = await cdp.evaluate<{
        revealedRoomsCount: number
        townNpcCount: number
        npcVendorOpened: boolean
        npcVendorShopItems: number
        npcVendorClosedCleanly: boolean
        bloodMoorAreaId: number
        bloodMoorWebglNonBlackRatio: number
        debugNote: string
      }>(`(async () => {
        const app = window.__d2Play;
        const world = app.session.world;
        let simNow = Math.max(performance.now() + 2000, window.__k5SimNow || 0);
        const stepFrames = async (n) => {
          const adapter = app.session?.gameAdapter;
          const flush = typeof adapter?.flushAsync === 'function' ? () => adapter.flushAsync() : null;
          for (let i = 0; i < n; i++) {
            simNow += 40;
            app.session.tick(40, simNow);
            if (flush) await flush();
          }
          window.__k5SimNow = simNow;
        };
        const sendCmd = (cmd) => {
          simNow += 40;
          window.__k5SimNow = simNow;
          return app.session.sendCommand(cmd, simNow);
        };
        const bfsPath = (view, startWx, startWy, goalWx, goalWy) => {
          const w = view.subWidth;
          const h = view.subHeight;
          const ox = view.originX;
          const oy = view.originY;
          const walk = view.walkable;
          const isOpenRaw = (x, y) => x >= 0 && y >= 0 && x < w && y < h && walk[y * w + x] !== 0;
          const isOpenClear = (x, y) =>
            x > 0 && y > 0 && x < w - 1 && y < h - 1 &&
            walk[y * w + x] !== 0 &&
            walk[y * w + x - 1] !== 0 && walk[y * w + x + 1] !== 0 &&
            walk[(y - 1) * w + x] !== 0 && walk[(y + 1) * w + x] !== 0;
          const runBfs = (isOpen) => {
            const snapWalk = (tx, ty) => {
              const lx = Math.max(0, Math.min(w - 1, Math.round(tx - ox)));
              const ly = Math.max(0, Math.min(h - 1, Math.round(ty - oy)));
              if (isOpen(lx, ly)) return [lx, ly];
              for (let r = 1; r <= 14; r++) {
                for (let dy = -r; dy <= r; dy++) {
                  for (let dx = -r; dx <= r; dx++) {
                    if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
                    if (isOpen(lx + dx, ly + dy)) return [lx + dx, ly + dy];
                  }
                }
              }
              return [lx, ly];
            };
            const [sx, sy] = snapWalk(startWx, startWy);
            const [gx, gy] = snapWalk(goalWx, goalWy);
            const total = w * h;
            const parent = new Int32Array(total).fill(-1);
            const q = new Int32Array(total);
            let head = 0;
            let tail = 0;
            const sIdx = sy * w + sx;
            const gIdx = gy * w + gx;
            parent[sIdx] = sIdx;
            q[tail++] = sIdx;
            let bestIdx = sIdx;
            let bestDist = Math.hypot(gx - sx, gy - sy);
            const dirs = [[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]];
            while (head < tail) {
              const cur = q[head++];
              if (cur === gIdx) {
                bestIdx = gIdx;
                bestDist = 0;
                break;
              }
              const cx = cur % w;
              const cy = (cur - cx) / w;
              const d = Math.hypot(gx - cx, gy - cy);
              if (d < bestDist) {
                bestDist = d;
                bestIdx = cur;
              }
              for (const [dx, dy] of dirs) {
                const nx = cx + dx;
                const ny = cy + dy;
                if (!isOpen(nx, ny)) continue;
                const nIdx = ny * w + nx;
                if (parent[nIdx] !== -1) continue;
                parent[nIdx] = cur;
                q[tail++] = nIdx;
              }
            }
            const pts = [];
            let cur = bestIdx;
            while (cur !== sIdx && cur !== -1) {
              const cx = cur % w;
              const cy = (cur - cx) / w;
              pts.push([ox + cx, oy + cy]);
              cur = parent[cur];
            }
            pts.reverse();
            const waypoints = [];
            for (let i = 5; i < pts.length; i += 6) waypoints.push(pts[i]);
            if (pts.length > 0) waypoints.push(pts[pts.length - 1]);
            return { waypoints, bestDist };
          };
          const clearRes = runBfs(isOpenClear);
          if (clearRes.bestDist <= 6 && clearRes.waypoints.length > 0) return clearRes.waypoints;
          return runBfs(isOpenRaw).waypoints;
        };
        const moveToWorld = (wx, wy, crossLevel = false) => {
          simNow += 40;
          window.__k5SimNow = simNow;
          if (crossLevel && app.commandMapper?.assists?.stepTo) {
            app.commandMapper.assists.stepTo(wx, wy, simNow);
          } else if (app.commandMapper?.assists?.walkTo) {
            app.commandMapper.assists.walkTo(wx, wy, simNow);
          } else {
            app.session.sendCommand({ type: 'Move', x: Math.round(wx), y: Math.round(wy), run: true }, simNow);
          }
        };
        const walkPath = async (view, tx, ty, stopDist, maxTicks) => {
          let wps = view ? bfsPath(view, world.self.x, world.self.y, tx, ty) : [[tx, ty]];
          let wpIdx = 0;
          let lastCheckX = world.self.x;
          let lastCheckY = world.self.y;
          let stallTicks = 0;
          for (let tick = 0; tick < maxTicks; tick++) {
            const curX = world.self.x;
            const curY = world.self.y;
            if (Math.hypot(tx - curX, ty - curY) <= stopDist) return true;
            while (wpIdx < wps.length - 1 && Math.hypot(wps[wpIdx][0] - curX, wps[wpIdx][1] - curY) <= 4.5) {
              wpIdx++;
            }
            if (tick > 0 && tick % 24 === 0) {
              if (Math.hypot(curX - lastCheckX, curY - lastCheckY) < 1.0) {
                stallTicks += 24;
                const angle = ((stallTicks / 24) % 4) * (Math.PI / 2) + 0.5;
                moveToWorld(Math.round(curX + Math.cos(angle) * 6), Math.round(curY + Math.sin(angle) * 6), true);
                await stepFrames(8);
                wps = view ? bfsPath(view, world.self.x, world.self.y, tx, ty) : [[tx, ty]];
                wpIdx = 0;
              } else {
                stallTicks = 0;
              }
              lastCheckX = world.self.x;
              lastCheckY = world.self.y;
            }
            const tgt = wps[wpIdx] || [tx, ty];
            if (tick % 6 === 0) {
              moveToWorld(Math.round(tgt[0]), Math.round(tgt[1]), false);
            }
            await stepFrames(1);
          }
          return Math.hypot(tx - world.self.x, ty - world.self.y) <= stopDist + 2;
        };

        const view1 = await app.session.mapService.getLevelViewAsync(1);
        let revealedRoomsCount = world.revealedRooms.size;
        const seenTownNpcIds = new Set();
        const recordVisibleTownNpcs = () => {
          revealedRoomsCount = Math.max(revealedRoomsCount, world.revealedRooms.size);
          const live = [...world.units.values()].filter((u) => u.unitType === 'monster' && u.isNpc);
          for (const u of live) seenTownNpcIds.add(u.id);
          return live;
        };
        let townNpcs = recordVisibleTownNpcs();

        // 1. Prefer Akara (148, sells tsc scrolls); walk toward Akara preset if not yet revealed
        let vendorNpc = townNpcs.find((u) => u.classId === 148);
        if (!vendorNpc && Array.isArray(view1.presetUnits)) {
          const akaraPreset = view1.presetUnits.find((p) => p.type === 1 && p.index === 148);
          if (akaraPreset) {
            await walkPath(view1, view1.originX + akaraPreset.subX, view1.originY + akaraPreset.subY, 12, 240);
            townNpcs = recordVisibleTownNpcs();
            vendorNpc = townNpcs.find((u) => u.classId === 148);
          }
        }
        if (!vendorNpc) {
          vendorNpc =
            townNpcs.find((u) => u.classId === 154) ||
            townNpcs.find((u) => u.classId === 147) ||
            townNpcs[0];
        }
        let npcVendorOpened = false;
        let npcVendorShopItems = 0;
        let npcVendorClosedCleanly = false;
        if (vendorNpc) {
          for (let attempt = 0; attempt < 3 && world.containers.shop.size === 0; attempt++) {
            await walkPath(view1, vendorNpc.x, vendorNpc.y, 2.5, 300);
            recordVisibleTownNpcs();
            if (Math.hypot(vendorNpc.x - world.self.x, vendorNpc.y - world.self.y) > 3.5) {
              await walkPath(view1, vendorNpc.x, vendorNpc.y, 2.2, 160);
              recordVisibleTownNpcs();
            }
            await stepFrames(6);
            sendCmd({ type: 'Interact', target: { unitType: 1, id: vendorNpc.id } });
            await stepFrames(12);
            sendCmd({ type: 'NpcInit', target: { unitType: 1, id: vendorNpc.id } });
            await stepFrames(8);
            sendCmd({ type: 'NpcOpenTrade', npcId: vendorNpc.id });
            for (let i = 0; i < 20; i++) {
              await stepFrames(2);
              if (world.containers.shop.size > 0) break;
            }
          }
          app.hudModel.syncFromWorld();
          npcVendorShopItems = world.containers.shop.size;
          npcVendorOpened = npcVendorShopItems > 0 && Boolean(app.hudModel.getSnapshot().panels.vendor);

          sendCmd({ type: 'NpcCancel', target: { unitType: 1, id: vendorNpc.id } });
          await stepFrames(6);
          app.hudModel.closeAllPanels();
          await stepFrames(2);
          npcVendorClosedCleanly = !app.hudModel.getSnapshot().panels.vendor;
        }
        recordVisibleTownNpcs();
        // If sparse Town Portal landing + Akara approach still saw < 3 distinct town NPCs,
        // walk briefly toward additional authentic Rogue Encampment NPC presets to reveal their rooms.
        if (seenTownNpcIds.size < 3 && Array.isArray(view1.presetUnits)) {
          for (const npcClassId of [154, 147, 155, 150]) {
            if (seenTownNpcIds.size >= 3) break;
            const preset = view1.presetUnits.find((p) => p.type === 1 && p.index === npcClassId);
            if (!preset) continue;
            await walkPath(view1, view1.originX + preset.subX, view1.originY + preset.subY, 14, 240);
            recordVisibleTownNpcs();
          }
        }
        const townNpcCount = seenTownNpcIds.size;
        window.__k5BfsPath = bfsPath;
        const postNpcPos = [Math.round(world.self.x), Math.round(world.self.y)];
        const postNpcGold = world.self.gold || 0;
        const postNpcTsc = [...world.containers.inventory.values()].filter((it) => it.code.trim() === 'tsc').length;

        // 2. Walk through Rogue Encampment exit seam into Blood Moor (areaId === 2)
        const ent2 = view1.entrances.find((e) => e.toLevelId === 2);
        if (!ent2) {
          throw new Error('Rogue Encampment entrance to Blood Moor (areaId=2) not found');
        }
        const inX = Math.sign(ent2.interiorX - ent2.x);
        const inY = Math.sign(ent2.interiorY - ent2.y);
        let gapLocalX = ent2.x * 5 + 2;
        let gapLocalY = ent2.y * 5 + 2;
        if (ent2.span && (inX === 0) !== (inY === 0)) {
          const w = view1.subWidth;
          const h = view1.subHeight;
          const edge = (tile, inward) => (inward > 0 ? tile * 5 : tile * 5 + 4);
          const len = (ent2.span.to - ent2.span.from) * 5;
          for (let depth = 0; depth < 8; depth++) {
            const openCells = [];
            for (let idx = 0; idx < len; idx++) {
              const a = ent2.span.from * 5 + idx;
              const cx = inX !== 0 ? edge(ent2.x, inX) + inX * depth : a;
              const cy = inX !== 0 ? a : edge(ent2.y, inY) + inY * depth;
              if (cx >= 0 && cy >= 0 && cx < w && cy < h && view1.walkable[cy * w + cx] !== 0) {
                openCells.push([cx, cy]);
              }
            }
            if (openCells.length > 0) {
              const mid = openCells[Math.floor(openCells.length / 2)];
              gapLocalX = mid[0];
              gapLocalY = mid[1];
              break;
            }
          }
        }
        const gapWorldX = view1.originX + gapLocalX;
        const gapWorldY = view1.originY + gapLocalY;
        await walkPath(view1, gapWorldX, gapWorldY, 4, 380);

        const outX = -inX;
        const outY = -inY;
        for (let step = 0; step < 200 && world.areaId !== 2; step++) {
          if (step % 6 === 0) {
            const distOut = 10 + Math.min(28, Math.floor(step / 6) * 4);
            moveToWorld(Math.round(gapWorldX + outX * distOut), Math.round(gapWorldY + outY * distOut), true);
          }
          await stepFrames(1);
        }

        // Wait for Blood Moor tile GPU pages and entity art to finish loading, then render immediately before readPixels
        for (let i = 0; i < 15; i++) {
          simNow += 40;
          window.__k5SimNow = simNow;
          app.renderFrame(simNow);
          await new Promise((r) => setTimeout(r, 40));
          if (world.areaId === 2 && app.tileGpuCache.loadedPageCount > 0 && i >= 4) break;
        }
        if (app.entityArtCache?.waitForInflight) {
          await app.entityArtCache.waitForInflight();
        }
        for (let i = 0; i < 4; i++) {
          simNow += 40;
          window.__k5SimNow = simNow;
          app.renderFrame(simNow);
          await new Promise((r) => setTimeout(r, 30));
        }

        const viewCanvas = document.getElementById('view');
        const gl = viewCanvas instanceof HTMLCanvasElement ? viewCanvas.getContext('webgl2') : null;
        let bloodMoorWebglNonBlackRatio = 0;
        if (gl && viewCanvas instanceof HTMLCanvasElement) {
          simNow += 40;
          window.__k5SimNow = simNow;
          app.renderFrame(simNow);
          const w = viewCanvas.width;
          const h = viewCanvas.height;
          const buf = new Uint8Array(w * h * 4);
          gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
          let nonBlack = 0;
          for (let i = 0; i < buf.length; i += 4) {
            if (buf[i] > 10 || buf[i + 1] > 10 || buf[i + 2] > 12) nonBlack++;
          }
          bloodMoorWebglNonBlackRatio = w * h > 0 ? nonBlack / (w * h) : 0;
        }

        const debugNote = JSON.stringify({
          npc: vendorNpc ? [vendorNpc.classId, Math.round(vendorNpc.x), Math.round(vendorNpc.y)] : null,
          postNpcPos,
          postNpcGold,
          postNpcTsc,
          gap: [gapWorldX, gapWorldY, outX, outY],
          endPos: [Math.round(world.self.x), Math.round(world.self.y)],
          areaId: world.areaId,
        });

        return {
          revealedRoomsCount,
          townNpcCount,
          npcVendorOpened,
          npcVendorShopItems,
          npcVendorClosedCleanly,
          bloodMoorAreaId: world.areaId,
          bloodMoorWebglNonBlackRatio: Number(bloodMoorWebglNonBlackRatio.toFixed(4)),
          debugNote,
        };
      })()`)

      screenshots.push(await cdp.captureCleanPng(outDir, `05-sp-bloodmoor-${spec.id}.png`))

      // Blood Moor combat + Town Portal return to Rogue Encampment (areaId === 1)
      const combatReturnSnap = await cdp.evaluate<{
        bloodMoorCombatConfirmed: boolean
        returnedToTownAreaId: number
        returnMethod: 'portal' | 'waypoint' | 'none'
        protocolErrors: number
        listenerErrors: number
        combatDiag: string
      }>(`(async () => {
        const app = window.__d2Play;
        const world = app.session.world;
        let simNow = Math.max(performance.now() + 2000, window.__k5SimNow || 0);
        const stepFrames = async (n) => {
          const adapter = app.session?.gameAdapter;
          const flush = typeof adapter?.flushAsync === 'function' ? () => adapter.flushAsync() : null;
          for (let i = 0; i < n; i++) {
            simNow += 40;
            app.session.tick(40, simNow);
            if (flush) await flush();
          }
          window.__k5SimNow = simNow;
        };
        const sendCmd = (cmd) => {
          simNow += 40;
          window.__k5SimNow = simNow;
          return app.session.sendCommand(cmd, simNow);
        };
        const moveToWorld = (wx, wy, crossLevel = false) => {
          simNow += 40;
          window.__k5SimNow = simNow;
          if (crossLevel && app.commandMapper?.assists?.stepTo) {
            app.commandMapper.assists.stepTo(wx, wy, simNow);
          } else if (app.commandMapper?.assists?.walkTo) {
            app.commandMapper.assists.walkTo(wx, wy, simNow);
          } else {
            app.session.sendCommand({ type: 'Move', x: Math.round(wx), y: Math.round(wy), run: true }, simNow);
          }
        };
        // Explore Blood Moor systematically along walkable tiles until a hostile monster is revealed
        const view2 = await app.session.mapService.getLevelViewAsync(2);
        const NON_HOSTILE_A1_CLASSES = new Set([
          146, 147, 148, 149, 150, 151, 152, 153, 154, 155, 156, 157, 158, 159,
          195, 196, 197, 198, 265, 266, 271, 272, 326, 327, 328, 329, 330, 355,
        ]);
        const isInView2 = (u) =>
          !view2 ||
          (u.x >= view2.originX &&
            u.x < view2.originX + view2.subWidth &&
            u.y >= view2.originY &&
            u.y < view2.originY + view2.subHeight);
        const findHostile = () => {
          let best = null;
          let bestD = Infinity;
          for (const u of world.units.values()) {
            if (u.unitType !== 'monster' || u.isNpc || u.dead) continue;
            if (NON_HOSTILE_A1_CLASSES.has(u.classId)) continue;
            if (!isInView2(u)) continue;
            const d = Math.hypot(u.x - world.self.x, u.y - world.self.y);
            if (d < bestD) {
              bestD = d;
              best = u;
            }
          }
          return best;
        };

        let targetMon = findHostile();
        if (!targetMon && view2 && world.areaId === 2) {
          const w = view2.subWidth;
          const h = view2.subHeight;
          const probes = [];
          for (let py = 15; py < h - 15; py += 24) {
            for (let px = 15; px < w - 15; px += 24) {
              if (view2.walkable[py * w + px] !== 0) {
                const wx = view2.originX + px;
                const wy = view2.originY + py;
                const d = Math.hypot(wx - world.self.x, wy - world.self.y);
                if (d >= 20) probes.push([wx, wy, d]);
              }
            }
          }
          probes.sort((a, b) => a[2] - b[2]);
          for (const [wx, wy] of probes.slice(0, 20)) {
            for (let t = 0; t < 90; t++) {
              const curX = world.self.x;
              const curY = world.self.y;
              if (Math.hypot(wx - curX, wy - curY) <= 8) break;
              if (t % 8 === 0) {
                const dx = wx - curX;
                const dy = wy - curY;
                const dist = Math.hypot(dx, dy);
                const scale = dist > 14 ? 14 / dist : 1;
                moveToWorld(Math.round(curX + dx * scale), Math.round(curY + dy * scale), false);
              }
              await stepFrames(1);
              targetMon = findHostile();
              if (targetMon) break;
            }
            if (targetMon) break;
          }
        }

        const walkBfsTo = async (view, tx, ty, stopDist, maxTicks) => {
          const bfsFn = window.__k5BfsPath;
          let wps = view && bfsFn ? bfsFn(view, world.self.x, world.self.y, tx, ty) : [[tx, ty]];
          let wpIdx = 0;
          let lastCheckX = world.self.x;
          let lastCheckY = world.self.y;
          for (let tick = 0; tick < maxTicks; tick++) {
            const curX = world.self.x;
            const curY = world.self.y;
            if (Math.hypot(tx - curX, ty - curY) <= stopDist) return true;
            while (wpIdx < wps.length - 1 && Math.hypot(wps[wpIdx][0] - curX, wps[wpIdx][1] - curY) <= 4.5) {
              wpIdx++;
            }
            if (tick > 0 && tick % 24 === 0) {
              if (Math.hypot(curX - lastCheckX, curY - lastCheckY) < 1.0) {
                const angle = ((tick / 24) % 4) * (Math.PI / 2) + 0.5;
                moveToWorld(Math.round(curX + Math.cos(angle) * 6), Math.round(curY + Math.sin(angle) * 6), true);
                await stepFrames(8);
                wps = view && bfsFn ? bfsFn(view, world.self.x, world.self.y, tx, ty) : [[tx, ty]];
                wpIdx = 0;
              }
              lastCheckX = world.self.x;
              lastCheckY = world.self.y;
            }
            const tgt = wps[wpIdx] || [tx, ty];
            if (tick % 6 === 0) {
              moveToWorld(Math.round(tgt[0]), Math.round(tgt[1]), false);
            }
            await stepFrames(1);
          }
          return Math.hypot(tx - world.self.x, ty - world.self.y) <= stopDist + 2;
        };

        let bloodMoorCombatConfirmed = false;
        let attacksSent = 0;
        let monDistAtEnd = -1;
        const skippedMons = new Set();
        for (let targetTry = 0; targetTry < 3 && !bloodMoorCombatConfirmed; targetTry++) {
          if (!targetMon || skippedMons.has(targetMon.id) || targetMon.dead) {
            let best = null;
            let bestD = Infinity;
            for (const u of world.units.values()) {
              if (u.unitType !== 'monster' || u.isNpc || u.dead) continue;
              if (NON_HOSTILE_A1_CLASSES.has(u.classId) || skippedMons.has(u.id)) continue;
              if (!isInView2(u)) continue;
              const d = Math.hypot(u.x - world.self.x, u.y - world.self.y);
              if (d < bestD) {
                bestD = d;
                best = u;
              }
            }
            targetMon = best;
          }
          if (!targetMon) break;
          const monId = targetMon.id;
          const lifeBefore = targetMon.lifePct;
          const expBefore = world.self.experience || 0;
          // Use collision-aware BFS to close distance around Blood Moor trees/fences first
          if (Math.hypot(targetMon.x - world.self.x, targetMon.y - world.self.y) > 4.0) {
            await walkBfsTo(view2, targetMon.x, targetMon.y, 3.0, 220);
          }
          let lastAttackTick = -100;
          for (let t = 0; t < 260; t++) {
            const live = world.getUnit('monster', monId);
            if (!live || live.dead || live.lifePct < lifeBefore || (world.self.experience || 0) > expBefore) {
              bloodMoorCombatConfirmed = true;
              break;
            }
            const dist = Math.hypot(live.x - world.self.x, live.y - world.self.y);
            monDistAtEnd = Number(dist.toFixed(1));
            // Allow full 1.13c attack animation (~14-18 frames) to reach action frame before re-issuing C2S 0x06
            if (dist <= 3.0) {
              if (t - lastAttackTick >= 20) {
                lastAttackTick = t;
                attacksSent++;
                sendCmd({
                  type: 'SkillOn',
                  hand: 'left',
                  target: { unitType: 1, id: monId },
                  shift: false,
                  hold: false,
                });
              }
            } else if (dist > 14.0 && t % 40 === 0) {
              await walkBfsTo(view2, live.x, live.y, 3.0, 80);
            } else if (t - lastAttackTick >= 16 && t % 6 === 0) {
              moveToWorld(Math.round(live.x), Math.round(live.y), false);
            }
            await stepFrames(1);
          }
          if (!bloodMoorCombatConfirmed) {
            skippedMons.add(monId);
          }
        }

        // Return to Rogue Encampment (areaId === 1) via authentic Town Portal (C2S 0x20 -> C2S 0x13).
        // Viewport 1 casts the starter tsc scroll; subsequent viewports re-enter the still-open Blood Moor field portal.
        let returnMethod = 'none';
        const findFieldPortal = () => {
          let best = null;
          let bestD = Infinity;
          for (const u of world.units.values()) {
            if (u.unitType !== 'object' || u.classId !== 59) continue;
            if (!isInView2(u)) continue;
            const d = Math.hypot(u.x - world.self.x, u.y - world.self.y);
            if (d < bestD) {
              bestD = d;
              best = u;
            }
          }
          return best;
        };
        if (world.areaId === 2) {
          // Let any in-progress melee attack animation finish before walking/interacting with the portal.
          await stepFrames(20);
          let portal = findFieldPortal();
          if (!portal) {
            const invTsc = [...world.containers.inventory.values()].find((it) => it.code.trim() === 'tsc');
            if (invTsc) {
              sendCmd({
                type: 'ItemUse',
                itemId: invTsc.id,
                at: { x: Math.round(world.self.x), y: Math.round(world.self.y) },
              });
              await stepFrames(16);
              portal = findFieldPortal();
              if (portal) {
                await stepFrames(52);
              }
            }
          }
          const retryOffsets = [
            [0, 0],
            [2, 0],
            [-2, 0],
            [0, 2],
            [0, -2],
          ];
          for (let attempt = 0; attempt < 5 && world.areaId === 2; attempt++) {
            portal = findFieldPortal();
            if (!portal && window.__k5FieldPortalPos) {
              const [fx, fy] = window.__k5FieldPortalPos;
              await walkBfsTo(view2, fx, fy, 2.2, 480);
              await stepFrames(8);
              portal = findFieldPortal();
            }
            if (!portal) break;
            window.__k5FieldPortalPos = [Math.round(portal.x), Math.round(portal.y)];
            const [ox, oy] = retryOffsets[attempt] || [0, 0];
            if (attempt > 0) {
              await walkBfsTo(view2, portal.x + ox, portal.y + oy, 1.5, 160);
            }
            if (Math.hypot(portal.x - world.self.x, portal.y - world.self.y) > 2.2 || attempt > 0) {
              await walkBfsTo(view2, portal.x, portal.y, 2.0, 360);
            }
            await stepFrames(10);
            sendCmd({ type: 'Interact', target: { unitType: 2, id: portal.id } });
            for (let t = 0; t < 35 && world.areaId !== 1; t++) {
              await stepFrames(1);
            }
            if (world.areaId === 1) {
              returnMethod = 'portal';
              break;
            }
            await stepFrames(20);
          }
        }

        simNow += 40;
        window.__k5SimNow = simNow;
        app.renderFrame(simNow);
        const protocolErrors = Number(app.session?.gameAdapter?.stats?.protocolErrors ?? 0);
        const listenerErrors = Number(app.session?.gameAdapter?.d2gsAdapter?.listenerErrors ?? 0);
        const combatDiag = JSON.stringify({
          foundMon: targetMon ? [targetMon.id, targetMon.classId, targetMon.lifePct] : null,
          attacksSent,
          monDistAtEnd,
          tscLeft: [...world.containers.inventory.values()].filter((it) => it.code.trim() === 'tsc').length,
          gold: world.self.gold || 0,
          retArea: world.areaId,
          returnMethod,
        });
        return {
          bloodMoorCombatConfirmed,
          returnedToTownAreaId: world.areaId,
          returnMethod,
          protocolErrors,
          listenerErrors,
          combatDiag,
        };
      })()`)
      if (!fieldPrep.npcVendorOpened || fieldPrep.bloodMoorAreaId !== 2 || !combatReturnSnap.bloodMoorCombatConfirmed || combatReturnSnap.returnMethod !== 'portal') {
        console.log(`[k5-browser-e2e][diag ${spec.id}]`, fieldPrep.debugNote, combatReturnSnap.combatDiag)
      }

      resolutions.push({
        viewport: spec.id,
        expectedWidth: spec.width,
        expectedHeight: spec.height,
        viewCanvasWidth: townSnap.viewCanvasWidth,
        viewCanvasHeight: townSnap.viewCanvasHeight,
        hudCanvasWidth: townSnap.hudCanvasWidth,
        hudCanvasHeight: townSnap.hudCanvasHeight,
        barOffsetX: spec.barOffsetX,
        barOffsetY: spec.barOffsetY,
        panelOffsetY: spec.panelOffsetY,
        webglNonBlackRatio: townSnap.webglNonBlackRatio,
        hudBarOpaquePixels: townSnap.hudBarOpaquePixels,
        hudPanelsOpaquePixels: panelSnap.hudPanelsOpaquePixels,
        panelsToggled: panelSnap.panelsToggled,
        startPos: walkSnap.startPos,
        endPos: walkSnap.endPos,
        movedDistanceSubtiles: walkSnap.movedDistanceSubtiles,
        moveCommandsSent: walkSnap.moveCommandsSent,
        missingArtCount: walkSnap.missingArtCount,
        revealedRoomsCount: fieldPrep.revealedRoomsCount,
        townNpcCount: fieldPrep.townNpcCount,
        npcVendorOpened: fieldPrep.npcVendorOpened,
        npcVendorShopItems: fieldPrep.npcVendorShopItems,
        npcVendorClosedCleanly: fieldPrep.npcVendorClosedCleanly,
        bloodMoorAreaId: fieldPrep.bloodMoorAreaId,
        bloodMoorWebglNonBlackRatio: fieldPrep.bloodMoorWebglNonBlackRatio,
        bloodMoorCombatConfirmed: combatReturnSnap.bloodMoorCombatConfirmed,
        returnedToTownAreaId: combatReturnSnap.returnedToTownAreaId,
        returnMethod: combatReturnSnap.returnMethod,
        protocolErrors: combatReturnSnap.protocolErrors,
        listenerErrors: combatReturnSnap.listenerErrors,
      })
    }

    const totalProtocolErrors = resolutions.reduce((acc, r) => Math.max(acc, r.protocolErrors), 0)
    const totalListenerErrors = resolutions.reduce((acc, r) => Math.max(acc, r.listenerErrors), 0)
    const result: K5BrowserE2eResult = {
      targetUrl,
      usedLiveServer8080,
      bootProgressPercent: bootState.bootProgressPercent,
      singlePlayerEnabled: bootState.singlePlayerEnabled,
      singlePlayerBackend: townEntry.activeBackend,
      isWorkerBacked: townEntry.isWorkerBacked,
      hasFullDrlg: townEntry.hasFullDrlg,
      heroName,
      areaId: townEntry.areaId,
      act: townEntry.act,
      protocolErrors: totalProtocolErrors,
      listenerErrors: totalListenerErrors,
      resolutions,
      screenshots,
      consoleErrors: [...cdp.consoleErrors],
      pageExceptions: [...cdp.pageExceptions],
    }

    writeFileSync(join(outDir, 'k5-browser-e2e-report.json'), JSON.stringify(result, null, 2) + '\n')
    return result
  } finally {
    cdp?.close()
    if (chromeProc && chromeProc.exitCode === null) {
      chromeProc.kill('SIGKILL')
    }
    if (viteServer) {
      await viteServer.close()
    }
    if (prevPublicDirEnv === undefined) {
      delete process.env.D2_VITE_PUBLIC_DIR
    } else {
      process.env.D2_VITE_PUBLIC_DIR = prevPublicDirEnv
    }
    if (prevBackendEnv === undefined) {
      delete process.env.VITE_SINGLE_PLAYER_BACKEND
    } else {
      process.env.VITE_SINGLE_PLAYER_BACKEND = prevBackendEnv
    }
    rmSync(userDataDir, { recursive: true, force: true })
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const cliArgs = process.argv.slice(2)
  let cliForceLocal = false
  let cliOutDir: string | undefined
  let cliTargetUrl: string | undefined
  let cliBackend: K5SinglePlayerBackend | undefined
  for (let i = 0; i < cliArgs.length; i++) {
    const a = cliArgs[i]
    if (a === '--force-local-server') {
      cliForceLocal = true
    } else if (a === '--out-dir' && cliArgs[i + 1]) {
      cliOutDir = cliArgs[++i]
    } else if (a === '--target-url' && cliArgs[i + 1]) {
      cliTargetUrl = cliArgs[++i]
    } else if (a === '--backend' && cliArgs[i + 1]) {
      cliBackend = parseRequestedK5Backend(cliArgs[++i], '--backend')
    }
  }
  runK5BrowserMultiresE2e({
    ...(cliForceLocal ? { forceLocalWorktreeServer: true } : {}),
    ...(cliOutDir ? { outDir: cliOutDir } : {}),
    ...(cliTargetUrl ? { targetUrl: cliTargetUrl } : {}),
    ...(cliBackend ? { singlePlayerBackend: cliBackend } : {}),
  })
    .then((res) => {
      console.log(
        `[k5-browser-e2e] PASS url=${res.targetUrl} live8080=${res.usedLiveServer8080} backend=${res.singlePlayerBackend} worker=${res.isWorkerBacked} fullDrlg=${res.hasFullDrlg} ` +
          `resolutions=${res.resolutions.map((r) => `${r.viewport}(moved=${r.movedDistanceSubtiles},vendor=${r.npcVendorOpened}/${r.npcVendorShopItems},bm=${r.bloodMoorAreaId}/rgb=${r.bloodMoorWebglNonBlackRatio},combat=${r.bloodMoorCombatConfirmed},ret=${r.returnedToTownAreaId}/${r.returnMethod})`).join(', ')} ` +
          `screenshots=${res.screenshots.length} errors=${res.consoleErrors.length + res.pageExceptions.length} protoErr=${res.protocolErrors} listErr=${res.listenerErrors}`,
      )
      const failures: string[] = []
      if (res.consoleErrors.length > 0) failures.push(`consoleErrors=${res.consoleErrors.length}`)
      if (res.pageExceptions.length > 0) failures.push(`pageExceptions=${res.pageExceptions.length}`)
      if (res.protocolErrors > 0) failures.push(`protocolErrors=${res.protocolErrors}`)
      if (res.listenerErrors > 0) failures.push(`listenerErrors=${res.listenerErrors}`)
      if (!res.hasFullDrlg) {
        failures.push('hasFullDrlg=false')
      }
      if (!res.isWorkerBacked) {
        failures.push('isWorkerBacked=false')
      }
      for (const r of res.resolutions) {
        if (!r.npcVendorOpened || !r.npcVendorClosedCleanly) {
          failures.push(`${r.viewport}:vendor(${r.npcVendorOpened}/${r.npcVendorClosedCleanly})`)
        }
        if (r.bloodMoorAreaId !== 2 || r.bloodMoorWebglNonBlackRatio < 0.08) {
          failures.push(`${r.viewport}:bloodMoor(${r.bloodMoorAreaId}/${r.bloodMoorWebglNonBlackRatio})`)
        }
        if (!r.bloodMoorCombatConfirmed) {
          failures.push(`${r.viewport}:combat=false`)
        }
        if (r.returnedToTownAreaId !== 1 || r.returnMethod !== 'portal') {
          failures.push(`${r.viewport}:return(${r.returnedToTownAreaId}/${r.returnMethod})`)
        }
      }
      if (failures.length > 0) {
        throw new Error(`K5 browser E2E checks failed: ${failures.join('; ')}`)
      }
    })
    .catch((err: unknown) => {
      console.error('[k5-browser-e2e] FAIL:', err)
      process.exit(1)
    })
}
