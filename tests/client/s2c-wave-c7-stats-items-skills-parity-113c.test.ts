/**
 * Client Wave C7 — L2/L3 Player Stats, Items, Cursor, Skills & WeaponSwitch Parity (v1.13c).
 *
 * Covers all 10 P2-C opcodes (`#2138`):
 * `0x1D, 0x1E, 0x1F, 0x42, 0x47, 0x48, 0x7C, 0x7D, 0x93, 0x97`
 *
 * Ground truth: `D2Client.dll` (`0x6FB5EDF0`, `0x6FB5EB10`, `0x6FB56210`, `0x6FB5E3F0`,
 * `0x6FB5C970`, `0x6FB32FE0`, `0x6FB5DB70`, `0x6FB32F50`, `0x6FAC62D0`, `0x6FAF7AB0`,
 * `0x6FB5E2B0`, `0x6FB5E260`, `0x6FB5D2A0`, `0x6FB31AA0`, `0x6FB5E1F0`, `0x6FB34DF0`,
 * `0x6FB32610`, `0x6FB325B0`, `0x6FB5D3D0`, `0x6FB50C40`, `0x6FB5BF50`) and `D2Common.dll`
 * (`#10887`, `#10819`, `#10600`, `#10886`, `#10773`, `#10418`, `#10546`, `#10978`).
 */
import { describe, expect, it } from 'vitest'
import {
  decodeD2gsS2cPacket,
  type ItemData,
  type ServerEvent,
} from '../../src/netproto/index.ts'
import { ClientWorld } from '../../src/client/world/client-world.ts'
import { MutableSelfPlayerState } from '../../src/client/world/self.ts'
import {
  resolveEquipmentSlotsToAppearanceInput,
  type ResolvableEquippedItem,
} from '../../src/common/units/char-appearance.ts'
import {
  resolveCharacterStatTotal,
  resolveEquippedWeaponWsm,
} from '../../src/common/units/char-anim-speed.ts'
import { isFastPathMonsterEventImpl } from '../../src/client/ui-model/hud-world-sync.ts'
import { HudModel } from '../../src/client/ui-model/hud-model.ts'
import { HudManager } from '../../src/client/ui/hud-manager.ts'
import { activeCharms, activeEquipment, aggregateUnit } from '../../src/client/ui-model/stat-engine.ts'
import { computeEffectiveMercenaryStats } from '../../src/client/ui-model/derived-stats.ts'
import { preaggregateEquipmentSkillBonuses } from '../../src/client/ui-model/hud-skill-bonuses.ts'
import { computeFullSetBonusStats } from '../../src/client/ui-model/set-bonuses.ts'
import { transactionCostContextFromWorld } from '../../src/client/ui-model/transaction-cost-input.ts'
import { computeItemUiCacheKey } from '../../src/client/ui-model/hud-item-adapter.ts'

function itemCodeOf(v: ResolvableEquippedItem | string | null | undefined): string | undefined {
  return typeof v === 'string' ? v : (v?.code ?? undefined)
}

function writeU16LE(buf: Uint8Array, off: number, v: number): void {
  buf[off] = v & 0xff
  buf[off + 1] = (v >>> 8) & 0xff
}

function writeU32LE(buf: Uint8Array, off: number, v: number): void {
  buf[off] = v & 0xff
  buf[off + 1] = (v >>> 8) & 0xff
  buf[off + 2] = (v >>> 16) & 0xff
  buf[off + 3] = (v >>> 24) & 0xff
}

function pkt0x1D(stat: number, val: number): Uint8Array {
  return new Uint8Array([0x1d, stat & 0xff, val & 0xff])
}

function pkt0x1E(stat: number, val: number): Uint8Array {
  const b = new Uint8Array(4)
  b[0] = 0x1e
  b[1] = stat & 0xff
  writeU16LE(b, 2, val)
  return b
}

function pkt0x1F(stat: number, val: number): Uint8Array {
  const b = new Uint8Array(6)
  b[0] = 0x1f
  b[1] = stat & 0xff
  writeU32LE(b, 2, val >>> 0)
  return b
}

function pkt0x20(unitId: number, stat: number, val: number): Uint8Array {
  const b = new Uint8Array(10)
  b[0] = 0x20
  writeU32LE(b, 1, unitId)
  b[5] = stat & 0xff
  writeU32LE(b, 6, val >>> 0)
  return b
}

function pkt0x42(unitType: number, id: number): Uint8Array {
  const b = new Uint8Array(6)
  b[0] = 0x42
  b[1] = unitType & 0xff
  writeU32LE(b, 2, id)
  return b
}

function pkt0x47or48(op: 0x47 | 0x48, rawUnitType: number, subParam: number, unitId: number, value = 0): Uint8Array {
  const b = new Uint8Array(11)
  b[0] = op
  b[1] = rawUnitType & 0xff
  b[2] = subParam & 0xff
  writeU32LE(b, 3, unitId)
  writeU32LE(b, 7, value)
  return b
}

function pkt0x7C(unitType: number, id: number): Uint8Array {
  const b = new Uint8Array(6)
  b[0] = 0x7c
  b[1] = unitType & 0xff
  writeU32LE(b, 2, id)
  return b
}

function pkt0x7D(ownerType: number, ownerId: number, itemId: number, flag: number, enabled: number): Uint8Array {
  const b = new Uint8Array(18)
  b[0] = 0x7d
  b[1] = ownerType & 0xff
  writeU32LE(b, 2, ownerId)
  writeU32LE(b, 6, itemId)
  writeU32LE(b, 10, flag)
  writeU32LE(b, 14, enabled)
  return b
}

function pkt0x93(playerId: number, deltaByte: number, skillGroup: number, mode: number): Uint8Array {
  const b = new Uint8Array(8)
  b[0] = 0x93
  writeU32LE(b, 1, playerId)
  b[5] = deltaByte & 0xff
  b[6] = skillGroup & 0xff
  b[7] = mode & 0xff
  return b
}

function pkt0x40(itemId: number, flag: number, enabled: number): Uint8Array {
  const b = new Uint8Array(13)
  b[0] = 0x40
  writeU32LE(b, 1, itemId)
  writeU32LE(b, 5, flag)
  writeU32LE(b, 9, enabled)
  return b
}

function pkt0x92(unitType: number, unitId: number): Uint8Array {
  const b = new Uint8Array(6)
  b[0] = 0x92
  b[1] = unitType & 0xff
  writeU32LE(b, 2, unitId)
  return b
}

function pkt0x01(expansion: boolean): Uint8Array {
  return new Uint8Array([0x01, 0x00, 0x00, 0x00, 0x00, 0x00, expansion ? 1 : 0, 0x00])
}

function pkt0x23(playerId: number, hand: 0 | 1, skillId: number, itemId = 0xffffffff): Uint8Array {
  const b = new Uint8Array(13)
  b[0] = 0x23
  b[1] = 0 // player
  writeU32LE(b, 2, playerId)
  b[6] = hand // 0 = right, 1 = left
  writeU16LE(b, 7, skillId)
  writeU32LE(b, 9, itemId)
  return b
}

function assignPlayer(
  world: ClientWorld,
  id: number,
  opts: { isSelf?: boolean; classId?: number; mode?: number; x?: number; y?: number; flags?: number } = {},
): void {
  world.apply({
    type: 'UnitAssign',
    isSelf: opts.isSelf ?? false,
    unit: {
      unitType: 0,
      id,
      classId: opts.classId ?? 1, // Sorceress
      name: `Player${id}`,
      x: opts.x ?? 500,
      y: opts.y ?? 500,
      mode: opts.mode ?? 5,
      lifePct: opts.mode === 0 || opts.mode === 17 ? 0 : 128,
      ...(opts.flags !== undefined ? { flags: opts.flags } : {}),
    },
  })
}

function assignMonster(
  world: ClientWorld,
  id: number,
  opts: { classId?: number; mode?: number; flags?: number; isOwnMerc?: boolean; ownerId?: number } = {},
): void {
  world.apply({
    type: 'UnitAssign',
    unit: {
      unitType: 1,
      id,
      classId: opts.classId ?? 271, // Rogue Scout
      x: 510,
      y: 510,
      mode: opts.mode ?? 2, // walk
      lifePct: 128,
      ...(opts.flags !== undefined ? { flags: opts.flags } : {}),
    },
  })
  const mUnit = world.getUnit('monster', id)
  if (mUnit) mUnit.velocityPercent = 100
  if (opts.isOwnMerc) {
    const p81 = new Uint8Array(20)
    p81[0] = 0x81
    p81[1] = 7 // hireling
    writeU16LE(p81, 2, opts.classId ?? 271)
    writeU32LE(p81, 4, opts.ownerId ?? 1)
    writeU32LE(p81, 8, id)
    writeU32LE(p81, 12, 1)
    writeU32LE(p81, 16, 1)
    world.apply(decodeD2gsS2cPacket(p81))
  }
}

function makeItem(overrides: Partial<ItemData> & { id: number; code: string; reqLevel?: number }): ItemData {
  const { id, code, ...rest } = overrides
  return {
    id,
    itemId: id,
    opcode: 0x9d,
    action: 0x06,
    category: 0,
    flags: 0x10,
    rawFlags: 0x10, // identified
    version: 101,
    location: 1,
    container: 'equipment',
    bodyLoc: 3,
    equippedSlot: 3,
    ownerType: 0,
    ownerId: 1,
    gridX: 0,
    gridY: 0,
    storePage: 0,
    storagePage: 0,
    worldX: 0,
    worldY: 0,
    x: 0,
    y: 0,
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
    equipped: true,
    socketedChildCount: 0,
    usedSockets: 0,
    totalSockets: 0,
    quality: 2,
    invWidth: 2,
    invHeight: 2,
    defense: 20,
    curDurability: 20,
    maxDurability: 20,
    stats: [],
    setBonusStats: [],
    runewordStats: [],
    ...rest,
  } as unknown as ItemData
}

function applyWire(world: ClientWorld, wire: Uint8Array, nowMs?: number): void {
  world.apply(decodeD2gsS2cPacket(wire), nowMs)
}

