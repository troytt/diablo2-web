#!/usr/bin/env npx tsx
/**
 * `#2125` (`[T2][MonAI]`) + `#2126` (`[T3]`): Deterministic OOF recording harness for
 * organic `270:rogue2` and `MonAI 60:GoodNpcRanged` (`D2Game:0x6FC39740`, `group: 'K9-LONG'`).
 *
 * `k9-t2-rogue2-monai60-l32` (`k7-a1-wp-innercloister-cata2.d2s`, `difficulty=0`, `seed=2027539`,
 * `L32` Inner Cloister):
 * - Pure C2S gameplay (zero oracle spawn directives). Takes WP from `L1` Rogue Camp to `L32`
 *   Inner Cloister (`LevelsTxt[32].MonWndr (+0x2E) == 1`, `LvlPrest = 256` single fixed DS1
 *   `file = 0`, Act 0).
 * - On the WP arrival frame (F71), `C2S 0x49` (`0x6FCF0D30 -> 0x6FC8E930 -> 0x6FCBE170 ->
 *   D2Common!#10816 -> 0x6FD019C0`) allocates only the WP room `rel=(8,8,8x8)` with
 *   `pRoom->nNumClients (+0x78) == 0` and `pAct->bRoomListDirty (+0x54) == 1`. In
 *   `D2Game:0x6FC4E050`, `GAME_UpdateActRooms` (`0x6FC4CBE0` @ `0x6FC4E0D0`) executes strictly
 *   before `CLIENTS_SyncRooms` (`0x6FCBD5B0` @ `0x6FC4E0E9`, the sole path to `D2Common!#10879`
 *   `DUNGEON_AddClientToRoom`).
 * - Closed-form MWC chain (`MWC(lo, hi) = lo * 0x6AC690C5 + hi`):
 *   `seed = 2027539` -> `dwStartSeed = MWC_lo(seed, 0x29A)` -> `L32` level seed
 *   `(dwStartSeed + 32, 0x29A)` -> `a = 6` level rolls -> `dwInitSeed = MWC_lo(nextLvlLo, 0x29A)`
 *   -> `D2Common:0x6FDCC0E0` reseed `(dwInitSeed, 0x29A)` + `c = 64` fixed rolls (`63` DT1 tile
 *   variant rolls + `1` `D2Common:0x6FD7E1F0` activation roll) -> `seedLo = 0x1701B22E`
 *   (`& 0x7FFF == 0x322E`).
 * - Gate 1 (`0x6FC4CBE0`): `lo1 = 0x841C0000` (`& 0x7FFF == 0`), `hi1 = 0x09988C19`,
 *   `nNumClients == 0`, `MonWndr == 1` -> `REGPOP_RollAmbientSpawn` (`D2Game:0x6FC67820`).
 * - Gate 4 (`0x6FC67820`): `lo2 = 0x73248C19` (`% 100 == 1 < 3`), `nAmbientSpawned == 0 < 3` ->
 *   `REGPOP_SpawnAmbientPack` (`D2Game:0x6FC67660`) -> `0x6FD2F3FC[0] = {0, 1}`,
 *   `0x6FD2F408[0] = 0x10E (270:rogue2)`, `0x6FC67450(..., bCheckSafeZone=0)` ->
 *   `0x6FD0F650(270, mode=1)` -> `0x6FD0FDB0(pUnit, 0, ebx=8)` -> spawns `270:rogue2` inside the
 *   WP room at `(20051, 5058)` (10.2 subtiles from WP), immediately emits `S2C 0xAC` on F71, and
 *   executes 8 live `MonAI 60` (`D2Game:0x6FC39740`) AI ticks during the 90-frame settle window
 *   (including 2 idle wanders via `0x6FD11B10` at F103 and F141).
 *
 * Usage:
 *   env -u ORACLE_PREFIX -u ORACLE_DISPLAY [ORACLE_BUILD=<dir>] \
 *     npx tsx tools/oracle/record-k9-t2-rogue2-monai60.ts \
 *     [--dry-run-ts] [--allow-diverged] [--dump-fail-dir <dir>]
 */

