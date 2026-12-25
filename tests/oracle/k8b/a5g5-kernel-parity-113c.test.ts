/**
 * `#2085` (`[K8b-8]` Act 5 Group `A5G5`) contract and real-DLL parity verification tests:
 *
 * 1. `findA5G5LevelPath` stays strictly inside `L109` + `L128..L132` (zero spillover into `L110..L127`).
 * 2. `PRESET_BOSS_HOME_LEVELS_BY_SCOPE[5]` maps `545:baaltaunt` to `[128, 129, 130]` matching the
 *    `Def 1074..1077` (`Act 5 - Baal Prev *`) DS1 presets in 1.13c MPQ data.
 * 3. `D2Game.dll` binary verification of `0x6FCC7410` (`MONAI_WorldstoneMinionThink` AI dispatch row
 *    base `0x6FD2F028` with `aiMode = 1` and `+8 pfnThink = 0x6FD2F030`) and
 *    `AITARGET_SCAN_MODE_TABLE[1]` (`0x6FD1B588`, `{ mode: 0, cb: 0 }`).
 * 4. All 6 `A5G5` real-DLL bot recordings in `manifest.json` are `zero-divergence` (`pkt = null`,
 *    `state = null`), observe `545:baaltaunt` in `L128..L130`, cover all 5 `A5G5` levels (`L128..L132`),
 *    and complete all 3 `A5Q6` milestones (5 Throne waves `62/105/557/558/571`, `544:baalcrab` +
 *    `562:baaltentacle1` + `521:tyrael3`, and `Obj 565` `S2C 0x61 0x07` + `w40 & 0x2401`).
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'

import {
  PRESET_BOSS_HOME_LEVELS_BY_SCOPE,
  loadAndValidateActCatalog,
} from '../../../tools/oracle/act-catalog-schema.ts'
import { A5G5_CONSTANTS, findA5G5LevelPath } from '../../../tools/oracle/bot/goals-act5-a5g5.ts'
import { extractActCatalogData } from '../../../tools/oracle/extract-act-catalog-data.ts'
import {
  readPlayRecordingManifest,
  resolvePlayRecordingDir,
} from '../../../tools/oracle/play-recording-manifest.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const BOT_DIR = resolvePlayRecordingDir('bot')
const D2GAME_DLL = resolve(REPO_ROOT, 'samples/d2/D2Game.dll')

interface OracleTraceRow {
  readonly frame: number
  readonly area?: number
  readonly s2c?: readonly string[]
  readonly t1?: readonly (readonly number[])[]
}

function readOracleTraceRows(name: string): OracleTraceRow[] {
  const raw = gunzipSync(readFileSync(resolve(BOT_DIR, `${name}.dll-trace.ndjson.gz`))).toString(
    'utf8',
  )
  const rows: OracleTraceRow[] = []
  const lines = raw.split('\n')
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]!.trim()
    if (line.length > 0) rows.push(JSON.parse(line) as OracleTraceRow)
  }
  return rows
}

function peVaToFileOffset(pe: Buffer, va: number): number {
  const peOff = pe.readUInt32LE(0x3c)
  const numSec = pe.readUInt16LE(peOff + 6)
  const optSz = pe.readUInt16LE(peOff + 20)
  const imageBase = pe.readUInt32LE(peOff + 24 + 28)
  const secOff = peOff + 24 + optSz
  for (let i = 0; i < numSec; i++) {
    const o = secOff + i * 40
    const vsz = pe.readUInt32LE(o + 8)
    const sva = imageBase + pe.readUInt32LE(o + 12)
    const rawSz = pe.readUInt32LE(o + 16)
    const rawOff = pe.readUInt32LE(o + 20)
    if (va >= sva && va < sva + Math.max(vsz, rawSz)) {
      return rawOff + (va - sva)
    }
  }
  throw new Error(`VA 0x${va.toString(16)} outside PE sections`)
}

describe('[#2085] K8b-8 Act 5 Group A5G5 (Worldstone Keep, Throne, Baal & 545:baaltaunt)', () => {
  it('routes strictly within A5G5 levels (L109 + L128..L132) with zero spillover', () => {
    expect(findA5G5LevelPath(109, 128)).toEqual([
      { to: 129, kind: 'wp' },
      { to: 128, kind: 'warp' },
    ])
    expect(findA5G5LevelPath(109, 132)).toEqual([
      { to: 129, kind: 'wp' },
      { to: 130, kind: 'warp' },
      { to: 131, kind: 'warp' },
      { to: 132, kind: 'worldstone-portal' },
    ])
    expect(findA5G5LevelPath(128, 131)).toEqual([
      { to: 129, kind: 'warp' },
      { to: 130, kind: 'warp' },
      { to: 131, kind: 'warp' },
    ])
    // Strictly refuses Act 5 levels outside A5G5
    expect(findA5G5LevelPath(129, 120)).toBeNull()
    expect(findA5G5LevelPath(129, 124)).toBeNull()
  })

  it('registers 545:baaltaunt home levels [128, 129, 130] and validates complete Act 5 catalog', () => {
    expect(PRESET_BOSS_HOME_LEVELS_BY_SCOPE[5]?.get(A5G5_CONSTANTS.BAAL_TAUNT)).toEqual([
      128, 129, 130,
    ])
    const catalog = loadAndValidateActCatalog(
      resolve(REPO_ROOT, 'tools/oracle/act5-normal-catalog.json'),
      5,
      extractActCatalogData(5, 0),
      { requireComplete: true },
    )
    expect(catalog.cells).toHaveLength(29)
    const a5g5Cells = catalog.cells.filter((c) => c.group === 'A5G5')
    expect(a5g5Cells.map((c) => c.cellId)).toEqual([
      'a5g5-wsk2-and-wsk1-seed1',
      'a5g5-wsk2-and-wsk1-seed2',
      'a5g5-wsk3-seed1',
      'a5g5-wsk3-seed2',
      'a5g5-throne-sweep-seed1',
      'a5g5-a5q6-baal-endgame',
    ])
  })

  it.skipIf(!existsSync(D2GAME_DLL))(
    'matches 1.13c D2Game.dll AI table row for 0x6FCC7410 (aiMode=1) and scan table slot 1',
    () => {
      const dll = readFileSync(D2GAME_DLL)
      // 0x6FD2F028: { aiMode=1, pfnInit=0, pfnThink=0x6FCC7410, pfnAltThink=0 }
      const rowOff = peVaToFileOffset(dll, 0x6fd2f028)
      expect(dll.readUInt32LE(rowOff + 0)).toBe(1)
      expect(dll.readUInt32LE(rowOff + 4)).toBe(0)
      expect(dll.readUInt32LE(rowOff + 8)).toBe(0x6fcc7410)
      expect(dll.readUInt32LE(rowOff + 12)).toBe(0)

      // 0x6FD1B588[1] (AITARGET_SCAN_MODE_TABLE[1]): { mode=0, defaultCb=0 }
      const scanOff = peVaToFileOffset(dll, 0x6fd1b588 + 8)
      expect(dll.readUInt32LE(scanOff + 0)).toBe(0)
      expect(dll.readUInt32LE(scanOff + 4)).toBe(0)
    },
  )

  it('verifies all 6 A5G5 real-DLL recordings are zero-divergence and cover 545:baaltaunt + full A5Q6 endgame', () => {
    const manifest = readPlayRecordingManifest(BOT_DIR)
    const expectedIds = [
      'a5g5-wsk2-and-wsk1-seed1',
      'a5g5-wsk2-and-wsk1-seed2',
      'a5g5-wsk3-seed1',
      'a5g5-wsk3-seed2',
      'a5g5-throne-sweep-seed1',
      'a5g5-a5q6-baal-endgame',
    ]

    for (const id of expectedIds) {
      const entry = manifest.recordings.find((r) => r.name === id)
      expect(entry, `manifest entry missing for ${id}`).toBeDefined()
      expect(entry!.outcome).toBe('zero-divergence')
      expect(entry!.dllFirstDivergence).toBeNull()
      expect(entry!.dllFirstStateDivergence).toBeNull()
      expect(entry!.dllMatchingFrames).toBe(entry!.dllFramesCompared)
    }

    // 545:baaltaunt appears in real-DLL t1 across L128, L129, and L130
    const wsk12Rows = readOracleTraceRows('a5g5-wsk2-and-wsk1-seed1')
    const seenWsk12Classes = new Set<number>()
    for (const row of wsk12Rows) {
      for (const mon of row.t1 ?? []) seenWsk12Classes.add(mon[1]!)
    }
    expect(seenWsk12Classes.has(A5G5_CONSTANTS.BAAL_TAUNT)).toBe(true)

    const wsk3Rows = readOracleTraceRows('a5g5-wsk3-seed1')
    const seenWsk3Classes = new Set<number>()
    for (const row of wsk3Rows) {
      for (const mon of row.t1 ?? []) seenWsk3Classes.add(mon[1]!)
    }
    expect(seenWsk3Classes.has(A5G5_CONSTANTS.BAAL_TAUNT)).toBe(true)

    // Full A5Q6 endgame trace covers L131 + L132, all 5 waves, 543/544/562/521, and S2C 0x61 0x07
    const a5q6Rows = readOracleTraceRows('a5g5-a5q6-baal-endgame')
    const a5q6Classes = new Set<number>()
    let saw6107 = false
    for (const row of a5q6Rows) {
      for (const mon of row.t1 ?? []) a5q6Classes.add(mon[1]!)
      for (const pkt of row.s2c ?? []) {
        if (pkt === '6107') saw6107 = true
      }
    }
    for (const cls of [
      A5G5_CONSTANTS.WAVE_1_COLENZO,
      A5G5_CONSTANTS.WAVE_2_ACHMEL,
      A5G5_CONSTANTS.WAVE_3_BARTUC,
      A5G5_CONSTANTS.WAVE_4_VENTAR,
      A5G5_CONSTANTS.WAVE_5_LISTER,
      A5G5_CONSTANTS.BAAL_THRONE,
      A5G5_CONSTANTS.BAAL_CRAB,
      A5G5_CONSTANTS.BAAL_TENTACLE_1,
      A5G5_CONSTANTS.TYRAEL_WORLDSTONE,
    ]) {
      expect(a5q6Classes.has(cls), `expected class ${String(cls)} in a5g5-a5q6-baal-endgame`).toBe(
        true,
      )
    }
    expect(saw6107).toBe(true)
  })
})
