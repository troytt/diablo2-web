/**
 * @file tests/oracle/k5/bridge-monster-spawn-kernel.test.ts
 * `[K5 / #2031]` Phase 2B-1 Layer 2 verification suite:
 * - Two-world raw S2C `0xAC` byte-exact parity between `D2gsKernelBridge113c.createKernelMonsterInRoom`
 *   and standalone pure-kernel `MONSTER_Create113c` + `D2GAME_PACKET_SendMonsterAssign113c`
 *   across Normal, Nightmare, and Hell real-DLL snapshots.
 * - Authentic `/players 1..8` HP & XP scaling without kill-XP double-scaling.
 * - Complete 734/734 `MonStats2` critter flag parity (all 10 critters).
 * - Kernel bug regression proofs (`0xAC` `wroteAnyStat` terminator + zero bump-heap mutation,
 *   `MONSTER_GetDifficultyAndPlayerBonus113c` `0x6fdf0b54`/`0x6fdf0b58` + Hell `7`,
 *   `SUNIT_AllocUnitData113c` `MonStats+0x0F bit 1` `enabled` guard).
 * - M1 Fog Linker `0x6FDEFF6C` debt remediation (`FOG_AllocLinker113c`, `FOG_AddCodeToLinker113c`
 *   duplicate-code increment & `+0x40` growth, `DATATBLS_HydrateItemsLinkerFromItemsTxt113c`,
 *   and live `MonEquip` spawns for Blood Raven `cid=267` & Flying Scimitar `cid=234`).
 */

import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  D2COMMON_ITEMS_LINKER_PTR_VA_113C,
  DATATBLS_HydrateItemsLinkerFromItemsTxt113c,
  FOG_AddCodeToLinker113c,
  FOG_AllocLinker113c,
  hasLoadedByte113c,
  hasLoadedU32_113c,
} from '../../../src/d2kern-113c/common/fog-linker-113c.ts'
import {
  D2COMMON_SGPT_DATATABLES_VA_113C,
  DATATBLS_CheckMonStats2FlagInline113c,
  DATATBLS_GetMonStatsTxtRecordInline113c,
} from '../../../src/d2kern-113c/common/inline-helpers.ts'
import {
  STATLIST_AllocList113c,
  STATLIST_GetStatListFromUnitStateAndFlag113c,
  STATLIST_GetUnitStat113c,
  STATLIST_MergeStatLists113c,
  STATLIST_SetStat113c,
} from '../../../src/d2kern-113c/common/statlist.ts'
import { UNITS_GetRoom113c } from '../../../src/d2kern-113c/common/unit.ts'
import {
  D2GAME_PACKET_SendMonsterAssign113c,
  type BootInitGapBCallees113c,
} from '../../../src/d2kern-113c/game/boot-init-gap-b-113c.ts'
import { PETS_FindPetTypeByGuid_6FCB6600_113c } from '../../../src/d2kern-113c/game/k2-w4b5-113c.ts'
import {
  MONSTER_Create113c,
  MONSTER_GetDifficultyAndPlayerBonus113c,
  ROOM_FindRoomContainingSubtile113c,
  SUNIT_AllocUnitData113c,
  initD2GameGlobalsInMem113c,
} from '../../../src/d2kern-113c/game/regpop-spawn-113c.ts'
import {
  ensureD2CommonPathGlobals113c,
  isMonsterCritterPure113c,
} from '../../../src/d2kern-113c/game/tables-bootstrap-113c.ts'
import { DATATBLS_GetTreasureClassExRecordFromIdAndLevel113c } from '../../../src/d2kern-113c/tables/monster-tbls-113c.ts'
import { Heap113c } from '../../../src/d2kern-113c/mem/heap.ts'
import {
  D2ActiveRoomStrc,
  D2GameStrc_SIZE,
  D2MonsterDataStrc,
  D2UnitStrc,
} from '../../../src/d2kern-113c/mem/layout.generated.ts'
import { SparseMemory113c, type Memory113c } from '../../../src/d2kern-113c/mem/sparse-memory.ts'
import { beginVaTrace113c, endVaTrace113c } from '../../../src/d2kern-113c/va-trace-113c.ts'
import { D2gsKernelBridge113c } from '../../../src/server/net/d2gs-kernel-bridge-113c.ts'
import { k6S2SnapshotPath113c } from '../../../tools/oracle/k6-s2/k6-s2-replay.ts'
import { compareS2CStreamsByteExact113c } from '../../../tools/oracle/kern-replay/bridge-driver.ts'
import {
  REPO_ROOT_113C,
  loadHydratedSnapshotMemory113c,
  loadSnapshotFile113c,
  snapshotPath113c,
} from '../../../tools/oracle/kern-replay/snapshot-loader.ts'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(__dirname, '../../..')

const TARGET_SPAWN_VAS_113C: readonly string[] = [
  'D2Game:0x6FD0EF10', // MONSTER_Create113c
  'D2Game:0x6FCCFDB0', // MONSTER_InitStats113c
  'D2Game:0x6FCD0320', // MONSTER_InitMonsterUnit113c
  'D2Game:0x6FD00110', // SUNIT_InitUnitSeed113c
  'D2Game:0x6FCCF730', // MONSTER_ChooseOutfit113c
  'D2Game:0x6FCACA20', // D2GAME_PACKET_SendMonsterAssign113c
  'D2Common:0x6FDA4A00', // DATATBLS_CalculateMonsterStatsByLevel113c
]

const PARITY_STAT_IDS_113C: readonly number[] = [
  6, 7, 12, 13, 31, 36, 37, 39, 41, 43, 45,
]