describe('Wave C7 — S2C 0x1D / 0x1E / 0x1F (D2Client.dll 0x6FB5EDF0 -> 0x6FB5EB10 / 0x6FB5C970 / 0x6FB32FE0)', () => {
  it('stat 6 revives strictly from mode 17 (PLRMODE_DEAD) -> unconditional mode 5 on value !== 0 (incl. 0x1F negative, never mode 0 or value 0)', () => {
    for (const [label, revivePkt] of [
      ['0x1D value=1', pkt0x1D(6, 1)],
      ['0x1E value=50<<8', pkt0x1E(6, 50 << 8)],
      ['0x1F value=300<<8', pkt0x1F(6, 300 << 8)],
      ['0x1F value=-1 (test eax,eax != 0)', pkt0x1F(6, -1)],
      ['0x1F value=-256 (negative non-zero)', pkt0x1F(6, -256)],
    ] as const) {
      const world = new ClientWorld()
      // Non-town area (Blood Moor = 2): 1.13c STILL forces mode=5 (TOWN_NEUTRAL), never mode=1.
      world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 2 })
      assignPlayer(world, 1, { isSelf: true, mode: 0, flags: 0x10000 })
      const p1 = world.getUnit('player', 1)!
      p1.flags = 0x10000
      world.self.isDead = true
      world.self.mode = 0

      // Mode 0 (PLRMODE_DEATH): must NOT revive or clear isDead / 0x10000
      applyWire(world, revivePkt)
      expect(p1.mode, `${label} mode 0`).toBe(0)
      expect(world.isSelfDead, `${label} mode 0 dead`).toBe(true)
      expect(p1.flags & 0x10000, `${label} mode 0 flag`).toBe(0x10000)

      // Arbitrary non-17 mode (e.g. mode=1) with isDead=true: must NOT clear isDead either
      p1.mode = 1
      world.self.mode = 1
      world.self.isDead = true
      applyWire(world, revivePkt)
      expect(p1.mode, `${label} mode 1`).toBe(1)
      expect(world.self.isDead, `${label} mode 1 preserves isDead`).toBe(true)

      // Mode 17 (PLRMODE_DEAD) with value === 0: must stay DEAD
      p1.mode = 17
      world.self.mode = 17
      world.self.isDead = true
      applyWire(world, pkt0x1F(6, 0))
      expect(p1.mode, `${label} val 0`).toBe(17)
      expect(world.isSelfDead, `${label} val 0 dead`).toBe(true)
      expect(p1.flags & 0x10000, `${label} val 0 flag`).toBe(0x10000)

      // Mode 17 with non-zero value -> unconditional mode 5 + 0x6FB56210 (~0x10000 | 0x04)
      applyWire(world, revivePkt)
      expect(p1.mode, `${label} revive mode`).toBe(5)
      expect(world.self.mode, `${label} self mode`).toBe(5)
      expect(world.isSelfDead, `${label} revive alive`).toBe(false)
      expect(p1.flags & 0x10000, `${label} dead flag cleared`).toBe(0)
      expect(p1.flags & 0x04, `${label} attackable flag set`).toBe(0x04)
    }

    // Sibling: MutableSelfPlayerState.applyStat directly & S2C 0x20 share the exact rule
    const self = new MutableSelfPlayerState()
    self.isDead = true
    self.mode = 0
    self.applyStat(6, 256)
    expect(self.isDead).toBe(true)
    self.mode = 1
    self.applyStat(6, 256)
    expect(self.isDead).toBe(true)
    self.mode = 17
    self.applyStat(6, 0)
    expect(self.isDead).toBe(true)
    self.applyStat(6, -1)
    expect(self.isDead).toBe(false)

    // Sibling S2C 0x20 preserves isDead on non-17 mode and revives on mode 17 negative value
    const w20 = new ClientWorld()
    w20.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 2 })
    assignPlayer(w20, 1, { isSelf: true, mode: 1, flags: 0x10000 })
    w20.self.isDead = true
    applyWire(w20, pkt0x20(1, 6, 512))
    expect(w20.self.isDead).toBe(true)
    w20.getUnit('player', 1)!.mode = 17
    applyWire(w20, pkt0x20(1, 6, -1))
    expect(w20.getUnit('player', 1)!.mode).toBe(5)
    expect(w20.isSelfDead).toBe(false)
  })

  it('stat 0/2 trigger 0x6FB32FE0 with IFLAG_NOEQUIP (0x4000) fixed-point recalc; stat 1/3/7 do NOT recalc', () => {
    const world = new ClientWorld()
    assignPlayer(world, 1, { isSelf: true, classId: 1 })
    const p1 = world.getUnit('player', 1)!
    // Plate Mail (plt): reqStr 65; Plate Boots (hbt): reqStr 50; Ring granting +20 STR
    const armor = makeItem({ id: 101, code: 'plt', bodyLoc: 3, equippedSlot: 3 })
    const ring = makeItem({
      id: 102,
      code: 'rin',
      bodyLoc: 6,
      equippedSlot: 6,
      stats: [{ statId: 0, param: 0, value: 20 }],
    })
    world.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: armor })
    world.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: ring })

    const seq0 = world.equipmentRecalcSeq
    const p1Seq0 = p1.equipmentRecalcSeq
    // Stats 1 (ene), 3 (vit), 7 (maxhp) map to jump-table slot 3 (return) -> zero recalc
    applyWire(world, pkt0x1D(1, 40))
    applyWire(world, pkt0x1E(3, 300))
    applyWire(world, pkt0x1F(7, 500 << 8))
    expect(world.equipmentRecalcSeq).toBe(seq0)

    // Base STR = 30 + ring(+20) = 50 < 65 (plt reqStr) -> sets IFLAG_NOEQUIP (0x4000)
    applyWire(world, pkt0x1D(0, 30))
    expect(world.equipmentRecalcSeq).toBe(seq0 + 1)
    expect(p1.equipmentRecalcSeq).toBe(p1Seq0 + 1)
    expect((world.containers.equipment.get(101)!.rawFlags ?? 0) & 0x4000).toBe(0x4000)
    // Unwearable armor is omitted from paperdoll appearance
    expect(resolveEquipmentSlotsToAppearanceInput(world.containers.equipmentBySlot, 0).armor).toBeUndefined()

    // Base STR = 45 + ring(+20) = 65 >= 65 -> clears IFLAG_NOEQUIP (0x4000) and restores appearance
    applyWire(world, pkt0x1E(0, 45))
    expect(world.equipmentRecalcSeq).toBe(seq0 + 2)
    expect((world.containers.equipment.get(101)!.rawFlags ?? 0) & 0x4000).toBe(0)
    expect(itemCodeOf(resolveEquipmentSlotsToAppearanceInput(world.containers.equipmentBySlot, 0).armor)).toBe('plt')

    // Stat 2 (dex) also triggers recalc; verify item without reqStr (stat 92) is preserved
    applyWire(world, pkt0x1F(2, 100))
    expect(world.equipmentRecalcSeq).toBe(seq0 + 3)

    // Stat 13 (experience) via 0x1F preserves unsigned 32-bit
    applyWire(world, pkt0x1F(13, 0x90000001))
    expect(world.self.experience).toBe(0x90000001)
    expect(p1.stats.get(13)).toBe(0x90000001)
  })

  it('stat 12 fallback without selfUnit still runs 0x6FB5C970 L/R native skill re-selection; stat 6 fallback revives only from mode 17', () => {
    const world = new ClientWorld()
    world.self.mode = 0
    world.self.isDead = true
    applyWire(world, pkt0x1D(6, 10))
    expect(world.self.isDead).toBe(true)
    expect(world.self.mode).toBe(0)
    world.self.mode = 17
    applyWire(world, pkt0x1F(6, -1))
    expect(world.self.isDead).toBe(false)
    expect(world.self.mode).toBe(5)

    // Seed native skill 47 with item owner on self (no unit assigned yet)
    world.apply({ type: 'SkillList', unitId: 0, skills: [{ skillId: 47, level: 3, baseLevel: 3, bonus: 0 }] })
    world.self.leftSkill = 47
    world.self.leftSkillItemId = 0x1234
    const lvl0 = world.levelItemSkillRefreshSeq
    applyWire(world, pkt0x1D(12, 15))
    expect(world.levelItemSkillRefreshSeq).toBe(lvl0 + 1)
    expect(world.self.leftSkill).toBe(47)
    expect(world.self.leftSkillItemId).toBeUndefined()
  })

  it('stat 12 (level-up) on 0x1D/0x1E/0x1F runs 0x6FB5E3F0 + 0x6FB5C970 + 0x6FB32FE0, re-selects native L/R skills with owner -1, and refreshes charm/equip 0x4000', () => {
    const world = new ClientWorld()
    assignPlayer(world, 1, { isSelf: true, classId: 1 })
    const p1 = world.getUnit('player', 1)!
    // Native skill 47 (Fire Ball) assigned with an item owner; non-native skill 54 (Teleport) assigned from staff
    world.apply({ type: 'SkillList', unitId: 1, skills: [{ skillId: 47, level: 5, baseLevel: 5, bonus: 0 }] })
    applyWire(world, pkt0x23(1, 1, 47, 0x0000beef)) // left hand
    applyWire(world, pkt0x23(1, 0, 54, 0x0000cafe)) // right hand (not natively owned)
    expect(world.self.leftSkillItemId).toBe(0xbeef)
    expect(world.self.rightSkillItemId).toBe(0xcafe)

    // Small charm with reqLevel=20 +20 STR (initially detached) in inventory & helm with reqLevel=20 equipped;
    // plus an unidentified charm with 0x4000 that must NOT have 0x4000 cleared (#11057).
    const charm = makeItem({
      id: 201,
      code: 'cm1',
      action: 0x04,
      location: 0,
      container: 'inventory',
      bodyLoc: 0,
      equippedSlot: 0,
      equipped: false,
      reqLevel: 20,
      stats: [
        { statId: 92, param: 0, value: 20 },
        { statId: 0, param: 0, value: 20 },
      ],
    })
    const unidCharm = makeItem({
      id: 203,
      code: 'cm1',
      action: 0x04,
      location: 0,
      container: 'inventory',
      bodyLoc: 0,
      equippedSlot: 0,
      equipped: false,
      identified: false,
      rawFlags: 0x4000,
      stats: [],
    })
    const helm = makeItem({
      id: 202,
      code: 'cap',
      bodyLoc: 1,
      equippedSlot: 1,
      reqLevel: 20,
      stats: [{ statId: 92, param: 0, value: 20 }],
    })
    world.apply({ type: 'ItemEvent', action: 0x04, container: 'inventory', item: charm })
    world.apply({ type: 'ItemEvent', action: 0x04, container: 'inventory', item: unidCharm })
    world.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: helm })
    p1.deactivatedItemIds.add(201)

    const lvlSeq0 = world.levelItemSkillRefreshSeq
    const eqSeq0 = world.equipmentRecalcSeq
    const p1EqSeq0 = p1.equipmentRecalcSeq
    const rev0 = world.containers.revision ?? 0

    // Level 10 via 0x1D -> 0x6FB5C970 re-selects native skill 47 with owner -1, keeps non-native 54's itemId;
    // helm gets IFLAG_NOEQUIP (0x4000); under-level charm does NOT have 0x4000 spuriously set and stays detached;
    // unid charm keeps its 0x4000 (#11057); equipmentRecalcSeq +2 (0x6FB5E3F0 + 0x6FB32FE0).
    applyWire(world, pkt0x1D(12, 10))
    expect(world.levelItemSkillRefreshSeq).toBe(lvlSeq0 + 1)
    expect(world.equipmentRecalcSeq).toBe(eqSeq0 + 2)
    expect(p1.equipmentRecalcSeq).toBe(p1EqSeq0 + 2)
    expect(world.containers.revision).toBeGreaterThan(rev0)
    expect(world.self.leftSkill).toBe(47)
    expect(world.self.leftSkillItemId).toBeUndefined()
    expect(p1.leftSkillItemId).toBeUndefined()
    expect(world.self.rightSkill).toBe(54)
    expect(world.self.rightSkillItemId).toBe(0xcafe)
    expect((world.containers.inventory.get(201)!.rawFlags ?? 0) & 0x4000).toBe(0)
    expect(p1.deactivatedItemIds.has(201)).toBe(true)
    expect((world.containers.inventory.get(203)!.rawFlags ?? 0) & 0x4000).toBe(0x4000)
    expect((world.containers.equipment.get(202)!.rawFlags ?? 0) & 0x4000).toBe(0x4000)

    // Level 20 via 0x1E -> clears IFLAG_NOEQUIP (0x4000) on helm & re-attaches valid charm 201 (unid charm stays 0x4000)
    applyWire(world, pkt0x1E(12, 20))
    expect(world.levelItemSkillRefreshSeq).toBe(lvlSeq0 + 2)
    expect(p1.deactivatedItemIds.has(201)).toBe(false)
    expect((world.containers.inventory.get(203)!.rawFlags ?? 0) & 0x4000).toBe(0x4000)
    expect((world.containers.equipment.get(202)!.rawFlags ?? 0) & 0x4000).toBe(0)

    // Level 25 via 0x1F -> runs 0x6FB5C970 again
    applyWire(world, pkt0x1F(12, 25))
    expect(world.levelItemSkillRefreshSeq).toBe(lvlSeq0 + 3)
    expect(world.self.level).toBe(25)
  })
})

