/**
 * Client Wave C4 — L2/L3 Semantic Parity Regression Suite (v1.13c).
 *
 * Verifies every single sub-defect across all 9 P1 client S2C opcodes:
 * - #2129: `0x27` NPCInfo, `0x28` QuestInfo, `0x58` OpenUiBox
 * - #2133: `0x77` ButtonActions, `0x78` TradePartnerInfo
 * - #2135: `0x50` QuestItemState, `0x5D` QuestStatus, `0x60` TownPortalState, `0x82` PortalOwnership
 *
 * Ground truth: `D2Client.dll` v1.13c handlers (`0x6FB2DE50`, `0x6FAFB8A0`, `0x6FB50250`,
 * `0x6FB09ED0`, `0x6FB5BFD0`, `0x6FB12E60`, `0x6FACE160`, `0x6FAD47A0`, `0x6FB5D160`).
 */
import { describe, expect, it } from 'vitest'
import {
  ClickButtonId,
  decode0x27NpcInfo,
  decode0x28QuestInfo,
  decode0x50QuestItemState,
  decode0x58OpenUi,
  decode0x5DQuestStatus,
  decode0x60TownPortalState,
  decode0x77ButtonActions,
  decode0x78TradePartnerInfo,
  decode0x82PortalOwnership,
  type ItemData,
} from '../../src/netproto/index.ts'
import { ClientWorld } from '../../src/client/world/client-world.ts'
import { OnlineSession } from '../../src/client/session/online-session.ts'
import { PLAYER_SOUND_TABLE_0x6FBA7694 } from '../../src/client/audio/d2gs-play-sound-113c.ts'
import { QuestLogState } from '../../src/client/world/quest-log-state.ts'
import { UI_113C } from '../../src/client/ui/ui-policy-113c.ts'

function wire0x27(
  unitType: number,
  unitId: number,
  count: number,
  slots: ReadonlyArray<readonly [number, number]>,
): Uint8Array {
  const pkt = new Uint8Array(40)
  const dv = new DataView(pkt.buffer)
  pkt[0] = 0x27
  pkt[1] = unitType & 0xff
  dv.setUint32(2, unitId >>> 0, true)
  pkt[6] = count & 0xff
  for (let i = 0; i < Math.min(8, slots.length); i++) {
    const [menu, strId] = slots[i]!
    pkt[8 + i * 4] = menu & 0xff
    dv.setUint16(8 + i * 4 + 2, strId & 0xffff, true)
  }
  return pkt
}

function wire0x28(updateType: number, unitId: number, timer: number, word1 = 0): Uint8Array {
  const pkt = new Uint8Array(103)
  const dv = new DataView(pkt.buffer)
  pkt[0] = 0x28
  pkt[1] = updateType & 0xff
  dv.setUint32(2, unitId >>> 0, true)
  pkt[6] = timer & 0xff
  dv.setUint16(7 + 2, word1 & 0xffff, true)
  return pkt
}

function wire0x50(words: readonly number[]): Uint8Array {
  const pkt = new Uint8Array(15)
  const dv = new DataView(pkt.buffer)
  pkt[0] = 0x50
  for (let i = 0; i < Math.min(7, words.length); i++) {
    dv.setUint16(1 + i * 2, words[i]! & 0xffff, true)
  }
  return pkt
}

function wire0x58(unitId: number, action: number, extra = 0): Uint8Array {
  const pkt = new Uint8Array(7)
  pkt[0] = 0x58
  new DataView(pkt.buffer).setUint32(1, unitId >>> 0, true)
  pkt[5] = action & 0xff
  pkt[6] = extra & 0xff
  return pkt
}

function wire0x5D(q: number, flags: number, state = 0, extra = 0): Uint8Array {
  const pkt = new Uint8Array(6)
  const dv = new DataView(pkt.buffer)
  pkt[0] = 0x5d
  pkt[1] = q & 0xff
  pkt[2] = flags & 0xff
  pkt[3] = state & 0xff
  dv.setInt16(4, extra, true)
  return pkt
}

function wire0x60(flags: number, areaId: number, localId: number): Uint8Array {
  const pkt = new Uint8Array(7)
  pkt[0] = 0x60
  pkt[1] = flags & 0xff
  pkt[2] = areaId & 0xff
  new DataView(pkt.buffer).setUint32(3, localId >>> 0, true)
  return pkt
}

function wire0x78(name: string, partnerId: number): Uint8Array {
  const pkt = new Uint8Array(21)
  pkt[0] = 0x78
  for (let i = 0; i < Math.min(16, name.length); i++) pkt[1 + i] = name.charCodeAt(i)
  new DataView(pkt.buffer).setUint32(17, partnerId >>> 0, true)
  return pkt
}

function wire0x82(ownerId: number, name: string, localId: number, remoteId: number): Uint8Array {
  const pkt = new Uint8Array(29)
  const dv = new DataView(pkt.buffer)
  pkt[0] = 0x82
  dv.setUint32(1, ownerId >>> 0, true)
  for (let i = 0; i < Math.min(16, name.length); i++) pkt[5 + i] = name.charCodeAt(i)
  dv.setUint32(21, localId >>> 0, true)
  dv.setUint32(25, remoteId >>> 0, true)
  return pkt
}

function makeCursorRing(id = 7001): ItemData {
  return {
    id,
    itemId: id,
    opcode: 0x9c,
    action: 0x02,
    category: 4,
    flags: 0x10,
    rawFlags: 0x10,
    version: 101,
    location: 4,
    container: 'cursor',
    bodyLoc: 0,
    equippedSlot: 0,
    gridX: 0,
    gridY: 0,
    storePage: 0,
    storagePage: 0,
    worldX: 0,
    worldY: 0,
    x: 0,
    y: 0,
    code: 'rin',
    rawCode: 'rin ',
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
    equipped: false,
    socketedChildCount: 0,
    usedSockets: 0,
    totalSockets: 0,
    quality: 4,
    ilvl: 20,
    invWidth: 1,
    invHeight: 1,
    stats: [],
    setBonusStats: [],
    runewordStats: [],
  }
}

function createTestSession(): OnlineSession {
  const session = new OnlineSession()
  session.hudManager.resize(800, 600)
  session.handleServerEvent({ type: 'LoadAct', act: 0, mapSeed: 0x12345678, areaId: 1 })
  session.handleServerEvent({
    type: 'UnitAssign',
    isSelf: true,
    unit: { unitType: 0, id: 1, classId: 1, name: 'SorcHero', x: 5000, y: 5000 },
  })
  ;(session as unknown as { gameAdapter: unknown }).gameAdapter = {
    state: 'open',
    send: () => {},
  }
  return session
}

describe('Wave C4 — #2129 S2C 0x27 NPCInfo (D2Client 0x6FB2DE50)', () => {
  it('routes unitType=2 slot[0].menu=3 to standalone banner without count===1 or existing object unit', () => {
    const world = new ClientWorld()
    world.lang = 'ENG'
    // Populate an existing monster message list & object unit to verify isolation
    world.apply({ type: 'UnitAssign', unit: { unitType: 2, id: 50, classId: 72, x: 5002, y: 5002 } })
    world.apply(decode0x27NpcInfo(wire0x27(1, 5, 1, [[0, 64]])))
    const prevList = world.npcMessageList

    // Case 1: absent object (unitId=0, count=4, menu=3) still displays standalone banner
    world.apply(decode0x27NpcInfo(wire0x27(2, 0, 4, [[3, 3708]])))
    expect(world.standaloneObjectBanner).not.toBeNull()
    expect(world.standaloneObjectBanner?.stringId).toBe(3708)
    expect(world.standaloneObjectBanner?.textEn).toContain('Horadric Malus')
    expect(world.npcMessageList).toEqual(prevList)

    // Case 2: present object (unitId=50, count=2, menu=3) uses standalone banner, NOT unit overheadText
    world.apply(decode0x27NpcInfo(wire0x27(2, 50, 2, [[3, 3710]])))
    expect(world.standaloneObjectBanner?.stringId).toBe(3710)
    expect(world.getUnit('object', 50)?.overheadText).toBeUndefined()
  })

  it('routes unitType=2 slot[0].menu!==3 to object speech scroll even when count===0, menu>3, or unitId===0', () => {
    const world = new ClientWorld()
    world.lang = 'ENG'
    world.apply(decode0x27NpcInfo(wire0x27(2, 0, 0, [[5, 3708]])))
    expect(world.objectSpeechDialog).toMatchObject({
      unitId: 0,
      objectClassId: 0,
      stringId: 3708,
      menu: 5,
    })
    expect(world.npcInteraction.unitType).toBe(2)
    expect(world.npcInteraction.messages).toEqual([{ menu: 5, stringId: 3708 }])

    // Existing object records its u16 classId at [0x6fbc3af4]
    world.apply({ type: 'UnitAssign', unit: { unitType: 2, id: 70, classId: 152, x: 5000, y: 5000 } })
    world.apply(decode0x27NpcInfo(wire0x27(2, 70, 0, [[7, 3710]])))
    expect(world.objectSpeechDialog?.objectClassId).toBe(152)
    expect(world.objectSpeechDialog?.unitId).toBe(70)
    expect(world.objectSpeechDialog?.stringId).toBe(3710)
  })

  it('frees and nulls npcMessageList for unitType outside {1,2} without polluting _npcInfoByUnitId or npcId', () => {
    const world = new ClientWorld()
    world.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 5, classId: 148, x: 5001, y: 5001 } })
    world.noteOutgoingCommand({ type: 'NpcInit', target: { unitType: 1, id: 5 } })
    world.apply(decode0x27NpcInfo(wire0x27(1, 5, 1, [[0, 64]])))
    expect(world.npcMessageList).toEqual([{ menu: 0, stringId: 64 }])

    // unitType=0 (or 3) -> 0x6fb2df92: free & null gpNpcMessageList only
    world.apply(decode0x27NpcInfo(wire0x27(3, 999, 1, [[0, 67]])))
    expect(world.npcMessageList).toBeNull()
    expect(world.getNpcMessages(999)).toBeUndefined()
    expect(world.npcInteraction.npcId).toBe(5)
    expect(world.npcInteraction.infoNpcId).toBe(5)
    expect(world.npcInteraction.unitType).toBe(1)
    expect(world.npcInteraction.messages).toBeUndefined()
  })

  it('keeps unitType=1 overhead strictly gated on (found && count===1 && slot[0].menu===3)', () => {
    const world = new ClientWorld()
    world.lang = 'ENG'
    // Monster absent: falls through to update npcMessageList instead of dropping
    world.apply(decode0x27NpcInfo(wire0x27(1, 444, 1, [[3, 3708]])))
    expect(world.npcMessageList).toEqual([{ menu: 3, stringId: 3708 }])

    // Monster present: attaches overhead text without overwriting npcMessageList
    world.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 444, classId: 148, x: 5001, y: 5001 } })
    world.apply(decode0x27NpcInfo(wire0x27(1, 444, 1, [[0, 64]])))
    world.apply(decode0x27NpcInfo(wire0x27(1, 444, 1, [[3, 3708]])))
    expect(world.getUnit('monster', 444)?.overheadText).toContain('Horadric Malus')
    expect(world.npcMessageList).toEqual([{ menu: 0, stringId: 64 }])
  })
})

