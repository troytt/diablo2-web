/**
 * @file tests/oracle/k5/bridge-vs-replay-s2c.test.ts
 * `[K5 / #2031]` Dual-drive S2C raw byte-equality gate:
 * Drives BOTH `D2gsKernelBridge113c` (`src/server/net/d2gs-kernel-bridge-113c.ts`) and
 * `ReplayKernel113c` (`bootFromSnapshot113c` / `stepFrame113c`) independently from the exact same
 * 1.13c snapshot & C2S script and asserts whole-packet, in-order, raw byte-for-byte S2C equality
 * with zero filtering, masking, sorting, deduping, or truncation.
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { afterAll, describe, expect, it } from 'vitest'
import { STATLIST_GetUnitStat113c } from '../../../src/d2kern-113c/common/statlist.ts'
import { UNIT_MONSTER } from '../../../src/d2kern-113c/common/unit.ts'
import { SUNIT_GetServerUnit113c } from '../../../src/d2kern-113c/game/game-strc.ts'
import { D2UnitStrc } from '../../../src/d2kern-113c/mem/layout.generated.ts'
import { decodeD2gsItemPacket } from '../../../src/netproto/d2gs/items/item-bitstream.ts'
import { getDefault113cItemDataTables } from '../../../src/netproto/d2gs/tables/item-tables-113c.ts'
import { D2gsKernelBridge113c } from '../../../src/server/net/d2gs-kernel-bridge-113c.ts'
import {
  DualDriveDumpCollector113c,
  compareS2CStreamsByteExact113c,
  flushDualDriveClientSaveSync113c,
  hexToBytes113c,
  runDualDriveS2C113c,
  type DualDriveResult113c,
} from '../../../tools/oracle/kern-replay/bridge-driver.ts'
import { REPO_ROOT_113C, loadGolden113c } from '../../../tools/oracle/kern-replay/replay-113c.ts'
import { parseTrace } from '../../../tools/oracle/lib/trace-diff.ts'

const PHASE_2B1_MONSTER_SPAWN_VAS_113C: readonly string[] = [
  'D2Game:0x6FD0EF10', // MONSTER_Create113c
  'D2Game:0x6FCCFDB0', // MONSTER_InitStats113c
  'D2Game:0x6FCD0320', // MONSTER_InitMonsterUnit113c
  'D2Game:0x6FD00110', // SUNIT_InitUnitSeed113c
  'D2Game:0x6FCCF730', // MONSTER_ChooseOutfit113c
  'D2Game:0x6FC67A20', // REGPOP_PopulateRoomMonsters113c
  'D2Game:0x6FCACA20', // D2GAME_PACKET_SendMonsterAssign113c
  'D2Common:0x6FDA4A00', // DATATBLS_CalculateMonsterStatsByLevel113c
]

const PHASE_2B2_COMBAT_EXP_VAS_113C: readonly string[] = [
  'D2Game:0x6FCEE9D0', // C2S_Packet06_LeftSkillOnUnit113c
  'D2Game:0x6FCFDE90', // SUNITDMG_CheckToHit113c
  'D2Game:0x6FCFC530', // SUNITDMG_ComputeWeaponBaseDamage113c
  'D2Game:0x6FCFD450', // SUNITDMG_FillDamageValues113c
  'D2Game:0x6FCFED30', // SUNITDMG_ExecuteEvents113c
  'D2Game:0x6FCFCF20', // SUNITDMG_ApplySideEffectsAndKill113c
  'D2Game:0x6FCFE6D0', // SUNITDMG_AddPlayerExperienceAndCheckLevelUp113c
]

const PHASE_2C_MONSTER_DROP_VAS_113C: readonly string[] = [
  'D2Game:0x6FC95900', // MONSTER_DropDeathItems_6FC95900_113c
  'D2Game:0x6FC95680', // MONSTER_DropTreasureOnDeath_6FC95680_113c
  'D2Game:0x6FC32D60', // ITEMS_DropMonsterTreasure_6FC32D60_113c
  'D2Game:0x6FC32380', // ITEMS_ChooseTreasureClassAndDrop_6FC32380_113c
  'D2Game:0x6FC31880', // ITEMS_CreateDroppedItemAtUnit_6FC31880_113c
  'D2Game:0x6FC31490', // D2GAME_CreateItemEx_6FC31490_113c
  'D2Game:0x6FC2FC40', // ITEMS_RollItemQuality_6FC2FC40_113c
  'D2Game:0x6FC30A20', // ITEMS_GenerateMagicOrRareAffixes_6FC30A20_113c
  'D2Game:0x6FCAD3D0', // S2C_SendPacket9C_ItemActionWorld113c
  'D2Game:0x6FCF40F0', // UNITROOM_SendDroppedGroundItemToClient113c
  'D2Game:0x6FCF4550', // UNITROOM_BroadcastGroundItemIfUpdated113c
]

/** Subset of drop VAs exercised when a scenario's `0x9C` drop is a player-death gold drop (`0x5A`+`0x1E`+`0x9C`). */
const PHASE_2C_GROUND_ITEM_DROP_VAS_113C: readonly string[] = [
  'D2Game:0x6FC95900', // MONSTER_DropDeathItems_6FC95900_113c (summon death guard)
  'D2Game:0x6FC31490', // D2GAME_CreateItemEx_6FC31490_113c
  'D2Game:0x6FC30A20', // ITEMS_GenerateMagicOrRareAffixes_6FC30A20_113c
  'D2Game:0x6FCAD3D0', // S2C_SendPacket9C_ItemActionWorld113c
  'D2Game:0x6FCF40F0', // UNITROOM_SendDroppedGroundItemToClient113c
  'D2Game:0x6FCF4550', // UNITROOM_BroadcastGroundItemIfUpdated113c
]

const ITEM_TABLES_113C = getDefault113cItemDataTables()

function readLeadingByte113c(bytes: Uint8Array): number {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint8(0)
}

function countPacketsByLeadingByte113c(
  s2cByFrame: readonly (readonly Uint8Array[])[],
  targetByte: number,
): number {
  let count = 0
  for (let i = 0; i < s2cByFrame.length; i++) {
    const pkts = s2cByFrame[i]!
    for (let j = 0; j < pkts.length; j++) {
      const pkt = pkts[j]!
      if (pkt.byteLength > 0 && readLeadingByte113c(pkt) === targetByte) {
        count++
      }
    }
  }
  return count
}

interface Extracted0x9cRecord113c {
  readonly frame: number
  readonly bytes: Uint8Array
  readonly hex: string
}

function extract0x9cPackets113c(
  s2cByFrame: readonly (readonly Uint8Array[])[],
  firstFrame: number,
): Extracted0x9cRecord113c[] {
  const out: Extracted0x9cRecord113c[] = []
  for (let i = 0; i < s2cByFrame.length; i++) {
    const pkts = s2cByFrame[i]!
    for (let j = 0; j < pkts.length; j++) {
      const pkt = pkts[j]!
      if (pkt.byteLength >= 8 && readLeadingByte113c(pkt) === 0x9c) {
        out.push({
          frame: firstFrame + i,
          bytes: pkt,
          hex: Buffer.from(pkt).toString('hex'),
        })
      }
    }
  }
  return out
}

function assert0x9cMatchGoldenByteExact113c(
  scenarioName: string,
  res: DualDriveResult113c,
  goldenPath: string,
  expectedCount: number,
): Extracted0x9cRecord113c[] {
  const bridge9c = extract0x9cPackets113c(res.bridgeS2cByFrame, res.bootFrame + 1)
  const replay9c = extract0x9cPackets113c(res.replayS2cByFrame, res.bootFrame + 1)
  expect(bridge9c.length, `${scenarioName} bridge 0x9C count`).toBe(expectedCount)
  expect(replay9c.length, `${scenarioName} replay 0x9C count`).toBe(expectedCount)

  const golden = parseTrace(gunzipSync(readFileSync(goldenPath)).toString('utf8'))
  const golden9c: Extracted0x9cRecord113c[] = []
  for (let f = res.bootFrame + 1; f <= res.endFrame; f++) {
    const gf = golden.frames.get(f)
    for (const h of gf?.s2c ?? []) {
      const b = hexToBytes113c(h)
      if (b.byteLength >= 8 && readLeadingByte113c(b) === 0x9c) {
        golden9c.push({ frame: f, bytes: b, hex: Buffer.from(b).toString('hex') })
      }
    }
  }
  expect(golden9c.length, `${scenarioName} golden 0x9C count`).toBe(expectedCount)
  for (let i = 0; i < expectedCount; i++) {
    expect(bridge9c[i]!.frame, `${scenarioName} 0x9C[${i}] frame`).toBe(golden9c[i]!.frame)
    expect(bridge9c[i]!.hex, `${scenarioName} 0x9C[${i}] raw hex vs real DLL golden`).toBe(
      golden9c[i]!.hex,
    )
    expect(replay9c[i]!.hex, `${scenarioName} 0x9C[${i}] replay vs bridge`).toBe(bridge9c[i]!.hex)
  }
  return bridge9c
}

