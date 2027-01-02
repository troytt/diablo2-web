/**
 * `#2075` (`[K8a-9]` Act 3 Group `A3G2`) focused regression tests for the five
 * real-1.13c-DLL parity fixes uncovered during the `A3G2` sweep:
 *
 * 1. `MONSTER_EndDeath113c` (`D2Game.dll:0x6FC96040`), `MONSTER_MorphMonsterClassId_6FCCFC50_113c`
 *    (`0x6FCCFC50`), and `MONSTER_InitStats113c` (`0x6FCCFDB0`):
 *    - Handles `MonStats.bSplEndDeath (+0x1A4) == 1` morphing in the K2 monster-slice world
 *      (e.g. `fetishshaman4` `281` -> `fetish4` `144` via `wMinion1`), defaulting `dllAbi = true`
 *      on `0x6FCCFC50` and unconditionally resetting `pUnit->pSkills (+0xA8)` inside `0x6FCCFDB0`
 *      so morphed monsters do not retain their prior class's skills.
 *    (`kb/monsters/d2game-monster-enddeath-splenddeath-morph-6fc96040-113c.md`)
 * 2. `PLAYER_UpdateManaRegen113c` (`D2Game.dll:0x6FC97950`):
 *    - Checks pre-add `curMana >= maxMana && delta > 0` before unlinking `STATE_MANAPOT (0x6A)`,
 *      matching real 1.13c 1-frame-later mana potion expiry.
 *    - Under `STATE_INFERNO (85)`, suppresses only natural regen (`delta = 0`) while still
 *      applying `STAT_MANARECOVERY (0x1A)`.
 *    - Clamps natural `baseRate >= 1` (`0x6FC979CE`).
 *    (`kb/stats/d2game-player-mana-regen-manapot-6fc97950-113c.md`)
 * 3. `ACT1Q4_SpawnSmithBossInBarracks_6FD08780_113c` (`D2Game.dll:0x6FD08780`, A3Q2 Gidbinn boss
 *    spawner) and `OBJ_OperateFn_SparklyChestOrTrapSpawner_6FC8EDB0_113c` (`0x6FC8EDB0`):
 *    - Passes explicit `(pCoordNode = 0, nMinCount = 3, nMaxCount = 6)` to
 *      `MONUMOD_InitBossAndMinionPackUMods_6FC448A0_113c` (`push 6; push 3`).
 *    (`kb/monsters/d2game-boss-minion-pack-bounds-6fd08780-6fc8edb0-113c.md`)
 * 4. `MONSTER_SaveInactiveMonsterNode113c` (`D2Game.dll:0x6FC3F600` -> `0x6FD03B00`):
 *    - Releases Act 3 Quest 1 (Golden Bird, `nQuestId = 0x14`, `bInit = 1`) boss slot via
 *      `ACT3Q4_OnQuestUnitDeactivate113c` when an armed Act 3 boss is compressed into inactive
 *      storage (`pQuestState+0x02 = 0`, `pQuestState+0x01 = 1`).
 *    (`kb/quests/d2game-act3q1-golden-bird-boss-deactivate-6fc3f80d-6fd03b00-113c.md`)
 * 5. `S2C 0x50` (`QuestItemState`) uninitialized stack tail normalization in
 *    `tools/oracle/import-play-recording.ts` (`compareOracleWithRecording`):
 *    - Normalizes only disassembly-proven uninitialized stack tail bytes for `wQuestId`
 *      `0x0002`, `0x0004`, `0x000D`, `0x0017`, `0x0024`, preserving strict byte comparison on all
 *      active payload fields and on `wQuestId = 0x0001`.
 *    (`kb/network/d2game-s2c-50-quest-item-state-padding-113c.md`)
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import { COLLISION_CheckMaskWithPattern1_113c } from '../../../src/server/common/collision.ts'
import {
  DUNGEON_GetLevelIdFromRoom113c,
  DUNGEON_GetRoomCoordinates113c,
} from '../../../src/server/common/dungeon.ts'
import {
  D2COMMON_GDWBITMASKS_IAT_VA_113C,
  D2COMMON_SGPT_DATATABLES_VA_113C,
  DATATABLES_OFF_113C,
} from '../../../src/server/common/inline-helpers.ts'
import {
  STATES_CheckState113c,
  STATES_ToggleState113c,
  STATLIST_AllocList113c,
  STATLIST_CreateEx113c,
  STATLIST_GetUnitStat113c,
  STATLIST_InsertSubList113c,
  STATLIST_SetStat113c,
  STATLIST_SetStatRemoveProc113c,
  STATLIST_SetState113c,
  STATLIST_SetUnitStat113c,
} from '../../../src/server/common/statlist.ts'
import {
  UNITS_GetRoom113c,
  UNITS_GetX113c,
  UNITS_GetY113c,
} from '../../../src/server/common/unit.ts'
import { MONSTER_SaveInactiveMonsterNode113c } from '../../../src/server/game/a1c-post150-f150-f276-113c.ts'
import {
  SUNIT_GetServerUnit113c,
  SUNIT_HASH_OFFSET_BY_TYPE_113C,
  SUNIT_InsertServerUnit113c,
} from '../../../src/server/game/game-strc.ts'
import { D2GAME_FP_REMOVE_TIMED_STATE_VA_113C } from '../../../src/server/game/k2-gap-melee-dot-113c.ts'
import { AIGENERAL_ForEachPackMember_6FC41490_113c } from '../../../src/server/game/k2-laneI-0x6fc3-w1-113c.ts'
import { MONSTER_EndDeath113c } from '../../../src/server/game/k2-real-s2c-combat-113c.ts'
import { D2GAME_MON_ALIGN_TABLE_PTR_VA_113C } from '../../../src/server/game/k2-w3b8-113c.ts'
import {
  ACT1Q4_SpawnSmithBossInBarracks_6FD08780_113c,
  OBJ_OperateFn_SparklyChestOrTrapSpawner_6FC8EDB0_113c,
} from '../../../src/server/game/k2-w12b1-113c.ts'
import {
  D2GAME_IAT_SGPT_DATATABLES_VA_113C,
  MONSTATS_GetRecordPtr113c,
  REGPOP_IsNearTownExitOrWaypoint113c,
  SUNIT_AllocUnitData113c,
  initD2GameGlobalsInMem113c,
} from '../../../src/server/game/regpop-spawn-113c.ts'
import { PLAYER_UpdateManaRegen113c } from '../../../src/server/game/replay-kernel-113c.ts'
import { EVENT_InitTimerQueue113c } from '../../../src/server/game/timer-wheel.ts'
import {
  D2ActStrc,
  D2ActiveRoomStrc,
  D2ItemStatCostTxt_SIZE,
  D2MonStats2Txt_SIZE,
  D2MonStatsTxt_SIZE,
  D2SkillsTxt_SIZE,
  D2UnitStrc,
} from '../../../src/server/mem/layout.generated.ts'
import { SparseMemory113c, type Memory113c } from '../../../src/server/mem/sparse-memory.ts'
import { LocalKernelD2gsAdapter113c } from '../../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'
import { compareOracleWithRecording } from '../../../tools/oracle/import-play-recording.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const TILES_PACK_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')
const A3G2_SAVE_PATH = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k8/k8a-a3-wp-marsh-flayer.d2s')

let cachedBootstrapPromise:
  | Promise<ReturnType<typeof createAreaBootstrapResolver>>
  | undefined

function getCachedAreaBootstrapResolver() {
  if (cachedBootstrapPromise === undefined) {
    cachedBootstrapPromise = loadMapServiceFromDir(TILES_PACK_DIR).then((mapService) =>
      createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService)),
    )
  }
  return cachedBootstrapPromise
}

const STAT_MANA = 8
const STAT_MAXMANA = 9
const STAT_MANARECOVERY = 26
const STATE_INFERNO = 85
const STATE_MANAPOT = 0x6a

function createKernelMemFixture() {
  const m = new SparseMemory113c()
  const pGame = m.alloc(0x2000)
  const pDataTables = m.alloc(0x1000)
  const pSgptHolder = m.alloc(4)
  initD2GameGlobalsInMem113c(m, pDataTables)
  m.setU32(pSgptHolder, pDataTables)
  m.setU32(D2COMMON_SGPT_DATATABLES_VA_113C, pDataTables)
  m.setU32(D2GAME_IAT_SGPT_DATATABLES_VA_113C, pSgptHolder)

  const pBitMasks = m.alloc(32 * 4)
  for (let b = 0; b < 32; b++) {
    m.setU32(pBitMasks + b * 4, (1 << b) >>> 0)
  }
  m.setU32(D2COMMON_GDWBITMASKS_IAT_VA_113C, pBitMasks)
  m.setU32(D2GAME_MON_ALIGN_TABLE_PTR_VA_113C, pBitMasks)

  // Minimal D2Common anim-mode lookup tables (`0x6fdf13a4..0x6fdf13d0`) and empty `gpAnimData` (`0x6fdf0b4c`).
  const pAnimModes = m.alloc(20 * 0x34)
  for (let i = 0; i < 20; i++) {
    m.setU32(pAnimModes + i * 0x34 + 0x20, 0x2020554e) // 'NU  '
  }
  const pAnimData = m.alloc(0x420)
  const pEmptyBucket = m.alloc(4)
  m.setU32(pEmptyBucket, 0)
  for (let b = 0; b < 256; b++) {
    m.setU32(pAnimData + 0x04 + b * 4, pEmptyBucket)
  }
  m.setU32(pAnimData + 0x40c, 8)
  m.setU32(pAnimData + 0x410, 256)
  m.setU32(0x6fdf0b4c, pAnimData)
  m.setU32(0x6fdf13a4, 16)
  m.setU32(0x6fdf13b0, pAnimModes)
  m.setU32(0x6fdf13c4, 20)
  m.setU32(0x6fdf13c8, 1)
  m.setU32(0x6fdf13cc, pAnimModes)
  m.setU32(0x6fdf13d0, pAnimModes)
  m.fill(0x6fddc600, 0x600, 0)

  const pCharStats = m.alloc(7 * 0xc4)
  for (let c = 0; c < 7; c++) {
    m.setU32(pCharStats + c * 0xc4 + 0x4c, 0x20687468) // 'hth '
  }
  m.setU32(pDataTables + 0xbc4, pCharStats)
  m.setU32(pDataTables + 0xbc8, 7)

  const iscCount = 360
  const pIsc = m.alloc(iscCount * D2ItemStatCostTxt_SIZE)
  for (let id = 0; id < iscCount; id++) {
    m.setU16(pIsc + id * D2ItemStatCostTxt_SIZE, id)
    m.setU32(pIsc + id * D2ItemStatCostTxt_SIZE + 4, 0x04)
  }
  m.setU32(pDataTables + DATATABLES_OFF_113C.pItemStatCostTxt, pIsc)
  m.setU32(pDataTables + DATATABLES_OFF_113C.nItemStatCostTxtRecordCount, iscCount)

  const pMonStatsTxt = m.alloc(512 * D2MonStatsTxt_SIZE)
  for (let i = 0; i < 512; i++) {
    const rec = pMonStatsTxt + i * D2MonStatsTxt_SIZE
    m.setU16(rec, i)
    m.setU16(rec + 0x02, i)
    m.setU16(rec + 0x18, i)
  }
  m.setU32(pDataTables + 0xa78, pMonStatsTxt)
  m.setU32(pDataTables + 0xa80, 512)

  const pMonStats2Txt = m.alloc(512 * D2MonStats2Txt_SIZE)
  for (let i = 0; i < 512; i++) {
    m.setU16(pMonStats2Txt + i * D2MonStats2Txt_SIZE, i)
  }
  m.setU32(pDataTables + 0xa84, pMonStats2Txt)
  m.setU32(pDataTables + 0xa8c, 512)
  m.setU32(pDataTables + 0xa90, pMonStats2Txt)
  m.setU32(pDataTables + 0xa98, 512)

  const pSkillsTxt = m.alloc(64 * D2SkillsTxt_SIZE)
  for (let i = 0; i < 64; i++) {
    m.setU16(pSkillsTxt + i * D2SkillsTxt_SIZE, i)
  }
  m.setU32(pDataTables + 0xb98, pSkillsTxt)
  m.setU32(pDataTables + 0xba0, 64)

  EVENT_InitTimerQueue113c(m, pGame)
  m.setU32(pGame + 0xa8, 1200)
  return { m, pGame, pDataTables, pMonStatsTxt, pMonStats2Txt }
}

function allocPlayerWithMana(
  f: ReturnType<typeof createKernelMemFixture>,
  curMana: number,
  maxMana: number,
) {
  const { m, pGame } = f
  const pPlayer = m.alloc(0x100)
  m.setU32(pPlayer + 0x00, 0) // UNIT_PLAYER
  m.setU32(pPlayer + 0x04, 1) // Sorceress (dwManaRegen = 120)
  m.setU32(pPlayer + 0x0c, 1)
  m.setU32(pPlayer + 0x10, 1)
  const pStatList = STATLIST_CreateEx113c(m, pPlayer, 0, 0)
  m.setU32(pPlayer + 0x5c, pStatList)
  STATLIST_SetUnitStat113c(m, pPlayer, STAT_MANA, curMana, 0)
  STATLIST_SetUnitStat113c(m, pPlayer, STAT_MAXMANA, maxMana, 0)
  SUNIT_InsertServerUnit113c(m, pGame, pPlayer)
  return { pPlayer, pStatList }
}

function allocRoomForLevel(m: SparseMemory113c, levelId: number) {
  const pRoom = m.alloc(0x80)
  const pRoom2 = m.alloc(0x80)
  const pLevel = m.alloc(0x200)
  m.setU32(pRoom + 0x10, pRoom2)
  m.setU32(pRoom2 + 0x58, pLevel)
  m.setU32(pLevel + 0x1d0, levelId)
  return { pRoom, pRoom2, pLevel }
}

function collectServerMonsterPtrs(m: Memory113c, pGame: number): Set<number> {
  const out = new Set<number>()
  const baseOff = SUNIT_HASH_OFFSET_BY_TYPE_113C[1]!
  for (let b = 0; b < 128; b++) {
    let cur = m.u32((pGame + baseOff + (b << 2)) >>> 0) >>> 0
    while (cur !== 0) {
      out.add(cur)
      cur = m.get(cur, D2UnitStrc.pGameHashNext) >>> 0
    }
  }
  return out
}

async function createHydratedFlayerJungleNonWpRoom() {
  const resolveAreaBootstrap = await getCachedAreaBootstrapResolver()
  const d2s = new Uint8Array(readFileSync(A3G2_SAVE_PATH))
  const adapter = new LocalKernelD2gsAdapter113c({
    d2s,
    mapSeed: 1001,
    areaId: 78, // Act 3 Flayer Jungle (full DRLG + real L78 RegPop)
    resolveAreaBootstrap,
  })
  adapter.stepFrames(5)
  const pPlayer = adapter.handle.getPlayerPtr()
  expect(pPlayer).not.toBe(0)
  const { m, pGame } = adapter.bridge

  // Teleport once away from the L78 waypoint safety radius so active rooms are well outside
  // `REGPOP_IsNearTownExitOrWaypoint113c` (`dwWarpDist`) and hydrated with live L78 RegPop.
  const wpX = UNITS_GetX113c(m, pPlayer) | 0
  const wpY = UNITS_GetY113c(m, pPlayer) | 0
  const clientId = adapter.handle.clientId
  adapter.bridge.feedC2SPacket(
    clientId,
    new Uint8Array([0x3c, 54, 0x00, 0x00, 0x00, 0xff, 0xff, 0xff, 0xff]),
  )
  adapter.stepFrames(2)
  const tpX = (wpX - 24) | 0
  const tpY = (wpY + 12) | 0
  adapter.bridge.feedC2SPacket(
    clientId,
    new Uint8Array([0x0c, tpX & 0xff, (tpX >> 8) & 0xff, tpY & 0xff, (tpY >> 8) & 0xff]),
  )
  adapter.stepFrames(15)

  // Walk `pAct->pRoom1` to pick a hydrated L78 room outside the waypoint safe zone that has
  // walkable unblocked floor subtiles (excluding dense river/forest border rooms).
  const pAct = m.u32((pGame + 0xbc + 2 * 4) >>> 0) >>> 0
  expect(pAct).not.toBe(0)
  const sp = m.alloc(0x20)
  let pRoom = 0
  let bestOpen = 0
  let bestX = 0
  let bestY = 0
  for (
    let cand = m.get(pAct, D2ActStrc.pRoom1) >>> 0;
    cand !== 0;
    cand = m.get(cand, D2ActiveRoomStrc.pRoomNext) >>> 0
  ) {
    if (DUNGEON_GetLevelIdFromRoom113c(m, cand) !== 78) continue
    DUNGEON_GetRoomCoordinates113c(m, cand, sp)
    const rx = m.u32(sp) | 0
    const ry = m.u32(sp + 4) | 0
    const rw = m.u32(sp + 8) | 0
    const rh = m.u32(sp + 12) | 0
    let openCount = 0
    let sampleX = 0
    let sampleY = 0
    for (let dy = 2; dy < rh - 2; dy += 2) {
      for (let dx = 2; dx < rw - 2; dx += 2) {
        const tx = (rx + dx) | 0
        const ty = (ry + dy) | 0
        if (REGPOP_IsNearTownExitOrWaypoint113c(m, cand, ty, pGame, tx) !== 0) continue
        if ((COLLISION_CheckMaskWithPattern1_113c(m, cand, tx, ty, 2, 0x3c01) & 0xffff) === 0) {
          openCount++
          if (sampleX === 0) {
            sampleX = tx
            sampleY = ty
          }
        }
      }
    }
    if (openCount > bestOpen) {
      bestOpen = openCount
      pRoom = cand
      bestX = sampleX
      bestY = sampleY
    }
  }
  expect(pRoom).not.toBe(0)
  expect(bestOpen).toBeGreaterThan(10)
  return { adapter, m, pGame, pPlayer, pRoom, x: bestX, y: bestY }
}

describe('[#2075 / K8a-9] Act 3 Group A3G2 real-1.13c-DLL parity fixes', () => {
  it('PLAYER_UpdateManaRegen113c (0x6FC97950) keeps STATE_MANAPOT through the clamping tick and removes it on the next tick', () => {
    const f = createKernelMemFixture()
    const { m } = f
    const maxMana = 100 << 8 // 25600
    // Start 100 units below maxMana with a +500/tick mana potion sub-list (`STATE_MANAPOT = 0x6A`).
    const { pPlayer, pStatList } = allocPlayerWithMana(f, maxMana - 100, maxMana)
    const pPotList = STATLIST_AllocList113c(m, 0x00000044, 9999, 0, 1)
    STATLIST_SetState113c(m, pPotList, STATE_MANAPOT)
    STATLIST_SetStatRemoveProc113c(m, pPotList, D2GAME_FP_REMOVE_TIMED_STATE_VA_113C)
    STATLIST_SetStat113c(m, pPotList, STAT_MANARECOVERY, 500, 0)
    STATLIST_InsertSubList113c(m, pStatList, pPotList)
    STATES_ToggleState113c(m, pPlayer, STATE_MANAPOT, 1)

    // Tick 1: pre-add curMana < maxMana, so mana clamps to maxMana and STATE_MANAPOT remains active!
    PLAYER_UpdateManaRegen113c(m, pPlayer)
    expect(STATLIST_GetUnitStat113c(m, pPlayer, STAT_MANA, 0)).toBe(maxMana)
    expect(STATES_CheckState113c(m, pPlayer, STATE_MANAPOT)).not.toBe(0)

    // Tick 2: pre-add curMana >= maxMana && delta > 0 -> STATE_MANAPOT is removed now!
    PLAYER_UpdateManaRegen113c(m, pPlayer)
    expect(STATLIST_GetUnitStat113c(m, pPlayer, STAT_MANA, 0)).toBe(maxMana)
    expect(STATES_CheckState113c(m, pPlayer, STATE_MANAPOT)).toBe(0)
  })

  it('PLAYER_UpdateManaRegen113c (0x6FC97950) under STATE_INFERNO (85) skips natural regen but still adds STAT_MANARECOVERY', () => {
    const f = createKernelMemFixture()
    const { m } = f
    const maxMana = 100 << 8
    const startMana = 50 << 8
    const { pPlayer } = allocPlayerWithMana(f, startMana, maxMana)
    STATES_ToggleState113c(m, pPlayer, STATE_INFERNO, 1)
    STATLIST_SetUnitStat113c(m, pPlayer, STAT_MANARECOVERY, 320, 0)

    PLAYER_UpdateManaRegen113c(m, pPlayer)
    // Only the +320 STAT_MANARECOVERY applies (natural Sorceress regen is skipped while channeling Inferno).
    expect(STATLIST_GetUnitStat113c(m, pPlayer, STAT_MANA, 0)).toBe(startMana + 320)
  })

  it('MONSTER_EndDeath113c (0x6FC96040) morphs bSplEndDeath=1 Fetish Shaman (281) into Fetish (144) and resets pSkills', () => {
    const f = createKernelMemFixture()
    const { m, pGame, pMonStatsTxt } = f
    const { pRoom } = allocRoomForLevel(m, 78)

    // Mark sgptDataTables item table sentinel loaded so isSgptDataTablesLoaded113c(m) returns true.
    m.setU32(0x6fdefb94, 1)
    m.setU32(0x6fdefb98, m.alloc(0x1b0))

    // Configure Fetish Shaman (281) -> bSplEndDeath = 1 (+0x1A4), wMinion1 = 144 (+0x26),
    // and mark target Fetish (144) enabled (`MonStats+0x0f` bit 1 = 0x02).
    const shamanRec = pMonStatsTxt + 281 * D2MonStatsTxt_SIZE
    const fetishRec = pMonStatsTxt + 144 * D2MonStatsTxt_SIZE
    m.setU8(shamanRec + 0x1a4, 1)
    m.setU16(shamanRec + 0x26, 144)
    m.setU8(fetishRec + 0x0f, 0x02)

    const pUnit = m.alloc(0x100)
    const pMonData = m.alloc(0x60)
    const pAiControl = m.alloc(0x40)
    const pAiGeneral = m.alloc(0x40)
    const pPath = m.alloc(0x200)
    const pOldSkills = m.alloc(0x40)
    m.setU32(pUnit + 0x00, 1) // UNIT_MONSTER
    m.setU32(pUnit + 0x04, 281) // fetishshaman4
    m.setU32(pUnit + 0x0c, 777)
    m.setU32(pUnit + 0x10, 0) // MONMODE_DEATH
    m.setU32(pUnit + 0x14, pMonData)
    m.setU32(pUnit + 0x20, 0x12345678)
    m.setU32(pUnit + 0x24, 0x0000029a)
    m.setU32(pUnit + 0x2c, pPath)
    m.setU32(pUnit + 0xa8, pOldSkills)
    m.setU16(pPath + 0x02, 5100)
    m.setU16(pPath + 0x06, 3500)
    m.setU32(pPath + 0x1c, pRoom)
    m.setU32(pPath + 0x30, pUnit)
    m.setU32(pMonData + 0x00, shamanRec)
    m.setU32(pMonData + 0x28, pAiGeneral)
    m.setU32(pMonData + 0x2c, pAiControl)
    const pStatList = STATLIST_CreateEx113c(m, pUnit, 0, 0)
    m.setU32(pUnit + 0x5c, pStatList)
    STATLIST_SetUnitStat113c(m, pUnit, 6, 0, 0)
    STATLIST_SetUnitStat113c(m, pUnit, 7, 100 << 8, 0)
    SUNIT_InsertServerUnit113c(m, pGame, pUnit)

    const world = {
      m,
      pGame,
      pathUnitByPtr: new Map(),
      s2cSink: undefined,
    }
    MONSTER_EndDeath113c(world as never, pUnit)

    expect(m.u32(pUnit + 0x04)).toBe(144)
    expect(m.u32(pUnit + 0x0c)).toBe(777)
    expect(m.u32(pUnit + 0x10)).toBe(1) // MONMODE_NEUTRAL
    expect(m.u32(pUnit + 0xa8)).not.toBe(pOldSkills)
    expect(m.u32(pUnit + 0xa8)).not.toBe(0)
  })

  it('MONSTER_SaveInactiveMonsterNode113c (0x6FC3F600) releases Act 3 Golden Bird boss slot via 0x6FD03B00', () => {
    const f = createKernelMemFixture()
    const { m, pGame, pMonStatsTxt } = f
    const { pRoom } = allocRoomForLevel(m, 78) // Act 3 Flayer Jungle

    // Set up Act 3 Q1 (Golden Bird, nQuestId = 0x14, bInit = 1) armed on boss GUID 43.
    const pQuest = m.alloc(0x100)
    const pQuestState = m.alloc(0x20)
    m.setU32(pQuest + 0x00, 0x12)
    m.setU8(pQuest + 0x0a, 1) // bInit = 1
    m.setU32(pQuest + 0x18, pQuestState)
    m.setU32(pQuest + 0xe0, 0x14) // Golden Bird quest bit ID
    m.setU8(pQuestState + 0x01, 0) // bReadyToBindBoss = 0
    m.setU8(pQuestState + 0x02, 1) // bBossCurrentlyBound = 1
    m.setU32(pQuestState + 0x04, 43) // dwBossGuid = 43

    const pQuestNode = m.alloc(8)
    m.setU32(pQuestNode + 0x00, pQuest)
    m.setU32(pQuestNode + 0x04, 0)

    const pUnit = m.alloc(0x100)
    const pMonData = m.alloc(0x60)
    const pPath = m.alloc(0x40)
    m.setU32(pUnit + 0x00, 1) // UNIT_MONSTER
    m.setU32(pUnit + 0x04, 144)
    m.setU32(pUnit + 0x0c, 43) // matching boss GUID
    m.setU32(pUnit + 0x10, 1)
    m.setU32(pUnit + 0x14, pMonData)
    m.setU32(pUnit + 0x2c, pPath)
    m.setU32(pUnit + 0x74, pQuestNode)
    m.setU32(pPath + 0x1c, pRoom)
    m.setU32(pMonData + 0x00, pMonStatsTxt + 144 * D2MonStatsTxt_SIZE)
    m.setU8(pMonData + 0x16, 0x09) // bUnique | bBoss
    const pStatList = STATLIST_CreateEx113c(m, pUnit, 0, 0)
    m.setU32(pUnit + 0x5c, pStatList)

    MONSTER_SaveInactiveMonsterNode113c(m, pGame, pUnit)

    expect(m.u8(pQuestState + 0x02)).toBe(0)
    expect(m.u8(pQuestState + 0x01)).toBe(1)
  })

  it('0x6FD08780 (Gidbinn boss spawner) spawns boss 0x197 with [3, 6] pack minions in a hydrated room (not MonStats fallback)', async () => {
    const { m, pGame, pRoom } = await createHydratedFlayerJungleNonWpRoom()
    const beforeMonsters = collectServerMonsterPtrs(m, pGame)

    // Verify that omitting explicit (0, 3, 6) would hit a misaligned MonStats[0x197]+0x22/+0x24
    // fallback outside [3, 6], ensuring this test genuinely breaks if k2-w12b1-113c.ts:4222 reverts.
    const pFetish11Txt = MONSTATS_GetRecordPtr113c(m, 0x197) >>> 0
    expect(pFetish11Txt).not.toBe(0)
    const fallbackMin = (m.u16((pFetish11Txt + 0x22) >>> 0) << 16) >> 16
    const fallbackMax = (m.u16((pFetish11Txt + 0x24) >>> 0) << 16) >> 16
    expect(fallbackMin < 3 || fallbackMin > 6 || fallbackMax < 3 || fallbackMax > 6).toBe(true)

    const pQuestState = m.alloc(0x30)
    m.setU8(pQuestState + 0x03, 1)
    m.setU8(pQuestState + 0x02, 0)
    ACT1Q4_SpawnSmithBossInBarracks_6FD08780_113c(m as SparseMemory113c, pQuestState, pRoom, pGame)

    expect(m.u8(pQuestState + 0x04)).toBe(0)
    expect(m.u8(pQuestState + 0x03)).toBe(0)
    expect(m.u8(pQuestState + 0x02)).toBe(1)
    const bossGuid = m.u32(pQuestState + 0x24) >>> 0
    expect(bossGuid).not.toBe(0)

    const pBoss = SUNIT_GetServerUnit113c(m, pGame, 1, bossGuid) >>> 0
    expect(pBoss).not.toBe(0)
    expect(m.u32((pBoss + 0x04) >>> 0)).toBe(0x197)

    let packMinionCount = 0
    AIGENERAL_ForEachPackMember_6FC41490_113c(
      m,
      pBoss,
      () => {
        packMinionCount++
      },
      0,
      0,
    )
    const afterMonsters = collectServerMonsterPtrs(m, pGame)
    const spawnedCount = [...afterMonsters].filter((p) => !beforeMonsters.has(p)).length

    expect(packMinionCount).toBeGreaterThanOrEqual(3)
    expect(packMinionCount).toBeLessThanOrEqual(6)
    expect(spawnedCount).toBe(1 + packMinionCount)
  })

  it('0x6FC8EDB0 (Sparkly chest ambush spawner) spawns unique boss with [3, 6] pack minions in a hydrated room', async () => {
    const { m, pGame, pPlayer, pRoom, x, y } = await createHydratedFlayerJungleNonWpRoom()
    const beforeMonsters = collectServerMonsterPtrs(m, pGame)

    // Spawn an unopened Sparkly Chest (Obj 397) in Flayer Jungle (L78) and operate it with seed (0, 0)
    // so `rem = 0 <= ObjTxt+0x194` deterministically triggers the ambush unique pack branch.
    const pChest = SUNIT_AllocUnitData113c(m, 2, 397, x, y, pGame, pRoom, 1, 0, 0) >>> 0
    expect(pChest).not.toBe(0)
    const pSeed = m.alloc(8)
    const pOperateArgs = m.alloc(0x20)
    m.setU32(pOperateArgs + 0x00, pGame)
    m.setU32(pOperateArgs + 0x04, pChest)
    m.setU32(pOperateArgs + 0x08, pPlayer)
    m.setU32(pOperateArgs + 0x0c, pSeed)
    m.setU32(pOperateArgs + 0x10, 397)

    // Retry only if the chest TC rolls NoDrop (leaving mode == 0); once treasure drops,
    // mode flips to 1 and `rem = 0 <= ObjTxt+0x194` deterministically triggers the ambush pack.
    let ret = 0
    for (let attempt = 0; attempt < 16 && m.u32((pChest + 0x10) >>> 0) === 0; attempt++) {
      m.setU32(pSeed, 0)
      m.setU32(pSeed + 4, 0)
      ret = OBJ_OperateFn_SparklyChestOrTrapSpawner_6FC8EDB0_113c(
        m as SparseMemory113c,
        pOperateArgs,
      )
    }
    expect(ret).toBe(1)
    expect(m.u32((pChest + 0x10) >>> 0)).toBe(1)

    const afterMonsters = collectServerMonsterPtrs(m, pGame)
    const spawned = [...afterMonsters].filter((p) => !beforeMonsters.has(p))
    const uniqueBosses = spawned.filter((p) => {
      const pMonData = m.u32((p + 0x14) >>> 0) >>> 0
      return pMonData !== 0 && (m.u8((pMonData + 0x16) >>> 0) & 0x08) !== 0
    })
    expect(uniqueBosses.length).toBe(1)
    const pBoss = uniqueBosses[0]!

    // Confirm the spawned boss class's MonStats+0x22/+0x24 fallback would NOT equal [3, 6].
    const bossClassId = m.u32((pBoss + 0x04) >>> 0) | 0
    const pBossTxt = MONSTATS_GetRecordPtr113c(m, bossClassId) >>> 0
    expect(pBossTxt).not.toBe(0)
    const fallbackMin = (m.u16((pBossTxt + 0x22) >>> 0) << 16) >> 16
    const fallbackMax = (m.u16((pBossTxt + 0x24) >>> 0) << 16) >> 16
    expect(fallbackMin < 3 || fallbackMin > 6 || fallbackMax < 3 || fallbackMax > 6).toBe(true)

    let packMinionCount = 0
    AIGENERAL_ForEachPackMember_6FC41490_113c(
      m,
      pBoss,
      () => {
        packMinionCount++
      },
      0,
      0,
    )
    expect(packMinionCount).toBeGreaterThanOrEqual(3)
    expect(packMinionCount).toBeLessThanOrEqual(6)
    expect(spawned.length).toBe(1 + packMinionCount)
  })

  it('compareOracleWithRecording normalizes only proven uninitialized stack tail bytes across all 5 short S2C 0x50 builders', () => {
    const mkOracle = (hex: string) =>
      [
        JSON.stringify({ schema: 'd2oracle/1' }),
        JSON.stringify({ frame: 3, s2c: [hex] }),
      ].join('\n')
    const mkCap = (hex: string) =>
      JSON.stringify({ conn: 'game', dir: 's2c', t: 1120, hex })

    // All 5 disassembly-proven short S2C 0x50 builders (activePrefixBytes in bytes, incl. opcode):
    // - 0x0002 (0x6FCE119D, free quest merc): +0..+4 active (5B), +5..+14 tail (10B)
    // - 0x0004 (0x6FC847FA, Cairn stone order): +0..+12 active (13B), +13..+14 tail (2B)
    // - 0x000D (0x6FCE4B38, Horazon True Tomb): +0..+4 active (5B), +5..+14 tail (10B)
    // - 0x0017 (0x6FCDBD56, A4Q3 Diablo): +0..+2 active (3B), +3..+14 tail (12B)
    // - 0x0024 (0x6FC78A68, A5Q6 Worldstone): +0..+4 active (5B), +5..+14 tail (10B)
    const shortBuilders: ReadonlyArray<{
      readonly label: string
      readonly activeHex: string
      readonly tailHex: string
      readonly mutatedLastActiveHex: string
    }> = [
      {
        label: '0x0002 free quest merc',
        activeHex: '5002001204',
        tailHex: 'd0d76f80e375023701fe',
        mutatedLastActiveHex: '5002001205',
      },
      {
        label: '0x0004 Cairn stone order',
        activeHex: '50040001000200030004000500',
        tailHex: 'beef',
        mutatedLastActiveHex: '50040001000200030004000501',
      },
      {
        label: '0x000D Horazon True Tomb',
        activeHex: '500d004200',
        tailHex: 'deadbeefcafebabe1234',
        mutatedLastActiveHex: '500d004201',
      },
      {
        label: '0x0017 A4Q3 Diablo',
        activeHex: '501700',
        tailHex: '0102030405060708090a0b0c',
        mutatedLastActiveHex: '501701',
      },
      {
        label: '0x0024 A5Q6 Worldstone',
        activeHex: '5024000100',
        tailHex: 'a1b2c3d4e5f60718293a',
        mutatedLastActiveHex: '5024000101',
      },
    ]

    for (const c of shortBuilders) {
      const zeroTail = '00'.repeat(c.tailHex.length / 2)
      expect(c.activeHex.length + c.tailHex.length, c.label).toBe(30)

      // Uninitialized stack residue in tail bytes MUST normalize cleanly.
      const repTail = compareOracleWithRecording(
        mkOracle(c.activeHex + c.tailHex),
        mkCap(c.activeHex + zeroTail),
        3,
        { legacyInFrameOnlyTrace: true },
      )
      expect(repTail.firstDivergence, `${c.label}: tail residue`).toBeNull()

      // Mutating the final active payload byte MUST STILL DIVERGE.
      const repActive = compareOracleWithRecording(
        mkOracle(c.activeHex + zeroTail),
        mkCap(c.mutatedLastActiveHex + zeroTail),
        3,
        { legacyInFrameOnlyTrace: true },
      )
      expect(repActive.firstDivergence?.frame, `${c.label}: active payload`).toBe(3)
    }

    // wQuestId = 0x0001 (full 15B quest log @ 0x6FC55832): trailing bytes MUST remain strict!
    const repQ1Bad = compareOracleWithRecording(
      mkOracle('500100000000000000000000000001'),
      mkCap('500100000000000000000000000000'),
      3,
      { legacyInFrameOnlyTrace: true },
    )
    expect(repQ1Bad.firstDivergence?.frame).toBe(3)

    // Unknown/non-short wQuestId (0x0099): trailing bytes MUST remain strict!
    const repUnknownBad = compareOracleWithRecording(
      mkOracle('509900000000000000000000000001'),
      mkCap('509900000000000000000000000000'),
      3,
      { legacyInFrameOnlyTrace: true },
    )
    expect(repUnknownBad.firstDivergence?.frame).toBe(3)
  })
})