describe('Wave C4 — #2129 S2C 0x28 QuestInfo (D2Client 0x6FAFB8A0)', () => {
  it('uses raw unit-type lookup (no 0->1 fallback), sends C2S 0x30(timer, id) on miss incl. unitId=0 & type>6, and clears pending interactions', () => {
    const session = createTestSession()
    // Monster #148 exists, but NO player #148 exists
    session.handleServerEvent({
      type: 'UnitAssign',
      unit: { unitType: 1, id: 148, classId: 148, name: 'Akara', x: 5002, y: 5000, lifePct: 128, mode: 1 },
    })

    // Seed non-NPC pending interaction state (object & warp) + pre-existing quest word
    const mapper = session.commandMapper as unknown as {
      pendingObjectInteractId: number | null
      pendingWarpInteractId: number | null
      pendingItemPickupId: number | null
    }
    mapper.pendingObjectInteractId = 321
    mapper.pendingWarpInteractId = 654
    mapper.pendingItemPickupId = 987
    session.handleServerEvent(decode0x28QuestInfo(wire0x28(6, 0, 0, 0x0004)))
    expect(session.world.quests[1]).toBe(0x0004)

    // 1) updateType=0, unitId=148 -> must NOT fall back to monster #148; sends C2S 0x30(timer=7, id=148)
    let before = session.getSentCommands().length
    session.handleServerEvent(decode0x28QuestInfo(wire0x28(0, 148, 7, 0xffff)))
    let sent = session.getSentCommands().slice(before)
    expect(sent.map((c) => c.type)).toEqual(['NpcCancel'])
    expect(sent[0]).toEqual({ type: 'NpcCancel', target: { unitType: 7, id: 148 }, npcId: 148 })
    expect(session.world.quests[1]).toBe(0x0004) // quests NOT overwritten on miss
    expect(mapper.pendingObjectInteractId).toBeNull()
    expect(mapper.pendingWarpInteractId).toBeNull()
    expect(mapper.pendingItemPickupId).toBeNull()

    // 2) unitId=0 miss still sends C2S 0x30(timer=0x19, id=0)
    before = session.getSentCommands().length
    session.handleServerEvent(decode0x28QuestInfo(wire0x28(1, 0, 0x19, 0xaaaa)))
    sent = session.getSentCommands().slice(before)
    expect(sent).toEqual([{ type: 'NpcCancel', target: { unitType: 0x19, id: 0 }, npcId: 0 }])

    // 3) updateType=9 (>6) miss still sends C2S 0x30(timer=0x42, id=55)
    before = session.getSentCommands().length
    session.handleServerEvent(decode0x28QuestInfo(wire0x28(9, 55, 0x42, 0xbbbb)))
    sent = session.getSentCommands().slice(before)
    expect(sent).toEqual([{ type: 'NpcCancel', target: { unitType: 0x42, id: 55 }, npcId: 55 }])
  })

  it('on hit clears overlay 0x48/wantsInteract on interactable monsters (0x6FAF6770), sets target flags|=0x02, copies quests, and sends C2S 0x2F(type, id)', () => {
    const session = createTestSession()
    session.handleServerEvent({
      type: 'UnitAssign',
      unit: { unitType: 1, id: 148, classId: 148, name: 'Akara', x: 5002, y: 5000, lifePct: 128, mode: 1 },
    })
    session.handleServerEvent({
      type: 'UnitAssign',
      unit: { unitType: 1, id: 154, classId: 154, name: 'Charsi', x: 5003, y: 5000, lifePct: 128, mode: 1 },
    })
    session.handleServerEvent({
      type: 'UnitAssign',
      unit: { unitType: 1, id: 200, classId: 1, name: 'Skeleton', x: 5004, y: 5000, lifePct: 128, mode: 1 },
    })
    const akara = session.world.getUnit('monster', 148)!
    const charsi = session.world.getUnit('monster', 154)!
    const skel = session.world.getUnit('monster', 200)!
    akara.flags = 0
    const makeNpcAlertOverlay = () => ({
      overlayId: 0x48,
      token: 'npcalert',
      frame: 0,
      totalFrames: 1,
      animRate: 256,
      loop: true,
      blendMode: 0,
      yOffset: 0,
      startedAtMs: 0,
      ageTicks: 0,
      maxTicks: 0,
      lightRadius: 0,
      lightColor: [0, 0, 0] as const,
    })
    charsi.wantsInteract = true
    charsi.overlays.push(makeNpcAlertOverlay())
    skel.overlays.push(makeNpcAlertOverlay())

    const before = session.getSentCommands().length
    session.handleServerEvent(decode0x28QuestInfo(wire0x28(1, 148, 3, 0x2002)))
    const sent = session.getSentCommands().slice(before)

    expect(akara.flags & 0x02).toBe(0x02)
    expect(charsi.wantsInteract).toBe(false)
    expect(charsi.overlays.some((o) => o.overlayId === 0x48)).toBe(false)
    // Non-interactable monster (MonStats.interact === false) untouched by 0x6faf6770
    expect(skel.overlays.some((o) => o.overlayId === 0x48)).toBe(true)
    expect(session.world.quests[1]).toBe(0x2002)
    expect(sent[0]).toEqual({ type: 'NpcInit', target: { unitType: 1, id: 148 } })
    expect(sent.some((c) => c.type === 'NpcCancel')).toBe(false)
  })
})

