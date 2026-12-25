import { describe, expect, it } from 'vitest'
import {
  BitWriter,
  ProtocolError,
  decodeD2gsItemPacket,
  encodeD2gsItemPacket,
  type ItemData,
} from '../../src/netproto/index.ts'
import { getDefault113cItemDataTables } from '../../src/netproto/d2gs/tables/item-tables-113c.ts'
import { ClientWorld } from '../../src/client/world/client-world.ts'
import { ClientUnit } from '../../src/client/world/client-unit.ts'
import { recalcUnitEquipment0x6FB32FE0 } from '../../src/client/world/world-event-applier.ts'
import {
  applyClientMonsterChangeClassOverlays113c,
  applyClientMonsterInitOverlays113c,
  initClientMonsterSpecialTrajectory0x6FB570C0,
} from '../../src/client/world/monster-overlays-113c.ts'
import { runObjectClientFn113c } from '../../src/client/world/object-client-fn-113c.ts'
import {
  applyDoorSetMode0x6FAD5040,
  tickDoorAnim0x6FAD5400,
  tickObjectAnimWithEffects113c,
} from '../../src/client/world/object-light.ts'
import {
  checkCainGibbetSound0x6FAD3803,
  updateObjectModeSound113c,
} from '../../src/client/world/object-sound-113c.ts'
import { resolveShrineOperateSoundId113c } from '../../src/client/world/shrine-operate-fx-113c.ts'
import {
  dispatchMonUniqueEvent113c,
  dispatchMonUniqueQuestComplete0x6FAD0FB0,
} from '../../src/client/world/world-quest-fx.ts'
import { resolveSuicideExplodeMissileKeys } from '../../src/common/units/monster-death-fx.ts'
import { getObjectsTxtRecord113c } from '../../src/common/world/objects-txt-113c.ts'
import { RemoteEntityInterpolator } from '../../src/client/motion/interpolate.ts'
import { LocalMovementPredictor } from '../../src/common/path/movement-predictor.ts'
import { NpcMotion } from '../../src/client/motion/npc-motion.ts'
import { aggregateUnit } from '../../src/client/ui-model/stat-engine.ts'
import { StatList } from '../../src/client/world/stat-list.ts'
import {
  busyGate113c,
  monsterHasInteractFlag113c,
  skillHasAttackNoMana113c,
} from '../../src/client/input/click-rules-113c.ts'
import { CommandMapper } from '../../src/client/input/command-mapper.ts'
import { AudioRuntime113c } from '../../src/client/audio/audio-runtime-113c.ts'
import {
  FOOTSTEP_MATERIAL_OFFSET_113C,
  computeFootstepDebounceTicks113c,
  decodeDt1TileFootstepMaterial0x6FAD1E80,
  isMonsterFootstepMode113c,
  resolveFootstepSoundId113c,
  resolvePlayerFootstepSoundId113c,
  resolveSndUnitIdentity113c,
} from '../../src/client/audio/footstep-113c.ts'
import {
  QUEST_STINGER_SCHEDULE_0x6FAF5570,
  resolve0x2CPlaySound113c,
  resolveBlockSoundId113c,
  resolveHitClassSoundIds113c,
} from '../../src/client/audio/d2gs-play-sound-113c.ts'
import { rollEventDelayTicks113c } from '../../src/client/audio/sound-environ-113c.ts'
import { lookupLevelViewFloorMaterialFlags113c, type LevelView } from '../../src/client/map/level-view.ts'
import { drainWorldSoundRequests } from '../../src/client/session/session-event-processor.ts'
import { buildSceneDrawables } from '../../src/client/view/unit-drawables.ts'

function makeTestItem(overrides: Partial<ItemData> & { id: number; code: string }): ItemData {
  const { id, code, ...rest } = overrides
  return {
    id,
    itemId: rest.itemId ?? id,
    opcode: rest.opcode ?? 0x9c,
    action: rest.action ?? 0x04,
    category: rest.category ?? 0,
    code,
    rawCode: rest.rawCode ?? code.padEnd(4, ' '),
    version: rest.version ?? 101,
    location: rest.location ?? 1,
    container: rest.container ?? 'inventory',
    bodyLoc: rest.bodyLoc ?? 0,
    equippedSlot: rest.equippedSlot ?? rest.bodyLoc ?? 0,
    gridX: rest.gridX ?? rest.x ?? 0,
    gridY: rest.gridY ?? rest.y ?? 0,
    worldX: rest.worldX ?? rest.x ?? 0,
    worldY: rest.worldY ?? rest.y ?? 0,
    x: rest.x ?? 0,
    y: rest.y ?? 0,
    storePage: rest.storePage ?? 0,
    storagePage: rest.storagePage ?? rest.storePage ?? 0,
    flags: rest.flags ?? 0x00000010,
    rawFlags: rest.rawFlags ?? rest.flags ?? 0x00000010,
    identified: rest.identified ?? true,
    compact: rest.compact ?? false,
    simple: rest.simple ?? false,
    ethereal: rest.ethereal ?? false,
    socketed: rest.socketed ?? false,
    runeword: rest.runeword ?? false,
    personalized: rest.personalized ?? false,
    isEar: rest.isEar ?? false,
    newItem: rest.newItem ?? false,
    starterItem: rest.starterItem ?? false,
    broken: rest.broken ?? false,
    inSocket: rest.inSocket ?? false,
    equipped: rest.equipped ?? false,
    socketedChildCount: rest.socketedChildCount ?? 0,
    usedSockets: rest.usedSockets ?? 0,
    totalSockets: rest.totalSockets ?? 0,
    invWidth: rest.invWidth ?? 1,
    invHeight: rest.invHeight ?? 1,
    quality: rest.quality ?? 2,
    ilvl: rest.ilvl ?? 1,
    stats: rest.stats ?? [],
    setBonusStats: rest.setBonusStats ?? [],
    runewordStats: rest.runewordStats ?? [],
    ...rest,
  }
}

