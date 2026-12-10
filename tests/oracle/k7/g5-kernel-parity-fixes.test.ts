/**
 * `#2064` (Milestone #38 Group G5): focused regression tests pinning every 1.13c kernel,
 * bot goal, and catalog parity fix discovered and resolved during G5 real-DLL verification:
 *
 * 1. `MONUMOD_OnHitApplyCursedAmplifyDamage_6FC44250_113c` (`D2Game:0x6FC44250` ->
 *    `0x6FCC06F0` -> `0x6FC44030`):
 *    forwards `cbSkillLvl` (`max(1, floor(mlvl / 5) + 1)`) through the `0x6FCC06F0` callback
 *    into `MONUMOD_ApplyCursedAmplifyDamage_6FC44030_113c` so `STATE_AMPLIFYDAMAGE (0x09)`
 *    duration evaluates `SkillsTxt[66]` `len = 200 + (skillLvl - 1) * 75` frames (e.g. `350`
 *    frames at `mlvl=12 / slvl=3`, `500` frames at `mlvl=20 / slvl=5`, `200` frames at
 *    `mlvl=1 / slvl=1`) instead of falling back to `nSkillLevel = 1` (`200` frames).
 * 2. Full `A1Q5` Tools of the Trade + Charsi Imbue chain (`g5-a1q5-tools-of-the-trade`):
 *    Barracks Forge (`LvlPrest.txt` `202..205`) routing kills The Smith (`hcIdx=402`), opens
 *    Malus Stand (`Objects.txt 108`), picks up Horadric Malus (`hdm ` -> `word 3 |= 0x0040`),
 *    hands in to Charsi (`C2S 0x31 0xA3` -> `word 3 |= 0x2002`), and imbues normal white
 *    `cap ` (`C2S 0x19` + `C2S 0x38` opt `0` -> rare `cap `, `word 3 |= 0x2001`), with strict
 *    UID-bound assertions against the committed zero-divergence real-DLL trace.
 * 3. G5 full content coverage (`g5-pit-l1-l2` + `g5-jail-l1-l2-l3`):
 *    - `g5-pit-l1-l2` (`seed=12346`) reaches all 5 target levels `[27, 26, 7, 12, 16]`
 *      including Pit Level 2 (`L16`) via `exploreMazeForWarp`.
 *    - `g5-jail-l1-l2-l3` (`seed=12354`) reaches `[29, 30, 31]` and spawns all 6 Jail
 *      `Levels.txt` monster classes `[22, 39, 57, 172, 384, 388]` including `388` (`skmage_pois1`).
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import { PATH_SetTargetUnit113c } from '../../../src/d2kern-113c/common/path.ts'
import {
  STATES_CheckState113c,
  STATLIST_GetStatListFromUnitStateAndFlag113c,
  STATLIST_GetUnitStat113c,
  STATLIST_SetUnitStat113c,
} from '../../../src/d2kern-113c/common/statlist.ts'
import { MONUMOD_OnHitApplyCursedAmplifyDamage_6FC44250_113c } from '../../../src/d2kern-113c/game/k2-w6b1-113c.ts'
import { ensureKernelRuntimeHooksRegistered113c } from '../../../src/d2kern-113c/game/replay-kernel-113c.ts'
import { D2StatListStrc, D2UnitStrc } from '../../../src/d2kern-113c/mem/layout.generated.ts'
import { getDefault113cItemDataTables } from '../../../src/netproto/index.ts'
import { LocalKernelD2gsAdapter113c } from '../../../src/server/index.ts'
import { createAreaBootstrapResolver } from '../../../src/server/world/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'
import { loadAndValidateAct1Catalog } from '../../../tools/oracle/act1-catalog-schema.ts'
import {
  ACT1_BARRACKS_FORGE_PRESET_IDS,
  BotDriver,
  readPlayerInventoryItems,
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

describe('[#2064] G5 kernel, bot & catalog parity regressions', () => {
  it('MONUMOD_OnHitApplyCursedAmplifyDamage_6FC44250_113c forwards skillLvl = max(1, floor(mlvl / 5) + 1) to 0x6FC44030 duration calc', () => {
    ensureKernelRuntimeHooksRegistered113c()

    // Test across 3 distinct monster levels verifying exact `SkillsTxt[66]` duration `200 + (slvl - 1) * 75`:
    //   mlvl = 1  -> slvl = 1 -> 200 frames
    //   mlvl = 12 -> slvl = 3 -> 350 frames (G5 Barracks/Jail Cursed unique boss case)
    //   mlvl = 20 -> slvl = 5 -> 500 frames
    const cases = [
      { mlvl: 1, expectedDuration: 200 },
      { mlvl: 12, expectedDuration: 350 },
      { mlvl: 20, expectedDuration: 500 },
    ] as const

    for (const tc of cases) {
      const adapter = new LocalKernelD2gsAdapter113c({ areaId: 28, x: 5258, y: 5258, classId: 1 })
      const bridge = adapter.bridge
      const m = bridge.m
      const pGame = bridge.pGame
      const pPlayer = adapter.handle.getPlayerPtr()

      const { pMonster } = bridge.createKernelMonsterInRoom({
        classId: 46, // corruptrogue4
        x: 5260,
        y: 5258,
        hp: 200,
        maxHp: 200,
      })
      STATLIST_SetUnitStat113c(m, pMonster, 12, tc.mlvl, 0)
      const pMonPath = m.get(pMonster, D2UnitStrc.pPath) >>> 0
      expect(pMonPath).toBeGreaterThan(0)
      PATH_SetTargetUnit113c(m, pMonPath, pPlayer)

      // Seed attacker LCG so `stepSeed64(seedLo=1, seedHi=0)` yields `0x6AC690C5` (`& 3 === 1 >= 1`, proc fires).
      m.setU32((pMonster + 0x20) >>> 0, 1)
      m.setU32((pMonster + 0x24) >>> 0, 0)

      // Gate check: `bCanApply === 0` is a strict no-op (no state applied, no seed consumed).
      MONUMOD_OnHitApplyCursedAmplifyDamage_6FC44250_113c(m, pGame, pMonster, pPlayer, 0)
      expect(STATES_CheckState113c(m, pPlayer, 9)).toBe(0)
      expect(m.u32((pMonster + 0x20) >>> 0)).toBe(1)

      const curFrame = m.u32((pGame + 0xa8) >>> 0) >>> 0
      const dmgResBefore = STATLIST_GetUnitStat113c(m, pPlayer, 0x24, 0) | 0

      // Proc check: `bCanApply === 1` applies `STATE_AMPLIFYDAMAGE (9)` with exact `skillLvl`-scaled duration.
      MONUMOD_OnHitApplyCursedAmplifyDamage_6FC44250_113c(m, pGame, pMonster, pPlayer, 1)
      expect(STATES_CheckState113c(m, pPlayer, 9)).toBe(1 << 9)

      const pAmpList = STATLIST_GetStatListFromUnitStateAndFlag113c(m, pPlayer, 9, 0) >>> 0
      expect(pAmpList).toBeGreaterThan(0)
      const expireFrame = m.get(pAmpList, D2StatListStrc.dwExpireFrame) >>> 0
      expect((expireFrame - curFrame) | 0).toBe(tc.expectedDuration)

      // Amplify Damage applies `-100` to `STAT_DAMAGERESIST (0x24)`.
      const dmgResAfter = STATLIST_GetUnitStat113c(m, pPlayer, 0x24, 0) | 0
      expect(dmgResAfter - dmgResBefore).toBe(-100)
    }
  })

  it('g5-a1q5-tools-of-the-trade real-DLL trace evidences full UID-bound A1Q5 chain (Smith 402 -> Malus Stand 108 -> hdm -> Charsi 0xA3 -> rare imbued cap)', () => {
    expect([...ACT1_BARRACKS_FORGE_PRESET_IDS]).toEqual([202, 203, 204, 205])

    const tracePath = resolve(
      REPO_ROOT,
      'tests/fixtures/oracle/play/bot-recordings/g5-a1q5-tools-of-the-trade.dll-trace.ndjson.gz',
    )
    const text = gunzipSync(readFileSync(tracePath)).toString('utf8')

    let smithUidHex: string | null = null
    let sawSmithDeath = false
    let sawSmithDead = false
    let malusStandUidHex: string | null = null
    let sawStandInteractC2s = false
    let sawStandMode2 = false
    let charsiUidHex: string | null = null
    let sawCharsiScrollA3 = false
    let imbueCursorUidHex: string | null = null
    let sawCharsiImbue38 = false
    let sawClearCursor42 = false
    let sawImbuedItem9C = false
    let w3PickupFrame: number | null = null
    let w3TurnInFrame: number | null = null
    let w3ImbueDoneFrame: number | null = null

    for (const rawLine of text.split('\n')) {
      const line = rawLine.trim()
      if (line.length === 0) continue
      const row = JSON.parse(line) as {
        frame?: number
        t1?: unknown[][]
        in?: [number, string][]
        s2c?: string[]
      }
      if (typeof row.frame !== 'number' || row.frame < 3) continue
      const fr = row.frame

      if (Array.isArray(row.t1)) {
        for (const mRow of row.t1) {
          const uid = mRow[0]
          const cls = mRow[1]
          if (typeof uid === 'number' && cls === 402 && smithUidHex === null) {
            smithUidHex = u32ToLeHex(uid >>> 0)
          }
          if (typeof uid === 'number' && cls === 154 && charsiUidHex === null) {
            charsiUidHex = u32ToLeHex(uid >>> 0)
          }
        }
      }

      if (Array.isArray(row.in)) {
        for (const [, hex] of row.in) {
          const lo = hex.toLowerCase()
          if (malusStandUidHex !== null && lo === `1302000000${malusStandUidHex}`) {
            sawStandInteractC2s = true
          }
          if (charsiUidHex !== null && lo === `31${charsiUidHex}a3000000`) {
            sawCharsiScrollA3 = true
          }
          if (sawCharsiScrollA3 && lo.startsWith('19') && lo.length === 10) {
            imbueCursorUidHex = lo.slice(2, 10)
          }
          if (
            charsiUidHex !== null &&
            imbueCursorUidHex !== null &&
            lo === `3800000000${charsiUidHex}${imbueCursorUidHex}`
          ) {
            sawCharsiImbue38 = true
          }
        }
      }

      if (Array.isArray(row.s2c)) {
        for (const pkt of row.s2c) {
          const lo = pkt.toLowerCase()
          if (smithUidHex !== null && lo.startsWith(`69${smithUidHex}`)) {
            const modeByte = lo.slice(10, 12)
            if (modeByte === '08') sawSmithDeath = true
            if (modeByte === '09') sawSmithDead = true
          }
          // Objects.txt 108 (Horadric Malus stand) = 0x006C little-endian `6c00`.
          if (lo.startsWith('5102') && lo.slice(12, 16) === '6c00') {
            malusStandUidHex = lo.slice(4, 12)
          }
          if (
            malusStandUidHex !== null &&
            lo.startsWith(`0e02${malusStandUidHex}`) &&
            lo.slice(16, 18) === '02'
          ) {
            sawStandMode2 = true
          }
          if (sawCharsiImbue38 && lo.startsWith('42')) {
            sawClearCursor42 = true
          }
          // Newly minted rare imbued cap arrives via `S2C 0x9C` action `0x04` (add to store/inv) with >28B rare bitstream.
          if (sawCharsiImbue38 && lo.startsWith('9c04') && lo.length >= 60) {
            sawImbuedItem9C = true
          }
          if (lo.startsWith('28') && lo.length === 206) {
            const w3 = readQuestWordFromS2c28Hex(lo, 3)
            if (w3PickupFrame === null && (w3 & 0x0040) === 0x0040) {
              w3PickupFrame = fr
            }
            if (w3TurnInFrame === null && (w3 & 0x2002) === 0x2002) {
              w3TurnInFrame = fr
            }
            if (w3ImbueDoneFrame === null && (w3 & 0x2001) === 0x2001) {
              w3ImbueDoneFrame = fr
            }
          }
        }
      }
    }

    expect(smithUidHex).not.toBeNull()
    expect(sawSmithDeath).toBe(true)
    expect(sawSmithDead).toBe(true)
    expect(malusStandUidHex).not.toBeNull()
    expect(sawStandInteractC2s).toBe(true)
    expect(sawStandMode2).toBe(true)
    expect(charsiUidHex).not.toBeNull()
    expect(sawCharsiScrollA3).toBe(true)
    expect(imbueCursorUidHex).not.toBeNull()
    expect(sawCharsiImbue38).toBe(true)
    expect(sawClearCursor42).toBe(true)
    expect(sawImbuedItem9C).toBe(true)
    expect(w3PickupFrame).not.toBeNull()
    expect(w3TurnInFrame).not.toBeNull()
    expect(w3ImbueDoneFrame).not.toBeNull()
    expect(w3PickupFrame!).toBeLessThan(w3TurnInFrame!)
    expect(w3TurnInFrame!).toBeLessThan(w3ImbueDoneFrame!)
  })

  it('g5-a1q5-tools-of-the-trade live bot goal produces rare imbued cap (quality=6) and completes word 3 (0x2001)', async () => {
    const catalog = loadAndValidateAct1Catalog(
      resolve(REPO_ROOT, 'tools/oracle/act1-normal-catalog.json'),
    )
    const a1q5Cell = catalog.cells.find((c) => c.cellId === 'g5-a1q5-tools-of-the-trade')
    expect(a1q5Cell).toBeDefined()

    const mapService = await loadMapServiceFromDir(resolve(REPO_ROOT, 'public/act-packs/tiles'))
    const resolveAreaBootstrap = createAreaBootstrapResolver(
      createMapServiceAreaLevelSource(mapService),
    )
    const tables = getDefault113cItemDataTables()
    const d2s = new Uint8Array(readFileSync(resolve(REPO_ROOT, a1q5Cell!.prereqSave)))
    const driver = BotDriver.create({
      d2s,
      mapSeed: a1q5Cell!.seed,
      difficulty: a1q5Cell!.difficulty,
      resolveAreaBootstrap,
      tables,
      maxFrames: a1q5Cell!.maxFrames,
    })
    const summary = runAct1CatalogGoal(driver, a1q5Cell!)
    expect(summary.notes).toEqual([])
    expect(summary.visitedLevels).toContain(28)
    expect(readPlayerQuestWord(driver.adapter, 3) & 0x2001).toBe(0x2001)

    const caps = readPlayerInventoryItems(driver.adapter).filter((it) => it.code === 'cap')
    expect(caps.length).toBeGreaterThanOrEqual(1)
    expect(caps.some((it) => it.quality === 6)).toBe(true)
  })

  it('g5-pit-l1-l2 (seed=12346) reaches L16 Pit Level 2 and g5-jail-l1-l2-l3 (seed=12354) covers all 6 Jail monster classes including 388 (skmage_pois1)', () => {
    const catalog = loadAndValidateAct1Catalog(
      resolve(REPO_ROOT, 'tools/oracle/act1-normal-catalog.json'),
    )
    const pitCell = catalog.cells.find((c) => c.cellId === 'g5-pit-l1-l2')
    const jailCell = catalog.cells.find((c) => c.cellId === 'g5-jail-l1-l2-l3')
    expect(pitCell?.seed).toBe(12346)
    expect(jailCell?.seed).toBe(12354)

    const pitTrace = gunzipSync(
      readFileSync(
        resolve(REPO_ROOT, 'tests/fixtures/oracle/play/bot-recordings/g5-pit-l1-l2.dll-trace.ndjson.gz'),
      ),
    ).toString('utf8')
    const pitLevels = new Set<number>()
    for (const rawLine of pitTrace.split('\n')) {
      const line = rawLine.trim()
      if (line.length === 0) continue
      const row = JSON.parse(line) as { frame?: number; t0?: unknown[][] }
      if (typeof row.frame !== 'number' || row.frame < 3 || !Array.isArray(row.t0)) continue
      for (const u of row.t0) {
        if (typeof u[7] === 'number') pitLevels.add(u[7] | 0)
      }
    }
    for (const lvl of [27, 26, 7, 12, 16]) {
      expect(pitLevels.has(lvl)).toBe(true)
    }

    const jailTrace = gunzipSync(
      readFileSync(
        resolve(REPO_ROOT, 'tests/fixtures/oracle/play/bot-recordings/g5-jail-l1-l2-l3.dll-trace.ndjson.gz'),
      ),
    ).toString('utf8')
    const jailLevels = new Set<number>()
    const jailMonsters = new Set<number>()
    for (const rawLine of jailTrace.split('\n')) {
      const line = rawLine.trim()
      if (line.length === 0) continue
      const row = JSON.parse(line) as { frame?: number; t0?: unknown[][]; t1?: unknown[][] }
      if (typeof row.frame !== 'number' || row.frame < 3) continue
      if (Array.isArray(row.t0)) {
        for (const u of row.t0) {
          if (typeof u[7] === 'number') jailLevels.add(u[7] | 0)
        }
      }
      if (Array.isArray(row.t1)) {
        for (const mRow of row.t1) {
          if (typeof mRow[1] === 'number') jailMonsters.add(mRow[1] | 0)
        }
      }
    }
    for (const lvl of [29, 30, 31]) {
      expect(jailLevels.has(lvl)).toBe(true)
    }
    for (const cls of [22, 39, 57, 172, 384, 388]) {
      expect(jailMonsters.has(cls)).toBe(true)
    }
  })
})
