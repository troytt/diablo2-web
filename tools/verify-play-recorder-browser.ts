#!/usr/bin/env npx tsx
/**
 * Headless Chrome CDP verification for issue #2037 (Single Player play recorder):
 * - the `char_select` "record this game" checkbox is off by default and toggles with a real click
 * - an unrecorded game has no export button; a recorded game exposes the toolbar export button
 * - the exported bundle parses strictly, starts at the join handshake and contains the played C2S inputs
 * - replaying the bundle on a fresh in-browser kernel (same DRLG resolver) reproduces the S2C
 *   stream with zero divergence
 * - the bundle's `.d2cap` replays through `play.html` at 800x600 and 1280x720 with no page errors
 * Screenshots and the exported bundle go to scratch/verify-play-recorder/ (or --out <dir>).
 *
 * Drives an already running dev server with Single Player enabled:
 *   npx tsx tools/verify-play-recorder-browser.ts [--url http://localhost:8080/play.html] [--out <dir>]
 */

import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { LocalLobbyProvider, parsePlayRecordingBundle113c } from '../src/server-host/index.ts'
import { findChromeBinary } from './find-chrome.ts'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = resolve(__dirname, '..')
const LOG = '[verify-play-recorder]'
const CHAR_NAME = 'RecBot'
const EXPORT_BTN = 'd2-toolbar-play-recording-export-btn'

function parseOutDir(): string {
  const args = process.argv.slice(2)
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '--out' && args[i + 1]) return resolve(args[i + 1]!)
    if (arg.startsWith('--out=')) return resolve(arg.slice('--out='.length))
  }
  return resolve(ROOT_DIR, 'scratch/verify-play-recorder')
}

function parsePlayUrl(): string {
  const args = process.argv.slice(2)
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '--url' && args[i + 1]) return args[i + 1]!
    if (arg.startsWith('--url=')) return arg.slice('--url='.length)
  }
  return 'http://localhost:8080/play.html'
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

function assert(cond: unknown, message: string): asserts cond {
  if (!cond) {
    throw new Error(`Assertion failed: ${message}`)
  }
}

class CdpSession {
  private readonly ws: WebSocket
  private msgId = 0
  private readonly pending = new Map<
    number,
    { readonly resolve: (val: any) => void; readonly reject: (err: Error) => void }
  >()
  readonly consoleErrors: string[] = []
  readonly pageExceptions: string[] = []