describe('Wave C7 — S2C 0x42 ClearCursor (D2Client.dll 0x6FB5DB70 -> 0x6FB32F50 -> 0x6FAC62D0 / 0x6FAF7AB0)', () => {
  function putCursorItem(world: ClientWorld, itemId: number): void {
    const item = makeItem({
      id: itemId,
      code: 'rin',
      action: 0x05,
      ownerType: undefined,
      ownerId: undefined,
      location: 4,
      container: 'cursor',
      bodyLoc: 0,
      equippedSlot: 0,
      equipped: false,
    })
    world.apply({
      type: 'ItemEvent',
      action: 0x04,
      container: 'inventory',
      item: { ...item, action: 0x04, container: 'inventory', location: 0, storePage: 1 },
    })
    world.apply({ type: 'ItemEvent', action: 0x05, container: 'cursor', item })
    world.apply({ type: 'UnitAssign', unit: { unitType: 4, id: itemId, classId: 522, x: 0, y: 0, mode: 4 } })
  }

  it('rejects selfId===0, missing local player unit, remote player, and monster sharing selfId (0x6FB32F6F)', () => {
    const world = new ClientWorld()
    putCursorItem(world, 500)

    // selfId === 0 must NOT bypass g_pPlayerUnit check
    applyWire(world, pkt0x42(0, 0))
    applyWire(world, pkt0x42(0, 1))
    expect(world.containers.cursor?.id).toBe(500)

    // selfId === 1 without player unit allocated in table -> must NOT clear
    world.selfId = 1
    applyWire(world, pkt0x42(0, 1))
    expect(world.containers.cursor?.id).toBe(500)

    // Assign self (1), remote player (2), and monster sharing selfId (1)
    assignPlayer(world, 1, { isSelf: true })
    assignPlayer(world, 2, { isSelf: false })
    assignMonster(world, 1)
    applyWire(world, pkt0x42(0, 2))
    applyWire(world, pkt0x42(1, 1))
    applyWire(world, pkt0x42(6, 1))
    expect(world.containers.cursor?.id).toBe(500)
    expect(world.getUnit('item', 500)).toBeDefined()

    // Exact match -> clears cursor, frees item unit, resets cursorTargetState (0x6FAC62D0)
    world.apply({ type: 'CursorItemAssign', icon: 2, itemId: 500, skillId: 0xffff })
    expect(world.cursorTargetState.mode).toBe(6)
    applyWire(world, pkt0x42(0, 1))
    expect(world.containers.cursor).toBeNull()
    expect(world.getUnit('item', 500)).toBeUndefined()
    expect(world.cursorTargetState).toEqual({ itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 })
  })

  it('triggers 0x6FAF7AB0 NPC shop cooldown: normal fast-RTT sells yield now+100ms; only abort/desync paths trigger penalty', () => {
    const world = new ClientWorld()
    assignPlayer(world, 1, { isSelf: true })
    putCursorItem(world, 700)

    // 1. Non-sell 0x2A (result=0 buy) does NOT arm sell refresh
    world.apply({ type: 'NpcTransaction', result: 0, flag: 0, itemId: 700, gold: 100 }, 200)
    expect(world.npcShopPendingTx.awaitingRemoval).toBe(false)

    // 2. Normal fast-RTT sell (item present, early synthetic clock <= 1000ms, RTT=50ms <= 1000ms):
    //    D2Client.dll 0x6faf7039 writes [0x6fbd2309] ONLY — NOT abort globals [0x6fbd2301/05] -> cooldown = now + 100ms!
    world.noteOutgoingCommand({ type: 'NpcSell', npcId: 10, itemId: 700 }, 400)
    expect(world.npcShopLastSendMs).toBe(400)
    expect(world.npcShopAbortCount).toBe(0)
    world.apply({ type: 'NpcTransaction', result: 1, flag: 0, itemId: 700, gold: 250 }, 430)
    expect(world.containers.cursor?.id).toBe(700)
    expect(world.npcShopPendingTx).toEqual({ awaitingRemoval: true, result: 1, itemId: 700 })

    applyWire(world, pkt0x42(0, 1), 450)
    expect(world.containers.cursor).toBeNull()
    expect(world.npcShopPendingTx.awaitingRemoval).toBe(false)
    expect(world.npcShopRefreshSeq).toBe(1)
    expect(world.npcShopCooldownUntilMs).toBe(550) // normal +100ms, NOT 15.5s penalty!

    // 3. Second normal fast-RTT sell (RTT=200ms) still yields now + 100ms and abortCount stays 0
    putCursorItem(world, 701)
    world.noteOutgoingCommand({ type: 'NpcSell', npcId: 10, itemId: 701 }, 4000)
    expect(world.npcShopLastSendMs).toBe(4000)
    expect(world.npcShopAbortCount).toBe(0)
    world.apply({ type: 'NpcTransaction', result: 1, flag: 0, itemId: 701, gold: 300 }, 4100)
    applyWire(world, pkt0x42(0, 1), 4200)
    expect(world.npcShopRefreshSeq).toBe(2)
    expect(world.npcShopCooldownUntilMs).toBe(4300)

    // 4. Aborted sell (0x6faf6fd5 -> 0x6faf71b6: missing item 9999) stamps [0x6fbd2301] & inc [0x6fbd2305] = 1
    //    Next completion within 1000ms receives penalty: now + (1 + 30) * 500 = now + 15500
    putCursorItem(world, 705)
    world.noteOutgoingCommand({ type: 'NpcSell', npcId: 10, itemId: 9999 }, 5000)
    expect(world.npcShopAbortCount).toBe(1)
    world.apply({ type: 'NpcTransaction', result: 1, flag: 0, itemId: 705, gold: 320 }, 5100)
    applyWire(world, pkt0x42(0, 1), 5400)
    expect(world.npcShopRefreshSeq).toBe(3)
    expect(world.npcShopCooldownUntilMs).toBe(5400 + 31 * 500)

    // 5. Unexpected cursor desync (0x6faf8542 via noteNpcShopTxAbort) increments abortCount = 2 -> +16000ms
    putCursorItem(world, 706)
    world.noteNpcShopTxAbort(7000)
    expect(world.npcShopAbortCount).toBe(2)
    world.apply({ type: 'NpcTransaction', result: 1, flag: 0, itemId: 706, gold: 330 }, 7200)
    applyWire(world, pkt0x42(0, 1), 8000) // elapsed === 1000 (jbe -> penalty)
    expect(world.npcShopRefreshSeq).toBe(4)
    expect(world.npcShopCooldownUntilMs).toBe(8000 + 32 * 500)

    // 6. Abort count clamps at 10 -> (10 + 30) * 500 = 20000ms
    for (let i = 0; i < 12; i++) {
      world.noteOutgoingCommand({ type: 'NpcSell', npcId: 10, itemId: 800 + i }, 10000)
    }
    expect(world.npcShopAbortCount).toBe(14)
    putCursorItem(world, 702)
    world.apply({ type: 'NpcTransaction', result: 1, flag: 0, itemId: 702, gold: 400 }, 10100)
    applyWire(world, pkt0x42(0, 1), 10500)
    expect(world.npcShopRefreshSeq).toBe(5)
    expect(world.npcShopCooldownUntilMs).toBe(10500 + 40 * 500)

    // 7. Mismatched cursor item id does NOT fire 0x6FAF7AB0; full-bitstream ev.item remove (0x05, M3) completes it
    //    and elapsed > 1000ms since last abort (13600 - 10000 = 3600) restores normal now + 100ms cooldown
    putCursorItem(world, 703)
    const invItem = makeItem({
      id: 704,
      code: 'rin',
      action: 0x04,
      location: 0,
      container: 'inventory',
      bodyLoc: 0,
      equippedSlot: 0,
      equipped: false,
    })
    world.apply({ type: 'ItemEvent', action: 0x04, container: 'inventory', item: invItem })
    world.apply({ type: 'NpcTransaction', result: 1, flag: 0, itemId: 704, gold: 500 }, 12000)
    applyWire(world, pkt0x42(0, 1), 13500)
    expect(world.npcShopRefreshSeq).toBe(5)
    expect(world.npcShopPendingTx).toEqual({ awaitingRemoval: true, result: 1, itemId: 704 })

    world.apply(
      {
        type: 'ItemEvent',
        action: 0x05,
        container: 'inventory',
        item: { ...invItem, action: 0x05, rawFlags: (invItem.rawFlags ?? 0x10) | 0x20 },
      },
      13600,
    )
    expect(world.containers.allById.has(704)).toBe(false)
    expect(world.npcShopRefreshSeq).toBe(6)
    expect(world.npcShopPendingTx.awaitingRemoval).toBe(false)
    expect(world.npcShopCooldownUntilMs).toBe(13700)
  })
})

describe('Wave C7 — S2C 0x47 RefreshUnitItems1 & 0x48 RefreshUnitItems2 (D2Client.dll 0x6FB5E2B0/0x6FB5E260 -> 0x6FB32FE0)', () => {
  it('recalculates local player, remote player, and hireling (ignoring @2), while skipping non-hireling/item/invalid types', () => {
    const world = new ClientWorld()
    assignPlayer(world, 1, { isSelf: true, classId: 1 })
    assignPlayer(world, 2, { isSelf: false, classId: 4 })
    assignMonster(world, 30, { isOwnMerc: true, ownerId: 1 }) // flags |= 0x200
    assignMonster(world, 31, { classId: 1, flags: 0 }) // plain monster (no 0x200)
    world.apply({ type: 'UnitAssign', unit: { unitType: 2, id: 40, classId: 1, x: 500, y: 500, mode: 0 } })
    world.apply({ type: 'UnitAssign', unit: { unitType: 4, id: 50, classId: 1, x: 500, y: 500, mode: 3 } })

    const p1 = world.getUnit('player', 1)!
    const p2 = world.getUnit('player', 2)!
    const merc = world.getUnit('monster', 30)!
    const mob = world.getUnit('monster', 31)!
    const obj = world.getUnit('object', 40)!
    const itm = world.getUnit('item', 50)!

    // Equip Greaves / Plate Boots (hbt, reqStr 70) on local player with base STR=20 -> 0x47 sets 0x4000
    const boots = makeItem({ id: 301, code: 'hbt', bodyLoc: 9, equippedSlot: 9 })
    world.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: boots })
    world.self.stats.set(0, 20)
    p1.stats.set(0, 20)
    // Also equip Plate Mail (plt, reqStr 65) on remote player 2 with STR=20
    const remoteArmor = makeItem({ id: 302, code: 'plt', bodyLoc: 3, equippedSlot: 3, ownerId: 2 })
    world.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: remoteArmor, ownerId: 2 })
    p2.stats.set(0, 20)

    const selfSeq0 = world.equipmentRecalcSeq
    const remSeq0 = world.remoteEquipmentRecalcSeq
    const p1Seq0 = p1.equipmentRecalcSeq
    const p2Seq0 = p2.equipmentRecalcSeq
    const mercSeq0 = merc.equipmentRecalcSeq

    // 0x47 targeting local player (u8@1=0, non-zero u8@2=0xEE must NOT corrupt unitType!)
    applyWire(world, pkt0x47or48(0x47, 0, 0xee, 1, 0x12345678))
    expect(world.equipmentRecalcSeq).toBe(selfSeq0 + 1)
    expect(p1.equipmentRecalcSeq).toBe(p1Seq0 + 1)
    expect((world.containers.equipment.get(301)!.rawFlags ?? 0) & 0x4000).toBe(0x4000)

    // Raise STR to 75 (>= 70) and send 0x48 -> clears 0x4000
    world.self.stats.set(0, 75)
    p1.stats.set(0, 75)
    applyWire(world, pkt0x47or48(0x48, 0, 0x77, 1, 0))
    expect(world.equipmentRecalcSeq).toBe(selfSeq0 + 2)
    expect(p1.equipmentRecalcSeq).toBe(p1Seq0 + 2)
    expect((world.containers.equipment.get(301)!.rawFlags ?? 0) & 0x4000).toBe(0)

    // 0x48 targeting remote player 2 -> increments remote only and marks remoteArmor 0x4000
    applyWire(world, pkt0x47or48(0x48, 0, 0x01, 2, 0))
    expect(world.equipmentRecalcSeq).toBe(selfSeq0 + 2)
    expect(world.remoteEquipmentRecalcSeq).toBe(remSeq0 + 1)
    expect(p2.equipmentRecalcSeq).toBe(p2Seq0 + 1)
    expect((world.containers.remoteEquipmentByPlayerId.get(2)!.get(3)!.rawFlags ?? 0) & 0x4000).toBe(0x4000)

    // 0x47 targeting hireling (unitType=1, flags & 0x200) -> recalcs hireling
    applyWire(world, pkt0x47or48(0x47, 1, 0, 30, 0))
    expect(merc.equipmentRecalcSeq).toBe(mercSeq0 + 1)
    expect(world.remoteEquipmentRecalcSeq).toBe(remSeq0 + 2)

    // Non-hireling monster, object, item, missing unit, and rawUnitType=6 -> strict no-op
    applyWire(world, pkt0x47or48(0x47, 1, 0, 31, 0))
    applyWire(world, pkt0x48(2, 40))
    applyWire(world, pkt0x48(4, 50))
    applyWire(world, pkt0x47or48(0x47, 0, 0, 999, 0))
    applyWire(world, pkt0x47or48(0x48, 6, 0, 1, 0))
    expect(mob.equipmentRecalcSeq).toBe(0)
    expect(obj.equipmentRecalcSeq).toBe(0)
    expect(itm.equipmentRecalcSeq).toBe(0)
    expect(world.equipmentRecalcSeq).toBe(selfSeq0 + 2)
    expect(world.remoteEquipmentRecalcSeq).toBe(remSeq0 + 2)
  })
})