describe('Phase 2 Client Stage 1 P1 cleanup — #2169 UnitCore / Targeting / Assign / Remove / Reassign', () => {
  it('0x6FB551F0 / 0x6FB55B90: strictly separates TargetPet (own roster pet) from TargetAlly (same party)', () => {
    const world = new ClientWorld()
    world.apply({ type: 'LoadAct', act: 0, mapSeed: 0x1234, areaId: 2 })
    world.apply({
      type: 'UnitAssign',
      source: 0x59,
      isSelf: true,
      unit: { unitType: 'player', id: 10, classId: 2, name: 'Necro', x: 100, y: 100, mode: 1 },
    })
    world.apply({
      type: 'UnitAssign',
      source: 0x59,
      unit: { unitType: 'player', id: 20, classId: 1, name: 'Sorc', x: 105, y: 100, mode: 1 },
    })
    world.apply({
      type: 'UnitAssign',
      source: 0xac,
      unit: { unitType: 'monster', id: 300, classId: 363, x: 102, y: 100, mode: 1, lifePct: 128 },
    })
    world.apply({
      type: 'UnitAssign',
      source: 0xac,
      unit: { unitType: 'monster', id: 301, classId: 363, x: 104, y: 100, mode: 1, lifePct: 128 },
    })
    world.apply({
      type: 'Merc',
      kind: 'assign',
      isSummonAction: true,
      summonAction: 1,
      petType: 3,
      classId: 363,
      mercId: 300,
      ownerId: 10,
    } as any)
    world.apply({
      type: 'Merc',
      kind: 'assign',
      isSummonAction: true,
      summonAction: 1,
      petType: 3,
      classId: 363,
      mercId: 301,
      ownerId: 20,
    } as any)

    const mapper = new CommandMapper({ world })
    const ownPet = world.getUnit('monster', 300)!
    const otherPet = world.getUnit('monster', 301)!
    const remotePlayer = world.getUnit('player', 20)!

    // Unsummon (#3) has TargetPet=1, TargetAlly=0
    expect(mapper.isSkillTargetOwnedPet113c(ownPet, 3)).toBe(true)
    expect(mapper.isSkillTargetOwnedPet113c(otherPet, 3)).toBe(false)
    expect(mapper.isSkillTargetOwnedPet113c(remotePlayer, 3)).toBe(false)

    // Enchant (#52) has TargetAlly=1: unpartied remote player & their pet are rejected until same partyId != 0xFFFF
    expect(mapper.isSkillTargetAlliedUnit113c(remotePlayer, 52)).toBe(false)
    expect(mapper.isSkillTargetAlliedUnit113c(otherPet, 52)).toBe(false)
    world.apply({ type: 'Party', source: 0x5b, unitId: 10, charClass: 2, charName: 'Necro', partyId: 7 } as any)
    world.apply({ type: 'Party', source: 0x5b, unitId: 20, charClass: 1, charName: 'Sorc', partyId: 7 } as any)
    expect(mapper.isSkillTargetAlliedUnit113c(remotePlayer, 52)).toBe(true)
    expect(mapper.isSkillTargetAlliedUnit113c(otherPet, 52)).toBe(true)
  })

  it('0x6FB55440: ClientUnit.dead checks UNITFLAG_DEAD (0x10000) across all types and ignores lifePct<=0 on living monster modes', () => {
    const mon = new ClientUnit({ unitType: 'monster', id: 50, classId: 1, x: 10, y: 10, mode: 1, lifePct: 0 })
    expect(mon.dead).toBe(false)
    mon.flags = 0x10000
    expect(mon.dead).toBe(true)
    mon.flags = 0
    mon.mode = 12
    expect(mon.dead).toBe(true)

    const plr = new ClientUnit({ unitType: 'player', id: 1, classId: 0, x: 10, y: 10, mode: 1 })
    expect(plr.dead).toBe(false)
    plr.flags = 0x10000
    expect(plr.dead).toBe(true)
  })

  it('0x6FB562A0: player corpse selectability requires own corpse or loot-permit bit 0x01', () => {
    const world = new ClientWorld()
    world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 1 })
    world.apply({
      type: 'UnitAssign',
      source: 0x59,
      isSelf: true,
      unit: { unitType: 'player', id: 10, classId: 0, name: 'Self', x: 50, y: 50, mode: 5 },
    })
    world.apply({
      type: 'UnitAssign',
      source: 0x59,
      unit: { unitType: 'player', id: 20, classId: 1, name: 'Other', x: 52, y: 50, mode: 17 },
    })
    const mapper = new CommandMapper({ world })
    const otherCorpse = world.getUnit('player', 20)!
    expect(mapper.isPlayerCorpseSelectable113c(otherCorpse)).toBe(false)
    // Add roster entry for player 20 and grant loot permit (0x01) from player 20 -> player 10
    world.apply({ type: 'Party', source: 0x5b, unitId: 20, charClass: 1, charName: 'Other', partyId: 0xffff } as any)
    world.apply({ type: 'Party', source: 0x8c, unitId: 20, otherId: 10, relation: 0x01 } as any)
    expect(mapper.isPlayerCorpseSelectable113c(otherCorpse)).toBe(true)
    // Own corpse (different corpse GUID mapped via 0x74 to selfId=10) is always selectable
    const ownCorpse = new ClientUnit({ unitType: 'player', id: 101, classId: 0, name: 'Self', x: 50, y: 50, mode: 17 })
    world.apply({ type: 'CorpseAssign', ownerId: 10, corpseId: 101, assign: true } as any)
    expect(mapper.isPlayerCorpseSelectable113c(ownCorpse)).toBe(true)
  })

  it('0x6FB56EF0 / 0x6FB570C0 / 0x6FB57400 / 0x6FB575C0 / 0x6FB57780 / 0x6FB57E20: unit lifecycle parity', () => {
    const world = new ClientWorld()
    world.apply({ type: 'LoadAct', act: 0, mapSeed: 0x55, areaId: 2 })
    world.apply({
      type: 'UnitAssign',
      source: 0x59,
      isSelf: true,
      unit: { unitType: 'player', id: 1, classId: 3, name: 'Pal', x: 100, y: 100, mode: 1 },
    })

    // 0x6FB570C0: 3D trajectories on boneprison1 (340), izualghost (406), tyrael3 (521)
    const bp = new ClientUnit({ unitType: 'monster', id: 400, classId: 340, x: 101, y: 101, mode: 1 })
    initClientMonsterSpecialTrajectory0x6FB570C0(bp)
    expect(bp.trajectory3d).toMatchObject({ x: -32 << 11, y: -32 << 11, z: 0 })

    const iz = new ClientUnit({ unitType: 'monster', id: 401, classId: 406, x: 101, y: 101, mode: 1 })
    initClientMonsterSpecialTrajectory0x6FB570C0(iz)
    expect(iz.trajectory3d).toMatchObject({ z: -55 << 11, vz: 0x800, tz: 0x32 })
    expect(iz.flags & 0x20).toBe(0x20)

    const ty = new ClientUnit({ unitType: 'monster', id: 402, classId: 521, x: 101, y: 101, mode: 1 })
    const tyRes = initClientMonsterSpecialTrajectory0x6FB570C0(ty)
    expect(tyRes.syncTyraelRoomMissile).toBe(true)
    expect(ty.trajectory3d).toMatchObject({ z: 0x96000, vz: -0x1000, tz: 5 })

    // 0x6FAFD610: ice_cage (#227) attaches as static hold (frame 0 forever, loop=false, staticHold=true)
    const anya = new ClientUnit({ unitType: 'monster', id: 403, classId: 526, x: 102, y: 102, mode: 1 })
    applyClientMonsterChangeClassOverlays113c(anya, 527, () => 99)
    expect(anya.overlays.some((o) => o.token === 'ice_cage' && o.loop === false && o.staticHold === true)).toBe(true)

    // 0x6FB570C0: runs unconditionally even on mode 0
    const meph = new ClientUnit({ unitType: 'monster', id: 404, classId: 242, x: 103, y: 103, mode: 0, lifePct: 0 })
    applyClientMonsterInitOverlays113c(meph, () => 100)
    expect(meph.overlays.some((o) => o.token === 'mephisto')).toBe(true)

    // 0x6FB57400 + 0x6FB575C0: sparkly chest multigleam, orifice horadric_light, portalAreaId on 0x51
    world.apply({
      type: 'UnitAssign',
      source: 0x51,
      unit: { unitType: 'object', id: 500, classId: 354, x: 105, y: 105, mode: 0, interactType: 0 },
    })
    const chest = world.getUnit('object', 500)!
    expect(chest.overlays.some((o) => o.token === 'multigleam')).toBe(true)
    expect(chest.flagsEx & 0x2000000).toBe(0x2000000)

    world.apply({
      type: 'UnitAssign',
      source: 0x51,
      unit: { unitType: 'object', id: 501, classId: 152, x: 106, y: 106, mode: 0, interactType: 0 },
    })
    expect(world.getUnit('object', 501)!.overlays.some((o) => o.token === 'horadric_light')).toBe(true)

    world.apply({
      type: 'UnitAssign',
      source: 0x51,
      unit: { unitType: 'object', id: 502, classId: 59, x: 107, y: 107, mode: 2, interactType: 37 },
    })
    expect(world.getUnit('object', 502)!.portalAreaId).toBe(37)

    // 0x6FB57780: 0x7A precedes 0xAC -> necroskeleton (363) resolves friendly paletteIndex=1
    world.apply({
      type: 'Merc',
      kind: 'assign',
      isSummonAction: true,
      summonAction: 1,
      petType: 3,
      classId: 363,
      mercId: 600,
      ownerId: 1,
    } as any)
    world.apply({
      type: 'UnitAssign',
      source: 0xac,
      unit: { unitType: 'monster', id: 600, classId: 363, x: 101, y: 101, mode: 1, lifePct: 128 },
    })
    const skel = world.getUnit('monster', 600)!
    expect(skel.ownerId).toBe(1)
    expect(skel.paletteIndex).toBe(1)
    expect(skel.basePaletteIndex).toBe(1)

    // 0x6FB57E20: UnitReassign neutral refresh only touches mode 1/5 (preserves mode 10 cast)
    const selfPlayer = world.getUnit('player', 1)!
    selfPlayer.mode = 10
    world.apply({ type: 'UnitReassign', unitType: 0, id: 1, at: { x: 110, y: 110 }, areaId: 1, snap: true })
    expect(selfPlayer.mode).toBe(10)
    selfPlayer.mode = 1
    world.apply({ type: 'UnitReassign', unitType: 0, id: 1, at: { x: 112, y: 112 }, areaId: 1, snap: true })
    expect(selfPlayer.mode).toBe(5)

    // 0x6FB56EF0: removing self player detaches controlled unit & emits unit-loop-stop
    world.drainWorldSoundRequests()
    world.apply({ type: 'UnitRemove', unitType: 0, id: 1 })
    expect(world.selfId).toBe(0)
    expect(world.drainWorldSoundRequests().some((s) => s.kind === 'unit-loop-stop' && s.unit?.id === 1)).toBe(true)

    // 0x6FB57400 (Gate 2 A-I1): unit.act preserves 0-based world.act when spawnArea === 0 (no off-by-one)
    const act3World = new ClientWorld()
    act3World.apply({ type: 'LoadAct', act: 2, mapSeed: 0x77, areaId: 0 })
    act3World.apply({
      type: 'UnitAssign',
      source: 0xac,
      unit: { unitType: 'monster', id: 701, classId: 1, x: 0, y: 0, mode: 1, lifePct: 128 },
    })
    expect(act3World.getUnit('monster', 701)?.act).toBe(2)
    act3World.apply({ type: 'LoadAct', act: 2, mapSeed: 0x77, areaId: 75 })
    act3World.apply({
      type: 'UnitAssign',
      source: 0xac,
      unit: { unitType: 'monster', id: 702, classId: 1, x: 10, y: 10, mode: 1, lifePct: 128 },
    })
    expect(act3World.getUnit('monster', 702)?.act).toBe(2)
  })
})