function makeC2sSkillOnUnit(opcode: number, unitType: number, unitId: number): Uint8Array {
  const pkt = new Uint8Array(9)
  const dv = new DataView(pkt.buffer)
  pkt[0] = opcode & 0xff
  dv.setUint32(1, unitType >>> 0, true)
  dv.setUint32(5, unitId >>> 0, true)
  return pkt
}

function bootFreshInGameClient(bridge: D2gsKernelBridge113c, clientId = 1): number {
  bridge.registerHeadlessClient(clientId, { defaultCharName: 'SpawnHero', defaultCharClass: 1 })
  bridge.feedC2SPacket(clientId, new Uint8Array([0x6b]))
  bridge.drainUncompressedS2CPackets(clientId)
  return clientId
}

function findInGameClientAndRoom113c(
  m: SparseMemory113c,
  pGame: number,
): { readonly pClient: number; readonly pRoom: number } {
  let pClient = m.u32((pGame + 0x88) >>> 0) >>> 0
  let guard = 0
  while (pClient !== 0 && guard++ < 32) {
    if (m.u32((pClient + 0x04) >>> 0) === 4) {
      const pPlayer = m.u32((pClient + 0x174) >>> 0) >>> 0
      const pRoom = pPlayer !== 0 ? (UNITS_GetRoom113c(m, pPlayer) >>> 0) : 0
      if (pRoom !== 0) return { pClient, pRoom }
    }
    pClient = m.u32((pClient + 0x4a8) >>> 0) >>> 0
  }
  throw new Error('No in-game client with active room found in snapshot')
}

function runTwoWorldSpawnParity113c(
  snapPath: string,
  classIds: readonly number[],
  expectedDiff: 0 | 1 | 2,
): void {
  const snap = loadSnapshotFile113c(snapPath)

  // World A: D2gsKernelBridge113c (`adoptSnapshot: true`)
  const worldA = loadHydratedSnapshotMemory113c(snap)
  expect(worldA.m.u8((worldA.pGame + 0x6d) >>> 0)).toBe(expectedDiff)
  const bridge = new D2gsKernelBridge113c({
    adoptSnapshot: true,
    memory: worldA.m,
    pGame: worldA.pGame,
  })
  const adoptedIds = bridge.getAdoptedClientIds()
  expect(adoptedIds.length).toBeGreaterThan(0)
  const clientId = adoptedIds[0]!
  bridge.drainUncompressedS2CPackets(clientId)

  const { pRoom: bridgeRoom } = findInGameClientAndRoom113c(worldA.m, worldA.pGame)
  const baseX = (worldA.m.get(bridgeRoom, D2ActiveRoomStrc.nSubtileX) | 0) + 8
  const baseY = (worldA.m.get(bridgeRoom, D2ActiveRoomStrc.nSubtileY) | 0) + 8

  const coords = classIds.map((_, i) => ({
    x: baseX + (i % 4) * 3,
    y: baseY + Math.floor(i / 4) * 3,
  }))

  const bridgeMons: Array<{ readonly pMonster: number; readonly unitId: number }> = []
  const bridgeAcPkts: Uint8Array[] = []
  beginVaTrace113c()
  let vaHits: Set<string>
  try {
    for (let i = 0; i < classIds.length; i++) {
      const spawned = bridge.createKernelMonsterInRoom({
        classId: classIds[i]!,
        x: coords[i]!.x,
        y: coords[i]!.y,
        animMode: 1,
      })
      bridgeMons.push(spawned)
      const drained = bridge.drainUncompressedS2CPackets(clientId)
      const ac = drained.filter((p) => p.opcode === 0xac)
      expect(ac.length, `bridge must emit exactly 1 0xAC for cid=${classIds[i]}`).toBe(1)
      bridgeAcPkts.push(ac[0]!.bytes)
    }
  } finally {
    vaHits = endVaTrace113c()
  }

  for (const va of TARGET_SPAWN_VAS_113C) {
    expect(vaHits.has(va), `bridge.createKernelMonsterInRoom (diff=${expectedDiff}) must execute ${va}`).toBe(true)
  }

  // World B: Independent pure-kernel world executing MONSTER_Create113c + D2GAME_PACKET_SendMonsterAssign113c directly
  const worldB = loadHydratedSnapshotMemory113c(snap)
  expect(worldA.m).not.toBe(worldB.m)
  const { pClient: kernClient, pRoom: kernRoom } = findInGameClientAndRoom113c(worldB.m, worldB.pGame)
  const kernelMons: number[] = []
  const kernelAcPkts: Uint8Array[] = []
  const pSpawnArgs = 0x7fb40000
  const callees: BootInitGapBCallees113c = {
    sendPacketToClient: (_mem, _cl, packet) => {
      kernelAcPkts.push(packet.slice())
    },
    getMercRelationType: (mem, pOwner, dwMonUnitId) =>
      PETS_FindPetTypeByGuid_6FCB6600_113c(mem as SparseMemory113c, pOwner >>> 0, dwMonUnitId >>> 0) | 0,
  }

  for (let i = 0; i < classIds.length; i++) {
    const cid = classIds[i]!
    const { x, y } = coords[i]!
    const targetRoom = ROOM_FindRoomContainingSubtile113c(worldB.m, kernRoom, x, y) || kernRoom
    worldB.m.setU32((pSpawnArgs + 0x00) >>> 0, worldB.pGame >>> 0)
    worldB.m.setU32((pSpawnArgs + 0x04) >>> 0, targetRoom >>> 0)
    worldB.m.setU32((pSpawnArgs + 0x08) >>> 0, 0)
    worldB.m.setU32((pSpawnArgs + 0x0c) >>> 0, cid >>> 0)
    worldB.m.setU32((pSpawnArgs + 0x10) >>> 0, 1)
    worldB.m.setU32((pSpawnArgs + 0x14) >>> 0, 0)
    worldB.m.setU32((pSpawnArgs + 0x18) >>> 0, x >>> 0)
    worldB.m.setU32((pSpawnArgs + 0x1c) >>> 0, y >>> 0)
    worldB.m.setU32((pSpawnArgs + 0x20) >>> 0, 0xffffffff)
    worldB.m.setU16((pSpawnArgs + 0x24) >>> 0, 0xc0)

    const pMon = MONSTER_Create113c(worldB.m, pSpawnArgs) >>> 0
    expect(pMon, `pure kernel MONSTER_Create113c must succeed for cid=${cid}`).not.toBe(0)
    kernelMons.push(pMon)
    D2GAME_PACKET_SendMonsterAssign113c(
      worldB.m,
      pMon,
      kernClient,
      D2COMMON_SGPT_DATATABLES_VA_113C,
      callees,
    )
  }

  // Raw whole-packet byte-for-byte 0xAC comparison
  const cmp = compareS2CStreamsByteExact113c([kernelAcPkts], [bridgeAcPkts], 2)
  expect(cmp.firstMismatch).toBeNull()
  expect(cmp.mismatchCount).toBe(0)
  expect(cmp.equal).toBe(true)

  // Field-by-field kernel memory parity (GUID, stats, 6 signed resists, unit seed, 16-byte outfit at +0x04..+0x13)
  let sawNonZeroOutfit01 = false
  for (let i = 0; i < classIds.length; i++) {
    const pA = bridgeMons[i]!.pMonster
    const pB = kernelMons[i]!
    const cid = classIds[i]!
    expect(worldA.m.get(pA, D2UnitStrc.dwUnitId) >>> 0, `cid=${cid} unitId`).toBe(
      worldB.m.get(pB, D2UnitStrc.dwUnitId) >>> 0,
    )
    expect(worldA.m.u32((pA + 0x20) >>> 0) >>> 0, `cid=${cid} seedLo`).toBe(
      worldB.m.u32((pB + 0x20) >>> 0) >>> 0,
    )
    expect(worldA.m.u32((pA + 0x24) >>> 0) >>> 0, `cid=${cid} seedHi`).toBe(
      worldB.m.u32((pB + 0x24) >>> 0) >>> 0,
    )
    for (const statId of PARITY_STAT_IDS_113C) {
      expect(
        STATLIST_GetUnitStat113c(worldA.m, pA, statId, 0) | 0,
        `diff=${expectedDiff} cid=${cid} stat=${statId}`,
      ).toBe(STATLIST_GetUnitStat113c(worldB.m, pB, statId, 0) | 0)
    }
    const pMonDataA = worldA.m.get(pA, D2UnitStrc.pUnitData) >>> 0
    const pMonDataB = worldB.m.get(pB, D2UnitStrc.pUnitData) >>> 0
    for (let comp = 0; comp < 16; comp++) {
      const valA = worldA.m.u8((pMonDataA + 0x04 + comp) >>> 0)
      const valB = worldB.m.u8((pMonDataB + 0x04 + comp) >>> 0)
      expect(valA, `diff=${expectedDiff} cid=${cid} outfit[${comp}]`).toBe(valB)
      if ((comp === 0 || comp === 1) && valA !== 0) {
        sawNonZeroOutfit01 = true
      }
    }
  }
  expect(
    sawNonZeroOutfit01,
    `diff=${expectedDiff} must cover at least one non-zero outfit[0..1] component (+0x04/+0x05)`,
  ).toBe(true)
}