  private constructor(ws: WebSocket) {
    this.ws = ws
    this.ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data))
      if (typeof msg.id === 'number') {
        const entry = this.pending.get(msg.id)
        if (entry) {
          this.pending.delete(msg.id)
          if (msg.error) {
            entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)))
          } else {
            entry.resolve(msg.result)
          }
        }
        return
      }
      if (msg.method === 'Runtime.consoleAPICalled') {
        if (msg.params?.type === 'error') {
          const text = (msg.params?.args ?? [])
            .map((a: any) => a.value ?? a.description ?? '')
            .join(' ')
          if (!text.includes('favicon.ico')) this.consoleErrors.push(text)
        }
      } else if (msg.method === 'Runtime.exceptionThrown') {
        const details = msg.params?.exceptionDetails
        this.pageExceptions.push(
          String(details?.exception?.description ?? details?.text ?? JSON.stringify(details)),
        )
      }
    }
  }

  static async connect(wsUrl: string): Promise<CdpSession> {
    const ws = new WebSocket(wsUrl)
    await new Promise<void>((res, rej) => {
      ws.onopen = () => res()
      ws.onerror = (err) => rej(new Error(`CDP WebSocket error: ${String(err)}`))
    })
    const cdp = new CdpSession(ws)
    await cdp.send('Runtime.enable')
    await cdp.send('Page.enable')
    return cdp
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<any> {
    const id = ++this.msgId
    return new Promise((res, rej) => {
      this.pending.set(id, { resolve: res, reject: rej })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  async evaluate<T = any>(expression: string): Promise<T> {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    })
    if (res?.exceptionDetails) {
      throw new Error(
        `CDP evaluate exception: ${String(
          res.exceptionDetails.exception?.description ??
            res.exceptionDetails.text ??
            JSON.stringify(res.exceptionDetails),
        )}`,
      )
    }
    return res?.result?.value as T
  }

  async captureScreenshot(outPath: string): Promise<number> {
    const shot = await this.send('Page.captureScreenshot', { format: 'png' })
    const data = shot?.data
    if (typeof data !== 'string' || data.length === 0) {
      throw new Error('Failed to capture PNG screenshot via CDP')
    }
    const buf = Buffer.from(data, 'base64')
    mkdirSync(dirname(outPath), { recursive: true })
    writeFileSync(outPath, buf)
    return buf.byteLength
  }

  async click(x: number, y: number): Promise<void> {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
    await this.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y,
      button: 'left',
      clickCount: 1,
    })
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x,
      y,
      button: 'left',
      clickCount: 1,
    })
  }

  /** Click a point given in the 800x600 frontend (menu) canvas space. */
  async clickFrontend(fx: number, fy: number): Promise<void> {
    const rect = await this.evaluate<{ left: number; top: number; width: number; height: number }>(
      `(() => { const r = window.__d2PlayApp.frontendRenderer.canvas.getBoundingClientRect();
        return { left: r.left, top: r.top, width: r.width, height: r.height }; })()`,
    )
    assert(rect.width > 0 && rect.height > 0, 'frontend canvas is not visible')
    await this.click(rect.left + (fx / 800) * rect.width, rect.top + (fy / 600) * rect.height)
  }

  async waitFor(expression: string, label: string, timeoutMs = 60_000): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (await this.evaluate<boolean>(`Boolean(${expression})`)) return
      await sleep(150)
    }
    console.error(`${LOG} console errors:`, JSON.stringify(this.consoleErrors))
    console.error(`${LOG} page exceptions:`, JSON.stringify(this.pageExceptions))
    throw new Error(`Timed out waiting for ${label}`)
  }

  close(): void {
    try {
      this.ws.close()
    } catch {
      // ignore
    }
  }
}

async function makeSeedSaveBase64(): Promise<string> {
  const lobby = new LocalLobbyProvider()
  await lobby.createCharacter({ name: CHAR_NAME, classId: 3 })
  const bytes = await lobby.exportCharacterD2s(CHAR_NAME)
  assert(bytes instanceof Uint8Array && bytes.byteLength > 0, 'failed to author the seed .d2s')
  return Buffer.from(bytes).toString('base64')
}

async function enterGameFromCharSelect(cdp: CdpSession): Promise<void> {
  // Double-click roster slot 0 (x = 37..309, y = 85..178). The frontend only accepts two clicks
  // less than 450 ms apart, which a loaded software-GL page can miss, so retry while the flow is
  // still on `char_select`; any other stage means the game is genuinely loading.
  for (let attempt = 0; attempt < 5; attempt++) {
    await cdp.clickFrontend(170, 130)
    await sleep(120)
    await cdp.clickFrontend(170, 130)
    await sleep(2500)
    const stage = await cdp.evaluate<string>('window.__d2PlayApp.flowState.stage')
    if (stage !== 'char_select') break
    console.log(`${LOG} double-click not registered (attempt ${attempt + 1}), retrying`)
    await sleep(600)
  }
  try {
    await cdp.waitFor(
      `window.__d2PlayApp.isInGameView() && window.__d2PlayApp.session.phase === 'ingame'`,
      'Single Player game to start',
      180_000,
    )
  } catch (err) {
    const diag = await cdp.evaluate<string>(
      `JSON.stringify({ stage: window.__d2PlayApp.flowState.stage, phase: window.__d2PlayApp.session.phase, lastError: window.__d2PlayApp.flowState.lastError, inGame: window.__d2PlayApp.isInGameView() })`,
    )
    console.error(`${LOG} enter-game diagnostics: ${diag}`)
    throw err
  }
}

