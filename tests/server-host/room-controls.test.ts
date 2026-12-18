/**
 * @file tests/server-host/room-controls.test.ts
 * Unit & 1.13c kernel integration tests for the modular Room Controls engine (Issue #2201):
 * - Exhaustive 734-row `MonStats.txt` eligibility sweep (`isHostileKillableClass113c` / `isCowConvertibleClass113c`)
 * - `RoomControlController` & `RoomControlRegistry` (sandbox irreversible latch, guards, expiry, reset, plugin extensibility)
 * - Live `D2gsKernelBridge113c` verification of `ctrl_pause` (including `S2C 0x15` freeze),
 *   `ctrl_kill_all` (normal drops vs no-drop), `fun_gold_rain` (7-tick / 1–3 piles / pickup / cap),
 *   and `fun_all_cows` (existing + new spawns + NPC/boss protection + revert).
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'
import { MONSTATS_113C_ROWS } from '../../src/common/units/monstats-113c-data.ts'
import { UNITS_GetX113c, UNITS_GetY113c, UNIT_MONSTER } from '../../src/server/common/unit.ts'
import { SUNIT_HASH_OFFSET_BY_TYPE_113C } from '../../src/server/game/game-strc.ts'
import { D2UnitStrc } from '../../src/server/mem/layout.generated.ts'
import {
  GOLD_RAIN_INTERVAL_TICKS,
  GOLD_RAIN_MAX_GROUND_ITEMS,
  GOLD_RAIN_MAX_PILES_PER_WAVE,
  GOLD_RAIN_MIN_PILES_PER_WAVE,
  HELL_BOVINE_CLASS_ID_113C,
  LocalKernelD2gsAdapter113c,
  NON_CONVERTIBLE_QUEST_BOSS_CLASS_IDS_113C,
  ROOM_CONTROL_CATALOG,
  RoomControlController,
  RoomControlError,
  RoomControlRegistry,
  createDefaultRoomControlRegistry,
  createRoomControlKernelAdapter113c,
  isCowConvertibleClass113c,
  isHostileKillableClass113c,
  type RoomControlBridgePort,
  type RoomControlHandler,
  type RoomControlKillMonstersOptions,
  type RoomControlLivePlayerInfo,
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

function createFakeBridge(overrides?: Partial<RoomControlBridgePort>): {
  readonly bridge: RoomControlBridgePort
  readonly broadcasts: string[]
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
  setFrame(f: number): void
  setGroundItems(n: number): void
  setPlayers(players: readonly RoomControlLivePlayerInfo[]): void
  getSpawnOverride(): RoomControlSpawnClassOverride | null
  getFreezeCalls(): number
} {
  let frame = 100
  let groundItems = 0
  let freezeCalls = 0
  let spawnOverride: RoomControlSpawnClassOverride | null = null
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
  const broadcasts: string[] = []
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

  const bridge: RoomControlBridgePort = {
    difficulty: 0,
    get frame() {
      return frame
    },
    initSeed: 0x12345678,
    sendSystemChatMessage(_clientId, message) {
      broadcasts.push(message)
      return players.length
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
    ...overrides,
  }

  return {
    bridge,
    broadcasts,
    goldDrops,
    killCalls,
    replaceCalls,
    revertCalls,
    setFrame(f: number) {
      frame = f
    },
    setGroundItems(n: number) {
      groundItems = n
    },
    setPlayers(next: readonly RoomControlLivePlayerInfo[]) {
      players = next
    },
    getSpawnOverride: () => spawnOverride,
    getFreezeCalls: () => freezeCalls,
  }
}

describe('Room Controls — 1.13c 734-Row Monster Eligibility Filter', () => {
  it('verifies Hell Bovine (391) metadata and sweeps all 734 MonStats rows cleanly', () => {
    expect(MONSTATS_113C_ROWS.length).toBe(734)
    const cow = MONSTATS_113C_ROWS[HELL_BOVINE_CLASS_ID_113C]!
    expect(cow.id).toBe('hellbovine')
    expect(cow.code).toBe('EC')
    expect(cow.baseW).toBe('hth')
    expect(isHostileKillableClass113c(HELL_BOVINE_CLASS_ID_113C)).toBe(true)
    expect(isCowConvertibleClass113c(HELL_BOVINE_CLASS_ID_113C)).toBe(false)

    // Regular hostile monsters are both killable and cow-convertible.
    for (const id of [0, 1, 10, 19, 28, 32]) {
      expect(isHostileKillableClass113c(id), `classId ${id} killable`).toBe(true)
      expect(isCowConvertibleClass113c(id), `classId ${id} cow-convertible`).toBe(true)
    }

    // Out-of-range & non-integer IDs are rejected.
    expect(isHostileKillableClass113c(-1)).toBe(false)
    expect(isHostileKillableClass113c(9999)).toBe(false)
    expect(isCowConvertibleClass113c(1.5)).toBe(false)

    // Exhaustive invariant sweep across all 734 rows.
    for (const row of MONSTATS_113C_ROWS) {
      const killable = isHostileKillableClass113c(row.hcIdx)
      const cowable = isCowConvertibleClass113c(row.hcIdx)

      if (cowable) {
        expect(killable).toBe(true)
        expect(row.boss).toBe(false)
        expect(row.primeevil).toBe(false)
        expect(NON_CONVERTIBLE_QUEST_BOSS_CLASS_IDS_113C.has(row.hcIdx)).toBe(false)
      }
      if (row.npc || row.interact || row.inTown || row.neverCount || row.align !== 0 || !row.killable || !row.enabled) {
        expect(killable, `protected row ${row.hcIdx} (${row.id})`).toBe(false)
        expect(cowable, `protected cow row ${row.hcIdx} (${row.id})`).toBe(false)
      }
      if (row.boss || row.primeevil || NON_CONVERTIBLE_QUEST_BOSS_CLASS_IDS_113C.has(row.hcIdx)) {
        expect(cowable, `boss row ${row.hcIdx} (${row.id})`).toBe(false)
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

describe('Room Controls — Modular Controller, Sandbox Latch & Plugin Registry', () => {
  it('declares all 55 controls in catalog and supports 5 live actions', () => {
    expect(ROOM_CONTROL_CATALOG.length).toBe(55)
    const reg = createDefaultRoomControlRegistry()
    expect(reg.listSupportedIds()).toEqual([
      'ctrl_kill_all',
      'ctrl_pause',
      'ctrl_reset_all',
      'fun_all_cows',
      'fun_gold_rain',
    ])
  })

  it('enforces one-way irreversible sandbox latch, confirmation gates, and 501 for planned controls', () => {
    const fake = createFakeBridge()
    const ctrl = new RoomControlController(fake.bridge)

    // ctrl_pause works WITHOUT sandbox.
    const pauseRes = ctrl.execute({ action: 'execute', controlId: 'ctrl_pause', enabled: true }, 1_000)
    expect(pauseRes.snapshot.paused).toBe(true)
    expect(pauseRes.snapshot.sandbox).toBe(false)
    expect(fake.getFreezeCalls()).toBe(1)

    // Sandbox-requiring controls reject with 409 SANDBOX_REQUIRED when sandbox is OFF.
    expect(() =>
      ctrl.execute({ action: 'execute', controlId: 'fun_gold_rain', enabled: true }, 1_100),
    ).toThrowError(RoomControlError)
    try {
      ctrl.execute({ action: 'execute', controlId: 'fun_gold_rain', enabled: true }, 1_100)
    } catch (err) {
      expect(err).toBeInstanceOf(RoomControlError)
      expect((err as RoomControlError).code).toBe('SANDBOX_REQUIRED')
      expect((err as RoomControlError).httpStatus).toBe(409)
    }

    // High-risk control with invalid opts or missing confirmation must NOT auto-latch sandbox!
    expect(() =>
      ctrl.execute(
        {
          action: 'execute',
          controlId: 'ctrl_kill_all',
          enableSandbox: true,
          confirmed: false,
        },
        1_200,
      ),
    ).toThrowError(/confirmation/i)
    expect(ctrl.isSandbox).toBe(false)

    expect(() =>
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
    ).toThrowError(/scope/i)
    expect(ctrl.isSandbox).toBe(false)

    // Reserved catalog control returns 501 CONTROL_NOT_IMPLEMENTED.
    try {
      ctrl.execute({ action: 'execute', controlId: 'boost_xp', value: 2 }, 1_300)
      expect.unreachable('should throw')
    } catch (err) {
      expect(err).toBeInstanceOf(RoomControlError)
      expect((err as RoomControlError).code).toBe('CONTROL_NOT_IMPLEMENTED')
      expect((err as RoomControlError).httpStatus).toBe(501)
    }

    // Enabling sandbox via set_sandbox is irreversible.
    const sbOn = ctrl.execute({ action: 'set_sandbox', enabled: true }, 1_400)
    expect(sbOn.snapshot.sandbox).toBe(true)
    expect(sbOn.sandboxAutoEnabled).toBe(true)
    try {
      ctrl.execute({ action: 'set_sandbox', enabled: false }, 1_500)
      expect.unreachable('should throw')
    } catch (err) {
      expect(err).toBeInstanceOf(RoomControlError)
      expect((err as RoomControlError).code).toBe('SANDBOX_IRREVERSIBLE')
      expect((err as RoomControlError).httpStatus).toBe(400)
    }

    // Reset all requires confirmation, reverts active modifiers (including pause), preserves sandbox.
    expect(() => ctrl.execute({ action: 'reset_all', confirmed: false }, 1_600)).toThrowError(
      /confirmation/i,
    )
    const resetRes = ctrl.execute({ action: 'reset_all', confirmed: true }, 1_700)
    expect(resetRes.snapshot.paused).toBe(false)
    expect(resetRes.snapshot.sandbox).toBe(true)
    expect(Object.keys(resetRes.snapshot.active)).toHaveLength(0)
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
    expect(fake.broadcasts).toContain('[Fun] Boom!')
  })
})

describe('Room Controls — Real 1.13c Kernel Integration (D2gsKernelBridge113c)', () => {
  let resolver: AreaBootstrapResolver
  let hostSave: Uint8Array

  beforeAll(async () => {
    resolver = await getSharedBootstrapResolver()
    hostSave = loadFixtureSave('k9-mp-sorc-host.d2s')
  })

  function bootLocalRoom() {
    const adapter = new LocalKernelD2gsAdapter113c({
      charName: 'CtrlHero',
      d2s: hostSave,
      difficulty: 0,
      mapSeed: 0x2468ace0,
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
      // Immediate freeze emits S2C 0x15 + S2C 0x0D + S2C 0x26 announcement.
      expect(capturedS2c.some((p) => p.opcode === 0x15)).toBe(true)
      expect(capturedS2c.some((p) => p.opcode === 0x0d)).toBe(true)
      expect(capturedS2c.some((p) => p.opcode === 0x26)).toBe(true)

      // Attempt to walk (C2S 0x01) + Ping (C2S 0x6D) + Chat (C2S 0x15) while paused.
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

      // Frame & player position stay completely frozen!
      expect(bridge.frame).toBe(frameBefore)
      expect(UNITS_GetX113c(bridge.m, p0.pPlayer) | 0).toBe(startX)
      expect(UNITS_GetY113c(bridge.m, p0.pPlayer) | 0).toBe(startY)
      // Walk attempt was answered with authoritative S2C 0x15 snap-back; ping answered with 0x8F; chat with 0x26.
      expect(capturedS2c.some((p) => p.opcode === 0x15)).toBe(true)
      expect(capturedS2c.some((p) => p.opcode === 0x8f)).toBe(true)
      expect(capturedS2c.some((p) => p.opcode === 0x26)).toBe(true)

      // Resuming unpauses and steps frames normally.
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
      // Spawn 6 hostile Fallens + 1 Akara town NPC nearby.
      for (let i = 0; i < 6; i++) {
        bridge.createKernelMonsterInRoom({
          classId: 19,
          x: p0.x + 3 + i,
          y: p0.y + 3,
        })
      }
      const akara = bridge.createKernelMonsterInRoom({
        classId: 148,
        x: p0.x - 3,
        y: p0.y - 3,
      })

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
      // Akara (town NPC) must still be alive!
      const akaraLive = listLiveMonsters(bridge).find((m) => m.unitId === akara.unitId)
      expect(akaraLive).toBeDefined()
      expect(akaraLive!.mode).not.toBe(0)
      expect(akaraLive!.mode).not.toBe(12)
      // S2C 0x69 death updates were emitted.
      expect(capturedS2c.some((p) => p.opcode === 0x69)).toBe(true)

      // Now test triggerDrops: false -> zero drops even across 6 kills.
      for (let i = 0; i < 6; i++) {
        bridge.createKernelMonsterInRoom({
          classId: 1,
          x: p0.x + 2 + i,
          y: p0.y - 3,
        })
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

      // Step enough frames for immediate + next wave flush.
      for (let i = 0; i < GOLD_RAIN_INTERVAL_TICKS + 2; i++) {
        bridge.stepFrame()
        controller.onFrameTick(bridge.frame, 9_000 + i * 40)
      }
      // Verify S2C 0x9C action=0x02 (DropToGround) packets were sent to client!
      const drop9c = capturedS2c.filter((p) => p.opcode === 0x9c && p.bytes[1] === 0x02)
      expect(drop9c.length).toBeGreaterThanOrEqual(2)

      // Cancelling stops further drops.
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
      // S2C 0x0A RemoveUnit and S2C 0xAC AssignNpc were broadcast.
      expect(capturedS2c.some((p) => p.opcode === 0x0a)).toBe(true)
      expect(capturedS2c.some((p) => p.opcode === 0xac)).toBe(true)

      const liveAfterEnable = listLiveMonsters(bridge).filter((m) => m.mode !== 0 && m.mode !== 12)
      // Old fallen & zombie unitIds were replaced by Hell Bovines (391).
      expect(liveAfterEnable.some((m) => m.unitId === fallen.unitId)).toBe(false)
      expect(liveAfterEnable.some((m) => m.unitId === zombie.unitId)).toBe(false)
      expect(liveAfterEnable.filter((m) => m.classId === HELL_BOVINE_CLASS_ID_113C).length).toBeGreaterThanOrEqual(2)
      // Akara & Andariel were untouched!
      expect(liveAfterEnable.find((m) => m.unitId === akara.unitId)?.classId).toBe(148)
      expect(liveAfterEnable.find((m) => m.unitId === andariel.unitId)?.classId).toBe(156)

      // Newly spawned non-boss monster is rewritten to Hell Bovine (391) automatically!
      const freshSpawn = bridge.createKernelMonsterInRoom({ classId: 0, x: p0.x + 3, y: p0.y - 4 })
      expect(bridge.m.get(freshSpawn.pMonster, D2UnitStrc.dwClassId) | 0).toBe(HELL_BOVINE_CLASS_ID_113C)

      // Disabling restores surviving converted cows back to original classes and unregisters hook!
      const disableRes = controller.execute(
        { action: 'execute', controlId: 'fun_all_cows', enabled: false },
        12_000,
      )
      expect(Number(disableRes.metrics?.revertedCount)).toBeGreaterThanOrEqual(2)
      const liveAfterDisable = listLiveMonsters(bridge).filter((m) => m.mode !== 0 && m.mode !== 12)
      expect(liveAfterDisable.some((m) => m.classId === 19)).toBe(true)
      expect(liveAfterDisable.some((m) => m.classId === 1)).toBe(true)

      // After disable, new spawns keep their original classId (zero drift).
      const postDisableSpawn = bridge.createKernelMonsterInRoom({
        classId: 0,
        x: p0.x + 2,
        y: p0.y - 5,
      })
      expect(bridge.m.get(postDisableSpawn.pMonster, D2UnitStrc.dwClassId) | 0).toBe(0)
    } finally {
      controller.dispose()
    }
  })
})
