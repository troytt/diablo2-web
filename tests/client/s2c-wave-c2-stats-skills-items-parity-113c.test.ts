/**
 * Permanent L2/L3 client world & HUD parity regression tests for S2C Wave C2 (#2131, #2128):
 * - #2131 (s2c-player-stats-skills): S2C 0x20, 0x21, 0x22, 0x23
 * - #2128 (s2c-items-inventory): S2C 0x3F, 0x9C (action 0x0A), 0x9D (action 0x11 + 0x06..0x09/0x13/0x14/0x17)
 * - Plus C1 carry-in: 0x0D zero-coord fallback resets moveMode to 'stop'.
 * Ground truth: v1.13c D2Client.dll / D2Common.dll disassembly.
 */

import { describe, expect, it } from 'vitest'

import { AutomapView } from '../../src/client/automap/automap-view.ts'
import { LocalMovementPredictor } from '../../src/common/path/movement-predictor.ts'
import { HudModel } from '../../src/client/ui-model/hud-model.ts'
import { HudManager } from '../../src/client/ui/hud-manager.ts'
import { ClientWorld } from '../../src/client/world/client-world.ts'
import type { ClientInventoryManager } from '../../src/client/world/inventory.ts'
import { getCanonicalItemDataTables } from '../../src/client/world/item-tables-provider.ts'
import { ITEM_FLAG_EQUIPPED } from '../../src/netproto/d2gs/items/item-types.ts'
import {
  ITEM_FLAG_COMPACT,
  ITEM_FLAG_IDENTIFIED,
  ITEM_FLAG_INSOCKET,
  ITEM_FLAG_TARGETING,
  decode0x20AttrNotification,
  decode0x21UpdateSkill,
  decode0x22UpdateSkillStatus,
  decode0x23AssignSkill,
  decode0x3FAssignCursorItem,
  decode0x9C0x9DItemAction,
  encodeD2gsItemPacket,
  type ItemData,
} from '../../src/netproto/index.ts'

const ITEM_TABLES = getCanonicalItemDataTables()

function u16(v: number): [number, number] {
  return [v & 0xff, (v >>> 8) & 0xff]
}

function u32(v: number): [number, number, number, number] {
  return [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]
}

function pkt0x20(unitId: number, stat: number, value: number): Uint8Array {
  return new Uint8Array([0x20, ...u32(unitId), stat & 0xff, ...u32(value >>> 0)])
}

function pkt0x21(unitType: number, bRemove: number, unitId: number, skillId: number, level: number): Uint8Array {
  return new Uint8Array([0x21, unitType & 0xff, bRemove & 0xff, ...u32(unitId), ...u16(skillId), level & 0xff, 0, 0])
}

function pkt0x22(unitId: number, skillId: number, qty: number, skip = 0): Uint8Array {
  return new Uint8Array([0x22, 0, 0, ...u32(unitId), ...u16(skillId), qty & 0xff, 0, skip & 0xff])
}

function pkt0x23(unitId: number, handByte: number, skillId: number, itemId = 0xffffffff): Uint8Array {
  return new Uint8Array([0x23, 0, ...u32(unitId), handByte & 0xff, ...u16(skillId), ...u32(itemId)])
}

function pkt0x3F(icon: number, itemId: number, skillId: number): Uint8Array {
  return new Uint8Array([0x3f, icon & 0xff, ...u32(itemId), ...u16(skillId)])
}

function makeItem(overrides: Partial<ItemData>): ItemData {
  const rawFlags = overrides.rawFlags ?? (ITEM_FLAG_COMPACT | ITEM_FLAG_IDENTIFIED)
  const id = overrides.id ?? overrides.itemId ?? 100
  return {
    id,
    itemId: id,
    opcode: 0x9c,
    action: 0x04,
    category: 0x04,
    code: 'isc',
    rawCode: 'isc ',
    version: 101,
    location: 0,
    storePage: 1,
    bodyLoc: 0,
    equippedSlot: 0,
    x: 0,
    y: 0,
    gridX: 0,
    gridY: 0,
    worldX: 0,
    worldY: 0,
    container: 'inventory',
    rawFlags,
    flags: rawFlags,
    compact: true,
    simple: true,
    identified: (rawFlags & ITEM_FLAG_IDENTIFIED) !== 0,
    equipped: (rawFlags & ITEM_FLAG_EQUIPPED) !== 0,
    inSocket: (rawFlags & ITEM_FLAG_INSOCKET) !== 0,
    broken: false,
    socketed: false,
    newItem: false,
    isEar: false,
    starterItem: false,
    ethereal: false,
    personalized: false,
    runeword: false,
    quality: 2,
    level: 1,
    ilvl: 1,
    invWidth: 1,
    invHeight: 1,
    totalSockets: 0,
    usedSockets: 0,
    socketedChildCount: 0,
    stats: [],
    setBonusStats: [],
    runewordStats: [],
    ...overrides,
  } as ItemData
}

function assignPlayer(world: ClientWorld, id: number, opts: { isSelf?: boolean; classId?: number; mode?: number; x?: number; y?: number } = {}) {
  world.apply({
    type: 'UnitAssign',
    unit: {
      unitType: 0,
      id,
      classId: opts.classId ?? 1, // Sorceress
      x: opts.x ?? 5000,
      y: opts.y ?? 5000,
      mode: opts.mode ?? 5,
      name: `P${id}`,
    },
    ...(opts.isSelf ? { isSelf: true } : {}),
  })
}

function makeItemWithoutContainer(overrides: Partial<Omit<ItemData, 'container'>>): ItemData {
  const { container: _omitted, ...rest } = makeItem(overrides)
  return rest as ItemData
}

function assignItemUnit(world: ClientWorld, id: number) {
  world.apply({
    type: 'UnitAssign',
    unit: { unitType: 4, id, classId: 0, x: 5000, y: 5000, mode: 0 },
  })
  return world.getUnit('item', id)!
}

function assignMonster(world: ClientWorld, id: number, classId = 0) {
  world.apply({
    type: 'UnitAssign',
    unit: {
      unitType: 1,
      id,
      classId,
      x: 5010,
      y: 5010,
      mode: 1,
    },
  })
}

