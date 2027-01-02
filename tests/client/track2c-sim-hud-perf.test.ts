import { describe, expect, it, vi } from 'vitest'
import { AutomapView } from '../../src/client/automap/automap-view.ts'
import { SoundRecords113c, type SoundVoiceBackend } from '../../src/client/audio/sound-records-113c.ts'
import {
  WebAudioSoundVoices,
  createEaxImpulseResponse113c,
} from '../../src/client/audio/sound-voices-webaudio.ts'
import { fitsInInventory, freeSpots } from '../../src/client/input/auto-loot.ts'
import { dodgeSpot, hits, threatOf } from '../../src/client/input/danger-dodge.ts'
import { PlayAssists, type PlayAssistHost } from '../../src/client/input/play-assists.ts'
import { RemoteEntityInterpolator } from '../../src/client/motion/interpolate.ts'
import { LocalMovementPredictor } from '../../src/common/path/movement-predictor.ts'
import {
  handleServerEvent,
  type SessionEventProcessorHost,
} from '../../src/client/session/session-event-processor.ts'
import {
  isLocalPlayerInTown,
  resolveCollisionLevelView,
  type SessionLevelNavigationHost,
} from '../../src/client/session/session-level-navigation.ts'
import { convertWorldItemToUiItem } from '../../src/client/ui-model/hud-item-adapter.ts'
import {
  HUD_DIRTY_FULL,
  HUD_DIRTY_NONE,
  HUD_DIRTY_TARGET,
  HUD_DIRTY_VITALS,
  HudModel,
} from '../../src/client/ui-model/hud-model.ts'
import * as combatStatsModule from '../../src/client/ui-model/combat-stats.ts'
import {
  FlatStatList,
  StatEngineDataError,
  aggregateUnit,
  evaluatePassiveCalc,
} from '../../src/client/world/stat-engine.ts'
import { HudManager } from '../../src/client/ui/hud-manager.ts'
import { syncHudPublishedState } from '../../src/client/ui/hud-world-overlays.ts'
import { buildSceneDrawables } from '../../src/client/view/unit-drawables.ts'
import { ClientUnit, type ClientUnitOverlay } from '../../src/client/world/client-unit.ts'
import { ClientWorld } from '../../src/client/world/client-world.ts'
import { D2StatId, StatList } from '../../src/client/world/stat-list.ts'
import {
  MonsterSpatialGrid,
  collectMissileStepCollisionCandidates,
  stepUnitOverlays0x6FB1C130,
} from '../../src/client/world/world-missile-stepper.ts'
import { MAX_CLIENT_MISSILES_SOFT_CAP } from '../../src/client/world/world-skill-missiles.ts'
import { UnitMap } from '../../src/client/world/world-skill-state-tables.ts'
import { scaleSoundEnvironEaxPreset113c } from '../../src/client/audio/sound-environ-113c.ts'
import { SOUND_ENVIRON_113C } from '../../src/common/audio/sound-environ-113c.ts'
import { evaluateCalc, type CalcEvalContext } from '../../src/common/data/calc-ast.ts'
import { mulDiv113c } from '../../src/common/data/mul-div-113c.ts'
import { d2Rand } from '../../src/common/drlg/light-grid.ts'
import {
  COLLIDE_MASK_INVALID,
  COLLIDE_WALL,
  COLLISION_AdaptBoundingBoxToGrid,
  COLLISION_CheckAnyCollisionForBoundingBoxRecursively,
  COLLISION_CheckCollisionMaskForBoundingBoxRecursively,
  COLLISION_CreateBoundingBox,
  COLLISION_ResetCollisionMaskForBoundingBoxRecursively,
  COLLISION_SetCollisionMaskForBoundingBoxRecursively,
} from '../../src/common/path/collision.ts'
import type { PathRoom } from '../../src/common/path/types.ts'
import { D2Rng, advanceD2SeedWords, type D2SeedState } from '../../src/common/rng/d2-rng.ts'
import {
  forEachMissileSubtileRayPoint113c,
  stepMissileSubtileRay113c,
} from '../../src/common/skills/missile-size-footprint-113c.ts'
import { uDiv100_32, resolveCharacterStatTotal } from '../../src/common/units/char-anim-speed.ts'
import { hasAnyMonsterUMods, resolveMonsterUModIds, resolveMonsterUModIdsInto } from '../../src/common/units/monster-death-fx.ts'
import { inferItemClassFromType } from '../../src/common/items/affixes.ts'
import { onlineItemDataToUiInventoryItem, resolveGroundItemDisplay } from '../../src/common/items/item-bridge.ts'
import { findPlayerPathD2Common113c } from '../../src/common/path/pathfind.ts'
import { hashPlayerSkillsAndStates } from '../../src/client/ui-model/sync/sync-fast-path.ts'
import type {
  ClientCommand,
  ItemData,
  ServerEvent,
} from '../../src/netproto/index.ts'

function makeUnit(
  unitType: 'player' | 'monster' | 'object' | 'missile' | 'item' | 'tile',
  id: number,
  x = 100,
  y = 100,
  classId = 1,
): ClientUnit {
  return new ClientUnit({
    unitType,
    id,
    classId,
    name: `${unitType}-${id}`,
    x,
    y,
    mode: 1,
    direction: 0,
    states: [],
  })
}

function makeItem(overrides: Partial<ItemData> & { id: number; code: string }): ItemData {
  return {
    id: overrides.id,
    itemId: overrides.id,
    opcode: 0x9c,
    action: overrides.action ?? 0x04,
    category: overrides.category ?? 0,
    flags: overrides.flags ?? 0x10,
    rawFlags: overrides.rawFlags ?? 0x10,
    version: 101,
    location: overrides.location ?? 0,
    container: overrides.container ?? 'inventory',
    bodyLoc: overrides.bodyLoc ?? 0,
    equippedSlot: overrides.equippedSlot ?? 0,
    gridX: overrides.gridX ?? 0,
    gridY: overrides.gridY ?? 0,
    storePage: overrides.storePage ?? 0,
    storagePage: overrides.storagePage ?? 0,
    worldX: overrides.worldX ?? 0,
    worldY: overrides.worldY ?? 0,
    x: overrides.x ?? overrides.gridX ?? 0,
    y: overrides.y ?? overrides.gridY ?? 0,
    code: overrides.code,
    rawCode: `${overrides.code} `,
    compact: overrides.compact ?? false,
    simple: overrides.simple ?? false,
    identified: overrides.identified ?? true,
    socketed: overrides.socketed ?? false,
    ethereal: overrides.ethereal ?? false,
    runeword: overrides.runeword ?? false,
    personalized: overrides.personalized ?? false,
    isEar: overrides.isEar ?? false,
    newItem: overrides.newItem ?? false,
    starterItem: overrides.starterItem ?? false,
    broken: overrides.broken ?? false,
    inSocket: overrides.inSocket ?? false,
    equipped: overrides.equipped ?? false,
    socketedChildCount: overrides.socketedChildCount ?? 0,
    usedSockets: overrides.usedSockets ?? 0,
    totalSockets: overrides.totalSockets ?? 0,
    quality: overrides.quality ?? 2,
    invWidth: overrides.invWidth ?? 1,
    invHeight: overrides.invHeight ?? 1,
    curDurability: overrides.curDurability ?? 20,
    maxDurability: overrides.maxDurability ?? 20,
    stats: overrides.stats ?? [],
    setBonusStats: overrides.setBonusStats ?? [],
    runewordStats: overrides.runewordStats ?? [],
  } as ItemData
}