const MONSTER_PARITY_STATS_113C: readonly number[] = [
  6, 7, 12, 13, 31, 36, 37, 39, 41, 43, 45,
]

interface Extracted0xAcRecord113c {
  readonly frame: number
  readonly unitId: number
  readonly classId: number
  readonly bytes: Uint8Array
}

function extract0xAcPackets113c(
  s2cByFrame: readonly (readonly Uint8Array[])[],
  firstFrame: number,
): Extracted0xAcRecord113c[] {
  const out: Extracted0xAcRecord113c[] = []
  for (let i = 0; i < s2cByFrame.length; i++) {
    const pkts = s2cByFrame[i]!
    for (let j = 0; j < pkts.length; j++) {
      const pkt = pkts[j]!
      if (pkt.byteLength >= 7 && readLeadingByte113c(pkt) === 0xac) {
        const dv = new DataView(pkt.buffer, pkt.byteOffset, pkt.byteLength)
        out.push({
          frame: firstFrame + i,
          unitId: dv.getUint32(1, true) >>> 0,
          classId: dv.getUint16(5, true),
          bytes: pkt,
        })
      }
    }
  }
  return out
}

function assertMonsterKernelStateParity113c(
  res: DualDriveResult113c,
  acRecords: readonly Extracted0xAcRecord113c[],
): void {
  const checked = new Set<number>()
  let liveChecked = 0
  for (const rec of acRecords) {
    if (checked.has(rec.unitId)) continue
    checked.add(rec.unitId)
    const pBridge = SUNIT_GetServerUnit113c(
      res.bridgeMemory,
      res.bridgePGame,
      UNIT_MONSTER,
      rec.unitId,
    ) >>> 0
    const pReplay = SUNIT_GetServerUnit113c(
      res.replayMemory,
      res.replayPGame,
      UNIT_MONSTER,
      rec.unitId,
    ) >>> 0
    expect(
      pBridge === 0,
      `bridge vs replay monster presence mismatch for uid=${rec.unitId}`,
    ).toBe(pReplay === 0)
    if (pBridge === 0 && pReplay === 0) continue
    liveChecked++
    expect(res.bridgeMemory.get(pBridge, D2UnitStrc.dwClassId) >>> 0).toBe(
      res.replayMemory.get(pReplay, D2UnitStrc.dwClassId) >>> 0,
    )
    expect(res.bridgeMemory.u32((pBridge + 0x20) >>> 0) >>> 0).toBe(
      res.replayMemory.u32((pReplay + 0x20) >>> 0) >>> 0,
    )
    expect(res.bridgeMemory.u32((pBridge + 0x24) >>> 0) >>> 0).toBe(
      res.replayMemory.u32((pReplay + 0x24) >>> 0) >>> 0,
    )
    for (const statId of MONSTER_PARITY_STATS_113C) {
      expect(
        STATLIST_GetUnitStat113c(res.bridgeMemory, pBridge, statId, 0) | 0,
        `uid=${rec.unitId} statId=${statId} mismatch`,
      ).toBe(STATLIST_GetUnitStat113c(res.replayMemory, pReplay, statId, 0) | 0)
    }
  }
  expect(liveChecked, 'expected at least one live post-boot monster to verify').toBeGreaterThan(0)
}

export interface ExpectedBridgeReplayDivergence113c {
  readonly id: string
  readonly targetPhase: '2B' | '2C' | '2D' | '2E'
  readonly bridgeIntercept: string
  readonly targetKernelSymbol: string
  readonly parityScenario: string
  readonly notes: string
}

/**
 * Shrink-only ledger of gameplay paths in `D2gsKernelBridge113c` not yet rewired to pure
 * `src/d2kern-113c/` handlers. Each phase removes its entries until Phase 2E empties this array.
 * Retired in Phase 2B-1: `monster-spawn-stats` (8 -> 7).
 * Retired in Phase 2B-2b: `combat-skills-and-exp` (7 -> 6).
 * Retired in Phase 2C-2: `monster-drops` (6 -> 5; ground items also migrated to kernel `UNIT_ITEM`).
 * Retired in Phase 2D-2: `kernel-item-units`, `inventory-equip-belt-potions`,
 * `npc-trade-vendor-gamble`, `cube-socket-gold` (5 -> 1; all Feature 9/10/11 C2S opcodes and
 * `pPlayer->pInventory` cut over to kernel with 0-mismatch dual-drive parity across 4 K6 gates).
 * Retired in Phase 2E-2: `drlg-world-and-slice-standins` (1 -> 0; live full multi-room kernel
 * DRLG, native C2S 0x49/0x20/0x13, multi-client sync, and 18/18 0-mismatch S2C parity).
 */
export const EXPECTED_BRIDGE_REPLAY_DIVERGENCES_113C: readonly ExpectedBridgeReplayDivergence113c[] =
  []

const BASELINE_PARITY_SCENARIOS = new Set([
  'a1-town-walk',
  'p52-item-defense',
  'a1-bloodmoor-melee',
  'a1c-bloodmoor-fallen',
  'p52-dot-ticks',
  'p52-sorceress-elemental',
  'p52-necromancer-curses',
  'k6-nightmare-bloodmoor-combat',
  'k6s3-assassin-full-30-skills',
  'k6s2-sorceress-skills',
  'k6s3-druid-full-30-skills',
  'k6-town-npc-gamble-waypoint',
  'k6-items-potions-belt-combat',
  'k6s2-act2-sewers-cube-merc',
  'k6s3-crafting-runewords-c2s-monai',
  'k6s2-act4-hell-chaos-shrines',
  'k6s3-act2-bosses-staff-duriel',
  'k6s3-act3-council-mephisto-quests',
])

