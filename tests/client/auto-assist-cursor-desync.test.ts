import { afterEach, describe, expect, it, vi } from 'vitest'
import { CommandMapper } from '../../src/client/input/command-mapper.ts'
import { InventoryCare, type InventoryCareHost } from '../../src/client/input/inventory-care.ts'
import { OnlineSession } from '../../src/client/session/online-session.ts'
import { syncActiveAreaFromPlayerPosition, type SessionLevelNavigationHost } from '../../src/client/session/session-level-navigation.ts'
import { depositItemsToStash, type StashDepositHost } from '../../src/client/ui-model/stash-deposit.ts'
import { bindHudWindowEvents, disposeHudWindowEvents } from '../../src/client/ui/hud-input-router.ts'
import { HudManager } from '../../src/client/ui/hud-manager.ts'
import { ClientWorld } from '../../src/client/world/client-world.ts'
import type { ClientCommand, ItemData } from '../../src/netproto/index.ts'

function makeItem(overrides: Partial<ItemData> & { id: number; code: string }): ItemData {
  const { id, code, ...rest } = overrides
  return {
    id,
    itemId: id,
    code,
    rawCode: `${code.padEnd(4, ' ')}`,
    quality: 2,
    invWidth: 1,
    invHeight: 1,
    gridX: 0,
    gridY: 0,
    x: 0,
    y: 0,
    container: 'inventory',
    location: 0,
    storePage: 1,
    flags: 0x10,
    rawFlags: 0x10,
    identified: true,
    stats: [],
    runewordStats: [],
    ...rest,
  } as unknown as ItemData
}

