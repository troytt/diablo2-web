/**
 * Client Wave C5 — L2/L3 Semantic Parity Regression Suite (v1.13c).
 *
 * Verifies every sub-defect across all 13 P2-A client S2C opcodes (`#2138`):
 * `0x00, 0x01, 0x02, 0x04, 0x05, 0x5B, 0x5C, 0x5F, 0x73, 0x90, 0x92, 0xAF, 0xB4`
 *
 * Ground truth: `D2Client.dll` v1.13c handlers (`0x6FB5C520`, `0x6FB5FA90`, `0x6FB5C4F0`,
 * `0x6FB5DFE0`, `0x6FB5CB70`, `0x6FB5D8F0`, `0x6FB4E280`, `0x6FB5C050`, `0x6FB5EEE0`,
 * `0x6FB5D220`, `0x6FB5E230`, `0x6FB5D46A`, `0x6FB5CBF0`).
 */
import { describe, expect, it } from 'vitest'
import {
  D2gsAdapter,
  D2gsSession,
  createMemoryStreamPair,
  decode0x00GameLoading,
  decode0x01GameFlags,
  decode0x02GameLogonSuccess,
  decode0x04LoadDone,
  decode0x05UnloadDone,
  decode0x5BPlayerInGame,
  decode0x5CPlayerLeftGame,
  decode0x5FPortalFlags,
  decode0x73CreateMissile,
  decode0x90PartyMemberPos,
  decode0x92RemoveUnitItems,
  decode0xAFCompressionInfo,
  decode0xB4TimeoutReason,
  decodeD2gsS2cPacket,
  type ItemData,
} from '../../src/netproto/index.ts'
import { FakeClock } from '../../src/netproto/core/clock.ts'
import { getCanonicalItemDataTables } from '../../src/client/world/item-tables-provider.ts'
import {
  ACT_UNLOAD_TIMEOUT_MS_113C,
  ClientWorld,
  PORTAL_LEVEL_IDS_113C,
  getPortalLevelBit113c,
} from '../../src/client/world/client-world.ts'
import { HudModel } from '../../src/client/ui-model/hud-model.ts'
import { OnlineSession } from '../../src/client/session/online-session.ts'
import { formatLobbyGameEnterError } from '../../src/client/session/active-char-lock.ts'

function assignSelf(world: ClientWorld, id = 1, level = 30): void {
  world.apply({
    type: 'UnitAssign',
    isSelf: true,
    unit: { unitType: 0, id, classId: 1, name: 'SorcHero', x: 5000, y: 5000, lifePct: 128 },
  })
  world.apply({ type: 'StatSet', stat: 12, value: level })
}

function wire0x5B(opts: {
  unitId: number
  charClass?: number
  charName: string
  charLevel?: number
  partyId?: number
  relation?: number
  rosterWord44?: number
  suffix1?: string
  suffix2?: string
}): Uint8Array {
  const enc = new TextEncoder()
  const s1 = enc.encode(opts.suffix1 ?? '')
  const s2 = enc.encode(opts.suffix2 ?? '')
  const totalLen = 0x22 + s1.length + 1 + s2.length + 1
  const pkt = new Uint8Array(totalLen)
  const dv = new DataView(pkt.buffer)
  pkt[0] = 0x5b
  dv.setUint16(1, totalLen, true)
  dv.setUint32(3, opts.unitId >>> 0, true)
  pkt[7] = (opts.charClass ?? 1) & 0xff
  const nameBytes = enc.encode(opts.charName)
  pkt.set(nameBytes.subarray(0, 15), 8)
  dv.setUint16(0x18, (opts.charLevel ?? 10) & 0xffff, true)
  dv.setUint16(0x1a, (opts.partyId ?? 0xffff) & 0xffff, true)
  dv.setUint16(0x1c, 0, true)
  dv.setUint16(0x1e, (opts.relation ?? 0) & 0xffff, true)
  dv.setUint16(0x20, (opts.rosterWord44 ?? 0) & 0xffff, true)
  pkt.set(s1, 0x22)
  pkt[0x22 + s1.length] = 0
  pkt.set(s2, 0x22 + s1.length + 1)
  pkt[totalLen - 1] = 0
  return pkt
}

function wire0x5C(playerId: number): Uint8Array {
  const pkt = new Uint8Array(5)
  pkt[0] = 0x5c
  new DataView(pkt.buffer).setUint32(1, playerId >>> 0, true)
  return pkt
}

function wire0x8E(assign: number, ownerId: number, corpseId: number): Uint8Array {
  const pkt = new Uint8Array(10)
  const dv = new DataView(pkt.buffer)
  pkt[0] = 0x8e
  pkt[1] = assign & 0xff
  dv.setUint32(2, ownerId >>> 0, true)
  dv.setUint32(6, corpseId >>> 0, true)
  return pkt
}

