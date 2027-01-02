/**
 * Client Wave C9 — L2/L3 Behavioral Parity Tests (v1.13c).
 *
 * Covers ALL 16 P2-E opcodes (`#2138`, completing 65/65):
 * `0x26, 0x29, 0x57, 0x61, 0x63, 0x66, 0x7A, 0x7B, 0x8A, 0x8D, 0x8E, 0x9E, 0x9F, 0xA0, 0xA1, 0xA2`
 */
import { describe, expect, it } from 'vitest'
import { OnlineSession } from '../../src/client/session/online-session.ts'
import { buildNpcMenuOptions } from '../../src/client/ui/panels/npc-dialog-menu.ts'
import { WorldPanelsHud } from '../../src/client/ui/world-panels.ts'
import { ClientWorld } from '../../src/client/world/client-world.ts'
import { getTownNpcDescriptorByHcIdx } from '../../src/common/units/npc-table.ts'
import { encode0x5BPlayerInGame } from '../../src/netproto/d2gs/s2c/party.ts'
import { encode0xACAssignNpc } from '../../src/netproto/d2gs/s2c/units.ts'
import { decodeD2gsS2cPacket } from '../../src/netproto/index.ts'

function u16(v: number): [number, number] {
  return [v & 0xff, (v >>> 8) & 0xff]
}

function u32(v: number): [number, number, number, number] {
  const n = v >>> 0
  return [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff]
}

function asciiZ(s: string): number[] {
  return [...Array.from(s, (c) => c.charCodeAt(0) & 0xff), 0]
}

function pkt26(chatType: number, unitType: number, unitId: number, nick: string, msg: string): Uint8Array {
  return Uint8Array.from([0x26, chatType, 0, unitType, ...u32(unitId), 0, 0, ...asciiZ(nick), ...asciiZ(msg)])
}

function pkt29(words: Record<number, number>): Uint8Array {
  const buf = new Uint8Array(97)
  buf[0] = 0x29
  const dv = new DataView(buf.buffer)
  for (const [k, v] of Object.entries(words)) {
    dv.setUint16(1 + Number(k) * 2, v & 0xffff, true)
  }
  return buf
}

function pkt28(words: Record<number, number>): Uint8Array {
  const buf = new Uint8Array(103)
  buf[0] = 0x28
  buf[1] = 6 // updateType === 6: direct player quest record copy
  const dv = new DataView(buf.buffer)
  for (const [k, v] of Object.entries(words)) {
    dv.setUint16(7 + Number(k) * 2, v & 0xffff, true)
  }
  return buf
}

function pkt57(
  monsterId: number,
  unitType: number,
  nameSeed: number,
  mods: [number, number, number],
  champion: number,
): Uint8Array {
  return Uint8Array.from([0x57, ...u32(monsterId), unitType, ...u16(nameSeed), mods[0], mods[1], mods[2], 0, ...u16(champion)])
}

function pkt63(unitId: number, header: number, bits: readonly number[]): Uint8Array {
  const buf = new Uint8Array(21)
  buf[0] = 0x63
  buf.set(u32(unitId), 1)
  buf.set(u16(header), 5)
  for (const b of bits) {
    buf[7 + (b >>> 3)]! |= 1 << (b & 7)
  }
  return buf
}

function pkt7A(action: number, petType: number, classId: number, ownerId: number, petId: number): Uint8Array {
  return Uint8Array.from([0x7a, action, petType, ...u16(classId), ...u32(ownerId), ...u32(petId)])
}

function pkt7B(slot: number, word: number, itemId = 0xffffffff): Uint8Array {
  return Uint8Array.from([0x7b, slot, ...u16(word), ...u32(itemId)])
}

function pkt7F(isPlayer: number, lifePct: number, unitId: number, areaId: number): Uint8Array {
  return Uint8Array.from([0x7f, isPlayer, ...u16(lifePct), ...u32(unitId), ...u16(areaId)])
}

function pkt81(
  petType: number,
  classId: number,
  ownerId: number,
  mercId: number,
  seed: number,
  nameDword: number,
): Uint8Array {
  return Uint8Array.from([0x81, petType, ...u16(classId), ...u32(ownerId), ...u32(mercId), ...u32(seed), ...u32(nameDword)])
}

function pkt8A(unitType: number, id: number): Uint8Array {
  return Uint8Array.from([0x8a, unitType, ...u32(id)])
}

function pkt8B(unitId: number, state: number): Uint8Array {
  return Uint8Array.from([0x8b, ...u32(unitId), state])
}

function pkt8D(unitId: number, partyId: number): Uint8Array {
  return Uint8Array.from([0x8d, ...u32(unitId), ...u16(partyId)])
}

function pkt8E(assign: number, ownerId: number, corpseId: number): Uint8Array {
  return Uint8Array.from([0x8e, assign, ...u32(ownerId), ...u32(corpseId)])
}

function spawnMonster(world: ClientWorld, id: number, classId: number, x = 5100, y = 5100) {
  world.apply({
    type: 'UnitAssign',
    unit: { unitType: 'monster', id, classId, x, y, mode: 1, lifePct: 128 },
  })
  return world.getUnit('monster', id)!
}

function spawnPlayer(world: ClientWorld, id: number, name = 'Hero', isSelf = false) {
  world.apply({
    type: 'UnitAssign',
    isSelf,
    unit: { unitType: 'player', id, classId: 1, name, x: 5000, y: 5000, mode: 1, lifePct: 128 },
  })
  if (isSelf) world.selfId = id
  return world.getUnit('player', id)!
}

function joinRoster(world: ClientWorld, playerId: number, charName: string, partyId = 0xffff) {
  world.apply(
    decodeD2gsS2cPacket(
      encode0x5BPlayerInGame({ playerId, charClass: 1, charName, charLevel: 30, partyId }),
    ),
  )
}