function createHudFixture() {
  const world = new ClientWorld()
  const hudManager = new HudManager()
  const predictor = new LocalMovementPredictor({ initialX: 5000, initialY: 5000 })
  const automap = new AutomapView()
  const commands: ClientCommand[] = []
  const hudModel = new HudModel({
    world,
    hudManager,
    predictor,
    automap,
    onCommand: (cmd) => commands.push(cmd),
  })
  world.apply({
    type: 'UnitAssign',
    unit: {
      unitType: 0,
      id: 1,
      classId: 1, // Sorceress
      name: 'Hero',
      x: 5000,
      y: 5000,
      mode: 1,
      direction: 0,
      hp: 100,
      maxHp: 100,
      states: [],
    },
    isSelf: true,
  } as unknown as ServerEvent)
  world.self.level = 10
  world.self.stats.set(D2StatId.Level, 10)
  world.self.stats.set(D2StatId.Strength, 25)
  world.self.stats.set(D2StatId.Dexterity, 25)
  world.self.stats.set(D2StatId.Vitality, 20)
  world.self.stats.set(D2StatId.Energy, 35)
  world.self.stats.set(D2StatId.MaxHp, 100 * 256)
  world.self.stats.set(D2StatId.HitPoints, 100 * 256)
  world.self.stats.set(D2StatId.MaxMana, 120 * 256)
  world.self.stats.set(D2StatId.Mana, 120 * 256)
  world.self.life = 100
  world.self.maxLife = 100
  world.self.mana = 120
  world.self.maxMana = 120
  hudModel.syncFromWorld()
  return { world, hudManager, predictor, automap, hudModel, commands }
}

function makeRoom(subX: number, subY: number, subW: number, subH: number): PathRoom {
  const data = new Uint16Array(subW * subH)
  return {
    subX,
    subY,
    subW,
    subH,
    isTown: false,
    adjacentRooms: [],
    grid: {
      get: (x: number, y: number) => data[(y - subY) * subW + (x - subX)] ?? 0,
      set: (x: number, y: number, v: number) => {
        data[(y - subY) * subW + (x - subX)] = v & 0xffff
      },
    },
  }
}

function makeCountingAudioContext(sampleRate = 22050) {
  let gainCount = 0
  let mergerCount = 0
  let splitterCount = 0
  let sourceCount = 0
  let gainValueWrites = 0

  const makeParam = (initial = 1) => {
    let val = initial
    return {
      get value() {
        return val
      },
      set value(v: number) {
        gainValueWrites += 1
        val = v
      },
      setValueAtTime: vi.fn((v: number) => {
        val = v
      }),
      linearRampToValueAtTime: vi.fn((v: number) => {
        val = v
      }),
      cancelScheduledValues: vi.fn(),
    }
  }

  const makeNode = () => ({
    connect: vi.fn(),
    disconnect: vi.fn(),
  })

  const ctx = {
    sampleRate,
    currentTime: 0,
    state: 'running',
    destination: makeNode(),
    createGain: () => {
      gainCount += 1
      return { ...makeNode(), gain: makeParam(1) }
    },
    createChannelMerger: () => {
      mergerCount += 1
      return makeNode()
    },
    createChannelSplitter: () => {
      splitterCount += 1
      return makeNode()
    },
    createConvolver: () => ({
      ...makeNode(),
      buffer: null,
      normalize: true,
    }),
    createBuffer: (channels: number, length: number, sr: number) => {
      const chData = Array.from({ length: channels }, () => new Float32Array(length))
      return {
        numberOfChannels: channels,
        length,
        sampleRate: sr,
        duration: length / sr,
        getChannelData: (c: number) => chData[c]!,
      }
    },
    createBufferSource: () => {
      sourceCount += 1
      return {
        ...makeNode(),
        buffer: null,
        loop: false,
        playbackRate: makeParam(1),
        onended: null as null | (() => void),
        start: vi.fn(),
        stop: vi.fn(),
      }
    },
  }
  return {
    ctx: ctx as unknown as AudioContext,
    counts: () => ({ gainCount, mergerCount, splitterCount, sourceCount, gainValueWrites }),
    resetGainWrites: () => {
      gainValueWrites = 0
    },
  }
}

describe('Track 2C — S-P0-3: Zero-alloc predictor, collision & ray stepping', () => {
  it('LocalMovementPredictor scalar getters match getSnapshot() without calling it', () => {
    const pred = new LocalMovementPredictor({ initialX: 123.5, initialY: 456.25 })
    pred.setRunning(false)
    pred.setTargetDirection(17, true)
    const snap = pred.getSnapshot()
    const spy = vi.spyOn(pred, 'getSnapshot')
    expect(pred.x).toBe(snap.x)
    expect(pred.y).toBe(snap.y)
    expect(pred.isMoving).toBe(snap.moving)
    expect(pred.isRunning).toBe(snap.running)
    expect(pred.dir64).toBe(snap.dir64)
    expect(pred.targetDir64).toBe(snap.targetDir64)
    expect(spy).not.toHaveBeenCalled()
  })

  it('resolveCollisionLevelView caches per tick and avoids predictor.getSnapshot()', () => {
    const pred = new LocalMovementPredictor({ initialX: 250, initialY: 300 })
    const predSpy = vi.spyOn(pred, 'getSnapshot')
    const view = { areaId: 1, minSubX: 0, minSubY: 0, maxSubX: 500, maxSubY: 500, rooms: [] }
    const findFn = vi.fn(() => view)
    const host = {
      levelView: undefined,
      cachedCollisionView: null,
      cachedCollisionViewAreas: null,
      tickCounter: 42,
      predictor: pred,
      world: {
        areaId: 1,
        self: { x: 250, y: 300 },
        getRevealedAreaIds: () => [1],
      },
      mapService: {
        findLevelViewAtWorldSubTile: findFn,
      },
      getCandidateAreaIds: () => [1],
    } as unknown as SessionLevelNavigationHost

    expect(resolveCollisionLevelView(host)).toBe(view)
    expect(resolveCollisionLevelView(host)).toBe(view)
    expect(findFn).toHaveBeenCalledTimes(1)
    expect(isLocalPlayerInTown(host)).toBe(true)
    expect(predSpy).not.toHaveBeenCalled()
  })

  it('forEachMissileSubtileRayPoint113c matches stepMissileSubtileRay113c and honors early stop', () => {
    const cases: Array<[number, number, number, number]> = [
      [10, 10, 10, 10],
      [0, 0, 12.7, 5.3],
      [-8.2, 14.9, 6.1, -3.4],
      [100, 200, 100, 215],
      [50, 50, 31, 50],
    ]
    for (const [x0, y0, x1, y1] of cases) {
      const expected = stepMissileSubtileRay113c(x0, y0, x1, y1)
      const visited: Array<{ x: number; y: number }> = []
      forEachMissileSubtileRayPoint113c(x0, y0, x1, y1, (x, y) => {
        visited.push({ x, y })
      })
      expect(visited).toEqual(expected)
      if (expected.length > 3) {
        const stopped: Array<{ x: number; y: number }> = []
        forEachMissileSubtileRayPoint113c(x0, y0, x1, y1, (x, y) => {
          stopped.push({ x, y })
          if (stopped.length === 3) return false
          return undefined
        })
        expect(stopped).toEqual(expected.slice(0, 3))
      }
    }
  })

  it('COLLISION_Check/Set/Reset unclipped fast path matches COLLISION_AdaptBoundingBoxToGrid', () => {
    const room = makeRoom(100, 200, 32, 32)
    const inner = COLLISION_CreateBoundingBox(110, 210, 3, 3)
    expect(COLLISION_AdaptBoundingBoxToGrid(room, inner).length).toBe(1)
    expect(COLLISION_CheckAnyCollisionForBoundingBoxRecursively(room, inner, COLLIDE_WALL)).toBe(false)
    COLLISION_SetCollisionMaskForBoundingBoxRecursively(room, inner, COLLIDE_WALL)
    expect(COLLISION_CheckCollisionMaskForBoundingBoxRecursively(room, inner, COLLIDE_WALL)).toBe(COLLIDE_WALL)
    expect(COLLISION_CheckAnyCollisionForBoundingBoxRecursively(room, inner, COLLIDE_WALL)).toBe(true)
    COLLISION_ResetCollisionMaskForBoundingBoxRecursively(room, inner, COLLIDE_WALL)
    expect(COLLISION_CheckCollisionMaskForBoundingBoxRecursively(room, inner, COLLIDE_WALL)).toBe(0)
    // Out-of-bounds box still hits invalid mask when room doesn't cover edge
    const edge = { nLeft: 130, nBottom: 230, nRight: 135, nTop: 235 }
    expect(COLLISION_CheckCollisionMaskForBoundingBoxRecursively(room, edge, COLLIDE_WALL)).toBe(
      COLLIDE_MASK_INVALID,
    )
  })
})

