/**
 * @file tests/server-host/room-controls-oracle-zero-delta.test.ts
 * Zero-Delta Stock 1.13c Oracle Parity Gate for Issue #2201 Room Controls:
 *
 * 1. Stock 1.13c execution with `RoomControlKernelAdapter113c` attached (no modifiers active)
 *    produces 100% bit-exact identical VA hits (`beginVaTrace113c`/`endVaTrace113c`), PRNG seeds,
 *    player/monster stats, dropped items, and S2C packets as a stock bridge with no adapter attached,
 *    with `getRoomControlKernelState113c(m, pGame) === undefined`.
 * 2. Enabling a full battery of Phase A/B/C room controls -> resetting (`ctrl_reset_all`) ->
 *    re-enabling -> closing via `endGame()` -> booting a sequential stock game on the SAME reused
 *    `SparseMemory113c` arena leaves zero residual state (`getRoomControlKernelState113c === undefined`)
 *    and executes with zero divergence against a clean sequential control run.
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'
import { beginVaTrace113c, endVaTrace113c } from '../../src/server/va-trace-113c.ts'
import { D2COMMON_SGPT_DATATABLES_VA_113C } from '../../src/server/common/inline-helpers.ts'
import { ITEMS_GetBaseCode113c, ITEMS_GetItemQuality113c } from '../../src/server/common/items.ts'
import {
  STATLIST_GetUnitBaseStat113c,
  STATLIST_GetUnitStat113c,
  STATLIST_SetUnitStat113c,
} from '../../src/server/common/statlist.ts'
import { UNITS_GetRoom113c, UNIT_ITEM } from '../../src/server/common/unit.ts'
import { SUNIT_HASH_OFFSET_BY_TYPE_113C } from '../../src/server/game/game-strc.ts'
import { ITEMS_GetUnitAndLeaderMagicFind113c } from '../../src/server/game/k2-gap-melee-dot-113c.ts'
import {
  ITEMS_ApplyGoldFindBonus_6FC2F260_113c,
  ITEMS_ChooseTreasureClassAndDrop_6FC32380_113c,
  ITEMS_CreateDroppedItemAtUnit_6FC31880_113c,
  ITEMS_GetDropItemLevel_6FC2E5D0_113c,
  MONSTER_DropDeathItems_6FC95900_113c,
} from '../../src/server/game/k2-real-itemdrop-113c.ts'
import {
  SUNITDMG_AddPlayerExperienceAndCheckLevelUp113c,
  SUNITDMG_ApplyDamage113c,
} from '../../src/server/game/k2-real-s2c-combat-113c.ts'
import { MONUMOD_SpawnSuperUniqueMonsterPack_6FC451F0_113c } from '../../src/server/game/k2-w12b1-113c.ts'
import { ITEMS_PickupGroundItemToCursor_6FCF7160_113c } from '../../src/server/game/k2-w7b4-113c.ts'
import {
  GAME_GetEffectivePlayerCount113c,
  MONSTER_RollPackRarityType113c,
  REGPOP_PopulateRoomMonsters113c,
} from '../../src/server/game/regpop-spawn-113c.ts'
import { PLAYER_Event3_RegenTick113c } from '../../src/server/game/replay-kernel-113c.ts'
import { getRoomControlKernelState113c } from '../../src/server/game/room-controls-hooks-113c.ts'
import {
  D2DamageStrc,
  D2DamageStrc_SIZE,
  D2UnitStrc,
} from '../../src/server/mem/layout.generated.ts'
import { SparseMemory113c } from '../../src/server/mem/sparse-memory.ts'
import { DATATBLS_GetItemIdFromItemCode113c } from '../../src/server/tables/item-tbls-113c.ts'
import {
  D2gsKernelBridge113c,
  RoomControlController,
  createRoomControlKernelAdapter113c,
  readD2sSave113c,
  type DrlgBundleData113c,
} from '../../src/server-host/index.ts'
import {
  getSharedBootstrapResolver,
  type AreaBootstrapResolver,
} from '../oracle/play/play-recording-suite-helper.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const SAVES_DIR = resolve(HERE, '../fixtures/oracle/saves/k9')

interface StockProbeSnapshot {
  readonly vaHits: readonly string[]
  readonly roomControlStateDefined: boolean
  readonly gameSeedLo: number
  readonly gameSeedHi: number
  readonly playerSeedLo: number
  readonly playerSeedHi: number
  readonly effectivePlayers: number
  readonly playerMf: number
  readonly playerXp: number
  readonly playerHpAfterHit: number
  readonly playerHpAfterRegen: number
  readonly monsterClassId: number
  readonly monsterMaxHp: number
  readonly monsterVel: number
  readonly monsterAtk: number
  readonly monsterResists: readonly number[]
  readonly monsterMlvl: number
  readonly dropIlvl: number
  readonly goldScaled: number
  readonly rarityRolls: readonly number[]
  readonly superUniqueClassId: number
  readonly groundItems: ReadonlyArray<{ readonly code: number; readonly quality: number }>
  readonly s2cPackets: ReadonlyArray<{ readonly opcode: number; readonly hex: string }>
}

function encodeFourCc(code: string): number {
  const c0 = code.length > 0 ? code.charCodeAt(0) & 0xff : 0x20
  const c1 = code.length > 1 ? code.charCodeAt(1) & 0xff : 0x20
  const c2 = code.length > 2 ? code.charCodeAt(2) & 0xff : 0x20
  const c3 = code.length > 3 ? code.charCodeAt(3) & 0xff : 0x20
  return (c0 | (c1 << 8) | (c2 << 16) | (c3 << 24)) >>> 0
}

function bytesToHex(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, '0')
  }
  return out
}

function findNonZeroNoDropTc(m: SparseMemory113c): number {
  const sgpt = m.u32(D2COMMON_SGPT_DATATABLES_VA_113C) >>> 0
  const tcBase = m.u32((sgpt + 0x9bc) >>> 0) >>> 0
  const tcCnt = m.u32((sgpt + 0x9c0) >>> 0) | 0
  for (let i = 0; i < tcCnt; i++) {
    // D2TCExShortStrc (0x2c bytes): +0x04 nItems, +0x0c nProb (Exp), +0x10 nPicks, +0x14 nNoDrop, +0x28 pNodes
    const pTc = (tcBase + Math.imul(i, 0x2c)) >>> 0
    const nItems = m.u32((pTc + 0x04) >>> 0) | 0
    const prob = m.u32((pTc + 0x0c) >>> 0) | 0
    const picks = m.u32((pTc + 0x10) >>> 0) | 0
    const noDrop = m.u32((pTc + 0x14) >>> 0) | 0
    const pNodes = m.u32((pTc + 0x28) >>> 0) >>> 0
    if (nItems > 0 && prob > 0 && picks > 0 && noDrop >= 40 && pNodes !== 0) return pTc
  }
  return (tcBase + Math.imul(10, 0x2c)) >>> 0
}

function collectGroundItemsSummary(
  m: SparseMemory113c,
  pGame: number,
): ReadonlyArray<{ readonly code: number; readonly quality: number }> {
  const out: Array<{ readonly code: number; readonly quality: number }> = []
  const base = (pGame + SUNIT_HASH_OFFSET_BY_TYPE_113C[4]!) >>> 0
  for (let b = 0; b < 128; b++) {
    let pItem = m.u32((base + (b << 2)) >>> 0) >>> 0
    let guard = 0
    while (pItem !== 0 && guard++ < 4096) {
      const pNext = m.get(pItem, D2UnitStrc.pGameHashNext) >>> 0
      if ((m.get(pItem, D2UnitStrc.dwUnitType) >>> 0) === UNIT_ITEM) {
        const mode = m.get(pItem, D2UnitStrc.dwAnimMode) | 0
        if (mode === 3 || mode === 5) {
          out.push({
            code: ITEMS_GetBaseCode113c(m, pItem) >>> 0,
            quality: ITEMS_GetItemQuality113c(m, pItem) | 0,
          })
        }
      }
      pItem = pNext
    }
  }
  return out
}

describe('Room Controls — Zero-Delta 1.13c Oracle Parity & Reused-Memory Isolation (Issue #2201)', () => {
  let resolver: AreaBootstrapResolver
  let drlgBundleData: DrlgBundleData113c
  let saveBytes: Uint8Array

  beforeAll(async () => {
    resolver = await getSharedBootstrapResolver()
    const resolved = resolver({ act: 1, areaId: 2, mapSeed: 0x31415926, difficulty: 0 })
    if (resolved?.drlgBundleData === undefined) {
      throw new Error('Expected drlgBundleData from shared bootstrap resolver')
    }
    drlgBundleData = resolved.drlgBundleData
    saveBytes = new Uint8Array(readFileSync(resolve(SAVES_DIR, 'k9-mp-sorc-host.d2s')))
  })

  function bootFieldBridge(memory: SparseMemory113c, seed = 0x31415926): {
    readonly bridge: D2gsKernelBridge113c
    readonly capturedS2c: Array<{ readonly opcode: number; readonly hex: string }>
  } {
    const parsed = readD2sSave113c(saveBytes)
    const bootstrap = resolver({ act: 1, areaId: 2, mapSeed: seed, difficulty: 0 })
    const bridge = new D2gsKernelBridge113c({
      memory,
      initSeed: seed,
      objectSeed: 0x27182818,
      difficulty: 0,
      act: 0,
      areaId: 2,
      ...(bootstrap?.spawnX !== undefined ? { spawnX: bootstrap.spawnX } : {}),
      ...(bootstrap?.spawnY !== undefined ? { spawnY: bootstrap.spawnY } : {}),
      drlgBundleData,
      resolveAreaBootstrap: resolver,
      initialItems: parsed.items,
    })
    const capturedS2c: Array<{ readonly opcode: number; readonly hex: string }> = []
    bridge.onUncompressedS2CPacket((pkt) => {
      capturedS2c.push({ opcode: pkt.opcode, hex: bytesToHex(pkt.bytes) })
    })
    bridge.connectD2gsAdapter({
      clientId: 1,
      defaultCharName: 'OracleHero',
      defaultCharClass: 1,
    })
    bridge.stepFrame()
    bridge.stepFrame()
    return { bridge, capturedS2c }
  }

  function runStockGameplayProbe(
    bridge: D2gsKernelBridge113c,
    capturedS2c: Array<{ readonly opcode: number; readonly hex: string }>,
  ): StockProbeSnapshot {
    const p0 = bridge.listLivePlayersForAdmin()[0]!
    const pRoom = UNITS_GetRoom113c(bridge.m, p0.pPlayer) >>> 0
    const pTc = findNonZeroNoDropTc(bridge.m)
    const pMonReg = bridge.m.u32((bridge.pGame + 0xf0 + 2 * 4) >>> 0) >>> 0
    const gldId = DATATBLS_GetItemIdFromItemCode113c(bridge.m, encodeFourCc('gld')) | 0
    const swdId = DATATBLS_GetItemIdFromItemCode113c(bridge.m, encodeFourCc('ssd')) | 0

    capturedS2c.length = 0
    beginVaTrace113c()
    let vaHitsSet: Set<string>
    let effectivePlayers = 0
    let playerMf = 0
    let playerXp = 0
    let playerHpAfterHit = 0
    let playerHpAfterRegen = 0
    let monsterClassId = -1
    let monsterMaxHp = 0
    let monsterVel = 0
    let monsterAtk = 0
    let monsterResists: number[] = []
    let monsterMlvl = 0
    let dropIlvl = 0
    let goldScaled = 0
    const rarityRolls: number[] = []
    let superUniqueClassId = -1

    try {
      // 1. Frame stepping + player regen
      for (let i = 0; i < 4; i++) {
        bridge.stepFrame()
      }
      effectivePlayers = GAME_GetEffectivePlayerCount113c(bridge.m, bridge.pGame) | 0
      playerMf = ITEMS_GetUnitAndLeaderMagicFind113c(bridge.m, p0.pPlayer) | 0

      // 2. Monster population & rarity rolls
      REGPOP_PopulateRoomMonsters113c(bridge.m, bridge.pGame, pRoom)
      for (let i = 0; i < 8; i++) {
        rarityRolls.push(MONSTER_RollPackRarityType113c(bridge.m, pMonReg, pRoom, bridge.pGame) | 0)
      }

      // 3. Direct monster spawn + stats snapshot
      const mon = bridge.createKernelMonsterInRoom({ classId: 19, x: p0.x + 3, y: p0.y + 2 })
      monsterClassId = bridge.m.get(mon.pMonster, D2UnitStrc.dwClassId) | 0
      monsterMaxHp = STATLIST_GetUnitBaseStat113c(bridge.m, mon.pMonster, 7, 0) | 0
      monsterVel = STATLIST_GetUnitBaseStat113c(bridge.m, mon.pMonster, 0x43, 0) | 0
      monsterAtk = STATLIST_GetUnitBaseStat113c(bridge.m, mon.pMonster, 0x44, 0) | 0
      monsterResists = [0x24, 0x25, 0x27, 0x29, 0x2b, 0x2d].map(
        (statId) => STATLIST_GetUnitBaseStat113c(bridge.m, mon.pMonster, statId, 0) | 0,
      )
      monsterMlvl = STATLIST_GetUnitStat113c(bridge.m, mon.pMonster, 12, 0) | 0
      dropIlvl = ITEMS_GetDropItemLevel_6FC2E5D0_113c(bridge.m, bridge.pGame, mon.pMonster) | 0

      // 4. Combat damage, XP gain, and regen tick
      const pDmg = bridge.m.alloc(D2DamageStrc_SIZE) >>> 0
      bridge.m.fill(pDmg, D2DamageStrc_SIZE, 0)
      bridge.m.set(pDmg, D2DamageStrc.dwHitFlags, 0x1001)
      bridge.m.set(pDmg, D2DamageStrc.wResultFlags, 0x01)
      bridge.m.set(pDmg, D2DamageStrc.dwPhysDamage, 512)
      SUNITDMG_ApplyDamage113c(bridge.m, bridge.pGame, mon.pMonster, p0.pPlayer, pDmg, 0)
      playerHpAfterHit = STATLIST_GetUnitStat113c(bridge.m, p0.pPlayer, 6, 0) | 0
      PLAYER_Event3_RegenTick113c(bridge.m, bridge.pGame, p0.pPlayer)
      playerHpAfterRegen = STATLIST_GetUnitStat113c(bridge.m, p0.pPlayer, 6, 0) | 0
      SUNITDMG_AddPlayerExperienceAndCheckLevelUp113c(bridge.m, bridge.pGame, p0.pPlayer, 250, true)
      playerXp = STATLIST_GetUnitStat113c(bridge.m, p0.pPlayer, 13, 0) >>> 0

      // 5. Gold find, TC drops, monster death drops, and ground pickup
      const pGold = ITEMS_CreateDroppedItemAtUnit_6FC31880_113c(bridge.m, p0.pPlayer, bridge.pGame, gldId, 2, 0, 0) >>> 0
      STATLIST_SetUnitStat113c(bridge.m, pGold, 14, 150, 0)
      ITEMS_ApplyGoldFindBonus_6FC2F260_113c(bridge.m, pGold, p0.pPlayer)
      goldScaled = STATLIST_GetUnitStat113c(bridge.m, pGold, 14, 0) | 0

      for (let t = 0; t < 4; t++) {
        ITEMS_ChooseTreasureClassAndDrop_6FC32380_113c(
          bridge.m,
          bridge.pGame,
          mon.pMonster,
          p0.pPlayer,
          pTc,
          0,
          0,
          0,
          0,
          0,
          6,
        )
      }
      MONSTER_DropDeathItems_6FC95900_113c(bridge.m, bridge.pGame, mon.pMonster, p0.pPlayer)

      const pSword = ITEMS_CreateDroppedItemAtUnit_6FC31880_113c(bridge.m, p0.pPlayer, bridge.pGame, swdId, 2, 0, 0) >>> 0
      const swordUid = bridge.m.get(pSword, D2UnitStrc.dwUnitId) >>> 0
      const pReject = bridge.m.alloc(4) >>> 0
      ITEMS_PickupGroundItemToCursor_6FCF7160_113c(bridge.m, p0.pPlayer, bridge.pGame, swordUid, pReject)

      // 6. SuperUnique pack spawn (tests DClone hook + UMod post-init hook fast path)
      const pSu = MONUMOD_SpawnSuperUniqueMonsterPack_6FC451F0_113c(
        bridge.m,
        bridge.pGame,
        pRoom,
        p0.x + 5,
        p0.y + 3,
        0,
      ) >>> 0
      superUniqueClassId = pSu !== 0 ? (bridge.m.get(pSu, D2UnitStrc.dwClassId) | 0) : -1
    } finally {
      vaHitsSet = endVaTrace113c()
    }

    return {
      vaHits: Array.from(vaHitsSet),
      roomControlStateDefined: getRoomControlKernelState113c(bridge.m, bridge.pGame) !== undefined,
      gameSeedLo: bridge.m.u32((bridge.pGame + 0x1e00) >>> 0) >>> 0,
      gameSeedHi: bridge.m.u32((bridge.pGame + 0x1e04) >>> 0) >>> 0,
      playerSeedLo: bridge.m.u32((p0.pPlayer + 0x20) >>> 0) >>> 0,
      playerSeedHi: bridge.m.u32((p0.pPlayer + 0x24) >>> 0) >>> 0,
      effectivePlayers,
      playerMf,
      playerXp,
      playerHpAfterHit,
      playerHpAfterRegen,
      monsterClassId,
      monsterMaxHp,
      monsterVel,
      monsterAtk,
      monsterResists,
      monsterMlvl,
      dropIlvl,
      goldScaled,
      rarityRolls,
      superUniqueClassId,
      groundItems: collectGroundItemsSummary(bridge.m, bridge.pGame),
      s2cPackets: capturedS2c.slice(),
    }
  }

  it('produces zero divergence (identical VA hits, PRNG seeds, stats, drops, and S2C stream) when room controls are inactive', () => {
    const memRaw = new SparseMemory113c()
    const raw = bootFieldBridge(memRaw)
    const snapRaw = runStockGameplayProbe(raw.bridge, raw.capturedS2c)
    raw.bridge.endGame()

    const memWithAdapter = new SparseMemory113c()
    const withAdapter = bootFieldBridge(memWithAdapter)
    const rcAdapter = createRoomControlKernelAdapter113c(withAdapter.bridge)
    const rcController = new RoomControlController(rcAdapter)
    const snapIdle = runStockGameplayProbe(withAdapter.bridge, withAdapter.capturedS2c)
    rcController.dispose()
    withAdapter.bridge.endGame()

    expect(snapRaw.roomControlStateDefined).toBe(false)
    expect(snapIdle.roomControlStateDefined).toBe(false)
    expect(snapRaw.vaHits.length).toBeGreaterThan(20)
    expect(snapIdle.vaHits).toEqual(snapRaw.vaHits)
    expect(snapIdle).toEqual(snapRaw)
  })

  it('leaves zero residual state or divergence on a sequential stock game after enabling, resetting, re-enabling, and closing a modified game on a reused SparseMemory113c', () => {
    // 1. Control sequential run: Game 1 stock -> endGame -> Game 2 stock on reused memory.
    const memControl = new SparseMemory113c()
    const ctrlGame1 = bootFieldBridge(memControl, 0x11223344)
    ctrlGame1.bridge.stepFrame()
    ctrlGame1.bridge.endGame()

    const ctrlGame2 = bootFieldBridge(memControl, 0x55667788)
    const expectedSnap = runStockGameplayProbe(ctrlGame2.bridge, ctrlGame2.capturedS2c)
    ctrlGame2.bridge.endGame()

    // 2. Treatment sequential run: Game 1 enables many room controls -> resets -> re-enables -> endGame -> Game 2 stock on SAME reused memory!
    const memTreated = new SparseMemory113c()
    const modGame1 = bootFieldBridge(memTreated, 0x11223344)
    const rcAdapter1 = createRoomControlKernelAdapter113c(modGame1.bridge)
    const rcCtrl1 = new RoomControlController(rcAdapter1)

    rcCtrl1.execute({ action: 'set_sandbox', enabled: true }, 1_000)
    rcCtrl1.execute({ action: 'execute', controlId: 'ctrl_stop_spawn', enabled: true }, 1_010)
    rcCtrl1.execute({ action: 'execute', controlId: 'ctrl_disable_pvp', enabled: true }, 1_020)
    rcCtrl1.execute({ action: 'execute', controlId: 'ctrl_disable_loot', enabled: true }, 1_030)
    rcCtrl1.execute({ action: 'execute', controlId: 'ctrl_god_mode', enabled: true }, 1_040)
    rcCtrl1.execute({ action: 'execute', controlId: 'boost_players_n', value: 8 }, 1_050)
    rcCtrl1.execute({ action: 'execute', controlId: 'boost_drop_rate', value: '0-NoDrop' }, 1_060)
    rcCtrl1.execute({ action: 'execute', controlId: 'boost_mf', value: 500 }, 1_070)
    rcCtrl1.execute({ action: 'execute', controlId: 'boost_xp', value: 5 }, 1_080)
    rcCtrl1.execute({ action: 'execute', controlId: 'boost_gf', value: 10 }, 1_090)
    rcCtrl1.execute({ action: 'execute', controlId: 'boost_rune', value: '10x' }, 1_100)
    rcCtrl1.execute({ action: 'execute', controlId: 'boost_density', value: '3x' }, 1_110)
    rcCtrl1.execute({ action: 'execute', controlId: 'boost_champ_ratio', value: '5x' }, 1_120)
    rcCtrl1.execute({ action: 'execute', controlId: 'boost_mon_hp', value: 4 }, 1_130)
    rcCtrl1.execute({ action: 'execute', controlId: 'boost_mon_dmg', value: 3 }, 1_140)
    rcCtrl1.execute({ action: 'execute', controlId: 'boost_mon_spd', value: 1.5 }, 1_150)
    rcCtrl1.execute({ action: 'execute', controlId: 'boost_mon_res', value: 50 }, 1_160)
    rcCtrl1.execute({ action: 'execute', controlId: 'boost_alvl', value: 10, opts: { all85: true } }, 1_170)
    rcCtrl1.execute(
      { action: 'execute', controlId: 'fun_all_unique', enabled: true, opts: { allowDupes: true, ignoreTc: true }, confirmed: true },
      1_180,
    )
    rcCtrl1.execute({ action: 'execute', controlId: 'fun_potion_flood', enabled: true }, 1_190)
    rcCtrl1.execute({ action: 'execute', controlId: 'fun_loot_pinata', enabled: true, opts: { mult: '5x' } }, 1_200)
    rcCtrl1.execute({ action: 'execute', controlId: 'fun_all_cows', enabled: true }, 1_210)
    rcCtrl1.execute({ action: 'execute', controlId: 'fun_aura_chaos', enabled: true, opts: { aura: 'fanaticism' } }, 1_220)
    rcCtrl1.execute({ action: 'execute', controlId: 'fun_one_hp', enabled: true }, 1_230)
    rcCtrl1.execute({ action: 'execute', controlId: 'fun_turbo', enabled: true }, 1_240)
    rcCtrl1.execute({ action: 'execute', controlId: 'fun_inf_mana', enabled: true }, 1_250)
    rcCtrl1.execute({ action: 'execute', controlId: 'fun_player_aura', enabled: true, opts: { aura: 'redemption' } }, 1_260)
    rcCtrl1.execute({ action: 'execute', controlId: 'fun_spawn_dclone', confirmed: true }, 1_270)
    modGame1.bridge.stepFrame()

    expect(getRoomControlKernelState113c(memTreated, modGame1.bridge.pGame)).toBeDefined()

    // Reset all -> kernel state immediately pruned to undefined!
    rcCtrl1.execute({ action: 'reset_all', confirmed: true }, 1_300)
    expect(getRoomControlKernelState113c(memTreated, modGame1.bridge.pGame)).toBeUndefined()

    // Re-enable active controls WITHOUT resetting, then close via endGame() -> teardown hook clears everything!
    rcCtrl1.execute({ action: 'execute', controlId: 'fun_all_diablos', enabled: true, confirmed: true }, 1_310)
    rcCtrl1.execute({ action: 'execute', controlId: 'boost_xp', value: 4 }, 1_320)
    rcCtrl1.execute({ action: 'execute', controlId: 'fun_one_hp', enabled: true }, 1_330)
    expect(getRoomControlKernelState113c(memTreated, modGame1.bridge.pGame)).toBeDefined()
    modGame1.bridge.endGame()
    expect(getRoomControlKernelState113c(memTreated, modGame1.bridge.pGame)).toBeUndefined()

    // Boot sequential Game 2 on the SAME reused SparseMemory113c and run the stock probe!
    const stockGame2 = bootFieldBridge(memTreated, 0x55667788)
    const actualSnap = runStockGameplayProbe(stockGame2.bridge, stockGame2.capturedS2c)
    stockGame2.bridge.endGame()

    expect(actualSnap.roomControlStateDefined).toBe(false)
    expect(actualSnap.vaHits).toEqual(expectedSnap.vaHits)
    expect(actualSnap.gameSeedLo).toBe(expectedSnap.gameSeedLo)
    expect(actualSnap.gameSeedHi).toBe(expectedSnap.gameSeedHi)
    expect(actualSnap.playerSeedLo).toBe(expectedSnap.playerSeedLo)
    expect(actualSnap.playerSeedHi).toBe(expectedSnap.playerSeedHi)
    expect(actualSnap.effectivePlayers).toBe(expectedSnap.effectivePlayers)
    expect(actualSnap.playerMf).toBe(expectedSnap.playerMf)
    expect(actualSnap.playerXp).toBe(expectedSnap.playerXp)
    expect(actualSnap.playerHpAfterHit).toBe(expectedSnap.playerHpAfterHit)
    expect(actualSnap.playerHpAfterRegen).toBe(expectedSnap.playerHpAfterRegen)
    expect(actualSnap.monsterClassId).toBe(expectedSnap.monsterClassId)
    expect(actualSnap.monsterMaxHp).toBe(expectedSnap.monsterMaxHp)
    expect(actualSnap.monsterVel).toBe(expectedSnap.monsterVel)
    expect(actualSnap.monsterAtk).toBe(expectedSnap.monsterAtk)
    expect(actualSnap.monsterResists).toEqual(expectedSnap.monsterResists)
    expect(actualSnap.monsterMlvl).toBe(expectedSnap.monsterMlvl)
    expect(actualSnap.dropIlvl).toBe(expectedSnap.dropIlvl)
    expect(actualSnap.goldScaled).toBe(expectedSnap.goldScaled)
    expect(actualSnap.rarityRolls).toEqual(expectedSnap.rarityRolls)
    expect(actualSnap.superUniqueClassId).toBe(expectedSnap.superUniqueClassId)
    expect(actualSnap.groundItems).toEqual(expectedSnap.groundItems)
    expect(actualSnap.s2cPackets).toEqual(expectedSnap.s2cPackets)
  })
})
