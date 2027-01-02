import { describe, expect, it, vi } from 'vitest'
import { ClientInventoryManager } from '../../src/client/world/inventory.ts'
import { ClientWorld } from '../../src/client/world/client-world.ts'
import { resolveItemContainer, type ItemData } from '../../src/netproto/d2gs/items/item-types.ts'
import {
  encodeC2sSwap2HandedItem,
  encodeC2sItemSwap,
  encodeC2sSwapTwo1HandedWithOne2HandedItem,
  encodeC2sItemToCursor,
} from '../../src/netproto/d2gs/c2s/items.ts'
import { OnlineSession } from '../../src/client/session/online-session.ts'
import { beginVaTrace113c, endVaTrace113c } from '../../src/server/va-trace-113c.ts'
import { D2gsKernelBridge113c } from '../../src/server-host/d2gs-kernel-bridge-113c.ts'

function makeKernelItem(
  id: number,
  code: string,
  opts: { location: number; bodyLoc?: number; x?: number; y?: number; invWidth?: number; invHeight?: number },
): ItemData {
  const flags = 0x00000010
  return {
    id,
    itemId: id,
    opcode: 0x9c,
    action: 0,
    category: 0,
    flags,
    rawFlags: flags,
    version: 101,
    location: opts.location,
    container: opts.location === 1 ? 'equipment' : opts.location === 4 ? 'cursor' : 'inventory',
    bodyLoc: opts.bodyLoc ?? 0,
    equippedSlot: opts.bodyLoc ?? 0,
    gridX: opts.x ?? 0,
    gridY: opts.y ?? 0,
    storePage: opts.location === 1 ? 0 : 1,
    storagePage: opts.location === 1 ? 0 : 1,
    worldX: 0,
    worldY: 0,
    x: opts.x ?? 0,
    y: opts.y ?? 0,
    code,
    rawCode: code.padEnd(4, ' '),
    compact: false,
    simple: false,
    identified: true,
    socketed: false,
    ethereal: false,
    runeword: false,
    personalized: false,
    isEar: false,
    newItem: false,
    starterItem: false,
    broken: false,
    inSocket: false,
    equipped: opts.location === 1,
    socketedChildCount: 0,
    usedSockets: 0,
    totalSockets: 0,
    quality: 2,
    invWidth: opts.invWidth ?? 1,
    invHeight: opts.invHeight ?? 2,
    stats: [],
    setBonusStats: [],
    runewordStats: [],
  }
}
import {
  InventoryPanel,
  EQUIP_SLOTS_LAYOUT,
  resolveAllowedSlots,
  resolveItemInvFile,
  getEffectiveItemReqClass,
  type UiInventoryItem,
} from '../../src/client/ui/inventory.ts'
import { forwardInventoryPanelClick } from '../../src/client/ui/hud-input-router.ts'
import { getEmbeddedDropTables } from '../../src/common/items/embedded-drop-tables.ts'

function makeItemData(fields: Record<string, unknown>): ItemData {
  return fields as unknown as ItemData
}

function makeUiItemFromCode(code: string, id = `item-${code}`): UiInventoryItem {
  const tables = getEmbeddedDropTables()
  const base: any = tables.weapons.get(code) ?? tables.armor.get(code) ?? tables.misc.get(code)
  const allowedSlots = resolveAllowedSlots(base, tables)
  const reqClass = getEffectiveItemReqClass({ code })
  const resolvedInv = resolveItemInvFile(base, 'normal', code)
  const invFile = typeof resolvedInv === 'string' ? resolvedInv : (resolvedInv?.invFile ?? code)
  return {
    id,
    code,
    name: base?.name ?? code,
    nameZh: base?.name ?? code,
    baseNameZh: base?.name ?? code,
    invFile,
    invWidth: base?.invWidth ?? 1,
    invHeight: base?.invHeight ?? 3,
    quality: 'normal',
    identified: true,
    ...(base?.twoHanded !== undefined ? { twoHanded: Boolean(base.twoHanded) } : {}),
    ...(base?.oneOrTwoHanded !== undefined ? { oneOrTwoHanded: Boolean(base.oneOrTwoHanded) } : {}),
    ...(reqClass !== undefined ? { reqClass } : {}),
    allowedSlots: allowedSlots ?? [],
    stats: [],
  }
}

