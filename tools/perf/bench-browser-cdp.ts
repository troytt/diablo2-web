/**
 * @file tools/perf/bench-browser-cdp.ts
 * Suite C: Real Chrome (WebGL2 + Canvas2D) macro benchmark driven over raw Chrome DevTools
 * Protocol (CDP) using Node 24's built-in WebSocket.
 *
 * Defaults to serving the production `dist/` bundle via `vite preview` so numbers match shipped
 * builds (eager chunk counts, gzip, worker startup, lazy modules). Also supports `--mode=dev`,
 * `--url=<existing>`, `--gpu` (hardware WebGL2 vs SwiftShader), and `--headed`.
 */

import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { findChromeBinary } from '../find-chrome.ts'
import {
  round,
  summarize,
  type BenchmarkHarnessVersion,
  type BrowserBenchmarkResult,
  type BrowserBootResult,
  type BrowserGpuMode,
  type BrowserHeapResult,
  type BrowserLiveWindowResult,
  type BrowserScenarioResult,
  type BrowserServeMode,
  type GlFrameCounters,
  type HeapSample,
  type PresetConfig,
} from './benchmark-types.ts'

export interface BrowserBenchOptions {
  readonly rootDir: string
  readonly distDir: string
  readonly mode: BrowserServeMode
  readonly gpuMode: BrowserGpuMode
  readonly headed: boolean
  readonly targetUrl?: string | undefined
  readonly preset: PresetConfig
  readonly harness?: BenchmarkHarnessVersion | undefined
  readonly heapSeconds: number
  readonly heapIntervalSec: number
  readonly verbose?: boolean | undefined
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

function allocateFreePort(): Promise<number> {
  return new Promise((res, rej) => {
    const srv = createNetServer()
    srv.unref()
    srv.on('error', rej)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr !== null ? addr.port : 0
      srv.close(() => {
        if (port > 0) res(port)
        else rej(new Error('Failed to allocate free loopback port'))
      })
    })
  })
}

function resolvePublicDir(rootDir: string): string {
  const envDir = process.env.D2_VITE_PUBLIC_DIR ?? process.env.D2W_PUBLIC_DIR
  if (envDir && existsSync(join(envDir, 'act-packs/tiles/index.json'))) {
    return resolve(envDir)
  }
  const candidates = [resolve(rootDir, 'public')]
  try {
    const commonGit = execFileSync('git', ['-C', rootDir, 'rev-parse', '--git-common-dir'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    if (commonGit.length > 0) {
      candidates.push(resolve(rootDir, commonGit, '..', 'public'))
    }
  } catch {
    // Not a git worktree; fall back to local public/.
  }
  // Prefer a public dir that also carries optional D2R VFX packs.
  for (const cand of candidates) {
    if (existsSync(join(cand, 'act-packs/tiles/index.json')) && existsSync(join(cand, 'd2r-vfx/catalog.json'))) {
      return cand
    }
  }
  for (const cand of candidates) {
    if (existsSync(join(cand, 'act-packs/tiles/index.json'))) {
      return cand
    }
  }
  return resolve(rootDir, 'public')
}

async function startViteServer(
  rootDir: string,
  mode: BrowserServeMode,
  distDir: string,
): Promise<{ readonly baseUrl: string; readonly close: () => void }> {
  const viteBin = resolve(rootDir, 'node_modules/vite/bin/vite.js')
  if (!existsSync(viteBin)) {
    throw new Error(`Vite CLI not found at ${viteBin}`)
  }
  if (mode === 'preview' && !existsSync(join(distDir, 'play.html'))) {
    throw new Error(`Missing production build at ${join(distDir, 'play.html')}; run "npm run build" or pass --mode=dev.`)
  }
  const port = await allocateFreePort()
  const args =
    mode === 'preview'
      ? [viteBin, 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort', '--outDir', distDir]
      : [viteBin, '--host', '127.0.0.1', '--port', String(port), '--strictPort']
  const env: NodeJS.ProcessEnv = { ...process.env }
  if (mode === 'dev') {
    env.D2_VITE_PUBLIC_DIR = resolvePublicDir(rootDir)
  }
  const proc = spawn(process.execPath, args, {
    cwd: rootDir,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stderrTail = ''
  proc.stderr?.on('data', (chunk: Buffer) => {
    stderrTail = (stderrTail + chunk.toString('utf8')).slice(-2000)
  })
  const baseUrl = `http://127.0.0.1:${port}`
  let ready = false
  for (let i = 0; i < 120; i++) {
    if (proc.exitCode !== null) {
      throw new Error(`Vite ${mode} exited early (${String(proc.exitCode)}): ${stderrTail}`)
    }
    try {
      const r = await fetch(`${baseUrl}/play.html`)
      if (r.ok) {
        await r.text()
        ready = true
        break
      }
    } catch {
      // retry
    }
    await sleep(150)
  }
  if (!ready) {
    proc.kill('SIGKILL')
    throw new Error(`Timed out waiting for Vite ${mode} on ${baseUrl}: ${stderrTail}`)
  }
  return {
    baseUrl,
    close: () => {
      if (proc.exitCode === null) {
        proc.kill('SIGTERM')
        setTimeout(() => {
          if (proc.exitCode === null) proc.kill('SIGKILL')
        }, 1500).unref()
      }
    },
  }
}

interface CdpPending {
  readonly resolve: (val: unknown) => void
  readonly reject: (err: Error) => void
}

interface CdpHandle {
  readonly send: <T = unknown>(method: string, params?: Record<string, unknown>, timeoutMs?: number) => Promise<T>
  readonly evaluate: <T = unknown>(expression: string, timeoutMs?: number) => Promise<T>
  readonly getPerfMetrics: () => Promise<Map<string, number>>
  readonly consoleErrors: string[]
  readonly pageExceptions: string[]
  readonly close: () => void
}

async function launchChromeAndConnect(
  gpuMode: BrowserGpuMode,
  headed: boolean,
): Promise<{ readonly cdp: CdpHandle; readonly chromeVersion: string; readonly close: () => void }> {
  const userDataDir = mkdtempSync(join(tmpdir(), 'd2w-bench-chrome-'))
  const env: NodeJS.ProcessEnv = { ...process.env }
  if (!headed) {
    delete env.DISPLAY
    delete env.WAYLAND_DISPLAY
  }
  const flags: string[] = [
    ...(headed ? [] : ['--headless=new']),
    '--no-sandbox',
    '--disable-dev-shm-usage',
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
    '--enable-precise-memory-info',
    '--js-flags=--expose-gc',
    '--window-size=1280,752',
    `--user-data-dir=${userDataDir}`,
    '--remote-debugging-port=0',
  ]
  if (gpuMode === 'swiftshader') {
    flags.push(
      '--disable-gpu-sandbox',
      '--use-angle=swiftshader',
      '--use-gl=angle',
      '--enable-unsafe-swiftshader',
      '--ignore-gpu-blocklist',
    )
  } else {
    flags.push('--ignore-gpu-blocklist')
  }
  flags.push('about:blank')

  const proc: ChildProcess = spawn(findChromeBinary(), flags, {
    stdio: ['ignore', 'ignore', 'pipe'],
    env,
  })
  const cleanup = (): void => {
    try {
      if (proc.exitCode === null) proc.kill('SIGKILL')
    } catch {
      // ignore
    }
    try {
      rmSync(userDataDir, { recursive: true, force: true })
    } catch {
      // ignore
    }
  }

  let cdpPort = ''
  for (let i = 0; i < 120; i++) {
    await sleep(100)
    const f = join(userDataDir, 'DevToolsActivePort')
    if (existsSync(f)) {
      cdpPort = readFileSync(f, 'utf8').trim().split('\n')[0] ?? ''
      if (cdpPort.length > 0) break
    }
  }
  if (!cdpPort) {
    cleanup()
    throw new Error('Chrome failed to start (no DevToolsActivePort)')
  }

  let wsUrl = ''
  let chromeVersion = 'unknown'
  for (let i = 0; i < 120; i++) {
    await sleep(100)
    try {
      const verRes = await fetch(`http://127.0.0.1:${cdpPort}/json/version`)
      if (verRes.ok) {
        const ver = (await verRes.json()) as { readonly Browser?: string }
        if (ver.Browser) chromeVersion = ver.Browser
      }
      const listRes = await fetch(`http://127.0.0.1:${cdpPort}/json`)
      const list = (await listRes.json()) as Array<{ readonly type?: string; readonly webSocketDebuggerUrl?: string }>
      const page = list.find((t) => t.type === 'page' && typeof t.webSocketDebuggerUrl === 'string')
      if (page?.webSocketDebuggerUrl) {
        wsUrl = page.webSocketDebuggerUrl
        break
      }
    } catch {
      // retry
    }
  }
  if (!wsUrl) {
    cleanup()
    throw new Error('Chrome CDP page target not found')
  }

  const ws = new WebSocket(wsUrl)
  await new Promise<void>((res, rej) => {
    ws.onopen = () => res()
    ws.onerror = (e) => rej(new Error(`CDP WebSocket error: ${String(e)}`))
  })

  let msgId = 0
  const pending = new Map<number, CdpPending>()
  const consoleErrors: string[] = []
  const pageExceptions: string[] = []

  ws.onmessage = (ev) => {
    const msg = JSON.parse(String(ev.data)) as {
      readonly id?: number
      readonly result?: unknown
      readonly error?: { readonly message?: string }
      readonly method?: string
      readonly params?: Record<string, unknown>
    }
    if (typeof msg.id === 'number') {
      const entry = pending.get(msg.id)
      if (!entry) return
      pending.delete(msg.id)
      if (msg.error) entry.reject(new Error(msg.error.message ?? JSON.stringify(msg.error)))
      else entry.resolve(msg.result)
      return
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
      const args = Array.isArray(msg.params.args)
        ? (msg.params.args as Array<{ readonly description?: string; readonly value?: unknown }>)
        : []
      const text = args.map((a) => String(a.description ?? a.value ?? '')).join(' ')
      if (!text.includes('favicon')) consoleErrors.push(text)
    } else if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params?.exceptionDetails as
        | { readonly exception?: { readonly description?: string }; readonly text?: string }
        | undefined
      pageExceptions.push(String(d?.exception?.description ?? d?.text ?? 'exceptionThrown'))
    }
  }

  const send = <T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 60_000,
  ): Promise<T> =>
    new Promise<T>((res, rej) => {
      const id = ++msgId
      const timer = setTimeout(() => {
        pending.delete(id)
        rej(new Error(`CDP timeout after ${timeoutMs}ms: ${method}`))
      }, timeoutMs)
      pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer)
          res(v as T)
        },
        reject: (e) => {
          clearTimeout(timer)
          rej(e)
        },
      })
      ws.send(JSON.stringify({ id, method, params }))
    })

  const evaluate = async <T = unknown>(expression: string, timeoutMs = 120_000): Promise<T> => {
    const r = await send<{
      readonly result?: { readonly value?: T }
      readonly exceptionDetails?: { readonly exception?: { readonly description?: string }; readonly text?: string }
    }>('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, timeoutMs)
    if (r.exceptionDetails) {
      throw new Error(
        String(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? 'CDP eval error'),
      )
    }
    return r.result?.value as T
  }

  const getPerfMetrics = async (): Promise<Map<string, number>> => {
    const res = await send<{ readonly metrics: ReadonlyArray<{ readonly name: string; readonly value: number }> }>(
      'Performance.getMetrics',
    )
    const map = new Map<string, number>()
    for (const m of res.metrics) {
      map.set(m.name, m.value)
    }
    return map
  }

  await send('Page.enable')
  await send('Runtime.enable')
  await send('Performance.enable', { timeDomain: 'timeTicks' })
  await send('HeapProfiler.enable')

  const cdp: CdpHandle = {
    send,
    evaluate,
    getPerfMetrics,
    consoleErrors,
    pageExceptions,
    close: () => {
      try {
        ws.close()
      } catch {
        // ignore
      }
    },
  }
  return {
    cdp,
    chromeVersion,
    close: () => {
      cdp.close()
      cleanup()
    },
  }
}

