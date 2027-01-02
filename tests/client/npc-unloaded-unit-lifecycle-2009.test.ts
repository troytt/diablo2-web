/**
 * Issue #2009 — Unloaded / missing monster & Stash unit lifecycle across multi-room town AOI
 * (`D2Client.dll` `0x6FAF6150`, `0x6FAFBA20`, `0x6FAF8C80`, `0x6FB5C3D0` & `D2Game.dll` `0x6FC68410`).
 *
 * Verifies:
 * 1. `RoomHide` (`0x08`) in a multi-room town (`Area 75` Kurast Docks) pruning an active NPC (`Ormus`,
 *    `classId 255`) or `Stash` (`classId 267`) cancels `world.npcInteraction` and closes HUD `vendor`,
 *    `npcMenu`, `npcSpeech`, and `stash` panels cleanly without throwing.
 * 2. Outgoing `NpcInit`, `NpcOpenTrade`, `NpcOpenGamble`, `NpcEntityAction(1..3)`, `HudModel.openNpcTrade`,
 *    `HudModel.openNpcGamble`, and `HudModel.syncFromWorld` when the monster unit was unloaded from a
 *    populated `ClientWorld` cleanly abort/cancel without throwing `HudModel: NPC unit #<id> is not in the world`.
 * 3. 1.13c kernel `MONSTER_CloseAllNpcInteractionsAndNotify_6FC68410_113c` (`D2Game:0x6FC68410`) clears
 *    active player NPC interact fields (`+0x64 = 0xFFFFFFFF`, `+0x68 = 6`, `+0x6C = 0`), empties the NPC's
 *    interact list, and emits S2C `0x62` to the client; `hideRoomFromClient` emits authentic S2C `0x08`.
 */

import { describe, expect, it } from 'vitest'
import { OnlineSession } from '../../src/client/session/online-session.ts'
import { HudManager } from '../../src/client/ui/hud-manager.ts'
import { HudModel } from '../../src/client/ui-model/hud-model.ts'
import { ClientWorld } from '../../src/client/world/client-world.ts'
import { MONSTER_CloseAllNpcInteractionsAndNotify_6FC68410_113c } from '../../src/server/game/k2-laneL-0x6fc6-w1-113c.ts'
import {
  encodeC2sInteract,
  encodeC2sNpcInit,
  type ClientCommand,
  type ServerEvent,
} from '../../src/netproto/index.ts'
import { D2gsKernelBridge113c } from '../../src/server-host/d2gs-kernel-bridge-113c.ts'

if (typeof globalThis.window === 'undefined') {
  ;(globalThis as unknown as { window: Record<string, unknown> }).window = {
    addEventListener: () => {},
    removeEventListener: () => {},
  }
}

const ORMUS_ID = 7
const ORMUS_CLASS_ID = 255
const ALKOR_ID = 8
const ALKOR_CLASS_ID = 254
const ASHEARA_ID = 9
const ASHEARA_CLASS_ID = 252
const STASH_ID = 77
const STASH_CLASS_ID = 267

function createKurastDocksSession() {
  const session = new OnlineSession()
  session.hudManager.resize(800, 600)
  session.handleServerEvent({ type: 'LoadAct', act: 2, mapSeed: 0x12345678, areaId: 75 })
  // North room [5000..5040, 5000..5040) holds the local player after walking away.
  session.handleServerEvent({
    type: 'RoomReveal',
    tileX: 1000,
    tileY: 1000,
    tileW: 8,
    tileH: 8,
    areaId: 75,
  })
  // South room [5000..5040, 5160..5200) holds Ormus, Alkor, Asheara, and Stash.
  session.handleServerEvent({
    type: 'RoomReveal',
    tileX: 1000,
    tileY: 1032,
    tileW: 8,
    tileH: 8,
    areaId: 75,
  })
  session.handleServerEvent({
    type: 'UnitAssign',
    isSelf: true,
    unit: { unitType: 0, id: 1, classId: 1, name: 'ActOneSorc', x: 5010, y: 5170 },
  })
  session.handleServerEvent({
    type: 'UnitAssign',
    unit: {
      unitType: 1,
      id: ORMUS_ID,
      classId: ORMUS_CLASS_ID,
      name: 'Ormus',
      x: 5012,
      y: 5170,
      lifePct: 128,
      mode: 1,
    },
  })
  session.handleServerEvent({
    type: 'UnitAssign',
    unit: {
      unitType: 1,
      id: ALKOR_ID,
      classId: ALKOR_CLASS_ID,
      name: 'Alkor',
      x: 5014,
      y: 5172,
      lifePct: 128,
      mode: 1,
    },
  })
  session.handleServerEvent({
    type: 'UnitAssign',
    unit: {
      unitType: 1,
      id: ASHEARA_ID,
      classId: ASHEARA_CLASS_ID,
      name: 'Asheara',
      x: 5016,
      y: 5172,
      lifePct: 128,
      mode: 1,
    },
  })
  session.handleServerEvent({
    type: 'UnitAssign',
    unit: {
      unitType: 2,
      id: STASH_ID,
      classId: STASH_CLASS_ID,
      name: 'Stash',
      x: 5013,
      y: 5171,
      mode: 0,
    },
  })
  ;(session as unknown as { gameAdapter: unknown }).gameAdapter = {
    state: 'open',
    send: () => {},
  }
  return session
}

