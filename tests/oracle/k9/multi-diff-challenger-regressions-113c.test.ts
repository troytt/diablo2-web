/**
 * `#2103` (`[K9-9]`) Gate 2 Challenger Regression Suite:
 *
 * Permanent adversarial and boundary regressions covering:
 * 1. Live TS kernel `NoDrop` exponent (`D2Game:0x6FC324B5` / `0x6FC32380`) across `/players 1..8`
 *    (`1==2 < 3==4 < 5==6 < 7==8`) and monster `stat 100` (`monster_playercount`) capping under `/players 8`.
 * 2. Complete `/players 1..8` Blood Moor live monster HP, XP (`stat 13`), and `stat 100` scaling sweep.
 * 3. Tamper-sensitivity across all 4 committed `K9-DIFF` OOF recordings (`s2cPost` byte flip,
 *    F3+ `t1` maxHp state flip, and counterfactual `playersX`/`difficulty` replay).
 * 4. Usability & requirement checks for all 8 committed Nightmare/Hell prerequisite saves
 *    (item stat/level reqs, Hell Pal Uber skills/CB/OW/Life Tap proc, Hell Nec curses, NM/Hell
 *    Hellforge Cain `0x2A6`+`0x2A7` `mss` grant, NM/Hell A5 Guest 9-WP set + `w40 === 0` after join).
 * 5. Live `exportD2s()` & `pRoom = 0` join quest parity edge cases (bit 0 newbie clear `0x21 -> 0x20`,
 *    Classic HC death `0x04 -> 0x0C`, fresh `base === null` adapter export, Acts 1..5 Normal/NM/Hell
 *    & Acts 1..4 Classic `pRoom` restoration and `word 40` non-mutation).
 * 6. `build-prereq-save.ts` Classic `6x4` stash repacking/overflow bounds, implicit Classic base-save
 *    enforcement, and non-finite/non-numeric `progression`/`statusFlags` rejections.
 */

import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { beforeAll, describe, expect, it } from 'vitest'
import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import {
  INVENTORY_GetFirstItem113c,
  INVENTORY_GetNextItem113c,
} from '../../../src/server/common/inventory.ts'
import {
  ITEMS_CheckRequirements113c,
  ITEMS_GetBodyLocation113c,
} from '../../../src/server/common/items.ts'
import {
  SKILLS_GetSkillById113c,
  SKILLS_GetSkillLevel113c,
} from '../../../src/server/common/skills.ts'
import { D2UnitStrc } from '../../../src/server/mem/layout.generated.ts'
import {
  STATLIST_GetUnitStat113c,
  STATLIST_SetUnitStat113c,
} from '../../../src/server/common/statlist.ts'
import { UNITS_GetRoom113c } from '../../../src/server/common/unit.ts'
import { SUNIT_GetServerUnit113c } from '../../../src/server/game/game-strc.ts'
import { evaluateTcdropVector113c } from '../../../src/server/game/k2-d2tv-evaluators-113c.ts'
import { ITEMS_ChooseTreasureClassAndDrop_6FC32380_113c } from '../../../src/server/game/k2-real-itemdrop-113c.ts'
import { CLIENTS_UpdateCharacterProgression113c } from '../../../src/server/game/k2-sunit-spawn-w1-113c.ts'
import { GAME_GetEffectivePlayerCount113c } from '../../../src/server/game/regpop-spawn-113c.ts'
import { DATATBLS_GetTreasureClassExRecordFromIdAndLevel113c } from '../../../src/server/tables/monster-tbls-113c.ts'
import {
  getDefault113cItemDataTables,
  readD2sSave113c,
  verifyD2sChecksum,
  writeD2sChecksum,
  writeD2sSave113c,
  type LocalAreaBootstrapResolver,
} from '../../../src/netproto/index.ts'
import {
  LocalKernelD2gsAdapter113c,
  parsePlayRecordingBundle113c,
  replayPlayRecording113c,
} from '../../../src/server-host/index.ts'
import { WAYPOINT_AREA_IDS_113C } from '../../../src/server-host/d2gs-kernel-bridge-113c.ts'
import { createAreaBootstrapResolver } from '../../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'
import {
  BotDriver,
  distSq,
  encodeInteractWithEntity,
  encodeNpcCancel,
  encodeNpcInit,
  encodeNpcQuestMessage,
  readActiveUnits,
  readGeneratedLevelRooms,
  readPlayerInventoryItems,
  readPlayerQuestWord,
} from '../../../tools/oracle/bot/index.ts'
import {
  buildPrereqSaveBytes,
  readUnlockedWaypointIndices113c,
  validatePrereqSaveSpec,
} from '../../../tools/oracle/build-prereq-save.ts'
import {
  compareOracleWithRecording,
  createUnitStateProbe,
  oracleQueue0InputsFromScenario,
} from '../../../tools/oracle/import-play-recording.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const TILES_PACK_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')
const SAVES_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves')
const K9_SAVES_DIR = resolve(SAVES_DIR, 'k9')
const BOT_REC_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/play/bot-recordings')
const BASE_SORC_SAVE = resolve(SAVES_DIR, 'sorceress-l40-elemental.d2s')