function pkt0x48(rawType: number, id: number): Uint8Array {
  return pkt0x47or48(0x48, rawType, 0, id, 0)
}

describe('Wave C7 — S2C 0x7C UseSpecialItem (D2Client.dll 0x6FB5D2A0 -> 0x6FB31AA0 -> D2Common.#10819)', () => {
  it('clears state 0x36 from both unit and _self for local player, refreshes anim speed, and skips #10819 for items/tiles', () => {
    const world = new ClientWorld()
    assignPlayer(world, 1, { isSelf: true, classId: 1, mode: 3 }) // run
    assignPlayer(world, 2, { isSelf: false, classId: 1, mode: 3 })
    assignMonster(world, 10, { classId: 1, mode: 2 })
    world.apply({ type: 'UnitAssign', unit: { unitType: 2, id: 20, classId: 1, x: 500, y: 500, mode: 0 } })
    world.apply({ type: 'UnitAssign', unit: { unitType: 4, id: 30, classId: 518, x: 500, y: 500, mode: 0 } })
    world.apply({ type: 'UnitAssign', unit: { unitType: 5, id: 40, classId: 0, x: 500, y: 500, mode: 0 } })

    const p1 = world.getUnit('player', 1)!
    const p2 = world.getUnit('player', 2)!
    const mon = world.getUnit('monster', 10)!
    const obj = world.getUnit('object', 20)!
    const itm = world.getUnit('item', 30)!
    const tile = world.getUnit('tile', 40)!

    // Without state 0x36 present -> D2Common.#10871 returns NULL, no #10819 refresh
    applyWire(world, pkt0x7C(0, 1))
    expect(p1.animRefreshSeq).toBe(0)

    // Apply state 0x36 with velocity slow (stat 67 = -50) to local player & remote player
    world.apply({
      type: 'StateSet',
      unit: { unitType: 0, id: 1 },
      state: 0x36,
      stats: [{ statId: 67, param: 0, value: -50 }],
    })
    world.apply({
      type: 'StateSet',
      unit: { unitType: 0, id: 2 },
      state: 0x36,
      stats: [{ statId: 67, param: 0, value: -50 }],
    })
    const p1SlowSpeed = p1.animStepSpeed256 ?? 0
    expect(p1.states.has(0x36)).toBe(true)
    expect(world.self.states.has(0x36)).toBe(true)
    expect(world.self.stats.getStateStats(0x36)).toBeDefined()

    // Clearing remote player 2 MUST NOT touch local _self.states
    applyWire(world, pkt0x7C(0, 2))
    expect(p2.states.has(0x36)).toBe(false)
    expect(p2.animRefreshSeq).toBe(1)
    expect(world.self.states.has(0x36)).toBe(true)
    expect(p1.animRefreshSeq).toBe(0)

    // Clearing local player 1 dual-clears both unit & _self states/stats and runs #10819 anim refresh
    applyWire(world, pkt0x7C(0, 1))
    expect(p1.states.has(0x36)).toBe(false)
    expect(p1.stats.getStateStats(0x36)).toBeUndefined()
    expect(world.self.states.has(0x36)).toBe(false)
    expect(world.self.stats.getStateStats(0x36)).toBeUndefined()
    expect(p1.animRefreshSeq).toBe(1)
    expect(p1.animStepSpeed256 ?? 0).toBeGreaterThan(p1SlowSpeed)

    // Monster (type 1): clears state 0x36 and calls syncMonsterNpcMotionState113c (#10819)
    world.apply({
      type: 'StateSet',
      unit: { unitType: 1, id: 10 },
      state: 0x36,
      stats: [{ statId: 67, param: 0, value: -50 }],
    })
    const monSlowSpeed = world.npcMotion.getUnit(10)?.wAnimSpeed ?? mon.animStepSpeed256 ?? 0
    applyWire(world, pkt0x7C(1, 10))
    expect(mon.states.has(0x36)).toBe(false)
    expect(mon.stats.getStateStats(0x36)).toBeUndefined()
    expect(mon.animRefreshSeq).toBe(1)
    const monRecoveredSpeed = world.npcMotion.getUnit(10)?.wAnimSpeed ?? mon.animStepSpeed256 ?? 0
    if (monSlowSpeed > 0) {
      expect(monRecoveredSpeed).toBeGreaterThan(monSlowSpeed)
    }

    // Object (type 2) & Missile (type 3): clear state 0x36 and run #10819 (type < 4)
    world.apply({ type: 'UnitAssign', unit: { unitType: 3, id: 25, classId: 1, x: 500, y: 500, mode: 0 } })
    const mis = world.getUnit('missile', 25)!
    obj.states.add(0x36)
    mis.states.add(0x36)
    applyWire(world, pkt0x7C(2, 20))
    applyWire(world, pkt0x7C(3, 25))
    expect(obj.states.has(0x36)).toBe(false)
    expect(obj.animRefreshSeq).toBe(1)
    expect(mis.states.has(0x36)).toBe(false)
    expect(mis.animRefreshSeq).toBe(1)

    // Item (type 4) & Tile (type 5): clear state 0x36 but SKIP #10819 (0x6fd83122..0x6fd83132)
    itm.states.add(0x36)
    itm.stats.setStateStats(0x36, [{ statId: 67, param: 0, value: -10 }])
    tile.states.add(0x36)
    applyWire(world, pkt0x7C(4, 30))
    applyWire(world, pkt0x7C(5, 40))
    expect(itm.states.has(0x36)).toBe(false)
    expect(itm.stats.getStateStats(0x36)).toBeUndefined()
    expect(itm.animRefreshSeq).toBe(0)
    expect(tile.states.has(0x36)).toBe(false)
    expect(tile.animRefreshSeq).toBe(0)

    // Missing unit: no phantom unit created
    applyWire(world, pkt0x7C(0, 999))
    expect(world.getUnit('player', 999)).toBeUndefined()

    // HUD dirty gate: local-player 0x7C is NOT skipped; item/remote 0x7C can skip
    const stubModel = { world } as unknown as Parameters<typeof isFastPathMonsterEventImpl>[0]
    expect(isFastPathMonsterEventImpl(stubModel, { type: 'UseSpecialItem', unitType: 0, id: 1 })).toBe(false)
    expect(isFastPathMonsterEventImpl(stubModel, { type: 'UseSpecialItem', unitType: 0, id: 2 })).toBe(true)
    expect(isFastPathMonsterEventImpl(stubModel, { type: 'UseSpecialItem', unitType: 4, id: 30 })).toBe(true)
  })
})

