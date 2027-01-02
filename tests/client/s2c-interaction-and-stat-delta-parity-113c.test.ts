import { describe, expect, it } from 'vitest'
import { ClientWorld } from '../../src/client/world/client-world.ts'
import { HudManager } from '../../src/client/ui/hud-manager.ts'
import { HudModel } from '../../src/client/ui-model/hud-model.ts'
import { BitWriter } from '../../src/netproto/core/bit-writer.ts'
import { D2GS_S2C_REGISTRY, decodeD2gsS2cPacket } from '../../src/netproto/d2gs/registry.ts'
import { encodeTypedServerEventToS2cPackets } from '../../src/netproto/d2gs/s2c-encoder.ts'
import {
  ITEM_FLAG_BROKEN,
  ITEM_FLAG_COMPACT,
  ITEM_FLAG_EQUIPPED,
  ITEM_FLAG_ETHEREAL,
  ITEM_FLAG_IDENTIFIED,
  ITEM_FLAG_INSOCKET,
  ITEM_FLAG_ISEAR,
  ITEM_FLAG_NEWITEM,
  ITEM_FLAG_PERSONALIZED,
  ITEM_FLAG_RUNEWORD,
  ITEM_FLAG_SOCKETED,
  ITEM_FLAG_STARTERITEM,
} from '../../src/netproto/d2gs/items/item-types.ts'
import type { ItemData } from '../../src/netproto/domain/ids.ts'

const ITEM_FLAG_TARGETING = 0x00000004
const ITEM_FLAG_NOEQUIP = 0x00004000
const UNITFLAG_SELECTABLE = 0x00000002

function makeItem(overrides: Partial<ItemData> & { id: number }): ItemData {
  return {
    itemId: overrides.id,
    opcode: 0x9c,
    action: 0x04,
    category: 0,
    flags: 0,
    rawFlags: 0,
    version: 100,
    location: 0,
    container: 'inventory',
    bodyLoc: 0,
    equippedSlot: 0,
    gridX: 0,
    gridY: 0,
    storePage: 1,
    storagePage: 1,
    worldX: 0,
    worldY: 0,
    x: 0,
    y: 0,
    code: 'jav',
    rawCode: 'jav ',
    compact: false,
    simple: false,
    identified: false,
    socketed: false,
    ethereal: false,
    runeword: false,
    personalized: false,
    isEar: false,
    newItem: false,
    starterItem: false,
    broken: false,
    inSocket: false,
    equipped: false,
    socketedChildCount: 0,
    usedSockets: 0,
    totalSockets: 0,
    invWidth: 1,
    invHeight: 3,
    stats: [],
    setBonusStats: [],
    runewordStats: [],
    ...overrides,
  }
}

/** Build a real 1.13c S2C 0x62 InteractionStop packet (7B, D2Client.dll 0x6fb5dfd0). */
function wire0x62(unitType: number, unitId: number, pad = 0): Uint8Array {
  const pkt = new Uint8Array(7)
  const dv = new DataView(pkt.buffer)
  pkt[0] = 0x62
  pkt[1] = unitType & 0xff
  dv.setUint32(2, unitId >>> 0, true)
  pkt[6] = pad & 0xff
  return pkt
}

/** Build a real 1.13c S2C 0x91 SetNPCTalk packet (26B, D2Client.dll 0x6fb5c750). */
function wire0x91(act: number, npcClassIds: readonly number[]): Uint8Array {
  const pkt = new Uint8Array(26)
  const dv = new DataView(pkt.buffer)
  pkt[0] = 0x91
  pkt[1] = act & 0xff
  for (let i = 0; i < 12; i++) {
    dv.setUint16(2 + i * 2, (npcClassIds[i] ?? 0xffff) & 0xffff, true)
  }
  return pkt
}

/** Build a real 1.13c S2C 0x3E UpdateItemStats bitstream packet (D2Client.dll 0x6fb5e300). */
function wire0x3E(
  itemId: number,
  flag: 0 | 1,
  stat: number,
  value: number,
  param = 0,
): Uint8Array {
  const bw = new BitWriter()
  const uId = itemId >>> 0
  if (uId <= 0xff) {
    bw.writeBit(0).writeBits(uId, 8)
  } else if (uId <= 0xffff) {
    bw.writeBit(1).writeBit(0).writeBits(uId, 16)
  } else {
    bw.writeBit(1).writeBit(1).writeBits(uId, 32)
  }
  bw.writeBit(flag)
  bw.writeBits(stat & 0x1ff, 9)
  const uVal = value >>> 0
  if (uVal <= 0xff) {
    bw.writeBit(0).writeBits(uVal, 8)
  } else if (uVal <= 0xffff) {
    bw.writeBit(1).writeBit(0).writeBits(uVal, 16)
  } else {
    bw.writeBit(1).writeBit(1).writeBits(uVal, 32)
  }
  const uParam = param & 0xffff
  if (uParam <= 0xff) {
    bw.writeBit(0).writeBits(uParam, 8)
  } else {
    bw.writeBit(1).writeBits(uParam, 16)
  }
  bw.alignToByte()
  const body = bw.toUint8Array()
  const pkt = new Uint8Array(2 + body.length)
  pkt[0] = 0x3e
  pkt[1] = pkt.length
  pkt.set(body, 2)
  return pkt
}