import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { createMapServiceAreaLevelSource } from '../../src/client/map/map-service-area-source.ts'
import type { LocalAreaBootstrapResolver } from '../../src/netproto/index.ts'
import {
  exportPlayRecording113c,
  playRecordingBase64ToBytes,
  replayPlayRecording113c,
  type PlayRecordingBundle113c,
} from '../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../lib/node-map-loader.ts'
import { BotDriver, readActiveUnits, readPlayerState } from './bot/index.ts'
import {
  buildOracleScenarioJson,
  compareOracleWithRecording,
  createUnitStateProbe,
  oracleQueue0InputsFromScenario,
  strictLockstepViolations,
} from './import-play-recording.ts'
import { deterministicGzipSync } from './multi-client-replay.ts'
import {
  BOT_PLAY_RECORDINGS_DIR,
  computePlayRecordingOutcome,
  upsertPlayRecordingManifestEntry,
  writeFileAtomic,
  type PlayRecordingManifestEntry,
} from './play-recording-manifest.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../..')
const TILES_DIR = join(REPO_ROOT, 'public/act-packs/tiles')
const SAVE_PATH = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k7/k7-a1-wp-innercloister-cata2.d2s')
const RUN_HEADLESS_SCRIPT = join(REPO_ROOT, 'tools/oracle/run-headless-oracle.sh')
const HOOK_BUILD_SCRIPT = join(REPO_ROOT, 'tools/oracle/hook/build.sh')
const HEADLESS_BUILD_SCRIPT = join(REPO_ROOT, 'tools/oracle/headless/build.sh')
const LOG = '[record-k9-t2-rogue2-monai60]'

const CELL_NAME = 'k9-t2-rogue2-monai60-l32'
const CELL_ISSUE = 2125
const DEST_LEVEL = 32
const MAP_SEED = 2027539
const REQUIRED_CLASS_ID = 270
const SETTLE_FRAMES = 90

/** Must stay in sync with `tests/oracle/k9/out-of-frame-s2c-parity-113c.test.ts`. */
const KNOWN_DLL_PRE_OPCODES = new Set([
  '03', '07', '0b', '15', '19', '1b', '1c', '1d', '1e', '1f', '21', '22', '23', '27', '28',
  '29', '53', '59', '5e', '5f', '6d', '76', '7e', '94', '95', '9c', '9d', '9e', '9f', 'a0',
  'aa', 'ac',
])

function recordRogue2MonAi60L32(
  resolveAreaBootstrap: LocalAreaBootstrapResolver,
): { readonly bundle: PlayRecordingBundle113c; readonly note: string } {
  const title =
    'Normal L32 Inner Cloister (seed=2027539): organic ambient spawn of 270:rogue2 (0x6FC4CBE0->0x6FC67820->0x6FC67660->0x6FD0FDB0[8]) + live MonAI 60 (0x6FC39740) ticks'
  const d2s = new Uint8Array(readFileSync(SAVE_PATH))

  const driver = BotDriver.create({
    d2s,
    mapSeed: MAP_SEED,
    difficulty: 0,
    playersX: 1,
    resolveAreaBootstrap,
    maxFrames: 300,
  })

  driver.stepFrames(3)
  const ok = driver.useWaypoint(DEST_LEVEL, { maxFrames: 200 })
  if (!ok || driver.currentAreaId !== DEST_LEVEL) {
    throw new Error(`${CELL_NAME}: failed to take WP to L${DEST_LEVEL} (at L${driver.currentAreaId})`)
  }
  const wpFrame = driver.frame
  const pWp = readPlayerState(driver.adapter)

  const spawnUnits = readActiveUnits(driver.adapter).monsters.filter(
    (m) => m.levelId === DEST_LEVEL && m.classId === REQUIRED_CLASS_ID,
  )
  if (spawnUnits.length === 0) {
    throw new Error(`${CELL_NAME}: expected organic 270:rogue2 spawn on L${DEST_LEVEL} WP arrival (F${wpFrame})`)
  }
  const firstSpawn = spawnUnits[0]!

  const modesSeen = new Set<number>([firstSpawn.animMode])
  const positionsSeen = new Set<string>([`${firstSpawn.x},${firstSpawn.y}`])
  for (let i = 0; i < SETTLE_FRAMES; i++) {
    driver.stepFrames(1)
    const r2 = readActiveUnits(driver.adapter).monsters.find(
      (m) => m.levelId === DEST_LEVEL && m.classId === REQUIRED_CLASS_ID,
    )
    if (r2 !== undefined) {
      modesSeen.add(r2.animMode)
      positionsSeen.add(`${r2.x},${r2.y}`)
    }
  }

  const bundle = exportPlayRecording113c(driver.adapter, {
    name: CELL_NAME,
    description: title,
  })
  const pEnd = readPlayerState(driver.adapter)
  const r2End = readActiveUnits(driver.adapter).monsters.find(
    (m) => m.levelId === DEST_LEVEL && m.classId === REQUIRED_CLASS_ID,
  )
  const note =
    `wpF=${wpFrame} wp=(${pWp.x},${pWp.y}) rogue2=#${firstSpawn.unitId}@(${firstSpawn.x},${firstSpawn.y})` +
    `->(${r2End?.x ?? -1},${r2End?.y ?? -1}) modes=[${[...modesSeen].sort((a, b) => a - b).join(',')}]` +
    ` uniqPos=${positionsSeen.size} hp=${pEnd.hp}/${pEnd.maxHp}`
  return { bundle, note }
}

