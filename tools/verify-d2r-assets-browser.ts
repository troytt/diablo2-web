#!/usr/bin/env npx tsx
/**
 * Headless Chrome + CDP Multi-Resolution Browser Verification for D2R HD Skill VFX Plugin
 * (`tools/verify-d2r-assets-browser.ts`).
 *
 * Verifies end-to-end in a real browser across `800x600`, `1068x600`, and `1280x720`:
 *   1. Default plugin OFF -> 0 `/d2r-vfx/` network requests, 0 console/page/WebGL/HTTP errors.
 *   2. Toggle `d2r-hd-assets` ON live in ModMenu -> `/d2r-vfx/catalog.json` (13 packs) loads cleanly;
 *      Rogue Encampment renders 100% classic 2D ground/buildings/NPCs/player with 0 camp ambient
 *      particles and 0 `/d2r/` or `/d2r-env/` or `act1_town` requests; in-town combat casting blocked.
 *   3. All 7 Player Classes representative skills (Amazon, Assassin, Barbarian, Druid, Necromancer,
 *      Paladin incl. Blessed Hammer GR2 texture, Charge S2, Holy Shield state 101, Conviction artless
 *      `convictionfront`, Sorceress) + multi-resolution `800x600` and `1280x720` visual checks.
 *   4. Act 1-5 Monsters (Wraith, Willowisp, Oblivion Knight & Skeletal Mage COMPOSITS parts, Venom Lord
 *      Inferno, Baal Tentacle), Elite Affixes, SuperUniques/Quest Bosses (Blood Raven, Nihlathak, Izual,
 *      Shenk, Ancients), all 5 Act Bosses (Andariel, Duriel, Mephisto, Diablo combat + staged 2.83s/5.10s
 *      death surviving `DT -> DD`, Baal throne/combat/clone/staged liquid death), and player `DT` death.
 *   5. Lifecycle cleanup verification -> active instances & particles cleanly return to 0 after expiry.
 *   6. Live Toggle-OFF -> immediately releases GPU caches and restores classic 1.13c; coexistence with
 *      `character-skins` and graceful HTTP 404 error fallback with 0 WebGL errors.
 *   7. Outputs full-res PNGs, 3 labeled PNG contact sheets, and structured `audit-report.json`.
 *
 * CLI flags:
 *   --public-dir <dir>   Static public directory containing packed 1.13c assets (`ui/`, `packs/`, `act-packs/`)
 *   --port <number>      Local Vite dev server port (default: 0 = ephemeral free port)
 *   --out-dir <dir>      Output directory for screenshots & `audit-report.json` (default: `<tmpdir>/d2r-verify-screenshots`)
 *   --vfx-dir <dir>      Optional pre-baked D2R VFX pack directory (default: `<repo>/public/d2r-vfx`)
 */

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, extname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createServer, type ViteDevServer } from 'vite'
import { findChromeBinary } from './find-chrome.ts'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = resolve(__dirname, '..')

interface CliConfig {
  readonly publicDir: string
  readonly port: number
  readonly outDir: string
  readonly vfxDir: string | null
}

interface ScenarioMissileSpec {
  readonly key: string
  readonly dx: number
  readonly dy: number
  readonly targetDx: number
  readonly targetDy: number
  readonly sourceSkillId?: number
}

interface ScenarioOverlaySpec {
  readonly token: string
  readonly target?: 'self' | number
  readonly loop?: boolean
}

interface ScenarioMonsterSpec {
  readonly id: number
  readonly classId: number
  readonly dx: number
  readonly dy: number
  readonly mode?: number
  readonly isCorpse?: boolean
  readonly lifePct?: number
  readonly compVariants?: readonly number[]
  readonly states?: readonly number[]
  readonly overlays?: readonly string[]
}

interface ScenarioPlayerSpec {
  readonly id: number
  readonly classId: number
  readonly name: string
  readonly dx: number
  readonly dy: number
  readonly mode: number
  readonly isCorpse?: boolean
  readonly states?: readonly number[]
}

interface ScenarioWaveSpec {
  readonly atMs: number
  readonly monsters?: readonly ScenarioMonsterSpec[]
  readonly missiles?: readonly ScenarioMissileSpec[]
}

interface ScenarioCastStateSpec {
  readonly skillId: number
  readonly mode: number
  readonly targetDx: number
  readonly targetDy: number
}

interface ScenarioMoveSpec {
  readonly startDx: number
  readonly startDy: number
  readonly dx: number
  readonly dy: number
  readonly dir64?: number
}

interface ScenarioSpec {
  readonly id: string
  readonly file: string
  readonly title: string
  readonly viewport: '800x600' | '1068x600' | '1280x720'
  readonly actId: number
  readonly playerClassId: number
  readonly playerMode?: number
  readonly playerIsCorpse?: boolean
  readonly playerStates?: readonly number[]
  readonly playerCastState?: ScenarioCastStateSpec
  readonly playerMovePerTick?: ScenarioMoveSpec
  readonly preloadPacks: readonly string[]
  readonly extraPlayers?: readonly ScenarioPlayerSpec[]
  readonly monsters?: readonly ScenarioMonsterSpec[]
  readonly missiles?: readonly ScenarioMissileSpec[]
  readonly overlays?: readonly ScenarioOverlaySpec[]
  /** Deterministic simulated duration in ms stepped at exact 25Hz (40ms/tick). */
  readonly simDurationMs?: number
  /** Deterministic mid-scenario spawn waves fired at exact simulated elapsed ms. */
  readonly scheduledWaves?: readonly ScenarioWaveSpec[]
  readonly expectParticles?: boolean
  /** Optional mid-scenario phase transition (e.g. Diablo `DT -> DD` staged death check). */
  readonly transitionAfterMs?: number
  readonly transitionMonsters?: ReadonlyArray<{
    readonly id: number
    readonly mode: number
    readonly isCorpse?: boolean
  }>
  readonly postTransitionWaitMs?: number
  readonly secondCheckWaitMs?: number
}

interface ScenarioAuditRecord {
  readonly id: string
  readonly file: string
  readonly title: string
  readonly viewport: string
  readonly bytes: number
  readonly activeInstances: number
  readonly activeParticles: number
  readonly activeLights: number
  readonly groundDraws: number
  readonly airDraws: number
  readonly bloomActive: boolean
  readonly gpuTextureCount: number
  readonly gpuMeshCount: number
  readonly glErr: number
  readonly failedAssets: number
  readonly extra?: Record<string, unknown>
}

function hasFull113cPublicAssets(dir: string): boolean {
  return (
    (existsSync(join(dir, 'act-packs/tiles/index.json')) || existsSync(join(dir, 'packs'))) &&
    existsSync(join(dir, 'missiles')) &&
    existsSync(join(dir, 'overlays'))
  )
}

function resolveDefaultPublicDir(): string {
  const envDir = process.env.D2W_PUBLIC_DIR?.trim() || process.env.D2_VITE_PUBLIC_DIR?.trim()
  if (envDir) return resolve(envDir)

  const localPublic = resolve(ROOT_DIR, 'public')
  if (hasFull113cPublicAssets(localPublic)) {
    return localPublic
  }

  const parentPublic = resolve(ROOT_DIR, '../../public')
  if (hasFull113cPublicAssets(parentPublic)) {
    return parentPublic
  }

  if (
    existsSync(join(localPublic, 'act-packs/tiles/index.json')) ||
    existsSync(join(localPublic, 'packs'))
  ) {
    return localPublic
  }

  if (
    existsSync(join(parentPublic, 'act-packs/tiles/index.json')) ||
    existsSync(join(parentPublic, 'packs'))
  ) {
    return parentPublic
  }

  return localPublic
}

function parseCliConfig(argv: readonly string[]): CliConfig {
  let publicDir = resolveDefaultPublicDir()
  let port = Number(process.env.D2W_PORT ?? 0)
  let outDir = process.env.D2W_D2R_VERIFY_OUT?.trim()
    ? resolve(process.env.D2W_D2R_VERIFY_OUT.trim())
    : join(tmpdir(), 'd2r-verify-screenshots')
  let vfxDir: string | null = null

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!
    if (arg === '--public-dir' && argv[i + 1]) {
      publicDir = resolve(argv[i + 1]!)
      i += 1
    } else if (arg.startsWith('--public-dir=')) {
      publicDir = resolve(arg.slice('--public-dir='.length))
    } else if (arg === '--port' && argv[i + 1]) {
      port = Number(argv[i + 1]!)
      i += 1
    } else if (arg.startsWith('--port=')) {
      port = Number(arg.slice('--port='.length))
    } else if ((arg === '--out-dir' || arg === '--out') && argv[i + 1]) {
      outDir = resolve(argv[i + 1]!)
      i += 1
    } else if (arg.startsWith('--out-dir=')) {
      outDir = resolve(arg.slice('--out-dir='.length))
    } else if (arg.startsWith('--out=')) {
      outDir = resolve(arg.slice('--out='.length))
    } else if (arg === '--vfx-dir' && argv[i + 1]) {
      vfxDir = resolve(argv[i + 1]!)
      i += 1
    } else if (arg.startsWith('--vfx-dir=')) {
      vfxDir = resolve(arg.slice('--vfx-dir='.length))
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`)
    }
  }

  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid --port=${String(port)}`)
  }
  return { publicDir, port, outDir, vfxDir }
}

function viewportDims(vp: '800x600' | '1068x600' | '1280x720'): readonly [number, number] {
  if (vp === '800x600') return [800, 600]
  if (vp === '1280x720') return [1280, 720]
  return [1068, 600]
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

function assert(cond: unknown, message: string): asserts cond {
  if (!cond) {
    throw new Error(`Assertion failed: ${message}`)
  }
}

function contentTypeForExt(filePath: string): string {
  switch (extname(filePath).toLowerCase()) {
    case '.json':
      return 'application/json; charset=utf-8'
    case '.webp':
      return 'image/webp'
    case '.glb':
      return 'model/gltf-binary'
    case '.pvfx':
      return 'application/octet-stream'
    case '.png':
      return 'image/png'
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg'
    default:
      return 'application/octet-stream'
  }
}

function createD2rVfxStaticMiddleware(vfxPackAbsDir: string) {
  const rootPrefix = vfxPackAbsDir.endsWith(sep) ? vfxPackAbsDir : `${vfxPackAbsDir}${sep}`
  return (req: IncomingMessage, res: ServerResponse, next: () => void): void => {
    const rawUrl = req.url ?? ''
    const qIdx = rawUrl.indexOf('?')
    const pathname = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl

    if (pathname === '/d2r-vfx-missing-404' || pathname.startsWith('/d2r-vfx-missing-404/')) {
      res.statusCode = 404
      res.setHeader('Content-Type', 'text/plain; charset=utf-8')
      res.end('Not Found\n')
      return
    }

    if (!pathname.startsWith('/d2r-vfx/')) {
      next()
      return
    }

    let rel: string
    try {
      rel = decodeURIComponent(pathname.slice('/d2r-vfx/'.length))
    } catch {
      res.statusCode = 400
      res.setHeader('Content-Type', 'text/plain; charset=utf-8')
      res.end('Bad Request\n')
      return
    }
    const fullPath = resolve(vfxPackAbsDir, rel)
    if (!fullPath.startsWith(rootPrefix) || !existsSync(fullPath) || !statSync(fullPath).isFile()) {
      res.statusCode = 404
      res.setHeader('Content-Type', 'text/plain; charset=utf-8')
      res.end('Not Found\n')
      return
    }

    const bytes = readFileSync(fullPath)
    res.statusCode = 200
    res.setHeader('Content-Type', contentTypeForExt(fullPath))
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Content-Length', String(bytes.byteLength))
    res.end(bytes)
  }
}

class CdpSession {
  private readonly ws: WebSocket
  private msgId = 0
  private readonly pending = new Map<
    number,
    { readonly resolve: (val: unknown) => void; readonly reject: (err: Error) => void }
  >()
  readonly consoleErrors: string[] = []
  readonly consoleWarnings: string[] = []
  readonly pageExceptions: string[] = []
  readonly httpErrors: string[] = []
  ignoreExpected404 = false

  private constructor(ws: WebSocket) {
    this.ws = ws
    this.ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data)) as {
        readonly id?: number
        readonly error?: { readonly message?: string }
        readonly result?: unknown
        readonly method?: string
        readonly params?: {
          readonly type?: string
          readonly args?: ReadonlyArray<{ readonly value?: unknown; readonly description?: string }>
          readonly exceptionDetails?: {
            readonly text?: string
            readonly exception?: { readonly description?: string }
          }
          readonly response?: {
            readonly url?: string
            readonly status?: number
          }
        }
      }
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
      if (msg.method === 'Network.responseReceived') {
        const status = msg.params?.response?.status ?? 200
        const url = msg.params?.response?.url ?? ''
        if (status >= 400 && !url.endsWith('/favicon.ico')) {
          if (this.ignoreExpected404 && url.includes('/d2r-vfx-missing-404')) {
            return
          }
          this.httpErrors.push(`HTTP ${String(status)} ${url}`)
        }
      } else if (
        msg.method === 'Runtime.consoleAPICalled' &&
        (msg.params?.type === 'error' || msg.params?.type === 'warning')
      ) {
        const text = (msg.params.args ?? [])
          .map((a) => String(a.value ?? a.description ?? ''))
          .join(' ')
        if (msg.params?.type === 'warning') {
          if (
            (text.includes('D2rVfxService') || text.includes('WebGL')) &&
            !(this.ignoreExpected404 && text.includes('d2r-vfx-missing-404'))
          ) {
            this.consoleWarnings.push(text)
          }
        } else if (
          !text.includes('favicon.ico') &&
          !text.includes('unavailable in pre-baked packs') &&
          !(this.ignoreExpected404 && text.includes('d2r-vfx-missing-404'))
        ) {
          this.consoleErrors.push(text)
        }
      } else if (msg.method === 'Runtime.exceptionThrown') {
        const details = msg.params?.exceptionDetails
        const desc = details?.exception?.description ?? details?.text ?? JSON.stringify(details)
        this.pageExceptions.push(String(desc))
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
    await cdp.send('Network.enable')
    return cdp
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const id = ++this.msgId
    return new Promise((res, rej) => {
      this.pending.set(id, { resolve: res, reject: rej })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  async evaluate<T>(expression: string): Promise<T> {
    const res = (await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    })) as {
      readonly exceptionDetails?: {
        readonly text?: string
        readonly exception?: { readonly description?: string }
      }
      readonly result?: { readonly value?: T }
    }
    if (res?.exceptionDetails) {
      const desc =
        res.exceptionDetails.exception?.description ??
        res.exceptionDetails.text ??
        JSON.stringify(res.exceptionDetails)
      throw new Error(`CDP evaluate exception: ${String(desc)}`)
    }
    return res?.result?.value as T
  }

  async setViewport(width: number, height: number): Promise<void> {
    await this.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    })
    await sleep(180)
  }

  async captureScreenshot(outPath: string): Promise<number> {
    const shot = (await this.send('Page.captureScreenshot', { format: 'png' })) as { readonly data?: string }
    const data = shot?.data
    if (typeof data !== 'string' || data.length === 0) {
      throw new Error('Failed to capture PNG screenshot via CDP')
    }
    const buf = Buffer.from(data, 'base64')
    mkdirSync(dirname(outPath), { recursive: true })
    writeFileSync(outPath, buf)
    return buf.byteLength
  }

  close(): void {
    try {
      this.ws.close()
    } catch {
      // ignore
    }
  }
}