describe('Issue #2009 — Unloaded / missing NPC & Stash unit lifecycle parity', () => {
  it('1. RoomHide (0x08) pruning an active town NPC cancels world.npcInteraction and closes vendor / npcMenu without throwing', () => {
    const session = createKurastDocksSession()
    session.world.noteOutgoingCommand({ type: 'NpcInit', target: { unitType: 1, id: ORMUS_ID } })
    session.handleServerEvent({
      type: 'NpcInfo',
      unitType: 1,
      unitId: ORMUS_ID,
      messages: [],
    })
    session.hudModel.openNpcTrade(ORMUS_ID)
    expect(session.world.npcInteraction.npcId).toBe(ORMUS_ID)
    expect(session.world.npcInteraction.window).toBe('trade')
    expect(session.hudManager.leftPanel).toBe('vendor')

    // Move local player to the north room, then hide the south room containing Ormus without an explicit 0x0A.
    session.handleServerEvent({
      type: 'UnitReassign',
      unitType: 0,
      id: 1,
      at: { x: 5010, y: 5010 },
      snap: true,
    })
    expect(() =>
      session.handleServerEvent({
        type: 'RoomHide',
        tileX: 1000,
        tileY: 1032,
        areaId: 75,
      }),
    ).not.toThrow()

    expect(session.world.getUnit('monster', ORMUS_ID)).toBeUndefined()
    expect(session.world.npcInteraction.npcId).toBeNull()
    expect(session.world.npcInteraction.window).toBe('none')
    expect(session.hudManager.leftPanel).toBe('none')
    expect(session.hudManager.worldPanels.npcMenu).toBeNull()
  })

  it('2. RoomHide (0x08) pruning an open Stash object closes stashOpen and hides the stash panel', () => {
    const session = createKurastDocksSession()
    session.handleServerEvent({
      type: 'Trade',
      action: 0x10,
    })
    expect(session.world.npcInteraction.stashOpen).toBe(true)
    expect(session.hudManager.leftPanel).toBe('stash')

    session.handleServerEvent({
      type: 'UnitReassign',
      unitType: 0,
      id: 1,
      at: { x: 5010, y: 5010 },
      snap: true,
    })
    session.handleServerEvent({
      type: 'RoomHide',
      tileX: 1000,
      tileY: 1032,
      areaId: 75,
    })

    expect(session.world.getUnit('object', STASH_ID)).toBeUndefined()
    expect(session.world.npcInteraction.stashOpen).toBe(false)
    expect(session.hudManager.leftPanel).toBe('none')
  })

  it('3. Outgoing NPC commands and HudModel.openNpcTrade / openNpcGamble / syncFromWorld do not crash when the NPC unit was unloaded', () => {
    const world = new ClientWorld()
    const hud = new HudManager()
    const commands: ClientCommand[] = []
    const model = new HudModel({
      world,
      hudManager: hud,
      onCommand: (cmd) => {
        commands.push(cmd)
        world.noteOutgoingCommand(cmd)
      },
      vendorPrice: (item, type) => 1000 * (type + 1) + item.id,
      vendorRepairAll: () => 100,
    })

    world.apply({ type: 'LoadAct', act: 2, mapSeed: 1, areaId: 75 })
    world.apply({
      type: 'UnitAssign',
      isSelf: true,
      unit: { unitType: 0, id: 1, classId: 1, name: 'ActOneSorc', x: 5010, y: 5010 },
    })
    // Ormus, Alkor, and Asheara are NOT in ClientWorld (unloaded via AOI).
    expect(world.getUnit('monster', ORMUS_ID)).toBeUndefined()

    expect(() => {
      world.noteOutgoingCommand({ type: 'NpcInit', target: { unitType: 1, id: ORMUS_ID } })
      model.syncFromWorld()
    }).not.toThrow()
    expect(world.npcInteraction.npcId).toBeNull()

    expect(() => model.openNpcTrade(ORMUS_ID)).not.toThrow()
    expect(world.npcInteraction.window).toBe('none')
    expect(hud.leftPanel).toBe('none')

    expect(() => model.openNpcGamble(ALKOR_ID)).not.toThrow()
    expect(world.npcInteraction.window).toBe('none')
    expect(hud.leftPanel).toBe('none')

    expect(() => {
      world.noteOutgoingCommand({
        type: 'NpcEntityAction',
        action: 3,
        npcId: ASHEARA_ID,
        complement: 0,
      })
      model.syncFromWorld()
    }).not.toThrow()
    expect(world.npcInteraction.window).toBe('none')

    // Even if stale _npcInteraction state remained armed before a missing-unit sync, syncFromWorld degrades cleanly.
    ;(world as unknown as { _npcInteraction: Record<string, unknown> })._npcInteraction = {
      npcId: ORMUS_ID,
      unitType: 1,
      window: 'trade',
      activeWindow: 'trade',
      stashOpen: false,
      cubeOpen: false,
    }
    expect(() => model.syncFromWorld()).not.toThrow()
    expect(hud.leftPanel).toBe('none')
  })

  it('4. 1.13c kernel MONSTER_CloseAllNpcInteractionsAndNotify (0x6FC68410) clears player NPC interact state and emits S2C 0x62 + S2C 0x08 RoomHide', () => {
    const bridge = new D2gsKernelBridge113c({
      initSeed: 200901,
      act: 2,
      areaId: 75,
      difficulty: 0,
      spawnX: 5100,
      spawnY: 5050,
    })
    const events: ServerEvent[] = []
    const conn = bridge.connectD2gsAdapter({
      defaultCharClass: 1,
      defaultCharName: 'ActOneSorc',
      onEvent: (ev) => events.push(ev),
    })
    const cid = conn.clientId
    const pPlayer = conn.handle.getPlayerPtr() >>> 0
    const ormus = bridge.createKernelMonsterInRoom({
      classId: ORMUS_CLASS_ID,
      x: 5102,
      y: 5050,
      hp: 100,
      maxHp: 100,
    })
    bridge.stepFrame()

    // Initiate real NPC interaction via C2S 0x13 Interact + C2S 0x2F NpcInit
    bridge.feedC2SPacket(cid, encodeC2sInteract({ unitType: 1, id: ormus.unitId }))
    bridge.stepFrame()
    bridge.feedC2SPacket(cid, encodeC2sNpcInit({ unitType: 1, id: ormus.unitId }))
    bridge.stepFrame()

    const m = bridge.m
    // Verify player interact link is active before closing (and confirm pMonsterData->pInteract head)
    const pMonData = m.u32((ormus.pMonster + 0x14) >>> 0) >>> 0
    const pInteract = pMonData !== 0 ? (m.u32((pMonData + 0x30) >>> 0) >>> 0) : 0
    expect(pInteract).not.toBe(0)
    expect(m.u32(pInteract) >>> 0).not.toBe(0)
    expect(m.u8((pPlayer + 0x6c) >>> 0)).toBe(1)
    expect(m.u32((pPlayer + 0x68) >>> 0)).toBe(1)
    expect(m.u32((pPlayer + 0x64) >>> 0)).toBe(ormus.unitId)

    bridge.drainUncompressedS2CPackets(cid)
    // Execute authentic D2Game:0x6FC68410 when unloading / despawning the NPC
    MONSTER_CloseAllNpcInteractionsAndNotify_6FC68410_113c(m, bridge.pGame, ormus.pMonster, 0)
    bridge.stepFrame()

    expect(m.u32((pPlayer + 0x64) >>> 0)).toBe(0xffffffff)
    expect(m.u32((pPlayer + 0x68) >>> 0)).toBe(6)
    expect(m.u8((pPlayer + 0x6c) >>> 0)).toBe(0)
    expect(m.u32(pInteract) >>> 0).toBe(0)

    const s2c = bridge.drainUncompressedS2CPackets(cid)
    const pkt62 = s2c.find((p) => p.opcode === 0x62)
    expect(pkt62).toBeDefined()
    expect(pkt62!.bytes[1]).toBe(1) // unitType = monster
    const dv = new DataView(pkt62!.bytes.buffer, pkt62!.bytes.byteOffset, pkt62!.bytes.byteLength)
    expect(dv.getUint32(2, true)).toBe(ormus.unitId)

    // Hide the room via bridge -> authentic S2C 0x08 RoomHide decoded through D2gsAdapter
    events.length = 0
    expect(bridge.hideRoomFromClient(cid, 1016, 1008, 75)).toBe(true)
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'RoomHide', tileX: 1016, tileY: 1008, areaId: 75 }),
    )
  })
})