function ensureOracleBinaries(): void {
  const oracleRoot =
    process.env.D2_ORACLE_ROOT !== undefined && process.env.D2_ORACLE_ROOT.length > 0
      ? resolve(process.env.D2_ORACLE_ROOT)
      : join(homedir(), '.local', 'opt', 'd2oracle')
  const buildDir =
    process.env.ORACLE_BUILD !== undefined && process.env.ORACLE_BUILD.length > 0
      ? resolve(process.env.ORACLE_BUILD)
      : join(oracleRoot, 'build')
  if (
    existsSync(join(buildDir, 'd2oracle-oof.dll')) &&
    existsSync(join(buildDir, 'd2host-113c-oof.exe'))
  ) {
    return
  }
  for (const script of [HOOK_BUILD_SCRIPT, HEADLESS_BUILD_SCRIPT]) {
    const res = spawnSync('bash', [script, buildDir], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    })
    if (res.status !== 0) {
      throw new Error(`Oracle build script failed (${script}, rc=${String(res.status)}): ${res.stderr.slice(-1000)}`)
    }
  }
}

function spawnAsync(
  command: string,
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<{ readonly code: number | null; readonly stdout: string; readonly stderr: string }> {
  return new Promise((res, rej) => {
    const child = spawn(command, [...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    const out: Buffer[] = []
    const err: Buffer[] = []
    child.stdout.on('data', (c: Buffer) => out.push(c))
    child.stderr.on('data', (c: Buffer) => err.push(c))
    child.on('error', rej)
    child.on('close', (code) => {
      res({
        code,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
      })
    })
  })
}

async function runWineOracle(
  name: string,
  bundle: PlayRecordingBundle113c,
  scratchParent: string,
): Promise<{ readonly oracleText: string; readonly gzBytes: Buffer }> {
  mkdirSync(scratchParent, { recursive: true })
  const cellScratch = mkdtempSync(join(scratchParent, `k9-rogue2-${name}-`))
  const pfxTmpDir = join(cellScratch, 'pfx-tmp')
  mkdirSync(pfxTmpDir, { recursive: true })
  const d2sPath = join(cellScratch, `${name}.d2s`)
  const scenarioPath = join(cellScratch, `${name}.scenario.json`)
  const rawTracePath = join(cellScratch, `${name}.dll-trace.ndjson`)
  const rawWorkDir = `${rawTracePath}.d`
  try {
    writeFileSync(d2sPath, playRecordingBase64ToBytes(bundle.d2sBase64))
    writeFileSync(
      scenarioPath,
      `${JSON.stringify(buildOracleScenarioJson(bundle, name, d2sPath), null, 2)}\n`,
      'utf8',
    )
    const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: pfxTmpDir }
    delete env.ORACLE_PREFIX
    delete env.ORACLE_DISPLAY
    const proc = await spawnAsync('bash', [RUN_HEADLESS_SCRIPT, scenarioPath, rawTracePath], REPO_ROOT, env)
    if (proc.code !== 0 || !existsSync(rawTracePath)) {
      const detail = (proc.stderr.trim() || proc.stdout.trim()).slice(-1200)
      throw new Error(`Headless Wine oracle failed for ${name} (rc=${String(proc.code)}): ${detail}`)
    }
    const rawBytes = readFileSync(rawTracePath)
    const gzBytes = deterministicGzipSync(rawBytes)
    if (
      gzBytes[3] !== 0 ||
      gzBytes[4] !== 0 ||
      gzBytes[5] !== 0 ||
      gzBytes[6] !== 0 ||
      gzBytes[7] !== 0 ||
      gzBytes[9] !== 3
    ) {
      throw new Error(`Non-deterministic gzip header produced for ${name}`)
    }
    return { oracleText: rawBytes.toString('utf8'), gzBytes }
  } finally {
    rmSync(rawTracePath, { force: true })
    rmSync(rawWorkDir, { recursive: true, force: true })
    rmSync(cellScratch, { recursive: true, force: true })
  }
}

function inspectTrace(oracleText: string): {
  readonly s2cOutOfFrame: boolean
  readonly levels: Set<number>
  readonly t1Classes: Map<number, Set<number>>
  readonly acClasses: Set<number>
  readonly unknownF2PreOps: string[]
  readonly overflowRows: number
} {
  const lines = oracleText.split('\n')
  const hdr = JSON.parse(lines[0] ?? '{}') as { s2cOutOfFrame?: boolean }
  const levels = new Set<number>()
  const t1Classes = new Map<number, Set<number>>()
  const acClasses = new Set<number>()
  const unknownF2PreOps = new Set<string>()
  let overflowRows = 0
  for (let i = 1; i < lines.length; i++) {
    const ln = lines[i]!.trim()
    if (!ln) continue
    const row = JSON.parse(ln) as {
      frame?: number
      s2cOverflow?: boolean
      s2cPre?: string[]
      s2c?: string[]
      s2cPost?: string[]
      t0?: unknown[]
      t1?: unknown[]
    }
    if (row.s2cOverflow) overflowRows++
    if (row.frame === 2 && Array.isArray(row.s2cPre)) {
      for (const hex of row.s2cPre) {
        const op = hex.slice(0, 2).toLowerCase()
        if (!KNOWN_DLL_PRE_OPCODES.has(op)) unknownF2PreOps.add(op)
      }
    }
    if (Array.isArray(row.t0)) {
      for (const p of row.t0) {
        if (Array.isArray(p) && typeof p[7] === 'number') {
          levels.add(p[7] | 0)
        }
      }
    }
    if (Array.isArray(row.t1)) {
      for (const m of row.t1) {
        if (Array.isArray(m) && typeof m[0] === 'number' && typeof m[1] === 'number') {
          const cid = m[1] | 0
          let set = t1Classes.get(cid)
          if (set === undefined) {
            set = new Set<number>()
            t1Classes.set(cid, set)
          }
          set.add(m[0] | 0)
        }
      }
    }
    for (const bucket of [row.s2cPre, row.s2c, row.s2cPost]) {
      if (!Array.isArray(bucket)) continue
      for (const hex of bucket) {
        if (hex.length >= 14 && (hex.startsWith('ac') || hex.startsWith('AC'))) {
          const lo = parseInt(hex.slice(10, 12), 16)
          const hi = parseInt(hex.slice(12, 14), 16)
          acClasses.add(lo | (hi << 8))
        }
      }
    }
  }
  return {
    s2cOutOfFrame: hdr.s2cOutOfFrame === true,
    levels,
    t1Classes,
    acClasses,
    unknownF2PreOps: [...unknownF2PreOps].sort(),
    overflowRows,
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  let dryRunTs = false
  let allowDiverged = false
  let dumpFailDir = ''
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!
    if (a === '--dry-run-ts') dryRunTs = true
    else if (a === '--allow-diverged') allowDiverged = true
    else if (a === '--dump-fail-dir') dumpFailDir = args[++i] ?? ''
    else throw new Error(`Unknown flag: ${a}`)
  }

  const mapService = await loadMapServiceFromDir(TILES_DIR)
  const resolveAreaBootstrap = createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))

  const tRec = Date.now()
  const { bundle, note } = recordRogue2MonAi60L32(resolveAreaBootstrap)
  console.log(
    `${LOG} [TS OK ${Date.now() - tRec}ms] ${CELL_NAME}: frames=${bundle.scenario.frames} inputs=${bundle.scenario.inputs.length} seed=${bundle.scenario.seed} | ${note}`,
  )
  if (dryRunTs) return

  ensureOracleBinaries()
  const scratchParent = mkdtempSync(join(tmpdir(), 'd2w-k9-rogue2-'))
  let passed = false
  try {
    const tDll = Date.now()
    const { oracleText, gzBytes } = await runWineOracle(CELL_NAME, bundle, scratchParent)
    console.log(
      `${LOG} [DLL DONE ${Date.now() - tDll}ms] ${CELL_NAME}: raw=${oracleText.length}B gz=${gzBytes.byteLength}B`,
    )

    const probe = createUnitStateProbe(oracleText)
    const rep = replayPlayRecording113c(bundle, {
      resolveAreaBootstrap,
      onBeforeReplay: probe.onBeforeReplay,
      onFrame: probe.onFrame,
      onAfterReplay: probe.onAfterReplay,
    })
    const stateDiv = probe.finish()
    const cmp = compareOracleWithRecording(oracleText, rep.replayed.d2cap, bundle.scenario.frames, {
      expectedQueue0: oracleQueue0InputsFromScenario(bundle.scenario),
    })
    const viols = strictLockstepViolations(cmp)
    const obs = inspectTrace(oracleText)
    const firstPkt = cmp.firstDivergence === null ? null : cmp.firstDivergence.frame
    const firstState = stateDiv === null ? null : stateDiv.frame
    const reqReport = `${REQUIRED_CLASS_ID}:t1=${obs.t1Classes.get(REQUIRED_CLASS_ID)?.size ?? 0}/ac=${obs.acClasses.has(REQUIRED_CLASS_ID) ? 'Y' : 'N'}`

    passed =
      obs.s2cOutOfFrame &&
      firstPkt === null &&
      firstState === null &&
      viols.length === 0 &&
      obs.overflowRows === 0 &&
      obs.unknownF2PreOps.length === 0 &&
      obs.levels.has(DEST_LEVEL) &&
      obs.t1Classes.has(REQUIRED_CLASS_ID) &&
      obs.acClasses.has(REQUIRED_CLASS_ID)

    console.log(
      `${LOG} [${passed ? 'PASS' : 'FAIL'}] ${CELL_NAME}: oof=${obs.s2cOutOfFrame} match=${cmp.matchingFrames}/${cmp.framesCompared} pktDiv=${firstPkt === null ? 'none' : `F${firstPkt}`} stateDiv=${firstState === null ? 'none' : `F${firstState}`} viols=${viols.length} ovf=${obs.overflowRows} unkF2Pre=[${obs.unknownF2PreOps.join(',')}] joinSync=${cmp.joinSyncMatches} req=[${reqReport}]`,
    )
    if (cmp.firstDivergence !== null) {
      console.log(`${LOG}   pktDiv: ${JSON.stringify(cmp.firstDivergence).slice(0, 800)}`)
    }
    if (stateDiv !== null) {
      const onlyA = (a: readonly string[], b: readonly string[]): string =>
        a.filter((v) => !b.includes(v)).slice(0, 6).join(' | ')
      console.log(
        `${LOG}   stateDiv: F${stateDiv.frame} ${stateDiv.kind}:${stateDiv.field ?? ''} id=${stateDiv.unitId ?? ''} DLL=[${onlyA(stateDiv.oracle, stateDiv.kernel)}] KERN=[${onlyA(stateDiv.kernel, stateDiv.oracle)}]`,
      )
    }
    if (viols.length > 0) {
      console.log(`${LOG}   strictViolations: ${viols.join('; ')}`)
    }
    if (!passed) {
      if (dumpFailDir) {
        mkdirSync(dumpFailDir, { recursive: true })
        writeFileSync(join(dumpFailDir, `${CELL_NAME}.dll-trace.ndjson`), oracleText, 'utf8')
        writeFileSync(
          join(dumpFailDir, `${CELL_NAME}.d2play.json`),
          JSON.stringify({ ...bundle, d2cap: rep.replayed.d2cap }),
          'utf8',
        )
        console.log(`${LOG}   dumped failed trace to ${dumpFailDir}`)
      }
      if (!allowDiverged) process.exit(1)
    }

    const bundlePath = join(BOT_PLAY_RECORDINGS_DIR, `${CELL_NAME}.d2play.json`)
    const tracePath = join(BOT_PLAY_RECORDINGS_DIR, `${CELL_NAME}.dll-trace.ndjson.gz`)
    writeFileAtomic(bundlePath, JSON.stringify({ ...bundle, d2cap: rep.replayed.d2cap }))
    writeFileAtomic(tracePath, gzBytes)
    const entry: PlayRecordingManifestEntry = {
      name: CELL_NAME,
      issue: CELL_ISSUE,
      frames: bundle.scenario.frames,
      inputs: bundle.scenario.inputs.length,
      dllFramesCompared: cmp.framesCompared,
      dllMatchingFrames: cmp.matchingFrames,
      dllFirstDivergence: firstPkt,
      dllFirstStateDivergence: firstState,
      outcome: computePlayRecordingOutcome(firstPkt, firstState),
      cellId: CELL_NAME,
      group: 'K9-LONG',
    }
    upsertPlayRecordingManifestEntry(BOT_PLAY_RECORDINGS_DIR, entry)
    console.log(`${LOG}   committed ${CELL_NAME} (group=K9-LONG, issue=${CELL_ISSUE})`)
  } finally {
    rmSync(scratchParent, { recursive: true, force: true })
  }
}

main().catch((err: unknown) => {
  console.error(err)
  process.exit(1)
})