const VFX_SHOWCASE_SCENARIOS: readonly ScenarioSpec[] = [
  // ─── All 7 Player Classes (1068x600) ────────────────────────────────────────
  {
    id: 'class-ama',
    file: '05-class-ama-arrows-fury-1068x600.png',
    title: 'Amazon: Freezing/Immolation Arrow (keepVanillaSprite) + Lightning Fury + Slow Missiles',
    viewport: '1068x600',
    actId: 1,
    playerClassId: 0,
    preloadPacks: ['common', 'ama'],
    overlays: [{ token: 'cast_slowmissiles', target: 'self', loop: true }],
    missiles: [
      { key: 'freezingarrowexp1', dx: -6, dy: -4, targetDx: -6, targetDy: -4, sourceSkillId: 31 },
      { key: 'immolationfire', dx: 6, dy: -4, targetDx: 6, targetDy: -4, sourceSkillId: 27 },
    ],
    scheduledWaves: [
      {
        atMs: 240,
        missiles: [
          { key: 'freezingarrow', dx: -1, dy: -1, targetDx: -14, targetDy: -9, sourceSkillId: 31 },
          { key: 'freezingarrow', dx: -1, dy: 0, targetDx: -15, targetDy: -2, sourceSkillId: 31 },
          { key: 'immolationarrow', dx: 1, dy: -1, targetDx: 14, targetDy: -9, sourceSkillId: 27 },
          { key: 'immolationarrow', dx: 1, dy: 0, targetDx: 15, targetDy: -2, sourceSkillId: 27 },
          { key: 'lightningfury', dx: 0, dy: 1, targetDx: 9, targetDy: 12, sourceSkillId: 35 },
          { key: 'lightningfury', dx: 0, dy: 1, targetDx: -9, targetDy: 12, sourceSkillId: 35 },
        ],
      },
    ],
    simDurationMs: 440,
  },
  {
    id: 'class-ass',
    file: '06-class-ass-traps-ma-1068x600.png',
    title: 'Assassin: Lightning Sentry + Wake of Fire + Phoenix Strike + Claws of Thunder + Fade/BoS',
    viewport: '1068x600',
    actId: 1,
    playerClassId: 6,
    preloadPacks: ['common', 'ass'],
    overlays: [
      { token: 'fade', target: 'self', loop: true },
      { token: 'quickness', target: 'self', loop: true },
      { token: 'progressive_lightning_1', target: 'self', loop: true },
    ],
    monsters: [
      { id: 9101, classId: 412, dx: -7, dy: -3, mode: 8 },
      { id: 9102, classId: 412, dx: 7, dy: -3, mode: 9 },
    ],
    missiles: [
      { key: 'royalstrikemeteor', dx: 6, dy: -6, targetDx: 6, targetDy: -6, sourceSkillId: 280 },
    ],
    scheduledWaves: [
      {
        atMs: 240,
        missiles: [
          { key: 'sentrylightningbolt', dx: -7, dy: -3, targetDx: -16, targetDy: 4, sourceSkillId: 271 },
          { key: 'sentrylightningbolt', dx: 7, dy: -3, targetDx: 15, targetDy: 3, sourceSkillId: 271 },
          { key: 'wake of destruction', dx: 2, dy: 2, targetDx: 11, targetDy: 9, sourceSkillId: 262 },
          { key: 'wake of destruction', dx: 4, dy: 1, targetDx: 13, targetDy: 8, sourceSkillId: 262 },
          { key: 'royalstrikechainlightning', dx: 0, dy: -2, targetDx: 12, targetDy: -10, sourceSkillId: 280 },
          { key: 'clawsofthundernova', dx: -5, dy: 4, targetDx: -11, targetDy: 10, sourceSkillId: 269 },
          { key: 'clawsofthundernova', dx: -5, dy: 4, targetDx: 1, targetDy: 10, sourceSkillId: 269 },
          { key: 'clawsofthundernova', dx: -5, dy: 4, targetDx: -11, targetDy: -2, sourceSkillId: 269 },
          { key: 'clawsofthundernova', dx: -5, dy: 4, targetDx: 1, targetDy: -2, sourceSkillId: 269 },
        ],
      },
    ],
    simDurationMs: 480,
  },
  {
    id: 'class-bar',
    file: '07-class-bar-ww-warcries-1068x600.png',
    title: 'Barbarian: Whirlwind + War Cry + Battle Orders + Shout + Berserk',
    viewport: '1068x600',
    actId: 1,
    playerClassId: 4,
    preloadPacks: ['common', 'bar'],
    overlays: [
      { token: 'whirlwind', target: 'self', loop: true },
      { token: 'berserkfront', target: 'self', loop: true },
      { token: 'battleorders', target: 'self', loop: true },
    ],
    scheduledWaves: [
      {
        atMs: 360,
        missiles: [
          { key: 'warcry', dx: 0, dy: 0, targetDx: 8, targetDy: 0, sourceSkillId: 154 },
          { key: 'warcry', dx: 0, dy: 0, targetDx: -8, targetDy: 0, sourceSkillId: 154 },
          { key: 'warcry', dx: 0, dy: 0, targetDx: 0, targetDy: 8, sourceSkillId: 154 },
          { key: 'warcry', dx: 0, dy: 0, targetDx: 0, targetDy: -8, sourceSkillId: 154 },
          { key: 'warcry', dx: 0, dy: 0, targetDx: 6, targetDy: 6, sourceSkillId: 154 },
          { key: 'warcry', dx: 0, dy: 0, targetDx: -6, targetDy: -6, sourceSkillId: 154 },
          { key: 'warcry', dx: 0, dy: 0, targetDx: 6, targetDy: -6, sourceSkillId: 154 },
          { key: 'warcry', dx: 0, dy: 0, targetDx: -6, targetDy: 6, sourceSkillId: 154 },
          { key: 'battleorders', dx: -3, dy: -2, targetDx: -11, targetDy: -6, sourceSkillId: 149 },
          { key: 'battleorders', dx: -2, dy: 3, targetDx: -10, targetDy: 7, sourceSkillId: 149 },
          { key: 'shout', dx: 3, dy: 2, targetDx: 11, targetDy: 6, sourceSkillId: 138 },
          { key: 'shout', dx: 3, dy: -2, targetDx: 11, targetDy: -6, sourceSkillId: 138 },
        ],
      },
    ],
    simDurationMs: 600,
  },
  {
    id: 'class-dru',
    file: '08-class-dru-elemental-summon-1068x600.png',
    title: 'Druid: Hurricane + Tornado + Fissure/Volcano/Armageddon/Boulder + Cyclone/Feral + Oak Sage/Grizzly',
    viewport: '1068x600',
    actId: 5,
    playerClassId: 5,
    preloadPacks: ['common', 'dru', 'act5'],
    overlays: [
      { token: 'cyclonearmor1back', target: 'self', loop: true },
      { token: 'feralrage3', target: 'self', loop: true },
    ],
    monsters: [
      { id: 9201, classId: 424, dx: -7, dy: 4, mode: 1 },
      { id: 9202, classId: 428, dx: 7, dy: 4, mode: 1 },
    ],
    missiles: [
      { key: 'hurricaneswoosh', dx: -2, dy: -2, targetDx: 6, targetDy: -6, sourceSkillId: 250 },
      { key: 'hurricanerock', dx: 2, dy: 2, targetDx: -6, targetDy: 6, sourceSkillId: 250 },
      { key: 'tornado', dx: -4, dy: -3, targetDx: -14, targetDy: -9, sourceSkillId: 240 },
      { key: 'erruption center', dx: -8, dy: -6, targetDx: -8, targetDy: -6, sourceSkillId: 234 },
      { key: 'volcano', dx: 8, dy: -6, targetDx: 8, targetDy: -6, sourceSkillId: 244 },
      { key: 'armageddonrock', dx: -13, dy: -1, targetDx: -11, targetDy: 0, sourceSkillId: 249 },
      { key: 'moltenboulder', dx: 2, dy: 2, targetDx: 14, targetDy: 10, sourceSkillId: 229 },
    ],
    simDurationMs: 480,
  },
  {
    id: 'class-nec',
    file: '09-class-nec-bone-poison-curses-1068x600.png',
    title: 'Necromancer: Bone Spear/Spirit + Poison Nova + Corpse Explosion (Liquid) + Curses + Fire Golem/SkMage',
    viewport: '1068x600',
    actId: 1,
    playerClassId: 2,
    preloadPacks: ['common', 'nec'],
    overlays: [{ token: 'bonearmor_front', target: 'self', loop: true }],
    monsters: [
      { id: 9301, classId: 292, dx: -7, dy: 4, mode: 1 },
      { id: 9302, classId: 364, dx: 7, dy: 4, mode: 1, compVariants: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 3] },
      { id: 9303, classId: 0, dx: -8, dy: -5, mode: 1, overlays: ['curseamplifydamage'] },
      { id: 9304, classId: 0, dx: 0, dy: -7, mode: 1, overlays: ['cursedecrepify'] },
      { id: 9305, classId: 0, dx: 8, dy: -5, mode: 1, overlays: ['curselowerresist'] },
    ],
    missiles: [
      { key: 'corpseexplosion', dx: 4, dy: 2, targetDx: 4, targetDy: 2, sourceSkillId: 74 },
    ],
    scheduledWaves: [
      {
        atMs: 240,
        missiles: [
          { key: 'bonespear', dx: -1, dy: -1, targetDx: -14, targetDy: -8, sourceSkillId: 84 },
          { key: 'bonespear', dx: -1, dy: 1, targetDx: -14, targetDy: 4, sourceSkillId: 84 },
          { key: 'bonespirit', dx: 1, dy: -1, targetDx: 14, targetDy: -8, sourceSkillId: 93 },
          { key: 'bonespirit', dx: 1, dy: 1, targetDx: 14, targetDy: 4, sourceSkillId: 93 },
          { key: 'poisonnova', dx: 0, dy: 0, targetDx: 10, targetDy: 0, sourceSkillId: 92 },
          { key: 'poisonnova', dx: 0, dy: 0, targetDx: -10, targetDy: 0, sourceSkillId: 92 },
          { key: 'poisonnova', dx: 0, dy: 0, targetDx: 0, targetDy: 10, sourceSkillId: 92 },
          { key: 'poisonnova', dx: 0, dy: 0, targetDx: 0, targetDy: -10, sourceSkillId: 92 },
          { key: 'poisonnova', dx: 0, dy: 0, targetDx: 7, targetDy: 7, sourceSkillId: 92 },
          { key: 'poisonnova', dx: 0, dy: 0, targetDx: -7, targetDy: -7, sourceSkillId: 92 },
          { key: 'poisonnova', dx: 0, dy: 0, targetDx: 7, targetDy: -7, sourceSkillId: 92 },
          { key: 'poisonnova', dx: 0, dy: 0, targetDx: -7, targetDy: 7, sourceSkillId: 92 },
        ],
      },
    ],
    simDurationMs: 480,
  },
  {
    id: 'class-pal',
    file: '10-class-pal-hammer-charge-auras-1068x600.png',
    title: 'Paladin: Blessed Hammer (GR2) + Sideways Charge (mode=18 skillId=107) + FoH + Holy Shield (101) + Conviction + Auras',
    viewport: '1068x600',
    actId: 1,
    playerClassId: 3,
    playerMode: 18,
    playerStates: [101, 28],
    playerCastState: { skillId: 107, mode: 18, targetDx: 8, targetDy: -8 },
    // Move sideways East (dx=+0.55, dy=-0.55, dir64=47) perpendicular to camera view so
    // authentic Charge alpha factor `1 - dot(fwd, cam)^2` is ~1.0 (10x brighter than SE).
    playerMovePerTick: { startDx: -4.0, startDy: 4.0, dx: 0.55, dy: -0.55, dir64: 47 },
    preloadPacks: ['common', 'pal'],
    monsters: [
      { id: 9401, classId: 0, dx: -8, dy: -4, mode: 1, overlays: ['fanaticismfront'] },
      { id: 9402, classId: 0, dx: 8, dy: -4, mode: 1, overlays: ['aura_holyfire_front'] },
      { id: 9403, classId: 0, dx: 0, dy: -7, mode: 1, overlays: ['holyfreeze'] },
    ],
    scheduledWaves: [
      {
        atMs: 240,
        missiles: [
          { key: 'blessedhammer', dx: -3, dy: 2, targetDx: -12, targetDy: 8, sourceSkillId: 112 },
          { key: 'blessedhammer', dx: 3, dy: 2, targetDx: 12, targetDy: 8, sourceSkillId: 112 },
          { key: 'fistoftheheavensbolt', dx: 0, dy: -7, targetDx: -6, targetDy: -11, sourceSkillId: 121 },
          { key: 'fistoftheheavensbolt', dx: 0, dy: -7, targetDx: 6, targetDy: -11, sourceSkillId: 121 },
          { key: 'fistoftheheavensbolt', dx: 0, dy: -7, targetDx: -6, targetDy: -3, sourceSkillId: 121 },
          { key: 'fistoftheheavensbolt', dx: 0, dy: -7, targetDx: 6, targetDy: -3, sourceSkillId: 121 },
          { key: 'holybolt', dx: 1, dy: 3, targetDx: 6, targetDy: 12, sourceSkillId: 101 },
        ],
      },
    ],
    simDurationMs: 560,
  },
  {
    id: 'class-sor',
    file: '11-class-sor-spells-hydra-1068x600.png',
    title: 'Sorceress: Frozen Orb + Blizzard + Meteor + Fire Wall + Lightning/Chain + Frost Nova + Hydra',
    viewport: '1068x600',
    actId: 1,
    playerClassId: 1,
    preloadPacks: ['common', 'sor'],
    overlays: [{ token: 'energyshield', target: 'self', loop: true }],
    monsters: [{ id: 9501, classId: 351, dx: -7, dy: 4, mode: 1 }],
    missiles: [
      // Spawn Meteor at t=0 so its 59-tick sky descent enters mid-upper viewport cleanly at t=1800ms.
      { key: 'meteor', dx: 7, dy: -5, targetDx: 7, targetDy: -5, sourceSkillId: 56 },
      { key: 'firewall', dx: 6, dy: 3, targetDx: 6, targetDy: 3, sourceSkillId: 51 },
    ],
    scheduledWaves: [
      {
        atMs: 1520,
        missiles: [
          { key: 'frozenorb', dx: -1, dy: -1, targetDx: -14, targetDy: -8, sourceSkillId: 64 },
          { key: 'lightningbolt', dx: 1, dy: -1, targetDx: 15, targetDy: -4, sourceSkillId: 49 },
          { key: 'chainlightning', dx: 1, dy: 1, targetDx: 14, targetDy: 8, sourceSkillId: 53 },
          { key: 'frostnova', dx: 0, dy: 0, targetDx: 10, targetDy: 0, sourceSkillId: 44 },
          { key: 'frostnova', dx: 0, dy: 0, targetDx: -10, targetDy: 0, sourceSkillId: 44 },
          { key: 'frostnova', dx: 0, dy: 0, targetDx: 0, targetDy: 10, sourceSkillId: 44 },
          { key: 'frostnova', dx: 0, dy: 0, targetDx: 0, targetDy: -10, sourceSkillId: 44 },
        ],
      },
      {
        atMs: 1600,
        missiles: [
          { key: 'blizzard1', dx: -6, dy: -6, targetDx: -6, targetDy: -6, sourceSkillId: 59 },
          { key: 'blizzard1', dx: -3, dy: -7, targetDx: -3, targetDy: -7, sourceSkillId: 59 },
        ],
      },
      {
        atMs: 1680,
        missiles: [
          { key: 'blizzardexplode1', dx: -5, dy: -5, targetDx: -5, targetDy: -5, sourceSkillId: 59 },
        ],
      },
    ],
    simDurationMs: 1800,
  },

  // ─── Multi-Resolution Visual Checks (800x600 & 1280x720) ────────────────────
  {
    id: 'multires-800x600',
    file: '12-multires-800x600-sor-pal.png',
    title: 'Multi-Res 800x600: Paladin Holy Shield + Conviction + Blessed Hammer + Sorc Frozen Orb & Meteor',
    viewport: '800x600',
    actId: 1,
    playerClassId: 3,
    playerStates: [101, 28],
    preloadPacks: ['common', 'pal', 'sor'],
    missiles: [
      { key: 'meteor', dx: 3, dy: -2, targetDx: 3, targetDy: -2, sourceSkillId: 56 },
    ],
    scheduledWaves: [
      {
        atMs: 1400,
        missiles: [
          { key: 'blessedhammer', dx: -3, dy: 2, targetDx: -11, targetDy: 7, sourceSkillId: 112 },
          { key: 'frozenorb', dx: 2, dy: -2, targetDx: 12, targetDy: -8, sourceSkillId: 64 },
        ],
      },
    ],
    simDurationMs: 1800,
  },
  {
    id: 'multires-1280x720',
    file: '13-multires-1280x720-nec-dru.png',
    title: 'Multi-Res 1280x720 Widescreen: Necro Corpse Explosion + Bone Spirit + Poison Nova + Druid Volcano/Tornado/Hurricane',
    viewport: '1280x720',
    actId: 1,
    playerClassId: 2,
    preloadPacks: ['common', 'nec', 'dru'],
    missiles: [
      { key: 'corpseexplosion', dx: -5, dy: -4, targetDx: -5, targetDy: -4, sourceSkillId: 74 },
      { key: 'volcano', dx: 7, dy: -5, targetDx: 7, targetDy: -5, sourceSkillId: 244 },
      { key: 'tornado', dx: 3, dy: 2, targetDx: 14, targetDy: 9, sourceSkillId: 240 },
      { key: 'hurricaneswoosh', dx: 0, dy: -2, targetDx: -8, targetDy: -6, sourceSkillId: 250 },
    ],
    scheduledWaves: [
      {
        atMs: 240,
        missiles: [
          { key: 'bonespirit', dx: -2, dy: 2, targetDx: -14, targetDy: 8, sourceSkillId: 93 },
          { key: 'poisonnova', dx: 0, dy: 0, targetDx: 10, targetDy: 0, sourceSkillId: 92 },
          { key: 'poisonnova', dx: 0, dy: 0, targetDx: -10, targetDy: 0, sourceSkillId: 92 },
          { key: 'poisonnova', dx: 0, dy: 0, targetDx: 0, targetDy: 10, sourceSkillId: 92 },
          { key: 'poisonnova', dx: 0, dy: 0, targetDx: 0, targetDy: -10, sourceSkillId: 92 },
        ],
      },
    ],
    simDurationMs: 480,
  },

  // ─── Act 1-5 Monsters, Elite Affixes, SuperUniques & All 5 Act Bosses ───────
  {
    id: 'monsters-act1-5',
    file: '14-monsters-act1-5-ambient-1068x600.png',
    title: 'Act 1-5 Monsters: Wraith, Willowisp SC, Oblivion Knight & SkMage COMPOSITS, Venom Lord Inferno, Baal Tentacle',
    viewport: '1068x600',
    actId: 4,
    playerClassId: 1,
    preloadPacks: ['common', 'act1', 'act3', 'act4', 'act5', 'nec', 'sor'],
    monsters: [
      { id: 9601, classId: 38, dx: -10, dy: -4, mode: 1 },
      { id: 9602, classId: 118, dx: -4, dy: -6, mode: 7 },
      { id: 9603, classId: 312, dx: 4, dy: -6, mode: 1, compVariants: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 3] },
      { id: 9604, classId: 364, dx: 10, dy: -4, mode: 1, compVariants: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2] },
      { id: 9605, classId: 562, dx: 7, dy: 5, mode: 1 },
    ],
    scheduledWaves: [
      {
        atMs: 120,
        missiles: [
          { key: 'fetishinferno1', dx: -8, dy: 4, targetDx: 2, targetDy: 8, sourceSkillId: 319 },
          { key: 'fetishinferno1', dx: -6, dy: 5, targetDx: 4, targetDy: 9, sourceSkillId: 319 },
          { key: 'fetishinferno1', dx: -4, dy: 6, targetDx: 6, targetDy: 10, sourceSkillId: 319 },
        ],
      },
      {
        atMs: 240,
        missiles: [
          { key: 'fetishinferno1', dx: -8, dy: 4, targetDx: 2, targetDy: 8, sourceSkillId: 319 },
          { key: 'fetishinferno1', dx: -6, dy: 5, targetDx: 4, targetDy: 9, sourceSkillId: 319 },
        ],
      },
    ],
    simDurationMs: 480,
  },
  {
    id: 'elites-affixes',
    file: '15-elites-affixes-1068x600.png',
    title: 'Elite Affixes: Fire/Cold/Lightning Enchanted + Conviction/Fanaticism/Holy Shock Auras + Cursed',
    viewport: '1068x600',
    actId: 1,
    playerClassId: 4,
    preloadPacks: ['common', 'pal', 'sor'],
    monsters: [
      { id: 9611, classId: 0, dx: -9, dy: -4, mode: 1, states: [28] },
      { id: 9612, classId: 0, dx: -3, dy: -6, mode: 1, overlays: ['fanaticismfront', 'curseamplifydamage'] },
      { id: 9613, classId: 0, dx: 4, dy: -6, mode: 1, overlays: ['holyshockfront'] },
    ],
    scheduledWaves: [
      {
        atMs: 160,
        missiles: [
          { key: 'frostnova', dx: 0, dy: 4, targetDx: 8, targetDy: 4, sourceSkillId: 44 },
          { key: 'frostnova', dx: 0, dy: 4, targetDx: -8, targetDy: 4, sourceSkillId: 44 },
          { key: 'frostnova', dx: 0, dy: 4, targetDx: 0, targetDy: 12, sourceSkillId: 44 },
          { key: 'frostnova', dx: 0, dy: 4, targetDx: 0, targetDy: -4, sourceSkillId: 44 },
          { key: 'chargedbolt', dx: 6, dy: 2, targetDx: 14, targetDy: 6, sourceSkillId: 38 },
          { key: 'chargedbolt', dx: 6, dy: 3, targetDx: 14, targetDy: 10, sourceSkillId: 38 },
          { key: 'chargedbolt', dx: 6, dy: 2, targetDx: 12, targetDy: -2, sourceSkillId: 38 },
        ],
      },
      {
        // Spawned 120ms before capture so `fireexplode` (`vfx_fire_arrow_explode_2`) peaks at sz=2.67, a=0.84.
        atMs: 320,
        missiles: [
          { key: 'fireexplode', dx: -7, dy: 3, targetDx: -7, targetDy: 3, sourceSkillId: 16 },
        ],
      },
    ],
    simDurationMs: 440,
  },
  {
    id: 'superuniques-quest',
    file: '16-superuniques-quest-bosses-1068x600.png',
    title: 'SuperUniques/Quest Bosses: Blood Raven DT, Nihlathak DT, Izual SC, Shenk S2, Ancients SQ/SC',
    viewport: '1068x600',
    actId: 5,
    playerClassId: 1,
    preloadPacks: ['common', 'act1', 'act4', 'act5'],
    monsters: [
      { id: 9621, classId: 267, dx: -10, dy: -3, mode: 0, isCorpse: true, lifePct: 0 },
      { id: 9622, classId: 526, dx: -4, dy: -6, mode: 0, isCorpse: true, lifePct: 0 },
      { id: 9623, classId: 256, dx: 4, dy: -6, mode: 7 },
      { id: 9624, classId: 479, dx: 10, dy: -3, mode: 9 },
      { id: 9625, classId: 540, dx: -6, dy: 5, mode: 14 },
      { id: 9626, classId: 541, dx: 6, dy: 5, mode: 7 },
    ],
    simDurationMs: 480,
  },
  {
    id: 'boss-andariel-duriel',
    file: '17-boss-andariel-duriel-1068x600.png',
    title: 'Act 1 & 2 Bosses: Andariel (Poison + SC + DT Burst + DT Vortex >9s) & Duriel (Holy Freeze + DT Gush)',
    viewport: '1068x600',
    actId: 1,
    playerClassId: 1,
    preloadPacks: ['common', 'act1', 'act2', 'pal'],
    monsters: [
      // Dying Andariel #1 spawned at t=0 so authentic 1s+8s delayed `andariel_deathvortex` peaks at t=10.4s.
      { id: 9702, classId: 156, dx: -9, dy: 4, mode: 0, isCorpse: true, lifePct: 0 },
      { id: 9703, classId: 211, dx: 8, dy: -4, mode: 1, overlays: ['holyfreeze', 'durieldead_fwd'] },
    ],
    scheduledWaves: [
      {
        atMs: 9800,
        monsters: [
          { id: 9704, classId: 211, dx: 6, dy: 5, mode: 0, isCorpse: true, lifePct: 0 },
        ],
      },
      {
        atMs: 9960,
        monsters: [
          // Dying Andariel #2 spawned 440ms before capture so `andariel_death` burst (delay 0.2s, dur 0.3s) peaks simultaneously.
          { id: 9705, classId: 156, dx: -2, dy: 5, mode: 0, isCorpse: true, lifePct: 0 },
        ],
      },
      {
        atMs: 10080,
        monsters: [
          { id: 9701, classId: 156, dx: -8, dy: -4, mode: 7 },
        ],
        missiles: [
          { key: 'andarielspray', dx: -8, dy: -4, targetDx: 4, targetDy: -8, sourceSkillId: 185 },
          { key: 'andarielspray', dx: -8, dy: -4, targetDx: 4, targetDy: -3, sourceSkillId: 185 },
          { key: 'andarielspray', dx: -8, dy: -4, targetDx: 2, targetDy: 2, sourceSkillId: 185 },
          { key: 'andarielspray', dx: -8, dy: -4, targetDx: -2, targetDy: 5, sourceSkillId: 185 },
          { key: 'andarielspray', dx: -8, dy: -4, targetDx: -7, targetDy: 6, sourceSkillId: 185 },
          { key: 'andarielspray', dx: -8, dy: -4, targetDx: -14, targetDy: 2, sourceSkillId: 185 },
        ],
      },
    ],
    simDurationMs: 10400,
  },
  {
    id: 'boss-mephisto',
    file: '18-boss-mephisto-1068x600.png',
    title: 'Act 3 Boss: Mephisto (Ambient Overlay + Frost Nova + Firewall + DT Death)',
    viewport: '1068x600',
    actId: 3,
    playerClassId: 1,
    preloadPacks: ['common', 'act3'],
    monsters: [
      { id: 9711, classId: 242, dx: -6, dy: -4, mode: 1, overlays: ['mephisto'] },
      { id: 9712, classId: 242, dx: 6, dy: 3, mode: 0, isCorpse: true, lifePct: 0 },
    ],
    missiles: [
      { key: 'mephistofirewall', dx: 0, dy: -6, targetDx: 0, targetDy: -6, sourceSkillId: 51 },
    ],
    scheduledWaves: [
      {
        atMs: 240,
        missiles: [
          { key: 'mephfrostnova', dx: -6, dy: -4, targetDx: 4, targetDy: -8, sourceSkillId: 346 },
          { key: 'mephfrostnova', dx: -6, dy: -4, targetDx: -14, targetDy: 2, sourceSkillId: 346 },
          { key: 'mephfrostnova', dx: -6, dy: -4, targetDx: -2, targetDy: 6, sourceSkillId: 346 },
        ],
      },
    ],
    simDurationMs: 520,
  },
  {
    id: 'boss-diablo-combat',
    file: '19-boss-diablo-combat-1068x600.png',
    title: 'Act 4 Boss: Diablo Combat (Red Lightning Hose + SC Hands + Ring of Fire + Firestorm)',
    viewport: '1068x600',
    actId: 4,
    playerClassId: 3,
    preloadPacks: ['common', 'act4'],
    monsters: [
      { id: 9721, classId: 243, dx: -5, dy: -4, mode: 7 },
      { id: 9722, classId: 243, dx: 7, dy: -3, mode: 10 },
    ],
    missiles: [
      { key: 'diabwall', dx: -6, dy: 4, targetDx: 6, targetDy: 4, sourceSkillId: 197 },
      { key: 'diabwall', dx: 0, dy: 4, targetDx: 8, targetDy: 4, sourceSkillId: 197 },
    ],
    scheduledWaves: [
      {
        // Spawned 440ms before capture (>200ms authentic EventDelay on `diablolightning_missile`).
        atMs: 120,
        missiles: [
          { key: 'diablight', dx: -5, dy: -4, targetDx: 9, targetDy: 6, sourceSkillId: 193 },
          { key: 'diablight', dx: -3, dy: -2, targetDx: 11, targetDy: 8, sourceSkillId: 193 },
          { key: 'diablight', dx: -1, dy: 0, targetDx: 13, targetDy: 10, sourceSkillId: 193 },
        ],
      },
      {
        // Spawned 320ms before capture (>200ms EventDelay for inner hose + peak in-frame Ring of Fire).
        atMs: 240,
        missiles: [
          { key: 'diablight', dx: -5, dy: -4, targetDx: 9, targetDy: 6, sourceSkillId: 193 },
          { key: 'diablight', dx: -4, dy: -3, targetDx: 10, targetDy: 7, sourceSkillId: 193 },
          { key: 'diabfire', dx: 7, dy: -3, targetDx: 15, targetDy: -3, sourceSkillId: 195 },
          { key: 'diabfire', dx: 7, dy: -3, targetDx: -1, targetDy: -3, sourceSkillId: 195 },
          { key: 'diabfire', dx: 7, dy: -3, targetDx: 7, targetDy: 5, sourceSkillId: 195 },
          { key: 'diabfire', dx: 7, dy: -3, targetDx: 7, targetDy: -11, sourceSkillId: 195 },
          { key: 'diabfire', dx: 7, dy: -3, targetDx: 13, targetDy: 3, sourceSkillId: 195 },
          { key: 'diabfire', dx: 7, dy: -3, targetDx: 1, targetDy: -9, sourceSkillId: 195 },
          { key: 'diabfire', dx: 7, dy: -3, targetDx: 13, targetDy: -9, sourceSkillId: 195 },
          { key: 'diabfire', dx: 7, dy: -3, targetDx: 1, targetDy: 3, sourceSkillId: 195 },
        ],
      },
    ],
    simDurationMs: 560,
  },
  {
    id: 'boss-diablo-death-staged',
    file: '20-boss-diablo-death-staged-1068x600.png',
    title: 'Act 4 Boss: Diablo Staged Death (DT -> DD transition surviving 2.833s light + 5.100s horn FX)',
    viewport: '1068x600',
    actId: 4,
    playerClassId: 3,
    preloadPacks: ['common', 'act4'],
    monsters: [{ id: 9731, classId: 243, dx: 0, dy: -4, mode: 0, isCorpse: true, lifePct: 0 }],
    transitionAfterMs: 440,
    transitionMonsters: [{ id: 9731, mode: 12, isCorpse: true }],
    postTransitionWaitMs: 2800,
    secondCheckWaitMs: 2480,
  },
  {
    id: 'boss-baal',
    file: '21-boss-baal-combat-and-death-1068x600.png',
    title: 'Act 5 Boss: Baal (Throne Shield + Cold Wedge + Inferno + Clone SC + Staged Liquid Death)',
    viewport: '1068x600',
    actId: 5,
    playerClassId: 1,
    preloadPacks: ['common', 'act5', 'sor'],
    monsters: [
      { id: 9741, classId: 543, dx: -9, dy: -5, mode: 10, overlays: ['baal_on_throne'] },
      { id: 9744, classId: 544, dx: 3, dy: 4, mode: 0, isCorpse: true, lifePct: 0 },
    ],
    scheduledWaves: [
      {
        // Spawned 560ms before capture so `baalcast_effects` (delay 0.433..0.467s) peaks at t_active ≈ 0.11s.
        atMs: 1400,
        monsters: [
          { id: 9742, classId: 544, dx: -1, dy: -5, mode: 7 },
          { id: 9743, classId: 570, dx: 8, dy: -5, mode: 7 },
        ],
      },
      {
        atMs: 1600,
        missiles: [
          { key: 'baal cold trail', dx: -1, dy: -5, targetDx: -12, targetDy: 5, sourceSkillId: 318 },
          { key: 'baal cold trail', dx: -1, dy: -5, targetDx: -9, targetDy: 7, sourceSkillId: 318 },
          { key: 'baal cold trail', dx: -1, dy: -5, targetDx: -6, targetDy: 8, sourceSkillId: 318 },
          { key: 'baal cold trail', dx: -1, dy: -5, targetDx: -3, targetDy: 9, sourceSkillId: 318 },
          { key: 'baal cold trail', dx: -1, dy: -5, targetDx: 0, targetDy: 8, sourceSkillId: 318 },
          { key: 'baal inferno', dx: 8, dy: -5, targetDx: 15, targetDy: 3, sourceSkillId: 317 },
          { key: 'baal inferno', dx: 8, dy: -5, targetDx: 12, targetDy: 5, sourceSkillId: 317 },
          { key: 'baal inferno', dx: 8, dy: -5, targetDx: 9, targetDy: 6, sourceSkillId: 317 },
          { key: 'baal nova', dx: -4, dy: 4, targetDx: -12, targetDy: 8, sourceSkillId: 316 },
          { key: 'baal nova', dx: -4, dy: 4, targetDx: 4, targetDy: 10, sourceSkillId: 316 },
          { key: 'baal nova', dx: -4, dy: 4, targetDx: -10, targetDy: -2, sourceSkillId: 316 },
          { key: 'baal nova', dx: -4, dy: 4, targetDx: 2, targetDy: -2, sourceSkillId: 316 },
        ],
      },
    ],
    simDurationMs: 1960,
  },
  {
    id: 'boss-multires-800x600',
    file: '22-boss-diablo-baal-800x600.png',
    title: 'Multi-Res 800x600 Bosses: Diablo Red Lightning + SC Hands + Baal SC/Cold Wedge + Mephisto Ambient',
    viewport: '800x600',
    actId: 4,
    playerClassId: 1,
    preloadPacks: ['common', 'act3', 'act4', 'act5', 'sor'],
    monsters: [
      { id: 9751, classId: 243, dx: -7, dy: -2, mode: 7 },
      { id: 9752, classId: 242, dx: 5, dy: -7, mode: 1, overlays: ['mephisto'] },
      // Baal spawned at t=0 in SC mode so `baalcast_effects` (delay 0.433..0.467s) peaks at t=560ms.
      { id: 9753, classId: 544, dx: 4, dy: 3, mode: 7 },
    ],
    scheduledWaves: [
      {
        atMs: 120,
        missiles: [
          { key: 'diablight', dx: -7, dy: -2, targetDx: 5, targetDy: 7, sourceSkillId: 193 },
          { key: 'diablight', dx: -5, dy: 0, targetDx: 7, targetDy: 9, sourceSkillId: 193 },
          { key: 'diablight', dx: -3, dy: 2, targetDx: 9, targetDy: 11, sourceSkillId: 193 },
          { key: 'baal cold trail', dx: 4, dy: 3, targetDx: -7, targetDy: 6, sourceSkillId: 318 },
          { key: 'baal cold trail', dx: 4, dy: 3, targetDx: -6, targetDy: 8, sourceSkillId: 318 },
          { key: 'baal cold trail', dx: 4, dy: 3, targetDx: -4, targetDy: 10, sourceSkillId: 318 },
        ],
      },
      {
        atMs: 240,
        missiles: [
          { key: 'diablight', dx: -7, dy: -2, targetDx: 5, targetDy: 7, sourceSkillId: 193 },
          { key: 'diablight', dx: -6, dy: -1, targetDx: 6, targetDy: 8, sourceSkillId: 193 },
          { key: 'baal cold trail', dx: 4, dy: 3, targetDx: -6, targetDy: 7, sourceSkillId: 318 },
          { key: 'baal cold trail', dx: 4, dy: 3, targetDx: -5, targetDy: 9, sourceSkillId: 318 },
        ],
      },
    ],
    simDurationMs: 560,
  },
  {
    id: 'player-death-dt',
    file: '23-player-death-bloodpool-1068x600.png',
    title: 'Player DT Death Timelines: Multi-Class Blood Pools (mode=0, isCorpse=true)',
    viewport: '1068x600',
    actId: 1,
    playerClassId: 1,
    preloadPacks: ['common'],
    extraPlayers: [
      { id: 9801, classId: 6, name: 'FallenAss', dx: -6, dy: -2, mode: 0, isCorpse: true },
      { id: 9802, classId: 1, name: 'FallenSorc', dx: 0, dy: -5, mode: 0, isCorpse: true },
      { id: 9803, classId: 0, name: 'FallenAma', dx: 6, dy: -2, mode: 0, isCorpse: true },
    ],
    simDurationMs: 1480,
  },
]