describe('Phase 2 Client Stage 1 P1 cleanup — #2170 Item Bitstream, StatEngine, Inventory & Recalc', () => {
  it('0x6FD7C470: strips transient flags 0x02080000, sets compact ilvl/quality, clamps sockets, adds stat 326 on stat 57', () => {
    const tables = getDefault113cItemDataTables()
    const compactWire = encodeD2gsItemPacket(
      makeTestItem({
        opcode: 0x9c,
        action: 0x00,
        id: 7001,
        code: 'hp1 ',
        location: 3,
        x: 50,
        y: 50,
        flags: 0x00280010, // compact + transient 0x00080000
        rawFlags: 0x00280010,
        compact: true,
        identified: true,
      }),
      tables,
    )
    const decodedCompact = decodeD2gsItemPacket(compactWire, tables)
    expect(decodedCompact.flags & 0x02080000).toBe(0)
    expect(decodedCompact.ilvl).toBe(1)
    expect(decodedCompact.quality).toBe(2)

    const poisonWire = encodeD2gsItemPacket(
      makeTestItem({
        opcode: 0x9c,
        action: 0x04,
        id: 7002,
        code: 'ssd ',
        location: 0,
        storePage: 1,
        x: 0,
        y: 0,
        flags: 0x00000810, // socketed + identified
        rawFlags: 0x00000810,
        compact: false,
        identified: true,
        socketed: true,
        quality: 2,
        ilvl: 20,
        totalSockets: 7, // exceeds max(6, 1x3=3) -> must clamp to 3
        stats: [{ statId: 57, param: 0, value: 40 }],
      }),
      tables,
    )
    const decodedPoison = decodeD2gsItemPacket(poisonWire, tables)
    expect(decodedPoison.totalSockets).toBeLessThanOrEqual(3)
    expect(decodedPoison.poisonCount).toBe(1)

    // 0x6FD7C470 (Gate 2 A-I5 / A-M1): '0sc' 5-bit read, duplicate consecutive statId=0, statId >= 359, unknown base socket cap=6
    const scroll0Wire = encodeD2gsItemPacket(
      makeTestItem({
        opcode: 0x9c,
        action: 0x04,
        id: 7003,
        code: '0sc ',
        location: 0,
        storePage: 1,
        x: 1,
        y: 0,
        flags: 0x00000010,
        rawFlags: 0x00000010,
        compact: false,
        identified: true,
        quality: 2,
        ilvl: 1,
        tomeData: 19,
      }),
      tables,
    )
    const decoded0sc = decodeD2gsItemPacket(scroll0Wire, tables)
    expect(decoded0sc.code).toBe('0sc')
    expect(decoded0sc.tomeData).toBe(19)
    expect(decoded0sc.magicSuffixId).toBe(19)

    // Unknown baseEntry socket cap defaults to 6 (not 1)
    const unkSockWire = encodeD2gsItemPacket(
      makeTestItem({
        opcode: 0x9c,
        action: 0x04,
        id: 7004,
        code: 'zzzz',
        location: 0,
        storePage: 1,
        flags: 0x00000810,
        rawFlags: 0x00000810,
        compact: false,
        identified: true,
        socketed: true,
        quality: 2,
        ilvl: 20,
        totalSockets: 5,
      }),
      tables,
    )
    expect(decodeD2gsItemPacket(unkSockWire, tables).totalSockets).toBe(5)

    // Build raw network extended item bitstream (108-bit header, no save-only hasRealmData bit)
    const buildExtendedItemWithRawStats = (writeStatsFn: (w: BitWriter) => void): Uint8Array => {
      const w = new BitWriter()
      w.writeBits(0x00000010, 32) // flags: identified, extended
      w.writeBits(101, 8) // version
      w.writeBits(0, 2) // unknown
      w.writeBits(0, 3) // location=0 (stored)
      w.writeBits(0, 4) // bodyLoc
      w.writeBits(0, 4) // x
      w.writeBits(0, 4) // y
      w.writeBits(1, 3) // storePage=1 (inventory)
      for (const ch of 'rin ') w.writeBits(ch.charCodeAt(0), 8)
      w.writeBits(0, 3) // usedSockets
      w.writeBits(1, 7) // ilvl
      w.writeBits(2, 4) // quality=normal
      w.writeBits(0, 1) // hasMultiGfx
      w.writeBits(0, 1) // hasAutoAffix
      writeStatsFn(w)
      const body = w.toUint8Array()
      const pkt = new Uint8Array(8 + body.length)
      pkt[0] = 0x9c
      pkt[1] = 0x04
      pkt[2] = pkt.length
      pkt[3] = 0
      pkt[4] = 0x77
      pkt.set(body, 8)
      return pkt
    }
    // Positive control: exact network header + 0x1FF terminator decodes cleanly
    const validCtrlPkt = buildExtendedItemWithRawStats((w) => {
      w.writeBits(0x1ff, 9)
    })
    expect(decodeD2gsItemPacket(validCtrlPkt, tables).code).toBe('rin')

    const dupStat0Pkt = buildExtendedItemWithRawStats((w) => {
      w.writeBits(0, 9) // statId = 0
      w.writeBits(10, 8) // saveBits=8 for stat 0 (strength)
      w.writeBits(0, 9) // duplicate consecutive statId = 0!
      w.writeBits(10, 8)
      w.writeBits(0x1ff, 9)
    })
    expect(() => decodeD2gsItemPacket(dupStat0Pkt, tables)).toThrow(/Duplicate consecutive statId=0/)

    const oobStatPkt = buildExtendedItemWithRawStats((w) => {
      w.writeBits(400, 9) // statId = 400 >= 359!
      w.writeBits(0x1ff, 9)
    })
    expect(() => decodeD2gsItemPacket(oobStatPkt, tables)).toThrow(/Invalid item statId=400/)
  })

  it('0x6FD7C470 & 0x6FB31FF0: low-quality weapon damage *3/4 floor, dual-wield exclusion & undefined armor defense -> base 0', () => {
    const containers = new ClientWorld().containers
    const lowQualSword = makeTestItem({
      id: 8001,
      code: 'ssd', // Short Sword (2-7 base dmg)
      location: 1,
      bodyLoc: 4,
      quality: 1, // low quality -> trunc(2*3/4)=1, trunc(7*3/4)=5
    })
    const offhandSword = makeTestItem({
      id: 8002,
      code: 'ssd',
      location: 1,
      bodyLoc: 5,
      quality: 2,
      stats: [
        { statId: 21, param: 0, value: 50 }, // item_mindamage (damage-related -> excluded from secondary dual-wield!)
        { statId: 0, param: 0, value: 10 }, // strength (non-damage -> included!)
      ],
    })
    const undefDefArmor = makeTestItem({
      id: 8003,
      code: 'qui', // Quilted Armor with missing wire defense -> must yield base 0 without throwing StatEngineDataError
      location: 1,
      bodyLoc: 3,
      quality: 2,
      defense: undefined,
    })
    containers.applyItemEvent(0x06, lowQualSword, 'equipment', 1)
    containers.applyItemEvent(0x06, offhandSword, 'equipment', 1)
    containers.applyItemEvent(0x06, undefDefArmor, 'equipment', 1)
    const stats = new StatList()
    stats.set(0, 50)
    stats.set(2, 50)
    stats.set(12, 10)
    const agg = aggregateUnit({
      kind: 'player',
      stats,
      level: 10,
      activeStates: new Set<number>(),
      classId: 4, // Barbarian
      hardSkillLevels: new Map<number, number>(),
      containers,
    })
    expect(agg.equipment.find((e) => e.bodyLoc === 5)?.isSecondaryDualWieldWeapon).toBe(true)
    expect(agg.flatSum(0, 0, ['item'])).toBeGreaterThanOrEqual(10)
    // Primary low-quality short sword min damage is floor(2 * 3 / 4) = 1; secondary weapon +50 min damage is excluded.
    expect(agg.flatSum(21, 0, ['item'])).toBe(1)
    expect(agg.flatSum(31, 0, ['item'])).toBe(0)
  })

  it('0x6FB32FE0 / 0x6FB31B90 / 0x6FB32320..0x6FB369E0: Pass 0/5 vitals & (skill,ownerGUID) restore + all #2170 action handlers', () => {
    const world = new ClientWorld()
    world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 1 })
    world.apply({
      type: 'UnitAssign',
      source: 0x59,
      isSelf: true,
      unit: { unitType: 'player', id: 1, classId: 4, name: 'Barb', x: 50, y: 50, mode: 5 },
    })
    const selfUnit = world.getUnit('player', 1)!
    // Pass 0 / Pass 5 (Gate 2 A-I5): populate world.self.stats (6/8/10) AND item-granted (leftSkill/rightSkill, ownerGUID)
    world.self.stats.set(0, 100)
    world.self.stats.set(2, 100)
    world.self.stats.set(12, 50)
    world.self.stats.set(6, 50 << 8)
    world.self.stats.set(8, 25 << 8)
    world.self.stats.set(10, 40 << 8)
    world.containers.applyItemEvent(
      0x06,
      makeTestItem({ id: 9000, code: 'ssd', location: 1, bodyLoc: 4, ownerType: 0, ownerId: 1 }),
      'equipment',
      1,
    )
    world.self.leftSkill = 54
    world.self.leftSkillItemId = 9000
    world.self.rightSkill = 54
    world.self.rightSkillItemId = 9000
    recalcUnitEquipment0x6FB32FE0(world as any, selfUnit)
    expect(world.self.stats.get(6)).toBe(50 << 8)
    expect(world.self.stats.get(8)).toBe(25 << 8)
    expect(world.self.stats.get(10)).toBe(40 << 8)
    expect(world.self.leftSkill).toBe(54)
    expect(world.self.leftSkillItemId).toBe(9000)
    // Unequipping item 9000 causes Pass 5 to clear stale item-skill ownerGUID and fall back cleanly
    world.containers.applyItemEvent(
      0x08,
      makeTestItem({ id: 9000, action: 0x08, code: 'ssd', location: 4, bodyLoc: 4, ownerType: 0, ownerId: 1 }),
      'cursor',
      1,
    )
    recalcUnitEquipment0x6FB32FE0(world as any, selfUnit)
    expect(world.self.leftSkillItemId).toBeUndefined()
    expect(world.self.leftSkill).toBe(0)

    // 0x6FB32320: 0x9C action 0x0A detaches cursor without freeing cursor item/sockets & replaces stale affixes
    world.containers.applyItemEvent(
      0x12,
      makeTestItem({ id: 9100, action: 0x12, code: 'ssd', location: 4, container: 'cursor' }),
      'cursor',
      1,
    )
    world.containers.applyItemEvent(
      0x13,
      makeTestItem({ id: 9101, opcode: 0x9d, action: 0x13, code: 'r01', ownerType: 4, ownerId: 9100, location: 6, container: 'socket', inSocket: true }),
      'socket',
      1,
    )
    world.containers.applyItemEvent(
      0x04,
      makeTestItem({ id: 9102, action: 0x04, code: 'rin', location: 0, storePage: 1, magicPrefixId: 42, stats: [{ statId: 0, param: 0, value: 9 }] }),
      'inventory',
      1,
    )
    world.apply({
      type: 'ItemEvent',
      action: 0x0a,
      container: 'inventory',
      item: makeTestItem({ id: 9102, action: 0x0a, code: 'rin', location: 0, storePage: 1, stats: [] }),
    })
    expect(world.containers.cursor).toBeNull()
    expect(world.containers.allById.has(9100)).toBe(true)
    expect(world.containers.sockets.get(9100)?.length).toBe(1)
    expect(world.containers.inventory.get(9102)?.magicPrefixId).toBeUndefined()
    expect(world.containers.inventory.get(9102)?.stats).toEqual([])

    // 0x6FB32C60: 0x9C action 0x0F RemoveFromBelt requires belt membership & branches on IFLAG_DELETED (0x20)
    world.containers.applyItemEvent(0x0e, makeTestItem({ id: 9110, action: 0x0e, code: 'hp1', location: 2, x: 0, container: 'belt' }), 'belt', 1)
    world.containers.applyItemEvent(0x0e, makeTestItem({ id: 9111, action: 0x0e, code: 'mp1', location: 2, x: 1, container: 'belt' }), 'belt', 1)
    // Without 0x20 -> moves from belt to cursor
    world.containers.applyItemEvent(0x0f, makeTestItem({ id: 9110, action: 0x0f, code: 'hp1', location: 2, rawFlags: 0x10 }), 'belt', 1)
    expect(world.containers.belt.has(9110)).toBe(false)
    expect(world.containers.cursor?.id).toBe(9110)
    // With 0x20 -> deletes from belt and does NOT move to cursor
    world.containers.applyItemEvent(0x0f, makeTestItem({ id: 9111, action: 0x0f, code: 'mp1', location: 2, rawFlags: 0x20 }), 'belt', 1)
    expect(world.containers.belt.has(9111)).toBe(false)
    expect(world.containers.allById.has(9111)).toBe(false)
    expect(world.containers.cursor?.id).toBe(9110)

    // 0x6FB32E10: 0x9C action 0x10 SwapInBelt branches on existing mode (belt->cursor vs cursor->belt) & no-ops on unknown ID
    // (0x0E PutInBelt unconditionally detaches cursor per 0x6FB33C33, so seed belt 9120 then put 9110 on cursor)
    world.containers.applyItemEvent(0x0e, makeTestItem({ id: 9120, action: 0x0e, code: 'hp1', location: 2, x: 2, container: 'belt' }), 'belt', 1)
    world.containers.applyItemEvent(0x12, makeTestItem({ id: 9110, action: 0x12, code: 'hp1', location: 4, container: 'cursor' }), 'cursor', 1)
    world.containers.applyItemEvent(0x10, makeTestItem({ id: 99999, action: 0x10, code: 'hp1', location: 2, x: 2 }), 'belt', 1)
    expect(world.containers.allById.has(99999)).toBe(false)
    // Existing cursor (9110) -> belt
    world.containers.applyItemEvent(0x10, makeTestItem({ id: 9110, action: 0x10, code: 'hp1', location: 2, x: 0 }), 'belt', 1)
    expect(world.containers.belt.has(9110)).toBe(true)
    // Existing belt (9120) -> cursor
    world.containers.applyItemEvent(0x10, makeTestItem({ id: 9120, action: 0x10, code: 'hp1', location: 2, x: 2 }), 'belt', 1)
    expect(world.containers.belt.has(9120)).toBe(false)
    expect(world.containers.cursor?.id).toBe(9120)

    // 0x6FB33D00 / 0x6FB35AA0: 0x9C action 0x0D SwapInContainer (unknown no-op, container->cursor, cursor->container)
    world.containers.applyItemEvent(0x04, makeTestItem({ id: 9130, action: 0x04, code: 'rin', location: 0, storePage: 1, x: 2, y: 0 }), 'inventory', 1)
    world.containers.applyItemEvent(0x12, makeTestItem({ id: 9125, action: 0x12, code: 'hp1', location: 4, container: 'cursor' }), 'cursor', 1)
    world.containers.applyItemEvent(0x0d, makeTestItem({ id: 99998, action: 0x0d, code: 'rin', location: 0, storePage: 1 }), 'inventory', 1)
    expect(world.containers.allById.has(99998)).toBe(false)
    // Existing cursor (9125) -> inventory (without clearing cursor per 0x6FB33EC0)
    world.containers.applyItemEvent(0x0d, makeTestItem({ id: 9125, action: 0x0d, code: 'hp1', location: 0, storePage: 1, x: 3, y: 0 }), 'inventory', 1)
    expect(world.containers.inventory.has(9125)).toBe(true)
    // Existing inventory (9130) -> cursor
    world.containers.applyItemEvent(0x0d, makeTestItem({ id: 9130, action: 0x0d, code: 'rin', location: 0, storePage: 1, x: 2, y: 0 }), 'inventory', 1)
    expect(world.containers.inventory.has(9130)).toBe(false)
    expect(world.containers.cursor?.id).toBe(9130)

    // Authentic v1.13c FIFO order (D2Game.dll 0x6FCF7300 -> #10050): target container item arrives
    // FIRST (moving onto cursor via #10466), then the displaced cursor item arrives SECOND (still
    // mode 4 / container === 'cursor' in allById per D2Client.dll 0x6FB35AA0..0x6FB35B24).
    const swapPages: ReadonlyArray<{
      readonly container: 'inventory' | 'stash' | 'cube' | 'tradeSelf'
      readonly storePage: number
      readonly invPage: number
      readonly targetId: number
      readonly cursorId: number
      readonly map: ReadonlyMap<number, ItemData>
    }> = [
      { container: 'inventory', storePage: 1, invPage: 0, targetId: 9131, cursorId: 9132, map: world.containers.inventory },
      { container: 'tradeSelf', storePage: 3, invPage: 2, targetId: 9133, cursorId: 9134, map: world.containers.tradeSelf },
      { container: 'cube', storePage: 4, invPage: 3, targetId: 9135, cursorId: 9136, map: world.containers.cube },
      { container: 'stash', storePage: 5, invPage: 4, targetId: 9137, cursorId: 9138, map: world.containers.stash },
    ]
    for (const pg of swapPages) {
      world.containers.applyItemEvent(
        0x04,
        makeTestItem({ id: pg.targetId, action: 0x04, code: 'hp1', location: 0, storePage: pg.storePage, invPage: pg.invPage, x: 1, y: 2, gridX: 1, gridY: 2 }),
        pg.container,
        1,
      )
      world.containers.applyItemEvent(
        0x12,
        makeTestItem({ id: pg.cursorId, action: 0x12, code: 'rvs', location: 4, container: 'cursor' }),
        'cursor',
        1,
      )
      // 1st packet: container target -> cursor (displaces pg.cursorId from this.cursor, keeping it in allById as 'cursor')
      world.containers.applyItemEvent(
        0x0d,
        makeTestItem({ id: pg.targetId, action: 0x0d, code: 'hp1', location: 4, storePage: 0, x: 1, y: 2, gridX: 1, gridY: 2 }),
        'cursor',
        1,
      )
      // 2nd packet: displaced cursor item -> container
      world.containers.applyItemEvent(
        0x0d,
        makeTestItem({ id: pg.cursorId, action: 0x0d, code: 'rvs', location: 0, storePage: pg.storePage, invPage: pg.invPage, x: 1, y: 2, gridX: 1, gridY: 2 }),
        pg.container,
        1,
      )
      expect(world.containers.cursor?.id).toBe(pg.targetId)
      expect(pg.map.has(pg.targetId)).toBe(false)
      expect(pg.map.get(pg.cursorId)?.gridX).toBe(1)
      expect(pg.map.get(pg.cursorId)?.gridY).toBe(2)
    }

    // Authentic v1.13c FIFO order (D2Game.dll 0x6FCF5A00 -> #10050) for 0x9C action 0x10 SwapInBelt:
    // belt target arrives FIRST (moving onto cursor), displaced cursor item arrives SECOND -> belt slot.
    world.containers.applyItemEvent(
      0x0e,
      makeTestItem({ id: 9139, action: 0x0e, code: 'hp1', location: 2, x: 1, gridX: 1, container: 'belt' }),
      'belt',
      1,
    )
    world.containers.applyItemEvent(
      0x12,
      makeTestItem({ id: 9143, action: 0x12, code: 'mp1', location: 4, container: 'cursor' }),
      'cursor',
      1,
    )
    world.containers.applyItemEvent(
      0x10,
      makeTestItem({ id: 9139, action: 0x10, code: 'hp1', location: 4, x: 1, gridX: 1 }),
      'cursor',
      1,
    )
    world.containers.applyItemEvent(
      0x10,
      makeTestItem({ id: 9143, action: 0x10, code: 'mp1', location: 2, x: 1, gridX: 1 }),
      'belt',
      1,
    )
    expect(world.containers.cursor?.id).toBe(9139)
    expect(world.containers.belt.has(9139)).toBe(false)
    expect(world.containers.belt.get(9143)?.gridX).toBe(1)
    expect(world.containers.beltBySlot.get(1)?.id).toBe(9143)
    // Non-cursor/non-belt item (9132 in inventory) still no-ops on 0x10, and belt item (9143) still no-ops on 0x0D
    world.containers.applyItemEvent(0x10, makeTestItem({ id: 9132, action: 0x10, code: 'rvs', location: 2, x: 3 }), 'belt', 1)
    expect(world.containers.belt.has(9132)).toBe(false)
    expect(world.containers.inventory.has(9132)).toBe(true)
    world.containers.applyItemEvent(0x0d, makeTestItem({ id: 9143, action: 0x0d, code: 'mp1', location: 0, storePage: 1, x: 5, y: 0 }), 'inventory', 1)
    expect(world.containers.inventory.has(9143)).toBe(false)
    expect(world.containers.belt.has(9143)).toBe(true)

    // 0x6FB333F0 / 0x6FB335C0: ITEMFLAG_BOUGHT (0x02) cleared, C2S 0x37 queued on 0x04/0x0E/0x06, never forges IDENTIFIED
    ;(world as any)._pendingGambleIdentifyItemIds.length = 0
    world.apply({
      type: 'ItemEvent',
      action: 0x04,
      container: 'inventory',
      item: makeTestItem({ id: 9140, action: 0x04, code: 'amu', location: 0, storePage: 1, identified: false, flags: 0x02, rawFlags: 0x02 }),
    })
    world.apply({
      type: 'ItemEvent',
      action: 0x0e,
      container: 'belt',
      item: makeTestItem({ id: 9141, action: 0x0e, code: 'hp1', location: 2, x: 3, identified: false, flags: 0x02, rawFlags: 0x02 }),
    })
    world.apply({
      type: 'ItemEvent',
      action: 0x06,
      container: 'equipment',
      item: makeTestItem({ id: 9142, opcode: 0x9d, action: 0x06, code: 'rin', ownerType: 0, ownerId: 1, location: 1, bodyLoc: 6, identified: false, flags: 0x02, rawFlags: 0x02 }),
    })
    expect((world.containers.inventory.get(9140)?.rawFlags ?? 0) & 0x02).toBe(0)
    expect(world.containers.inventory.get(9140)?.identified).toBe(false)
    expect((world.containers.equipment.get(9142)?.rawFlags ?? 0) & 0x02).toBe(0)
    expect(world.containers.equipment.get(9142)?.identified).toBe(false)
    expect((world as any)._pendingGambleIdentifyItemIds).toEqual([9140, 9141, 9142])

    // 0x6FB34F00: 0x9D action 0x15 player-only, requires occupied slot on loc=1, belt 0x400 attaches overlay 0x46
    world.apply({
      type: 'ItemEvent',
      action: 0x15,
      container: 'equipment',
      item: makeTestItem({ id: 9150, opcode: 0x9d, action: 0x15, code: 'cap', ownerType: 1, ownerId: 999, location: 1, bodyLoc: 1 }),
    })
    expect(world.containers.allById.has(9150)).toBe(false)
    // Empty local slot 2 rejects 0x15 loc=1
    world.apply({
      type: 'ItemEvent',
      action: 0x15,
      container: 'equipment',
      item: makeTestItem({ id: 9151, opcode: 0x9d, action: 0x15, code: 'amu', ownerType: 0, ownerId: 1, location: 1, bodyLoc: 2 }),
    })
    expect(world.containers.equipmentBySlot.has(2)).toBe(false)
    // Belt 0x15 with flags & 0x400 attaches overlay 0x46 (70)
    const beforeOvCount = selfUnit.overlays.length
    world.apply({
      type: 'ItemEvent',
      action: 0x15,
      container: 'belt',
      item: makeTestItem({ id: 9141, opcode: 0x9d, action: 0x15, code: 'hp1', ownerType: 0, ownerId: 1, location: 2, x: 3, flags: 0x410, rawFlags: 0x410 }),
    })
    expect(selfUnit.overlays.length).toBeGreaterThan(beforeOvCount)

    // 0x07 opposite-hand jump table rejects non-hand slots (e.g. bodyLoc=1 helm)
    world.containers.applyItemEvent(0x06, makeTestItem({ id: 9001, code: 'cap ', location: 1, bodyLoc: 1 }), 'equipment', 1)
    world.containers.applyItemEvent(0x07, makeTestItem({ id: 9002, code: 'cap ', location: 1, bodyLoc: 1 }), 'equipment', 1)
    expect(world.containers.equipmentBySlot.get(1)?.id).toBe(9001)

    // 0x09 strict 0x40/0x80: without 0x40 or 0x80 is a no-op
    world.containers.applyItemEvent(0x09, makeTestItem({ id: 9001, code: 'cap ', location: 1, bodyLoc: 1, rawFlags: 0x10 }), 'equipment', 1)
    expect(world.containers.equipmentBySlot.get(1)?.id).toBe(9001)

    // 0x0B gamble shop preserves raw identified=false
    world.containers.applyItemEvent(
      0x0b,
      makeTestItem({ id: 9010, code: 'rin ', location: 0, storePage: 4, identified: false, flags: 0, rawFlags: 0 }),
      'shop',
      1,
    )
    expect(world.containers.shop.get(9010)?.identified).toBe(false)

    // 0x16 forces quantity=1 on cursor and ignores IFLAG_DELETED (0x20)
    world.containers.applyItemEvent(
      0x04,
      makeTestItem({ id: 9020, code: 'aqv ', location: 0, storePage: 1, x: 0, y: 0, quantity: 200 }),
      'inventory',
      1,
    )
    world.containers.applyItemEvent(
      0x16,
      makeTestItem({
        id: 9020,
        code: 'aqv ',
        ownerType: 0,
        ownerId: 1,
        location: 4,
        quantity: 99,
        rawFlags: 0x20,
      }),
      'cursor',
      1,
    )
    expect(world.containers.cursor?.id).toBe(9020)
    expect(world.containers.cursor?.quantity).toBe(1)
  })
})

