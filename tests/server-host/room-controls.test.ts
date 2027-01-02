/**
 * @file tests/server-host/room-controls.test.ts
 * Comprehensive unit & real 1.13c kernel integration tests for all 55 Admin Room Controls (Issue #2201):
 * - Exhaustive 734-row `MonStats.txt` eligibility sweep (`isHostileKillableClass113c` / `isCowConvertibleClass113c` / `isPolymorphConvertibleClass113c` / `isDiabloConvertibleClass113c`)
 * - Full 55-control catalog, controller, sandbox latch, dynamic confirmation, mutual exclusion groups, presets, and plugin registry
 * - Real 1.13c `D2gsKernelBridge113c` verification across all Phase A room controls, Phase B boosts/multipliers,
 *   Phase C Fun (Loot & Drops, Monsters & Bosses, Player & World), Presets, and `endGame` isolation.
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'
import { MONSTATS_113C_ROWS } from '../../src/common/units/monstats-113c-data.ts'
import { DUNGEON_GetLevelIdFromRoom113c } from '../../src/server/common/dungeon.ts'
import { D2COMMON_SGPT_DATATABLES_VA_113C } from '../../src/server/common/inline-helpers.ts'
import {
  ITEMS_GetBaseCode113c,
  ITEMS_GetItemCell113c,
  ITEMS_GetItemQuality113c,
} from '../../src/server/common/items.ts'
import {
  DATATBLS_GetItemsTxtRecordMemPort113c,
  ITEMS_CheckItemTypeIdMemPort113c,
} from '../../src/server/common/k0-d2common-memports.ts'
import { UNITS_GetRightSkill113c } from '../../src/server/common/quest-record.ts'
import {
  STATES_ToggleState113c,
  STATLIST_GetMaxManaFromUnit113c,
  STATLIST_GetMaxStaminaFromUnit113c,
  STATLIST_GetUnitBaseStat113c,
  STATLIST_GetUnitStat113c,
  STATLIST_SetUnitStat113c,
} from '../../src/server/common/statlist.ts'
import {
  UNITS_GetRoom113c,
  UNITS_GetX113c,
  UNITS_GetY113c,
  UNIT_ITEM,
  UNIT_MONSTER,
} from '../../src/server/common/unit.ts'
import { SUNIT_HASH_OFFSET_BY_TYPE_113C } from '../../src/server/game/game-strc.ts'
import { ITEMS_GetUnitAndLeaderMagicFind113c } from '../../src/server/game/k2-gap-melee-dot-113c.ts'
import {
  ITEMS_ApplyGoldFindBonus_6FC2F260_113c,
  ITEMS_ChooseTreasureClassAndDrop_6FC32380_113c,
  ITEMS_CreateDroppedItemAtUnit_6FC31880_113c,
  ITEMS_GetDropItemLevel_6FC2E5D0_113c,
  MONSTER_DropDeathItems_6FC95900_113c,
  MONSTER_DropTreasureOnDeath_6FC95680_113c,
} from '../../src/server/game/k2-real-itemdrop-113c.ts'
import {
  SUNITDMG_AddPlayerExperienceAndCheckLevelUp113c,
  SUNITDMG_ApplyDamage113c,
} from '../../src/server/game/k2-real-s2c-combat-113c.ts'
import { PARTY_TestPlayerRelationFlags113c } from '../../src/server/game/k2-sunit-spawn-w1-113c.ts'
import {
  MONUMOD_SpawnSuperUniqueMonsterPack_6FC451F0_113c,
  PLAYER_ChangeLevelOrActTransition_6FCBE170_113c,
} from '../../src/server/game/k2-w12b1-113c.ts'
import { MONUMOD_InitBossAndMinionPackUMods_6FC448A0_113c } from '../../src/server/game/k2-w4b1-113c.ts'
import { C2S_HandlePacket5E_PartyRelationToggle_6FCEC8E0_113c } from '../../src/server/game/k2-w6b5-113c.ts'
import { ITEMS_PickupGroundItemToCursor_6FCF7160_113c } from '../../src/server/game/k2-w7b4-113c.ts'
import { ITEMS_PickupGroundItemToInventoryOrEquip_6FCF6E30_113c } from '../../src/server/game/k2-w9b2-113c.ts'
import {
  GAME_GetEffectivePlayerCount113c,
  MONSTER_AddSkillToUnit113c,
  MONSTER_RollPackRarityType113c,
  REGPOP_PopulateRoomMonsters113c,
} from '../../src/server/game/regpop-spawn-113c.ts'
import { SKILLS_AssignHandSkillAndSyncAura113c } from '../../src/server/game/k2-gap-melee-dot-113c.ts'
import { PLAYER_Event3_RegenTick113c } from '../../src/server/game/replay-kernel-113c.ts'
import { getRoomControlKernelState113c } from '../../src/server/game/room-controls-hooks-113c.ts'
import { EVENT_SetEventFull113c } from '../../src/server/game/timer-wheel.ts'
import {
  D2DamageStrc,
  D2DamageStrc_SIZE,
  D2EventStrc,
  D2GameStrc,
  D2UnitStrc,
} from '../../src/server/mem/layout.generated.ts'
import type { SparseMemory113c } from '../../src/server/mem/sparse-memory.ts'
import { DATATBLS_GetItemIdFromItemCode113c } from '../../src/server/tables/item-tbls-113c.ts'
import {
  ANNOUNCE_REPEAT_INTERVAL_FRAMES,
  D2gsKernelBridge113c,
  DIABLO_CLASS_ID_113C,
  DROP_BOSS_CLASS_ID_BY_KEY,
  EMOTE_ANNOUNCE_COLOR_CODE,
  EMOTE_ANNOUNCE_SOUND_CODE,
  FIREWORKS_SOUND_CODE,
  GOLD_RAIN_INTERVAL_TICKS,
  GOLD_RAIN_MAX_GROUND_ITEMS,
  GOLD_RAIN_MAX_PILES_PER_WAVE,
  GOLD_RAIN_MIN_PILES_PER_WAVE,
  HELL_BOVINE_CLASS_ID_113C,
  LocalKernelD2gsAdapter113c,
  NON_CONVERTIBLE_QUEST_BOSS_CLASS_IDS_113C,
  POLYMORPH_CLASS_ID_BY_MOB,
  ROOM_CONTROL_CATALOG,
  ROOM_CONTROL_IDS,
  RoomControlController,
  RoomControlError,
  RoomControlRegistry,
  TURBO_RESYNC_INTERVAL_TICKS,
  UBER_DIABLO_CLASS_ID_113C,
  createDefaultRoomControlRegistry,
  createPauseHandler,
  createRoomControlKernelAdapter113c,
  isCowConvertibleClass113c,
  isDiabloConvertibleClass113c,
  isHostileKillableClass113c,
  isPolymorphConvertibleClass113c,
  type RoomControlBridgePort,
  type RoomControlHandler,
  type RoomControlKernelModifiersPatch,
  type RoomControlKillMonstersOptions,
  type RoomControlLivePlayerInfo,
  type RoomControlOpenPortalResult,
  type RoomControlPlayerAura,
  type RoomControlSecretPortalKind,
  type RoomControlSpawnBossResult,
  type RoomControlSpawnClassOverride,
} from '../../src/server-host/index.ts'
import {
  getSharedBootstrapResolver,
  type AreaBootstrapResolver,
} from '../oracle/play/play-recording-suite-helper.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const SAVES_DIR = resolve(HERE, '../fixtures/oracle/saves/k9')

function loadFixtureSave(name: string): Uint8Array {
  return new Uint8Array(readFileSync(resolve(SAVES_DIR, name)))
}

function encodeFourCc(code: string): number {
  const c0 = code.length > 0 ? code.charCodeAt(0) & 0xff : 0x20
  const c1 = code.length > 1 ? code.charCodeAt(1) & 0xff : 0x20
  const c2 = code.length > 2 ? code.charCodeAt(2) & 0xff : 0x20
  const c3 = code.length > 3 ? code.charCodeAt(3) & 0xff : 0x20
  return (c0 | (c1 << 8) | (c2 << 16) | (c3 << 24)) >>> 0
}

function createFakeBridge(overrides?: Partial<RoomControlBridgePort>): {
  readonly bridge: RoomControlBridgePort
  readonly broadcasts: Array<{ readonly clientId: number | 'all'; readonly message: string; readonly color?: number | undefined }>
  readonly goldDrops: Array<{
    readonly pPlayer: number
    readonly dx: number
    readonly dy: number
    readonly amount: number
    readonly paused: boolean
  }>
  readonly killCalls: RoomControlKillMonstersOptions[]
  readonly replaceCalls: Array<{ readonly targetClassId: number; readonly paused: boolean }>
  readonly revertCalls: Array<{ readonly map: ReadonlyMap<number, number>; readonly paused: boolean }>
  readonly kernelPatches: RoomControlKernelModifiersPatch[]
  readonly fireworksWaves: Array<{ readonly waveIdx: number; readonly target: string | null }>
  readonly playSounds: Array<{ readonly soundCode: number; readonly target: string | null }>
  readonly bossSpawns: Array<{ readonly classId: number; readonly target: string | null }>
  readonly portalOpens: Array<{ readonly portal: RoomControlSecretPortalKind; readonly target: string | null }>
  readonly playerAuras: Array<{ readonly aura: RoomControlPlayerAura | null; readonly target: string | null }>
  readonly turboSyncs: Array<{ readonly enabled: boolean; readonly target: string | null }>
  readonly manaRefills: Array<string | null>
  readonly maxPlayersChanges: number[]
  setFrame(f: number): void
  setGroundItems(n: number): void
  setPlayers(players: readonly RoomControlLivePlayerInfo[]): void
  setExpansion(exp: boolean): void
  setBossSpawnResult(res: RoomControlSpawnBossResult): void
  setOpenPortalResult(res: RoomControlOpenPortalResult): void
  getSpawnOverride(): RoomControlSpawnClassOverride | null
  getFreezeCalls(): number
  getClearKernelCalls(): number
  getForceSaveCalls(): number
  getEmptyTimerResetCalls(): number
  getDcloneEventCalls(): number
} {
  let frame = 100
  let groundItems = 0
  let freezeCalls = 0
  let clearKernelCalls = 0
  let forceSaveCalls = 0
  let emptyTimerResetCalls = 0
  let dcloneEventCalls = 0
  let isExpansion = true
  let spawnOverride: RoomControlSpawnClassOverride | null = null
  let nextBossSpawnRes: RoomControlSpawnBossResult = {
    ok: true,
    classId: 243,
    unitId: 777,
    targetCharName: 'HeroOne',
    x: 5006,
    y: 5000,
    liveHostileCount: 5,
  }
  let nextOpenPortalRes: RoomControlOpenPortalResult | null = null
  let players: readonly RoomControlLivePlayerInfo[] = [
    {
      clientId: 1,
      charName: 'HeroOne',
      pPlayer: 0x1000,
      areaId: 2,
      actIdx: 0,
      x: 5000,
      y: 5000,
      level: 25,
      alive: true,
    },
  ]
  const broadcasts: Array<{ readonly clientId: number | 'all'; readonly message: string; readonly color?: number | undefined }> = []
  const goldDrops: Array<{
    readonly pPlayer: number
    readonly dx: number
    readonly dy: number
    readonly amount: number
    readonly paused: boolean
  }> = []
  const killCalls: RoomControlKillMonstersOptions[] = []
  const replaceCalls: Array<{ readonly targetClassId: number; readonly paused: boolean }> = []
  const revertCalls: Array<{ readonly map: ReadonlyMap<number, number>; readonly paused: boolean }> = []
  const kernelPatches: RoomControlKernelModifiersPatch[] = []
  const fireworksWaves: Array<{ readonly waveIdx: number; readonly target: string | null }> = []
  const playSounds: Array<{ readonly soundCode: number; readonly target: string | null }> = []
  const bossSpawns: Array<{ readonly classId: number; readonly target: string | null }> = []
  const portalOpens: Array<{ readonly portal: RoomControlSecretPortalKind; readonly target: string | null }> = []
  const playerAuras: Array<{ readonly aura: RoomControlPlayerAura | null; readonly target: string | null }> = []
  const turboSyncs: Array<{ readonly enabled: boolean; readonly target: string | null }> = []
  const manaRefills: Array<string | null> = []
  const maxPlayersChanges: number[] = []

  const bridge: RoomControlBridgePort = {
    difficulty: 0,
    get frame() {
      return frame
    },
    initSeed: 0x12345678,
    get isExpansion() {
      return isExpansion
    },
    initialMaxPlayers: 8,
    sendSystemChatMessage(clientId, message, opts) {
      broadcasts.push({ clientId, message, color: opts?.color })
      return clientId === 'all' ? players.length : 1
    },
    listLivePlayersForAdmin() {
      return players
    },
    killMonstersInScopeForAdmin(opts) {
      killCalls.push(opts)
      return {
        killedCount: 5,
        droppedItemCount: opts.triggerDrops ? 3 : 0,
        scope: opts.scope,
        triggerDrops: opts.triggerDrops,
      }
    },
    dropGoldPileNearPlayerForAdmin(pPlayer, offsetX, offsetY, goldAmount, paused) {
      goldDrops.push({ pPlayer, dx: offsetX, dy: offsetY, amount: goldAmount, paused })
      groundItems++
      return true
    },
    countGroundItemsInGame() {
      return groundItems
    },
    setMonsterSpawnClassOverride(fn) {
      spawnOverride = fn
    },
    replaceLiveMonstersWithClassForAdmin(targetClassId, _predicate, paused) {
      replaceCalls.push({ targetClassId, paused })
      return {
        convertedCount: 2,
        skippedCount: 1,
        originalsByNewUnitId: new Map([
          [901, 19],
          [902, 1],
        ]),
      }
    },
    revertReplacedMonstersForAdmin(originals, paused) {
      revertCalls.push({ map: new Map(originals), paused })
      return {
        revertedCount: originals.size,
        skippedDeadCount: 0,
      }
    },
    freezeLivePlayersForPause() {
      freezeCalls++
      return players.length
    },
    setKernelModifiers(patch) {
      kernelPatches.push({ ...patch })
    },
    clearAllKernelModifiers() {
      clearKernelCalls++
    },
    clearAllHostility() {
      return 1
    },
    recallPlayersToTown(_target) {
      return { recalledCount: players.length, alreadyInTownCount: 0, failedCount: 0 }
    },
    clearGroundItems(keepValuable) {
      const cleared = keepValuable ? 3 : 6
      const kept = keepValuable ? 3 : 1
      groundItems = Math.max(0, groundItems - cleared)
      return { clearedCount: cleared, keptCount: kept }
    },
    applyLiveMonsterHp() {
      return 4
    },
    applyLiveMonsterSpeed() {
      return 4
    },
    applyLiveMonsterResist() {
      return 4
    },
    applyLiveMonsterAura() {
      return 4
    },
    promoteLiveMonstersUnique(_maxBatch) {
      return 3
    },
    syncPlayerTurbo(enabled, target) {
      turboSyncs.push({ enabled, target })
      return players.length
    },
    refillPlayerManaStamina(target) {
      manaRefills.push(target)
      return players.length
    },
    syncPlayerAura(aura, target) {
      playerAuras.push({ aura, target })
      return players.length
    },
    spawnBossNearPlayer(bossClassId, target) {
      bossSpawns.push({ classId: bossClassId, target })
      return { ...nextBossSpawnRes, classId: bossClassId }
    },
    sendFireworksWaveToTarget(waveIdx, target) {
      fireworksWaves.push({ waveIdx, target })
      return players.length
    },
    sendPlaySoundToTarget(soundCode, target) {
      playSounds.push({ soundCode, target })
      return players.length
    },
    broadcastDcloneWalksEvent() {
      dcloneEventCalls++
      return players.length
    },
    openSecretPortal(portal, target) {
      portalOpens.push({ portal, target })
      if (nextOpenPortalRes !== null) return nextOpenPortalRes
      return {
        ok: true,
        portal,
        destLevel: portal === 'uber_tristram' ? 136 : 39,
        townLevel: portal === 'uber_tristram' ? 109 : 1,
        portalUnitId: 888,
        x: 5010,
        y: 5010,
      }
    },
    forceSaveAllPlayers() {
      forceSaveCalls++
      return players.length
    },
    setMaxPlayersForAdmin(maxPlayers) {
      maxPlayersChanges.push(maxPlayers)
    },
    resetEmptySinceTimer() {
      emptyTimerResetCalls++
    },
    ...overrides,
  }

  return {
    bridge,
    broadcasts,
    goldDrops,
    killCalls,
    replaceCalls,
    revertCalls,
    kernelPatches,
    fireworksWaves,
    playSounds,
    bossSpawns,
    portalOpens,
    playerAuras,
    turboSyncs,
    manaRefills,
    maxPlayersChanges,
    setFrame(f: number) {
      frame = f
    },
    setGroundItems(n: number) {
      groundItems = n
    },
    setPlayers(next: readonly RoomControlLivePlayerInfo[]) {
      players = next
    },
    setExpansion(exp: boolean) {
      isExpansion = exp
    },
    setBossSpawnResult(res: RoomControlSpawnBossResult) {
      nextBossSpawnRes = res
    },
    setOpenPortalResult(res: RoomControlOpenPortalResult) {
      nextOpenPortalRes = res
    },
    getSpawnOverride: () => spawnOverride,
    getFreezeCalls: () => freezeCalls,
    getClearKernelCalls: () => clearKernelCalls,
    getForceSaveCalls: () => forceSaveCalls,
    getEmptyTimerResetCalls: () => emptyTimerResetCalls,
    getDcloneEventCalls: () => dcloneEventCalls,
  }
}

function expectRoomControlError(fn: () => unknown, code: string, httpStatus: number): void {
  try {
    fn()
    expect.unreachable(`Expected RoomControlError(${code}, ${httpStatus})`)
  } catch (err) {
    expect(err).toBeInstanceOf(RoomControlError)
    expect((err as RoomControlError).code).toBe(code)
    expect((err as RoomControlError).httpStatus).toBe(httpStatus)
  }
}

describe('Room Controls — 1.13c 734-Row Monster Eligibility Filter', () => {
  it('verifies Hell Bovine (391) & polymorph/Diablo eligibility and sweeps all 734 MonStats rows cleanly', () => {
    expect(MONSTATS_113C_ROWS.length).toBe(734)
    const cow = MONSTATS_113C_ROWS[HELL_BOVINE_CLASS_ID_113C]!
    expect(cow.id).toBe('hellbovine')
    expect(cow.code).toBe('EC')
    expect(cow.baseW).toBe('hth')
    expect(isHostileKillableClass113c(HELL_BOVINE_CLASS_ID_113C)).toBe(true)
    expect(isCowConvertibleClass113c(HELL_BOVINE_CLASS_ID_113C)).toBe(false)
    expect(isDiabloConvertibleClass113c(DIABLO_CLASS_ID_113C)).toBe(false)
    expect(isPolymorphConvertibleClass113c(19, 19)).toBe(false)
    expect(isPolymorphConvertibleClass113c(19, 216)).toBe(true)

    // Regular hostile monsters are killable, cow-convertible, polymorph-convertible, and Diablo-convertible.
    for (const id of [0, 1, 10, 19, 28, 32]) {
      expect(isHostileKillableClass113c(id), `classId ${id} killable`).toBe(true)
      expect(isCowConvertibleClass113c(id), `classId ${id} cow-convertible`).toBe(true)
      expect(isDiabloConvertibleClass113c(id), `classId ${id} diablo-convertible`).toBe(true)
    }

    // Out-of-range & non-integer IDs are rejected.
    expect(isHostileKillableClass113c(-1)).toBe(false)
    expect(isHostileKillableClass113c(9999)).toBe(false)
    expect(isCowConvertibleClass113c(1.5)).toBe(false)

    // Exhaustive invariant sweep across all 734 rows.
    for (const row of MONSTATS_113C_ROWS) {
      const killable = isHostileKillableClass113c(row.hcIdx)
      const cowable = isCowConvertibleClass113c(row.hcIdx)
      const diabloable = isDiabloConvertibleClass113c(row.hcIdx)

      if (cowable) {
        expect(killable).toBe(true)
        expect(row.boss).toBe(false)
        expect(row.primeevil).toBe(false)
        expect(NON_CONVERTIBLE_QUEST_BOSS_CLASS_IDS_113C.has(row.hcIdx)).toBe(false)
      }
      if (diabloable) {
        expect(killable).toBe(true)
        expect(row.boss).toBe(false)
        expect(row.primeevil).toBe(false)
      }
      if (row.npc || row.interact || row.inTown || row.neverCount || row.align !== 0 || !row.killable || !row.enabled) {
        expect(killable, `protected row ${row.hcIdx} (${row.id})`).toBe(false)
        expect(cowable, `protected cow row ${row.hcIdx} (${row.id})`).toBe(false)
        expect(diabloable, `protected diablo row ${row.hcIdx} (${row.id})`).toBe(false)
      }
      if (row.boss || row.primeevil || NON_CONVERTIBLE_QUEST_BOSS_CLASS_IDS_113C.has(row.hcIdx)) {
        expect(cowable, `boss row ${row.hcIdx} (${row.id})`).toBe(false)
        expect(diabloable, `boss diablo row ${row.hcIdx} (${row.id})`).toBe(false)
      }
    }

    // Explicit spot checks for Akara (148), Andariel (156), Diablo (243), Baal (544), Smith (402),
    // Hephasto (409), Ancients (540..542), Bone Prison (340), Barricade Door (432).
    expect(isHostileKillableClass113c(148)).toBe(false)
    expect(isCowConvertibleClass113c(156)).toBe(false)
    expect(isCowConvertibleClass113c(243)).toBe(false)
    expect(isCowConvertibleClass113c(544)).toBe(false)
    for (const qBoss of [402, 409, 540, 541, 542]) {
      expect(isCowConvertibleClass113c(qBoss)).toBe(false)
    }
    expect(isHostileKillableClass113c(340)).toBe(false)
    expect(isHostileKillableClass113c(432)).toBe(false)
  })
})

describe('Room Controls — Modular Controller, All 55 Controls, Mutual Exclusion & Sandbox Latch', () => {
  it('declares all 55 controls as implemented: true and registers all 55 in createDefaultRoomControlRegistry()', () => {
    expect(ROOM_CONTROL_CATALOG.length).toBe(55)
    for (const spec of ROOM_CONTROL_CATALOG) {
      expect(spec.implemented, `catalog ${spec.id} implemented`).toBe(true)
    }
    const reg = createDefaultRoomControlRegistry()
    const supported = reg.listSupportedIds()
    expect(supported.length).toBe(55)
    expect(supported).toEqual(Array.from(ROOM_CONTROL_IDS).sort())

    // All 13 Phase B boosts require Sandbox Mode.
    const boosts = ROOM_CONTROL_CATALOG.filter((s) => s.category === 'boost')
    expect(boosts.length).toBe(13)
    for (const b of boosts) {
      expect(b.requiresSandbox, `boost ${b.id} requiresSandbox`).toBe(true)
      expect(b.timed, `boost ${b.id} timed`).toBe(true)
    }
  })

  it('enforces one-way irreversible sandbox latch, confirmation gates before latch, and 501 on partial registry', () => {
    const fake = createFakeBridge()
    const ctrl = new RoomControlController(fake.bridge)

    // ctrl_pause works WITHOUT sandbox.
    const pauseRes = ctrl.execute({ action: 'execute', controlId: 'ctrl_pause', enabled: true }, 1_000)
    expect(pauseRes.snapshot.paused).toBe(true)
    expect(pauseRes.snapshot.sandbox).toBe(false)
    expect(fake.getFreezeCalls()).toBe(1)

    // Sandbox-requiring controls reject with 409 SANDBOX_REQUIRED when sandbox is OFF.
    expectRoomControlError(
      () => ctrl.execute({ action: 'execute', controlId: 'fun_gold_rain', enabled: true }, 1_100),
      'SANDBOX_REQUIRED',
      409,
    )

    // High-risk control with invalid opts or missing confirmation must NOT auto-latch sandbox!
    expectRoomControlError(
      () =>
        ctrl.execute(
          {
            action: 'execute',
            controlId: 'ctrl_kill_all',
            enableSandbox: true,
            confirmed: false,
          },
          1_200,
        ),
      'CONFIRMATION_REQUIRED',
      400,
    )
    expect(ctrl.isSandbox).toBe(false)

    // Dynamic highRisk (`fun_polymorph` with `mob: 'dolls'`) MUST require confirmation BEFORE latching sandbox!
    expectRoomControlError(
      () =>
        ctrl.execute(
          {
            action: 'execute',
            controlId: 'fun_polymorph',
            enabled: true,
            opts: { mob: 'dolls' },
            enableSandbox: true,
            confirmed: false,
          },
          1_220,
        ),
      'CONFIRMATION_REQUIRED',
      400,
    )
    expect(ctrl.isSandbox).toBe(false)

    expectRoomControlError(
      () =>
        ctrl.execute(
          {
            action: 'execute',
            controlId: 'ctrl_kill_all',
            opts: { scope: 'invalid_scope' },
            enableSandbox: true,
            confirmed: true,
          },
          1_250,
        ),
      'BAD_REQUEST',
      400,
    )
    expect(ctrl.isSandbox).toBe(false)

    // Partial registry preserves the 501 CONTROL_NOT_IMPLEMENTED contract for unregistered catalog controls.
    const partialReg = new RoomControlRegistry().register('ctrl_pause', createPauseHandler)
    const partialCtrl = new RoomControlController(fake.bridge, partialReg)
    expectRoomControlError(
      () => partialCtrl.execute({ action: 'execute', controlId: 'boost_xp', value: 2 }, 1_300),
      'CONTROL_NOT_IMPLEMENTED',
      501,
    )

    // Enabling sandbox via set_sandbox is irreversible.
    const sbOn = ctrl.execute({ action: 'set_sandbox', enabled: true }, 1_400)
    expect(sbOn.snapshot.sandbox).toBe(true)
    expect(sbOn.sandboxAutoEnabled).toBe(true)
    expectRoomControlError(
      () => ctrl.execute({ action: 'set_sandbox', enabled: false }, 1_500),
      'SANDBOX_IRREVERSIBLE',
      400,
    )

    // Reset all requires confirmation, reverts active modifiers (including pause), preserves sandbox.
    expectRoomControlError(
      () => ctrl.execute({ action: 'reset_all', confirmed: false }, 1_600),
      'CONFIRMATION_REQUIRED',
      400,
    )
    const resetRes = ctrl.execute({ action: 'reset_all', confirmed: true }, 1_700)
    expect(resetRes.snapshot.paused).toBe(false)
    expect(resetRes.snapshot.sandbox).toBe(true)
    expect(Object.keys(resetRes.snapshot.active)).toHaveLength(0)
  })

  it('exercises all 14 Phase A room controls (validation, state transitions, repeat announce, force save normal vs sandbox, reset)', () => {
    const fake = createFakeBridge()
    const lockedEvents: boolean[] = []
    const maxPlayerEvents: number[] = []
    const emptyExtendEvents: Array<{ readonly until: number | null; readonly keep: boolean }> = []
    const ctrl = new RoomControlController(fake.bridge, createDefaultRoomControlRegistry(), {
      initialMaxPlayers: 4,
      onLockedChanged: (locked) => lockedEvents.push(locked),
      onMaxPlayersChanged: (n) => maxPlayerEvents.push(n),
      onEmptyLifetimeExtended: (until, keep) => emptyExtendEvents.push({ until, keep }),
    })

    // ctrl_stop_spawn
    ctrl.execute({ action: 'execute', controlId: 'ctrl_stop_spawn', enabled: true }, 1_000)
    expect(fake.kernelPatches.at(-1)).toEqual({ stopSpawn: true })
    ctrl.execute({ action: 'execute', controlId: 'ctrl_stop_spawn', enabled: false }, 1_010)
    expect(fake.kernelPatches.at(-1)).toEqual({ stopSpawn: false })

    // ctrl_lock_room
    const lockRes = ctrl.execute({ action: 'execute', controlId: 'ctrl_lock_room', enabled: true }, 1_020)
    expect(lockRes.snapshot.locked).toBe(true)
    expect(lockedEvents).toEqual([true])

    // ctrl_max_players: active iff != initialMaxPlayers (4); raising 4 -> 8 activates, restoring 4 deactivates
    expectRoomControlError(
      () => ctrl.execute({ action: 'execute', controlId: 'ctrl_max_players', value: 0 }, 1_030),
      'BAD_REQUEST',
      400,
    )
    expectRoomControlError(
      () => ctrl.execute({ action: 'execute', controlId: 'ctrl_max_players', value: 9 }, 1_031),
      'BAD_REQUEST',
      400,
    )
    expectRoomControlError(
      () => ctrl.execute({ action: 'execute', controlId: 'ctrl_max_players', value: Number.NaN }, 1_032),
      'BAD_REQUEST',
      400,
    )
    const max8 = ctrl.execute({ action: 'execute', controlId: 'ctrl_max_players', value: 8 }, 1_040)
    expect(max8.active).toBe(true)
    expect(max8.snapshot.maxPlayers).toBe(8)
    expect(max8.snapshot.initialMaxPlayers).toBe(4)
    expect(fake.maxPlayersChanges).toEqual([8])
    expect(maxPlayerEvents).toEqual([8])

    // ctrl_disable_pvp & ctrl_disable_loot
    const pvpRes = ctrl.execute({ action: 'execute', controlId: 'ctrl_disable_pvp', enabled: true }, 1_050)
    expect(pvpRes.metrics?.clearedHostilePairs).toBe(1)
    expect(fake.kernelPatches.at(-1)).toEqual({ disablePvp: true })
    ctrl.execute({ action: 'execute', controlId: 'ctrl_disable_loot', enabled: true }, 1_060)
    expect(fake.kernelPatches.at(-1)).toEqual({ disableLoot: true })

    // ctrl_force_save in NORMAL room invokes bridge save; in SANDBOX room skips save!
    const saveNormal = ctrl.execute({ action: 'execute', controlId: 'ctrl_force_save' }, 1_070)
    expect(saveNormal.metrics).toEqual({ savedCount: 1, skippedSandbox: false })
    expect(fake.getForceSaveCalls()).toBe(1)

    // ctrl_recall_town & ctrl_clear_ground (confirmation required!)
    const recallRes = ctrl.execute({ action: 'execute', controlId: 'ctrl_recall_town', target: 'HeroOne' }, 1_080)
    expect(recallRes.metrics?.recalledCount).toBe(1)
    expectRoomControlError(
      () => ctrl.execute({ action: 'execute', controlId: 'ctrl_clear_ground', confirmed: false }, 1_090),
      'CONFIRMATION_REQUIRED',
      400,
    )
    const clearRes = ctrl.execute(
      { action: 'execute', controlId: 'ctrl_clear_ground', opts: { keepValuable: true }, confirmed: true },
      1_100,
    )
    expect(clearRes.metrics).toEqual({ clearedCount: 3, keptCount: 3, keepValuable: true })

    // ctrl_extend_empty (+10m, +30m, +1h, keep, invalid rejected)
    expectRoomControlError(
      () => ctrl.execute({ action: 'execute', controlId: 'ctrl_extend_empty', opts: { extend: '+99h' } }, 1_110),
      'BAD_REQUEST',
      400,
    )
    const ext10 = ctrl.execute(
      { action: 'execute', controlId: 'ctrl_extend_empty', opts: { extend: '+10m' } },
      10_000,
    )
    expect(ext10.snapshot.emptyExtendedUntilMs).toBe(10_000 + 600_000)
    const extKeep = ctrl.execute(
      { action: 'execute', controlId: 'ctrl_extend_empty', opts: { extend: 'keep' } },
      10_010,
    )
    expect(extKeep.active).toBe(true)
    expect(extKeep.snapshot.keepEmptyAlive).toBe(true)
    expect(emptyExtendEvents.length).toBeGreaterThanOrEqual(2)

    // ctrl_announce: rejects empty/oversized/bad color, strips control chars, repeats every 750 ticks
    expectRoomControlError(
      () => ctrl.execute({ action: 'execute', controlId: 'ctrl_announce', opts: { text: '   ' } }, 10_020),
      'BAD_REQUEST',
      400,
    )
    expectRoomControlError(
      () => ctrl.execute({ action: 'execute', controlId: 'ctrl_announce', opts: { text: 'x'.repeat(201) } }, 10_021),
      'BAD_REQUEST',
      400,
    )
    expectRoomControlError(
      () =>
        ctrl.execute(
          { action: 'execute', controlId: 'ctrl_announce', opts: { text: 'Hi', color: 'neon' } },
          10_022,
        ),
      'BAD_REQUEST',
      400,
    )
    const beforeAnn = fake.broadcasts.length
    const annRes = ctrl.execute(
      {
        action: 'execute',
        controlId: 'ctrl_announce',
        opts: { text: 'Hello\x07 World', color: 'red', repeat: true },
      },
      10_030,
    )
    expect(annRes.active).toBe(true)
    expect(fake.broadcasts[beforeAnn]).toEqual({ clientId: 'all', message: 'Hello World', color: 0x01 })
    fake.setFrame(100 + ANNOUNCE_REPEAT_INTERVAL_FRAMES - 1)
    ctrl.onFrameTick(100 + ANNOUNCE_REPEAT_INTERVAL_FRAMES - 1, 20_000)
    expect(fake.broadcasts.length).toBe(beforeAnn + 1)
    fake.setFrame(100 + ANNOUNCE_REPEAT_INTERVAL_FRAMES)
    ctrl.onFrameTick(100 + ANNOUNCE_REPEAT_INTERVAL_FRAMES, 20_040)
    expect(fake.broadcasts.length).toBe(beforeAnn + 2)

    // ctrl_god_mode requires sandbox, and once sandboxed ctrl_force_save skips .d2s
    expectRoomControlError(
      () => ctrl.execute({ action: 'execute', controlId: 'ctrl_god_mode', enabled: true }, 20_100),
      'SANDBOX_REQUIRED',
      409,
    )
    const godRes = ctrl.execute(
      { action: 'execute', controlId: 'ctrl_god_mode', enabled: true, target: 'HeroOne', enableSandbox: true },
      20_110,
    )
    expect(godRes.sandboxAutoEnabled).toBe(true)
    expect(fake.kernelPatches.at(-1)).toEqual({ godMode: true, godModeTarget: 'heroone' })

    const saveSandbox = ctrl.execute({ action: 'execute', controlId: 'ctrl_force_save' }, 20_120)
    expect(saveSandbox.metrics).toEqual({ savedCount: 0, skippedSandbox: true })
    expect(fake.getForceSaveCalls()).toBe(1) // still 1 — never called in sandbox!

    // ctrl_reset_all cleanly reverts lock, maxPlayers -> 4, empty keep-alive, announce, godMode, pvp, loot
    const resetRes = ctrl.execute({ action: 'execute', controlId: 'ctrl_reset_all', confirmed: true }, 20_200)
    expect(resetRes.snapshot.locked).toBe(false)
    expect(resetRes.snapshot.maxPlayers).toBe(4)
    expect(resetRes.snapshot.keepEmptyAlive).toBe(false)
    expect(resetRes.snapshot.emptyExtendedUntilMs).toBeNull()
    expect(resetRes.snapshot.sandbox).toBe(true)
    expect(Object.keys(resetRes.snapshot.active)).toHaveLength(0)
    expect(fake.getClearKernelCalls()).toBeGreaterThanOrEqual(1)
    expect(fake.getEmptyTimerResetCalls()).toBeGreaterThanOrEqual(1)
  })

  it('exercises all 13 Phase B Boosts & Multipliers (sandbox gate, bounds validation, default-value revert, expiry)', () => {
    const fake = createFakeBridge()
    const ctrl = new RoomControlController(fake.bridge)

    const cases: ReadonlyArray<{
      readonly id: string
      readonly validValue: number | string
      readonly defaultValue: number | string
      readonly invalidValue: number | string
      readonly opts?: Readonly<Record<string, unknown>>
      readonly expectedPatch: RoomControlKernelModifiersPatch
    }> = [
      { id: 'boost_players_n', validValue: 8, defaultValue: 1, invalidValue: 9, expectedPatch: { simulatedPlayers: 8 } },
      { id: 'boost_drop_rate', validValue: '0-NoDrop', defaultValue: '1x', invalidValue: '99x', expectedPatch: { dropRateMode: '0-NoDrop' } },
      { id: 'boost_mf', validValue: 500, defaultValue: 0, invalidValue: 1001, expectedPatch: { bonusMf: 500, bonusMfTarget: 'all' } },
      { id: 'boost_xp', validValue: 3.5, defaultValue: 1, invalidValue: 0.1, expectedPatch: { xpMult: 3.5, xpTarget: 'all' } },
      { id: 'boost_gf', validValue: 10, defaultValue: 1, invalidValue: 25, expectedPatch: { gfMult: 10, gfTarget: 'all' } },
      { id: 'boost_rune', validValue: '10x', defaultValue: '1x', invalidValue: '3x', expectedPatch: { runeWeightMult: 10 } },
      { id: 'boost_density', validValue: '3x', defaultValue: '1x', invalidValue: '9x', expectedPatch: { densityMult: 3 } },
      { id: 'boost_champ_ratio', validValue: '5x', defaultValue: '1x', invalidValue: '4x', expectedPatch: { champRatioMult: 5 } },
      { id: 'boost_mon_hp', validValue: 4, defaultValue: 1, invalidValue: 15, expectedPatch: { monHpMult: 4 } },
      { id: 'boost_mon_dmg', validValue: 2.5, defaultValue: 1, invalidValue: 6, expectedPatch: { monDmgMult: 2.5 } },
      { id: 'boost_mon_spd', validValue: 1.5, defaultValue: 1, invalidValue: 3, expectedPatch: { monSpdMult: 1.5 } },
      { id: 'boost_mon_res', validValue: 50, defaultValue: 0, invalidValue: 80, expectedPatch: { monResDelta: 50 } },
      { id: 'boost_alvl', validValue: 10, defaultValue: 0, invalidValue: 20, opts: { all85: true }, expectedPatch: { alvlBonus: 10, allAreas85: true } },
    ]

    // Every single boost rejects without sandbox FIRST.
    for (const c of cases) {
      expectRoomControlError(
        () => ctrl.execute({ action: 'execute', controlId: c.id, value: c.validValue, opts: c.opts }, 1_000),
        'SANDBOX_REQUIRED',
        409,
      )
    }
    expect(ctrl.isSandbox).toBe(false)

    // Enable sandbox and test validation, apply, and default-value auto-revert for all 13 boosts.
    ctrl.execute({ action: 'set_sandbox', enabled: true }, 2_000)
    for (const c of cases) {
      expectRoomControlError(
        () => ctrl.execute({ action: 'execute', controlId: c.id, value: c.invalidValue }, 2_100),
        'BAD_REQUEST',
        400,
      )
      const applied = ctrl.execute(
        { action: 'execute', controlId: c.id, value: c.validValue, opts: c.opts, durationSec: 30 },
        2_200,
      )
      expect(applied.active, `${c.id} active`).toBe(true)
      expect(fake.kernelPatches.at(-1), `${c.id} patch`).toEqual(c.expectedPatch)

      // Applying default value cleanly deactivates & reverts.
      const reverted = ctrl.execute(
        { action: 'execute', controlId: c.id, value: c.defaultValue, opts: c.id === 'boost_alvl' ? { all85: false } : undefined },
        2_300,
      )
      expect(reverted.active, `${c.id} default revert`).toBe(false)
      expect(reverted.snapshot.active[c.id]).toBeUndefined()
    }

    // boost_alvl with value=0 and all85=true remains active!
    const alvl85 = ctrl.execute(
      { action: 'execute', controlId: 'boost_alvl', value: 0, opts: { all85: true }, durationSec: 10 },
      3_000,
    )
    expect(alvl85.active).toBe(true)
    expect(ctrl.checkExpirations(13_000)).toBe(1)
    expect(ctrl.getSnapshot().active.boost_alvl).toBeUndefined()
  })

  it('exercises all Phase C Fun controls, 3 mutual-exclusion groups, Classic rejections, fireworks schedule, and all 5 Presets', () => {
    const fake = createFakeBridge()
    const ctrl = new RoomControlController(fake.bridge)

    // Non-sandbox fun controls (`fun_fireworks` & `fun_emote_announce`) work WITHOUT sandbox!
    const fwRes = ctrl.execute({ action: 'execute', controlId: 'fun_fireworks' }, 1_000)
    expect(fwRes.snapshot.sandbox).toBe(false)
    expect(fwRes.metrics?.wavesScheduled).toBe(4)
    expect(fwRes.metrics?.soundCode).toBe(FIREWORKS_SOUND_CODE)
    expect(fake.playSounds.at(-1)).toEqual({ soundCode: 0x02, target: null })
    expect(fake.fireworksWaves).toEqual([{ waveIdx: 0, target: null }])
    // Step to +15, +30, +45 frames and confirm staggered wave dispatch!
    for (const delta of [15, 30, 45]) {
      fake.setFrame(100 + delta)
      ctrl.onFrameTick(100 + delta, 1_000 + delta * 40)
    }
    expect(fake.fireworksWaves.map((w) => w.waveIdx)).toEqual([0, 1, 2, 3])

    const emoteRes = ctrl.execute(
      { action: 'execute', controlId: 'fun_emote_announce', opts: { text: 'Hail\x00 Heroes!' } },
      3_000,
    )
    expect(emoteRes.snapshot.sandbox).toBe(false)
    expect(emoteRes.metrics?.soundCode).toBe(EMOTE_ANNOUNCE_SOUND_CODE)
    expect(emoteRes.metrics?.color).toBe(EMOTE_ANNOUNCE_COLOR_CODE)
    expect(fake.broadcasts.at(-1)?.message).toBe('Hail Heroes!')
    expect(fake.broadcasts.at(-1)?.color).toBe(0x0b)

    // Enable sandbox for remaining Phase C controls.
    ctrl.execute({ action: 'set_sandbox', enabled: true }, 4_000)

    // Mutual exclusion group 1: Drop Quality `{ fun_all_unique, fun_all_set }`
    expectRoomControlError(
      () => ctrl.execute({ action: 'execute', controlId: 'fun_all_unique', enabled: true }, 4_100),
      'CONFIRMATION_REQUIRED',
      400,
    )
    ctrl.execute(
      {
        action: 'execute',
        controlId: 'fun_all_unique',
        enabled: true,
        opts: { allowDupes: true, ignoreTc: true },
        confirmed: true,
      },
      4_110,
    )
    expect(ctrl.getSnapshot().active.fun_all_unique).toBeDefined()
    ctrl.execute({ action: 'execute', controlId: 'fun_all_set', enabled: true }, 4_120)
    expect(ctrl.getSnapshot().active.fun_all_unique).toBeUndefined()
    expect(ctrl.getSnapshot().active.fun_all_set).toBeDefined()

    // Mutual exclusion group 2: Drop Pool `{ fun_all_runes, fun_all_gems, fun_charms_jewels }` + Classic rejections
    ctrl.execute({ action: 'execute', controlId: 'fun_all_runes', enabled: true, opts: { pool: 'midhigh' } }, 4_200)
    expect(ctrl.getSnapshot().active.fun_all_runes).toBeDefined()
    ctrl.execute({ action: 'execute', controlId: 'fun_all_gems', enabled: true, opts: { perfectOnly: true } }, 4_210)
    expect(ctrl.getSnapshot().active.fun_all_runes).toBeUndefined()
    expect(ctrl.getSnapshot().active.fun_all_gems).toBeDefined()
    ctrl.execute({ action: 'execute', controlId: 'fun_charms_jewels', enabled: true }, 4_220)
    expect(ctrl.getSnapshot().active.fun_all_gems).toBeUndefined()
    expect(ctrl.getSnapshot().active.fun_charms_jewels).toBeDefined()

    // Classic (!isExpansion) rejects fun_all_runes, fun_charms_jewels, and uber_tristram portal
    fake.setExpansion(false)
    expectRoomControlError(
      () => ctrl.execute({ action: 'execute', controlId: 'fun_all_runes', enabled: true }, 4_230),
      'BAD_REQUEST',
      400,
    )
    expectRoomControlError(
      () => ctrl.execute({ action: 'execute', controlId: 'fun_charms_jewels', enabled: true }, 4_231),
      'BAD_REQUEST',
      400,
    )
    expectRoomControlError(
      () => ctrl.execute({ action: 'execute', controlId: 'fun_secret_portal', opts: { portal: 'uber_tristram' } }, 4_232),
      'BAD_REQUEST',
      400,
    )
    // Cow portal IS allowed in Classic!
    const classicCow = ctrl.execute(
      { action: 'execute', controlId: 'fun_secret_portal', opts: { portal: 'cow' } },
      4_235,
    )
    expect(classicCow.metrics?.destLevel).toBe(39)
    fake.setExpansion(true)
    const uberPortal = ctrl.execute(
      { action: 'execute', controlId: 'fun_secret_portal', opts: { portal: 'uber_tristram' } },
      4_240,
    )
    expect(uberPortal.metrics?.destLevel).toBe(136)

    // fun_potion_flood & fun_loot_pinata
    ctrl.execute({ action: 'execute', controlId: 'fun_potion_flood', enabled: true }, 4_300)
    ctrl.execute({ action: 'execute', controlId: 'fun_loot_pinata', enabled: true, opts: { mult: '10x' } }, 4_310)
    expect(fake.kernelPatches.at(-1)).toEqual({ lootPinataMult: 10 })

    // Mutual exclusion group 3: Monster Morph `{ fun_all_cows, fun_polymorph, fun_all_diablos }`
    ctrl.execute({ action: 'execute', controlId: 'fun_all_cows', enabled: true }, 4_400)
    expect(ctrl.getSnapshot().active.fun_all_cows).toBeDefined()
    ctrl.execute({ action: 'execute', controlId: 'fun_polymorph', enabled: true, opts: { mob: 'souls' } }, 4_410)
    expect(ctrl.getSnapshot().active.fun_all_cows).toBeUndefined()
    expect(ctrl.getSnapshot().active.fun_polymorph).toBeDefined()
    expect(fake.replaceCalls.at(-1)?.targetClassId).toBe(POLYMORPH_CLASS_ID_BY_MOB.get('souls'))
    // Switching mob to 'dolls' requires confirmed: true and reverts previous morphed units!
    const revBeforeSwitch = fake.revertCalls.length
    ctrl.execute(
      { action: 'execute', controlId: 'fun_polymorph', enabled: true, opts: { mob: 'dolls' }, confirmed: true },
      4_420,
    )
    expect(fake.revertCalls.length).toBe(revBeforeSwitch + 1)
    expect(fake.replaceCalls.at(-1)?.targetClassId).toBe(POLYMORPH_CLASS_ID_BY_MOB.get('dolls'))
    // Enabling fun_all_diablos cancels fun_polymorph!
    ctrl.execute({ action: 'execute', controlId: 'fun_all_diablos', enabled: true, confirmed: true }, 4_430)
    expect(ctrl.getSnapshot().active.fun_polymorph).toBeUndefined()
    expect(ctrl.getSnapshot().active.fun_all_diablos).toBeDefined()
    expect(fake.replaceCalls.at(-1)?.targetClassId).toBe(DIABLO_CLASS_ID_113C)

    // fun_spawn_dclone & fun_drop_boss (all 6 bosses + random + town/cap failures)
    const dcloneRes = ctrl.execute({ action: 'execute', controlId: 'fun_spawn_dclone', confirmed: true }, 4_500)
    expect(dcloneRes.metrics?.classId).toBe(UBER_DIABLO_CLASS_ID_113C)
    expect(fake.getDcloneEventCalls()).toBe(1)

    for (const [bossKey, classId] of DROP_BOSS_CLASS_ID_BY_KEY) {
      const bRes = ctrl.execute(
        { action: 'execute', controlId: 'fun_drop_boss', opts: { boss: bossKey }, confirmed: true },
        4_510,
      )
      expect(bRes.metrics?.classId).toBe(classId)
    }
    const rndBoss = ctrl.execute(
      { action: 'execute', controlId: 'fun_drop_boss', opts: { boss: 'random' }, confirmed: true },
      4_520,
    )
    expect(Array.from(DROP_BOSS_CLASS_ID_BY_KEY.values())).toContain(rndBoss.metrics?.classId)

    fake.setBossSpawnResult({
      ok: false,
      reason: 'TARGET_IN_TOWN',
      classId: 243,
      unitId: 0,
      targetCharName: 'HeroOne',
      x: 5000,
      y: 5000,
    })
    expectRoomControlError(
      () => ctrl.execute({ action: 'execute', controlId: 'fun_drop_boss', opts: { boss: 'diablo' }, confirmed: true }, 4_530),
      'BAD_REQUEST',
      400,
    )
    fake.setBossSpawnResult({
      ok: false,
      reason: 'MONSTER_CAP_REACHED',
      classId: 243,
      unitId: 0,
      targetCharName: null,
      x: 0,
      y: 0,
      liveHostileCount: 512,
    })
    expectRoomControlError(
      () => ctrl.execute({ action: 'execute', controlId: 'fun_drop_boss', opts: { boss: 'diablo' }, confirmed: true }, 4_535),
      'BAD_REQUEST',
      400,
    )

    // fun_aura_chaos, fun_all_unique_mon, fun_one_hp
    ctrl.execute({ action: 'execute', controlId: 'fun_aura_chaos', enabled: true, opts: { aura: 'conviction' } }, 4_600)
    ctrl.execute({ action: 'execute', controlId: 'fun_all_unique_mon', enabled: true }, 4_610)
    ctrl.execute({ action: 'execute', controlId: 'fun_one_hp', enabled: true }, 4_620)

    // fun_turbo (25-tick resync), fun_inf_mana (per-tick refill), fun_player_aura, fun_slowmo
    ctrl.execute({ action: 'execute', controlId: 'fun_turbo', enabled: true }, 4_700)
    ctrl.execute({ action: 'execute', controlId: 'fun_inf_mana', enabled: true }, 4_710)
    ctrl.execute({ action: 'execute', controlId: 'fun_player_aura', enabled: true, opts: { aura: 'vigor' } }, 4_720)
    const slowRes = ctrl.execute({ action: 'execute', controlId: 'fun_slowmo', enabled: true }, 4_730)
    expect(slowRes.snapshot.slowMo).toBe(true)
    const turboCallsBefore = fake.turboSyncs.length
    const manaCallsBefore = fake.manaRefills.length
    fake.setFrame(100 + 45 + TURBO_RESYNC_INTERVAL_TICKS)
    ctrl.onFrameTick(100 + 45 + TURBO_RESYNC_INTERVAL_TICKS, 6_000)
    expect(fake.turboSyncs.length).toBe(turboCallsBefore + 1)
    expect(fake.manaRefills.length).toBe(manaCallsBefore + 1)

    // Reset all, then exercise all 5 Presets!
    ctrl.execute({ action: 'reset_all', confirmed: true }, 7_000)
    expect(ctrl.getSnapshot().slowMo).toBe(false)
    expect(Object.keys(ctrl.getSnapshot().active)).toHaveLength(0)

    const pWeekend = ctrl.execute({ action: 'execute', controlId: 'preset_weekend', durationSec: 600 }, 7_100)
    expect(pWeekend.metrics?.applied).toEqual(['boost_xp', 'boost_drop_rate', 'boost_mf'])
    expect(Object.keys(pWeekend.snapshot.active).sort()).toEqual(['boost_drop_rate', 'boost_mf', 'boost_xp'])

    ctrl.execute({ action: 'reset_all', confirmed: true }, 7_200)
    const pCow = ctrl.execute({ action: 'execute', controlId: 'preset_cow_fiesta', durationSec: 600 }, 7_300)
    expect(pCow.metrics?.applied).toEqual(['fun_all_cows', 'boost_density', 'fun_gold_rain'])

    ctrl.execute({ action: 'reset_all', confirmed: true }, 7_400)
    expectRoomControlError(
      () => ctrl.execute({ action: 'execute', controlId: 'preset_loot_pinata' }, 7_500),
      'CONFIRMATION_REQUIRED',
      400,
    )
    const pPinata = ctrl.execute(
      { action: 'execute', controlId: 'preset_loot_pinata', confirmed: true, durationSec: 600 },
      7_510,
    )
    expect(pPinata.metrics?.applied).toEqual(['fun_one_hp', 'boost_density', 'fun_all_unique', 'fun_inf_mana'])

    ctrl.execute({ action: 'reset_all', confirmed: true }, 7_600)
    const pGauntlet = ctrl.execute({ action: 'execute', controlId: 'preset_hell_gauntlet', durationSec: 600 }, 7_700)
    expect(pGauntlet.metrics?.applied).toEqual(['boost_players_n', 'boost_mon_dmg', 'boost_mon_res', 'fun_aura_chaos'])

    ctrl.execute({ action: 'reset_all', confirmed: true }, 7_800)
    expectRoomControlError(
      () => ctrl.execute({ action: 'execute', controlId: 'preset_dclone' }, 7_900),
      'CONFIRMATION_REQUIRED',
      400,
    )
    const pDclone = ctrl.execute({ action: 'execute', controlId: 'preset_dclone', confirmed: true }, 7_910)
    expect(pDclone.metrics?.applied).toEqual(['fun_fireworks', 'fun_spawn_dclone'])
    expect(fake.broadcasts.at(-1)?.message).toBe('Diablo Walks the Earth.')
  })

  it('drives Gold Rain at 7-tick cadence (3–4 waves/sec, 1–3 piles/wave), respects target & 256 cap, and expires cleanly', () => {
    const fake = createFakeBridge()
    const ctrl = new RoomControlController(fake.bridge)

    const startRes = ctrl.execute(
      {
        action: 'execute',
        controlId: 'fun_gold_rain',
        enabled: true,
        durationSec: 5,
        enableSandbox: true,
      },
      10_000,
    )
    expect(startRes.sandboxAutoEnabled).toBe(true)
    expect(startRes.active).toBe(true)
    const initialPiles = fake.goldDrops.length
    expect(initialPiles).toBeGreaterThanOrEqual(GOLD_RAIN_MIN_PILES_PER_WAVE)
    expect(initialPiles).toBeLessThanOrEqual(GOLD_RAIN_MAX_PILES_PER_WAVE)

    // Stepping 6 frames does NOT trigger wave 2 yet.
    for (let f = 101; f < 100 + GOLD_RAIN_INTERVAL_TICKS; f++) {
      fake.setFrame(f)
      ctrl.onFrameTick(f, 10_000 + (f - 100) * 40)
    }
    expect(fake.goldDrops.length).toBe(initialPiles)

    // Frame 107 triggers wave 2 (1..3 piles).
    fake.setFrame(100 + GOLD_RAIN_INTERVAL_TICKS)
    ctrl.onFrameTick(100 + GOLD_RAIN_INTERVAL_TICKS, 10_280)
    const wave2Added = fake.goldDrops.length - initialPiles
    expect(wave2Added).toBeGreaterThanOrEqual(GOLD_RAIN_MIN_PILES_PER_WAVE)
    expect(wave2Added).toBeLessThanOrEqual(GOLD_RAIN_MAX_PILES_PER_WAVE)

    // Ground item cap (256) suppresses additional piles until ground clears.
    fake.setGroundItems(GOLD_RAIN_MAX_GROUND_ITEMS)
    const beforeCap = fake.goldDrops.length
    fake.setFrame(100 + GOLD_RAIN_INTERVAL_TICKS * 2)
    ctrl.onFrameTick(100 + GOLD_RAIN_INTERVAL_TICKS * 2, 10_560)
    expect(fake.goldDrops.length).toBe(beforeCap)

    // Expiration at t=15_000 cleanly reverts modifier.
    expect(ctrl.checkExpirations(14_999)).toBe(0)
    expect(ctrl.checkExpirations(15_000)).toBe(1)
    expect(ctrl.hasActiveTickHandlers).toBe(false)
    expect(ctrl.getSnapshot().active.fun_gold_rain).toBeUndefined()
  })

  it('supports dynamically plugging a new RoomControlHandler without touching core controller code', () => {
    const fake = createFakeBridge()
    const registry = createDefaultRoomControlRegistry()
    let customApplied = 0
    const customFactory = (): RoomControlHandler => ({
      spec: {
        id: 'fun_fireworks',
        category: 'fun_world',
        kind: 'button',
        tier: 'purple',
        timed: false,
        requiresSandbox: false,
        highRisk: false,
        implemented: true,
      },
      apply() {
        customApplied++
        return { active: false, metrics: { bursts: 3 }, broadcastMessage: '[Fun] Boom!' }
      },
    })
    registry.register('fun_fireworks', customFactory)
    const ctrl = new RoomControlController(fake.bridge, registry)
    expect(ctrl.getSnapshot().supportedControlIds).toContain('fun_fireworks')
    const res = ctrl.execute({ action: 'execute', controlId: 'fun_fireworks' }, 2_000)
    expect(customApplied).toBe(1)
    expect(res.metrics).toEqual({ bursts: 3 })
    expect(fake.broadcasts.some((b) => b.message === '[Fun] Boom!')).toBe(true)
  })
})

describe('Room Controls — Real 1.13c Kernel Integration (D2gsKernelBridge113c)', () => {
  let resolver: AreaBootstrapResolver
  let hostSave: Uint8Array

  beforeAll(async () => {
    resolver = await getSharedBootstrapResolver()
    hostSave = loadFixtureSave('k9-mp-sorc-host.d2s')
  })

  function bootLocalRoom(opts?: { readonly areaId?: number; readonly difficulty?: 0 | 1 | 2; readonly mapSeed?: number }) {
    const adapter = new LocalKernelD2gsAdapter113c({
      charName: 'CtrlHero',
      d2s: hostSave,
      difficulty: opts?.difficulty ?? 0,
      areaId: opts?.areaId,
      mapSeed: opts?.mapSeed ?? 0x2468ace0,
      resolveAreaBootstrap: resolver,
    })
    const capturedS2c: Array<{ readonly opcode: number; readonly bytes: Uint8Array }> = []
    adapter.bridge.onUncompressedS2CPacket((pkt) => {
      capturedS2c.push({ opcode: pkt.opcode, bytes: pkt.bytes.slice() })
    })
    adapter.bridge.stepFrame()
    adapter.bridge.stepFrame()
    const controlAdapter = createRoomControlKernelAdapter113c(adapter.bridge)
    const controller = new RoomControlController(controlAdapter)
    return { adapter, bridge: adapter.bridge, controlAdapter, controller, capturedS2c }
  }

  function listLiveMonsters(bridge: LocalKernelD2gsAdapter113c['bridge']) {
    const out: Array<{ readonly ptr: number; readonly unitId: number; readonly classId: number; readonly mode: number }> = []
    const base = (bridge.pGame + SUNIT_HASH_OFFSET_BY_TYPE_113C[1]!) >>> 0
    for (let b = 0; b < 128; b++) {
      let pMon = bridge.m.u32((base + (b << 2)) >>> 0) >>> 0
      while (pMon !== 0) {
        const pNext = bridge.m.get(pMon, D2UnitStrc.pGameHashNext) >>> 0
        if ((bridge.m.get(pMon, D2UnitStrc.dwUnitType) >>> 0) === UNIT_MONSTER) {
          out.push({
            ptr: pMon,
            unitId: bridge.m.get(pMon, D2UnitStrc.dwUnitId) >>> 0,
            classId: bridge.m.get(pMon, D2UnitStrc.dwClassId) | 0,
            mode: bridge.m.get(pMon, D2UnitStrc.dwAnimMode) | 0,
          })
        }
        pMon = pNext
      }
    }
    return out
  }

  function listGroundItems(bridge: LocalKernelD2gsAdapter113c['bridge']) {
    const out: Array<{
      readonly ptr: number
      readonly unitId: number
      readonly classId: number
      readonly quality: number
      readonly code: string
      readonly isRune: boolean
      readonly isQuest: boolean
    }> = []
    const base = (bridge.pGame + SUNIT_HASH_OFFSET_BY_TYPE_113C[4]!) >>> 0
    for (let b = 0; b < 128; b++) {
      let pItem = bridge.m.u32((base + (b << 2)) >>> 0) >>> 0
      while (pItem !== 0) {
        const pNext = bridge.m.get(pItem, D2UnitStrc.pGameHashNext) >>> 0
        if ((bridge.m.get(pItem, D2UnitStrc.dwUnitType) >>> 0) === UNIT_ITEM) {
          const mode = bridge.m.get(pItem, D2UnitStrc.dwAnimMode) | 0
          if (mode === 3 || mode === 5) {
            const classId = bridge.m.get(pItem, D2UnitStrc.dwClassId) | 0
            const pItemsTxt = DATATBLS_GetItemsTxtRecordMemPort113c(bridge.m, classId) >>> 0
            const isQuest = pItemsTxt !== 0 && bridge.m.u8((pItemsTxt + 0x12a) >>> 0) !== 0
            const codeU32 = ITEMS_GetBaseCode113c(bridge.m, pItem) >>> 0
            const code = String.fromCharCode(
              codeU32 & 0xff,
              (codeU32 >>> 8) & 0xff,
              (codeU32 >>> 16) & 0xff,
              (codeU32 >>> 24) & 0xff,
            ).trim()
            out.push({
              ptr: pItem,
              unitId: bridge.m.get(pItem, D2UnitStrc.dwUnitId) >>> 0,
              classId,
              quality: ITEMS_GetItemQuality113c(bridge.m, pItem) | 0,
              code,
              isRune: ITEMS_CheckItemTypeIdMemPort113c(bridge.m, pItem, 74) !== 0,
              isQuest,
            })
          }
        }
        pItem = pNext
      }
    }
    return out
  }

  function findTcRecordByIndex(bridge: LocalKernelD2gsAdapter113c['bridge'], tcIndex: number): number {
    const sgpt = bridge.m.u32(D2COMMON_SGPT_DATATABLES_VA_113C) >>> 0
    const tcBase = bridge.m.u32((sgpt + 0x9bc) >>> 0) >>> 0
    return (tcBase + Math.imul(tcIndex, 0x2c)) >>> 0
  }

  function findTcRecordWithNonZeroNoDrop(bridge: LocalKernelD2gsAdapter113c['bridge']): number {
    const sgpt = bridge.m.u32(D2COMMON_SGPT_DATATABLES_VA_113C) >>> 0
    const tcBase = bridge.m.u32((sgpt + 0x9bc) >>> 0) >>> 0
    const tcCnt = bridge.m.u32((sgpt + 0x9c0) >>> 0) | 0
    for (let i = 0; i < tcCnt; i++) {
      // D2TCExShortStrc (0x2c bytes): +0x04 nItems, +0x0c nProb (Exp), +0x10 nPicks, +0x14 nNoDrop, +0x28 pNodes
      const pTc = (tcBase + Math.imul(i, 0x2c)) >>> 0
      const nItems = bridge.m.u32((pTc + 0x04) >>> 0) | 0
      const prob = bridge.m.u32((pTc + 0x0c) >>> 0) | 0
      const picks = bridge.m.u32((pTc + 0x10) >>> 0) | 0
      const noDrop = bridge.m.u32((pTc + 0x14) >>> 0) | 0
      const pNodes = bridge.m.u32((pTc + 0x28) >>> 0) >>> 0
      if (nItems > 0 && prob > 0 && picks > 0 && noDrop >= 80 && pNodes !== 0) {
        return pTc
      }
    }
    return findTcRecordByIndex(bridge, 10)
  }

  function findEquipmentTcRecord(bridge: LocalKernelD2gsAdapter113c['bridge']): number {
    const sgpt = bridge.m.u32(D2COMMON_SGPT_DATATABLES_VA_113C) >>> 0
    const tcBase = bridge.m.u32((sgpt + 0x9bc) >>> 0) >>> 0
    const tcCnt = bridge.m.u32((sgpt + 0x9c0) >>> 0) | 0
    const itemTypesBase = bridge.m.u32((sgpt + 0xbf8) >>> 0) >>> 0
    const itemTypesCnt = bridge.m.u32((sgpt + 0xbfc) >>> 0) | 0
    for (let i = 0; i < tcCnt; i++) {
      const pTc = (tcBase + Math.imul(i, 0x2c)) >>> 0
      const nItems = bridge.m.u32((pTc + 0x04) >>> 0) | 0
      const prob = bridge.m.u32((pTc + 0x0c) >>> 0) | 0
      const picks = bridge.m.u32((pTc + 0x10) >>> 0) | 0
      const pNodes = bridge.m.u32((pTc + 0x28) >>> 0) >>> 0
      if (nItems <= 0 || prob <= 0 || picks <= 0 || pNodes === 0) continue
      let allEquipLeaves = true
      for (let j = 0; j < nItems; j++) {
        const pn = (pNodes + Math.imul(j, 0x1c)) >>> 0
        const flags = bridge.m.u8((pn + 0x0c) >>> 0)
        if ((flags & 0x04) !== 0) {
          allEquipLeaves = false
          break
        }
        const itemId = bridge.m.u16((pn + 0x08) >>> 0)
        const pItemsTxt = DATATBLS_GetItemsTxtRecordMemPort113c(bridge.m, itemId) >>> 0
        if (pItemsTxt === 0 || bridge.m.u8((pItemsTxt + 0x12a) >>> 0) !== 0) {
          allEquipLeaves = false
          break
        }
        const itype = (bridge.m.u16((pItemsTxt + 0x11e) >>> 0) << 16) >> 16
        if (itype < 0 || itype >= itemTypesCnt) {
          allEquipLeaves = false
          break
        }
        const pTypeRec = (itemTypesBase + Math.imul(itype, 0xe4)) >>> 0
        if (bridge.m.u8((pTypeRec + 0x16) >>> 0) !== 0) {
          allEquipLeaves = false
          break
        }
      }
      if (allEquipLeaves) return pTc
    }
    return findTcRecordWithNonZeroNoDrop(bridge)
  }

  function findMixedRuneTcRecord(bridge: LocalKernelD2gsAdapter113c['bridge']): number {
    const sgpt = bridge.m.u32(D2COMMON_SGPT_DATATABLES_VA_113C) >>> 0
    const tcBase = bridge.m.u32((sgpt + 0x9bc) >>> 0) >>> 0
    const tcCnt = bridge.m.u32((sgpt + 0x9c0) >>> 0) | 0
    const pureRuneTcs = new Set<number>()
    let changed = true
    let passes = 0
    while (changed && passes++ < 32) {
      changed = false
      for (let i = 0; i < tcCnt; i++) {
        if (pureRuneTcs.has(i)) continue
        const pTc = (tcBase + Math.imul(i, 0x2c)) >>> 0
        const nItems = bridge.m.u32((pTc + 0x04) >>> 0) | 0
        const pNodes = bridge.m.u32((pTc + 0x28) >>> 0) >>> 0
        if (nItems <= 0 || pNodes === 0) continue
        let allRune = true
        for (let j = 0; j < nItems; j++) {
          const pn = (pNodes + Math.imul(j, 0x1c)) >>> 0
          const flags = bridge.m.u8((pn + 0x0c) >>> 0)
          const id = bridge.m.u16((pn + 0x08) >>> 0)
          if ((flags & 0x04) !== 0) {
            if (!pureRuneTcs.has(id)) {
              allRune = false
              break
            }
          } else {
            const pt = DATATBLS_GetItemsTxtRecordMemPort113c(bridge.m, id) >>> 0
            const itype = pt !== 0 ? ((bridge.m.u16((pt + 0x11e) >>> 0) << 16) >> 16) : -1
            if (itype !== 74) {
              allRune = false
              break
            }
          }
        }
        if (allRune) {
          pureRuneTcs.add(i)
          changed = true
        }
      }
    }
    for (let i = 0; i < tcCnt; i++) {
      if (pureRuneTcs.has(i)) continue
      const pTc = (tcBase + Math.imul(i, 0x2c)) >>> 0
      const nItems = bridge.m.u32((pTc + 0x04) >>> 0) | 0
      const prob = bridge.m.u32((pTc + 0x0c) >>> 0) | 0
      const picks = bridge.m.u32((pTc + 0x10) >>> 0) | 0
      const pNodes = bridge.m.u32((pTc + 0x28) >>> 0) >>> 0
      if (prob <= 0 || picks <= 0 || nItems < 2 || pNodes === 0) continue
      let hasRuneNode = false
      let hasNonRuneNode = false
      for (let j = 0; j < nItems; j++) {
        const pn = (pNodes + Math.imul(j, 0x1c)) >>> 0
        const flags = bridge.m.u8((pn + 0x0c) >>> 0)
        const id = bridge.m.u16((pn + 0x08) >>> 0)
        if ((flags & 0x04) !== 0) {
          if (pureRuneTcs.has(id)) hasRuneNode = true
          else hasNonRuneNode = true
        } else {
          const pt = DATATBLS_GetItemsTxtRecordMemPort113c(bridge.m, id) >>> 0
          const itype = pt !== 0 ? ((bridge.m.u16((pt + 0x11e) >>> 0) << 16) >> 16) : -1
          if (itype === 74) hasRuneNode = true
          else hasNonRuneNode = true
        }
      }
      if (hasRuneNode && hasNonRuneNode) return pTc
    }
    return 0
  }

  function listUnitEvents(bridge: LocalKernelD2gsAdapter113c['bridge'], pUnit: number) {
    const out: Array<{ readonly eventType: number; readonly arg14: number; readonly arg18: number }> = []
    let pNode = bridge.m.u32((pUnit + 0xdc) >>> 0) >>> 0
    let guard = 0
    while (pNode !== 0 && guard++ < 256) {
      out.push({
        eventType: bridge.m.get(pNode, D2EventStrc.nType),
        arg14: bridge.m.get(pNode, D2EventStrc.dwArg14) >>> 0,
        arg18: bridge.m.get(pNode, D2EventStrc.dwArg18) >>> 0,
      })
      pNode = bridge.m.get(pNode, D2EventStrc.pUnitNext) >>> 0
    }
    return out
  }

  it('ctrl_pause freezes frame & character movement (emits S2C 0x15 + 0x0D) while keeping 0x6D ping and 0x15 chat live', () => {
    const { bridge, controller, capturedS2c } = bootLocalRoom()
    try {
      const players = bridge.listLivePlayersForAdmin()
      expect(players.length).toBe(1)
      const p0 = players[0]!
      const startX = p0.x
      const startY = p0.y
      const frameBefore = bridge.frame

      capturedS2c.length = 0
      controller.execute({ action: 'execute', controlId: 'ctrl_pause', enabled: true }, 5_000)
      expect(controller.isPaused).toBe(true)
      expect(capturedS2c.some((p) => p.opcode === 0x15)).toBe(true)
      expect(capturedS2c.some((p) => p.opcode === 0x0d)).toBe(true)
      expect(capturedS2c.some((p) => p.opcode === 0x26)).toBe(true)

      capturedS2c.length = 0
      const walkPkt = new Uint8Array(5)
      walkPkt[0] = 0x01
      const walkView = new DataView(walkPkt.buffer)
      walkView.setUint16(1, (startX + 6) & 0xffff, true)
      walkView.setUint16(3, (startY + 6) & 0xffff, true)
      bridge.feedC2SPacket(p0.clientId, walkPkt)

      const pingPkt = new Uint8Array(13)
      pingPkt[0] = 0x6d
      bridge.feedC2SPacket(p0.clientId, pingPkt)

      const chatMsg = 'still chatting'
      const chatPkt = new Uint8Array(3 + chatMsg.length + 2)
      chatPkt[0] = 0x15
      chatPkt[1] = 0x01
      chatPkt[2] = 0x00
      for (let i = 0; i < chatMsg.length; i++) chatPkt[3 + i] = chatMsg.charCodeAt(i)
      bridge.feedC2SPacket(p0.clientId, chatPkt)

      bridge.pumpSystemOnlyWhilePaused()

      expect(bridge.frame).toBe(frameBefore)
      expect(UNITS_GetX113c(bridge.m, p0.pPlayer) | 0).toBe(startX)
      expect(UNITS_GetY113c(bridge.m, p0.pPlayer) | 0).toBe(startY)
      expect(capturedS2c.some((p) => p.opcode === 0x15)).toBe(true)
      expect(capturedS2c.some((p) => p.opcode === 0x8f)).toBe(true)
      expect(capturedS2c.some((p) => p.opcode === 0x26)).toBe(true)

      controller.execute({ action: 'execute', controlId: 'ctrl_pause', enabled: false }, 6_000)
      expect(controller.isPaused).toBe(false)
      bridge.stepFrame()
      expect(bridge.frame).toBe(frameBefore + 1)
    } finally {
      controller.dispose()
    }
  })

  it('ctrl_kill_all kills hostile monsters with normal drops (default) and no-drop mode while protecting NPCs', () => {
    const { bridge, controller, capturedS2c } = bootLocalRoom()
    try {
      const p0 = bridge.listLivePlayersForAdmin()[0]!
      for (let i = 0; i < 6; i++) {
        bridge.createKernelMonsterInRoom({ classId: 19, x: p0.x + 3 + i, y: p0.y + 3 })
      }
      const akara = bridge.createKernelMonsterInRoom({ classId: 148, x: p0.x - 3, y: p0.y - 3 })

      capturedS2c.length = 0
      const res = controller.execute(
        {
          action: 'execute',
          controlId: 'ctrl_kill_all',
          opts: { scope: 'area', triggerDrops: true },
          enableSandbox: true,
          confirmed: true,
        },
        7_000,
      )
      bridge.stepFrame()

      expect(res.metrics?.killedCount).toBeGreaterThanOrEqual(6)
      expect(res.metrics?.triggerDrops).toBe(true)
      const akaraLive = listLiveMonsters(bridge).find((m) => m.unitId === akara.unitId)
      expect(akaraLive).toBeDefined()
      expect(akaraLive!.mode).not.toBe(0)
      expect(akaraLive!.mode).not.toBe(12)
      expect(capturedS2c.some((p) => p.opcode === 0x69)).toBe(true)

      for (let i = 0; i < 6; i++) {
        bridge.createKernelMonsterInRoom({ classId: 1, x: p0.x + 2 + i, y: p0.y - 3 })
      }
      const noDropRes = controller.execute(
        {
          action: 'execute',
          controlId: 'ctrl_kill_all',
          opts: { scope: 'area', triggerDrops: false },
          confirmed: true,
        },
        8_000,
      )
      expect(noDropRes.metrics?.killedCount).toBeGreaterThanOrEqual(6)
      expect(noDropRes.metrics?.droppedItemCount).toBe(0)
    } finally {
      controller.dispose()
    }
  })

  it('fun_gold_rain spawns genuine gld (523) ground piles with S2C 0x9C action=0x02 drop bounce', () => {
    const { bridge, controlAdapter, controller, capturedS2c } = bootLocalRoom()
    try {
      const groundBefore = controlAdapter.countGroundItemsInGame()
      capturedS2c.length = 0
      const res = controller.execute(
        {
          action: 'execute',
          controlId: 'fun_gold_rain',
          enabled: true,
          durationSec: 60,
          enableSandbox: true,
        },
        9_000,
      )
      expect(Number(res.metrics?.initialDroppedPiles)).toBeGreaterThanOrEqual(1)
      expect(controlAdapter.countGroundItemsInGame()).toBeGreaterThan(groundBefore)

      for (let i = 0; i < GOLD_RAIN_INTERVAL_TICKS + 2; i++) {
        bridge.stepFrame()
        controller.onFrameTick(bridge.frame, 9_000 + i * 40)
      }
      const drop9c = capturedS2c.filter((p) => p.opcode === 0x9c && p.bytes[1] === 0x02)
      expect(drop9c.length).toBeGreaterThanOrEqual(2)

      controller.execute({ action: 'cancel', controlId: 'fun_gold_rain' }, 10_000)
      const countAfterCancel = controlAdapter.countGroundItemsInGame()
      for (let i = 0; i < GOLD_RAIN_INTERVAL_TICKS * 2; i++) {
        bridge.stepFrame()
        controller.onFrameTick(bridge.frame, 10_000 + i * 40)
      }
      expect(controlAdapter.countGroundItemsInGame()).toBe(countAfterCancel)
    } finally {
      controller.dispose()
    }
  })

  it('fun_all_cows converts existing & newly spawned non-boss monsters to Hell Bovines (391), protects NPCs & bosses, and reverts cleanly', () => {
    const { bridge, controller, capturedS2c } = bootLocalRoom()
    try {
      const p0 = bridge.listLivePlayersForAdmin()[0]!
      const fallen = bridge.createKernelMonsterInRoom({ classId: 19, x: p0.x + 4, y: p0.y + 2 })
      const zombie = bridge.createKernelMonsterInRoom({ classId: 1, x: p0.x + 5, y: p0.y + 4 })
      const akara = bridge.createKernelMonsterInRoom({ classId: 148, x: p0.x - 4, y: p0.y - 2 })
      const andariel = bridge.createKernelMonsterInRoom({ classId: 156, x: p0.x + 8, y: p0.y + 8 })

      capturedS2c.length = 0
      const enableRes = controller.execute(
        {
          action: 'execute',
          controlId: 'fun_all_cows',
          enabled: true,
          durationSec: 120,
          enableSandbox: true,
        },
        11_000,
      )
      expect(Number(enableRes.metrics?.convertedCount)).toBeGreaterThanOrEqual(2)
      expect(capturedS2c.some((p) => p.opcode === 0x0a)).toBe(true)
      expect(capturedS2c.some((p) => p.opcode === 0xac)).toBe(true)

      const liveAfterEnable = listLiveMonsters(bridge).filter((m) => m.mode !== 0 && m.mode !== 12)
      expect(liveAfterEnable.some((m) => m.unitId === fallen.unitId)).toBe(false)
      expect(liveAfterEnable.some((m) => m.unitId === zombie.unitId)).toBe(false)
      expect(liveAfterEnable.filter((m) => m.classId === HELL_BOVINE_CLASS_ID_113C).length).toBeGreaterThanOrEqual(2)
      expect(liveAfterEnable.find((m) => m.unitId === akara.unitId)?.classId).toBe(148)
      expect(liveAfterEnable.find((m) => m.unitId === andariel.unitId)?.classId).toBe(156)

      const freshSpawn = bridge.createKernelMonsterInRoom({ classId: 0, x: p0.x + 3, y: p0.y - 4 })
      expect(bridge.m.get(freshSpawn.pMonster, D2UnitStrc.dwClassId) | 0).toBe(HELL_BOVINE_CLASS_ID_113C)

      const disableRes = controller.execute(
        { action: 'execute', controlId: 'fun_all_cows', enabled: false },
        12_000,
      )
      expect(Number(disableRes.metrics?.revertedCount)).toBeGreaterThanOrEqual(2)
      const liveAfterDisable = listLiveMonsters(bridge).filter((m) => m.mode !== 0 && m.mode !== 12)
      expect(liveAfterDisable.some((m) => m.classId === 19)).toBe(true)
      expect(liveAfterDisable.some((m) => m.classId === 1)).toBe(true)

      const postDisableSpawn = bridge.createKernelMonsterInRoom({ classId: 0, x: p0.x + 2, y: p0.y - 5 })
      expect(bridge.m.get(postDisableSpawn.pMonster, D2UnitStrc.dwClassId) | 0).toBe(0)
    } finally {
      controller.dispose()
    }
  })

  it('Phase A kernel hooks: ctrl_stop_spawn, ctrl_disable_pvp, ctrl_disable_loot, ctrl_god_mode, ctrl_clear_ground, and ctrl_recall_town', () => {
    const { bridge, controller } = bootLocalRoom({ areaId: 2 })
    try {
      const p0 = bridge.listLivePlayersForAdmin()[0]!
      const pRoom = UNITS_GetRoom113c(bridge.m, p0.pPlayer) >>> 0
      expect(DUNGEON_GetLevelIdFromRoom113c(bridge.m, pRoom)).toBe(2)

      // 1. ctrl_stop_spawn blocks REGPOP_PopulateRoomMonsters113c completely (0 packs spawned).
      controller.execute({ action: 'execute', controlId: 'ctrl_stop_spawn', enabled: true }, 1_000)
      const beforePop = listLiveMonsters(bridge).length
      REGPOP_PopulateRoomMonsters113c(bridge.m, bridge.pGame, pRoom)
      expect(listLiveMonsters(bridge).length).toBe(beforePop)
      controller.execute({ action: 'execute', controlId: 'ctrl_stop_spawn', enabled: false }, 1_010)

      // 2. ctrl_disable_pvp blocks in-flight PvP damage and C2S 0x5D hostility toggle (hostility clearing verified in town room below).
      const conn2 = bridge.connectD2gsAdapter({
        clientId: 2,
        defaultCharName: 'PvpFoe',
        defaultCharClass: 3,
      })
      bridge.stepFrame()
      bridge.stepFrame()
      const p2Info = bridge.listLivePlayersForAdmin().find((p) => p.charName === 'PvpFoe')!
      expect(p2Info).toBeDefined()
      STATLIST_SetUnitStat113c(bridge.m, p0.pPlayer, 12, 20, 0)
      STATLIST_SetUnitStat113c(bridge.m, p2Info.pPlayer, 12, 20, 0)
      const p2Uid = bridge.m.get(p2Info.pPlayer, D2UnitStrc.dwUnitId) >>> 0

      controller.execute({ action: 'execute', controlId: 'ctrl_disable_pvp', enabled: true }, 1_020)

      const pHostilePkt = bridge.m.alloc(8) >>> 0
      bridge.m.setU8(pHostilePkt, 0x5d)
      bridge.m.setU8((pHostilePkt + 1) >>> 0, 0x04)
      bridge.m.setU8((pHostilePkt + 2) >>> 0, 0xff)
      bridge.m.setU32((pHostilePkt + 3) >>> 0, p2Uid)
      const retBlocked = C2S_HandlePacket5E_PartyRelationToggle_6FCEC8E0_113c(
        bridge.m,
        bridge.pGame,
        p0.pPlayer,
        pHostilePkt,
        7,
      )
      expect(retBlocked).toBe(0)
      expect(PARTY_TestPlayerRelationFlags113c(bridge.m, p0.pPlayer, p2Info.pPlayer, 8)).toBe(0)

      // In-flight PvP damage is zeroed even with forced hit flags!
      const p2HpBefore = STATLIST_GetUnitStat113c(bridge.m, p2Info.pPlayer, 6, 0) | 0
      const pPvpDmg = bridge.m.alloc(D2DamageStrc_SIZE) >>> 0
      bridge.m.fill(pPvpDmg, D2DamageStrc_SIZE, 0)
      bridge.m.set(pPvpDmg, D2DamageStrc.dwHitFlags, 0x1001)
      bridge.m.set(pPvpDmg, D2DamageStrc.wResultFlags, 0x01)
      bridge.m.set(pPvpDmg, D2DamageStrc.dwPhysDamage, 5000)
      SUNITDMG_ApplyDamage113c(bridge.m, bridge.pGame, p0.pPlayer, p2Info.pPlayer, pPvpDmg, 0)
      expect(STATLIST_GetUnitStat113c(bridge.m, p2Info.pPlayer, 6, 0) | 0).toBe(p2HpBefore)
      controller.execute({ action: 'execute', controlId: 'ctrl_disable_pvp', enabled: false }, 1_030)
      conn2.handle.close()
      bridge.stepFrame()

      // 3. ctrl_disable_loot blocks cursor & inventory/telekinesis pickup paths without disconnect.
      const swordId = DATATBLS_GetItemIdFromItemCode113c(bridge.m, encodeFourCc('ssd')) | 0
      expect(swordId).toBeGreaterThanOrEqual(0)
      const pGroundSword = ITEMS_CreateDroppedItemAtUnit_6FC31880_113c(
        bridge.m,
        p0.pPlayer,
        bridge.pGame,
        swordId,
        2,
        0,
        0,
      ) >>> 0
      expect(pGroundSword).not.toBe(0)
      const swordUid = bridge.m.get(pGroundSword, D2UnitStrc.dwUnitId) >>> 0
      controller.execute({ action: 'execute', controlId: 'ctrl_disable_loot', enabled: true }, 1_040)

      const pReject = bridge.m.alloc(8) >>> 0
      bridge.m.setU32(pReject, 0xdeadbeef)
      ITEMS_PickupGroundItemToCursor_6FCF7160_113c(bridge.m, p0.pPlayer, bridge.pGame, swordUid, pReject)
      expect(bridge.m.u32(pReject)).toBe(0)
      expect(bridge.m.get(pGroundSword, D2UnitStrc.dwAnimMode) | 0).toBe(3)

      bridge.m.setU32(pReject, 0xdeadbeef)
      const tkRes = ITEMS_PickupGroundItemToInventoryOrEquip_6FCF6E30_113c(
        bridge.m,
        swordUid,
        bridge.pGame,
        p0.pPlayer,
        pReject,
      )
      expect(tkRes).toBe(0)
      expect(bridge.m.u32(pReject)).toBe(0)
      expect(bridge.m.get(pGroundSword, D2UnitStrc.dwAnimMode) | 0).toBe(3)

      // C2S 0x16 ground pickup packet also blocked without removing item.
      const pickup16 = new Uint8Array(13)
      pickup16[0] = 0x16
      const pv = new DataView(pickup16.buffer)
      pv.setUint32(1, UNIT_ITEM, true)
      pv.setUint32(5, swordUid, true)
      pv.setUint32(9, 0, true)
      bridge.feedC2SPacket(p0.clientId, pickup16)
      bridge.stepFrame()
      expect(listGroundItems(bridge).some((it) => it.unitId === swordUid)).toBe(true)
      controller.execute({ action: 'execute', controlId: 'ctrl_disable_loot', enabled: false }, 1_050)

      // 4. ctrl_clear_ground preserves quest items unconditionally and Unique/Set/Rune when keepValuable: true.
      const questId = DATATBLS_GetItemIdFromItemCode113c(bridge.m, encodeFourCc('box')) | 0 // Horadric Cube
      const runeId = DATATBLS_GetItemIdFromItemCode113c(bridge.m, encodeFourCc('r01')) | 0 // El Rune
      const ringId = DATATBLS_GetItemIdFromItemCode113c(bridge.m, encodeFourCc('rin')) | 0
      const pQuest = ITEMS_CreateDroppedItemAtUnit_6FC31880_113c(bridge.m, p0.pPlayer, bridge.pGame, questId, 2, 0, 0) >>> 0
      const pRune = ITEMS_CreateDroppedItemAtUnit_6FC31880_113c(bridge.m, p0.pPlayer, bridge.pGame, runeId, 2, 0, 0) >>> 0
      const pUniq = ITEMS_CreateDroppedItemAtUnit_6FC31880_113c(bridge.m, p0.pPlayer, bridge.pGame, ringId, 7, 0, 0) >>> 0
      const pSet = ITEMS_CreateDroppedItemAtUnit_6FC31880_113c(bridge.m, p0.pPlayer, bridge.pGame, ringId, 5, 0, 0) >>> 0
      expect(pQuest && pRune && pUniq && pSet).toBeTruthy()
      const questUid = bridge.m.get(pQuest, D2UnitStrc.dwUnitId) >>> 0
      const runeUid = bridge.m.get(pRune, D2UnitStrc.dwUnitId) >>> 0
      const uniqUid = bridge.m.get(pUniq, D2UnitStrc.dwUnitId) >>> 0
      const setUid = bridge.m.get(pSet, D2UnitStrc.dwUnitId) >>> 0

      const clearKeep = controller.execute(
        { action: 'execute', controlId: 'ctrl_clear_ground', opts: { keepValuable: true }, confirmed: true },
        1_060,
      )
      expect(Number(clearKeep.metrics?.clearedCount)).toBeGreaterThanOrEqual(1)
      const afterKeep = listGroundItems(bridge)
      expect(afterKeep.some((it) => it.unitId === swordUid)).toBe(false)
      expect(afterKeep.some((it) => it.unitId === questUid)).toBe(true)
      expect(afterKeep.some((it) => it.unitId === runeUid)).toBe(true)
      expect(afterKeep.some((it) => it.unitId === uniqUid)).toBe(true)
      expect(afterKeep.some((it) => it.unitId === setUid)).toBe(true)

      // With keepValuable: false -> Unique/Set/Rune cleared, Quest item STILL preserved!
      const clearAll = controller.execute(
        { action: 'execute', controlId: 'ctrl_clear_ground', opts: { keepValuable: false }, confirmed: true },
        1_070,
      )
      expect(Number(clearAll.metrics?.clearedCount)).toBeGreaterThanOrEqual(3)
      const afterAll = listGroundItems(bridge)
      expect(afterAll.some((it) => it.unitId === questUid)).toBe(true)
      expect(afterAll.some((it) => it.unitId === runeUid)).toBe(false)
      expect(afterAll.some((it) => it.unitId === uniqUid)).toBe(false)
      expect(afterAll.some((it) => it.unitId === setUid)).toBe(false)

      // 5. ctrl_god_mode blocks lethal damage AND clamps poison regen tick to >= 256 (1 HP).
      const fallen = bridge.createKernelMonsterInRoom({ classId: 19, x: p0.x + 3, y: p0.y })
      controller.execute(
        { action: 'execute', controlId: 'ctrl_god_mode', enabled: true, target: 'CtrlHero', enableSandbox: true },
        1_080,
      )
      const hpBeforeLethal = STATLIST_GetUnitStat113c(bridge.m, p0.pPlayer, 6, 0) | 0
      const pLethal = bridge.m.alloc(D2DamageStrc_SIZE) >>> 0
      bridge.m.fill(pLethal, D2DamageStrc_SIZE, 0)
      bridge.m.set(pLethal, D2DamageStrc.dwHitFlags, 0x1001)
      bridge.m.set(pLethal, D2DamageStrc.wResultFlags, 0x01)
      bridge.m.set(pLethal, D2DamageStrc.dwPhysDamage, hpBeforeLethal + 50_000)
      SUNITDMG_ApplyDamage113c(bridge.m, bridge.pGame, fallen.pMonster, p0.pPlayer, pLethal, 0)
      expect(STATLIST_GetUnitStat113c(bridge.m, p0.pPlayer, 6, 0) | 0).toBe(hpBeforeLethal)
      expect((bridge.m.get(pLethal, D2DamageStrc.wResultFlags) & 0x02)).toBe(0)

      // Simulate lethal poison tick via PLAYER_Event3_RegenTick113c -> HP stays >= 256!
      STATES_ToggleState113c(bridge.m, p0.pPlayer, 2, 1) // STATE_POISON
      STATLIST_SetUnitStat113c(bridge.m, p0.pPlayer, 6, 300, 0)
      STATLIST_SetUnitStat113c(bridge.m, p0.pPlayer, 74, -500, 0) // heavy negative regen
      PLAYER_Event3_RegenTick113c(bridge.m, bridge.pGame, p0.pPlayer)
      expect(STATLIST_GetUnitStat113c(bridge.m, p0.pPlayer, 6, 0) | 0).toBeGreaterThanOrEqual(256)
      controller.execute({ action: 'execute', controlId: 'ctrl_god_mode', enabled: false }, 1_090)

      // 6. ctrl_recall_town recalls targeted field player (Blood Moor L2) cleanly to Rogue Encampment (L1).
      const recallRes = controller.execute(
        { action: 'execute', controlId: 'ctrl_recall_town', target: 'CtrlHero' },
        1_100,
      )
      expect(recallRes.metrics?.recalledCount).toBe(1)
      const pNewRoom = UNITS_GetRoom113c(bridge.m, p0.pPlayer) >>> 0
      expect(DUNGEON_GetLevelIdFromRoom113c(bridge.m, pNewRoom)).toBe(1)
      expect(bridge.m.get(p0.pPlayer, D2UnitStrc.dwAnimMode) | 0).toBe(5) // PLRMODE_TOWN_NEUTRAL
    } finally {
      controller.dispose()
    }
  })

  it('Phase B kernel hooks: all 13 boosts (players_n, drop_rate, mf, xp, gf, rune, density, champ_ratio, mon_hp, mon_dmg, mon_spd, mon_res, alvl anti-double-add)', () => {
    const { bridge, controller } = bootLocalRoom({ areaId: 2 })
    try {
      const p0 = bridge.listLivePlayersForAdmin()[0]!
      const pRoom = UNITS_GetRoom113c(bridge.m, p0.pPlayer) >>> 0
      controller.execute({ action: 'set_sandbox', enabled: true }, 1_000)

      // 1. boost_players_n
      expect(GAME_GetEffectivePlayerCount113c(bridge.m, bridge.pGame)).toBe(1)
      controller.execute({ action: 'execute', controlId: 'boost_players_n', value: 8 }, 1_010)
      expect(GAME_GetEffectivePlayerCount113c(bridge.m, bridge.pGame)).toBe(8)
      controller.execute({ action: 'cancel', controlId: 'boost_players_n' }, 1_020)
      expect(GAME_GetEffectivePlayerCount113c(bridge.m, bridge.pGame)).toBe(1)

      // 2. boost_mf
      const baseMf = ITEMS_GetUnitAndLeaderMagicFind113c(bridge.m, p0.pPlayer) | 0
      controller.execute({ action: 'execute', controlId: 'boost_mf', value: 450, target: 'CtrlHero' }, 1_030)
      expect(ITEMS_GetUnitAndLeaderMagicFind113c(bridge.m, p0.pPlayer) | 0).toBe(baseMf + 450)
      controller.execute({ action: 'cancel', controlId: 'boost_mf' }, 1_040)
      expect(ITEMS_GetUnitAndLeaderMagicFind113c(bridge.m, p0.pPlayer) | 0).toBe(baseMf)

      // 3. boost_xp
      const xp0 = STATLIST_GetUnitStat113c(bridge.m, p0.pPlayer, 13, 0) >>> 0
      SUNITDMG_AddPlayerExperienceAndCheckLevelUp113c(bridge.m, bridge.pGame, p0.pPlayer, 100, true)
      const xpAfter1x = STATLIST_GetUnitStat113c(bridge.m, p0.pPlayer, 13, 0) >>> 0
      const delta1x = (xpAfter1x - xp0) >>> 0
      expect(delta1x).toBeGreaterThan(0)
      controller.execute({ action: 'execute', controlId: 'boost_xp', value: 5, target: 'CtrlHero' }, 1_050)
      SUNITDMG_AddPlayerExperienceAndCheckLevelUp113c(bridge.m, bridge.pGame, p0.pPlayer, 100, true)
      const xpAfter5x = STATLIST_GetUnitStat113c(bridge.m, p0.pPlayer, 13, 0) >>> 0
      expect((xpAfter5x - xpAfter1x) >>> 0).toBe(delta1x * 5)
      controller.execute({ action: 'cancel', controlId: 'boost_xp' }, 1_060)

      // 4. boost_gf
      const gldId = DATATBLS_GetItemIdFromItemCode113c(bridge.m, encodeFourCc('gld')) | 0
      const pGoldA = ITEMS_CreateDroppedItemAtUnit_6FC31880_113c(bridge.m, p0.pPlayer, bridge.pGame, gldId, 2, 0, 0) >>> 0
      STATLIST_SetUnitStat113c(bridge.m, pGoldA, 14, 100, 0)
      ITEMS_ApplyGoldFindBonus_6FC2F260_113c(bridge.m, pGoldA, p0.pPlayer)
      const gold1x = STATLIST_GetUnitStat113c(bridge.m, pGoldA, 14, 0) | 0

      controller.execute({ action: 'execute', controlId: 'boost_gf', value: 10, target: 'CtrlHero' }, 1_070)
      const pGoldB = ITEMS_CreateDroppedItemAtUnit_6FC31880_113c(bridge.m, p0.pPlayer, bridge.pGame, gldId, 2, 0, 0) >>> 0
      STATLIST_SetUnitStat113c(bridge.m, pGoldB, 14, 100, 0)
      ITEMS_ApplyGoldFindBonus_6FC2F260_113c(bridge.m, pGoldB, p0.pPlayer)
      const gold10x = STATLIST_GetUnitStat113c(bridge.m, pGoldB, 14, 0) | 0
      expect(gold10x).toBe(gold1x * 10)
      controller.execute({ action: 'cancel', controlId: 'boost_gf' }, 1_080)

      // 5. boost_drop_rate ('0-NoDrop' yields drops every time on a high-NoDrop TC)
      const pDropper = bridge.createKernelMonsterInRoom({ classId: 19, x: p0.x + 3, y: p0.y + 1 }).pMonster
      const pNoDropTc = findTcRecordWithNonZeroNoDrop(bridge)
      controller.execute({ action: 'execute', controlId: 'boost_drop_rate', value: '0-NoDrop' }, 1_090)
      let droppedZeroNoDrop = 0
      for (let t = 0; t < 12; t++) {
        const pnOut = bridge.m.alloc(4) >>> 0
        bridge.m.setU32(pnOut, 0)
        ITEMS_ChooseTreasureClassAndDrop_6FC32380_113c(
          bridge.m,
          bridge.pGame,
          pDropper,
          p0.pPlayer,
          pNoDropTc,
          0,
          0,
          0,
          0,
          pnOut,
          6,
        )
        droppedZeroNoDrop += bridge.m.u32(pnOut) | 0
      }
      expect(droppedZeroNoDrop).toBeGreaterThanOrEqual(12)
      controller.execute({ action: 'cancel', controlId: 'boost_drop_rate' }, 1_100)
      controller.execute({ action: 'execute', controlId: 'ctrl_clear_ground', opts: { keepValuable: false }, confirmed: true }, 1_105)

      // 6. boost_rune increases rune drop frequency on a mixed rune TC
      const pMixedRuneTc = findMixedRuneTcRecord(bridge)
      expect(pMixedRuneTc).not.toBe(0)
      const countRunesOverTrials = (trials: number): number => {
        bridge.m.setU32((pDropper + 0x20) >>> 0, 0x13579bdf)
        bridge.m.setU32((pDropper + 0x24) >>> 0, 0x2468ace1)
        const beforeUids = new Set(listGroundItems(bridge).map((it) => it.unitId))
        for (let t = 0; t < trials; t++) {
          ITEMS_ChooseTreasureClassAndDrop_6FC32380_113c(
            bridge.m,
            bridge.pGame,
            pDropper,
            p0.pPlayer,
            pMixedRuneTc,
            0,
            0,
            1, // bSkipNoDrop = 1
            0,
            0,
            6,
          )
        }
        const added = listGroundItems(bridge).filter((it) => !beforeUids.has(it.unitId))
        const runes = added.filter((it) => it.isRune).length
        controller.execute({ action: 'execute', controlId: 'ctrl_clear_ground', opts: { keepValuable: false }, confirmed: true }, 1_115)
        return runes
      }
      const runes1x = countRunesOverTrials(40)
      controller.execute({ action: 'execute', controlId: 'boost_rune', value: '10x' }, 1_120)
      const runes10x = countRunesOverTrials(40)
      expect(runes10x).toBeGreaterThan(runes1x)
      controller.execute({ action: 'cancel', controlId: 'boost_rune' }, 1_130)

      // 7. boost_champ_ratio increases Champion/Unique pack roll rate (return 0)
      const pMonReg = bridge.m.u32((bridge.pGame + 0xf0 + 2 * 4) >>> 0) >>> 0
      expect(pMonReg).not.toBe(0)
      const rollRareCount = (): number => {
        bridge.m.setU32((pRoom + 0x6c) >>> 0, 0xabcdef01)
        bridge.m.setU32((pRoom + 0x70) >>> 0, 0x10203040)
        bridge.m.setU8((pMonReg + 0x2c8) >>> 0, 0) // reset spawned uniques
        bridge.m.setU8((pMonReg + 0x2bc) >>> 0, 2) // uMin
        bridge.m.setU8((pMonReg + 0x2bd) >>> 0, 4) // uMax
        let rares = 0
        for (let i = 0; i < 60; i++) {
          if (MONSTER_RollPackRarityType113c(bridge.m, pMonReg, pRoom, bridge.pGame) === 0) rares++
        }
        return rares
      }
      const rare1x = rollRareCount()
      controller.execute({ action: 'execute', controlId: 'boost_champ_ratio', value: '5x' }, 1_140)
      const rare5x = rollRareCount()
      expect(rare5x).toBeGreaterThan(rare1x)
      controller.execute({ action: 'cancel', controlId: 'boost_champ_ratio' }, 1_150)

      // 8. boost_density scales monster population cleanly and respects <= 48 packs/room cap
      controller.execute({ action: 'execute', controlId: 'boost_density', value: '5x' }, 1_160)
      const beforeDense = listLiveMonsters(bridge).length
      REGPOP_PopulateRoomMonsters113c(bridge.m, bridge.pGame, pRoom)
      const afterDense = listLiveMonsters(bridge).length
      expect(afterDense).toBeGreaterThanOrEqual(beforeDense)
      expect(afterDense - beforeDense).toBeLessThanOrEqual(48 * 12)
      controller.execute({ action: 'cancel', controlId: 'boost_density' }, 1_170)

      // 9. boost_mon_hp, boost_mon_spd, boost_mon_res (live + new spawns, NPCs untouched, drift-free revert)
      const liveMon = bridge.createKernelMonsterInRoom({ classId: 19, x: p0.x + 4, y: p0.y + 2 })
      const akara = bridge.createKernelMonsterInRoom({ classId: 148, x: p0.x - 4, y: p0.y - 2 })
      const origMaxHp = STATLIST_GetUnitBaseStat113c(bridge.m, liveMon.pMonster, 7, 0) | 0
      const origAkaraHp = STATLIST_GetUnitBaseStat113c(bridge.m, akara.pMonster, 7, 0) | 0
      const origVel = STATLIST_GetUnitBaseStat113c(bridge.m, liveMon.pMonster, 0x43, 0) | 0
      const origAtk = STATLIST_GetUnitBaseStat113c(bridge.m, liveMon.pMonster, 0x44, 0) | 0
      const origFireRes = STATLIST_GetUnitBaseStat113c(bridge.m, liveMon.pMonster, 0x27, 0) | 0

      controller.execute({ action: 'execute', controlId: 'boost_mon_hp', value: 3 }, 1_200)
      expect(STATLIST_GetUnitBaseStat113c(bridge.m, liveMon.pMonster, 7, 0) | 0).toBe(origMaxHp * 3)
      expect(STATLIST_GetUnitBaseStat113c(bridge.m, akara.pMonster, 7, 0) | 0).toBe(origAkaraHp)
      controller.execute({ action: 'execute', controlId: 'boost_mon_hp', value: 5 }, 1_210)
      expect(STATLIST_GetUnitBaseStat113c(bridge.m, liveMon.pMonster, 7, 0) | 0).toBe(origMaxHp * 5)
      controller.execute({ action: 'cancel', controlId: 'boost_mon_hp' }, 1_220)
      expect(STATLIST_GetUnitBaseStat113c(bridge.m, liveMon.pMonster, 7, 0) | 0).toBe(origMaxHp)

      controller.execute({ action: 'execute', controlId: 'boost_mon_spd', value: 2 }, 1_230)
      expect(STATLIST_GetUnitBaseStat113c(bridge.m, liveMon.pMonster, 0x43, 0) | 0).toBe(origVel + 75)
      expect(STATLIST_GetUnitBaseStat113c(bridge.m, liveMon.pMonster, 0x44, 0) | 0).toBe(origAtk + 100)
      controller.execute({ action: 'execute', controlId: 'boost_mon_spd', value: 1.4 }, 1_240)
      expect(STATLIST_GetUnitBaseStat113c(bridge.m, liveMon.pMonster, 0x43, 0) | 0).toBe(origVel + 30)
      expect(STATLIST_GetUnitBaseStat113c(bridge.m, liveMon.pMonster, 0x44, 0) | 0).toBe(origAtk + 40)
      controller.execute({ action: 'cancel', controlId: 'boost_mon_spd' }, 1_250)
      expect(STATLIST_GetUnitBaseStat113c(bridge.m, liveMon.pMonster, 0x43, 0) | 0).toBe(origVel)
      expect(STATLIST_GetUnitBaseStat113c(bridge.m, liveMon.pMonster, 0x44, 0) | 0).toBe(origAtk)

      controller.execute({ action: 'execute', controlId: 'boost_mon_res', value: 40 }, 1_260)
      expect(STATLIST_GetUnitBaseStat113c(bridge.m, liveMon.pMonster, 0x27, 0) | 0).toBe(origFireRes + 40)
      controller.execute({ action: 'execute', controlId: 'boost_mon_res', value: -25 }, 1_270)
      expect(STATLIST_GetUnitBaseStat113c(bridge.m, liveMon.pMonster, 0x27, 0) | 0).toBe(origFireRes - 25)
      controller.execute({ action: 'cancel', controlId: 'boost_mon_res' }, 1_280)
      expect(STATLIST_GetUnitBaseStat113c(bridge.m, liveMon.pMonster, 0x27, 0) | 0).toBe(origFireRes)

      // 10. boost_mon_dmg scales hostile monster damage in SUNITDMG_ApplyDamage113c
      STATLIST_SetUnitStat113c(bridge.m, p0.pPlayer, 7, 200_000, 0)
      STATLIST_SetUnitStat113c(bridge.m, p0.pPlayer, 6, 200_000, 0)
      const applyMonHit = (): number => {
        const hp0 = STATLIST_GetUnitStat113c(bridge.m, p0.pPlayer, 6, 0) | 0
        const pD = bridge.m.alloc(D2DamageStrc_SIZE) >>> 0
        bridge.m.fill(pD, D2DamageStrc_SIZE, 0)
        bridge.m.set(pD, D2DamageStrc.dwHitFlags, 0x1001)
        bridge.m.set(pD, D2DamageStrc.wResultFlags, 0x01)
        bridge.m.set(pD, D2DamageStrc.dwPhysDamage, 2560)
        SUNITDMG_ApplyDamage113c(bridge.m, bridge.pGame, liveMon.pMonster, p0.pPlayer, pD, 0)
        return (hp0 - (STATLIST_GetUnitStat113c(bridge.m, p0.pPlayer, 6, 0) | 0)) | 0
      }
      const dmg1x = applyMonHit()
      expect(dmg1x).toBe(2560)
      controller.execute({ action: 'execute', controlId: 'boost_mon_dmg', value: 3 }, 1_290)
      const dmg3x = applyMonHit()
      expect(dmg3x).toBe(2560 * 3)
      controller.execute({ action: 'cancel', controlId: 'boost_mon_dmg' }, 1_300)

      // 11. boost_alvl raises new monster mlvl + anti-double-add in ITEMS_GetDropItemLevel_6FC2E5D0_113c!
      const preExisting = bridge.createKernelMonsterInRoom({ classId: 19, x: p0.x + 5, y: p0.y + 3 })
      const preMlvl = STATLIST_GetUnitStat113c(bridge.m, preExisting.pMonster, 12, 0) | 0
      controller.execute({ action: 'execute', controlId: 'boost_alvl', value: 10, opts: { all85: true } }, 1_310)
      const boostedSpawn = bridge.createKernelMonsterInRoom({ classId: 19, x: p0.x + 6, y: p0.y + 3 })
      const boostedMlvl = STATLIST_GetUnitStat113c(bridge.m, boostedSpawn.pMonster, 12, 0) | 0
      expect(boostedMlvl).toBe(95) // floor 85 + 10
      // Drop ilvl from newly spawned boosted monster MUST NOT double-add +10 (stays 95, NOT 99)!
      expect(ITEMS_GetDropItemLevel_6FC2E5D0_113c(bridge.m, bridge.pGame, boostedSpawn.pMonster)).toBe(95)
      // Drop ilvl from pre-existing monster DOES receive floor 85 + 10 = 95!
      expect(preMlvl).toBeLessThan(85)
      expect(ITEMS_GetDropItemLevel_6FC2E5D0_113c(bridge.m, bridge.pGame, preExisting.pMonster)).toBe(95)
      controller.execute({ action: 'cancel', controlId: 'boost_alvl' }, 1_320)
    } finally {
      controller.dispose()
    }
  })

  it('Phase C Loot kernel hooks: fun_all_unique (dupes/ignoreTc), fun_all_set, fun_all_runes, fun_all_gems, fun_charms_jewels, fun_potion_flood, fun_loot_pinata', () => {
    const { bridge, controller } = bootLocalRoom({ areaId: 2 })
    try {
      const p0 = bridge.listLivePlayersForAdmin()[0]!
      controller.execute({ action: 'set_sandbox', enabled: true }, 1_000)
      controller.execute({ action: 'execute', controlId: 'boost_drop_rate', value: '0-NoDrop' }, 1_005)
      const pDropper = bridge.createKernelMonsterInRoom({ classId: 19, x: p0.x + 3, y: p0.y + 2 }).pMonster
      const pEquipTc = findEquipmentTcRecord(bridge)

      const runDrops = (trials: number) => {
        const before = new Set(listGroundItems(bridge).map((it) => it.unitId))
        for (let i = 0; i < trials; i++) {
          ITEMS_ChooseTreasureClassAndDrop_6FC32380_113c(
            bridge.m,
            bridge.pGame,
            pDropper,
            p0.pPlayer,
            pEquipTc,
            0,
            0,
            1,
            0,
            0,
            6,
          )
        }
        const added = listGroundItems(bridge).filter((it) => !before.has(it.unitId))
        controller.execute({ action: 'execute', controlId: 'ctrl_clear_ground', opts: { keepValuable: false }, confirmed: true }, 1_009)
        return added
      }

      // 1. fun_all_unique: allowDupes:false enforces stock per-game unique dedup (downgrades 2nd to Rare),
      //    while allowDupes:true lets the EXACT same Unique item index drop twice without downgrading!
      STATLIST_SetUnitStat113c(bridge.m, pDropper, 12, 20, 0)
      const capId = DATATBLS_GetItemIdFromItemCode113c(bridge.m, encodeFourCc('cap')) | 0
      controller.execute(
        {
          action: 'execute',
          controlId: 'fun_all_unique',
          enabled: true,
          opts: { allowDupes: false, ignoreTc: false },
          confirmed: true,
        },
        1_008,
      )
      const pCapFirst = ITEMS_CreateDroppedItemAtUnit_6FC31880_113c(bridge.m, pDropper, bridge.pGame, capId, 7, 0, 0) >>> 0
      const pCapDupBlocked = ITEMS_CreateDroppedItemAtUnit_6FC31880_113c(bridge.m, pDropper, bridge.pGame, capId, 7, 0, 0) >>> 0
      expect(pCapFirst).toBeGreaterThan(0)
      expect(pCapDupBlocked).toBeGreaterThan(0)
      expect(ITEMS_GetItemQuality113c(bridge.m, pCapFirst) | 0).toBe(7)
      expect(ITEMS_GetItemQuality113c(bridge.m, pCapDupBlocked) | 0).toBe(6) // failed unique -> Rare
      const capUniqueIdx = ITEMS_GetItemCell113c(bridge.m, pCapFirst) | 0
      expect(capUniqueIdx).toBeGreaterThanOrEqual(0)

      controller.execute(
        {
          action: 'execute',
          controlId: 'fun_all_unique',
          enabled: true,
          opts: { allowDupes: true, ignoreTc: true },
          confirmed: true,
        },
        1_010,
      )
      const pCapDupAllowed1 = ITEMS_CreateDroppedItemAtUnit_6FC31880_113c(bridge.m, pDropper, bridge.pGame, capId, 7, 0, 0) >>> 0
      const pCapDupAllowed2 = ITEMS_CreateDroppedItemAtUnit_6FC31880_113c(bridge.m, pDropper, bridge.pGame, capId, 7, 0, 0) >>> 0
      expect(pCapDupAllowed1).toBeGreaterThan(0)
      expect(pCapDupAllowed2).toBeGreaterThan(0)
      expect(ITEMS_GetItemQuality113c(bridge.m, pCapDupAllowed1) | 0).toBe(7)
      expect(ITEMS_GetItemQuality113c(bridge.m, pCapDupAllowed2) | 0).toBe(7)
      expect(ITEMS_GetItemCell113c(bridge.m, pCapDupAllowed1) | 0).toBe(capUniqueIdx)
      expect(ITEMS_GetItemCell113c(bridge.m, pCapDupAllowed2) | 0).toBe(capUniqueIdx)
      controller.execute({ action: 'execute', controlId: 'ctrl_clear_ground', opts: { keepValuable: false }, confirmed: true }, 1_012)

      const uniqDrops = runDrops(10)
      expect(uniqDrops.length).toBeGreaterThan(0)
      const equipUniq = uniqDrops.filter((d) => d.quality === 7)
      expect(equipUniq.length).toBeGreaterThan(0)

      // 2. fun_all_set (cancels fun_all_unique) spawns real Sets (quality 5) even in Act 1 Normal!
      controller.execute({ action: 'execute', controlId: 'fun_all_set', enabled: true }, 1_020)
      const setDrops = runDrops(10)
      expect(setDrops.some((d) => d.quality === 5)).toBe(true)
      controller.execute({ action: 'cancel', controlId: 'fun_all_set' }, 1_025)

      // 3. fun_all_runes (all vs midhigh)
      controller.execute({ action: 'execute', controlId: 'fun_all_runes', enabled: true, opts: { pool: 'midhigh' } }, 1_030)
      const midHighRunes = runDrops(10)
      expect(midHighRunes.length).toBeGreaterThan(0)
      for (const it of midHighRunes) {
        expect(it.isRune, `expected rune, got ${it.code}`).toBe(true)
        const num = Number.parseInt(it.code.slice(1), 10)
        expect(num).toBeGreaterThanOrEqual(20)
        expect(num).toBeLessThanOrEqual(33)
      }

      // 4. fun_all_gems (perfectOnly)
      controller.execute({ action: 'execute', controlId: 'fun_all_gems', enabled: true, opts: { perfectOnly: true } }, 1_040)
      const perfectGems = runDrops(10)
      expect(perfectGems.length).toBeGreaterThan(0)
      const perfSet = new Set(['gpv', 'gpy', 'gpb', 'gpg', 'gpr', 'gpw', 'skz'])
      for (const it of perfectGems) {
        expect(perfSet.has(it.code), `expected perfect gem, got ${it.code}`).toBe(true)
      }

      // 5. fun_charms_jewels
      controller.execute({ action: 'execute', controlId: 'fun_charms_jewels', enabled: true }, 1_050)
      const cjDrops = runDrops(10)
      expect(cjDrops.length).toBeGreaterThan(0)
      const cjSet = new Set(['cm1', 'cm2', 'cm3', 'jew'])
      for (const it of cjDrops) {
        expect(cjSet.has(it.code), `expected charm/jewel, got ${it.code}`).toBe(true)
      }
      controller.execute({ action: 'cancel', controlId: 'fun_charms_jewels' }, 1_055)

      // 6. fun_potion_flood spawns 4..6 extra potions/scrolls on monster death
      controller.execute({ action: 'execute', controlId: 'fun_potion_flood', enabled: true }, 1_060)
      const beforeFlood = listGroundItems(bridge).length
      const pFloodVictim = bridge.createKernelMonsterInRoom({ classId: 19, x: p0.x + 2, y: p0.y + 2 }).pMonster
      MONSTER_DropDeathItems_6FC95900_113c(bridge.m, bridge.pGame, pFloodVictim, p0.pPlayer)
      const addedFlood = listGroundItems(bridge).length - beforeFlood
      expect(addedFlood).toBeGreaterThanOrEqual(4)
      controller.execute({ action: 'cancel', controlId: 'fun_potion_flood' }, 1_065)
      controller.execute({ action: 'execute', controlId: 'ctrl_clear_ground', opts: { keepValuable: false }, confirmed: true }, 1_066)

      // 7. fun_loot_pinata bursts drops on death capped at <= 24 per kill
      controller.execute({ action: 'execute', controlId: 'fun_loot_pinata', enabled: true, opts: { mult: '10x' } }, 1_070)
      const beforePinata = listGroundItems(bridge).length
      const pPinataVictim = bridge.createKernelMonsterInRoom({ classId: 156, x: p0.x + 4, y: p0.y + 2 }).pMonster
      MONSTER_DropTreasureOnDeath_6FC95680_113c(bridge.m, bridge.pGame, pPinataVictim, p0.pPlayer)
      const pinataAdded = listGroundItems(bridge).length - beforePinata
      expect(pinataAdded).toBeGreaterThan(1)
      expect(pinataAdded).toBeLessThanOrEqual(24)
      controller.execute({ action: 'cancel', controlId: 'fun_loot_pinata' }, 1_075)
    } finally {
      controller.dispose()
    }
  })

  it('Phase C Monsters kernel hooks: fun_polymorph, fun_all_diablos, fun_spawn_dclone, fun_drop_boss, fun_aura_chaos, fun_all_unique_mon, fun_one_hp', () => {
    const { bridge, controller, capturedS2c } = bootLocalRoom({ areaId: 2 })
    try {
      const p0 = bridge.listLivePlayersForAdmin()[0]!
      const pRoom = UNITS_GetRoom113c(bridge.m, p0.pPlayer) >>> 0
      controller.execute({ action: 'set_sandbox', enabled: true }, 1_000)

      // 1. fun_polymorph (dolls -> 216) + fun_all_diablos (243) + revert
      const m1 = bridge.createKernelMonsterInRoom({ classId: 19, x: p0.x + 3, y: p0.y + 2 })
      const m2 = bridge.createKernelMonsterInRoom({ classId: 1, x: p0.x + 4, y: p0.y + 2 })
      controller.execute(
        { action: 'execute', controlId: 'fun_polymorph', enabled: true, opts: { mob: 'dolls' }, confirmed: true },
        1_010,
      )
      expect(listLiveMonsters(bridge).filter((m) => m.classId === 216).length).toBeGreaterThanOrEqual(2)
      controller.execute({ action: 'execute', controlId: 'fun_all_diablos', enabled: true, confirmed: true }, 1_020)
      expect(listLiveMonsters(bridge).filter((m) => m.classId === 243).length).toBeGreaterThanOrEqual(2)
      controller.execute({ action: 'execute', controlId: 'fun_all_diablos', enabled: false }, 1_030)
      const afterMorphRevert = listLiveMonsters(bridge)
      expect(afterMorphRevert.some((m) => m.classId === 19 || m.classId === 1)).toBe(true)
      expect(m1.unitId).toBeGreaterThan(0)
      expect(m2.unitId).toBeGreaterThan(0)

      // 2. fun_spawn_dclone sends 40-byte S2C 0x5A event 0x12 AND replaces next SuperUnique with 333!
      capturedS2c.length = 0
      controller.execute({ action: 'execute', controlId: 'fun_spawn_dclone', confirmed: true }, 1_040)
      const pkt5a = capturedS2c.find((p) => p.opcode === 0x5a && p.bytes.byteLength === 40 && p.bytes[1] === 0x12)
      expect(pkt5a).toBeDefined()
      expect(pkt5a!.bytes[2]).toBe(0x04)

      const pSpawnedDc = MONUMOD_SpawnSuperUniqueMonsterPack_6FC451F0_113c(
        bridge.m,
        bridge.pGame,
        pRoom,
        p0.x + 5,
        p0.y + 3,
        0, // Bishibosh -> replaced with 333 Diablo Clone!
      ) >>> 0
      expect(pSpawnedDc).not.toBe(0)
      expect(bridge.m.get(pSpawnedDc, D2UnitStrc.dwClassId) | 0).toBe(UBER_DIABLO_CLASS_ID_113C)
      // Armed flag was consumed (one-shot)
      expect(getRoomControlKernelState113c(bridge.m, bridge.pGame)?.dcloneArmed ?? false).toBe(false)

      // 3. fun_drop_boss spawns boss near field player and emits S2C 0xAC
      capturedS2c.length = 0
      const dropBossRes = controller.execute(
        { action: 'execute', controlId: 'fun_drop_boss', opts: { boss: 'andariel' }, confirmed: true },
        1_050,
      )
      expect(dropBossRes.metrics?.classId).toBe(156)
      expect(listLiveMonsters(bridge).some((m) => m.unitId === dropBossRes.metrics?.unitId && m.classId === 156)).toBe(true)
      expect(capturedS2c.some((p) => p.opcode === 0xac)).toBe(true)

      // 4. fun_aura_chaos grants aura to live & new monsters, preserves natural aura boss, and reverts Event 8 + right skill cleanly
      const plainMon = bridge.createKernelMonsterInRoom({ classId: 19, x: p0.x + 2, y: p0.y - 3 })
      const naturalAuraMon = bridge.createKernelMonsterInRoom({ classId: 19, x: p0.x + 3, y: p0.y - 3 })
      MONSTER_AddSkillToUnit113c(bridge.m, 5, 98, naturalAuraMon.pMonster, 1) // natural Might (98)
      SKILLS_AssignHandSkillAndSyncAura113c(bridge.m, naturalAuraMon.pMonster, 0, 98, 0xffffffff)
      const naturalRightSkillBefore = UNITS_GetRightSkill113c(bridge.m, naturalAuraMon.pMonster) >>> 0
      expect(naturalRightSkillBefore).not.toBe(0)

      controller.execute(
        { action: 'execute', controlId: 'fun_aura_chaos', enabled: true, opts: { aura: 'fanaticism' } },
        1_060,
      )
      expect(UNITS_GetRightSkill113c(bridge.m, plainMon.pMonster) >>> 0).not.toBe(0)
      // Natural aura monster was untouched!
      expect(UNITS_GetRightSkill113c(bridge.m, naturalAuraMon.pMonster) >>> 0).toBe(naturalRightSkillBefore)

      capturedS2c.length = 0
      controller.execute({ action: 'execute', controlId: 'fun_aura_chaos', enabled: false }, 1_070)
      expect(UNITS_GetRightSkill113c(bridge.m, plainMon.pMonster) >>> 0).toBe(0)
      // Event 8 with arg14=0xffffffff removed from plainMon
      expect(listUnitEvents(bridge, plainMon.pMonster).some((e) => e.eventType === 8 && e.arg14 === 0xffffffff)).toBe(false)
      expect(capturedS2c.some((p) => p.opcode === 0xa9)).toBe(true)

      // 5. fun_one_hp sets live monsters to exact 256 (1 HP fixed-point), re-clamps post-UMod promoted Uniques, and reverts!
      const hpVictim = bridge.createKernelMonsterInRoom({ classId: 19, x: p0.x - 2, y: p0.y + 3 })
      const origVictimHp = STATLIST_GetUnitBaseStat113c(bridge.m, hpVictim.pMonster, 7, 0) | 0
      expect(origVictimHp).toBeGreaterThan(256)
      controller.execute({ action: 'execute', controlId: 'fun_one_hp', enabled: true }, 1_080)
      expect(STATLIST_GetUnitBaseStat113c(bridge.m, hpVictim.pMonster, 7, 0) | 0).toBe(256)
      expect(STATLIST_GetUnitBaseStat113c(bridge.m, hpVictim.pMonster, 6, 0) | 0).toBe(256)

      // 6. fun_all_unique_mon promotes live normal monster to Unique boss with UMods AND stays 256 HP while fun_one_hp active!
      capturedS2c.length = 0
      const promoRes = controller.execute({ action: 'execute', controlId: 'fun_all_unique_mon', enabled: true }, 1_090)
      expect(Number(promoRes.metrics?.promotedCount)).toBeGreaterThanOrEqual(1)
      expect(capturedS2c.some((p) => p.opcode === 0xac)).toBe(true)
      const pMonData = bridge.m.get(hpVictim.pMonster, D2UnitStrc.pUnitData) >>> 0
      expect((bridge.m.u8((pMonData + 0x16) >>> 0) & 0x08)).not.toBe(0) // Unique flag set
      expect(bridge.m.u8((pMonData + 0x1c) >>> 0)).not.toBe(0) // UMod assigned
      expect(STATLIST_GetUnitBaseStat113c(bridge.m, hpVictim.pMonster, 7, 0) | 0).toBe(256)

      // Disabling fun_one_hp restores HP > 256!
      controller.execute({ action: 'execute', controlId: 'fun_one_hp', enabled: false }, 1_100)
      expect(STATLIST_GetUnitBaseStat113c(bridge.m, hpVictim.pMonster, 7, 0) | 0).toBeGreaterThan(256)
    } finally {
      controller.dispose()
    }
  })

  it('Phase C World kernel hooks: fun_turbo, fun_inf_mana, fun_player_aura (sentinel Event 9 + 0xA9 revert), fun_fireworks, fun_secret_portal, fun_emote_announce, and fun_drop_boss town rejection', () => {
    const { bridge, controller, capturedS2c } = bootLocalRoom({ areaId: 1 }) // Act 1 Rogue Encampment (town)
    try {
      const p0 = bridge.listLivePlayersForAdmin()[0]!
      controller.execute({ action: 'set_sandbox', enabled: true }, 1_000)

      // 1. fun_drop_boss rejects when targeted player is in town!
      expectRoomControlError(
        () =>
          controller.execute(
            { action: 'execute', controlId: 'fun_drop_boss', opts: { boss: 'diablo' }, confirmed: true },
            1_005,
          ),
        'BAD_REQUEST',
        400,
      )

      // 1b. ctrl_disable_pvp clears genuine town hostility (flag 8) in both directions & blocks re-hostiling via C2S 0x5D!
      const townFoe = bridge.connectD2gsAdapter({
        clientId: 2,
        defaultCharName: 'TownFoe',
        defaultCharClass: 3,
      })
      bridge.stepFrame()
      bridge.stepFrame()
      const pFoe = bridge.listLivePlayersForAdmin().find((p) => p.charName === 'TownFoe')!
      STATLIST_SetUnitStat113c(bridge.m, p0.pPlayer, 12, 20, 0)
      STATLIST_SetUnitStat113c(bridge.m, pFoe.pPlayer, 12, 20, 0)
      const foeUid = bridge.m.get(pFoe.pPlayer, D2UnitStrc.dwUnitId) >>> 0
      const pHostilePkt = bridge.m.alloc(8) >>> 0
      bridge.m.setU8(pHostilePkt, 0x5d)
      bridge.m.setU8((pHostilePkt + 1) >>> 0, 0x04)
      bridge.m.setU8((pHostilePkt + 2) >>> 0, 0x01)
      bridge.m.setU32((pHostilePkt + 3) >>> 0, foeUid)
      C2S_HandlePacket5E_PartyRelationToggle_6FCEC8E0_113c(bridge.m, bridge.pGame, p0.pPlayer, pHostilePkt, 7)
      expect(PARTY_TestPlayerRelationFlags113c(bridge.m, p0.pPlayer, pFoe.pPlayer, 8)).not.toBe(0)
      const pvpTownOff = controller.execute({ action: 'execute', controlId: 'ctrl_disable_pvp', enabled: true }, 1_007)
      expect(Number(pvpTownOff.metrics?.clearedHostilePairs)).toBeGreaterThanOrEqual(1)
      expect(PARTY_TestPlayerRelationFlags113c(bridge.m, p0.pPlayer, pFoe.pPlayer, 8)).toBe(0)
      expect(PARTY_TestPlayerRelationFlags113c(bridge.m, pFoe.pPlayer, p0.pPlayer, 8)).toBe(0)
      // Attempt re-hostiling while ctrl_disable_pvp is active -> blocked cleanly!
      C2S_HandlePacket5E_PartyRelationToggle_6FCEC8E0_113c(bridge.m, bridge.pGame, p0.pPlayer, pHostilePkt, 7)
      expect(PARTY_TestPlayerRelationFlags113c(bridge.m, p0.pPlayer, pFoe.pPlayer, 8)).toBe(0)
      controller.execute({ action: 'execute', controlId: 'ctrl_disable_pvp', enabled: false }, 1_008)
      townFoe.handle.close()
      bridge.stepFrame()

      // 2. fun_turbo (+100 base FRW/FCR/IAS & clean revert)
      const frw0 = STATLIST_GetUnitBaseStat113c(bridge.m, p0.pPlayer, 96, 0) | 0
      const fcr0 = STATLIST_GetUnitBaseStat113c(bridge.m, p0.pPlayer, 105, 0) | 0
      const ias0 = STATLIST_GetUnitBaseStat113c(bridge.m, p0.pPlayer, 93, 0) | 0
      controller.execute({ action: 'execute', controlId: 'fun_turbo', enabled: true }, 1_010)
      expect(STATLIST_GetUnitBaseStat113c(bridge.m, p0.pPlayer, 96, 0) | 0).toBe(frw0 + 100)
      expect(STATLIST_GetUnitBaseStat113c(bridge.m, p0.pPlayer, 105, 0) | 0).toBe(fcr0 + 100)
      expect(STATLIST_GetUnitBaseStat113c(bridge.m, p0.pPlayer, 93, 0) | 0).toBe(ias0 + 100)
      controller.execute({ action: 'execute', controlId: 'fun_turbo', enabled: false }, 1_020)
      expect(STATLIST_GetUnitBaseStat113c(bridge.m, p0.pPlayer, 96, 0) | 0).toBe(frw0)
      expect(STATLIST_GetUnitBaseStat113c(bridge.m, p0.pPlayer, 105, 0) | 0).toBe(fcr0)
      expect(STATLIST_GetUnitBaseStat113c(bridge.m, p0.pPlayer, 93, 0) | 0).toBe(ias0)

      // 3. fun_inf_mana refills depleted mana & stamina with forced sync
      const maxMana = STATLIST_GetMaxManaFromUnit113c(bridge.m, p0.pPlayer) | 0
      const maxStam = STATLIST_GetMaxStaminaFromUnit113c(bridge.m, p0.pPlayer) | 0
      expect(maxMana).toBeGreaterThan(256)
      STATLIST_SetUnitStat113c(bridge.m, p0.pPlayer, 8, 256, 0)
      STATLIST_SetUnitStat113c(bridge.m, p0.pPlayer, 10, 256, 0)
      controller.execute({ action: 'execute', controlId: 'fun_inf_mana', enabled: true }, 1_030)
      expect(STATLIST_GetUnitStat113c(bridge.m, p0.pPlayer, 8, 0) | 0).toBe(maxMana)
      expect(STATLIST_GetUnitStat113c(bridge.m, p0.pPlayer, 10, 0) | 0).toBe(maxStam)
      // Drain again and tick -> refills automatically!
      STATLIST_SetUnitStat113c(bridge.m, p0.pPlayer, 8, 512, 0)
      bridge.stepFrame()
      controller.onFrameTick(bridge.frame, 1_070)
      expect(STATLIST_GetUnitStat113c(bridge.m, p0.pPlayer, 8, 0) | 0).toBe(maxMana)
      controller.execute({ action: 'execute', controlId: 'fun_inf_mana', enabled: false }, 1_080)

      // 4. fun_player_aura uses sentinel Event 9 tag (0x7f000000 | skillId), preserves real Runeword Event 9 (arg14=15), and emits S2C 0xA9 on revert!
      const curFrame = bridge.m.get(bridge.pGame, D2GameStrc.dwGameFrame) >>> 0
      EVENT_SetEventFull113c(bridge.m, bridge.pGame, p0.pPlayer, 9, (curFrame + 500) >>> 0, 0, 15, 120) // simulated Insight item GUID 15
      controller.execute(
        { action: 'execute', controlId: 'fun_player_aura', enabled: true, opts: { aura: 'meditation' } },
        1_090,
      )
      expect(STATLIST_GetUnitBaseStat113c(bridge.m, p0.pPlayer, 0x97, 120) | 0).toBe(15)
      const sentinelTag = (0x7f000000 | 120) >>> 0
      const eventsActive = listUnitEvents(bridge, p0.pPlayer)
      expect(eventsActive).toContainEqual({ eventType: 9, arg14: 15, arg18: 120 })
      expect(eventsActive).toContainEqual({ eventType: 9, arg14: sentinelTag, arg18: 120 })

      capturedS2c.length = 0
      controller.execute({ action: 'execute', controlId: 'fun_player_aura', enabled: false }, 1_100)
      expect(STATLIST_GetUnitBaseStat113c(bridge.m, p0.pPlayer, 0x97, 120) | 0).toBe(0)
      const eventsAfterRevert = listUnitEvents(bridge, p0.pPlayer)
      // Real item Event 9 (arg14=15) MUST survive; sentinel Event 9 MUST be gone!
      expect(eventsAfterRevert.some((e) => e.eventType === 9 && e.arg14 === 15)).toBe(true)
      expect(eventsAfterRevert.some((e) => e.eventType === 9 && e.arg14 === sentinelTag)).toBe(false)
      expect(capturedS2c.some((p) => p.opcode === 0xa9)).toBe(true)

      // 5. fun_fireworks emits S2C 0x2C code 0x02 + staggered 0x4D (#301/#48/#44) + 0x4C (#121)
      capturedS2c.length = 0
      controller.execute({ action: 'execute', controlId: 'fun_fireworks' }, 1_110)
      const soundPkt = capturedS2c.find((p) => p.opcode === 0x2c && p.bytes.byteLength === 8)
      expect(soundPkt).toBeDefined()
      expect(soundPkt!.bytes[6]! | (soundPkt!.bytes[7]! << 8)).toBe(0x02)
      const wave0 = capturedS2c.find((p) => p.opcode === 0x4d && p.bytes.byteLength === 17)
      expect(wave0).toBeDefined()
      expect(new DataView(wave0!.bytes.buffer, wave0!.bytes.byteOffset).getUint32(6, true)).toBe(301)

      for (let step = 0; step < 50; step++) {
        bridge.stepFrame()
        controller.onFrameTick(bridge.frame, 1_110 + (step + 1) * 40)
      }
      const skillIds4d = capturedS2c
        .filter((p) => p.opcode === 0x4d && p.bytes.byteLength === 17)
        .map((p) => new DataView(p.bytes.buffer, p.bytes.byteOffset).getUint32(6, true))
      expect(skillIds4d).toContain(48)
      expect(skillIds4d).toContain(44)
      const wave3 = capturedS2c.find(
        (p) =>
          p.opcode === 0x4c &&
          p.bytes.byteLength === 16 &&
          new DataView(p.bytes.buffer, p.bytes.byteOffset).getUint16(6, true) === 121,
      )
      expect(wave3).toBeDefined()

      // 6. fun_emote_announce emits purple S2C 0x26 + S2C 0x2C sound 0x02
      capturedS2c.length = 0
      controller.execute(
        { action: 'execute', controlId: 'fun_emote_announce', opts: { text: 'Celebration Time!' } },
        1_200,
      )
      expect(capturedS2c.some((p) => p.opcode === 0x26)).toBe(true)
      expect(
        capturedS2c.some((p) => p.opcode === 0x2c && (p.bytes[6]! | (p.bytes[7]! << 8)) === 0x02),
      ).toBe(true)

      // 7. fun_secret_portal opens Cow (39) in Act 1 without clobbering live Act 1 AND Uber Tristram (136) in Act 5
      const act1Before = bridge.m.u32((bridge.pGame + 0xbc) >>> 0) >>> 0
      const cowPortal = controller.execute(
        { action: 'execute', controlId: 'fun_secret_portal', opts: { portal: 'cow' } },
        1_210,
      )
      expect(cowPortal.metrics?.destLevel).toBe(39)
      expect(cowPortal.metrics?.townLevel).toBe(1)
      expect(Number(cowPortal.metrics?.portalUnitId)).toBeGreaterThan(0)
      expect(bridge.m.u32((bridge.pGame + 0xbc) >>> 0) >>> 0).toBe(act1Before)

      const uberPortal = controller.execute(
        { action: 'execute', controlId: 'fun_secret_portal', opts: { portal: 'uber_tristram' } },
        1_220,
      )
      expect(uberPortal.metrics?.destLevel).toBe(136)
      expect(uberPortal.metrics?.townLevel).toBe(109)
      expect(getRoomControlKernelState113c(bridge.m, bridge.pGame)?.uberTristramBossesArmed).toBe(true)

      // 8. ctrl_reset_all + endGame leaves zero residual kernel state
      controller.execute({ action: 'reset_all', confirmed: true }, 1_230)
      expect(getRoomControlKernelState113c(bridge.m, bridge.pGame)).toBeUndefined()
      bridge.endGame()
      expect(getRoomControlKernelState113c(bridge.m, bridge.pGame)).toBeUndefined()
    } finally {
      controller.dispose()
    }
  })

  it('regression(sandbox): rejected 400 runtime preconditions (Classic runes/charms/uber_tristram, drop_boss in town) with enableSandbox:true never latch Sandbox Mode', () => {
    // 1. Classic (!isExpansion) room rejecting expansion-only controls must leave sandbox=false and emit 0 [Sandbox] broadcasts.
    for (const cmd of [
      { action: 'execute' as const, controlId: 'fun_all_runes', enabled: true, enableSandbox: true },
      { action: 'execute' as const, controlId: 'fun_charms_jewels', enabled: true, enableSandbox: true },
      {
        action: 'execute' as const,
        controlId: 'fun_secret_portal',
        opts: { portal: 'uber_tristram' },
        enableSandbox: true,
      },
    ]) {
      const fake = createFakeBridge()
      fake.setExpansion(false)
      const ctrl = new RoomControlController(fake.bridge)
      expectRoomControlError(() => ctrl.execute(cmd, 1_000), 'BAD_REQUEST', 400)
      expect(ctrl.isSandbox).toBe(false)
      expect(fake.broadcasts.some((b) => b.message.includes('[Sandbox]'))).toBe(false)
      ctrl.dispose()
    }

    // 2. Real 1.13c town room rejecting fun_drop_boss (TARGET_IN_TOWN) with enableSandbox:true must leave sandbox=false.
    const { bridge, controller } = bootLocalRoom({ areaId: 1, difficulty: 0 })
    try {
      expectRoomControlError(
        () =>
          controller.execute(
            {
              action: 'execute',
              controlId: 'fun_drop_boss',
              opts: { boss: 'diablo' },
              confirmed: true,
              enableSandbox: true,
            },
            1_000,
          ),
        'BAD_REQUEST',
        400,
      )
      expect(controller.isSandbox).toBe(false)
    } finally {
      controller.dispose()
      bridge.endGame()
    }
  })

  it('regression(drift-spd): boost_mon_spd reverts with zero base-velocity drift on Hell high-velocity monsters (>150 base vel)', () => {
    const { bridge, controller } = bootLocalRoom({ areaId: 2, difficulty: 2 })
    try {
      controller.execute({ action: 'set_sandbox', enabled: true }, 1_000)
      const monsters = listLiveMonsters(bridge).filter(
        (m) => m.mode !== 0 && m.mode !== 12 && isHostileKillableClass113c(m.classId),
      )
      expect(monsters.length).toBeGreaterThan(0)

      const snapshotSpd = () =>
        monsters.map((m) => ({
          unitId: m.unitId,
          vel: STATLIST_GetUnitBaseStat113c(bridge.m, m.ptr, 0x43, 0) | 0,
          atk: STATLIST_GetUnitBaseStat113c(bridge.m, m.ptr, 0x44, 0) | 0,
        }))
      const baseline = snapshotSpd()
      // Confirm Hell Blood Moor naturally contains high-velocity (>150) monsters.
      expect(baseline.some((b) => b.vel > 150)).toBe(true)

      // Repeated speed slider changes hitting upper clamp (225) must restore exact original base velocity.
      for (const v of [0.5, 2.0, 0.7, 1.5, 1.0]) {
        controller.execute({ action: 'execute', controlId: 'boost_mon_spd', value: v }, 1_100)
      }
      expect(snapshotSpd()).toEqual(baseline)
    } finally {
      controller.dispose()
      bridge.endGame()
    }
  })

  it('regression(drift-res): boost_mon_res reverts with zero base-resist drift on Hell immune monsters (live & newly spawned)', () => {
    const { bridge, controller } = bootLocalRoom({ areaId: 2, difficulty: 2 })
    try {
      controller.execute({ action: 'set_sandbox', enabled: true }, 1_000)
      const resStats = [0x24, 0x25, 0x27, 0x29, 0x2b, 0x2d]
      const monsters = listLiveMonsters(bridge).filter(
        (m) => m.mode !== 0 && m.mode !== 12 && isHostileKillableClass113c(m.classId),
      )
      expect(monsters.length).toBeGreaterThan(0)

      const snapshotRes = () =>
        monsters.map((m) => ({
          unitId: m.unitId,
          res: resStats.map((s) => STATLIST_GetUnitBaseStat113c(bridge.m, m.ptr, s, 0) | 0),
        }))
      const baseline = snapshotRes()
      // Confirm Hell Blood Moor naturally contains elemental immune (>=100 res) monsters.
      expect(baseline.some((b) => b.res.some((r) => r >= 100))).toBe(true)

      // Repeated resist slider changes hitting upper clamp (150) on Hell immunes must restore exact base resists.
      for (const v of [75, -50, 50, 75, 0]) {
        controller.execute({ action: 'execute', controlId: 'boost_mon_res', value: v }, 1_200)
      }
      expect(snapshotRes()).toEqual(baseline)

      // Newly spawned Hell Fallen (stock Hell Fire Resist = 100) while boost_mon_res=+75 must also revert to 100.
      controller.execute({ action: 'execute', controlId: 'boost_mon_res', value: 75 }, 1_300)
      const access = bridge.getRoomControlBridgeAccess()
      const pPlr = bridge.listLivePlayersForAdmin()[0]!
      const pRoom = UNITS_GetRoom113c(bridge.m, pPlr.pPlayer) >>> 0
      access.ensureMonRegForArea(2)
      const pNewFallen = access.spawnMonsterInRoomRaw(pRoom, 19, pPlr.x + 6, pPlr.y, 6, 0x40) >>> 0
      expect(pNewFallen).toBeGreaterThan(0)
      expect(STATLIST_GetUnitBaseStat113c(bridge.m, pNewFallen, 0x27, 0) | 0).toBe(150)
      controller.execute({ action: 'cancel', controlId: 'boost_mon_res' }, 1_310)
      expect(STATLIST_GetUnitBaseStat113c(bridge.m, pNewFallen, 0x27, 0) | 0).toBe(100)
    } finally {
      controller.dispose()
      bridge.endGame()
    }
  })

  it('regression(uber_tristram): fun_secret_portal spawns all 3 Uber Prime Evils and prunes state when enableBattleNetEvents is true in Normal and Hell', () => {
    for (const difficulty of [0, 2] as const) {
      const seed = 0x2468ace0
      const bootstrap = resolver({ act: 1, areaId: 1, mapSeed: seed, difficulty })
      const bridge = new D2gsKernelBridge113c({
        initSeed: seed,
        objectSeed: ((seed ^ 0x9e3779b9) >>> 0) || 1,
        expansion: true,
        difficulty,
        areaId: 1,
        ...(bootstrap?.drlgBundleData !== undefined ? { drlgBundleData: bootstrap.drlgBundleData } : {}),
        resolveAreaBootstrap: resolver,
        enableBattleNetEvents: true,
      })
      bridge.connectD2gsAdapter({
        logon: {
          gameHash: seed,
          gameToken: 1,
          charClass: 1,
          versionByte: 0x0d,
          charName: 'UberProbe',
        },
        tables: bridge.tables,
      })
      bridge.stepFrame()
      bridge.stepFrame()
      const controlAdapter = createRoomControlKernelAdapter113c(bridge)
      const controller = new RoomControlController(controlAdapter)
      try {
        controller.execute({ action: 'set_sandbox', enabled: true }, 1_000)
        const portalRes = controller.execute(
          { action: 'execute', controlId: 'fun_secret_portal', opts: { portal: 'uber_tristram' } },
          1_010,
        )
        expect(portalRes.ok).toBe(true)

        const pPlr = bridge.listLivePlayersForAdmin()[0]!.pPlayer
        PLAYER_ChangeLevelOrActTransition_6FCBE170_113c(
          bridge.m as SparseMemory113c,
          pPlr,
          136,
          bridge.pGame,
          0,
        )
        bridge.stepFrame()
        bridge.stepFrame()

        const uberClasses = listLiveMonsters(bridge)
          .filter(
            (m) =>
              m.mode !== 0 &&
              m.mode !== 12 &&
              (m.classId === 704 || m.classId === 705 || m.classId === 709),
          )
          .map((m) => m.classId)
          .sort((a, b) => a - b)
        expect(uberClasses).toEqual([704, 705, 709])
        expect(getRoomControlKernelState113c(bridge.m, bridge.pGame)).toBeUndefined()
      } finally {
        controller.dispose()
        controlAdapter.dispose()
        bridge.endGame()
      }
    }
  })

  it('regression(umod-revert): boost_mon_spd and boost_mon_res preserve Unique/Champion UMod speed and resist bonuses on newly spawned and promoted bosses', () => {
    const { bridge, controller } = bootLocalRoom({ areaId: 2, difficulty: 2 })
    try {
      controller.execute({ action: 'set_sandbox', enabled: true }, 1_000)
      const access = bridge.getRoomControlBridgeAccess()
      const pPlr = bridge.listLivePlayersForAdmin()[0]!
      const pRoom = UNITS_GetRoom113c(bridge.m, pPlr.pPlayer) >>> 0
      access.ensureMonRegForArea(2)

      // 1. Baseline: spawn a Hell Fallen (19) without boosts and apply Extra Fast (6), Fire Enchanted (9), Stone Skin (28).
      const pBaseMon = access.spawnMonsterInRoomRaw(pRoom, 19, pPlr.x + 5, pPlr.y, 6, 0x40) >>> 0
      expect(pBaseMon).toBeGreaterThan(0)
      const pBaseData = bridge.m.get(pBaseMon, D2UnitStrc.pUnitData) >>> 0
      bridge.m.setU8((pBaseData + 0x16) >>> 0, 0x08)
      bridge.m.setU8((pBaseData + 0x1c) >>> 0, 6)
      bridge.m.setU8((pBaseData + 0x1d) >>> 0, 9)
      bridge.m.setU8((pBaseData + 0x1e) >>> 0, 28)
      MONUMOD_InitBossAndMinionPackUMods_6FC448A0_113c(bridge.m, 0, pRoom, bridge.pGame, pBaseMon, 0)
      const expectedVel = STATLIST_GetUnitBaseStat113c(bridge.m, pBaseMon, 0x43, 0) | 0
      const expectedPhysRes = STATLIST_GetUnitBaseStat113c(bridge.m, pBaseMon, 0x24, 0) | 0
      const expectedFireRes = STATLIST_GetUnitBaseStat113c(bridge.m, pBaseMon, 0x27, 0) | 0

      // 2. Spawn an identical Hell Fallen + UMods while boost_mon_spd=2.0 & boost_mon_res=+75 are active, then revert both.
      controller.execute({ action: 'execute', controlId: 'boost_mon_spd', value: 2.0 }, 1_010)
      controller.execute({ action: 'execute', controlId: 'boost_mon_res', value: 75 }, 1_020)

      const pBoostMon = access.spawnMonsterInRoomRaw(pRoom, 19, pPlr.x - 5, pPlr.y, 6, 0x40) >>> 0
      expect(pBoostMon).toBeGreaterThan(0)
      const pBoostData = bridge.m.get(pBoostMon, D2UnitStrc.pUnitData) >>> 0
      bridge.m.setU8((pBoostData + 0x16) >>> 0, 0x08)
      bridge.m.setU8((pBoostData + 0x1c) >>> 0, 6)
      bridge.m.setU8((pBoostData + 0x1d) >>> 0, 9)
      bridge.m.setU8((pBoostData + 0x1e) >>> 0, 28)
      MONUMOD_InitBossAndMinionPackUMods_6FC448A0_113c(bridge.m, 0, pRoom, bridge.pGame, pBoostMon, 0)

      controller.execute({ action: 'cancel', controlId: 'boost_mon_spd' }, 1_030)
      controller.execute({ action: 'cancel', controlId: 'boost_mon_res' }, 1_040)

      expect(STATLIST_GetUnitBaseStat113c(bridge.m, pBoostMon, 0x43, 0) | 0).toBe(expectedVel)
      expect(STATLIST_GetUnitBaseStat113c(bridge.m, pBoostMon, 0x24, 0) | 0).toBe(expectedPhysRes)
      expect(STATLIST_GetUnitBaseStat113c(bridge.m, pBoostMon, 0x27, 0) | 0).toBe(expectedFireRes)

      // 3. Also verify live promotion via fun_all_unique_mon while boosts are active retains UMod bonuses on revert.
      const normalBefore = listLiveMonsters(bridge).filter((m) => {
        if (m.mode === 0 || m.mode === 12 || !isHostileKillableClass113c(m.classId)) return false
        const pData = bridge.m.get(m.ptr, D2UnitStrc.pUnitData) >>> 0
        return pData !== 0 && (bridge.m.u8((pData + 0x16) >>> 0) & 0x1e) === 0
      })
      const baseVelBeforePromote = new Map<number, number>()
      for (const m of normalBefore) {
        baseVelBeforePromote.set(m.unitId, STATLIST_GetUnitBaseStat113c(bridge.m, m.ptr, 0x43, 0) | 0)
      }
      controller.execute({ action: 'execute', controlId: 'boost_mon_spd', value: 1.5 }, 1_050)
      controller.execute({ action: 'execute', controlId: 'boost_mon_res', value: 25 }, 1_060)
      controller.execute({ action: 'execute', controlId: 'fun_all_unique_mon', enabled: true }, 1_070)
      controller.execute({ action: 'cancel', controlId: 'boost_mon_spd' }, 1_080)
      controller.execute({ action: 'cancel', controlId: 'boost_mon_res' }, 1_090)

      const extraFastPromoted = normalBefore.filter((m) => {
        const pData = bridge.m.get(m.ptr, D2UnitStrc.pUnitData) >>> 0
        for (let k = 0; k < 9; k++) {
          const u = bridge.m.u8((pData + 0x1c + k) >>> 0)
          if (u === 0) break
          if (u === 6) return true
        }
        return false
      })
      expect(extraFastPromoted.length).toBeGreaterThan(0)
      for (const m of extraFastPromoted) {
        const velAfter = STATLIST_GetUnitBaseStat113c(bridge.m, m.ptr, 0x43, 0) | 0
        expect(velAfter).toBeGreaterThan(baseVelBeforePromote.get(m.unitId)!)
      }
    } finally {
      controller.dispose()
      bridge.endGame()
    }
  })
})