async function leaveToCharSelect(cdp: CdpSession): Promise<void> {
  await cdp.evaluate('window.__d2PlayApp.returnToLobby()')
  await cdp.waitFor(
    `!window.__d2PlayApp.isInGameView() && window.__d2PlayApp.flowState.stage === 'char_select' && window.__d2PlayApp.session.phase !== 'ingame'`,
    'return to char_select',
  )
  await sleep(500)
}

async function run(): Promise<void> {
  const chromeBin = findChromeBinary()
  const outDir = parseOutDir()
  mkdirSync(outDir, { recursive: true })

  const seedSaveB64 = await makeSeedSaveBase64()
  const playUrl = parsePlayUrl()
  const userDataDir = mkdtempSync(join(tmpdir(), 'd2-verify-play-recorder-'))
  let chromeProc: ReturnType<typeof spawn> | null = null
  let cdp: CdpSession | null = null

  try {
    console.log(`${LOG} driving ${playUrl}`)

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
        '--window-size=1440,960',
        `--user-data-dir=${userDataDir}`,
        '--remote-debugging-port=0',
        'about:blank',
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    )

    let cdpPort: string | null = null
    for (let i = 0; i < 100 && cdpPort === null; i++) {
      await sleep(150)
      try {
        const firstLine = readFileSync(join(userDataDir, 'DevToolsActivePort'), 'utf8')
          .trim()
          .split('\n')[0]
        if (firstLine) cdpPort = firstLine
      } catch {
        // wait
      }
    }
    if (!cdpPort) throw new Error('Chrome failed to start DevToolsActivePort')

    let pageWs: string | null = null
    for (let i = 0; i < 120 && pageWs === null; i++) {
      await sleep(150)
      try {
        const list = (await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json()) as any[]
        const page = list.find((p) => p.type === 'page')
        if (page) pageWs = page.webSocketDebuggerUrl
      } catch {
        // wait
      }
    }
    if (!pageWs) throw new Error('Failed to attach to page target in headless Chrome')

    cdp = await CdpSession.connect(pageWs)
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `try { if (!localStorage.getItem('d2_sp_saves_v1')) localStorage.setItem('d2_sp_saves_v1', JSON.stringify({ ${JSON.stringify(CHAR_NAME)}: ${JSON.stringify(seedSaveB64)} })); } catch (e) {}`,
    })
    await cdp.send('Page.navigate', { url: playUrl })
    await cdp.waitFor('window.__d2PlayApp && window.__d2PlayApp.ready', 'play.html ready', 120_000)
    await cdp.evaluate(`window.__d2PlayApp.toolbar.setViewport('800x600')`)
    await cdp.waitFor(`window.__d2PlayApp.flowState.stage === 'main_menu'`, 'main menu')
    assert(
      await cdp.evaluate<boolean>('window.__d2PlayApp.flowState.singlePlayerEnabled === true'),
      'Single Player is not enabled on this server',
    )

    // Main menu -> SINGLE PLAYER (D2Launch button record x=264 y=290 w=272 h=35).
    await cdp.clickFrontend(400, 307)
    await cdp.waitFor(`window.__d2PlayApp.flowState.stage === 'char_select'`, 'char_select stage')
    await sleep(600)
    assert(
      (await cdp.evaluate<number>('window.__d2PlayApp.flowState.roster.length')) === 1,
      'seed character is not in the Single Player roster',
    )

    // 1. Default off.
    assert(
      (await cdp.evaluate<boolean>('window.__d2PlayApp.flowState.recordSinglePlayer === true')) ===
        false,
      'record option must default to off',
    )
    await cdp.captureScreenshot(join(outDir, '01-char-select-record-off.png'))

    // 2. Unrecorded game: no export button.
    await enterGameFromCharSelect(cdp)
    await sleep(1500)
    assert(
      (await cdp.evaluate<boolean>(`document.getElementById('${EXPORT_BTN}') !== null`)) === false,
      'export button must not exist in an unrecorded game',
    )
    assert(
      await cdp.evaluate<boolean>('window.__d2PlayApp.session.gameAdapter.playRecorder === null'),
      'unrecorded game must have no play recorder',
    )
    await leaveToCharSelect(cdp)

    // 3. Toggle the checkbox with a real click (hit box x=240 y=548 w=150 h=20).
    await cdp.clickFrontend(250, 557)
    await cdp.waitFor(
      'window.__d2PlayApp.flowState.recordSinglePlayer === true',
      'record option to toggle on',
      5_000,
    )
    await sleep(400)
    await cdp.captureScreenshot(join(outDir, '02-char-select-record-on.png'))

    // 4. Recorded game: play a little, then export through the toolbar button.
    await enterGameFromCharSelect(cdp)
    await cdp.waitFor(
      `document.getElementById('${EXPORT_BTN}') !== null`,
      'export button in a recorded game',
      10_000,
    )
    await sleep(1500)
    await cdp.evaluate(`window.__d2PlayApp.sendChat('recording check')`)
    const view = await cdp.evaluate<{ left: number; top: number; width: number; height: number }>(
      `(() => { const r = window.__d2PlayApp.renderer.canvas.getBoundingClientRect();
        return { left: r.left, top: r.top, width: r.width, height: r.height }; })()`,
    )
    assert(view.width > 0 && view.height > 0, 'in-game view canvas is not visible')
    await cdp.click(view.left + view.width * 0.62, view.top + view.height * 0.42)
    await sleep(1800)
    await cdp.click(view.left + view.width * 0.38, view.top + view.height * 0.55)
    await sleep(2200)
    await cdp.captureScreenshot(join(outDir, '03-ingame-recording-800x600.png'))
    await cdp.evaluate(`window.__d2PlayApp.toolbar.setViewport('1280x720')`)
    await sleep(1500)
    await cdp.captureScreenshot(join(outDir, '04-ingame-recording-1280x720.png'))
    await cdp.evaluate(`window.__d2PlayApp.toolbar.setViewport('800x600')`)
    await sleep(800)

    await cdp.evaluate(`(() => {
      window.__d2RecExport = { blob: null, name: null };
      const origCreate = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (obj) => { window.__d2RecExport.blob = obj; return origCreate(obj); };
      const origClick = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function () {
        if (this.download) { window.__d2RecExport.name = this.download; return; }
        return origClick.call(this);
      };
    })()`)
    await cdp.evaluate(`document.getElementById('${EXPORT_BTN}').click()`)
    const exported = await cdp.evaluate<{ name: string | null; text: string | null }>(
      `(async () => ({ name: window.__d2RecExport.name,
        text: window.__d2RecExport.blob ? await window.__d2RecExport.blob.text() : null }))()`,
    )
    assert(exported.text !== null && exported.name !== null, 'export button produced no download')
    const bundle = parsePlayRecordingBundle113c(JSON.parse(exported.text))
    assert(exported.name === `${bundle.name}.d2play.json`, `unexpected download name ${exported.name}`)
    writeFileSync(join(outDir, exported.name), exported.text)
    const sc = bundle.scenario
    assert(sc.charName === CHAR_NAME && sc.charClass === 3, 'bundle character mismatch')
    assert(sc.frames > 100, `bundle covers only ${sc.frames} frames`)
    assert(
      sc.handshakeInputs[0]?.c2s.startsWith('68') === true &&
        sc.handshakeInputs.every((i) => i.frame === 2),
      'bundle does not start at the join-frame (kernel frame 2) handshake',
    )
    assert(sc.inputs.some((i) => i.c2s.startsWith('15')), 'bundle is missing the 0x15 chat input')
    assert(
      sc.inputs.some((i) => i.c2s.startsWith('01') || i.c2s.startsWith('03')),
      'bundle is missing the walk/run inputs',
    )
    for (const forbidden of ['/home/', '/usr/', 'C:\\\\', '@']) {
      assert(!exported.text.includes(forbidden), `bundle leaks path/identity marker ${forbidden}`)
    }
    console.log(
      `${LOG} exported ${exported.name}: ${sc.frames} frames, ${sc.inputs.length} inputs, ${exported.text.length} bytes`,
    )

    // 5. In-browser deterministic replay on a fresh kernel with the same DRLG resolver.
    const replay = await cdp.evaluate<{
      framesStepped: number
      inputsFed: number
      s2cPacketsExpected: number
      s2cPacketsActual: number
      s2cBytesCompared: number
      firstMismatch: unknown
    }>(`(async () => {
      const mod = await import('/src/server-host/play-recording-replay-113c.ts');
      const adapter = window.__d2PlayApp.session.gameAdapter;
      const bundle = JSON.parse(await window.__d2RecExport.blob.text());
      const r = mod.replayPlayRecording113c(bundle, { resolveAreaBootstrap: adapter.areaBootstrapResolver });
      return { framesStepped: r.framesStepped, inputsFed: r.inputsFed,
        s2cPacketsExpected: r.s2cPacketsExpected, s2cPacketsActual: r.s2cPacketsActual,
        s2cBytesCompared: r.s2cBytesCompared, firstMismatch: r.firstMismatch };
    })()`)
    console.log(`${LOG} in-browser replay: ${JSON.stringify(replay)}`)
    assert(replay.firstMismatch === null, `replay diverged: ${JSON.stringify(replay.firstMismatch)}`)
    // The replay kernel boots at the join frame (the recording's handshake frame) and steps to the
    // export frame.
    assert(
      replay.framesStepped === sc.frames - sc.handshakeInputs[0]!.frame,
      'replay did not step the full recording',
    )
    assert(replay.s2cPacketsActual === replay.s2cPacketsExpected, 'replay S2C packet count mismatch')

    // 6. Leaving removes the export button.
    await leaveToCharSelect(cdp)
    assert(
      (await cdp.evaluate<boolean>(`document.getElementById('${EXPORT_BTN}') !== null`)) === false,
      'export button must be removed after leaving the recorded game',
    )

    // 7. The bundle's .d2cap replays through play.html at 800x600 and 1280x720.
    const errorsBeforeReplay = cdp.consoleErrors.length + cdp.pageExceptions.length
    for (const [idx, vp] of (['800x600', '1280x720'] as const).entries()) {
      await cdp.evaluate(`window.__d2PlayApp.toolbar.setViewport('${vp}')`)
      const count = await cdp.evaluate<number>(
        `(async () => window.__d2PlayApp.replayD2Cap(JSON.parse(await window.__d2RecExport.blob.text()).d2cap))()`,
      )
      assert(count > 20, `.d2cap replay loaded only ${count} records`)
      await sleep(1500)
      await cdp.evaluate('window.__d2PlayApp.renderFrame(performance.now())')
      await cdp.captureScreenshot(join(outDir, `0${5 + idx}-d2cap-replay-${vp}.png`))
      const selfName = await cdp.evaluate<string>('window.__d2PlayApp.session.world.self.name')
      assert(selfName === CHAR_NAME, `.d2cap replay did not rebuild the hero (self.name=${selfName})`)
    }
    assert(
      cdp.consoleErrors.length + cdp.pageExceptions.length === errorsBeforeReplay,
      `.d2cap replay raised page errors: ${JSON.stringify(cdp.consoleErrors.slice(-5))} ${JSON.stringify(cdp.pageExceptions.slice(-5))}`,
    )

    assert(
      cdp.pageExceptions.length === 0,
      `page exceptions: ${JSON.stringify(cdp.pageExceptions.slice(0, 5))}`,
    )
    assert(
      cdp.consoleErrors.length === 0,
      `console errors: ${JSON.stringify(cdp.consoleErrors.slice(0, 5))}`,
    )
    console.log(`${LOG} PASS (screenshots + bundle in ${outDir})`)
  } finally {
    cdp?.close()
    if (chromeProc) chromeProc.kill('SIGKILL')
    rmSync(userDataDir, { recursive: true, force: true })
  }
}

run().then(
  () => process.exit(0),
  (err) => {
    console.error(`${LOG} FAIL:`, err)
    process.exit(1)
  },
)