describe('Wave C7 — S2C 0x7D SetItemState (D2Client.dll 0x6FB5E1F0 -> 0x6FB34DF0)', () => {
  it('enforces owner unit lookup guard (missing owner or ownerType > 5 rejects BEFORE mutating item flags)', () => {
    const world = new ClientWorld()
    assignPlayer(world, 1, { isSelf: true })
    const armor = makeItem({ id: 401, code: 'plt', bodyLoc: 3, equippedSlot: 3 })
    world.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: armor })

    const seq0 = world.equipmentRecalcSeq
    const rev0 = world.containers.revision ?? 0

    // Missing player owner id=999
    applyWire(world, pkt0x7D(0, 999, 401, 0x100, 1))
    // Missing monster owner id=1 (different unit table from player id=1!)
    applyWire(world, pkt0x7D(1, 1, 401, 0x100, 1))
    // Out-of-range ownerType=6 and 0xFF
    applyWire(world, pkt0x7D(6, 1, 401, 0x100, 1))
    applyWire(world, pkt0x7D(0xff, 1, 401, 0x100, 1))
    // Missing item id=9999 with valid owner
    applyWire(world, pkt0x7D(0, 1, 9999, 0x100, 1))

    expect(world.containers.equipment.get(401)!.broken).toBe(false)
    expect((world.containers.equipment.get(401)!.rawFlags ?? 0) & 0x100).toBe(0)
    expect(world.equipmentRecalcSeq).toBe(seq0)
    expect(world.containers.revision).toBe(rev0)
    expect(world.getUnit('player', 1)!.componentRefreshSeq).toBe(0)
    expect(world.getUnit('player', 1)!.itemStatSyncSeq).toBe(0)
  })

  it('breaks & repairs local/remote/merc items with visual component refresh, #10600 deactivation, swap-slot skip, and 0x6FB32FE0 cascade', () => {
    const world = new ClientWorld()
    assignPlayer(world, 1, { isSelf: true, classId: 1 })
    assignPlayer(world, 2, { isSelf: false, classId: 4 })
    assignMonster(world, 30, { isOwnMerc: true, ownerId: 1 })
    assignMonster(world, 31, { classId: 1, flags: 0 }) // non-hireling monster

    const p1 = world.getUnit('player', 1)!
    const p2 = world.getUnit('player', 2)!
    const merc = world.getUnit('monster', 30)!
    const mob = world.getUnit('monster', 31)!

    // Local player: base STR=55; armor (qui, reqStr=12) grants +20 STR (total 75) enabling boots (hbt, reqStr=70)
    const qui = makeItem({
      id: 410,
      code: 'qui',
      bodyLoc: 3,
      equippedSlot: 3,
      stats: [{ statId: 0, param: 0, value: 20 }],
    })
    const boots = makeItem({ id: 411, code: 'hbt', bodyLoc: 9, equippedSlot: 9 })
    const swapWep = makeItem({ id: 412, code: 'ssd', bodyLoc: 11, equippedSlot: 11 })
    world.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: qui })
    world.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: boots })
    world.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: swapWep })
    applyWire(world, pkt0x1D(0, 55))
    expect((world.containers.equipment.get(411)!.rawFlags ?? 0) & 0x4000).toBe(0)

    // Break armor via 0x7D 0x100 -> detaches visual, marks deactivated, cascades 0x4000 to boots
    applyWire(world, pkt0x7D(0, 1, 410, 0x100, 1))
    expect(world.containers.equipment.get(410)!.broken).toBe(true)
    expect(p1.deactivatedItemIds.has(410)).toBe(true)
    expect(p1.itemStatSyncSeq).toBe(1)
    expect(p1.componentRefreshSeq).toBeGreaterThanOrEqual(1)
    expect(resolveEquipmentSlotsToAppearanceInput(world.containers.equipmentBySlot, 0).armor).toBeUndefined()
    expect((world.containers.equipment.get(411)!.rawFlags ?? 0) & 0x4000).toBe(0x4000)

    // Repair armor via 0x7D 0x200 with enabled=0 (hardcoded 0 clears broken!) -> restores visual & Phase 3 re-attaches boots (0x4000 cleared)
    applyWire(world, pkt0x7D(0, 1, 410, 0x200, 0))
    expect(world.containers.equipment.get(410)!.broken).toBe(false)
    expect(p1.deactivatedItemIds.has(410)).toBe(false)
    expect(p1.deactivatedItemIds.has(411)).toBe(false)
    // +1 for 0x7D #10600(0,0) on armor 410, +1 for 0x6FB32FE0 Phase 3 0x6FB31FF0 -> #10600(0,0) re-attaching boots 411
    expect(p1.itemStatSyncSeq).toBe(3)
    expect(itemCodeOf(resolveEquipmentSlotsToAppearanceInput(world.containers.equipmentBySlot, 0).armor)).toBe('qui')
    expect((world.containers.equipment.get(411)!.rawFlags ?? 0) & 0x4000).toBe(0)

    // Swap slot 11 repair (0x200) skips 0x6FB19A90 component reload (0x6FB325CC: cmp al, 0xb)
    applyWire(world, pkt0x7D(0, 1, 412, 0x100, 1))
    const compBeforeSwapRepair = p1.componentRefreshSeq
    applyWire(world, pkt0x7D(0, 1, 412, 0x200, 1))
    expect(world.containers.equipment.get(412)!.broken).toBe(false)
    expect(p1.componentRefreshSeq).toBe(compBeforeSwapRepair)

    // I1: 0x100 with enabled=0 on active eligible slot-3 armor (+20 STR) clears IFLAG_BROKEN, detaches 410
    //     (#11127 + #10600(1,1) => +1), Phase 2 detaches boots 411 (55 < 70), then Phase 3 (0x6FB331CD #11160==0)
    //     pass 1 re-attaches armor 410 (+1, STR back to 75) and pass 2 re-attaches boots 411 (+1) => statSync +3, comp +2!
    const compBefore100Zero = p1.componentRefreshSeq
    const syncBefore100Zero = p1.itemStatSyncSeq
    applyWire(world, pkt0x7D(0, 1, 410, 0x100, 0))
    expect(world.containers.equipment.get(410)!.broken).toBe(false)
    expect(p1.deactivatedItemIds.has(410)).toBe(false)
    expect(p1.deactivatedItemIds.has(411)).toBe(false)
    expect(p1.componentRefreshSeq).toBe(compBefore100Zero + 2)
    expect(p1.itemStatSyncSeq).toBe(syncBefore100Zero + 3)

    // Swap slot 11 on 0x7D(0x100, 0) stays in deactivatedItemIds (Phase 3 only walks slots 0..10)
    applyWire(world, pkt0x7D(0, 1, 412, 0x100, 0))
    expect(world.containers.equipment.get(412)!.broken).toBe(false)
    expect(p1.deactivatedItemIds.has(412)).toBe(true)

    // Non-hireling monster on 0x7D(0x100, 0) stays in deactivatedItemIds (0x6FB32FE0 returns early)
    applyWire(world, pkt0x7D(1, 31, 410, 0x100, 0))
    expect(mob.deactivatedItemIds.has(410)).toBe(true)
    expect(mob.equipmentRecalcSeq).toBe(0)

    // Unmet-req item on 0x7D(0x100, 0) stays deactivated with 0x4000
    const heavyHelm = makeItem({ id: 413, code: 'cap', bodyLoc: 1, equippedSlot: 1, reqLevel: 99, stats: [{ statId: 92, param: 0, value: 99 }] })
    world.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: heavyHelm })
    applyWire(world, pkt0x1D(12, 10))
    applyWire(world, pkt0x7D(0, 1, 413, 0x100, 0))
    expect(p1.deactivatedItemIds.has(413)).toBe(true)
    expect((world.containers.equipment.get(413)!.rawFlags ?? 0) & 0x4000).toBe(0x4000)

    // S2C 0x40 clears 0x100 on broken armor -> stays deactivated until 0x47 triggers Phase 3 re-attach!
    applyWire(world, pkt0x7D(0, 1, 410, 0x100, 1))
    expect(p1.deactivatedItemIds.has(410)).toBe(true)
    applyWire(world, pkt0x40(410, 0x100, 0))
    expect(world.containers.equipment.get(410)!.broken).toBe(false)
    expect(p1.deactivatedItemIds.has(410)).toBe(true)
    applyWire(world, pkt0x47or48(0x47, 0, 0, 1))
    expect(p1.deactivatedItemIds.has(410)).toBe(false)
    expect((world.containers.equipment.get(411)!.rawFlags ?? 0) & 0x4000).toBe(0)

    // Remote player 2 (NO stats initialized!): 0x7D(0x100, 0) still re-attaches via Phase 3 without stat axes!
    const remoteHelm = makeItem({ id: 420, code: 'hlm', bodyLoc: 1, equippedSlot: 1, ownerId: 2 })
    world.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: remoteHelm, ownerId: 2 })
    const localSeqBeforeRemote = world.equipmentRecalcSeq
    const remSeqBefore = world.remoteEquipmentRecalcSeq
    const p2SeqBefore = p2.equipmentRecalcSeq

    applyWire(world, pkt0x7D(0, 2, 420, 0x100, 1))
    expect(world.containers.remoteEquipmentByPlayerId.get(2)!.get(1)!.broken).toBe(true)
    expect(resolveEquipmentSlotsToAppearanceInput(world.containers.remoteEquipmentByPlayerId.get(2)!, 0).helm).toBeUndefined()
    expect(p2.componentRefreshSeq).toBe(1)
    expect(p2.itemStatSyncSeq).toBe(1)
    expect(p2.equipmentRecalcSeq).toBe(p2SeqBefore + 1)
    expect(world.remoteEquipmentRecalcSeq).toBe(remSeqBefore + 1)
    expect(world.equipmentRecalcSeq).toBe(localSeqBeforeRemote)

    applyWire(world, pkt0x7D(0, 2, 420, 0x100, 0))
    expect(world.containers.remoteEquipmentByPlayerId.get(2)!.get(1)!.broken).toBe(false)
    expect(p2.deactivatedItemIds.has(420)).toBe(false) // stat-less Phase 3 re-attached!
    expect(p2.componentRefreshSeq).toBe(3) // +1 detach, +1 Phase 3 reload

    applyWire(world, pkt0x7D(0, 2, 420, 0x200, 1))
    expect(world.containers.remoteEquipmentByPlayerId.get(2)!.get(1)!.broken).toBe(false)
    expect(itemCodeOf(resolveEquipmentSlotsToAppearanceInput(world.containers.remoteEquipmentByPlayerId.get(2)!, 0).helm)).toBe('hlm')
    expect(p2.componentRefreshSeq).toBe(4)

    // Hireling merc (ownerType=1, flags & 0x200): updates merc item & recalcs merc only
    const mercArmor = makeItem({ id: 430, code: 'qui', container: 'merc', bodyLoc: 3, equippedSlot: 3, ownerType: 1, ownerId: 30 })
    world.apply({ type: 'ItemEvent', action: 0x06, container: 'merc', item: mercArmor, ownerId: 30 })
    const mercSeqBefore7d = merc.equipmentRecalcSeq
    applyWire(world, pkt0x7D(1, 30, 430, 0x100, 1))
    expect(world.containers.allById.get(430)!.broken).toBe(true)
    expect(merc.componentRefreshSeq).toBe(1)
    expect(merc.itemStatSyncSeq).toBe(1)
    expect(merc.equipmentRecalcSeq).toBe(mercSeqBefore7d + 1)
    expect(world.equipmentRecalcSeq).toBe(localSeqBeforeRemote)

    // Non-hireling monster (no 0x200): componentRefresh & #10600 fire, 0x6FB32FE0 returns early
    const mobCompBefore = mob.componentRefreshSeq
    const mobSyncBefore = mob.itemStatSyncSeq
    applyWire(world, pkt0x7D(1, 31, 430, 0x200, 1))
    expect(world.containers.allById.get(430)!.broken).toBe(false)
    expect(mob.componentRefreshSeq).toBe(mobCompBefore + 1)
    expect(mob.itemStatSyncSeq).toBe(mobSyncBefore + 1)
    expect(mob.equipmentRecalcSeq).toBe(0)

    // I1 pruning: ev.item-present remove (0x05), non-broken update (0x06), 0x42 ClearCursor, and 0x92 RemoveUnitItems
    const invRing = makeItem({ id: 440, code: 'rin', container: 'inventory', bodyLoc: 0, equippedSlot: 0, equipped: false })
    world.apply({ type: 'ItemEvent', action: 0x04, container: 'inventory', item: invRing })
    p1.deactivatedItemIds.add(440)
    world.apply({ type: 'ItemEvent', action: 0x05, container: 'inventory', item: { ...invRing, action: 0x05 } })
    expect(p1.deactivatedItemIds.has(440)).toBe(false)

    // Non-broken 0x9D re-equip/update clears deactivatedItemIds
    p1.deactivatedItemIds.add(412)
    world.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: makeItem({ id: 412, code: 'ssd', bodyLoc: 11, equippedSlot: 11, broken: false, rawFlags: 0x10 }) })
    expect(p1.deactivatedItemIds.has(412)).toBe(false)

    // 0x42 ClearCursor prunes deactivatedItemIds
    world.apply({ type: 'ItemEvent', action: 0x12, container: 'cursor', item: makeItem({ id: 441, code: 'rin', container: 'cursor', bodyLoc: 0, equippedSlot: 0, equipped: false }) })
    p1.deactivatedItemIds.add(441)
    applyWire(world, pkt0x42(0, 1))
    expect(p1.deactivatedItemIds.has(441)).toBe(false)

    // M4.1: distinct copy in stash mirrors broken flag on 0x7D
    const stashPrimary = makeItem({ id: 442, code: 'rin', container: 'stash', bodyLoc: 0, equippedSlot: 0, equipped: false })
    world.apply({ type: 'ItemEvent', action: 0x04, container: 'stash', item: stashPrimary })
    const stashClone = { ...stashPrimary }
    ;(world.containers.stash as Map<number, ItemData>).set(442, stashClone)
    applyWire(world, pkt0x7D(0, 1, 442, 0x100, 1))
    expect(stashClone.broken).toBe(true)
    expect((stashClone.rawFlags ?? 0) & 0x100).toBe(0x100)

    // 0x92 RemoveUnitItems prunes deactivatedItemIds for stripped equipment
    expect(p1.deactivatedItemIds.has(413)).toBe(true)
    applyWire(world, pkt0x92(0, 1))
    expect(p1.deactivatedItemIds.has(413)).toBe(false)

    // Unhandled flag (0x10) is ignored even when item & owner both exist
    const keepItem = makeItem({ id: 445, code: 'qui', bodyLoc: 3, equippedSlot: 3 })
    world.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: keepItem })
    const p1CompBefore = p1.componentRefreshSeq
    applyWire(world, pkt0x7D(0, 1, 445, 0x10, 0))
    expect(p1.componentRefreshSeq).toBe(p1CompBefore)
    expect((world.containers.equipment.get(445)!.rawFlags ?? 0) & 0x10).toBe(0x10)
  })
})

