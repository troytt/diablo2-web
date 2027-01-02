/**
 * `#2061` (Milestone #38 Group G2): focused regression tests pinning every 1.13c kernel,
 * oracle comparison, and bot observer parity defect discovered and resolved during G2
 * real-DLL verification:
 *
 * 1. `SUNITDMG_ApplyResistancesAndAbsorb113c` (`0x6FCFC0B0` / `0x6FD22AB0` Rows 5–7) scales
 *    `dwColdLen (+0x30)` and `dwFrzLen (+0x34)` by `STAT_COLDRESIST (43)` + `STAT_PASSIVE_COLD_PIERCE (335)`
 *    (Cold Mastery), and `SUNITDMG_GetEffectiveResistance113c` (`0x6FCFB3C0`) applies
 *    `STAT_PASSIVE_POIS_PIERCE (336)` to `STAT_ITEM_POISONLENGTHRESIST (110)` on `dwPoisLen (+0x2C)`.
 * 2. `SUNITDMG_ApplyColdOrFreezeState113c` passes `dllAbi = true` (`0x6FCFDAC0`) to
 *    `SUNITDMG_ApplyFreezeEffect113c` (preventing double Cold Mastery scaling), and
 *    `k3-p52-sorc-handlers-113c.ts` dispatches `0x6FCFBD90` (`SUNITDMG_OnStunOrFreezeEndNeutralCallback`).
 * 3. `hydratePhase2dBinTablesIntoMemory113c` populates `nHirelingSubTypeStartIndices[2][256]`
 *    at `0x6FDF0080..0x6FDF0880` (`D2Common:0x6FDA971D..0x6FDA9825`), enabling Expansion
 *    `DATATBLS_GetHirelingTxtRecordFromIdAndLevel113c` (`0x6FDA32C0`) across Acts 1–5.
 * 4. `compareOracleWithRecording` normalizes only disassembly-proven uninitialized C stack
 *    padding inside 40-byte `S2C 0x27` (`NPCInfo`, `0x6FC68BA0` / `0x6FC54B80`) bytes `+7`,
 *    per-slot `+9 + 4*i`, and unused tail slots `i >= bCount`, while comparing every semantic
 *    byte strictly.
 * 5. `readActiveUnits` (`kernel-observer.ts`) detects player-owned summons/hirelings via
 *    `pMonsterData->pAiGeneral` (`D2Game:0x6FC40D50`) rather than `D2UnitStrc.dwOwnerType/dwOwnerId`,
 *    so multi-hit hostile bosses (e.g. Blood Raven) stay `isHostile: true` after taking damage.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  STATLIST_GetExpireFrame113c,
  STATLIST_GetStatListFromUnitAndState113c,
  STATLIST_SetUnitStat113c,
} from '../../../src/server/common/statlist.ts'
import {
  SUNITDMG_ApplyColdOrFreezeState113c,
  SUNITDMG_ApplyResistancesAndAbsorb113c,
  SUNITDMG_GetEffectiveResistance113c,
} from '../../../src/server/game/k2-real-s2c-combat-113c.ts'
import {
  D2AiGeneralStrc,
  D2DamageStrc,
  D2DamageStrc_SIZE,
  D2GameStrc,
  D2MonsterDataStrc,
  D2UnitStrc,
} from '../../../src/server/mem/layout.generated.ts'
import { SparseMemory113c } from '../../../src/server/mem/sparse-memory.ts'
import { DATATBLS_GetHirelingTxtRecordFromIdAndLevel113c } from '../../../src/server/tables/monster-tbls-113c.ts'
import {
  HIRELING_SUBTYPE_LUT_SLOTS_113C,
  HIRELING_SUBTYPE_LUT_VA_113C,
  hydratePhase2dBinTablesIntoMemory113c,
} from '../../../src/server/tables/phase2d-datatbls-113c.ts'
import { LocalKernelD2gsAdapter113c } from '../../../src/server-host/index.ts'
import { readActiveUnits } from '../../../tools/oracle/bot/index.ts'
import { compareOracleWithRecording } from '../../../tools/oracle/import-play-recording.ts'

const REPO_ROOT = resolve(import.meta.dirname, '../../..')

describe('[#2061] G2 kernel, oracle & bot parity regressions', () => {
  it('SUNITDMG_ApplyResistancesAndAbsorb113c scales dwColdLen (+0x30), dwFrzLen (+0x34), and dwPoisLen (+0x2C) with passive pierce (0x6FD22AB0 Rows 5-7)', () => {
    const adapter = new LocalKernelD2gsAdapter113c({ areaId: 9, x: 7930, y: 6650, classId: 1 })
    const bridge = adapter.bridge
    const m = bridge.m
    const pGame = bridge.pGame
    const pPlayer = adapter.handle.getPlayerPtr()
    expect(pPlayer).toBeGreaterThan(0)
    const { pMonster } = bridge.createKernelMonsterInRoom({
      classId: 0, // skeleton1 (0% cold resist, 0% poison length resist in Normal)
      x: 7934,
      y: 6650,
      hp: 500,
      maxHp: 500,
    })

    // Level 1 Cold Mastery: -20% enemy cold resist (`STAT_PASSIVE_COLD_PIERCE = 335`).
    STATLIST_SetUnitStat113c(m, pPlayer, 335, 20, 0)
    // -25% enemy poison resist (`STAT_PASSIVE_POIS_PIERCE = 336`).
    STATLIST_SetUnitStat113c(m, pPlayer, 336, 25, 0)
    // Verify `SUNITDMG_GetEffectiveResistance113c` pierces `STAT_ITEM_POISONLENGTHRESIST (110)` too.
    expect(SUNITDMG_GetEffectiveResistance113c(m, pMonster, 43, pPlayer)).toBe(-20)
    expect(SUNITDMG_GetEffectiveResistance113c(m, pMonster, 110, pPlayer)).toBe(-25)

    const pDmg = m.alloc(D2DamageStrc_SIZE) >>> 0
    m.fill(pDmg, D2DamageStrc_SIZE, 0)
    m.set(pDmg, D2DamageStrc.dwColdDamage, (10 << 8) >>> 0)
    m.set(pDmg, D2DamageStrc.dwColdLen, 150) // Ice Bolt base 150f -> 180f at -20% cold res
    m.set(pDmg, D2DamageStrc.dwFrzLen, 50) // Glacial Spike base 50f -> 60f at -20% cold res
    m.set(pDmg, D2DamageStrc.dwPoisDamage, (10 << 8) >>> 0)
    m.set(pDmg, D2DamageStrc.dwPoisLen, 100) // 100f -> 125f at -25% PLR pierce

    SUNITDMG_ApplyResistancesAndAbsorb113c(m, pPlayer, pMonster, pDmg, pGame)

    expect(m.get(pDmg, D2DamageStrc.dwColdLen)).toBe(180)
    expect(m.get(pDmg, D2DamageStrc.dwFrzLen)).toBe(60)
    expect(m.get(pDmg, D2DamageStrc.dwPoisLen)).toBe(125)

    // Cold-immune monster (`coldresist = 100`) must zero both `dwColdLen` and `dwFrzLen` without pierce breaking immunity.
    STATLIST_SetUnitStat113c(m, pMonster, 43, 100, 0)
    m.set(pDmg, D2DamageStrc.dwColdLen, 150)
    m.set(pDmg, D2DamageStrc.dwFrzLen, 50)
    SUNITDMG_ApplyResistancesAndAbsorb113c(m, pPlayer, pMonster, pDmg, pGame)
    expect(m.get(pDmg, D2DamageStrc.dwColdLen)).toBe(0)
    expect(m.get(pDmg, D2DamageStrc.dwFrzLen)).toBe(0)
  })

  it('SUNITDMG_ApplyColdOrFreezeState113c applies dwFrzLen via 0x6FCFDAC0 dllAbi without double-scaling Cold Mastery, and sorc handlers wire 0x6FCFBD90', () => {
    const adapter = new LocalKernelD2gsAdapter113c({ areaId: 9, x: 7930, y: 6650, classId: 1 })
    const bridge = adapter.bridge
    const m = bridge.m
    const pGame = bridge.pGame
    const pPlayer = adapter.handle.getPlayerPtr()
    expect(pPlayer).toBeGreaterThan(0)
    const { pMonster } = bridge.createKernelMonsterInRoom({
      classId: 0,
      x: 7934,
      y: 6650,
      hp: 500,
      maxHp: 500,
    })

    // Cold Mastery -20%: 50f -> 60f in `0x6FCFC0B0`, NOT 72f (double-scaled).
    STATLIST_SetUnitStat113c(m, pPlayer, 335, 20, 0)
    const curFrame = m.get(pGame, D2GameStrc.dwGameFrame) >>> 0
    const pDmg = m.alloc(D2DamageStrc_SIZE) >>> 0
    m.fill(pDmg, D2DamageStrc_SIZE, 0)
    m.set(pDmg, D2DamageStrc.dwFrzLen, 50)

    SUNITDMG_ApplyResistancesAndAbsorb113c(m, pPlayer, pMonster, pDmg, pGame)
    expect(m.get(pDmg, D2DamageStrc.dwFrzLen)).toBe(60)

    SUNITDMG_ApplyColdOrFreezeState113c(m, pGame, pPlayer, pMonster, pDmg)
    const pFreezeList = STATLIST_GetStatListFromUnitAndState113c(m, pMonster, 1) >>> 0
    expect(pFreezeList).not.toBe(0)
    expect(STATLIST_GetExpireFrame113c(m, pFreezeList)).toBe((curFrame + 60) >>> 0)

    // Verify `k3-p52-sorc-handlers-113c.ts` dispatches `0x6FCFBD90` freeze/stun remove proc.
    const sorcSrc = readFileSync(
      resolve(REPO_ROOT, 'src/server/game/k3-p52-sorc-handlers-113c.ts'),
      'utf8',
    )
    expect(sorcSrc).toContain('0x6fcfbd90')
    expect(sorcSrc).toContain('SUNITDMG_OnStunOrFreezeEndNeutralCallback_6FCFBD90_113c')
  })

  it('hydratePhase2dBinTablesIntoMemory113c populates 0x6FDF0080 Hireling subtype LUT so Expansion lookups succeed across Acts 1-5', () => {
    const m = new SparseMemory113c()
    hydratePhase2dBinTablesIntoMemory113c(m)

    // Unused subtype ID must be sentinel `-1` (`0xffffffff`).
    const unusedAddr = (HIRELING_SUBTYPE_LUT_VA_113C + (HIRELING_SUBTYPE_LUT_SLOTS_113C - 1) * 4) >>> 0
    expect(m.u32(unusedAddr) | 0).toBe(-1)

    // Expansion Rogue Scout (subtype 0, Normal lvl 37), Desert Merc (subtype 6), Iron Wolf (subtype 15), Barbarian (subtype 24).
    for (const subTypeId of [0, 1, 6, 15, 24]) {
      const pRec = DATATBLS_GetHirelingTxtRecordFromIdAndLevel113c(m, 1, subTypeId, 37) >>> 0
      expect(pRec).toBeGreaterThan(0)
      expect(m.u16(pRec)).toBe(100) // wVersion === 100 (Expansion)
      expect(m.u32((pRec + 0x04) >>> 0) | 0).toBe(subTypeId)
    }

    // Classic Rogue Scout (bExpansion = 0, subtype 0) also resolves cleanly to wVersion = 0.
    const pClassic = DATATBLS_GetHirelingTxtRecordFromIdAndLevel113c(m, 0, 0, 10) >>> 0
    expect(pClassic).toBeGreaterThan(0)
    expect(m.u16(pClassic)).toBe(0)
  })

  it('compareOracleWithRecording normalizes only uninitialized S2C 0x27 stack padding while keeping semantic fields strict', () => {
    const dllMercGreet =
      '270143000000010003237c0d265953008023a00206a3d86f26595300000000000080a10200000000'
    const tsMercGreet =
      '270143000000010003007c0d00000000000000000000000000000000000000000000000000000000'
    const tsWrongStringId =
      '270143000000010003007d0d00000000000000000000000000000000000000000000000000000000'
    const tsWrongMenu =
      '270143000000010002007c0d00000000000000000000000000000000000000000000000000000000'

    const oracleNdjson = [
      JSON.stringify({ kind: 'header', version: 1 }),
      JSON.stringify({ frame: 3, s2c: [dllMercGreet] }),
    ].join('\n')

    const makeCap = (hex: string): string =>
      [
        JSON.stringify({ format: 'd2cap-v1', createdAt: '1970-01-01T00:00:00.000Z' }),
        JSON.stringify({ t: 1120, conn: 'game', dir: 's2c', hex, packetId: 0x27 }),
      ].join('\n')

    expect(compareOracleWithRecording(oracleNdjson, makeCap(tsMercGreet), 3, { legacyInFrameOnlyTrace: true }).firstDivergence).toBeNull()
    expect(compareOracleWithRecording(oracleNdjson, makeCap(tsWrongStringId), 3, { legacyInFrameOnlyTrace: true }).firstDivergence?.frame).toBe(3)
    expect(compareOracleWithRecording(oracleNdjson, makeCap(tsWrongMenu), 3, { legacyInFrameOnlyTrace: true }).firstDivergence?.frame).toBe(3)
  })

  it('readActiveUnits keeps damaged hostile monsters hostile even after UNITS_SetOwner sets dwOwnerType=0/dwOwnerId=playerId, while recognizing pAiGeneral pets as friendly', () => {
    const adapter = new LocalKernelD2gsAdapter113c({ areaId: 17, x: 5560, y: 5920, classId: 1 })
    const bridge = adapter.bridge
    const m = bridge.m
    // Spawn Blood Raven (classId=267) and a second monster representing a player-owned pet.
    const { pMonster: pBloodRaven, unitId: brId } = bridge.createKernelMonsterInRoom({
      classId: 267,
      x: 5564,
      y: 5920,
      hp: 500,
      maxHp: 500,
    })
    const { pMonster: pPet, unitId: petId } = bridge.createKernelMonsterInRoom({
      classId: 0,
      x: 5562,
      y: 5920,
      hp: 200,
      maxHp: 200,
    })

    // Simulate `UNITS_SetOwner` on damage (setting `D2UnitStrc.dwOwnerType=0`, `dwOwnerId=1` on Blood Raven).
    m.set(pBloodRaven, D2UnitStrc.dwOwnerType, 0)
    m.set(pBloodRaven, D2UnitStrc.dwOwnerId, 1)

    // Mark the second monster as genuinely player-owned via `pMonsterData->pAiGeneral` (`D2Game:0x6FC40D50`).
    const pPetData = m.get(pPet, D2UnitStrc.pUnitData) >>> 0
    const pPetAi = pPetData !== 0 ? (m.get(pPetData, D2MonsterDataStrc.pAiGeneral) >>> 0) : 0
    expect(pPetAi).toBeGreaterThan(0)
    m.set(pPetAi, D2AiGeneralStrc.pGroup, 1)
    m.set(pPetAi, D2AiGeneralStrc.dwLeaderType, 0)
    m.set(pPetAi, D2AiGeneralStrc.dwLeaderId, 1)

    const units = readActiveUnits(adapter)
    const brObs = units.monsters.find((mon) => mon.unitId === brId)
    const petObs = units.monsters.find((mon) => mon.unitId === petId)
    expect(brObs).toBeDefined()
    expect(brObs?.isFriendly).toBe(false)
    expect(brObs?.isHostile).toBe(true)
    expect(petObs).toBeDefined()
    expect(petObs?.isFriendly).toBe(true)
    expect(petObs?.isHostile).toBe(false)
  })
})