describe('Track 2C — S-P0-4: Coalesced HUD sync, dirty gating & StatList', () => {
  it('coalesces 200 batched S2C events into a single syncFromWorld and flushes synchronously outside batch', () => {
    const { world, hudModel, hudManager, predictor, automap } = createHudFixture()
    const syncSpy = vi.spyOn(hudModel, 'syncFromWorld')
    const host = {
      world,
      hudModel,
      hudManager,
      predictor,
      automapView: automap,
      lastSyncedAreaId: world.areaId,
      pendingAreaSync: false,
      interpolator: {
        size: 0,
        removeEntity: vi.fn(),
        setEntityPosition: vi.fn(),
        startMove: vi.fn(),
        getEntityState: vi.fn(() => undefined),
      },
      commandMapper: { clearPendingMoveTarget: vi.fn(), clearPendingInteraction: vi.fn() },
      syncActiveAreaFromPlayerPosition: vi.fn(),
      drainWorldSoundRequests: vi.fn(),
      syncAudioSkillPacks: vi.fn(),
      phaseValue: 'ingame',
      environmentValue: { setTimeOfDay: vi.fn() },
      clientActLoaded: true,
      pendingPreAssignNpcEvents: [],
      pendingPreAssignPlayerEvents: [],
      audioRuntime: null,
      mapService: null,
      weatherController: null,
      questFxLight: null,
      envEffects: null,
      camera: { update: vi.fn() },
      levelView: undefined,
      isSubTileInTown: () => true,
      resolveUnitRoomLevelId: () => 1,
      resolveTargetUnitWorldPos: () => null,
      onServerEventHook: undefined,
      eventListeners: new Set(),
    } as unknown as SessionEventProcessorHost

    hudModel.beginSyncBatch()
    expect(hudModel.inSyncBatch).toBe(true)
    for (let i = 0; i < 200; i += 1) {
      handleServerEvent(host, {
        type: 'StatUpdate',
        statId: D2StatId.Strength,
        value: 25 + (i % 5),
      } as unknown as ServerEvent)
    }
    expect(syncSpy).not.toHaveBeenCalled()
    expect(hudModel.dirtyMask & HUD_DIRTY_FULL).not.toBe(0)
    hudModel.endSyncBatch()
    expect(hudModel.inSyncBatch).toBe(false)
    expect(hudModel.dirtyMask).toBe(HUD_DIRTY_NONE)
    expect(syncSpy).toHaveBeenCalledTimes(1)

    // Synchronous flush when not inside a batch
    world.apply({
      type: 'StatUpdate',
      statId: D2StatId.Dexterity,
      value: 30,
    } as unknown as ServerEvent)
    expect(syncSpy).toHaveBeenCalledTimes(2)
  })

  it('flushes pending HUD sync on togglePanel mid-batch', () => {
    const { hudModel } = createHudFixture()
    const syncSpy = vi.spyOn(hudModel, 'syncFromWorld')
    hudModel.beginSyncBatch()
    hudModel.markDirty(HUD_DIRTY_FULL)
    expect(syncSpy).not.toHaveBeenCalled()
    hudModel.togglePanel('char')
    expect(syncSpy).toHaveBeenCalledTimes(1)
    hudModel.endSyncBatch()
  })

  it('expands fast-path classification for ground ItemEvent, other-player UnitMove, non-levelup Experience, and merc/pet UnitMove', () => {
    const { world, hudModel } = createHudFixture()
    world.units.set('player:2', makeUnit('player', 2, 5010, 5010, 0))
    const merc = makeUnit('monster', 77, 5002, 5002, 271)
    world.units.set('monster:77', merc)
    world.monsters.set(77, merc)
    ;(world as any)._merc = { mercId: 77, ownerId: 1, classId: 271, lifePct: 100, isDead: false, mode: 1 }
    const pet = makeUnit('monster', 88, 5003, 5003, 363)
    world.units.set('monster:88', pet)
    world.monsters.set(88, pet)
    ;(world as any)._pets.set(88, { id: 88, ownerId: 1, classId: 363 })
    hudModel.syncFromWorld()

    // Ground-only item action
    expect(
      hudModel.isFastPathMonsterEvent({
        type: 'ItemEvent',
        action: 0x00,
        item: { location: 3, container: 'ground' },
      } as unknown as ServerEvent),
    ).toBe(true)

    // Non-self, non-party player move
    expect(
      hudModel.isFastPathMonsterEvent({
        type: 'UnitMove',
        unitType: 'player',
        id: 2,
        x: 5011,
        y: 5010,
      } as unknown as ServerEvent),
    ).toBe(true)

    // Merc & pet fast-path
    expect(
      hudModel.isFastPathMercOrPetEvent({
        type: 'UnitMove',
        unitType: 'monster',
        id: 77,
      }),
    ).toBe('merc')
    expect(
      hudModel.isFastPathMercOrPetEvent({
        type: 'UnitMode',
        unitType: 'monster',
        id: 88,
      }),
    ).toBe('pet')

    // Non-level-up Experience
    expect(
      hudModel.isFastPathVitalsEvent({
        type: 'Experience',
        amount: 50,
      } as unknown as ServerEvent),
    ).toBe(true)
    expect(HUD_DIRTY_VITALS).not.toBe(0)
  })

  it('filters syncTargetMonsterFromWorld by hoveredMonsterId', () => {
    const { world, hudModel } = createHudFixture()
    world.units.set('monster:50', makeUnit('monster', 50, 5005, 5005, 1))
    world.units.set('monster:51', makeUnit('monster', 51, 5006, 5006, 1))
    hudModel.setHoveredMonster(50)
    const innerSpy = vi.spyOn(hudModel as any, 'syncHoveredMonsterTarget')
    hudModel.syncTargetMonsterFromWorld({ type: 'UnitMove', unitType: 'monster', id: 51 } as any)
    expect(innerSpy).not.toHaveBeenCalled()
    hudModel.syncTargetMonsterFromWorld({ type: 'UnitMove', unitType: 'monster', id: 50 } as any)
    expect(innerSpy).toHaveBeenCalledTimes(1)
    hudModel.markDirty(HUD_DIRTY_TARGET, 51)
    expect(hudModel.dirtyMask & HUD_DIRTY_TARGET).toBe(0)
    hudModel.markDirty(HUD_DIRTY_TARGET, 50)
    expect(hudModel.dirtyMask & HUD_DIRTY_TARGET).toBe(HUD_DIRTY_TARGET)
  })

  it('defers computeCombatStats when char panel is closed, flushes lazily on read/open, and ignores state 121', () => {
    const { world, hudManager, hudModel } = createHudFixture()
    const computeSpy = vi.spyOn(combatStatsModule, 'computeCombatStats')
    computeSpy.mockClear()

    // Ensure char panel closed; trigger a real combat stat change
    expect(hudManager.leftPanel).not.toBe('char')
    world.self.stats.set(D2StatId.Strength, 40)
    hudModel.syncFromWorld()
    expect(computeSpy).not.toHaveBeenCalled()
    expect((hudModel as any).combatStatsDeferred).toBe(true)

    // Reading a deferred attr transparently flushes exactly once
    const dmg = hudManager.charSheet.attrs.leftSkillDmg
    expect(typeof dmg).toBe('string')
    expect(computeSpy).toHaveBeenCalledTimes(1)
    expect((hudModel as any).combatStatsDeferred).toBe(false)

    // Toggling state 121 (skilldelay) does not force a combat recompute
    computeSpy.mockClear()
    const selfStates = (world as any)._self.states as Set<number>
    selfStates.add(121)
    hudModel.syncFromWorld()
    expect(computeSpy).not.toHaveBeenCalled()
    expect((hudModel as any).combatStatsDeferred).toBe(false)
    selfStates.delete(121)
    hudModel.syncFromWorld()
    expect(computeSpy).not.toHaveBeenCalled()
    expect((hudModel as any).combatStatsDeferred).toBe(false)

    // Opening char panel flushes queued deferred stats eagerly
    world.self.stats.set(D2StatId.Dexterity, 45)
    hudModel.syncFromWorld()
    expect(computeSpy).not.toHaveBeenCalled()
    hudModel.togglePanel('char')
    expect(computeSpy).toHaveBeenCalledTimes(1)
    expect((hudModel as any).combatStatsDeferred).toBe(false)
  })

  it('StatList keeps revisions stable on no-ops, excludes stats 26/74 from combatRevision, and packs param keys', () => {
    const sl = new StatList()
    expect(sl.get(D2StatId.Strength)).toBe(0)
    sl.set(D2StatId.Strength, 10)
    const rev1 = sl.revision
    const crev1 = sl.combatRevision
    // No-op set / add(0) / delete missing
    sl.set(D2StatId.Strength, 10)
    sl.add(D2StatId.Strength, 0)
    sl.delete(999)
    expect(sl.revision).toBe(rev1)
    expect(sl.combatRevision).toBe(crev1)

    // Stats 26 (manarecovery) & 74 (hpregen) bump revision, NOT combatRevision
    sl.set(26, 5)
    expect(sl.revision).toBeGreaterThan(rev1)
    expect(sl.combatRevision).toBe(crev1)
    const rev2 = sl.revision
    sl.set(74, 3)
    expect(sl.revision).toBeGreaterThan(rev2)
    expect(sl.combatRevision).toBe(crev1)

    // Param stat packed int key round-trip
    sl.set(188, 3, 12)
    sl.set(188, 7, 0xffffffff)
    expect(sl.get(188, 12)).toBe(3)
    expect(sl.get(188, 0xffffffff)).toBe(7)
  })

  it('tracks ClientWorld.overheadUnits incrementally without scanning all units', () => {
    const world = new ClientWorld()
    const u = makeUnit('player', 9, 10, 10)
    world.units.set(u.key, u)
    expect(world.overheadUnits.size).toBe(0)
    u.overheadText = { text: 'Hello', expiresAtMs: 99999 } as any
    expect(world.overheadUnits.has(u)).toBe(true)
    u.overheadText = undefined
    expect(world.overheadUnits.size).toBe(0)
    u.overheadText = { text: 'Bye', expiresAtMs: 99999 } as any
    world.units.delete(u.key)
    expect(world.overheadUnits.size).toBe(0)
  })

  it('evicts oldest entry from uiItemCacheById with LRU cap 512 and reuses assetsLoaded + guards pointerEvents', () => {
    const { hudModel, hudManager } = createHudFixture()
    const cache = (hudModel as any).uiItemCacheById as Map<string | number, unknown>
    cache.clear()
    for (let i = 1; i <= 513; i += 1) {
      convertWorldItemToUiItem(hudModel, makeItem({ id: i, code: 'hp1' }))
      if (i === 512) {
        // Touch item 1 so it is promoted above item 2
        convertWorldItemToUiItem(hudModel, makeItem({ id: 1, code: 'hp1' }))
      }
    }
    expect(cache.size).toBe(512)
    expect(cache.has(1)).toBe(true)
    expect(cache.has(2)).toBe(false)

    // assetsLoaded object identity reused & pointerEvents write guarded
    let peWrites = 0
    let peVal = ''
    ;(hudManager as any).hudCanvas = {
      style: {
        get pointerEvents() {
          return peVal
        },
        set pointerEvents(v: string) {
          peWrites += 1
          peVal = v
        },
      },
    }
    syncHudPublishedState(hudManager)
    const firstAssets = hudManager.state.assetsLoaded
    const writesAfterFirst = peWrites
    syncHudPublishedState(hudManager)
    expect(hudManager.state.assetsLoaded).toBe(firstAssets)
    expect(peWrites).toBe(writesAfterFirst)
    // External direct write (e.g. mousemove handler) must still be reconciled back to 'none'
    peVal = 'auto'
    syncHudPublishedState(hudManager)
    expect(peVal).toBe('none')
  })
})