const TELEMETRY_HOOK_JS = `(() => {
  const c = {
    drawArrays: 0,
    drawElements: 0,
    drawArraysInstanced: 0,
    drawElementsInstanced: 0,
    bufferSubDataCalls: 0,
    bufferSubDataBytes: 0,
    bufferDataCalls: 0,
    texSubImage2DCalls: 0,
    texImage2DCalls: 0,
    bindTextureCalls: 0,
    useProgramCalls: 0,
    bindFramebufferCalls: 0,
    getParameterCalls: 0,
    readPixelsCalls: 0,
    hudClearRects: 0,
    hudGradients: 0,
    hudDrawImages: 0,
    hudFillTexts: 0,
    probeActive: false,
    longTasks: [],
    reset() {
      this.drawArrays = 0;
      this.drawElements = 0;
      this.drawArraysInstanced = 0;
      this.drawElementsInstanced = 0;
      this.bufferSubDataCalls = 0;
      this.bufferSubDataBytes = 0;
      this.bufferDataCalls = 0;
      this.texSubImage2DCalls = 0;
      this.texImage2DCalls = 0;
      this.bindTextureCalls = 0;
      this.useProgramCalls = 0;
      this.bindFramebufferCalls = 0;
      this.getParameterCalls = 0;
      this.readPixelsCalls = 0;
      this.hudClearRects = 0;
      this.hudGradients = 0;
      this.hudDrawImages = 0;
      this.hudFillTexts = 0;
    },
    snapshot() {
      return {
        drawCalls: this.drawArrays + this.drawElements + this.drawArraysInstanced + this.drawElementsInstanced,
        instancedDrawCalls: this.drawArraysInstanced + this.drawElementsInstanced,
        bufferSubDataCalls: this.bufferSubDataCalls,
        bufferSubDataBytes: this.bufferSubDataBytes,
        bufferDataCalls: this.bufferDataCalls,
        texSubImage2DCalls: this.texSubImage2DCalls,
        texImage2DCalls: this.texImage2DCalls,
        bindTextureCalls: this.bindTextureCalls,
        useProgramCalls: this.useProgramCalls,
        bindFramebufferCalls: this.bindFramebufferCalls,
        getParameterCalls: this.getParameterCalls,
        readPixelsCalls: this.readPixelsCalls,
        hudClearRects: this.hudClearRects,
        hudGradients: this.hudGradients,
        hudDrawImages: this.hudDrawImages,
        hudFillTexts: this.hudFillTexts,
      };
    },
  };
  window.__d2Bench = c;

  if (typeof WebGL2RenderingContext !== 'undefined') {
    const p = WebGL2RenderingContext.prototype;
    const countCall = (name, field) => {
      const orig = p[name];
      if (typeof orig !== 'function') return;
      p[name] = function(...args) {
        if (!c.probeActive) c[field]++;
        return orig.apply(this, args);
      };
    };
    countCall('drawArrays', 'drawArrays');
    countCall('drawElements', 'drawElements');
    countCall('drawArraysInstanced', 'drawArraysInstanced');
    countCall('drawElementsInstanced', 'drawElementsInstanced');
    countCall('bufferData', 'bufferDataCalls');
    countCall('texSubImage2D', 'texSubImage2DCalls');
    countCall('texImage2D', 'texImage2DCalls');
    countCall('bindTexture', 'bindTextureCalls');
    countCall('useProgram', 'useProgramCalls');
    countCall('bindFramebuffer', 'bindFramebufferCalls');
    countCall('getParameter', 'getParameterCalls');
    countCall('readPixels', 'readPixelsCalls');
    const origBufSub = p.bufferSubData;
    if (typeof origBufSub === 'function') {
      p.bufferSubData = function(...args) {
        if (!c.probeActive) {
          c.bufferSubDataCalls++;
          const src = args[2];
          if (src && typeof src.byteLength === 'number') {
            const explicitLen = typeof args[4] === 'number' && args[4] > 0 && typeof src.BYTES_PER_ELEMENT === 'number'
              ? args[4] * src.BYTES_PER_ELEMENT
              : src.byteLength;
            c.bufferSubDataBytes += explicitLen;
          }
        }
        return origBufSub.apply(this, args);
      };
    }
  }

  if (typeof CanvasRenderingContext2D !== 'undefined') {
    const p2 = CanvasRenderingContext2D.prototype;
    const countHud = (name, field) => {
      const orig = p2[name];
      if (typeof orig !== 'function') return;
      p2[name] = function(...args) {
        if (!c.probeActive && this.canvas && this.canvas.id === 'd2-hud-canvas') {
          c[field]++;
        }
        return orig.apply(this, args);
      };
    };
    countHud('clearRect', 'hudClearRects');
    countHud('createLinearGradient', 'hudGradients');
    countHud('createRadialGradient', 'hudGradients');
    countHud('drawImage', 'hudDrawImages');
    countHud('fillText', 'hudFillTexts');
  }

  try {
    const obs = new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        c.longTasks.push(e.duration);
      }
    });
    obs.observe({ entryTypes: ['longtask'] });
  } catch {}
})();`

async function waitForPlayReady(cdp: CdpHandle): Promise<void> {
  for (let i = 0; i < 300; i++) {
    const ok = await cdp.evaluate<boolean>('Boolean(window.__d2Play && window.__d2Play.ready)')
    if (ok) return
    await sleep(100)
  }
  const diag = await cdp.evaluate<string>(
    `JSON.stringify({ err: String(window.__d2BootError ?? ''), has: Boolean(window.__d2Play) })`,
  )
  throw new Error(`play.html did not become ready: ${diag}`)
}

async function enterSinglePlayer(
  cdp: CdpHandle,
  heroName: string,
): Promise<{ readonly elapsedMs: number; readonly isWorkerBacked: boolean; readonly hasFullDrlg: boolean }> {
  return await cdp.evaluate(`(async () => {
    const app = window.__d2Play;
    const t0 = performance.now();
    const fr = app.frontendRenderer;
    const st = app.flowState;
    let spBtn = null;
    for (let i = 0; i < 60; i++) {
      spBtn = fr.getActiveButtons().find((b) => b.id === 'single_player');
      if (spBtn && !spBtn.disabled) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    if (!spBtn || spBtn.disabled) throw new Error('single_player button unavailable');
    spBtn.onClick();
    for (let i = 0; i < 8; i++) {
      app.renderFrame(performance.now() + i * 40);
      await new Promise((r) => setTimeout(r, 30));
    }
    const idx = st.roster.findIndex((c) => c.name.toLowerCase() === ${JSON.stringify(heroName.toLowerCase())});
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
      await fr.asyncHandlers.onCreateCharacter(st);
    }
    await app.assetsReadyPromise;
    for (let i = 0; i < 120; i++) {
      app.renderFrame(performance.now() + i * 40);
      if (app.session.phase === 'ingame' && app.session.world.selfId > 0 && app.tileGpuCache.loadedPageCount > 0) {
        break;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    if (app.entityArtCache?.waitForInflight) await app.entityArtCache.waitForInflight();
    if (app.session.gameAdapter?.flushAsync) await app.session.gameAdapter.flushAsync();
    const elapsedMs = performance.now() - t0;
    return {
      elapsedMs: Number(elapsedMs.toFixed(1)),
      isWorkerBacked: Boolean(app.session?.gameAdapter?.isWorkerBacked),
      hasFullDrlg: Boolean(app.session?.gameAdapter?.bridge?.hasFullDrlg),
    };
  })()`)
}

async function measureLiveRafWindow(
  cdp: CdpHandle,
  id: string,
  label: string,
  durationSec: number,
): Promise<BrowserLiveWindowResult> {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 752,
    deviceScaleFactor: 1,
    mobile: false,
  })
  await cdp.evaluate(`(async () => {
    const app = window.__d2Play;
    app.hudModel.closeAllPanels();
    app.settingsStore.set({ viewport: '1280x720', graphicsQuality: 'high', worldRenderFps: 60 });
    window.dispatchEvent(new Event('resize'));
    for (let i = 0; i < 12; i++) {
      await new Promise((r) => requestAnimationFrame(r));
    }
  })()`)

  const m0 = await cdp.getPerfMetrics()
  const raw = await cdp.evaluate<{
    readonly isWorkerBacked: boolean
    readonly hasFullDrlg: boolean
    readonly elapsedMs: number
    readonly deltas: number[]
    readonly totalDraws: number
    readonly longTasks: number[]
  }>(
    `(async () => {
      const app = window.__d2Play;
      const b = window.__d2Bench;
      b.reset();
      const ltStart = b.longTasks.length;
      const deltas = [];
      const targetMs = ${Math.round(durationSec * 1000)};
      const t0 = performance.now();
      let prev = t0;
      let frameIdx = 0;
      while (true) {
        if (frameIdx % 10 === 0) {
          const sx = app.session.world.self.x;
          const sy = app.session.world.self.y;
          const ang = (frameIdx / 10) * 0.8;
          app.session.sendCommand({ type: 'Move', to: { x: Math.round(sx + Math.cos(ang) * 4), y: Math.round(sy + Math.sin(ang) * 4) }, run: true }, performance.now());
        }
        const now = await new Promise((r) => requestAnimationFrame(r));
        deltas.push(now - prev);
        prev = now;
        frameIdx++;
        if (now - t0 >= targetMs && frameIdx >= 10) break;
      }
      const elapsedMs = performance.now() - t0;
      const snap = b.snapshot();
      return {
        isWorkerBacked: Boolean(app.session?.gameAdapter?.isWorkerBacked),
        hasFullDrlg: Boolean(app.session?.gameAdapter?.bridge?.hasFullDrlg),
        elapsedMs,
        deltas,
        totalDraws: snap.drawCalls,
        longTasks: b.longTasks.slice(ltStart),
      };
    })()`,
    durationSec * 1000 + 30_000,
  )
  const m1 = await cdp.getPerfMetrics()

  const diffMs = (key: string): number => ((m1.get(key) ?? 0) - (m0.get(key) ?? 0)) * 1000
  const scriptMsTotal = Math.max(0, diffMs('ScriptDuration'))
  const taskMsTotal = Math.max(0, diffMs('TaskDuration'))
  const layoutMsTotal = Math.max(0, diffMs('LayoutDuration'))
  const recalcStyleMsTotal = Math.max(0, diffMs('RecalcStyleDuration'))
  const sec = raw.elapsedMs / 1000
  const rafStats = summarize(raw.deltas, 2)

  return {
    id,
    label,
    isWorkerBacked: raw.isWorkerBacked,
    hasFullDrlg: raw.hasFullDrlg,
    elapsedMs: round(raw.elapsedMs, 1),
    frames: raw.deltas.length,
    rafMs: rafStats,
    fps: sec > 0 ? round(raw.deltas.length / sec, 1) : 0,
    avgDrawCalls: raw.deltas.length > 0 ? round(raw.totalDraws / raw.deltas.length, 2) : 0,
    scriptMsTotal: round(scriptMsTotal, 2),
    taskMsTotal: round(taskMsTotal, 2),
    layoutMsTotal: round(layoutMsTotal, 2),
    recalcStyleMsTotal: round(recalcStyleMsTotal, 2),
    scriptMsPerSec: sec > 0 ? round(scriptMsTotal / sec, 2) : 0,
    taskMsPerSec: sec > 0 ? round(taskMsTotal / sec, 2) : 0,
    longTaskCount: raw.longTasks.length,
    longTaskMaxMs: raw.longTasks.length > 0 ? round(Math.max(...raw.longTasks), 2) : 0,
  }
}