function wire0x90(unitId: number, x: number, y: number): Uint8Array {
  const pkt = new Uint8Array(13)
  const dv = new DataView(pkt.buffer)
  pkt[0] = 0x90
  dv.setUint32(1, unitId >>> 0, true)
  dv.setInt32(5, x | 0, true)
  dv.setInt32(9, y | 0, true)
  return pkt
}

function wire0x73(opts: {
  classId: number
  x?: number
  y?: number
  targetX?: number
  targetY?: number
  remainingFrames?: number
  ownerType?: number
  ownerId?: number
  level?: number
  pierceIdx?: number
}): Uint8Array {
  const pkt = new Uint8Array(32)
  const dv = new DataView(pkt.buffer)
  pkt[0] = 0x73
  dv.setUint32(1, 0, true)
  dv.setUint16(5, opts.classId & 0xffff, true)
  dv.setInt32(7, (opts.x ?? 5010) | 0, true)
  dv.setInt32(11, (opts.y ?? 5020) | 0, true)
  dv.setInt32(15, (opts.targetX ?? 5050) | 0, true)
  dv.setInt32(19, (opts.targetY ?? 5060) | 0, true)
  dv.setUint16(23, (opts.remainingFrames ?? 10) & 0xffff, true)
  pkt[25] = (opts.ownerType ?? 0) & 0xff
  dv.setUint32(26, (opts.ownerId ?? 1) >>> 0, true)
  pkt[30] = (opts.level ?? 3) & 0xff
  pkt[31] = (opts.pierceIdx ?? 0) & 0xff
  return pkt
}

function wire0x92(unitType: number, unitId: number): Uint8Array {
  const pkt = new Uint8Array(6)
  pkt[0] = 0x92
  pkt[1] = unitType & 0xff
  new DataView(pkt.buffer).setUint32(2, unitId >>> 0, true)
  return pkt
}

function makeItem(opts: {
  id: number
  code: string
  container: 'equipment' | 'inventory' | 'merc' | 'stash' | 'tradeSelf'
  ownerType?: 0 | 1
  ownerId?: number
  bodyLoc?: number
  identified?: boolean
  broken?: boolean
  rawFlags?: number
  reqLevel?: number
  ilvl?: number
  uniqueItemId?: number
  quality?: ItemData['quality']
}): ItemData {
  const identified = opts.identified ?? true
  const rawFlags =
    opts.rawFlags ?? ((identified ? 0x10 : 0) | (opts.broken ? 0x100 : 0))
  return {
    id: opts.id,
    itemId: opts.id,
    opcode: opts.ownerId !== undefined ? 0x9d : 0x9c,
    action: opts.container === 'equipment' || opts.container === 'merc' ? 0x06 : 0x04,
    category: 4,
    flags: rawFlags,
    rawFlags,
    version: 101,
    location: opts.container === 'equipment' || opts.container === 'merc' ? 1 : 0,
    container: opts.container,
    ownerType: opts.ownerType,
    ownerId: opts.ownerId,
    bodyLoc: opts.bodyLoc ?? 0,
    equippedSlot: opts.bodyLoc ?? 0,
    gridX: 0,
    gridY: 0,
    storePage: opts.container === 'stash' ? 4 : opts.container === 'inventory' ? 1 : 0,
    storagePage: opts.container === 'stash' ? 4 : opts.container === 'inventory' ? 1 : 0,
    worldX: 0,
    worldY: 0,
    x: 0,
    y: 0,
    code: opts.code,
    rawCode: opts.code.padEnd(4, ' '),
    compact: false,
    simple: false,
    identified,
    socketed: false,
    ethereal: false,
    runeword: false,
    personalized: false,
    isEar: false,
    newItem: false,
    starterItem: false,
    broken: opts.broken ?? false,
    inSocket: false,
    equipped: opts.container === 'equipment' || opts.container === 'merc',
    socketedChildCount: 0,
    usedSockets: 0,
    totalSockets: 0,
    quality: opts.quality ?? 4,
    ilvl: opts.ilvl ?? 20,
    uniqueItemId: opts.uniqueItemId,
    invWidth: 1,
    invHeight: 1,
    stats: [],
    setBonusStats: [],
    runewordStats: [],
    ...(opts.reqLevel !== undefined ? ({ reqLevel: opts.reqLevel } as Record<string, unknown>) : {}),
  } as ItemData
}