describe('S2C Wave C2 L3 client parity (#2131, #2128)', () => {
  describe('S2C 0x20 AttributeNotification (D2Client.dll 0x6fb5ed80 -> 0x6fb5eb10)', () => {
    it('drops missing player without creating a phantom unit', () => {
      const w = new ClientWorld()
      assignPlayer(w, 1, { isSelf: true })
      const recalcBefore = w.equipmentRecalcSeq
      w.apply(decode0x20AttrNotification(pkt0x20(777, 0, 99)))
      expect(w.getUnit('player', 777)).toBeUndefined()
      expect(w.self.stats.get(0)).toBe(0)
      expect(w.equipmentRecalcSeq).toBe(recalcBefore)
    })

    it('never leaks remote player stats into _self when selfId === 0', () => {
      const w = new ClientWorld()
      // Assign remote player before local player handshake (selfId stays 0)
      assignPlayer(w, 42, { isSelf: false })
      expect(w.selfId).toBe(0)
      w.apply(decode0x20AttrNotification(pkt0x20(42, 0, 123)))
      expect(w.getUnit('player', 42)!.stats.get(0)).toBe(123)
      expect(w.self.stats.get(0)).toBe(0)
      expect(w.selfId).toBe(0)
    })

    it('revives BOTH remote and local players ONLY from mode 17 -> unconditional mode 5 (even outside town), never from mode 0', () => {
      const w = new ClientWorld()
      // Move to Blood Moor (areaId = 2, non-town)
      w.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 2 })
      assignPlayer(w, 1, { isSelf: true, mode: 0 })
      assignPlayer(w, 2, { isSelf: false, mode: 0 })

      // mode 0 (PLRMODE_DEATH): stat 6 > 0 must NOT revive, must keep world.self.isDead=true and lifePct=0
      w.getUnit('player', 1)!.lifePct = 0
      w.getUnit('player', 2)!.lifePct = 0
      w.apply(decode0x20AttrNotification(pkt0x20(1, 6, 50 << 8)))
      w.apply(decode0x20AttrNotification(pkt0x20(2, 6, 50 << 8)))
      expect(w.getUnit('player', 1)!.mode).toBe(0)
      expect(w.getUnit('player', 2)!.mode).toBe(0)
      expect(w.isSelfDead).toBe(true)
      expect(w.self.isDead).toBe(true)
      expect(w.getUnit('player', 1)!.lifePct).toBe(0)
      expect(w.getUnit('player', 2)!.lifePct).toBe(0)

      // mode 17 (PLRMODE_DEAD) with value === 0: must NOT revive
      w.getUnit('player', 1)!.mode = 17
      w.getUnit('player', 2)!.mode = 17
      w.apply(decode0x20AttrNotification(pkt0x20(1, 6, 0)))
      w.apply(decode0x20AttrNotification(pkt0x20(2, 6, 0)))
      expect(w.getUnit('player', 1)!.mode).toBe(17)
      expect(w.getUnit('player', 2)!.mode).toBe(17)

      // mode 17 with value > 0 outside town: MUST revive to mode 5 (PLRMODE_TOWNNEUTRAL), NOT mode 1!
      w.apply(decode0x20AttrNotification(pkt0x20(1, 6, 80 << 8)))
      w.apply(decode0x20AttrNotification(pkt0x20(2, 6, 80 << 8)))
      expect(w.getUnit('player', 1)!.mode).toBe(5)
      expect(w.self.mode).toBe(5)
      expect(w.isSelfDead).toBe(false)
      expect(w.getUnit('player', 2)!.mode).toBe(5)
    })

    it('runs 0x6fb5eb10 post-hook for stats 0, 2, and 12 (remote stat 12 triggers 0x6fb5e3f0(gpPlayer); local stat 12 also runs 0x6fb5c970)', () => {
      const w = new ClientWorld()
      assignPlayer(w, 1, { isSelf: true })
      assignPlayer(w, 2, { isSelf: false })
      const p1 = w.getUnit('player', 1)!
      const p2 = w.getUnit('player', 2)!

      const selfSeq0 = w.equipmentRecalcSeq
      const remSeq0 = w.remoteEquipmentRecalcSeq
      const lvlSeq0 = w.levelItemSkillRefreshSeq

      // Remote str (0) & dex (2) -> 0x6fb32fe0(remote)
      w.apply(decode0x20AttrNotification(pkt0x20(2, 0, 80)))
      w.apply(decode0x20AttrNotification(pkt0x20(2, 2, 70)))
      expect(p2.equipmentRecalcSeq).toBe(2)
      expect(w.remoteEquipmentRecalcSeq).toBe(remSeq0 + 2)
      expect(w.equipmentRecalcSeq).toBe(selfSeq0)

      // Remote level (12) -> calls 0x6fb5e3f0(gpPlayer) (recalcSelfEquipment), does NOT call 0x6fb5c970
      w.apply(decode0x20AttrNotification(pkt0x20(2, 12, 15)))
      expect(w.equipmentRecalcSeq).toBe(selfSeq0 + 1)
      expect(w.levelItemSkillRefreshSeq).toBe(lvlSeq0)

      // Local str (0) -> recalcSelfEquipment
      w.apply(decode0x20AttrNotification(pkt0x20(1, 0, 95)))
      expect(w.equipmentRecalcSeq).toBe(selfSeq0 + 2)

      // Also check local stat 12 (0x6fb5c970) re-selects native skill with owner -1 when player owns it natively
      w.apply(decode0x21UpdateSkill(pkt0x21(0, 0, 1, 54, 1)))
      w.apply(decode0x23AssignSkill(pkt0x23(1, 0, 54, 0x0000cafe)))
      expect(w.self.rightSkillItemId).toBe(0xcafe)
      // Local level (12) -> 0x6fb5e3f0(gpPlayer) + 0x6fb5c970(gpPlayer) + 0x6fb32fe0(gpPlayer)
      w.apply(decode0x20AttrNotification(pkt0x20(1, 12, 20)))
      expect(w.levelItemSkillRefreshSeq).toBe(lvlSeq0 + 1)
      expect(w.equipmentRecalcSeq).toBe(selfSeq0 + 4)
      expect(p1.stats.get(12)).toBe(20)
      expect(w.self.level).toBe(20)
      expect(w.self.rightSkill).toBe(54)
      expect(w.self.rightSkillItemId).toBeUndefined()
    })

    it('0x1D..0x1F local StatSet shares 0x6fb5eb10 (no revive from mode 0, preserves self.isDead & lifePct, unconditional mode 5 from mode 17)', () => {
      const w = new ClientWorld()
      w.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 2 })
      assignPlayer(w, 1, { isSelf: true, mode: 0 })
      w.getUnit('player', 1)!.lifePct = 0
      w.apply({ type: 'StatSet', stat: 6, value: 40 << 8 })
      expect(w.getUnit('player', 1)!.mode).toBe(0)
      expect(w.self.isDead).toBe(true)
      expect(w.getUnit('player', 1)!.lifePct).toBe(0)
      w.getUnit('player', 1)!.mode = 17
      w.apply({ type: 'StatSet', stat: 6, value: 40 << 8 })
      expect(w.getUnit('player', 1)!.mode).toBe(5)
      expect(w.self.mode).toBe(5)
      expect(w.self.isDead).toBe(false)
    })
  })

  describe('S2C 0x21 UpdateSkill (D2Client.dll 0x6fb5c910 -> D2Common.#10302)', () => {
    it('isolates monster unitType=1 sharing selfId, updates remote units, and ignores missing units', () => {
      const w = new ClientWorld()
      assignPlayer(w, 1, { isSelf: true })
      assignPlayer(w, 2, { isSelf: false })
      assignMonster(w, 1, 5) // Same unitId as selfId!

      // Missing unit -> no phantom, does NOT clear waitingForSkillUpdate
      w.waitingForSkillUpdate = true
      w.apply(decode0x21UpdateSkill(pkt0x21(0, 0, 999, 36, 10)))
      expect(w.getUnit('player', 999)).toBeUndefined()
      expect(w.waitingForSkillUpdate).toBe(true)

      // Monster with id===selfId -> writes monster.skills, NEVER writes self.skills, clears [0x6fbcbfb8]
      w.apply(decode0x21UpdateSkill(pkt0x21(1, 0, 1, 36, 12)))
      expect(w.getUnit('monster', 1)!.skills.get(36)).toBe(12)
      expect(w.self.skills.has(36)).toBe(false)
      expect(w.waitingForSkillUpdate).toBe(false)

      // Remote player -> writes remote.skills only
      w.waitingForSkillUpdate = true
      w.apply(decode0x21UpdateSkill(pkt0x21(0, 0, 2, 54, 7)))
      expect(w.getUnit('player', 2)!.skills.get(54)).toBe(7)
      expect(w.self.skills.has(54)).toBe(false)
      expect(w.waitingForSkillUpdate).toBe(false)
    })

    it('never hijacks selfId when selfId === 0', () => {
      const w = new ClientWorld()
      assignMonster(w, 55, 1)
      assignPlayer(w, 77, { isSelf: false })
      w.apply(decode0x21UpdateSkill(pkt0x21(1, 0, 55, 36, 3)))
      w.apply(decode0x21UpdateSkill(pkt0x21(0, 0, 77, 47, 5)))
      expect(w.selfId).toBe(0)
      expect(w.self.skills.size).toBe(0)
      expect(w.getUnit('monster', 55)!.skills.get(36)).toBe(3)
      expect(w.getUnit('player', 77)!.skills.get(47)).toBe(5)
    })

    it('obeys bRemove (@2): level=0 && bRemove!=0 removes skill & clears hand/hotkey; level=0 && bRemove=0 retains at 0', () => {
      const w = new ClientWorld()
      assignPlayer(w, 1, { isSelf: true })
      const p1 = w.getUnit('player', 1)!

      // Learn skill 36 (Fire Bolt) and skill 47 (Fire Ball)
      w.apply(decode0x21UpdateSkill(pkt0x21(0, 0, 1, 36, 5)))
      w.apply(decode0x21UpdateSkill(pkt0x21(0, 0, 1, 47, 8)))
      w.apply(decode0x23AssignSkill(pkt0x23(1, 0, 47, 0xffffffff)))
      w.apply({ type: 'ActiveSkill', unitId: 0, slot: 0, hand: 'right', skill: 47, itemId: 0xffffffff, isHotkey: true })
      expect(p1.skills.get(36)).toBe(5)
      expect(w.self.skills.get(47)).toBe(8)
      expect(w.self.rightSkill).toBe(47)

      // level=0, bRemove=0 -> stays present with level 0
      w.apply(decode0x21UpdateSkill(pkt0x21(0, 0, 1, 36, 0)))
      expect(p1.skills.has(36)).toBe(true)
      expect(p1.skills.get(36)).toBe(0)
      expect(w.self.skills.has(36)).toBe(true)
      expect(w.self.skills.get(36)).toBe(0)

      // level=0, bRemove=1 -> REMOVED (0x6fda28b0) + hand & unbound hotkey cleared
      w.waitingForSkillUpdate = true
      w.apply(decode0x21UpdateSkill(pkt0x21(0, 1, 1, 47, 0)))
      expect(p1.skills.has(47)).toBe(false)
      expect(w.self.skills.has(47)).toBe(false)
      expect(w.self.skillEntries.has(47)).toBe(false)
      expect(w.self.rightSkill).toBe(0)
      expect(w.skillHotkeys.has(0)).toBe(false)
      expect(w.waitingForSkillUpdate).toBe(false)

      // OOB skillId (>= 357) rejected cleanly and does NOT clear waitingForSkillUpdate
      w.waitingForSkillUpdate = true
      w.apply(decode0x21UpdateSkill(pkt0x21(0, 0, 1, 400, 1)))
      expect(p1.skills.has(400)).toBe(false)
      expect(w.waitingForSkillUpdate).toBe(true)
    })
  })

  describe('S2C 0x22 UpdateSkillStatus (D2Client.dll 0x6fb5c800 -> #10708 + #10252)', () => {
    it('never hijacks selfId, ignores missing/non-native skills & skip=1, updates remote players, and stays disjoint from 0x3E skillCharges', () => {
      const w = new ClientWorld()
      // Before selfId set: never hijacks
      assignPlayer(w, 2, { isSelf: false, classId: 1 })
      w.apply(decode0x22UpdateSkillStatus(pkt0x22(2, 219, 4, 0))) // 219 = Scroll of TP (defaultSkill)
      expect(w.selfId).toBe(0)
      expect(w.getUnit('player', 2)!.skillQuantities.get(219)).toBe(4)
      expect(w.self.skillQuantities?.has(219)).toBe(false)

      // Missing player dropped
      w.apply(decode0x22UpdateSkillStatus(pkt0x22(888, 219, 9, 0)))
      expect(w.getUnit('player', 888)).toBeUndefined()

      // Local player assigned (gets defaultSkills incl. 217..220; does NOT have skill 54 Teleport yet)
      assignPlayer(w, 1, { isSelf: true, classId: 1 })

      // Non-native skill 54 (not in skills/defaultSkills) -> ignored (D2Common.#10708 returns NULL)
      w.apply(decode0x22UpdateSkillStatus(pkt0x22(1, 54, 11, 0)))
      expect(w.getUnit('player', 1)!.skillQuantities.has(54)).toBe(false)
      expect(w.self.skillQuantities?.has(54)).toBe(false)

      // Equip staff with stat 204 Teleport charges (skill 54, lvl 2 -> layer (54<<6)|2), update via 0x3E
      const layer = (54 << 6) | 2
      w.apply({
        type: 'ItemEvent',
        action: 0x06,
        container: 'equipment',
        item: makeItem({
          id: 500,
          opcode: 0x9d,
          action: 0x06,
          ownerType: 0,
          ownerId: 1,
          location: 1,
          bodyLoc: 4,
          container: 'equipment',
          stats: [{ statId: 204, param: layer, value: (33 << 8) | 33 }],
        }),
      })
      w.apply({ type: 'StatSet', unit: { unitType: 4, id: 500 }, stat: 204, param: layer, value: 25, flag: 0 })
      expect(w.self.skillCharges?.get(54)).toBe(25)

      // Now learn native skill 54 via 0x21 and send 0x22 qty=3 -> MUST update skillQuantities ONLY, preserving skillCharges=25!
      w.apply(decode0x21UpdateSkill(pkt0x21(0, 0, 1, 54, 1)))
      w.apply(decode0x22UpdateSkillStatus(pkt0x22(1, 54, 3, 0)))
      expect(w.self.skillQuantities?.get(54)).toBe(3)
      expect(w.getUnit('player', 1)!.skillQuantities.get(54)).toBe(3)
      expect(w.self.skillCharges?.get(54)).toBe(25)

      // playerBodySkip=1 leaves previous quantity intact
      w.apply(decode0x22UpdateSkillStatus(pkt0x22(1, 54, 0, 1)))
      expect(w.self.skillQuantities?.get(54)).toBe(3)
    })
  })

  describe('S2C 0x23 AssignSkill (D2Client.dll 0x6fb5c780 -> #10546 / #10978)', () => {
    it('syncs remote and local players independently, rejects missing/OOB skills, and never toggles weaponSet on (0, 0xFFFF)', () => {
      const w = new ClientWorld()
      // Pre-handshake remote player: never hijacks selfId
      assignPlayer(w, 2, { isSelf: false })
      w.apply(decode0x23AssignSkill(pkt0x23(2, 1, 36, 0x0000aaaa)))
      w.apply(decode0x23AssignSkill(pkt0x23(2, 0, 54, 0xffffffff)))
      expect(w.selfId).toBe(0)
      expect(w.getUnit('player', 2)!.leftSkill).toBe(36)
      expect(w.getUnit('player', 2)!.leftSkillItemId).toBe(0xaaaa)
      expect(w.getUnit('player', 2)!.rightSkill).toBe(54)
      expect(w.getUnit('player', 2)!.rightSkillItemId).toBeUndefined()
      expect(w.self.leftSkill).toBe(0)
      expect(w.self.rightSkill).toBe(0)

      // Assign local player
      assignPlayer(w, 1, { isSelf: true, classId: 3 }) // Paladin
      w.apply(decode0x23AssignSkill(pkt0x23(1, 0, 98, 0xffffffff))) // Might
      w.apply(decode0x23AssignSkill(pkt0x23(1, 1, 106, 0x1234))) // Zeal (item-owned)
      expect(w.self.rightSkill).toBe(98)
      expect(w.self.leftSkill).toBe(106)
      expect(w.self.leftSkillItemId).toBe(0x1234)
      expect(w.getUnit('player', 1)!.rightSkill).toBe(98)
      expect(w.getUnit('player', 1)!.leftSkill).toBe(106)

      // OOB skillId (357, 0xFFFF) rejected
      w.apply(decode0x23AssignSkill(pkt0x23(1, 0, 357, 0xffffffff)))
      w.apply(decode0x23AssignSkill(pkt0x23(1, 1, 0xffff, 0xffffffff)))
      expect(w.self.rightSkill).toBe(98)
      expect(w.self.leftSkill).toBe(106)

      // Missing player rejected
      w.apply(decode0x23AssignSkill(pkt0x23(999, 0, 36, 0xffffffff)))
      expect(w.getUnit('player', 999)).toBeUndefined()

      // (unitId=0, skill=0xFFFF) MUST NOT toggle weaponSet (only 0x97 toggles weaponSet)
      expect(w.self.weaponSet).toBe(0)
      w.apply(decode0x23AssignSkill(pkt0x23(0, 0, 0xffff, 0xffffffff)))
      expect(w.self.weaponSet).toBe(0)
    })
  })

  describe('S2C 0x3F AssignCursorItem (D2Client.dll 0x6fb5f910 -> 0x6fb36a40)', () => {
    it('implements exact 3-branch flag/mode semantics, icon {0,2} auto-open whitelist, global cube/stash lookup, and state 0x36 clear on cancel', () => {
      const w = new ClientWorld()
      assignPlayer(w, 1, { isSelf: true })

      // Place items in cube (id=301, isc) and stash (id=302, key)
      w.apply({
        type: 'ItemEvent',
        action: 0x04,
        container: 'cube',
        item: makeItem({ id: 301, code: 'isc', container: 'cube', storePage: 4, rawFlags: ITEM_FLAG_IDENTIFIED }),
      })
      w.apply({
        type: 'ItemEvent',
        action: 0x04,
        container: 'stash',
        item: makeItem({ id: 302, code: 'key', container: 'stash', storePage: 5, rawFlags: ITEM_FLAG_IDENTIFIED }),
      })
      // Attach an item unit with temporary state 0x36 to verify 0x6fb31aa0 on cancel
      const itemUnit301 = assignItemUnit(w, 301)
      itemUnit301.states.add(0x36)

      // 1) Missing item: does NOT enter mode 6, still flags autoOpenInventory for icon 0
      w.apply(decode0x3FAssignCursorItem(pkt0x3F(0, 9999, 0xffff)))
      expect(w.cursorTargetState.mode).toBe(5)
      expect(w.consumePendingCursorItemAssign()).toMatchObject({
        cancelled: false,
        autoOpenInventory: true,
        itemFound: false,
      })

      // 2) skillId=0xFFFF, icon=0 (in {0,2}) on cube item -> sets ITEM_FLAG_TARGETING (0x04) + mode 6 + autoOpenInventory=true
      w.apply(decode0x3FAssignCursorItem(pkt0x3F(0, 301, 0xffff)))
      expect((w.containers.cube.get(301)!.rawFlags ?? 0) & ITEM_FLAG_TARGETING).toBe(ITEM_FLAG_TARGETING)
      expect(w.cursorTargetState).toEqual({ itemId: 301, icon: 0, skillId: 0xffff, mode: 6, state: 6 })
      expect(w.consumePendingCursorItemAssign()).toMatchObject({
        cancelled: false,
        icon: 0,
        itemId: 301,
        autoOpenInventory: true,
        itemFound: true,
      })

      // 3) Non-cancel: skillId=0xFFFF, icon=0, itemId=0 must NOT cancel active mode 6 (only skillId=0xFFFF && icon=0xFF cancels)
      w.apply(decode0x3FAssignCursorItem(pkt0x3F(0, 0, 0xffff)))
      expect(w.cursorTargetState.mode).toBe(6)
      expect(w.cursorTargetState.itemId).toBe(301)
      expect(w.consumePendingCursorItemAssign()!.cancelled).toBe(false)

      // 4) Non-cancel: skillId=217 (!=0xFFFF), icon=0xFF does NOT cancel and does NOT set 0x04
      w.apply(decode0x3FAssignCursorItem(pkt0x3F(0xff, 302, 217)))
      expect((w.containers.stash.get(302)!.rawFlags ?? 0) & ITEM_FLAG_TARGETING).toBe(0)
      expect(w.cursorTargetState).toEqual({ itemId: 302, icon: 0xff, skillId: 217, mode: 6, state: 6 })
      expect(w.consumePendingCursorItemAssign()).toMatchObject({
        cancelled: false,
        autoOpenInventory: false,
        itemFound: true,
      })

      // 5) skillId=0xFFFF, icon=1 (NOT in {0,2}) -> sets 0x04, mode 6, autoOpenInventory=false
      w.apply(decode0x3FAssignCursorItem(pkt0x3F(1, 302, 0xffff)))
      expect((w.containers.stash.get(302)!.rawFlags ?? 0) & ITEM_FLAG_TARGETING).toBe(ITEM_FLAG_TARGETING)
      expect(w.consumePendingCursorItemAssign()).toMatchObject({
        cancelled: false,
        icon: 1,
        autoOpenInventory: false,
        itemFound: true,
      })

      // 6) skillId=0xFFFF, icon=2 (in {0,2}) -> autoOpenInventory=true
      w.apply(decode0x3FAssignCursorItem(pkt0x3F(2, 302, 0xffff)))
      expect(w.consumePendingCursorItemAssign()!.autoOpenInventory).toBe(true)

      // 7) Cancel: skillId=0xFFFF, icon=0xFF -> clears ITEM_FLAG_TARGETING (0x04), clears state 0x36 (0x6fb31aa0), resets mode=5, state=1
      w.apply(decode0x3FAssignCursorItem(pkt0x3F(0xff, 301, 0xffff)))
      expect((w.containers.cube.get(301)!.rawFlags ?? 0) & ITEM_FLAG_TARGETING).toBe(0)
      expect(itemUnit301.states.has(0x36)).toBe(false)
      expect(w.cursorTargetState).toEqual({ itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 })
      expect(w.consumePendingCursorItemAssign()!.cancelled).toBe(true)

      // 8) Cancel on missing item still resets cursor state unconditionally
      w.apply(decode0x3FAssignCursorItem(pkt0x3F(0, 301, 0xffff)))
      expect(w.cursorTargetState.mode).toBe(6)
      w.apply(decode0x3FAssignCursorItem(pkt0x3F(0xff, 44444, 0xffff)))
      expect(w.cursorTargetState).toEqual({ itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 })
    })

    it('HUD sync finds cube items globally, opens inventory only for icon in {0,2}, and tracks generic cursorTargetIcon', () => {
      const world = new ClientWorld()
      const hudManager = new HudManager()
      const hudModel = new HudModel({
        world,
        hudManager,
        predictor: new LocalMovementPredictor({ initialX: 5000, initialY: 5000 }),
        automap: new AutomapView(),
        onCommand: () => {},
      })
      assignPlayer(world, 1, { isSelf: true })
      world.apply({
        type: 'ItemEvent',
        action: 0x04,
        container: 'cube',
        item: makeItem({ id: 401, code: 'isc', container: 'cube', storePage: 4 }),
      })
      world.apply({
        type: 'ItemEvent',
        action: 0x04,
        container: 'stash',
        item: makeItem({ id: 402, code: 'key', container: 'stash', storePage: 5 }),
      })

      // Non-whitelist icon=1 on non-identify stash item: inventory stays CLOSED, generic cursor mode=6 icon=1 set
      hudManager.rightPanel = 'none'
      world.apply(decode0x3FAssignCursorItem(pkt0x3F(1, 402, 0xffff)))
      hudModel.syncFromWorld()
      expect(hudManager.rightPanel).toBe('none')
      expect(hudManager.cursorTargetMode).toBe(6)
      expect(hudManager.cursorTargetIcon).toBe(1)
      expect(hudManager.cursorTargetItemId).toBe(402)
      expect(hudManager.pendingIdentifyScrollId).toBeNull()

      // Blocking help overlay prevents auto-open even for icon=2 (0x6fb36fe0/ff4 type 2/3)
      hudManager.helpOverlayOpen = true
      world.apply(decode0x3FAssignCursorItem(pkt0x3F(2, 402, 0xffff)))
      hudModel.syncFromWorld()
      expect(hudManager.rightPanel).toBe('none')
      expect(hudManager.cursorTargetMode).toBe(6)
      expect(hudManager.cursorTargetIcon).toBe(2)
      hudManager.helpOverlayOpen = false

      // Whitelist icon=0 on cube Scroll of Identify: opens inventory AND enters identify mode from cube
      world.apply(decode0x3FAssignCursorItem(pkt0x3F(0, 401, 0xffff)))
      hudModel.syncFromWorld()
      expect(hudManager.rightPanel).toBe('inv')
      expect(hudManager.cursorTargetMode).toBe(6)
      expect(hudManager.cursorTargetIcon).toBe(0)
      expect(hudManager.pendingIdentifyScrollId).toBe(401)
      expect(hudManager.inventory.isIdentifyMode()).toBe(true)

      // Strict cancel (0xFFFF / 0xFF) clears both generic cursor state and identify mode
      world.apply(decode0x3FAssignCursorItem(pkt0x3F(0xff, 401, 0xffff)))
      hudModel.syncFromWorld()
      expect(hudManager.cursorTargetMode).toBe(5)
      expect(hudManager.cursorTargetItemId).toBeNull()
      expect(hudManager.pendingIdentifyScrollId).toBeNull()
      expect(hudManager.inventory.isIdentifyMode()).toBe(false)

      // clearCursorTargetState() helper resets all 4 fields (used on local identify exit paths)
      world.apply(decode0x3FAssignCursorItem(pkt0x3F(2, 402, 217)))
      hudModel.syncFromWorld()
      expect(hudManager.cursorTargetMode).toBe(6)
      expect(hudManager.cursorTargetIcon).toBe(2)
      expect(hudManager.cursorTargetItemId).toBe(402)
      expect(hudManager.cursorTargetSkillId).toBe(217)
      hudManager.clearCursorTargetState()
      expect(hudManager.cursorTargetMode).toBe(5)
      expect(hudManager.cursorTargetIcon).toBe(0)
      expect(hudManager.cursorTargetItemId).toBeNull()
      expect(hudManager.cursorTargetSkillId).toBe(0xffff)
    })
  })

  describe('S2C 0x9C action 0x0A in-place reload (D2Client.dll 0x6fb32320)', () => {
    it('reloads existing item in-place without moving to sockets.get(0) and clears cursor iff ITEM_FLAG_INSOCKET (0x8) == 0', () => {
      const w = new ClientWorld()
      assignPlayer(w, 1, { isSelf: true })

      // Seed item 701 in stash + item 702 on cursor + item 703 as socketed child on armor 700
      w.apply({
        type: 'ItemEvent',
        action: 0x04,
        container: 'stash',
        item: makeItem({ id: 701, code: 'tsc', container: 'stash', storePage: 5, quantity: 1 }),
      })
      w.apply({
        type: 'ItemEvent',
        action: 0x12,
        container: 'cursor',
        item: makeItem({ id: 702, code: 'tsc', container: 'cursor', location: 4 }),
      })
      const cursorUnit = assignItemUnit(w, 702)
      cursorUnit.states.add(0x36)

      // Reload 701 with ITEM_FLAG_INSOCKET (0x08) set -> stays in stash, cursor PRESERVED, cursor state 0x36 cleared!
      w.apply({
        type: 'ItemEvent',
        action: 0x0a,
        item: makeItem({
          id: 701,
          action: 0x0a,
          code: 'tsc',
          quantity: 4,
          rawFlags: ITEM_FLAG_IDENTIFIED | ITEM_FLAG_INSOCKET,
        }),
      })
      expect(w.containers.stash.get(701)?.quantity).toBe(4)
      expect(w.containers.stash.get(701)?.inSocket).toBe(true)
      expect(w.containers.sockets.has(0)).toBe(false)
      expect(w.containers.cursor?.id).toBe(702)
      expect(cursorUnit.states.has(0x36)).toBe(false)

      // Reload 701 with ITEM_FLAG_INSOCKET clear (via full wire decode) -> stays in stash, cursor CLEARED (#10466(inv, 0))!
      const reloadPkt = encodeD2gsItemPacket(
        makeItem({
          id: 701,
          itemId: 701,
          opcode: 0x9c,
          action: 0x0a,
          code: 'tsc',
          location: 0,
          storePage: 5,
          rawFlags: ITEM_FLAG_COMPACT | ITEM_FLAG_IDENTIFIED,
        }),
        ITEM_TABLES,
      )
      w.apply(decode0x9C0x9DItemAction(reloadPkt, ITEM_TABLES))
      expect(w.containers.stash.has(701)).toBe(true)
      expect(w.containers.stash.get(701)?.inSocket).toBe(false)
      expect(w.containers.sockets.has(0)).toBe(false)
      expect(w.containers.cursor).toBeNull()
      // D2Client.dll 0x6FB323C9..0x6FB323DD: #10466(pInv, NULL) detaches cursor without calling FreeClientUnit.
      expect(w.containers.allById.has(702)).toBe(true)

      // Reload of an existing item with container='cursor' does NOT emit item_pickup sound 235
      w.drainWorldSoundRequests()
      w.apply({
        type: 'ItemEvent',
        action: 0x0a,
        container: 'cursor',
        item: makeItem({ id: 701, action: 0x0a, code: 'tsc', location: 4, container: 'cursor' }),
      })
      expect(w.drainWorldSoundRequests().some((s) => s.soundId === 235)).toBe(false)

      // Reload of unknown item ID -> removes any stale item unit, never creates phantom in sockets.get(0)
      assignItemUnit(w, 799)
      w.apply({
        type: 'ItemEvent',
        action: 0x0a,
        item: makeItem({ id: 799, action: 0x0a, code: 'isc' }),
      })
      expect(w.containers.allById.has(799)).toBe(false)
      expect(w.containers.sockets.has(0)).toBe(false)
      expect(w.getUnit('item', 799)).toBeUndefined()
    })

    it('reloads an inventory item with id === merc bodyLoc without polluting merc container', () => {
      const w = new ClientWorld()
      assignPlayer(w, 1, { isSelf: true })
      w.apply({ type: 'Merc', kind: 'assign', ownerId: 1, mercId: 50, classId: 271, nameId: 0 })
      w.apply({
        type: 'ItemEvent',
        action: 0x06,
        container: 'merc',
        item: makeItem({ id: 900, opcode: 0x9d, action: 0x06, ownerType: 1, ownerId: 50, bodyLoc: 1, location: 1, container: 'merc' }),
      })
      w.apply({
        type: 'ItemEvent',
        action: 0x04,
        container: 'inventory',
        item: makeItem({ id: 1, code: 'isc', container: 'inventory', quantity: 1 }),
      })
      w.apply({
        type: 'ItemEvent',
        action: 0x0a,
        item: makeItem({ id: 1, action: 0x0a, code: 'isc', quantity: 7 }),
      })
      expect(w.containers.inventory.get(1)?.quantity).toBe(7)
      expect(w.containers.mercBySlot.get(1)?.id).toBe(900)
      expect(Map.prototype.has.call(w.containers.merc, 1)).toBe(false)
    })
  })

  describe('S2C 0x9D action 0x11 AutoUnequip (D2Client.dll 0x6fb35710) & equip/socket actions', () => {
    it('moves auto-unequipped local item to inventory page 1 (NOT belt), clears activeWeaponSlot4/5, clears cursor, clears state 0x36, and recalcs equipment', () => {
      const w = new ClientWorld()
      assignPlayer(w, 1, { isSelf: true })

      // Equip slot 4 (801, 1hs -> #10332 enum 2) and slot 5 (802, 1hs -> #10332 enum 2) + hold cursor item (803)
      w.apply({
        type: 'ItemEvent',
        action: 0x06,
        container: 'equipment',
        item: makeItem({
          id: 801,
          code: 'ssd',
          opcode: 0x9d,
          action: 0x06,
          ownerType: 0,
          ownerId: 1,
          location: 1,
          bodyLoc: 4,
          container: 'equipment',
          rawFlags: ITEM_FLAG_EQUIPPED | ITEM_FLAG_IDENTIFIED,
        }),
      })
      w.apply({
        type: 'ItemEvent',
        action: 0x06,
        container: 'equipment',
        item: makeItem({
          id: 802,
          code: 'hax',
          opcode: 0x9d,
          action: 0x06,
          ownerType: 0,
          ownerId: 1,
          location: 1,
          bodyLoc: 5,
          container: 'equipment',
          rawFlags: ITEM_FLAG_EQUIPPED | ITEM_FLAG_IDENTIFIED,
        }),
      })
      w.apply({
        type: 'ItemEvent',
        action: 0x12,
        container: 'cursor',
        item: makeItem({ id: 803, code: 'isc', location: 4, container: 'cursor' }),
      })
      const u801 = assignItemUnit(w, 801)
      u801.states.add(0x36)
      expect(w.containers.activeWeaponSlot4).not.toBe(0)
      expect(w.containers.activeWeaponSlot5).not.toBe(0)

      const recalcBefore = w.equipmentRecalcSeq
      // AutoUnequip slot 4 via full wire 0x9D action 0x11
      const pkt11 = encodeD2gsItemPacket(
        makeItem({
          id: 801,
          itemId: 801,
          opcode: 0x9d,
          action: 0x11,
          ownerType: 0,
          ownerId: 1,
          location: 0,
          storePage: 1,
          x: 4,
          y: 2,
          gridX: 4,
          gridY: 2,
        }),
        ITEM_TABLES,
      )
      w.apply(decode0x9C0x9DItemAction(pkt11, ITEM_TABLES))

      expect(w.containers.belt.size).toBe(0)
      expect(w.containers.beltBySlot.size).toBe(0)
      expect(w.containers.equipment.has(801)).toBe(false)
      expect(w.containers.equipmentBySlot.has(4)).toBe(false)
      expect(w.containers.inventory.has(801)).toBe(true)
      expect(w.containers.inventory.get(801)).toMatchObject({
        container: 'inventory',
        location: 0,
        storePage: 1,
        bodyLoc: 0,
        gridX: 4,
        gridY: 2,
      })
      expect(w.containers.activeWeaponSlot4).toBe(0)
      expect(w.containers.activeWeaponSlot5).not.toBe(0)
      expect(w.containers.cursor).toBeNull()
      expect(u801.states.has(0x36)).toBe(false)
      expect(w.equipmentRecalcSeq).toBe(recalcBefore + 1)

      // AutoUnequip slot 5 clears activeWeaponSlot5 as well
      w.apply({
        type: 'ItemEvent',
        action: 0x11,
        item: makeItem({ id: 802, opcode: 0x9d, action: 0x11, ownerType: 0, ownerId: 1, bodyLoc: 5, gridX: 6, gridY: 0 }),
      })
      expect(w.containers.activeWeaponSlot5).toBe(0)
      expect(w.containers.inventory.has(802)).toBe(true)
      expect(w.containers.belt.size).toBe(0)
    })

    it('remote player and merc 0x9D action 0x11 unequip without placing into local inventory', () => {
      const w = new ClientWorld()
      assignPlayer(w, 1, { isSelf: true })
      assignPlayer(w, 2, { isSelf: false })
      w.apply({ type: 'Merc', kind: 'assign', ownerId: 1, mercId: 50, classId: 271, nameId: 0 })

      w.apply({
        type: 'ItemEvent',
        action: 0x06,
        container: 'equipment',
        item: makeItem({ id: 810, code: 'ssd', opcode: 0x9d, action: 0x06, ownerType: 0, ownerId: 2, location: 1, bodyLoc: 4 }),
      })
      w.apply({
        type: 'ItemEvent',
        action: 0x14, // AutoEquip merc
        item: makeItem({ id: 811, opcode: 0x9d, action: 0x14, ownerType: 1, ownerId: 50, location: 1, bodyLoc: 3 }),
      })
      expect(w.containers.remoteEquipmentByPlayerId.get(2)?.get(4)?.id).toBe(810)
      expect(w.containers.mercBySlot.get(3)?.id).toBe(811)

      w.apply({
        type: 'ItemEvent',
        action: 0x11,
        item: makeItem({ id: 810, opcode: 0x9d, action: 0x11, ownerType: 0, ownerId: 2, bodyLoc: 4 }),
      })
      w.apply({
        type: 'ItemEvent',
        action: 0x11,
        item: makeItem({ id: 811, opcode: 0x9d, action: 0x11, ownerType: 1, ownerId: 50, bodyLoc: 3 }),
      })
      expect(w.containers.remoteEquipmentByPlayerId.get(2)).toBeUndefined()
      expect(w.containers.mercBySlot.has(3)).toBe(false)
      expect(w.containers.inventory.has(810)).toBe(false)
      expect(w.containers.inventory.has(811)).toBe(false)

      // Non-{player,merc} ownerType (e.g. object = 2) must NEVER mutate local inventory, weapon slots, cursor, or recalc
      w.apply({
        type: 'ItemEvent',
        action: 0x06,
        container: 'equipment',
        item: makeItem({ id: 812, code: 'ssd', opcode: 0x9d, action: 0x06, ownerType: 0, ownerId: 1, location: 1, bodyLoc: 4 }),
      })
      w.apply({
        type: 'ItemEvent',
        action: 0x12,
        container: 'cursor',
        item: makeItem({ id: 813, location: 4, container: 'cursor' }),
      })
      w.apply({ type: 'UnitAssign', unit: { unitType: 2, id: 77, classId: 1, x: 5000, y: 5000, mode: 0 } })
      const slot4Val = w.containers.activeWeaponSlot4
      const recalcObjBefore = w.equipmentRecalcSeq
      w.apply({
        type: 'ItemEvent',
        action: 0x11,
        item: makeItem({ id: 814, opcode: 0x9d, action: 0x11, ownerType: 2, ownerId: 77, bodyLoc: 4 }),
      })
      expect(w.containers.inventory.has(814)).toBe(false)
      expect(w.containers.activeWeaponSlot4).toBe(slot4Val)
      expect(w.containers.cursor?.id).toBe(813)
      expect(w.equipmentRecalcSeq).toBe(recalcObjBefore)
    })

    it('0x9D action 0x11 while selfId === 0 (gpPlayer == NULL) never leaks remote player item into local inventory or triggers recalc', () => {
      const w = new ClientWorld()
      assignPlayer(w, 2, { isSelf: false })
      expect(w.selfId).toBe(0)
      // Pre-seed a cursor item & weapon slot tracker to verify neither is disturbed
      const inv = w.containers as ClientInventoryManager
      inv.activeWeaponSlot4 = 42
      w.apply({
        type: 'ItemEvent',
        action: 0x12,
        container: 'cursor',
        item: makeItem({ id: 830, location: 4, container: 'cursor' }),
      })
      // Also pre-seed remote equipment entry for player 2
      const p2Slots = new Map<number, ItemData>()
      p2Slots.set(4, makeItem({ id: 831, opcode: 0x9d, action: 0x06, ownerType: 0, ownerId: 2, bodyLoc: 4 }))
      inv.remoteEquipmentByPlayerId.set(2, p2Slots)

      const recalcBefore = w.equipmentRecalcSeq
      w.apply({
        type: 'ItemEvent',
        action: 0x11,
        item: makeItem({ id: 831, opcode: 0x9d, action: 0x11, ownerType: 0, ownerId: 2, bodyLoc: 4, gridX: 1, gridY: 1 }),
      })
      expect(w.containers.inventory.has(831)).toBe(false)
      expect(w.containers.remoteEquipmentByPlayerId.get(2)).toBeUndefined()
      expect(w.containers.activeWeaponSlot4).toBe(42)
      expect(w.containers.cursor?.id).toBe(830)
      expect(w.equipmentRecalcSeq).toBe(recalcBefore)
    })

    it('supports 0x9D action 0x14/0x17 on player (rejecting merc 0x17 per 0x6FB35B5E) and action 0x13 socketing', () => {
      const w = new ClientWorld()
      assignPlayer(w, 1, { isSelf: true })
      w.apply({ type: 'Merc', kind: 'assign', ownerId: 1, mercId: 50, classId: 271, nameId: 0 })

      // 0x6FB3558A: local player 0x14 requires existing item in inventory first
      w.apply({
        type: 'ItemEvent',
        action: 0x04,
        item: makeItemWithoutContainer({ id: 820, opcode: 0x9c, action: 0x04, location: 0, storePage: 1 }),
      })
      w.apply({
        type: 'ItemEvent',
        action: 0x14,
        item: makeItemWithoutContainer({ id: 820, opcode: 0x9d, action: 0x14, ownerType: 0, ownerId: 1, location: 1, bodyLoc: 3 }),
      })
      expect(w.containers.equipmentBySlot.get(3)?.id).toBe(820)

      // 0x6FB35B5E / 0x6FB35B9B: 0x17 is strictly player-only (ownerType === 0) with ITEM_FLAG_EQUIPPED (0x01)
      w.apply({
        type: 'ItemEvent',
        action: 0x17,
        item: makeItemWithoutContainer({ id: 821, opcode: 0x9d, action: 0x17, ownerType: 1, ownerId: 50, location: 1, bodyLoc: 4, rawFlags: 0x11 }),
      })
      expect(w.containers.mercBySlot.get(4)).toBeUndefined()
      w.apply({
        type: 'ItemEvent',
        action: 0x17,
        item: makeItemWithoutContainer({ id: 821, opcode: 0x9d, action: 0x17, ownerType: 0, ownerId: 1, location: 1, bodyLoc: 4, rawFlags: 0x11 }),
      })
      expect(w.containers.equipmentBySlot.get(4)?.id).toBe(821)

      w.apply({
        type: 'ItemEvent',
        action: 0x13,
        item: makeItemWithoutContainer({ id: 822, opcode: 0x9d, action: 0x13, ownerType: 4, ownerId: 820, location: 6, inSocket: true }),
      })
      expect(w.containers.sockets.get(820)?.map((i) => i.id)).toEqual([822])
    })
  })

  describe('C1 carry-in: 0x0D zero-coord fallback resets moveMode to stop', () => {
    it('sets moveMode = "stop" when 0x0D locomotion cmd falls back to NU/TN on (0,0)', () => {
      const w = new ClientWorld()
      w.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 1 })
      assignPlayer(w, 1, { isSelf: true })
      assignPlayer(w, 2, { isSelf: false, x: 5020, y: 5020 })
      const p2 = w.getUnit('player', 2)!
      p2.moving = true
      p2.moveMode = 'run'
      w.apply({ type: 'UnitMode', source: 0x0d, unitType: 0, id: 2, mode: 3, rawCmd: 0x17, at: { x: 0, y: 0 } })
      expect(p2.moving).toBe(false)
      expect(p2.moveMode).toBe('stop')
      expect(p2.mode).toBe(5)
    })
  })
})