describe('Issue #1399: 2H Staff & Shield Hand-Slot Mutual Exclusion on 0x9D action=0x07/0x09/0x16 (D2Client.dll 0x6fb361a0 / 0x6fb369e0 / 0x6fb33790)', () => {
  it('1. Sorceress equipping a Shield into weapon2 (slot 5) while 2H Staff is in weapon1 (slot 4) sends 0x1B and moves 2H Staff to cursor on 0x9D action=0x07 without visual coexistence', () => {
    const invPanel = new InventoryPanel()
    invPanel.visible = true
    invPanel.setPlayerContext({ level: 30, str: 100, dex: 100, classCode: 'sor' })

    const staffUi = { ...makeUiItemFromCode('sst', '100'), serverId: 100 } as UiInventoryItem
    const shieldUi = { ...makeUiItemFromCode('buc', '200'), serverId: 200 } as UiInventoryItem

    invPanel.equipped.weapon1 = staffUi
    invPanel.cursorItem = shieldUi

    const sink = {
      equipItem: vi.fn(),
      unequipItem: vi.fn(),
      onSwapEquipItem: vi.fn(),
      onSwap2HandedItem: vi.fn(),
      onSwap2HandedDual: vi.fn(),
    }
    const hud: any = {
      inventory: invPanel,
      currentClass: 'sor',
      commandSink: sink,
      pendingIdentifyScrollId: null,
      playItemDropUiSound: vi.fn(),
      playCantUseSound: vi.fn(),
    }

    // 1. Clicking empty weapon2 slot while holding Shield on cursor and 2H Staff in weapon1 sends 0x1B (Swap2HandedItem)
    const w2 = EQUIP_SLOTS_LAYOUT.weapon2
    expect(forwardInventoryPanelClick(hud, w2.x + 10, w2.y + 10, false)).toBe(true)
    expect(sink.onSwap2HandedItem).toHaveBeenCalledWith(200, 'weapon2')

    // 2. Server (D2Game.dll sInsertItemBodyRmvOpp 0x6fc93860) responds with a SINGLE 0x9D action=0x07 packet for the Shield (slot 5)
    const world = new ClientWorld()
    world.selfId = 1

    const staffItem = makeItemData({
      id: 100,
      code: 'sst',
      quality: 2,
      identified: true,
      location: 1,
      bodyLoc: 4,
      equippedSlot: 4,
      container: 'equipment',
      ownerType: 0,
      ownerId: 1,
      x: 0,
      y: 0,
      rawFlags: 0x11,
    })
    const shieldOnCursor = makeItemData({
      id: 200,
      code: 'buc',
      quality: 2,
      identified: true,
      location: 4,
      bodyLoc: 0,
      equippedSlot: 0,
      container: 'cursor',
      ownerType: 0,
      ownerId: 1,
      x: 0,
      y: 0,
      rawFlags: 0x10,
    })

    world.containers.applyItemEvent(0x06, staffItem, 'equipment', 1)
    world.containers.applyItemEvent(0x04, { ...shieldOnCursor, container: 'inventory', location: 0, storePage: 1 }, 'inventory', 1)
    world.containers.applyItemEvent(0x05, shieldOnCursor, 'cursor', 1)
    expect(world.containers.equipmentBySlot.get(4)?.id).toBe(100)
    expect(world.containers.cursor?.id).toBe(200)

    // Apply 0x9D action=0x07 (IndirectlySwapBodyItem) for Shield equipping into slot 5
    const shieldEquipped0x07 = makeItemData({
      ...shieldOnCursor,
      location: 1,
      bodyLoc: 5,
      equippedSlot: 5,
      container: resolveItemContainer(0x9d, 0x07, 0, 1, 0),
      rawFlags: 0x11,
    })
    world.apply({
      type: 'ItemEvent',
      action: 0x07,
      container: shieldEquipped0x07.container,
      item: shieldEquipped0x07,
    } as any)

    // Slot 4 (2H Staff) MUST be cleared from equipmentBySlot & equipment and moved to cursor!
    expect(world.containers.equipmentBySlot.get(4)).toBeUndefined()
    expect(world.containers.equipment.has(100)).toBe(false)
    expect(world.containers.equipmentBySlot.get(5)?.id).toBe(200)
    expect(world.containers.equipment.get(200)?.bodyLoc).toBe(5)
    expect(world.containers.cursor?.id).toBe(100)
    expect(world.containers.cursor?.container).toBe('cursor')
    expect(world.containers.cursor?.location).toBe(4)
    expect(world.containers.cursor?.bodyLoc).toBe(0)
  })

  it('2. Reverse direction: equipping 2H Staff into weapon1 (slot 4) via 0x9D action=0x07 while Shield is in weapon2 (slot 5) moves Shield to cursor', () => {
    const containers = new ClientInventoryManager()
    const shieldEquipped = makeItemData({
      id: 200,
      code: 'buc',
      quality: 2,
      identified: true,
      location: 1,
      bodyLoc: 5,
      equippedSlot: 5,
      container: 'equipment',
      ownerType: 0,
      ownerId: 1,
      x: 0,
      y: 0,
      rawFlags: 0x11,
    })
    const staffOnCursor = makeItemData({
      id: 100,
      code: 'sst',
      quality: 2,
      identified: true,
      location: 4,
      bodyLoc: 0,
      equippedSlot: 0,
      container: 'cursor',
      ownerType: 0,
      ownerId: 1,
      x: 0,
      y: 0,
      rawFlags: 0x10,
    })

    containers.applyItemEvent(0x06, shieldEquipped, 'equipment', 1)
    containers.applyItemEvent(0x04, { ...staffOnCursor, container: 'inventory', location: 0, storePage: 1 }, 'inventory', 1)
    containers.applyItemEvent(0x05, staffOnCursor, 'cursor', 1)

    // Receive 0x9D action=0x07 for 2H Staff into slot 4
    containers.applyItemEvent(
      0x07,
      { ...staffOnCursor, location: 1, bodyLoc: 4, equippedSlot: 4, container: 'equipment', rawFlags: 0x11 },
      'equipment',
      1,
    )

    expect(containers.equipmentBySlot.get(4)?.id).toBe(100)
    expect(containers.equipmentBySlot.get(5)).toBeUndefined()
    expect(containers.equipment.has(200)).toBe(false)
    expect(containers.cursor?.id).toBe(200)
    expect(containers.cursor?.container).toBe('cursor')
    expect(containers.cursor?.location).toBe(4)
  })

  it('3. Secondary weapon tab (11 <-> 12) and remote player isolation on 0x9D action=0x07', () => {
    const containers = new ClientInventoryManager()

    const bowSlot11 = makeItemData({
      id: 301,
      code: 'sbw',
      quality: 2,
      identified: true,
      location: 1,
      bodyLoc: 11,
      equippedSlot: 11,
      container: 'equipment',
      ownerType: 0,
      ownerId: 1,
      x: 0,
      y: 0,
    })
    const shieldSlot12 = makeItemData({
      id: 302,
      code: 'buc',
      quality: 2,
      identified: true,
      location: 1,
      bodyLoc: 12,
      equippedSlot: 12,
      container: 'equipment',
      ownerType: 0,
      ownerId: 1,
      x: 0,
      y: 0,
    })
    // D2Client.dll 0x6FB36518 jump table maps 4->5, 5->4, 11->5, 12->4 (NOT 11<->12)
    containers.applyItemEvent(0x06, { ...bowSlot11, bodyLoc: 4, equippedSlot: 4 }, 'equipment', 1)
    containers.applyItemEvent(0x07, shieldSlot12, 'equipment', 1)

    expect(containers.equipmentBySlot.get(4)).toBeUndefined()
    expect(containers.equipmentBySlot.get(12)?.id).toBe(302)
    expect(containers.cursor?.id).toBe(301)

    // Remote player (ownerId = 99 !== selfId = 1) 0x07 removes opposite slot without touching local cursor
    containers.applyItemEvent(0x06, { ...bowSlot11, id: 901, bodyLoc: 4, equippedSlot: 4, ownerId: 99 }, 'equipment', 1)
    expect(containers.remoteEquipmentByPlayerId.get(99)?.get(4)?.id).toBe(901)

    containers.applyItemEvent(0x07, { ...shieldSlot12, id: 902, bodyLoc: 5, equippedSlot: 5, ownerId: 99 }, 'equipment', 1)
    expect(containers.remoteEquipmentByPlayerId.get(99)?.get(4)).toBeUndefined()
    expect(containers.remoteEquipmentByPlayerId.get(99)?.get(5)?.id).toBe(902)
    expect(containers.cursor?.id).toBe(301)
  })

  it('4. 0x9D action=0x09 (SwapBodyItem D2Client.dll 0x6fb369e0) handles IFLAG_SWITCHOUT (0x80) to cursor and IFLAG_SWITCHIN (0x40) to equipment', () => {
    const containers = new ClientInventoryManager()
    const staffInSlot4 = makeItemData({
      id: 100,
      code: 'sst',
      quality: 2,
      identified: true,
      location: 1,
      bodyLoc: 4,
      equippedSlot: 4,
      container: 'equipment',
      ownerType: 0,
      ownerId: 1,
      x: 0,
      y: 0,
      rawFlags: 0x11,
    })
    const wandOnCursor = makeItemData({
      id: 105,
      code: 'wnd',
      quality: 2,
      identified: true,
      location: 4,
      bodyLoc: 0,
      equippedSlot: 0,
      container: 'cursor',
      ownerType: 0,
      ownerId: 1,
      x: 0,
      y: 0,
      rawFlags: 0x10,
    })
    containers.applyItemEvent(0x06, staffInSlot4, 'equipment', 1)
    containers.applyItemEvent(0x04, { ...wandOnCursor, container: 'inventory', location: 0, storePage: 1 }, 'inventory', 1)
    containers.applyItemEvent(0x05, wandOnCursor, 'cursor', 1)

    // Packet 1 from sSwapItemBody (0x6fc93aa0): 0x09 with IFLAG_SWITCHOUT (0x80) on removed item (even if container='equipment' / location=1)
    containers.applyItemEvent(
      0x09,
      { ...staffInSlot4, rawFlags: 0x90 },
      'equipment',
      1,
    )
    expect(containers.equipmentBySlot.get(4)).toBeUndefined()
    expect(containers.cursor?.id).toBe(100)

    // Packet 2 from sSwapItemBody: 0x09 with IFLAG_SWITCHIN (0x40) on incoming item
    containers.applyItemEvent(
      0x09,
      { ...wandOnCursor, location: 1, bodyLoc: 4, equippedSlot: 4, rawFlags: 0x51 },
      'equipment',
      1,
    )
    expect(containers.equipmentBySlot.get(4)?.id).toBe(105)
    expect(containers.cursor?.id).toBe(100)
  })

  it('5. 0x9D action=0x16 (D2Client.dll 0x6fb33790) resolves to cursor and C2S 0x1B/0x1D/0x1E dispatch end-to-end through D2gsKernelBridge113c into OnlineSession', () => {
    expect(resolveItemContainer(0x9d, 0x16, 0, 0, 0)).toBe('cursor')
    const containers = new ClientInventoryManager()
    const item = makeItemData({
      id: 500,
      code: 'rin',
      quality: 4,
      identified: true,
      location: 4,
      bodyLoc: 0,
      equippedSlot: 0,
      container: 'cursor',
      ownerType: 0,
      ownerId: 1,
      x: 0,
      y: 0,
    })
    containers.applyItemEvent(0x16, item, 'cursor', 1)
    expect(containers.cursor?.id).toBe(500)
    expect(containers.cursor?.container).toBe('cursor')

    // Wire framing checks for 9-byte C2S 0x1B / 0x1D / 0x1E (u8 opcode | u32LE itemId | u32LE bodyLoc)
    expect(Array.from(encodeC2sSwap2HandedItem(200, 5))).toEqual([0x1b, 200, 0, 0, 0, 5, 0, 0, 0])
    expect(Array.from(encodeC2sItemSwap(105, 4))).toEqual([0x1d, 105, 0, 0, 0, 4, 0, 0, 0])
    expect(Array.from(encodeC2sSwapTwo1HandedWithOne2HandedItem(100, 4))).toEqual([0x1e, 100, 0, 0, 0, 4, 0, 0, 0])

    // Real 1.13c kernel dispatch: C2S 0x1B (0x6FCEF2F0), 0x1D (0x6FCF1200), and 0x1E (0x6FCF1140)
    // (a) 0x1B: 2H Staff ('sst') in slot 4 + Buckler ('buc') on cursor -> slot 5 = buc, slot 4 empty, cursor = sst
    const bridge1b = new D2gsKernelBridge113c({
      areaId: 1,
      initSeed: 1399,
      initialPlayerStats: { 0: 100, 2: 100, 12: 30 },
      initialItems: [
        makeKernelItem(100, 'sst', { location: 1, bodyLoc: 4, invWidth: 1, invHeight: 3 }),
        makeKernelItem(200, 'buc', { location: 0, x: 0, y: 0, invWidth: 2, invHeight: 2 }),
      ],
    })
    const session = new OnlineSession()
    const conn1b = bridge1b.connectD2gsAdapter({
      defaultCharName: 'SwapSorc',
      defaultCharClass: 1,
      onEvent: (ev) => session.handleServerEvent(ev),
    })
    bridge1b.stepFrame()
    const owned1b = bridge1b.getPlayerOwnedItems(conn1b.clientId)
    const sstId = owned1b.find((i) => i.code.trim() === 'sst')!.id
    const bucId = owned1b.find((i) => i.code.trim() === 'buc')!.id
    bridge1b.feedC2SPacket(conn1b.clientId, encodeC2sItemToCursor(bucId))
    bridge1b.stepFrame()
    bridge1b.drainUncompressedS2CPackets(conn1b.clientId)

    beginVaTrace113c()
    bridge1b.feedC2SPacket(conn1b.clientId, encodeC2sSwap2HandedItem(bucId, 5))
    bridge1b.stepFrame()
    const hits1b = endVaTrace113c()
    expect(hits1b.has('D2Game:0x6FCEF2F0')).toBe(true)
    const s2c1b = bridge1b.drainUncompressedS2CPackets(conn1b.clientId)
    expect(s2c1b.some((p) => p.opcode === 0x9d && p.bytes[1] === 0x07)).toBe(true)
    expect(session.world.containers.equipmentBySlot.get(4)).toBeUndefined()
    expect(session.world.containers.equipmentBySlot.get(5)?.id).toBe(bucId)
    expect(session.world.containers.cursor?.id).toBe(sstId)
    session.destroy()

    // (b) 0x1D: 2H Staff ('sst') in slot 4 + Wand ('wnd') on cursor -> slot 4 = wnd, cursor = sst
    const bridge1d = new D2gsKernelBridge113c({
      areaId: 1,
      initSeed: 1399,
      initialPlayerStats: { 0: 100, 2: 100, 12: 30 },
      initialItems: [
        makeKernelItem(100, 'sst', { location: 1, bodyLoc: 4, invWidth: 1, invHeight: 3 }),
        makeKernelItem(105, 'wnd', { location: 0, x: 0, y: 0, invWidth: 1, invHeight: 2 }),
      ],
    })
    const conn1d = bridge1d.connectD2gsAdapter({ defaultCharName: 'SwapSorcD', defaultCharClass: 1 })
    bridge1d.stepFrame()
    const owned1d = bridge1d.getPlayerOwnedItems(conn1d.clientId)
    const wndIdD = owned1d.find((i) => i.code.trim() === 'wnd')!.id
    bridge1d.feedC2SPacket(conn1d.clientId, encodeC2sItemToCursor(wndIdD))
    bridge1d.stepFrame()
    beginVaTrace113c()
    bridge1d.feedC2SPacket(conn1d.clientId, encodeC2sItemSwap(wndIdD, 4))
    bridge1d.stepFrame()
    const hits1d = endVaTrace113c()
    expect(hits1d.has('D2Game:0x6FCF1200')).toBe(true)
    const after1d = bridge1d.getPlayerOwnedItems(conn1d.clientId)
    expect(after1d.find((i) => i.location === 1 && i.bodyLoc === 4)?.code.trim()).toBe('wnd')
    expect(after1d.find((i) => i.location === 4)?.code.trim()).toBe('sst')

    // (c) 0x1E: Wand (slot 4) + Buckler (slot 5) + 2H Staff on cursor -> slot 4 = sst, slot 5 empty
    const bridge1e = new D2gsKernelBridge113c({
      areaId: 1,
      initSeed: 1399,
      initialPlayerStats: { 0: 100, 2: 100, 12: 30 },
      initialItems: [
        makeKernelItem(105, 'wnd', { location: 1, bodyLoc: 4, invWidth: 1, invHeight: 2 }),
        makeKernelItem(200, 'buc', { location: 1, bodyLoc: 5, invWidth: 2, invHeight: 2 }),
        makeKernelItem(100, 'sst', { location: 0, x: 0, y: 0, invWidth: 1, invHeight: 3 }),
      ],
    })
    const conn1e = bridge1e.connectD2gsAdapter({ defaultCharName: 'SwapSorcE', defaultCharClass: 1 })
    bridge1e.stepFrame()
    const owned1e = bridge1e.getPlayerOwnedItems(conn1e.clientId)
    const sstIdE = owned1e.find((i) => i.code.trim() === 'sst')!.id
    bridge1e.feedC2SPacket(conn1e.clientId, encodeC2sItemToCursor(sstIdE))
    bridge1e.stepFrame()
    beginVaTrace113c()
    bridge1e.feedC2SPacket(conn1e.clientId, encodeC2sSwapTwo1HandedWithOne2HandedItem(sstIdE, 4))
    bridge1e.stepFrame()
    const hits1e = endVaTrace113c()
    expect(hits1e.has('D2Game:0x6FCF1140')).toBe(true)
    const after1e = bridge1e.getPlayerOwnedItems(conn1e.clientId)
    expect(after1e.find((i) => i.location === 1 && i.bodyLoc === 4)?.code.trim()).toBe('sst')
    expect(after1e.find((i) => i.location === 1 && i.bodyLoc === 5)).toBeUndefined()
  })
})