async function buildContactSheet(
  cdp: CdpSession,
  outDir: string,
  sheetFile: string,
  items: ReadonlyArray<{ readonly file: string; readonly label: string }>,
  cols: number,
): Promise<string> {
  const tileW = 534
  const tileH = 300
  const captionH = 26
  const pad = 10
  const rows = Math.ceil(items.length / cols)
  const canvasW = cols * tileW + (cols + 1) * pad
  const canvasH = rows * (tileH + captionH) + (rows + 1) * pad

  const encoded = items.map((it) => {
    const buf = readFileSync(join(outDir, it.file))
    return {
      label: it.label,
      dataUrl: `data:image/png;base64,${buf.toString('base64')}`,
    }
  })

  const pngBase64 = await cdp.evaluate<string>(`(async () => {
    const items = ${JSON.stringify(encoded)};
    const cols = ${String(cols)};
    const tileW = ${String(tileW)};
    const tileH = ${String(tileH)};
    const captionH = ${String(captionH)};
    const pad = ${String(pad)};
    const canvas = document.createElement('canvas');
    canvas.width = ${String(canvasW)};
    canvas.height = ${String(canvasH)};
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#0d0f14';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    for (let i = 0; i < items.length; i++) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const x = pad + col * (tileW + pad);
      const y = pad + row * (tileH + captionH + pad);
      const img = new Image();
      await new Promise((res, rej) => {
        img.onload = () => res();
        img.onerror = (e) => rej(e);
        img.src = items[i].dataUrl;
      });
      ctx.fillStyle = '#181c26';
      ctx.fillRect(x, y, tileW, tileH + captionH);
      ctx.drawImage(img, x, y, tileW, tileH);
      ctx.fillStyle = '#f2e8cf';
      ctx.font = 'bold 12px monospace';
      ctx.fillText(items[i].label.slice(0, 74), x + 6, y + tileH + 17);
    }
    const url = canvas.toDataURL('image/png');
    return url.slice('data:image/png;base64,'.length);
  })()`)

  const outPath = join(outDir, sheetFile)
  writeFileSync(outPath, Buffer.from(pngBase64, 'base64'))
  return outPath
}