describe('Wave C7 — I2/M2: cross-module IFLAG_NOEQUIP (0x4000) exclusion & 0x6FB32FE0 requirement edges', () => {
  it('excludes 0x4000-flagged items from stats, +skills, auras, charges, set bonuses, merc stats, anim speed, vendor discount, and restores when cleared', () => {
    const world = new ClientWorld()
    assignPlayer(world, 1, { isSelf: true, classId: 1 }) // Sorceress
    assignMonster(world, 30, { classId: 338, isOwnMerc: true, ownerId: 1 })
    const p1 = world.getUnit('player', 1)!
    const merc = world.getUnit('monster', 30)!
    world.apply({ type: 'StatSet', stat: 0, value: 80 })
    world.apply({ type: 'StatSet', stat: 2, value: 40 })
    world.apply({ type: 'StatSet', stat: 12, value: 40 })

    // Plate Mail (reqStr=65) carrying +30 maxHP (stat 7 = 30<<8), +2 all skills (127),
    // Fanaticism aura lv9 (151, param=122), Teleport lv2 10/15 charges (204), +20 IAS (93), -15% vendor price (87).
    const plt = makeItem({
      id: 901,
      code: 'plt',
      bodyLoc: 3,
      equippedSlot: 3,
      defense: 110,
      stats: [
        { statId: 7, param: 0, value: 30 << 8 },
        { statId: 127, param: 0, value: 2 },
        { statId: 151, param: 122, value: 9 },
        { statId: 204, param: (54 << 6) | 2, value: (15 << 8) | 10 },
        { statId: 93, param: 0, value: 20 },
        { statId: 87, param: 0, value: 15 },
      ],
    })
    const noEquipCharm = makeItem({
      id: 902,
      code: 'cm1',
      action: 0x04,
      location: 0,
      container: 'inventory',
      bodyLoc: 0,
      equippedSlot: 0,
      equipped: false,
      rawFlags: 0x4010,
      stats: [
        { statId: 127, param: 0, value: 1 },
        { statId: 87, param: 0, value: 10 },
      ],
    })
    // Merc armor flagged 0x4000 (reqStr=65, merc STR=40; +25 DEX stat 2 so it cannot self-sustain STR)
    const mercPlt = makeItem({
      id: 903,
      code: 'plt',
      container: 'merc',
      bodyLoc: 3,
      equippedSlot: 3,
      defense: 120,
      ownerType: 1,
      ownerId: 30,
      stats: [{ statId: 2, param: 0, value: 25 }],
    })
    world.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: plt })
    world.apply({ type: 'ItemEvent', action: 0x04, container: 'inventory', item: noEquipCharm })
    world.apply({ type: 'ItemEvent', action: 0x06, container: 'merc', item: mercPlt, ownerId: 30 })
    merc.stats.set(0, 40)
    applyWire(world, pkt0x47or48(0x47, 1, 0, 30))
    expect((world.containers.merc.get(903)!.rawFlags ?? 0) & 0x4000).toBe(0x4000)

    const hud = new HudManager()
    const hudModel = new HudModel({ world, hudManager: hud, onCommand: () => {} })

    // Active state (STR 80 >= 65): plt grants stats, +skills, aura, charges, IAS, vendor discount; 0x4000 charm excluded.
    const sigBefore = computeItemUiCacheKey(world.containers.equipment.get(901)!, undefined, 40, '')
    expect(activeEquipment(world.containers, 'player', 40).map((e) => e.item.id)).toEqual([901])
    expect(activeCharms(world.containers, 40, 'sor')).toEqual([])
    expect(activeEquipment(world.containers, 'merc', 40)).toEqual([])
    const aggActive = aggregateUnit({
      kind: 'player',
      stats: world.self.stats,
      level: 40,
      activeStates: world.self.states,
      classId: 1,
      hardSkillLevels: world.self.skills,
      containers: world.containers,
      deactivatedItemIds: p1.deactivatedItemIds,
    })
    const skActive = preaggregateEquipmentSkillBonuses(world.containers, undefined, 0, 40, 'sor', p1.deactivatedItemIds)
    expect(skActive.allSkills).toBe(2)
    expect(skActive.itemAuras?.get(122)).toBe(9)
    expect(resolveCharacterStatTotal(93, { equipment: world.containers.equipment.values() })).toBe(20)
    expect(transactionCostContextFromWorld(world, 148).playerReducedPricesPct).toBe(15)
    hudModel.syncFromWorld()
    expect(world.self.skillCharges?.get(54)).toBe(10)

    // Merc derived stats exclude 0x4000 armor (compare dex - baseDex before & after raising merc STR)
    const mercDerivedNoEquip = computeEffectiveMercenaryStats(world)
    expect(mercDerivedNoEquip!.dex - mercDerivedNoEquip!.baseDex).toBe(0)
    merc.stats.set(0, 80)
    applyWire(world, pkt0x47or48(0x48, 1, 0, 30))
    expect((world.containers.merc.get(903)!.rawFlags ?? 0) & 0x4000).toBe(0)
    const mercDerivedActive = computeEffectiveMercenaryStats(world)
    expect(mercDerivedActive!.dex - mercDerivedActive!.baseDex).toBe(25)

    // Drop player STR to 20 via 0x1D -> 0x6FB32FE0 marks plt 0x4000; ALL calculators drop plt to zero!
    applyWire(world, pkt0x1D(0, 20))
    expect((world.containers.equipment.get(901)!.rawFlags ?? 0) & 0x4000).toBe(0x4000)
    expect(computeItemUiCacheKey(world.containers.equipment.get(901)!, undefined, 40, '')).not.toBe(sigBefore)
    expect(activeEquipment(world.containers, 'player', 40)).toEqual([])
    const aggInactive = aggregateUnit({
      kind: 'player',
      stats: world.self.stats,
      level: 40,
      activeStates: world.self.states,
      classId: 1,
      hardSkillLevels: world.self.skills,
      containers: world.containers,
      deactivatedItemIds: p1.deactivatedItemIds,
    })
    expect(aggInactive.total(7)).toBe(aggActive.total(7) - (30 << 8))
    const skInactive = preaggregateEquipmentSkillBonuses(world.containers, undefined, 0, 40, 'sor', p1.deactivatedItemIds)
    expect(skInactive.allSkills).toBe(0)
    expect(skInactive.itemAuras?.get(122)).toBeUndefined()
    expect(resolveCharacterStatTotal(93, { equipment: world.containers.equipment.values() })).toBe(0)
    expect(transactionCostContextFromWorld(world, 148).playerReducedPricesPct).toBe(0)
    hudModel.syncFromWorld()
    expect(world.self.skillCharges?.get(54)).toBeUndefined()
    expect(resolveEquipmentSlotsToAppearanceInput(world.containers.equipmentBySlot, 0).armor).toBeUndefined()
    // Weapon WSM excludes 0x4000 weapons
    expect(resolveEquippedWeaponWsm([{ code: 'lxb', bodyLoc: 4, rawFlags: 0x4010 }])).toBe(0)
    // Set bonuses exclude 0x4000 set items (Civerb's 2pc: ids 0 and 1 — active yields stats, 0x4000 yields [])
    const setAActive = makeItem({ id: 910, code: 'gsc', quality: 5, bodyLoc: 4, equippedSlot: 4, rawFlags: 0x10, setItemId: 0 })
    const setANoEquip = makeItem({ id: 910, code: 'gsc', quality: 5, bodyLoc: 4, equippedSlot: 4, rawFlags: 0x4010, setItemId: 0 })
    const setB = makeItem({ id: 911, code: 'amu', quality: 5, bodyLoc: 2, equippedSlot: 2, rawFlags: 0x10, setItemId: 1 })
    expect(computeFullSetBonusStats([setAActive, setB]).length).toBeGreaterThan(0)
    expect(computeFullSetBonusStats([setANoEquip, setB])).toEqual([])

    // Restore player STR to 70 via 0x1E -> clears 0x4000 and restores all bonuses!
    applyWire(world, pkt0x1E(0, 70))
    expect((world.containers.equipment.get(901)!.rawFlags ?? 0) & 0x4000).toBe(0)
    expect(activeEquipment(world.containers, 'player', 40).map((e) => e.item.id)).toEqual([901])
    const skRestored = preaggregateEquipmentSkillBonuses(world.containers, undefined, 0, 40, 'sor', p1.deactivatedItemIds)
    expect(skRestored.allSkills).toBe(2)
    expect(skRestored.itemAuras?.get(122)).toBe(9)
    expect(resolveCharacterStatTotal(93, { equipment: world.containers.equipment.values() })).toBe(20)
    expect(transactionCostContextFromWorld(world, 148).playerReducedPricesPct).toBe(15)
    hudModel.syncFromWorld()
    expect(world.self.skillCharges?.get(54)).toBe(10)

    // Also verifies deactivatedItemIds alone excludes non-0x4000 item from activeEquipment & preaggregate
    p1.deactivatedItemIds.add(901)
    expect(activeEquipment(world.containers, 'player', 40, p1.deactivatedItemIds)).toEqual([])
    expect(preaggregateEquipmentSkillBonuses(world.containers, undefined, 0, 40, 'sor', p1.deactivatedItemIds).allSkills).toBe(0)
    hudModel.dispose()
  })

  it('enforces M2 #10244 unidentified & hireling classOnly, 0x6FB31C30 quiver compat, 0x4000 copy mirroring, and sibling 0x3E / 0x9D:0x11 recalc', () => {
    const world = new ClientWorld()
    assignPlayer(world, 1, { isSelf: true, classId: 0 }) // Amazon
    const p1 = world.getUnit('player', 1)!
    applyWire(world, pkt0x1D(0, 50))
    applyWire(world, pkt0x1D(2, 60))
    applyWire(world, pkt0x1D(12, 20))

    // Unidentified equipped item -> 0x4000 (0x06 runs 0x6FB32FE0 immediately); reset + install distinct
    // allById clone before 0x47 to verify 0x4000 copy mirroring across container copies.
    const unidRing = makeItem({ id: 920, code: 'rin', bodyLoc: 6, equippedSlot: 6, identified: false, rawFlags: 0 })
    world.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: unidRing })
    expect((world.containers.equipment.get(920)!.rawFlags ?? 0) & 0x4000).toBe(0x4000)
    ;(world.containers.equipment.get(920) as { rawFlags?: number; flags?: number }).rawFlags = 0
    ;(world.containers.equipment.get(920) as { rawFlags?: number; flags?: number }).flags = 0
    p1.deactivatedItemIds.delete(920)
    const ringClone = { ...unidRing }
    ;(world.containers.allById as Map<number, ItemData>).set(920, ringClone)

    // Orphaned arrow quiver (aqv) in slot 5 without bow -> 0x4000
    const arrows = makeItem({ id: 921, code: 'aqv', bodyLoc: 5, equippedSlot: 5 })
    world.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: arrows })
    applyWire(world, pkt0x47or48(0x47, 0, 0, 1))
    expect((world.containers.equipment.get(920)!.rawFlags ?? 0) & 0x4000).toBe(0x4000)
    expect((ringClone.rawFlags ?? 0) & 0x4000).toBe(0x4000)
    expect((world.containers.equipment.get(921)!.rawFlags ?? 0) & 0x4000).toBe(0x4000)

    // Crossbow (lxb) in slot 4 does NOT satisfy arrow quiver (aqv) -> stays 0x4000
    world.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: makeItem({ id: 922, code: 'lxb', bodyLoc: 4, equippedSlot: 4 }) })
    applyWire(world, pkt0x47or48(0x47, 0, 0, 1))
    expect((world.containers.equipment.get(921)!.rawFlags ?? 0) & 0x4000).toBe(0x4000)

    // Amazon Stag Bow (am1, type=abow -> bow) in slot 4 satisfies arrow quiver -> clears 0x4000!
    world.apply({ type: 'ItemEvent', action: 0x08, container: 'equipment', item: makeItem({ id: 922, code: 'lxb', bodyLoc: 4, equippedSlot: 4 }) })
    world.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: makeItem({ id: 923, code: 'am1', bodyLoc: 4, equippedSlot: 4 }) })
    applyWire(world, pkt0x47or48(0x47, 0, 0, 1))
    expect((world.containers.equipment.get(921)!.rawFlags ?? 0) & 0x4000).toBe(0)

    // Hireling classOnly (#10244 0x6fd77038..0x6fd77062):
    // Act 5 Barb merc (classId=561) allows `ba1` (bar), rejects `ob1` (sor); Act 2 merc (338) rejects `ba1`.
    assignMonster(world, 35, { classId: 561, flags: 0x200 })
    assignMonster(world, 36, { classId: 338, flags: 0x200 })
    const m35 = world.getUnit('monster', 35)!
    const m36 = world.getUnit('monster', 36)!
    m35.stats.set(12, 20)
    m35.stats.set(0, 50)
    m36.stats.set(12, 20)
    m36.stats.set(0, 50)
    const barbHelm561 = makeItem({ id: 930, code: 'ba1', container: 'merc', bodyLoc: 1, equippedSlot: 1, ownerType: 1, ownerId: 35 })
    const sorOrb561 = makeItem({ id: 931, code: 'ob1', container: 'merc', bodyLoc: 4, equippedSlot: 4, ownerType: 1, ownerId: 35 })
    const barbHelm338 = makeItem({ id: 932, code: 'ba1', container: 'merc', bodyLoc: 1, equippedSlot: 1, ownerType: 1, ownerId: 36 })
    ;(world.containers.merc as Map<number, ItemData>).set(930, barbHelm561)
    ;(world.containers.merc as Map<number, ItemData>).set(931, sorOrb561)
    ;(world.containers.merc as Map<number, ItemData>).set(932, barbHelm338)
    applyWire(world, pkt0x47or48(0x47, 1, 0, 35))
    applyWire(world, pkt0x47or48(0x47, 1, 0, 36))
    expect((barbHelm561.rawFlags ?? 0) & 0x4000).toBe(0)
    expect((sorOrb561.rawFlags ?? 0) & 0x4000).toBe(0x4000)
    expect((barbHelm338.rawFlags ?? 0) & 0x4000).toBe(0x4000)

    // Sibling S2C 0x3E (non-70 stat) and 0x9D action 0x11 invoke full 0x6FB32FE0 (sets 0x4000 & bumps p1.equipmentRecalcSeq)
    const heavyArmor = makeItem({ id: 940, code: 'plt', bodyLoc: 3, equippedSlot: 3 }) // reqStr=65 > 50
    world.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: heavyArmor })
    const seqBefore3e = p1.equipmentRecalcSeq
    world.apply({ type: 'StatSet', source: 0x3e, unit: { unitType: 4, id: 940 }, stat: 72, value: 30 })
    expect(p1.equipmentRecalcSeq).toBe(seqBefore3e + 1)
    expect((world.containers.equipment.get(940)!.rawFlags ?? 0) & 0x4000).toBe(0x4000)

    // 0x9D action 0x11 (indirect unequip) runs 0x6FB32FE0: removing +20 STR ring 941 drops STR 70->50 -> plt 940 gets 0x4000!
    const strRing941 = makeItem({ id: 941, code: 'rin', bodyLoc: 7, equippedSlot: 7, stats: [{ statId: 0, param: 0, value: 20 }] })
    world.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: strRing941 })
    applyWire(world, pkt0x47or48(0x47, 0, 0, 1))
    expect((world.containers.equipment.get(940)!.rawFlags ?? 0) & 0x4000).toBe(0)
    const seqBefore11 = p1.equipmentRecalcSeq
    world.apply({
      type: 'ItemEvent',
      action: 0x11,
      container: 'equipment',
      item: makeItem({ id: 941, code: 'rin', action: 0x11, opcode: 0x9d, bodyLoc: 7, equippedSlot: 7, ownerType: 0, ownerId: 1 }),
    })
    expect(p1.equipmentRecalcSeq).toBe(seqBefore11 + 1)
    expect((world.containers.equipment.get(940)!.rawFlags ?? 0) & 0x4000).toBe(0x4000)
  })

  it('R2-I1: weaponSet===1 with broken/0x4000/detached/unid item in slot 4 never leaks inactive swap slot 11 bonuses into vendor cost, +skills/auras, or 0x93', () => {
    const swapWeaponStats = [
      { statId: 127, param: 0, value: 2 }, // +2 all skills
      { statId: 107, param: 61, value: 2 }, // +2 Fire Mastery
      { statId: 97, param: 149, value: 3 }, // +3 Battle Orders oskill
      { statId: 151, param: 122, value: 9 }, // Fanaticism aura
      { statId: 87, param: 0, value: 15 }, // -15% vendor price
    ]
    const inactiveVariants: Array<{
      readonly label: string
      readonly slot4: ItemData
      readonly detachSlot4?: boolean
    }> = [
      {
        label: 'IFLAG_NOEQUIP 0x4000',
        slot4: makeItem({ id: 960, code: 'ssd', bodyLoc: 4, equippedSlot: 4, rawFlags: 0x4010 }),
      },
      {
        label: 'broken 0x100',
        slot4: makeItem({ id: 960, code: 'ssd', bodyLoc: 4, equippedSlot: 4, broken: true, rawFlags: 0x110 }),
      },
      {
        label: 'detached in deactivatedItemIds',
        slot4: makeItem({ id: 960, code: 'ssd', bodyLoc: 4, equippedSlot: 4, rawFlags: 0x10 }),
        detachSlot4: true,
      },
      {
        label: 'unidentified',
        slot4: makeItem({ id: 960, code: 'ssd', bodyLoc: 4, equippedSlot: 4, identified: false, rawFlags: 0 }),
      },
    ]

    for (const variant of inactiveVariants) {
      const world = new ClientWorld()
      assignPlayer(world, 1, { isSelf: true, classId: 1 })
      const p1 = world.getUnit('player', 1)!
      applyWire(world, pkt0x01(true))
      applyWire(world, new Uint8Array([0x97]))
      expect(world.self.weaponSet).toBe(1)

      const swapBow = makeItem({
        id: 961,
        code: 'sbw',
        bodyLoc: 11,
        equippedSlot: 11,
        rawFlags: 0x10,
        stats: swapWeaponStats,
      })
      world.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: variant.slot4 })
      world.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: swapBow })
      if (variant.detachSlot4) {
        p1.deactivatedItemIds.add(960)
      }

      const sk = preaggregateEquipmentSkillBonuses(
        world.containers,
        undefined,
        1,
        40,
        'sor',
        p1.deactivatedItemIds,
      )
      expect(sk.allSkills, variant.label).toBe(0)
      expect(sk.singleSkills.get(61), variant.label).toBeUndefined()
      expect(sk.oskills.get(149), variant.label).toBeUndefined()
      expect(sk.itemAuras?.get(122), variant.label).toBeUndefined()
      expect(transactionCostContextFromWorld(world, 148).playerReducedPricesPct, variant.label).toBe(0)

      // S2C 0x93 (#10306) must NOT see slot 11 +skills -> delta=-1 removes base=0, bonus=1 Fire Mastery (#10773)
      world.apply({
        type: 'SkillList',
        unitId: 1,
        skills: [{ skillId: 61, level: 1, baseLevel: 0, bonus: 1 }],
      })
      applyWire(world, pkt0x93(1, 0xff, 0, 4))
      expect(p1.skills.has(61), variant.label).toBe(false)
    }

    // Legacy unswapped layout (physically empty slots 4 & 5, intact slot 11 on weaponSet===1) still activates slot 11
    const legacyWorld = new ClientWorld()
    assignPlayer(legacyWorld, 1, { isSelf: true, classId: 1 })
    applyWire(legacyWorld, pkt0x01(true))
    applyWire(legacyWorld, new Uint8Array([0x97]))
    legacyWorld.apply({
      type: 'ItemEvent',
      action: 0x06,
      container: 'equipment',
      item: makeItem({ id: 962, code: 'sbw', bodyLoc: 11, equippedSlot: 11, rawFlags: 0x10, stats: swapWeaponStats }),
    })
    expect(preaggregateEquipmentSkillBonuses(legacyWorld.containers, undefined, 1, 40, 'sor').allSkills).toBe(2)
    expect(transactionCostContextFromWorld(legacyWorld, 148).playerReducedPricesPct).toBe(15)
  })

  it('R2-M1..M3: remote hireling skips ownerless local merc items, Phase 3 bumps itemStatSyncSeq on 0x4000-only clear, and 0x92/0x0A prune remote deactivatedItemIds', () => {
    const world = new ClientWorld()
    assignPlayer(world, 1, { isSelf: true, classId: 1 })
    assignPlayer(world, 2, { isSelf: false, classId: 4 })
    assignMonster(world, 30, { classId: 561, isOwnMerc: true, ownerId: 1 })
    assignMonster(world, 39, { classId: 338, flags: 0x200 }) // different remote hireling
    const p1 = world.getUnit('player', 1)!
    const p2 = world.getUnit('player', 2)!
    const remoteMerc = world.getUnit('monster', 39)!
    remoteMerc.stats.set(0, 10)
    remoteMerc.stats.set(12, 20)

    // R2-M1: ownerless local merc item must NOT be evaluated/marked 0x4000 when recalcing remote hireling 39
    const ownerlessLocalMercArmor = makeItem({ id: 970, code: 'plt', container: 'merc', bodyLoc: 3, equippedSlot: 3 })
    ;(world.containers.merc as Map<number, ItemData>).set(970, ownerlessLocalMercArmor)
    applyWire(world, pkt0x47or48(0x47, 1, 0, 39))
    expect((ownerlessLocalMercArmor.rawFlags ?? 0) & 0x4000).toBe(0)

    // R2-M2: Phase 3 re-enabling a 0x4000-only item (not in deactivatedItemIds) still bumps itemStatSyncSeq++
    applyWire(world, pkt0x1D(0, 80))
    const flaggedCap = makeItem({ id: 971, code: 'cap', bodyLoc: 1, equippedSlot: 1, rawFlags: 0x4010 })
    const syncBefore06 = p1.itemStatSyncSeq
    world.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: flaggedCap })
    // 0x06 runs 0x6FB32FE0 immediately, clearing 0x4000 and bumping itemStatSyncSeq
    expect((world.containers.equipment.get(971)!.rawFlags ?? 0) & 0x4000).toBe(0)
    expect(p1.itemStatSyncSeq).toBe(syncBefore06 + 1)
    // Re-apply 0x4000 directly (without deactivatedItemIds) and confirm 0x47 Phase 3 bumps again
    ;(world.containers.equipment.get(971) as { rawFlags?: number; flags?: number }).rawFlags = 0x4010
    ;(world.containers.equipment.get(971) as { rawFlags?: number; flags?: number }).flags = 0x4010
    expect(p1.deactivatedItemIds.has(971)).toBe(false)
    const syncBefore = p1.itemStatSyncSeq
    applyWire(world, pkt0x47or48(0x47, 0, 0, 1))
    expect((world.containers.equipment.get(971)!.rawFlags ?? 0) & 0x4000).toBe(0)
    expect(p1.itemStatSyncSeq).toBe(syncBefore + 1)

    // R2-M3: 0x92 on remote hireling clears its deactivatedItemIds; 0x0A item remove prunes remote player owner
    remoteMerc.deactivatedItemIds.add(972)
    applyWire(world, pkt0x92(1, 39))
    expect(remoteMerc.deactivatedItemIds.size).toBe(0)

    const remoteItem = makeItem({ id: 973, code: 'hlm', bodyLoc: 1, equippedSlot: 1, ownerType: 0, ownerId: 2 })
    world.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: remoteItem, ownerId: 2 })
    p2.deactivatedItemIds.add(973)
    world.apply({ type: 'UnitRemove', unitType: 4, id: 973 })
    expect(p2.deactivatedItemIds.has(973)).toBe(false)
  })
})

