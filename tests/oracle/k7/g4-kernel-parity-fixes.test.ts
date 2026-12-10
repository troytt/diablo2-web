/**
 * `#2063` (Milestone #38 Group G4): focused regression tests pinning every 1.13c kernel,
 * catalog, and goal parity fix discovered and resolved during G4 real-DLL verification:
 *
 * 1. `MONSTER_AssignAuraEnchantedSkill_6FC44CD0_113c` (`D2Game:0x6FC44CD0`, `MonUMod #30`):
 *    uses re-entrant zero-initialized `withW10B1Stack(m, 8, ...)` for its stack-local
 *    `D2SeedStrc` instead of reading/restoring uninitialized low-memory `0x004000f0`
 *    (which crashed live full-DRLG `SparseMemory113c` with `read of unloaded byte 0x4000f0`).
 * 2. `SKILLS_SrvDo_Telekinesis_6FC631C0_113c` (`D2Game:0x6FC631C0`):
 *    sibling class-of-bug sweep migrating its 3 hardcoded `0x004000f8..0x00400100` scratch
 *    slots (`pDmg`, `pOutErr`, `pOutFlag`) to re-entrant `withW10B1Stack(...)`.
 * 3. `MONSTER_EndToAiOrNeutral` (`D2Game:0x6FC96BF0`, `0x6FD2F14C[mode] == 1` for WALK/RUN):
 *    removes the stale synthetic `refreshLivingMonsterFootprintIfRoomGrid113c` hook from
 *    `preserveMonsterSameRoomCoordNode113c` (`replay-kernel-113c.ts`) so finishing `WALK`
 *    into an idle `NEUTRAL` stall does NOT spuriously invoke `D2Common.#10713`
 *    (`PATH_AddUnitCollisionFootprint`) or re-stamp an overlapped cleared `0x0100` cell,
 *    matching `D2Game.dll` where `0x6FC95E9E` inside `MONSTER_StartMode` (`0x6FC95E10`) is
 *    the sole call site (resolved `g4-hole-l1-l2` F275 -> F349 Fire Ball collision divergence).
 * 4. G4 content coverage:
 *    - `g4-black-marsh-alt-seed-2` (`seed=67894`) spawns `207` (`crownest2`) in L6 Black Marsh.
 *    - `g4-a1q4-forgotten-tower` exercises the complete 400-frame `towerchestspawner` (`#332`)
 *      burst through Countess Chest opening (`0x0E` mode `2`), gold fountain eruption, and
 *      `S2C 0x2C` quest stinger `0x5C`.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import { PATH_SetTargetUnit113c } from '../../../src/d2kern-113c/common/path.ts'
import { STATLIST_GetUnitStat113c, STATLIST_SetUnitStat113c } from '../../../src/d2kern-113c/common/statlist.ts'
import { SUNIT_GetServerUnit113c } from '../../../src/d2kern-113c/game/game-strc.ts'
import {
  MONSTER_AssignAuraEnchantedSkill_6FC44CD0_113c,
  SKILLS_SrvDo_Telekinesis_6FC631C0_113c,
} from '../../../src/d2kern-113c/game/k2-w10b1-113c.ts'
import { ensureKernelRuntimeHooksRegistered113c } from '../../../src/d2kern-113c/game/replay-kernel-113c.ts'
import {
  D2SkillListStrc,
  D2SkillsTxt,
  D2SkillStrc,
  D2UnitStrc,
} from '../../../src/d2kern-113c/mem/layout.generated.ts'
import type { SparseMemory113c } from '../../../src/d2kern-113c/mem/sparse-memory.ts'
import { getDefault113cItemDataTables } from '../../../src/netproto/index.ts'
import {
  LocalKernelD2gsAdapter113c,
  parsePlayRecordingBundle113c,
  replayPlayRecording113c,
} from '../../../src/server/index.ts'
import { createAreaBootstrapResolver } from '../../../src/server/world/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'
import { loadAndValidateAct1Catalog } from '../../../tools/oracle/act1-catalog-schema.ts'
import {
  BotDriver,
  readLoadedCollisionGrid,
  runAct1CatalogGoal,
} from '../../../tools/oracle/bot/index.ts'

const REPO_ROOT = resolve(import.meta.dirname, '../../..')

function isUnloadedAddr(m: SparseMemory113c, addr: number): boolean {
  try {
    m.u8(addr >>> 0)
    return false
  } catch {
    return true
  }
}

function readRightSkillId(m: SparseMemory113c, pUnit: number): number {
  const pSkills = m.get(pUnit, D2UnitStrc.pSkills) >>> 0
  if (pSkills === 0) return 0
  const pRight = m.get(pSkills, D2SkillListStrc.pRightSkill) >>> 0
  if (pRight === 0) return 0
  const pTxt = m.get(pRight, D2SkillStrc.pSkillsTxt) >>> 0
  if (pTxt === 0) return 0
  return m.get(pTxt, D2SkillsTxt.wSkillId) & 0xffff
}

describe('[#2063] G4 kernel & bot parity regressions', () => {
  it('MONSTER_AssignAuraEnchantedSkill_6FC44CD0_113c runs cleanly without pre-filled 0x004000f0 and honors boss/wUniqueNo gates', () => {
    ensureKernelRuntimeHooksRegistered113c()
    const adapter = new LocalKernelD2gsAdapter113c({ areaId: 6, x: 5258, y: 5258, classId: 1 })
    const bridge = adapter.bridge
    const m = bridge.m

    // Precondition: 0x004000f0..0x004000f7 is NOT loaded in fresh SparseMemory113c.
    expect(isUnloadedAddr(m, 0x004000f0)).toBe(true)

    const { pMonster: pBoss } = bridge.createKernelMonsterInRoom({
      classId: 20, // fallen2
      x: 5262,
      y: 5258,
      hp: 100,
      maxHp: 100,
    })
    STATLIST_SetUnitStat113c(m, pBoss, 12, 12, 0) // mlvl = 12 (eligible pool: 6 auras)
    const pMonData = m.get(pBoss, D2UnitStrc.pUnitData) >>> 0
    expect(pMonData).toBeGreaterThan(0)
    m.setU16((pMonData + 0x14) >>> 0, 0x1234) // deterministic wNameSeed

    // Minion call (`bBoss = 0`) is a no-op.
    expect(() => MONSTER_AssignAuraEnchantedSkill_6FC44CD0_113c(m, pBoss, 0)).not.toThrow()
    expect(readRightSkillId(m, pBoss)).toBe(0)
    expect(isUnloadedAddr(m, 0x004000f0)).toBe(true)

    // Boss call (`bBoss = 1`) must NOT throw and must assign an eligible aura from 0x6FD2E4A0.
    expect(() => MONSTER_AssignAuraEnchantedSkill_6FC44CD0_113c(m, pBoss, 1)).not.toThrow()
    expect(isUnloadedAddr(m, 0x004000f0)).toBe(true)
    const eligibleAuras = [98, 102, 108, 114, 123, 122]
    expect(eligibleAuras.includes(readRightSkillId(m, pBoss))).toBe(true)

    // SuperUnique `wUniqueNo == 0x25` (`+0x26`) deterministically forces index 5 (Fanaticism = 122).
    const { pMonster: pSuper } = bridge.createKernelMonsterInRoom({
      classId: 20,
      x: 5264,
      y: 5258,
      hp: 100,
      maxHp: 100,
    })
    STATLIST_SetUnitStat113c(m, pSuper, 12, 12, 0)
    const pSuperData = m.get(pSuper, D2UnitStrc.pUnitData) >>> 0
    m.setU16((pSuperData + 0x26) >>> 0, 0x25)
    expect(() => MONSTER_AssignAuraEnchantedSkill_6FC44CD0_113c(m, pSuper, 1)).not.toThrow()
    expect(readRightSkillId(m, pSuper)).toBe(122)
    expect(isUnloadedAddr(m, 0x004000f0)).toBe(true)
  })

  it('SKILLS_SrvDo_Telekinesis_6FC631C0_113c uses withW10B1Stack instead of low-memory 0x004000f8..0x00400100 across monster, item, and object targets', () => {
    ensureKernelRuntimeHooksRegistered113c()
    const adapter = new LocalKernelD2gsAdapter113c({ areaId: 6, x: 5258, y: 5258, classId: 1 })
    const bridge = adapter.bridge
    const m = bridge.m
    const pGame = bridge.pGame
    const pPlayer = adapter.handle.getPlayerPtr()
    const pPlayerPath = m.get(pPlayer, D2UnitStrc.pPath) >>> 0

    expect(isUnloadedAddr(m, 0x004000f8)).toBe(true)
    expect(isUnloadedAddr(m, 0x004000fc)).toBe(true)
    expect(isUnloadedAddr(m, 0x00400100)).toBe(true)

    // 1. targetType === 1 (monster): exercises pDmg stack frame (formerly 0x00400100).
    const { pMonster } = bridge.createKernelMonsterInRoom({
      classId: 20,
      x: 5262,
      y: 5258,
      hp: 500,
      maxHp: 500,
    })
    PATH_SetTargetUnit113c(m, pPlayerPath, pMonster)
    expect(SKILLS_SrvDo_Telekinesis_6FC631C0_113c(m, pGame, pPlayer, 43, 1)).toBe(1)
    expect(isUnloadedAddr(m, 0x00400100)).toBe(true)

    // 2. targetType === 4 (pickable ground item, ITEMTYPE_GOLD 0x04): exercises pOutErr stack slot (formerly 0x004000f8).
    const goldBefore = STATLIST_GetUnitStat113c(m, pPlayer, 14, 0) | 0
    const spawnedGold = bridge.spawnGroundItemInRoom({ code: 'gld', quantity: 50 }, 5261, 5258)
    const pGold = SUNIT_GetServerUnit113c(m, pGame, 4, spawnedGold.id >>> 0) >>> 0
    expect(pGold).toBeGreaterThan(0)
    expect(m.u32(pGold)).toBe(4)
    PATH_SetTargetUnit113c(m, pPlayerPath, pGold)
    expect(SKILLS_SrvDo_Telekinesis_6FC631C0_113c(m, pGame, pPlayer, 43, 1)).toBe(1)
    expect((STATLIST_GetUnitStat113c(m, pPlayer, 14, 0) | 0) - goldBefore).toBe(50)
    expect(isUnloadedAddr(m, 0x004000f8)).toBe(true)

    // 3. targetType === 2 (room object): exercises pOutFlag stack slot (formerly 0x004000fc).
    const { pObject } = bridge.spawnObjectInRoom({
      classId: 5, // Large Chest (operateFn=1)
      x: 5260,
      y: 5258,
      mode: 0,
    })
    expect(m.u32(pObject)).toBe(2)
    expect(m.get(pObject, D2UnitStrc.dwAnimMode) | 0).toBe(0)
    PATH_SetTargetUnit113c(m, pPlayerPath, pObject)
    expect(SKILLS_SrvDo_Telekinesis_6FC631C0_113c(m, pGame, pPlayer, 43, 1)).toBe(1)
    expect(m.get(pObject, D2UnitStrc.dwAnimMode) | 0).not.toBe(0)
    expect(isUnloadedAddr(m, 0x004000f8)).toBe(true)
    expect(isUnloadedAddr(m, 0x004000fc)).toBe(true)
    expect(isUnloadedAddr(m, 0x00400100)).toBe(true)
  })

  it('MONSTER_EndToAiOrNeutral (0x6FC96BF0) WALK->NEUTRAL inline AI stall does NOT re-stamp overlapped cleared 0x0100 collision cells (g4-hole-l1-l2 F275/F349)', async () => {
    const mapService = await loadMapServiceFromDir(resolve(REPO_ROOT, 'public/act-packs/tiles'))
    const resolveAreaBootstrap = createAreaBootstrapResolver(
      createMapServiceAreaLevelSource(mapService),
    )
    const bundlePath = resolve(
      REPO_ROOT,
      'tests/fixtures/oracle/play/bot-recordings/g4-hole-l1-l2.d2play.json',
    )
    const bundle = parsePlayRecordingBundle113c(JSON.parse(readFileSync(bundlePath, 'utf8')))

    let maskAtF275: number | null = null
    let maskAtF348: number | null = null
    let mon14ModeAtF349 = -1
    let mon15ModeAtF349 = -1
    let mon15ModeAtF350 = -1

    const truncatedBundle = {
      ...bundle,
      scenario: {
        ...bundle.scenario,
        frames: 352,
        inputs: bundle.scenario.inputs.filter((inp) => inp.frame <= 352),
      },
    }
    replayPlayRecording113c(truncatedBundle, {
      resolveAreaBootstrap,
      onFrame: (adapter) => {
        const frame = adapter.bridge.frame
        if (frame === 275) {
          maskAtF275 = readLoadedCollisionGrid(adapter).getMask(15065, 5633)
        } else if (frame === 348) {
          maskAtF348 = readLoadedCollisionGrid(adapter).getMask(15065, 5633)
        } else if (frame === 349 || frame === 350) {
          const m = adapter.bridge.m
          const pGame = adapter.bridge.pGame
          const pAct = m.u32((pGame + 0xbc) >>> 0) >>> 0
          let pRoom = m.u32((pAct + 0x10) >>> 0) >>> 0
          let rg = 0
          while (pRoom !== 0 && rg++ < 256) {
            let pU = m.u32((pRoom + 0x74) >>> 0) >>> 0
            let ug = 0
            while (pU !== 0 && ug++ < 1024) {
              if (m.u32(pU) === 1) {
                const uid = m.u32((pU + 0x0c) >>> 0) >>> 0
                const mode = m.u32((pU + 0x10) >>> 0) | 0
                if (frame === 349 && uid === 14) mon14ModeAtF349 = mode
                if (frame === 349 && uid === 15) mon15ModeAtF349 = mode
                if (frame === 350 && uid === 15) mon15ModeAtF350 = mode
              }
              pU = m.u32((pU + 0xe8) >>> 0) >>> 0
            }
            pRoom = m.u32((pRoom + 0x7c) >>> 0) >>> 0
          }
        }
      },
    })

    // On F275 Monster 18 stepped away from (15065,5632), clearing (15065,5633); Monster 15's
    // WALK->NEUTRAL inline AI stall must NOT re-stamp 0x0100 onto (15065,5633).
    expect((maskAtF275 ?? 0xffff) & 0x0100).toBe(0)
    expect((maskAtF348 ?? 0xffff) & 0x0100).toBe(0)
    // Fire Ball #97 passes through (15065,5633) on F349 without hitting and kills Monster 15 on F350.
    expect(mon14ModeAtF349).toBe(1)
    expect(mon15ModeAtF349).toBe(1)
    expect(mon15ModeAtF350).toBe(0)
  })

  it('g4-black-marsh-alt-seed-2 (seed=67894) spawns 207 (crownest2) in L6 Black Marsh and g4-a1q4-forgotten-tower captures full 400-frame Countess Chest burst + 0x5C stinger', async () => {
    const catalog = loadAndValidateAct1Catalog(
      resolve(REPO_ROOT, 'tools/oracle/act1-normal-catalog.json'),
    )
    const altCell = catalog.cells.find((c) => c.cellId === 'g4-black-marsh-alt-seed-2')
    expect(altCell).toBeDefined()
    expect(altCell?.seed).toBe(67894)

    const mapService = await loadMapServiceFromDir(resolve(REPO_ROOT, 'public/act-packs/tiles'))
    const resolveAreaBootstrap = createAreaBootstrapResolver(
      createMapServiceAreaLevelSource(mapService),
    )
    const tables = getDefault113cItemDataTables()
    const d2s = new Uint8Array(readFileSync(resolve(REPO_ROOT, altCell!.prereqSave)))
    const driver = BotDriver.create({
      d2s,
      mapSeed: altCell!.seed,
      difficulty: altCell!.difficulty,
      resolveAreaBootstrap,
      tables,
      maxFrames: altCell!.maxFrames,
    })
    runAct1CatalogGoal(driver, altCell!)

    // Scan pGame monster hash buckets for classId 207 (crownest2).
    const m = driver.adapter.bridge.m
    const pGame = driver.adapter.bridge.pGame
    let sawCrowNest2 = false
    for (let b = 0; b < 128 && !sawCrowNest2; b++) {
      let pU = m.u32((pGame + 0x1320 + b * 4) >>> 0) >>> 0
      let guard = 0
      while (pU !== 0 && guard++ < 512) {
        if ((m.u32((pU + 0x04) >>> 0) | 0) === 207) {
          sawCrowNest2 = true
          break
        }
        pU = m.u32((pU + 0xe4) >>> 0) >>> 0
      }
    }
    expect(sawCrowNest2).toBe(true)

    // Verify committed real-DLL trace for g4-a1q4-forgotten-tower captures Countess Chest
    // (Objects.txt 371 = 0x0173) open, gold burst, and 0x5C stinger on that exact object UID.
    const q4TracePath = resolve(
      REPO_ROOT,
      'tests/fixtures/oracle/play/bot-recordings/g4-a1q4-forgotten-tower.dll-trace.ndjson.gz',
    )
    const q4Text = gunzipSync(readFileSync(q4TracePath)).toString('utf8')
    let countessChestUidHex: string | null = null
    let countessChestOpenFrame: number | null = null
    let sawStinger5COnCountessChest = false
    let goldBurstDropsAfterChestOpen = 0
    for (const rawLine of q4Text.split('\n')) {
      const line = rawLine.trim()
      if (line.length === 0) continue
      const row = JSON.parse(line) as { frame?: number; s2c?: string[] }
      if (typeof row.frame !== 'number' || row.frame < 3 || !Array.isArray(row.s2c)) continue
      for (const pkt of row.s2c) {
        if (pkt.startsWith('5102') && pkt.slice(12, 16) === '7301') {
          countessChestUidHex = pkt.slice(4, 12)
        }
        if (
          countessChestUidHex !== null &&
          pkt.startsWith('0e02' + countessChestUidHex) &&
          pkt.slice(16, 18) === '02'
        ) {
          countessChestOpenFrame = row.frame
        }
        if (countessChestOpenFrame !== null && pkt.startsWith('9c')) {
          goldBurstDropsAfterChestOpen++
        }
        if (
          countessChestUidHex !== null &&
          pkt === '2c02' + countessChestUidHex + '5c00'
        ) {
          sawStinger5COnCountessChest = true
        }
      }
    }
    expect(countessChestUidHex).not.toBeNull()
    expect(countessChestOpenFrame).not.toBeNull()
    expect(goldBurstDropsAfterChestOpen).toBeGreaterThanOrEqual(30)
    expect(sawStinger5COnCountessChest).toBe(true)
  })
})