async function run(): Promise<void> {
  const cfg = parseCliConfig(process.argv.slice(2))
  const chromeBin = findChromeBinary()
  mkdirSync(cfg.outDir, { recursive: true })

  const d2capPath = resolve(ROOT_DIR, 'tests/fixtures/netproto/02-d2gs-town-walk-chat.d2cap')
  assert(existsSync(d2capPath), `Missing town replay fixture at ${d2capPath}`)
  const d2capJsonl = readFileSync(d2capPath, 'utf8')

  const tilesIndexPath = join(cfg.publicDir, 'act-packs/tiles/index.json')
  assert(
    existsSync(tilesIndexPath),
    `Missing packed 1.13c tiles at ${tilesIndexPath}. Pass --public-dir <path/to/public> or set D2W_PUBLIC_DIR.`,
  )

  const vfxPackDir = cfg.vfxDir ?? resolve(ROOT_DIR, 'public/d2r-vfx')
  assert(
    existsSync(join(vfxPackDir, 'catalog.json')),
    `Missing D2R VFX catalog at ${join(vfxPackDir, 'catalog.json')}. Run npm run pack:d2r-vfx first or pass --vfx-dir.`,
  )

  process.env.D2_VITE_PUBLIC_DIR = cfg.publicDir

  const userDataDir = mkdtempSync(join(tmpdir(), 'd2r-verify-chrome-'))
  let viteServer: ViteDevServer | null = null
  let chromeProc: ReturnType<typeof spawn> | null = null
  let cdp: CdpSession | null = null

  const scenarioRecords: ScenarioAuditRecord[] = []

  try {
    viteServer = await createServer({
      root: ROOT_DIR,
      publicDir: cfg.publicDir,
      plugins: [
        {
          name: 'd2r-vfx-pack-serve',
          enforce: 'pre',
          configureServer(server) {
            server.middlewares.use(createD2rVfxStaticMiddleware(vfxPackDir))
          },
        },
      ],
      server: {
        host: '127.0.0.1',
        port: cfg.port,
        strictPort: cfg.port !== 0,
        watch: null,
      },
      logLevel: 'error',
    })
    await viteServer.listen()
    const addr = viteServer.httpServer?.address()
    const boundPort = typeof addr === 'object' && addr ? addr.port : 0
    assert(boundPort > 0, 'Failed to bind Vite dev server port')

    const targetUrl = `http://127.0.0.1:${String(boundPort)}/play.html`
    console.log(`[verify-d2r-browser] Vite listening at ${targetUrl} (publicDir=${cfg.publicDir})`)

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
        '--no-first-run',
        '--no-default-browser-check',
        '--force-device-scale-factor=1',
        '--window-size=1280,900',
        `--user-data-dir=${userDataDir}`,
        '--remote-debugging-port=0',
        'about:blank',
      ],
      { stdio: ['ignore', 'ignore', 'pipe'], env: chromeEnv },
    )

    let chromeStderr = ''
    chromeProc.stderr?.on('data', (chunk: Buffer) => {
      chromeStderr += chunk.toString('utf8')
    })

    let cdpPort: string | null = null
    for (let i = 0; i < 100 && cdpPort === null; i += 1) {
      await sleep(150)
      try {
        const firstLine = readFileSync(join(userDataDir, 'DevToolsActivePort'), 'utf8')
          .trim()
          .split('\n')[0]
        if (firstLine) cdpPort = firstLine
      } catch {
        // waiting for Chrome DevToolsActivePort
      }
    }
    assert(cdpPort !== null, `Chrome failed to start DevTools: ${chromeStderr.slice(-500)}`)

    let pageWsUrl: string | null = null
    for (let i = 0; i < 120 && pageWsUrl === null; i += 1) {
      await sleep(150)
      try {
        const list = (await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json()) as ReadonlyArray<{
          readonly type: string
          readonly webSocketDebuggerUrl: string
        }>
        pageWsUrl = list.find((p) => p.type === 'page')?.webSocketDebuggerUrl ?? null
      } catch {
        // waiting for page target
      }
    }
    assert(pageWsUrl !== null, 'Failed to find Chrome page WebSocket URL')

    cdp = await CdpSession.connect(pageWsUrl)
    await cdp.setViewport(800, 600)
    await cdp.send('Page.navigate', { url: targetUrl })

    let ready = false
    const bootTimeoutMs = Number(process.env.D2W_BOOT_TIMEOUT_MS ?? 300_000)
    const bootStart = Date.now()
    for (let i = 0; Date.now() - bootStart < bootTimeoutMs && !ready; i += 1) {
      await sleep(500)
      try {
        ready = await cdp.evaluate<boolean>(`Boolean(window.__d2PlayApp && window.__d2PlayApp.ready)`)
      } catch {
        // page still loading
      }
    }
    assert(
      ready,
      `play.html failed to bootstrap: ${JSON.stringify({
        exceptions: cdp.pageExceptions.slice(0, 3),
        console: cdp.consoleErrors.slice(0, 10),
      })}`,
    )

    const replayed = await cdp.evaluate<number>(`(async () => {
      const app = window.__d2Play;
      await app.assetsReadyPromise;
      const n = app.replayD2Cap(${JSON.stringify(d2capJsonl)});
      app.renderFrame(performance.now());
      return n;
    })()`)
    assert(replayed > 0, `Expected town replay packets > 0, got ${String(replayed)}`)

    const tickFrames = async (frames: number, stepMs = 40): Promise<void> => {
      await cdp!.evaluate(`(async () => {
        const app = window.__d2Play;
        for (let i = 0; i < ${String(frames)}; i++) {
          await new Promise(r => setTimeout(r, ${String(stepMs)}));
          app.session.tick(${String(stepMs)}, performance.now());
          app.renderFrame(performance.now());
        }
        return true;
      })()`)
    }

    const waitForLiveFrames = async (count: number): Promise<void> => {
      await tickFrames(count)
    }

    // ─── 1. Default plugin OFF -> 0 `/d2r-vfx/` asset requests & vanilla 800x600 baseline ─
    const initialVfxRequests = await cdp.evaluate<string[]>(`(
      performance.getEntriesByType('resource')
        .map(e => e.name)
        .filter(u => {
          try { return new URL(u).pathname.startsWith('/d2r-vfx/'); } catch { return false; }
        })
    )`)
    assert(
      initialVfxRequests.length === 0,
      `Expected 0 /d2r-vfx/ asset requests while plugin is OFF by default, got ${JSON.stringify(initialVfxRequests)}`,
    )
    await tickFrames(3)
    const vanillaBytes = await cdp.captureScreenshot(join(cfg.outDir, '01-vanilla-town-800x600.png'))
    console.log(`[verify-d2r-browser] 01-vanilla-town-800x600.png (${String(vanillaBytes)}B)`)

    // ─── 2. Toggle `d2r-hd-assets` ON live in ModMenu & verify classic 2D town ────
    await cdp.setViewport(1068, 600)
    await cdp.evaluate(`(async () => {
      const app = window.__d2Play;
      app.settings.set({ viewport: '1068x600' });
      app.pluginMenu.open();
      app.pluginMenu.selectPlugin('d2r-hd-assets');
      await app.plugins.setEnabled('d2r-hd-assets', true);
      app.pluginMenu.render();
      return true;
    })()`)
    await sleep(300)
    const modMenuToggleChecked = await cdp.evaluate<boolean>(`(() => {
      const el = document.querySelector('[data-plugin-toggle="d2r-hd-assets"]');
      return Boolean(el && el.checked === true);
    })()`)
    assert(
      modMenuToggleChecked,
      'Expected rendered ModMenu DOM toggle [data-plugin-toggle="d2r-hd-assets"] to be checked',
    )
    const menuBytes = await cdp.captureScreenshot(join(cfg.outDir, '02-mod-menu-d2r-vfx-1068x600.png'))
    console.log(`[verify-d2r-browser] 02-mod-menu-d2r-vfx-1068x600.png (${String(menuBytes)}B)`)
    await cdp.evaluate(`window.__d2Play.pluginMenu.close()`)

    let vfxStatus: {
      readonly state: string
      readonly availablePacks: number
      readonly loadedPacks: number
      readonly failedAssets: number
    } = { state: 'idle', availablePacks: 0, loadedPacks: 0, failedAssets: 0 }

    for (let i = 0; i < 80; i += 1) {
      await tickFrames(2)
      vfxStatus = await cdp.evaluate(`(async () => {
        const mod = await import('/src/client/render/d2r-vfx/d2r-vfx-service.ts');
        const svc = mod.getGlobalD2rVfxService();
        window.__d2Play.renderFrame(performance.now());
        return svc.getCatalogStatus();
      })()`)
      if (vfxStatus.state === 'ready' && vfxStatus.availablePacks >= 13) {
        break
      }
      await sleep(100)
    }

    assert(
      vfxStatus.state === 'ready' && vfxStatus.availablePacks === 13 && vfxStatus.failedAssets === 0,
      `Expected D2R VFX catalog ready with 13 packs and 0 failures; got ${JSON.stringify(vfxStatus)}`,
    )

    // Verify 0 legacy `/d2r/`, `/d2r-env/`, or `act1_town` requests and 0 ambient camp particles
    const townCheck = await cdp.evaluate<{
      readonly forbiddenReqs: string[]
      readonly activeInstances: number
      readonly activeParticles: number
      readonly glErr: number
    }>(`(async () => {
      const app = window.__d2Play;
      const mod = await import('/src/client/render/d2r-vfx/d2r-vfx-service.ts');
      const wrMod = await import('/src/client/scene/world-renderer.ts');
      const paperdollCache = wrMod.getPlayerPaperdollGpuCache(app.renderer);
      const svc = mod.getGlobalD2rVfxService();
      app.renderFrame(performance.now());
      const vfxRen = svc.getVfxRenderer(app.renderer);
      const res = performance.getEntriesByType('resource').map(e => e.name);
      const forbiddenReqs = res.filter(u => {
        try {
          const p = new URL(u).pathname;
          return p.startsWith('/d2r/') || p.startsWith('/d2r-env/') || p.includes('act1_town');
        } catch {
          return false;
        }
      });
      return {
        forbiddenReqs,
        activeInstances: vfxRen ? vfxRen.lastFrameStats.activeInstances : 0,
        activeParticles: vfxRen ? vfxRen.lastFrameStats.activeParticles : 0,
        glErr: app.renderer.gl.getError(),
      };
    })()`)
    assert(
      townCheck.forbiddenReqs.length === 0,
      `Forbidden removed D2R asset requests detected: ${JSON.stringify(townCheck.forbiddenReqs)}`,
    )
    assert(
      townCheck.activeInstances === 0 && townCheck.activeParticles === 0,
      `Expected 0 ambient camp VFX in Rogue Encampment, got ${JSON.stringify(townCheck)}`,
    )
    assert(townCheck.glErr === 0, `WebGL error after enabling D2R VFX: ${String(townCheck.glErr)}`)

    for (const [vpKey, w, h, fname] of [
      ['800x600', 800, 600, '03-town-classic2d-800x600.png'],
      ['1068x600', 1068, 600, '04-town-classic2d-1068x600.png'],
    ] as const) {
      await cdp.setViewport(w, h)
      await cdp.evaluate(`(() => {
        const app = window.__d2Play;
        app.settings.set({ viewport: '${vpKey}' });
        app.renderFrame(performance.now());
      })()`)
      await tickFrames(3)
      const bytes = await cdp.captureScreenshot(join(cfg.outDir, fname))
      console.log(`[verify-d2r-browser] ${fname} (${String(bytes)}B)`)
    }

    // ─── 3. Verify In-Town Combat Skill Restriction in Browser ────────────────────
    const townCombatCheck = await cdp.evaluate<{
      readonly areaId: number
      readonly fireballBlocked: boolean
      readonly frozenOrbBlocked: boolean
      readonly missilesBefore: number
      readonly missilesAfter: number
    }>(`(async () => {
      const app = window.__d2Play;
      const world = app.session.world;
      const areaId = world.areaId;
      const missilesBefore = world.getUnitsByType('missile').length;
      const meta = await import('/src/common/skills/skills-meta.ts');
      const fireballBlocked = !meta.isSkillAllowedInTown(47);
      const frozenOrbBlocked = !meta.isSkillAllowedInTown(64);
      // Attempt right-click cast of Fire Ball (47) in Rogue Encampment via CommandMapper
      const prevRight = world.self.rightSkill;
      world.self.rightSkill = 47;
      world.self.skills.set(47, 20);
      app.commandMapper.handlePointerDown(420, 300, 2, performance.now());
      app.commandMapper.handlePointerUp(2);
      world.self.rightSkill = prevRight;
      app.session.tick(40, performance.now());
      app.renderFrame(performance.now());
      const missilesAfter = world.getUnitsByType('missile').length;
      return { areaId, fireballBlocked, frozenOrbBlocked, missilesBefore, missilesAfter };
    })()`)
    assert(
      townCombatCheck.areaId === 1 &&
        townCombatCheck.fireballBlocked &&
        townCombatCheck.frozenOrbBlocked &&
        townCombatCheck.missilesAfter === townCombatCheck.missilesBefore,
      `Expected combat skill casting blocked in Rogue Encampment; got ${JSON.stringify(townCombatCheck)}`,
    )
    console.log(`[verify-d2r-browser] Town combat restriction verified: ${JSON.stringify(townCombatCheck)}`)

    // ─── 4. Move to Blood Moor (Area 2 — Outdoor Wilderness) & Run Full Visual Matrix ─
    const bloodMoorInfo = await cdp.evaluate<{
      readonly areaId: number
      readonly anchorX: number
      readonly anchorY: number
    }>(`(async () => {
      const app = window.__d2Play;
      const mod = await import('/src/client/render/d2r-vfx/d2r-vfx-service.ts');
      const wrMod = await import('/src/client/scene/world-renderer.ts');
      const paperdollCache = wrMod.getPlayerPaperdollGpuCache(app.renderer);
      const svc = mod.getGlobalD2rVfxService();
      const world = app.session.world;
      const lv = await app.session.mapService.getLevelViewAsync(2, 'all');

      // Find the widest flat, unobstructed grass meadow inside Blood Moor (Area 2):
      // walkable and missile-clear across an 18x18 subtile patch AND maximum clearance
      // from every wall/tree/cliff tile (lv.walls), preset unit (lv.presetUnits), and spawn.
      let anchorX = lv.originX + lv.spawnX * 5;
      let anchorY = lv.originY + lv.spawnY * 5;
      const w = lv.subWidth || lv.gridWidth;
      const h = lv.subHeight || lv.gridHeight;
      const col = lv.collision;
      const obstaclePts = [];
      if (Array.isArray(lv.walls)) {
        for (let i = 0; i < lv.walls.length; i++) {
          const wt = lv.walls[i];
          if (wt && typeof wt.cellX === 'number' && typeof wt.cellY === 'number') {
            obstaclePts.push(wt.cellX * 5 + 2.5, wt.cellY * 5 + 2.5);
          }
        }
      }
      if (Array.isArray(lv.presetUnits)) {
        for (let i = 0; i < lv.presetUnits.length; i++) {
          const pu = lv.presetUnits[i];
          if (pu && typeof pu.x === 'number' && typeof pu.y === 'number') {
            obstaclePts.push(pu.x, pu.y);
          }
        }
      }
      obstaclePts.push(lv.spawnX * 5, lv.spawnY * 5);
      let bestScore = -1;
      const pad = 28;
      for (let sy = pad; sy < h - pad; sy += 5) {
        for (let sx = pad; sx < w - pad; sx += 5) {
          let blocked = false;
          for (let dy = -9; dy <= 9 && !blocked; dy += 2) {
            for (let dx = -9; dx <= 9; dx += 2) {
              if ((col[(sy + dy) * w + (sx + dx)] & 0x05) !== 0) {
                blocked = true;
                break;
              }
            }
          }
          if (blocked) continue;
          let minObsDistSq = 1e9;
          for (let wi = 0; wi < obstaclePts.length; wi += 2) {
            const ddx = sx - obstaclePts[wi];
            const ddy = sy - obstaclePts[wi + 1];
            const d2 = ddx * ddx + ddy * ddy;
            if (d2 < minObsDistSq) minObsDistSq = d2;
          }
          if (minObsDistSq > bestScore) {
            bestScore = minObsDistSq;
            anchorX = lv.originX + sx;
            anchorY = lv.originY + sy;
          }
        }
      }

      if (app.plugins.isEnabled('path-guide')) {
        await app.plugins.setEnabled('path-guide', false);
      }

      // Reveal Blood Moor (Area 2) rooms around the open clearing and relocate local player + predictor + camera.
      const baseTileX = Math.floor(anchorX / 5);
      const baseTileY = Math.floor(anchorY / 5);
      for (let ty = baseTileY - 12; ty <= baseTileY + 12; ty += 6) {
        for (let tx = baseTileX - 12; tx <= baseTileX + 12; tx += 6) {
          world.applyEvent({
            type: 'RoomReveal',
            areaId: 2,
            tileX: tx,
            tileY: ty,
            roomSeed: 1,
            tileW: 8,
            tileH: 8,
          });
        }
      }
      world.areaId = 2;
      world.applyEvent({
        type: 'UnitReassign',
        unitType: 0,
        id: world.selfId,
        at: { x: anchorX, y: anchorY },
        areaId: 2,
        snap: false,
      });
      const baseSelf = world.getUnit(0, world.selfId);
      if (baseSelf) {
        baseSelf.x = anchorX;
        baseSelf.y = anchorY;
        baseSelf.mode = 1;
      }
      world.self.x = anchorX;
      world.self.y = anchorY;
      if (app.session.predictor && typeof app.session.predictor.setPosition === 'function') {
        app.session.predictor.setPosition(anchorX, anchorY);
      }
      if (app.session.camera && typeof app.session.camera.snapTo === 'function') {
        app.session.camera.snapTo(anchorX, anchorY);
      }
      app.minimap.visible = false;
      app.renderFrame(performance.now());
      await new Promise(r => setTimeout(r, 200));

      // Pause play.html's background requestAnimationFrame loop so SwiftShader wall-clock latency
      // never double-ticks ClientWorld or drifts PopcornFX simulation time during scenarios.
      const origRaf = window.requestAnimationFrame.bind(window);
      const parkedRafs = [];
      let rafPaused = false;
      let nextParkedId = 100000;
      const pauseRaf = async () => {
        if (rafPaused) return;
        rafPaused = true;
        window.requestAnimationFrame = (cb) => {
          parkedRafs.push(cb);
          return ++nextParkedId;
        };
        await new Promise(r => setTimeout(r, 80));
      };
      const resumeRaf = () => {
        if (!rafPaused) return;
        rafPaused = false;
        window.requestAnimationFrame = origRaf;
        const queued = parkedRafs.splice(0, parkedRafs.length);
        for (const cb of queued) origRaf(cb);
      };
      await pauseRaf();

      const simStart = Math.max(performance.now(), (app.session.logicClock && app.session.logicClock.lastNowMs) || 0) + 1000;
      if (app.session.logicClock && typeof app.session.logicClock.reset === 'function') {
        app.session.logicClock.reset(simStart);
      }

      window.__d2rAudit = {
        svc,
        anchorX,
        anchorY,
        simNowMs: simStart,
        scenarioElapsedMs: 0,
        spawnedMonsterIds: [],
        spawnedPlayerIds: [],
        activeMove: null,
        pauseRaf,
        resumeRaf,
        async waitForGpuReady(timeoutMs = 15000) {
          const deadline = Date.now() + timeoutMs;
          while (Date.now() < deadline) {
            const vfxRen = this.svc.getVfxRenderer(app.renderer);
            const packsPending = this.svc.inflightPacks ? this.svc.inflightPacks.size : 0;
            const fq = this.svc.fetchQueue;
            const queuePending = fq
              ? (fq.inflightByUrl ? fq.inflightByUrl.size : 0) +
                (fq.pendingHigh ? fq.pendingHigh.length : 0) +
                (fq.pendingLow ? fq.pendingLow.length : 0)
              : 0;
            const texPending = vfxRen && vfxRen.inflightTex ? vfxRen.inflightTex.size : 0;
            const meshPending = vfxRen && vfxRen.inflightMeshes ? vfxRen.inflightMeshes.size : 0;
            const paperdollPending = paperdollCache && paperdollCache.inflightByKey ? paperdollCache.inflightByKey.size : 0;
            let unreadyTex = 0;
            if (vfxRen && vfxRen.textures) {
              for (const entry of vfxRen.textures.values()) {
                if (entry && entry.ready === false) unreadyTex += 1;
              }
            }
            if (
              packsPending === 0 &&
              queuePending === 0 &&
              texPending === 0 &&
              meshPending === 0 &&
              paperdollPending === 0 &&
              unreadyTex === 0
            ) {
              if (app.entityArtCache && typeof app.entityArtCache.waitForInflight === 'function') {
                await app.entityArtCache.waitForInflight();
              }
              return { ready: true, texPending, meshPending, paperdollPending, unreadyTex, queuePending };
            }
            await new Promise(r => setTimeout(r, 25));
          }
          const vfxRen = this.svc.getVfxRenderer(app.renderer);
          return {
            ready: false,
            texPending: vfxRen && vfxRen.inflightTex ? vfxRen.inflightTex.size : 0,
            meshPending: vfxRen && vfxRen.inflightMeshes ? vfxRen.inflightMeshes.size : 0,
          };
        },
        syncClock() {
          if (app.session.logicClock && typeof app.session.logicClock.reset === 'function') {
            app.session.logicClock.reset(this.simNowMs);
          }
        },
        renderStaticRefresh() {
          // Redraw at dt=0 (same simNowMs) so newly uploaded GPU textures/meshes show without advancing sim time.
          app.renderFrame(this.simNowMs);
        },
        stepSim(totalMs) {
          const stepMs = 40;
          const steps = Math.max(1, Math.round(totalMs / stepMs));
          const wr = app.session.world;
          for (let i = 0; i < steps; i++) {
            this.simNowMs += stepMs;
            this.scenarioElapsedMs += stepMs;
            if (this.activeMove) {
              this.activeMove.x += this.activeMove.dx;
              this.activeMove.y += this.activeMove.dy;
              const self = wr.getUnit(0, wr.selfId);
              if (self) {
                self.x = this.activeMove.x;
                self.y = this.activeMove.y;
                if (this.activeMove.dir64 !== undefined) {
                  self.direction = this.activeMove.dir64;
                }
                if (self.castState) {
                  self.castState.elapsedMs = this.scenarioElapsedMs;
                  self.castState.untilMs = this.simNowMs + 2000;
                }
              }
              wr.self.x = this.activeMove.x;
              wr.self.y = this.activeMove.y;
              if (app.session.predictor && typeof app.session.predictor.setPosition === 'function') {
                app.session.predictor.setPosition(this.activeMove.x, this.activeMove.y);
              }
              if (app.session.camera && typeof app.session.camera.snapTo === 'function') {
                app.session.camera.snapTo(this.anchorX, this.anchorY);
              }
            }
            app.renderFrame(this.simNowMs);
          }
        },
        spawnMonsters(list) {
          const wr = app.session.world;
          for (const mon of list) {
            wr.applyEvent({
              type: 'UnitAssign',
              unit: {
                id: mon.id,
                unitType: 1,
                classId: mon.classId,
                x: this.anchorX + mon.dx,
                y: this.anchorY + mon.dy,
                mode: mon.mode !== undefined ? mon.mode : 1,
                lifePct: mon.lifePct !== undefined ? mon.lifePct : (mon.isCorpse ? 0 : 128),
                ...(mon.compVariants ? { compVariants: mon.compVariants } : {}),
              },
            });
            this.spawnedMonsterIds.push(mon.id);
            const u = wr.getUnit(1, mon.id);
            if (u) {
              u.mode = mon.mode !== undefined ? mon.mode : 1;
              // Prevent ClientWorld.tick from prematurely reverting SC/S2/SQ showcase poses back to NU at 640ms.
              u.modeUntilMs = undefined;
              if (mon.isCorpse) {
                u.dead = true;
                u.isCorpse = true;
                u.lifePct = 0;
              }
              if (mon.compVariants) {
                u.compVariants = mon.compVariants;
              }
              if (mon.states) {
                for (const sid of mon.states) u.states.add(sid);
              }
              if (mon.overlays) {
                for (const tok of mon.overlays) wr.attachUnitOverlay(u, tok, true);
              }
            }
          }
        },
        spawnMissiles(list) {
          const wr = app.session.world;
          for (const ms of list) {
            wr.spawnMissileByKey(
              ms.key,
              this.anchorX + ms.dx,
              this.anchorY + ms.dy,
              this.anchorX + ms.targetDx,
              this.anchorY + ms.targetDy,
              {
                ownerType: 'player',
                ownerId: wr.selfId,
                ...(ms.sourceSkillId !== undefined ? { sourceSkillId: ms.sourceSkillId } : {}),
              },
            );
          }
        },
        async resetStage() {
          const wr = app.session.world;
          this.activeMove = null;
          this.scenarioElapsedMs = 0;
          for (const mid of this.spawnedMonsterIds) {
            wr.applyEvent({ type: 'UnitRemove', unitType: 1, unitId: mid });
          }
          this.spawnedMonsterIds = [];
          for (const pid of this.spawnedPlayerIds) {
            wr.applyEvent({ type: 'UnitRemove', unitType: 0, unitId: pid });
          }
          this.spawnedPlayerIds = [];
          for (const m of wr.getUnitsByType('missile')) {
            wr.applyEvent({ type: 'UnitRemove', unitType: 3, unitId: m.id });
          }
          const self = wr.getUnit(0, wr.selfId);
          if (self) {
            self.x = this.anchorX;
            self.y = this.anchorY;
            self.direction = 0;
            self.mode = 1;
            self.modeUntilMs = undefined;
            self.castState = undefined;
            self.lastSkillId = undefined;
            self.dead = false;
            self.isCorpse = false;
            self.lifePct = 128;
            self.states.clear();
            if (Array.isArray(self.overlays)) self.overlays.length = 0;
          }
          wr.self.x = this.anchorX;
          wr.self.y = this.anchorY;
          wr.self.castState = undefined;
          if (wr.self.states && typeof wr.self.states.clear === 'function') {
            wr.self.states.clear();
          }
          if (app.session.predictor && typeof app.session.predictor.setPosition === 'function') {
            app.session.predictor.setPosition(this.anchorX, this.anchorY);
          }
          if (app.session.camera && typeof app.session.camera.snapTo === 'function') {
            app.session.camera.snapTo(this.anchorX, this.anchorY);
          }
          const vfxRen = this.svc.getVfxRenderer(app.renderer);
          if (vfxRen) vfxRen.resetSimulation();
          this.simNowMs += 200;
          this.syncClock();
          app.renderFrame(this.simNowMs);
        },
        async preloadScenario(spec) {
          const classById = ['ama', 'sor', 'nec', 'pal', 'bar', 'dru', 'ass'];
          const classes = [];
          const selfClass = classById[spec.playerClassId];
          if (selfClass) classes.push(selfClass);
          for (const p of spec.preloadPacks) {
            if (classById.includes(p) && !classes.includes(p)) classes.push(p);
          }
          await this.svc.preloadForSession(spec.actId, classes);
          for (const p of spec.preloadPacks) {
            if (p.startsWith('act')) {
              await this.svc.preloadForSession(Number(p.slice(3)), classes);
            } else if (classById.includes(p)) {
              await this.svc.preloadForSession(spec.actId, [p]);
            }
          }
          const vfxRen = this.svc.getVfxRenderer(app.renderer);
          if (vfxRen) {
            for (const p of spec.preloadPacks) {
              const man = this.svc.getPackManifest(p);
              if (man) {
                vfxRen.prewarmAssets(Object.keys(man.textures), Object.keys(man.meshes));
              }
            }
          }
          const allMonsters = [];
          if (spec.monsters) {
            for (const m of spec.monsters) allMonsters.push(m);
          }
          if (spec.scheduledWaves) {
            for (const wv of spec.scheduledWaves) {
              if (wv.monsters) {
                for (const m of wv.monsters) allMonsters.push(m);
              }
            }
          }
          for (const mon of allMonsters) {
            app.entityArtCache.getMonsterArt(mon.classId);
          }
          // Refresh cached local player 2D appearance so class switches render the true 2D hero sprite.
          const wr = app.session.world;
          const self = wr.getUnit(0, wr.selfId);
          if (self) self.classId = spec.playerClassId;
          wr.self.charClass = spec.playerClassId;
          app.session.selfAppearanceCache = null;
          this.renderStaticRefresh();
          await this.waitForGpuReady(15000);
          // Re-render once after class/monster 2D paperdoll art finishes decoding.
          this.renderStaticRefresh();
          await this.waitForGpuReady(15000);
        },
        async stageScenario(spec) {
          const wr = app.session.world;
          const vfxRen = this.svc.getVfxRenderer(app.renderer);
          if (vfxRen) vfxRen.resetSimulation();
          this.scenarioElapsedMs = 0;
          this.simNowMs += 200;
          this.syncClock();

          const self = wr.getUnit(0, wr.selfId);
          const startX = spec.playerMovePerTick ? this.anchorX + spec.playerMovePerTick.startDx : this.anchorX;
          const startY = spec.playerMovePerTick ? this.anchorY + spec.playerMovePerTick.startDy : this.anchorY;
          if (self) {
            self.classId = spec.playerClassId;
            wr.self.charClass = spec.playerClassId;
            app.session.selfAppearanceCache = null;
            self.x = startX;
            self.y = startY;
            self.direction =
              spec.playerMovePerTick && spec.playerMovePerTick.dir64 !== undefined
                ? spec.playerMovePerTick.dir64
                : 0;
            self.mode = spec.playerMode !== undefined ? spec.playerMode : 1;
            self.modeUntilMs = undefined;
            self.dead = spec.playerIsCorpse === true;
            self.isCorpse = spec.playerIsCorpse === true;
            self.lifePct = spec.playerIsCorpse === true ? 0 : 128;
            self.states.clear();
            if (spec.playerStates) {
              for (const sid of spec.playerStates) {
                self.states.add(sid);
              }
            }
            if (spec.playerCastState) {
              const cs = {
                skillId: spec.playerCastState.skillId,
                mode: spec.playerCastState.mode,
                targetX: this.anchorX + spec.playerCastState.targetDx,
                targetY: this.anchorY + spec.playerCastState.targetDy,
                startedAtMs: this.simNowMs,
                untilMs: this.simNowMs + 3000,
                elapsedMs: 0,
              };
              self.castState = cs;
              self.lastSkillId = cs.skillId;
              wr.self.castState = cs;
            }
          }
          wr.self.x = startX;
          wr.self.y = startY;
          if (app.session.predictor && typeof app.session.predictor.setPosition === 'function') {
            app.session.predictor.setPosition(startX, startY);
          }
          if (app.session.camera && typeof app.session.camera.snapTo === 'function') {
            app.session.camera.snapTo(this.anchorX, this.anchorY);
          }
          if (spec.playerMovePerTick) {
            this.activeMove = {
              x: startX,
              y: startY,
              dx: spec.playerMovePerTick.dx,
              dy: spec.playerMovePerTick.dy,
              dir64: spec.playerMovePerTick.dir64,
            };
          } else {
            this.activeMove = null;
          }
          if (spec.extraPlayers) {
            for (const ep of spec.extraPlayers) {
              wr.applyEvent({
                type: 'UnitAssign',
                unit: {
                  id: ep.id,
                  unitType: 0,
                  classId: ep.classId,
                  name: ep.name,
                  x: this.anchorX + ep.dx,
                  y: this.anchorY + ep.dy,
                  mode: ep.mode,
                  lifePct: ep.isCorpse ? 0 : 128,
                },
              });
              this.spawnedPlayerIds.push(ep.id);
              const pu = wr.getUnit(0, ep.id);
              if (pu) {
                pu.mode = ep.mode;
                pu.modeUntilMs = undefined;
                if (ep.isCorpse) {
                  pu.dead = true;
                  pu.isCorpse = true;
                  pu.lifePct = 0;
                }
                if (ep.states) {
                  for (const sid of ep.states) pu.states.add(sid);
                }
              }
            }
          }
          if (spec.monsters) {
            this.spawnMonsters(spec.monsters);
          }
          if (spec.overlays) {
            for (const ov of spec.overlays) {
              const targetUnit =
                ov.target === undefined || ov.target === 'self'
                  ? wr.getUnit(0, wr.selfId)
                  : wr.getUnit(1, ov.target);
              if (targetUnit) {
                wr.attachUnitOverlay(targetUnit, ov.token, ov.loop !== false);
              }
            }
          }
          if (spec.missiles) {
            this.spawnMissiles(spec.missiles);
          }
          // Render initial t=0 frame cleanly and wait for any on-demand asset uploads triggered at t=0.
          app.renderFrame(this.simNowMs);
          await this.waitForGpuReady(15000);
          this.renderStaticRefresh();
        },
        async runScheduledScenario(spec) {
          const waves = spec.scheduledWaves
            ? [...spec.scheduledWaves].sort((a, b) => a.atMs - b.atMs)
            : [];
          const totalMs = spec.simDurationMs ?? 400;
          let cursorMs = 0;
          for (const wv of waves) {
            const delta = Math.max(0, wv.atMs - cursorMs);
            if (delta > 0) {
              this.stepSim(delta);
              cursorMs += delta;
            }
            if (wv.monsters && wv.monsters.length > 0) {
              this.spawnMonsters(wv.monsters);
            }
            if (wv.missiles && wv.missiles.length > 0) {
              this.spawnMissiles(wv.missiles);
            }
            this.renderStaticRefresh();
            await this.waitForGpuReady(15000);
          }
          const remaining = Math.max(0, totalMs - cursorMs);
          if (remaining > 0) {
            this.stepSim(remaining);
          }
          await this.waitForGpuReady(15000);
          this.renderStaticRefresh();
          return this.scenarioElapsedMs;
        },
        readStats() {
          const vfxRen = this.svc.getVfxRenderer(app.renderer);
          const st = vfxRen ? vfxRen.lastFrameStats : null;
          return {
            activeInstances: st ? st.activeInstances : 0,
            activeParticles: st ? st.activeParticles : 0,
            activeLights: st ? st.activeLights : 0,
            groundDraws: st ? st.groundDraws : 0,
            airDraws: st ? st.airDraws : 0,
            bloomActive: st ? st.bloomActive : false,
            gpuTextureCount: vfxRen ? vfxRen.gpuTextureCount : 0,
            gpuMeshCount: vfxRen ? vfxRen.gpuMeshCount : 0,
            pendingTexCount: vfxRen && vfxRen.inflightTex ? vfxRen.inflightTex.size : 0,
            pendingMeshCount: vfxRen && vfxRen.inflightMeshes ? vfxRen.inflightMeshes.size : 0,
            simElapsedMs: this.scenarioElapsedMs,
            glErr: app.renderer.gl.getError(),
            failedAssets: this.svc.getCatalogStatus().failedAssets,
          };
        },
      };
      return { areaId: world.areaId, anchorX, anchorY };
    })()`)
    console.log(`[verify-d2r-browser] Staged in Blood Moor (Area ${String(bloodMoorInfo.areaId)}) at (${String(bloodMoorInfo.anchorX)}, ${String(bloodMoorInfo.anchorY)})`)

    let currentVp: '800x600' | '1068x600' | '1280x720' = '1068x600'
    for (const spec of VFX_SHOWCASE_SCENARIOS) {
      if (spec.viewport !== currentVp) {
        const [w, h] = viewportDims(spec.viewport)
        await cdp.setViewport(w, h)
        await cdp.evaluate(`window.__d2Play.settings.set({ viewport: '${spec.viewport}' })`)
        currentVp = spec.viewport
      }

      await cdp.evaluate(`window.__d2rAudit.resetStage()`)
      await cdp.evaluate(`window.__d2rAudit.preloadScenario(${JSON.stringify(spec)})`)
      await cdp.evaluate(`window.__d2rAudit.stageScenario(${JSON.stringify(spec)})`)

      const extra: Record<string, unknown> = {}
      if (spec.transitionAfterMs !== undefined && spec.transitionMonsters !== undefined) {
        await cdp.evaluate(`window.__d2rAudit.stepSim(${String(spec.transitionAfterMs)})`)
        await cdp.evaluate(`(() => {
          const w = window.__d2Play.session.world;
          for (const tm of ${JSON.stringify(spec.transitionMonsters)}) {
            const u = w.getUnit(1, tm.id);
            if (u) {
              u.mode = tm.mode;
              u.modeUntilMs = undefined;
              if (tm.isCorpse !== undefined) {
                u.dead = tm.isCorpse;
                u.isCorpse = tm.isCorpse;
              }
            }
          }
          window.__d2rAudit.renderStaticRefresh();
        })()`)
        await cdp.evaluate(`window.__d2rAudit.stepSim(${String(spec.postTransitionWaitMs ?? 2800)})`)
        await cdp.evaluate(`window.__d2rAudit.waitForGpuReady(15000)`)
        await cdp.evaluate(`window.__d2rAudit.renderStaticRefresh()`)
        // Verify Stage-1 detached binding (`2.833s` `vfx_diablo_death_fx` light) survived `DT -> DD`.
        const stage1Stats = await cdp.evaluate<{
          readonly activeInstances: number
          readonly activeLights: number
          readonly simElapsedMs: number
          readonly glErr: number
        }>(`window.__d2rAudit.readStats()`)
        extra.stage1SimMs = stage1Stats.simElapsedMs
        extra.stage1Stats = stage1Stats
        assert(
          stage1Stats.glErr === 0 && stage1Stats.activeInstances > 0 && stage1Stats.activeLights > 0,
          `Scenario ${spec.id} stage-1 (2.833s death light) failed at ${String(stage1Stats.simElapsedMs)}ms: ${JSON.stringify(stage1Stats)}`,
        )
        if (spec.secondCheckWaitMs !== undefined) {
          await cdp.evaluate(`window.__d2rAudit.stepSim(${String(spec.secondCheckWaitMs)})`)
          await cdp.evaluate(`window.__d2rAudit.waitForGpuReady(15000)`)
          await cdp.evaluate(`window.__d2rAudit.renderStaticRefresh()`)
        }
      } else {
        await cdp.evaluate(`window.__d2rAudit.runScheduledScenario(${JSON.stringify(spec)})`)
      }

      const stats = await cdp.evaluate<{
        readonly activeInstances: number
        readonly activeParticles: number
        readonly activeLights: number
        readonly groundDraws: number
        readonly airDraws: number
        readonly bloomActive: boolean
        readonly gpuTextureCount: number
        readonly gpuMeshCount: number
        readonly pendingTexCount: number
        readonly pendingMeshCount: number
        readonly simElapsedMs: number
        readonly glErr: number
        readonly failedAssets: number
      }>(`window.__d2rAudit.readStats()`)
      extra.simElapsedMsAtCapture = stats.simElapsedMs

      const bytes = await cdp.captureScreenshot(join(cfg.outDir, spec.file))

      assert(stats.glErr === 0, `Scenario ${spec.id} WebGL error: ${String(stats.glErr)}`)
      assert(stats.failedAssets === 0, `Scenario ${spec.id} failedAssets=${String(stats.failedAssets)}`)
      assert(
        stats.pendingTexCount === 0 && stats.pendingMeshCount === 0,
        `Scenario ${spec.id} captured before GPU assets finished uploading: ${JSON.stringify(stats)}`,
      )
      if (spec.expectParticles !== false) {
        assert(
          stats.activeParticles > 0 && stats.groundDraws + stats.airDraws > 0,
          `Scenario ${spec.id} expected rendered D2R particles, got ${JSON.stringify(stats)}`,
        )
      }

      scenarioRecords.push({
        id: spec.id,
        file: spec.file,
        title: spec.title,
        viewport: spec.viewport,
        bytes,
        activeInstances: stats.activeInstances,
        activeParticles: stats.activeParticles,
        activeLights: stats.activeLights,
        groundDraws: stats.groundDraws,
        airDraws: stats.airDraws,
        bloomActive: stats.bloomActive,
        gpuTextureCount: stats.gpuTextureCount,
        gpuMeshCount: stats.gpuMeshCount,
        glErr: stats.glErr,
        failedAssets: stats.failedAssets,
        extra,
      })
      console.log(
        `[verify-d2r-browser] ${spec.file} (${String(bytes)}B) t=${String(stats.simElapsedMs)}ms inst=${String(stats.activeInstances)} pt=${String(stats.activeParticles)} draw=${String(stats.groundDraws)}/${String(stats.airDraws)} lights=${String(stats.activeLights)} tex=${String(stats.gpuTextureCount)} mesh=${String(stats.gpuMeshCount)}`,
      )
    }

    // ─── 5. Lifecycle Cleanup Check (Zero Stuck/Leaked Particles After Expiry) ────
    await cdp.evaluate(`(() => {
      const w = window.__d2Play.session.world;
      window.__d2rAudit.activeMove = null;
      for (const mid of window.__d2rAudit.spawnedMonsterIds) {
        w.applyEvent({ type: 'UnitRemove', unitType: 1, unitId: mid });
      }
      window.__d2rAudit.spawnedMonsterIds = [];
      for (const pid of window.__d2rAudit.spawnedPlayerIds) {
        w.applyEvent({ type: 'UnitRemove', unitType: 0, unitId: pid });
      }
      window.__d2rAudit.spawnedPlayerIds = [];
      for (const m of w.getUnitsByType('missile')) {
        w.applyEvent({ type: 'UnitRemove', unitType: 3, unitId: m.id });
      }
      const self = w.getUnit(0, w.selfId);
      if (self) {
        self.mode = 1;
        self.modeUntilMs = undefined;
        self.castState = undefined;
        self.lastSkillId = undefined;
        self.dead = false;
        self.isCorpse = false;
        self.lifePct = 128;
        self.states.clear();
        if (Array.isArray(self.overlays)) self.overlays.length = 0;
      }
      w.self.castState = undefined;
      if (w.self.states && typeof w.self.states.clear === 'function') {
        w.self.states.clear();
      }
      window.__d2rAudit.stepSim(40);
    })()`)

    const cleanupStats = await cdp.evaluate<{
      readonly activeInstances: number
      readonly activeParticles: number
      readonly activeLights: number
      readonly groundDraws: number
      readonly airDraws: number
      readonly glErr: number
    }>(`(() => {
      for (let step = 0; step < 300; step += 1) {
        window.__d2rAudit.stepSim(80);
        const st = window.__d2rAudit.readStats();
        if (st.activeInstances === 0 && st.activeParticles === 0) {
          return st;
        }
      }
      return window.__d2rAudit.readStats();
    })()`)
    assert(
      cleanupStats.activeInstances === 0 &&
        cleanupStats.activeParticles === 0 &&
        cleanupStats.glErr === 0,
      `Expected clean lifecycle drain to 0 instances & 0 particles; got ${JSON.stringify(cleanupStats)}`,
    )
    console.log(`[verify-d2r-browser] Lifecycle cleanup verified: ${JSON.stringify(cleanupStats)}`)

    // Restore live rAF before Section 6 Toggle-OFF & Section 7 coexistence checks.
    await cdp.evaluate(`window.__d2rAudit.resumeRaf()`)
    await waitForLiveFrames(2)

    // ─── 6. Live Toggle-OFF -> GPU release & vanilla 1.13c restoration ────────────
    if (currentVp !== '1068x600') {
      await cdp.setViewport(1068, 600)
      await cdp.evaluate(`window.__d2Play.settings.set({ viewport: '1068x600' })`)
    }
    const afterOff = await cdp.evaluate<{
      readonly enabled: boolean
      readonly rendererActive: boolean
      readonly glErr: number
    }>(`(async () => {
      const app = window.__d2Play;
      await app.plugins.setEnabled('d2r-hd-assets', false);
      app.renderFrame(performance.now());
      const mod = await import('/src/client/render/d2r-vfx/d2r-vfx-service.ts');
      const svc = mod.getGlobalD2rVfxService();
      return {
        enabled: svc.getConfig().enabled,
        rendererActive: svc.getVfxRenderer(app.renderer) !== null,
        glErr: app.renderer.gl.getError(),
      };
    })()`)
    assert(
      !afterOff.enabled && !afterOff.rendererActive && afterOff.glErr === 0,
      `Expected clean vanilla restore & GPU release after disabling d2r-hd-assets, got ${JSON.stringify(afterOff)}`,
    )
    await tickFrames(2)
    const offBytes = await cdp.captureScreenshot(join(cfg.outDir, '24-restored-vanilla-1068x600.png'))
    console.log(`[verify-d2r-browser] 24-restored-vanilla-1068x600.png (${String(offBytes)}B)`)

    // ─── 7. Coexistence with `character-skins` + HTTP 404 graceful fallback ───────
    const coexistCheck = await cdp.evaluate<{
      readonly d2rEnabled: boolean
      readonly skinsEnabled: boolean
      readonly glErr: number
    }>(`(async () => {
      const app = window.__d2Play;
      await app.plugins.setEnabled('character-skins', true);
      await app.plugins.setEnabled('d2r-hd-assets', true);
      app.renderFrame(performance.now());
      return {
        d2rEnabled: app.plugins.isEnabled('d2r-hd-assets'),
        skinsEnabled: app.plugins.isEnabled('character-skins'),
        glErr: app.renderer.gl.getError(),
      };
    })()`)
    assert(
      coexistCheck.d2rEnabled && coexistCheck.skinsEnabled && coexistCheck.glErr === 0,
      `Expected clean coexistence of d2r-hd-assets and character-skins, got ${JSON.stringify(coexistCheck)}`,
    )
    await tickFrames(2)

    cdp.ignoreExpected404 = true
    const fallback404 = await cdp.evaluate<{ readonly state: string; readonly glErr: number }>(`(async () => {
      const app = window.__d2Play;
      const mod = await import('/src/client/render/d2r-vfx/d2r-vfx-service.ts');
      const wrMod = await import('/src/client/scene/world-renderer.ts');
      const paperdollCache = wrMod.getPlayerPaperdollGpuCache(app.renderer);
      const svc = mod.getGlobalD2rVfxService();
      svc.setConfig({ assetBaseUrl: '/d2r-vfx-missing-404' });
      await svc.ensureCatalogLoaded();
      app.renderFrame(performance.now());
      const status = svc.getCatalogStatus();
      await app.plugins.setEnabled('d2r-hd-assets', false);
      await app.plugins.setEnabled('character-skins', false);
      return { state: status.state, glErr: app.renderer.gl.getError() };
    })()`)
    cdp.ignoreExpected404 = false
    assert(
      fallback404.state === 'error' && fallback404.glErr === 0,
      `Expected graceful HTTP 404 error state with 0 WebGL errors, got ${JSON.stringify(fallback404)}`,
    )

    // ─── 8. Contact Sheets & Structured Audit Report ──────────────────────────────
    const sheet1 = await buildContactSheet(
      cdp,
      cfg.outDir,
      'sheet-01-town-and-classes.png',
      [
        { file: '01-vanilla-town-800x600.png', label: '01 Vanilla Town (800x600)' },
        { file: '02-mod-menu-d2r-vfx-1068x600.png', label: '02 ModMenu D2R VFX Enabled' },
        { file: '03-town-classic2d-800x600.png', label: '03 Town Classic 2D (800x600)' },
        { file: '04-town-classic2d-1068x600.png', label: '04 Town Classic 2D (1068x600)' },
        { file: '05-class-ama-arrows-fury-1068x600.png', label: '05 Amazon Arrows + Fury + Slow' },
        { file: '06-class-ass-traps-ma-1068x600.png', label: '06 Assassin Traps + MA + Fade' },
        { file: '07-class-bar-ww-warcries-1068x600.png', label: '07 Barbarian WW + Warcries + Berserk' },
        { file: '08-class-dru-elemental-summon-1068x600.png', label: '08 Druid Elemental + Summons' },
      ],
      2,
    )
    const sheet2 = await buildContactSheet(
      cdp,
      cfg.outDir,
      'sheet-02-classes-and-multires.png',
      [
        { file: '09-class-nec-bone-poison-curses-1068x600.png', label: '09 Necromancer Bone/Poison/CE/Curses' },
        { file: '10-class-pal-hammer-charge-auras-1068x600.png', label: '10 Paladin Hammer/Charge/HS/Conviction' },
        { file: '11-class-sor-spells-hydra-1068x600.png', label: '11 Sorceress Spells + Hydra' },
        { file: '12-multires-800x600-sor-pal.png', label: '12 Multi-Res 800x600 (Pal+Sorc)' },
        { file: '13-multires-1280x720-nec-dru.png', label: '13 Multi-Res 1280x720 (Nec+Dru)' },
        { file: '23-player-death-bloodpool-1068x600.png', label: '23 Player DT Death Blood Pool' },
        { file: '24-restored-vanilla-1068x600.png', label: '24 Toggle-OFF Restored Vanilla' },
      ],
      2,
    )
    const sheet3 = await buildContactSheet(
      cdp,
      cfg.outDir,
      'sheet-03-monsters-elites-bosses.png',
      [
        { file: '14-monsters-act1-5-ambient-1068x600.png', label: '14 Act 1-5 Monsters + COMPOSITS' },
        { file: '15-elites-affixes-1068x600.png', label: '15 Elite Affixes + Auras' },
        { file: '16-superuniques-quest-bosses-1068x600.png', label: '16 SuperUniques & Quest Bosses' },
        { file: '17-boss-andariel-duriel-1068x600.png', label: '17 Andariel & Duriel (Combat+DT)' },
        { file: '18-boss-mephisto-1068x600.png', label: '18 Mephisto (Ambient+Combat+DT)' },
        { file: '19-boss-diablo-combat-1068x600.png', label: '19 Diablo Combat (Lightning+Fire)' },
        { file: '20-boss-diablo-death-staged-1068x600.png', label: '20 Diablo Staged Death (DT->DD)' },
        { file: '21-boss-baal-combat-and-death-1068x600.png', label: '21 Baal (Throne/Clone/Combat/DT)' },
        { file: '22-boss-diablo-baal-800x600.png', label: '22 Bosses Multi-Res 800x600' },
      ],
      3,
    )

    assert(
      cdp.httpErrors.length === 0,
      `Unexpected HTTP 4xx/5xx asset responses: ${JSON.stringify(cdp.httpErrors.slice(0, 10))}`,
    )
    assert(
      cdp.consoleErrors.length === 0,
      `Unexpected console errors: ${JSON.stringify(cdp.consoleErrors.slice(0, 10))}`,
    )
    assert(
      cdp.pageExceptions.length === 0,
      `Unexpected uncaught page exceptions: ${JSON.stringify(cdp.pageExceptions.slice(0, 10))}`,
    )

    const report = {
      ok: true,
      generatedAt: new Date().toISOString(),
      catalogStatus: vfxStatus,
      townCheck,
      townCombatCheck,
      cleanupStats,
      afterOff,
      coexistCheck,
      fallback404,
      consoleErrors: cdp.consoleErrors,
      consoleWarnings: cdp.consoleWarnings,
      pageExceptions: cdp.pageExceptions,
      httpErrors: cdp.httpErrors,
      contactSheets: [sheet1, sheet2, sheet3],
      scenarios: scenarioRecords,
    }
    writeFileSync(join(cfg.outDir, 'audit-report.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8')

    console.log(
      `[verify-d2r-browser] PASS! ${String(scenarioRecords.length)} VFX scenarios + 3 contact sheets + audit-report.json saved in ${cfg.outDir}`,
    )
  } finally {
    try {
      cdp?.close()
    } catch {
      // ignore close error
    }
    try {
      chromeProc?.kill('SIGKILL')
    } catch {
      // ignore kill error
    }
    if (viteServer) {
      try {
        await viteServer.close()
      } catch {
        // ignore server close error
      }
    }
    await sleep(300)
    try {
      rmSync(userDataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
    } catch {
      // ignore cleanup error
    }
  }
}

run().catch((err: unknown) => {
  console.error(`[verify-d2r-browser] FAIL: ${err instanceof Error ? err.stack ?? err.message : String(err)}`)
  process.exit(1)
})
