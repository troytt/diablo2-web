/**
 * `#2065` (Milestone #38 Group G6 — Final Act 1 Normal Content Group): focused regression tests
 * pinning every 1.13c kernel, bot goal, and catalog parity fix discovered and verified during G6
 * real-DLL verification:
 *
 * 1. `SUNITDMG_ApplySideEffectsAndKill113c` (`D2Game:0x6FCFCF20` -> `0x6FCFD346..0x6FCFD3A3` ->
 *    `0x6FC98430` `PLAYER_StartModeOnUnit(mode = PLRMODE_DEATH)` -> `0x6FC99E40`
 *    `PLAYER_ProcessPlayerDeathAndPenalties`) + `PLAYER_Event3_RegenTick113c` (`0x6FC99B10`) +
 *    `PLAYER_FinishModeAndResetToNeutral113c` (`0x6FC99850` -> `0x6FC99730`):
 *    - Lethal hits against a live `UNIT_PLAYER` dispatch `PLAYER_StartModeOnUnit(mode = 0)`
 *      (clearing debuff states, emitting `S2C 0x5A` slain + `0x0D` death mode, transitioning to
 *      `PLRMODE_DEATH (0)` and on animation completion to `PLRMODE_DEAD (17)` with corpse spawn).
 *    - `PLAYER_Event3_RegenTick113c` does not resurrect a dying/dead player back to `0x100` (`256`).
 *    - Re-entry guard: lethal hits against a player already in mode `0` or `17` are no-ops.
 *    - Precedence guard (`0x6FCFD1CE..0x6FCFD346`): `RESULTFLAG_BLOCK (0x8010)` takes precedence
 *      over `RESULTFLAG_DEATH (0x02)`.
 * 2. `g6-inner-cloister-cathedral-cata1` (`seed=12355`):
 *    - Visits all target levels `[32, 33, 34]`, spawns all 8 expected monster classes
 *      `[11, 22, 39, 61, 141, 163, 276, 388]` (including L32-exclusive `163:cr_archer4` for 56/56
 *      Act 1 `Levels.txt` coverage), and proves UID-bound Bone Ash (`276:skmage_pois3`) combat and
 *      death (`S2C 0x69` mode `0x08` + `0x09`) in the committed zero-divergence real-DLL trace.
 * 3. `g6-a1q6-andariel-and-act2` (`seed=12345`):
 *    - Proves full UID-bound `A1Q6` Sisters to the Slaughter + Warriv Act 2 travel chain in the
 *      committed zero-divergence real-DLL trace: Catacombs L2–L4 (`35..37`), Andariel (`156`)
 *      death (`S2C 0x69` `0x08`/`0x09`), first-kill sound (`2c00010000002100`) & item drops,
 *      400+ frame death sequence (`nSignedTicks === 10` auto town portal `51...3b00` &
 *      `nSignedTicks === 12` alert `5d0600030000`), portal return to L1, Warriv (`155`) talk
 *      (`C2S 0x31` `0xB7`), Warriv travel east (`C2S 0x38` opt `0`), `S2C 0x03(act=1, areaId=40)`
 *      + `S2C 0x61(02)`, Lut Gholein (`L40`) arrival, and strictly ordered `S2C 0x28` milestones
 *      (`word 6 & 0x2002` < `word 6 & 0x2001` < `word 7 & 0x2001`).
 * 4. Live bot goal execution for `g6-a1q6-andariel-and-act2` completes all 3 milestones and arrives
 *    in `L40` Lut Gholein with `notes === []`.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import {
  STATES_CheckState113c,
  STATLIST_GetUnitStat113c,
  STATLIST_SetUnitStat113c,
} from '../../../src/d2kern-113c/common/statlist.ts'
import {
  SUNITDMG_ApplyDamage113c,
  SUNITDMG_ApplyPoisonEffect113c,
  SUNITDMG_ApplySideEffectsAndKill113c,
} from '../../../src/d2kern-113c/game/k2-real-s2c-combat-113c.ts'
import {
  PLAYER_Event3_RegenTick113c,
  ensureKernelRuntimeHooksRegistered113c,
} from '../../../src/d2kern-113c/game/replay-kernel-113c.ts'
import {
  D2DamageStrc,
  D2DamageStrc_SIZE,
  D2UnitStrc,
} from '../../../src/d2kern-113c/mem/layout.generated.ts'
import { getDefault113cItemDataTables } from '../../../src/netproto/index.ts'
import {
  LocalKernelD2gsAdapter113c,
  PlayRecorder113c,
  exportPlayRecording113c,
} from '../../../src/server/index.ts'
import { createAreaBootstrapResolver } from '../../../src/server/world/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'
import { loadAndValidateAct1Catalog } from '../../../tools/oracle/act1-catalog-schema.ts'
import {
  ACT1_NPC_AND_BOSS_IDS,
  BotDriver,
  readPlayerQuestWord,
  runAct1CatalogGoal,
} from '../../../tools/oracle/bot/index.ts'

const REPO_ROOT = resolve(import.meta.dirname, '../../..')

function u32ToLeHex(v: number): string {
  const b0 = (v & 0xff).toString(16).padStart(2, '0')
  const b1 = ((v >>> 8) & 0xff).toString(16).padStart(2, '0')
  const b2 = ((v >>> 16) & 0xff).toString(16).padStart(2, '0')
  const b3 = ((v >>> 24) & 0xff).toString(16).padStart(2, '0')
  return `${b0}${b1}${b2}${b3}`
}

function readQuestWordFromS2c28Hex(pktHex: string, wordIdx: number): number {
  const off = (7 + wordIdx * 2) * 2
  const lo = Number.parseInt(pktHex.slice(off, off + 2), 16)
  const hi = Number.parseInt(pktHex.slice(off + 2, off + 4), 16)
  return (lo | (hi << 8)) & 0xffff
}

function extractS2cHexPacketsFromD2cap(d2capText: string): string[] {
  const out: string[] = []
  for (const rawLine of d2capText.split('\n')) {
    const line = rawLine.trim()
    if (line.length === 0) continue
    const rec = JSON.parse(line) as { dir?: string; hex?: string }
    if (rec.dir !== 's2c' || typeof rec.hex !== 'string') continue
    if (rec.hex.length >= 2) out.push(rec.hex.toLowerCase())
  }
  return out
}

describe('[#2065] G6 kernel, bot & catalog parity regressions (100% Act 1 Normal)', () => {
  it('SUNITDMG_ApplySideEffectsAndKill113c (0x6FCFCF20 -> 0x6FCFD346 -> 0x6FC98430 -> 0x6FC99E40) kills live UNIT_PLAYER cleanly, emits S2C 0x5A/0x0D/0xA9/0x65, blocks regen resurrection, and finishes into PLRMODE_DEAD (17)', () => {
    ensureKernelRuntimeHooksRegistered113c()

    const recorder = new PlayRecorder113c()
    const adapter = new LocalKernelD2gsAdapter113c({
      areaId: 37,
      x: 22544,
      y: 9557,
      classId: 1,
      charName: 'Oracle',
      playRecorder: recorder,
    })
    const bridge = adapter.bridge
    const m = bridge.m
    const pGame = bridge.pGame
    const pPlayer = adapter.handle.getPlayerPtr()

    const { pMonster: pShaman } = bridge.createKernelMonsterInRoom({
      classId: 61, // fallenshaman4 (0x3D)
      x: 22548,
      y: 9557,
      hp: 200,
      maxHp: 200,
    })

    // Poison player (`STATE_POISON = 2`, negative `STAT_HPREGEN`) and drop HP to ~1.95 HP (`500` raw).
    SUNITDMG_ApplyPoisonEffect113c(m, pGame, pShaman, pPlayer, 75, 200)
    STATLIST_SetUnitStat113c(m, pPlayer, 6, 500, 0)
    expect(STATES_CheckState113c(m, pPlayer, 2)).not.toBe(0)
    expect(STATLIST_GetUnitStat113c(m, pPlayer, 74, 0) | 0).toBeLessThan(0)

    const pDmg = 0x004ff500
    // 1. Precedence check (`0x6FCFD1CE..0x6FCFD346`): `RESULTFLAG_BLOCK (0x8010)` takes precedence over `0x02`.
    m.fill(pDmg, D2DamageStrc_SIZE, 0)
    m.set(pDmg, D2DamageStrc.wResultFlags, 0x8012)
    expect(SUNITDMG_ApplySideEffectsAndKill113c(m, pGame, pShaman, pPlayer, pDmg)).toBe(0)
    expect(m.get(pPlayer, D2UnitStrc.dwAnimMode) | 0).not.toBe(0)

    // 2. Lethal fire hit (`RESULTFLAG_HIT = 0x01`, `dwFireDamage = 2560`) drops HP to `0` and sets `RESULTFLAG_DEATH (0x02)`.
    m.fill(pDmg, D2DamageStrc_SIZE, 0)
    m.set(pDmg, D2DamageStrc.wResultFlags, 0x0001)
    m.set(pDmg, D2DamageStrc.dwFireDamage, 2560)
    m.set(pDmg, D2DamageStrc.dwDmgTotal, 2560)
    m.set(pDmg, D2DamageStrc.dwHitClass, 0x2d)
    SUNITDMG_ApplyDamage113c(m, pGame, pShaman, pPlayer, pDmg, 0, undefined, 1)
    expect(STATLIST_GetUnitStat113c(m, pPlayer, 6, 0) | 0).toBe(0)
    expect((m.get(pDmg, D2DamageStrc.wResultFlags) & 0x02) !== 0).toBe(true)

    const killRc = SUNITDMG_ApplySideEffectsAndKill113c(m, pGame, pShaman, pPlayer, pDmg)
    expect(killRc).toBe(1)
    expect(m.get(pPlayer, D2UnitStrc.dwAnimMode) | 0).toBe(0) // PLRMODE_DEATH (0)
    expect(STATES_CheckState113c(m, pPlayer, 2)).toBe(0) // STATE_POISON removed by 0x6FC99E40
    expect(STATLIST_GetUnitStat113c(m, pPlayer, 6, 0) | 0).toBe(0)

    // 3. `PLAYER_Event3_RegenTick113c` (`0x6FC99B10`) on the same frame MUST NOT resurrect player to `0x100` (`256`).
    PLAYER_Event3_RegenTick113c(m, pGame, pPlayer)
    expect(STATLIST_GetUnitStat113c(m, pPlayer, 6, 0) | 0).toBe(0)
    expect(m.get(pPlayer, D2UnitStrc.dwAnimMode) | 0).toBe(0)

    // 4. Re-entry guard: a second lethal call while already in `PLRMODE_DEATH (0)` is a no-op (no duplicate `0x5A`).
    SUNITDMG_ApplySideEffectsAndKill113c(m, pGame, pShaman, pPlayer, pDmg)
    expect(m.get(pPlayer, D2UnitStrc.dwAnimMode) | 0).toBe(0)

    // 5. Step frames forward until `PLR_EVENT_MODE_END` (`0x6FC99850` -> `0x6FC99730`) completes into `PLRMODE_DEAD (17)`.
    for (let i = 0; i < 60 && (m.get(pPlayer, D2UnitStrc.dwAnimMode) | 0) !== 0x11; i++) {
      bridge.stepFrame()
    }
    expect(m.get(pPlayer, D2UnitStrc.dwAnimMode) | 0).toBe(0x11)
    expect(STATLIST_GetUnitStat113c(m, pPlayer, 6, 0) | 0).toBe(0)

    // Verify S2C stream carries exactly one `0x5A` slain broadcast (`killerClass = 0x3D` = fallenshaman4),
    // `S2C 0x0D` death mode (`actionByte = 0x08`, `lifePct = 0x00`), `0xA9` poison removal (`0x02`),
    // and `S2C 0x65` arena kill-counter update (`playerId = 1`, `wScore = -1 = 0xFFFF`, `0x6FCD2940 -> 0x6FCD2760`).
    const bundle = exportPlayRecording113c(adapter, { name: 'g6-player-death-unit-test' })
    const s2cHex = extractS2cHexPacketsFromD2cap(bundle.d2cap)
    const slain5a = s2cHex.filter((h) => h.startsWith('5a06043d00000001'))
    expect(slain5a.length).toBe(1)
    expect(s2cHex.some((h) => h.startsWith('0d000100000008') && h.endsWith('00'))).toBe(true)
    expect(s2cHex.some((h) => h.startsWith('a900') && h.endsWith('02'))).toBe(true)
    expect(s2cHex.filter((h) => h === '6501000000ffff').length).toBe(1)
  })

  it('g6-inner-cloister-cathedral-cata1 (seed=12355) covers L32..L34, all 8 monster classes incl. 163 (cr_archer4), and UID-bound Bone Ash (276) death', () => {
    expect(ACT1_NPC_AND_BOSS_IDS.BONE_ASH).toBe(276)
    const catalog = loadAndValidateAct1Catalog(
      resolve(REPO_ROOT, 'tools/oracle/act1-normal-catalog.json'),
    )
    const cell = catalog.cells.find((c) => c.cellId === 'g6-inner-cloister-cathedral-cata1')
    expect(cell?.seed).toBe(12355)

    const tracePath = resolve(
      REPO_ROOT,
      'tests/fixtures/oracle/play/bot-recordings/g6-inner-cloister-cathedral-cata1.dll-trace.ndjson.gz',
    )
    const text = gunzipSync(readFileSync(tracePath)).toString('utf8')

    const levels = new Set<number>()
    const monsters = new Set<number>()
    let boneAshUidHex: string | null = null
    let sawBoneAshDeath = false
    let sawBoneAshDead = false

    for (const rawLine of text.split('\n')) {
      const line = rawLine.trim()
      if (line.length === 0) continue
      const row = JSON.parse(line) as {
        frame?: number
        t0?: unknown[][]
        t1?: unknown[][]
        s2c?: string[]
      }
      if (typeof row.frame !== 'number' || row.frame < 3) continue
      if (Array.isArray(row.t0)) {
        for (const u of row.t0) {
          if (typeof u[7] === 'number') levels.add(u[7] | 0)
        }
      }
      if (Array.isArray(row.t1)) {
        for (const mRow of row.t1) {
          const uid = mRow[0]
          const cls = mRow[1]
          if (typeof cls === 'number') monsters.add(cls | 0)
          if (typeof uid === 'number' && cls === 276 && boneAshUidHex === null) {
            boneAshUidHex = u32ToLeHex(uid >>> 0)
          }
        }
      }
      if (Array.isArray(row.s2c) && boneAshUidHex !== null) {
        for (const pkt of row.s2c) {
          const lo = pkt.toLowerCase()
          if (lo.startsWith(`69${boneAshUidHex}`)) {
            const modeByte = lo.slice(10, 12)
            if (modeByte === '08') sawBoneAshDeath = true
            if (modeByte === '09') sawBoneAshDead = true
          }
        }
      }
    }

    for (const lvl of [1, 32, 33, 34]) {
      expect(levels.has(lvl)).toBe(true)
    }
    for (const cls of [11, 22, 39, 61, 141, 163, 276, 388]) {
      expect(monsters.has(cls)).toBe(true)
    }
    expect(boneAshUidHex).not.toBeNull()
    expect(sawBoneAshDeath).toBe(true)
    expect(sawBoneAshDead).toBe(true)
  })

  it('g6-a1q6-andariel-and-act2 real-DLL trace evidences full UID-bound A1Q6 chain (Andariel 156 -> 400f death pillars/portal/alert -> Warriv 0xB7 -> C2S 0x38 -> L40 Lut Gholein)', () => {
    const tracePath = resolve(
      REPO_ROOT,
      'tests/fixtures/oracle/play/bot-recordings/g6-a1q6-andariel-and-act2.dll-trace.ndjson.gz',
    )
    const text = gunzipSync(readFileSync(tracePath)).toString('utf8')

    const levels = new Set<number>()
    const monsters = new Set<number>()
    let andarielUidHex: string | null = null
    let andarielDeathFrame: number | null = null
    let andarielDeadFrame: number | null = null
    let sawAndarielDefeatedSound = false
    const groundDropsByFrame = new Map<number, number>()
    let autoPortalFrame: number | null = null
    let autoPortalUidHex: string | null = null
    let tick12AlertFrame: number | null = null
    let warrivUidHex: string | null = null
    let warrivTalkB7Frame: number | null = null
    let warrivTravel38Frame: number | null = null
    let sawLoadAct2Packet03 = false
    let sawCanGoToAct2Packet61 = false
    let w6KillFrame: number | null = null
    let w6WarrivFrame: number | null = null
    let w7Act2Frame: number | null = null

    for (const rawLine of text.split('\n')) {
      const line = rawLine.trim()
      if (line.length === 0) continue
      const row = JSON.parse(line) as {
        frame?: number
        t0?: unknown[][]
        t1?: unknown[][]
        in?: [number, string][]
        s2c?: string[]
      }
      if (typeof row.frame !== 'number' || row.frame < 3) continue
      const fr = row.frame

      if (Array.isArray(row.t0)) {
        for (const u of row.t0) {
          if (typeof u[7] === 'number') levels.add(u[7] | 0)
        }
      }
      if (Array.isArray(row.t1)) {
        for (const mRow of row.t1) {
          const uid = mRow[0]
          const cls = mRow[1]
          if (typeof cls === 'number') monsters.add(cls | 0)
          if (typeof uid === 'number' && cls === 156 && andarielUidHex === null) {
            andarielUidHex = u32ToLeHex(uid >>> 0)
          }
          if (typeof uid === 'number' && cls === 155 && warrivUidHex === null) {
            warrivUidHex = u32ToLeHex(uid >>> 0)
          }
        }
      }

      if (Array.isArray(row.in)) {
        for (const [, hex] of row.in) {
          const lo = hex.toLowerCase()
          if (warrivUidHex !== null && lo === `31${warrivUidHex}b7000000`) {
            warrivTalkB7Frame = fr
          }
          if (warrivUidHex !== null && lo === `3800000000${warrivUidHex}00000000`) {
            warrivTravel38Frame = fr
          }
        }
      }

      if (Array.isArray(row.s2c)) {
        for (const pkt of row.s2c) {
          const lo = pkt.toLowerCase()
          if (andarielUidHex !== null && lo.startsWith(`69${andarielUidHex}`)) {
            const modeByte = lo.slice(10, 12)
            if (modeByte === '08' && andarielDeathFrame === null) andarielDeathFrame = fr
            if (modeByte === '09' && andarielDeadFrame === null) andarielDeadFrame = fr
          }
          if (lo === '2c00010000002100') {
            sawAndarielDefeatedSound = true
          }
          if (lo.startsWith('9c00')) {
            groundDropsByFrame.set(fr, (groundDropsByFrame.get(fr) ?? 0) + 1)
          }
          // Automatic Town Portal (`Objects.txt 59 = 0x3B`, dest level `0x01`) spawned at `nSignedTicks === 10`.
          if (
            andarielDeathFrame !== null &&
            autoPortalFrame === null &&
            lo.startsWith('5102') &&
            lo.slice(12, 16) === '3b00' &&
            lo.slice(26, 28) === '01'
          ) {
            autoPortalFrame = fr
            autoPortalUidHex = lo.slice(4, 12)
          }
          // `ACT1Q6_TimerTickAndarielDeathSequence_6FC87C60_113c` `nSignedTicks === 12` alert (`0x5D` q=6 state=3).
          if (andarielDeathFrame !== null && lo === '5d0600030000') {
            tick12AlertFrame = fr
          }
          // `S2C 0x03` LoadAct (`act = 0x01`, `areaId = 0x0028` = L40 Lut Gholein).
          if (lo.startsWith('0301') && lo.length >= 24 && lo.slice(12, 16) === '2800') {
            sawLoadAct2Packet03 = true
          }
          // `S2C 0x61` CanGoToAct (`act = 0x02`).
          if (lo === '6102') {
            sawCanGoToAct2Packet61 = true
          }
          if (lo.startsWith('28') && lo.length === 206) {
            const w6 = readQuestWordFromS2c28Hex(lo, 6)
            const w7 = readQuestWordFromS2c28Hex(lo, 7)
            if (w6KillFrame === null && (w6 & 0x2002) === 0x2002) w6KillFrame = fr
            if (w6WarrivFrame === null && (w6 & 0x2001) === 0x2001) w6WarrivFrame = fr
            if (w7Act2Frame === null && (w7 & 0x2001) === 0x2001) w7Act2Frame = fr
          }
        }
      }
    }

    for (const lvl of [1, 35, 36, 37, 40]) {
      expect(levels.has(lvl)).toBe(true)
    }
    for (const cls of [7, 10, 11, 61, 122, 135, 156]) {
      expect(monsters.has(cls)).toBe(true)
    }
    expect(andarielUidHex).not.toBeNull()
    expect(andarielDeathFrame).not.toBeNull()
    expect(andarielDeadFrame).not.toBeNull()
    expect(andarielDeadFrame!).toBeGreaterThan(andarielDeathFrame!)
    expect(sawAndarielDefeatedSound).toBe(true)
    expect(groundDropsByFrame.get(andarielDeathFrame!) ?? 0).toBeGreaterThanOrEqual(3) // 2 chipped + 1 standard first-kill gems + TC drops

    // `nSignedTicks === 10` portal spawns ~341..360 frames after death; `nSignedTicks === 12` alert ~+80 frames later.
    expect(autoPortalFrame).not.toBeNull()
    expect(autoPortalUidHex).not.toBeNull()
    expect(autoPortalFrame! - andarielDeathFrame!).toBeGreaterThanOrEqual(340)
    expect(tick12AlertFrame).not.toBeNull()
    expect(tick12AlertFrame! - autoPortalFrame!).toBeGreaterThanOrEqual(75)

    expect(warrivUidHex).not.toBeNull()
    expect(warrivTalkB7Frame).not.toBeNull()
    expect(warrivTravel38Frame).not.toBeNull()
    expect(warrivTalkB7Frame!).toBeGreaterThan(tick12AlertFrame!)
    expect(warrivTravel38Frame!).toBeGreaterThan(warrivTalkB7Frame!)
    expect(sawLoadAct2Packet03).toBe(true)
    expect(sawCanGoToAct2Packet61).toBe(true)

    expect(w6KillFrame).not.toBeNull()
    expect(w6WarrivFrame).not.toBeNull()
    expect(w7Act2Frame).not.toBeNull()
    expect(w6KillFrame!).toBeLessThan(w6WarrivFrame!)
    expect(w6WarrivFrame!).toBeLessThan(w7Act2Frame!)
  })

  it('g6-a1q6-andariel-and-act2 live bot goal completes A1Q6 (word 6 = 0x2001, word 7 = 0x2001) and arrives in L40 Lut Gholein', async () => {
    const catalog = loadAndValidateAct1Catalog(
      resolve(REPO_ROOT, 'tools/oracle/act1-normal-catalog.json'),
    )
    const a1q6Cell = catalog.cells.find((c) => c.cellId === 'g6-a1q6-andariel-and-act2')
    expect(a1q6Cell).toBeDefined()

    const mapService = await loadMapServiceFromDir(resolve(REPO_ROOT, 'public/act-packs/tiles'))
    const resolveAreaBootstrap = createAreaBootstrapResolver(
      createMapServiceAreaLevelSource(mapService),
    )
    const tables = getDefault113cItemDataTables()
    const d2s = new Uint8Array(readFileSync(resolve(REPO_ROOT, a1q6Cell!.prereqSave)))
    const driver = BotDriver.create({
      d2s,
      mapSeed: a1q6Cell!.seed,
      difficulty: a1q6Cell!.difficulty,
      resolveAreaBootstrap,
      tables,
      maxFrames: a1q6Cell!.maxFrames,
    })
    const summary = runAct1CatalogGoal(driver, a1q6Cell!)
    expect(summary.notes).toEqual([])
    for (const lvl of [35, 36, 37, 40]) {
      expect(summary.visitedLevels).toContain(lvl)
    }
    expect(summary.finalAreaId).toBe(40)
    expect(readPlayerQuestWord(driver.adapter, 6) & 0x2001).toBe(0x2001)
    expect(readPlayerQuestWord(driver.adapter, 7) & 0x2001).toBe(0x2001)
  })
})