function computeSlopeMBPerMin(samples: readonly HeapSample[]): number | null {
  const pts: Array<{ readonly x: number; readonly y: number }> = []
  for (const s of samples) {
    if (s.usedMB !== null) pts.push({ x: s.sec / 60, y: s.usedMB })
  }
  if (pts.length < 2) return null
  let sumX = 0
  let sumY = 0
  for (const p of pts) {
    sumX += p.x
    sumY += p.y
  }
  const meanX = sumX / pts.length
  const meanY = sumY / pts.length
  let num = 0
  let den = 0
  for (const p of pts) {
    const dx = p.x - meanX
    num += dx * (p.y - meanY)
    den += dx * dx
  }
  return den > 0 ? round(num / den, 2) : 0
}

async function runSustainedHeapCheck(
  cdp: CdpHandle,
  durationSec: number,
  intervalSec: number,
  log: (msg: string) => void,
): Promise<BrowserHeapResult> {
  const samples: HeapSample[] = []
  const takeSample = async (sec: number): Promise<void> => {
    await sleep(120)
    await cdp.send('HeapProfiler.collectGarbage')
    await cdp.send('HeapProfiler.collectGarbage')
    const row = await cdp.evaluate<Omit<HeapSample, 'sec'>>(`(() => {
      if (typeof gc === 'function') {
        gc();
        gc();
      }
      const app = window.__d2Play;
      const mem = performance.memory;
      const bridge = app.session?.gameAdapter?.bridge;
      return {
        usedMB: mem ? Number((mem.usedJSHeapSize / (1024 * 1024)).toFixed(2)) : null,
        totalMB: mem ? Number((mem.totalJSHeapSize / (1024 * 1024)).toFixed(2)) : null,
        tickCount: app.session?.gameAdapter?.tickCount ?? null,
        units: app.session?.world?.units?.size ?? null,
        uncompressedOutbox: typeof bridge?.uncompressedOutbox?.length === 'number' ? bridge.uncompressedOutbox.length : 0,
        wireOutbox: typeof bridge?.wireOutbox?.length === 'number' ? bridge.wireOutbox.length : 0,
        protocolErrors: Number(app.session?.gameAdapter?.stats?.protocolErrors ?? 0),
        listenerErrors: Number(app.session?.gameAdapter?.d2gsAdapter?.listenerErrors ?? 0),
      };
    })()`)
    const perfMetrics = await cdp.getPerfMetrics().catch(() => null)
    const mainHeapBytes = perfMetrics?.get('JSHeapUsedSize')
    const mainHeapLabel =
      typeof mainHeapBytes === 'number' && Number.isFinite(mainHeapBytes)
        ? ` main=${round(mainHeapBytes / (1024 * 1024), 2)}MB`
        : ''
    const sample: HeapSample = { sec, ...row }
    samples.push(sample)
    log(`heap t=${sec}s used=${sample.usedMB ?? 'n/a'}MB${mainHeapLabel} ticks=${sample.tickCount ?? 'n/a'}`)
  }

  await sleep(durationSec >= 60 ? 15_000 : 1500)
  await takeSample(0)
  const steps = durationSec > 0 ? Math.max(1, Math.round(durationSec / Math.max(5, intervalSec))) : 0
  const actualInterval = steps > 0 ? durationSec / steps : 0
  for (let k = 1; k <= steps; k++) {
    const subSteps = Math.max(1, Math.round(actualInterval / 5))
    const subMs = Math.round((actualInterval * 1000) / subSteps)
    for (let s = 0; s < subSteps; s++) {
      await sleep(subMs)
      await cdp.evaluate(`(() => {
        const app = window.__d2Play;
        if (!app || app.session.phase !== 'ingame') return;
        const sx = app.session.world.self.x;
        const sy = app.session.world.self.y;
        const ang = ((${k} * 7 + ${s}) % 12) * (Math.PI / 6);
        app.session.sendCommand({ type: 'Move', to: { x: Math.round(sx + Math.cos(ang) * 3), y: Math.round(sy + Math.sin(ang) * 3) }, run: true }, performance.now());
      })()`)
    }
    await takeSample(Math.round(k * actualInterval))
  }

  const first = samples[0]
  const last = samples[samples.length - 1]
  const startMB = first?.usedMB ?? null
  const endMB = last?.usedMB ?? null
  let maxOutboxTotal = 0
  let totalProtocolErrors = 0
  let totalListenerErrors = 0
  for (const s of samples) {
    maxOutboxTotal = Math.max(maxOutboxTotal, (s.uncompressedOutbox ?? 0) + (s.wireOutbox ?? 0))
    totalProtocolErrors = Math.max(totalProtocolErrors, s.protocolErrors)
    totalListenerErrors = Math.max(totalListenerErrors, s.listenerErrors)
  }

  return {
    durationSec,
    intervalSec: Math.round(actualInterval),
    samples,
    startMB,
    endMB,
    deltaMB: startMB !== null && endMB !== null ? round(endMB - startMB, 2) : null,
    slopeMBPerMin: computeSlopeMBPerMin(samples),
    maxOutboxTotal,
    totalProtocolErrors,
    totalListenerErrors,
  }
}

interface ScenarioRunSpec {
  readonly id: string
  readonly label: string
  readonly viewport: '800x600' | '1068x600' | '1280x720'
  readonly width: number
  readonly height: number
  readonly dpr: number
  readonly quality: 'high' | 'medium' | 'low'
  readonly setupJs?: string
  readonly beforeMeasureJs?: string
  readonly perFrameJs?: string
  readonly afterFrameJs?: string
  readonly afterMeasureJs?: string
  readonly teardownJs?: string
  readonly afterTeardownJs?: string
  readonly warmupFrames: number
  readonly measureFrames: number
  readonly note?: string
}

async function runDeterministicScenario(
  cdp: CdpHandle,
  spec: ScenarioRunSpec,
): Promise<BrowserScenarioResult> {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: spec.width,
    height: spec.height + 32,
    deviceScaleFactor: spec.dpr,
    mobile: false,
  })
  const evalPhase = async <T = unknown>(phase: string, expr: string, timeoutMs: number): Promise<T> => {
    try {
      return await cdp.evaluate<T>(expr, timeoutMs)
    } catch (err) {
      let detail = ''
      try {
        const diag = await cdp.evaluate<string>(
          'JSON.stringify({ phase: window.__d2BenchPhase ?? null, area: window.__d2Play?.session?.world?.areaId ?? null, units: window.__d2Play?.session?.world?.units?.size ?? null })',
          3000,
        )
        detail = ` diag=${diag}`
      } catch {
        detail = ' diag=unresponsive'
      }
      throw new Error(`[${spec.id}/${phase}] ${err instanceof Error ? err.message : String(err)}${detail}`)
    }
  }
  const setupStatus = await evalPhase<{ readonly skip?: boolean; readonly reason?: string }>(
    'setup',
    `(async () => {
      const app = window.__d2Play;
      window.__d2BenchPhase = 'setup:start';
      app.settingsStore.set({ viewport: ${JSON.stringify(spec.viewport)}, graphicsQuality: ${JSON.stringify(spec.quality)}, worldRenderFps: 0 });
      window.dispatchEvent(new Event('resize'));
      ${spec.setupJs ?? ''}
      window.__d2BenchPhase = 'setup:done';
      return { skip: false };
    })()`,
    120_000,
  )
  if (setupStatus.skip) {
    if (spec.teardownJs) {
      await cdp.evaluate(`(async () => { const app = window.__d2Play; ${spec.teardownJs} })()`)
    }
    return {
      id: spec.id,
      label: spec.label,
      viewport: spec.viewport,
      dpr: spec.dpr,
      quality: spec.quality,
      skipped: true,
      skipReason: setupStatus.reason ?? 'skipped',
      frames: 0,
      jsFrameMs: summarize([]),
      equivalentJsFps: 0,
      glPerFrame: {
        drawCalls: 0, instancedDrawCalls: 0, quadsSubmitted: 0, bufferSubDataCalls: 0,
        bufferSubDataKB: 0, bufferDataCalls: 0, texSubImage2DCalls: 0, texImage2DCalls: 0,
        bindTextureCalls: 0, useProgramCalls: 0, bindFramebufferCalls: 0, getParameterCalls: 0,
        readPixelsCalls: 0, hudClearRects: 0, hudGradients: 0, hudDrawImages: 0, hudFillTexts: 0,
      },
      engineGetParameterTotal: 0,
      engineReadPixelsTotal: 0,
      cdpScriptMsPerFrame: null,
      cdpTaskMsPerFrame: null,
    }
  }

  // Warmup
  await evalPhase(
    'warmup',
    `(async () => {
      const app = window.__d2Play;
      let simNow = window.__d2BenchSimNow || (performance.now() + 10000);
      for (let i = 0; i < ${spec.warmupFrames}; i++) {
        window.__d2BenchPhase = 'warmup:frame:' + i;
        simNow += 40;
        ${spec.perFrameJs ?? ''}
        app.renderFrame(simNow);
        if (i % 4 === 0) await new Promise((r) => setTimeout(r, 0));
      }
      window.__d2BenchPhase = 'warmup:waitForInflight';
      if (typeof window.__d2BenchWaitInflight === 'function') {
        await window.__d2BenchWaitInflight();
      } else if (app.entityArtCache?.waitForInflight) {
        await app.entityArtCache.waitForInflight();
      }
      window.__d2BenchPhase = 'warmup:postFrame';
      app.renderFrame(simNow + 40);
      window.__d2BenchSimNow = simNow + 80;
    })()`,
    90_000,
  )

  const m0 = await cdp.getPerfMetrics()
  const raw = await cdp.evaluate<{
    readonly times: number[]
    readonly quads: number[]
    readonly snap: {
      readonly drawCalls: number
      readonly instancedDrawCalls: number
      readonly bufferSubDataCalls: number
      readonly bufferSubDataBytes: number
      readonly bufferDataCalls: number
      readonly texSubImage2DCalls: number
      readonly texImage2DCalls: number
      readonly bindTextureCalls: number
      readonly useProgramCalls: number
      readonly bindFramebufferCalls: number
      readonly getParameterCalls: number
      readonly readPixelsCalls: number
      readonly hudClearRects: number
      readonly hudGradients: number
      readonly hudDrawImages: number
      readonly hudFillTexts: number
    }
  }>(
    `(async () => {
      const app = window.__d2Play;
      const b = window.__d2Bench;
      const times = [];
      const quads = [];
      let simNow = window.__d2BenchSimNow || (performance.now() + 50000);
      ${spec.beforeMeasureJs ?? ''}
      b.reset();
      for (let i = 0; i < ${spec.measureFrames}; i++) {
        simNow += 40;
        ${spec.perFrameJs ?? ''}
        const t0 = performance.now();
        app.renderFrame(simNow);
        const t1 = performance.now();
        times.push(t1 - t0);
        quads.push(Number(app.renderer?.quadsSubmitted ?? 0));
        ${spec.afterFrameJs ?? ''}
      }
      window.__d2BenchSimNow = simNow;
      return { times, quads, snap: b.snapshot() };
    })()`,
    180_000,
  )
  const m1 = await cdp.getPerfMetrics()

  const noteParts: string[] = []
  if (spec.note !== undefined) noteParts.push(spec.note)
  if (spec.afterMeasureJs) {
    const mNote = await cdp.evaluate<string | null>(
      `(async () => { const app = window.__d2Play; ${spec.afterMeasureJs} })()`,
    )
    if (typeof mNote === 'string' && mNote.length > 0) noteParts.push(mNote)
  }

  if (spec.teardownJs) {
    await cdp.evaluate(`(async () => { const app = window.__d2Play; ${spec.teardownJs} })()`)
  }
  if (spec.afterTeardownJs) {
    const tNote = await cdp.evaluate<string | null>(
      `(async () => { const app = window.__d2Play; ${spec.afterTeardownJs} })()`,
    )
    if (typeof tNote === 'string' && tNote.length > 0) noteParts.push(tNote)
  }
  const combinedNote = noteParts.length > 0 ? noteParts.join(' | ') : undefined

  const n = Math.max(1, raw.times.length)
  const jsFrameMs = summarize(raw.times, 3)
  let quadSum = 0
  for (let i = 0; i < raw.quads.length; i++) quadSum += raw.quads[i]!
  const s = raw.snap
  const glPerFrame: GlFrameCounters = {
    drawCalls: round(s.drawCalls / n, 2),
    instancedDrawCalls: round(s.instancedDrawCalls / n, 2),
    quadsSubmitted: round(quadSum / n, 1),
    bufferSubDataCalls: round(s.bufferSubDataCalls / n, 2),
    bufferSubDataKB: round(s.bufferSubDataBytes / n / 1024, 2),
    bufferDataCalls: round(s.bufferDataCalls / n, 2),
    texSubImage2DCalls: round(s.texSubImage2DCalls / n, 2),
    texImage2DCalls: round(s.texImage2DCalls / n, 2),
    bindTextureCalls: round(s.bindTextureCalls / n, 2),
    useProgramCalls: round(s.useProgramCalls / n, 2),
    bindFramebufferCalls: round(s.bindFramebufferCalls / n, 2),
    getParameterCalls: round(s.getParameterCalls / n, 2),
    readPixelsCalls: round(s.readPixelsCalls / n, 2),
    hudClearRects: round(s.hudClearRects / n, 2),
    hudGradients: round(s.hudGradients / n, 2),
    hudDrawImages: round(s.hudDrawImages / n, 2),
    hudFillTexts: round(s.hudFillTexts / n, 2),
  }
  const scriptDelta = ((m1.get('ScriptDuration') ?? 0) - (m0.get('ScriptDuration') ?? 0)) * 1000
  const taskDelta = ((m1.get('TaskDuration') ?? 0) - (m0.get('TaskDuration') ?? 0)) * 1000

  return {
    id: spec.id,
    label: spec.label,
    viewport: spec.viewport,
    dpr: spec.dpr,
    quality: spec.quality,
    frames: raw.times.length,
    jsFrameMs,
    equivalentJsFps: jsFrameMs.avg > 0 ? round(1000 / jsFrameMs.avg, 1) : 0,
    glPerFrame,
    engineGetParameterTotal: s.getParameterCalls,
    engineReadPixelsTotal: s.readPixelsCalls,
    cdpScriptMsPerFrame: round(Math.max(0, scriptDelta) / n, 3),
    cdpTaskMsPerFrame: round(Math.max(0, taskDelta) / n, 3),
    ...(combinedNote !== undefined ? { note: combinedNote } : {}),
  }
}