function createMapperSetup() {
  const world = new ClientWorld()
  world.apply({ type: 'UnitAssign', unit: { unitType: 0, id: 1, classId: 1, name: 'Hero', x: 5000, y: 5000 }, isSelf: true })
  world.areaId = 4
  const sent: ClientCommand[] = []
  const hudManager = new HudManager()
  const mapper = new CommandMapper({ world, hudManager, sendCommand: (cmd) => sent.push(cmd) })
  return { world, hudManager, mapper, sent }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('auto-assist cursor and input desync guards', () => {
  it('auto-pickup forces toCursor=false when inventory is open, both immediately and on deferred arrival', () => {
    const { world, hudManager, mapper, sent } = createMapperSetup()
    hudManager.rightPanel = 'inv'
    hudManager.inventory.visible = true
    mapper.assists.autoGoldPickup = true
    mapper.assists.autoLootRules = { mode: 'categories', runes: true, uniques: false, sets: false, charms: false, jewels: false, gems: false, rares: false }
    world.apply({
      type: 'ItemEvent',
      action: 0,
      container: 'ground',
      item: makeItem({ id: 501, code: 'r08', container: 'ground', location: 3, x: 5006, y: 5000, worldX: 5006, worldY: 5000 }),
    })

    mapper.assists.pickUpNearbyLoot(1000)
    const initialPickup = sent.find((c) => c.type === 'ItemPickup')
    expect(initialPickup).toMatchObject({ type: 'ItemPickup', itemId: 501, toCursor: false })

    // Simulate arriving within 4 subtiles while inventory is still open.
    sent.length = 0
    world.apply({ type: 'ReassignPlayer', unitType: 0, id: 1, x: 5004, y: 5000 } as never)
    mapper.tick(1200)
    const deferredPickup = sent.find((c) => c.type === 'ItemPickup')
    expect(deferredPickup).toMatchObject({ type: 'ItemPickup', itemId: 501, toCursor: false })

    // Manual primary action still preserves vanilla 1.13c toCursor=true when inventory is open.
    sent.length = 0
    const groundUnit = world.getUnit('item', 501)!
    mapper.triggerPrimaryWorldAction(groundUnit.x, groundUnit.y, groundUnit, 1400, false)
    const manualPickup = sent.find((c) => c.type === 'ItemPickup')
    expect(manualPickup).toMatchObject({ type: 'ItemPickup', itemId: 501, toCursor: true })
  })

  it('skips auto-pickup while a cursor item is held in HUD or world containers', () => {
    const { world, hudManager, mapper, sent } = createMapperSetup()
    mapper.assists.autoGoldPickup = true
    world.apply({
      type: 'ItemEvent',
      action: 0,
      container: 'ground',
      item: makeItem({ id: 502, code: 'gld', container: 'ground', location: 3, x: 5001, y: 5000, worldX: 5001, worldY: 5000, goldAmount: 50 }),
    })
    hudManager.inventory.cursorItem = { id: '999', code: 'rin', invWidth: 1, invHeight: 1 } as never
    mapper.assists.pickUpNearbyLoot(1000)
    expect(sent).toEqual([])
  })

  it('pauses belt refill, auto-combat, and makeRoom during conflicting cursor/combat/portal activity', () => {
    const { world, hudManager, mapper, sent } = createMapperSetup()
    const autoBeltCalls: number[] = []
    const fakeHudModel = {
      autoBeltItem: (id: number) => autoBeltCalls.push(id),
      useItem: vi.fn(),
      useBeltSlot: vi.fn(() => true),
      setHoveredMonster: vi.fn(),
    }
    ;(mapper as unknown as { hudModel: unknown }).hudModel = fakeHudModel
    const care = mapper.assists.inventoryCare
    vi.spyOn(care, 'busy', 'get').mockReturnValue(true)

    const inv = world.containers.inventory as Map<number, ItemData>
    inv.set(601, makeItem({ id: 601, code: 'hp1', gridX: 0, gridY: 0 }))
    mapper.assists.beltRefill = true
    mapper.assists.refillBelt(1000)
    expect(autoBeltCalls).toEqual([])

    world.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 77, classId: 5, x: 5002, y: 5000, lifePct: 128 } } as never)
    mapper.assists.pilotCombat = true
    mapper.assists.runAutoCombat(1000)
    expect(sent).toEqual([])

    // Suppresses makeRoom right after casting Town Portal or while holding left mouse button.
    vi.restoreAllMocks()
    const makeRoomSpy = vi.spyOn(care, 'makeRoom')
    care.config = { makeRoom: true, sellJunk: false, stashValuables: false }
    mapper.assists.pilotCombat = false
    mapper.assists.autoLootRules = { mode: 'categories', runes: true, uniques: false, sets: false, charms: false, jewels: false, gems: false, rares: false }
    for (let x = 0; x < 9; x++) {
      inv.set(800 + x, makeItem({ id: 800 + x, code: 'cm3', gridX: x, gridY: 0, invWidth: 1, invHeight: 3 }))
      inv.set(820 + x, makeItem({ id: 820 + x, code: 'cm1', gridX: x, gridY: 3, invWidth: 1, invHeight: 1 }))
    }
    inv.set(850, makeItem({ id: 850, code: 'cm3', gridX: 9, gridY: 0, invWidth: 1, invHeight: 3 }))
    inv.set(851, makeItem({ id: 851, code: 'rin', quality: 1, gridX: 9, gridY: 3, invWidth: 1, invHeight: 1 }))
    world.apply({
      type: 'ItemEvent',
      action: 0,
      container: 'ground',
      item: makeItem({ id: 503, code: 'r08', container: 'ground', location: 3, x: 5001, y: 5000, worldX: 5001, worldY: 5000 }),
    })
    ;(mapper as unknown as { leftMouseDown: boolean }).leftMouseDown = true
    mapper.assists.pickUpNearbyLoot(2000)
    expect(makeRoomSpy).not.toHaveBeenCalled()
    expect(hudManager.inventory.cursorItem).toBeNull()
  })

  it('InventoryCare aborts dropItem on area change, restores held item, and catches late in-flight pickups after disable', async () => {
    vi.useFakeTimers()
    const item = makeItem({ id: 901, code: 'rin', gridX: 4, gridY: 2 })
    const containers = {
      inventory: new Map<number, ItemData>([[item.id, item]]),
      equipment: new Map<number, ItemData>(),
      stash: new Map<number, ItemData>(),
      cursor: null as ItemData | null,
    }
    const world = { containers, areaId: 4, selfId: 1, isDead: false, self: { gold: 0 } } as unknown as ClientWorld
    const hudManager = new HudManager()
    const actions: string[] = []
    const host: InventoryCareHost = {
      world,
      hudManager,
      hudModel: {
        pickupItemToCursor: (id: number) => actions.push(`pick:${id}`),
        placeCursorItem: (id: number, x: number, y: number, buf: number) => {
          actions.push(`place:${id}:${x},${y}:${buf}`)
          if (containers.cursor?.id === id) {
            containers.inventory.set(id, { ...containers.cursor, gridX: x, gridY: y })
            containers.cursor = null
          }
        },
        dropItem: (id: number) => actions.push(`drop:${id}`),
      } as never,
    }
    const care = new InventoryCare(host)
    care.config = { makeRoom: true, sellJunk: false, stashValuables: false }

    // Start drop plan; leave pickup in flight while player warps to town and disables plugin.
    care.makeRoom({ kind: 'drop', itemIds: [item.id] }, makeItem({ id: 902, code: 'r08' }))
    expect(actions).toEqual(['pick:901'])
    world.areaId = 1
    care.config = null
    await vi.advanceTimersByTimeAsync(25)
    expect(actions).toEqual(['pick:901'])
    expect(care.busy).toBe(false)

    // Late 0x9D cursor arrival lands after abort/disable: next tick puts it back to (4, 2, 0).
    containers.inventory.delete(item.id)
    containers.cursor = item
    care.tick()
    expect(actions).toEqual(['pick:901', 'place:901:4,2:0'])
    expect(containers.cursor).toBeNull()
    expect(containers.inventory.get(item.id)).toMatchObject({ gridX: 4, gridY: 2 })
  })

  it('InventoryCare restores moveItem to original slot on target placement timeout and refuses when cursor is busy', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
    const item = makeItem({ id: 910, code: 'rin', gridX: 1, gridY: 3 })
    const containers = {
      inventory: new Map<number, ItemData>([[item.id, item]]),
      equipment: new Map<number, ItemData>(),
      stash: new Map<number, ItemData>(),
      cursor: makeItem({ id: 999, code: 'amu' }) as ItemData | null,
    }
    const world = { containers, areaId: 4, selfId: 1, isDead: false, self: { gold: 0 } } as unknown as ClientWorld
    const actions: string[] = []
    const care = new InventoryCare({
      world,
      hudManager: new HudManager(),
      hudModel: {
        pickupItemToCursor: (id: number) => {
          actions.push(`pick:${id}`)
          containers.cursor = containers.inventory.get(id) ?? null
          containers.inventory.delete(id)
        },
        placeCursorItem: (id: number, x: number, y: number, buf: number) => {
          actions.push(`place:${id}:${x},${y}:${buf}`)
        },
      } as never,
    })
    care.config = { makeRoom: true, sellJunk: false, stashValuables: false }

    // Refuses while cursor is already occupied.
    care.makeRoom({ kind: 'move', itemId: item.id, x: 9, y: 0 }, makeItem({ id: 911, code: 'r08' }))
    expect(actions).toEqual([])

    // Clear cursor; target placement (9,0) is dropped by server -> restores to (1,3).
    containers.cursor = null
    care.makeRoom({ kind: 'move', itemId: item.id, x: 9, y: 0 }, makeItem({ id: 911, code: 'r08' }))
    await vi.advanceTimersByTimeAsync(2600)
    expect(actions).toEqual(['pick:910', 'place:910:9,0:0', 'place:910:1,3:0'])
  })

  it('depositItemsToStash puts an item back into inventory if the stash closes while pickup is in flight', async () => {
    vi.useFakeTimers()
    const item = makeItem({ id: 701, code: 'rin', gridX: 3, gridY: 1 })
    const containers = {
      inventory: new Map<number, ItemData>([[item.id, item]]),
      stash: new Map<number, ItemData>(),
      cursor: null as ItemData | null,
    }
    let stashOpen = true
    const sent: string[] = []
    const host: StashDepositHost = {
      world: { containers, areaId: 1, selfId: 1, isDead: false, self: { gold: 0, stashGold: 0 } } as unknown as ClientWorld,
      pickupItemToCursor: (id) => {
        sent.push(`pick:${id}`)
        setTimeout(() => {
          containers.cursor = containers.inventory.get(id) ?? null
          containers.inventory.delete(id)
          stashOpen = false
        }, 10)
      },
      placeCursorItem: (id, col, row, buf) => sent.push(`place:${id}:${col},${row}:${buf}`),
      depositGold: () => {},
    }

    const done = depositItemsToStash(host, [item], () => stashOpen)
    await vi.advanceTimersByTimeAsync(30)
    expect(await done).toBe(0)
    expect(sent).toEqual(['pick:701', 'place:701:3,1:0'])
  })

  it('depositItemsToStash invokes onInFlightPickupAbort when area changes before pickup confirms', async () => {
    vi.useFakeTimers()
    const item = makeItem({ id: 702, code: 'rin', gridX: 2, gridY: 0 })
    const world = {
      containers: { inventory: new Map([[item.id, item]]), stash: new Map(), cursor: null as ItemData | null },
      areaId: 1,
      selfId: 1,
      isDead: false,
      self: { gold: 0, stashGold: 0 },
    }
    const aborted: number[] = []
    const done = depositItemsToStash(
      {
        world: world as unknown as ClientWorld,
        pickupItemToCursor: () => {},
        placeCursorItem: () => {},
        depositGold: () => {},
      },
      [item],
      () => true,
      { onInFlightPickupAbort: (it) => aborted.push(it.id) },
    )
    world.areaId = 4
    await vi.advanceTimersByTimeAsync(25)
    expect(await done).toBe(0)
    expect(aborted).toEqual([702])
  })

  it('ClientWorld ground pruning never deletes an item also residing on cursor or in inventory', () => {
    const world = new ClientWorld()
    world.apply({ type: 'UnitAssign', unit: { unitType: 0, id: 1, classId: 1, name: 'Hero', x: 100, y: 100 }, isSelf: true })
    const cursorItem = makeItem({ id: 401, code: 'rin', container: 'cursor', location: 4 })
    const invItem = makeItem({ id: 402, code: 'amu', container: 'inventory', location: 0 })
    const containers = world.containers as unknown as {
      cursor: ItemData | null
      allById: Map<number, ItemData>
      inventory: Map<number, ItemData>
      ground: Map<number, ItemData>
    }
    containers.cursor = cursorItem
    containers.allById.set(cursorItem.id, cursorItem)
    containers.inventory.set(invItem.id, invItem)
    containers.allById.set(invItem.id, invItem)
    // Stale duplicate ground entries in far-away / unrevealed coordinates.
    containers.ground.set(cursorItem.id, makeItem({ id: cursorItem.id, code: 'rin', container: 'ground', x: 5000, y: 5000 }))
    containers.ground.set(invItem.id, makeItem({ id: invItem.id, code: 'amu', container: 'ground', x: 205, y: 205 }))

    world.pruneStaleUnitsOutsideArea(100, 100)
    expect(world.containers.ground.has(cursorItem.id)).toBe(false)
    expect(world.containers.cursor?.id).toBe(cursorItem.id)

    ;(world as unknown as { pruneUnitsInHiddenRoom: (tx: number, ty: number) => void }).pruneUnitsInHiddenRoom(40, 40)
    expect(world.containers.ground.has(invItem.id)).toBe(false)
    expect(world.containers.inventory.get(invItem.id)?.id).toBe(invItem.id)
  })

  it('cancels pending assist work on same-act area change and resets mapper/assists on game init', () => {
    const world = new ClientWorld()
    world.areaId = 4
    const cancelPending = vi.fn()
    const levelView = { areaId: 1, subOriginX: 0, subOriginY: 0, subWidth: 40, subHeight: 40, walkable: new Uint8Array(1600) }
    const navHost = {
      world,
      hudManager: new HudManager(),
      hudModel: { syncFromWorld: vi.fn() },
      mapService: null,
      automapView: { getCurrentAreaId: () => 4, getLevelView: () => undefined, syncActiveLevel: vi.fn() },
      predictor: { getSnapshot: () => ({ x: 20, y: 20, moving: false, running: true }) },
      interpolator: {},
      audioRuntime: { enterLevel: vi.fn(), playLevelMusic: vi.fn() },
      commandMapper: { assists: { cancelPending } },
      pingMs: 0,
      levelView,
      phaseValue: 'ingame',
      environmentValue: { cycleIndex: 0 },
      questFx: { onAreaChanged: vi.fn() },
      knownAreaIds: new Set<number>([4]),
      viewRetentionPrimaryAreaId: 4,
      viewRetentionStableSinceMs: 0,
      viewRetentionSignature: null,
      cachedCollisionViewAreaId: 4,
      cachedCollisionViewSubX: 0,
      cachedCollisionViewSubY: 0,
      cachedCollisionRevealedAreas: null,
      cachedCollisionView: null,
      prefetchedGateForAreaId: 4,
      lastSyncedAreaId: 4,
      getCandidateAreaIds: () => [1],
      pruneMissingInterpolatorEntities: vi.fn(),
      prefetchGateNeighbourLevels: vi.fn(),
      forwardCommandToAdapter: vi.fn(),
      isLocalPlayerInTown: () => true,
      resolveCollisionLevelView: () => levelView,
      isSubTileBlockedInView: () => false,
      isSubTileMissileBlockedInView: () => false,
    } as unknown as SessionLevelNavigationHost

    syncActiveAreaFromPlayerPosition(navHost)
    expect(cancelPending).toHaveBeenCalledTimes(1)

    const session = new OnlineSession()
    ;(session.commandMapper as unknown as { leftMouseDown: boolean; pendingItemPickupId: number | null }).leftMouseDown = true
    ;(session.commandMapper as unknown as { pendingItemPickupId: number | null }).pendingItemPickupId = 321
    const resetNewGameSpy = vi.spyOn(session.commandMapper.assists, 'resetForNewGame')
    ;(session as unknown as { resetForGameInit: () => void }).resetForGameInit()
    expect(session.commandMapper.isPointerDown()).toBe(false)
    expect(resetNewGameSpy).toHaveBeenCalledTimes(1)
  })

  it('guards unfocused hudCanvas mousedown, clears latched waypoint on blur/unfocus, and blocks drinkInventoryPotion with cursor item', () => {
    const hud = new HudManager()
    const winListeners = new Map<string, EventListener[]>()
    const canvasListeners = new Map<string, EventListener[]>()
    const fakeCanvas = {
      addEventListener: (type: string, fn: EventListener) => {
        canvasListeners.set(type, [...(canvasListeners.get(type) ?? []), fn])
      },
      removeEventListener: vi.fn(),
      style: { pointerEvents: 'auto' },
      width: 800,
      height: 600,
      clientWidth: 800,
      clientHeight: 600,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON: () => ({}) }),
    }
    expect(typeof (globalThis as { window?: unknown }).window).toBe('undefined')
    ;(globalThis as { window?: unknown }).window = {
      addEventListener: (type: string, fn: EventListener) => {
        winListeners.set(type, [...(winListeners.get(type) ?? []), fn])
      },
      removeEventListener: vi.fn(),
      devicePixelRatio: 1,
      innerWidth: 800,
      innerHeight: 600,
    }
    try {
      ;(hud as unknown as { hudCanvas: unknown }).hudCanvas = fakeCanvas
      bindHudWindowEvents(hud)
      const downSpy = vi.spyOn(hud, 'handleHudMouseDown')

      // Latch a waypoint button, then lose input focus: latch must be released without firing.
      const fired = vi.fn()
      const inRow = (x: number, y: number) => x >= 100 && x <= 200 && y >= 100 && y <= 130
      hud.worldPanels.pendingWaypointRelease = { contains: inRow, fire: fired }
      hud.setInputFocused(false)
      expect(hud.worldPanels.pendingWaypointRelease).toBeNull()
      expect(fired).not.toHaveBeenCalled()

      // Unfocused hudCanvas mousedown must not enter handleHudMouseDown.
      for (const fn of canvasListeners.get('mousedown') ?? []) {
        fn({ button: 0, clientX: 100, clientY: 100 } as unknown as Event)
      }
      expect(downSpy).not.toHaveBeenCalled()

      // Window blur also clears latched waypoint and resets cursor press state.
      hud.setInputFocused(true)
      hud.cursor.handleMouseDown()
      hud.worldPanels.pendingWaypointRelease = { contains: inRow, fire: fired }
      for (const fn of winListeners.get('blur') ?? []) {
        fn({} as Event)
      }
      expect(hud.worldPanels.pendingWaypointRelease).toBeNull()
      expect(fired).not.toHaveBeenCalled()
      expect(hud.cursor.state).not.toBe('CLICK_DOWN')

      // drinkInventoryPotion refuses while holding a cursor item.
      const useItem = vi.fn()
      hud.commandSink = { useItem } as never
      hud.inventory.cursorItem = { id: '55', code: 'rin', invWidth: 1, invHeight: 1 } as never
      expect(hud.drinkInventoryPotion(10, 'hp1')).toBe(false)
      expect(useItem).not.toHaveBeenCalled()

      disposeHudWindowEvents(hud)
    } finally {
      delete (globalThis as { window?: unknown }).window
    }
  })
})