describe('Phase 2 Client Stage 1 P1 cleanup — #2171 Object ClientFn, Shrines, Doors & ObjectAnim', () => {
  it('0x6FAD4680 / 0x6FAD61F0: bounds checks ClientFn < 19 and executes Quest 39 trigger (slot 13, class 561)', () => {
    const oobObj = { classId: 1, mode: 0, seed: { lo: 1, hi: 666 }, clientFnTimer: 0, clientFnInit: 0 }
    expect(runObjectClientFn113c(oobObj, 25, { nowMs: 1000, distanceToLocalPlayer: () => 5 })).toEqual([])

    const q39Obj = { classId: 561, mode: 0, seed: { lo: 1, hi: 666 }, clientFnTimer: 0, clientFnInit: 0 }
    const fx = runObjectClientFn113c(q39Obj, 13, {
      nowMs: 1000,
      distanceToLocalPlayer: () => 10,
      getQuestBit: (qid, bit) => qid === 39 && bit === 0,
      canInterruptPlayer: () => true,
    })
    expect(q39Obj.mode).toBe(2)
    expect(fx.some((e) => e.kind === 'autoInteractQuest39')).toBe(true)
  })

  it('0x6FAD4A70 / 0x6FAD4B90: S2C 0x0E event 0x15 anchors shrine operate sound on operating player & drops invalid eventCode safely', () => {
    const world = new ClientWorld()
    world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 2 })
    world.apply({
      type: 'UnitAssign',
      source: 0x59,
      isSelf: true,
      unit: { unitType: 'player', id: 10, classId: 1, name: 'Sorc', x: 50, y: 50, mode: 1 },
    })
    world.apply({
      type: 'UnitAssign',
      source: 0x51,
      unit: { unitType: 'object', id: 200, classId: 2, x: 52, y: 50, mode: 0, interactType: 2 },
    })
    world.drainWorldSoundRequests()
    world.apply({ type: 'UnitMode', source: 0x0e, unitType: 2, id: 200, eventCode: 0x15, eventFlag: 10, mode: 0 })
    world.tick(40, 1000)
    const sounds = world.drainWorldSoundRequests()
    const expectedSoundId = resolveShrineOperateSoundId113c(2)
    expect(expectedSoundId).toBeGreaterThan(0)
    expect(sounds.some((s) => s.soundId === expectedSoundId && s.unit?.unitType === 'player' && s.unit.id === 10)).toBe(true)

    // Invalid eventCode (e.g. 99) queues on arrival and preserves Client P0 0x6FAD5CED fatal assert on drain
    world.apply({ type: 'UnitMode', source: 0x0e, unitType: 2, id: 200, eventCode: 99, eventFlag: 0, mode: 0 })
    expect(() => world.tick(40, 1040)).toThrow(RangeError)
  })

  it('0x6FAD5040 / 0x6FAD5400 / 0x6FAD5660: DoorSetMode, DoorAnim 1->2 & 3->0, sparkly chest overlay removal & Parm7 critters', () => {
    // Class 23 has frameCnt[1] > 1 and frameCnt[3] > 1 (animated opening/closing door)
    const doorRec = getObjectsTxtRecord113c(23)
    const door = new ClientUnit({ unitType: 'object', id: 300, classId: 23, x: 40, y: 40, mode: 0 })
    const openRes = applyDoorSetMode0x6FAD5040(door, doorRec, 2, 1, 1000)
    expect(openRes.effectiveMode).toBe(1)
    expect(door.flags & 0x02).toBe(0x02)
    for (let i = 0; i < 60 && door.mode === 1; i++) {
      tickDoorAnim0x6FAD5400(door, doorRec, 1000 + i * 40)
    }
    expect(door.mode).toBe(2)
    // Reverse closing transition: 2 -> 0 routes through mode 3 -> 0
    const closeRes = applyDoorSetMode0x6FAD5040(door, doorRec, 0, 1, 5000)
    expect(closeRes.effectiveMode).toBe(3)
    for (let i = 0; i < 60 && door.mode === 3; i++) {
      tickDoorAnim0x6FAD5400(door, doorRec, 5000 + i * 40)
    }
    expect(door.mode).toBe(0)

    // Sparkly chest (354) 1->2 removes multigleam (0x47)
    const chestRec = getObjectsTxtRecord113c(354)
    const chest = new ClientUnit({ unitType: 'object', id: 301, classId: 354, x: 42, y: 42, mode: 1 })
    chest.objectAnim = { mode: 1, frame8: ((chestRec.frameCnt[1] ?? 1) - 1) << 8, speed8: 0x100 }
    const chestFx = tickObjectAnimWithEffects113c(chest, chestRec, 2000)
    expect(chestFx.transitionedToMode2).toBe(true)
    expect(chestFx.removeOverlayId).toBe(0x47)

    // Parm7 critter spawn (class 223 -> 4x minispider 0x153 = 339)
    const basketRec = getObjectsTxtRecord113c(223)
    const basket = new ClientUnit({ unitType: 'object', id: 302, classId: 223, x: 44, y: 44, mode: 1 })
    basket.objectAnim = { mode: 1, frame8: ((basketRec.frameCnt[1] ?? 1) - 1) << 8, speed8: 0x100 }
    const basketFx = tickObjectAnimWithEffects113c(basket, basketRec, 2000)
    expect(basketFx.spawnCritterClassId).toBe(0x153)
    expect(basketFx.spawnCritterCount).toBe(4)

    // Gate 2 A-I2 & A-R2-B1: opening animated (class 23 -> mode 1) AND non-animated (class 13 -> mode 2) doors
    // clears collision immediately AND stamps `_unblockedSubTiles` so static DT1 COLLIDE_DOOR is unblocked!
    const doorWorld = new ClientWorld()
    doorWorld.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 2 })
    // Static DT1 collision checker simulating COLLIDE_DOOR on both door footprints (40,40) and (60,60)
    const isDoorFootprint = (sx: number, sy: number): boolean =>
      (Math.abs(sx - 40) <= 2 && Math.abs(sy - 40) <= 2) ||
      (Math.abs(sx - 60) <= 2 && Math.abs(sy - 60) <= 2)
    doorWorld.setCollisionChecker(isDoorFootprint)
    doorWorld.setMissileCollisionChecker((sx, sy) => isDoorFootprint(sx, sy))
    doorWorld.apply({
      type: 'UnitAssign',
      source: 0x51,
      unit: { unitType: 'object', id: 310, classId: 23, x: 40, y: 40, mode: 0, interactType: 0 },
    })
    doorWorld.apply({
      type: 'UnitAssign',
      source: 0x51,
      unit: { unitType: 'object', id: 311, classId: 13, x: 60, y: 60, mode: 0, interactType: 0 },
    })
    const animDoor = doorWorld.getUnit('object', 310)!
    const instantDoor = doorWorld.getUnit('object', 311)!
    expect(doorWorld.isSubTileBlocked(40, 40)).toBe(true)
    expect(doorWorld.isSubTileMissileBlocked(40, 40)).toBe(true)
    expect(doorWorld.isSubTileBlocked(60, 60)).toBe(true)
    expect(doorWorld.isSubTileMissileBlocked(60, 60)).toBe(true)

    doorWorld.apply({ type: 'UnitMode', source: 0x0e, unitType: 2, id: 310, mode: 2, eventCode: 3, eventFlag: 1 })
    doorWorld.apply({ type: 'UnitMode', source: 0x0e, unitType: 2, id: 311, mode: 2, eventCode: 3, eventFlag: 1 })
    doorWorld.tick(40, 1000)
    expect(animDoor.mode).toBe(1)
    expect(doorWorld.isSubTileBlocked(40, 40)).toBe(false)
    expect(doorWorld.isSubTileMissileBlocked(40, 40)).toBe(false)
    expect(instantDoor.mode).toBe(2)
    expect(doorWorld.isSubTileBlocked(60, 60)).toBe(false)
    expect(doorWorld.isSubTileMissileBlocked(60, 60)).toBe(false)
  })
})