const SPAWN_HEAVY_COMBAT_JS = `
  const w = app.session.world;
  const cx = Math.round(w.self.x);
  const cy = Math.round(w.self.y);
  window.__d2BenchOrigin = { cx, cy };
  let ovCount = 0;
  for (let m = 0; m < 80; m++) {
    const ring = m < 40 ? 4 + (m % 7) * 2 : 50 + (m % 40) * 2;
    const ang = (m / 40) * Math.PI * 2;
    const id = 92000 + m;
    w.apply({
      type: 'UnitAssign',
      isSelf: false,
      unit: {
        unitType: 1,
        id,
        classId: (m % 5) + 1,
        x: Math.round(cx + Math.cos(ang) * ring),
        y: Math.round(cy + Math.sin(ang) * ring),
        lifePct: 120,
        mode: 2,
        isChampion: m % 4 === 0,
        isUnique: m % 8 === 0,
      },
    });
    const mon = w.getUnit('monster', id);
    if (mon) {
      mon.states.add(8);
      mon.states.add(9);
      if (m % 3 === 0) mon.states.add(11);
      const cnt = m < 70 ? 2 : 1;
      for (let o = 0; o < cnt && ovCount < 150; o++) {
        w.attachUnitOverlay(mon, o === 0 ? 'lightning' : 'multigleam', true);
        ovCount++;
      }
    }
  }
  for (let g = 0; g < 50; g++) {
    const id = 94000 + g;
    const ix = cx + (g % 10) - 5;
    const iy = cy + Math.floor(g / 10) - 2;
    w.apply({
      type: 'ItemEvent',
      action: 3,
      item: {
        id, itemId: id, opcode: 0x9c, action: 3, category: 1, flags: 0, rawFlags: 0, version: 101,
        location: 3, container: 'ground', bodyLoc: 0, equippedSlot: 0, gridX: 0, gridY: 0,
        storePage: 0, storagePage: 0, worldX: ix, worldY: iy, x: ix, y: iy,
        code: g % 2 === 0 ? 'lsd' : 'chn', rawCode: g % 2 === 0 ? 'lsd ' : 'chn ',
        quality: g < 15 ? 7 : 5, itemLevel: 85, compact: false, simple: false, identified: true,
        socketed: false, ethereal: false, runeword: false, personalized: false, isEar: false,
        newItem: false, starterItem: false, broken: false, inSocket: false, equipped: false,
        socketedChildCount: 0, usedSockets: 0, totalSockets: 0, invWidth: 1, invHeight: 1,
        stats: [], setBonusStats: [], runewordStats: [],
      },
    });
  }
  const mKeys = ['fireball', 'chargedbolt', 'icebolt', 'lightningbolt'];
  for (let p = 0; p < 200; p++) {
    const ang = (p / 200) * Math.PI * 2;
    w.spawnMissileByKey(
      mKeys[p % mKeys.length],
      cx + Math.cos(ang) * 2,
      cy + Math.sin(ang) * 2,
      cx + Math.cos(ang) * 20,
      cy + Math.sin(ang) * 20,
      { ownerType: 'player', ownerId: w.selfId || 1, maxTicks: 1000, pierce: true },
    );
  }
  app.hudModel.closeAllPanels();
`

const STEP_HEAVY_COMBAT_JS = `
  const w = app.session.world;
  const o = window.__d2BenchOrigin;
  for (const u of w.units.values()) {
    if (u.unitType !== 'missile') continue;
    u.x = o.cx + ((u.id + i) % 18) - 9;
    u.y = o.cy + ((u.id * 3 + i) % 18) - 9;
    u.ageTicks = 1;
    u.maxTicks = 1000;
  }
`

const CLEANUP_HEAVY_COMBAT_JS = `
  const w = app.session.world;
  for (let m = 0; m < 80; m++) w.apply({ type: 'UnitRemove', unitType: 1, id: 92000 + m });
  for (let g = 0; g < 50; g++) w.apply({ type: 'UnitRemove', unitType: 4, id: 94000 + g });
  for (const u of [...w.units.values()]) {
    if (u.unitType === 'missile') w.apply({ type: 'UnitRemove', unitType: 3, id: u.id });
  }
`

const WALK_TO_BLOOD_MOOR_V3_JS = `
  if (app.session.world.areaId !== 2) {
    const world = app.session.world;
    const adapter = app.session?.gameAdapter;
    adapter?.setPaused?.(false);
    let simNow = Math.max(performance.now() + 2000, window.__d2BenchSimNow || 0);
    const flush = typeof adapter?.flushAsync === 'function' ? () => adapter.flushAsync() : null;
    const stepFrames = async (n) => {
      for (let k = 0; k < n; k++) {
        simNow += 40;
        app.session.tick(40, simNow);
        if (flush) await flush();
      }
      window.__d2BenchSimNow = simNow;
    };
    const moveToWorld = (wx, wy, crossLevel = false) => {
      simNow += 40;
      window.__d2BenchSimNow = simNow;
      if (crossLevel && app.commandMapper?.assists?.stepTo) {
        app.commandMapper.assists.stepTo(wx, wy, simNow);
      } else if (app.commandMapper?.assists?.walkTo) {
        app.commandMapper.assists.walkTo(wx, wy, simNow);
      } else {
        app.session.sendCommand({ type: 'Move', to: { x: Math.round(wx), y: Math.round(wy) }, run: true }, simNow);
      }
    };
    const bfsPath = (view, startWx, startWy, goalWx, goalWy) => {
      const vw = view.subWidth;
      const vh = view.subHeight;
      const ox = view.originX;
      const oy = view.originY;
      const walk = view.walkable;
      const isOpenRaw = (x, y) => x >= 0 && y >= 0 && x < vw && y < vh && walk[y * vw + x] !== 0;
      const isOpenClear = (x, y) =>
        x > 0 && y > 0 && x < vw - 1 && y < vh - 1 &&
        walk[y * vw + x] !== 0 &&
        walk[y * vw + x - 1] !== 0 && walk[y * vw + x + 1] !== 0 &&
        walk[(y - 1) * vw + x] !== 0 && walk[(y + 1) * vw + x] !== 0;
      const runBfs = (isOpen) => {
        const snapWalk = (tx, ty) => {
          const lx = Math.max(0, Math.min(vw - 1, Math.round(tx - ox)));
          const ly = Math.max(0, Math.min(vh - 1, Math.round(ty - oy)));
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
        const parent = new Int32Array(vw * vh).fill(-1);
        const q = new Int32Array(vw * vh);
        let head = 0;
        let tail = 0;
        const sIdx = sy * vw + sx;
        const gIdx = gy * vw + gx;
        parent[sIdx] = sIdx;
        q[tail++] = sIdx;
        let bestIdx = sIdx;
        let bestDist = Math.hypot(gx - sx, gy - sy);
        const dirs = [[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]];
        while (head < tail) {
          const cur = q[head++];
          if (cur === gIdx) { bestIdx = gIdx; bestDist = 0; break; }
          const cx = cur % vw;
          const cy = (cur - cx) / vw;
          const d = Math.hypot(gx - cx, gy - cy);
          if (d < bestDist) { bestDist = d; bestIdx = cur; }
          for (const [dx, dy] of dirs) {
            const nx = cx + dx;
            const ny = cy + dy;
            if (!isOpen(nx, ny)) continue;
            const nIdx = ny * vw + nx;
            if (parent[nIdx] !== -1) continue;
            parent[nIdx] = cur;
            q[tail++] = nIdx;
          }
        }
        const pts = [];
        let cur = bestIdx;
        while (cur !== sIdx && cur !== -1) {
          const cx = cur % vw;
          const cy = (cur - cx) / vw;
          pts.push([ox + cx, oy + cy]);
          cur = parent[cur];
        }
        pts.reverse();
        const waypoints = [];
        for (let k = 5; k < pts.length; k += 6) waypoints.push(pts[k]);
        if (pts.length > 0) waypoints.push(pts[pts.length - 1]);
        return { waypoints, bestDist };
      };
      const clearRes = runBfs(isOpenClear);
      return clearRes.bestDist <= 6 && clearRes.waypoints.length > 0 ? clearRes.waypoints : runBfs(isOpenRaw).waypoints;
    };
    const walkPath = async (view, tx, ty, stopDist, maxTicks) => {
      let wps = view ? bfsPath(view, world.self.x, world.self.y, tx, ty) : [[tx, ty]];
      let wpIdx = 0;
      let lastX = world.self.x;
      let lastY = world.self.y;
      let stall = 0;
      for (let tick = 0; tick < maxTicks; tick++) {
        const curX = world.self.x;
        const curY = world.self.y;
        if (Math.hypot(tx - curX, ty - curY) <= stopDist) return true;
        while (wpIdx < wps.length - 1 && Math.hypot(wps[wpIdx][0] - curX, wps[wpIdx][1] - curY) <= 4.5) wpIdx++;
        if (tick > 0 && tick % 24 === 0) {
          if (Math.hypot(curX - lastX, curY - lastY) < 1.0) {
            stall += 24;
            const ang = ((stall / 24) % 4) * (Math.PI / 2) + 0.5;
            moveToWorld(Math.round(curX + Math.cos(ang) * 6), Math.round(curY + Math.sin(ang) * 6), true);
            await stepFrames(8);
            wps = view ? bfsPath(view, world.self.x, world.self.y, tx, ty) : [[tx, ty]];
            wpIdx = 0;
          } else {
            stall = 0;
          }
          lastX = world.self.x;
          lastY = world.self.y;
        }
        const tgt = wps[wpIdx] || [tx, ty];
        if (tick % 6 === 0) moveToWorld(Math.round(tgt[0]), Math.round(tgt[1]), false);
        await stepFrames(1);
      }
      return Math.hypot(tx - world.self.x, ty - world.self.y) <= stopDist + 2;
    };
    const view1 = await app.session.mapService.getLevelViewAsync(1);
    const ent2 = view1.entrances.find((e) => e.toLevelId === 2);
    if (!ent2) throw new Error('v3 harness: Rogue Encampment entrance to Blood Moor (areaId=2) not found');
    const inX = Math.sign(ent2.interiorX - ent2.x);
    const inY = Math.sign(ent2.interiorY - ent2.y);
    let gapLocalX = ent2.x * 5 + 2;
    let gapLocalY = ent2.y * 5 + 2;
    if (ent2.span && (inX === 0) !== (inY === 0)) {
      const vw = view1.subWidth;
      const vh = view1.subHeight;
      const edge = (tile, inward) => (inward > 0 ? tile * 5 : tile * 5 + 4);
      const len = (ent2.span.to - ent2.span.from) * 5;
      for (let depth = 0; depth < 8; depth++) {
        const openCells = [];
        for (let idx = 0; idx < len; idx++) {
          const a = ent2.span.from * 5 + idx;
          const cx = inX !== 0 ? edge(ent2.x, inX) + inX * depth : a;
          const cy = inX !== 0 ? a : edge(ent2.y, inY) + inY * depth;
          if (cx >= 0 && cy >= 0 && cx < vw && cy < vh && view1.walkable[cy * vw + cx] !== 0) {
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
    const clearOfTownRing = () => {
      if (world.areaId !== 2) return false;
      const sx = world.self.x;
      const sy = world.self.y;
      if (typeof world.resolveAreaFromRevealedRooms !== 'function') return true;
      for (const [dx, dy] of [[0,0],[-20,0],[20,0],[0,-20],[0,20],[-15,-15],[15,-15],[-15,15],[15,15]]) {
        if (world.resolveAreaFromRevealedRooms(sx + dx, sy + dy) === 1) return false;
      }
      return true;
    };
    for (let step = 0; step < 300; step++) {
      if (step >= 12 && clearOfTownRing()) break;
      if (step % 6 === 0) {
        const distOut = 12 + Math.min(48, Math.floor(step / 6) * 4);
        moveToWorld(Math.round(gapWorldX + outX * distOut), Math.round(gapWorldY + outY * distOut), true);
      }
      await stepFrames(1);
    }
    if (world.areaId !== 2) {
      throw new Error('v3 harness: failed to enter Blood Moor (stuck in areaId=' + String(world.areaId) + ')');
    }
    // Wait for Blood Moor tile pages & entity art before freezing adapter.
    for (let k = 0; k < 20; k++) {
      simNow += 40;
      window.__d2BenchSimNow = simNow;
      app.renderFrame(simNow);
      await new Promise((r) => setTimeout(r, 40));
    }
    if (typeof window.__d2BenchWaitInflight === 'function') {
      await window.__d2BenchWaitInflight();
    } else if (app.entityArtCache?.waitForInflight) {
      await app.entityArtCache.waitForInflight();
    }
    adapter?.setPaused?.(true);
    window.__d2BenchSimNow = simNow + 80;
  }
`

