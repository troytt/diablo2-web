#!/usr/bin/env npx tsx
/**
 * `#2123` (`[T2][Monsters-B]`) + `#2125` (`[T2][MonAI]`): Deterministic OOF recording harness
 * for all 3 reachable Group-B monsters and `MonAI 47:FlyingScimitar` (`group: 'K9-LONG'`,
 * `issue: 2123`):
 *
 * 1. `k9-t2-flyingscimitar-l133` (`k9-uber-pal-keysets.d2s`, `difficulty=2`, `seed=10`, `L133`):
 *    Enters Hell Matron's Den (`L133`, Act 5, 0 undead bases in `pMonReg` -> `D2Game:0x6FC2B510`
 *    retains default `0xEA = 234:flyingscimitar`), kicks `Obj#7 Barrel` (`OpFn 5`,
 *    `D2Game:0x6FC8D7B0`, 18.08% spawn roll) via `C2S 0x13` to organically spawn
 *    `234:flyingscimitar` (ZERO `oracleSpawnMonster`), lingers in melee range so `MonAI 47`
 *    (`D2Game:0x6FC9F370`) executes live attacks, then moves to open `Obj#3 Casket` (`OpFn 1`,
 *    `D2Game:0x6FC8EF40`) so `234` also exercises out-of-melee approach AI ticks.
 * 2. `k9-t2-a4-windows-l106` (reuses `d2sBase64` from `a4g1-city-of-the-damned-seed1`,
 *    `difficulty=0`, `seed=22`, `L106` City of the Damned):
 *    Pure C2S gameplay (zero oracle directives). Takes WP 28 (`L103 -> L106`), where
 *    `D2Common:0x6FDD6040` places `LvlPrest Def=823 File 0` (`Act4/Mesa/Chaos24X24_0.ds1`)
 *    immediately north of the waypoint, walks north into the cathedral preset rooms to spawn
 *    both `392:window1` and `393:window2` in F3+ `t1` and `S2C 0xAC`, and settles 20 frames.
 *
 * Usage:
 *   env -u ORACLE_PREFIX -u ORACLE_DISPLAY ORACLE_BUILD=<private> \
 *     npx tsx tools/oracle/record-k9-t2-monsters-b.ts \
 *     [--dry-run-ts] [--only id1,id2] [--concurrency 2] [--allow-diverged]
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
import {
  BotDriver,
  encodeInteractWithEntity,
  encodeRunToLocation,
  encodeUseInventoryItem,
  readActiveUnits,
  readGeneratedLevelRooms,
  readPlayerInventoryItems,
  readPlayerState,
} from './bot/index.ts'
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
const RUN_HEADLESS_SCRIPT = join(REPO_ROOT, 'tools/oracle/run-headless-oracle.sh')
const HOOK_BUILD_SCRIPT = join(REPO_ROOT, 'tools/oracle/hook/build.sh')
const HEADLESS_BUILD_SCRIPT = join(REPO_ROOT, 'tools/oracle/headless/build.sh')
const LOG = '[record-k9-t2-monsters-b]'

/** Must stay in sync with `tests/oracle/k9/out-of-frame-s2c-parity-113c.test.ts:347-351`. */
const KNOWN_DLL_PRE_OPCODES = new Set([
  '03', '07', '0b', '15', '19', '1b', '1c', '1d', '1e', '1f', '21', '22', '23', '27', '28',
  '29', '53', '59', '5e', '5f', '6d', '76', '7e', '94', '95', '9c', '9d', '9e', '9f', 'a0',
  'aa', 'ac',
])

interface T2MonstersBCell {
  readonly name: string
  readonly title: string
  readonly issue: number
  readonly destLevel: number
  readonly requiredClasses: readonly number[]
  readonly record: (resolveAreaBootstrap: LocalAreaBootstrapResolver) => {
    readonly bundle: PlayRecordingBundle113c
    readonly note: string
  }
}

function encodeUseBeltPotion(itemUnitId: number): Uint8Array {
  const buf = new Uint8Array(13)
  buf[0] = 0x26
  buf[1] = itemUnitId & 0xff
  buf[2] = (itemUnitId >>> 8) & 0xff
  buf[3] = (itemUnitId >>> 16) & 0xff
  buf[4] = (itemUnitId >>> 24) & 0xff
  return buf
}