describe('Phase 2 Client Stage 1 P1 cleanup — #2172 Drift Check, StopUnitAtCoords & ChangeUnitAnimMode', () => {
  it('0x6FADA1B0 / 0x6FADA460: moving monster snap threshold 15, StopUnitAtCoords <=1 halt & >1 RUN, predictor truncation', () => {
    const interp = new RemoteEntityInterpolator()
    interp.spawnOrSnap({ unitType: 1, unitId: 50, classId: 1, x: 100, y: 100 })
    const moved = interp.startMove({
      unitType: 1,
      unitId: 50,
      classId: 1,
      currentX: 112, // drift = 12 <= 15 -> must NOT snap!
      currentY: 100,
      targetX: 120,
      targetY: 100,
      running: false,
    })
    expect(moved.x).toBe(100)

    // Remote player stop within 1 subtile halts in place without snapping backward
    interp.spawnOrSnap({ unitType: 0, unitId: 2, x: 100.8, y: 100.2 })
    const halted = interp.stopEntity({ unitType: 0, unitId: 2, x: 100, y: 100 })
    expect(halted.x).toBeCloseTo(100.8, 3)
    expect(halted.moving).toBe(false)

    // Living remote player > 1 subtile dispatches RUN (running=true)
    const catchUp = interp.stopEntity({ unitType: 0, unitId: 2, x: 105, y: 100 })
    expect(catchUp.moving).toBe(true)
    expect(catchUp.running).toBe(true)

    // Predictor truncation (not Math.round)
    const pred = new LocalMovementPredictor()
    pred.setPosition(100.9, 100.9)
    const v = pred.verifyServerPosition({ x: 100, y: 100, source: { kind: 'unit-update' }, rttMs: 0, inTown: false })
    expect(v.clientX).toBe(100)
    expect(v.clientY).toBe(100)
  })

  it('0x6FADA6C0: preserves monster A2/SC verbatim (no A1 remap) & attaches 0x6FADA590 hit-class overlays on DT/GH/KB', () => {
    const motion = new NpcMotion()
    const u = motion.spawnMonster({ unitId: 90, classId: 1, x: 50, y: 50, mode: 1 })
    motion.changeAnimMode0x6FADA6C0(u, 7) // MONMODE_CAST verbatim
    expect(u.dwAnimMode).toBe(7)

    const world = new ClientWorld()
    world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 2 })
    world.apply({
      type: 'UnitAssign',
      source: 0x59,
      isSelf: true,
      unit: { unitType: 'player', id: 1, classId: 0, name: 'Ama', x: 50, y: 50, mode: 1 },
    })
    const selfU = world.getUnit('player', 1)!
    selfU.flags = 0x40
    world.apply({
      type: 'UnitMode',
      source: 0x0d,
      unitType: 0,
      id: 1,
      rawCmd: 0x06,
      mode: 4,
      hitClass: 0x21, // Fire (0x20 -> overlay 0x51 = 81) + punch
      at: { x: 50, y: 50 },
    })
    expect(selfU.flags & 0x40).toBe(0)
    expect(selfU.overlays.length).toBeGreaterThan(0)
  })
})