describe('Wave C4 — #2129 S2C 0x58 OpenUiBox (D2Client 0x6FB50250)', () => {
  it('action=5 unconditionally clears non-hst cursor item when extra===0, pushes sound 3 vs 5, and preserves npcId', () => {
    const session = createTestSession()
    session.handleServerEvent({
      type: 'UnitAssign',
      unit: { unitType: 1, id: 154, classId: 154, name: 'Charsi', x: 5002, y: 5000, lifePct: 128, mode: 1 },
    })
    session.world.noteOutgoingCommand({ type: 'NpcInit', target: { unitType: 1, id: 154 } })
    session.hudModel.openArtisanWindow('imbue', 154)
    session.world.containers.applyItemEvent(0x02, makeCursorRing(7001), 'cursor', 1)
    session.hudModel.syncFromWorld()
    expect(session.world.containers.cursor?.code).toBe('rin')
    expect(session.hudManager.inventory.cursorItem).not.toBeNull()

    // action=5, extra=0 with non-'hst' ring -> MUST clear BOTH world.containers.cursor AND HUD cursor
    session.handleServerEvent(decode0x58OpenUi(wire0x58(154, 5, 0)))
    expect(session.world.containers.cursor).toBeNull()
    expect(session.hudManager.inventory.cursorItem).toBeNull()
    expect(session.hudManager.leftPanel).toBe('none')
    expect(session.world.npcInteraction.npcId).toBe(154) // 0x6fb4f9e0 does NOT end NPC interaction
    expect(session.world.itemAcceptState).toBe(0)

    // Verify exact sound IDs (extra===0 -> 3, extra!==0 -> 5) on ClientWorld
    const w = new ClientWorld()
    w.containers.applyItemEvent(0x02, makeCursorRing(7002), 'cursor', 1)
    w.apply(decode0x58OpenUi(wire0x58(42, 5, 0)))
    expect(w.containers.cursor).toBeNull()
    expect(w.drainWorldSoundRequests().map((s) => s.soundId)).toContain(3)

    w.containers.applyItemEvent(0x02, makeCursorRing(7003), 'cursor', 1)
    w.apply(decode0x58OpenUi(wire0x58(42, 5, 1)))
    expect(w.containers.cursor).toBeNull()
    expect(w.drainWorldSoundRequests().map((s) => s.soundId)).toContain(5)
  })

  it('action=4 sets itemAcceptState=2 and clears hudModel.pendingArtisanConfirmNpcId; action=1 closes all artisan panels without ending NPC interaction', () => {
    const session = createTestSession()
    session.handleServerEvent({
      type: 'UnitAssign',
      unit: { unitType: 1, id: 154, classId: 154, name: 'Charsi', x: 5002, y: 5000, lifePct: 128, mode: 1 },
    })
    session.world.noteOutgoingCommand({ type: 'NpcInit', target: { unitType: 1, id: 154 } })

    // action=4 clears wait state on BOTH world and hudModel
    session.hudModel.openArtisanWindow('imbue', 154)
    ;(session.hudModel as unknown as { pendingArtisanConfirmNpcId: number | null }).pendingArtisanConfirmNpcId = 154
    ;(session.world as unknown as { _awaitingArtisanConfirmNpcId: number | null })._awaitingArtisanConfirmNpcId = 154
    session.handleServerEvent(decode0x58OpenUi(wire0x58(154, 4, 0)))
    expect(session.world.itemAcceptState).toBe(2)
    expect(session.world.awaitingArtisanConfirmNpcId).toBeNull()
    expect((session.hudModel as unknown as { pendingArtisanConfirmNpcId: number | null }).pendingArtisanConfirmNpcId).toBeNull()

    // action=1 closes imbue, add_sockets, personalize, AND orifice without clearing npcId/infoNpcId
    for (const kind of ['imbue', 'add_sockets', 'personalize', 'orifice'] as const) {
      // D2Client.dll 0x6FB50028: active scrolling NPC speech blocks opening UI 0x0E; and for
      // `orifice`, 0x6FAFBD4D preserves an open NPC menu so policy row 8 col 14 rejects opening.
      ;(session.hudManager.worldPanels as { npcSpeech: unknown; npcMenu: unknown }).npcSpeech = null
      ;(session.hudManager.worldPanels as { npcSpeech: unknown; npcMenu: unknown }).npcMenu = null
      session.hudModel.openArtisanWindow(kind, 154)
      expect(session.hudManager.leftPanel).toBe(kind)
      session.handleServerEvent(decode0x58OpenUi(wire0x58(154, 1, 0)))
      expect(session.hudManager.leftPanel).toBe('none')
      expect(session.world.npcInteraction.window).toBe('none')
      expect(session.world.npcInteraction.npcId).toBe(154)
    }

    // action=6 DOES close AND end NPC interaction (0x6fb502d4 -> 0x6faf8150)
    session.hudModel.openArtisanWindow('imbue', 154)
    session.handleServerEvent(decode0x58OpenUi(wire0x58(154, 6, 0)))
    expect(session.hudManager.leftPanel).toBe('none')
    expect(session.world.npcInteraction.npcId).toBeNull()
  })
})