describe('Wave C7 — S2C 0x93 PlayerSkillBonus (D2Client.dll 0x6FB5D3D0 -> 0x6FB50C40 -> #10886/#10773/#10418)', () => {
  it('filters by EType, SkillPage (0..2 => 1..3, 4 => all, 255 => none), enhanceable+SkillDesc, effective>0, clamps>=0, and removes at 0', () => {
    const world = new ClientWorld()
    assignPlayer(world, 1, { isSelf: true, classId: 1 })
    assignPlayer(world, 2, { isSelf: false, classId: 1 })
    assignMonster(world, 1) // same ID as selfId — must be ignored by player-table lookup
    const p1 = world.getUnit('player', 1)!
    const p2 = world.getUnit('player', 2)!

    // Seed diverse skills on player 1:
    //   0  Attack (non-enhanceable, page 0, eType 0)
    //   36 Fire Bolt (page 1, eType 1=fire, base 0, bonus 0 -> eff 0, skipped!)
    //   47 Fire Ball (page 1, eType 1=fire, base 5)
    //   49 Lightning (page 2, eType 2=ltng, base 4)
    //   54 Teleport (page 2, eType 0=none, base 1)
    //   59 Blizzard (page 3, eType 4=cold, base 3)
    //   156 Fire Hit (monster skill without skilldesc -> skipped!)
    //   220 Book of Townportal (non-enhanceable -> skipped!)
    //   350 Delerium Change (enhanceable with skilldesc, page 0, eType 0 -> matches mode=4 only!)
    //   40 Frozen Armor (page 3, eType 0, base 0, bonus 2 -> removed when delta=-2!)
    world.apply({
      type: 'SkillList',
      unitId: 1,
      skills: [
        { skillId: 0, level: 1, baseLevel: 1, bonus: 0 },
        { skillId: 36, level: 0, baseLevel: 0, bonus: 0 },
        { skillId: 47, level: 5, baseLevel: 5, bonus: 0 },
        { skillId: 49, level: 4, baseLevel: 4, bonus: 0 },
        { skillId: 54, level: 1, baseLevel: 1, bonus: 0 },
        { skillId: 59, level: 3, baseLevel: 3, bonus: 0 },
        { skillId: 156, level: 2, baseLevel: 2, bonus: 0 },
        { skillId: 220, level: 1, baseLevel: 1, bonus: 0 },
        { skillId: 350, level: 1, baseLevel: 1, bonus: 0 },
        { skillId: 40, level: 2, baseLevel: 0, bonus: 2 },
      ],
    })
    applyWire(world, pkt0x23(1, 0, 40, 0xffffffff)) // native right skill -> cleared on removal
    applyWire(world, pkt0x23(1, 1, 47, 0xffffffff))

    // delta === 0 -> no-op (no passive refresh)
    applyWire(world, pkt0x93(1, 0x00, 0, 4))
    expect(p1.passiveSkillRefreshSeq).toBe(0)

    // elem=1 (fire), mode=4 (all pages), delta=+3 -> ONLY Fire Ball (47) gets +3 (Fire Bolt has eff 0!)
    applyWire(world, pkt0x93(1, 3, 1, 4))
    expect(p1.skillBonuses.get(47)).toBe(3)
    expect(world.self.skillEntries.get(47)).toEqual({ skillId: 47, skill: 47, baseLevel: 5, bonus: 3, level: 8 })
    expect(world.self.skills.get(47)).toBe(8)
    expect(p1.skillBonuses.get(36)).toBe(0)
    expect(p1.skillBonuses.get(49)).toBe(0)
    expect(p1.passiveSkillRefreshSeq).toBe(1)

    // elem=2 (ltng), mode=1 (page 2), delta=+2 -> ONLY Lightning (49), NOT Teleport (54, eType=0)
    applyWire(world, pkt0x93(1, 2, 2, 1))
    expect(p1.skillBonuses.get(49)).toBe(2)
    expect(p1.skillBonuses.get(54)).toBe(0)

    // elem=0 (all), mode=1 (page 2), delta=+1 -> Lightning (49) -> 3 AND Teleport (54) -> 1
    applyWire(world, pkt0x93(1, 1, 0, 1))
    expect(p1.skillBonuses.get(49)).toBe(3)
    expect(p1.skillBonuses.get(54)).toBe(1)

    // mode=3 (page 4) & mode=255 (page 256, no u8 wrap to 0!) -> match nothing, still refresh passives
    applyWire(world, pkt0x93(1, 5, 0, 3))
    applyWire(world, pkt0x93(1, 5, 0, 255))
    expect(p1.skillBonuses.get(47)).toBe(3)
    expect(p1.skillBonuses.get(350)).toBe(0)
    expect(p1.passiveSkillRefreshSeq).toBe(5)

    // Sign fix boundaries: 0x80 => +128, 0x81 => -127 on elem=0, mode=4 (all pages)
    applyWire(world, pkt0x93(1, 0x80, 0, 4))
    expect(p1.skillBonuses.get(350)).toBe(128) // Delerium Change (page 0) included for mode=4!
    expect(p1.skillBonuses.get(0)).toBe(0) // Attack non-enhanceable!
    expect(p1.skillBonuses.get(156)).toBe(0) // Fire Hit no skilldesc!
    expect(p1.skillBonuses.get(220)).toBe(0) // Book of TP non-enhanceable!
    applyWire(world, pkt0x93(1, 0x81, 0, 4))
    expect(p1.skillBonuses.get(350)).toBe(1) // 128 - 127 = 1

    // Negative delta clamps bonus to 0 without reducing baseLevel; removes bonus-only Frozen Armor (40: base 0, bonus 3)
    applyWire(world, pkt0x93(1, 0xf6, 0, 2)) // 0xf6 = -10, mode=2 => page 3 (Blizzard 59 & Frozen Armor 40)
    expect(p1.skillBonuses.get(59)).toBe(0)
    expect(p1.skills.get(59)).toBe(3) // baseLevel untouched!
    expect(world.self.skills.get(59)).toBe(3)
    // Frozen Armor (40) hit effective 0 -> removed via #10773 and native rightSkill cleared
    expect(p1.skills.has(40)).toBe(false)
    expect(p1.skillBonuses.has(40)).toBe(false)
    expect(world.self.skillEntries.has(40)).toBe(false)
    expect(world.self.rightSkill).toBe(0)

    // Remote player 2 (empty skill list -> still calls #10418; with skill -> isolated from self)
    applyWire(world, pkt0x93(2, 2, 0, 4))
    expect(p2.passiveSkillRefreshSeq).toBe(1)
    p2.skills.set(59, 6)
    applyWire(world, pkt0x93(2, 4, 4, 2))
    expect(p2.skillBonuses.get(59)).toBe(4)
    expect(p1.skillBonuses.get(59)).toBe(0) // self unaffected

    // Missing player ID -> no phantom unit
    applyWire(world, pkt0x93(999, 2, 0, 4))
    expect(world.getUnit('player', 999)).toBeUndefined()
  })

  it('I3/M4: #10306 includes stat 188, stat 97 (own-class cap 3 vs cross-class uncapped), state 134 (+2), active equip +skills (excl 0x4000), and #10773 clears passiveState & castState', () => {
    const world = new ClientWorld()
    assignPlayer(world, 1, { isSelf: true, classId: 1 }) // Sorceress (classId=1)
    const p1 = world.getUnit('player', 1)!
    world.apply({ type: 'StatSet', stat: 0, value: 80 })
    world.apply({ type: 'StatSet', stat: 12, value: 40 })

    // 1. stat 188 (item_addskill_tab): Sorc Fire page 1 => param = (1 << 3) + (1 - 1) = 8; Ama page 1 => 0 (ignored).
    //    Fire Ball (47, sor, page 1) with base=0, bonus=1 stays alive on delta=-1; Lightning (49, page 2) with base=0, bonus=0 stays ineligible.
    world.apply({
      type: 'SkillList',
      unitId: 1,
      skills: [
        { skillId: 47, level: 1, baseLevel: 0, bonus: 1 },
        { skillId: 49, level: 0, baseLevel: 0, bonus: 0 },
      ],
    })
    p1.stats.set(188, 1, 8)
    world.self.stats.set(188, 1, 8)
    p1.stats.set(188, 3, 0) // wrong class tab (Amazon)
    world.self.stats.set(188, 3, 0)
    applyWire(world, pkt0x93(1, 0xff, 0, 4)) // -1 all
    expect(p1.skills.has(47)).toBe(true) // effAfter = 0 + 0 + 1 = 1 > 0 -> kept!
    expect(p1.skillBonuses.get(47)).toBe(0)
    // Now +2 all -> Fire Ball (effBefore=1 via stat 188) gets +2; Lightning (effBefore=0) stays untouched
    applyWire(world, pkt0x93(1, 2, 0, 4))
    expect(p1.skillBonuses.get(47)).toBe(2)
    expect(p1.skillBonuses.get(49)).toBe(0)
    p1.stats.set(188, 0, 8)
    world.self.stats.set(188, 0, 8)

    // 2. state 134 (shrine_skill, +2): makes Lightning (49, base=0, bonus=0) eligible and protects from removal
    world.apply({ type: 'StateSet', unit: { unitType: 0, id: 1 }, state: 134 })
    applyWire(world, pkt0x93(1, 1, 2, 4)) // +1 lightning
    expect(p1.skillBonuses.get(49)).toBe(1)
    applyWire(world, pkt0x93(1, 0xff, 2, 4)) // -1 -> bonus=0, effAfter=2 (shrine) -> kept!
    expect(p1.skills.has(49)).toBe(true)
    world.apply({ type: 'StateEnd', unit: { unitType: 0, id: 1 }, state: 134 })

    // 3. stat 97 (oskill): own-class Sorc Teleport (54) capped at 3 vs cross-class Barb Battle Orders (149) uncapped.
    //    With stat 127 = -4:
    //      - Teleport (54, own-class, base=0, bonus=2, stat97=5 -> capped 3): effBefore = 2-4+3 = 1 -> delta=-1 -> effAfter = 0 -> REMOVED!
    //      - Battle Orders (149, cross-class, base=0, bonus=1, stat97=5 -> uncapped 5): effBefore = 1-4+5 = 2 -> delta=-1 -> effAfter = 1 -> KEPT!
    const wOsk = new ClientWorld()
    assignPlayer(wOsk, 1, { isSelf: true, classId: 1 })
    const po = wOsk.getUnit('player', 1)!
    wOsk.apply({
      type: 'SkillList',
      unitId: 1,
      skills: [
        { skillId: 54, level: 2, baseLevel: 0, bonus: 2 },
        { skillId: 149, level: 1, baseLevel: 0, bonus: 1 },
      ],
    })
    po.stats.set(127, -4, 0)
    wOsk.self.stats.set(127, -4, 0)
    po.stats.set(97, 5, 54)
    wOsk.self.stats.set(97, 5, 54)
    po.stats.set(97, 5, 149)
    wOsk.self.stats.set(97, 5, 149)
    applyWire(wOsk, pkt0x93(1, 0xff, 0, 4)) // -1 all
    expect(po.skills.has(54)).toBe(false) // own-class cap 3 -> effAfter=0 -> removed
    expect(po.skills.has(149)).toBe(true) // cross-class uncapped 5 -> effAfter=1 -> kept
    expect(po.skillBonuses.get(149)).toBe(0)

    // 4. Local active equipped item +skills keeps Fire Mastery (61, passiveState=71) alive; once 0x4000, delta=-1
    //    removes it and #10773 clears passiveState 71 (both unit & self) AND clears matching playerUnit.castState (M4)!
    const wEq = new ClientWorld()
    assignPlayer(wEq, 1, { isSelf: true, classId: 1 })
    const pe = wEq.getUnit('player', 1)!
    wEq.apply({ type: 'StatSet', stat: 0, value: 80 })
    wEq.apply({ type: 'StatSet', stat: 12, value: 40 })
    const skillArmor = makeItem({
      id: 950,
      code: 'plt', // reqStr=65
      bodyLoc: 3,
      equippedSlot: 3,
      stats: [{ statId: 107, param: 61, value: 2 }],
    })
    wEq.apply({ type: 'ItemEvent', action: 0x06, container: 'equipment', item: skillArmor })
    wEq.apply({
      type: 'SkillList',
      unitId: 1,
      skills: [{ skillId: 61, level: 1, baseLevel: 0, bonus: 1 }],
    })
    wEq.apply({ type: 'StateSet', unit: { unitType: 0, id: 1 }, state: 71 })
    pe.castState = { skillId: 61, mode: 10, startedAtMs: 0, untilMs: 1000, targetX: 500, targetY: 500 }

    // While armor is active (STR 80 >= 65), delta=-1 leaves effAfter=2 -> kept, passiveState 71 & castState intact
    applyWire(wEq, pkt0x93(1, 0xff, 0, 4))
    expect(pe.skills.has(61)).toBe(true)
    expect(pe.skillBonuses.get(61)).toBe(0)
    expect(pe.states.has(71)).toBe(true)
    expect(pe.castState?.skillId).toBe(61)

    // Restore bonus=1 via +1 while armor is still active, then drop STR to 10 -> armor flagged 0x4000 (excluded!)
    applyWire(wEq, pkt0x93(1, 1, 0, 4))
    expect(pe.skillBonuses.get(61)).toBe(1)
    applyWire(wEq, pkt0x1D(0, 10))
    expect((wEq.containers.equipment.get(950)!.rawFlags ?? 0) & 0x4000).toBe(0x4000)

    // Now delta=-1 drops effAfter to 0 -> #10773 removes Fire Mastery, clears passiveState 71 on both unit & self,
    // and clears playerUnit.castState!
    applyWire(wEq, pkt0x93(1, 0xff, 0, 4))
    expect(pe.skills.has(61)).toBe(false)
    expect(wEq.self.skillEntries.has(61)).toBe(false)
    expect(pe.states.has(71)).toBe(false)
    expect(wEq.self.states.has(71)).toBe(false)
    expect(pe.castState).toBeUndefined()
  })
})