/** Minimal browser-window surface used by {@link freezeRafAndCaptureUploads}. */
export interface BenchRafWindow {
  requestAnimationFrame: (cb: (t: number) => void) => number
  cancelAnimationFrame: (id: number) => void
  __d2Play?: {
    readonly session?: { readonly gameAdapter?: { readonly setPaused?: (paused: boolean) => void } }
    readonly entityArtCache?: { readonly waitForInflight?: () => Promise<void> }
  }
  __d2BenchOrigRaf?: (cb: (t: number) => void) => number
  __d2BenchOrigCancelRaf?: (id: number) => void
  __d2BenchRafQueue?: Map<number, (t: number) => void>
  __d2BenchDrainRafs?: () => void
  __d2BenchWaitInflight?: () => Promise<void>
  __d2BenchSimNow?: number
}

/**
 * Self-contained browser helper (serialized via `.toString()` into CDP) that pauses the main
 * game loop for deterministic Phase 3 benchmarking while queueing subsequent `requestAnimationFrame`
 * callbacks (such as `entity-art-loader`'s 4 ms-budgeted `drainGpuUploads`) so `waitForInflight()`
 * drains them without running any rAF callbacks during timed `measureFrames`.
 */
export async function freezeRafAndCaptureUploads(win: BenchRafWindow): Promise<void> {
  const app = win.__d2Play
  if (app && app.entityArtCache && app.entityArtCache.waitForInflight) {
    await app.entityArtCache.waitForInflight()
  }
  if (app && app.session && app.session.gameAdapter && app.session.gameAdapter.setPaused) {
    app.session.gameAdapter.setPaused(true)
  }
  const origRaf = win.requestAnimationFrame.bind(win)
  const origCancel = win.cancelAnimationFrame.bind(win)
  win.__d2BenchOrigRaf = origRaf
  win.__d2BenchOrigCancelRaf = origCancel
  win.requestAnimationFrame = () => 0
  await Promise.race([
    new Promise<void>((resolve) => {
      origRaf(() => {
        setTimeout(resolve, 0)
      })
    }),
    new Promise<void>((resolve) => {
      setTimeout(resolve, 500)
    }),
  ])
  const queue = new Map<number, (t: number) => void>()
  let nextId = 1
  win.__d2BenchRafQueue = queue
  win.__d2BenchDrainRafs = (): void => {
    if (queue.size === 0) return
    const entries = Array.from(queue.entries())
    queue.clear()
    const now = performance.now()
    for (let i = 0; i < entries.length; i += 1) {
      entries[i]![1](now)
    }
  }
  win.__d2BenchWaitInflight = async (): Promise<void> => {
    const cur = win.__d2Play
    const drainFn = win.__d2BenchDrainRafs
    if (!cur || !cur.entityArtCache || !cur.entityArtCache.waitForInflight || !drainFn) return
    drainFn()
    const timer = setInterval(drainFn, 8)
    try {
      await cur.entityArtCache.waitForInflight()
    } finally {
      clearInterval(timer)
      drainFn()
    }
  }
  win.requestAnimationFrame = (cb: (t: number) => void): number => {
    const id = nextId
    nextId += 1
    queue.set(id, cb)
    return id
  }
  win.cancelAnimationFrame = (id: number): void => {
    if (!queue.delete(id)) origCancel(id)
  }
  win.__d2BenchSimNow = performance.now() + 20000
}

const SPAWN_HEAVY_COMBAT_V3_JS = `
  const w = app.session.world;
  for (const u of [...w.units.values()]) {
    if (u.unitType === 'missile') w.apply({ type: 'UnitRemove', unitType: 3, id: u.id });
  }
  const cx = Math.round(w.self.x);
  const cy = Math.round(w.self.y);
  window.__d2BenchOrigin = { cx, cy };
  let ovCount = 0;
  for (let m = 0; m < 80; m++) {
    const ring = m < 40 ? 4 + (m % 7) * 2 : 50 + (m % 40) * 2;
    const ang = (m / 40) * Math.PI * 2;
    const id = 92000 + m;
    w.apply({
      type: 'UnitAssign',
      isSelf: false,
      unit: {
        unitType: 1,
        id,
        classId: (m % 5) + 1,
        x: Math.round(cx + Math.cos(ang) * ring),
        y: Math.round(cy + Math.sin(ang) * ring),
        lifePct: 120,
        mode: 2,
        isChampion: m % 4 === 0,
        isUnique: m % 8 === 0,
      },
    });
    const mon = w.getUnit('monster', id);
    if (mon) {
      mon.states.add(8);
      mon.states.add(9);
      if (m % 3 === 0) mon.states.add(11);
      const cnt = m < 70 ? 2 : 1;
      for (let o = 0; o < cnt && ovCount < 150; o++) {
        w.attachUnitOverlay(mon, o === 0 ? 'lightning' : 'multigleam', true);
        ovCount++;
      }
    }
  }
  for (let g = 0; g < 50; g++) {
    const id = 94000 + g;
    const ix = cx + (g % 10) - 5;
    const iy = cy + Math.floor(g / 10) - 2;
    w.apply({
      type: 'ItemEvent',
      action: 3,
      item: {
        id, itemId: id, opcode: 0x9c, action: 3, category: 1, flags: 0, rawFlags: 0, version: 101,
        location: 3, container: 'ground', bodyLoc: 0, equippedSlot: 0, gridX: 0, gridY: 0,
        storePage: 0, storagePage: 0, worldX: ix, worldY: iy, x: ix, y: iy,
        code: g % 2 === 0 ? 'lsd' : 'chn', rawCode: g % 2 === 0 ? 'lsd ' : 'chn ',
        quality: g < 15 ? 7 : 5, itemLevel: 85, compact: false, simple: false, identified: true,
        socketed: false, ethereal: false, runeword: false, personalized: false, isEar: false,
        newItem: false, starterItem: false, broken: false, inSocket: false, equipped: false,
        socketedChildCount: 0, usedSockets: 0, totalSockets: 0, invWidth: 1, invHeight: 1,
        stats: [], setBonusStats: [], runewordStats: [],
      },
    });
  }
  const mKeys = ['fireball', 'chargedbolt', 'icebolt', 'lightningbolt'];
  const tracked = [];
  for (let p = 0; p < 200; p++) {
    const ang = (p / 200) * Math.PI * 2;
    const key = mKeys[p % mKeys.length];
    const r0 = 2 + (p % 16);
    const u = w.spawnMissileByKey(
      key,
      cx + Math.cos(ang) * r0,
      cy + Math.sin(ang) * r0,
      cx + Math.cos(ang) * 24,
      cy + Math.sin(ang) * 24,
      { ownerType: 'player', ownerId: w.selfId || 1, maxTicks: 1000, pierce: true },
    );
    tracked.push({ id: u.id, key, ang });
  }
  window.__d2BenchTrackedMissiles = tracked;
  window.__d2BenchCombatStats = {
    measuring: false,
    frames: 0,
    trackedSum: 0,
    trackedMin: 999999,
    totalSum: 0,
    totalMax: 0,
    respawns: 0,
  };
  app.hudModel.closeAllPanels();
`

const STEP_HEAVY_COMBAT_V3_JS = `
  const w = app.session.world;
  const o = window.__d2BenchOrigin;
  const tracked = window.__d2BenchTrackedMissiles || [];
  const cs = window.__d2BenchCombatStats;
  for (let ti = 0; ti < tracked.length; ti++) {
    const tr = tracked[ti];
    let u = w.getUnit('missile', tr.id);
    if (!u) {
      u = w.spawnMissileByKey(
        tr.key,
        o.cx + Math.cos(tr.ang) * 2,
        o.cy + Math.sin(tr.ang) * 2,
        o.cx + Math.cos(tr.ang) * 24,
        o.cy + Math.sin(tr.ang) * 24,
        { ownerType: 'player', ownerId: w.selfId || 1, maxTicks: 1000, pierce: true },
      );
      tr.id = u.id;
      if (cs && cs.measuring) cs.respawns++;
    } else {
      const dx = u.x - o.cx;
      const dy = u.y - o.cy;
      if (dx * dx + dy * dy > 18 * 18) {
        u.x = o.cx + Math.cos(tr.ang) * 2;
        u.y = o.cy + Math.sin(tr.ang) * 2;
      }
      u.ageTicks = 1;
      u.maxTicks = 1000;
    }
  }
`