describe('Track 2C — S-P1-1/2/3: Spatial grid, lazy ClientUnit, UnitMap, overlays & revision caches', () => {
  it('MonsterSpatialGrid returns identical candidate order as brute-force scan across 80 monsters', () => {
    const monsters: ClientUnit[] = []
    let seed = 0x12345678
    const next = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return (seed >>> 0) / 0x100000000
    }
    for (let i = 0; i < 80; i += 1) {
      // Include deliberate equal-distance ties
      const x = i < 4 ? 102 : 90 + Math.floor(next() * 40)
      const y = i < 4 ? 100 : 90 + Math.floor(next() * 40)
      monsters.push(makeUnit('monster', i + 1, x, y, 1))
    }
    const grid = new MonsterSpatialGrid()
    for (const m of monsters) grid.insert(m)
    const out: ClientUnit[] = []
    const steps: Array<[number, number, number, number]> = [
      [100, 100, 106, 100],
      [95, 95, 128, 124],
      [125, 100, 92, 118],
    ]
    for (const [px, py, nx, ny] of steps) {
      grid.queryStepInto(px, py, nx, ny, out)
      const expected = collectMissileStepCollisionCandidates(monsters, px, py, nx, ny)
      expect(out.map((u) => u.id)).toEqual(expected.map((u) => u.id))
    }
    grid.clear()
    grid.queryStepInto(100, 100, 110, 110, out)
    expect(out.length).toBe(0)
  })

  it('MonsterSpatialGrid handles Smi negative/positive coords and n > 32 merge-sort with tie-breaking', () => {
    const monsters: ClientUnit[] = []
    for (let i = 0; i < 96; i += 1) {
      // Cluster all 96 monsters inside the same broad-phase step with deliberate distance ties
      const ring = i % 5
      const x = -200 + (ring === 0 ? 0 : ring === 1 ? 1 : ring === 2 ? -1 : ring === 3 ? 0 : 2)
      const y = 30000 + (ring === 0 ? 0 : ring === 1 ? 0 : ring === 2 ? 0 : ring === 3 ? 1 : -1)
      monsters.push(makeUnit('monster', i + 1, x, y, 1))
    }
    // Add far-away monsters near 15-bit cell wrap boundary that must NOT collide with (-200, 30000)
    monsters.push(makeUnit('monster', 200, 200, 30000, 1))
    monsters.push(makeUnit('monster', 201, -200, -30000, 1))

    const grid = new MonsterSpatialGrid()
    for (const m of monsters) grid.insert(m)
    const out: ClientUnit[] = []
    grid.queryStepInto(-200, 30000, -200, 30000, out)
    expect(out.length).toBe(96)
    const expected = collectMissileStepCollisionCandidates(monsters, -200, 30000, -200, 30000)
    expect(out.map((u) => u.id)).toEqual(expected.map((u) => u.id))
    // Verify insertion-order tie breaking for ring 0 (ids 1, 6, 11, ...)
    const ring0 = out.slice(0, 20).map((u) => u.id)
    expect(ring0).toEqual(Array.from({ length: 20 }, (_, k) => k * 5 + 1))

    // Also verify FlatStatList numeric key packing and negative/overflow fallback
    const flat = new FlatStatList()
    flat.add(0, 0, 10)
    flat.add(0, 0, 5)
    flat.add(97, 54, 1)
    flat.add(107, -3, 2)
    flat.add(-1, 7, 42)
    flat.add(70000, 3, 9)
    expect(flat.get(0, 0)).toBe(15)
    expect(flat.get(97, 54)).toBe(1)
    expect(flat.get(107, -3)).toBe(2)
    expect(flat.get(-1, 7)).toBe(42)
    expect(flat.get(70000, 3)).toBe(9)
    expect(flat.has(-1, 7)).toBe(true)
    expect(flat.has(70000, 3)).toBe(true)
    const entries = flat.entries()
    expect(entries).toContainEqual({ statId: 0, param: 0, value: 15 })
    expect(entries).toContainEqual({ statId: 97, param: 54, value: 1 })
    expect(entries).toContainEqual({ statId: 107, param: -3, value: 2 })
    expect(entries).toContainEqual({ statId: -1, param: 7, value: 42 })
    expect(entries).toContainEqual({ statId: 70000, param: 3, value: 9 })
  })

  it('ClientUnit lazily allocates collections and UnitMap tracks objects, casting, lighted & overhead units', () => {
    const missile = makeUnit('missile', 1, 10, 10, 1)
    expect(missile.hasStats).toBe(false)
    expect(missile.hasStates).toBe(false)
    expect(missile.hasSkills).toBe(false)
    expect(missile.hasQueuedPackets).toBe(false)
    expect(missile.hasDeactivatedItemIds).toBe(false)
    expect(missile.hitUnitIds).toBeUndefined()
    // Direct buildSceneDrawables on ClientUnit must NOT allocate states on empty missile,
    // and MUST preserve states on units that have them.
    const pal = makeUnit('player', 2, 10, 10, 3)
    pal.states.add(10) // FrozenArmor
    const direct = buildSceneDrawables([missile, pal], { tick: 0 })
    expect(missile.hasStates).toBe(false)
    expect(direct.overlayDrawables.some((o) => o.ownerUnitId === 2)).toBe(true)
    expect(missile.stats.get(D2StatId.Strength)).toBe(0)
    expect(missile.hasStats).toBe(true)

    const map = new UnitMap()
    const obj = makeUnit('object', 10, 20, 20, 17)
    const player = makeUnit('player', 1, 20, 20, 0)
    map.set(obj.key, obj)
    map.set(player.key, player)
    map.set(missile.key, missile)
    expect(map.objectUnits()).toEqual([obj])
    expect(map.missileCount).toBe(1)
    expect(map.lightedObjectUnits().size).toBe(0)
    expect(map.castingUnits.size).toBe(0)

    obj.objectLight = { radius: 8, r: 255, g: 200, b: 100 } as any
    expect(map.lightedObjectUnits().has(obj)).toBe(true)
    player.castState = { skillId: 36, startedAtMs: 0, endsAtMs: 400 } as any
    expect(map.castingUnits.has(player)).toBe(true)
    expect(map.activeCastOrModeUnits.has(player)).toBe(true)
    player.castState = undefined
    expect(map.castingUnits.size).toBe(0)

    map.delete(obj.key)
    map.delete(missile.key)
    expect(map.objectUnits()).toEqual([])
    expect(map.lightedObjectUnits().size).toBe(0)
    expect(map.missileCount).toBe(0)
  })

  it('caches missile row metadata, uses shared aborted marker, tracks _hasRevealedTownRoom & soft-caps decorative trails', () => {
    const world = new ClientWorld()
    expect(world.hasRevealedTownRoom).toBe(false)
    ;(world as any)._revealedRooms.add('1:10:10')
    expect(world.resolveAreaFromRevealedRooms(52, 52)).toBe(1)
    expect(world.hasRevealedTownRoom).toBe(true)

    // Aborted missile (|dx| >= 100) returns shared marker and does not insert into units
    const a1 = world.spawnMissileByKey('firebolt', 100, 100, 350, 100, { ownerType: 'player', ownerId: 1 })
    const a2 = world.spawnMissileByKey('firebolt', 100, 100, 350, 100, { ownerType: 'player', ownerId: 1 })
    expect(a1.aborted).toBe(true)
    expect(a1).toBe(a2)
    expect(world.units.missileCount).toBe(0)

    // Normal missile populates cached row metadata and leaves hitUnitIds undefined
    const m = world.spawnMissileByKey('firebolt', 100, 100, 110, 100, { ownerType: 'player', ownerId: 1 })
    expect(m.aborted).not.toBe(true)
    expect(m.cachedMissileRowsKey).toBe('firebolt')
    expect(typeof m.cachedMissileCollideType).toBe('number')
    expect(m.hitUnitIds).toBeUndefined()
    expect(MAX_CLIENT_MISSILES_SOFT_CAP).toBe(512)
  })

  it('stepUnitOverlays0x6FB1C130 keeps array reference when unchanged and compacts in place on expiry', () => {
    const world = new ClientWorld() as any
    const unit = makeUnit('player', 1, 0, 0)
    const makeOv = (id: number, maxTicks: number, loop = false): ClientUnitOverlay => ({
      overlayId: id,
      token: 'test',
      frame: 0,
      totalFrames: 10,
      animRate: 16,
      loop,
      blendMode: 0,
      yOffset: 0,
      startedAtMs: 0,
      ageTicks: 0,
      maxTicks,
      lightRadius: 0,
      lightColor: [255, 255, 255],
    })
    const arr = [makeOv(1, 5), makeOv(2, 1), makeOv(3, 5, true)]
    unit.overlays = arr

    // Tick 1: overlay 2 expires -> compacted in place (same array ref, length 2)
    stepUnitOverlays0x6FB1C130(world, unit)
    expect(unit.overlays).toBe(arr)
    expect(unit.overlays.map((o) => o.overlayId)).toEqual([1, 3])

    // Tick 2: nothing expires -> same array ref, length 2
    stepUnitOverlays0x6FB1C130(world, unit)
    expect(unit.overlays).toBe(arr)
    expect(unit.overlays.map((o) => o.overlayId)).toEqual([1, 3])

    // Chained onExpire followed by an expired overlay (must NOT duplicate expired overlay into appended)
    const chained: ClientUnitOverlay = {
      ...makeOv(10, 1),
      onExpire: [{ overlayIndex: 1, loop: false }],
    }
    const dying = makeOv(11, 1)
    const survivor = makeOv(12, 5, true)
    unit.overlays = [chained, dying, survivor]
    stepUnitOverlays0x6FB1C130(world, unit)
    expect(unit.overlays.some((o) => o.overlayId === 11)).toBe(false)
    expect(unit.overlays.some((o) => o.overlayId === 12)).toBe(true)
    expect(unit.overlays.length).toBe(2)
  })

  it('revision-cached player queries reuse cached results and invalidate on state/equip/reset', () => {
    const { world } = createHudFixture()
    const selfUnit = world.getUnit('player', 1)!
    const vel1 = world.getSelfMoveVelocityModifiers()
    const vel2 = world.getSelfMoveVelocityModifiers()
    expect(vel1).toBe(vel2)
    expect(world.isPlayerFaded(1)).toBe(false)

    // State 159 (fade) invalidates fade cache; state 101 (burst of speed) invalidates velocity cache
    selfUnit.states.add(159)
    expect(world.isPlayerFaded(1)).toBe(true)
    selfUnit.states.add(101)
    const vel3 = world.getSelfMoveVelocityModifiers()
    expect(vel3).not.toBe(vel1)

    // Set bonus stats already warm from getSelfMoveVelocityModifiers() above; stays cached until equipment/weaponSet changes
    const equipSpy = vi.spyOn(world as any, 'resolvePlayerActiveEquipment')
    const sb1 = world.resolvePlayerSetBonusStats(1)
    const sb2 = world.resolvePlayerSetBonusStats(1)
    expect(sb1).toBe(sb2)
    expect(equipSpy).toHaveBeenCalledTimes(0)
    ;((world as any)._containers.equipment as Map<number, ItemData>).set(
      1,
      makeItem({ id: 500, code: 'cap', bodyLoc: 1 }),
    )
    world.resolvePlayerSetBonusStats(1)
    expect(equipSpy).toHaveBeenCalledTimes(1)
    world.resolvePlayerSetBonusStats(1)
    expect(equipSpy).toHaveBeenCalledTimes(1)
    ;(world as any)._self.weaponSet = 1
    world.resolvePlayerSetBonusStats(1)
    expect(equipSpy).toHaveBeenCalledTimes(2)

    world.reset()
    expect(world.overheadUnits.size).toBe(0)
  })
})