describe('[#2103 challenger] Multi-difficulty, /players 1..8 NoDrop/scaling, tamper & exportD2s regressions', () => {
  const tables = getDefault113cItemDataTables()
  const baseSorcBytes = new Uint8Array(readFileSync(BASE_SORC_SAVE))
  let resolveAreaBootstrap: LocalAreaBootstrapResolver

  beforeAll(async () => {
    const mapService = await loadMapServiceFromDir(TILES_PACK_DIR)
    resolveAreaBootstrap = createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))
  }, 60_000)

  it('verifies live kernel NoDrop exponent (0x6FC324B5 / 0x6FC32380) across /players 1..8 and stat 100 cap', () => {
    const adapter = new LocalKernelD2gsAdapter113c({
      charName: 'Oracle',
      d2s: baseSorcBytes,
      difficulty: 0,
      mapSeed: 12345,
      playersX: 1,
      resolveAreaBootstrap,
      tables,
    })
    adapter.bridge.stepFrame()
    const m = adapter.bridge.m
    const pGame = adapter.bridge.pGame
    const pPlayer = adapter.handle.getPlayerPtr()

    let chosenTcId = -1
    let chosenTcPtr = 0
    let chosenRawNoDrop = 0
    let chosenProb = 0
    for (let tcId = 1; tcId < 2000; tcId++) {
      const ptr = DATATBLS_GetTreasureClassExRecordFromIdAndLevel113c(m, tcId, 0) >>> 0
      if (ptr === 0) continue
      const picks = m.u32((ptr + 0x10) >>> 0) | 0
      const nd = m.u32((ptr + 0x14) >>> 0) | 0
      const prob = m.u32((ptr + 0x0c) >>> 0) | 0
      if (picks === 1 && nd >= 20 && prob >= 10) {
        chosenTcId = tcId
        chosenTcPtr = ptr
        chosenRawNoDrop = nd
        chosenProb = prob
        break
      }
    }
    expect(chosenTcId).toBeGreaterThan(0)

    // Verify exact kernel `rootEffectiveNoDrop` for dropN = 1..4 via `evaluateTcdropVector113c`.
    for (const dropN of [1, 2, 3, 4] as const) {
      const res = evaluateTcdropVector113c(m, {
        tcId: chosenTcId,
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
      const p = chosenRawNoDrop / (chosenRawNoDrop + chosenProb)
      const pn = Math.pow(p, dropN)
      const expected = dropN === 1 ? chosenRawNoDrop : Math.trunc((pn / (1 - pn)) * chosenProb)
      expect(res.rootEffectiveNoDrop).toBe(expected)
    }

    // Verify live `ITEMS_ChooseTreasureClassAndDrop_6FC32380_113c` step curve across /players 1..8:
    // dropN = 1 + floor((N - 1) / 2) => (1==2) < (3==4) < (5==6) < (7==8), and stat 100 = 1 caps /players 8 back to dropN = 1.
    const dropperUnit = readActiveUnits(adapter).monsters[0]!
    const pDropper = SUNIT_GetServerUnit113c(m, pGame, 1, dropperUnit.unitId)
    expect(pDropper).not.toBe(0)
    const pOutItems = m.alloc(6 * 4)
    const pOutCount = m.alloc(4)
    const TRIALS = 200
    const runTrials = (px: number, stat100: number): number => {
      adapter.bridge.setPlayersX(px)
      STATLIST_SetUnitStat113c(m, pDropper, 100, stat100, 0)
      let drops = 0
      for (let s = 1; s <= TRIALS; s++) {
        m.setU32((pDropper + 0x20) >>> 0, (s * 2654435761) >>> 0)
        m.setU32((pDropper + 0x24) >>> 0, 666)
        m.setU32(pOutCount, 0)
        ITEMS_ChooseTreasureClassAndDrop_6FC32380_113c(
          m,
          pGame,
          pDropper,
          pPlayer,
          chosenTcPtr,
          0,
          1,
          0,
          pOutItems,
          pOutCount,
          6,
        )
        drops += m.u32(pOutCount)
      }
      return drops
    }

    const counts: Record<number, number> = {}
    for (let px = 1; px <= 8; px++) {
      counts[px] = runTrials(px, px)
    }
    expect(counts[1]).toBe(counts[2])
    expect(counts[3]).toBe(counts[4])
    expect(counts[5]).toBe(counts[6])
    expect(counts[7]).toBe(counts[8])
    expect(counts[1]!).toBeLessThan(counts[3]!)
    expect(counts[3]!).toBeLessThan(counts[5]!)
    expect(counts[5]!).toBeLessThan(counts[7]!)

    // Monster spawned at /players 1 (`stat 100 = 1`) must remain capped at `dropN = 1` even if /players 8 is active.
    expect(runTrials(8, 1)).toBe(counts[1])
  })

  it('scales Blood Moor monster HP, XP (stat 13), and stat 100 across all /players 1..8 settings', () => {
    const sampleBloodMoor = (px: number) => {
      const driver = BotDriver.create({
        d2s: baseSorcBytes,
        mapSeed: 12345,
        difficulty: 0,
        playersX: px,
        resolveAreaBootstrap,
        maxFrames: 1200,
      })
      driver.stepFrames(3)
      expect(
        driver.navigateToAdjacentOutdoorLevel(2, { maxFrames: 900, engageBlockingMonsters: false }),
      ).toBe(true)
      const visited = new Set<number>()
      const rooms = readGeneratedLevelRooms(driver.adapter, 2)
      for (let step = 0; step < rooms.length; step++) {
        const active = readActiveUnits(driver.adapter).monsters.filter(
          (u) => u.levelId === 2 && u.isHostile && !u.isDead,
        )
        if (active.length >= 4) break
        const plr = driver.observePlayer()
        const next = rooms
          .filter((r) => !visited.has(r.roomExPtr))
          .sort(
            (a, b) =>
              distSq(plr.x, plr.y, a.subX + (a.subW >> 1), a.subY + (a.subH >> 1)) -
              distSq(plr.x, plr.y, b.subX + (b.subW >> 1), b.subY + (b.subH >> 1)),
          )[0]
        if (next === undefined) break
        visited.add(next.roomExPtr)
        driver.walkTo(next.subX + (next.subW >> 1), next.subY + (next.subH >> 1), {
          arrivalRadius: 8,
          maxFrames: 160,
          engageBlockingMonsters: false,
          stopWhen: () =>
            readActiveUnits(driver.adapter).monsters.filter(
              (u) => u.levelId === 2 && u.isHostile && !u.isDead,
            ).length >= 4,
        })
      }
      const m = driver.adapter.bridge.m
      const pGame = driver.adapter.bridge.pGame
      expect(GAME_GetEffectivePlayerCount113c(m, pGame)).toBe(px)
      const mons = new Map<number, { cls: number; maxHp: number; exp: number; stat100: number }>()
      for (const mon of readActiveUnits(driver.adapter).monsters.filter(
        (u) => u.levelId === 2 && u.isHostile && !u.isDead,
      )) {
        const ptr = SUNIT_GetServerUnit113c(m, pGame, 1, mon.unitId)
        mons.set(mon.unitId, {
          cls: mon.classId,
          maxHp: mon.maxHp,
          exp: STATLIST_GetUnitStat113c(m, ptr, 13, 0) | 0,
          stat100: STATLIST_GetUnitStat113c(m, ptr, 100, 0) | 0,
        })
      }
      return mons
    }

    const baseP1 = sampleBloodMoor(1)
    expect(baseP1.size).toBeGreaterThanOrEqual(4)
    for (const px of [2, 3, 4, 5, 6, 7, 8] as const) {
      const cur = sampleBloodMoor(px)
      const multPct = 100 + 50 * (px - 1)
      let matched = 0
      for (const [uid, b] of baseP1.entries()) {
        const c = cur.get(uid)
        if (c === undefined || c.cls !== b.cls) continue
        expect(c.stat100).toBe(px)
        expect(Math.abs(c.maxHp - Math.floor((b.maxHp * multPct) / 100))).toBeLessThanOrEqual(2)
        if (b.exp > 0) {
          expect(Math.abs(c.exp - Math.floor((b.exp * multPct) / 100))).toBeLessThanOrEqual(2)
        }
        matched++
      }
      expect(matched).toBeGreaterThanOrEqual(4)
    }
  }, 120_000)

  it('catches s2cPost packet tamper, F3+ state tamper, and counterfactual playersX/difficulty across all 4 K9-DIFF recordings', () => {
    for (const recName of [
      'k9-diff-players4-scaling',
      'k9-diff-players8-scaling',
      'k9-diff-nm-boot-sanity',
      'k9-diff-hell-boot-sanity',
    ] as const) {
      const bundle = parsePlayRecordingBundle113c(
        JSON.parse(readFileSync(join(BOT_REC_DIR, `${recName}.d2play.json`), 'utf8')),
      )
      const oracleText = gunzipSync(
        readFileSync(join(BOT_REC_DIR, `${recName}.dll-trace.ndjson.gz`)),
      ).toString('utf8')
      const lines = oracleText.split('\n').filter((l) => l.trim().length > 0)

      // 1. Flip 1 byte in an F3+ s2cPost packet -> comparator reports exact frame divergence.
      let checkedPost = false
      for (let i = 1; i < lines.length; i++) {
        const row = JSON.parse(lines[i]!) as { frame: number; s2cPost?: string[] }
        if (row.frame >= 3 && row.s2cPost !== undefined && row.s2cPost.length > 0) {
          const hex = row.s2cPost[0]!
          const flipped = (Number.parseInt(hex.slice(-2), 16) ^ 0x01).toString(16).padStart(2, '0')
          row.s2cPost[0] = hex.slice(0, -2) + flipped
          const modLines = [...lines]
          modLines[i] = JSON.stringify(row)
          const cmp = compareOracleWithRecording(
            modLines.join('\n'),
            bundle.d2cap,
            bundle.scenario.frames,
            { expectedQueue0: oracleQueue0InputsFromScenario(bundle.scenario) },
          )
          expect(cmp.firstDivergence, `${recName} s2cPost tamper`).not.toBeNull()
          expect(cmp.firstDivergence!.frame).toBe(row.frame)
          checkedPost = true
          break
        }
      }
      expect(checkedPost).toBe(true)

      // 2. Flip F3+ t1 stat column -> createUnitStateProbe reports divergence.
      let checkedState = false
      for (let i = 1; i < lines.length; i++) {
        const row = JSON.parse(lines[i]!) as { frame: number; t1?: number[][] }
        if (row.frame >= 3 && row.t1 !== undefined && row.t1.length > 0) {
          row.t1[0]![8] = (row.t1[0]![8] ?? 0) + 256
          const modLines = [...lines]
          modLines[i] = JSON.stringify(row)
          const probe = createUnitStateProbe(modLines.join('\n'))
          replayPlayRecording113c(bundle, {
            resolveAreaBootstrap,
            tables,
            onBeforeReplay: probe.onBeforeReplay,
            onFrame: probe.onFrame,
          })
          expect(probe.finish(), `${recName} t1 state tamper`).not.toBeNull()
          checkedState = true
          break
        }
      }
      expect(checkedState).toBe(true)

      // 3. Replay with altered playersX (for players4/8) or difficulty (for nm/hell) -> caught!
      const altBundle = {
        ...bundle,
        scenario: {
          ...bundle.scenario,
          ...(recName.includes('players')
            ? { playersX: bundle.scenario.playersX === 4 ? 1 : 4 }
            : { difficulty: (bundle.scenario.difficulty === 1 ? 0 : 1) as 0 | 1 | 2 }),
        },
      }
      const probeAlt = createUnitStateProbe(oracleText)
      replayPlayRecording113c(altBundle, {
        resolveAreaBootstrap,
        tables,
        onBeforeReplay: probeAlt.onBeforeReplay,
        onFrame: probeAlt.onFrame,
      })
      expect(probeAlt.finish(), `${recName} counterfactual scenario`).not.toBeNull()
    }
  }, 120_000)

  it('verifies downstream usability of all 8 committed NM/Hell saves (reqs, skills, Hellforge Cain mss, A5 9-WP + w40=0)', () => {
    const ALL_8 = [
      'k9-nm-sorc-a1-a5.d2s',
      'k9-hell-sorc-a1-a5.d2s',
      'k9-hell-pal-uber-ready.d2s',
      'k9-hell-nec-curses.d2s',
      'k9-nm-a4-hellforge.d2s',
      'k9-hell-a4-hellforge.d2s',
      'k9-nm-a5-guests.d2s',
      'k9-hell-a5-guests.d2s',
    ] as const

    for (const fname of ALL_8) {
      const raw = new Uint8Array(readFileSync(join(K9_SAVES_DIR, fname)))
      expect(verifyD2sChecksum(raw)).toBe(true)
      // Real Game.exe Save & Exit write-back writes a non-zero Unix timestamp at +0x30.
      const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
      expect(dv.getUint32(0x30, true), `${fname} real-DLL write-back timestamp`).toBeGreaterThan(0)

      const parsed = readD2sSave113c(raw, tables)
      const adapter = new LocalKernelD2gsAdapter113c({
        charName: parsed.name,
        d2s: raw,
        difficulty: parsed.activeDifficulty,
        mapSeed: 12345,
        playersX: 1,
        resolveAreaBootstrap,
        tables,
      })
      adapter.bridge.stepFrame()
      const m = adapter.bridge.m
      const pPlayer = adapter.handle.getPlayerPtr()

      // Every equipped item in live kernel memory must pass exact 1.13c `D2Common.#10244`
      // (`ITEMS_CheckRequirements113c`: base/unique level, strength, dexterity, and class reqs).
      const pInv = m.get(pPlayer, D2UnitStrc.pInventory) >>> 0
      expect(pInv).not.toBe(0)
      let pItem = INVENTORY_GetFirstItem113c(m, pInv) >>> 0
      let equippedChecked = 0
      let guard = 0
      while (pItem !== 0 && guard++ < 256) {
        const bodyLoc = ITEMS_GetBodyLocation113c(m, pItem) | 0
        if (bodyLoc > 0) {
          expect(
            ITEMS_CheckRequirements113c(m, pItem, pPlayer, 1, 0, 0, 0),
            `${fname} equipped item bodyLoc=${bodyLoc} failed ITEMS_CheckRequirements113c`,
          ).toBe(1)
          equippedChecked++
        }
        pItem = INVENTORY_GetNextItem113c(m, pItem) >>> 0
      }
      expect(equippedChecked).toBeGreaterThanOrEqual(7)

      const effSkill = (sid: number): number => {
        const pSk = SKILLS_GetSkillById113c(m, pPlayer, sid, -1)
        return pSk !== 0 ? SKILLS_GetSkillLevel113c(m, pPlayer, pSk, 1) | 0 : 0
      }

      if (fname === 'k9-hell-pal-uber-ready.d2s') {
        expect(effSkill(97)).toBeGreaterThanOrEqual(20) // Smite
        expect(effSkill(122)).toBeGreaterThanOrEqual(18) // Fanaticism
        expect(effSkill(123)).toBeGreaterThanOrEqual(20) // Conviction
        expect(effSkill(117)).toBeGreaterThanOrEqual(20) // Holy Shield
        expect(effSkill(125)).toBeGreaterThanOrEqual(1) // Salvation
        expect(STATLIST_GetUnitStat113c(m, pPlayer, 136, 0) | 0).toBeGreaterThanOrEqual(50) // Crushing Blow
        expect(STATLIST_GetUnitStat113c(m, pPlayer, 135, 0) | 0).toBeGreaterThanOrEqual(50) // Open Wounds
        // Dracul's Grasp (`uvg`) carries Life Tap on striking (`param = (82 << 6) | 10 = 5258`).
        const uvg = parsed.items.find((i) => i.code.trim() === 'uvg')
        expect(uvg).toBeDefined()
        expect(uvg!.stats.some((s) => s.param === ((82 << 6) | 10))).toBe(true)
      }

      if (fname === 'k9-hell-nec-curses.d2s') {
        expect(effSkill(91)).toBeGreaterThanOrEqual(10) // Lower Resist
        expect(effSkill(66)).toBeGreaterThanOrEqual(5) // Amplify Damage
        expect(effSkill(87)).toBeGreaterThanOrEqual(5) // Decrepify
      }

      if (fname === 'k9-nm-a5-guests.d2s' || fname === 'k9-hell-a5-guests.d2s') {
        const unlockedAreas = readUnlockedWaypointIndices113c(parsed, parsed.activeDifficulty).map(
          (idx) => WAYPOINT_AREA_IDS_113C[idx],
        )
        for (const a5Wp of [109, 111, 112, 113, 115, 123, 117, 118, 129]) {
          expect(unlockedAreas, `${fname} missing A5 WP ${a5Wp}`).toContain(a5Wp)
        }
        const exported = readD2sSave113c(adapter.exportD2s(), tables)
        expect(exported.quests[parsed.activeDifficulty]![40]).toBe(0)
      }
    }

    // Verify NM & Hell Hellforge saves obtain Mephisto's Soulstone (`mss`) from Cain (0x2A6 + 0x2A7).
    for (const fname of ['k9-nm-a4-hellforge.d2s', 'k9-hell-a4-hellforge.d2s'] as const) {
      const raw = new Uint8Array(readFileSync(join(K9_SAVES_DIR, fname)))
      const parsed = readD2sSave113c(raw, tables)
      const driver = BotDriver.create({
        d2s: raw,
        mapSeed: 12345,
        difficulty: parsed.activeDifficulty,
        playersX: 1,
        resolveAreaBootstrap,
        maxFrames: 600,
      })
      driver.stepFrames(5)
      const cain = readActiveUnits(driver.adapter).monsters.find((u) => u.classId === 246)
      expect(cain, `${fname} Cain in L103`).toBeDefined()
      driver.walkTo(cain!.x, cain!.y, { arrivalRadius: 3, maxFrames: 200 })
      driver.sendC2S(encodeInteractWithEntity(1, cain!.unitId))
      driver.stepFrames(4)
      driver.sendC2S(encodeNpcInit(cain!.unitId))
      driver.stepFrames(4)
      driver.sendC2S(encodeNpcQuestMessage(cain!.unitId, 0x2a6))
      driver.stepFrames(4)
      driver.sendC2S(encodeNpcQuestMessage(cain!.unitId, 0x2a7))
      driver.stepFrames(4)
      driver.sendC2S(encodeNpcCancel(cain!.unitId))
      driver.stepFrames(4)
      const invCodes = readPlayerInventoryItems(driver.adapter).map((i) => i.code.trim())
      expect(invCodes, `${fname} Cain grants mss`).toContain('mss')
      expect(readPlayerQuestWord(driver.adapter, 27)).toBe(0x0020)
    }
  }, 120_000)

  it('enforces live exportD2s() edge cases (bit 0 newbie clear, Classic HC death, base===null) and pRoom=0 join parity across all Acts/Modes', () => {
    // 1. Newbie bit 0 (`0x21`) is cleared to `0x20` on `pClient + 0x0A` per D2Game:0x6FD0D33C..0x6FD0D352.
    const bit0Bytes = new Uint8Array(baseSorcBytes)
    bit0Bytes[0x24] = 0x21
    writeD2sChecksum(bit0Bytes)
    const bit0Adapter = new LocalKernelD2gsAdapter113c({
      charName: 'Oracle',
      d2s: bit0Bytes,
      difficulty: 0,
      mapSeed: 12345,
      resolveAreaBootstrap,
      tables,
    })
    bit0Adapter.bridge.stepFrame()
    expect(bit0Adapter.bridge.m.u16((bit0Adapter.handle.pClient + 0x0a) >>> 0)).toBe(0x0020)
    const expBit0 = bit0Adapter.exportD2s()
    expect(verifyD2sChecksum(expBit0)).toBe(true)
    expect(expBit0[0x24]).toBe(0x20)

    // 2. Classic Hardcore (`0x04`) death sets dead bit (`0x0C`) without leaking LoD bit (`0x20`).
    const classicHcBuilt = buildPrereqSaveBytes(
      baseSorcBytes,
      {
        charClass: 1,
        difficulty: 0,
        act: 0,
        progression: 0,
        statusFlags: 0x04,
        unlockWaypointAreaIds: [1],
        questWords: {},
      },
      tables,
    )
    const chcAdapter = new LocalKernelD2gsAdapter113c({
      charName: 'Oracle',
      d2s: classicHcBuilt.bytes,
      difficulty: 0,
      mapSeed: 12345,
      resolveAreaBootstrap,
      tables,
    })
    chcAdapter.bridge.stepFrame()
    const cm = chcAdapter.bridge.m
    const cp = chcAdapter.handle.pClient
    CLIENTS_UpdateCharacterProgression113c(cm, cp, 0, 4)
    cm.setU16((cp + 0x0a) >>> 0, cm.u16((cp + 0x0a) >>> 0) | 0x0008)
    const expChc = chcAdapter.exportD2s()
    expect(verifyD2sChecksum(expChc)).toBe(true)
    expect(expChc[0x24]).toBe(0x0c)
    expect(expChc[0x25]).toBe(4)

    // 3. Fresh adapter without `.d2s` (`base === null`) exports live progression cleanly.
    const freshAdapter = new LocalKernelD2gsAdapter113c({
      charName: 'FreshChal',
      charClass: 1,
      difficulty: 0,
      mapSeed: 12345,
      resolveAreaBootstrap,
      tables,
    })
    freshAdapter.bridge.stepFrame()
    CLIENTS_UpdateCharacterProgression113c(freshAdapter.bridge.m, freshAdapter.handle.pClient, 0, 2)
    const expFresh = freshAdapter.exportD2s()
    expect(verifyD2sChecksum(expFresh)).toBe(true)
    expect(expFresh[0x24]).toBe(0x20)
    expect(expFresh[0x25]).toBe(2)

    // 4. `pRoom = 0` join quest parity across Acts 1..5 (Normal/NM/Hell) & Classic (Acts 1..4):
    //    `UNITS_GetRoom113c` must be restored post-join and `word 40` must not spuriously gain `0x0004`.
    const joinCases: readonly {
      readonly diff: 0 | 1 | 2
      readonly act: 0 | 1 | 2 | 3 | 4
      readonly statusFlags: number
      readonly prog: number
      readonly wps: readonly number[]
      readonly qwords: Record<number, number>
    }[] = [
      { diff: 0, act: 0, statusFlags: 0x20, prog: 0, wps: [1], qwords: {} },
      { diff: 0, act: 1, statusFlags: 0x20, prog: 1, wps: [1, 40], qwords: { 6: 1, 7: 1 } },
      { diff: 0, act: 2, statusFlags: 0x20, prog: 2, wps: [1, 40, 75], qwords: { 6: 1, 7: 1, 14: 1, 15: 1 } },
      { diff: 0, act: 3, statusFlags: 0x20, prog: 3, wps: [1, 40, 75, 103], qwords: { 6: 1, 7: 1, 14: 1, 15: 1, 22: 1, 23: 1 } },
      {
        diff: 0,
        act: 4,
        statusFlags: 0x20,
        prog: 4,
        wps: [1, 40, 75, 103, 109],
        qwords: { 6: 1, 7: 1, 14: 1, 15: 1, 22: 1, 23: 1, 26: 1, 28: 1, 35: 1, 36: 1, 37: 1, 38: 1, 39: 1 },
      },
      {
        diff: 1,
        act: 4,
        statusFlags: 0x20,
        prog: 5,
        wps: [1, 40, 75, 103, 109],
        qwords: { 6: 1, 7: 1, 14: 1, 15: 1, 22: 1, 23: 1, 26: 1, 28: 1, 35: 1, 36: 1, 37: 1, 38: 1, 39: 1 },
      },
      {
        diff: 2,
        act: 4,
        statusFlags: 0x20,
        prog: 10,
        wps: [1, 40, 75, 103, 109],
        qwords: { 6: 1, 7: 1, 14: 1, 15: 1, 22: 1, 23: 1, 26: 1, 28: 1, 35: 1, 36: 1, 37: 1, 38: 1, 39: 1 },
      },
      { diff: 1, act: 3, statusFlags: 0x00, prog: 4, wps: [1, 40, 75, 103], qwords: { 6: 1, 7: 1, 14: 1, 15: 1, 22: 1, 23: 1 } },
      { diff: 2, act: 3, statusFlags: 0x04, prog: 8, wps: [1, 40, 75, 103], qwords: { 6: 1, 7: 1, 14: 1, 15: 1, 22: 1, 23: 1 } },
    ]
    for (const c of joinCases) {
      const built = buildPrereqSaveBytes(
        baseSorcBytes,
        {
          charClass: 1,
          difficulty: c.diff,
          act: c.act,
          progression: c.prog,
          statusFlags: c.statusFlags,
          unlockWaypointAreaIds: [...c.wps],
          questWords: c.qwords,
        },
        tables,
      )
      const a = new LocalKernelD2gsAdapter113c({
        charName: 'Oracle',
        d2s: built.bytes,
        difficulty: c.diff,
        mapSeed: 12345,
        resolveAreaBootstrap,
        tables,
      })
      a.bridge.stepFrame()
      expect(UNITS_GetRoom113c(a.bridge.m, a.handle.getPlayerPtr()) >>> 0).not.toBe(0)
      const decoded = readD2sSave113c(a.exportD2s(), tables)
      expect(decoded.quests[c.diff]![40]).toBe(0)
      expect(decoded.statusFlags).toBe(c.statusFlags)
      expect(decoded.progression).toBe(c.prog)
    }
  }, 120_000)

  it('handles Classic 6x4 stash overflow scrubbing, implicit Classic base enforcement, and non-finite spec rejections', () => {
    // 1. Non-finite / non-numeric progression and statusFlags rejected cleanly.
    for (const badProg of [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '5' as unknown as number]) {
      expect(() =>
        validatePrereqSaveSpec({
          charClass: 1,
          difficulty: 0,
          act: 0,
          progression: badProg,
          unlockWaypointAreaIds: [1],
          questWords: {},
          outPath: 'tmp.d2s',
        }),
      ).toThrow(/\.progression/)
    }
    for (const badFlags of [Number.NaN, 0x60, '32' as unknown as number]) {
      expect(() =>
        validatePrereqSaveSpec({
          charClass: 1,
          difficulty: 0,
          act: 0,
          statusFlags: badFlags,
          unlockWaypointAreaIds: [1],
          questWords: {},
          outPath: 'tmp.d2s',
        }),
      ).toThrow(/\.statusFlags/)
    }

    // 2. Classic 6x4 stash overflow (7 x 2x2 caps = 28 cells > 24 cells in LoD 6x8 base stash):
    //    packs exactly 6 items inside 0..5 x 0..3 and produces a save that boots cleanly in TS kernel.
    const capBuilt = buildPrereqSaveBytes(
      baseSorcBytes,
      {
        charClass: 1,
        difficulty: 0,
        act: 0,
        statusFlags: 0x20,
        unlockWaypointAreaIds: [1],
        questWords: {},
        items: [{ code: 'cap', quality: 2, ilvl: 12 }],
      },
      tables,
    )
    const capParsed = readD2sSave113c(capBuilt.bytes, tables)
    const baseCap = capParsed.items.find((i) => i.code.trim() === 'cap')!
    const baseWithoutCap = capParsed.items.filter((i) => i.code.trim() !== 'cap')
    const sevenStashCaps = Array.from({ length: 7 }, (_, k) => ({
      ...baseCap,
      location: 0,
      container: 'stash' as const,
      storePage: 5,
      storagePage: 5,
      gridX: (k % 3) * 2,
      gridY: Math.floor(k / 3) * 2,
      x: (k % 3) * 2,
      y: Math.floor(k / 3) * 2,
    }))
    const lod7StashBytes = writeD2sSave113c(
      { ...capParsed, items: [...baseWithoutCap, ...sevenStashCaps] },
      tables,
    )
    const classic6Stash = buildPrereqSaveBytes(
      lod7StashBytes,
      {
        charClass: 1,
        difficulty: 0,
        act: 0,
        progression: 0,
        statusFlags: 0x00,
        unlockWaypointAreaIds: [1],
        questWords: {},
      },
      tables,
    )
    const survivingStash = classic6Stash.parsed.items.filter((i) => i.container === 'stash')
    expect(survivingStash).toHaveLength(6)
    for (const si of survivingStash) {
      expect(si.gridX + si.invWidth).toBeLessThanOrEqual(6)
      expect(si.gridY + si.invHeight).toBeLessThanOrEqual(4)
    }
    const adapter6 = new LocalKernelD2gsAdapter113c({
      charName: 'Oracle',
      d2s: classic6Stash.bytes,
      difficulty: 0,
      mapSeed: 12345,
      resolveAreaBootstrap,
      tables,
    })
    adapter6.bridge.stepFrame()
    expect(adapter6.bridge.getPlayerOwnedItems(adapter6.handle.clientId)).toHaveLength(
      classic6Stash.parsed.items.length,
    )

    // 3. Implicit Classic base save (statusFlags omitted in spec, inherited 0x00 from base):
    //    must still reject Act 5, Act 5 WPs, Act 5 quest words, expansion items, and weapon switch.
    expect(() =>
      buildPrereqSaveBytes(
        classic6Stash.bytes,
        {
          charClass: 1,
          difficulty: 0,
          act: 4,
          unlockWaypointAreaIds: [1],
          questWords: {},
        },
        tables,
      ),
    ).toThrow(/cannot start in Act 5/)
    expect(() =>
      buildPrereqSaveBytes(
        classic6Stash.bytes,
        {
          charClass: 1,
          difficulty: 0,
          act: 0,
          unlockWaypointAreaIds: [1, 109],
          questWords: {},
        },
        tables,
      ),
    ).toThrow(/Act 5 waypoint/)
    expect(() =>
      buildPrereqSaveBytes(
        classic6Stash.bytes,
        {
          charClass: 1,
          difficulty: 0,
          act: 0,
          unlockWaypointAreaIds: [1],
          questWords: { 35: 1 },
        },
        tables,
      ),
    ).toThrow(/Act 5 quest word 35/)
    expect(() =>
      buildPrereqSaveBytes(
        classic6Stash.bytes,
        {
          charClass: 1,
          difficulty: 0,
          act: 0,
          unlockWaypointAreaIds: [1],
          questWords: {},
          items: [{ code: 'cm1', quality: 4, ilvl: 12 }],
        },
        tables,
      ),
    ).toThrow(/expansion-only item code "cm1"/)
  })
})