describe('Wave C7 — S2C 0x97 WeaponSwitch (D2Client.dll 0x6FB5BF50: Fog.#10227 & [0x6FBC9854])', () => {
  it('flips weaponSet only when both clientExpansion (Fog.#10227) and game-flags expansion ([0x6FBC9854]) are true', () => {
    const world = new ClientWorld()
    expect(world.clientExpansion).toBe(true)
    expect(world.expansion).toBe(true)
    expect(world.self.weaponSet).toBe(0)

    // Expansion game + expansion client -> flips 0 -> 1
    applyWire(world, pkt0x01(true))
    applyWire(world, new Uint8Array([0x97]))
    expect(world.self.weaponSet).toBe(1)

    // Classic game (0x01 expansion=0 -> [0x6FBC9854]=0) -> 0x97 is blocked (stays 1)
    applyWire(world, pkt0x01(false))
    applyWire(world, new Uint8Array([0x97]))
    expect(world.self.weaponSet).toBe(1)

    // Sibling synthetic item-less action 0x17 is also blocked in Classic
    const synthSwap: ServerEvent = { type: 'ItemEvent', action: 0x17, container: 'equipment' }
    world.apply(synthSwap)
    expect(world.self.weaponSet).toBe(1)

    // Classic client (Fog.#10227 = 0) even with expansion game -> blocked
    applyWire(world, pkt0x01(true))
    world.clientExpansion = false
    applyWire(world, new Uint8Array([0x97]))
    expect(world.self.weaponSet).toBe(1)

    // Re-enable both -> flips 1 -> 0
    world.clientExpansion = true
    applyWire(world, new Uint8Array([0x97]))
    expect(world.self.weaponSet).toBe(0)

    // Classic from start stays stuck at 0
    applyWire(world, pkt0x01(false))
    applyWire(world, new Uint8Array([0x97]))
    expect(world.self.weaponSet).toBe(0)

    // reset() restores both guards to true and weaponSet to 0
    world.clientExpansion = false
    world.reset()
    expect(world.clientExpansion).toBe(true)
    expect(world.expansion).toBe(true)
    expect(world.self.weaponSet).toBe(0)
  })
})