describe('Track 2C — S-P1-6: WebAudio 16-channel strip pool, EAX IR & SoundRecords113c', () => {
  it('reuses pooled channel strips across >16 plays and skips redundant gain.value writes', () => {
    const { ctx, counts, resetGainWrites } = makeCountingAudioContext()
    const master = ctx.createGain()
    const buf = ctx.createBuffer(1, 1024, 22050)
    const voices = new WebAudioSoundVoices(
      () => ({ ctx, node: master }),
      () => ({ buffer: buf, sourceSampleRate: 22050 }),
    )
    voices.start(1, 10, false, 0, 0)
    const afterFirst = counts()
    expect(afterFirst.gainCount).toBeGreaterThan(1)
    expect(afterFirst.mergerCount).toBeGreaterThanOrEqual(1)

    // 40 sequential plays should NOT create any additional gain/merger/splitter nodes
    for (let v = 2; v <= 40; v += 1) {
      voices.stop(v - 1)
      voices.start(v, 10, false, 0, 0)
    }
    const after40 = counts()
    expect(after40.gainCount).toBe(afterFirst.gainCount)
    expect(after40.mergerCount).toBe(afterFirst.mergerCount)
    expect(after40.splitterCount).toBe(afterFirst.splitterCount)
    expect(after40.sourceCount).toBe(40)

    // Redundant setGains skips AudioParam.value writes
    voices.setGains(40, 0.5, 0.25)
    resetGainWrites()
    voices.setGains(40, 0.5, 0.25)
    expect(counts().gainValueWrites).toBe(0)
    voices.setGains(40, 0.6, 0.25)
    expect(counts().gainValueWrites).toBe(1)
    voices.stop(40)
  })

  it('createEaxImpulseResponse113c multiplicative recurrence matches Math.pow reference', () => {
    const { ctx } = makeCountingAudioContext(22050)
    const preset = scaleSoundEnvironEaxPreset113c(SOUND_ENVIRON_113C[4]!)
    const buf = createEaxImpulseResponse113c(ctx, preset)

    const sampleRate = 22050
    const decaySec = Math.max(0.05, Math.min(8.0, preset.eaxDecayTime > 0 ? preset.eaxDecayTime : 1.0))
    const preDelaySec = Math.max(0, Math.min(0.3, (preset.eaxReflectDelay || 0) + (preset.eaxRevDelay || 0)))
    const totalSec = Math.min(8.5, preDelaySec + decaySec)
    const length = Math.max(64, Math.round(totalSec * sampleRate))
    const preDelayFrames = Math.min(length - 1, Math.round(preDelaySec * sampleRate))
    const decayFrames = Math.max(1, length - preDelayFrames)
    const hfRatio = Math.max(0.1, Math.min(2.0, preset.eaxDecayHF > 0 ? preset.eaxDecayHF : 0.5))
    const diffusion = Math.max(0.1, Math.min(1.0, preset.eaxEnvDiff > 0 ? preset.eaxEnvDiff : 1.0))
    let seed =
      ((preset.eaxEnviron * 0x45d9f3b) ^
        (Math.round(decaySec * 1000) * 0x119de1f3) ^
        (Math.round(preDelaySec * 10000) * 0x27d4eb2d) ^
        0x6fb0cf90) >>>
      0
    const nextSample = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed / 0x80000000 - 1.0
    }
    const lpAlpha = Math.max(0.05, Math.min(0.95, hfRatio * 0.5))
    let maxDiff = 0
    for (let ch = 0; ch < 2; ch += 1) {
      const data = buf.getChannelData(ch)
      let lpState = 0
      for (let i = preDelayFrames; i < length; i += 1) {
        const t = (i - preDelayFrames) / decayFrames
        const env = Math.pow(10, -3 * t) * diffusion
        lpState = lpState + lpAlpha * (nextSample() * env - lpState)
        const d = Math.abs(data[i]! - Math.fround(lpState))
        if (d > maxDiff) maxDiff = d
      }
    }
    expect(maxDiff).toBeLessThan(1e-6)
  })

  it('SoundRecords113c compacts expired records in place and reuses freed pool slots', () => {
    const stub: SoundVoiceBackend = {
      start: vi.fn(),
      setGains: vi.fn(),
      stop: vi.fn(),
    }
    const records = SoundRecords113c.fromSounds113c({
      rng: new D2Rng(42),
      voices: stub,
      listenerPos: () => ({ x: 5000, y: 5000 }),
      sampleFacts: () => ({ kind: 'pcm', sampleRate: 22050, frames: 882, channels: 1 }), // 1 tick
    })
    const handles: number[] = []
    for (let i = 0; i < 10; i += 1) {
      const h = records.play(4, { unit: { unitType: 'monster', id: i + 1, x: 5001, y: 5001 } })
      if (h > 0) handles.push(h)
    }
    expect(handles.length).toBeGreaterThan(0)
    for (let t = 0; t < 10; t += 1) records.update()
    // Should be able to allocate again cleanly after expiry compaction
    const nextH = records.play(4, { unit: { unitType: 'monster', id: 99, x: 5001, y: 5001 } })
    expect(nextH).toBeGreaterThan(0)
  })
})

