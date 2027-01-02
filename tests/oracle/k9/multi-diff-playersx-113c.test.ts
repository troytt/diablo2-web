/**
 * `#2103` (`[K9-9]`) — Multi-Difficulty (`difficulty=1,2`), `/players 2..8` Scaling,
 * 8 Nightmare/Hell Prerequisite Saves, and Scenario Forwarding Regression Suite.
 *
 * Verifies:
 * 1. `buildOracleScenarioJson()` forwards `playersX` and `difficulty` cleanly.
 * 2. `run-headless-oracle.sh` rejects invalid `playersX` (`0`, `9`, `-1`, `"4"`) fail-closed before Wine.
 * 3. Exact 1.13c `/players 2..8` formulas & live TS kernel + committed zero-divergence real-DLL trace
 *    parity (`k9-diff-players4-scaling` & `k9-diff-players8-scaling` vs `playersX=1` on identical seed/save):
 *    - Monster HP scaling: `+150%` (`2.5x`) at `/players 4`, `+350%` (`4.5x`) at `/players 8`;
 *    - Monster XP scaling: `+150%` at `/players 4`, `+350%` at `/players 8`;
 *    - `stat 100` (`monster_playercount`) equals `4` under `/players 4` and `8` under `/players 8`;
 *    - Unpartied `NoDrop` exponent `dropN = 1 + floor((effectivePlayers - 1) / 2)` (`2` at `/players 4`, `4` at `/players 8`).
 * 4. All 8 committed Nightmare/Hell prerequisite `.d2s` saves under `tests/fixtures/oracle/saves/k9/`
 *    match `k9-diff-prereq-specs.json` and boot cleanly at their target `difficulty` (`1` or `2`).
 * 5. Both Nightmare (`k9-diff-nm-boot-sanity`) and Hell (`k9-diff-hell-boot-sanity`) committed
 *    OOF recordings pass strict zero-divergence lockstep comparison against real 1.13c `D2Game.dll`.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { beforeAll, describe, expect, it } from 'vitest'
import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import {
  STATLIST_GetUnitStat113c,
  STATLIST_SetUnitStat113c,
} from '../../../src/server/common/statlist.ts'
import { SUNIT_GetServerUnit113c } from '../../../src/server/game/game-strc.ts'
import { evaluateTcdropVector113c } from '../../../src/server/game/k2-d2tv-evaluators-113c.ts'
import { ITEMS_ChooseTreasureClassAndDrop_6FC32380_113c } from '../../../src/server/game/k2-real-itemdrop-113c.ts'
import {
  GAME_GetEffectivePlayerCount113c,
  MONSTER_GetDifficultyAndPlayerBonus113c,
  MONSTER_GetPlayerCountExpBonusPct113c,
  MONSTER_GetPlayerCountHpBonusPct113c,
} from '../../../src/server/game/regpop-spawn-113c.ts'
import { DATATBLS_GetTreasureClassExRecordFromIdAndLevel113c } from '../../../src/server/tables/monster-tbls-113c.ts'
import {
  getDefault113cItemDataTables,
  readD2sSave113c,
  verifyD2sChecksum,
  type LocalAreaBootstrapResolver,
} from '../../../src/netproto/index.ts'
import {
  LocalKernelD2gsAdapter113c,
  PlayRecorder113c,
  exportPlayRecording113c,
  parsePlayRecordingBundle113c,
  type PlayRecordingBundle113c,
} from '../../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'
import { BotDriver, distSq, readActiveUnits, readGeneratedLevelRooms } from '../../../tools/oracle/bot/index.ts'
import {
  assertSaveMatchesSpecPostWriteback,
  buildHeadlessVerificationRecording,
  normalizeQuestWordForLoad113c,
  requireWaypointIndexForAreaId113c,
  validatePrereqSaveSpecFile,
} from '../../../tools/oracle/build-prereq-save.ts'
import {
  buildOracleScenarioJson,
  compareOracleWithRecording,
  oracleQueue0InputsFromScenario,
  strictLockstepViolations,
} from '../../../tools/oracle/import-play-recording.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const TILES_PACK_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')
const BASE_SORC_SAVE = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/sorceress-l40-elemental.d2s')
const K9_DIFF_SPECS_PATH = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k9/k9-diff-prereq-specs.json')
const BOT_REC_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/play/bot-recordings')

const EXPECTED_K9_DIFF_SAVES: readonly string[] = [
  'tests/fixtures/oracle/saves/k9/k9-nm-sorc-a1-a5.d2s',
  'tests/fixtures/oracle/saves/k9/k9-hell-sorc-a1-a5.d2s',
  'tests/fixtures/oracle/saves/k9/k9-hell-pal-uber-ready.d2s',
  'tests/fixtures/oracle/saves/k9/k9-hell-nec-curses.d2s',
  'tests/fixtures/oracle/saves/k9/k9-nm-a4-hellforge.d2s',
  'tests/fixtures/oracle/saves/k9/k9-hell-a4-hellforge.d2s',
  'tests/fixtures/oracle/saves/k9/k9-nm-a5-guests.d2s',
  'tests/fixtures/oracle/saves/k9/k9-hell-a5-guests.d2s',
]

interface OracleTraceMonsterRow {
  readonly frame?: number | undefined
  readonly t0?: readonly (readonly number[])[] | undefined
  readonly t1?: readonly (readonly number[])[] | undefined
  readonly s2cPre?: readonly string[] | undefined
  readonly s2c?: readonly string[] | undefined
  readonly s2cPost?: readonly string[] | undefined
}

describe('[#2103] Multi-difficulty oracle infra, /players 2..8 scaling & 8 NM/Hell saves', () => {
  const tables = getDefault113cItemDataTables()
  const baseSorcBytes = new Uint8Array(readFileSync(BASE_SORC_SAVE))
  let resolveAreaBootstrap: LocalAreaBootstrapResolver

  beforeAll(async () => {
    const mapService = await loadMapServiceFromDir(TILES_PACK_DIR)
    resolveAreaBootstrap = createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))
  }, 60_000)

  it('forwards playersX and difficulty cleanly in buildOracleScenarioJson() and rejects invalid playersX in run-headless-oracle.sh', () => {
    const mkDummyBundle = (difficulty: 0 | 1 | 2, playersX?: number): PlayRecordingBundle113c => {
      const recorder = new PlayRecorder113c()
      const adapter = new LocalKernelD2gsAdapter113c({
        charName: 'Oracle',
        d2s: baseSorcBytes,
        difficulty,
        mapSeed: 12345,
        playersX: playersX ?? 1,
        playRecorder: recorder,
        resolveAreaBootstrap,
        tables,
      })
      adapter.bridge.stepFrame()
      adapter.bridge.stepFrame()
      return exportPlayRecording113c(adapter, { name: 'scenario-fwd-unit' })
    }

    const scnP4 = buildOracleScenarioJson(mkDummyBundle(0, 4), 'test-p4', BASE_SORC_SAVE)
    expect(scnP4.difficulty).toBe(0)
    expect(scnP4.playersX).toBe(4)

    const scnHellP8 = buildOracleScenarioJson(mkDummyBundle(2, 8), 'test-hell-p8', BASE_SORC_SAVE)
    expect(scnHellP8.difficulty).toBe(2)
    expect(scnHellP8.playersX).toBe(8)

    const scnDefault = buildOracleScenarioJson(mkDummyBundle(0, undefined), 'test-default', BASE_SORC_SAVE)
    expect(scnDefault.playersX).toBe(1)

    // Verify run-headless-oracle.sh fails closed before Wine on invalid playersX values.
    const tmpDir = mkdtempSync(join(tmpdir(), 'headless-playersx-reject-'))
    try {
      for (const badPlayers of [0, 9, -1, '4', true]) {
        const scnPath = join(tmpDir, `bad-${String(badPlayers)}.json`)
        const outPath = join(tmpDir, `out-${String(badPlayers)}.ndjson`)
        writeFileSync(
          scnPath,
          JSON.stringify({
            name: 'bad-players',
            seed: 12345,
            save: BASE_SORC_SAVE,
            difficulty: 0,
            playersX: badPlayers,
            frames: 5,
            inputs: [],
          }),
          'utf8',
        )
        const proc = spawnSync(
          'bash',
          [resolve(REPO_ROOT, 'tools/oracle/run-headless-oracle.sh'), scnPath, outPath],
          { cwd: REPO_ROOT, encoding: 'utf8' },
        )
        expect(proc.status).not.toBe(0)
        expect(proc.stderr).toMatch(/invalid playersX/)
        expect(existsSync(outPath)).toBe(false)
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('verifies exact 1.13c /players 1..8 HP, XP, stat 100, and unpartied NoDrop exponent scaling in live kernel and committed real-DLL traces', () => {
    // 1. Verify exact 1.13c `.rdata 0x6FD1B614 / 0x6FD1B5F0` bonus tables & real kernel NoDrop
    //    exponent (`D2Game:0x6FC324B5` via `evaluateTcdropVector113c` + `ITEMS_ChooseTreasureClassAndDrop_6FC32380_113c`).
    const expectedBonusPct = [0, 0, 50, 100, 150, 200, 250, 300, 350]
    const probeAdapter = new LocalKernelD2gsAdapter113c({
      charName: 'Oracle',
      d2s: baseSorcBytes,
      difficulty: 0,
      mapSeed: 12345,
      playersX: 1,
      resolveAreaBootstrap,
      tables,
    })
    probeAdapter.bridge.stepFrame()
    const pm = probeAdapter.bridge.m
    const pGameProbe = probeAdapter.bridge.pGame
    const pPlayerProbe = probeAdapter.handle.getPlayerPtr()
    for (let n = 1; n <= 8; n++) {
      expect(MONSTER_GetPlayerCountHpBonusPct113c(pm, n)).toBe(expectedBonusPct[n])
      expect(MONSTER_GetPlayerCountExpBonusPct113c(pm, n)).toBe(expectedBonusPct[n])
    }

    // Locate a real 1.13c TreasureClassEx record with Picks=1 and non-zero NoDrop & Prob, and verify
    // both `evaluateTcdropVector113c` (`rootEffectiveNoDrop` for dropN=1..4) and live
    // `ITEMS_ChooseTreasureClassAndDrop_6FC32380_113c` step curve `(1==2) < (3==4) < (5==6) < (7==8)`.
    let tcId = -1
    let tcPtr = 0
    let rawNoDrop = 0
    let tcProb = 0
    for (let id = 1; id < 2000; id++) {
      const ptr = DATATBLS_GetTreasureClassExRecordFromIdAndLevel113c(pm, id, 0) >>> 0
      if (ptr === 0) continue
      const picks = pm.u32((ptr + 0x10) >>> 0) | 0
      const nd = pm.u32((ptr + 0x14) >>> 0) | 0
      const pr = pm.u32((ptr + 0x0c) >>> 0) | 0
      if (picks === 1 && nd >= 20 && pr >= 10) {
        tcId = id
        tcPtr = ptr
        rawNoDrop = nd
        tcProb = pr
        break
      }
    }
    expect(tcId).toBeGreaterThan(0)
    for (const dropN of [1, 2, 3, 4] as const) {
      const vec = evaluateTcdropVector113c(pm, {
        tcId,
        monsterLevel: 1,
        difficulty: 0,
        mfBonus: 0,
        bExpansion: 1,
        bSkipNoDrop: 0,
        nPartyFactor: dropN,
        maxDrops: 6,
        initSeedLo: 0x12345678,
        initSeedHi: 666,
      })
      const p = rawNoDrop / (rawNoDrop + tcProb)
      const pn = Math.pow(p, dropN)
      const expectedEffNoDrop = dropN === 1 ? rawNoDrop : Math.trunc((pn / (1 - pn)) * tcProb)
      expect(vec.rootEffectiveNoDrop).toBe(expectedEffNoDrop)
    }
    const probeMon = readActiveUnits(probeAdapter).monsters[0]!
    const pDropperProbe = SUNIT_GetServerUnit113c(pm, pGameProbe, 1, probeMon.unitId)
    expect(pDropperProbe).not.toBe(0)
    const pOutDropItems = pm.alloc(6 * 4)
    const pOutDropCount = pm.alloc(4)
    const dropCountsByPx: Record<number, number> = {}
    for (let px = 1; px <= 8; px++) {
      probeAdapter.bridge.setPlayersX(px)
      STATLIST_SetUnitStat113c(pm, pDropperProbe, 100, px, 0)
      let totalDrops = 0
      for (let s = 1; s <= 150; s++) {
        pm.setU32((pDropperProbe + 0x20) >>> 0, (s * 2654435761) >>> 0)
        pm.setU32((pDropperProbe + 0x24) >>> 0, 666)
        pm.setU32(pOutDropCount, 0)
        ITEMS_ChooseTreasureClassAndDrop_6FC32380_113c(
          pm,
          pGameProbe,
          pDropperProbe,
          pPlayerProbe,
          tcPtr,
          0,
          1,
          0,
          pOutDropItems,
          pOutDropCount,
          6,
        )
        totalDrops += pm.u32(pOutDropCount)
      }
      dropCountsByPx[px] = totalDrops
    }
    expect(dropCountsByPx[1]).toBe(dropCountsByPx[2])
    expect(dropCountsByPx[3]).toBe(dropCountsByPx[4])
    expect(dropCountsByPx[5]).toBe(dropCountsByPx[6])
    expect(dropCountsByPx[7]).toBe(dropCountsByPx[8])
    expect(dropCountsByPx[1]!).toBeLessThan(dropCountsByPx[3]!)
    expect(dropCountsByPx[3]!).toBeLessThan(dropCountsByPx[5]!)
    expect(dropCountsByPx[5]!).toBeLessThan(dropCountsByPx[7]!)

    // 2. Compare identical Blood Moor spawn under playersX = 1, 4, 8 on same seed=12345 & base save.
    const spawnBloodMoorStats = (playersX: 1 | 4 | 8) => {
      const driver = BotDriver.create({
        d2s: baseSorcBytes,
        mapSeed: 12345,
        difficulty: 0,
        playersX,
        resolveAreaBootstrap,
        maxFrames: 1200,
      })
      driver.stepFrames(3)
      const entered = driver.navigateToAdjacentOutdoorLevel(2, {
        maxFrames: 900,
        engageBlockingMonsters: false,
      })
      expect(entered).toBe(true)
      expect(driver.currentAreaId).toBe(2)

      const activeL2Hostiles = () =>
        readActiveUnits(driver.adapter).monsters.filter(
          (u) => u.levelId === 2 && u.isHostile && !u.isDead && u.maxHp > 0,
        )
      // Walk into Blood Moor rooms using the same nearest-unvisited-room greedy loop as `record-k9-diff.ts`
      // (`findOrWalkToHostile`) until the first hostile pack activates (exact frame-293 entry pack:
      // identical walk prefix before combat!), snapshot `entryUnitIds`, then keep walking until >= 8 hostiles.
      const entryUnitIds = new Set<number>()
      const visitedRooms = new Set<number>()
      const allRooms = readGeneratedLevelRooms(driver.adapter, 2)
      for (let step = 0; step < allRooms.length; step++) {
        if (entryUnitIds.size > 0 && activeL2Hostiles().length >= 8) break
        const plr = driver.observePlayer()
        const nextRoom = allRooms
          .filter((r) => !visitedRooms.has(r.roomExPtr))
          .sort(
            (a, b) =>
              distSq(plr.x, plr.y, a.subX + (a.subW >> 1), a.subY + (a.subH >> 1)) -
              distSq(plr.x, plr.y, b.subX + (b.subW >> 1), b.subY + (b.subH >> 1)),
          )[0]
        if (nextRoom === undefined) break
        visitedRooms.add(nextRoom.roomExPtr)
        if (entryUnitIds.size === 0) {
          driver.walkTo(nextRoom.subX + (nextRoom.subW >> 1), nextRoom.subY + (nextRoom.subH >> 1), {
            arrivalRadius: 8,
            maxFrames: 160,
            engageBlockingMonsters: false,
            stopWhen: () => activeL2Hostiles().length > 0,
          })
          for (const u of activeL2Hostiles()) entryUnitIds.add(u.unitId)
        } else {
          driver.walkTo(nextRoom.subX + (nextRoom.subW >> 1), nextRoom.subY + (nextRoom.subH >> 1), {
            arrivalRadius: 8,
            maxFrames: 160,
            engageBlockingMonsters: false,
            stopWhen: () => activeL2Hostiles().length >= 8,
          })
        }
      }

      const m = driver.adapter.bridge.m
      const pGame = driver.adapter.bridge.pGame
      expect(GAME_GetEffectivePlayerCount113c(m, pGame)).toBe(playersX)

      const pOutDiff = m.alloc(4)
      const pOutPlr = m.alloc(4)
      const pOutHp = m.alloc(4)
      const pOutExp = m.alloc(4)
      MONSTER_GetDifficultyAndPlayerBonus113c(m, pGame, pOutDiff, pOutPlr, pOutHp, pOutExp)
      expect(m.u32(pOutPlr)).toBe(playersX)
      expect(m.u32(pOutHp)).toBe(expectedBonusPct[playersX])
      expect(m.u32(pOutExp)).toBe(expectedBonusPct[playersX])

      // Read Blood Moor hostile monsters: classId, maxHp, exp (stat 13), monster_playercount (stat 100).
      const monsters = activeL2Hostiles()
      expect(monsters.length).toBeGreaterThanOrEqual(3)
      const byUnitId = new Map<
        number,
        {
          readonly classId: number
          readonly maxHp: number
          readonly exp: number
          readonly stat100: number
          readonly isEntryPack: boolean
        }
      >()
      for (const mon of monsters) {
        const monPtr = SUNIT_GetServerUnit113c(m, pGame, 1, mon.unitId)
        expect(monPtr).not.toBe(0)
        const exp = STATLIST_GetUnitStat113c(m, monPtr, 13, 0) | 0
        const stat100 = STATLIST_GetUnitStat113c(m, monPtr, 100, 0) | 0
        byUnitId.set(mon.unitId, {
          classId: mon.classId,
          maxHp: mon.maxHp,
          exp,
          stat100,
          isEntryPack: entryUnitIds.has(mon.unitId),
        })
      }
      return byUnitId
    }

    const p1Mons = spawnBloodMoorStats(1)
    const p4Mons = spawnBloodMoorStats(4)
    const p8Mons = spawnBloodMoorStats(8)

    let comparedP4 = 0
    let comparedP8 = 0
    for (const [uid, base] of p1Mons.entries()) {
      const m4 = p4Mons.get(uid)
      if (m4 !== undefined && m4.classId === base.classId) {
        expect(m4.stat100).toBe(4)
        // Exact integer floor(baseHp * (100 + 150) / 100) within 1 fixed-point rounding step.
        expect(Math.abs(m4.maxHp - Math.floor((base.maxHp * 250) / 100))).toBeLessThanOrEqual(2)
        if (base.exp > 0) {
          expect(Math.abs(m4.exp - Math.floor((base.exp * 250) / 100))).toBeLessThanOrEqual(2)
        }
        comparedP4++
      }
      const m8 = p8Mons.get(uid)
      if (m8 !== undefined && m8.classId === base.classId) {
        expect(m8.stat100).toBe(8)
        expect(Math.abs(m8.maxHp - Math.floor((base.maxHp * 450) / 100))).toBeLessThanOrEqual(2)
        if (base.exp > 0) {
          expect(Math.abs(m8.exp - Math.floor((base.exp * 450) / 100))).toBeLessThanOrEqual(2)
        }
        comparedP8++
      }
    }
    expect(comparedP4).toBeGreaterThanOrEqual(3)
    expect(comparedP8).toBeGreaterThanOrEqual(3)

    // 3. Verify committed real-DLL zero-divergence traces for /players 4 and /players 8!
    const traceMonsByPlayers = new Map<
      4 | 8,
      Map<number, { readonly classId: number; readonly maxHp: number }>
    >()
    const traceSummaryByPlayers = new Map<
      4 | 8,
      { readonly expDelta: number; readonly xpPacketCount: number; readonly groundDropCount: number }
    >()
    for (const [recName, expectedPlayers] of [
      ['k9-diff-players4-scaling', 4],
      ['k9-diff-players8-scaling', 8],
    ] as const) {
      const bundlePath = resolve(BOT_REC_DIR, `${recName}.d2play.json`)
      const tracePath = resolve(BOT_REC_DIR, `${recName}.dll-trace.ndjson.gz`)
      expect(existsSync(bundlePath), `missing ${bundlePath}`).toBe(true)
      expect(existsSync(tracePath), `missing ${tracePath}`).toBe(true)

      const bundle = parsePlayRecordingBundle113c(JSON.parse(readFileSync(bundlePath, 'utf8')))
      expect(bundle.scenario.difficulty).toBe(0)
      expect(bundle.scenario.playersX).toBe(expectedPlayers)

      const oracleText = gunzipSync(readFileSync(tracePath)).toString('utf8')
      const cmp = compareOracleWithRecording(oracleText, bundle.d2cap, bundle.scenario.frames, {
        expectedQueue0: oracleQueue0InputsFromScenario(bundle.scenario),
      })
      expect(cmp.s2cOutOfFrame).toBe(true)
      expect(cmp.firstDivergence).toBeNull()
      expect(strictLockstepViolations(cmp)).toEqual([])

      // Verify real DLL trace observed scaled-HP monsters in Blood Moor (level 2) matching
      // live `/players 4` (`2.5x`) and `/players 8` (`4.5x`) HP scaling, real kills (mode 12),
      // real XP gains (`t0` stat 13 & `S2C 0x1A`), and real ground drops (`S2C 0x9C` action `0x00`).
      const lines = oracleText.split('\n').filter((l) => l.trim().length > 0)
      const traceHeader = JSON.parse(lines[0]!) as { readonly statIds?: readonly number[] }
      const maxHpStatIdx = (traceHeader.statIds ?? []).indexOf(7)
      const expStatIdx = (traceHeader.statIds ?? []).indexOf(13)
      expect(maxHpStatIdx).toBeGreaterThanOrEqual(0)
      expect(expStatIdx).toBeGreaterThanOrEqual(0)
      const maxHpCol = 8 + maxHpStatIdx
      const expCol = 8 + expStatIdx
      const killedMonsterIds = new Set<number>()
      const traceMonByUnitId = new Map<number, { readonly classId: number; readonly maxHp: number }>()
      let firstPlayerExp: number | null = null
      let lastPlayerExp = 0
      let xpPacketCount = 0
      let groundDropCount = 0
      for (let i = 1; i < lines.length; i++) {
        const row = JSON.parse(lines[i]!) as OracleTraceMonsterRow
        if (row.t0 !== undefined && row.t0.length > 0) {
          const curExp = row.t0[0]![expCol] ?? 0
          if (firstPlayerExp === null) firstPlayerExp = curExp
          lastPlayerExp = curExp
        }
        for (const pkt of [...(row.s2cPre ?? []), ...(row.s2c ?? []), ...(row.s2cPost ?? [])]) {
          if (pkt.startsWith('1a')) xpPacketCount++
          else if (pkt.startsWith('9c00')) groundDropCount++
        }
        if (row.t1 === undefined) continue
        for (const mon of row.t1) {
          const uid = mon[0]!
          const cls = mon[1]!
          const mode = mon[2]!
          const levelId = mon[7] ?? -1
          const maxHp = mon[maxHpCol] ?? 0
          // Exclude town NPCs (146..155)
          if (cls >= 146 && cls <= 155) continue
          if (levelId === 2 && maxHp > 0 && !traceMonByUnitId.has(uid)) {
            traceMonByUnitId.set(uid, { classId: cls, maxHp })
          }
          if (mode === 12) killedMonsterIds.add(uid)
        }
      }
      expect(killedMonsterIds.size).toBeGreaterThanOrEqual(4)
      expect(traceMonByUnitId.size).toBeGreaterThanOrEqual(3)
      expect(firstPlayerExp).not.toBeNull()
      const expDelta = lastPlayerExp - firstPlayerExp!
      expect(expDelta).toBeGreaterThan(0)
      expect(xpPacketCount).toBeGreaterThanOrEqual(4)
      expect(groundDropCount).toBeGreaterThanOrEqual(5)
      traceMonsByPlayers.set(expectedPlayers, traceMonByUnitId)
      traceSummaryByPlayers.set(expectedPlayers, { expDelta, xpPacketCount, groundDropCount })

      // Cross-check the pre-combat Blood Moor entry pack (`isEntryPack`, identical walk prefix with `p1Mons`)
      // directly against `p1Mons` for exact `2.5x` (`/players 4`) and `4.5x` (`/players 8`) HP scaling.
      const expectedMultPct = expectedPlayers === 4 ? 250 : 450
      let entryMatchedBaseline = 0
      for (const [uid, base] of p1Mons.entries()) {
        if (!base.isEntryPack) continue
        const traceMon = traceMonByUnitId.get(uid)
        if (traceMon !== undefined && traceMon.classId === base.classId) {
          // Real-DLL trace records fixed-point 1/256 HP (`maxHp << 8`), `base.maxHp` is integer HP.
          const traceHpInt = traceMon.maxHp >> 8
          expect(Math.abs(traceHpInt - Math.floor((base.maxHp * expectedMultPct) / 100))).toBeLessThanOrEqual(1)
          entryMatchedBaseline++
        }
      }
      expect(entryMatchedBaseline).toBeGreaterThanOrEqual(3)
    }

    // Cross-check all shared Blood Moor monsters between real-DLL `/players 4` and `/players 8` traces:
    // every shared (uid, classId) monster must correspond to a single integer `baseHp >= 1` satisfying
    // BOTH `floor(baseHp * 250 / 100) === hp4` AND `floor(baseHp * 450 / 100) === hp8` simultaneously!
    const traceP4 = traceMonsByPlayers.get(4)!
    const traceP8 = traceMonsByPlayers.get(8)!
    let crossMatchedTraces = 0
    for (const [uid, m4] of traceP4.entries()) {
      const m8 = traceP8.get(uid)
      if (m8 === undefined || m8.classId !== m4.classId) continue
      const hp4 = m4.maxHp >> 8
      const hp8 = m8.maxHp >> 8
      const baseCandidate = Math.ceil((hp4 * 100) / 250)
      let exactCommonBase = false
      for (let b = Math.max(1, baseCandidate - 1); b <= baseCandidate + 1; b++) {
        if (Math.floor((b * 250) / 100) === hp4 && Math.floor((b * 450) / 100) === hp8) {
          exactCommonBase = true
          break
        }
      }
      expect(
        exactCommonBase,
        `uid=${uid} cls=${m4.classId}: real-DLL p4 hp=${hp4} vs p8 hp=${hp8} did not share exact 2.5x/4.5x integer base`,
      ).toBe(true)
      crossMatchedTraces++
    }
    expect(crossMatchedTraces).toBeGreaterThanOrEqual(15)

    // Verify real-DLL `/players 8` yields higher XP gain and more ground drops than `/players 4`.
    const p4Summary = traceSummaryByPlayers.get(4)!
    const p8Summary = traceSummaryByPlayers.get(8)!
    expect(p4Summary.expDelta).toBe(40)
    expect(p8Summary.expDelta).toBe(92)
    expect(p8Summary.expDelta).toBeGreaterThan(p4Summary.expDelta)
    expect(p4Summary.groundDropCount).toBe(11)
    expect(p8Summary.groundDropCount).toBe(16)
    expect(p8Summary.groundDropCount).toBeGreaterThan(p4Summary.groundDropCount)
  }, 120_000)

  it('commits all 8 NM/Hell prerequisite saves matching k9-diff-prereq-specs.json and booting cleanly at target difficulty', () => {
    const specs = validatePrereqSaveSpecFile(JSON.parse(readFileSync(K9_DIFF_SPECS_PATH, 'utf8')))
    expect(specs.map((s) => s.outPath)).toEqual(EXPECTED_K9_DIFF_SAVES)

    for (let i = 0; i < specs.length; i++) {
      const spec = specs[i]!
      const fullPath = resolve(REPO_ROOT, spec.outPath)
      expect(existsSync(fullPath), `missing committed NM/Hell save ${spec.outPath}`).toBe(true)

      const raw = new Uint8Array(readFileSync(fullPath))
      expect(verifyD2sChecksum(raw)).toBe(true)
      const parsed = readD2sSave113c(raw, tables)
      expect(parsed.activeDifficulty).toBe(spec.difficulty)
      expect(parsed.progression).toBe(spec.progression)
      expect(parsed.statusFlags).toBe(spec.statusFlags)

      const expectedWpIndices = Array.from(
        new Set(spec.unlockWaypointAreaIds.map((id) => requireWaypointIndexForAreaId113c(id))),
      ).sort((a, b) => a - b)

      const expectedQuestWordsNormalized: Record<number, number> = {}
      for (let w = 0; w < 48; w++) expectedQuestWordsNormalized[w] = 0
      for (const [k, v] of Object.entries(spec.questWords)) {
        const wIdx = Number(k)
        expectedQuestWordsNormalized[wIdx] = normalizeQuestWordForLoad113c(wIdx, Number(v))
      }

      assertSaveMatchesSpecPostWriteback(parsed, spec, {
        expectedWaypointIndices: expectedWpIndices,
        expectedQuestWordsNormalized,
      })

      const rec = buildHeadlessVerificationRecording(raw, {
        name: `verify-k9-diff-save-${String(i)}`,
        resolveAreaBootstrap,
        tables,
      })
      expect(rec.bundle.scenario.difficulty).toBe(spec.difficulty)
      expect(rec.ts52Seen).toBe(true)
      expect(rec.tsWaypointIndices).toEqual(expectedWpIndices)
      for (let w = 0; w < 48; w++) {
        expect(rec.tsQuestWords[w]).toBe(expectedQuestWordsNormalized[w])
      }
    }
  }, 180_000)

  it('verifies Nightmare (d=1) and Hell (d=2) committed boot-sanity OOF recordings achieve zero F2/F3 divergence and real combat', () => {
    for (const [recName, expectedDiff] of [
      ['k9-diff-nm-boot-sanity', 1],
      ['k9-diff-hell-boot-sanity', 2],
    ] as const) {
      const bundlePath = resolve(BOT_REC_DIR, `${recName}.d2play.json`)
      const tracePath = resolve(BOT_REC_DIR, `${recName}.dll-trace.ndjson.gz`)
      expect(existsSync(bundlePath), `missing ${bundlePath}`).toBe(true)
      expect(existsSync(tracePath), `missing ${tracePath}`).toBe(true)

      const bundle = parsePlayRecordingBundle113c(JSON.parse(readFileSync(bundlePath, 'utf8')))
      expect(bundle.scenario.difficulty).toBe(expectedDiff)
      expect(bundle.scenario.playersX ?? 1).toBe(1)

      const oracleText = gunzipSync(readFileSync(tracePath)).toString('utf8')
      const cmp = compareOracleWithRecording(oracleText, bundle.d2cap, bundle.scenario.frames, {
        expectedQueue0: oracleQueue0InputsFromScenario(bundle.scenario),
      })
      expect(cmp.s2cOutOfFrame).toBe(true)
      expect(cmp.droppedInvisibleRecordingPackets).toBe(0)
      expect(cmp.firstDivergence).toBeNull()
      expect(cmp.joinSyncMatches).toBe(true)
      expect(strictLockstepViolations(cmp)).toEqual([])

      const lines = oracleText.split('\n').filter((l) => l.trim().length > 0)
      const killedMonsterIds = new Set<number>()
      for (let i = 1; i < lines.length; i++) {
        const row = JSON.parse(lines[i]!) as OracleTraceMonsterRow
        if (row.t1 === undefined) continue
        for (const mon of row.t1) {
          if (mon[1]! >= 146 && mon[1]! <= 155) continue
          if (mon[2] === 12) killedMonsterIds.add(mon[0]!)
        }
      }
      expect(killedMonsterIds.size).toBeGreaterThanOrEqual(3)
    }
  })
})