const AFTER_FRAME_HEAVY_COMBAT_V3_JS = `
  {
    const w = app.session.world;
    const tracked = window.__d2BenchTrackedMissiles || [];
    const cs = window.__d2BenchCombatStats;
    if (cs) {
      let trAlive = 0;
      for (let ti = 0; ti < tracked.length; ti++) {
        if (w.getUnit('missile', tracked[ti].id)) trAlive++;
      }
      let total = 0;
      for (const u of w.units.values()) {
        if (u.unitType === 'missile') total++;
      }
      cs.frames++;
      cs.trackedSum += trAlive;
      if (trAlive < cs.trackedMin) cs.trackedMin = trAlive;
      cs.totalSum += total;
      if (total > cs.totalMax) cs.totalMax = total;
    }
  }
`

const AFTER_MEASURE_HEAVY_COMBAT_V3_JS = `
  const w = app.session.world;
  const cs = window.__d2BenchCombatStats;
  const n = cs && cs.frames > 0 ? cs.frames : 1;
  let monsters = 0;
  for (const u of w.units.values()) if (u.unitType === 'monster') monsters++;
  return 'areaId=' + w.areaId +
    ', trackedMissilesAvg=' + (cs ? (cs.trackedSum / n).toFixed(1) : '0') +
    ' (min=' + (cs && cs.trackedMin < 999999 ? cs.trackedMin : 0) + '/200)' +
    ', totalMissilesAvg=' + (cs ? (cs.totalSum / n).toFixed(1) : '0') +
    ' (max=' + (cs ? cs.totalMax : 0) + ')' +
    ', respawns=' + (cs ? cs.respawns : 0) +
    ', monsters=' + monsters;
`