describe('Phase 2 Client Stage 1 P1 cleanup — #2173 Skills, Modes, MonUnique, NpcMotion & SoundEnviron', () => {
  it('0x6FAC8F90 / 0x6FAD9F30 / 0x6FACAB20 / 0x6FACB7F0: AttackNoMana fallback, STATE_JUSTPORTALED, OOB melee range, town room & interruptible walk', () => {
    expect(skillHasAttackNoMana113c(126)).toBe(true) // Bash
    expect(skillHasAttackNoMana113c(36)).toBe(false) // Fire Bolt
    expect(busyGate113c({ usedSkillId: 999999, selfMode: 10 })).toBe(true)
    expect(monsterHasInteractFlag113c(148)).toBe(true)
    expect(() => monsterHasInteractFlag113c(99999)).toThrow()

    const world = new ClientWorld()
    world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 2 }) // Blood Moor (outside town)
    world.apply({
      type: 'UnitAssign',
      source: 0x59,
      isSelf: true,
      unit: { unitType: 'player', id: 1, classId: 4, name: 'Barb', x: 100, y: 100, mode: 1 },
    })
    world.apply({
      type: 'UnitAssign',
      source: 0xac,
      unit: { unitType: 'monster', id: 20, classId: 1, x: 101, y: 100, mode: 1, lifePct: 128 },
    })
    // Reveal a Rogue Encampment (areaId=1) town room around (200..240, 200..240) and a Blood Moor room around (90..130, 90..130)
    world.apply({ type: 'RoomReveal', areaId: 1, tileX: 40, tileY: 40, tileW: 8, tileH: 8, roomSeed: 1 } as any)
    world.apply({ type: 'RoomReveal', areaId: 2, tileX: 18, tileY: 18, tileW: 8, tileH: 8, roomSeed: 2 } as any)

    const mapper = new CommandMapper({ world })
    const townTarget = new ClientUnit({ unitType: 'monster', id: 21, classId: 1, x: 202, y: 202, mode: 1 })
    const fieldTarget = world.getUnit('monster', 20)!
    // Gate 2 B-B4: target inside revealed town room is detected from outside town
    expect(mapper.isUnitInTownArea113c(townTarget, world)).toBe(true)
    expect(mapper.isUnitInTownArea113c(fieldTarget, world)).toBe(false)

    // OOB monster classId in isWithinInteractionMeleeRange falls back cleanly without throwing
    const oobMon = new ClientUnit({ unitType: 'monster', id: 22, classId: 99999, x: 102, y: 100, mode: 1 })
    expect(mapper.isWithinInteractionMeleeRange(100, 100, oobMon)).toBe(true)

    // STATE_JUSTPORTALED (102) suppresses Town Portal (classId 59) clicks
    world.apply({
      type: 'UnitAssign',
      source: 0x51,
      unit: { unitType: 'object', id: 30, classId: 59, x: 101, y: 100, mode: 2, interactType: 1 },
    })
    const tpUnit = world.getUnit('object', 30)!
    const selfU = world.getUnit('player', 1)!
    selfU.states.add(102)
    expect(mapper.triggerPrimaryWorldAction(101, 100, tpUnit, 1000, false)).toBeNull()
    selfU.states.remove(102)

    // AttackNoMana (Bash #126) with 0 mana falls back to Attack (#0) rather than blocking, while Fire Bolt (#36) blocks
    world.self.maxMana = 50
    world.self.mana = 0
    world.self.leftSkill = 126
    ;(world.self.skills as Map<number, number>).set(126, 1)
    const bashCmd = mapper.triggerPrimaryWorldAction(101, 100, fieldTarget, 2000, false)
    expect(bashCmd?.command.type).toBe('SkillOn')
    world.self.leftSkill = 36
    ;(world.self.skills as Map<number, number>).set(36, 1)
    const fbCmd = mapper.triggerPrimaryWorldAction(101, 100, fieldTarget, 2500, false)
    expect(fbCmd).toBeNull()

    // Gate 2 B-I3: ground movement click is ALLOWED during interrupt=1 cast (Fireball #47, mode 10)
    // and BLOCKED during interrupt=0 cast (Jab #10, mode 10) until returning to NU (mode 1)
    selfU.mode = 10
    selfU.castState = { skillId: 47, startedAtMs: 3000, untilMs: 3600, durationMs: 600, elapsedMs: 100 } as any
    expect(mapper.canInterruptActiveSkill113c()).toBe(true)
    const walkDuringInterruptible = mapper.triggerPrimaryWorldAction(110, 100, null, 3100, false)
    expect(walkDuringInterruptible?.command.type).toBe('Move')

    selfU.mode = 10
    selfU.castState = { skillId: 10, startedAtMs: 4000, untilMs: 4600, durationMs: 600, elapsedMs: 100 } as any
    expect(mapper.canInterruptActiveSkill113c()).toBe(false)
    expect(mapper.triggerPrimaryWorldAction(115, 100, null, 4100, false)).toBeNull()
    selfU.mode = 1
    expect(mapper.canInterruptActiveSkill113c()).toBe(true)
  })

  it('0x6FAC9830: player block mode 9 requires active shield or dual claws & KB lock ignores non-forced cmds', () => {
    const world = new ClientWorld()
    world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 2 })
    world.apply({
      type: 'UnitAssign',
      source: 0x59,
      isSelf: true,
      unit: { unitType: 'player', id: 1, classId: 3, name: 'Pal', x: 50, y: 50, mode: 1 },
    })
    const p = world.getUnit('player', 1)!
    // Without shield -> cmd 0x12 suppressed
    world.apply({ type: 'UnitMode', source: 0x0d, unitType: 0, id: 1, rawCmd: 0x12, mode: 9, hitClass: 1, at: { x: 50, y: 50 } })
    expect(p.mode).toBe(1)

    // With deactivated shield -> cmd 0x12 still suppressed (Gate 2 B-M2)
    world.containers.applyItemEvent(0x06, makeTestItem({ id: 5001, code: 'buc ', location: 1, bodyLoc: 5 }), 'equipment', 1)
    p.deactivatedItemIds.add(5001)
    world.apply({ type: 'UnitMode', source: 0x0d, unitType: 0, id: 1, rawCmd: 0x12, mode: 9, hitClass: 1, at: { x: 50, y: 50 } })
    expect(p.mode).toBe(1)
    p.deactivatedItemIds.delete(5001)

    // With active shield -> cmd 0x12 enters mode 9
    world.apply({ type: 'UnitMode', source: 0x0d, unitType: 0, id: 1, rawCmd: 0x12, mode: 9, hitClass: 1, at: { x: 50, y: 50 } })
    expect(p.mode).toBe(9)

    // KB lock: mode 19 ignores non-forced walk (0x01)
    p.mode = 19
    world.apply({ type: 'UnitMode', source: 0x0d, unitType: 0, id: 1, rawCmd: 0x01, mode: 2, at: { x: 55, y: 55 } })
    expect(p.mode).toBe(19)
  })

  it('0x6FACFFC0 / 0x6FAD0FB0 / 0x6FAD12F0 / 0x6FAD0180 / 0x6FAD0BF0 / 0x6FAD0F20: SuicideMinion, Coldworm, Duriel mode-12 maggots, LE/umod23, Multishot no-recursion & monsterLight', () => {
    expect(resolveSuicideExplodeMissileKeys(405, 0, 1)).toEqual(['suicidefireexplode', 'suicidecorpseexplode'])
    expect(resolveSuicideExplodeMissileKeys(405, 0, 2)).toEqual(['suicideiceexplode', 'suicidecorpseexplode'])
    expect(resolveSuicideExplodeMissileKeys(405, 0, 0)).toEqual(['suicidecorpseexplode'])

    const world = new ClientWorld()
    world.apply({ type: 'LoadAct', act: 1, mapSeed: 1, areaId: 64 })
    world.apply({
      type: 'UnitAssign',
      source: 0xac,
      unit: {
        unitType: 'monster',
        id: 800,
        classId: 284, // Coldworm
        x: 100,
        y: 100,
        mode: 14,
        lifePct: 128,
        bossMods: [22],
      },
    })
    const worm = world.getUnit('monster', 800)!
    expect(dispatchMonUniqueQuestComplete0x6FAD0FB0(world as any, worm)).toBe(true)
    expect(world.getUnitsByType('missile').some((m) => m.missileKey === 'queendeathcenter')).toBe(true)

    // UMod 11 Duriel frame 13 attaches overlays 0x34 & 0x9C, and mode 12 spawns 4 maggots (classId 227) up to 100 (Gate 2 B-I1)
    world.apply({
      type: 'UnitAssign',
      source: 0xac,
      unit: { unitType: 'monster', id: 801, classId: 211, x: 110, y: 110, mode: 0, lifePct: 0, bossMods: [11] },
    })
    const duriel = world.getUnit('monster', 801)!
    const npcDuriel = world.npcMotion.getUnit(801)!
    npcDuriel.wFrame = 13 << 8
    dispatchMonUniqueEvent113c(world as any, duriel, 2)
    expect(duriel.overlays.length).toBeGreaterThanOrEqual(2)
    duriel.mode = 12
    duriel.monsterData18 = 0
    let maggotSpawned = false
    for (let i = 0; i < 400 && !maggotSpawned; i++) {
      dispatchMonUniqueEvent113c(world as any, duriel, 2)
      if ((duriel.monsterData18 ?? 0) >= 4) maggotSpawned = true
    }
    expect(maggotSpawned).toBe(true)
    expect(world.getUnitsByType('monster').filter((m) => m.classId === 227).length).toBeGreaterThanOrEqual(4)

    // Gate 2 B-I1: 0x6FAD0BF0 (umod 23 ev0 & umod 17 ev2) spawns 8x lightunique (0xC3) ONLY when !isMinion && mode===3 && frame===2 (never poisonball!)
    const umodWorld = new ClientWorld()
    umodWorld.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 2 })
    umodWorld.apply({
      type: 'UnitAssign',
      source: 0xac,
      unit: { unitType: 'monster', id: 810, classId: 1, x: 50, y: 50, mode: 4, lifePct: 128, bossMods: [23] },
    })
    const u23 = umodWorld.getUnit('monster', 810)!
    dispatchMonUniqueEvent113c(umodWorld as any, u23, 0)
    expect(umodWorld.getUnitsByType('missile').length).toBe(0) // NO poisonball on mode 4!
    u23.mode = 3
    umodWorld.npcMotion.getUnit(810)!.wFrame = 2 << 8
    dispatchMonUniqueEvent113c(umodWorld as any, u23, 0)
    expect(umodWorld.getUnitsByType('missile').filter((m) => m.classId === 0xc3).length).toBe(8)

    // 0x6FAD0BC0 (umod 17 ev3): skips mode === 3 and skips minions, fires 8x 0xC3 on mode !== 3 for unique boss
    const leWorld = new ClientWorld()
    leWorld.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 2 })
    leWorld.apply({
      type: 'UnitAssign',
      source: 0xac,
      unit: { unitType: 'monster', id: 811, classId: 1, x: 50, y: 50, mode: 3, lifePct: 128, bossMods: [17] },
    })
    const leBoss = leWorld.getUnit('monster', 811)!
    dispatchMonUniqueEvent113c(leWorld as any, leBoss, 3)
    expect(leWorld.getUnitsByType('missile').length).toBe(0) // mode === 3 skipped in ev3
    leBoss.mode = 1
    leBoss.isMinion = true
    dispatchMonUniqueEvent113c(leWorld as any, leBoss, 3)
    expect(leWorld.getUnitsByType('missile').length).toBe(0) // minion skipped in ev3
    leBoss.isMinion = false
    dispatchMonUniqueEvent113c(leWorld as any, leBoss, 3)
    expect(leWorld.getUnitsByType('missile').filter((m) => m.classId === 0xc3).length).toBe(8)

    // Gate 2 B-B1: Multishot (MonUMod 29, 0x6FAD0180) spawns 2 flanking copies without infinite recursion,
    // skips minions, and skips NoMultiShot excluded missiles (e.g. classId 18)
    const msWorld = new ClientWorld()
    msWorld.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 2 })
    msWorld.apply({
      type: 'UnitAssign',
      source: 0xac,
      unit: { unitType: 'monster', id: 820, classId: 1, x: 50, y: 50, mode: 1, lifePct: 128, bossMods: [29] },
    })
    msWorld.spawnMissileByKey('arrow', 50, 50, 60, 50, { ownerType: 'monster', ownerId: 820 })
    expect(msWorld.getUnitsByType('missile').length).toBe(3) // 1 base + 2 flanking copies (no recursion!)
    // Minion with umod 29 does not clone
    const msBoss = msWorld.getUnit('monster', 820)!
    msBoss.isMinion = true
    msWorld.spawnMissileByKey('arrow', 50, 50, 60, 50, { ownerType: 'monster', ownerId: 820 })
    expect(msWorld.getUnitsByType('missile').length).toBe(4) // +1 only
    // NoMultiShot excluded missile (classId 18) does not clone even for unique boss
    msBoss.isMinion = false
    msWorld.spawnMissileByKey('arrow', 50, 50, 60, 50, { classId: 18, ownerType: 'monster', ownerId: 820 })
    expect(msWorld.getUnitsByType('missile').length).toBe(5) // +1 only

    // monsterLight from 0x6FAD0F20 consumed by unit-drawables
    const drawables = buildSceneDrawables(
      [
        {
          id: 802,
          unitType: 'monster',
          classId: 1,
          x: 50,
          y: 50,
          mode: 1,
          direction: 0,
          hpRatio: 1,
          isCorpse: false,
          isHovered: false,
          states: [],
          monsterLight: { radius: 7, r: 10, g: 20, b: 30 },
        },
      ],
      { originX: 0, originY: 0, tick: 1 },
    )
    expect(drawables.lightEmitters.some((l) => l.unitId === 802 && l.radius === 7 && l.red === 10 && l.green === 20 && l.blue === 30)).toBe(true)
  })

  it('0x6FAFD160 / 0x6FAFD610 / 0x6FAFDA60 / 0x6FAFDC70 / 0x6FAFEE40 / 0x6FAFF4A0 / 0x6FAFF860: Hydra/vilechild1 facings, ChangeClass, SplEndDeath fetishshaman, KB->GH, anim===1, frozen DT & SoundEnviron /3 jitter', () => {
    const world = new ClientWorld()
    world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 2 })
    world.apply({
      type: 'UnitAssign',
      source: 0xac,
      unit: { unitType: 'monster', id: 901, classId: 351, x: 50, y: 50, mode: 1, lifePct: 128 },
    })
    world.apply({
      type: 'UnitAssign',
      source: 0xac,
      unit: { unitType: 'monster', id: 902, classId: 352, x: 51, y: 50, mode: 1, lifePct: 128 },
    })
    world.apply({
      type: 'UnitAssign',
      source: 0xac,
      unit: { unitType: 'monster', id: 903, classId: 353, x: 52, y: 50, mode: 1, lifePct: 128 },
    })
    world.apply({
      type: 'UnitAssign',
      source: 0xac,
      unit: { unitType: 'monster', id: 904, classId: 301, x: 53, y: 50, mode: 1, lifePct: 128 },
    })
    expect(world.getUnit('monster', 901)!.direction).toBe(24)
    expect(world.getUnit('monster', 902)!.direction).toBe(0)
    expect(world.getUnit('monster', 903)!.direction).toBe(40)
    expect(world.getUnit('monster', 904)!.direction).toBe(7) // Gate 2 B-M3: vilechild1 (301)

    // STATE_CHANGECLASS updates real npcUnit.dwClassId (not dead dwTxtFileNo)
    world.apply({
      type: 'UnitAssign',
      source: 0xac,
      unit: { unitType: 'monster', id: 910, classId: 543, x: 60, y: 60, mode: 1, lifePct: 128 },
    })
    world.apply({
      type: 'StateSet',
      origin: 0xaa,
      unit: { unitType: 'monster', id: 910 },
      states: [{ state: 142, complete: true, stats: [{ statId: 355, param: 0, value: 559 }] }],
    } as any)
    expect(world.npcMotion.getUnit(910)?.dwClassId).toBe(559)

    // Gate 2 B-B3: SplEndDeath splits fetishshaman1 (278) -> fetish1 (141) & fetishshaman6 (662) -> fetish6 (656), NOT willowisp3 (120)
    world.apply({
      type: 'UnitAssign',
      source: 0xac,
      unit: { unitType: 'monster', id: 911, classId: 278, x: 62, y: 60, mode: 0, lifePct: 0 },
    })
    world.apply({
      type: 'UnitAssign',
      source: 0xac,
      unit: { unitType: 'monster', id: 912, classId: 662, x: 63, y: 60, mode: 0, lifePct: 0 },
    })
    world.apply({
      type: 'UnitAssign',
      source: 0xac,
      unit: { unitType: 'monster', id: 913, classId: 120, x: 64, y: 60, mode: 0, lifePct: 0 },
    })
    ;(world.npcMotion as any).callbacks.onSplEndDeathSplit(world.npcMotion.getUnit(911)!)
    ;(world.npcMotion as any).callbacks.onSplEndDeathSplit(world.npcMotion.getUnit(912)!)
    ;(world.npcMotion as any).callbacks.onSplEndDeathSplit(world.npcMotion.getUnit(913)!)
    expect(world.getUnit('monster', 911)?.classId).toBe(141)
    expect(world.npcMotion.getUnit(911)?.dwClassId).toBe(141)
    expect(world.getUnit('monster', 912)?.classId).toBe(656)
    expect(world.getUnit('monster', 913)?.classId).toBe(120)

    // Gate 2 B-I4: frozen dead monster STRICTLY advances DT animation & sets dwFlags |= 0x20 on completion
    const motion = new NpcMotion()
    const frozenDead = motion.spawnMonster({ unitId: 920, classId: 1, x: 50, y: 50, mode: 0, isDead: true })
    frozenDead.states.add(1)
    frozenDead.wFrame = 0
    frozenDead.wAnimSpeed = 0x100
    frozenDead.wFrameCount = 0x300
    motion.tick()
    expect(frozenDead.wFrame).toBeGreaterThan(0)
    for (let i = 0; i < 10; i++) motion.tick()
    expect((frozenDead.dwFlags & 0x20) !== 0).toBe(true)

    // Gate 2 B-I4: anim === 1 displays final frame for a full tick before transitioning (0x6FAFEE40)
    const ghMon = motion.spawnMonster({ unitId: 921, classId: 1, x: 55, y: 50, mode: 3 })
    ghMon.wFrame = 0
    ghMon.wAnimSpeed = 0x100
    ghMon.wFrameCount = 0x200 // frames 0, 1 -> tick 1 advances to 0x100 (final frame), tick 2 completes -> NU (1)
    motion.tick()
    expect(ghMon.dwAnimMode).toBe(3)
    expect(ghMon.wFrame).toBe(0x100)
    motion.tick()
    expect(ghMon.dwAnimMode).toBe(1)

    // Gate 2 B-I4: KB -> GH transition on mode end (0x6FAFDA60)
    const kbMon = motion.spawnMonster({ unitId: 922, classId: 1, x: 58, y: 50, mode: 13 })
    ;(motion as any).handleModeEnd0x6FAFDA60(kbMon)
    expect(kbMon.dwAnimMode).toBe(3)

    // Gate 2 B-I4: executeCmd0x6FAFDC70 town NPC fixed directions (baseId 154 -> 0x38) & cmd 0x19 neutral fallback (0x6FAFEBE4[0x19]=13)
    const charsi = motion.spawnMonster({ unitId: 923, classId: 154, x: 60, y: 50, mode: 1 })
    motion.executeCmd0x6FAFDC70(charsi, 0x0d, [60, 50, 0, 0, 0, 0, null])
    expect(charsi.pDynamicPath?.nNewDirection).toBe(0x38)
    const walker = motion.spawnMonster({ unitId: 924, classId: 1, x: 62, y: 50, mode: 2 })
    motion.executeCmd0x6FAFDC70(walker, 0x19, [65, 50, 0, 0, 0, 0, null])
    expect(walker.dwAnimMode).toBe(1)

    // SoundEnviron jitter is floor(D / 3) (D=60 -> range [40, 80], not [50, 70])
    const minVal = rollEventDelayTicks113c(60, { rand: () => 0 } as any)
    const maxVal = rollEventDelayTicks113c(60, { rand: (n: number) => n - 1 } as any)
    expect(minVal).toBe(40)
    expect(maxVal).toBe(80)
  })
})