/** Build a real 1.13c S2C 0x40 SetItemFlags packet (13B, D2Client.dll 0x6fb5d340). */
function wire0x40(itemId: number, flag: number, enabled: number): Uint8Array {
  const pkt = new Uint8Array(13)
  const dv = new DataView(pkt.buffer)
  pkt[0] = 0x40
  dv.setUint32(1, itemId >>> 0, true)
  dv.setUint32(5, flag >>> 0, true)
  dv.setUint32(9, enabled >>> 0, true)
  return pkt
}

describe('1.13c S2C parity: InteractionStop (0x62) & SetNPCTalk (0x91)', () => {
  it('registers canonical v1.13c handler names for 0x62, 0x40, 0x66, and 0x1C', () => {
    expect(D2GS_S2C_REGISTRY[0x62]?.name).toBe('InteractionStop')
    expect(D2GS_S2C_REGISTRY[0x62]?.d2ClientHandlerVa).toBe('0x6fb5dfd0')
    expect(D2GS_S2C_REGISTRY[0x40]?.name).toBe('SetItemFlags')
    expect(D2GS_S2C_REGISTRY[0x40]?.d2ClientHandlerVa).toBe('0x6fb5d340')
    expect(D2GS_S2C_REGISTRY[0x66]?.name).toBe('Ignore6')
    expect(D2GS_S2C_REGISTRY[0x66]?.d2ClientHandlerVa).toBe('0x6fb5c040')
    expect(D2GS_S2C_REGISTRY[0x1c]?.name).toBe('SetExpDword')
    expect(D2GS_S2C_REGISTRY[0x1c]?.d2ClientHandlerVa).toBe('0x6fb5edf0')
  })

  it('0x62 unitType=1 sets UNITFLAG_SELECTABLE (0x02) on unit+0xC4 (dwFlags) without corrupting fTypeFlag, and clears NPC interaction', () => {
    const world = new ClientWorld()
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 1, id: 50, classId: 148, x: 5010, y: 5010, lifePct: 128, flags: 0 },
    })
    const motion = world.npcMotion.getUnit(50)!
    expect(motion).toBeDefined()
    motion.dwFlags = (motion.dwFlags & ~UNITFLAG_SELECTABLE) >>> 0

    world.noteOutgoingCommand({ type: 'NpcInit', target: { unitType: 1, id: 50 } })
    expect(world.npcInteraction.npcId).toBe(50)

    world.apply(decodeD2gsS2cPacket(wire0x62(1, 50)))

    expect((motion.dwFlags & UNITFLAG_SELECTABLE) !== 0).toBe(true)
    // ClientUnit.flags holds pMonsterData->fTypeFlag (0x02 = superUnique); must not be polluted.
    const clientUnit = world.getUnit('monster', 50)!
    expect(clientUnit.flags & 0x02).toBe(0)
    expect(clientUnit.isSuperUnique).not.toBe(true)
    expect(world.npcInteraction.npcId).toBeNull()
    expect(world.npcInteraction.activeWindow).toBe('none')
    expect((motion.npcInteractFlags & 1) === 0).toBe(true)
  })

  it('0x62 unitType=1 with unknown unitId clears active NPC interaction without fabricating a ghost unit', () => {
    const world = new ClientWorld()
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 1, id: 50, classId: 148, x: 5010, y: 5010, lifePct: 128 },
    })
    world.noteOutgoingCommand({ type: 'NpcInit', target: { unitType: 1, id: 50 } })

    world.apply(decodeD2gsS2cPacket(wire0x62(1, 9999)))

    expect(world.getUnit('monster', 9999)).toBeUndefined()
    expect(world.npcInteraction.npcId).toBeNull()
  })

  it.each([2, 4, 6])(
    '0x62 unitType=%i closes all cancelable world & HUD panels (stash/cube/waypoint/orifice/trade/npc/inv) without emitting duplicate cancel cmds (D2Client.dll 0x6faf941a -> 0x6fb6e350)',
    (unitType) => {
      const world = new ClientWorld()
      const hudManager = new HudManager()
      const hudModel = new HudModel({ world, hudManager })
      const emitted: unknown[] = []
      ;(hudModel as any).emitCommand = (cmd: unknown) => emitted.push(cmd)

      // Open stash, waypoint, orifice, trade, and NPC interaction + inventory in world & HUD.
      world.apply({
        type: 'UnitAssign',
        unit: { unitType: 1, id: 50, classId: 148, x: 5010, y: 5010, lifePct: 128 },
      })
      world.noteOutgoingCommand({ type: 'NpcInit', target: { unitType: 1, id: 50 } })
      world.apply({ type: 'Trade', action: 0x10 }) // stash open
      world.apply({ type: 'Trade', source: 0x78, action: 0x78, partnerId: 77, partnerName: 'Peer' })
      world.apply({ type: 'Trade', source: 0x77, action: 0x00 }) // open trade wait panel (state 1)
      world.apply({ type: 'Trade', source: 0x77, action: 0x06 }) // active trade (state 3)
      world.apply({ type: 'OpenUi', uiId: 0, unitId: 200 }) // orifice
      ;(world as any)._waypointOpen = true
      ;(world as any)._waypointUnitId = 300
      ;(world as any)._npcInteraction = { ...world.npcInteraction, stashOpen: true, cubeOpen: true }
      hudManager.leftPanel = 'stash'
      hudManager.rightPanel = 'inv'
      hudManager.inventory.visible = true
      ;(hudManager.worldPanels as any).activePanel = 'stash'
      ;(hudManager.worldPanels as any).npcMenu = { npcId: 50, options: [], primaryOptions: [] }
      ;(hudModel as any).activeWaypointUnitId = 300

      // Ignore any commands emitted during setup auto-syncs; verify 0x62 itself emits zero cancel cmds.
      emitted.length = 0
      const seqBefore = world.closeCancelablePanelsSeq
      world.apply(decodeD2gsS2cPacket(wire0x62(unitType, 200)))

      expect(world.closeCancelablePanelsSeq).toBe(seqBefore + 1)
      expect(world.npcInteraction.stashOpen).toBe(false)
      expect(world.npcInteraction.cubeOpen).toBe(false)
      expect(world.npcInteraction.npcId).toBeNull()
      expect(world.npcInteraction.activeWindow).toBe('none')
      expect(world.waypointOpen).toBe(false)
      expect(world.trade.active).toBe(false)
      expect(world.trade.pendingModal).toBeNull()
      expect(world.getUnit('object', 200)).toBeUndefined()

      // Sync into HUD: all cancelable panels close silently with no redundant C2S cancel packet.
      hudModel.syncFromWorld()
      expect(hudManager.leftPanel).toBe('none')
      expect(hudManager.rightPanel).toBe('none')
      expect(hudManager.inventory.visible).toBe(false)
      expect(hudManager.worldPanels.npcMenu).toBeNull()
      expect(hudManager.worldPanels.npcSpeech).toBeNull()
      expect(hudManager.worldPanels.activePanel).toBe('none')
      expect(emitted).toEqual([])
    },
  )

  it('0x62 unitType=2 clears vendor shop, cancels close button, closes helpOverlayOpen (0x0D), clears npcMenu before closeNpcSpeech, and preserves automap (0x0A)', () => {
    const world = new ClientWorld()
    const hudManager = new HudManager()
    let automapMode: 'off' | 'full' = 'full'
    const fakeAutomap = {
      getMode: () => automapMode,
      requestVisibilityToggle: () => {
        automapMode = automapMode === 'off' ? 'full' : 'off'
      },
    }
    const hudModel = new HudModel({ world, hudManager, automap: fakeAutomap as any })
    const emitted: unknown[] = []
    ;(hudModel as any).emitCommand = (cmd: unknown) => emitted.push(cmd)

    hudManager.leftPanel = 'vendor'
    hudManager.helpOverlayOpen = true
    hudManager.worldPanels.vendorNpcId = 148
    ;(hudManager.worldPanels as any).activeVendorDescriptor = { npcId: 148 }
    ;(hudManager.worldPanels as any).npcMenu = { npcId: 148, options: [], primaryOptions: [] }
    ;(hudModel as any).lastSyncedVendorKey = '148:v1'

    let cancelCloseCalls = 0
    const origCancelClose = hudManager.worldPanels.cancelCloseButton.bind(hudManager.worldPanels)
    hudManager.worldPanels.cancelCloseButton = () => {
      cancelCloseCalls++
      origCancelClose()
    }
    let npcMenuDuringCloseSpeech: unknown = 'not-called'
    const origCloseSpeech = hudManager.worldPanels.closeNpcSpeech.bind(hudManager.worldPanels)
    hudManager.worldPanels.closeNpcSpeech = () => {
      npcMenuDuringCloseSpeech = hudManager.worldPanels.npcMenu
      origCloseSpeech()
    }

    emitted.length = 0
    world.apply(decodeD2gsS2cPacket(wire0x62(2, 148)))
    hudModel.syncFromWorld()

    expect(hudManager.leftPanel).toBe('none')
    expect(cancelCloseCalls).toBeGreaterThanOrEqual(1)
    expect(hudManager.worldPanels.vendorNpcId).toBeNull()
    expect(hudManager.worldPanels.activeVendorDescriptor).toBeNull()
    expect((hudModel as any).lastSyncedVendorKey).toBeNull()
    expect(hudManager.helpOverlayOpen).toBe(false)
    expect(npcMenuDuringCloseSpeech).toBeNull()
    expect(automapMode).toBe('full')
    expect(emitted).toEqual([])
  })

  it.each([0, 3, 5, 7, 255])(
    '0x62 unitType=%i is a strict no-op (D2Client.dll 0x6faf9395 / 0x6faf9423)',
    (unitType) => {
      const world = new ClientWorld()
      world.apply({
        type: 'UnitAssign',
        unit: { unitType: 1, id: 50, classId: 148, x: 5010, y: 5010, lifePct: 128 },
      })
      world.noteOutgoingCommand({ type: 'NpcInit', target: { unitType: 1, id: 50 } })
      world.apply({ type: 'Trade', action: 0x10 })
      const seqBefore = world.closeCancelablePanelsSeq

      world.apply(decodeD2gsS2cPacket(wire0x62(unitType, 50)))

      expect(world.npcInteraction.npcId).toBe(50)
      expect(world.npcInteraction.stashOpen).toBe(true)
      expect(world.closeCancelablePanelsSeq).toBe(seqBefore)
    },
  )

  it('0x91 stores raw u16 NPC classIds in separate bWelcomeBack flags (not intro-played or a 192-bit bitmask) (D2Client.dll 0x6faf5dd0)', () => {
    const world = new ClientWorld()
    // Only Akara (148) flagged; slots 1..11 are 0xFFFF (including slots 9..11 covering bits 144..191).
    world.apply(decodeD2gsS2cPacket(wire0x91(0, [148])))

    // D2Client.dll 0x6FAF5DD0..0x6FAF5E19 writes byte +0x12 (bWelcomeBack), NOT intro-played.
    expect(world.hasNpcWelcomeBack(148)).toBe(true)
    expect(world.hasNpcIntroPlayed(0, 148)).toBe(false)
    // Act 1 NPCs (146..155) except 148 must NOT be falsely flagged.
    for (const hcIdx of [146, 147, 150, 154, 155]) {
      expect(world.hasNpcWelcomeBack(hcIdx), `Act1 hcIdx=${hcIdx}`).toBe(false)
    }
    // Act 2 NPCs (175..191) must NOT be falsely flagged either.
    for (const hcIdx of [175, 176, 177, 178, 190, 191]) {
      expect(world.hasNpcWelcomeBack(hcIdx), `Act2 hcIdx=${hcIdx}`).toBe(false)
    }
    // ClassIds whose bit happens to be set in 148 (0x0094 -> bits 2, 4, 7) must NOT be flagged.
    for (const bitIdx of [2, 4, 7]) {
      expect(world.hasNpcWelcomeBack(bitIdx), `bitIdx=${bitIdx}`).toBe(false)
    }
  })

  it('0x91 enforces exact MonStats upper bound (w < 734, incl. w < 146) and ignores pkt[1] act byte (D2Client.dll 0x6faf5de0..0x6faf5e1d)', () => {
    const world = new ClientWorld()
    // Packet carries act=3, includes classIds 0, 42 (< 146), 733 (max valid), 734 (out of bounds), 1000, 0xFFFF.
    world.apply(decodeD2gsS2cPacket(wire0x91(3, [0, 42, 175, 733, 734, 1000, 0xffef, 0xffff])))

    // Act-independent matching (pkt[1] ignored at 0x6faf5de0).
    expect(world.hasNpcWelcomeBack(0)).toBe(true)
    expect(world.hasNpcWelcomeBack(42)).toBe(true)
    expect(world.hasNpcWelcomeBack(175)).toBe(true)
    expect(world.hasNpcWelcomeBack(733)).toBe(true)

    // Out-of-bounds (>= 734) skipped by `cmp ecx, [eax+0xa80]; jge` (0x6faf5df5).
    expect(world.hasNpcWelcomeBack(734)).toBe(false)
    expect(world.hasNpcWelcomeBack(1000)).toBe(false)
    expect(world.hasNpcWelcomeBack(0xffef)).toBe(false)
    expect(world.hasNpcWelcomeBack(0xffff)).toBe(false)

    // Reset clears welcome-back table (D2Client.dll 0x6faf6a30).
    world.reset()
    expect(world.hasNpcWelcomeBack(175)).toBe(false)
  })
})