describe('[K5 / #2031] Dual-Drive S2C Byte-Equality Harness (D2gsKernelBridge113c vs ReplayKernel113c)', () => {
  let townWalkResult: DualDriveResult113c | null = null
  const dualDumpCollector = new DualDriveDumpCollector113c()

  afterAll(() => {
    const dumpDir = process.env.D2W_DUAL_DUMP_DIR?.trim()
    if (dumpDir) {
      dualDumpCollector.flushToDir(dumpDir)
    }
  })

  it('achieves 0-mismatch raw whole-packet byte-for-byte S2C equality on a1-town-walk (748F, 103 pkts, 1,060 B)', () => {
    const res = runDualDriveS2C113c({ scenarioName: 'a1-town-walk' })
    townWalkResult = res
    dualDumpCollector.record(res)
    console.log(res.summary)

    expect(res.bridge).toBeInstanceOf(D2gsKernelBridge113c)
    expect(res.worldsIndependent).toBe(true)
    expect(res.bridgeMemory).not.toBe(res.replayMemory)

    // Dynamic disjoint-memory proof: mutating an unused scratch address in bridgeMemory
    // leaves replayMemory completely untouched (still throws on unloaded byte read).
    const probeVa = 0x7f010ff0
    res.bridgeMemory.setU32(probeVa, 0x13572468)
    expect(res.bridgeMemory.u32(probeVa) >>> 0).toBe(0x13572468)
    expect(() => res.replayMemory.u32(probeVa)).toThrow(/unloaded/)

    expect(res.framesCompared).toBe(748)
    expect(res.replayS2cByFrame.length).toBe(748)
    expect(res.bridgeS2cByFrame.length).toBe(748)
    expect(res.comparison.replayPackets).toBe(103)
    expect(res.comparison.bridgePackets).toBe(103)
    expect(res.comparison.replayBytes).toBe(1060)
    expect(res.comparison.bridgeBytes).toBe(1060)
    expect(res.comparison.firstMismatch).toBeNull()
    expect(res.comparison.mismatchCount).toBe(0)
    expect(res.comparison.equal).toBe(true)
    expect(res.bridgeVaHits.has('D2Game:0x6FCEC550')).toBe(true)
  }, 120_000)

  it('achieves 0-mismatch raw byte-for-byte S2C equality on p52-item-defense (1,598F, 134 pkts, 1,470 B) + 3-way real-DLL golden match + 5 post-boot 0xAC spawns', () => {
    const res = runDualDriveS2C113c({ scenarioName: 'p52-item-defense' })
    const vaHits = res.bridgeVaHits
    dualDumpCollector.record(res)
    console.log(res.summary)

    expect(res.bridge).toBeInstanceOf(D2gsKernelBridge113c)
    expect(res.worldsIndependent).toBe(true)
    expect(res.bridgeMemory).not.toBe(res.replayMemory)
    expect(res.framesCompared).toBe(1598)
    expect(res.replayS2cByFrame.length).toBe(1598)
    expect(res.bridgeS2cByFrame.length).toBe(1598)
    expect(res.comparison.replayPackets).toBe(134)
    expect(res.comparison.bridgePackets).toBe(134)
    expect(res.comparison.replayBytes).toBe(1470)
    expect(res.comparison.bridgeBytes).toBe(1470)
    expect(res.comparison.firstMismatch).toBeNull()
    expect(res.comparison.mismatchCount).toBe(0)
    expect(res.comparison.equal).toBe(true)

    // Verify all 5 post-boot 0xAC Zombie spawns (F229 uid 11/10/9, F697 uid 13/12),
    // kernel unit stats/seeds parity, and all 7 target monster-creation VAs hit.
    const acRecords = extract0xAcPackets113c(res.bridgeS2cByFrame, res.bootFrame + 1)
    expect(acRecords.length).toBe(5)
    expect(acRecords.map((r) => [r.frame, r.unitId, r.classId])).toEqual([
      [229, 11, 5],
      [229, 10, 5],
      [229, 9, 5],
      [697, 13, 5],
      [697, 12, 5],
    ])
    assertMonsterKernelStateParity113c(res, acRecords)
    for (const va of PHASE_2B1_MONSTER_SPAWN_VAS_113C) {
      expect(vaHits.has(va), `p52-item-defense must execute ${va}`).toBe(true)
    }
    for (const va of PHASE_2C_MONSTER_DROP_VAS_113C) {
      expect(vaHits.has(va), `p52-item-defense must execute drop VA ${va}`).toBe(true)
    }
    const defenseDrops = extract0x9cPackets113c(res.bridgeS2cByFrame, res.bootFrame + 1)
    expect(defenseDrops.length).toBe(2)
    expect(defenseDrops.map((d) => decodeD2gsItemPacket(d.bytes, ITEM_TABLES_113C).code.trim())).toEqual([
      'cqv',
      'gld',
    ])

    // 3-way raw byte-exact verification against the real D2Game.dll golden trace
    // (including 34-byte 0x3E at F837 and 0x23 AssignSkill at F1099).
    const golden = loadGolden113c('p52-item-defense')
    const goldenS2cByFrame: Uint8Array[][] = []
    for (let f = res.bootFrame + 1; f <= res.endFrame; f++) {
      const gf = golden.frames.get(f)
      expect(gf, `golden missing F${f}`).toBeDefined()
      goldenS2cByFrame.push((gf!.s2c ?? []).map(hexToBytes113c))
    }
    const vsGolden = compareS2CStreamsByteExact113c(
      goldenS2cByFrame,
      res.bridgeS2cByFrame,
      res.bootFrame + 1,
    )
    expect(vsGolden.firstMismatch).toBeNull()
    expect(vsGolden.mismatchCount).toBe(0)
    expect(vsGolden.equal).toBe(true)
  }, 120_000)

  it('achieves 0-mismatch raw byte-for-byte S2C equality on a1-bloodmoor-melee (1,798F, 163 pkts, 1,839 B) + 3-way real-DLL golden match + combat/XP VA hits', () => {
    const res = runDualDriveS2C113c({ scenarioName: 'a1-bloodmoor-melee' })
    const vaHits = res.bridgeVaHits
    console.log(res.summary)

    expect(res.bridge).toBeInstanceOf(D2gsKernelBridge113c)
    expect(res.worldsIndependent).toBe(true)
    expect(res.bridgeMemory).not.toBe(res.replayMemory)
    expect(res.framesCompared).toBe(1798)
    expect(res.replayS2cByFrame.length).toBe(1798)
    expect(res.bridgeS2cByFrame.length).toBe(1798)
    expect(res.comparison.replayPackets).toBe(163)
    expect(res.comparison.bridgePackets).toBe(163)
    expect(res.comparison.replayBytes).toBe(1839)
    expect(res.comparison.bridgeBytes).toBe(1839)
    expect(res.comparison.firstMismatch).toBeNull()
    expect(res.comparison.mismatchCount).toBe(0)
    expect(res.comparison.equal).toBe(true)

    for (const va of PHASE_2B2_COMBAT_EXP_VAS_113C) {
      expect(vaHits.has(va), `a1-bloodmoor-melee must execute ${va}`).toBe(true)
    }
    for (const va of PHASE_2C_MONSTER_DROP_VAS_113C) {
      expect(vaHits.has(va), `a1-bloodmoor-melee must execute drop VA ${va}`).toBe(true)
    }
    const meleeDrops = extract0x9cPackets113c(res.bridgeS2cByFrame, res.bootFrame + 1)
    expect(meleeDrops.length).toBe(1)
    const meleeDecoded = decodeD2gsItemPacket(meleeDrops[0]!.bytes, ITEM_TABLES_113C)
    expect(meleeDecoded.code.trim()).toBe('lbl') // Sash

    // 3-way raw byte-exact verification against the real D2Game.dll golden trace
    // (including F1106 0x9C `lbl` Sash monster death drop and melee kill XP).
    const golden = loadGolden113c('a1-bloodmoor-melee')
    const goldenS2cByFrame: Uint8Array[][] = []
    for (let f = res.bootFrame + 1; f <= res.endFrame; f++) {
      const gf = golden.frames.get(f)
      expect(gf, `golden missing F${f}`).toBeDefined()
      goldenS2cByFrame.push((gf!.s2c ?? []).map(hexToBytes113c))
    }
    const vsGolden = compareS2CStreamsByteExact113c(
      goldenS2cByFrame,
      res.bridgeS2cByFrame,
      res.bootFrame + 1,
    )
    expect(vsGolden.firstMismatch).toBeNull()
    expect(vsGolden.mismatchCount).toBe(0)
    expect(vsGolden.equal).toBe(true)

    // Authentic post-kill periodic save/stat sync (`D2Game:0x6FC4BE20` -> `0x6FCEC030`) on BOTH
    // independent worlds to verify exact S2C `0x1A..1C` experience delta packet parity.
    const expFlush = flushDualDriveClientSaveSync113c(res)
    expect(expFlush.comparison.equal).toBe(true)
    expect(expFlush.comparison.mismatchCount).toBe(0)
    expect(expFlush.bridgePackets.length).toBeGreaterThan(0)
    expect(expFlush.bridgeVaHits.has('D2Game:0x6FC4BE20')).toBe(true)
    const expDeltaCount =
      countPacketsByLeadingByte113c([expFlush.bridgePackets], 0x1a) +
      countPacketsByLeadingByte113c([expFlush.bridgePackets], 0x1b) +
      countPacketsByLeadingByte113c([expFlush.bridgePackets], 0x1c)
    expect(expDeltaCount).toBeGreaterThan(0)
    dualDumpCollector.record(res, expFlush)
  }, 120_000)

  it('achieves 0-mismatch raw byte-for-byte S2C equality on a1c-bloodmoor-fallen (full 1,998F, 289 pkts, 3,283 B, Zombie + Fallen spawns & combat)', () => {
    const res = runDualDriveS2C113c({ scenarioName: 'a1c-bloodmoor-fallen' })
    const vaHits = res.bridgeVaHits
    dualDumpCollector.record(res)
    console.log(res.summary)

    expect(res.bridge).toBeInstanceOf(D2gsKernelBridge113c)
    expect(res.worldsIndependent).toBe(true)
    expect(res.bridgeMemory).not.toBe(res.replayMemory)
    expect(res.framesCompared).toBe(1998)
    expect(res.replayS2cByFrame.length).toBe(1998)
    expect(res.bridgeS2cByFrame.length).toBe(1998)
    expect(res.comparison.replayPackets).toBe(289)
    expect(res.comparison.bridgePackets).toBe(289)
    expect(res.comparison.replayBytes).toBe(3283)
    expect(res.comparison.bridgeBytes).toBe(3283)
    expect(res.comparison.firstMismatch).toBeNull()
    expect(res.comparison.mismatchCount).toBe(0)
    expect(res.comparison.equal).toBe(true)

    const acRecords = extract0xAcPackets113c(res.bridgeS2cByFrame, res.bootFrame + 1)
    expect(acRecords.length).toBe(20)
    const spawnedClasses = new Set(acRecords.map((r) => r.classId))
    expect(spawnedClasses.has(5)).toBe(true) // Zombie
    expect(spawnedClasses.has(19)).toBe(true) // Fallen
    assertMonsterKernelStateParity113c(res, acRecords)
    for (const va of PHASE_2B1_MONSTER_SPAWN_VAS_113C) {
      expect(vaHits.has(va), `a1c-bloodmoor-fallen must execute ${va}`).toBe(true)
    }
  }, 120_000)

  it('achieves 0-mismatch raw byte-for-byte S2C equality on p52-dot-ticks (1,198F, 117 pkts, 1,183 B) + 3-way real-DLL golden match + 11/11 drop VAs', () => {
    const res = runDualDriveS2C113c({ scenarioName: 'p52-dot-ticks' })
    const vaHits = res.bridgeVaHits
    dualDumpCollector.record(res)
    console.log(res.summary)

    expect(res.bridge).toBeInstanceOf(D2gsKernelBridge113c)
    expect(res.worldsIndependent).toBe(true)
    expect(res.bridgeMemory).not.toBe(res.replayMemory)
    expect(res.framesCompared).toBe(1198)
    expect(res.replayS2cByFrame.length).toBe(1198)
    expect(res.bridgeS2cByFrame.length).toBe(1198)
    expect(res.comparison.replayPackets).toBe(117)
    expect(res.comparison.bridgePackets).toBe(117)
    expect(res.comparison.replayBytes).toBe(1183)
    expect(res.comparison.bridgeBytes).toBe(1183)
    expect(res.comparison.firstMismatch).toBeNull()
    expect(res.comparison.mismatchCount).toBe(0)
    expect(res.comparison.equal).toBe(true)

    for (const va of PHASE_2C_MONSTER_DROP_VAS_113C) {
      expect(vaHits.has(va), `p52-dot-ticks must execute drop VA ${va}`).toBe(true)
    }
    const dotDrops = extract0x9cPackets113c(res.bridgeS2cByFrame, res.bootFrame + 1)
    expect(dotDrops.length).toBe(2)
    expect(dotDrops.map((d) => decodeD2gsItemPacket(d.bytes, ITEM_TABLES_113C).code.trim())).toEqual([
      'lbl',
      'gld',
    ])

    const golden = loadGolden113c('p52-dot-ticks')
    const goldenS2cByFrame: Uint8Array[][] = []
    for (let f = res.bootFrame + 1; f <= res.endFrame; f++) {
      const gf = golden.frames.get(f)
      expect(gf, `golden missing F${f}`).toBeDefined()
      goldenS2cByFrame.push((gf!.s2c ?? []).map(hexToBytes113c))
    }
    const vsGolden = compareS2CStreamsByteExact113c(
      goldenS2cByFrame,
      res.bridgeS2cByFrame,
      res.bootFrame + 1,
    )
    expect(vsGolden.firstMismatch).toBeNull()
    expect(vsGolden.mismatchCount).toBe(0)
    expect(vsGolden.equal).toBe(true)
  }, 120_000)

  it('achieves 0-mismatch raw byte-for-byte S2C equality on p52-sorceress-elemental (1,798F, 84 pkts, 760 B)', () => {
    const res = runDualDriveS2C113c({
      scenarioName: 'p52-sorceress-elemental',
      snapshotPath: join(
        REPO_ROOT_113C,
        'tests/fixtures/oracle/k3/replay/p52-sorceress-elemental.snap-f002.ndjson.gz',
      ),
    })
    dualDumpCollector.record(res)
    console.log(res.summary)

    expect(res.bridge).toBeInstanceOf(D2gsKernelBridge113c)
    expect(res.worldsIndependent).toBe(true)
    expect(res.bridgeMemory).not.toBe(res.replayMemory)
    expect(res.framesCompared).toBe(1798)
    expect(res.replayS2cByFrame.length).toBe(1798)
    expect(res.bridgeS2cByFrame.length).toBe(1798)
    expect(res.comparison.replayPackets).toBe(84)
    expect(res.comparison.bridgePackets).toBe(84)
    expect(res.comparison.replayBytes).toBe(760)
    expect(res.comparison.bridgeBytes).toBe(760)
    expect(res.comparison.firstMismatch).toBeNull()
    expect(res.comparison.mismatchCount).toBe(0)
    expect(res.comparison.equal).toBe(true)
  }, 120_000)

  it('achieves 0-mismatch raw byte-for-byte S2C equality on p52-necromancer-curses (1,998F, 191 pkts, 2,231 B)', () => {
    const res = runDualDriveS2C113c({
      scenarioName: 'p52-necromancer-curses',
      snapshotPath: join(
        REPO_ROOT_113C,
        'tests/fixtures/oracle/k3/replay/p52-necromancer-curses.snap-f002.ndjson.gz',
      ),
    })
    dualDumpCollector.record(res)
    console.log(res.summary)

    expect(res.bridge).toBeInstanceOf(D2gsKernelBridge113c)
    expect(res.worldsIndependent).toBe(true)
    expect(res.bridgeMemory).not.toBe(res.replayMemory)
    expect(res.framesCompared).toBe(1998)
    expect(res.replayS2cByFrame.length).toBe(1998)
    expect(res.bridgeS2cByFrame.length).toBe(1998)
    expect(res.comparison.replayPackets).toBe(191)
    expect(res.comparison.bridgePackets).toBe(191)
    expect(res.comparison.replayBytes).toBe(2231)
    expect(res.comparison.bridgeBytes).toBe(2231)
    expect(res.comparison.firstMismatch).toBeNull()
    expect(res.comparison.mismatchCount).toBe(0)
    expect(res.comparison.equal).toBe(true)
  }, 120_000)

  it('achieves 0-mismatch raw byte-for-byte S2C equality on k6-nightmare-bloodmoor-combat (358F, 157 pkts, 1,561 B, kernel 0x3A/0x3B + combat)', () => {
    const scenarioPath = join(
      REPO_ROOT_113C,
      'tools/oracle/k6/scenarios/k6-nightmare-bloodmoor-combat.json',
    )
    const snapshotPath = join(
      REPO_ROOT_113C,
      'tests/fixtures/oracle/k6/k6-nightmare-bloodmoor-combat.snap-f002.ndjson.gz',
    )
    const scenario = JSON.parse(readFileSync(scenarioPath, 'utf8'))
    const res = runDualDriveS2C113c({
      scenarioName: 'k6-nightmare-bloodmoor-combat',
      scenario,
      snapshotPath,
    })
    const vaHits = res.bridgeVaHits
    dualDumpCollector.record(res)
    console.log(res.summary)

    expect(res.bridge).toBeInstanceOf(D2gsKernelBridge113c)
    expect(res.worldsIndependent).toBe(true)
    expect(res.bridgeMemory).not.toBe(res.replayMemory)
    expect(res.framesCompared).toBe(358)
    expect(res.replayS2cByFrame.length).toBe(358)
    expect(res.bridgeS2cByFrame.length).toBe(358)
    expect(res.comparison.replayPackets).toBe(157)
    expect(res.comparison.bridgePackets).toBe(157)
    expect(res.comparison.replayBytes).toBe(1561)
    expect(res.comparison.bridgeBytes).toBe(1561)
    expect(res.comparison.firstMismatch).toBeNull()
    expect(res.comparison.mismatchCount).toBe(0)
    expect(res.comparison.equal).toBe(true)
    expect(vaHits.has('D2Game:0x6FCEC960')).toBe(true) // C2S_Packet3A_AddStatPoint
    expect(vaHits.has('D2Game:0x6FCEDA20')).toBe(true) // C2S_Packet3B_SpendSkillPoint
  }, 120_000)

  it('achieves 0-mismatch raw byte-for-byte S2C equality on k6s3-assassin-full-30-skills (1,478F, 930 pkts, 10,274 B) + 6/6 0x9C 3-way DLL golden match + 11/11 drop VAs', () => {
    const scenarioPath = join(
      REPO_ROOT_113C,
      'tools/oracle/k6-s3/scenarios/k6s3-assassin-full-30-skills.json',
    )
    const snapshotPath = join(
      REPO_ROOT_113C,
      'tests/fixtures/oracle/k6-s3/k6s3-assassin-full-30-skills.snap-f002.ndjson.gz',
    )
    const goldenPath = join(
      REPO_ROOT_113C,
      'tests/fixtures/oracle/k6-s3/k6s3-assassin-full-30-skills.oracle.ndjson.gz',
    )
    const scenario = JSON.parse(readFileSync(scenarioPath, 'utf8'))
    const res = runDualDriveS2C113c({
      scenarioName: 'k6s3-assassin-full-30-skills',
      scenario,
      snapshotPath,
    })
    const vaHits = res.bridgeVaHits
    dualDumpCollector.record(res)
    console.log(res.summary)

    expect(res.bridge).toBeInstanceOf(D2gsKernelBridge113c)
    expect(res.worldsIndependent).toBe(true)
    expect(res.bridgeMemory).not.toBe(res.replayMemory)
    expect(res.framesCompared).toBe(1478)
    expect(res.replayS2cByFrame.length).toBe(1478)
    expect(res.bridgeS2cByFrame.length).toBe(1478)
    expect(res.comparison.replayPackets).toBe(930)
    expect(res.comparison.bridgePackets).toBe(930)
    expect(res.comparison.replayBytes).toBe(10274)
    expect(res.comparison.bridgeBytes).toBe(10274)
    expect(res.comparison.firstMismatch).toBeNull()
    expect(res.comparison.mismatchCount).toBe(0)
    expect(res.comparison.equal).toBe(true)

    for (const va of PHASE_2C_MONSTER_DROP_VAS_113C) {
      expect(vaHits.has(va), `k6s3-assassin-full-30-skills must execute drop VA ${va}`).toBe(true)
    }
    const drops = assert0x9cMatchGoldenByteExact113c('k6s3-assassin-full-30-skills', res, goldenPath, 6)
    const decoded = drops.map((d) => decodeD2gsItemPacket(d.bytes, ITEM_TABLES_113C))
    expect(decoded.map((it) => it.code.trim())).toEqual(['hp5', 'mp5', 'gld', 'hp4', 'gis', 'hp5'])
    expect(decoded[4]!.quality).toBe(4) // Magic Giant Sword (`gis`, q=4)
  }, 120_000)

  it('achieves 0-mismatch raw byte-for-byte S2C equality on k6s2-sorceress-skills (678F, 326 pkts, 3,304 B) + 1/1 0x9C gcv 3-way DLL golden match + 11/11 drop VAs', () => {
    const scenarioPath = join(
      REPO_ROOT_113C,
      'tools/oracle/k6-s2/scenarios/k6s2-sorceress-skills.json',
    )
    const snapshotPath = join(
      REPO_ROOT_113C,
      'tests/fixtures/oracle/k6-s2/k6s2-sorceress-skills.snap-f002.ndjson.gz',
    )
    const goldenPath = join(
      REPO_ROOT_113C,
      'tests/fixtures/oracle/k6-s2/k6s2-sorceress-skills.oracle.ndjson.gz',
    )
    const scenario = JSON.parse(readFileSync(scenarioPath, 'utf8'))
    const res = runDualDriveS2C113c({
      scenarioName: 'k6s2-sorceress-skills',
      scenario,
      snapshotPath,
    })
    const vaHits = res.bridgeVaHits
    dualDumpCollector.record(res)
    console.log(res.summary)

    expect(res.bridge).toBeInstanceOf(D2gsKernelBridge113c)
    expect(res.worldsIndependent).toBe(true)
    expect(res.bridgeMemory).not.toBe(res.replayMemory)
    expect(res.framesCompared).toBe(678)
    expect(res.replayS2cByFrame.length).toBe(678)
    expect(res.bridgeS2cByFrame.length).toBe(678)
    expect(res.comparison.replayPackets).toBe(326)
    expect(res.comparison.bridgePackets).toBe(326)
    expect(res.comparison.replayBytes).toBe(3304)
    expect(res.comparison.bridgeBytes).toBe(3304)
    expect(res.comparison.firstMismatch).toBeNull()
    expect(res.comparison.mismatchCount).toBe(0)
    expect(res.comparison.equal).toBe(true)

    for (const va of PHASE_2C_MONSTER_DROP_VAS_113C) {
      expect(vaHits.has(va), `k6s2-sorceress-skills must execute drop VA ${va}`).toBe(true)
    }
    const drops = assert0x9cMatchGoldenByteExact113c('k6s2-sorceress-skills', res, goldenPath, 1)
    expect(decodeD2gsItemPacket(drops[0]!.bytes, ITEM_TABLES_113C).code.trim()).toBe('gcv')
  }, 120_000)

  it('achieves 0-mismatch raw byte-for-byte S2C equality on k6s3-druid-full-30-skills (1,473F, 779 pkts, 9,754 B) + 1/1 0x9C gld 3-way DLL golden match + ground-item drop VAs', () => {
    const scenarioPath = join(
      REPO_ROOT_113C,
      'tools/oracle/k6-s3/scenarios/k6s3-druid-full-30-skills.json',
    )
    const snapshotPath = join(
      REPO_ROOT_113C,
      'tests/fixtures/oracle/k6-s3/k6s3-druid-full-30-skills.snap-f002.ndjson.gz',
    )
    const goldenPath = join(
      REPO_ROOT_113C,
      'tests/fixtures/oracle/k6-s3/k6s3-druid-full-30-skills.oracle.ndjson.gz',
    )
    const scenario = JSON.parse(readFileSync(scenarioPath, 'utf8'))
    const res = runDualDriveS2C113c({
      scenarioName: 'k6s3-druid-full-30-skills',
      scenario,
      snapshotPath,
    })
    const vaHits = res.bridgeVaHits
    dualDumpCollector.record(res)
    console.log(res.summary)

    expect(res.bridge).toBeInstanceOf(D2gsKernelBridge113c)
    expect(res.worldsIndependent).toBe(true)
    expect(res.bridgeMemory).not.toBe(res.replayMemory)
    expect(res.framesCompared).toBe(1473)
    expect(res.replayS2cByFrame.length).toBe(1473)
    expect(res.bridgeS2cByFrame.length).toBe(1473)
    expect(res.comparison.replayPackets).toBe(779)
    expect(res.comparison.bridgePackets).toBe(779)
    expect(res.comparison.replayBytes).toBe(9754)
    expect(res.comparison.bridgeBytes).toBe(9754)
    expect(res.comparison.firstMismatch).toBeNull()
    expect(res.comparison.mismatchCount).toBe(0)
    expect(res.comparison.equal).toBe(true)

    // F1017 `0x9C` `gld` is an authentic 1.13c player-death gold penalty drop (`0x5A`+`0x1E`+`0x9C`)
    // via `0x6FC31490 -> 0x6FCAD3D0 -> 0x6FCF40F0 -> 0x6FCF4550` (and `0x6FC95900` summon death guard).
    for (const va of PHASE_2C_GROUND_ITEM_DROP_VAS_113C) {
      expect(vaHits.has(va), `k6s3-druid-full-30-skills must execute ground-drop VA ${va}`).toBe(true)
    }
    const drops = assert0x9cMatchGoldenByteExact113c('k6s3-druid-full-30-skills', res, goldenPath, 1)
    expect(decodeD2gsItemPacket(drops[0]!.bytes, ITEM_TABLES_113C).code.trim()).toBe('gld')
  }, 120_000)

  it('achieves 0-mismatch raw byte-for-byte S2C equality on k6-town-npc-gamble-waypoint (273F, 126 pkts, 1,570 B, Feature 10/11 vendor/gamble/repair/stash/cube)', () => {
    const scenarioPath = join(
      REPO_ROOT_113C,
      'tools/oracle/k6/scenarios/k6-town-npc-gamble-waypoint.json',
    )
    const snapshotPath = join(
      REPO_ROOT_113C,
      'tests/fixtures/oracle/k6/k6-town-npc-gamble-waypoint.snap-f002.ndjson.gz',
    )
    const scenario = JSON.parse(readFileSync(scenarioPath, 'utf8'))
    const res = runDualDriveS2C113c({
      scenarioName: 'k6-town-npc-gamble-waypoint',
      scenario,
      snapshotPath,
    })
    const vaHits = res.bridgeVaHits
    dualDumpCollector.record(res)
    console.log(res.summary)

    expect(res.bridge).toBeInstanceOf(D2gsKernelBridge113c)
    expect(res.worldsIndependent).toBe(true)
    expect(res.bridgeMemory).not.toBe(res.replayMemory)
    expect(res.framesCompared).toBe(273)
    expect(res.replayS2cByFrame.length).toBe(273)
    expect(res.bridgeS2cByFrame.length).toBe(273)
    expect(res.comparison.replayPackets).toBe(126)
    expect(res.comparison.bridgePackets).toBe(126)
    expect(res.comparison.replayBytes).toBe(1570)
    expect(res.comparison.bridgeBytes).toBe(1570)
    expect(res.comparison.firstMismatch).toBeNull()
    expect(res.comparison.mismatchCount).toBe(0)
    expect(res.comparison.equal).toBe(true)
    for (const va of [
      'D2Game:0x6FCDF990', // NPCTRADE_SellItem
      'D2Game:0x6FCDDE60', // NPCTRADE_RepairItem
      'D2Game:0x6FCDF810', // NPCS_OpenNpcShopOrGambleSession
      'D2Game:0x6FC92FC0', // CUBE_TransmuteHoradricCubeItems
      'D2Game:0x6FC94200', // C2S_Packet4F button dispatch
      'D2Game:0x6FCEF730', // C2S_Packet20 UseItem
    ]) {
      expect(vaHits.has(va), `k6-town-npc-gamble-waypoint must execute ${va}`).toBe(true)
    }
  }, 120_000)

  it('achieves 0-mismatch raw byte-for-byte S2C equality on k6-items-potions-belt-combat (338F, 171 pkts, 1,966 B, Feature 9/11 inventory/belt/potion/drop-gold)', () => {
    const scenarioPath = join(
      REPO_ROOT_113C,
      'tools/oracle/k6/scenarios/k6-items-potions-belt-combat.json',
    )
    const snapshotPath = join(
      REPO_ROOT_113C,
      'tests/fixtures/oracle/k6/k6-items-potions-belt-combat.snap-f002.ndjson.gz',
    )
    const scenario = JSON.parse(readFileSync(scenarioPath, 'utf8'))
    const res = runDualDriveS2C113c({
      scenarioName: 'k6-items-potions-belt-combat',
      scenario,
      snapshotPath,
    })
    const vaHits = res.bridgeVaHits
    dualDumpCollector.record(res)
    console.log(res.summary)

    expect(res.bridge).toBeInstanceOf(D2gsKernelBridge113c)
    expect(res.worldsIndependent).toBe(true)
    expect(res.bridgeMemory).not.toBe(res.replayMemory)
    expect(res.framesCompared).toBe(338)
    expect(res.replayS2cByFrame.length).toBe(338)
    expect(res.bridgeS2cByFrame.length).toBe(338)
    expect(res.comparison.replayPackets).toBe(171)
    expect(res.comparison.bridgePackets).toBe(171)
    expect(res.comparison.replayBytes).toBe(1966)
    expect(res.comparison.bridgeBytes).toBe(1966)
    expect(res.comparison.firstMismatch).toBeNull()
    expect(res.comparison.mismatchCount).toBe(0)
    expect(res.comparison.equal).toBe(true)
    for (const va of [
      'D2Game:0x6FC57F80', // DropGold 0x50
      'D2Game:0x6FCCEDC0', // POTION_UsePotion
      'D2Game:0x6FCEF730', // C2S_Packet20 UseItem
    ]) {
      expect(vaHits.has(va), `k6-items-potions-belt-combat must execute ${va}`).toBe(true)
    }
  }, 120_000)

  it('achieves 0-mismatch raw byte-for-byte S2C equality on k6s2-act2-sewers-cube-merc (1,288F, 1,191 pkts, 15,183 B, Feature 10/11 buy/cain/repair/socket/cube)', () => {
    const scenarioPath = join(
      REPO_ROOT_113C,
      'tools/oracle/k6-s2/scenarios/k6s2-act2-sewers-cube-merc.json',
    )
    const snapshotPath = join(
      REPO_ROOT_113C,
      'tests/fixtures/oracle/k6-s2/k6s2-act2-sewers-cube-merc.snap-f002.ndjson.gz',
    )
    const scenario = JSON.parse(readFileSync(scenarioPath, 'utf8'))
    const res = runDualDriveS2C113c({
      scenarioName: 'k6s2-act2-sewers-cube-merc',
      scenario,
      snapshotPath,
    })
    const vaHits = res.bridgeVaHits
    dualDumpCollector.record(res)
    console.log(res.summary)

    expect(res.bridge).toBeInstanceOf(D2gsKernelBridge113c)
    expect(res.worldsIndependent).toBe(true)
    expect(res.bridgeMemory).not.toBe(res.replayMemory)
    expect(res.framesCompared).toBe(1288)
    expect(res.replayS2cByFrame.length).toBe(1288)
    expect(res.bridgeS2cByFrame.length).toBe(1288)
    expect(res.comparison.replayPackets).toBe(1191)
    expect(res.comparison.bridgePackets).toBe(1191)
    expect(res.comparison.replayBytes).toBe(15183)
    expect(res.comparison.bridgeBytes).toBe(15183)
    expect(res.comparison.firstMismatch).toBeNull()
    expect(res.comparison.mismatchCount).toBe(0)
    expect(res.comparison.equal).toBe(true)
    for (const va of [
      'D2Game:0x6FCDF200', // NPCTRADE_BuyItem
      'D2Game:0x6FCDDB10', // NPCTRADE_CainIdentifyItems
      'D2Game:0x6FCDDE60', // NPCTRADE_RepairItem
      'D2Game:0x6FCDF810', // NPCS_OpenNpcShopOrGambleSession
      'D2Game:0x6FC92FC0', // CUBE_TransmuteHoradricCubeItems
      'D2Game:0x6FCF4A70', // ITEMS_InsertItemIntoSocket
      'D2Game:0x6FC94200', // C2S_Packet4F button dispatch
      'D2Game:0x6FCCEDC0', // POTION_UsePotion
      'D2Game:0x6FCEF730', // C2S_Packet20 UseItem
    ]) {
      expect(vaHits.has(va), `k6s2-act2-sewers-cube-merc must execute ${va}`).toBe(true)
    }
  }, 120_000)

  it('achieves 0-mismatch raw byte-for-byte S2C equality on k6s3-crafting-runewords-c2s-monai (1,832F, 1,421 pkts, 19,475 B, Feature 9/10/11 crafting/runewords/vendor)', () => {
    const scenarioPath = join(
      REPO_ROOT_113C,
      'tools/oracle/k6-s3/scenarios/k6s3-crafting-runewords-c2s-monai.json',
    )
    const snapshotPath = join(
      REPO_ROOT_113C,
      'tests/fixtures/oracle/k6-s3/k6s3-crafting-runewords-c2s-monai.snap-f002.ndjson.gz',
    )
    const scenario = JSON.parse(readFileSync(scenarioPath, 'utf8'))
    const res = runDualDriveS2C113c({
      scenarioName: 'k6s3-crafting-runewords-c2s-monai',
      scenario,
      snapshotPath,
    })
    const vaHits = res.bridgeVaHits
    dualDumpCollector.record(res)
    console.log(res.summary)

    expect(res.bridge).toBeInstanceOf(D2gsKernelBridge113c)
    expect(res.worldsIndependent).toBe(true)
    expect(res.bridgeMemory).not.toBe(res.replayMemory)
    expect(res.framesCompared).toBe(1832)
    expect(res.replayS2cByFrame.length).toBe(1832)
    expect(res.bridgeS2cByFrame.length).toBe(1832)
    expect(res.comparison.replayPackets).toBe(1421)
    expect(res.comparison.bridgePackets).toBe(1421)
    expect(res.comparison.replayBytes).toBe(19475)
    expect(res.comparison.bridgeBytes).toBe(19475)
    expect(res.comparison.firstMismatch).toBeNull()
    expect(res.comparison.mismatchCount).toBe(0)
    expect(res.comparison.equal).toBe(true)
    for (const va of [
      'D2Game:0x6FCDF200', // NPCTRADE_BuyItem
      'D2Game:0x6FCDF810', // NPCS_OpenNpcShopOrGambleSession
      'D2Game:0x6FC92FC0', // CUBE_TransmuteHoradricCubeItems
      'D2Game:0x6FCF4A70', // ITEMS_InsertItemIntoSocket
      'D2Game:0x6FC94200', // C2S_Packet4F button dispatch
      'D2Game:0x6FCEF730', // C2S_Packet20 UseItem
    ]) {
      expect(vaHits.has(va), `k6s3-crafting-runewords-c2s-monai must execute ${va}`).toBe(true)
    }
  }, 120_000)

  it('achieves 0-mismatch raw byte-for-byte S2C equality on k6s2-act4-hell-chaos-shrines (1,223F, 604 pkts, 7,231 B, Act 4 Hell 0x49 + gamble + combat)', () => {
    const scenarioPath = join(
      REPO_ROOT_113C,
      'tools/oracle/k6-s2/scenarios/k6s2-act4-hell-chaos-shrines.json',
    )
    const snapshotPath = join(
      REPO_ROOT_113C,
      'tests/fixtures/oracle/k6-s2/k6s2-act4-hell-chaos-shrines.snap-f002.ndjson.gz',
    )
    const scenario = JSON.parse(readFileSync(scenarioPath, 'utf8'))
    const res = runDualDriveS2C113c({
      scenarioName: 'k6s2-act4-hell-chaos-shrines',
      scenario,
      snapshotPath,
    })
    const vaHits = res.bridgeVaHits
    dualDumpCollector.record(res)
    console.log(res.summary)

    expect(res.bridge).toBeInstanceOf(D2gsKernelBridge113c)
    expect(res.worldsIndependent).toBe(true)
    expect(res.bridgeMemory).not.toBe(res.replayMemory)
    expect(res.framesCompared).toBe(1223)
    expect(res.replayS2cByFrame.length).toBe(1223)
    expect(res.bridgeS2cByFrame.length).toBe(1223)
    expect(res.comparison.replayPackets).toBe(604)
    expect(res.comparison.bridgePackets).toBe(604)
    expect(res.comparison.replayBytes).toBe(7231)
    expect(res.comparison.bridgeBytes).toBe(7231)
    expect(res.comparison.firstMismatch).toBeNull()
    expect(res.comparison.mismatchCount).toBe(0)
    expect(res.comparison.equal).toBe(true)
    expect(vaHits.has('D2Game:0x6FCF0D30')).toBe(true) // C2S_Packet49_WaypointInteract
    expect(vaHits.has('D2Game:0x6FC8E930')).toBe(true) // Waypoint travel handler
  }, 120_000)

  it('achieves 0-mismatch raw byte-for-byte S2C equality on k6s3-act2-bosses-staff-duriel (3,026F, 5,273 pkts, 61,170 B, Act 2 bosses + 0x58 + 0x49)', () => {
    const scenarioPath = join(
      REPO_ROOT_113C,
      'tools/oracle/k6-s3/scenarios/k6s3-act2-bosses-staff-duriel.json',
    )
    const snapshotPath = join(
      REPO_ROOT_113C,
      'tests/fixtures/oracle/k6-s3/k6s3-act2-bosses-staff-duriel.snap-f002.ndjson.gz',
    )
    const scenario = JSON.parse(readFileSync(scenarioPath, 'utf8'))
    const res = runDualDriveS2C113c({
      scenarioName: 'k6s3-act2-bosses-staff-duriel',
      scenario,
      snapshotPath,
    })
    const vaHits = res.bridgeVaHits
    dualDumpCollector.record(res)
    console.log(res.summary)

    expect(res.bridge).toBeInstanceOf(D2gsKernelBridge113c)
    expect(res.worldsIndependent).toBe(true)
    expect(res.bridgeMemory).not.toBe(res.replayMemory)
    expect(res.framesCompared).toBe(3026)
    expect(res.replayS2cByFrame.length).toBe(3026)
    expect(res.bridgeS2cByFrame.length).toBe(3026)
    expect(res.comparison.replayPackets).toBe(5273)
    expect(res.comparison.bridgePackets).toBe(5273)
    expect(res.comparison.replayBytes).toBe(61170)
    expect(res.comparison.bridgeBytes).toBe(61170)
    expect(res.comparison.firstMismatch).toBeNull()
    expect(res.comparison.mismatchCount).toBe(0)
    expect(res.comparison.equal).toBe(true)
    expect(vaHits.has('D2Game:0x6FCF0D30')).toBe(true) // C2S_Packet49_WaypointInteract
    expect(vaHits.has('D2Game:0x6FC8E930')).toBe(true) // Waypoint travel handler
    expect(countPacketsByLeadingByte113c(res.bridgeS2cByFrame, 0x58)).toBeGreaterThanOrEqual(1)
  }, 180_000)

  it('achieves 0-mismatch raw byte-for-byte S2C equality on k6s3-act3-council-mephisto-quests (1,999F, 2,203 pkts, 25,958 B, Act 3 + cross-Act 0x03 LoadAct + 0x49)', () => {
    const scenarioPath = join(
      REPO_ROOT_113C,
      'tools/oracle/k6-s3/scenarios/k6s3-act3-council-mephisto-quests.json',
    )
    const snapshotPath = join(
      REPO_ROOT_113C,
      'tests/fixtures/oracle/k6-s3/k6s3-act3-council-mephisto-quests.snap-f002.ndjson.gz',
    )
    const scenario = JSON.parse(readFileSync(scenarioPath, 'utf8'))
    const res = runDualDriveS2C113c({
      scenarioName: 'k6s3-act3-council-mephisto-quests',
      scenario,
      snapshotPath,
    })
    const vaHits = res.bridgeVaHits
    dualDumpCollector.record(res)
    console.log(res.summary)

    expect(res.bridge).toBeInstanceOf(D2gsKernelBridge113c)
    expect(res.worldsIndependent).toBe(true)
    expect(res.bridgeMemory).not.toBe(res.replayMemory)
    expect(res.framesCompared).toBe(1999)
    expect(res.replayS2cByFrame.length).toBe(1999)
    expect(res.bridgeS2cByFrame.length).toBe(1999)
    expect(res.comparison.replayPackets).toBe(2203)
    expect(res.comparison.bridgePackets).toBe(2203)
    expect(res.comparison.replayBytes).toBe(25958)
    expect(res.comparison.bridgeBytes).toBe(25958)
    expect(res.comparison.firstMismatch).toBeNull()
    expect(res.comparison.mismatchCount).toBe(0)
    expect(res.comparison.equal).toBe(true)
    expect(vaHits.has('D2Game:0x6FCF0D30')).toBe(true) // C2S_Packet49_WaypointInteract
    expect(vaHits.has('D2Game:0x6FC8E930')).toBe(true) // Waypoint travel handler
    expect(vaHits.has('D2Game:0x6FCBE170')).toBe(true) // PLAYER_ChangeLevelOrActTransition
    expect(countPacketsByLeadingByte113c(res.bridgeS2cByFrame, 0x03)).toBeGreaterThanOrEqual(1)
  }, 180_000)

  it('negative comparator self-checks fail loudly on every class of S2C stream diff (byte, order, length, count, frame)', () => {
    const res = townWalkResult ?? runDualDriveS2C113c({ scenarioName: 'a1-town-walk' })
    const firstIdx = 0
    const secondIdx = 1
    const cloneStream = (src: readonly (readonly Uint8Array[])[]): Uint8Array[][] =>
      src.map((framePkts) => framePkts.map((p) => Uint8Array.from(p)))
    const copyPrefixBytes = (src: Uint8Array, len: number): Uint8Array => {
      const out = new Uint8Array(len)
      for (let i = 0; i < len; i++) {
        out[i] = src[i]!
      }
      return out
    }

    const firstNonEmptyIdx = res.replayS2cByFrame.findIndex((pkts) => pkts.length > 0)
    expect(firstNonEmptyIdx).toBeGreaterThanOrEqual(0)
    const multiPktIdx = res.replayS2cByFrame.findIndex((pkts) => {
      if (pkts.length < 2) return false
      const a = pkts[firstIdx]!
      const b = pkts[secondIdx]!
      if (a.byteLength !== b.byteLength) return true
      for (let i = 0; i < a.byteLength; i++) {
        if (a[i] !== b[i]) return true
      }
      return false
    })
    expect(multiPktIdx).toBeGreaterThanOrEqual(0)

    // 1. 1-byte mutation in bridge stream
    const modBridgeByte = cloneStream(res.bridgeS2cByFrame)
    const modBridgePkt = modBridgeByte[firstNonEmptyIdx]![firstIdx]!
    modBridgePkt[firstIdx] = (modBridgePkt[firstIdx]! ^ 0x01) & 0xff
    const cmp1 = compareS2CStreamsByteExact113c(res.replayS2cByFrame, modBridgeByte, 3)
    expect(cmp1.equal).toBe(false)
    expect(cmp1.firstMismatch?.kind).toBe('packet-byte')
    expect(cmp1.firstMismatch?.frame).toBe(3 + firstNonEmptyIdx)
    expect(cmp1.firstMismatch?.packetIndex).toBe(0)
    expect(cmp1.firstMismatch?.byteOffset).toBe(0)

    // 2. 1-byte mutation in replay stream
    const modReplayByte = cloneStream(res.replayS2cByFrame)
    const modReplayPkt = modReplayByte[firstNonEmptyIdx]![firstIdx]!
    const lastByteIdx = modReplayPkt.byteLength - 1
    modReplayPkt[lastByteIdx] = (modReplayPkt[lastByteIdx]! ^ 0xff) & 0xff
    const cmp2 = compareS2CStreamsByteExact113c(modReplayByte, res.bridgeS2cByFrame, 3)
    expect(cmp2.equal).toBe(false)
    expect(cmp2.firstMismatch?.kind).toBe('packet-byte')
    expect(cmp2.firstMismatch?.byteOffset).toBe(lastByteIdx)

    // 3. Packet-order swap within a multi-packet frame (no sorting)
    const swappedBridge = cloneStream(res.bridgeS2cByFrame)
    const framePkts = swappedBridge[multiPktIdx]!
    const tmp = framePkts[firstIdx]!
    framePkts[firstIdx] = framePkts[secondIdx]!
    framePkts[secondIdx] = tmp
    const cmp3 = compareS2CStreamsByteExact113c(res.replayS2cByFrame, swappedBridge, 3)
    expect(cmp3.equal).toBe(false)
    expect(cmp3.firstMismatch?.frame).toBe(3 + multiPktIdx)

    // 4. Packet-length diffs (+1 trailing zero byte and -1 truncated byte; no masking/truncation)
    const paddedBridge = cloneStream(res.bridgeS2cByFrame)
    const origPkt = paddedBridge[firstNonEmptyIdx]![firstIdx]!
    const extended = new Uint8Array(origPkt.byteLength + 1)
    extended.set(origPkt, 0)
    paddedBridge[firstNonEmptyIdx]![firstIdx] = extended
    const cmp4a = compareS2CStreamsByteExact113c(res.replayS2cByFrame, paddedBridge, 3)
    expect(cmp4a.equal).toBe(false)
    expect(cmp4a.firstMismatch?.kind).toBe('packet-length')

    const truncBridge = cloneStream(res.bridgeS2cByFrame)
    truncBridge[firstNonEmptyIdx]![firstIdx] = copyPrefixBytes(origPkt, origPkt.byteLength - 1)
    const cmp4b = compareS2CStreamsByteExact113c(res.replayS2cByFrame, truncBridge, 3)
    expect(cmp4b.equal).toBe(false)
    expect(cmp4b.firstMismatch?.kind).toBe('packet-length')

    // 5. Packet-count diffs (remove 1 packet and duplicate 1 packet; no filtering/deduping)
    const fewerPktBridge = cloneStream(res.bridgeS2cByFrame)
    fewerPktBridge[firstNonEmptyIdx]!.pop()
    const cmp5a = compareS2CStreamsByteExact113c(res.replayS2cByFrame, fewerPktBridge, 3)
    expect(cmp5a.equal).toBe(false)
    expect(cmp5a.firstMismatch?.kind).toBe('packet-count')

    const dupBridge = cloneStream(res.bridgeS2cByFrame)
    dupBridge[firstNonEmptyIdx]!.push(Uint8Array.from(dupBridge[firstNonEmptyIdx]![firstIdx]!))
    const cmp5b = compareS2CStreamsByteExact113c(res.replayS2cByFrame, dupBridge, 3)
    expect(cmp5b.equal).toBe(false)
    expect(cmp5b.firstMismatch?.kind).toBe('packet-count')

    // 6. Frame-count diff
    const shorterBridge = cloneStream(res.bridgeS2cByFrame)
    shorterBridge.pop()
    const cmp6 = compareS2CStreamsByteExact113c(res.replayS2cByFrame, shorterBridge, 3)
    expect(cmp6.equal).toBe(false)
    expect(cmp6.firstMismatch?.kind).toBe('frame-count')

    // 7. Strict hexToBytes113c validation (rejects trailing non-hex, signs, and odd length)
    expect(() => hexToBytes113c('0z')).toThrow(/Invalid non-hex/)
    expect(() => hexToBytes113c('+1')).toThrow(/Invalid non-hex/)
    expect(() => hexToBytes113c('1g')).toThrow(/Invalid non-hex/)
    expect(() => hexToBytes113c('zz')).toThrow(/Invalid non-hex/)
    expect(() => hexToBytes113c('abc')).toThrow(/Invalid odd-length/)
    expect(Array.from(hexToBytes113c('0a 1b FF'))).toEqual([0x0a, 0x1b, 0xff])
  }, 120_000)

  it('validates EXPECTED_BRIDGE_REPLAY_DIVERGENCES_113C invariants (all Phase 2B/2C/2D/2E divergences retired; ledger is empty)', () => {
    expect(EXPECTED_BRIDGE_REPLAY_DIVERGENCES_113C.length).toBe(0)
    expect(BASELINE_PARITY_SCENARIOS.size).toBe(18)
    expect(BASELINE_PARITY_SCENARIOS.has('k6s2-act4-hell-chaos-shrines')).toBe(true)
    expect(BASELINE_PARITY_SCENARIOS.has('k6s3-act2-bosses-staff-duriel')).toBe(true)
    expect(BASELINE_PARITY_SCENARIOS.has('k6s3-act3-council-mephisto-quests')).toBe(true)
    const ids = new Set<string>(EXPECTED_BRIDGE_REPLAY_DIVERGENCES_113C.map((d) => d.id))
    expect(ids.size).toBe(0)
    expect(ids.has('combat-skills-and-exp')).toBe(false)
    expect(ids.has('monster-drops')).toBe(false)
    expect(ids.has('kernel-item-units')).toBe(false)
    expect(ids.has('inventory-equip-belt-potions')).toBe(false)
    expect(ids.has('npc-trade-vendor-gamble')).toBe(false)
    expect(ids.has('cube-socket-gold')).toBe(false)
    expect(ids.has('drlg-world-and-slice-standins')).toBe(false)
  })
})