describe('Wave C4 — #2133 S2C 0x77 ButtonActions & 0x78 TradePartnerInfo (0x6FB09ED0 / 0x6FB5BFD0)', () => {
  it('0x78 only caches partnerName (max 15 chars) & partnerId without opening trade; wire [0x77, 0x78] is completely ignored', () => {
    const world = new ClientWorld()
    // Wire 0x77 0x78 must NOT collide with 0x78 or touch trade state
    world.apply(decode0x77ButtonActions(new Uint8Array([0x77, 0x78])))
    expect(world.trade.active).toBe(false)
    expect(world.trade.panelOpen).toBe(false)
    expect(world.trade.tradeState).toBe(0)
    expect(world.trade.lastAction).toBe(0)

    // Wire 0x78 only caches partnerName (clamped to 15B) & partnerId
    world.apply(decode0x78TradePartnerInfo(wire0x78('SixteenCharName!', 99)))
    expect(world.trade.partnerName).toBe('SixteenCharName')
    expect(world.trade.partnerId).toBe(99)
    expect(world.trade.active).toBe(false)
    expect(world.trade.panelOpen).toBe(false)
    expect(world.trade.pendingModal).toBeNull()
    expect(world.trade.tradeState).toBe(0)
  })

  it('0x77 enforces panelOpen guard, exact no-op cases, acceptDisabled isolation, gold zeroing, 0x09/0x0A speech 0x17, and 0x06 C2S 0x4F(8)', () => {
    const world = new ClientWorld()
    world.apply({
      type: 'UnitAssign',
      isSelf: true,
      unit: { unitType: 0, id: 1, classId: 1, name: 'Sorc', x: 5000, y: 5000, mode: 5 },
    })
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 0, id: 2, classId: 4, name: 'Barb', x: 5002, y: 5000, mode: 5 },
    })
    world.apply(decode0x78TradePartnerInfo(wire0x78('Barb', 2)))

    // 0x05 & 0x06 ignored when trade panel is NOT open ([0x6fbaaddc] == 0)
    world.apply(decode0x77ButtonActions(new Uint8Array([0x77, 0x05])))
    world.apply(decode0x77ButtonActions(new Uint8Array([0x77, 0x06])))
    expect(world.trade.active).toBe(false)
    expect(world.trade.partnerAccepted).toBe(false)
    expect(world.drainPendingTradeReplies()).toEqual([])

    // Seed stale golds via S2C 0x79 before 0x00 -> must zero both selfGold and partnerGold
    world.apply({ type: 'Trade', source: 0x79, action: 0x7901, gold: 9999 })
    world.apply({ type: 'Trade', source: 0x79, action: 0x7900, gold: 8888 })
    world.apply(decode0x77ButtonActions(new Uint8Array([0x77, 0x00])))
    expect(world.trade.tradeState).toBe(1)
    expect(world.trade.panelOpen).toBe(true)
    expect(world.trade.pendingModal).toBe('wait')
    expect(world.trade.selfGold).toBe(0)
    expect(world.trade.partnerGold).toBe(0)

    // 0x06 from state 1: emits C2S 0x4F(8, selfGold), zeroes partnerGold, enters state 3 (active)
    world.apply({ type: 'Trade', source: 0x79, action: 0x7901, gold: 1234 })
    world.apply({ type: 'Trade', source: 0x79, action: 0x7900, gold: 5678 })
    world.apply(decode0x77ButtonActions(new Uint8Array([0x77, 0x06])))
    expect(world.trade.tradeState).toBe(3)
    expect(world.trade.active).toBe(true)
    expect(world.trade.pendingModal).toBeNull()
    expect(world.trade.partnerGold).toBe(0)
    expect(world.drainPendingTradeReplies()).toEqual([
      { buttonId: ClickButtonId.TradeGold, amount: 1234 },
    ])

    // 0x0E ONLY sets acceptDisabled=true; 0x05 is NOT blocked by acceptDisabled!
    world.drainWorldSoundRequests()
    world.apply(decode0x77ButtonActions(new Uint8Array([0x77, 0x0e])))
    expect(world.trade.acceptDisabled).toBe(true)
    world.apply(decode0x77ButtonActions(new Uint8Array([0x77, 0x05])))
    expect(world.trade.partnerAccepted).toBe(true)
    expect(world.trade.tradeState).toBe(5)
    expect(world.drainWorldSoundRequests().map((s) => s.soundId)).toContain(1)

    // Re-sending 0x0E does NOT clear partnerAccepted
    world.apply(decode0x77ButtonActions(new Uint8Array([0x77, 0x0e])))
    expect(world.trade.acceptDisabled).toBe(true)
    expect(world.trade.partnerAccepted).toBe(true)
    world.apply(decode0x77ButtonActions(new Uint8Array([0x77, 0x0f])))
    expect(world.trade.acceptDisabled).toBe(false)

    // All bare-ret no-op slots in 0x6FB0A520 must NOT close trade, clear gold, or alter checkmarks
    for (const noop of [0x03, 0x04, 0x07, 0x08, 0x0b, 0x12, 0x13, 0x14, 0x16, 0xff]) {
      world.apply(decode0x77ButtonActions(new Uint8Array([0x77, noop])))
      expect(world.trade.active, `noop 0x${noop.toString(16)}`).toBe(true)
      expect(world.trade.partnerAccepted, `noop 0x${noop.toString(16)}`).toBe(true)
      expect(world.trade.selfAccepted, `noop 0x${noop.toString(16)}`).toBe(false)
      expect(world.trade.selfGold, `noop 0x${noop.toString(16)}`).toBe(1234)
    }

    // 0x09 (local) & 0x0A (partner): play class speech 0x17 (cantCarry1) WITHOUT clearing checkmarks!
    world.drainWorldSoundRequests()
    world.apply(decode0x77ButtonActions(new Uint8Array([0x77, 0x09])))
    const selfSpeech = world.drainWorldSoundRequests()
    expect(selfSpeech.some((s) => s.speechSoundId === PLAYER_SOUND_TABLE_0x6FBA7694[1]!.cantCarry1)).toBe(true)
    expect(world.trade.partnerAccepted).toBe(true)

    world.apply(decode0x77ButtonActions(new Uint8Array([0x77, 0x0a])))
    const partnerSpeech = world.drainWorldSoundRequests()
    expect(partnerSpeech.some((s) => s.speechSoundId === PLAYER_SOUND_TABLE_0x6FBA7694[4]!.cantCarry1)).toBe(true)
    expect(world.trade.partnerAccepted).toBe(true)

    // 0x0D closes completed (lastCloseResult=1) without echoing C2S 0x4F(2)
    world.apply(decode0x77ButtonActions(new Uint8Array([0x77, 0x0d])))
    expect(world.trade.active).toBe(false)
    expect(world.trade.panelOpen).toBe(false)
    expect(world.trade.tradeState).toBe(0)
    expect(world.trade.lastCloseResult).toBe(1)
    expect(world.drainPendingTradeReplies()).toEqual([])
  })

  it('0x77 0x01 auto-rejects with C2S 0x4F subcmd=2 when holding a cursor item, chat open, or esc menu open; 0x11 requires inventoryMode 0x0C/0x0D', () => {
    // 1) Cursor item held (#11017) -> auto-reject (fresh sessions avoid 0x6FAC43E0 50ms identical-0x4F dedupe)
    const sCursor = createTestSession()
    sCursor.world.containers.applyItemEvent(0x02, makeCursorRing(7100), 'cursor', 1)
    let before = sCursor.getSentCommands().length
    sCursor.handleServerEvent(decode0x77ButtonActions(new Uint8Array([0x77, 0x01])))
    expect(sCursor.world.trade.pendingModal).toBeNull()
    expect(sCursor.world.trade.tradeState).toBe(0)
    expect(sCursor.getSentCommands().slice(before)).toEqual([
      { type: 'ClickButton', buttonId: 2, button: 2, amount: 0, complement: 0 },
    ])

    // 2) Chat input open ([0x6fbaad94]) -> auto-reject
    const sChat = createTestSession()
    sChat.hudManager.chatInputOpen = true
    before = sChat.getSentCommands().length
    sChat.handleServerEvent(decode0x77ButtonActions(new Uint8Array([0x77, 0x01])))
    expect(sChat.world.trade.pendingModal).toBeNull()
    expect(sChat.getSentCommands().slice(before)[0]).toMatchObject({ type: 'ClickButton', buttonId: 2 })
    sChat.hudManager.chatInputOpen = false

    // 3) Escape menu open ([0x6fbcbc08]) -> auto-reject
    const sEsc = createTestSession()
    sEsc.hudManager.escapeMenuOpen = true
    before = sEsc.getSentCommands().length
    sEsc.handleServerEvent(decode0x77ButtonActions(new Uint8Array([0x77, 0x01])))
    expect(sEsc.world.trade.pendingModal).toBeNull()
    expect(sEsc.getSentCommands().slice(before)[0]).toMatchObject({ type: 'ClickButton', buttonId: 2 })
    sEsc.hudManager.escapeMenuOpen = false

    // 4) Idle + clear -> opens request modal & zeroes golds
    const session = createTestSession()
    session.handleServerEvent({ type: 'Trade', source: 0x79, action: 0x7901, gold: 500 })
    session.handleServerEvent({ type: 'Trade', source: 0x79, action: 0x7900, gold: 700 })
    session.handleServerEvent(decode0x77ButtonActions(new Uint8Array([0x77, 0x01])))
    expect(session.world.trade.pendingModal).toBe('request')
    expect(session.world.trade.tradeState).toBe(2)
    expect(session.world.trade.selfGold).toBe(0)
    expect(session.world.trade.partnerGold).toBe(0)

    // 4b) 0x02 from non-zero state echoes C2S 0x4F(2) and closes (lastCloseResult=0)
    before = session.getSentCommands().length
    session.handleServerEvent(decode0x77ButtonActions(new Uint8Array([0x77, 0x02])))
    expect(session.world.trade.tradeState).toBe(0)
    expect(session.world.trade.panelOpen).toBe(false)
    expect(session.world.trade.lastCloseResult).toBe(0)
    expect(session.getSentCommands().slice(before)[0]).toMatchObject({ type: 'ClickButton', buttonId: 2 })

    // 4c) 0x06 from state 2 (before local 0x4F 0x03) triggers 0x6fb09650 error-cancel -> state 7 + 0x4F(2)
    const sErr = createTestSession()
    sErr.handleServerEvent(decode0x77ButtonActions(new Uint8Array([0x77, 0x01])))
    before = sErr.getSentCommands().length
    sErr.handleServerEvent(decode0x77ButtonActions(new Uint8Array([0x77, 0x06])))
    expect(sErr.world.trade.tradeState).toBe(7)
    const errCmds = sErr.getSentCommands().slice(before)
    expect(errCmds.map((c) => (c as { buttonId?: number }).buttonId)).toEqual([8, 2])
    // 0x0C zeroes state first and closes cleanly from state 7 without echoing 0x4F(2)
    before = sErr.getSentCommands().length
    sErr.handleServerEvent(decode0x77ButtonActions(new Uint8Array([0x77, 0x0c])))
    expect(sErr.world.trade.tradeState).toBe(0)
    expect(sErr.world.trade.panelOpen).toBe(false)
    expect(sErr.getSentCommands().slice(before)).toEqual([])

    // 5) 0x77 0x11 CloseStash checks [0x6fbcbc34] === 0x0C | 0x0D (0x6fb48320)
    session.handleServerEvent(decode0x77ButtonActions(new Uint8Array([0x77, 0x10])))
    expect(session.world.npcInteraction.stashOpen).toBe(true)
    expect(session.world.inventoryMode).toBe(0x0c)
    // Wrong mode -> 0x11 does NOT close stash
    session.world.setInventoryMode(0x06)
    session.handleServerEvent(decode0x77ButtonActions(new Uint8Array([0x77, 0x11])))
    expect(session.world.npcInteraction.stashOpen).toBe(true)
    // Mode 0x0D -> 0x11 closes stash and zeroes mode
    session.world.setInventoryMode(0x0d)
    session.handleServerEvent(decode0x77ButtonActions(new Uint8Array([0x77, 0x11])))
    expect(session.world.npcInteraction.stashOpen).toBe(false)
    expect(session.world.inventoryMode).toBe(0)
  })
})

describe('Wave C4 — #2135 S2C 0x50 QuestItemState (D2Client 0x6FB12E60)', () => {
  it('handles types 1, 2, 3 (and 6 no-op), 4 (all 6 words, no auto-barkscroll; 13 no-op), 23 (C2S 0x69), and 36 (does NOT clobber barbs)', () => {
    const session = createTestSession()
    session.handleServerEvent({
      type: 'UnitAssign',
      unit: { unitType: 1, id: 150, classId: 150, name: 'Kashya', x: 5002, y: 5000, lifePct: 128, mode: 1 },
    })

    // Type 1: den/tombOffset/barbs
    session.handleServerEvent(decode0x50QuestItemState(wire0x50([1, 4, 3, 12])))
    expect(session.world.questLog.den).toBe(4)
    expect(session.world.questLog.tombOffset).toBe(3)
    expect(session.world.questLog.barbs).toBe(12)

    // Type 36: sets [0x6fbd339f]=1 and [0x6fbd33a5]=w[1], MUST NOT overwrite barbs!
    session.handleServerEvent(decode0x50QuestItemState(wire0x50([36, 0x0042, 0, 0])))
    expect(session.world.questLog.barbs).toBe(12)
    expect(session.world.questLog.baalThroneMonsterPending).toBe(true)
    expect(session.world.questLog.baalThroneMonsterArg).toBe(0x0042)

    // Type 4: copies all 12B (6 u16 words), zeroes cairnScrollState, does NOT auto-open barkscroll!
    session.world.questLog.cairnScrollState = 7
    session.handleServerEvent(decode0x50QuestItemState(wire0x50([4, 3, 1, 4, 0, 2, 0x99aa])))
    expect(session.world.questLog.cairnStoneWords).toEqual([3, 1, 4, 0, 2, 0x99aa])
    expect(session.world.questLog.cairnStoneOrder).toEqual([3, 1, 4, 0, 2])
    expect(session.world.questLog.cairnScrollState).toBe(0)
    expect(session.hudManager.leftPanel).not.toBe('barkscroll')

    // Type 13 shares 0x6fb2acc0 and no-ops because wType != 4
    session.handleServerEvent(decode0x50QuestItemState(wire0x50([13, 0, 0, 0, 0, 0, 0])))
    expect(session.world.questLog.cairnStoneWords).toEqual([3, 1, 4, 0, 2, 0x99aa])

    // Type 3 without active NPC (0x6faf6150() == NULL) -> no-op
    session.handleServerEvent(decode0x50QuestItemState(wire0x50([3])))
    expect(session.world.questLog.npcQuestSpecialFlag).toBe(0)
    // Type 6 with active NPC -> no-op (wType != 3)
    session.world.noteOutgoingCommand({ type: 'NpcInit', target: { unitType: 1, id: 150 } })
    session.handleServerEvent(decode0x50QuestItemState(wire0x50([6])))
    expect(session.world.questLog.npcQuestSpecialFlag).toBe(0)
    // Type 3 with active NPC -> sets [0x6fbc9731]=1 and [0x6fbc9735]=3
    session.handleServerEvent(decode0x50QuestItemState(wire0x50([3])))
    expect(session.world.questLog.npcQuestSpecialFlag).toBe(1)
    expect(session.world.questLog.npcQuestSpecialType).toBe(3)

    // Type 2 (D2Client 0x6faf5e50 -> SetUIState(0x23, 0, 0)): edx=0 OPENS expansion merc portrait icon UI 0x23
    // (does NOT close NPC hire panel), zeroes [0x6fbcc284] hireListPendingFlag, sets popupHirelingTip.
    session.world.expansion = true
    session.world.noteOutgoingCommand({ type: 'NpcEntityAction', npcId: 150, action: 3 })
    session.hudManager.leftPanel = 'hire'
    session.world.questLog.hireListPendingFlag = 1
    session.handleServerEvent(decode0x50QuestItemState(wire0x50([2, 0x0015])))
    expect(session.hudManager.leftPanel).toBe('hire')
    expect(session.world.npcInteraction.activeWindow).toBe('hire')
    expect(session.world.questLog.mercIconOpen).toBe(true)
    expect(session.world.questLog.hireListPendingFlag).toBe(0)
    expect(session.world.questLog.popupHirelingTip).toBe(true)
    expect(session.world.questLog.lastHiredMercNameId).toBe(0x0015)

    // Type 23: sends C2S 0x69 LeaveGame (0x6fac4660), [0x6fba8c9c]=0, [0x6fbcc404]=1, [0x6fbcc3a4]=1
    const before = session.getSentCommands().length
    session.handleServerEvent(decode0x50QuestItemState(wire0x50([23])))
    expect(session.getSentCommands().slice(before)).toEqual([{ type: 'LeaveGame' }])
    expect(session.world.questLog.gameLoopActiveFlag).toBe(0)
    expect(session.world.questLog.gameExitFlag404).toBe(true)
    expect(session.world.questLog.diabloQuestEventFlag).toBe(true)
  })
})