export async function runBrowserBenchmarks(opts: BrowserBenchOptions): Promise<BrowserBenchmarkResult> {
  const harness: BenchmarkHarnessVersion = opts.harness ?? 'v2'
  const isV3 = harness === 'v3'
  const log = (msg: string): void => {
    if (opts.verbose !== false) console.error(`[bench:browser] ${msg}`)
  }

  let server: { readonly baseUrl: string; readonly close: () => void } | null = null
  const playUrl = opts.targetUrl
    ? opts.targetUrl
    : (server = await startViteServer(opts.rootDir, opts.mode, opts.distDir), `${server.baseUrl}/play.html`)

  const inThreadUrl = playUrl.includes('?') ? `${playUrl}&spWorker=0` : `${playUrl}?spWorker=0`
  log(`target=${playUrl} mode=${opts.mode} gpu=${opts.gpuMode} harness=${harness}`)

  const allConsoleErrors: string[] = []
  const allPageExceptions: string[] = []
  let glRenderer = 'unknown'
  let maxTextureImageUnits: number | undefined
  let maxTextureSize: number | undefined
  let chromeVersion = 'unknown'
  let boot!: BrowserBootResult
  let workerLive!: BrowserLiveWindowResult
  let inThreadLive: BrowserLiveWindowResult | null = null
  const scenarios: BrowserScenarioResult[] = []
  let heap!: BrowserHeapResult

  try {
    // 1. Primary isolated Chrome (default SP worker=true)
    const primary = await launchChromeAndConnect(opts.gpuMode, opts.headed)
    chromeVersion = primary.chromeVersion
    try {
      const { cdp } = primary
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: TELEMETRY_HOOK_JS })
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1280,
        height: 752,
        deviceScaleFactor: 1,
        mobile: false,
      })
      const navStart = performance.now()
      await cdp.send('Page.navigate', { url: playUrl })
      await waitForPlayReady(cdp)
      const readyMs = performance.now() - navStart
      await cdp.evaluate('window.__d2Play.assetsReadyPromise')
      const assetsReadyMs = performance.now() - navStart
      await sleep(350)

      const bootProbe = await cdp.evaluate<{
        readonly domContentLoadedMs: number | null
        readonly eagerResourceCount: number
        readonly eagerJsCount: number
        readonly eagerJsDecodedKB: number
        readonly eagerKernelResources: readonly string[]
        readonly bakedUiMetaResources: readonly string[]
        readonly jsHeapBeforeSpMB: number | null
        readonly glRenderer: string
        readonly maxTextureImageUnits: number | null
        readonly maxTextureSize: number | null
      }>(`(() => {
        window.__d2Bench.probeActive = true;
        try {
          const nav = performance.getEntriesByType('navigation')[0];
          const res = performance.getEntriesByType('resource');
          const names = res.map((e) => e.name);
          const jsEntries = res.filter((e) => /\\.m?js(?:\\?|$)/.test(e.name));
          let decoded = 0;
          for (const e of jsEntries) decoded += Number(e.decodedBodySize || e.encodedBodySize || 0);
          const c = document.getElementById('view');
          const gl = c instanceof HTMLCanvasElement ? c.getContext('webgl2') : null;
          const ext = gl ? gl.getExtension('WEBGL_debug_renderer_info') : null;
          const mem = performance.memory;
          return {
            domContentLoadedMs: nav && typeof nav.domContentLoadedEventEnd === 'number' && nav.domContentLoadedEventEnd > 0
              ? Number(nav.domContentLoadedEventEnd.toFixed(1)) : null,
            eagerResourceCount: res.length,
            eagerJsCount: jsEntries.length,
            eagerJsDecodedKB: Number((decoded / 1000).toFixed(1)),
            eagerKernelResources: names.filter((n) => /sparse-memory|d2gs-kernel-bridge|local-kernel-d2gs|loopback-adapter-impl|loopback-kernel-worker|d2kern-loopback-worker|c2s-dispatch|src\\/server\\//.test(n)),
            bakedUiMetaResources: names.filter((n) => /baked-ui-meta/.test(n)),
            jsHeapBeforeSpMB: mem ? Number((mem.usedJSHeapSize / (1024 * 1024)).toFixed(2)) : null,
            glRenderer: ext && gl ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : 'unknown',
            maxTextureImageUnits: gl ? Number(gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS)) : null,
            maxTextureSize: gl ? Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) : null,
          };
        } finally {
          window.__d2Bench.probeActive = false;
        }
      })()`)
      glRenderer = bootProbe.glRenderer
      if (typeof bootProbe.maxTextureImageUnits === 'number' && Number.isFinite(bootProbe.maxTextureImageUnits)) {
        maxTextureImageUnits = bootProbe.maxTextureImageUnits
      }
      if (typeof bootProbe.maxTextureSize === 'number' && Number.isFinite(bootProbe.maxTextureSize)) {
        maxTextureSize = bootProbe.maxTextureSize
      }
      log(`boot ready=${round(readyMs, 1)}ms assets=${round(assetsReadyMs, 1)}ms eagerKernel=${bootProbe.eagerKernelResources.length} gl=${glRenderer}`)

      // Scenario 0: Main menu (before entering SP)
      await cdp.evaluate('window.__d2BenchOrigRaf = window.requestAnimationFrame; window.requestAnimationFrame = () => 0;')
      const menuScenario = await runDeterministicScenario(cdp, {
        id: 'main_menu_800x600',
        label: 'Main menu (frontend)',
        viewport: '800x600',
        width: 800,
        height: 600,
        dpr: 1,
        quality: 'high',
        warmupFrames: opts.preset.warmupFrames,
        measureFrames: opts.preset.measureFrames,
      })
      scenarios.push(menuScenario)
      log(`scene ${menuScenario.id}: p95=${menuScenario.jsFrameMs.p95}ms draws=${menuScenario.glPerFrame.drawCalls}`)
      await cdp.evaluate('if (window.__d2BenchOrigRaf) window.requestAnimationFrame = window.__d2BenchOrigRaf;')

      // Reload clean page for SP entry + live rAF + heap so rAF loop is undisturbed.
      await cdp.send('Page.navigate', { url: playUrl })
      await waitForPlayReady(cdp)
      await cdp.evaluate('window.__d2Play.assetsReadyPromise')

      const spWorker = await enterSinglePlayer(cdp, 'BenchSorcW')
      const heapAfterSpMB = await cdp.evaluate<number | null>(
        'performance.memory ? Number((performance.memory.usedJSHeapSize / (1024 * 1024)).toFixed(2)) : null',
      )
      log(`SP enter (worker=${spWorker.isWorkerBacked}, fullDrlg=${spWorker.hasFullDrlg}): ${spWorker.elapsedMs}ms heap=${heapAfterSpMB ?? 'n/a'}MB`)

      // Live rAF (worker)
      workerLive = await measureLiveRafWindow(cdp, 'live_worker', 'SP Worker (default)', opts.preset.liveWindowSec)
      log(`live worker: rafP95=${workerLive.rafMs.p95}ms script=${workerLive.scriptMsPerSec}ms/s lt=${workerLive.longTaskCount}`)

      // Sustained heap check on clean live worker session (before synthetic Phase 3 entities)
      heap = await runSustainedHeapCheck(cdp, opts.heapSeconds, opts.heapIntervalSec, log)

      // Deterministic Phase 3 scenario matrix:
      // 1. Drain any in-flight entity art while the real rAF loop is still active.
      // 2. Replace rAF with a no-op for one real rAF tick so the already-scheduled main game loop
      //    exits cleanly without rescheduling itself.
      // 3. Queue subsequent rAF callbacks (e.g. entity-art-loader's 4 ms-budgeted `drainGpuUploads`)
      //    so timed `measureFrames` remain 100% rAF-free while `waitForInflight()` never deadlocks.
      await cdp.evaluate(`(${freezeRafAndCaptureUploads.toString()})(window)`)

      const w = opts.preset.warmupFrames
      const m = opts.preset.measureFrames
      const matrix: readonly ScenarioRunSpec[] = [
        {
          id: 'town_800x600_high',
          label: 'Town 800x600 (high)',
          viewport: '800x600',
          width: 800,
          height: 600,
          dpr: 1,
          quality: 'high',
          setupJs: 'app.hudModel.closeAllPanels(); app.minimap.visible = false;',
          warmupFrames: w,
          measureFrames: m,
        },
        {
          id: 'town_1068x600_high',
          label: 'Town 1068x600 (high)',
          viewport: '1068x600',
          width: 1068,
          height: 600,
          dpr: 1,
          quality: 'high',
          setupJs: 'app.hudModel.closeAllPanels(); app.minimap.visible = false;',
          warmupFrames: w,
          measureFrames: m,
        },
        {
          id: 'town_1280x720_high',
          label: 'Town 1280x720 (high)',
          viewport: '1280x720',
          width: 1280,
          height: 720,
          dpr: 1,
          quality: 'high',
          setupJs: 'app.hudModel.closeAllPanels(); app.minimap.visible = false;',
          warmupFrames: w,
          measureFrames: m,
        },
        {
          id: 'town_1280x720_low',
          label: 'Town 1280x720 (low)',
          viewport: '1280x720',
          width: 1280,
          height: 720,
          dpr: 1,
          quality: 'low',
          setupJs: 'app.hudModel.closeAllPanels(); app.minimap.visible = false;',
          warmupFrames: w,
          measureFrames: m,
        },
        {
          id: 'town_1280x720_dpr2',
          label: 'Town 1280x720 (high, DPR 2x)',
          viewport: '1280x720',
          width: 1280,
          height: 720,
          dpr: 2,
          quality: 'high',
          setupJs: 'app.hudModel.closeAllPanels(); app.minimap.visible = false;',
          warmupFrames: w,
          measureFrames: m,
        },
        {
          id: 'town_rain_automap_walk',
          label: 'Town + 256 rain + full automap + walk',
          viewport: '1280x720',
          width: 1280,
          height: 720,
          dpr: 1,
          quality: 'high',
          setupJs: isV3
            ? `
            const self = app.session.world.self;
            window.__d2BenchWalkOrigin = { x: self.x, y: self.y };
            const wx = app.session.weather;
            window.__d2BenchPrevWeatherOverride = wx.override;
            app.hudModel.closeAllPanels();
            wx.setOverride('rain');
            wx.onLoadAct(app.session.world.areaId || 1);
            let simNow = window.__d2BenchSimNow || (performance.now() + 20000);
            // Trigger one renderFrame so WeatherController processes pendingLoadActLevelId
            // and applyOverride() before we pin maxValue/targetValue to 256.
            simNow += 40;
            app.renderFrame(simNow);
            if (wx.sim) {
              wx.sim.maxValue = 256;
              wx.sim.targetValue = 256;
              wx.sim.stateValue = 2;
              wx.sim.forced = 1;
              wx.sim.countdown = 10000;
            }
            for (let t = 0; t < 4; t++) {
              simNow += 40;
              app.renderFrame(simNow);
            }
            window.__d2BenchSimNow = simNow;
            app.session.hudModel.automapVisible = true;
            app.minimap.visible = true;
            app.minimap.mode = 'full';
            app.minimap.bMinimap = 0;
          `
            : `
            const self = app.session.world.self;
            window.__d2BenchWalkOrigin = { x: self.x, y: self.y };
            app.session.weather.onLoadAct(1);
            app.session.weather.setOverride('rain');
            if (app.session.weather.sim) {
              app.session.weather.sim.maxValue = 256;
              app.session.weather.sim.targetValue = 256;
            }
            for (let t = 0; t < 80; t++) app.session.weather.tick?.(40);
            app.session.hudModel.automapVisible = true;
            app.minimap.visible = true;
            app.minimap.mode = 'full';
            app.minimap.bMinimap = 0;
            app.hudModel.closeAllPanels();
          `,
          perFrameJs: isV3
            ? `
            const wo = window.__d2BenchWalkOrigin;
            const off = (i % 40) * 0.25;
            const nx = wo.x + off;
            const ny = wo.y + off * 0.5;
            app.session.world.self.x = nx;
            app.session.world.self.y = ny;
            const su = app.session.world.getUnit('player', app.session.world.selfId);
            if (su) { su.x = nx; su.y = ny; }
            app.session.predictor.setPosition(nx, ny);
          `
            : `
            const wo = window.__d2BenchWalkOrigin;
            const off = (i % 40) * 0.25;
            const nx = wo.x + off;
            const ny = wo.y + off * 0.5;
            app.session.world.self.x = nx;
            app.session.world.self.y = ny;
            const su = app.session.world.getUnit('player', app.session.world.selfId);
            if (su) { su.x = nx; su.y = ny; }
            app.session.predictor.setPosition(nx, ny);
            app.session.weather.tick?.(40);
          `,
          ...(isV3
            ? {
                afterMeasureJs: `
                  const sim = app.session.weather?.sim;
                  return 'rainParticles=' + (sim?.particles?.count ?? -1) +
                    ', rainTarget=' + (sim?.target ?? -1) +
                    ', splashes=' + (sim?.splashes?.count ?? -1) +
                    ', weatherActive=' + Boolean(app.session.weather?.active);
                `,
              }
            : {}),
          teardownJs: isV3
            ? `
            const wx = app.session.weather;
            const prev = window.__d2BenchPrevWeatherOverride ?? 'off';
            wx.setOverride('off');
            wx.onGameInit();
            if (wx.sim) {
              wx.sim.particles?.clearAll?.();
              wx.sim.splashes?.clearAll?.();
              wx.sim.bubbles?.clearAll?.();
              wx.sim.stateValue = 0;
              wx.sim.countdown = 999999;
              wx.sim.total = 999999;
              wx.sim.maxValue = 0;
              wx.sim.targetValue = 0;
              wx.sim.intensityValue = 0;
              wx.sim.forced = 0;
              wx.sim.prevRain = 0;
              wx.sim.prevMud = 0;
            }
            if (prev !== 'off') wx.setOverride(prev);
            app.session.hudModel.automapVisible = false;
            app.minimap.visible = false;
            const wo = window.__d2BenchWalkOrigin;
            if (wo) {
              app.session.world.self.x = wo.x;
              app.session.world.self.y = wo.y;
              const su = app.session.world.getUnit('player', app.session.world.selfId);
              if (su) { su.x = wo.x; su.y = wo.y; }
              app.session.predictor.setPosition(wo.x, wo.y);
            }
          `
            : `
            app.session.weather.setOverride('off');
            app.session.hudModel.automapVisible = false;
            app.minimap.visible = false;
            const wo = window.__d2BenchWalkOrigin;
            if (wo) {
              app.session.world.self.x = wo.x;
              app.session.world.self.y = wo.y;
              app.session.predictor.setPosition(wo.x, wo.y);
            }
          `,
          ...(isV3
            ? {
                afterTeardownJs: `
                  const sim = app.session.weather?.sim;
                  return 'postTeardown(particles=' + (sim?.particles?.count ?? -1) +
                    ', splashes=' + (sim?.splashes?.count ?? -1) +
                    ', bubbles=' + (sim?.bubbles?.count ?? -1) +
                    ', active=' + Boolean(app.session.weather?.active) + ')';
                `,
              }
            : {}),
          warmupFrames: w,
          measureFrames: m,
        },
        {
          id: 'hud_panels_loot_beams_static',
          label: 'HUD Char+Inv + 12 loot beams (static)',
          viewport: '1280x720',
          width: 1280,
          height: 720,
          dpr: 1,
          quality: 'high',
          setupJs: `
            app.hudModel.closeAllPanels();
            app.hudModel.togglePanel('character');
            app.hudModel.togglePanel('inventory');
            app.hudManager.showGroundLabels = true;
            app.hudManager.setGroundItemEnhancements({ showUniqueSetBeams: true, alwaysShowUniqueSetLabels: true });
            const w = app.session.world;
            const cx = Math.round(w.self.x), cy = Math.round(w.self.y);
            for (let g = 0; g < 12; g++) {
              const id = 95000 + g;
              const ix = cx + (g % 4) * 2 - 3, iy = cy + Math.floor(g / 4) * 2 - 2;
              w.apply({
                type: 'ItemEvent', action: 3,
                item: {
                  id, itemId: id, opcode: 0x9c, action: 3, category: 1, flags: 0, rawFlags: 0, version: 101,
                  location: 3, container: 'ground', bodyLoc: 0, equippedSlot: 0, gridX: 0, gridY: 0,
                  storePage: 0, storagePage: 0, worldX: ix, worldY: iy, x: ix, y: iy,
                  code: g % 2 === 0 ? 'lsd' : 'chn', rawCode: g % 2 === 0 ? 'lsd ' : 'chn ',
                  quality: g % 2 === 0 ? 7 : 5, itemLevel: 85, compact: false, simple: false, identified: true,
                  socketed: false, ethereal: false, runeword: false, personalized: false, isEar: false,
                  newItem: false, starterItem: false, broken: false, inSocket: false, equipped: false,
                  socketedChildCount: 0, usedSockets: 0, totalSockets: 0, invWidth: 1, invHeight: 1,
                  stats: [], setBonusStats: [], runewordStats: [],
                },
              });
            }
          `,
          warmupFrames: w,
          measureFrames: m,
        },
        {
          id: 'hud_panels_loot_beams_hover',
          label: isV3
            ? 'HUD Inv + 12 loot beams (hover sweep)'
            : 'HUD Char+Inv + 12 loot beams (hover sweep)',
          viewport: '1280x720',
          width: 1280,
          height: 720,
          dpr: 1,
          quality: 'high',
          ...(isV3
            ? {
                setupJs: `
                  const hud = app.hudManager;
                  // 1.13c layoutGroundItemLabels returns [] when both side panels are open.
                  // Keep only inventory open in v3 so all 12 ground item labels are rendered and hoverable.
                  app.hudModel.closeAllPanels();
                  app.hudModel.togglePanel('inventory');
                  let simNow = window.__d2BenchSimNow || (performance.now() + 20000);
                  for (let f = 0; f < 3; f++) {
                    simNow += 40;
                    app.renderFrame(simNow);
                  }
                  window.__d2BenchSimNow = simNow;
                  const dock = typeof hud.getDockingLayout === 'function' ? hud.getDockingLayout() : {
                    leftDockX: 0, rightDockX: 880, channelLeft: 400, panelOffsetY: 0, barOffsetX: 240, barOffsetY: 120,
                  };
                  const targets = [];
                  // 1. Rendered ground item label boxes (left of inventory panel)
                  const boxes = Array.isArray(hud.groundItemLabelBoxes) ? hud.groundItemLabelBoxes : [];
                  for (let k = 0; k < boxes.length; k++) {
                    const bx = boxes[k];
                    const bh = typeof bx.height === 'number' && bx.height > 0 ? bx.height : 14;
                    targets.push([Math.round(bx.x + bx.width / 2), Math.round(bx.y + bh / 2)]);
                  }
                  // 2. Probe inventory (right dock) and bottom control bar for real interactive hit targets.
                  const seenPanelSigs = new Set();
                  const probePt = (px, py) => {
                    hud.handleMouseMove(px, py);
                    const invId = hud.inventory?.hoveredItem?.item?.id ?? '';
                    const invBtn = hud.inventory?.hoveredButton ?? '';
                    const bar = hud.controlBar?.hoveredElement ?? '';
                    const globe = (hud.globes?.lifeHovered ? 'L' : '') + (hud.globes?.manaHovered ? 'M' : '');
                    const belt = hud.belt?.hoveredSlot ? hud.belt.hoveredSlot.row + ',' + hud.belt.hoveredSlot.col : '';
                    const hk = hud.hotkeys?.hoveredSlot ?? '';
                    const sig = [invId, invBtn, bar, globe, belt, hk].join('|');
                    if (sig !== '|||||' && !seenPanelSigs.has(sig)) {
                      seenPanelSigs.add(sig);
                      targets.push([px, py]);
                    }
                  };
                  const rx = dock.rightDockX ?? 880;
                  const py = dock.panelOffsetY ?? 0;
                  for (let gx = 20; gx <= 380; gx += 20) {
                    for (let gy = 40; gy <= 520; gy += 24) {
                      probePt(Math.round(rx + gx), Math.round(py + gy));
                    }
                  }
                  const bx0 = dock.barOffsetX ?? 240;
                  const by0 = dock.barOffsetY ?? 120;
                  for (let cx = 20; cx <= 780; cx += 24) {
                    for (let cy = 510; cy <= 592; cy += 20) {
                      probePt(Math.round(bx0 + cx), Math.round(by0 + cy));
                    }
                  }
                  const missPt = [Math.round((dock.channelLeft ?? 400) + 12), 16];
                  if (app.commandMapper?.handlePointerMove) app.commandMapper.handlePointerMove(missPt[0], missPt[1], simNow);
                  else hud.handleMouseMove(missPt[0], missPt[1]);
                  // Interleave miss points with target points so hover state transitions frequently.
                  const sweep = [];
                  for (let k = 0; k < targets.length; k++) {
                    sweep.push(targets[k]);
                    if (k % 2 === 1) sweep.push(missPt);
                  }
                  window.__d2BenchHoverSweep = sweep.length > 0 ? sweep : [missPt];
                  window.__d2BenchHoverStats = { frames: 0, hits: 0, groundHits: 0, panelHits: 0, transitions: 0, lastSig: '' };
                `,
                beforeMeasureJs: `
                  window.__d2BenchHoverStats = { frames: 0, hits: 0, groundHits: 0, panelHits: 0, transitions: 0, lastSig: '' };
                `,
                perFrameJs: `
                  const sweep = window.__d2BenchHoverSweep;
                  const pt = sweep[i % sweep.length];
                  if (app.commandMapper?.handlePointerMove) app.commandMapper.handlePointerMove(pt[0], pt[1], simNow);
                  else app.hudManager.handleMouseMove(pt[0], pt[1]);
                `,
                afterFrameJs: `
                  {
                    const hud = app.hudManager;
                    const hs = window.__d2BenchHoverStats;
                    if (hs) {
                      const gBox = Array.isArray(hud.groundItemLabelBoxes)
                        ? hud.groundItemLabelBoxes.find((b) => b.isHovered)
                        : null;
                      const invId = hud.inventory?.hoveredItem?.item?.id ?? '';
                      const invBtn = hud.inventory?.hoveredButton ?? '';
                      const stat = hud.charSheet?.hoveredStat ?? '';
                      const elem = hud.charSheet?.hoveredElement ?? '';
                      const bar = hud.controlBar?.hoveredElement ?? '';
                      const globe = (hud.globes?.lifeHovered ? 'L' : '') + (hud.globes?.manaHovered ? 'M' : '');
                      const belt = hud.belt?.hoveredSlot ? hud.belt.hoveredSlot.row + ',' + hud.belt.hoveredSlot.col : '';
                      const hk = hud.hotkeys?.hoveredSlot ?? '';
                      const sig = [gBox ? gBox.id : '', invId, invBtn, stat, elem, bar, globe, belt, hk].join('|');
                      const isGround = Boolean(gBox);
                      const isPanel = Boolean(invId || invBtn || stat || elem || bar || globe || belt || hk);
                      hs.frames++;
                      if (isGround) hs.groundHits++;
                      if (isPanel) hs.panelHits++;
                      if (isGround || isPanel) hs.hits++;
                      if (sig !== hs.lastSig) {
                        hs.transitions++;
                        hs.lastSig = sig;
                      }
                    }
                  }
                `,
                afterMeasureJs: `
                  const hs = window.__d2BenchHoverStats;
                  const boxes = Array.isArray(app.hudManager.groundItemLabelBoxes) ? app.hudManager.groundItemLabelBoxes.length : 0;
                  return 'labelBoxes=' + boxes +
                    ', hoverHits=' + (hs ? hs.hits : 0) + '/' + (hs ? hs.frames : 0) +
                    ' (ground=' + (hs ? hs.groundHits : 0) + ', panel=' + (hs ? hs.panelHits : 0) + ')' +
                    ', transitions=' + (hs ? hs.transitions : 0);
                `,
                teardownJs: `
                  if (app.commandMapper?.handlePointerMove) {
                    app.commandMapper.handlePointerMove(0, 0, window.__d2BenchSimNow || performance.now());
                  } else {
                    app.hudManager.handleMouseMove(0, 0);
                  }
                  const w = app.session.world;
                  for (let g = 0; g < 12; g++) w.apply({ type: 'UnitRemove', unitType: 4, id: 95000 + g });
                  app.hudModel.closeAllPanels();
                  app.hudManager.showGroundLabels = false;
                  app.hudManager.setGroundItemEnhancements({ showUniqueSetBeams: false, alwaysShowUniqueSetLabels: false });
                `,
              }
            : {
                perFrameJs: `
                  const hx = 420 + ((i * 29) % 440);
                  const hy = 220 + ((i * 19) % 280);
                  app.hudManager.mouseX = hx;
                  app.hudManager.mouseY = hy;
                `,
                teardownJs: `
                  const w = app.session.world;
                  for (let g = 0; g < 12; g++) w.apply({ type: 'UnitRemove', unitType: 4, id: 95000 + g });
                  app.hudModel.closeAllPanels();
                  app.hudManager.showGroundLabels = false;
                  app.hudManager.setGroundItemEnhancements({ showUniqueSetBeams: false, alwaysShowUniqueSetLabels: false });
                `,
              }),
          warmupFrames: w,
          measureFrames: m,
        },
        {
          id: 'heavy_combat_80m_200p_vfx_off',
          label: isV3
            ? 'Heavy combat 80m/200p/150o/50g (VFX off, areaId=2)'
            : 'Heavy combat 80m/200p/150o/50g (VFX off)',
          viewport: '1280x720',
          width: 1280,
          height: 720,
          dpr: 1,
          quality: 'high',
          setupJs: isV3 ? `${WALK_TO_BLOOD_MOOR_V3_JS}\n${SPAWN_HEAVY_COMBAT_V3_JS}` : SPAWN_HEAVY_COMBAT_JS,
          ...(isV3 ? { beforeMeasureJs: 'if (window.__d2BenchCombatStats) window.__d2BenchCombatStats.measuring = true;' } : {}),
          perFrameJs: isV3 ? STEP_HEAVY_COMBAT_V3_JS : STEP_HEAVY_COMBAT_JS,
          ...(isV3 ? { afterFrameJs: AFTER_FRAME_HEAVY_COMBAT_V3_JS, afterMeasureJs: AFTER_MEASURE_HEAVY_COMBAT_V3_JS } : {}),
          teardownJs: CLEANUP_HEAVY_COMBAT_JS,
          warmupFrames: w,
          measureFrames: m,
        },
        {
          id: 'heavy_combat_80m_200p_vfx_on',
          label: isV3
            ? 'Heavy combat 80m/200p/150o/50g (D2R VFX on, areaId=2)'
            : 'Heavy combat 80m/200p/150o/50g (D2R VFX on)',
          viewport: '1280x720',
          width: 1280,
          height: 720,
          dpr: 1,
          quality: 'high',
          setupJs: `
            ${isV3 ? WALK_TO_BLOOD_MOOR_V3_JS : ''}
            try {
              const catProbe = await fetch('./d2r-vfx/catalog.json');
              if (!catProbe.ok) {
                return { skip: true, reason: 'd2r-vfx/catalog.json HTTP ' + catProbe.status };
              }
              await catProbe.text();
              await app.plugins.setEnabled('d2r-hd-assets', true);
              for (let k = 0; k < 60; k++) {
                const st = app.plugins.getStatus('d2r-hd-assets');
                if (st.level === 'error') {
                  return { skip: true, reason: st.text?.en || 'd2r-hd-assets error' };
                }
                if (st.level === 'ok' && !/loading/i.test(st.text?.en || '')) break;
                await new Promise((r) => setTimeout(r, 100));
              }
            } catch (e) {
              return { skip: true, reason: String(e && e.message ? e.message : e) };
            }
            ${isV3 ? SPAWN_HEAVY_COMBAT_V3_JS : SPAWN_HEAVY_COMBAT_JS}
            // Allow async D2R VFX runtime import + catalog/effect packs to settle before warmup.
            for (let wf = 0; wf < 10; wf++) {
              app.renderFrame((window.__d2BenchSimNow || performance.now()) + wf * 40);
              await new Promise((r) => setTimeout(r, 80));
            }
          `,
          ...(isV3 ? { beforeMeasureJs: 'if (window.__d2BenchCombatStats) window.__d2BenchCombatStats.measuring = true;' } : {}),
          perFrameJs: isV3 ? STEP_HEAVY_COMBAT_V3_JS : STEP_HEAVY_COMBAT_JS,
          ...(isV3 ? { afterFrameJs: AFTER_FRAME_HEAVY_COMBAT_V3_JS, afterMeasureJs: AFTER_MEASURE_HEAVY_COMBAT_V3_JS } : {}),
          teardownJs: `
            ${CLEANUP_HEAVY_COMBAT_JS}
            try { await app.plugins.setEnabled('d2r-hd-assets', false); } catch {}
          `,
          warmupFrames: w,
          measureFrames: m,
        },
      ]

      for (const spec of matrix) {
        const res = await runDeterministicScenario(cdp, spec)
        scenarios.push(res)
        if (res.skipped) {
          log(`scene ${res.id}: SKIPPED (${res.skipReason ?? ''})`)
        } else {
          const noteSuffix = res.note ? ` [${res.note}]` : ''
          log(`scene ${res.id}: avg=${res.jsFrameMs.avg}ms p95=${res.jsFrameMs.p95}ms draws=${res.glPerFrame.drawCalls} quads=${res.glPerFrame.quadsSubmitted}${noteSuffix}`)
        }
      }

      // Close SP session cleanly to confirm worker shutdown emits 0 errors.
      await cdp.evaluate('window.__d2Play.session.leaveGame()')

      allConsoleErrors.push(...cdp.consoleErrors)
      allPageExceptions.push(...cdp.pageExceptions)

      boot = {
        url: playUrl,
        domContentLoadedMs: bootProbe.domContentLoadedMs,
        readyMs: round(readyMs, 1),
        assetsReadyMs: round(assetsReadyMs, 1),
        eagerResourceCount: bootProbe.eagerResourceCount,
        eagerJsCount: bootProbe.eagerJsCount,
        eagerJsDecodedKB: bootProbe.eagerJsDecodedKB,
        eagerKernelResources: bootProbe.eagerKernelResources,
        bakedUiMetaResources: bootProbe.bakedUiMetaResources,
        jsHeapBeforeSpMB: bootProbe.jsHeapBeforeSpMB,
        jsHeapAfterSpWorkerMB: heapAfterSpMB,
        spEnterWorkerMs: spWorker.elapsedMs,
        spEnterWorkerBacked: spWorker.isWorkerBacked,
        spEnterWorkerFullDrlg: spWorker.hasFullDrlg,
        spEnterInThreadMs: null,
        spEnterInThreadBacked: null,
      }
    } finally {
      primary.close()
    }

    // 2. Secondary isolated Chrome (in-thread ?spWorker=0) for apples-to-apples live rAF A/B
    const secondary = await launchChromeAndConnect(opts.gpuMode, opts.headed)
    try {
      const { cdp } = secondary
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: TELEMETRY_HOOK_JS })
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1280,
        height: 752,
        deviceScaleFactor: 1,
        mobile: false,
      })
      await cdp.send('Page.navigate', { url: inThreadUrl })
      await waitForPlayReady(cdp)
      await cdp.evaluate('window.__d2Play.assetsReadyPromise')
      const spIn = await enterSinglePlayer(cdp, 'BenchSorcT')
      log(`SP enter (in-thread worker=${spIn.isWorkerBacked}): ${spIn.elapsedMs}ms`)
      inThreadLive = await measureLiveRafWindow(
        cdp,
        'live_inthread',
        'SP In-Thread (?spWorker=0)',
        opts.preset.liveWindowSec,
      )
      log(`live in-thread: rafP95=${inThreadLive.rafMs.p95}ms script=${inThreadLive.scriptMsPerSec}ms/s lt=${inThreadLive.longTaskCount}`)
      await cdp.evaluate('window.__d2Play.session.leaveGame()')
      allConsoleErrors.push(...cdp.consoleErrors)
      allPageExceptions.push(...cdp.pageExceptions)
      boot = {
        ...boot,
        spEnterInThreadMs: spIn.elapsedMs,
        spEnterInThreadBacked: spIn.isWorkerBacked,
      }
    } finally {
      secondary.close()
    }
  } finally {
    server?.close()
  }

  return {
    glRenderer,
    chromeVersion,
    ...(maxTextureImageUnits !== undefined ? { maxTextureImageUnits } : {}),
    ...(maxTextureSize !== undefined ? { maxTextureSize } : {}),
    boot,
    liveComparison: {
      worker: workerLive,
      inThread: inThreadLive,
    },
    scenarios,
    heap,
    consoleErrors: allConsoleErrors,
    pageExceptions: allPageExceptions,
  }
}