describe('Track 2C — S-P2-1/4/5/6: Math, BigInt-free LCG, AST caches & assists', () => {
  it('uDiv100_32 and mulDiv113c are bit-identical to BigInt reference across edge cases', () => {
    const uEdges = [0, 1, 99, 100, 101, 255, 65535, 0x7fffffff, 0x80000000, 0xfffffffe, 0xffffffff, -1, -100]
    for (const x of uEdges) {
      const expected = Number(BigInt(x >>> 0) / 100n) | 0
      expect(uDiv100_32(x)).toBe(expected)
    }

    const refMulDiv113c = (factor: number, value: number, divisor: number): number => {
      const eax = factor | 0
      const edx = value | 0
      const ecx = divisor | 0
      if (ecx === 0) return 0
      const wide = (x: number, y: number, z: number) =>
        Number(BigInt.asIntN(32, (BigInt(x) * BigInt(y)) / BigInt(z)))
      if (edx > 0x100000) return ecx > edx >> 4 ? wide(edx, eax, ecx) : Math.imul(Math.trunc(edx / ecx), eax)
      if (eax > 0x10000) return ecx > eax >> 4 ? wide(edx, eax, ecx) : Math.imul(Math.trunc(eax / ecx), edx)
      return Math.trunc(Math.imul(edx, eax) / ecx) | 0
    }
    const mdEdges = [0, 1, -1, 100, -100, 0x10001, 0x100001, 0x7fffffff, -0x80000000, 0x40000000, -0x40000000, 999999937, -999999937, 0x3fffffff]
    for (const a of mdEdges) {
      for (const b of mdEdges) {
        for (const c of [0, 1, -1, 2, -3, 100, 0x20000, 0x7fffffff, -0x80000000]) {
          expect(mulDiv113c(a, b, c)).toBe(refMulDiv113c(a, b, c))
        }
      }
    }
  })

  it('advanceD2SeedWords, D2Rng, and d2Rand are bit-identical to BigInt LCG across 10,000 steps', () => {
    const initSeeds: Array<[number, number]> = [
      [0, 0],
      [1, 666],
      [0xffffffff, 0xffffffff],
      [0xdeadbeef, 0x12345678],
      [0x80000000, 0x7fffffff],
    ]
    for (const [lo0, hi0] of initSeeds) {
      const state: D2SeedState = { lo: lo0, hi: hi0 }
      const d2RandSeed = { lo: lo0, hi: hi0 }
      const rng = new D2Rng(lo0, hi0)
      let refLo = BigInt(lo0 >>> 0)
      let refHi = BigInt(hi0 >>> 0)
      const steps = lo0 === 1 ? 10_000 : 250
      for (let i = 0; i < steps; i += 1) {
        const prod = refLo * 0x6ac690c5n + refHi
        refLo = prod & 0xffffffffn
        refHi = (prod >> 32n) & 0xffffffffn
        const got = advanceD2SeedWords(state)
        expect(got).toBe(Number(refLo))
        expect(state.lo).toBe(Number(refLo))
        expect(state.hi).toBe(Number(refHi))
        expect(rng.step()).toBe(Number(refLo))
        expect(d2Rand(d2RandSeed, 16)).toBe(Number(refLo) & 15)
      }
    }
  })

  it('evaluateCalc and evaluatePassiveCalc AST caches return exact results and preserve errors', () => {
    const activeSkill = { param1: 10, param2: 2, param3: 100, param4: 500 } as any
    const ctx1: CalcEvalContext = { slvl: 5, blvl: 5, activeSkill }
    const ctx2: CalcEvalContext = { slvl: 12, blvl: 12, activeSkill }
    const expr = 'ln12 + min(lvl * 3, 25)'
    expect(evaluateCalc(expr, ctx1)).toBe(10 + 4 * 2 + 15)
    expect(evaluateCalc(expr, ctx2)).toBe(10 + 11 * 2 + 25)
    expect(evaluateCalc(expr, ctx1)).toBe(33)

    const passiveSkill = { params: [5, 3, 10, 50, 0, 0, 0, 0] } as any
    const pCtx1 = { skill: passiveSkill, lvl: 4, baseLevelOf: () => 0, effectiveLevelOf: () => 0 }
    const pCtx2 = { skill: passiveSkill, lvl: 9, baseLevelOf: () => 0, effectiveLevelOf: () => 0 }
    expect(evaluatePassiveCalc('ln12 * 2 + par1', pCtx1)).toBe((5 + 3 * 3) * 2 + 5)
    expect(evaluatePassiveCalc('ln12 * 2 + par1', pCtx2)).toBe((5 + 8 * 3) * 2 + 5)
    expect(() => evaluatePassiveCalc('1 / 0', pCtx1)).toThrow(StatEngineDataError)
    expect(() => evaluatePassiveCalc('1 + (2', pCtx1)).toThrow(StatEngineDataError)
  })

  it('PlayAssists early-returns when disabled; auto-loot, danger-dodge, and interpolator.forEachState stay accurate', () => {
    const distSpy = vi.fn(() => () => 1)
    const isTownSpy = vi.fn(() => false)
    const world = new ClientWorld()
    const hudManager = new HudManager()
    const host = {
      world,
      hudManager,
      hudModel: null,
      camera: { worldToScreen: () => ({ x: 0, y: 0 }), screenToWorld: () => ({ x: 0, y: 0 }), update: () => {} },
      mouseHeld: () => ({ left: false, right: false }),
      isMoving: () => false,
      distanceFromSelf: distSpy,
      centerCameraOnSelf: () => {},
      levelViewAt: () => null,
      walkableWith: () => new Uint8Array(0),
      triggerPrimaryWorldAction: () => null,
      triggerSecondaryWorldAction: () => null,
      selectSkill: () => {},
      canCastSkill: () => false,
      sendCommand: () => {},
      stepToward: () => {},
      isHostile: () => false,
      isPointIntercepted: () => false,
      isPlayerBusyCasting: () => false,
      isTownArea: isTownSpy,
    } as unknown as PlayAssistHost
    const assists = new PlayAssists(host)
    assists.pickUpNearbyLoot(1000)
    assists.drinkPotionsIfLow(1000)
    expect(distSpy).not.toHaveBeenCalled()
    expect(isTownSpy).not.toHaveBeenCalled()

    // auto-loot
    const placed = [{ id: 1, gridX: 0, gridY: 0, invWidth: 2, invHeight: 2 }]
    expect(fitsInInventory(placed, 2, 2, 10, 4)).toBe(true)
    expect(freeSpots(placed, 2, 2, 2, 2)).toEqual([])

    // danger-dodge
    const t = threatOf({ name: 'firebolt', x: 0, y: 0, vx: 1, vy: 0, ticksLeft: 20 })
    expect(t).not.toBeNull()
    expect(hits(t!, { x: 5, y: 0 })).toBe(true)
    expect(hits(t!, { x: 5, y: 10 })).toBe(false)
    const spot = dodgeSpot(
      { x: 5, y: 0 },
      [t!],
      () => true,
      (s) => -Math.hypot(s.x - 5, s.y),
    )
    expect(spot).not.toBeNull()
    expect(hits(t!, spot!)).toBe(false)

    // RemoteEntityInterpolator.forEachState
    const interp = new RemoteEntityInterpolator()
    interp.spawnOrSnap({ unitType: 0, unitId: 7, x: 10, y: 20 })
    interp.spawnOrSnap({ unitType: 2, unitId: 8, x: 30, y: 40 })
    const seen: Array<[number, number, number, number]> = []
    interp.forEachState((s) => {
      seen.push([s.unitType, s.unitId, s.x, s.y])
    })
    expect(seen).toEqual([
      [0, 7, 10, 20],
      [2, 8, 30, 40],
    ])
  })
})