describe('Wave C9 L2/L3 parity — Final 16 P2-E S2C opcodes (#2138, 65/65)', () => {
  describe('0x26 ChatMessage (0x6FB5F9F0 -> 0x6FB2F780)', () => {
    it('overhead (chatType=5) drops unknown unit without creating a phantom player (0x6FB2FB3E)', () => {
      const world = new ClientWorld()
      spawnPlayer(world, 1, 'Self', true)
      world.apply(decodeD2gsS2cPacket(pkt26(0x05, 0, 999, 'Phantom', 'boo')))
      expect(world.getUnit('player', 999)).toBeUndefined()
      expect(world.chatLog).toHaveLength(0)

      // Invalid unitType > 5 also dropped without name fallback
      world.apply(decodeD2gsS2cPacket(pkt26(0x05, 9, 1, 'Self', 'bad-type')))
      expect(world.getUnit('player', 1)?.overheadText).toBeUndefined()
    })

    it('overhead (chatType=5) matches existing unit with unitId === 0 (0x6FB2F816) across unit types', () => {
      const world = new ClientWorld()
      const p0 = spawnPlayer(world, 0, 'ZeroPlayer', false)
      world.apply(decodeD2gsS2cPacket(pkt26(0x05, 0, 0, 'ZeroPlayer', 'hello zero')))
      expect(p0.overheadText).toBe('hello zero')

      const m0 = spawnMonster(world, 0, 154)
      world.apply(decodeD2gsS2cPacket(pkt26(0x05, 1, 0, '', 'charsi bark')))
      expect(m0.overheadText).toBe('charsi bark')
    })

    it('drops unrecognized chatTypes (0x00, 0x03, >= 0x08) in both L2 and L3 (0x6FB2FB63)', () => {
      const session = new OnlineSession()
      session.hudManager.resize(800, 600)
      for (const ct of [0x00, 0x03, 0x08, 0x10, 0xff]) {
        session.handleServerEvent(decodeD2gsS2cPacket(pkt26(ct, 0, 1, 'Spam', `bad-${ct}`)))
      }
      expect(session.world.chatLog).toHaveLength(0)
      expect(session.hudManager.leftPanel).not.toBe('recipescroll')

      // Handled chatType=1 still logs normally
      session.handleServerEvent(decodeD2gsS2cPacket(pkt26(0x01, 0, 1, 'Alice', 'valid')))
      expect(session.world.chatLog).toHaveLength(1)
    })
  })

  describe('0x29 GameQuestLog (0x6FB5C330 -> D2Common.#10795)', () => {
    it('writes strictly to gameQuests and NEVER copies into player quests or sets hasQuestInfo', () => {
      const world = new ClientWorld()
      expect(world.hasQuestInfo).toBe(false)
      expect(world.quests[6]).toBe(0)

      // 0x29 before any 0x28: must isolate game buffer from player buffer!
      world.apply(decodeD2gsS2cPacket(pkt29({ 1: 0x0001, 6: 0x0001, 14: 0x1005 })))
      expect(world.gameQuests[1]).toBe(0x0001)
      expect(world.gameQuests[6]).toBe(0x0001)
      expect(world.gameQuests[14]).toBe(0x1005)
      expect(world.quests[1]).toBe(0)
      expect(world.quests[6]).toBe(0)
      expect(world.quests[14]).toBe(0)
      expect(world.hasQuestInfo).toBe(false)

      // Subsequent 0x28 populates player quests and sets hasQuestInfo without clobbering gameQuests
      world.apply(decodeD2gsS2cPacket(pkt28({ 1: 0x0004, 6: 0x0000 })))
      expect(world.hasQuestInfo).toBe(true)
      expect(world.quests[1]).toBe(0x0004)
      expect(world.quests[6]).toBe(0)
      expect(world.gameQuests[1]).toBe(0x0001)
      expect(world.gameQuests[6]).toBe(0x0001)
    })
  })

  describe('0x57 MonsterEnchant (0x6FB5D560 -> 0x6FAD0F20)', () => {
    it('applies nameSeed, bossMods[0..2], flags (0x08 / 0x04), and executes 0x6FAD0F20 callbacks across default list & all 9 slots', () => {
      const world = new ClientWorld()
      const mon = spawnMonster(world, 50, 0) // skeleton1
      mon.stats.set(31, 100, 0) // armorclass
      mon.stats.set(39, 10, 0) // fire res
      mon.stats.set(41, 0, 0) // light res
      mon.stats.set(43, 0, 0) // cold res
      mon.stats.set(36, 0, 0) // phys res
      mon.monsterData18 = 77
      // Pre-populate slots 3..4 with uMod 11 (zero +0x18) and uMod 26 (MonTeleport 0xB8)
      mon.monUModSlots = [0, 0, 0, 11, 26, 0, 0, 0, 0]
      const prevPalette = mon.paletteIndex
      const prevCompSeq = mon.componentRefreshSeq

      // Send 0x57 with mods [9=FireEnchant(+75 fire), 28=StoneSkin(2x AC, +50 phys), 17=LightEnchant(+75 light)], champion=0
      world.apply(decodeD2gsS2cPacket(pkt57(50, 1, 0x1234, [9, 28, 17], 0)))

      expect(mon.nameSeed).toBe(0x1234)
      expect(mon.flags & 0x08).toBe(0x08)
      expect(mon.flags & 0x04).toBe(0)
      expect(mon.isUnique).toBe(true)
      expect(mon.isChampion).toBeFalsy()
      expect(mon.modifierEffectsSeq).toBe(1)
      expect(mon.componentRefreshSeq).toBeGreaterThan(prevCompSeq)
      // Default uMod 1 -> unique name generated from nameSeed; default uMod 3 -> boss light radius 7
      expect(mon.name).toBeTruthy()
      expect(mon.monsterLight?.radius).toBe(7)
      // Slot 0 (9): fire += 75 -> 85; Slot 1 (28): AC doubled 100->200, phys += 50 -> 50; Slot 2 (17): light += 75 -> 75
      expect(mon.stats.get(39)).toBe(85)
      expect(mon.stats.get(31)).toBe(200)
      expect(mon.stats.get(36)).toBe(50)
      expect(mon.stats.get(41)).toBe(75)
      // Preserved slot 3 (11) -> monsterData18 cleared; slot 4 (26) -> MonTeleport skill 0xB8 lvl 1 mode 4
      expect(mon.monsterData18).toBe(0)
      expect(mon.monsterSkills?.get(0xb8)).toEqual({ level: 1, mode: 4 })
      // Palette refreshed for unique (0x6fb039e0 roll in 9..38)
      expect(typeof mon.paletteIndex).toBe('number')
      expect(mon.paletteIndex).not.toBe(prevPalette)
    })

    it('enforces 0x6FAD0F3A (aUMods[0] === 0 skips callbacks), 2-immunity cap, champion light/flag, and never throws on unknown classId', () => {
      const world = new ClientWorld()
      const mZero = spawnMonster(world, 51, 0)
      world.apply(decodeD2gsS2cPacket(pkt57(51, 1, 0x0011, [0, 9, 17], 0)))
      expect(mZero.flags & 0x08).toBe(0x08)
      expect(mZero.modifierEffectsSeq).toBe(0) // aUMods[0] == 0 early return

      // 2-immunity cap (0x6FACFA77): Stone Skin still doubles AC before cap, skips +50 phys resist
      const mImm = spawnMonster(world, 52, 0)
      mImm.stats.set(31, 60, 0)
      mImm.stats.set(39, 100, 0)
      mImm.stats.set(43, 100, 0)
      mImm.stats.set(36, 10, 0)
      world.apply(decodeD2gsS2cPacket(pkt57(52, 1, 0x0022, [28, 17, 8], 1)))
      expect(mImm.flags & 0x0c).toBe(0x0c) // champion + unique
      expect(mImm.stats.get(31)).toBe(120) // AC doubled BEFORE immunity cap
      expect(mImm.stats.get(36)).toBe(10) // capped at 2 immunities
      expect(mImm.stats.get(41)).toBe(0)
      expect(mImm.monsterLight?.radius).toBe(7)

      // Unknown classId must never throw on live ingest and clears stale monsterLight (0x6FAD0520..2C)
      const mUnk = spawnMonster(world, 53, 0)
      mUnk.classId = 9999
      mUnk.monsterLight = { radius: 7, r: 10, g: 20, b: 30 }
      expect(() => world.apply(decodeD2gsS2cPacket(pkt57(53, 1, 0xffff, [9, 0, 0], 0)))).not.toThrow()
      expect(mUnk.modifierEffectsSeq).toBe(1)
      expect(mUnk.monsterLight).toBeUndefined()

      // Non-monster unitType != 1 is ignored (0x6FB5D569)
      const mSkip = spawnMonster(world, 54, 0)
      world.apply(decodeD2gsS2cPacket(pkt57(54, 0, 0x1234, [9, 0, 0], 1)))
      expect(mSkip.modifierEffectsSeq).toBe(0)
    })

    it('uses dedicated rank booleans (no pUnit+0xC4 flags 0x02/0x04 collision) and defaults unmatched champion title to Berserker (uMod 39, 0x2b4f)', () => {
      const world = new ClientWorld()
      world.lang = 'ENG'
      // Monster with unit.flags = 0x206 (SELECTABLE|ATTACKABLE|HIRELING) but NOT superunique/champion
      // must produce the exact same unique name, MonStats2 light (not champion LCG), and seed as flags=0!
      const mClean = spawnMonster(world, 540, 0)
      mClean.flags = 0
      mClean.name = 'RawName'
      world.apply(decodeD2gsS2cPacket(pkt57(540, 1, 0x1234, [9, 0, 0], 0)))

      const mFlagged = spawnMonster(world, 55, 0)
      mFlagged.flags = 0x206
      mFlagged.isSuperUnique = false
      mFlagged.isChampion = false
      mFlagged.name = 'RawName'
      world.apply(decodeD2gsS2cPacket(pkt57(55, 1, 0x1234, [9, 0, 0], 0)))
      expect(mFlagged.isUnique).toBe(true)
      expect(mFlagged.isChampion).toBe(false)
      expect(mFlagged.isSuperUnique).toBe(false)
      expect(mFlagged.name).toBe(mClean.name)
      expect(mFlagged.name).not.toBe('RawName')
      expect(mFlagged.name?.startsWith('Champion ')).toBe(false)
      expect(mFlagged.name?.startsWith('Berserker ')).toBe(false)
      expect(mFlagged.monsterLight).toEqual(mClean.monsterLight)
      expect(mFlagged.seed).toEqual(mClean.seed)

      // Without palette re-seeding (classId outside MonStats), unit.seed stays strictly {lo: nameSeed, hi: 666}
      // (neither skipped as superunique 0x02 nor stepped 3x by champion LCG 0x04)
      const mFlaggedNoPal = spawnMonster(world, 551, 0)
      mFlaggedNoPal.classId = 9999
      mFlaggedNoPal.flags = 0x206
      mFlaggedNoPal.isSuperUnique = false
      mFlaggedNoPal.isChampion = false
      world.apply(decodeD2gsS2cPacket(pkt57(551, 1, 0x1234, [9, 0, 0], 0)))
      expect(mFlaggedNoPal.seed).toEqual({ lo: 0x1234, hi: 666 })

      // Champion without uMod in {16,36,37,38}: loop at 0x6FAD075E..0x6FAD07A0 exits at ebx=4 -> Berserker (39, 0x2b4f)
      const mBerserk = spawnMonster(world, 56, 0)
      world.apply(decodeD2gsS2cPacket(pkt57(56, 1, 0x0022, [28, 0, 0], 1)))
      expect(mBerserk.isChampion).toBe(true)
      expect(mBerserk.name?.startsWith('Berserker')).toBe(true)

      // Champion with explicit uMod 16 -> Champion (0x0c94) overwrites default uMod 1
      const mChamp = spawnMonster(world, 57, 0)
      world.apply(decodeD2gsS2cPacket(pkt57(57, 1, 0x0022, [16, 0, 0], 1)))
      expect(mChamp.name?.startsWith('Champion')).toBe(true)

      // Default 'CHI' world.lang resolves localized Chinese champion prefixes (0x6FAD0620) instead of always 'ENG'
      const zhWorld = new ClientWorld()
      const mZhBerserk = spawnMonster(zhWorld, 58, 0)
      zhWorld.apply(decodeD2gsS2cPacket(pkt57(58, 1, 0x0022, [28, 0, 0], 1)))
      expect(mZhBerserk.name?.startsWith('狂戰士')).toBe(true)
      const mZhChamp = spawnMonster(zhWorld, 59, 0)
      zhWorld.apply(decodeD2gsS2cPacket(pkt57(59, 1, 0x0022, [16, 0, 0], 1)))
      expect(mZhChamp.name?.startsWith('頭目')).toBe(true)
    })
  })

  describe('0x61 PlayCutscene (0x6FB5F940 -> 0x6FB399A0)', () => {
    it('does NOT grant act-travel permission to world or Warriv/Meshif NPC menus (strictly quest-gated)', () => {
      const session = new OnlineSession()
      session.hudManager.resize(800, 600)
      session.handleServerEvent({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 1 })
      session.handleServerEvent({
        type: 'UnitAssign',
        isSelf: true,
        unit: { unitType: 0, id: 1, classId: 1, name: 'Hero', x: 5000, y: 5000 },
      })

      // Receiving 0x61 0x01 (d2intro) and 0x61 0x02 (ACT02START) sends C2S 0x48 but NEVER unlocks act travel
      session.handleServerEvent(decodeD2gsS2cPacket(new Uint8Array([0x61, 0x01])))
      session.handleServerEvent(decodeD2gsS2cPacket(new Uint8Array([0x61, 0x02])))
      expect(session.world.canGoToAct(1)).toBe(false)
      expect(session.world.canGoToAct(2)).toBe(false)
      expect(session.world.canGoToActFlags.size).toBe(0)
      expect(session.getSentCommands().some((c) => c.type === 'CancelController')).toBe(true)

      const warriv = getTownNpcDescriptorByHcIdx(155)!
      const meshif = getTownNpcDescriptorByHcIdx(210)!
      const emptyQuests = new Uint16Array(48)

      // Even if a caller supplies canGoToAct: () => true, travel_east stays locked without quest completion bit!
      expect(
        buildNpcMenuOptions(warriv, { questFlags: emptyQuests, canGoToAct: () => true }).some((o) => o.id === 'travel_east'),
      ).toBe(false)
      expect(
        buildNpcMenuOptions(meshif, { questFlags: emptyQuests, canGoToAct: () => true }).some((o) => o.id === 'travel_east'),
      ).toBe(false)
      expect(buildNpcMenuOptions(warriv, { canGoToAct: () => true }).some((o) => o.id === 'travel_east')).toBe(false)

      // Authentic quest completion bits unlock travel_east
      const a1Done = new Uint16Array(48)
      a1Done[6] = 1
      expect(buildNpcMenuOptions(warriv, { questFlags: a1Done }).some((o) => o.id === 'travel_east')).toBe(true)
      const a2Done = new Uint16Array(48)
      a2Done[14] = 1
      expect(buildNpcMenuOptions(meshif, { questFlags: a2Done }).some((o) => o.id === 'travel_east')).toBe(true)
    })
  })

  describe('0x63 WaypointMenu (0x6FB5F8B0 -> 0x6FB5AA20 -> D2Common.#10979)', () => {
    it('closes conflicting UI panels, unlocks bit 0 unconditionally, resets on 0x0000/0x0101, and safely drops invalid header', () => {
      const world = new ClientWorld()
      // Open conflicting panels: stash, cube, trade, NPC dialog
      const wAny = world as any
      wAny._npcInteraction = {
        ...wAny._npcInteraction,
        npcId: 77,
        window: 'shop',
        activeWindow: 'shop',
        stashOpen: true,
        cubeOpen: true,
      }
      wAny._trade.active = true
      wAny._trade.panelOpen = true
      wAny._awaitingArtisanConfirmNpcId = 77
      wAny._itemAcceptState = 1
      const prevCloseSeq = world.closeCancelablePanelsSeq

      // Invalid header 0x9999: dropped cleanly with ZERO mutation and NO panel close
      world.apply(decodeD2gsS2cPacket(pkt63(500, 0x9999, [1, 2, 3])))
      expect(world.waypointOpen).toBe(false)
      expect(world.waypoints.size).toBe(0)
      expect(world.npcInteraction.stashOpen).toBe(true)
      expect(world.closeCancelablePanelsSeq).toBe(prevCloseSeq)

      // Valid 0x0102 header with bit 0 clear -> closes conflicting panels, opens WP menu, bit 0 ORed in
      world.apply(decodeD2gsS2cPacket(pkt63(500, 0x0102, [4, 9])))
      expect(world.waypointOpen).toBe(true)
      expect(world.waypointUnitId).toBe(500)
      expect([...world.waypoints].sort((a, b) => a - b)).toEqual([0, 4, 9])
      expect(world.closeCancelablePanelsSeq).toBe(prevCloseSeq + 1)
      expect(world.npcInteraction.stashOpen).toBe(false)
      expect(world.npcInteraction.cubeOpen).toBe(false)
      expect(world.npcInteraction.npcId).toBeNull()
      expect(world.npcInteraction.window).toBe('none')
      expect(world.trade.active).toBe(false)
      expect(world.trade.panelOpen).toBe(false)

      // Header 0x0000 and 0x0101 reset all waypoints except bit 0
      world.apply(decodeD2gsS2cPacket(pkt63(501, 0x0000, [4, 9, 20])))
      expect([...world.waypoints]).toEqual([0])
      world.apply(decodeD2gsS2cPacket(pkt63(502, 0x0101, [5, 12, 38])))
      expect([...world.waypoints]).toEqual([0])
    })
  })

  describe('0x66 Ignore6 (0x6FB5C040 = bare ret)', () => {
    it('is a pure zero-side-effect no-op even when roster/pets match raw bytes', () => {
      const world = new ClientWorld()
      joinRoster(world, 2, 'Ally', 1)
      world.apply(decodeD2gsS2cPacket(pkt7F(1, 88, 2, 1)))
      const before = { ...world.party.get(2)! }
      const sortBefore = world.rosterSortSeq

      world.apply(decodeD2gsS2cPacket(Uint8Array.from([0x66, ...u32(2), ...u16(12)])))
      expect(world.party.get(2)).toEqual(before)
      expect(world.rosterSortSeq).toBe(sortBefore)
    })
  })

  describe('0x7A SummonAction (0x6FB5C720 -> 0x6FAD18C0 / 0x6FAD1840)', () => {
    it('registers ALL owners pets and hirelings at lifePct=100, keeps dead local merc on action=0, removes remote merc & non-merc pets, and preserves lifePct on existing node update', () => {
      const world = new ClientWorld()
      spawnPlayer(world, 1, 'Self', true)

      // 1. Remote player's hireling (petType=7, ownerId=2) MUST be registered in _pets without hijacking local _merc
      world.apply(decodeD2gsS2cPacket(pkt7A(1, 7, 338, 2, 200)))
      expect(world.pets.get(200)).toMatchObject({
        unitId: 200,
        ownerId: 2,
        petType: 7,
        classId: 338,
        lifePct: 100,
        lifePctScale: 100,
        isDead: false,
      })
      expect(world.merc).toBeNull()

      // 2. Local player's hireling (petType=7, ownerId=1) -> registered in _pets (lifePct=100) AND local _merc
      world.apply(decodeD2gsS2cPacket(pkt7A(1, 7, 271, 1, 100)))
      expect(world.pets.get(100)).toMatchObject({
        unitId: 100,
        ownerId: 1,
        petType: 7,
        classId: 271,
        lifePct: 100,
        lifePctScale: 100,
        isDead: false,
      })
      expect(world.merc?.mercId).toBe(100)
      expect(world.merc?.lifePct).toBe(100)
      expect(world.merc?.lifePctScale).toBe(100)

      // 3. Local player's skeleton (petType=1) -> new node starts at lifePct=100 (0x64)
      world.apply(decodeD2gsS2cPacket(pkt7A(1, 1, 363, 1, 300)))
      expect(world.pets.get(300)).toMatchObject({
        unitId: 300,
        ownerId: 1,
        petType: 1,
        lifePct: 100,
        lifePctScale: 100,
        isDead: false,
      })

      // Update local merc life to 42% via 0x7F
      world.apply(decodeD2gsS2cPacket(pkt7F(0, 42, 100, 1)))
      expect(world.pets.get(100)?.lifePct).toBe(42)

      // 4. action=0 on local merc (0x6FAD185F..0x6FAD1883): KEEP node in _pets, set isDead=true, preserve lifePct=42!
      world.apply(decodeD2gsS2cPacket(pkt7A(0, 0, 0, 0, 100)))
      expect(world.pets.has(100)).toBe(true)
      expect(world.pets.get(100)?.isDead).toBe(true)
      expect(world.pets.get(100)?.lifePct).toBe(42)
      expect(world.merc?.isDead).toBe(true)

      // 5. action=1 on EXISTING node (0x6FAD1937..0x6FAD194A): clears isDead=false WITHOUT resetting lifePct!
      world.apply(decodeD2gsS2cPacket(pkt7A(1, 7, 271, 1, 100)))
      expect(world.pets.get(100)?.isDead).toBe(false)
      expect(world.pets.get(100)?.lifePct).toBe(42)
      expect(world.merc?.lifePct).toBe(42)

      // 6. action=0 on remote player's merc -> REMOVED from _pets
      world.apply(decodeD2gsS2cPacket(pkt7A(0, 0, 0, 0, 200)))
      expect(world.pets.has(200)).toBe(false)

      // 7. action=0 on local non-merc pet -> REMOVED from _pets
      world.apply(decodeD2gsS2cPacket(pkt7A(0, 0, 0, 0, 300)))
      expect(world.pets.has(300)).toBe(false)

      // 8. 0x7F accepts petId === 0 (D2Client.dll 0x6FAD1960)
      world.apply(decodeD2gsS2cPacket(pkt7A(1, 1, 363, 1, 0)))
      world.apply(decodeD2gsS2cPacket(pkt7F(0, 55, 0, 1)))
      expect(world.pets.get(0)?.lifePct).toBe(55)
      expect(world.pets.get(0)?.lifePctScale).toBe(100)
    })

    it('resets lifePctScale=128 on STATE_REVIVE and preserves 0x81 arg0/arg1/arg2 across 0x7A(action=1) -> 0x0A -> 0xAC', () => {
      const world = new ClientWorld()
      spawnPlayer(world, 1, 'Self', true)

      // (a) STATE_REVIVE (state 96): 0x7A pet (scale=100) dropped to 0 via 0x7F, revived with 128-scale lifePct=64 (50%)
      const revMon = spawnMonster(world, 350, 363)
      world.apply(decodeD2gsS2cPacket(pkt7A(1, 1, 363, 1, 350)))
      world.apply(decodeD2gsS2cPacket(pkt7F(0, 0, 350, 1)))
      expect(world.pets.get(350)).toMatchObject({ lifePct: 0, lifePctScale: 100, isDead: true })
      revMon.lifePct = 64
      world.apply({ type: 'StateSet', unit: { unitType: 'monster', id: 350 }, state: 96, stats: [] })
      expect(world.pets.get(350)).toMatchObject({ lifePct: 64, lifePctScale: 128, isDead: false })

      // (b) 0x81 -> 0x7A(action=1) -> 0x0A -> 0xAC preserves arg0/arg1/arg2 (nameSeed/nameDword) across all 3 paths
      // Remote hireling (petType=7, owner=2)
      world.apply(decodeD2gsS2cPacket(pkt81(7, 338, 2, 201, 0xcafebabe, 0x00010003)))
      world.apply(decodeD2gsS2cPacket(pkt7A(1, 7, 338, 2, 201)))
      expect(world.pets.get(201)).toMatchObject({ arg0: 0xcafebabe, arg1: 0x00010003, arg2: 0 })
      world.apply(decodeD2gsS2cPacket(encode0xACAssignNpc({ id: 201, classId: 338, x: 5100, y: 5100, lifePct: 128, mode: 1 })))
      world.apply(decodeD2gsS2cPacket(Uint8Array.from([0x0a, 1, ...u32(201)])))
      expect(world.getUnit('monster', 201)).toBeUndefined()
      world.apply(decodeD2gsS2cPacket(encode0xACAssignNpc({ id: 201, classId: 338, x: 5102, y: 5102, lifePct: 128, mode: 1 })))
      expect(world.getUnit('monster', 201)?.nameSeed).toBe(0xcafebabe)

      // Local hireling (petType=7, owner=1)
      world.apply(decodeD2gsS2cPacket(pkt81(7, 271, 1, 101, 0xdeadbeef, 0x00020007)))
      world.apply(decodeD2gsS2cPacket(pkt7A(1, 7, 271, 1, 101)))
      expect(world.pets.get(101)).toMatchObject({ arg0: 0xdeadbeef, arg1: 0x00020007, arg2: 0 })

      // Non-merc 0x81 pet (petType=1, owner=1)
      world.apply(decodeD2gsS2cPacket(pkt81(1, 363, 1, 301, 0x11223344, 0x55667788)))
      world.apply(decodeD2gsS2cPacket(pkt7A(1, 1, 363, 1, 301)))
      expect(world.pets.get(301)).toMatchObject({ arg0: 0x11223344, arg1: 0x55667788, arg2: 0 })
    })
  })

  describe('0x7B AssignSkillHotkey (0x6FB5C6D0)', () => {
    it('enforces 16-slot bounds (0..15) and preserves multi-slot bindings in world AND live HUD sync, while interactive UI binds still deduplicate', () => {
      const session = new OnlineSession()
      session.hudManager.resize(800, 600)
      const world = session.world
      spawnPlayer(world, 1, 'Sorc', true)

      // Server sync binds right-hand Teleport (0x36) to BOTH slot 0 (F1) and slot 5 (F6) + slot 15 (max valid)
      world.apply(decodeD2gsS2cPacket(pkt7B(0, 0x0036, 0xffffffff)))
      world.apply(decodeD2gsS2cPacket(pkt7B(5, 0x0036, 0xffffffff)))
      world.apply(decodeD2gsS2cPacket(pkt7B(15, 0x0036, 0xffffffff)))
      expect(world.skillHotkeys.get(0)).toEqual({ hand: 'right', skill: 0x36, itemId: 0xffffffff })
      expect(world.skillHotkeys.get(5)).toEqual({ hand: 'right', skill: 0x36, itemId: 0xffffffff })
      expect(world.skillHotkeys.get(15)).toEqual({ hand: 'right', skill: 0x36, itemId: 0xffffffff })

      // Slot >= 16 is strictly out of bounds (D2Client.dll 0x6FAEDBA0..0x6FAEDCAC, D2Game.dll 0x6FC6BE83)
      world.apply(decodeD2gsS2cPacket(pkt7B(16, 0x0036, 0xffffffff)))
      world.apply(decodeD2gsS2cPacket(pkt7B(25, 0x0036, 0xffffffff)))
      expect(world.skillHotkeys.has(16)).toBe(false)
      expect(world.skillHotkeys.has(25)).toBe(false)

      // Live HUD sync (hud-world-sync.ts -> hotkeys.bindHotkey(..., false)) retains both F1 and F6!
      session.hudModel.syncFromWorld()
      expect(session.hudManager.hotkeys.bindings.get('F1')).toEqual({ side: 'right', skillId: 0x36 })
      expect(session.hudManager.hotkeys.bindings.get('F6')).toEqual({ side: 'right', skillId: 0x36 })
      expect(session.hudManager.hotkeys.bindings.get('SKILL16')).toEqual({ side: 'right', skillId: 0x36 })

      // Interactive HUD bindHotkey (default deduplicate=true) still removes duplicates across slots
      session.hudManager.hotkeys.bindHotkey('F3', 'right', 0x36, 0xffffffff)
      expect(session.hudManager.hotkeys.bindings.has('F1')).toBe(false)
      expect(session.hudManager.hotkeys.bindings.has('F6')).toBe(false)
      expect(session.hudManager.hotkeys.bindings.has('SKILL16')).toBe(false)
      expect(session.hudManager.hotkeys.bindings.get('F3')).toEqual({ side: 'right', skillId: 0x36 })

      // Interactive world.assignSkillHotkey (0x6FAED280) still deduplicates and enforces 0..15
      world.assignSkillHotkey(16, 'right', 0x36, 0xffffffff)
      expect(world.skillHotkeys.has(16)).toBe(false)
      world.assignSkillHotkey(2, 'right', 0x36, 0xffffffff)
      expect(world.skillHotkeys.has(0)).toBe(false)
      expect(world.skillHotkeys.has(5)).toBe(false)
      expect(world.skillHotkeys.has(15)).toBe(false)
      expect(world.skillHotkeys.get(2)).toEqual({ hand: 'right', skill: 0x36, itemId: 0xffffffff })
    })
  })

  describe('0x8A NPCWantsInteract (0x6FB5DB30 -> 0x6FAF7970)', () => {
    it('drops missing units without pending cache and ignores invalid unitType > 5', () => {
      const world = new ClientWorld()
      world.apply(decodeD2gsS2cPacket(pkt8A(1, 777)))
      // Spawn later — must NOT retroactively gain wantsInteract!
      const late = spawnMonster(world, 777, 154)
      expect(late.wantsInteract).toBeFalsy()

      // Invalid wire type > 5 must not fold to 'object'
      world.apply({ type: 'UnitAssign', unit: { unitType: 'object', id: 88, classId: 1, x: 5000, y: 5000, mode: 0 } })
      world.apply(decodeD2gsS2cPacket(pkt8A(7, 88)))
      world.apply({ type: 'Npc', kind: 'wantsInteract', unitType: 7, npcId: 88 })
      expect(world.getUnit('object', 88)?.wantsInteract).toBeFalsy()
    })

    it('act5pow (534): emits 0x11FF when monsterData3C is unset/-1 and 0x11FB otherwise, WITHOUT overlay 0x48 or wantsInteract', () => {
      const world = new ClientWorld()
      const pow = spawnMonster(world, 401, 0x216) // act5pow = 534
      world.drainWorldSoundRequests()

      world.apply(decodeD2gsS2cPacket(pkt8A(1, 401)))
      expect(pow.wantsInteract).toBeFalsy()
      expect(pow.overlays.some((o) => o.overlayId === 0x48 || o.token === 'npcalert')).toBe(false)
      expect(world.drainWorldSoundRequests().map((s) => s.soundId)).toEqual([0x11ff])

      pow.monsterData3C = -1
      world.apply(decodeD2gsS2cPacket(pkt8A(1, 401)))
      expect(world.drainWorldSoundRequests().map((s) => s.soundId)).toEqual([0x11ff])

      pow.monsterData3C = 42
      world.apply(decodeD2gsS2cPacket(pkt8A(1, 401)))
      expect(pow.wantsInteract).toBeFalsy()
      expect(pow.overlays.some((o) => o.overlayId === 0x48 || o.token === 'npcalert')).toBe(false)
      expect(world.drainWorldSoundRequests().map((s) => s.soundId)).toEqual([0x11fb])
    })

    it('attaches overlay 0x48 (npcalert) + wantsInteract on regular NPC (incl. id=0) and skips currently interacting NPC', () => {
      const world = new ClientWorld()
      const akara = spawnMonster(world, 0, 148)
      world.apply(decodeD2gsS2cPacket(pkt8A(1, 0)))
      expect(akara.wantsInteract).toBe(true)
      expect(akara.overlays.some((o) => o.overlayId === 0x48 || o.token === 'npcalert')).toBe(true)

      const charsi = spawnMonster(world, 20, 154)
      ;(world as any)._npcInteraction = { ...(world as any)._npcInteraction, npcId: 20, unitType: undefined }
      world.apply(decodeD2gsS2cPacket(pkt8A(1, 20)))
      expect(charsi.wantsInteract).toBeFalsy()
      expect(charsi.overlays.some((o) => o.overlayId === 0x48)).toBe(false)
      // 0x6FAF6150 queries monster table [1] only, so object id=20 is NOT suppressed when unitType is undefined
      world.apply({ type: 'UnitAssign', unit: { unitType: 'object', id: 20, classId: 1, x: 5050, y: 5050, mode: 0 } })
      world.apply(decodeD2gsS2cPacket(pkt8A(2, 20)))
      expect(world.getUnit('object', 20)?.wantsInteract).toBe(true)
    })

    it('act2guard2 (331): attaches overlay 0x48 and emits 0x0F8F only when no NPC interact, quest 0x0C bits 1 & 8 clear, and no object 0x13E in mode 2', () => {
      const world = new ClientWorld()
      const guard = spawnMonster(world, 3310, 0x14b) // act2guard2 = 331
      world.drainWorldSoundRequests()

      // Clear quest 0x0C, no interacting NPC, no object 0x13E mode 2 -> overlay + 0x0F8F
      world.apply(decodeD2gsS2cPacket(pkt8A(1, 3310)))
      expect(guard.wantsInteract).toBe(true)
      expect(guard.overlays.some((o) => o.overlayId === 0x48 || o.token === 'npcalert')).toBe(true)
      expect(world.drainWorldSoundRequests().map((s) => s.soundId)).toEqual([0x0f8f])

      // Object 0x13E in mode 2 (0x6FAF5E30) suppresses 0x0F8F
      world.apply({ type: 'UnitAssign', unit: { unitType: 'object', id: 900, classId: 0x13e, x: 5050, y: 5050, mode: 2 } })
      world.apply(decodeD2gsS2cPacket(pkt8A(1, 3310)))
      expect(world.drainWorldSoundRequests().some((s) => s.soundId === 0x0f8f)).toBe(false)

      // Object back to mode 0, but interacting with another NPC -> suppresses 0x0F8F
      world.getUnit('object', 900)!.mode = 0
      ;(world as any)._npcInteraction = { ...(world as any)._npcInteraction, npcId: 99, unitType: 1 }
      world.apply(decodeD2gsS2cPacket(pkt8A(1, 3310)))
      expect(world.drainWorldSoundRequests().some((s) => s.soundId === 0x0f8f)).toBe(false)

      // Clear NPC interact; quest 0x0C bit 1 (0x0002) or bit 8 (0x0100) suppresses 0x0F8F
      ;(world as any)._npcInteraction = { ...(world as any)._npcInteraction, npcId: null }
      world.apply(decodeD2gsS2cPacket(pkt28({ 0x0c: 1 << 1 })))
      world.apply(decodeD2gsS2cPacket(pkt8A(1, 3310)))
      expect(world.drainWorldSoundRequests().some((s) => s.soundId === 0x0f8f)).toBe(false)

      world.apply(decodeD2gsS2cPacket(pkt28({ 0x0c: 1 << 8 })))
      world.apply(decodeD2gsS2cPacket(pkt8A(1, 3310)))
      expect(world.drainWorldSoundRequests().some((s) => s.soundId === 0x0f8f)).toBe(false)
    })
  })

  describe('0x8D AssignPlayerToParty (0x6FB5D780)', () => {
    it('drops missing roster entry, writes ONLY partyId (preserving 0x8B partyState), treats partyId=0 as valid, and bumps rosterSortSeq', () => {
      const world = new ClientWorld()
      // Missing player -> NO phantom roster entry!
      const sort0 = world.rosterSortSeq
      world.apply(decodeD2gsS2cPacket(pkt8D(42, 3)))
      expect(world.party.has(42)).toBe(false)
      expect(world.rosterSortSeq).toBe(sort0)

      // Existing player with 0x8B partyState = 2 (invited)
      joinRoster(world, 2, 'Barb', 0xffff)
      world.apply(decodeD2gsS2cPacket(pkt8B(2, 2)))
      expect(world.party.get(2)?.partyState).toBe(2)

      // 0x8D assigns partyId = 0 (valid!) -> partyState stays 2, rosterSortSeq bumps
      const sort1 = world.rosterSortSeq
      world.apply(decodeD2gsS2cPacket(pkt8D(2, 0)))
      expect(world.party.get(2)?.partyId).toBe(0)
      expect(world.party.get(2)?.partyState).toBe(2)
      expect(world.rosterSortSeq).toBe(sort1 + 1)

      // 0x8D assigns another partyId = 7 -> partyState still preserved (not forced to 1!)
      world.apply(decodeD2gsS2cPacket(pkt8D(2, 7)))
      expect(world.party.get(2)?.partyId).toBe(7)
      expect(world.party.get(2)?.partyState).toBe(2)

      // 0x8D assigns 0xFFFF (unpartied) -> partyState still preserved
      world.apply(decodeD2gsS2cPacket(pkt8D(2, 0xffff)))
      expect(world.party.get(2)?.partyId).toBe(0xffff)
      expect(world.party.get(2)?.partyState).toBe(2)

      // WorldPanelsHud partyId=0 sweep: only 0xFFFF is no-party, and 0x6FB255D0 requires partyCount > 1
      const wp = new WorldPanelsHud()
      wp.localPartyId = 0
      expect(wp.isLocalPlayerInParty()).toBe(false)
      wp.partyMembers = [{ unitId: 2, partyId: 0, partyState: 0 } as any]
      expect(wp.isLocalPlayerInParty()).toBe(true)
      expect(wp.isMemberInLocalParty({ unitId: 2, partyId: 0, partyState: 0 })).toBe(true)
      expect(wp.isMemberInAnyParty({ unitId: 3, partyId: 0, partyState: 0 })).toBe(true)
      wp.localPartyId = 0xffff
      expect(wp.isLocalPlayerInParty()).toBe(false)
      expect(wp.isMemberInAnyParty({ unitId: 3, partyId: 0xffff, partyState: 0 })).toBe(false)
    })
  })

  describe('0x8E CorpseAssign (0x6FB5D130 -> 0x6FB4D760 / 0x6FB4D700)', () => {
    it('links corpseIds onto roster (dedup + prepend, incl. corpseId=0) and enforces ownerId match on unassign', () => {
      const world = new ClientWorld()
      joinRoster(world, 1, 'Alice')
      joinRoster(world, 2, 'Bob')

      // Assign corpseId=0 and corpseId=500 to Alice (prepend order: [500, 0]), duplicate 0 is deduped
      world.apply(decodeD2gsS2cPacket(pkt8E(1, 1, 0)))
      world.apply(decodeD2gsS2cPacket(pkt8E(1, 1, 500)))
      world.apply(decodeD2gsS2cPacket(pkt8E(1, 1, 0)))
      expect(world.corpses.get(0)).toBe(1)
      expect(world.corpses.get(500)).toBe(1)
      expect(world.party.get(1)?.corpseIds).toEqual([500, 0])

      // Bob (wrong owner) or unknown player 99 attempting to unassign Alice's corpse 500 -> MUST NOT remove!
      world.apply(decodeD2gsS2cPacket(pkt8E(0, 2, 500)))
      world.apply(decodeD2gsS2cPacket(pkt8E(0, 99, 500)))
      expect(world.corpses.get(500)).toBe(1)
      expect(world.party.get(1)?.corpseIds).toEqual([500, 0])

      // Alice unassigns 500 and 0 -> cleanly removed
      world.apply(decodeD2gsS2cPacket(pkt8E(0, 1, 500)))
      expect(world.corpses.has(500)).toBe(false)
      expect(world.party.get(1)?.corpseIds).toEqual([0])
      world.apply(decodeD2gsS2cPacket(pkt8E(0, 1, 0)))
      expect(world.corpses.has(0)).toBe(false)
      expect(world.party.get(1)?.corpseIds).toEqual([])

      // Sentinel ownerId=0xFFFFFFFF without active roster entry must NOT insert an undeletable orphan in _corpses
      world.apply(decodeD2gsS2cPacket(pkt8E(1, 0xffffffff, 777)))
      expect(world.corpses.has(777)).toBe(false)
    })
  })

  describe('0x9E..0xA2 MonsterStat* (0x6FB5EA40 -> 0x6FB5E3F0 / #10887 / #10551)', () => {
    it('drops missing monster units immediately without buffering in _pendingMercStats', () => {
      const world = new ClientWorld()
      world.apply(decodeD2gsS2cPacket(Uint8Array.from([0x9e, 12, ...u32(888), 50])))
      world.apply(decodeD2gsS2cPacket(Uint8Array.from([0x9e, 39, ...u32(888), 77])))
      world.apply(decodeD2gsS2cPacket(Uint8Array.from([0xa1, 13, ...u32(888), 99])))
      expect((world as any)._pendingMercStats.size).toBe(0)
      // Spawning monster 888 later must NOT inherit dropped pre-spawn stats (default monstats lvl != 50)!
      const late = spawnMonster(world, 888, 338)
      expect(late.stats.get(12)).not.toBe(50)
      expect(late.stats.get(39)).not.toBe(77)
      expect(late.stats.has(13)).toBe(false)
    })

    it('applies to ANY monster (not just local merc), uses signed 32-bit add for 0xA1/0xA2 (preserving negative stats and unsigned >2^31 XP), and runs 0x6FB32FE0 on stat 12', () => {
      const world = new ClientWorld()
      spawnPlayer(world, 1, 'Self', true)

      // 1. Ordinary non-merc monster (id=301): negative resist + 0xA1/0xA2 add stays negative (no >>> 0 overflow!)
      const zombie = spawnMonster(world, 301, 5)
      world.apply(decodeD2gsS2cPacket(Uint8Array.from([0xa0, 39, ...u32(301), ...u32(-50)])))
      expect(zombie.stats.get(39)).toBe(-50)
      world.apply(decodeD2gsS2cPacket(Uint8Array.from([0xa1, 39, ...u32(301), 10])))
      expect(zombie.stats.get(39)).toBe(-40)
      world.apply(decodeD2gsS2cPacket(Uint8Array.from([0xa0, 41, ...u32(301), ...u32(-1000)])))
      world.apply(decodeD2gsS2cPacket(Uint8Array.from([0xa2, 41, ...u32(301), ...u16(300)])))
      expect(zombie.stats.get(41)).toBe(-700)

      // 0x9E / 0x9F also work on non-merc monsters
      world.apply(decodeD2gsS2cPacket(Uint8Array.from([0x9e, 0, ...u32(301), 45])))
      world.apply(decodeD2gsS2cPacket(Uint8Array.from([0x9f, 31, ...u32(301), ...u16(1234)])))
      expect(zombie.stats.get(0)).toBe(45)
      expect(zombie.stats.get(31)).toBe(1234)
      // Non-hireling monster stat 12 writes level cleanly without false hireling equip recalc
      world.apply(decodeD2gsS2cPacket(Uint8Array.from([0x9e, 12, ...u32(301), 18])))
      expect(zombie.stats.get(12)).toBe(18)
      expect(zombie.equipmentRecalcSeq).toBe(0)

      // 2. Hireling monster (flags |= 0x200): stat 12 triggers recalcUnitEquipment0x6FB32FE0 on ALL 5 opcodes!
      const merc = spawnMonster(world, 401, 338)
      world.apply({ type: 'Merc', kind: 'assign', source: 0x81, petType: 7, ownerId: 1, mercId: 401, classId: 338, nameId: 1, seed: 1 })
      const seq0 = merc.equipmentRecalcSeq

      // Non-level stat does NOT trigger recalc
      world.apply(decodeD2gsS2cPacket(Uint8Array.from([0x9e, 0, ...u32(401), 120])))
      expect(merc.equipmentRecalcSeq).toBe(seq0)

      // 0x9E, 0x9F, 0xA0, 0xA1, 0xA2 with stat 12 each invoke 0x6FB5E3F0 -> 0x6FB32FE0!
      world.apply(decodeD2gsS2cPacket(Uint8Array.from([0x9e, 12, ...u32(401), 10])))
      expect(merc.stats.get(12)).toBe(10)
      expect(merc.equipmentRecalcSeq).toBe(seq0 + 1)

      world.apply(decodeD2gsS2cPacket(Uint8Array.from([0x9f, 12, ...u32(401), ...u16(20)])))
      expect(merc.stats.get(12)).toBe(20)
      expect(merc.equipmentRecalcSeq).toBe(seq0 + 2)

      world.apply(decodeD2gsS2cPacket(Uint8Array.from([0xa0, 12, ...u32(401), ...u32(30)])))
      expect(merc.stats.get(12)).toBe(30)
      expect(merc.equipmentRecalcSeq).toBe(seq0 + 3)

      world.apply(decodeD2gsS2cPacket(Uint8Array.from([0xa1, 12, ...u32(401), 1])))
      expect(merc.stats.get(12)).toBe(31)
      expect(merc.equipmentRecalcSeq).toBe(seq0 + 4)

      world.apply(decodeD2gsS2cPacket(Uint8Array.from([0xa2, 12, ...u32(401), ...u16(2)])))
      expect(merc.stats.get(12)).toBe(33)
      expect(merc.equipmentRecalcSeq).toBe(seq0 + 5)

      // Stat 13 (experience) above 2^31 stays unsigned!
      world.apply(decodeD2gsS2cPacket(Uint8Array.from([0xa0, 13, ...u32(401), ...u32(0x90000000)])))
      world.apply(decodeD2gsS2cPacket(Uint8Array.from([0xa2, 13, ...u32(401), ...u16(0x1234)])))
      expect(merc.stats.get(13)).toBe(0x90001234)
      expect(world.merc?.exp).toBe(0x90001234)
    })
  })
})