describe('[K5 / #2031] Phase 2B-1 Monster Creation, Stats & 0xAC Kernel Parity', () => {
  it('matches pure-kernel MONSTER_Create113c + 0xAC byte-for-byte on Normal (p52-item-defense F2) across 8 classes incl. MonEquip (267, 234)', () => {
    runTwoWorldSpawnParity113c(
      snapshotPath113c('p52-item-defense', 2),
      [19, 5, 0, 148, 151, 180, 267, 234],
      0,
    )
  }, 120_000)

  it('matches pure-kernel MONSTER_Create113c + 0xAC byte-for-byte on Nightmare (k6-nightmare-bloodmoor-combat F2)', () => {
    runTwoWorldSpawnParity113c(
      join(REPO_ROOT_113C, 'tests/fixtures/oracle/k6/k6-nightmare-bloodmoor-combat.snap-f002.ndjson.gz'),
      [19, 5, 267],
      1,
    )
  }, 120_000)

  it('matches pure-kernel MONSTER_Create113c + 0xAC byte-for-byte on Hell (k6s2-act4-hell-chaos-shrines F2)', () => {
    runTwoWorldSpawnParity113c(
      k6S2SnapshotPath113c('k6s2-act4-hell-chaos-shrines', 2),
      [19, 5, 267],
      2,
    )
  }, 120_000)

  it('/players 1 vs /players 8 scales kernel HP & XP identically (450%) and does NOT double-scale kill XP', () => {
    const mkBridge = (playersX: number) => {
      const bridge = new D2gsKernelBridge113c({
        areaId: 2,
        initSeed: 0x2468ace1,
        spawnX: 5560,
        spawnY: 5920,
        initialPlayersX: playersX,
        initialRightSkill: 47,
        initialSkillLevels: { 47: 10 },
        initialPlayerStats: { 8: 200 << 8, 9: 200 << 8, 12: 1 },
      })
      const cid = bootFreshInGameClient(bridge, 1)
      const handle = bridge.registerHeadlessClient(cid)
      return { bridge, cid, pPlayer: handle.getPlayerPtr() }
    }

    const w1 = mkBridge(1)
    const w8 = mkBridge(8)

    const m1 = w1.bridge.createKernelMonsterInRoom({ classId: 5, x: 5562, y: 5920 }) // Zombie (mlvl 1, exp 33)
    const m8 = w8.bridge.createKernelMonsterInRoom({ classId: 5, x: 5562, y: 5920 })

    const hp1 = STATLIST_GetUnitStat113c(w1.bridge.m, m1.pMonster, 7, 0) >> 8
    const hp8 = STATLIST_GetUnitStat113c(w8.bridge.m, m8.pMonster, 7, 0) >> 8
    const xp1 = STATLIST_GetUnitStat113c(w1.bridge.m, m1.pMonster, 13, 0) | 0
    const xp8 = STATLIST_GetUnitStat113c(w8.bridge.m, m8.pMonster, 13, 0) | 0

    // Same initSeed -> same rolled base HP -> /players 8 = +350% bonus (floor(hp * 450 / 100))
    expect(hp1).toBeGreaterThanOrEqual(6)
    expect(hp8).toBe(hp1 + Math.trunc((350 * hp1) / 100))
    expect(xp1).toBe(33)
    expect(xp8).toBe(33 + Math.trunc((350 * 33) / 100)) // 148, NOT 148 * 4.5 = 666!

    // Kill both Zombies via real 1.13c kernel cast + Fire Ball missile frames and verify awarded
    // player XP is single-scaled (148, not double-scaled 666).
    const before1 = STATLIST_GetUnitStat113c(w1.bridge.m, w1.pPlayer, 13, 0) >>> 0
    const before8 = STATLIST_GetUnitStat113c(w8.bridge.m, w8.pPlayer, 13, 0) >>> 0
    const killMonsterWithFireBall = (
      w: { readonly bridge: D2gsKernelBridge113c; readonly cid: number },
      mon: { readonly pMonster: number; readonly unitId: number },
    ): void => {
      for (let cast = 0; cast < 3; cast++) {
        if (STATLIST_GetUnitStat113c(w.bridge.m, mon.pMonster, 6, 0) <= 0) break
        w.bridge.feedC2SPacket(w.cid, makeC2sSkillOnUnit(0x0d, 1, mon.unitId))
        for (let f = 0; f < 20; f++) {
          w.bridge.stepFrame()
          if (STATLIST_GetUnitStat113c(w.bridge.m, mon.pMonster, 6, 0) <= 0) break
        }
      }
    }
    killMonsterWithFireBall(w1, m1)
    killMonsterWithFireBall(w8, m8)

    const gain1 = (STATLIST_GetUnitStat113c(w1.bridge.m, w1.pPlayer, 13, 0) >>> 0) - before1
    const gain8 = (STATLIST_GetUnitStat113c(w8.bridge.m, w8.pPlayer, 13, 0) >>> 0) - before8
    expect(gain1).toBe(33)
    expect(gain8).toBe(148)
  })

  it('all 10 critters match MonStats2.bin bit 13 across 734/734 monsters in both kernel memory and isMonsterCritterPure113c', () => {
    const m = new SparseMemory113c()
    ensureD2CommonPathGlobals113c(m)
    const expectedCritters = [149, 151, 227, 268, 269, 283, 318, 319, 339, 556]
    const foundKernel: number[] = []
    const foundPure: number[] = []
    for (let cid = 0; cid < 734; cid++) {
      const k = DATATBLS_CheckMonStats2FlagInline113c(m, cid, 13) !== 0
      const p = isMonsterCritterPure113c(cid)
      expect(p, `critter parity mismatch at cid=${cid}`).toBe(k)
      if (k) foundKernel.push(cid)
      if (p) foundPure.push(cid)
    }
    expect(foundKernel).toEqual(expectedCritters)
    expect(foundPure).toEqual(expectedCritters)
  })

  it('0xAC D2GAME_PACKET_SendMonsterAssign113c omits trailing 0 bit after 0x1FF SendOther terminator and leaves bump heap untouched', () => {
    const bridge = new D2gsKernelBridge113c({ areaId: 2, spawnX: 5560, spawnY: 5920 })
    bootFreshInGameClient(bridge, 1)
    const mon = bridge.createKernelMonsterInRoom({ classId: 19, x: 5562, y: 5920 })
    const { pClient } = findInGameClientAndRoom113c(bridge.m, bridge.pGame)

    const emitAc = (): Uint8Array => {
      let out: Uint8Array | null = null
      D2GAME_PACKET_SendMonsterAssign113c(
        bridge.m,
        mon.pMonster,
        pClient,
        D2COMMON_SGPT_DATATABLES_VA_113C,
        {
          sendPacketToClient: (_mem, _cl, pkt) => {
            out = pkt.slice()
          },
        },
      )
      expect(out).not.toBeNull()
      return out!
    }
    // LSB-first reader over the 0xAC bitstream (`pkt[13..]`, Fog.#10128 BITMANIP_Write order)
    const readBits = (pkt: Uint8Array, bitPos: number, width: number): number => {
      let v = 0
      for (let i = 0; i < width; i++) {
        const p = bitPos + i
        const byte = pkt[13 + (p >>> 3)]
        if (byte === undefined) return -1
        v |= ((byte >>> (p & 7)) & 1) << i
      }
      return v >>> 0
    }

    // Path A (`0x6FCACF36`): no state-0 / flag-0x40 statlist on a fresh monster -> exactly 1 zero bit
    expect(STATLIST_GetStatListFromUnitStateAndFlag113c(bridge.m, mon.pMonster, 0, 0x40)).toBe(0)
    const noList = emitAc()
    expect(noList[0]).toBe(0xac)
    expect(noList[12]).toBe(noList.byteLength)
    const maxP = (noList.byteLength - 13) * 8 - 1
    // Candidate prefix lengths P: stream A is `prefix(P) + 0` padded to whole bytes
    let candidates: number[] = []
    for (let p = Math.max(0, maxP - 7); p <= maxP; p++) {
      if (13 + ((p + 1 + 7) >>> 3) === noList.byteLength && readBits(noList, p, 1) === 0) candidates.push(p)
    }
    expect(candidates.length).toBeGreaterThan(0)

    // Every genuine SendOther stat (no param bits) of the loaded 1.13c ItemStatCost table
    // (`pTables[+0xBCC] + id * 0x144`: `+0x04 & 1` SendOther, `+0x08` bSendBits, `+0x09` bSendParamBits).
    const pTables = bridge.m.u32(D2COMMON_SGPT_DATATABLES_VA_113C) >>> 0
    const nIsc = bridge.m.u32((pTables + 0xbd4) >>> 0) | 0
    const pIsc = bridge.m.u32((pTables + 0xbcc) >>> 0) >>> 0
    expect(nIsc).toBe(359)
    const sendOther: Array<{ readonly statId: number; readonly sendBits: number }> = []
    for (let id = 0; id < nIsc; id++) {
      const pRec = (pIsc + id * 0x144) >>> 0
      const bits = bridge.m.u8((pRec + 8) >>> 0)
      if ((bridge.m.u8((pRec + 4) >>> 0) & 1) !== 0 && bits > 0 && bridge.m.u8((pRec + 9) >>> 0) === 0) {
        sendOther.push({ statId: id, sendBits: bits })
      }
    }
    expect(sendOther.length).toBeGreaterThan(0)

    // Path B (`0x6FCACF14`): for each stat, attach a fresh flag-0x40 state-0 statlist carrying only that
    // stat (newest list wins in STATLIST_GetStatListFromUnitStateAndFlag). Stream B must be
    // `prefix(P) + 1 + statId(9) + val(sendBits) + 0x1FF(9)` with NO trailing `0` bit; the true P is shared
    // by all streams, so intersecting candidates across distinct block lengths pins the byte boundary.
    const blockMods = new Set<number>()
    for (const { statId, sendBits } of sendOther) {
      const pList = STATLIST_AllocList113c(bridge.m, 0x40, 1, mon.unitId >>> 0) >>> 0
      STATLIST_MergeStatLists113c(bridge.m, mon.pMonster, pList, 1)
      STATLIST_SetStat113c(bridge.m, pList, statId, 1, 0)
      expect(STATLIST_GetStatListFromUnitStateAndFlag113c(bridge.m, mon.pMonster, 0, 0x40)).toBe(pList)

      const heapBefore = bridge.m.alloc(4) >>> 0
      const withStat = emitAc()
      const heapAfter = bridge.m.alloc(4) >>> 0
      // Exactly 1 bump allocation step between heapBefore and heapAfter -> zero allocations inside SendMonsterAssign
      expect(heapAfter - heapBefore).toBeLessThanOrEqual(8)
      expect(withStat[0]).toBe(0xac)
      expect(withStat[12]).toBe(withStat.byteLength)

      const blockBits = 1 + 9 + sendBits + 9
      blockMods.add(blockBits & 7)
      candidates = candidates.filter((p) => {
        if (13 + ((p + blockBits + 7) >>> 3) !== withStat.byteLength) return false
        for (let b = 0; b < p; b++) if (readBits(noList, b, 1) !== readBits(withStat, b, 1)) return false
        if (readBits(withStat, p, 1) !== 1) return false
        if (readBits(withStat, p + 1, 9) !== statId) return false
        if (readBits(withStat, p + 10, sendBits) !== 1) return false
        if (readBits(withStat, p + 10 + sendBits, 9) !== 0x1ff) return false
        const totalBits = (withStat.byteLength - 13) * 8
        for (let b = p + blockBits; b < totalBits; b++) if (readBits(withStat, b, 1) !== 0) return false
        return true
      })
      expect(candidates.length, `statId=${statId} sendBits=${sendBits} block must decode exactly`).toBeGreaterThan(0)
    }
    expect(blockMods.size, 'SendOther stats must cover more than one bit alignment').toBeGreaterThan(1)
  })

  it('MONSTER_GetDifficultyAndPlayerBonus113c reads DifficultyLevels (+0x10 = [0, 3, 7]) at 0x6fdf0b54/0x6fdf0b58 and falls back to Hell=7', () => {
    const m = new SparseMemory113c()
    ensureD2CommonPathGlobals113c(m)
    initD2GameGlobalsInMem113c(m, 0x6fdefed8)

    const pGame = m.alloc(D2GameStrc_SIZE) >>> 0
    m.setU8((pGame + 0x6a) >>> 0, 3)
    m.setU32((pGame + 0x70) >>> 0, 1)
    const sp = m.alloc(0x40) >>> 0

    // With DifficultyLevels loaded at 0x6fdf0b54 / 0x6fdf0b58
    for (const [diff, expectedBonus] of [
      [0, 0],
      [1, 3],
      [2, 7],
    ] as const) {
      m.setU8((pGame + 0x6d) >>> 0, diff)
      MONSTER_GetDifficultyAndPlayerBonus113c(m, pGame, sp, sp + 4, sp + 8, sp + 12, 0, sp + 16)
      expect(m.u32((sp + 16) >>> 0) | 0, `loaded DifficultyLevels diff=${diff}`).toBe(expectedBonus)
    }

    // With DifficultyLevels count=0 -> authentic Hell fallback = 7 (not 5)
    m.setU32(0x6fdf0b58, 0)
    m.setU8((pGame + 0x6d) >>> 0, 2)
    MONSTER_GetDifficultyAndPlayerBonus113c(m, pGame, sp, sp + 4, sp + 8, sp + 12, 0, sp + 16)
    expect(m.u32((sp + 16) >>> 0) | 0).toBe(7)
  })

  it('SUNIT_AllocUnitData113c rejects disabled monster (MonStats+0x0F bit 1 == 0) and createKernelMonsterInRoom throws explicitly', () => {
    const bridge = new D2gsKernelBridge113c({ areaId: 2, spawnX: 5560, spawnY: 5920 })
    const pMonStats = DATATBLS_GetMonStatsTxtRecordInline113c(bridge.m, 19) >>> 0
    const origFlag3 = bridge.m.u8((pMonStats + 0x0f) >>> 0)
    expect((origFlag3 & 0x02) !== 0).toBe(true)

    // Clear `enabled` bit (`+0x0F bit 1`)
    bridge.m.setU8((pMonStats + 0x0f) >>> 0, origFlag3 & ~0x02)
    expect(
      SUNIT_AllocUnitData113c(bridge.m, 1, 19, 5562, 5920, bridge.pGame, 0, 0, 1, 0),
    ).toBe(0)
    expect(() => bridge.createKernelMonsterInRoom({ classId: 19, x: 5562, y: 5920 })).toThrow(
      /MONSTER_Create113c failed for classId=19/,
    )

    // Restore bit 1 -> spawn succeeds again
    bridge.m.setU8((pMonStats + 0x0f) >>> 0, origFlag3)
    const ok = bridge.createKernelMonsterInRoom({ classId: 19, x: 5562, y: 5920 })
    expect(ok.pMonster).not.toBe(0)
  })

  it('remediates M1 Fog Linker 0x6FDEFF6C debt: +0x40 growth, duplicate-code increment, 659-item hydration, and live MonEquip (267, 234)', () => {
    // 1. Unit test FOG_AllocLinker113c + FOG_AddCodeToLinker113c (+0x40 growth + 0x6FF62A1A collision increment)
    const m = new SparseMemory113c()
    const pLinker = FOG_AllocLinker113c(m)
    expect(pLinker).not.toBe(0)
    // Fog.#10211 (0x6FF62750..0x6FF6275D) zeroes all 4 dwords:
    // +0x00 nCount, +0x04 nCapacity, +0x08 pEntries, +0x0C pTree
    expect(m.u32(pLinker)).toBe(0)
    expect(m.u32((pLinker + 0x04) >>> 0)).toBe(0)
    expect(m.u32((pLinker + 0x08) >>> 0)).toBe(0)
    expect(m.u32((pLinker + 0x0c) >>> 0)).toBe(0)

    // Insert 70 descending codes (triggers +0x40 growth -> 0x80 capacity and unsigned ascending sort without .sort())
    for (let i = 0; i < 70; i++) {
      const code = (0x80000100 - i * 2) >>> 0
      expect(FOG_AddCodeToLinker113c(m, pLinker, code)).toBe(i)
    }
    // Fog.#10215: nCount (+0x00) = 70; nCapacity (+0x04) grew 0 -> 0x40 -> 0x80 (0x6FF629B8 add esi,0x40);
    // pTree (+0x0C) stays NULL (0x6FF6296C..0x6FF62971 requires it)
    expect(m.u32(pLinker)).toBe(70)
    expect(m.u32((pLinker + 0x04) >>> 0)).toBe(0x80)
    expect(m.u32((pLinker + 0x0c) >>> 0)).toBe(0)
    const pSort = m.u32((pLinker + 0x08) >>> 0) >>> 0
    for (let i = 1; i < 70; i++) {
      const prev = m.u32((pSort + (i - 1) * 8) >>> 0) >>> 0
      const curr = m.u32((pSort + i * 8) >>> 0) >>> 0
      expect(prev).toBeLessThan(curr)
    }

    // Duplicate code collision at 0x6FF62A1A: inserting duplicate `0x80000100` increments to `0x80000101`
    const dupIdx = FOG_AddCodeToLinker113c(m, pLinker, 0x80000100)
    expect(dupIdx).toBe(70)
    const pSortAfter = m.u32((pLinker + 0x08) >>> 0) >>> 0
    const lastCode = m.u32((pSortAfter + 70 * 8) >>> 0) >>> 0
    expect(lastCode).toBe(0x80000101)
    expect(m.u32((pSortAfter + 70 * 8 + 4) >>> 0)).toBe(70)

    // 2. Full ItemsTxt hydration -> 659 entries at 0x6FDEFF6C + live fresh-world MonEquip spawn for 267 & 234
    const bridge = new D2gsKernelBridge113c({ areaId: 2, spawnX: 5560, spawnY: 5920 })
    const hydratedLinker = bridge.m.u32(D2COMMON_ITEMS_LINKER_PTR_VA_113C) >>> 0
    expect(hydratedLinker).not.toBe(0)
    expect(bridge.m.u32(hydratedLinker)).toBe(659)
    expect(bridge.m.u32((hydratedLinker + 0x04) >>> 0)).toBe(0x2c0) // 11 x 0x40 growth steps
    expect(bridge.m.u32((hydratedLinker + 0x0c) >>> 0)).toBe(0)
    // Calling DATATBLS_HydrateItemsLinkerFromItemsTxt113c again is idempotent
    expect(DATATBLS_HydrateItemsLinkerFromItemsTxt113c(bridge.m)).toBe(hydratedLinker)

    const bloodRaven = bridge.createKernelMonsterInRoom({ classId: 267, x: 5562, y: 5920 })
    const pBrInv = bridge.m.get(bloodRaven.pMonster, D2UnitStrc.pInventory) >>> 0
    expect(pBrInv, 'Blood Raven (267) must have allocated inventory').not.toBe(0)
    expect(bridge.m.u32((pBrInv + 0x0c) >>> 0) >>> 0, 'Blood Raven must have MonEquip weapon equipped').not.toBe(0)

    const scimitar = bridge.createKernelMonsterInRoom({ classId: 234, x: 5565, y: 5920 })
    const pScInv = bridge.m.get(scimitar.pMonster, D2UnitStrc.pInventory) >>> 0
    expect(pScInv, 'Flying Scimitar (234) must have allocated inventory').not.toBe(0)
    expect(bridge.m.u32((pScInv + 0x0c) >>> 0) >>> 0, 'Flying Scimitar must have MonEquip weapon equipped').not.toBe(0)
  })

  it('throws explicitly when sgptDataTables->pMonLvlTxt is missing and resolves compiled TreasureClassEx.bin records strictly', () => {
    const bridge = new D2gsKernelBridge113c({ areaId: 2, spawnX: 5560, spawnY: 5920 })
    const pTc430 = DATATBLS_GetTreasureClassExRecordFromIdAndLevel113c(bridge.m, 430, 0) >>> 0
    expect(pTc430).not.toBe(0)
    expect(bridge.m.u32((pTc430 + 0x04) >>> 0)).toBeGreaterThan(0)
    expect(bridge.m.u32((pTc430 + 0x0c) >>> 0)).toBeGreaterThan(0)
    expect(DATATBLS_GetTreasureClassExRecordFromIdAndLevel113c(bridge.m, 0, 0)).toBe(0)
    expect(DATATBLS_GetTreasureClassExRecordFromIdAndLevel113c(bridge.m, 0xffff, 0)).toBe(0)

    const sgpt = bridge.m.u32(D2COMMON_SGPT_DATATABLES_VA_113C) >>> 0
    bridge.m.setU32((sgpt + 0xb70) >>> 0, 0)
    expect(() => bridge.createKernelMonsterInRoom({ classId: 19, x: 5562, y: 5920 })).toThrow(
      /Missing 1\.13c MonLvl\.txt table/,
    )
  })

  it('static regression guards: zero monsterMetaByUnitId, zero divergent Fog linker fabricators, and zero .sort() in new kernel modules', () => {
    const bridgeSrc = readFileSync(
      resolve(REPO_ROOT, 'src/server/net/d2gs-kernel-bridge-113c.ts'),
      'utf8',
    )
    expect(/\bmonsterMetaByUnitId\b/.test(bridgeSrc)).toBe(false)
    expect(/\bMonsterCombatMeta113c\b/.test(bridgeSrc)).toBe(false)
    expect(/\btcName\?:/.test(bridgeSrc)).toBe(false)

    const fogLinkerSrc = readFileSync(
      resolve(REPO_ROOT, 'src/d2kern-113c/common/fog-linker-113c.ts'),
      'utf8',
    )
    const datatblsSrc = readFileSync(
      resolve(REPO_ROOT, 'src/d2kern-113c/tables/monster-datatbls-113c.ts'),
      'utf8',
    )
    expect(/\.sort\s*\(|\.toSorted\s*\(/.test(fogLinkerSrc)).toBe(false)
    expect(/\.sort\s*\(|\.toSorted\s*\(/.test(datatblsSrc)).toBe(false)

    for (const relPath of [
      'src/d2kern-113c/game/k2-d2tv-evaluators-113c.ts',
      'src/d2kern-113c/game/k3-summon-curse-replay-113c.ts',
      'src/d2kern-113c/game/k4-quest-replay-113c.ts',
      'src/d2kern-113c/game/k2-w5b6-113c.ts',
    ]) {
      const src = readFileSync(resolve(REPO_ROOT, relPath), 'utf8')
      expect(
        /m\.setU32\(\s*0x6fdeff6c\b|m\.setU32\(\s*SGPT_ITEMS_LINKER_PTR_VA\b/.test(src),
        `${relPath} must not manually write 0x6FDEFF6C; use DATATBLS_HydrateItemsLinkerFromItemsTxt113c`,
      ).toBe(false)
    }

    // Verify D2MonsterDataStrc reference is genuine and non-vacuous
    expect(D2MonsterDataStrc.pMonStatsTxt.off).toBe(0)
  })

  it('hasLoadedByte113c / hasLoadedU32_113c handle Heap113c out-of-bounds cleanly without swallowing unexpected errors', () => {
    const heap = new Heap113c(0x10000)
    // Out-of-bounds DLL VAs & heap boundaries return false instead of throwing
    expect(hasLoadedByte113c(heap, 0)).toBe(false)
    expect(hasLoadedByte113c(heap, 1)).toBe(true)
    expect(hasLoadedByte113c(heap, 0xffff)).toBe(true)
    expect(hasLoadedByte113c(heap, 0x10000)).toBe(false)
    expect(hasLoadedByte113c(heap, D2COMMON_SGPT_DATATABLES_VA_113C)).toBe(false)
    expect(hasLoadedU32_113c(heap, 4)).toBe(true)
    expect(hasLoadedU32_113c(heap, 0xfffc)).toBe(true)
    expect(hasLoadedU32_113c(heap, 0xfffd)).toBe(false)
    expect(hasLoadedU32_113c(heap, D2COMMON_SGPT_DATATABLES_VA_113C)).toBe(false)

    // Callers using hasLoadedU32_113c must degrade cleanly on Heap113c
    expect(DATATBLS_HydrateItemsLinkerFromItemsTxt113c(heap)).toBe(0)

    const pGame = heap.alloc(D2GameStrc_SIZE) >>> 0
    heap.setU8((pGame + 0x6a) >>> 0, 3)
    heap.setU32((pGame + 0x70) >>> 0, 1)
    expect(SUNIT_AllocUnitData113c(heap, 1, 19, 10, 10, pGame, 0, 0, 1, 0)).toBe(0)

    const pSpawnArgs = heap.alloc(0x30) >>> 0
    heap.setU32(pSpawnArgs, pGame)
    heap.setU32((pSpawnArgs + 0x0c) >>> 0, 19)
    expect(MONSTER_Create113c(heap, pSpawnArgs)).toBe(0)

    const pNoMultUnit = heap.alloc(0x20) >>> 0
    const pNoMultData = heap.alloc(0x10) >>> 0
    const pNoMultStats = heap.alloc(0x60) >>> 0
    heap.setU32(pNoMultUnit, 1) // UNIT_MONSTER
    heap.setU32((pNoMultUnit + 0x14) >>> 0, pNoMultData)
    heap.setU32(pNoMultData, pNoMultStats)
    heap.setU8((pNoMultStats + 0x4c) >>> 0, 1) // bNoMult = 1

    const sp = heap.alloc(0x40) >>> 0
    for (const [diff, expectedBonus] of [
      [0, 0],
      [1, 3],
      [2, 7],
    ] as const) {
      heap.setU8((pGame + 0x6d) >>> 0, diff)
      MONSTER_GetDifficultyAndPlayerBonus113c(
        heap,
        pGame,
        sp,
        sp + 4,
        sp + 8,
        sp + 12,
        pNoMultUnit,
        sp + 16,
      )
      expect(heap.u32((sp + 16) >>> 0) | 0, `Heap113c diff=${diff}`).toBe(expectedBonus)
    }

    // Unexpected TypeError and unrelated Error must propagate (never swallowed)
    const typeErrMem = {
      u8: () => {
        throw new TypeError('unexpected type failure')
      },
    } as unknown as Memory113c
    expect(() => hasLoadedByte113c(typeErrMem, 0x1000)).toThrow(TypeError)

    const genericErrMem = {
      u8: () => {
        throw new Error('unrelated disk I/O failure')
      },
    } as unknown as Memory113c
    expect(() => hasLoadedByte113c(genericErrMem, 0x1000)).toThrow(/unrelated disk I\/O failure/)
  })

  it('spawns Act 5 Ancients (540, 541, 542) and sweeps all 734 monster classes without unloaded 0x6fd... crashes', () => {
    const bridge = new D2gsKernelBridge113c({ areaId: 2, spawnX: 5560, spawnY: 5920 })
    const clientId = bootFreshInGameClient(bridge, 1)

    // 1. Act 5 Ancients (Talic 540, Madawc 541, Korlic 542) hydrate 0x6fd1c2f8 and emit 0xAC cleanly
    for (const cid of [540, 541, 542] as const) {
      const spawned = bridge.createKernelMonsterInRoom({ classId: cid, x: 5562 + (cid - 540) * 2, y: 5920 })
      expect(spawned.pMonster, `Ancient cid=${cid} pMonster`).not.toBe(0)
      expect(spawned.unitId, `Ancient cid=${cid} unitId`).not.toBe(0)
      const ac = bridge.drainUncompressedS2CPackets(clientId).filter((p) => p.opcode === 0xac)
      expect(ac.length, `Ancient cid=${cid} 0xAC count`).toBe(1)
    }
    // Verify 0x6fd1c2f8 (.rdata ancient equipment table) is now hydrated in kernel memory ('bsd ' = 0x20647362)
    expect(hasLoadedU32_113c(bridge.m, 0x6fd1c2f8)).toBe(true)
    expect(bridge.m.u32(0x6fd1c2f8) >>> 0).toBe(0x20647362)

    // 2. Full 734-class sweep: zero unloaded-byte crashes; all 700 enabled land classes spawn cleanly
    // Place each monster on a non-overlapping 6-subtile grid inside the 80x80 room (refreshing every 64 classes)
    // so earlier monster footprints never block MONSTER_CheckSpawnTileFree113c (e.g. cid 228 checks y+2).
    const mkSweepBridge = (): D2gsKernelBridge113c => {
      const b = new D2gsKernelBridge113c({
        areaId: 2,
        roomSubtileX: 5520,
        roomSubtileY: 5880,
        spawnX: 5524,
        spawnY: 5884,
      })
      bootFreshInGameClient(b, 1)
      return b
    }
    let sweepBridge = mkSweepBridge()
    let spawnedCount = 0
    const failedEnabled: number[] = []
    for (let cid = 0; cid < 734; cid++) {
      const slot = cid & 63
      if (cid > 0 && slot === 0) {
        sweepBridge = mkSweepBridge()
      }
      const gx = 5532 + (slot & 7) * 8
      const gy = 5892 + (slot >>> 3) * 8
      const pMonStats = DATATBLS_GetMonStatsTxtRecordInline113c(sweepBridge.m, cid) >>> 0
      const enabled = (sweepBridge.m.u8((pMonStats + 0x0f) >>> 0) & 0x02) !== 0
      try {
        const res = sweepBridge.createKernelMonsterInRoom({ classId: cid, x: gx, y: gy })
        expect(res.pMonster).not.toBe(0)
        spawnedCount++
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        // Must ONLY fail with clean MONSTER_Create113c failure (disabled or water-only), NEVER unloaded byte / RangeError
        expect(msg, `unexpected crash spawning cid=${cid}`).toMatch(/MONSTER_Create113c failed for classId=/)
        if (enabled) failedEnabled.push(cid)
      }
    }
    // Only water-only tentacle/swamp classes (247, 248, 249) fail collision on dry land
    expect(failedEnabled).toEqual([247, 248, 249])
    expect(spawnedCount).toBe(700)
  }, 60_000)
})
