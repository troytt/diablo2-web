/**
 * `#2214` Acceptance & Regression Tests (`[B1](b)` & `[I1]`):
 *
 * 1. `[B1](b)` Post-link failed `.d2s` join rollback (`D2Game:0x6FD0DD20 -> 0x6FD020A0 -> 0x6FC6B7F0`):
 *    - When `.d2s` deserialization fails after the player unit, equipped/inventory/socketed/cursor/
 *      replenish items (with Event 3 timers), corpse, live mercenary, merc items, and subparty
 *      buckets (`pGame+0x10F8[*]`) have already linked into `pGame`, rollback executes full
 *      `SUNIT_FreeUnit` (`0x6FD020A0`), leaving zero leaked players/corpses (`0x1120`), mercs/pets
 *      (`0x1320`), items (`0x1720`), Event 3 timers, subparty nodes, or client records, emits
 *      Queue-0 `S2C 0xB4 [0x09, 0, 0, 0]`, and allows a subsequent valid join into the same game.
 *    - Covers both Open TCP/IP (`gameType = 2`) and closed-realm (`realmHost`, `gameType = 0`), plus
 *      mid-corpse failure in `PLAYERSAVE_LoadCorpseSection_6FD0CF30_113c` (`0x6FD0CF30`).
 * 2. `[B1](b)` Rejected `C2S 0x6B` cleanup parity across both `realmEnter` and non-realm paths:
 *    - Both paths run `CLIENTS_FreeSaveDataBuffer_6FC69630_113c` +
 *      `CLIENTS_RemoveClientFromGameAndFree_6FC6B7F0_113c(..., 0)` leaving `pClient+0x17C === 0`,
 *      `pClient+0x180 === 0`, `pClient+0x1C0 === 0`, `pGame->nClients (+0x8C)` restored, and
 *      `pClient` unlinked from `pGame+0x88`, ID hash `0x6FD307B8`, and name hash `0x6FD303B8`.
 * 3. `[I1]` `+0xD0` (`dwGroupIdx`) sentinel, subparty bounds guards (`0x6FD0FD40`/`0x6FD0FC60`),
 *    and direct `SUNIT_FreeUnit113c` (`0x6FD020A0`) full player teardown + minimal synthetic safety.
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'

import { writeD2sChecksum } from '../../src/netproto/d2s/d2s-format.ts'
import {
  createMemoryStreamPair,
  getDefault113cItemDataTables,
  readD2sSave113c,
  writeD2sSave113c,
  type ItemData,
} from '../../src/netproto/index.ts'
import { UNITS_GetPlayerData113c } from '../../src/server/common/composit.ts'
import {
  INVENTORY_AllocInventory113c,
  INVENTORY_GetCorpseUnitId113c,
  INVENTORY_GetFirstCorpse113c,
  INVENTORY_GetFirstItem113c,
  INVENTORY_SetCursorItem113c,
} from '../../src/server/common/inventory.ts'
import {
  DATATBLS_GetObjectsTxtRecord113c,
  UNIT_Alloc113c,
  UNIT_ITEM,
  UNIT_MONSTER,
  UNIT_OBJECT,
  UNIT_PLAYER,
  UNIT_TILE,
  UNITROOM_AddUnitToRoom113c,
  UNITS_Create113c,
  UNITS_GetRoom113c,
  UNITS_GetX113c,
  UNITS_GetY113c,
  UNITS_InitPath113c,
} from '../../src/server/common/unit.ts'
import { SUNIT_UnlinkFromRoomUpdateList113c } from '../../src/server/game/a1c-post150-f150-f276-113c.ts'
import { D2GAME_PARTY_GetPartyIdForUnit113c } from '../../src/server/game/boot-init-gap-b-113c.ts'
import { SUNIT_GetServerUnit113c } from '../../src/server/game/game-strc.ts'
import { PARTY_FindSubPartyById_6FCBBD00_113c } from '../../src/server/game/k2-w2b4-113c.ts'
import {
  PARTY_CreateAndLinkSubParty_6FCBBF70_113c,
  PETS_GetFirstPetUnitByType_6FCB6A40_113c,
} from '../../src/server/game/k2-w4b5-113c.ts'
import {
  SUBPARTY_ClearUnitBucketList_6FD0FD40_113c,
  SUBPARTY_CreatePlayerBucketHead_6FD0FED0_113c,
  SUBPARTY_InsertUnitAfterBucketHead_6FD0FE40_113c,
  SUBPARTY_PrependUnitToBucket8Or9_6FD0FDB0_113c,
} from '../../src/server/game/k2-w5b9-113c.ts'
import { PARTY_AddPlayerToSubParty_6FCBC4F0_113c } from '../../src/server/game/k2-w7b3-113c.ts'
import { SUNIT_IsDeadOrDying113c } from '../../src/server/game/monster-events.ts'
import {
  PLAYERSAVE_CORPSE_ERR_113C,
  PLAYERSAVE_LoadCorpseSection_6FD0CF30_113c,
} from '../../src/server/game/playersave-load-113c.ts'
import { SUNIT_FreeUnit113c } from '../../src/server/game/replay-final11-113c.ts'
import {
  EVENT_InitTimerQueue113c,
  EVENT_PARTITION_BY_UNIT_TYPE_113C,
  EVENT_SetEventFull113c,
} from '../../src/server/game/timer-wheel.ts'
import { D2EventStrc, D2GameStrc, D2TimerStrc, D2UnitStrc } from '../../src/server/mem/layout.generated.ts'
import { SparseMemory113c, type Memory113c } from '../../src/server/mem/sparse-memory.ts'
import {
  D2gsKernelBridge113c,
  LocalKernelD2gsAdapter113c,
  type D2gsRealmEnterGameInfo113c,
  type D2gsRealmHost113c,
  type D2gsRealmLeaveGameInfo113c,
  type D2gsRealmSaveCharInfo113c,
  type D2gsRealmSaveUnchangedInfo113c,
} from '../../src/server-host/index.ts'
import { encodeC2s0x68Logon, encodeC2s0x6cSaveChunks } from '../../tools/oracle/multi-client-replay.ts'
import {
  getSharedBootstrapResolver,
  type AreaBootstrapResolver,
} from '../oracle/play/play-recording-suite-helper.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const SAVES_ROOT = resolve(HERE, '../fixtures/oracle/saves')
const K9_SAVES = resolve(SAVES_ROOT, 'k9')
const TABLES = getDefault113cItemDataTables()

const REALM_TOKEN = 0x00001234
const REALM_PLAYER_DATA = 0x50524f42
const REALM_PLAYER_INFO = { lo: 0x4d41524b, hi: 0x01d00000 } as const

function loadFixtureSave(relPath: string): Uint8Array {
  return new Uint8Array(readFileSync(resolve(SAVES_ROOT, relPath)))
}

function withStatusBits(save: Uint8Array, set: number, clear = 0): Uint8Array {
  const out = save.slice()
  out[0x24] = ((out[0x24]! & ~clear) | set) & 0xff
  writeD2sChecksum(out)
  return out
}

function makeItem(code: string, extra: Partial<ItemData> = {}): ItemData {
  return {
    opcode: 0x9c,
    action: 0,
    category: 0,
    id: 0,
    itemId: 0,
    code,
    rawCode: code.padEnd(4, ' ').slice(0, 4),
    ownerType: 0,
    ownerId: 0,
    version: 101,
    location: 1,
    container: 'equipment',
    bodyLoc: 4,
    equippedSlot: 4,
    equipped: true,
    gridX: 0,
    gridY: 0,
    x: 0,
    y: 0,
    storePage: 0,
    storagePage: 0,
    invWidth: 1,
    invHeight: 3,
    flags: 0x10,
    rawFlags: 0x10,
    identified: true,
    compact: false,
    simple: false,
    socketed: false,
    ethereal: false,
    runeword: false,
    personalized: false,
    isEar: false,
    newItem: false,
    starterItem: false,
    broken: false,
    inSocket: false,
    socketedChildCount: 0,
    usedSockets: 0,
    totalSockets: 0,
    quality: 2,
    ilvl: 35,
    stats: [],
    setBonusStats: [],
    runewordStats: [],
    ...extra,
  } as ItemData
}

function buildRichCompanionSave(opts: {
  readonly baseFixture: string
  readonly charName: string
  readonly withIronGolem: boolean
  readonly grantIronGolemSkill?: boolean
}): Uint8Array {
  const base = readD2sSave113c(loadFixtureSave(opts.baseFixture), TABLES)

  const gemChild = makeItem('gcr', {
    location: 6,
    container: 'socket',
    bodyLoc: 0,
    equippedSlot: 0,
    equipped: false,
    inSocket: true,
    compact: true,
    simple: true,
    flags: 0x00200010,
    rawFlags: 0x00200010,
    invWidth: 1,
    invHeight: 1,
  })

  // Equipped replenish-durability magic armor (stat 252 -> Event 3 timer via 0x6FC2EA70),
  // equipped sword, inventory 2-socket armor with a socketed gem, and cursor cap.
  const playerItems: ItemData[] = [
    makeItem('qui', {
      location: 1,
      container: 'equipment',
      bodyLoc: 3,
      equippedSlot: 3,
      equipped: true,
      invWidth: 2,
      invHeight: 3,
      quality: 4,
      magicPrefixId: 0,
      magicSuffixId: 1,
      defense: 10,
      durability: 10,
      curDurability: 10,
      maxDurability: 20,
      stats: [{ statId: 252, param: 0, value: 3 }],
    }),
    makeItem('lsd', {
      location: 1,
      container: 'equipment',
      bodyLoc: 4,
      equippedSlot: 4,
      equipped: true,
      invWidth: 2,
      invHeight: 3,
      durability: 30,
      maxDurability: 30,
    }),
    makeItem('qui', {
      location: 0,
      container: 'inventory',
      bodyLoc: 0,
      equippedSlot: 0,
      equipped: false,
      storePage: 1,
      storagePage: 1,
      gridX: 0,
      gridY: 0,
      invWidth: 2,
      invHeight: 3,
      defense: 8,
      durability: 20,
      maxDurability: 20,
      socketed: true,
      flags: 0x810,
      rawFlags: 0x810,
      totalSockets: 2,
      usedSockets: 1,
      socketedChildCount: 1,
      socketedItems: [gemChild],
    }),
    makeItem('cap', {
      location: 4,
      container: 'cursor',
      bodyLoc: 0,
      equippedSlot: 0,
      equipped: false,
      storePage: 0,
      storagePage: 0,
      gridX: 0,
      gridY: 0,
      invWidth: 2,
      invHeight: 2,
      defense: 4,
      durability: 12,
      maxDurability: 12,
    }),
  ]

  const corpseItems: ItemData[] = [
    makeItem('cap', {
      location: 1,
      bodyLoc: 1,
      equippedSlot: 1,
      invWidth: 2,
      invHeight: 2,
      defense: 5,
      durability: 12,
      maxDurability: 12,
    }),
    makeItem('lbt', {
      location: 1,
      bodyLoc: 9,
      equippedSlot: 9,
      invWidth: 2,
      invHeight: 2,
      defense: 3,
      durability: 12,
      maxDurability: 12,
    }),
  ]

  const mercItems: ItemData[] = [
    makeItem('sbw', {
      location: 1,
      bodyLoc: 4,
      equippedSlot: 4,
      invWidth: 2,
      invHeight: 3,
      durability: 20,
      maxDurability: 20,
    }),
    makeItem('qui', {
      location: 1,
      bodyLoc: 3,
      equippedSlot: 3,
      invWidth: 2,
      invHeight: 3,
      defense: 10,
      durability: 20,
      maxDurability: 20,
    }),
    makeItem('cap', {
      location: 1,
      bodyLoc: 1,
      equippedSlot: 1,
      invWidth: 2,
      invHeight: 2,
      defense: 5,
      durability: 12,
      maxDurability: 12,
    }),
  ]

  const merc = {
    dead: false,
    flags: 0,
    isDead: false,
    seed: 0x12345678,
    guid: 0x12345678,
    nameId: 5,
    typeId: 1, // Act 1 Rogue Scout Fire (classId 271)
    experience: 4630500, // Level 35
    items: mercItems,
  }

  const skills = new Uint8Array(base.skillLevels)
  if (opts.grantIronGolemSkill) {
    // Necromancer classSkillBase = 66; Iron Golem = skill 90 (offset 24).
    skills[90 - 66] = 10
  }

  const ironGolem = opts.withIronGolem
    ? makeItem('ssd', {
        location: 1,
        bodyLoc: 4,
        equippedSlot: 4,
        ilvl: 25,
        durability: 24,
        maxDurability: 24,
      })
    : null

  return writeD2sSave113c(
    {
      ...base,
      name: opts.charName,
      activeDifficulty: 0,
      difficulty: 0,
      activeAct: 0,
      act: 0,
      skills,
      skillLevels: skills,
      items: playerItems,
      corpseItems,
      corpseX: 100,
      corpseY: 100,
      merc,
      mercItems,
      ironGolem,
    },
    TABLES,
  )
}

function collectGameHashUnits(m: Memory113c, pGame: number, hashTableOffset: number): number[] {
  const units: number[] = []
  for (let b = 0; b < 128; b++) {
    let cur = m.u32((pGame + hashTableOffset + (b << 2)) >>> 0) >>> 0
    let guard = 0
    while (cur !== 0 && guard++ < 512) {
      units.push(cur)
      cur = m.u32((cur + 0xe4) >>> 0) >>> 0
    }
  }
  return units.sort((a, b) => a - b)
}

function collectSubPartyBucketSnapshot(m: Memory113c, pGame: number): ReadonlyArray<readonly [number, number]> {
  const entries: Array<readonly [number, number]> = []
  for (let slot = 0; slot < 10; slot++) {
    let node = m.u32((pGame + 0x10f8 + (slot << 2)) >>> 0) >>> 0
    let guard = 0
    while (node !== 0 && guard++ < 128) {
      entries.push([slot, m.u32(node) >>> 0])
      node = m.u32((node + 0x08) >>> 0) >>> 0
    }
  }
  return entries
}

function collectScheduledEvents(
  m: Memory113c,
  pGame: number,
  unitType: number,
  eventType?: number,
): Array<{ readonly pNode: number; readonly pUnit: number; readonly dwUnitId: number; readonly nType: number }> {
  const pTimer = m.get(pGame, D2GameStrc.pTimer) >>> 0
  if (pTimer === 0) return []
  const part = EVENT_PARTITION_BY_UNIT_TYPE_113C[unitType]
  if (part === undefined || part < 0) return []
  const found: Array<{
    readonly pNode: number
    readonly pUnit: number
    readonly dwUnitId: number
    readonly nType: number
  }> = []

  const walkChain = (head: number): void => {
    let cur = head >>> 0
    let guard = 0
    while (cur !== 0 && guard++ < 1024) {
      const nType = m.get(cur, D2EventStrc.nType)
      if (eventType === undefined || nType === eventType) {
        found.push({
          pNode: cur,
          pUnit: m.get(cur, D2EventStrc.pUnit) >>> 0,
          dwUnitId: m.get(cur, D2EventStrc.dwUnitId) >>> 0,
          nType,
        })
      }
      cur = m.get(cur, D2EventStrc.pWheelNewer) >>> 0
    }
  }

  walkChain(m.get(pTimer, D2TimerStrc.pPersistentHead, part))
  for (let s = 0; s < 64; s++) {
    walkChain(m.get(pTimer, D2TimerStrc.pSlotTail, part * 64 + s))
  }
  return found
}

function linkedListContains(
  m: Memory113c,
  head: number,
  nextOffset: number,
  target: number,
): boolean {
  let cur = head >>> 0
  const needle = target >>> 0
  let guard = 0
  while (cur !== 0 && guard++ < 128) {
    if (cur === needle) return true
    cur = m.u32((cur + nextOffset) >>> 0) >>> 0
  }
  return false
}

function anyHashBucketContains(
  m: Memory113c,
  tableBase: number,
  bucketCount: number,
  nextOffset: number,
  target: number,
): boolean {
  for (let b = 0; b < bucketCount; b++) {
    const head = m.u32((tableBase + (b << 2)) >>> 0) >>> 0
    if (linkedListContains(m, head, nextOffset, target)) return true
  }
  return false
}

function collectHashTableNodes(
  m: Memory113c,
  tableBase: number,
  bucketCount: number,
  nextOffset: number,
): number[] {
  const nodes: number[] = []
  for (let b = 0; b < bucketCount; b++) {
    let cur = m.u32((tableBase + (b << 2)) >>> 0) >>> 0
    let guard = 0
    while (cur !== 0 && guard++ < 128) {
      nodes.push(cur)
      cur = m.u32((cur + nextOffset) >>> 0) >>> 0
    }
  }
  return nodes.sort((a, b) => a - b)
}

interface SliceWorldSnapshot {
  readonly playerById: ReadonlyArray<readonly [number, number]>
  readonly monsterById: ReadonlyArray<readonly [number, number]>
  readonly unitsByKey: ReadonlyArray<readonly [string, number]>
  readonly pathUnitPtrs: readonly number[]
}

function snapshotSliceWorld(bridge: D2gsKernelBridge113c): SliceWorldSnapshot {
  const sw = bridge.getRoomControlBridgeAccess().sliceWorld
  return {
    playerById: Array.from(sw.playerById.entries()).sort((a, b) => a[0] - b[0]),
    monsterById: Array.from(sw.monsterById.entries()).sort((a, b) => a[0] - b[0]),
    unitsByKey: Array.from(sw.unitsByKey.entries()).sort((a, b) => a[0].localeCompare(b[0])),
    pathUnitPtrs: Array.from(sw.pathUnitByPtr.keys()).sort((a, b) => a - b),
  }
}

function assertSliceWorldMatches(
  bridge: D2gsKernelBridge113c,
  expected: SliceWorldSnapshot,
  label: string,
): void {
  const actual = snapshotSliceWorld(bridge)
  expect(actual.playerById, `${label}: sliceWorld.playerById`).toEqual(expected.playerById)
  expect(actual.monsterById, `${label}: sliceWorld.monsterById`).toEqual(expected.monsterById)
  expect(actual.unitsByKey, `${label}: sliceWorld.unitsByKey`).toEqual(expected.unitsByKey)
  expect(actual.pathUnitPtrs, `${label}: sliceWorld.pathUnitByPtr`).toEqual(expected.pathUnitPtrs)
}

function assertClientFullyUnlinkedAndFreed(
  m: Memory113c,
  pGame: number,
  clientId: number,
  pClient: number,
  expectedClientCount: number,
  label: string,
): void {
  expect(m.u32((pClient + 0x17c) >>> 0), `${label}: pClient+0x17C save buffer freed`).toBe(0)
  expect(m.u32((pClient + 0x180) >>> 0), `${label}: pClient+0x180 save buffer size cleared`).toBe(0)
  expect(m.u32((pClient + 0x1c0) >>> 0), `${label}: pClient+0x1C0 packet buffer pool freed`).toBe(0)
  expect(m.u32((pGame + 0x8c) >>> 0), `${label}: pGame->nClients (+0x8C)`).toBe(expectedClientCount)
  expect(
    linkedListContains(m, m.u32((pGame + 0x88) >>> 0), 0x4a8, pClient),
    `${label}: pClient unlinked from pGame->pClientList (+0x88)`,
  ).toBe(false)
  expect(
    linkedListContains(m, m.u32((0x6fd307b8 + ((clientId & 0xff) << 2)) >>> 0), 0x4ac, pClient),
    `${label}: pClient unlinked from ID hash 0x6FD307B8`,
  ).toBe(false)
  expect(
    anyHashBucketContains(m, 0x6fd303b8, 256, 0x4b0, pClient),
    `${label}: pClient unlinked from name hash 0x6FD303B8`,
  ).toBe(false)
}

function createRealmAdapter(
  resolver: AreaBootstrapResolver,
  hostSave: Uint8Array,
): {
  readonly adapter: LocalKernelD2gsAdapter113c
  readonly gameId: number
  readonly entered: D2gsRealmEnterGameInfo113c[]
  readonly left: D2gsRealmLeaveGameInfo113c[]
  readonly q0B4ByCid: Map<number, Uint8Array[]>
  close(): void
} {
  const entered: D2gsRealmEnterGameInfo113c[] = []
  const left: D2gsRealmLeaveGameInfo113c[] = []
  const realmHost: D2gsRealmHost113c = {
    findPlayerToken(_charName, token) {
      return token === REALM_TOKEN ? { accountName: 'acct', playerData: REALM_PLAYER_DATA } : null
    },
    getDatabaseCharacter() {},
    enterGame(info) {
      entered.push(info)
    },
    leaveGame(info) {
      left.push(info)
    },
  }
  const adapter = new LocalKernelD2gsAdapter113c({
    charName: 'MpSorc',
    d2s: hostSave,
    difficulty: 0,
    mapSeed: 0x12345678,
    resolveAreaBootstrap: resolver,
    realmHost,
  })
  const q0B4ByCid = new Map<number, Uint8Array[]>()
  const unsub = adapter.bridge.onUncompressedS2CPacket((pkt) => {
    if (pkt.queue === 0 && pkt.bytes[0] === 0xb4) {
      const list = q0B4ByCid.get(pkt.clientId) ?? []
      list.push(pkt.bytes.slice())
      q0B4ByCid.set(pkt.clientId, list)
    }
  })
  adapter.bridge.stepFrame()
  return {
    adapter,
    gameId: adapter.bridge.m.u16((adapter.bridge.pGame + 0x28) >>> 0),
    entered,
    left,
    q0B4ByCid,
    close: () => {
      unsub()
      adapter.close()
    },
  }
}

describe('[#2214][B1](b) Post-link failed .d2s join rollback (0x6FD0DD20 -> 0x6FD020A0 -> 0x6FC6B7F0)', () => {
  let resolver: AreaBootstrapResolver
  let hostSave: Uint8Array
  let palFailSave: Uint8Array
  let palValidSave: Uint8Array

  beforeAll(async () => {
    resolver = await getSharedBootstrapResolver()
    hostSave = new Uint8Array(readFileSync(resolve(K9_SAVES, 'k9-mp-sorc-host.d2s')))
    // Expansion Paladin (classId 3, lacks Necromancer Iron Golem skill 0x5A) with:
    // equipped replenish-durability armor (Event 3 timer) + sword, inventory socketed armor + gem,
    // cursor cap, corpse + corpse items, live merc + merc items, and a 'kf' Iron Golem section
    // that triggers 0x6FD0D880 failure (0x17) AFTER all prior units/items/timers/buckets link.
    palFailSave = buildRichCompanionSave({
      baseFixture: 'paladin-l40-merc-aura.d2s',
      charName: 'FailPal',
      withIronGolem: true,
    })
    palValidSave = buildRichCompanionSave({
      baseFixture: 'paladin-l40-merc-aura.d2s',
      charName: 'GoodPal',
      withIronGolem: false,
    })
  })

  it('rolls back player, corpse, live merc, socketed/cursor/replenish items, Event 3 timers, subparty bucket, and pClient on non-realm post-link failure, then allows a valid join', () => {
    const adapter = new LocalKernelD2gsAdapter113c({
      charName: 'MpSorc',
      d2s: hostSave,
      difficulty: 0,
      gameType: 2,
      mapSeed: 12345,
      resolveAreaBootstrap: resolver,
    })
    const m = adapter.bridge.m
    const pGame = adapter.bridge.pGame
    const q0B4ByCid = new Map<number, Uint8Array[]>()
    const unsub = adapter.bridge.onUncompressedS2CPacket((pkt) => {
      if (pkt.queue === 0 && pkt.bytes[0] === 0xb4) {
        const list = q0B4ByCid.get(pkt.clientId) ?? []
        list.push(pkt.bytes.slice())
        q0B4ByCid.set(pkt.clientId, list)
      }
    })
    try {
      adapter.bridge.stepFrame()

      const nClientsBefore = m.u32((pGame + 0x8c) >>> 0) >>> 0
      const playersBefore = collectGameHashUnits(m, pGame, 0x1120)
      const monstersBefore = collectGameHashUnits(m, pGame, 0x1320)
      const itemsBefore = collectGameHashUnits(m, pGame, 0x1720)
      const itemEvent3Before = collectScheduledEvents(m, pGame, UNIT_ITEM, 3)
      const subPartyBefore = collectSubPartyBucketSnapshot(m, pGame)
      const sliceWorldBefore = snapshotSliceWorld(adapter.bridge)
      expect(nClientsBefore).toBe(1)

      // Client 2 uploads the full rich save that fails at 0x6FD0D880 (Iron Golem) post-link.
      const hFail = adapter.bridge.registerHeadlessClient(2, {
        defaultCharName: 'FailPal',
        defaultCharClass: 3,
        wireFormat: 'uncompressed',
        deferJoinTick: true,
        logonComplete: true,
      })
      adapter.bridge.feedC2SPacket(2, encodeC2s0x68Logon(3, 'FailPal', 1, 12345))
      for (const chunk of encodeC2s0x6cSaveChunks(palFailSave)) {
        adapter.bridge.feedC2SPacket(2, chunk)
      }
      adapter.bridge.stepFrame()
      // Confirm C2S 0x6C succeeded and packet buffer nodes + save buffer exist prior to C2S 0x6B.
      expect(m.u32((hFail.pClient + 0x17c) >>> 0)).not.toBe(0)
      expect(m.u32((hFail.pClient + 0x180) >>> 0)).toBe(palFailSave.byteLength)

      adapter.bridge.feedC2SPacket(2, new Uint8Array([0x6b]))
      adapter.bridge.stepFrame()

      // Queue-0 S2C 0xB4 [0x09, 0, 0, 0] emitted and client fully cleaned up.
      const failB4 = q0B4ByCid.get(2) ?? []
      expect(failB4).toHaveLength(1)
      expect(Buffer.from(failB4[0]!).toString('hex')).toBe('b409000000')
      expect(hFail.getPlayerPtr()).toBe(0)
      expect(hFail.getClientState()).toBe(5)
      assertClientFullyUnlinkedAndFreed(m, pGame, 2, hFail.pClient, nClientsBefore, 'non-realm FailPal')

      // Complete SUNIT_FreeUnit (0x6FD020A0) rollback: zero leaked units, timers, bucket nodes, or sliceWorld refs.
      expect(collectGameHashUnits(m, pGame, 0x1120), 'player + corpse hash 0x1120').toEqual(playersBefore)
      expect(collectGameHashUnits(m, pGame, 0x1320), 'merc/pet hash 0x1320').toEqual(monstersBefore)
      expect(collectGameHashUnits(m, pGame, 0x1720), 'item hash 0x1720').toEqual(itemsBefore)
      expect(collectScheduledEvents(m, pGame, UNIT_ITEM, 3), 'item Event 3 timers').toEqual(itemEvent3Before)
      expect(collectSubPartyBucketSnapshot(m, pGame), 'subparty buckets 0x10F8[*]').toEqual(subPartyBefore)
      assertSliceWorldMatches(adapter.bridge, sliceWorldBefore, 'non-realm FailPal rollback')

      // Subsequent valid join with the identical rich companion save (minus 'kf' Iron Golem)
      // succeeds cleanly AND serves as positive control that every audited resource is created.
      const hGood = adapter.bridge.registerHeadlessClient(3, {
        defaultCharName: 'GoodPal',
        defaultCharClass: 3,
        wireFormat: 'uncompressed',
        deferJoinTick: true,
        logonComplete: true,
      })
      adapter.bridge.feedC2SPacket(3, encodeC2s0x68Logon(3, 'GoodPal', 1, 12345))
      for (const chunk of encodeC2s0x6cSaveChunks(palValidSave)) {
        adapter.bridge.feedC2SPacket(3, chunk)
      }
      adapter.bridge.feedC2SPacket(3, new Uint8Array([0x6b]))
      adapter.bridge.stepFrame()
      adapter.bridge.stepFrame()

      expect(q0B4ByCid.get(3) ?? []).toEqual([])
      const pGoodPlayer = hGood.getPlayerPtr()
      expect(pGoodPlayer).not.toBe(0)
      expect(m.u32((pGame + 0x8c) >>> 0)).toBe(2)

      // Positive control: the exact companion payload populates player+corpse, merc, items, Event 3, and bucket.
      expect(collectGameHashUnits(m, pGame, 0x1120).length).toBe(playersBefore.length + 2)
      expect(collectGameHashUnits(m, pGame, 0x1320).length).toBeGreaterThanOrEqual(monstersBefore.length + 1)
      expect(collectGameHashUnits(m, pGame, 0x1720).length).toBeGreaterThanOrEqual(itemsBefore.length + 10)
      expect(collectScheduledEvents(m, pGame, UNIT_ITEM, 3).length).toBeGreaterThan(itemEvent3Before.length)
      const goodMerc = PETS_GetFirstPetUnitByType_6FCB6A40_113c(m, pGoodPlayer, 7, 1, pGame) >>> 0
      expect(goodMerc).not.toBe(0)
      const goodBucketEntries = collectSubPartyBucketSnapshot(m, pGame)
      expect(goodBucketEntries.some(([, u]) => u === pGoodPlayer)).toBe(true)
      expect(goodBucketEntries.some(([, u]) => u === goodMerc)).toBe(true)

      for (let i = 0; i < 4; i++) adapter.bridge.stepFrame()
      expect(m.u32((pGame + 0x8c) >>> 0)).toBe(2)
    } finally {
      unsub()
      adapter.close()
    }
  })

  it('rolls back all linked companion resources cleanly in closed-realm mode and allows a subsequent realm join', () => {
    const h = createRealmAdapter(resolver, hostSave)
    try {
      const bridge = h.adapter.bridge
      const m = bridge.m
      const pGame = bridge.pGame

      const playersBefore = collectGameHashUnits(m, pGame, 0x1120)
      const monstersBefore = collectGameHashUnits(m, pGame, 0x1320)
      const itemsBefore = collectGameHashUnits(m, pGame, 0x1720)
      const itemEvent3Before = collectScheduledEvents(m, pGame, UNIT_ITEM, 3)
      const subPartyBefore = collectSubPartyBucketSnapshot(m, pGame)
      const sliceWorldBefore = snapshotSliceWorld(bridge)

      const hFail = bridge.registerHeadlessClient(2, {
        defaultCharName: 'FailPal',
        defaultCharClass: 3,
        wireFormat: 'uncompressed',
        deferJoinTick: true,
        logonComplete: true,
      })
      bridge.feedC2SPacket(2, encodeC2s0x68Logon(3, 'FailPal', h.gameId, REALM_TOKEN))
      bridge.stepFrame()
      expect(
        bridge.deliverRealmCharacter(2, {
          save: palFailSave,
          playerData: REALM_PLAYER_DATA,
          playerInfo: REALM_PLAYER_INFO,
        }),
      ).toBe(palFailSave.byteLength)
      bridge.feedC2SPacket(2, new Uint8Array([0x6b]))
      bridge.stepFrame()

      const failB4 = h.q0B4ByCid.get(2) ?? []
      expect(failB4).toHaveLength(1)
      expect(Buffer.from(failB4[0]!).toString('hex')).toBe('b409000000')
      expect(hFail.getPlayerPtr()).toBe(0)
      expect(hFail.getClientState()).toBe(5)
      assertClientFullyUnlinkedAndFreed(m, pGame, 2, hFail.pClient, 1, 'realm FailPal')
      expect(h.entered).toEqual([])
      expect(h.left).toHaveLength(1)
      expect(h.left[0]).toMatchObject({ clientId: 2, charName: 'FailPal', charClass: 0, level: 0 })

      expect(collectGameHashUnits(m, pGame, 0x1120)).toEqual(playersBefore)
      expect(collectGameHashUnits(m, pGame, 0x1320)).toEqual(monstersBefore)
      expect(collectGameHashUnits(m, pGame, 0x1720)).toEqual(itemsBefore)
      expect(collectScheduledEvents(m, pGame, UNIT_ITEM, 3)).toEqual(itemEvent3Before)
      expect(collectSubPartyBucketSnapshot(m, pGame)).toEqual(subPartyBefore)
      assertSliceWorldMatches(bridge, sliceWorldBefore, 'realm FailPal rollback')

      // Subsequent valid realm client joins the same game cleanly.
      const hGood = bridge.registerHeadlessClient(3, {
        defaultCharName: 'GoodPal',
        defaultCharClass: 3,
        wireFormat: 'uncompressed',
        deferJoinTick: true,
        logonComplete: true,
      })
      bridge.feedC2SPacket(3, encodeC2s0x68Logon(3, 'GoodPal', h.gameId, REALM_TOKEN))
      bridge.stepFrame()
      expect(
        bridge.deliverRealmCharacter(3, {
          save: palValidSave,
          playerData: REALM_PLAYER_DATA,
          playerInfo: REALM_PLAYER_INFO,
        }),
      ).toBe(palValidSave.byteLength)
      bridge.feedC2SPacket(3, new Uint8Array([0x6b]))
      bridge.stepFrame()
      bridge.stepFrame()

      expect(h.q0B4ByCid.get(3) ?? []).toEqual([])
      expect(hGood.getPlayerPtr()).not.toBe(0)
      expect(h.entered).toHaveLength(1)
      expect(m.u32((pGame + 0x8c) >>> 0)).toBe(2)
    } finally {
      h.close()
    }
  })

  it('does not leak an unlinked partial corpse unit when 0x6FD0CF30 fails mid-corpse item deserialization', () => {
    const adapter = new LocalKernelD2gsAdapter113c({
      d2s: loadFixtureSave('paladin-item-defense.d2s'),
    })
    try {
      const m = adapter.bridge.m
      const pGame = adapter.bridge.pGame
      const pPlayer = adapter.handle.getPlayerPtr()
      const playersBefore = collectGameHashUnits(m, pGame, 0x1120)

      // Valid corpse header ('JM', nCorpses=1, 12B coords) followed by invalid corpse item magic ('XX').
      const payload = new Uint8Array([
        0x4a, 0x4d, 0x01, 0x00,
        0x00, 0x00, 0x00, 0x00,
        0x64, 0x00, 0x00, 0x00,
        0x64, 0x00, 0x00, 0x00,
        0x58, 0x58, 0x01, 0x00,
      ])
      const pBuf = m.alloc(payload.byteLength + 16) >>> 0
      const pCur = (pBuf + payload.byteLength + 4) >>> 0
      const pSubErr = (pCur + 4) >>> 0
      for (let i = 0; i < payload.byteLength; i++) m.setU8((pBuf + i) >>> 0, payload[i]!)
      m.setU32(pCur, pBuf)
      m.setU32(pSubErr, 0)

      const rc = PLAYERSAVE_LoadCorpseSection_6FD0CF30_113c(
        m,
        pGame,
        pPlayer,
        pCur,
        (pBuf + payload.byteLength) >>> 0,
        0x60,
        pSubErr,
      )
      expect(rc).toBe(PLAYERSAVE_CORPSE_ERR_113C)
      expect(collectGameHashUnits(m, pGame, 0x1120), 'partial corpse must be freed on 0x6FD0CF30 failure').toEqual(
        playersBefore,
      )
      expect(INVENTORY_GetFirstCorpse113c(m, m.get(pPlayer, D2UnitStrc.pInventory) >>> 0)).toBe(0)
    } finally {
      adapter.close()
    }
  })

  it('frees rejected non-insertable replenish socket filler on Iron Golem 0x6FD0D710 failure with zero leaked items or Event 3 timers', () => {
    const baseNec = readD2sSave113c(loadFixtureSave('necromancer-l40-poison-golem.d2s'), TABLES)
    const necSkills = new Uint8Array(baseNec.skillLevels)
    necSkills[90 - 66] = 10 // Iron Golem skill 0x5A

    const badFiller = makeItem('qui', {
      location: 6,
      container: 'socket',
      bodyLoc: 0,
      equippedSlot: 0,
      equipped: false,
      inSocket: true,
      invWidth: 2,
      invHeight: 3,
      quality: 4,
      magicPrefixId: 0,
      magicSuffixId: 1,
      defense: 10,
      durability: 10,
      curDurability: 10,
      maxDurability: 20,
      stats: [{ statId: 252, param: 0, value: 3 }],
    })
    const golemHost = makeItem('ssd', {
      location: 1,
      bodyLoc: 4,
      equippedSlot: 4,
      ilvl: 25,
      durability: 24,
      maxDurability: 24,
      socketed: true,
      flags: 0x810,
      rawFlags: 0x810,
      totalSockets: 2,
      usedSockets: 1,
      socketedChildCount: 1,
      socketedItems: [badFiller],
    })
    const badGolemSave = writeD2sSave113c(
      {
        ...baseNec,
        name: 'BadGolem',
        activeDifficulty: 0,
        difficulty: 0,
        activeAct: 0,
        act: 0,
        skills: necSkills,
        skillLevels: necSkills,
        items: [],
        corpseItems: [],
        ironGolem: golemHost,
      },
      TABLES,
    )

    const adapter = new LocalKernelD2gsAdapter113c({
      charName: 'MpSorc',
      d2s: hostSave,
      difficulty: 0,
      gameType: 2,
      mapSeed: 12345,
      resolveAreaBootstrap: resolver,
    })
    const m = adapter.bridge.m
    const pGame = adapter.bridge.pGame
    const q0B4: Uint8Array[] = []
    const unsub = adapter.bridge.onUncompressedS2CPacket((pkt) => {
      if (pkt.clientId === 2 && pkt.queue === 0 && pkt.bytes[0] === 0xb4) {
        q0B4.push(pkt.bytes.slice())
      }
    })
    try {
      adapter.bridge.stepFrame()
      const playersBefore = collectGameHashUnits(m, pGame, 0x1120)
      const monstersBefore = collectGameHashUnits(m, pGame, 0x1320)
      const itemsBefore = collectGameHashUnits(m, pGame, 0x1720)
      const itemEvent3Before = collectScheduledEvents(m, pGame, UNIT_ITEM, 3)
      const sliceWorldBefore = snapshotSliceWorld(adapter.bridge)

      const h2 = adapter.bridge.registerHeadlessClient(2, {
        defaultCharName: 'BadGolem',
        defaultCharClass: 2,
        wireFormat: 'uncompressed',
        deferJoinTick: true,
        logonComplete: true,
      })
      adapter.bridge.feedC2SPacket(2, encodeC2s0x68Logon(2, 'BadGolem', 1, 12345))
      for (const ch of encodeC2s0x6cSaveChunks(badGolemSave)) {
        adapter.bridge.feedC2SPacket(2, ch)
      }
      adapter.bridge.feedC2SPacket(2, new Uint8Array([0x6b]))
      adapter.bridge.stepFrame()

      expect(q0B4).toHaveLength(1)
      expect(Buffer.from(q0B4[0]!).toString('hex')).toBe('b409000000')
      expect(h2.getPlayerPtr()).toBe(0)
      assertClientFullyUnlinkedAndFreed(m, pGame, 2, h2.pClient, 1, '0x6FD0D710 BadGolem')
      expect(collectGameHashUnits(m, pGame, 0x1120)).toEqual(playersBefore)
      expect(collectGameHashUnits(m, pGame, 0x1320)).toEqual(monstersBefore)
      expect(collectGameHashUnits(m, pGame, 0x1720), '0 leaked items after 0x6FD0D710 socket failure').toEqual(
        itemsBefore,
      )
      expect(collectScheduledEvents(m, pGame, UNIT_ITEM, 3), '0 leaked Event 3 timers after 0x6FD0D710').toEqual(
        itemEvent3Before,
      )
      assertSliceWorldMatches(adapter.bridge, sliceWorldBefore, '0x6FD0D710 BadGolem rollback')
    } finally {
      unsub()
      adapter.close()
    }
  })

  it('frees rejected non-insertable replenish socket child on main-inventory 0x6FC74810 failure with zero stale Event 3 timers across 80 frames', () => {
    const basePal = readD2sSave113c(loadFixtureSave('paladin-l40-merc-aura.d2s'), TABLES)
    const badInvChild = makeItem('qui', {
      location: 6,
      container: 'socket',
      bodyLoc: 0,
      equippedSlot: 0,
      equipped: false,
      inSocket: true,
      invWidth: 2,
      invHeight: 3,
      quality: 4,
      magicPrefixId: 0,
      magicSuffixId: 1,
      defense: 10,
      durability: 10,
      curDurability: 10,
      maxDurability: 20,
      stats: [{ statId: 252, param: 0, value: 100 }], // sdiv32(2500, 100) + 1 = 26 frames
    })
    const socketedInvArmor = makeItem('qui', {
      location: 0,
      container: 'inventory',
      bodyLoc: 0,
      equippedSlot: 0,
      equipped: false,
      storePage: 1,
      storagePage: 1,
      gridX: 0,
      gridY: 0,
      invWidth: 2,
      invHeight: 3,
      defense: 8,
      durability: 20,
      maxDurability: 20,
      socketed: true,
      flags: 0x810,
      rawFlags: 0x810,
      totalSockets: 2,
      usedSockets: 1,
      socketedChildCount: 1,
      socketedItems: [badInvChild],
    })
    const badInvSave = writeD2sSave113c(
      {
        ...basePal,
        name: 'BadSock',
        activeDifficulty: 0,
        difficulty: 0,
        activeAct: 0,
        act: 0,
        items: [socketedInvArmor],
        corpseItems: [],
        merc: null,
        mercItems: [],
        ironGolem: null,
      },
      TABLES,
    )

    const adapter = new LocalKernelD2gsAdapter113c({
      charName: 'MpSorc',
      d2s: hostSave,
      difficulty: 0,
      gameType: 2,
      mapSeed: 12345,
      resolveAreaBootstrap: resolver,
    })
    const m = adapter.bridge.m
    const pGame = adapter.bridge.pGame
    const q0B4: Uint8Array[] = []
    const unsub = adapter.bridge.onUncompressedS2CPacket((pkt) => {
      if (pkt.clientId === 2 && pkt.queue === 0 && pkt.bytes[0] === 0xb4) {
        q0B4.push(pkt.bytes.slice())
      }
    })
    try {
      adapter.bridge.stepFrame()
      const playersBefore = collectGameHashUnits(m, pGame, 0x1120)
      const itemsBefore = collectGameHashUnits(m, pGame, 0x1720)
      const itemEvent3Before = collectScheduledEvents(m, pGame, UNIT_ITEM, 3)
      const sliceWorldBefore = snapshotSliceWorld(adapter.bridge)

      const h2 = adapter.bridge.registerHeadlessClient(2, {
        defaultCharName: 'BadSock',
        defaultCharClass: 3,
        wireFormat: 'uncompressed',
        deferJoinTick: true,
        logonComplete: true,
      })
      adapter.bridge.feedC2SPacket(2, encodeC2s0x68Logon(3, 'BadSock', 1, 12345))
      for (const ch of encodeC2s0x6cSaveChunks(badInvSave)) {
        adapter.bridge.feedC2SPacket(2, ch)
      }
      adapter.bridge.feedC2SPacket(2, new Uint8Array([0x6b]))
      adapter.bridge.stepFrame()

      expect(q0B4).toHaveLength(1)
      expect(Buffer.from(q0B4[0]!).toString('hex')).toBe('b409000000')
      expect(h2.getPlayerPtr()).toBe(0)
      assertClientFullyUnlinkedAndFreed(m, pGame, 2, h2.pClient, 1, '0x6FC74810 BadSock')
      expect(collectGameHashUnits(m, pGame, 0x1120)).toEqual(playersBefore)
      expect(collectGameHashUnits(m, pGame, 0x1720), '0 leaked items after 0x6FC74810 socket failure').toEqual(
        itemsBefore,
      )
      expect(collectScheduledEvents(m, pGame, UNIT_ITEM, 3), '0 leaked Event 3 timers after 0x6FC74810').toEqual(
        itemEvent3Before,
      )
      assertSliceWorldMatches(adapter.bridge, sliceWorldBefore, '0x6FC74810 BadSock rollback')

      // Advance 80 frames (past the 26-frame replenish period) and confirm zero stale timers fire or appear.
      for (let i = 0; i < 80; i++) {
        adapter.bridge.stepFrame()
      }
      expect(collectScheduledEvents(m, pGame, UNIT_ITEM, 3), '0 stale Event 3 timers after +80 frames').toEqual(
        itemEvent3Before,
      )
      expect(collectGameHashUnits(m, pGame, 0x1720)).toEqual(itemsBefore)
    } finally {
      unsub()
      adapter.close()
    }
  })
})

describe('[#2214][B1](b) Rejected C2S 0x6B cleanup parity across realmEnter and non-realm paths', () => {
  let resolver: AreaBootstrapResolver
  let hostSave: Uint8Array
  let guestPalSave: Uint8Array

  beforeAll(async () => {
    resolver = await getSharedBootstrapResolver()
    hostSave = new Uint8Array(readFileSync(resolve(K9_SAVES, 'k9-mp-sorc-host.d2s')))
    guestPalSave = new Uint8Array(readFileSync(resolve(K9_SAVES, 'k9-mp-pal-guest.d2s')))
  })

  it('runs 0x6FC69630 + 0x6FC6B7F0 on non-realm rejected C2S 0x6B (missing, partial, and corrupt .d2s)', () => {
    const adapter = new LocalKernelD2gsAdapter113c({
      charName: 'MpSorc',
      d2s: hostSave,
      difficulty: 0,
      gameType: 2,
      mapSeed: 12345,
      resolveAreaBootstrap: resolver,
    })
    const m = adapter.bridge.m
    const pGame = adapter.bridge.pGame
    const q0B4ByCid = new Map<number, Uint8Array>()
    const unsub = adapter.bridge.onUncompressedS2CPacket((pkt) => {
      if (pkt.queue === 0 && pkt.bytes[0] === 0xb4 && !q0B4ByCid.has(pkt.clientId)) {
        q0B4ByCid.set(pkt.clientId, pkt.bytes.slice())
      }
    })
    try {
      adapter.bridge.stepFrame()
      const baselineClients = m.u32((pGame + 0x8c) >>> 0) >>> 0
      expect(baselineClients).toBe(1)

      const cases: ReadonlyArray<{
        readonly cid: number
        readonly name: string
        readonly chunks: readonly Uint8Array[]
        readonly expectedCode: number
      }> = [
        { cid: 2, name: 'NoUpload', chunks: [], expectedCode: 0x0e },
        { cid: 3, name: 'PartialUp', chunks: [encodeC2s0x6cSaveChunks(guestPalSave)[0]!], expectedCode: 0x0e },
        { cid: 4, name: 'BadMagic', chunks: encodeC2s0x6cSaveChunks(new Uint8Array(765)), expectedCode: 0x09 },
      ]

      for (const tc of cases) {
        const h = adapter.bridge.registerHeadlessClient(tc.cid, {
          defaultCharName: tc.name,
          defaultCharClass: 3,
          wireFormat: 'uncompressed',
          deferJoinTick: true,
          logonComplete: true,
        })
        adapter.bridge.feedC2SPacket(tc.cid, encodeC2s0x68Logon(3, tc.name, 1, 12345))
        // Step a frame so S2C 0x01/0x00 flushes and populates pClient+0x1C0 packet buffer pool.
        adapter.bridge.stepFrame()
        expect(m.u32((h.pClient + 0x1c0) >>> 0), `${tc.name}: pClient+0x1C0 populated before reject`).not.toBe(0)

        for (const ch of tc.chunks) adapter.bridge.feedC2SPacket(tc.cid, ch)
        adapter.bridge.feedC2SPacket(tc.cid, new Uint8Array([0x6b]))
        adapter.bridge.stepFrame()

        const b4 = q0B4ByCid.get(tc.cid)
        expect(b4, `${tc.name}: Queue-0 S2C 0xB4`).toBeDefined()
        const errCode = new DataView(b4!.buffer, b4!.byteOffset, 5).getUint32(1, true)
        expect(errCode, `${tc.name}: exact wire error code`).toBe(tc.expectedCode)
        expect(h.getPlayerPtr(), tc.name).toBe(0)
        expect(h.getClientState(), tc.name).toBe(5)
        assertClientFullyUnlinkedAndFreed(m, pGame, tc.cid, h.pClient, baselineClients, `non-realm ${tc.name}`)
      }
    } finally {
      unsub()
      adapter.close()
    }
  })

  it('runs 0x6FC69630 + 0x6FC6B7F0 on realmEnter rejected C2S 0x6B (status mismatch & missing upload)', () => {
    const h = createRealmAdapter(resolver, hostSave)
    try {
      const bridge = h.adapter.bridge
      const m = bridge.m
      const pGame = bridge.pGame

      const cases: ReadonlyArray<{
        readonly cid: number
        readonly name: string
        readonly save: Uint8Array | null
        readonly expectedWireCode: number
      }> = [
        { cid: 2, name: 'LadRej', save: withStatusBits(guestPalSave, 0x40), expectedWireCode: 0x1a },
        { cid: 3, name: 'ClsRej', save: withStatusBits(guestPalSave, 0, 0x20), expectedWireCode: 0x17 },
        { cid: 4, name: 'NoSave', save: null, expectedWireCode: 0x0e },
      ]

      for (const tc of cases) {
        const cli = bridge.registerHeadlessClient(tc.cid, {
          defaultCharName: tc.name,
          defaultCharClass: 3,
          wireFormat: 'uncompressed',
          deferJoinTick: true,
          logonComplete: true,
        })
        bridge.feedC2SPacket(tc.cid, encodeC2s0x68Logon(3, tc.name, h.gameId, REALM_TOKEN))
        bridge.stepFrame()
        expect(m.u32((cli.pClient + 0x1c0) >>> 0), `${tc.name}: pClient+0x1C0 populated before reject`).not.toBe(0)

        if (tc.save !== null) {
          expect(
            bridge.deliverRealmCharacter(tc.cid, {
              save: tc.save,
              playerData: REALM_PLAYER_DATA,
              playerInfo: REALM_PLAYER_INFO,
            }),
          ).toBe(tc.save.byteLength)
          expect(m.u32((cli.pClient + 0x17c) >>> 0)).not.toBe(0)
          expect(m.u32((cli.pClient + 0x180) >>> 0)).toBe(tc.save.byteLength)
        }
        bridge.feedC2SPacket(tc.cid, new Uint8Array([0x6b]))
        bridge.stepFrame()

        const b4List = h.q0B4ByCid.get(tc.cid) ?? []
        expect(b4List, `${tc.name}: Queue-0 S2C 0xB4`).toHaveLength(1)
        const wireCode = new DataView(b4List[0]!.buffer, b4List[0]!.byteOffset, 5).getUint32(1, true)
        expect(wireCode, tc.name).toBe(tc.expectedWireCode)
        expect(cli.getPlayerPtr(), tc.name).toBe(0)
        expect(cli.getClientState(), tc.name).toBe(5)
        assertClientFullyUnlinkedAndFreed(m, pGame, tc.cid, cli.pClient, 1, `realm ${tc.name}`)
      }
      expect(h.entered).toEqual([])
      expect(h.left).toHaveLength(cases.length)
    } finally {
      h.close()
    }
  })

  it('supports same-clientId reconnect after rejectEnterGame across non-realm headless, closed-realm headless, and attachClientStream while dropping trailing packets', () => {
    // (a) Non-realm headless (clientId=2) + (c) attachClientStream (clientId=3)
    const adapter = new LocalKernelD2gsAdapter113c({
      charName: 'MpSorc',
      d2s: hostSave,
      difficulty: 0,
      gameType: 2,
      mapSeed: 12345,
      resolveAreaBootstrap: resolver,
    })
    const m = adapter.bridge.m
    const pGame = adapter.bridge.pGame
    const b4Counts = new Map<number, number>()
    const unsub = adapter.bridge.onUncompressedS2CPacket((pkt) => {
      if (pkt.queue === 0 && pkt.bytes[0] === 0xb4) {
        b4Counts.set(pkt.clientId, (b4Counts.get(pkt.clientId) ?? 0) + 1)
      }
    })
    try {
      adapter.bridge.stepFrame()
      expect(m.u32((pGame + 0x8c) >>> 0)).toBe(1)

      // (a) Non-realm headless reject -> trailing packet safely dropped -> explicit same-clientId reconnect succeeds.
      const h2First = adapter.bridge.registerHeadlessClient(2, {
        defaultCharName: 'ReconnA',
        defaultCharClass: 3,
        wireFormat: 'uncompressed',
        deferJoinTick: true,
        logonComplete: true,
      })
      adapter.bridge.feedC2SPacket(2, encodeC2s0x68Logon(3, 'ReconnA', 1, 12345))
      adapter.bridge.feedC2SPacket(2, new Uint8Array([0x6b])) // rejected 0x0E
      adapter.bridge.stepFrame()
      expect(b4Counts.get(2)).toBe(1)
      assertClientFullyUnlinkedAndFreed(m, pGame, 2, h2First.pClient, 1, 'headless first reject')

      // Trailing packets prior to explicit reconnect must be safely dropped (no zombie client re-creation).
      expect(adapter.bridge.feedC2SPacket(2, new Uint8Array([0x6b]))).toBe(false)
      expect(adapter.bridge.feedC2SPacket(2, encodeC2s0x68Logon(3, 'Zombie', 1, 12345))).toBe(false)
      adapter.bridge.stepFrame()
      expect(m.u32((pGame + 0x8c) >>> 0)).toBe(1)
      expect(b4Counts.get(2)).toBe(1)

      const h2Second = adapter.bridge.registerHeadlessClient(2, {
        defaultCharName: 'ReconnA',
        defaultCharClass: 3,
        wireFormat: 'uncompressed',
        deferJoinTick: true,
        logonComplete: true,
      })
      adapter.bridge.feedC2SPacket(2, encodeC2s0x68Logon(3, 'ReconnA', 1, 12345))
      for (const ch of encodeC2s0x6cSaveChunks(guestPalSave)) {
        adapter.bridge.feedC2SPacket(2, ch)
      }
      adapter.bridge.feedC2SPacket(2, new Uint8Array([0x6b]))
      adapter.bridge.stepFrame()
      adapter.bridge.stepFrame()
      expect(h2Second.getPlayerPtr(), 'headless same-clientId reconnect player').not.toBe(0)
      expect(b4Counts.get(2)).toBe(1)
      expect(m.u32((pGame + 0x8c) >>> 0)).toBe(2)

      // (c) attachClientStream same-clientId=3 reject -> trailing packets dropped -> re-attach succeeds.
      const [clientStream1, serverStream1] = createMemoryStreamPair()
      const h3First = adapter.bridge.attachClientStream(serverStream1, {
        clientId: 3,
        defaultCharName: 'StreamPal',
        defaultCharClass: 3,
        wireFormat: 'uncompressed',
        deferJoinTick: true,
        logonComplete: true,
      })
      clientStream1.write(encodeC2s0x68Logon(3, 'StreamPal', 1, 12345))
      clientStream1.write(new Uint8Array([0x6b])) // rejected 0x0E
      adapter.bridge.stepFrame()
      expect(b4Counts.get(3)).toBe(1)
      assertClientFullyUnlinkedAndFreed(m, pGame, 3, h3First.pClient, 2, 'stream first reject')

      expect(adapter.bridge.feedC2SPacket(3, new Uint8Array([0x6b]))).toBe(false)
      adapter.bridge.stepFrame()
      expect(m.u32((pGame + 0x8c) >>> 0)).toBe(2)

      const [clientStream2, serverStream2] = createMemoryStreamPair()
      const h3Second = adapter.bridge.attachClientStream(serverStream2, {
        clientId: 3,
        defaultCharName: 'StreamPal',
        defaultCharClass: 3,
        wireFormat: 'uncompressed',
        deferJoinTick: true,
        logonComplete: true,
      })
      clientStream2.write(encodeC2s0x68Logon(3, 'StreamPal', 1, 12345))
      for (const ch of encodeC2s0x6cSaveChunks(guestPalSave)) {
        // D2gsC2sFramer (D2Net:0x6FBF66AB) frames C2S 0x6C on raw ByteStream as `u8 @1 + 7`.
        const framed7 = new Uint8Array(ch.byteLength + 1)
        framed7.set(ch, 0)
        clientStream2.write(framed7)
      }
      clientStream2.write(new Uint8Array([0x6b]))
      adapter.bridge.stepFrame()
      adapter.bridge.stepFrame()
      expect(h3Second.getPlayerPtr(), 'attachClientStream same-clientId reconnect player').not.toBe(0)
      expect(b4Counts.get(3)).toBe(1)
      expect(m.u32((pGame + 0x8c) >>> 0)).toBe(3)
    } finally {
      unsub()
      adapter.close()
    }

    // (b) Closed-realm headless same-clientId=2 reconnect after rejectEnterGame.
    const rh = createRealmAdapter(resolver, hostSave)
    try {
      const bridge = rh.adapter.bridge
      const rm = bridge.m
      const rpGame = bridge.pGame

      const cli1 = bridge.registerHeadlessClient(2, {
        defaultCharName: 'RealmRe',
        defaultCharClass: 3,
        wireFormat: 'uncompressed',
        deferJoinTick: true,
        logonComplete: true,
      })
      bridge.feedC2SPacket(2, encodeC2s0x68Logon(3, 'RealmRe', rh.gameId, REALM_TOKEN))
      bridge.stepFrame()
      bridge.feedC2SPacket(2, new Uint8Array([0x6b])) // rejected 0x0E (no save delivered)
      bridge.stepFrame()
      expect((rh.q0B4ByCid.get(2) ?? []).length).toBe(1)
      assertClientFullyUnlinkedAndFreed(rm, rpGame, 2, cli1.pClient, 1, 'realm first reject')
      expect(rh.left).toHaveLength(1)

      expect(bridge.feedC2SPacket(2, new Uint8Array([0x6b]))).toBe(false)
      bridge.stepFrame()
      expect(rm.u32((rpGame + 0x8c) >>> 0)).toBe(1)

      const cli2 = bridge.registerHeadlessClient(2, {
        defaultCharName: 'RealmRe',
        defaultCharClass: 3,
        wireFormat: 'uncompressed',
        deferJoinTick: true,
        logonComplete: true,
      })
      bridge.feedC2SPacket(2, encodeC2s0x68Logon(3, 'RealmRe', rh.gameId, REALM_TOKEN))
      bridge.stepFrame()
      expect(
        bridge.deliverRealmCharacter(2, {
          save: guestPalSave,
          playerData: REALM_PLAYER_DATA,
          playerInfo: REALM_PLAYER_INFO,
        }),
      ).toBe(guestPalSave.byteLength)
      bridge.feedC2SPacket(2, new Uint8Array([0x6b]))
      bridge.stepFrame()
      bridge.stepFrame()
      expect(cli2.getPlayerPtr(), 'realm same-clientId reconnect player').not.toBe(0)
      expect((rh.q0B4ByCid.get(2) ?? []).length).toBe(1)
      expect(rh.entered).toHaveLength(1)
      expect(rm.u32((rpGame + 0x8c) >>> 0)).toBe(2)
    } finally {
      rh.close()
    }
  })

  it('keeps global name hash 0x6FD303B8 free of dangling nodes when two pending default-name Hero clients are rejected across a rename', () => {
    const adapter = new LocalKernelD2gsAdapter113c({
      charName: 'MpSorc',
      d2s: hostSave,
      difficulty: 0,
      gameType: 2,
      mapSeed: 12345,
      resolveAreaBootstrap: resolver,
    })
    const m = adapter.bridge.m
    const pGame = adapter.bridge.pGame
    try {
      adapter.bridge.stepFrame()
      const pClient1 = adapter.handle.pClient >>> 0
      expect(collectHashTableNodes(m, 0x6fd303b8, 256, 0x4b0)).toEqual([pClient1])

      // Register two pending non-realm clients with default name ('Hero') BEFORE either sends C2S 0x68.
      const h2 = adapter.bridge.registerHeadlessClient(2, {
        defaultCharClass: 3,
        wireFormat: 'uncompressed',
        deferJoinTick: true,
        logonComplete: true,
      })
      const h3 = adapter.bridge.registerHeadlessClient(3, {
        defaultCharClass: 3,
        wireFormat: 'uncompressed',
        deferJoinTick: true,
        logonComplete: true,
      })
      expect(m.u32((pGame + 0x8c) >>> 0)).toBe(3)

      // Reject client 2 before C2S 0x68 (while still named 'Hero').
      adapter.bridge.feedC2SPacket(2, new Uint8Array([0x6b]))
      adapter.bridge.stepFrame()
      assertClientFullyUnlinkedAndFreed(m, pGame, 2, h2.pClient, 2, 'pending Hero client 2')

      // Client 3 logs on as 'Alice' (renaming from 'Hero' -> 'Alice') and is then rejected.
      adapter.bridge.feedC2SPacket(3, encodeC2s0x68Logon(3, 'Alice', 1, 12345))
      adapter.bridge.feedC2SPacket(3, new Uint8Array([0x6b]))
      adapter.bridge.stepFrame()
      assertClientFullyUnlinkedAndFreed(m, pGame, 3, h3.pClient, 1, 'renamed Alice client 3')

      // Scan every bucket of 0x6FD303B8: zero dangling freed pClient nodes remain; only Client 1 is linked.
      expect(collectHashTableNodes(m, 0x6fd303b8, 256, 0x4b0), '0x6FD303B8 name hash').toEqual([pClient1])
      expect(collectHashTableNodes(m, 0x6fd307b8, 256, 0x4ac), '0x6FD307B8 ID hash').toEqual([pClient1])
      expect(m.u32((pGame + 0x8c) >>> 0)).toBe(1)
    } finally {
      adapter.close()
    }
  })

  it('rejects 16-byte non-NUL C2S 0x68 name colliding after 15-char truncation without corrupting 0x6FD303B8', () => {
    const adapter = new LocalKernelD2gsAdapter113c({
      charName: 'MpSorc',
      d2s: hostSave,
      difficulty: 0,
      gameType: 2,
      mapSeed: 12345,
      resolveAreaBootstrap: resolver,
    })
    const m = adapter.bridge.m
    const pGame = adapter.bridge.pGame
    const s2cOpcodesByCid = new Map<number, number[]>()
    const unsub = adapter.bridge.onUncompressedS2CPacket((pkt) => {
      const list = s2cOpcodesByCid.get(pkt.clientId) ?? []
      list.push(pkt.bytes[0]!)
      s2cOpcodesByCid.set(pkt.clientId, list)
    })
    try {
      adapter.bridge.stepFrame()
      const pClient1 = adapter.handle.pClient >>> 0

      const hA = adapter.bridge.registerHeadlessClient(2, {
        defaultCharName: 'PendingA',
        defaultCharClass: 3,
        wireFormat: 'uncompressed',
        deferJoinTick: true,
        logonComplete: true,
      })
      const hB = adapter.bridge.registerHeadlessClient(3, {
        defaultCharName: 'PendingB',
        defaultCharClass: 3,
        wireFormat: 'uncompressed',
        deferJoinTick: true,
        logonComplete: true,
      })

      // Client A logs on with 15-char 'AAAAAAAAAAAAAAA' (NUL at byte 36).
      const pktA = encodeC2s0x68Logon(3, 'AAAAAAAAAAAAAAA', 1, 12345)
      expect(pktA[36]).toBe(0)
      adapter.bridge.feedC2SPacket(2, pktA)
      adapter.bridge.stepFrame()
      expect(hA.getClientState()).toBe(1)
      expect(s2cOpcodesByCid.get(2) ?? []).toEqual([0x01, 0x00])

      // Client B sends 16 non-NUL bytes 'AAAAAAAAAAAAAAAB' -> truncates to 'AAAAAAAAAAAAAAA' (duplicate!).
      const pktB = encodeC2s0x68Logon(3, 'AAAAAAAAAAAAAAA', 1, 12345)
      pktB[36] = 'B'.charCodeAt(0)
      adapter.bridge.feedC2SPacket(3, pktB)
      adapter.bridge.stepFrame()

      // Duplicate must be rejected silently (no S2C 0x01/0x00, dwClientState remains 0, 0x6FD303B8 uncorrupted).
      expect(hB.getClientState(), '16-byte truncated duplicate must stay in state 0').toBe(0)
      expect(s2cOpcodesByCid.get(3) ?? [], 'duplicate receives no logon handshake').toEqual([])

      // Rejecting Client A leaves 0 dangling nodes for Client A in 0x6FD303B8.
      adapter.bridge.feedC2SPacket(2, new Uint8Array([0x6b]))
      adapter.bridge.stepFrame()
      assertClientFullyUnlinkedAndFreed(m, pGame, 2, hA.pClient, 2, 'client A after duplicate attempt')

      // Rejecting Client B as well leaves only Client 1 in 0x6FD303B8 and 0x6FD307B8.
      adapter.bridge.feedC2SPacket(3, new Uint8Array([0x6b]))
      adapter.bridge.stepFrame()
      assertClientFullyUnlinkedAndFreed(m, pGame, 3, hB.pClient, 1, 'client B after rejection')
      expect(collectHashTableNodes(m, 0x6fd303b8, 256, 0x4b0), '0x6FD303B8 clean').toEqual([pClient1])
      expect(collectHashTableNodes(m, 0x6fd307b8, 256, 0x4ac), '0x6FD307B8 clean').toEqual([pClient1])
    } finally {
      unsub()
      adapter.close()
    }
  })

  it('clears pClient+0x17C and pClient+0x180 and unlinks client on dropRealmClient (deliverRealmCharacter mismatch)', () => {
    const rh = createRealmAdapter(resolver, hostSave)
    try {
      const bridge = rh.adapter.bridge
      const m = bridge.m
      const pGame = bridge.pGame
      const pClient1 = rh.adapter.handle.pClient >>> 0

      const cli = bridge.registerHeadlessClient(2, {
        defaultCharName: 'DropRealm',
        defaultCharClass: 3,
        wireFormat: 'uncompressed',
        deferJoinTick: true,
        logonComplete: true,
      })
      bridge.feedC2SPacket(2, encodeC2s0x68Logon(3, 'DropRealm', rh.gameId, REALM_TOKEN))
      bridge.stepFrame()
      expect(m.u32((cli.pClient + 0x1c0) >>> 0)).not.toBe(0)

      // Deliver a valid save with mismatched playerData so CLIENTS_AppendSaveDataChunk populates
      // pClient+0x17C/+0x180 before dropRealmClient fires.
      expect(
        bridge.deliverRealmCharacter(2, {
          save: guestPalSave,
          playerData: (REALM_PLAYER_DATA ^ 1) >>> 0,
          playerInfo: REALM_PLAYER_INFO,
        }),
      ).toBe(0)

      assertClientFullyUnlinkedAndFreed(m, pGame, 2, cli.pClient, 1, 'dropRealmClient playerData mismatch')
      expect(collectHashTableNodes(m, 0x6fd303b8, 256, 0x4b0), '0x6FD303B8 clean').toEqual([pClient1])
      expect(collectHashTableNodes(m, 0x6fd307b8, 256, 0x4ac), '0x6FD307B8 clean').toEqual([pClient1])
      expect(rh.entered).toEqual([])
      expect(rh.left).toHaveLength(1)
      expect(rh.left[0]).toMatchObject({ clientId: 2, charName: 'DropRealm', charClass: 0, level: 0 })
    } finally {
      rh.close()
    }
  })

  it('kicks an unchanged closed-realm client via kickClient without throwing, firing saveUnchanged (+0x38) and leaving zero leaks', () => {
    const saves: D2gsRealmSaveCharInfo113c[] = []
    const saveUnchanged: D2gsRealmSaveUnchangedInfo113c[] = []
    const left: D2gsRealmLeaveGameInfo113c[] = []
    const realmHost: D2gsRealmHost113c = {
      findPlayerToken(_charName, token) {
        return token === REALM_TOKEN ? { accountName: 'acct', playerData: REALM_PLAYER_DATA } : null
      },
      getDatabaseCharacter() {},
      saveDatabaseCharacter(info) {
        saves.push(info)
      },
      saveUnchanged(info) {
        saveUnchanged.push(info)
      },
      leaveGame(info) {
        left.push(info)
      },
    }
    const bridge = D2gsKernelBridge113c.createEmptyRealmGame({
      realmHost,
      initSeed: 0x12345678,
      gameId: 7,
      gameName: 'KickUnchRoom',
      expansion: true,
      ladder: false,
      hardcore: false,
      difficulty: 0,
    })
    const m = bridge.m
    const pGame = bridge.pGame
    const gameId = m.u16((pGame + 0x28) >>> 0)
    const enterRealmPal = (cid: number, saveBytes: Uint8Array) => {
      const cli = bridge.registerHeadlessClient(cid, {
        defaultCharName: 'UnchPal',
        defaultCharClass: 3,
        wireFormat: 'uncompressed',
        deferJoinTick: true,
        logonComplete: true,
      })
      bridge.feedC2SPacket(cid, encodeC2s0x68Logon(3, 'UnchPal', gameId, REALM_TOKEN))
      bridge.stepFrame()
      expect(
        bridge.deliverRealmCharacter(cid, {
          save: saveBytes,
          playerData: REALM_PLAYER_DATA,
          playerInfo: REALM_PLAYER_INFO,
        }),
      ).toBe(saveBytes.byteLength)
      bridge.feedC2SPacket(cid, new Uint8Array([0x6b]))
      bridge.stepFrame()
      bridge.stepFrame()
      expect(cli.getPlayerPtr(), `cid=${cid} entered game`).not.toBe(0)
      return cli
    }
    try {
      // Round-trip once via kickClient to obtain exact kernel-serialized `.d2s` bytes whose
      // header checksum will match identically on the next join without character mutation.
      const cli1 = enterRealmPal(1, guestPalSave)
      expect(bridge.kickClient(1)).toBe(true)
      assertClientFullyUnlinkedAndFreed(m, pGame, 1, cli1.pClient, 0, 'round-trip first kick')
      const roundTrippedSave = saves.length > 0 ? saves[0]!.d2sBytes : guestPalSave

      saves.length = 0
      saveUnchanged.length = 0
      left.length = 0

      // Rejoin with the exact round-tripped `.d2s`, make zero changes, then kickClient(2):
      // pClient+0x17C must remain intact through 0x6FC74000 unchanged-save comparison (no 0x6fd19ff9:2619),
      // saveUnchanged (+0x38) fires once, saves (+0x0C) stays empty, and pClient+0x17C/+0x180 + hashes clear.
      const cli2 = enterRealmPal(2, roundTrippedSave)
      expect(m.u32((cli2.pClient + 0x17c) >>> 0)).not.toBe(0)
      expect(m.u32((cli2.pClient + 0x180) >>> 0)).toBe(roundTrippedSave.byteLength)

      expect(() => {
        expect(bridge.kickClient(2)).toBe(true)
      }).not.toThrow()

      expect(saveUnchanged, 'saveUnchanged (+0x38) fires once').toHaveLength(1)
      expect(saveUnchanged[0]).toMatchObject({ charName: 'UnchPal', accountName: 'acct' })
      expect(saves, 'saveDatabaseCharacter (+0x0C) stays empty for unchanged save').toEqual([])
      expect(left).toHaveLength(1)
      expect(left[0]).toMatchObject({ clientId: 2, charName: 'UnchPal', accountName: 'acct' })
      assertClientFullyUnlinkedAndFreed(m, pGame, 2, cli2.pClient, 0, 'kickClient unchanged realm save')
      expect(collectHashTableNodes(m, 0x6fd303b8, 256, 0x4b0), '0x6FD303B8 clean').toEqual([])
      expect(collectHashTableNodes(m, 0x6fd307b8, 256, 0x4ac), '0x6FD307B8 clean').toEqual([])

      // Subsequent rejoin with the same character name must succeed (no stuck 0x6FD303B8 entry).
      const cli3 = enterRealmPal(3, roundTrippedSave)
      expect(cli3.getPlayerPtr()).not.toBe(0)
      expect(bridge.kickClient(3)).toBe(true)
      assertClientFullyUnlinkedAndFreed(m, pGame, 3, cli3.pClient, 0, 'post-unchanged-kick rejoin')
    } finally {
      bridge.endGame()
    }
  })
})

describe('[#2214][I1] +0xD0 (dwGroupIdx) sentinel, subparty bounds guards, and direct SUNIT_FreeUnit113c cleanup', () => {
  let resolver: AreaBootstrapResolver
  let hostSave: Uint8Array
  let necGolemMercSave: Uint8Array

  beforeAll(async () => {
    resolver = await getSharedBootstrapResolver()
    hostSave = new Uint8Array(readFileSync(resolve(K9_SAVES, 'k9-mp-sorc-host.d2s')))
    // Expansion Necromancer WITH Iron Golem skill + live merc + corpse + replenish/socketed/cursor items.
    necGolemMercSave = buildRichCompanionSave({
      baseFixture: 'necromancer-l40-poison-golem.d2s',
      charName: 'FullNec',
      withIronGolem: true,
      grantIronGolemSkill: true,
    })
  })

  it('keeps UNIT_Alloc113c (+0xD0 === 0, D2Common.#11153 parity) while UNITS_Create113c initializes +0xD0 === 0x0B', () => {
    const m = new SparseMemory113c()
    for (const unitType of [UNIT_PLAYER, UNIT_MONSTER, UNIT_OBJECT, 3, UNIT_ITEM, UNIT_TILE]) {
      const pAlloc = UNIT_Alloc113c(m, unitType, 0)
      expect(m.u32((pAlloc + 0xd0) >>> 0), `UNIT_Alloc113c(type=${unitType}) +0xD0`).toBe(0)

      const pCreated = UNITS_Create113c(m, unitType, 1, 100 + unitType, 0)
      expect(m.u32((pCreated + 0xd0) >>> 0), `UNITS_Create113c(type=${unitType}) +0xD0`).toBe(0x0b)
    }
  })

  it('guards 0x6FD0FD40 and 0x6FD0FC60 against 0x0B, 10, 0xFFFFFFFF, and OOB indices while preserving valid buckets 0..9', () => {
    const m = new SparseMemory113c()
    const pGame = m.alloc(0x1e00) >>> 0
    m.setU32((pGame + 0x8c) >>> 0, 2)

    // Bucket 0: pPlr0 (head) + pPet0 (follower). Bucket 1: pPlr1 (head). Bucket 8: pMon8.
    const pPlr0 = UNITS_Create113c(m, UNIT_PLAYER, 0, 1, pGame)
    const pPet0 = UNITS_Create113c(m, UNIT_MONSTER, 271, 2, pGame)
    const pPlr1 = UNITS_Create113c(m, UNIT_PLAYER, 1, 3, pGame)
    const pMon8 = UNITS_Create113c(m, UNIT_MONSTER, 10, 4, pGame)
    SUBPARTY_CreatePlayerBucketHead_6FD0FED0_113c(m, pGame, pPlr0, 0)
    SUBPARTY_InsertUnitAfterBucketHead_6FD0FE40_113c(m, pGame, pPet0, 0, 0)
    SUBPARTY_CreatePlayerBucketHead_6FD0FED0_113c(m, pGame, pPlr1, 0)
    SUBPARTY_PrependUnitToBucket8Or9_6FD0FDB0_113c(m, pGame, 8, pMon8, 0)

    // Sentinel at pGame + 0x10F8 + 10*4 === pGame + 0x1120 (first player hash bucket!).
    const HASH0_SENTINEL = 0xdeadbeef
    m.setU32((pGame + 0x1120) >>> 0, HASH0_SENTINEL)

    const pProbePlr = UNITS_Create113c(m, UNIT_PLAYER, 0, 99, pGame)
    const pProbeMon = UNITS_Create113c(m, UNIT_MONSTER, 1, 100, pGame)
    const beforeBuckets = collectSubPartyBucketSnapshot(m, pGame)

    for (const badIdx of [0x0b, 10, 11, 12, 0x7fffffff, 0xffffffff]) {
      m.setU32((pProbePlr + 0xd0) >>> 0, badIdx >>> 0)
      m.setU32((pProbeMon + 0xd0) >>> 0, badIdx >>> 0)

      SUBPARTY_ClearUnitBucketList_6FD0FD40_113c(m, pGame, pProbePlr)
      SUBPARTY_ClearUnitBucketList_6FD0FD40_113c(m, pGame, pProbeMon)
      SUNIT_UnlinkFromRoomUpdateList113c(m, pGame, pProbePlr)
      SUNIT_UnlinkFromRoomUpdateList113c(m, pGame, pProbeMon)

      expect(m.u32((pGame + 0x1120) >>> 0), `badIdx=0x${(badIdx >>> 0).toString(16)} corrupted pGame+0x1120`).toBe(
        HASH0_SENTINEL,
      )
      expect(collectSubPartyBucketSnapshot(m, pGame), `badIdx=0x${(badIdx >>> 0).toString(16)} mutated buckets`).toEqual(
        beforeBuckets,
      )
      expect(m.u32((pPlr0 + 0xd0) >>> 0)).toBe(0)
      expect(m.u32((pPet0 + 0xd0) >>> 0)).toBe(0)
      expect(m.u32((pPlr1 + 0xd0) >>> 0)).toBe(1)
      expect(m.u32((pMon8 + 0xd0) >>> 0)).toBe(8)
    }

    // Valid buckets 0..9 still unlink and clear cleanly.
    SUNIT_UnlinkFromRoomUpdateList113c(m, pGame, pPet0)
    expect(m.u32((pPet0 + 0xd0) >>> 0)).toBe(0x0b)
    expect(collectSubPartyBucketSnapshot(m, pGame)).toEqual([
      [0, pPlr0],
      [1, pPlr1],
      [8, pMon8],
    ])

    SUNIT_UnlinkFromRoomUpdateList113c(m, pGame, pMon8)
    expect(m.u32((pMon8 + 0xd0) >>> 0)).toBe(0x0b)
    expect(m.u32((pGame + 0x10f8 + 8 * 4) >>> 0)).toBe(0)

    SUBPARTY_ClearUnitBucketList_6FD0FD40_113c(m, pGame, pPlr0)
    expect(m.u32((pPlr0 + 0xd0) >>> 0)).toBe(0x0b)
    expect(m.u32((pGame + 0x10f8) >>> 0)).toBe(0)
    expect(m.u32((pGame + 0x10f8 + 4) >>> 0), 'bucket 1 untouched when clearing bucket 0').not.toBe(0)
    expect(m.u32((pPlr1 + 0xd0) >>> 0)).toBe(1)
  })

  it('direct SUNIT_FreeUnit113c frees merc + unsummons golem + destroys town portal pair + leaves party + clears items/events/buckets, and stays safe on pPlayerData === 0', () => {
    // Part A: Full live player with active merc + active Iron Golem summon + corpse + town portal
    // pair + party membership + equipped/inventory/socketed/cursor/replenish items + player event.
    const adapter = new LocalKernelD2gsAdapter113c({
      charName: 'MpSorc',
      d2s: hostSave,
      difficulty: 0,
      gameType: 2,
      mapSeed: 12345,
      resolveAreaBootstrap: resolver,
    })
    try {
      const m = adapter.bridge.m
      const pGame = adapter.bridge.pGame
      adapter.bridge.stepFrame()

      const pPlayer1 = adapter.handle.getPlayerPtr()
      const playersBeforeP2 = collectGameHashUnits(m, pGame, 0x1120)
      const itemsBeforeP2 = collectGameHashUnits(m, pGame, 0x1720)
      const itemEvent3BeforeP2 = collectScheduledEvents(m, pGame, UNIT_ITEM, 3)

      const h2 = adapter.bridge.registerHeadlessClient(2, {
        defaultCharName: 'FullNec',
        defaultCharClass: 2,
        wireFormat: 'uncompressed',
        deferJoinTick: true,
        logonComplete: true,
      })
      adapter.bridge.feedC2SPacket(2, encodeC2s0x68Logon(2, 'FullNec', 1, 12345))
      for (const ch of encodeC2s0x6cSaveChunks(necGolemMercSave)) {
        adapter.bridge.feedC2SPacket(2, ch)
      }
      adapter.bridge.feedC2SPacket(2, new Uint8Array([0x6b]))
      adapter.bridge.stepFrame()
      adapter.bridge.stepFrame()

      const pPlayer2 = h2.getPlayerPtr()
      expect(pPlayer2).not.toBe(0)
      const p2Guid = m.get(pPlayer2, D2UnitStrc.dwUnitId) >>> 0
      const p2Bucket = m.u32((pPlayer2 + 0xd0) >>> 0) >>> 0
      expect(p2Bucket).toBeLessThan(8)
      const p1Bucket = m.u32((pPlayer1 + 0xd0) >>> 0) >>> 0
      expect(p2Bucket).not.toBe(p1Bucket)

      // Verify corpse, live merc (petType 7), and live Iron Golem summon (petType 3) are active.
      const pCorpseRec = INVENTORY_GetFirstCorpse113c(m, m.get(pPlayer2, D2UnitStrc.pInventory) >>> 0) >>> 0
      expect(pCorpseRec).not.toBe(0)
      const corpseGuid = INVENTORY_GetCorpseUnitId113c(m, pCorpseRec) >>> 0
      expect(SUNIT_GetServerUnit113c(m, pGame, UNIT_PLAYER, corpseGuid)).not.toBe(0)

      const pMerc = PETS_GetFirstPetUnitByType_6FCB6A40_113c(m, pPlayer2, 7, 1, pGame) >>> 0
      const pGolem = PETS_GetFirstPetUnitByType_6FCB6A40_113c(m, pPlayer2, 3, 1, pGame) >>> 0
      expect(pMerc).not.toBe(0)
      expect(pGolem).not.toBe(0)
      const mercGuid = m.get(pMerc, D2UnitStrc.dwUnitId) >>> 0
      const golemGuid = m.get(pGolem, D2UnitStrc.dwUnitId) >>> 0
      expect(SUNIT_IsDeadOrDying113c(m, pMerc)).toBe(0)
      expect(SUNIT_IsDeadOrDying113c(m, pGolem)).toBe(0)

      // Form a real sub-party with Client 1 & Client 2.
      const partyId = PARTY_CreateAndLinkSubParty_6FCBBF70_113c(m, pGame) & 0xffff
      PARTY_AddPlayerToSubParty_6FCBC4F0_113c(m, pGame, partyId, pPlayer1)
      PARTY_AddPlayerToSubParty_6FCBC4F0_113c(m, pGame, partyId, pPlayer2)
      expect(D2GAME_PARTY_GetPartyIdForUnit113c(m, pPlayer2, pGame) & 0xffff).toBe(partyId)

      // Attach a paired Town Portal (classId 0x3B) to pPlayerData2+0x48 and pGame+0x1520.
      const pRoom2 = UNITS_GetRoom113c(m, pPlayer2) >>> 0
      const px2 = UNITS_GetX113c(m, pPlayer2)
      const py2 = UNITS_GetY113c(m, pPlayer2)
      const pPortalObjectsTxt = DATATBLS_GetObjectsTxtRecord113c(m, 0x3b) >>> 0
      expect(pPortalObjectsTxt).not.toBe(0)
      const spawnPortalObj = (guid: number): number => {
        const pObj = UNITS_Create113c(m, UNIT_OBJECT, 0x3b, guid, pGame) >>> 0
        UNITS_InitPath113c(m, pObj, px2, py2, pRoom2)
        const pObjData = m.alloc(0x40) >>> 0
        m.setU32(pObjData, pPortalObjectsTxt)
        m.setU8((pObjData + 0x04) >>> 0, 1) // Act 1 Rogue Encampment level 1
        m.setU32((pObjData + 0x18) >>> 0, px2 >>> 0)
        m.setU32((pObjData + 0x1c) >>> 0, py2 >>> 0)
        m.setU32((pObj + 0x14) >>> 0, pObjData)
        const bkt = (pGame + 0x1520 + ((guid & 0x7f) << 2)) >>> 0
        m.setU32((pObj + 0xe4) >>> 0, m.u32(bkt))
        m.setU32(bkt, pObj)
        UNITROOM_AddUnitToRoom113c(m, pObj, pRoom2)
        return pObj
      }
      const portal1Guid = 0x7001
      const portal2Guid = 0x7002
      const pPortal1 = spawnPortalObj(portal1Guid)
      spawnPortalObj(portal2Guid)
      m.setU32((pPortal1 + 0x94) >>> 0, UNIT_OBJECT)
      m.setU32((pPortal1 + 0x98) >>> 0, portal2Guid)
      const pPlayerData2 = UNITS_GetPlayerData113c(m, pPlayer2) >>> 0
      expect(pPlayerData2).not.toBe(0)
      m.setU32((pPlayerData2 + 0x48) >>> 0, portal1Guid)

      // Schedule an extra player event on pPlayer2 to verify EVENT_RemoveUnitEvents (0x6FCAE880).
      const curFrame = m.get(pGame, D2GameStrc.dwGameFrame) >>> 0
      EVENT_SetEventFull113c(m, pGame, pPlayer2, 4, (curFrame + 20) >>> 0, 0, 0, 0)
      expect(m.get(pPlayer2, D2UnitStrc.pEventFirst)).not.toBe(0)
      expect(collectScheduledEvents(m, pGame, UNIT_ITEM, 3).length).toBeGreaterThan(itemEvent3BeforeP2.length)

      const pGolemInv = m.get(pGolem, D2UnitStrc.pInventory) >>> 0
      const pGolemItem = pGolemInv !== 0 ? (INVENTORY_GetFirstItem113c(m, pGolemInv) >>> 0) : 0
      const itemsBeforeSet = new Set(itemsBeforeP2)
      const player2OwnedItems = collectGameHashUnits(m, pGame, 0x1720).filter(
        (pIt) => !itemsBeforeSet.has(pIt) && pIt !== pGolemItem,
      )
      expect(player2OwnedItems.length).toBeGreaterThanOrEqual(10)

      // Direct SUNIT_FreeUnit113c (without 0x6FC6B7F0 running 0x6FCB7640 first).
      // Clear h2.pClient+0x170/+0x174 immediately after (matching D2Game:0x6FD0DD4F) so
      // adapter.close()'s save walk on pGame->pClientList does not dereference the freed unit.
      try {
        SUNIT_FreeUnit113c(m, pGame, pPlayer2)
      } finally {
        m.setU32((h2.pClient + 0x170) >>> 0, 0)
        m.setU32((h2.pClient + 0x174) >>> 0, 0)
      }

      // Player + corpse removed from 0x1120.
      expect(SUNIT_GetServerUnit113c(m, pGame, UNIT_PLAYER, p2Guid)).toBe(0)
      expect(SUNIT_GetServerUnit113c(m, pGame, UNIT_PLAYER, corpseGuid)).toBe(0)
      expect(collectGameHashUnits(m, pGame, 0x1120)).toEqual(playersBeforeP2)

      // Mercenary freed from 0x1320; Iron Golem summon killed/unsummoned (not left alive) & detached from bucket.
      expect(SUNIT_GetServerUnit113c(m, pGame, UNIT_MONSTER, mercGuid), 'merc freed from 0x1320').toBe(0)
      const remainingGolem = SUNIT_GetServerUnit113c(m, pGame, UNIT_MONSTER, golemGuid) >>> 0
      if (remainingGolem !== 0) {
        expect(SUNIT_IsDeadOrDying113c(m, remainingGolem), 'golem must not remain alive').not.toBe(0)
        expect((m.u32((remainingGolem + 0xc4) >>> 0) & 0x4000000) !== 0, 'golem unsummon flag').toBe(true)
        expect(m.u32((remainingGolem + 0xd0) >>> 0), 'golem detached from subparty bucket').toBe(0x0b)
      }
      expect(m.u32((pGame + 0x10f8 + (p2Bucket << 2)) >>> 0), 'pPlayer2 subparty bucket cleared').toBe(0)
      expect(m.u32((pGame + 0x10f8 + (p1Bucket << 2)) >>> 0), 'pPlayer1 subparty bucket preserved').not.toBe(0)

      // Town portal pair freed from 0x1520.
      expect(SUNIT_GetServerUnit113c(m, pGame, UNIT_OBJECT, portal1Guid), 'portal 1 freed').toBe(0)
      expect(SUNIT_GetServerUnit113c(m, pGame, UNIT_OBJECT, portal2Guid), 'portal 2 freed').toBe(0)

      // Party cleaned up (only Client 1 left -> sub-party dissolved).
      expect(PARTY_FindSubPartyById_6FCBBD00_113c(m, pGame, partyId)).toBe(0)
      expect(D2GAME_PARTY_GetPartyIdForUnit113c(m, pPlayer1, pGame) & 0xffff).toBe(0xffff)

      // Items (player + corpse + merc) and Event 3 / player events cleaned up.
      const remainingItemsAfter = new Set(collectGameHashUnits(m, pGame, 0x1720))
      for (const pOwned of player2OwnedItems) {
        expect(remainingItemsAfter.has(pOwned), `leaked item 0x${pOwned.toString(16)} in 0x1720`).toBe(false)
      }
      if (remainingGolem === 0 && pGolemItem !== 0) {
        expect(remainingItemsAfter.has(pGolemItem), 'golem item freed with golem').toBe(false)
      }
      expect(collectScheduledEvents(m, pGame, UNIT_ITEM, 3), 'replenish Event 3 timers freed').toEqual(
        itemEvent3BeforeP2,
      )
      expect(
        collectScheduledEvents(m, pGame, UNIT_PLAYER).filter((ev) => ev.pUnit === pPlayer2),
        'pPlayer2 event chain freed',
      ).toEqual([])
    } finally {
      adapter.close()
    }

    // Part B: Minimal synthetic player unit with pPlayerData === 0 stays safe (must not throw Player.cpp:0x25c).
    const mSyn = new SparseMemory113c()
    mSyn.setU32(0x6fde9e1c, 0)
    const pSynGame = mSyn.alloc(0x1e00) >>> 0
    EVENT_InitTimerQueue113c(mSyn, pSynGame)

    const pSynPlr = UNITS_Create113c(mSyn, UNIT_PLAYER, 0, 55, pSynGame)
    expect(mSyn.u32((pSynPlr + 0x14) >>> 0)).toBe(0)
    expect(mSyn.u32((pSynPlr + 0xd0) >>> 0)).toBe(0x0b)
    mSyn.setU32((pSynGame + 0x1120 + ((55 & 0x7f) << 2)) >>> 0, pSynPlr)

    const pSynInv = INVENTORY_AllocInventory113c(mSyn, 0, pSynPlr) >>> 0
    const pSynItem = UNITS_Create113c(mSyn, UNIT_ITEM, 1, 77, pSynGame)
    mSyn.setU32((pSynItem + 0x14) >>> 0, mSyn.alloc(0x80) >>> 0)
    UNITS_InitPath113c(mSyn, pSynItem, 0, 0, 0)
    mSyn.setU32((pSynGame + 0x1720 + ((77 & 0x7f) << 2)) >>> 0, pSynItem)
    INVENTORY_SetCursorItem113c(mSyn, pSynInv, pSynItem)
    expect(mSyn.u32((pSynInv + 0x20) >>> 0)).toBe(pSynItem)
    EVENT_SetEventFull113c(mSyn, pSynGame, pSynPlr, 4, 10, 0, 0, 0)

    expect(() => SUNIT_FreeUnit113c(mSyn, pSynGame, pSynPlr)).not.toThrow()
    expect(SUNIT_GetServerUnit113c(mSyn, pSynGame, UNIT_PLAYER, 55)).toBe(0)
    expect(SUNIT_GetServerUnit113c(mSyn, pSynGame, UNIT_ITEM, 77)).toBe(0)
    expect(collectScheduledEvents(mSyn, pSynGame, UNIT_PLAYER)).toEqual([])
  })

  it('adopted existingPlayer guard rewrites unbucketed +0xD0===0 to 0x0B without corrupting bucket 0, and preserves +0xD0===0 when genuinely linked in bucket 0', () => {
    const palBase = new Uint8Array(readFileSync(resolve(K9_SAVES, 'k9-mp-pal-guest.d2s')))

    const createDetachedAdoptedWorld = (): {
      readonly m: SparseMemory113c
      readonly pGame: number
      readonly pExisting: number
    } => {
      const seedAdapter = new LocalKernelD2gsAdapter113c({
        charName: 'AdoptPal',
        d2s: palBase,
        difficulty: 0,
        gameType: 3,
        mapSeed: 12345,
      })
      seedAdapter.bridge.stepFrame()
      const m = seedAdapter.bridge.m
      const pGame = seedAdapter.bridge.pGame
      const pExisting = seedAdapter.handle.getPlayerPtr()
      expect(pExisting).not.toBe(0)
      const pPlrData = UNITS_GetPlayerData113c(m, pExisting) >>> 0
      expect(pPlrData).not.toBe(0)

      // Detach client records so a snapshot-adopted bridge enters the existingPlayer adoption branch.
      m.setU32((pGame + 0x88) >>> 0, 0)
      m.setU32((pGame + 0x8c) >>> 0, 0)
      m.setU32((pPlrData + 0x9c) >>> 0, 0)
      for (let b = 0; b < 256; b++) {
        m.setU32((0x6fd307b8 + (b << 2)) >>> 0, 0)
        m.setU32((0x6fd303b8 + (b << 2)) >>> 0, 0)
      }
      return { m, pGame, pExisting }
    }

    // (a) Unbucketed adopted player with false +0xD0 === 0 is rewritten to 0x0B without touching bucket 0.
    {
      const { m, pGame, pExisting } = createDetachedAdoptedWorld()
      SUBPARTY_ClearUnitBucketList_6FD0FD40_113c(m, pGame, pExisting)
      const pOther = UNITS_Create113c(m, UNIT_PLAYER, 1, 999, pGame)
      SUBPARTY_CreatePlayerBucketHead_6FD0FED0_113c(m, pGame, pOther, 0)
      const pBucket0NodeBefore = m.u32((pGame + 0x10f8) >>> 0) >>> 0
      expect(pBucket0NodeBefore).not.toBe(0)
      expect(m.u32(pBucket0NodeBefore)).toBe(pOther)

      // Inject unbucketed false-zero dwGroupIdx hazard on pExisting.
      m.setU32((pExisting + 0xd0) >>> 0, 0)

      const bridge = new D2gsKernelBridge113c({ memory: m, pGame })
      const h1 = bridge.registerHeadlessClient(1, {
        defaultCharName: 'AdoptPal',
        defaultCharClass: 3,
        wireFormat: 'uncompressed',
      })
      bridge.feedC2SPacket(1, new Uint8Array([0x6b]))
      bridge.stepFrame()

      expect(h1.getPlayerPtr()).toBe(pExisting)
      expect(m.u32((pExisting + 0xd0) >>> 0), 'unbucketed +0xD0===0 rewritten to 0x0B').toBe(0x0b)
      expect(m.u32((pGame + 0x10f8) >>> 0), 'bucket 0 head preserved').toBe(pBucket0NodeBefore)
      expect(m.u32(pBucket0NodeBefore), 'bucket 0 still owns unrelated pOther').toBe(pOther)
      expect(m.u32((pOther + 0xd0) >>> 0), 'pOther +0xD0 untouched').toBe(0)
    }

    // (b) Adopted player genuinely linked in pGame+0x10F8[0] preserves +0xD0 === 0.
    {
      const { m, pGame, pExisting } = createDetachedAdoptedWorld()
      const pBucket0Node = m.u32((pGame + 0x10f8) >>> 0) >>> 0
      expect(pBucket0Node).not.toBe(0)
      expect(m.u32(pBucket0Node)).toBe(pExisting)
      expect(m.u32((pExisting + 0xd0) >>> 0)).toBe(0)

      const bridge = new D2gsKernelBridge113c({ memory: m, pGame })
      const h1 = bridge.registerHeadlessClient(1, {
        defaultCharName: 'AdoptPal',
        defaultCharClass: 3,
        wireFormat: 'uncompressed',
      })
      bridge.feedC2SPacket(1, new Uint8Array([0x6b]))
      bridge.stepFrame()

      expect(h1.getPlayerPtr()).toBe(pExisting)
      expect(m.u32((pExisting + 0xd0) >>> 0), 'genuinely bucketed +0xD0===0 preserved').toBe(0)
      expect(m.u32((pGame + 0x10f8) >>> 0)).toBe(pBucket0Node)
      expect(m.u32(pBucket0Node)).toBe(pExisting)
    }
  })
})