function createTestSession(): OnlineSession {
  const session = new OnlineSession()
  session.hudManager.resize(800, 600)
  ;(session as unknown as { phaseValue: string }).phaseValue = 'entering-game'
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

describe('Wave C5 — Lifecycle opcodes 0x00, 0x01, 0x02, 0x04, 0x05, 0xAF', () => {
  it('0x00 GameLoading, 0x02 GameLogonSuccess, and 0xAF CompressionInfo never spuriously set world.loading=true', () => {
    const world = new ClientWorld()
    world.apply(decode0x04LoadDone(new Uint8Array([0x04])))
    expect(world.loading).toBe(false)

    // 0x00 is bare ret no-op (0x6FB5C520)
    world.apply(decode0x00GameLoading(new Uint8Array([0x00])))
    expect(world.loading).toBe(false)

    // 0x02 increments counter without mutating loading (0x6FB5C4F0)
    world.apply(decode0x02GameLogonSuccess(new Uint8Array([0x02])))
    expect(world.loading).toBe(false)
    expect(world.gameLogonSuccessCount).toBe(1)

    // 0xAF sets serverConnected & compressionMode without mutating loading (0x6FB5D46A)
    world.apply(decode0xAFCompressionInfo(new Uint8Array([0xaf, 0x01])))
    expect(world.loading).toBe(false)
    expect(world.serverConnected).toBe(true)
    expect(world.compressionMode).toBe(1)

    // End-to-end D2gsSession -> D2gsAdapter -> ClientWorld forwards 0xAF CompressionInfo live
    const clock = new FakeClock(1_000)
    const [client, server] = createMemoryStreamPair()
    const d2gsSession = new D2gsSession({
      stream: client,
      logon: { gameHash: 1, gameToken: 1, charClass: 1, charName: 'SorcHero' },
      clock,
    })
    const adapter = new D2gsAdapter({
      session: d2gsSession,
      tables: getCanonicalItemDataTables(),
      clock,
    })
    const liveWorld = new ClientWorld()
    liveWorld.apply(decode0x04LoadDone(new Uint8Array([0x04])))
    expect(liveWorld.loading).toBe(false)
    adapter.onEvent((ev) => liveWorld.apply(ev))

    server.write(new Uint8Array([0xaf, 0x01]))
    expect(liveWorld.serverConnected).toBe(true)
    expect(liveWorld.compressionMode).toBe(1)
    expect(liveWorld.loading).toBe(false)
    d2gsSession.leaveAndClose()
  })

  it('0x01 GameFlags persists full 32-bit arenaFlags ([0x6FB9264C]) and surfaces it in HudModelSnapshot', () => {
    const world = new ClientWorld()
    const hud = new HudModel({ world })
    const pkt = new Uint8Array([0x01, 0x01, 0x05, 0x08, 0x20, 0x00, 0x01, 0x01])
    world.apply(decode0x01GameFlags(pkt))

    expect(world.difficulty).toBe(1)
    expect(world.hardcore).toBe(true)
    expect(world.expansion).toBe(true)
    expect(world.ladder).toBe(true)
    expect(world.arenaFlags).toBe(0x00200805)
    expect(world.isArenaFlagSet(0x00200000)).toBe(true)
    expect(world.isArenaFlagSet(0x00000800)).toBe(true)
    expect(world.isArenaFlagSet(0x00000002)).toBe(false)
    expect(world.gameFlagsInitUiSeq).toBe(1)
    expect(hud.getSnapshot().arenaFlags).toBe(0x00200805)
  })

  it('0x04 LoadDone clears pending world & CommandMapper interactions (pPlayerData+0x150..+0x15C)', () => {
    const session = createTestSession()
    const mapper = (session as unknown as { commandMapper: Record<string, unknown> }).commandMapper
    mapper.pendingNpcInteractId = 44
    mapper.pendingObjectInteractId = 55
    mapper.pendingItemPickupId = 66
    mapper.pendingWarpInteractId = 77
    ;(session.world as unknown as { _pendingMeleeAttack: unknown })._pendingMeleeAttack = {
      skillId: 0,
      hand: 'left',
      target: { unitType: 1, id: 88 },
      startedAtMs: 100,
    }
    ;(session.world as unknown as { _pendingQuestObjectInteract: unknown })._pendingQuestObjectInteract = {
      unitId: 99,
      classId: 30,
      sentAtMs: 100,
    }

    session.handleServerEvent(decode0x04LoadDone(new Uint8Array([0x04])))

    expect(session.world.loading).toBe(false)
    expect(session.world.unloading).toBe(false)
    expect(session.world.unloadStartedAtMs).toBeNull()
    expect(session.world.loadDoneSeq).toBe(1)
    expect((session.world as unknown as { _pendingMeleeAttack: unknown })._pendingMeleeAttack).toBeNull()
    expect(
      (session.world as unknown as { _pendingQuestObjectInteract: unknown })._pendingQuestObjectInteract,
    ).toBeNull()
    expect(mapper.pendingNpcInteractId).toBeNull()
    expect(mapper.pendingObjectInteractId).toBeNull()
    expect(mapper.pendingItemPickupId).toBeNull()
    expect(mapper.pendingWarpInteractId).toBeNull()
  })

  it('0x05 UnloadDone unloads weather (0x6FB30220), sets unloading=true, and tracks 180s timeout tick ([0x6FBC9884])', () => {
    const session = createTestSession()
    // Simulate loaded weather state before act unload
    ;(session.weather as unknown as { activeValue: boolean }).activeValue = true
    ;(session.weather.sim as unknown as { loaded: boolean }).loaded = true

    session.world.apply(decode0x05UnloadDone(new Uint8Array([0x05])), 10_000)
    expect(session.world.loading).toBe(true)
    expect(session.world.unloading).toBe(true)
    expect(session.world.unloadStartedAtMs).toBe(10_000)
    // D2Client.dll 0x6faf3627: `cmp eax, 0x2bf20; jbe 0x6faf3638` -> strictly `>` 0x2BF20 triggers timeout
    expect(session.world.isActUnloadTimedOut(10_000 + ACT_UNLOAD_TIMEOUT_MS_113C)).toBe(false)
    expect(session.world.isActUnloadTimedOut(10_000 + ACT_UNLOAD_TIMEOUT_MS_113C + 1)).toBe(true)

    // Session processor calls world.apply(ev) without explicit nowMs -> resolveEventNowMs must populate a finite number
    const mapper = (session as unknown as { commandMapper: Record<string, unknown> }).commandMapper
    mapper.pendingNpcInteractId = 12
    session.handleServerEvent(decode0x05UnloadDone(new Uint8Array([0x05])))
    expect(typeof session.world.unloadStartedAtMs).toBe('number')
    expect(Number.isFinite(session.world.unloadStartedAtMs)).toBe(true)
    const startedAt = session.world.unloadStartedAtMs!
    expect(session.world.isActUnloadTimedOut(startedAt + ACT_UNLOAD_TIMEOUT_MS_113C)).toBe(false)
    expect(session.world.isActUnloadTimedOut(startedAt + ACT_UNLOAD_TIMEOUT_MS_113C + 1)).toBe(true)
    expect(session.weather.active).toBe(false)
    expect(session.weather.sim.isLoaded).toBe(false)
    expect(mapper.pendingNpcInteractId).toBeNull()

    // Subsequent 0x04 LoadDone clears unloading and watchdog timer
    session.handleServerEvent(decode0x04LoadDone(new Uint8Array([0x04])))
    expect(session.world.unloading).toBe(false)
    expect(session.world.unloadStartedAtMs).toBeNull()
    expect(session.world.isActUnloadTimedOut(10_000 + ACT_UNLOAD_TIMEOUT_MS_113C + 5000)).toBe(false)
  })
})

describe('Wave C5 — Roster & Map opcodes 0x5B, 0x5C, 0x90', () => {
  it('0x5B persists nameSuffix2, accepts partyId===0, rejects 0xFFFFFFFF, reuses by charName, and recycles detached 0x8E entries', () => {
    const world = new ClientWorld()
    assignSelf(world, 1)

    // 1. 0xFFFFFFFF sentinel is rejected (0x6FB4E3D6)
    world.apply(decode0x5BPlayerInGame(wire0x5B({ unitId: 0xffffffff, charName: 'Sentinel' })))
    expect(world.party.size).toBe(0)

    // 2. partyId === 0 is a VALID party (ONLY 0xFFFF is NO_PARTY) + nameSuffix2 stored (roster+0x4A)
    world.apply(
      decode0x5BPlayerInGame(
        wire0x5B({
          unitId: 10,
          charName: 'PalZero',
          charClass: 3,
          charLevel: 55,
          partyId: 0,
          suffix1: 'ClanA',
          suffix2: 'TagB',
          rosterWord44: 7,
        }),
      ),
    )
    const pal = world.party.get(10)
    expect(pal).toBeDefined()
    expect(pal?.partyId).toBe(0)
    // D2Client 0x6FB4D356: partyState stores wire relation verbatim (0 here), never synthesized from partyId !== 0xFFFF.
    expect(pal?.partyState).toBe(0)
    expect(pal?.displayName).toBe('PalZero {ClanA}')
    expect(pal?.nameSuffix).toBe('ClanA')
    expect(pal?.nameSuffix2).toBe('TagB')
    expect(world.rosterSortSeq).toBe(1)

    // 3. Reuses existing roster entry by charName when unitId changes (0x6FB4D3B0) and migrates corpses/relations
    world.apply(decodeD2gsS2cPacket(wire0x8E(1, 10, 9010)))
    world.apply({ type: 'Party', kind: 'relation', source: 0x8c, unitId: 10, otherId: 1, relation: 0x08 })
    expect(world.corpses.get(9010)).toBe(10)
    world.apply(
      decode0x5BPlayerInGame(
        wire0x5B({
          unitId: 11,
          charName: 'PalZero',
          charClass: 3,
          charLevel: 56,
          partyId: 0xffff,
          suffix2: 'TagC',
        }),
      ),
    )
    expect(world.party.has(10)).toBe(false)
    expect(world.party.get(11)?.charName).toBe('PalZero')
    expect(world.party.get(11)?.partyState).toBe(0)
    expect(world.party.get(11)?.nameSuffix2).toBe('TagC')
    expect(world.corpses.get(9010)).toBe(11)
    const relsMap = (world as unknown as { _playerRelations: Map<number, Map<number, number>> })._playerRelations
    expect(relsMap.has(10)).toBe(false)
    expect(relsMap.get(11)?.get(1)).toBe(0x08)

    // 4. Detached roster entry created by 0x8E before 0x5B is recycled into active roster (0x6FBCBC18 -> 0x6FBCBC14)
    world.apply(decodeD2gsS2cPacket(wire0x8E(1, 25, 9025)))
    expect(world.detachedParty.has(25)).toBe(true)
    expect(world.party.has(25)).toBe(false)

    world.apply(decode0x5BPlayerInGame(wire0x5B({ unitId: 25, charName: 'CorpseFirst', partyId: 2 })))
    expect(world.detachedParty.has(25)).toBe(false)
    expect(world.party.get(25)?.charName).toBe('CorpseFirst')
    expect(world.party.get(25)?.partyId).toBe(2)
    expect(world.corpses.get(9025)).toBe(25)

    // 5. Name-based squelch & ignore sets propagate onto 0x5B roster entries (no `??` short-circuit on Set.has)
    ;(world as unknown as { _squelchedPlayerNames: Set<string> })._squelchedPlayerNames.add('trollhero')
    ;(world as unknown as { _ignoredPlayerNames: Set<string> })._ignoredPlayerNames.add('trollhero')
    world.apply(decode0x5BPlayerInGame(wire0x5B({ unitId: 33, charName: 'TrollHero', partyId: 0xffff })))
    expect(world.party.get(33)?.squelched).toBe(true)
    expect(world.party.get(33)?.ignored).toBe(true)
  })

  it('0x5C rejects 0xFFFFFFFF, frees departing player corpses (roster+0x38) and relations (roster+0x34), handles unitId=0/selfId, and bumps rosterSortSeq', () => {
    const world = new ClientWorld()
    assignSelf(world, 1)
    world.apply(decode0x5BPlayerInGame(wire0x5B({ unitId: 20, charName: 'Leaver', partyId: 1 })))
    world.apply(decode0x5BPlayerInGame(wire0x5B({ unitId: 30, charName: 'Stayer', partyId: 1 })))
    world.apply(decodeD2gsS2cPacket(wire0x8E(1, 20, 8001)))
    world.apply(decodeD2gsS2cPacket(wire0x8E(1, 20, 8002)))
    world.apply(decodeD2gsS2cPacket(wire0x8E(1, 30, 8003)))

    const seqBeforeSentinel = world.rosterSortSeq
    world.apply(decode0x5CPlayerLeftGame(wire0x5C(0xffffffff)))
    expect(world.rosterSortSeq).toBe(seqBeforeSentinel)
    expect(world.party.has(20)).toBe(true)

    // Departing player 20: removes roster entry AND both of its corpses, keeps player 30's corpse
    world.apply(decode0x5CPlayerLeftGame(wire0x5C(20)))
    expect(world.party.has(20)).toBe(false)
    expect(world.corpses.has(8001)).toBe(false)
    expect(world.corpses.has(8002)).toBe(false)
    expect(world.corpses.get(8003)).toBe(30)
    expect(world.rosterSortSeq).toBe(seqBeforeSentinel + 1)

    // Absent player still bumps rosterSortSeq (0x6FB4E2C6 -> 0x6FB4DA70)
    world.apply(decode0x5CPlayerLeftGame(wire0x5C(999)))
    expect(world.rosterSortSeq).toBe(seqBeforeSentinel + 2)

    // unitId = 0 is valid (only 0xFFFFFFFF is rejected at 0x6FB4E282)
    world.apply(decode0x5BPlayerInGame(wire0x5B({ unitId: 0, charName: 'ZeroId', partyId: 0xffff })))
    expect(world.party.has(0)).toBe(true)
    const seqBeforeZero = world.rosterSortSeq
    world.apply(decode0x5CPlayerLeftGame(wire0x5C(0)))
    expect(world.party.has(0)).toBe(false)
    expect(world.rosterSortSeq).toBe(seqBeforeZero + 1)

    // unitId = selfId absent from _party still frees its corpse/detached entry and bumps rosterSortSeq
    world.apply(decodeD2gsS2cPacket(wire0x8E(1, 1, 8099)))
    expect(world.party.has(1)).toBe(false)
    expect(world.corpses.get(8099)).toBe(1)
    expect(world.detachedParty.has(1)).toBe(true)
    const seqBeforeSelfLeave = world.rosterSortSeq
    world.apply(decode0x5CPlayerLeftGame(wire0x5C(1)))
    expect(world.corpses.has(8099)).toBe(false)
    expect(world.detachedParty.has(1)).toBe(false)
    expect(world.rosterSortSeq).toBe(seqBeforeSelfLeave + 1)
  })

  it('0x90 ignores unknown unitIds (no phantom entry), preserves partyState, and accepts signed coordinates', () => {
    const world = new ClientWorld()
    assignSelf(world, 1)

    // Unknown player -> ignored, zero phantom roster entries (0x6FB5D231 je)
    world.apply(decode0x90PartyMemberPos(wire0x90(777, 5100, 5200)))
    expect(world.party.has(777)).toBe(false)

    // Existing unpartied roster entry -> updates x/y with signed coords WITHOUT forcing partyState=1
    world.apply(decode0x5BPlayerInGame(wire0x5B({ unitId: 40, charName: 'Solo', partyId: 0xffff })))
    expect(world.party.get(40)?.partyState).toBe(0)
    world.apply(decode0x90PartyMemberPos(wire0x90(40, -150, -250)))
    expect(world.party.get(40)?.x).toBe(-150)
    expect(world.party.get(40)?.y).toBe(-250)
    expect(world.party.get(40)?.partyState).toBe(0)
  })
})

describe('Wave C5 — PortalFlags 0x5F, CreateMissile 0x73, RemoveUnitItems 0x92, TimeoutReason 0xB4', () => {
  it('0x5F requires allocated local player (0x6FB5C055), maps all 16 portal levels (D2Common.#10805), and exposes portalFlags in HUD', () => {
    const world = new ClientWorld()
    const hud = new HudModel({ world })

    // Before self player allocated -> ignored (0x6FB5C055 g_pPlayerUnit == NULL)
    world.apply(decode0x5FPortalFlags(new Uint8Array([0x5f, 0xff, 0xff, 0x00, 0x00])))
    expect(world.portalFlags).toBe(0)

    assignSelf(world, 1)
    // Set bits for Rogue Encampment (level 1 -> bit 0) and Lut Gholein (level 40 -> bit 8)
    const mask = (getPortalLevelBit113c(1) | getPortalLevelBit113c(40)) >>> 0
    const pkt = new Uint8Array(5)
    pkt[0] = 0x5f
    new DataView(pkt.buffer).setUint32(1, mask, true)
    world.apply(decode0x5FPortalFlags(pkt))

    expect(PORTAL_LEVEL_IDS_113C).toHaveLength(16)
    expect(world.portalFlags).toBe(mask)
    expect(world.hasPortalFlagForLevel(1)).toBe(true)
    expect(world.hasPortalFlagForLevel(40)).toBe(true)
    expect(world.hasPortalFlagForLevel(75)).toBe(false) // Kurast Docks is not in Portal=1 list
    expect(hud.getSnapshot().portalFlags).toBe(mask)

    // LoadAct for a Portal=1 level (134 = Act 5 - Pandemonium 2 / Furnace of Pain -> bit 15) ORs its bit into portalFlags
    world.apply({ type: 'LoadAct', act: 4, mapSeed: 1, areaId: 134 })
    expect(world.hasPortalFlagForLevel(134)).toBe(true)
    expect(hud.getSnapshot().portalFlags).toBe((mask | getPortalLevelBit113c(134)) >>> 0)
  })

  it('0x73 enforces classId bounds, avoids self fallback on invalid ownerType>5, sets targeted/untargeted flags & random start frame', () => {
    const world = new ClientWorld()
    assignSelf(world, 1)

    // 1. Out-of-bounds missileClassId (>= 684) -> silently ignored (0x6FB630F6..0x6FB63129)
    world.apply(decode0x73CreateMissile(wire0x73({ classId: 684 })))
    world.apply(decode0x73CreateMissile(wire0x73({ classId: 9999 })))
    const missilesAfterOob = [...world.units.values()].filter((u) => u.unitType === 'missile')
    expect(missilesAfterOob).toHaveLength(0)

    // 2. Invalid rawOwnerType > 5 + untargeted (targetY = 0) -> no self fallback, flags = 0x40000001
    world.apply(
      decode0x73CreateMissile(
        wire0x73({
          classId: 62, // fireball
          x: -20,
          y: -30,
          targetX: 500,
          targetY: 0,
          ownerType: 9,
          ownerId: 555,
          remainingFrames: 8,
        }),
      ),
    )
    const missiles1 = [...world.units.values()].filter((u) => u.unitType === 'missile')
    expect(missiles1).toHaveLength(1)
    const m1 = missiles1[0]!
    expect(m1.rawOwnerType).toBe(9)
    expect(m1.ownerType).toBeUndefined()
    expect(m1.ownerId).toBe(555)
    expect(m1.x).toBe(-20)
    expect(m1.y).toBe(-30)
    expect(m1.targetX).toBe(-20)
    expect(m1.targetY).toBe(-30)
    expect(m1.missileCreateFlags).toBe(0x40000001)
    expect(m1.initialFrame).toBeGreaterThanOrEqual(0)
    expect(m1.initialFrame).toBeLessThan(m1.totalFrames ?? 1)
    expect(m1.frame).toBe(m1.initialFrame)

    // 3. Valid targeted missile -> flags = 0x40000021
    world.apply(
      decode0x73CreateMissile(
        wire0x73({
          classId: 62,
          x: 5010,
          y: 5020,
          targetX: 5080,
          targetY: 5090,
          ownerType: 1,
          ownerId: 901,
        }),
      ),
    )
    const missiles2 = [...world.units.values()].filter((u) => u.unitType === 'missile')
    expect(missiles2).toHaveLength(2)
    const m2 = missiles2[1]!
    expect(m2.ownerType).toBe('monster')
    expect(m2.ownerId).toBe(901)
    expect(m2.missileCreateFlags).toBe(0x40000021)
  })

  it('0x92 strips self equipped + active #11057 charms, remote equipment, and merc gear across unit types 0..5 without touching trade', () => {
    const world = new ClientWorld()
    assignSelf(world, 1, 20)
    world.apply({ type: 'UnitAssign', unit: { unitType: 0, id: 2, classId: 4, name: 'Remote', x: 5005, y: 5005 } })
    world.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 500, classId: 338, x: 5002, y: 5002 } })
    world.apply({ type: 'UnitAssign', unit: { unitType: 2, id: 600, classId: 17, x: 5010, y: 5010 } })
    world.apply({
      type: 'Merc',
      kind: 'assign',
      source: 0x81,
      mercId: 500,
      ownerId: 1,
      classId: 338,
      nameId: 1,
      seed: 1,
    })

    // Populate self equipment, active charm, broken charm, unidentified charm, high-req charm, normal inv potion, trade item
    const selfSword = makeItem({ id: 101, code: 'ssd', container: 'equipment', ownerType: 0, ownerId: 1, bodyLoc: 4 })
    const activeCharm = makeItem({ id: 102, code: 'cm1', container: 'inventory', reqLevel: 10 })
    const brokenCharm = makeItem({ id: 103, code: 'cm2', container: 'inventory', broken: true, reqLevel: 10 })
    const unidCharm = makeItem({ id: 104, code: 'cm3', container: 'inventory', identified: false, reqLevel: 10 })
    const highReqCharm = makeItem({ id: 105, code: 'cm1', container: 'inventory', reqLevel: 50 })
    const potion = makeItem({ id: 106, code: 'hp1', container: 'inventory' })
    const tradeItem = makeItem({ id: 107, code: 'rin', container: 'tradeSelf' })
    const remoteArmor = makeItem({ id: 201, code: 'qui', container: 'equipment', ownerType: 0, ownerId: 2, bodyLoc: 3 })
    const mercHelm = makeItem({ id: 301, code: 'cap', container: 'merc', ownerType: 1, ownerId: 500, bodyLoc: 1 })

    for (const item of [
      selfSword,
      activeCharm,
      brokenCharm,
      unidCharm,
      highReqCharm,
      potion,
      tradeItem,
      remoteArmor,
      mercHelm,
    ]) {
      world.apply({ type: 'ItemEvent', action: item.action, item, container: item.container })
    }

    // 1. Self player 0x92 -> strips equipment, active charms, AND all remaining inventory/belt/stash/cube/cursor
    //    nodes via D2Common.#11162 (0x6FB34DAA), while leaving tradeSelf untouched and bumping equipmentRecalcSeq +1.
    const selfSeqBefore = world.getUnit('player', 1)?.equipmentRecalcSeq ?? 0
    world.apply(decode0x92RemoveUnitItems(wire0x92(0, 1)))
    expect(world.containers.equipment.has(101)).toBe(false)
    expect(world.containers.inventory.has(102)).toBe(false)
    expect(world.containers.inventory.has(103)).toBe(false)
    expect(world.containers.inventory.has(104)).toBe(false)
    expect(world.containers.inventory.has(105)).toBe(false)
    expect(world.containers.inventory.has(106)).toBe(false)
    expect(world.containers.tradeSelf.has(107)).toBe(true)
    expect(world.getUnit('player', 1)?.equipmentRecalcSeq).toBe(selfSeqBefore + 1)

    // 2. Remote player 0x92 -> strips remote equipment
    expect(world.containers.remoteEquipmentByPlayerId.get(2)?.size).toBe(1)
    const remoteSeqBefore = world.getUnit('player', 2)?.equipmentRecalcSeq ?? 0
    world.apply(decode0x92RemoveUnitItems(wire0x92(0, 2)))
    expect(world.containers.remoteEquipmentByPlayerId.has(2)).toBe(false)
    expect(world.getUnit('player', 2)?.equipmentRecalcSeq).toBe(remoteSeqBefore + 1)

    // 3. Mercenary (unitType=1) 0x92 -> strips merc equipment
    expect(world.containers.merc.has(301)).toBe(true)
    const mercSeqBefore = world.getUnit('monster', 500)?.equipmentRecalcSeq ?? 0
    world.apply(decode0x92RemoveUnitItems(wire0x92(1, 500)))
    expect(world.containers.merc.size).toBe(0)
    expect(world.getUnit('monster', 500)?.equipmentRecalcSeq).toBe(mercSeqBefore + 1)

    // 4. Object (unitType=2) 0x92 -> hits unit lookup, bumps equipmentRecalcSeq; unknown unit / invalid type > 5 are no-ops
    world.apply(decode0x92RemoveUnitItems(wire0x92(2, 600)))
    expect(world.getUnit('object', 600)?.equipmentRecalcSeq).toBe(1)
    world.apply(decode0x92RemoveUnitItems(wire0x92(9, 600)))
    expect(world.getUnit('object', 600)?.equipmentRecalcSeq).toBe(1)

    // 5. D2Client.dll 0x6FB34DAA -> D2Common.#11162 wipes all remaining inventory nodes (both req10 and req0 charms)
    const lvl0World = new ClientWorld()
    lvl0World.apply({
      type: 'UnitAssign',
      isSelf: true,
      unit: { unitType: 0, id: 1, classId: 1, name: 'Lvl0Hero', x: 5000, y: 5000, lifePct: 128 },
    })
    const req10Charm = makeItem({ id: 401, code: 'cm1', container: 'inventory', reqLevel: 10 })
    const req0Charm = makeItem({ id: 402, code: 'cm1', container: 'inventory', reqLevel: 0 })
    lvl0World.apply({ type: 'ItemEvent', action: 0x04, item: req10Charm, container: 'inventory' })
    lvl0World.apply({ type: 'ItemEvent', action: 0x04, item: req0Charm, container: 'inventory' })
    lvl0World.apply(decode0x92RemoveUnitItems(wire0x92(0, 1)))
    expect(lvl0World.containers.inventory.has(401)).toBe(false)
    expect(lvl0World.containers.inventory.has(402)).toBe(false)
  })

  it('0xB4 preserves disconnect reason in-game (OnlineSession) and maps non-0x06 errors in lobby formatter', () => {
    const world = new ClientWorld()
    world.apply(decode0xAFCompressionInfo(new Uint8Array([0xaf, 0x01])))
    expect(world.serverConnected).toBe(true)
    world.apply(decode0xB4TimeoutReason(new Uint8Array([0xb4, 0x0f, 0x00, 0x00, 0x00])))
    expect(world.serverConnected).toBe(false)
    expect(world.lastLogoutReason).toBe(0x0f)
    expect(world.lastLogoutErrorCode).toBe(18)

    const session = createTestSession()
    const lostReasons: string[] = []
    session.onSessionLost((ev) => lostReasons.push(ev.reason ?? ev.technical ?? ''))

    session.handleServerEvent(decode0xB4TimeoutReason(new Uint8Array([0xb4, 0x0f, 0x00, 0x00, 0x00])))
    expect(lostReasons.length).toBeGreaterThanOrEqual(1)
    expect(lostReasons[0]).toContain('reason=0x0f')
    expect(lostReasons[0]).toContain('errorCode=18')

    // Lobby formatter localizes non-0x06 reason=0x0f / 0x13 instead of falling back to generic "Join Failed"
    expect(
      formatLobbyGameEnterError(new Error('D2GS refused game entry (reason=0x0f)'), 'Hero', 'en'),
    ).toContain('Game is full')
    expect(
      formatLobbyGameEnterError(new Error('D2GS refused game entry (reason=0x13)'), 'Hero', 'en'),
    ).toContain('hardcore')
    expect(
      formatLobbyGameEnterError(new Error('D2GS refused game entry (reason=0x06)'), 'Hero', 'en'),
    ).toContain('already logged in')
    // reason=0x64 must NOT match unanchored 'reason=0x6' substring; maps to err 9 ("unknown failure")
    const msg64 = formatLobbyGameEnterError(new Error('D2GS refused game entry (reason=0x64)'), 'Hero', 'en')
    expect(msg64).toBe('unknown failure')
    expect(msg64).not.toContain('already logged in')
  })
})