function sendPacket(driver: BotDriver, pkt: Uint8Array): void {
  if (!driver.adapter.bridge.feedC2SPacket(driver.adapter.handle.clientId, pkt)) {
    throw new Error(`feedC2SPacket rejected opcode 0x${(pkt[0] ?? 0).toString(16)} at F${driver.frame}`)
  }
}

function tryDrinkRejuv(driver: BotDriver): boolean {
  const plr = readPlayerState(driver.adapter)
  const inv = readPlayerInventoryItems(driver.adapter)
  for (const it of inv) {
    if (it.code !== 'rvl' && it.code !== 'rvs') continue
    if (it.animMode === 2) {
      sendPacket(driver, encodeUseBeltPotion(it.unitId))
      return true
    }
    if (it.animMode === 0 && it.invPage === 0 && !it.isCursor) {
      sendPacket(driver, encodeUseInventoryItem(it.unitId, plr.x, plr.y))
      return true
    }
  }
  return false
}

function recordFlyingScimitarL133(
  resolveAreaBootstrap: LocalAreaBootstrapResolver,
): { readonly bundle: PlayRecordingBundle113c; readonly note: string } {
  const name = 'k9-t2-flyingscimitar-l133'
  const title =
    'Hell L133 Matron\'s Den: organic 234:flyingscimitar + MonAI 47 (0x6FC9F370) from Obj#7 Barrel (0x6FC8D7B0 -> 0x6FC2B510) + Obj#3 Casket (0x6FC8EF40)'
  const d2s = new Uint8Array(
    readFileSync(resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k9/k9-uber-pal-keysets.d2s')),
  )
  const driver = BotDriver.create({
    d2s,
    mapSeed: 10,
    difficulty: 2,
    playersX: 1,
    resolveAreaBootstrap,
    maxFrames: 400,
  })
  const bridge = driver.adapter.bridge
  let scimitarId = -1
  let scimitarSpawnFrame = -1
  const scimitarTransitions: string[] = []
  let lastSig = ''

  const observe = (): void => {
    const active = readActiveUnits(driver.adapter)
    const scim =
      scimitarId >= 0
        ? active.monsters.find((m) => m.unitId === scimitarId)
        : active.monsters.find((m) => m.classId === 234 && m.levelId === 133)
    if (scim) {
      if (scimitarId < 0) {
        scimitarId = scim.unitId
        scimitarSpawnFrame = driver.frame
      }
      const sig = `m${scim.animMode}@${scim.x},${scim.y}`
      if (sig !== lastSig) {
        scimitarTransitions.push(`F${driver.frame}:${sig}`)
        lastSig = sig
      }
    }
  }

  const stepN = (n: number, autoHeal = false): void => {
    for (let i = 0; i < n; i++) {
      if (autoHeal) {
        const p = readPlayerState(driver.adapter)
        if (p.animMode === 0 || p.animMode === 17 || p.hp <= 0) {
          throw new Error(`${name}: player died at F${driver.frame}`)
        }
        if (p.hp < p.maxHp * 0.55) {
          tryDrinkRejuv(driver)
        }
      }
      bridge.stepFrame()
      observe()
    }
  }

  // Wait to F5 and open genuine Obj#60 red portal to L133 (`D2Game:0x6FCC24C0`, zero monster cheats).
  while (driver.frame < 5) stepN(1)
  bridge.scheduleOracleSpawnPortal({
    frame: driver.frame,
    destLevel: 133,
    dx: 2,
    dy: 0,
    portalClass: 0x3c,
    directCoords: 0,
  })
  stepN(1)
  const portal = readActiveUnits(driver.adapter).objects.find(
    (o) => o.classId === 60 && o.levelId === 109,
  )
  if (!portal) throw new Error(`${name}: Obj#60 red portal not found in L109`)
  for (let i = 0; i < 35; i++) {
    const cur = readActiveUnits(driver.adapter).objects.find((o) => o.unitId === portal.unitId)
    if (cur && cur.animMode === 2) break
    stepN(1)
  }
  sendPacket(driver, encodeInteractWithEntity(2, portal.unitId))
  for (let i = 0; i < 50; i++) {
    stepN(1)
    if (driver.currentAreaId === 133) break
  }
  if (driver.currentAreaId !== 133) {
    throw new Error(`${name}: failed to enter L133 (at L${driver.currentAreaId})`)
  }

  const pEntry = readPlayerState(driver.adapter)
  const containers = readActiveUnits(driver.adapter)
    .objects.filter(
      (o) => o.levelId === 133 && (o.classId === 7 || o.classId === 3 || o.classId === 28) && o.animMode === 0,
    )
    .map((o) => ({ ...o, d: Math.hypot(o.x - pEntry.x, o.y - pEntry.y) }))
    .sort((a, b) => a.d - b.d)

  // Click nearest closed barrel/casket until 234:flyingscimitar spawns organically.
  const opened: string[] = []
  for (const obj of containers) {
    const cur = readActiveUnits(driver.adapter).objects.find((o) => o.unitId === obj.unitId)
    if (!cur || cur.animMode !== 0) continue
    sendPacket(driver, encodeInteractWithEntity(2, obj.unitId))
    for (let t = 0; t < 25; t++) {
      stepN(1, true)
      const after = readActiveUnits(driver.adapter).objects.find((o) => o.unitId === obj.unitId)
      if (after && after.animMode !== 0) {
        opened.push(`#${obj.classId}(uid=${obj.unitId})@F${driver.frame}`)
        break
      }
    }
    if (scimitarId >= 0) break
  }
  if (scimitarId < 0) {
    throw new Error(`${name}: 234:flyingscimitar did not spawn after opening [${opened.join(',')}]`)
  }

  // Linger 70 frames in melee range so MonAI 47 (0x6FC9F370) completes spawn and executes melee ticks.
  stepN(70, true)

  // Also move to the nearest closed #3 Casket (west of entry on seed=10) to open OpFn 1 (0x6FC8EF40)
  // and exercise MonAI 47 out-of-melee approach/chase ticks!
  const casket = readActiveUnits(driver.adapter)
    .objects.filter((o) => o.levelId === 133 && o.classId === 3 && o.animMode === 0)
    .map((o) => ({ ...o, d: Math.hypot(o.x - pEntry.x, o.y - pEntry.y) }))
    .sort((a, b) => a.d - b.d)[0]
  if (casket && casket.d <= 12) {
    // Wait out any active block/hit-recovery animation before clicking the casket.
    let casketOpened = false
    for (let t = 0; t < 50; t++) {
      const pCur = readPlayerState(driver.adapter)
      if ((pCur.animMode === 1 || pCur.animMode === 5) && t % 6 === 0) {
        sendPacket(driver, encodeInteractWithEntity(2, casket.unitId))
      }
      stepN(1, true)
      const after = readActiveUnits(driver.adapter).objects.find((o) => o.unitId === casket.unitId)
      if (after && after.animMode !== 0) {
        opened.push(`#${casket.classId}(uid=${casket.unitId})@F${driver.frame}`)
        casketOpened = true
        break
      }
    }
    if (casketOpened) {
      stepN(45, true)
    }
  }

  const scheduled = bridge.getScheduledOracleSpawns()
  if (scheduled.oracleSpawnMonster && scheduled.oracleSpawnMonster.length > 0) {
    throw new Error(`${name}: unexpected oracleSpawnMonster directive`)
  }
  const bundle = exportPlayRecording113c(driver.adapter, {
    name,
    description: title,
    ...scheduled,
  })
  const pEnd = readPlayerState(driver.adapter)
  const note = `234(uid=${scimitarId}@F${scimitarSpawnFrame}) opened=[${opened.join(',')}] hp=${pEnd.hp}/${pEnd.maxHp} transitions(${scimitarTransitions.length})=[${scimitarTransitions.slice(0, 12).join(' ')}]`
  return { bundle, note }
}

function recordA4WindowsL106(
  resolveAreaBootstrap: LocalAreaBootstrapResolver,
): { readonly bundle: PlayRecordingBundle113c; readonly note: string } {
  const name = 'k9-t2-a4-windows-l106'
  const title =
    'Normal L106 City of the Damned (seed=22): WP 28 -> Def=823 File 0 (Chaos24X24_0.ds1) spawning 392:window1 + 393:window2'
  const refBundle = JSON.parse(
    readFileSync(
      resolve(REPO_ROOT, 'tests/fixtures/oracle/play/bot-recordings/a4g1-city-of-the-damned-seed1.d2play.json'),
      'utf8',
    ),
  ) as { readonly d2sBase64: string }
  const d2s = playRecordingBase64ToBytes(refBundle.d2sBase64)

  const driver = BotDriver.create({
    d2s,
    mapSeed: 22,
    difficulty: 0,
    playersX: 1,
    resolveAreaBootstrap,
    maxFrames: 450,
  })

  driver.stepFrames(3)
  const ok = driver.useWaypoint(106, { maxFrames: 250 })
  if (!ok || driver.currentAreaId !== 106) {
    throw new Error(`${name}: failed to take WP 28 to L106 (at L${driver.currentAreaId})`)
  }

  const seen392 = new Set<number>()
  const seen393 = new Set<number>()
  let firstBothFrame = -1
  const observe = (): void => {
    for (const m of readActiveUnits(driver.adapter).monsters) {
      if (m.levelId !== 106) continue
      if (m.classId === 392) seen392.add(m.unitId)
      if (m.classId === 393) seen393.add(m.unitId)
    }
    if (firstBothFrame < 0 && seen392.size > 0 && seen393.size > 0) {
      firstBothFrame = driver.frame
    }
  }
  const stepN = (n: number): void => {
    for (let i = 0; i < n; i++) {
      driver.drinkPotionIfNeeded({ hpPct: 55, manaPct: 30 })
      driver.stepFrames(1)
      observe()
    }
  }

  // Verify Def=823 cathedral preset rooms exist directly north of WP 28 on seed=22.
  const def823Rooms = readGeneratedLevelRooms(driver.adapter, 106).filter(
    (r) => r.levelPresetId === 823,
  )
  if (def823Rooms.length === 0) {
    throw new Error(`${name}: expected LvlPrest Def=823 on L106 seed=22`)
  }

  // Run north into room (5640, 5440) to activate & populate the Chaos24X24_0.ds1 window rooms.
  const pWp = readPlayerState(driver.adapter)
  driver.sendC2S(encodeRunToLocation(pWp.x, pWp.y - 20))
  for (let t = 0; t < 45; t++) {
    stepN(1)
    if (firstBothFrame >= 0) break
  }
  if (firstBothFrame < 0) {
    // Walk toward the center of the Def=823 preset bbox as fallback.
    const cx = Math.round(def823Rooms.reduce((s, r) => s + r.subX + r.subW / 2, 0) / def823Rooms.length)
    const cy = Math.round(def823Rooms.reduce((s, r) => s + r.subY + r.subH / 2, 0) / def823Rooms.length)
    driver.walkTo(cx, cy, { maxFrames: 200, arrivalRadius: 16 })
    observe()
  }
  if (seen392.size === 0 || seen393.size === 0) {
    throw new Error(`${name}: missing windows in TS kernel (392=${seen392.size}, 393=${seen393.size})`)
  }

  // Settle 25 frames after both 392 and 393 spawn (keep player clean, safe, compact).
  stepN(25)

  const bundle = exportPlayRecording113c(driver.adapter, {
    name,
    description: title,
  })
  const pEnd = readPlayerState(driver.adapter)
  const note = `wp=(${pWp.x},${pWp.y}) end=(${pEnd.x},${pEnd.y}) hp=${pEnd.hp}/${pEnd.maxHp} firstBoth=F${firstBothFrame} 392=${seen392.size} 393=${seen393.size}`
  return { bundle, note }
}

const CELLS: readonly T2MonstersBCell[] = [
  {
    name: 'k9-t2-flyingscimitar-l133',
    title: 'Hell L133 Matron\'s Den: 234:flyingscimitar + MonAI 47',
    issue: 2123,
    destLevel: 133,
    requiredClasses: [234],
    record: recordFlyingScimitarL133,
  },
  {
    name: 'k9-t2-a4-windows-l106',
    title: 'Normal L106 City of the Damned: 392:window1 + 393:window2',
    issue: 2123,
    destLevel: 106,
    requiredClasses: [392, 393],
    record: recordA4WindowsL106,
  },
]

function ensureOracleBinaries(): void {
  const oracleRoot =
    process.env.D2_ORACLE_ROOT !== undefined && process.env.D2_ORACLE_ROOT.length > 0
      ? resolve(process.env.D2_ORACLE_ROOT)
      : join(homedir(), '.local', 'opt', 'd2oracle')
  const buildDir =
    process.env.ORACLE_BUILD !== undefined && process.env.ORACLE_BUILD.length > 0
      ? process.env.ORACLE_BUILD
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
      throw new Error(
        `Oracle build failed for ${script} (rc=${String(res.status)}): ${res.stderr.trim().slice(-600)}`,
      )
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
  const cellScratch = mkdtempSync(join(scratchParent, `k9-t2b-${name}-`))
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
    if (gzBytes[3] !== 0 || gzBytes[4] !== 0 || gzBytes[5] !== 0 || gzBytes[6] !== 0 || gzBytes[7] !== 0) {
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
    if (typeof row.frame !== 'number' || row.frame < 3) continue
    if (Array.isArray(row.t0)) {
      for (const p of row.t0) {
        if (Array.isArray(p) && typeof p[7] === 'number' && p[7] > 0) levels.add(p[7] | 0)
      }
    }
    if (Array.isArray(row.t1)) {
      for (const m of row.t1) {
        if (Array.isArray(m) && typeof m[0] === 'number' && typeof m[1] === 'number') {
          const cid = m[1] | 0
          let set = t1Classes.get(cid)
          if (!set) {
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
  let concurrency = 2
  let dumpFailDir = ''
  const only = new Set<string>()
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!
    if (a === '--dry-run-ts') dryRunTs = true
    else if (a === '--allow-diverged') allowDiverged = true
    else if (a === '--concurrency') concurrency = Math.max(1, Math.min(2, Number(args[++i] ?? '2')))
    else if (a === '--dump-fail-dir') dumpFailDir = args[++i] ?? ''
    else if (a === '--only') {
      for (const s of (args[++i] ?? '').split(',').map((x) => x.trim()).filter((x) => x.length > 0)) {
        only.add(s)
      }
    } else {
      throw new Error(`Unknown flag: ${a}`)
    }
  }

  const selected = only.size > 0 ? CELLS.filter((c) => only.has(c.name)) : [...CELLS]
  if (selected.length === 0) throw new Error('No cells matched --only')

  const mapService = await loadMapServiceFromDir(TILES_DIR)
  const resolveAreaBootstrap = createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))

  const recorded: Array<{
    readonly cell: T2MonstersBCell
    readonly bundle: PlayRecordingBundle113c
  }> = []
  for (const cell of selected) {
    const t0 = Date.now()
    const { bundle, note } = cell.record(resolveAreaBootstrap)
    const selfRep = replayPlayRecording113c(bundle, { resolveAreaBootstrap })
    if (selfRep.firstMismatch !== null) {
      throw new Error(`${cell.name}: TS self-replay mismatch: ${JSON.stringify(selfRep.firstMismatch)}`)
    }
    console.log(
      `${LOG} [TS OK ${Date.now() - t0}ms] ${cell.name}: F=${bundle.scenario.frames} in=${bundle.scenario.inputs.length} ${note}`,
    )
    recorded.push({ cell, bundle })
  }

  if (dryRunTs) {
    console.log(`${LOG} --dry-run-ts PASS (${recorded.length} cells)`)
    return
  }

  ensureOracleBinaries()
  const scratchParent = mkdtempSync(join(tmpdir(), 'k9-t2-monsters-b-'))
  let anyFailed = false
  try {
    let nextIdx = 0
    const results = new Array<{
      readonly cell: T2MonstersBCell
      readonly bundle: PlayRecordingBundle113c
      readonly oracleText: string
      readonly gzBytes: Buffer
    }>(recorded.length)

    const workers = Array.from({ length: Math.min(concurrency, recorded.length) }, async () => {
      while (true) {
        const idx = nextIdx++
        if (idx >= recorded.length) break
        const item = recorded[idx]!
        const t0 = Date.now()
        const { oracleText, gzBytes } = await runWineOracle(item.cell.name, item.bundle, scratchParent)
        console.log(
          `${LOG} [DLL DONE ${Date.now() - t0}ms] ${item.cell.name}: raw=${oracleText.length}B gz=${gzBytes.byteLength}B`,
        )
        results[idx] = { ...item, oracleText, gzBytes }
      }
    })
    await Promise.all(workers)

    for (const r of results) {
      const probe = createUnitStateProbe(r.oracleText)
      const rep = replayPlayRecording113c(r.bundle, {
        resolveAreaBootstrap,
        onBeforeReplay: probe.onBeforeReplay,
        onFrame: probe.onFrame,
        onAfterReplay: probe.onAfterReplay,
      })
      const stateDiv = probe.finish()
      const cmp = compareOracleWithRecording(r.oracleText, rep.replayed.d2cap, r.bundle.scenario.frames, {
        expectedQueue0: oracleQueue0InputsFromScenario(r.bundle.scenario),
      })
      const viols = strictLockstepViolations(cmp)
      const obs = inspectTrace(r.oracleText)
      const firstPkt = cmp.firstDivergence === null ? null : cmp.firstDivergence.frame
      const firstState = stateDiv === null ? null : stateDiv.frame
      const reqReport = r.cell.requiredClasses
        .map((c) => `${c}:t1=${obs.t1Classes.get(c)?.size ?? 0}/ac=${obs.acClasses.has(c) ? 'Y' : 'N'}`)
        .join(' ')
      const missingCls = r.cell.requiredClasses.filter((c) => !obs.t1Classes.has(c))
      const passed =
        obs.s2cOutOfFrame &&
        firstPkt === null &&
        firstState === null &&
        viols.length === 0 &&
        obs.overflowRows === 0 &&
        obs.unknownF2PreOps.length === 0 &&
        obs.levels.has(r.cell.destLevel) &&
        missingCls.length === 0

      console.log(
        `${LOG} [${passed ? 'PASS' : 'FAIL'}] ${r.cell.name}: oof=${obs.s2cOutOfFrame} match=${cmp.matchingFrames}/${cmp.framesCompared} pktDiv=${firstPkt === null ? 'none' : `F${firstPkt}`} stateDiv=${firstState === null ? 'none' : `F${firstState}`} viols=${viols.length} ovf=${obs.overflowRows} unkF2Pre=[${obs.unknownF2PreOps.join(',')}] joinSync=${cmp.joinSyncMatches} req=[${reqReport}]`,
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
        anyFailed = true
        if (dumpFailDir) {
          mkdirSync(dumpFailDir, { recursive: true })
          writeFileSync(join(dumpFailDir, `${r.cell.name}.dll-trace.ndjson`), r.oracleText, 'utf8')
          writeFileSync(
            join(dumpFailDir, `${r.cell.name}.d2play.json`),
            JSON.stringify({ ...r.bundle, d2cap: rep.replayed.d2cap }),
            'utf8',
          )
          console.log(`${LOG}   dumped failed trace to ${dumpFailDir}`)
        }
        if (!allowDiverged) continue
      }

      const bundlePath = join(BOT_PLAY_RECORDINGS_DIR, `${r.cell.name}.d2play.json`)
      const tracePath = join(BOT_PLAY_RECORDINGS_DIR, `${r.cell.name}.dll-trace.ndjson.gz`)
      writeFileAtomic(bundlePath, JSON.stringify({ ...r.bundle, d2cap: rep.replayed.d2cap }))
      writeFileAtomic(tracePath, r.gzBytes)
      const entry: PlayRecordingManifestEntry = {
        name: r.cell.name,
        issue: r.cell.issue,
        frames: r.bundle.scenario.frames,
        inputs: r.bundle.scenario.inputs.length,
        dllFramesCompared: cmp.framesCompared,
        dllMatchingFrames: cmp.matchingFrames,
        dllFirstDivergence: firstPkt,
        dllFirstStateDivergence: firstState,
        outcome: computePlayRecordingOutcome(firstPkt, firstState),
        cellId: r.cell.name,
        group: 'K9-LONG',
      }
      upsertPlayRecordingManifestEntry(BOT_PLAY_RECORDINGS_DIR, entry)
      console.log(`${LOG}   committed ${r.cell.name} (group=K9-LONG, issue=${r.cell.issue})`)
    }
  } finally {
    rmSync(scratchParent, { recursive: true, force: true })
  }

  if (anyFailed && !allowDiverged) {
    process.exit(1)
  }
}

main().catch((err: unknown) => {
  console.error(err)
  process.exit(1)
})