describe('Phase 2 Client Stage 1 P1 cleanup — #2174 UnitSnd (all 13 findings)', () => {
  it('0x6FAD23D0 / 0x6FAD2430 / 0x6FAD2490: shapeshift sound identity remap for wolf/bear/vampire/delirium', () => {
    const wolf = new ClientUnit({ unitType: 'player', id: 1, classId: 5, x: 10, y: 10, mode: 4 })
    wolf.states.add(139)
    expect(resolveSndUnitIdentity113c(wolf)).toEqual({ unitType: 'monster', classId: 430, mode: 3, transformed: true })

    const bear = new ClientUnit({ unitType: 'player', id: 2, classId: 5, x: 10, y: 10, mode: 0 })
    bear.states.add(140)
    expect(resolveSndUnitIdentity113c(bear)).toEqual({ unitType: 'monster', classId: 431, mode: 0, transformed: true })

    const vamp = new ClientUnit({ unitType: 'player', id: 3, classId: 2, x: 10, y: 10, mode: 2 })
    vamp.states.add(176)
    // Patch_D2.mpq states.bin[176] (monsterset) gfxclass = 135 (vampire5); D2Client 0x6FAD2490 -> D2Common.#10350.
    expect(resolveSndUnitIdentity113c(vamp)).toEqual({ unitType: 'monster', classId: 135, mode: 2, transformed: true })
  })

  it('0x6FAD2FB0 / 0x6FAD3050 / 0x6FAD26A0 / 0x6FAD3C00: snow=+16, wood=+20, DT1 flags, vulture1 mode 8 only, 2/3 debounce', () => {
    expect(FOOTSTEP_MATERIAL_OFFSET_113C[5]).toBe(16) // Snow
    expect(FOOTSTEP_MATERIAL_OFFSET_113C[6]).toBe(20) // Wood
    expect(resolveFootstepSoundId113c(2720, 1, false, 5)).toBe(2736)
    expect(resolveFootstepSoundId113c(2720, 1, false, 6)).toBe(2740)
    expect(decodeDt1TileFootstepMaterial0x6FAD1E80(0x400)).toBe(5)
    expect(decodeDt1TileFootstepMaterial0x6FAD1E80(0x80)).toBe(6)
    expect(decodeDt1TileFootstepMaterial0x6FAD1E80(0x08)).toBe(2)

    expect(isMonsterFootstepMode113c(110, 8)).toBe(true)
    expect(isMonsterFootstepMode113c(110, 2)).toBe(false)
    expect(isMonsterFootstepMode113c(110, 15)).toBe(false)
    expect(computeFootstepDebounceTicks113c(9)).toBe(6)
    expect(computeFootstepDebounceTicks113c(9, 1)).toBe(0) // B-M1: fsCnt <= 1 skips debounce
    expect(computeFootstepDebounceTicks113c(Number.NaN)).toBe(0) // Ch-M2: NaN guard
    expect(computeFootstepDebounceTicks113c(Number.POSITIVE_INFINITY)).toBe(0)

    // Gate 2 B-B5: DT1 floor material lookup via LevelView + ClientWorld.setTileMaterialGetter
    const fakeLevelView = {
      subOriginX: 100,
      subOriginY: 100,
      cellsX: 4,
      cellsY: 4,
      floors: [
        { cellX: 1, cellY: 1, materialFlags: 0x400 }, // snow (mat 5 -> +16)
        { cellX: 2, cellY: 1, materialFlags: 0x80 }, // wood (mat 6 -> +20)
      ],
    } as unknown as LevelView
    expect(lookupLevelViewFloorMaterialFlags113c(fakeLevelView, 106, 106)).toBe(0x400)
    expect(lookupLevelViewFloorMaterialFlags113c(fakeLevelView, 111, 106)).toBe(0x80)
    expect(lookupLevelViewFloorMaterialFlags113c(null, 106, 106)).toBe(0)
    expect(lookupLevelViewFloorMaterialFlags113c(undefined, 106, 106)).toBe(0)
    const fsWorld = new ClientWorld()
    fsWorld.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 1 })
    fsWorld.setTileMaterialGetter((sx, sy) => lookupLevelViewFloorMaterialFlags113c(fakeLevelView, sx, sy))
    fsWorld.apply({
      type: 'UnitAssign',
      source: 0x59,
      isSelf: true,
      unit: { unitType: 'player', id: 1, classId: 0, name: 'Ama', x: 106, y: 106, mode: 1 },
    })
    fsWorld.drainWorldSoundRequests()
    // Walk mode 2 on snow cell (106, 106) -> uses snow (+16) offset instead of Act 1 town dirt (+0)
    fsWorld.apply({ type: 'UnitMode', source: 0x0d, unitType: 0, id: 1, rawCmd: 0x01, mode: 2, at: { x: 106, y: 106 } })
    const snowFs = fsWorld.drainWorldSoundRequests().find((r) => (r.soundId ?? 0) > 0)
    expect(snowFs?.soundId).toBe(resolvePlayerFootstepSoundId113c(0, 2, 1, 5))
  })

  it('0x6FAD27E0 / 0x6FAD2D60 / 0x6FAD3630 / 0x6FAD37E0: critter & DT elem suppression, block 0, Fire DT stop, speech GH suppression, STATE_FREEZE=1, Diablo chain, Cain Gibbet & Cairn Stone layering', () => {
    expect(resolveHitClassSoundIds113c(0x31, { isCritter: true })).toEqual([])
    expect(resolveHitClassSoundIds113c(0x31, { mode: 0, unitType: 1 })).toEqual([321]) // Cold layer 362 suppressed on DT
    expect(resolveHitClassSoundIds113c(0x51, { mode: 0, unitType: 1 })).toEqual([321]) // Poison layer 376 suppressed on DT
    expect(resolveHitClassSoundIds113c(0x31, { mode: 3, unitType: 1 })).toEqual([321, 362])

    expect(resolveBlockSoundId113c(0)).toBe(0)
    expect(resolveBlockSoundId113c(0x0c)).toBe(0)
    expect(resolveBlockSoundId113c(0x01)).toBe(398)
    expect(resolveBlockSoundId113c(0x0a)).toBe(401)

    // STATE_FREEZE (1) suppresses monster death vocal, while state 43 does NOT;
    // Fire-damage DT (hitClass 0x21) STILL emits unit-loop-stop (Gate 2 B-I2);
    // Diablo chains 746@+106t & 747@+193t
    const world = new ClientWorld()
    world.apply({ type: 'LoadAct', act: 3, mapSeed: 1, areaId: 108 })
    world.apply({
      type: 'UnitAssign',
      source: 0xac,
      unit: { unitType: 'monster', id: 700, classId: 243, x: 50, y: 50, mode: 1, lifePct: 128 },
    })
    const diablo = world.getUnit('monster', 700)!
    diablo.states.add(43) // holywind must NOT mute death sound!
    diablo.hitClass = 0x21 // Fire damage (0x20) must STILL emit unit-loop-stop on DT!
    world.drainWorldSoundRequests()
    world.emitMonsterModeSound(diablo, 0)
    const dSounds = world.drainWorldSoundRequests()
    expect(dSounds.some((s) => s.kind === 'unit-loop-stop' && s.unit?.id === 700)).toBe(true)
    expect(dSounds.some((s) => s.soundId === 745)).toBe(true)
    expect(dSounds.some((s) => s.soundId === 746 && s.delayTicks === 106)).toBe(true)
    expect(dSounds.some((s) => s.soundId === 747 && s.delayTicks === 193)).toBe(true)

    // Gate 2 B-I2: active speech (0x6FB37BD0) suppresses GH hit vocal on monster & player while keeping impact sound
    world.setIsSpeechPlayingGetter(() => true)
    world.drainWorldSoundRequests()
    world.emitMonsterModeSound(diablo, 3)
    const ghMuted = world.drainWorldSoundRequests()
    expect(ghMuted.some((s) => s.soundId === 321)).toBe(true) // impact still plays
    expect(ghMuted.some((s) => s.soundId === 742 || s.soundId === 743 || s.soundId === 744)).toBe(false) // hit vocal suppressed
    world.setIsSpeechPlayingGetter(null)

    // Cain's Gibbet (classId 26, mode 0, dist < 20) plays 3671 once
    const gibbet = { classId: 26, mode: 0, cainGibbetSoundPlayed: false }
    expect(checkCainGibbetSound0x6FAD3803(gibbet, 25)).toBe(0)
    expect(checkCainGibbetSound0x6FAD3803(gibbet, 10)).toBe(3671)
    expect(checkCainGibbetSound0x6FAD3803(gibbet, 5)).toBe(0)

    // Cairn Stone (61) switching modes 1 -> 2 does NOT emit unit-loop-stop (layers sounds 413 & 414)
    const stoneRec = getObjectsTxtRecord113c(61)
    const stone = new ClientUnit({ unitType: 'object', id: 710, classId: 61, x: 10, y: 10, mode: 1 })
    updateObjectModeSound113c(stone, stoneRec)
    stone.mode = 2
    const stoneEmits = updateObjectModeSound113c(stone, stoneRec)
    expect(stoneEmits.some((e) => e.kind === 'unit-loop-stop')).toBe(false)
  })

  it('0x6FAD3200 / 0x6FAD3F20: 0x2C case 12, case 18, all 10 stinger schedule rows, MusicStreamer delayed stinger + BGM mute + CJK subtitle & 19..24 75t dedup', () => {
    const worldCtx = { localPlayerId: 10, localPlayerX: 50, localPlayerY: 60 }
    // Case 12: Inner Sight (#8) has stsound = 2241
    const c12 = resolve0x2CPlaySound113c(
      12,
      { unitType: 'player', id: 10, classId: 0, x: 50, y: 60, mode: 1, isLocalPlayer: true, modifierListSkillId: 8 },
      worldCtx,
    )
    expect(c12?.soundId).toBe(2241)

    // Case 18: NPC greeting attached to gpPlayer with a2=1
    const c18 = resolve0x2CPlaySound113c(
      18,
      { unitType: 'monster', id: 200, classId: 148, x: 55, y: 65, mode: 1, isLocalPlayer: false },
      worldCtx,
    )
    expect(c18?.unit).toEqual({ unitType: 'player', id: 10 })
    expect(c18?.a2).toBe(1)

    // Gate 2 B-B2: exact D2Client.dll 0x6FAD32A9..0x6FAD347A values for ALL 10 rows of QUEST_STINGER_SCHEDULE_0x6FAF5570
    expect(QUEST_STINGER_SCHEDULE_0x6FAF5570).toEqual({
      33: { stingerSoundId: 4685, stingerDelayTicks: 0, stingerDurationTicks: 475, speechDelayTicks: 425, resumeBlock: false },
      34: { stingerSoundId: 4686, stingerDelayTicks: 475, stingerDurationTicks: 800, speechDelayTicks: 525, resumeBlock: true },
      35: { stingerSoundId: 4688, stingerDelayTicks: 0, stingerDurationTicks: 300, speechDelayTicks: 250, resumeBlock: true },
      50: { stingerSoundId: 4693, stingerDelayTicks: 475, stingerDurationTicks: 1100, speechDelayTicks: 525, resumeBlock: true },
      52: { stingerSoundId: 4694, stingerDelayTicks: 0, stingerDurationTicks: 425, speechDelayTicks: 375, resumeBlock: true },
      66: { stingerSoundId: 4692, stingerDelayTicks: 0, stingerDurationTicks: 425, speechDelayTicks: 375, resumeBlock: false },
      75: { stingerSoundId: 4695, stingerDelayTicks: 0, stingerDurationTicks: 475, speechDelayTicks: 325, resumeBlock: false },
      80: { stingerSoundId: 4698, stingerDelayTicks: 0, stingerDurationTicks: 500, speechDelayTicks: 475, resumeBlock: true },
      82: { stingerSoundId: 4697, stingerDelayTicks: 0, stingerDurationTicks: 550, speechDelayTicks: 400, resumeBlock: true },
      83: { stingerSoundId: 4696, stingerDelayTicks: 0, stingerDurationTicks: 525, speechDelayTicks: 425, resumeBlock: true },
    })
    const c34 = resolve0x2CPlaySound113c(
      34,
      { unitType: 'player', id: 10, classId: 0, x: 50, y: 60, mode: 1, isLocalPlayer: true },
      worldCtx,
    )
    expect(c34?.stingerDelayTicks).toBe(475)
    expect(c34?.stingerDurationTicks).toBe(800)
    expect(c34?.delayTicks).toBe(525)
    expect(c34?.resumeBlock).toBe(true)

    // Gate 2 B-B2 & Ch-R2-I1: AudioRuntime113c + MusicStreamer + drainWorldSoundRequests match D2Client.dll 0x6FAF5570..0x6FAF5849:
    // - Delayed stinger fades BGM at t=0, fires at t0 + 475, and resumes BGM at t0 + 800 (NOT 475 + 800 = 1275!).
    const cjkEvents: number[] = []
    const audio = new AudioRuntime113c({ onCjkSubtitle: (code) => cjkEvents.push(code) })
    audio.music.onEnterArea(1, { immediate: true })
    const initialBgm = audio.music.currentTrackId
    expect(initialBgm).toBeGreaterThan(0)
    audio.drainWorldRequests([c34!])
    expect(cjkEvents).toContain(34)
    expect(audio.lastCjkSubtitleEvent?.code).toBe(34)
    expect(audio.music.scheduledQuestStinger).toMatchObject({ soundId: 4686, fireAtTick: 475, durationTicks: 800, resumeBlock: true })
    expect(audio.music.activeQuestStingerEndTick).toBe(800)
    expect(audio.music.currentTrackId).toBe(0) // BGM faded out immediately at t=0 (0x6FAF55F2)
    audio.music.tick(475)
    expect(audio.music.currentTrackId).toBe(4686) // Fired at tick 475!
    expect(audio.music.activeQuestStingerEndTick).toBe(800) // End tick NOT double-counted!
    audio.music.tick(325) // t = 800
    expect(audio.music.currentTrackId).toBe(initialBgm) // Resumed BGM at t=800!

    // Ch-R2-I1(2): playTitleMusic / playOptionsMusic / playActIntroMusic cancel pending stingers & mute timers
    audio.music.playQuestStinger(4686, { delayTicks: 475, durationTicks: 800, resumeBlock: true })
    expect(audio.music.scheduledQuestStinger).not.toBeNull()
    audio.music.playTitleMusic()
    expect(audio.music.scheduledQuestStinger).toBeNull()
    expect(audio.music.activeQuestStingerEndTick).toBeNull()
    expect(audio.music.bgmMutedUntilTick).toBeNull()
    audio.music.tick(500)
    expect(audio.music.currentTrackId).not.toBe(4686)

    // Ch-R2-I1(3): stale prevDeck ended event must NOT prematurely fire active stinger's onEnded callback
    audio.music.onEnterArea(1, { immediate: true })
    let cb1Calls = 0
    let cb2Calls = 0
    audio.music.playQuestStinger(4685, { durationTicks: 475, onEnded: () => { cb1Calls++ } })
    audio.music.playQuestStinger(4688, { durationTicks: 300, onEnded: () => { cb2Calls++ } })
    // Simulate stale inactive prevDeck ended event directly via handleDeckEnded
    const staleSlot =
      (audio.music as any).activeDeck === (audio.music as any).deckA
        ? (audio.music as any).deckB
        : (audio.music as any).deckA
    ;(audio.music as any).handleDeckEnded(staleSlot)
    expect(cb1Calls).toBe(0)
    expect(cb2Calls).toBe(0)
    expect(audio.music.currentTrackId).toBe(4688)
    audio.music.tick(300)
    expect(cb2Calls).toBe(1)
    expect(audio.music.currentTrackId).toBe(initialBgm)

    // Code 37 + 92 Forgotten Tower defer + BGM mute for 1500 ticks via drainWorldSoundRequests + Ch-R2-I1(4) same-area onEnterArea stays muted
    const world = new ClientWorld()
    world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 20 })
    world.apply({
      type: 'UnitAssign',
      source: 0x59,
      isSelf: true,
      unit: { unitType: 'player', id: 10, classId: 0, name: 'Ama', x: 50, y: 50, mode: 1 },
    })
    world.drainWorldSoundRequests()
    world.apply({ type: 'PlaySound', unit: { unitType: 'player', id: 10 }, sound: 37 })
    const s37 = world.drainWorldSoundRequests()
    expect(s37.some((r) => r.muteBgmDurationTicks === 1500 && r.resumeBlock === false && r.speechSoundId === undefined)).toBe(true)
    // Drain through session-event-processor drainWorldSoundRequests -> mutes BGM for 1500 ticks and resumes afterward
    world.apply({ type: 'PlaySound', unit: { unitType: 'player', id: 10 }, sound: 37 })
    drainWorldSoundRequests({ world, audioRuntime: audio } as any)
    expect(audio.music.currentTrackId).toBe(0)
    expect(audio.music.bgmMutedUntilTick).not.toBeNull()
    // Same-area onEnterArea during active mute must NOT unmute BGM early!
    audio.music.onEnterArea(1)
    expect(audio.music.currentTrackId).toBe(0)
    audio.music.tick(1500)
    expect(audio.music.currentTrackId).toBe(initialBgm)

    world.apply({ type: 'PlaySound', unit: { unitType: 'player', id: 10 }, sound: 92 })
    for (let t = 0; t < 26; t++) {
      world.tick(40, 1000 + t * 40)
    }
    const sAfter92 = world.drainWorldSoundRequests()
    expect(sAfter92.some((r) => r.eventCode === 37 && (r.speechSoundId ?? 0) > 0)).toBe(true)

    // Codes 19..24 75-tick dedup
    world.apply({ type: 'PlaySound', unit: { unitType: 'player', id: 10 }, sound: 21 })
    expect(world.drainWorldSoundRequests().length).toBe(1)
    world.apply({ type: 'PlaySound', unit: { unitType: 'player', id: 10 }, sound: 21 })
    expect(world.drainWorldSoundRequests().length).toBe(0)
  })
})