describe('Wave C4 — #2135 S2C 0x5D QuestStatus (D2Client 0x6FACE160)', () => {
  it('executes all flags&0x01 branches (q=3,4,10,13,15,23,33) including deferred eclipse before LoadAct', () => {
    const world = new ClientWorld()
    world.lang = 'ENG'

    // q=10 before LoadAct -> deferred pendingEclipse=[0x6fbcc400]=1
    world.apply(decode0x5DQuestStatus(wire0x5D(10, 0x01)))
    expect(world.questLog.pendingEclipse).toBe(true)
    expect(world.environmentState).toBeNull()

    // Now LoadAct -> consumes deferred eclipse and triggers (5, 0, true)
    world.apply({ type: 'LoadAct', act: 1, mapSeed: 1, areaId: 40 })
    expect(world.questLog.pendingEclipse).toBe(false)
    expect(world.environmentState).toEqual({ cycleIndex: 5, ticks: 0, eclipse: true })

    // q=10 after LoadAct -> triggers eclipse immediately
    const prevSeq = world.environmentOverrideSeq
    world.apply(decode0x5DQuestStatus(wire0x5D(10, 0x01)))
    expect(world.environmentOverrideSeq).toBe(prevSeq + 1)

    // q=3 -> TBL 0x0E7C (color 0); q=15 -> TBL 0x0E7E (color 0)
    world.apply(decode0x5DQuestStatus(wire0x5D(3, 0x01)))
    world.apply(decode0x5DQuestStatus(wire0x5D(15, 0x01)))
    expect(world.chatLog[0]?.formattedEn).toContain('Horadric Malus')
    expect(world.chatLog[0]?.color).toBe(0)
    expect(world.chatLog[1]?.formattedEn).toContain("Lam Esen's Tome")
    expect(world.chatLog[1]?.color).toBe(0)

    // q=4 -> clears UNITFLAG_SELECTABLE (0x02) on monster class 0x92 only
    world.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 10, classId: 0x92, x: 100, y: 100 } })
    world.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 11, classId: 0x93, x: 100, y: 100 } })
    world.getUnit('monster', 10)!.flags = 0x07
    world.getUnit('monster', 11)!.flags = 0x07
    world.apply(decode0x5DQuestStatus(wire0x5D(4, 0x01)))
    expect(world.getUnit('monster', 10)!.flags).toBe(0x05)
    expect(world.getUnit('monster', 11)!.flags).toBe(0x07)

    // q=13 -> preloads Duriel (0xD3); q=23 -> diabloQuestEventFlag; q=33 -> sound 0xED
    world.drainWorldSoundRequests()
    world.apply(decode0x5DQuestStatus(wire0x5D(13, 0x01)))
    world.apply(decode0x5DQuestStatus(wire0x5D(23, 0x01)))
    world.apply(decode0x5DQuestStatus(wire0x5D(33, 0x01)))
    expect(world.questLog.preloadedMonsterClasses.has(0xd3)).toBe(true)
    expect(world.questLog.diabloQuestEventFlag).toBe(true)
    expect(world.drainWorldSoundRequests().map((s) => s.soundId)).toEqual([0xed])
  })

  it('executes all flags&0x02, flags===0x10, and flags&0x20 (q=0x21 class 0x20F, q=0x17 countdown) branches + UI conflict table', () => {
    const world = new ClientWorld()
    world.drainWorldSoundRequests()

    // flags&0x02 completion sounds
    const expectedSounds: ReadonlyArray<readonly [number, number]> = [
      [4, 0xf1],
      [8, 0x07],
      [15, 0x07],
      [18, 0x07],
      [22, 0x07],
      [35, 0x07],
      [32, 0xd9],
      [33, 0xf3],
    ]
    for (const [q, snd] of expectedSounds) {
      world.apply(decode0x5DQuestStatus(wire0x5D(q, 0x02)))
      expect(world.drainWorldSoundRequests().map((s) => s.soundId), `q=${q}`).toEqual([snd])
    }

    // flags&0x02 q=23: expansion vs classic (with difficulty=1 -> (1+1)<<10 = 0x0800)
    world.expansion = true
    world.apply(decode0x5DQuestStatus(wire0x5D(23, 0x02)))
    expect(world.questLog.expansionDiabloCompleted).toBe(true)
    expect(world.questLog.classicEndgameCompleted).toBe(false)

    world.expansion = false
    world.difficulty = 1
    world.apply(decode0x5DQuestStatus(wire0x5D(23, 0x02)))
    expect(world.questLog.classicEndgameCompleted).toBe(true)
    expect(world.questLog.classicEndgameTitleFlag).toBe(true)
    expect(world.questLog.classicEndgameTitleBits).toBe(0x0800)

    // flags&0x02 q=36: baalQuestCompletedFlag
    world.apply(decode0x5DQuestStatus(wire0x5D(36, 0x02)))
    expect(world.questLog.baalQuestCompletedFlag).toBe(true)

    // flags===0x10: q=10 -> 0x998 & 0x9AA; q=33 -> dynamic i16@4
    world.apply(decode0x5DQuestStatus(wire0x5D(10, 0x10)))
    expect(world.drainWorldSoundRequests().map((s) => s.soundId)).toEqual([0x998, 0x9aa])
    world.apply(decode0x5DQuestStatus(wire0x5D(33, 0x10, 0, 0x0456)))
    expect(world.drainWorldSoundRequests().map((s) => s.soundId)).toEqual([0x0456])

    // flags&0x20 q=0x21 (33): clear UNITFLAG_SELECTABLE (0x02) on monster class 0x20F
    world.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 20, classId: 0x20f, x: 50, y: 50 } })
    world.getUnit('monster', 20)!.flags = 0x03
    world.apply(decode0x5DQuestStatus(wire0x5D(0x21, 0x20)))
    expect(world.getUnit('monster', 20)!.flags).toBe(0x01)

    // flags&0x20 q=0x17 (23) extra=5: arms endgame countdown once (0x6fb021a0) without popping quest alert
    world.apply(decode0x5DQuestStatus(wire0x5D(0x17, 0x20, 0, 5)))
    expect(world.questLog.endgameCountdownSec).toBe(5)
    expect(world.questLog.endgameCountdownDeadlineSec).toBeGreaterThan(5)
    expect(world.questLog.alertVisible).toBe(false)

    // Common path UI conflict walk (0x6face42e..0x6face4fc, jump table 0x6face5d4):
    // 1) Default table: UI 0x21 (Help) has policy 2 -> aborts alert
    const qlog = new QuestLogState()
    const helpFx = qlog.apply5D(1, 0, 2, 0, {
      denQuestWord: 0,
      playerDeadOrDying: false,
      openUiIds: [UI_113C.help],
    })
    expect(helpFx.abortedByUiConflict).toBe(true)
    expect(qlog.alertVisible).toBe(false)
    expect(qlog.alertState).toBe(0)

    // 2) Policy 1 closes open UI, policy 4 cancels NPC interaction, then pops alert
    const closeFx = qlog.apply5D(1, 0, 2, 0, {
      denQuestWord: 0,
      playerDeadOrDying: false,
      openUiIds: [UI_113C.inventory, UI_113C.npcMenu],
      uiConflictPolicy: (id) => (id === UI_113C.inventory ? 1 : id === UI_113C.npcMenu ? 4 : 0),
    })
    expect(closeFx.abortedByUiConflict).toBe(false)
    expect(closeFx.uiCloseIds).toEqual([UI_113C.inventory])
    expect(closeFx.uiCancelNpc).toBe(true)
    expect(qlog.alertVisible).toBe(true)
    expect(qlog.alertState).toBe(1)
  })
})