describe('1.13c S2C parity: Gold/Exp stat deltas (0x19..0x1C) & Item stat/flag sync (0x3E, 0x40)', () => {
  it('0x19 GoldToInvByte updates selfUnit.stats stat 14 with param=0 (never leaks param=1) and wraps modulo 2^32 (D2Client.dll 0x6fb5ee38..0x6fb5ee9d)', () => {
    const world = new ClientWorld()
    world.apply({
      type: 'UnitAssign',
      isSelf: true,
      unit: { unitType: 0, id: 1, classId: 1, name: 'Sorc', x: 5000, y: 5000 },
    })
    // Set initial gold = 1000 via 0x1E (u8 stat=14, u16LE 1000)
    world.apply(decodeD2gsS2cPacket(new Uint8Array([0x1e, 14, 0xe8, 0x03])))
    const selfUnit = world.getUnit('player', 1)!
    expect(world.self.gold).toBe(1000)
    expect(selfUnit.stats.get(14, 0)).toBe(1000)

    // Apply 0x19 GoldToInvByte(+42)
    world.apply(decodeD2gsS2cPacket(new Uint8Array([0x19, 42])))
    expect(world.self.gold).toBe(1042)
    expect(world.self.stats.get(14, 0)).toBe(1042)
    expect(world.self.stats.has(14, 1)).toBe(false)
    expect(selfUnit.stats.get(14, 0)).toBe(1042)
    expect(selfUnit.stats.has(14, 1)).toBe(false)
    expect(selfUnit.stats.get(14, 1)).toBe(0)

    // Verify 32-bit modular wrap (add esi, eax @ 0x6fb5ee4c)
    world.self.applyStat(14, 0xfffffff0, 0)
    world.apply(decodeD2gsS2cPacket(new Uint8Array([0x19, 0x25])))
    expect(world.self.gold).toBe(0x15)
    expect(world.self.stats.get(14, 0)).toBe(0x15)
    expect(selfUnit.stats.get(14, 0)).toBe(0x15)
    expect(selfUnit.stats.has(14, 1)).toBe(false)

    // Sibling sweep: 0x1A (+u8), 0x1B (+u16), 0x1C (absolute u32) all target stat 13 param=0 with 32-bit wrap
    world.apply(decodeD2gsS2cPacket(new Uint8Array([0x1c, 0xf0, 0xff, 0xff, 0xff])))
    expect(selfUnit.stats.get(13, 0)).toBe(0xfffffff0)
    world.apply(decodeD2gsS2cPacket(new Uint8Array([0x1a, 0x20])))
    expect(selfUnit.stats.get(13, 0)).toBe(0x10)
    world.apply(decodeD2gsS2cPacket(new Uint8Array([0x1b, 0x00, 0x01])))
    expect(selfUnit.stats.get(13, 0)).toBe(0x110)
    expect(selfUnit.stats.has(13, 1)).toBe(false)
  })

  it('0x3E gates SetUnitStat on flag===1, forces layer=0, and triggers equipment recalc only when stat!==70 (D2Client.dll 0x6fb35a23..0x6fb35a4a)', () => {
    const world = new ClientWorld()
    world.apply({
      type: 'UnitAssign',
      isSelf: true,
      unit: { unitType: 0, id: 1, classId: 1, name: 'Sorc', x: 5000, y: 5000 },
    })
    const armor = makeItem({
      id: 101,
      code: 'qui',
      container: 'equipment',
      location: 1,
      bodyLoc: 3,
      equippedSlot: 3,
      curDurability: 12,
      durability: 12,
      stats: [{ statId: 72, param: 0, value: 12 }],
    })
    world.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: armor })

    // flag=0 must NOT write stat 72 or curDurability (0x6fb35a23: cmp byte [esp+0xc], 1; jne),
    // but still invokes equipment recalc (0x6fb35a3d..0x6fb35a43) because stat != 0x46.
    const recalc0 = world.equipmentRecalcSeq
    world.apply(decodeD2gsS2cPacket(wire0x3E(101, 0, 72, 5, 7)))
    const afterFlag0 = world.containers.allById.get(101)!
    expect(afterFlag0.curDurability).toBe(12)
    expect(afterFlag0.stats.find((s) => s.statId === 72)?.value).toBe(12)
    expect(world.equipmentRecalcSeq).toBe(recalc0 + 1)

    // flag=1 with non-zero wire param=9 MUST write at hardcoded layer=0 (0x6fb35a2a: push 0x0).
    world.apply(decodeD2gsS2cPacket(wire0x3E(101, 1, 72, 9, 9)))
    const afterFlag1 = world.containers.allById.get(101)!
    expect(afterFlag1.curDurability).toBe(9)
    const durEntries = afterFlag1.stats.filter((s) => s.statId === 72)
    expect(durEntries).toEqual([{ statId: 72, value: 9, param: 0 }])
    expect(world.equipmentRecalcSeq).toBe(recalc0 + 2)
  })

  it('0x3E encoder defaults flag=1 for StatSet/UnitStatUpdate (preserving explicit flag=0) and normalizer retains UnitStatUpdate.flag', () => {
    const [defaultPkt] = encodeTypedServerEventToS2cPackets({
      type: 'StatSet',
      unit: { unitType: 4, id: 101 },
      stat: 72,
      value: 14,
    })
    expect(decodeD2gsS2cPacket(defaultPkt!)).toMatchObject({ type: 'StatSet', stat: 72, value: 14, flag: 1 })

    const [explicitZeroPkt] = encodeTypedServerEventToS2cPackets({
      type: 'StatSet',
      unit: { unitType: 4, id: 101 },
      stat: 72,
      value: 14,
      flag: 0,
    })
    expect(decodeD2gsS2cPacket(explicitZeroPkt!)).toMatchObject({ type: 'StatSet', stat: 72, value: 14, flag: 0 })

    const [unitUpdatePkt] = encodeTypedServerEventToS2cPackets({
      type: 'UnitStatUpdate',
      unitType: 4,
      unitId: 101,
      statId: 72,
      value: 11,
    })
    expect(decodeD2gsS2cPacket(unitUpdatePkt!)).toMatchObject({ type: 'StatSet', stat: 72, value: 11, flag: 1 })

    // ClientWorld normalization of UnitStatUpdate preserves explicit flag=0 vs flag=1.
    const world = new ClientWorld()
    const armor = makeItem({
      id: 105,
      code: 'qui',
      curDurability: 10,
      durability: 12,
      stats: [{ statId: 72, param: 0, value: 10 }],
    })
    world.apply({ type: 'ItemEvent', action: 0x04, container: 'inventory', item: armor })
    world.apply({ type: 'UnitStatUpdate', unitType: 4, unitId: 105, statId: 72, value: 3, flag: 0 } as any)
    expect(world.containers.allById.get(105)!.curDurability).toBe(10)
    world.apply({ type: 'UnitStatUpdate', unitType: 4, unitId: 105, statId: 72, value: 7, flag: 1 } as any)
    expect(world.containers.allById.get(105)!.curDurability).toBe(7)
  })

  it('0x3E stat 70 (quantity > 0) clears ITEM_FLAG_TARGETING (0x04) & ITEM_FLAG_NOEQUIP (0x4000) without clearing ITEM_FLAG_BROKEN (0x100) or running recalc (D2Client.dll 0x6fb35a4d..0x6fb35a96)', () => {
    const world = new ClientWorld()
    const initialFlags =
      (ITEM_FLAG_IDENTIFIED | ITEM_FLAG_TARGETING | ITEM_FLAG_NOEQUIP | ITEM_FLAG_BROKEN) >>> 0
    const jav = makeItem({
      id: 202,
      code: 'jav',
      flags: initialFlags,
      rawFlags: initialFlags,
      identified: true,
      broken: true,
      quantity: 0,
      stats: [{ statId: 70, param: 0, value: 0 }],
    })
    world.apply({ type: 'ItemEvent', action: 0x04, container: 'inventory', item: jav })

    // quantity == 0 does NOT clear 0x04 or 0x4000 (0x6fb35a4d: test edi, edi; jle).
    const recalcBefore = world.equipmentRecalcSeq
    world.apply(decodeD2gsS2cPacket(wire0x3E(202, 1, 70, 0, 0)))
    const atZero = world.containers.allById.get(202)!
    expect(atZero.rawFlags & ITEM_FLAG_TARGETING).toBe(ITEM_FLAG_TARGETING)
    expect(atZero.rawFlags & ITEM_FLAG_NOEQUIP).toBe(ITEM_FLAG_NOEQUIP)
    expect(atZero.rawFlags & ITEM_FLAG_BROKEN).toBe(ITEM_FLAG_BROKEN)
    expect(atZero.broken).toBe(true)
    expect(world.equipmentRecalcSeq).toBe(recalcBefore)

    // quantity > 0 clears 0x04 and 0x4000, preserves 0x100 (broken) and 0x10 (identified), skips recalc.
    world.apply(decodeD2gsS2cPacket(wire0x3E(202, 1, 70, 15, 0)))
    const afterReplenish = world.containers.allById.get(202)!
    expect(afterReplenish.quantity).toBe(15)
    expect(afterReplenish.rawFlags & ITEM_FLAG_TARGETING).toBe(0)
    expect(afterReplenish.rawFlags & ITEM_FLAG_NOEQUIP).toBe(0)
    expect(afterReplenish.flags & (ITEM_FLAG_TARGETING | ITEM_FLAG_NOEQUIP)).toBe(0)
    expect(afterReplenish.rawFlags & ITEM_FLAG_BROKEN).toBe(ITEM_FLAG_BROKEN)
    expect(afterReplenish.broken).toBe(true)
    expect(afterReplenish.rawFlags & ITEM_FLAG_IDENTIFIED).toBe(ITEM_FLAG_IDENTIFIED)
    expect(world.equipmentRecalcSeq).toBe(recalcBefore)
  })

  it('0x3E stat 204 (item_charged_skill) decodes skillId=param>>>6/level=param&0x3F, clamps [0,maxCharges], rejects miss & invalid max, and recurses into socketed items (D2Client.dll 0x6fb359dd -> 0x6fb32210)', () => {
    const world = new ClientWorld()
    const teleLvl2Param = (54 << 6) | 2 // skill 54, level 2
    const fireBoltLvl3Param = (36 << 6) | 3 // skill 36, level 3
    const zeroMaxParam = (47 << 6) | 1 // invalid maxCharges=0
    const jewel = makeItem({
      id: 302,
      code: 'jew',
      container: 'socket',
      location: 6,
      ownerType: 4,
      ownerId: 301,
      inSocket: true,
      rawFlags: ITEM_FLAG_INSOCKET | ITEM_FLAG_IDENTIFIED,
      flags: ITEM_FLAG_INSOCKET | ITEM_FLAG_IDENTIFIED,
      identified: true,
      stats: [{ statId: 204, param: fireBoltLvl3Param, value: (12 << 8) | 10 }],
    })
    const staff = makeItem({
      id: 301,
      code: 'bst',
      socketed: true,
      rawFlags: ITEM_FLAG_SOCKETED | ITEM_FLAG_IDENTIFIED,
      flags: ITEM_FLAG_SOCKETED | ITEM_FLAG_IDENTIFIED,
      identified: true,
      stats: [
        { statId: 204, param: teleLvl2Param, value: (25 << 8) | 20 },
        { statId: 204, param: zeroMaxParam, value: (0 << 8) | 5 },
      ],
      socketedItems: [jewel],
    })
    world.apply({ type: 'ItemEvent', action: 0x04, container: 'inventory', item: staff })

    // 1. Clamps charges > maxCharges down to maxCharges (works even when flag=0, since 0xCC bypasses flag check).
    world.apply(decodeD2gsS2cPacket(wire0x3E(301, 0, 204, 99, teleLvl2Param)))
    const teleStat = world.containers.allById.get(301)!.stats.find((s) => s.param === teleLvl2Param)!
    expect(teleStat.value).toBe((25 << 8) | 25)
    expect(world.self.skillCharges?.get(54)).toBe(25)

    // 2. Miss (wrong level or missing skill) does NOT push a bogus maxCharges=0 entry.
    const countBeforeMiss = world.containers.allById.get(301)!.stats.length
    world.apply(decodeD2gsS2cPacket(wire0x3E(301, 1, 204, 7, (54 << 6) | 5)))
    // Also rawParam < 64 has skillId = 0 (not rawParam!); must NOT treat 36 as skillId 36.
    world.apply(decodeD2gsS2cPacket(wire0x3E(301, 1, 204, 4, 36)))
    expect(world.containers.allById.get(301)!.stats).toHaveLength(countBeforeMiss)
    expect(world.self.skillCharges?.has(36)).toBe(false)

    // 3. Existing entry with maxCharges == 0 is rejected (0x6fb322b1: test eax, eax; jle).
    world.apply(decodeD2gsS2cPacket(wire0x3E(301, 1, 204, 2, zeroMaxParam)))
    expect(world.containers.allById.get(301)!.stats.find((s) => s.param === zeroMaxParam)!.value).toBe(5)
    expect(world.self.skillCharges?.has(47)).toBe(false)

    // 4. Recurses into socketed child item (0x6fb32263..0x6fb322a3) and clamps to child's maxCharges.
    world.apply(decodeD2gsS2cPacket(wire0x3E(301, 1, 204, 6, fireBoltLvl3Param)))
    const sockChild = world.containers.sockets.get(301)![0]!
    expect(sockChild.stats.find((s) => s.statId === 204)!.value).toBe((12 << 8) | 6)
    expect(world.self.skillCharges?.get(36)).toBe(6)
    // Socketed clamp check
    world.apply(decodeD2gsS2cPacket(wire0x3E(301, 1, 204, 200, fireBoltLvl3Param)))
    expect(world.containers.sockets.get(301)![0]!.stats.find((s) => s.statId === 204)!.value).toBe(
      (12 << 8) | 12,
    )
    expect(world.self.skillCharges?.get(36)).toBe(12)
    // Host item did not gain a duplicate entry.
    expect(world.containers.allById.get(301)!.stats).toHaveLength(countBeforeMiss)
  })

  it('0x40 SetItemFlags syncs all derived ItemData boolean fields from rawFlags on both set and clear (D2Client.dll 0x6fb321b0)', () => {
    const world = new ClientWorld()
    const item = makeItem({ id: 404, code: 'swd', flags: 0, rawFlags: 0 })
    world.apply({ type: 'ItemEvent', action: 0x04, container: 'inventory', item })

    const flagPairs: readonly (readonly [number, keyof ItemData])[] = [
      [ITEM_FLAG_EQUIPPED, 'equipped'],
      [ITEM_FLAG_INSOCKET, 'inSocket'],
      [ITEM_FLAG_IDENTIFIED, 'identified'],
      [ITEM_FLAG_BROKEN, 'broken'],
      [ITEM_FLAG_SOCKETED, 'socketed'],
      [ITEM_FLAG_NEWITEM, 'newItem'],
      [ITEM_FLAG_ISEAR, 'isEar'],
      [ITEM_FLAG_STARTERITEM, 'starterItem'],
      [ITEM_FLAG_COMPACT, 'compact'],
      [ITEM_FLAG_COMPACT, 'simple'],
      [ITEM_FLAG_ETHEREAL, 'ethereal'],
      [ITEM_FLAG_PERSONALIZED, 'personalized'],
      [ITEM_FLAG_RUNEWORD, 'runeword'],
    ]

    const allBits = flagPairs.reduce((acc, [bit]) => (acc | bit) >>> 0, 0)
    world.apply(decodeD2gsS2cPacket(wire0x40(404, allBits, 1)))
    const afterSet = world.containers.allById.get(404)!
    expect(afterSet.rawFlags).toBe(allBits)
    expect(afterSet.flags).toBe(allBits)
    for (const [, field] of flagPairs) {
      expect(afterSet[field], `set ${field}`).toBe(true)
    }

    // Clear a subset (ethereal | runeword | compact | identified) and verify exact partial clear.
    const clearBits = (ITEM_FLAG_ETHEREAL | ITEM_FLAG_RUNEWORD | ITEM_FLAG_COMPACT | ITEM_FLAG_IDENTIFIED) >>> 0
    world.apply(decodeD2gsS2cPacket(wire0x40(404, clearBits, 0)))
    const afterClear = world.containers.allById.get(404)!
    expect(afterClear.rawFlags).toBe((allBits & ~clearBits) >>> 0)
    expect(afterClear.ethereal).toBe(false)
    expect(afterClear.runeword).toBe(false)
    expect(afterClear.compact).toBe(false)
    expect(afterClear.simple).toBe(false)
    expect(afterClear.identified).toBe(false)
    // Remaining flags stay true.
    expect(afterClear.equipped).toBe(true)
    expect(afterClear.inSocket).toBe(true)
    expect(afterClear.broken).toBe(true)
    expect(afterClear.socketed).toBe(true)
    expect(afterClear.newItem).toBe(true)
    expect(afterClear.isEar).toBe(true)
    expect(afterClear.starterItem).toBe(true)
    expect(afterClear.personalized).toBe(true)
  })
})