describe('Wave 2 hot-loop parity & regression checks', () => {
  it('resolveGroundItemDisplay matches onlineItemDataToUiInventoryItem across item qualities and states', () => {
    const cases: Array<{
      readonly label: string
      readonly item: Partial<ItemData> & { readonly id: number; readonly code: string }
      readonly sockets?: readonly (Partial<ItemData> & { readonly id: number; readonly code: string })[]
    }> = [
      { label: 'normal', item: { id: 1, code: 'cap', quality: 2, identified: true } },
      { label: 'superior', item: { id: 2, code: 'swd', quality: 3, identified: true } },
      { label: 'low', item: { id: 3, code: 'hax', quality: 1, identified: true } },
      { label: 'magic', item: { id: 4, code: 'rin', quality: 4, identified: true, magicPrefixId: 10, magicSuffixId: 5 } },
      { label: 'rare', item: { id: 5, code: 'amu', quality: 6, identified: true, rareName1: 160, rareName2: 12, rareAffixes: [10, 5] } },
      { label: 'unique-id', item: { id: 6, code: 'uap', quality: 7, identified: true, uniqueItemId: 251 } },
      { label: 'unique-unid', item: { id: 7, code: 'uap', quality: 7, identified: false, uniqueItemId: 251 } },
      { label: 'set-id', item: { id: 8, code: 'xap', quality: 5, identified: true, setItemId: 65 } },
      { label: 'set-unid', item: { id: 9, code: 'xap', quality: 5, identified: false, setItemId: 65 } },
      { label: 'craft', item: { id: 10, code: 'vgl', quality: 8, identified: true, rareName1: 161, rareName2: 14, rareAffixes: [11, 6] } },
      { label: 'rune', item: { id: 11, code: 'r31', quality: 2, identified: true } },
      { label: 'gold', item: { id: 12, code: 'gld', quality: 2, identified: true, goldAmount: 1337 } },
      { label: 'gold-stat', item: { id: 13, code: 'gld', quality: 2, identified: true, stats: [{ statId: 14, param: 0, value: 420 }] } },
      { label: 'personalized', item: { id: 14, code: 'uap', quality: 7, identified: true, uniqueItemId: 251, personalized: true, personalizedName: 'Hero' } },
      {
        label: 'socketed-gem',
        item: { id: 15, code: 'cap', quality: 2, identified: true, socketed: true, totalSockets: 2 },
        sockets: [{ id: 16, code: 'gcr', quality: 2, identified: true }],
      },
      {
        label: 'runeword',
        item: { id: 17, code: 'xtp', quality: 2, identified: true, runeword: true, socketed: true, totalSockets: 3 },
        sockets: [
          { id: 18, code: 'r31', quality: 2, identified: true },
          { id: 19, code: 'r06', quality: 2, identified: true },
          { id: 20, code: 'r30', quality: 2, identified: true },
        ],
      },
    ]
    for (const c of cases) {
      const full = onlineItemDataToUiInventoryItem(c.item as ItemData, c.sockets as ItemData[] | undefined)
      const light = resolveGroundItemDisplay(c.item as ItemData, c.sockets as ItemData[] | undefined)
      expect(light.name, c.label).toBe(full.name)
      expect(light.nameZh, c.label).toBe(full.nameZh)
      expect(light.baseNameZh, c.label).toBe(full.baseNameZh)
      expect(light.quality, c.label).toBe(full.quality)
      expect(light.invFile, c.label).toBe(full.invFile)
      expect(light.invtransform, c.label).toBe(full.invtransform)
      expect(light.flippyFile, c.label).toBe(full.flippyFile)
      expect(light.dropSound, c.label).toBe(full.dropSound)
      expect(light.dropSfxFrame, c.label).toBe(full.dropSfxFrame)
    }
  })

  it('inferItemClassFromType memoizes per predicate and handles exact/empty codes', () => {
    expect(inferItemClassFromType('')).toBe('')
    expect(inferItemClassFromType('  orb ')).toBe('sor')
    expect(inferItemClassFromType('swor')).toBe('')
    let calls = 0
    const pred = (t: string, target: string): boolean => {
      calls++
      return t === 'custom_shield' && target === 'ashd'
    }
    expect(inferItemClassFromType('custom_shield', pred)).toBe('pal')
    const afterFirst = calls
    expect(inferItemClassFromType('custom_shield', pred)).toBe('pal')
    expect(calls).toBe(afterFirst)
    expect(inferItemClassFromType('plain_item', pred)).toBe('')
    const afterMiss = calls
    expect(inferItemClassFromType('plain_item', pred)).toBe('')
    expect(calls).toBe(afterMiss)
  })

  it('MonsterSpatialGrid trims out array across shrinking queries and clears cleanly', () => {
    const grid = new MonsterSpatialGrid()
    const out: ClientUnit[] = []
    for (let i = 0; i < 40; i++) {
      grid.insert(makeUnit('monster', i + 1, 50 + (i % 5), 50 + Math.floor(i / 5)))
    }
    grid.queryStepInto(52, 52, 52, 52, out)
    expect(out.length).toBeGreaterThan(20)
    grid.queryStepInto(50, 50, 50, 50, out)
    const midLen = out.length
    expect(midLen).toBeGreaterThan(0)
    grid.queryStepInto(500, 500, 500, 500, out)
    expect(out.length).toBe(0)
    grid.clear()
    grid.queryStepInto(52, 52, 52, 52, out)
    expect(out.length).toBe(0)
    grid.insert(makeUnit('monster', 99, 52, 52))
    grid.queryStepInto(52, 52, 52, 52, out)
    expect(out.length).toBe(1)
    expect(out[0]!.id).toBe(99)
  })

  it('hasAnyMonsterUMods and resolveMonsterUModIdsInto match resolveMonsterUModIds', () => {
    expect(hasAnyMonsterUMods(undefined)).toBe(false)
    expect(hasAnyMonsterUMods({})).toBe(false)
    expect(hasAnyMonsterUMods({ monUMods: [], stats: { umods: [] } })).toBe(false)
    const src = {
      monUMods: [17, 0, -2, 17],
      bossMods: ['fire', 'cold'],
      stats: { umods: [9, 10, 11, 18, 20, 31, 32, 33] },
    }
    expect(hasAnyMonsterUMods(src)).toBe(true)
    const scratch = [999, 888, 777, 666, 555, 444, 333, 222, 111, 100]
    const n = resolveMonsterUModIdsInto(src, scratch, 9)
    expect(n).toBe(9)
    expect(scratch.length).toBe(9)
    expect(scratch).toEqual(Array.from(resolveMonsterUModIds(src)).slice(0, 9))
    const emptyN = resolveMonsterUModIdsInto({}, scratch, 9)
    expect(emptyN).toBe(0)
    expect(scratch.length).toBe(0)
  })

  it('StatList.collectSkillGrantParams and aggregateUnit caching/lazy withoutStates stay accurate', () => {
    const sl = new StatList()
    sl.set(0, 50)
    sl.set(97, 1, 54)
    sl.set(107, 2, 36)
    sl.set(97, 0, 42)
    sl.set(107, -1, 47)
    sl.set(188, 3, 8)
    const out = new Set<number>()
    sl.collectSkillGrantParams(out)
    expect(Array.from(out).sort((a, b) => a - b)).toEqual([36, 54])

    const world = new ClientWorld()
    const stats = new StatList()
    stats.set(12, 80)
    stats.set(0, 100)
    const ring = {
      id: 501,
      code: 'rin',
      quality: 4,
      identified: true,
      bodyLoc: 6,
      x: 0,
      y: 0,
      stats: [{ statId: 0, param: 0, value: 15 }],
      runewordStats: [],
    } as unknown as ItemData
    ;(world.containers.equipment as Map<number, ItemData>).set(ring.id, ring)
    ;(world.containers.equipmentBySlot as Map<number, ItemData>).set(6, ring)
    const agg1 = aggregateUnit({
      kind: 'player',
      stats,
      activeStates: new Set<number>(),
      classId: 1,
      hardSkillLevels: new Map<number, number>([[37, 1]]),
      containers: world.containers,
    })
    expect(agg1.total(0)).toBe(115)
    expect(agg1.withoutStates(0)).toBe(115)

    // Replace stats array on item -> cache must invalidate
    const ringMut = { ...ring, stats: [{ statId: 0, param: 0, value: 25 }] } as unknown as ItemData
    Object.assign(ring, { stats: ringMut.stats })
    const agg2 = aggregateUnit({
      kind: 'player',
      stats,
      activeStates: new Set<number>([51]),
      classId: 1,
      hardSkillLevels: new Map<number, number>([[37, 1]]),
      containers: world.containers,
    })
    expect(agg2.total(0)).toBe(125)
    expect(agg2.total(127)).toBe(1)
    expect(agg2.withoutStates(127)).toBe(0)
  })

  it('findPlayerPathD2Common113c scratch reuse yields consistent non-aliased paths', () => {
    const w = 24
    const h = 24
    const walkable = new Uint8Array(w * h).fill(1)
    for (let y = 4; y < 18; y++) walkable[y * w + 12] = 0
    const view = { subWidth: w, subHeight: h, walkable, subOriginX: 100, subOriginY: 200 }
    const r1 = findPlayerPathD2Common113c(view, 105, 210, 118, 210)
    const r1Copy = r1.path.map((p) => ({ x: p.x, y: p.y }))
    expect(r1.reachedGoal).toBe(true)
    const r2 = findPlayerPathD2Common113c(view, 105, 210, 105, 210)
    expect(r2.path).toEqual([{ x: 105, y: 210 }])
    const r3 = findPlayerPathD2Common113c(view, 105, 210, 118, 210)
    expect(r3.path).toEqual(r1Copy)
    expect(r1.path).toEqual(r1Copy)
    expect(r1.path).not.toBe(r3.path)
  })

  it('hashPlayerSkillsAndStates ignores state 121 and tracks updates; resolveCharacterStatTotal deduplicates >32 ids', () => {
    const world = new ClientWorld()
    const h0 = hashPlayerSkillsAndStates(world.self, world.skillHotkeys)
    const statesMut = world.self.states as Set<number>
    statesMut.add(121)
    expect(hashPlayerSkillsAndStates(world.self, world.skillHotkeys)).toBe(h0)
    statesMut.add(51)
    expect(hashPlayerSkillsAndStates(world.self, world.skillHotkeys)).not.toBe(h0)

    const charms = Array.from({ length: 40 }, (_, i) => ({
      id: (i % 35) + 1,
      code: 'cm1',
      stats: [{ statId: 0, param: 0, value: 2 }],
    }))
    expect(resolveCharacterStatTotal(0, { charms })).toBe(70)
    expect(resolveCharacterStatTotal(0, { charms: [{ id: 1, code: 'cm1', stats: [{ statId: 0, param: 0, value: 5 }] }] })).toBe(5)
  })
})