describe('Wave C4 — #2135 S2C 0x60 TownPortalState & 0x82 PortalOwnership (0x6FAD47A0 / 0x6FB5D160)', () => {
  it('0x60 enforces gpPlayer/object/classId 59|60 guards, ORs only bits 0x01|0x02, and preserves 0x82 owner fields', () => {
    const world = new ClientWorld()
    world.apply({ type: 'UnitAssign', unit: { unitType: 2, id: 601, classId: 59, x: 5005, y: 5005 } })
    world.apply({ type: 'UnitAssign', unit: { unitType: 2, id: 602, classId: 60, x: 5006, y: 5006 } })
    world.apply({ type: 'UnitAssign', unit: { unitType: 2, id: 267, classId: 267, x: 5007, y: 5007 } })

    // Guard 1: selfId === 0 -> ignored (0x6fb5d303)
    world.apply(decode0x60TownPortalState(wire0x60(0x01, 40, 601)))
    expect(world.portals.has(601)).toBe(false)
    expect(world.getUnit('object', 601)?.portalAreaId).toBeUndefined()

    // Assign self player
    world.apply({
      type: 'UnitAssign',
      isSelf: true,
      unit: { unitType: 0, id: 7, classId: 1, name: 'Sorc', x: 5000, y: 5000 },
    })

    // Guard 2: absent object -> ignored; Guard 3: non-portal classId (267) -> ignored
    world.apply(decode0x60TownPortalState(wire0x60(0x01, 40, 999)))
    world.apply(decode0x60TownPortalState(wire0x60(0x01, 40, 267)))
    expect(world.portals.has(999)).toBe(false)
    expect(world.portals.has(267)).toBe(false)

    // Order A: 0x82 first, then 0x60 -> owner fields preserved, flags OR'd & masked to 0x03
    world.apply({
      type: 'Party',
      kind: 'roster',
      unitId: 7,
      charName: 'Sorc',
      charClass: 1,
      charLevel: 50,
      partyId: 0xffff,
    })
    world.apply(decode0x82PortalOwnership(wire0x82(7, 'Sorc', 601, 602)))
    expect(world.portals.get(601)).toEqual({
      localId: 601,
      remoteId: 602,
      ownerId: 7,
      ownerName: 'Sorc',
    })
    expect(world.portals.get(602)).toEqual({
      localId: 602,
      remoteId: 601,
      ownerId: 7,
      ownerName: 'Sorc',
    })
    expect(world.getUnit('object', 601)?.portalOwnerName).toBe('Sorc')
    expect(world.getUnit('object', 602)?.portalOwnerName).toBe('Sorc')
    expect(world.party.get(7)?.portalLocalId).toBe(601)
    expect(world.party.get(7)?.portalRemoteId).toBe(602)

    // 0x60 with flags=0xFD (bit0=1, bit1=0, upper bits masked out)
    world.apply(decode0x60TownPortalState(wire0x60(0xfd, 35, 601)))
    expect(world.portals.get(601)).toEqual({
      localId: 601,
      remoteId: 602,
      ownerId: 7,
      ownerName: 'Sorc',
      areaId: 35,
      flags: 0x01,
    })
    expect(world.getUnit('object', 601)?.portalAreaId).toBe(35)
    expect(world.getUnit('object', 601)?.portalFlags).toBe(0x01)

    // Second 0x60 with flags=0x02 ORs into 0x03; third with flags=0x00 keeps 0x03
    world.apply(decode0x60TownPortalState(wire0x60(0x02, 35, 601)))
    world.apply(decode0x60TownPortalState(wire0x60(0x00, 36, 601)))
    expect(world.portals.get(601)?.flags).toBe(0x03)
    expect(world.portals.get(601)?.areaId).toBe(36)
    expect(world.portals.get(601)?.ownerName).toBe('Sorc')

    // Order B: 0x60 on remoteId (classId 60) BEFORE 0x82 -> 0x82 merges ownerName without erasing areaId/flags
    world.apply({ type: 'UnitAssign', unit: { unitType: 2, id: 701, classId: 59, x: 5008, y: 5008 } })
    world.apply({ type: 'UnitAssign', unit: { unitType: 2, id: 702, classId: 60, x: 5009, y: 5009 } })
    world.apply(decode0x60TownPortalState(wire0x60(0x01, 4, 701)))
    world.apply(decode0x60TownPortalState(wire0x60(0x02, 1, 702)))
    world.apply(decode0x82PortalOwnership(wire0x82(7, 'TownCaster', 701, 702)))
    expect(world.portals.get(701)).toEqual({
      localId: 701,
      remoteId: 702,
      ownerId: 7,
      ownerName: 'TownCaster',
      areaId: 4,
      flags: 0x01,
    })
    expect(world.portals.get(702)).toEqual({
      localId: 702,
      remoteId: 701,
      ownerId: 7,
      ownerName: 'TownCaster',
      areaId: 1,
      flags: 0x02,
    })
    expect(world.party.get(7)?.portalLocalId).toBe(701)
    expect(world.party.get(7)?.portalRemoteId).toBe(702)

    // 0x82 with remoteId === 0xFFFFFFFF returns early (0x6fb5d1a8): updates local only, NOT remote or roster!
    world.apply({ type: 'UnitAssign', unit: { unitType: 2, id: 801, classId: 59, x: 5010, y: 5010 } })
    world.apply(decode0x60TownPortalState(wire0x60(0x01, 8, 801)))
    world.apply(decode0x82PortalOwnership(wire0x82(7, 'SoloPortal', 801, 0xffffffff)))
    expect(world.portals.get(801)).toEqual({
      localId: 801,
      ownerId: 7,
      ownerName: 'SoloPortal',
      areaId: 8,
      flags: 0x01,
    })
    expect(world.portals.has(0xffffffff)).toBe(false)
    expect(world.party.get(7)?.portalLocalId).toBe(701)
    expect(world.party.get(7)?.portalRemoteId).toBe(702)

    // Removing a monster with same ID (701) must NOT delete portal object 701
    world.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 701, classId: 1, x: 5000, y: 5000 } })
    world.apply({ type: 'UnitRemove', unitType: 1, id: 701 })
    expect(world.portals.has(701)).toBe(true)
    // Removing object 701 DOES delete portal 701
    world.apply({ type: 'UnitRemove', unitType: 2, id: 701 })
    expect(world.portals.has(701)).toBe(false)

    // world.reset() clears all Wave C4 state cleanly
    world.apply(decode0x27NpcInfo(wire0x27(2, 0, 1, [[3, 3708]])))
    world.apply(decode0x27NpcInfo(wire0x27(2, 0, 0, [[0, 3710]])))
    world.apply(decode0x50QuestItemState(wire0x50([4, 1, 2, 3, 4, 0, 9])))
    world.apply(decode0x50QuestItemState(wire0x50([36, 7])))
    world.apply(decode0x58OpenUi(wire0x58(42, 4, 0)))
    world.apply(decode0x77ButtonActions(new Uint8Array([0x77, 0x10])))
    world.reset()
    expect(world.npcMessageList).toBeNull()
    expect(world.standaloneObjectBanner).toBeNull()
    expect(world.objectSpeechDialog).toBeNull()
    expect(world.itemAcceptState).toBe(0)
    expect(world.inventoryMode).toBe(0)
    expect(world.trade.tradeState).toBe(0)
    expect(world.trade.panelOpen).toBe(false)
    expect(world.trade.lastCloseResult).toBeNull()
    expect(world.questLog.cairnStoneWords).toBeNull()
    expect(world.questLog.cairnStoneOrder).toBeNull()
    expect(world.questLog.baalThroneMonsterPending).toBe(false)
    expect(world.questLog.baalThroneMonsterArg).toBe(0)
    expect(world.questLog.diabloQuestEventFlag).toBe(false)
    expect(world.questLog.mercIconOpen).toBe(false)
    expect(world.questLog.preloadedMonsterClasses.size).toBe(0)
    expect(world.portals.size).toBe(0)
  })
})

describe('Wave C4 — Gate 2 v1.13c parity regressions (B1–B6, I1–I3, M2–M3)', () => {
  it('B1: 0x50 type=2 opens UI 0x23 mercIconOpen only on expansion while alive, keeping hire panel open', () => {
    const classic = createTestSession()
    classic.handleServerEvent({
      type: 'UnitAssign',
      unit: { unitType: 1, id: 150, classId: 150, name: 'Kashya', x: 5002, y: 5000, lifePct: 128, mode: 1 },
    })
    classic.world.expansion = false
    classic.hudManager.leftPanel = 'hire'
    classic.world.noteOutgoingCommand({ type: 'NpcEntityAction', npcId: 150, action: 3 })
    classic.world.questLog.hireListPendingFlag = 1
    classic.handleServerEvent(decode0x50QuestItemState(wire0x50([2, 0x0022])))
    expect(classic.world.questLog.mercIconOpen).toBe(false)
    expect(classic.world.questLog.hireListPendingFlag).toBe(0)
    expect(classic.world.questLog.popupHirelingTip).toBe(true)
    expect(classic.hudManager.leftPanel).toBe('hire')
    expect(classic.world.npcInteraction.activeWindow).toBe('hire')

    // Dead expansion player: SetUIState(0x23, 0) skips setting [0x6fbaae0c]=1 (0x6fb72883)
    const qDead = new QuestLogState()
    const deadFx = qDead.apply50([2, 0x0023], { expansion: true, playerDeadOrDying: true })
    expect(deadFx.openMercIconUi).toBe(false)
    expect(qDead.mercIconOpen).toBe(false)
    expect(qDead.popupHirelingTip).toBe(true)

    // Alive expansion player: SetUIState(0x23, 0) opens UI 0x23
    const liveFx = qDead.apply50([2, 0x0024], { expansion: true, playerDeadOrDying: false })
    expect(liveFx.openMercIconUi).toBe(true)
    expect(qDead.mercIconOpen).toBe(true)
    qDead.reset()
    expect(qDead.mercIconOpen).toBe(false)
  })

  it('B2: 0x5D deferred eclipse fires ONLY on Act II (act===1), clears on any LoadAct, and initializes L2 environmentValue + UnloadComplete resets clientActLoaded', () => {
    // Non-Act-II LoadAct clears pendingEclipse without activating eclipse
    const sAct1 = new OnlineSession()
    sAct1.hudManager.resize(800, 600)
    sAct1.handleServerEvent(decode0x5DQuestStatus(wire0x5D(10, 0x01)))
    expect(sAct1.world.questLog.pendingEclipse).toBe(true)
    expect(sAct1.world.environmentState).toBeNull()
    sAct1.handleServerEvent({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 1 })
    expect(sAct1.world.questLog.pendingEclipse).toBe(false)
    expect(sAct1.world.environmentState).toBeNull()
    expect(sAct1.environment.eclipse).toBe(false)

    // Act II LoadAct applies deferred eclipse on both L3 ClientWorld and L2 session.environment
    // Also verifies UnloadComplete clears clientActLoaded so 0x5D q=10 flags=1 defers again (M3)
    sAct1.handleServerEvent({ type: 'UnloadComplete' })
    sAct1.handleServerEvent(decode0x5DQuestStatus(wire0x5D(10, 0x01)))
    expect(sAct1.world.questLog.pendingEclipse).toBe(true)
    sAct1.handleServerEvent({ type: 'LoadAct', act: 1, mapSeed: 2, areaId: 40 })
    expect(sAct1.world.questLog.pendingEclipse).toBe(false)
    expect(sAct1.world.environmentState).toEqual({ cycleIndex: 5, ticks: 0, eclipse: true })
    expect(sAct1.environment.eclipse).toBe(true)
    expect(sAct1.environment.cycleIndex).toBe(5)
  })

  it('B3: 0x77 error-cancel (0x6FB09650) sends wire-only C2S 0x4F(2) preserving panelOpen/gold/items/mode=0x0b and recovers 7->3 on 0x77 0x06', () => {
    const session = createTestSession()
    // Enter incoming request state=2 with gold & trade item populated
    session.handleServerEvent(decode0x77ButtonActions(new Uint8Array([0x77, 0x01])))
    session.handleServerEvent({ type: 'Trade', source: 0x79, action: 0x7901, gold: 4321 })
    session.handleServerEvent({ type: 'Trade', source: 0x79, action: 0x7900, gold: 8765 })
    const tradeRing: ItemData = { ...makeCursorRing(9201), container: 'trade', location: 0, ownerId: 1 }
    session.world.containers.applyItemEvent(0x04, tradeRing, 'trade', 1)
    expect(session.world.inventoryMode).toBe(0x0a)

    // 0x77 0x06 from state 2 -> echoes 0x4F(8, 4321), runs 0x6fb41070(1) (mode=0x0b), calls 0x6fb09650 (state=7 + 0x4F(2))
    const before = session.getSentCommands().length
    session.handleServerEvent(decode0x77ButtonActions(new Uint8Array([0x77, 0x06])))
    expect(session.world.trade.tradeState).toBe(7)
    expect(session.world.trade.panelOpen).toBe(true)
    expect(session.world.trade.selfGold).toBe(4321)
    expect(session.world.trade.partnerGold).toBe(8765)
    expect(session.world.containers.tradeSelf.has(9201)).toBe(true)
    expect(session.world.inventoryMode).toBe(0x0b)
    expect(
      session.getSentCommands()
        .slice(before)
        .map((c) => (c as { buttonId?: number }).buttonId),
    ).toEqual([8, 2])

    // Subsequent 0x77 0x06 recovers state 7 -> 3 cleanly (0x6fb0a427) with gold & items intact
    session.handleServerEvent(decode0x77ButtonActions(new Uint8Array([0x77, 0x06])))
    expect(session.world.trade.tradeState).toBe(3)
    expect(session.world.trade.active).toBe(true)
    expect(session.world.trade.panelOpen).toBe(true)
    expect(session.world.trade.selfGold).toBe(4321)
    expect(session.world.trade.partnerGold).toBe(8765)
    expect(session.world.containers.tradeSelf.has(9201)).toBe(true)
  })

  it('B4: 0x77 0x00/0x01 call 0x6FB41070(0) (mode 0x0a), 0x05/0x06 call 0x6FB41070(1) (mode 0x0b) pre-switch emitting [3, 1] when re-accepting & single [3] on 0x06', () => {
    const world = new ClientWorld()
    world.apply({ type: 'UnitAssign', isSelf: true, unit: { unitType: 0, id: 1, classId: 1, x: 10, y: 10 } })
    world.apply(decode0x77ButtonActions(new Uint8Array([0x77, 0x00])))
    expect(world.inventoryMode).toBe(0x0a)

    // 0x06 -> state 3, mode 0x0b, no sound when unaccepted
    world.drainWorldSoundRequests()
    world.apply(decode0x77ButtonActions(new Uint8Array([0x77, 0x06])))
    expect(world.inventoryMode).toBe(0x0b)
    expect(world.drainWorldSoundRequests().map((s) => s.soundId)).toEqual([])

    // D2Client.dll 0x6FB09600 (0x6FB0961B): local Accept sets tradeState = 7 (selfAccepted=true).
    world.noteOutgoingCommand({ type: 'ClickButton', buttonId: ClickButtonId.TradeOk, amount: 0 })
    expect(world.trade.tradeState).toBe(7)
    // M3: TradeGold ignored while state in {4,5,6}; test 0x77 0x05 from state 4 (0x6FB0A361 -> 6)
    ;(world.trade as { tradeState: number }).tradeState = 4
    world.noteOutgoingCommand({ type: 'ClickButton', buttonId: ClickButtonId.TradeGold, amount: 999 })
    expect(world.trade.selfGold).toBe(0)
    expect(world.trade.tradeState).toBe(4)

    // 0x05 from state 4 -> 0x6fb41070(1) plays 3 & clears, then case 4 plays 1 & sets state=6 (both accepted)
    world.drainWorldSoundRequests()
    world.apply(decode0x77ButtonActions(new Uint8Array([0x77, 0x05])))
    expect(world.inventoryMode).toBe(0x0b)
    expect(world.trade.tradeState).toBe(6)
    expect(world.trade.selfAccepted).toBe(true)
    expect(world.trade.partnerAccepted).toBe(true)
    expect(world.drainWorldSoundRequests().map((s) => s.soundId)).toEqual([3, 1])

    // 0x06 from state 6 -> emits sound 3 ONCE (not duplicated!) and clears checkmarks
    world.apply(decode0x77ButtonActions(new Uint8Array([0x77, 0x06])))
    expect(world.trade.tradeState).toBe(3)
    expect(world.trade.selfAccepted).toBe(false)
    expect(world.trade.partnerAccepted).toBe(false)
    expect(world.drainWorldSoundRequests().map((s) => s.soundId)).toEqual([3])

    // 0x05 from state 3 -> [1], then 0x05 from state 5 -> [3, 1]
    world.apply(decode0x77ButtonActions(new Uint8Array([0x77, 0x05])))
    expect(world.drainWorldSoundRequests().map((s) => s.soundId)).toEqual([1])
    world.apply(decode0x77ButtonActions(new Uint8Array([0x77, 0x05])))
    expect(world.drainWorldSoundRequests().map((s) => s.soundId)).toEqual([3, 1])
    expect(world.trade.tradeState).toBe(5)
    expect(world.trade.partnerAccepted).toBe(true)
  })

  it('B5: 0x27 sorts gpNpcMessageList strictly ascending by wStringId (D2Common.#10151 0x6FD8D040)', () => {
    const world = new ClientWorld()
    world.apply(
      decode0x27NpcInfo(
        wire0x27(1, 148, 3, [
          [0, 500],
          [2, 100],
          [1, 300],
        ]),
      ),
    )
    expect(world.npcMessageList).toEqual([
      { menu: 2, stringId: 100 },
      { menu: 1, stringId: 300 },
      { menu: 0, stringId: 500 },
    ])
  })

  it('B6: 0x28 hit clears overlay 0x48/wantsInteract via MonStats.npc (incl. classId 152 rogue1 where npc=1, interact=0)', () => {
    const world = new ClientWorld()
    world.apply({ type: 'UnitAssign', isSelf: true, unit: { unitType: 0, id: 1, classId: 1, x: 5000, y: 5000 } })
    world.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 148, classId: 148, x: 5002, y: 5000 } })
    world.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 152, classId: 152, x: 5003, y: 5000 } }) // rogue1: npc=true, interact=false
    world.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 300, classId: 0, x: 5004, y: 5000 } }) // skeleton1: npc=false
    const mkAlert = () => ({
      overlayId: 0x48,
      token: 'npcalert',
      frame: 0,
      totalFrames: 1,
      animRate: 256,
      loop: true,
      blendMode: 0,
      yOffset: 0,
      startedAtMs: 0,
      ageTicks: 0,
      maxTicks: 0,
      lightRadius: 0,
      lightColor: [0, 0, 0] as const,
    })
    const rogue = world.getUnit('monster', 152)!
    const skel = world.getUnit('monster', 300)!
    rogue.wantsInteract = true
    rogue.overlays.push(mkAlert())
    skel.wantsInteract = true
    skel.overlays.push(mkAlert())

    world.apply(decode0x28QuestInfo(wire0x28(1, 148, 0, 0x0001)))
    expect(rogue.wantsInteract).toBe(false)
    expect(rogue.overlays.some((o) => o.overlayId === 0x48)).toBe(false)
    expect(skel.wantsInteract).toBe(true)
    expect(skel.overlays.some((o) => o.overlayId === 0x48)).toBe(true)
  })

  it('I1 & M2: 0x58 action 5 plays sound only once through handleServerEvent and leaves unrelated inventory rightPanel open when no item-accept panel was open', () => {
    const session = createTestSession()
    const uiSoundIds: number[] = []
    ;(session.hudModel as unknown as { uiSound: (id: number) => void }).uiSound = (id: number) => {
      uiSoundIds.push(id)
    }
    const worldSoundIds: number[] = []
    const origPushSound = session.world.pushSoundRequest.bind(session.world)
    session.world.pushSoundRequest = (req) => {
      if (typeof req.soundId === 'number') worldSoundIds.push(req.soundId)
      origPushSound(req)
    }
    // Plain inventory open (no item-accept panel) + cursor item
    session.hudManager.leftPanel = 'none'
    session.hudManager.rightPanel = 'inv'
    session.hudManager.inventory.visible = true
    session.world.containers.applyItemEvent(0x02, makeCursorRing(9301), 'cursor', 1)

    session.handleServerEvent(decode0x58OpenUi(wire0x58(42, 5, 1)))
    // world.apply queued sound 5 once; hudModel.completeOrificeUi received playSound=false (no duplicate!)
    expect(worldSoundIds).toEqual([5])
    expect(uiSoundIds).toEqual([])
    expect(session.world.containers.cursor).toBeNull()
    // M2: unrelated rightPanel='inv' stayed open because no item-accept panel was open
    expect(session.hudManager.rightPanel).toBe('inv')
  })

  it('I2: 0x28 miss sends wire-only C2S 0x30 without closing an unrelated active NPC session or itemAcceptState, and runs 0x6FAF60A0 monster cleanup when targetId is in table[1]', () => {
    const session = createTestSession()
    session.handleServerEvent({
      type: 'UnitAssign',
      unit: { unitType: 1, id: 154, classId: 154, name: 'Charsi', x: 5002, y: 5000, lifePct: 128, mode: 1 },
    })
    session.handleServerEvent({
      type: 'UnitAssign',
      unit: { unitType: 1, id: 150, classId: 150, name: 'Kashya', x: 5003, y: 5000, lifePct: 128, mode: 1 },
    })
    // Active NPC session with Charsi (#154) and open item-accept state
    session.world.noteOutgoingCommand({ type: 'NpcInit', target: { unitType: 1, id: 154 } })
    session.handleServerEvent(decode0x58OpenUi(wire0x58(154, 0, 0)))
    expect(session.world.npcInteraction.npcId).toBe(154)
    expect(session.world.itemAcceptState).toBe(1)
    // Populate hire list then trigger 0x28 miss on (unitType=0, id=150) — Kashya exists in table[1]
    session.world.apply({ type: 'Merc', kind: 'hireList', nameId: 10, value: 0x11223344 })
    expect(session.world.mercHireList.length).toBe(1)

    const before = session.getSentCommands().length
    session.handleServerEvent(decode0x28QuestInfo(wire0x28(0, 150, 0x13, 0xffff)))
    expect(session.getSentCommands().slice(before)).toEqual([
      { type: 'NpcCancel', target: { unitType: 0x13, id: 150 }, npcId: 150 },
    ])
    // Unrelated active NPC (#154) and itemAcceptState must survive!
    expect(session.world.npcInteraction.npcId).toBe(154)
    expect(session.world.itemAcceptState).toBe(1)
    // 0x6faf60a0 cleared hire list because #150 exists in table[1]
    expect(session.world.mercHireList.length).toBe(0)
  })

  it('I3: 0x77 0x01 rejects duplicate request/goldDialog (state=0), and 0x00/0x01 walk UI 0x17 conflicts (policy 3 -> 0x6FB09650 state=7 + 0x4F(2), policy 1 -> closes UI)', () => {
    // 1) Duplicate pending request modal (0x6fb09ac0: [0x6fbc77e8] != 0) while state=0 -> reject keeping state=0
    const sDup = createTestSession()
    ;(sDup.world.trade as { pendingModal: 'wait' | 'request' | null }).pendingModal = 'request'
    let before = sDup.getSentCommands().length
    sDup.handleServerEvent(decode0x77ButtonActions(new Uint8Array([0x77, 0x01])))
    expect(sDup.world.trade.tradeState).toBe(0)
    expect(sDup.getSentCommands().slice(before)[0]).toMatchObject({ type: 'ClickButton', buttonId: 2 })

    // 2) Active goldDialog ([0x6fbcbc08]) -> reject keeping state=0
    const sGold = createTestSession()
    sGold.hudManager.inventory.gold = 500
    sGold.hudManager.openGoldDialog(0)
    expect(sGold.hudManager.goldDialog).not.toBeNull()
    before = sGold.getSentCommands().length
    sGold.handleServerEvent(decode0x77ButtonActions(new Uint8Array([0x77, 0x01])))
    expect(sGold.world.trade.tradeState).toBe(0)
    expect(sGold.world.trade.pendingModal).toBeNull()
    expect(sGold.getSentCommands().slice(before)[0]).toMatchObject({ type: 'ClickButton', buttonId: 2 })

    // 3) Conflicting UI (stash = 0x19, policy 3 against UI 0x17) -> 0x6fb09650 error-cancel (state=7 + 0x4F(2))
    const sStash = createTestSession()
    sStash.hudManager.leftPanel = 'stash'
    before = sStash.getSentCommands().length
    sStash.handleServerEvent(decode0x77ButtonActions(new Uint8Array([0x77, 0x00])))
    expect(sStash.world.trade.tradeState).toBe(7)
    expect(sStash.world.trade.panelOpen).toBe(false)
    expect(sStash.world.trade.pendingModal).toBeNull()
    expect(sStash.getSentCommands().slice(before)[0]).toMatchObject({ type: 'ClickButton', buttonId: 2 })

    // 4) Conflicting NPC menu (0x08, policy 3) on 0x77 0x01 -> error-cancel (state=7 + 0x4F(2))
    const sNpc = createTestSession()
    ;(sNpc.hudManager.worldPanels as { npcMenu: unknown }).npcMenu = { npcId: 148, items: [] }
    before = sNpc.getSentCommands().length
    sNpc.handleServerEvent(decode0x77ButtonActions(new Uint8Array([0x77, 0x01])))
    expect(sNpc.world.trade.tradeState).toBe(7)
    expect(sNpc.world.trade.panelOpen).toBe(false)
    expect(sNpc.getSentCommands().slice(before)[0]).toMatchObject({ type: 'ClickButton', buttonId: 2 })

    // 5) Policy-1 UI (character = 0x02) -> closed cleanly while trade opens
    const sChar = createTestSession()
    sChar.hudManager.leftPanel = 'char'
    sChar.handleServerEvent(decode0x77ButtonActions(new Uint8Array([0x77, 0x00])))
    expect(sChar.world.trade.tradeState).toBe(1)
    expect(sChar.world.trade.panelOpen).toBe(true)
    expect(sChar.hudManager.leftPanel).not.toBe('char')
  })
})
