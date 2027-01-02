/**
 * Closed-realm join path of `D2gsKernelBridge113c` (`realmHost` option).
 *
 * Ground truth is the real 1.13c `D2Game.dll` hosted as a realm server by
 * `tools/oracle/realm-probe/`; the observations these tests pin down are recorded in
 * `kb/network/d2game-realm-host-interface-113c.md` (sections 4 and 5):
 *
 * - realm game: `bGameType = 0`, callback table registered at `[0x6FD31C3C]` / `[0x6FD31C40]`;
 * - `C2S 0x68` is answered through FindPlayerToken, a rejected token gets no reply;
 * - accepted: `S2C 0x01` + `S2C 0x00`, GetDatabaseCharacter, and `S2C 0x02` only once the host
 *   has delivered the save (`#10035`) with the echoed player data;
 * - `C2S 0x6B` validates the character status (`0x6FD0BAF0`) and reports the translated wire code
 *   (`0x6FD19F68`): ladder character into a non-ladder game -> `B4 1A`, non-ladder character into
 *   a ladder game -> `B4 19`;
 * - EnterGame on the join tick, LeaveGame on removal (class / level `0` without a player unit).
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'

import { createMemoryStreamPair } from '../../src/netproto/index.ts'
import { encodeC2sChat } from '../../src/netproto/d2gs/c2s/chat.ts'
import { decode0x26ChatMessage } from '../../src/netproto/d2gs/s2c/chat.ts'
import { writeD2sChecksum } from '../../src/netproto/d2s/d2s-format.ts'
import { STATLIST_GetUnitStat113c, STATLIST_SetUnitStat113c } from '../../src/server/common/statlist.ts'
import { PLAYER_LevelUp_6FD0B090_113c } from '../../src/server/game/k2-w6b6-113c.ts'
import { getRealmKernelCallbacks113c } from '../../src/server/game/realm-callbacks-113c.ts'
import {
  D2gsKernelBridge113c,
  LocalKernelD2gsAdapter113c,
  REALM_EMPTY_GAME_INSTANT_CLOSE_MAX_FRAME,
  REALM_EMPTY_GAME_INSTANT_CLOSE_MIN_FRAME,
  REALM_EMPTY_GAME_LINGER_MS,
  REALM_JOIN_ERROR_WIRE_CODES_6FD19F68_113C,
  compareFileTime113c,
  shouldCloseEmptyRealmGame_10024_113c,
  translateJoinErrorToWire_6FD0DD59_113c,
  tryReadD2sSave113c,
  validateCharacterStatusForGame_6FD0BAF0_113c,
  validateRealmCharName_6FC4A110_113c,
  type D2gsRealmCloseGameInfo113c,
  type D2gsRealmEnterGameInfo113c,
  type D2gsRealmHost113c,
  type D2gsRealmLadderUpdateInfo113c,
  type D2gsRealmLeaveGameInfo113c,
  type D2gsRealmLevelUpInfo113c,
  type D2gsRealmSaveCharInfo113c,
  type D2gsRealmSaveUnchangedInfo113c,
  type D2gsRealmUnlockCharInfo113c,
  type DrlgBundleData113c,
  type RealmStatusCheckInput113c,
} from '../../src/server-host/index.ts'
import { encodeC2s0x68Logon, encodeC2s0x6cSaveChunks } from '../../tools/oracle/multi-client-replay.ts'
import {
  getSharedBootstrapResolver,
  type AreaBootstrapResolver,
} from '../oracle/play/play-recording-suite-helper.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const SAVES = resolve(HERE, '../fixtures/oracle/saves/k9')

const TOKEN = 0x00001234
const PLAYER_DATA = 0x50524f42
const PLAYER_INFO = { lo: 0x4d41524b, hi: 0x01d00000 } as const

function loadSave(name: string): Uint8Array {
  return new Uint8Array(readFileSync(resolve(SAVES, name)))
}

/** Returns a copy of `save` with status flag bits changed and the header checksum rewritten. */
function withStatus(save: Uint8Array, set: number, clear = 0): Uint8Array {
  const out = save.slice()
  out[0x24] = ((out[0x24]! & ~clear) | set) & 0xff
  writeD2sChecksum(out)
  return out
}

interface RealmHarness {
  readonly adapter: LocalKernelD2gsAdapter113c
  readonly gameId: number
  readonly tokenCalls: Array<{ readonly charName: string; readonly token: number; readonly gameId: number }>
  readonly charRequests: Array<{ readonly clientId: number; readonly charName: string; readonly accountName: string }>
  readonly entered: D2gsRealmEnterGameInfo113c[]
  readonly left: D2gsRealmLeaveGameInfo113c[]
  readonly packets: Map<number, Uint8Array[]>
  opcodes(clientId: number): number[]
  close(): void
}

function createRealmGame(
  resolver: AreaBootstrapResolver,
  hostSave: Uint8Array,
  hostOverrides: Partial<D2gsRealmHost113c> = {},
): RealmHarness {
  const tokenCalls: RealmHarness['tokenCalls'] = []
  const charRequests: RealmHarness['charRequests'] = []
  const entered: D2gsRealmEnterGameInfo113c[] = []
  const left: D2gsRealmLeaveGameInfo113c[] = []
  const realmHost: D2gsRealmHost113c = {
    findPlayerToken(charName, token, gameId) {
      tokenCalls.push({ charName, token, gameId })
      return token === TOKEN ? { accountName: 'acct', playerData: PLAYER_DATA } : null
    },
    getDatabaseCharacter(clientId, charName, accountName) {
      charRequests.push({ clientId, charName, accountName })
    },
    enterGame(info) {
      entered.push(info)
    },
    leaveGame(info) {
      left.push(info)
    },
    ...hostOverrides,
  }
  const adapter = new LocalKernelD2gsAdapter113c({
    charName: 'MpSorc',
    d2s: hostSave,
    difficulty: 0,
    mapSeed: 0x12345678,
    resolveAreaBootstrap: resolver,
    realmHost,
  })
  const packets = new Map<number, Uint8Array[]>()
  const unsub = adapter.bridge.onUncompressedS2CPacket((pkt) => {
    let list = packets.get(pkt.clientId)
    if (list === undefined) {
      list = []
      packets.set(pkt.clientId, list)
    }
    list.push(pkt.bytes.slice())
  })
  adapter.bridge.stepFrame()
  return {
    adapter,
    gameId: adapter.bridge.m.u16((adapter.bridge.pGame + 0x28) >>> 0),
    tokenCalls,
    charRequests,
    entered,
    left,
    packets,
    opcodes: (clientId) => (packets.get(clientId) ?? []).map((p) => p[0]!),
    close: () => {
      unsub()
      adapter.close()
    },
  }
}

function attachRealmClient(h: RealmHarness, clientId: number, charName: string, charClass: number) {
  return h.adapter.bridge.registerHeadlessClient(clientId, {
    defaultCharName: charName,
    defaultCharClass: charClass as 0 | 1 | 2 | 3 | 4 | 5 | 6,
    wireFormat: 'uncompressed',
    deferJoinTick: true,
    logonComplete: true,
  })
}

/** `C2S 0x68` .. `C2S 0x6B` for one realm client; returns the `S2C 0xB4` wire code or `null`. */
function joinRealmClient(
  h: RealmHarness,
  clientId: number,
  charName: string,
  charClass: number,
  save: Uint8Array,
  playerInfo: { readonly lo: number; readonly hi: number } = PLAYER_INFO,
): number | null {
  attachRealmClient(h, clientId, charName, charClass)
  h.adapter.bridge.feedC2SPacket(clientId, encodeC2s0x68Logon(charClass, charName, h.gameId, TOKEN))
  h.adapter.bridge.stepFrame()
  expect(h.adapter.bridge.deliverRealmCharacter(clientId, { save, playerData: PLAYER_DATA, playerInfo })).toBe(
    save.byteLength,
  )
  h.adapter.bridge.feedC2SPacket(clientId, new Uint8Array([0x6b]))
  h.adapter.bridge.stepFrame()
  h.adapter.bridge.stepFrame()
  const reject = (h.packets.get(clientId) ?? []).find((p) => p[0] === 0xb4)
  if (reject === undefined) return null
  expect(reject.byteLength).toBe(5)
  return new DataView(reject.buffer, reject.byteOffset, 5).getUint32(1, true)
}

describe('closed-realm status validation (D2Game:0x6FD0BAF0) and wire translation (0x6FD19F68)', () => {
  const base: RealmStatusCheckInput113c = {
    statusWord: 0x20,
    gameExpansion: true,
    gameLadder: false,
    gameHardcore: false,
    difficulty: 0,
    realm: true,
    playerInfo: { lo: 1, hi: 0 },
    ladderSeasonStart: { lo: 0, hi: 0 },
  }
  const check = (over: Partial<RealmStatusCheckInput113c>): number =>
    validateCharacterStatusForGame_6FD0BAF0_113c({ ...base, ...over })

  it('translates internal codes through the 27-entry table, out-of-range through index 1', () => {
    expect(REALM_JOIN_ERROR_WIRE_CODES_6FD19F68_113C.length).toBe(27)
    expect(translateJoinErrorToWire_6FD0DD59_113c(0x19)).toBe(0x1a)
    expect(translateJoinErrorToWire_6FD0DD59_113c(0x1a)).toBe(0x19)
    expect(translateJoinErrorToWire_6FD0DD59_113c(0x08)).toBe(0x18)
    expect(translateJoinErrorToWire_6FD0DD59_113c(0x09)).toBe(0x17)
    expect(translateJoinErrorToWire_6FD0DD59_113c(0x0b)).toBe(0x14)
    expect(translateJoinErrorToWire_6FD0DD59_113c(0x1b)).toBe(0x0e)
    expect(translateJoinErrorToWire_6FD0DD59_113c(-1)).toBe(0x0e)
  })

  it('compares FILETIME values as unsigned 64-bit integers', () => {
    expect(compareFileTime113c({ lo: 0, hi: 0x80000000 }, { lo: 0xffffffff, hi: 0x7fffffff })).toBe(1)
    expect(compareFileTime113c({ lo: 0x80000000, hi: 1 }, { lo: 0x7fffffff, hi: 1 })).toBe(1)
    expect(compareFileTime113c({ lo: 5, hi: 1 }, { lo: 5, hi: 1 })).toBe(0)
    expect(compareFileTime113c({ lo: 5, hi: 0 }, { lo: 4, hi: 1 })).toBe(-1)
  })

  it('checks expansion, ladder, hardcore and difficulty progression in the binary order', () => {
    expect(check({})).toBe(0)
    expect(check({ gameExpansion: false })).toBe(0x08)
    expect(check({ statusWord: 0x00 })).toBe(0x09)
    // Ladder (realm only): a ladder flag counts only when the player info is later than the season start.
    expect(check({ statusWord: 0x60 })).toBe(0x19)
    expect(check({ statusWord: 0x60, gameLadder: true })).toBe(0)
    expect(check({ gameLadder: true })).toBe(0x1a)
    expect(check({ statusWord: 0x60, gameLadder: true, playerInfo: { lo: 0, hi: 0 } })).toBe(0x1a)
    expect(check({ statusWord: 0x60, playerInfo: { lo: 0, hi: 0 } })).toBe(0)
    expect(check({ statusWord: 0x60, realm: false })).toBe(0)
    expect(check({ gameLadder: true, realm: false })).toBe(0)
    // Expansion mismatch is reported before the ladder mismatch.
    expect(check({ statusWord: 0x40, gameLadder: false })).toBe(0x09)
    // Hardcore.
    expect(check({ statusWord: 0x2c, gameHardcore: true })).toBe(0x0a)
    expect(check({ statusWord: 0x24 })).toBe(0x0b)
    expect(check({ statusWord: 0x24, gameHardcore: true })).toBe(0)
    expect(check({ gameHardcore: true })).toBe(0x0c)
    // Difficulty progression (bits 8..12): expansion needs 5 / 10, classic 4 / 8.
    expect(check({ difficulty: 1, statusWord: 0x0420 })).toBe(0x0d)
    expect(check({ difficulty: 1, statusWord: 0x0520 })).toBe(0)
    expect(check({ difficulty: 2, statusWord: 0x0920 })).toBe(0x0e)
    expect(check({ difficulty: 2, statusWord: 0x0a20 })).toBe(0)
    expect(check({ difficulty: 1, statusWord: 0x0300, gameExpansion: false })).toBe(0x0d)
    expect(check({ difficulty: 1, statusWord: 0x0400, gameExpansion: false })).toBe(0)
    expect(check({ difficulty: 2, statusWord: 0x0700, gameExpansion: false })).toBe(0x0e)
    expect(check({ difficulty: 2, statusWord: 0x0800, gameExpansion: false })).toBe(0)
  })
})

describe('closed-realm join through D2gsKernelBridge113c', () => {
  let resolver: AreaBootstrapResolver
  let hostSave: Uint8Array
  let palSave: Uint8Array

  beforeAll(async () => {
    resolver = await getSharedBootstrapResolver()
    hostSave = loadSave('k9-mp-sorc-host.d2s')
    palSave = loadSave('k9-mp-pal-guest.d2s')
  })

  it('creates a realm game: bGameType 0 with a registered callback table', () => {
    const h = createRealmGame(resolver, hostSave)
    try {
      const m = h.adapter.bridge.m
      expect(m.u8((h.adapter.bridge.pGame + 0x6a) >>> 0)).toBe(0)
      expect(m.u32(0x6fd31c3c)).not.toBe(0)
      expect(m.u32(0x6fd31c40)).toBe(1)
      expect(() => new LocalKernelD2gsAdapter113c({
        charName: 'MpSorc',
        d2s: hostSave,
        gameType: 2,
        resolveAreaBootstrap: resolver,
        realmHost: { findPlayerToken: () => null, getDatabaseCharacter: () => {} },
      })).toThrow(/realmHost requires gameType 0/)
    } finally {
      h.close()
    }
  })

  it('token -> S2C 01 00 -> host save -> S2C 02 -> C2S 6B -> EnterGame -> C2S 69 -> LeaveGame', () => {
    const h = createRealmGame(resolver, hostSave)
    try {
      const bridge = h.adapter.bridge
      const m = bridge.m
      const handle = attachRealmClient(h, 2, 'MpPal', 3)
      bridge.feedC2SPacket(2, encodeC2s0x68Logon(3, 'MpPal', h.gameId, TOKEN))
      bridge.stepFrame()

      expect(h.tokenCalls).toEqual([{ charName: 'MpPal', token: TOKEN, gameId: h.gameId }])
      expect(h.charRequests).toEqual([{ clientId: 2, charName: 'MpPal', accountName: 'acct' }])
      // Attached, but no `S2C 0x02` before the host has answered.
      expect(h.opcodes(2)).toEqual([0x01, 0x00])
      expect(m.u32((handle.pClient + 0x60) >>> 0)).toBe(PLAYER_DATA)
      expect(m.u32((handle.pClient + 0x178) >>> 0)).toBe(1)
      expect(String.fromCharCode(...[0, 1, 2, 3].map((i) => m.u8((handle.pClient + 0x1d + i) >>> 0)))).toBe('acct')

      // `C2S 0x6B` before the save: rejected like a missing upload, so use a fresh client for the
      // happy path and only check here that nothing is loaded while the host has not answered.
      expect(handle.getPlayerPtr()).toBe(0)

      expect(bridge.deliverRealmCharacter(2, { save: palSave, playerData: PLAYER_DATA, playerInfo: PLAYER_INFO })).toBe(
        palSave.byteLength,
      )
      expect(h.opcodes(2)).toEqual([0x01, 0x00, 0x02])
      expect(m.u32((handle.pClient + 0x190) >>> 0)).toBe(PLAYER_INFO.lo)
      expect(m.u32((handle.pClient + 0x194) >>> 0)).toBe(PLAYER_INFO.hi)
      // A second delivery is not expected by the engine and is ignored.
      expect(bridge.deliverRealmCharacter(2, { save: palSave, playerData: PLAYER_DATA, playerInfo: PLAYER_INFO })).toBe(0)

      expect(h.entered).toEqual([])
      bridge.feedC2SPacket(2, new Uint8Array([0x6b]))
      bridge.stepFrame()
      bridge.stepFrame()
      const pPlayer = handle.getPlayerPtr()
      expect(pPlayer).not.toBe(0)
      expect(m.u32((pPlayer + 0x04) >>> 0)).toBe(3)
      expect(h.opcodes(2)).not.toContain(0xb4)
      // Own player assignment. The packet order of this join stream is NOT compared with the
      // realm-probe recording: that one is the first player entering an empty game, while this
      // bridge always has the adapter's local player in the game already.
      expect(h.opcodes(2)).toContain(0x59)
      expect(h.entered.length).toBe(1)
      expect(h.entered[0]).toMatchObject({ gameId: h.gameId, charName: 'MpPal', charClass: 3 })
      expect(h.entered[0]!.level).toBeGreaterThan(0)
      expect(h.entered[0]!.status & 0x20).toBe(0x20)
      // Closed-realm (`0x6FC76220`): save buffer is KEPT after load so `0x6FC74000` can detect `SaveUnchanged (+0x38)`.
      expect(m.u32((handle.pClient + 0x17c) >>> 0)).not.toBe(0)

      expect(h.left).toEqual([])
      bridge.feedC2SPacket(2, new Uint8Array([0x69]))
      bridge.stepFrame()
      expect(h.left.length).toBe(1)
      expect(h.left[0]).toMatchObject({
        gameId: h.gameId,
        clientId: 2,
        charName: 'MpPal',
        accountName: 'acct',
        charClass: 3,
        level: h.entered[0]!.level,
        playerData: PLAYER_DATA,
        locked: true,
        playerInfo: PLAYER_INFO,
      })
      expect(h.opcodes(2)).toContain(0x06)
      bridge.stepFrame()
      expect(h.left.length).toBe(1)
    } finally {
      h.close()
    }
  })

  it('gives no reply when FindPlayerToken refuses, the game id is wrong, or the name is taken', () => {
    const h = createRealmGame(resolver, hostSave)
    try {
      const bridge = h.adapter.bridge
      attachRealmClient(h, 2, 'BadTok', 3)
      bridge.feedC2SPacket(2, encodeC2s0x68Logon(3, 'BadTok', h.gameId, 0x9999))
      bridge.stepFrame()
      expect(h.tokenCalls.length).toBe(1)
      expect(h.charRequests).toEqual([])
      expect(h.opcodes(2)).toEqual([])
      bridge.feedC2SPacket(2, new Uint8Array([0x6b]))
      bridge.stepFrame()
      expect(h.opcodes(2)).toEqual([])
      expect(bridge.deliverRealmCharacter(2, { save: palSave, playerData: PLAYER_DATA, playerInfo: PLAYER_INFO })).toBe(0)

      attachRealmClient(h, 3, 'WrongGame', 3)
      bridge.feedC2SPacket(3, encodeC2s0x68Logon(3, 'WrongGame', (h.gameId + 1) & 0xffff, TOKEN))
      bridge.stepFrame()
      expect(h.tokenCalls.length).toBe(1)
      expect(h.opcodes(3)).toEqual([])

      // Name already present in the game (case-insensitive name hash): the host is not asked.
      attachRealmClient(h, 4, 'Twin', 3)
      bridge.feedC2SPacket(4, encodeC2s0x68Logon(3, 'mpsorc', h.gameId, TOKEN))
      bridge.stepFrame()
      expect(h.tokenCalls.length).toBe(1)
      expect(h.opcodes(4)).toEqual([])
      expect(h.left).toEqual([])
    } finally {
      h.close()
    }
  })

  it('drops the client when the host rejects it or does not echo the player data', () => {
    const h = createRealmGame(resolver, hostSave)
    try {
      const bridge = h.adapter.bridge
      const a = attachRealmClient(h, 2, 'NoEcho', 3)
      bridge.feedC2SPacket(2, encodeC2s0x68Logon(3, 'NoEcho', h.gameId, TOKEN))
      bridge.stepFrame()
      expect(bridge.deliverRealmCharacter(2, { save: palSave, playerData: 0, playerInfo: PLAYER_INFO })).toBe(0)
      expect(h.opcodes(2)).toEqual([0x01, 0x00])
      expect(bridge.isClientLinkedInGame(a.pClient)).toBe(false)
      expect(h.left.length).toBe(1)
      // No player unit yet: class, level, experience and status are reported as 0 (`0x6FC6BCB5`).
      expect(h.left[0]).toMatchObject({ clientId: 2, charName: 'NoEcho', charClass: 0, level: 0, experience: 0, status: 0, locked: true })

      const b = attachRealmClient(h, 3, 'Refused', 3)
      bridge.feedC2SPacket(3, encodeC2s0x68Logon(3, 'Refused', h.gameId, TOKEN))
      bridge.stepFrame()
      expect(bridge.deliverRealmCharacter(3, { save: null, playerData: PLAYER_DATA, playerInfo: PLAYER_INFO })).toBe(0)
      expect(h.opcodes(3)).toEqual([0x01, 0x00])
      expect(bridge.isClientLinkedInGame(b.pClient)).toBe(false)
      expect(h.left.length).toBe(2)
      expect(h.left[1]).toMatchObject({ clientId: 3, charName: 'Refused', charClass: 0 })
      expect(h.entered).toEqual([])
    } finally {
      h.close()
    }
  })

  it('rejects status mismatches on C2S 6B with the translated wire code', () => {
    // Non-ladder expansion softcore game.
    const h = createRealmGame(resolver, hostSave)
    try {
      expect(hostSave[0x24]! & 0x64).toBe(0x20)
      expect(palSave[0x24]! & 0x64).toBe(0x20)
      // Ladder character into a non-ladder game: internal 0x19 -> wire 0x1A.
      expect(joinRealmClient(h, 2, 'LadPal', 3, withStatus(palSave, 0x40))).toBe(0x1a)
      // Classic character into an expansion game: internal 0x09 -> wire 0x17.
      expect(joinRealmClient(h, 3, 'ClsPal', 3, withStatus(palSave, 0, 0x20))).toBe(0x17)
      // Hardcore character into a softcore game: internal 0x0B -> wire 0x14.
      expect(joinRealmClient(h, 4, 'HcPal', 3, withStatus(palSave, 0x04))).toBe(0x14)
      // A ladder flag that predates the season start is treated as non-ladder: accepted here.
      expect(joinRealmClient(h, 5, 'OldLad', 3, withStatus(palSave, 0x40), { lo: 0, hi: 0 })).toBeNull()
      expect(h.entered.map((e) => e.charName)).toEqual(['OldLad'])
      expect(h.left.map((l) => l.charName)).toEqual(['LadPal', 'ClsPal', 'HcPal'])
      for (const l of h.left) {
        expect(l.charClass).toBe(0)
      }
    } finally {
      h.close()
    }
  })

  it('applies the ladder rule in a ladder game, with the season start supplied by the host', () => {
    const season = { lo: 0, hi: 0x01c00000 }
    const h = createRealmGame(resolver, withStatus(hostSave, 0x40), { getLadderSeasonStart: () => season })
    try {
      expect(h.adapter.bridge.m.u32((h.adapter.bridge.pGame + 0x74) >>> 0)).toBe(1)
      // Non-ladder character into a ladder game: internal 0x1A -> wire 0x19.
      expect(joinRealmClient(h, 2, 'PlainPal', 3, palSave)).toBe(0x19)
      // Ladder character created before the season start: demoted, same rejection.
      expect(joinRealmClient(h, 3, 'StalePal', 3, withStatus(palSave, 0x40), { lo: 0, hi: 0x01b00000 })).toBe(0x19)
      // Ladder character of the current season: accepted.
      expect(joinRealmClient(h, 4, 'LadPal', 3, withStatus(palSave, 0x40), PLAYER_INFO)).toBeNull()
      expect(h.entered.map((e) => e.charName)).toEqual(['LadPal'])
      expect(h.entered[0]!.status & 0x40).toBe(0x40)
    } finally {
      h.close()
    }
  })
})

describe('closed-realm character name validation (D2Game:0x6FC4A110) and empty-game rule (#10024)', () => {
  it('enforces exact 0x6FC4A110 charset, separator position/count, and length rules', () => {
    expect(validateRealmCharName_6FC4A110_113c('A')).toBe(true)
    expect(validateRealmCharName_6FC4A110_113c('Abcdefghijklmno')).toBe(true) // 15 chars
    expect(validateRealmCharName_6FC4A110_113c("O'Neill")).toBe(true)
    expect(validateRealmCharName_6FC4A110_113c('Dark-Knight')).toBe(true)
    expect(validateRealmCharName_6FC4A110_113c('Iron_Maiden')).toBe(true)
    expect(validateRealmCharName_6FC4A110_113c('a-b')).toBe(true)

    // Length bounds
    expect(validateRealmCharName_6FC4A110_113c('')).toBe(false)
    expect(validateRealmCharName_6FC4A110_113c('Abcdefghijklmnop')).toBe(false) // 16 chars
    expect(validateRealmCharName_6FC4A110_113c('Abcd', 5)).toBe(true)
    expect(validateRealmCharName_6FC4A110_113c('Abcde', 5)).toBe(false)
    expect(validateRealmCharName_6FC4A110_113c('A', 1)).toBe(false)
    expect(validateRealmCharName_6FC4A110_113c('A', 0)).toBe(false)

    // Separators: never first, never last, at most one
    expect(validateRealmCharName_6FC4A110_113c('-Hero')).toBe(false)
    expect(validateRealmCharName_6FC4A110_113c('_Hero')).toBe(false)
    expect(validateRealmCharName_6FC4A110_113c("'Hero")).toBe(false)
    expect(validateRealmCharName_6FC4A110_113c('Hero-')).toBe(false)
    expect(validateRealmCharName_6FC4A110_113c('Hero_')).toBe(false)
    expect(validateRealmCharName_6FC4A110_113c("Hero'")).toBe(false)
    expect(validateRealmCharName_6FC4A110_113c('A-B-C')).toBe(false)
    expect(validateRealmCharName_6FC4A110_113c('A-B_C')).toBe(false)
    expect(validateRealmCharName_6FC4A110_113c("A'B_C")).toBe(false)
    expect(validateRealmCharName_6FC4A110_113c('A--B')).toBe(false)

    // Digits, spaces, other punctuation, NUL, and high bytes rejected
    expect(validateRealmCharName_6FC4A110_113c('Hero1')).toBe(false)
    expect(validateRealmCharName_6FC4A110_113c('123')).toBe(false)
    expect(validateRealmCharName_6FC4A110_113c('Dark Knight')).toBe(false)
    expect(validateRealmCharName_6FC4A110_113c('Hero.Name')).toBe(false)
    expect(validateRealmCharName_6FC4A110_113c('Hero!x')).toBe(false)
    expect(validateRealmCharName_6FC4A110_113c('Ab\0c')).toBe(false)
    expect(validateRealmCharName_6FC4A110_113c('H\u00e9ro')).toBe(false)
    expect(validateRealmCharName_6FC4A110_113c('\u6d4b\u8bd5')).toBe(false)
  })

  it('implements D2Game.#10024 empty-game 1500/7500 frame window and 300s linger rule', () => {
    expect(REALM_EMPTY_GAME_LINGER_MS).toBe(300_000)
    expect(REALM_EMPTY_GAME_INSTANT_CLOSE_MIN_FRAME).toBe(1500)
    expect(REALM_EMPTY_GAME_INSTANT_CLOSE_MAX_FRAME).toBe(7500)

    // Non-empty resets emptySinceMs to 0 and never closes.
    expect(shouldCloseEmptyRealmGame_10024_113c(1, 3000, 1000, 500_000)).toEqual({
      close: false,
      nextEmptySinceMs: 0,
    })

    // Frame <= 1500: lingers up to 300_000 ms inclusive, closes strictly above 300_000 ms.
    expect(shouldCloseEmptyRealmGame_10024_113c(0, 0, 0, 1000)).toEqual({
      close: false,
      nextEmptySinceMs: 1000,
    })
    expect(shouldCloseEmptyRealmGame_10024_113c(0, 1500, 1000, 301_000)).toEqual({
      close: false,
      nextEmptySinceMs: 1000,
    })
    expect(shouldCloseEmptyRealmGame_10024_113c(0, 1500, 1000, 301_001)).toEqual({
      close: true,
      nextEmptySinceMs: 1000,
    })

    // 1500 < dwGameFrame < 7500: instant close even at 0 ms elapsed.
    expect(shouldCloseEmptyRealmGame_10024_113c(0, 1501, 0, 2000)).toEqual({
      close: true,
      nextEmptySinceMs: 2000,
    })
    expect(shouldCloseEmptyRealmGame_10024_113c(0, 7499, 2000, 2000)).toEqual({
      close: true,
      nextEmptySinceMs: 2000,
    })

    // Frame >= 7500: lingers up to 300_000 ms again.
    expect(shouldCloseEmptyRealmGame_10024_113c(0, 7500, 5000, 305_000)).toEqual({
      close: false,
      nextEmptySinceMs: 5000,
    })
    expect(shouldCloseEmptyRealmGame_10024_113c(0, 7500, 5000, 305_001)).toEqual({
      close: true,
      nextEmptySinceMs: 5000,
    })

    // 32-bit GetTickCount() wraparound.
    expect(shouldCloseEmptyRealmGame_10024_113c(0, 100, 0xffff0000, 0x00050000)).toEqual({
      close: true,
      nextEmptySinceMs: 0xffff0000,
    })
  })
})

describe('empty realm game (#10044), kernel callbacks, kick (#10003), endGame (#10006), saveAll, chat & lifetime', () => {
  let resolver: AreaBootstrapResolver
  let drlgBundleData: DrlgBundleData113c
  let sorcSave: Uint8Array
  let palSave: Uint8Array

  beforeAll(async () => {
    resolver = await getSharedBootstrapResolver()
    const resolved = resolver({ act: 0, areaId: 1, difficulty: 0, mapSeed: 0x12345678 })
    if (resolved?.drlgBundleData === undefined) {
      throw new Error('Expected drlgBundleData from shared bootstrap resolver')
    }
    drlgBundleData = resolved.drlgBundleData
    sorcSave = loadSave('k9-mp-sorc-host.d2s')
    palSave = loadSave('k9-mp-pal-guest.d2s')
  })

  interface EmptyRealmHarness {
    readonly bridge: D2gsKernelBridge113c
    readonly setGameDataCalls: number[]
    readonly tokenCalls: Array<{ readonly charName: string; readonly token: number; readonly gameId: number }>
    readonly charRequests: Array<{ readonly clientId: number; readonly charName: string; readonly accountName: string }>
    readonly saves: D2gsRealmSaveCharInfo113c[]
    readonly unchanged: D2gsRealmSaveUnchangedInfo113c[]
    readonly unlocks: D2gsRealmUnlockCharInfo113c[]
    readonly ladderUpdates: D2gsRealmLadderUpdateInfo113c[]
    readonly levelUps: D2gsRealmLevelUpInfo113c[]
    readonly entered: D2gsRealmEnterGameInfo113c[]
    readonly left: D2gsRealmLeaveGameInfo113c[]
    readonly closedGames: D2gsRealmCloseGameInfo113c[]
    readonly packets: Map<number, Uint8Array[]>
    opcodes(clientId: number): number[]
    enterClient(
      clientId: number,
      charName: string,
      charClass: 0 | 1 | 2 | 3 | 4 | 5 | 6,
      save: Uint8Array,
      playerInfo?: { readonly lo: number; readonly hi: number },
    ): ReturnType<D2gsKernelBridge113c['registerHeadlessClient']>
  }

  function createEmptyRealmHarness(opts: {
    readonly gameId?: number
    readonly gameName?: string
    readonly gamePassword?: string
    readonly gameDescription?: string
    readonly expansion?: boolean
    readonly ladder?: boolean
    readonly hardcore?: boolean
    readonly difficulty?: 0 | 1 | 2
    readonly gameDataValue?: number
    readonly maxRealmClients?: number
    readonly shouldFailRealmClientAlloc?: (clientId: number, charName: string, accountName: string) => boolean
    readonly accountsByChar?: Readonly<Record<string, string>>
  } = {}): EmptyRealmHarness {
    const setGameDataCalls: number[] = []
    const tokenCalls: EmptyRealmHarness['tokenCalls'] = []
    const charRequests: EmptyRealmHarness['charRequests'] = []
    const saves: D2gsRealmSaveCharInfo113c[] = []
    const unchanged: D2gsRealmSaveUnchangedInfo113c[] = []
    const unlocks: D2gsRealmUnlockCharInfo113c[] = []
    const ladderUpdates: D2gsRealmLadderUpdateInfo113c[] = []
    const levelUps: D2gsRealmLevelUpInfo113c[] = []
    const entered: D2gsRealmEnterGameInfo113c[] = []
    const left: D2gsRealmLeaveGameInfo113c[] = []
    const closedGames: D2gsRealmCloseGameInfo113c[] = []
    const gameDataValue = opts.gameDataValue ?? 0x47444154
    const realmHost: D2gsRealmHost113c = {
      setGameData() {
        setGameDataCalls.push(gameDataValue)
        return gameDataValue
      },
      findPlayerToken(charName, token, gameId) {
        tokenCalls.push({ charName, token, gameId })
        if (token !== TOKEN) return null
        const accountName = opts.accountsByChar?.[charName] ?? `Acct_${charName.slice(0, 8)}`
        return { accountName, playerData: PLAYER_DATA }
      },
      getDatabaseCharacter(clientId, charName, accountName) {
        charRequests.push({ clientId, charName, accountName })
      },
      saveDatabaseCharacter(info) {
        saves.push(info)
      },
      saveUnchanged(info) {
        unchanged.push(info)
      },
      unlockDatabaseCharacter(info) {
        unlocks.push(info)
      },
      updateCharacterLadder(info) {
        ladderUpdates.push(info)
      },
      updateGameInformation(info) {
        levelUps.push(info)
      },
      enterGame(info) {
        entered.push(info)
      },
      leaveGame(info) {
        left.push(info)
      },
      closeGame(info) {
        closedGames.push(info)
      },
    }
    const bridge = D2gsKernelBridge113c.createEmptyRealmGame({
      realmHost,
      drlgBundleData,
      initSeed: 0x12345678,
      gameId: opts.gameId ?? 7,
      gameName: opts.gameName ?? 'RealmGame',
      gamePassword: opts.gamePassword ?? 'secret',
      gameDescription: opts.gameDescription ?? 'closed realm test',
      expansion: opts.expansion ?? true,
      ladder: opts.ladder ?? false,
      hardcore: opts.hardcore ?? false,
      difficulty: opts.difficulty ?? 0,
      maxRealmClients: opts.maxRealmClients,
      shouldFailRealmClientAlloc: opts.shouldFailRealmClientAlloc,
    })
    const packets = new Map<number, Uint8Array[]>()
    bridge.onUncompressedS2CPacket((pkt) => {
      let list = packets.get(pkt.clientId)
      if (list === undefined) {
        list = []
        packets.set(pkt.clientId, list)
      }
      list.push(pkt.bytes.slice())
    })
    return {
      bridge,
      setGameDataCalls,
      tokenCalls,
      charRequests,
      saves,
      unchanged,
      unlocks,
      ladderUpdates,
      levelUps,
      entered,
      left,
      closedGames,
      packets,
      opcodes: (clientId) => (packets.get(clientId) ?? []).map((p) => p[0]!),
      enterClient(clientId, charName, charClass, save, playerInfo = PLAYER_INFO) {
        const handle = bridge.registerHeadlessClient(clientId, {
          defaultCharName: charName,
          defaultCharClass: charClass,
          wireFormat: 'uncompressed',
          logonComplete: true,
        })
        const gameId = bridge.m.u16((bridge.pGame + 0x28) >>> 0)
        bridge.feedC2SPacket(clientId, encodeC2s0x68Logon(charClass, charName, gameId, TOKEN))
        bridge.stepFrame()
        expect(bridge.deliverRealmCharacter(clientId, { save, playerData: PLAYER_DATA, playerInfo })).toBe(
          save.byteLength,
        )
        bridge.feedC2SPacket(clientId, new Uint8Array([0x6b]))
        bridge.stepFrame()
        return handle
      },
    }
  }

  function encodeDropGoldPacket(unitId: number, amount: number): Uint8Array {
    const pkt = new Uint8Array(9)
    pkt[0] = 0x50
    const dv = new DataView(pkt.buffer)
    dv.setUint32(1, unitId >>> 0, true)
    dv.setUint32(5, amount >>> 0, true)
    return pkt
  }

  it('constructs empty realm game (#10044) with setGameData, lazy Act allocation, and zero frame-0 spurious save', () => {
    expect(() => new D2gsKernelBridge113c({ emptyRealmGame: true })).toThrow(
      /emptyRealmGame requires realmHost/,
    )

    const h = createEmptyRealmHarness({
      gameId: 42,
      gameName: 'BaalRun',
      gamePassword: 'pw',
      gameDescription: 'hell runs',
      expansion: true,
      ladder: true,
      hardcore: true,
      difficulty: 2,
      gameDataValue: 0xdeadbeef,
    })
    const m = h.bridge.m
    const pg = h.bridge.pGame
    expect(h.setGameDataCalls).toEqual([0xdeadbeef])
    expect(m.u32((pg + 0x20) >>> 0)).toBe(0xdeadbeef)
    expect(m.u16((pg + 0x28) >>> 0)).toBe(42)
    expect(m.u8((pg + 0x6a) >>> 0)).toBe(0)
    expect([m.u8((pg + 0x6b) >>> 0), m.u8((pg + 0x6c) >>> 0), m.u8((pg + 0x6e) >>> 0)]).toEqual([
      0x11, 0x22, 0x33,
    ])
    expect(m.u8((pg + 0x6d) >>> 0)).toBe(2)
    expect(m.u32((pg + 0x70) >>> 0)).toBe(1)
    expect(m.u32((pg + 0x74) >>> 0)).toBe(1)
    expect(m.u16((pg + 0x78) >>> 0)).toBe(0x65)
    expect(m.u32((pg + 0x8c) >>> 0)).toBe(0)
    expect(m.u32((pg + 0x90) >>> 0)).toBe(0)
    expect(m.u32((pg + 0xa8) >>> 0)).toBe(0)
    expect(m.u32((pg + 0x1dc0) >>> 0)).toBe(0)
    expect(m.u32(0x6fd2d8bc)).toBe(1)
    expect(m.u32(0x6fd31c3c)).not.toBe(0)
    expect(m.u32(0x6fd31c40)).toBe(1)
    const pArena = m.u32((pg + 0x1d28) >>> 0) >>> 0
    expect(m.u32((pArena + 0x08) >>> 0)).toBe(0x00302804)
    expect(h.bridge.getAdoptedClientIds()).toEqual([])
    // Lazy Act allocation: no Acts allocated prior to first player join.
    for (let act = 0; act < 5; act++) {
      expect(m.u32((pg + 0xbc + act * 4) >>> 0)).toBe(0)
    }

    // First player joins at frame 0 in a separate Normal NL game: zero frame-0 spurious periodic save!
    const hJoin = createEmptyRealmHarness({ gameId: 5, accountsByChar: { MpSorc: 'TestAcct' } })
    expect(hJoin.bridge.frame).toBe(0)
    const handle = hJoin.enterClient(1, 'MpSorc', 1, sorcSave)
    expect(handle.getPlayerPtr()).not.toBe(0)
    expect(hJoin.bridge.m.u32((hJoin.bridge.pGame + 0xbc) >>> 0)).not.toBe(0)
    expect(hJoin.entered.length).toBe(1)
    expect(hJoin.entered[0]).toMatchObject({ gameId: 5, charName: 'MpSorc', charClass: 1 })
    expect(hJoin.saves).toEqual([])
    expect(hJoin.unchanged).toEqual([])
    h.bridge.endGame()
    hJoin.bridge.endGame()
  })

  it('rejects invalid realm names in C2S 0x68 before FindPlayerToken and fires UnlockDatabaseCharacter (+0x20) on alloc failure', () => {
    const h = createEmptyRealmHarness({
      gameDataValue: 0x11223344,
      maxRealmClients: 1,
      accountsByChar: { MpSorc: 'AcctOne', MpPal: 'AcctTwo' },
    })
    const gameId = h.bridge.m.u16((h.bridge.pGame + 0x28) >>> 0)

    // Invalid names rejected before FindPlayerToken.
    for (const [cid, badName] of [
      [10, 'Hero1'],
      [11, '-LeadDash'],
      [12, 'Two-Dash-X'],
    ] as const) {
      h.bridge.registerHeadlessClient(cid, {
        defaultCharName: 'Temp',
        defaultCharClass: 1,
        wireFormat: 'uncompressed',
        logonComplete: true,
      })
      h.bridge.feedC2SPacket(cid, encodeC2s0x68Logon(1, badName, gameId, TOKEN))
      h.bridge.stepFrame()
      expect(h.opcodes(cid)).toEqual([])
    }
    expect(h.tokenCalls).toEqual([])
    expect(h.unlocks).toEqual([])

    // First valid client enters and fills maxRealmClients = 1.
    h.enterClient(1, 'MpSorc', 1, sorcSave)
    expect(h.bridge.m.u32((h.bridge.pGame + 0x8c) >>> 0)).toBe(4) // 3 pre-attached state-0 + 1 active

    // Second client passes FindPlayerToken, hits capacity limit -> UnlockDatabaseCharacter + Queue-0 B0!
    h.bridge.registerHeadlessClient(2, {
      defaultCharName: 'MpPal',
      defaultCharClass: 3,
      wireFormat: 'uncompressed',
      logonComplete: true,
    })
    h.bridge.feedC2SPacket(2, encodeC2s0x68Logon(3, 'MpPal', gameId, TOKEN))
    h.bridge.stepFrame()

    expect(h.unlocks).toEqual([{ gameData: 0x11223344, charName: 'MpPal', accountName: 'AcctTwo' }])
    expect(h.opcodes(2)).toEqual([0xb0])
    expect(h.charRequests.map((r) => r.charName)).toEqual(['MpSorc'])
    expect(h.left).toEqual([])

    // Also test explicit shouldFailRealmClientAlloc seam on an empty game.
    const hSeam = createEmptyRealmHarness({
      gameDataValue: 0x55667788,
      accountsByChar: { MpPal: 'AcctSeam' },
      shouldFailRealmClientAlloc: (_cid, name) => name === 'MpPal',
    })
    const seamGameId = hSeam.bridge.m.u16((hSeam.bridge.pGame + 0x28) >>> 0)
    hSeam.bridge.registerHeadlessClient(1, {
      defaultCharName: 'MpPal',
      defaultCharClass: 3,
      wireFormat: 'uncompressed',
      logonComplete: true,
    })
    hSeam.bridge.feedC2SPacket(1, encodeC2s0x68Logon(3, 'MpPal', seamGameId, TOKEN))
    hSeam.bridge.stepFrame()
    expect(hSeam.unlocks).toEqual([{ gameData: 0x55667788, charName: 'MpPal', accountName: 'AcctSeam' }])
    expect(hSeam.opcodes(1)).toEqual([0xb0])
    expect(hSeam.bridge.m.u32((hSeam.bridge.pGame + 0x8c) >>> 0)).toBe(0)
    h.bridge.endGame()
    hSeam.bridge.endGame()
  })

  it('routes C2S 0x69 unchanged vs modified saves through SaveUnchanged (+0x38) vs SaveDatabaseCharacter (+0x0C) with B0 05 06 wire order', () => {
    // 1. Unchanged leave: SaveUnchanged (+0x38), zero SaveDatabaseCharacter (+0x0C).
    const hUnchanged = createEmptyRealmHarness({ accountsByChar: { MpSorc: 'AcctU' } })
    const beforeFreeCounts: number[] = []
    hUnchanged.bridge.onBeforeClientFree((cid) => beforeFreeCounts.push(cid))
    hUnchanged.enterClient(1, 'MpSorc', 1, sorcSave)
    hUnchanged.bridge.feedC2SPacket(1, new Uint8Array([0x69]))
    hUnchanged.bridge.stepFrame()

    expect(hUnchanged.opcodes(1).slice(-3)).toEqual([0xb0, 0x05, 0x06])
    expect(hUnchanged.saves).toEqual([])
    expect(hUnchanged.unchanged.length).toBe(1)
    expect(hUnchanged.unchanged[0]).toMatchObject({ charName: 'MpSorc', accountName: 'AcctU' })
    expect(hUnchanged.left.length).toBe(1)
    expect(hUnchanged.left[0]).toMatchObject({
      clientId: 1,
      charName: 'MpSorc',
      accountName: 'AcctU',
      charClass: 1,
      playerData: PLAYER_DATA,
      locked: true,
    })
    // Double-unlink / double-hook guard: beforeClientFree fires once, nClients == 0 (never 0xFFFFFFFF).
    expect(beforeFreeCounts).toEqual([1])
    expect(hUnchanged.bridge.m.u32((hUnchanged.bridge.pGame + 0x8c) >>> 0)).toBe(0)
    hUnchanged.bridge.endGame()

    // 2. Modified leave (drop 1 gold): SaveDatabaseCharacter (+0x0C) with 2B length prefix + valid .d2s, plus 0x5A type 3 to remaining client.
    const hMod = createEmptyRealmHarness({ accountsByChar: { MpSorc: 'AcctOne', MpPal: 'AcctTwo' } })
    const sorcHandle = hMod.enterClient(1, 'MpSorc', 1, sorcSave)
    hMod.enterClient(2, 'MpPal', 3, palSave)
    const beforeGold = tryReadD2sSave113c(sorcSave, hMod.bridge.tables)
    expect(beforeGold.ok).toBe(true)
    const initGold = beforeGold.ok ? beforeGold.save.attributes.gold : 0
    expect(initGold).toBeGreaterThan(0)

    hMod.bridge.feedC2SPacket(1, encodeDropGoldPacket(sorcHandle.getPlayerUnitId(), 1))
    hMod.bridge.stepFrame()
    hMod.bridge.feedC2SPacket(1, new Uint8Array([0x69]))
    hMod.bridge.stepFrame()

    expect(hMod.opcodes(1).slice(-3)).toEqual([0xb0, 0x05, 0x06])
    expect(hMod.saves.length).toBe(1)
    const saved = hMod.saves[0]!
    expect(saved.charName).toBe('MpSorc')
    expect(saved.accountName).toBe('AcctOne')
    expect(saved.playerData).toBe(PLAYER_DATA)
    expect(saved.prefixedBytes.byteLength).toBe(saved.d2sBytes.byteLength + 2)
    const prefixLen = (saved.prefixedBytes[0]! | (saved.prefixedBytes[1]! << 8)) & 0xffff
    expect(prefixLen).toBe(saved.prefixedBytes.byteLength)
    expect([saved.d2sBytes[0], saved.d2sBytes[1], saved.d2sBytes[2], saved.d2sBytes[3]]).toEqual([
      0x55, 0xaa, 0x55, 0xaa,
    ])
    const parsedSaved = tryReadD2sSave113c(saved.d2sBytes, hMod.bridge.tables)
    expect(parsedSaved.ok).toBe(true)
    if (parsedSaved.ok) {
      expect(parsedSaved.save.attributes.gold).toBe(initGold - 1)
    }
    // Peer client 2 receives S2C 0x5C and S2C 0x5A type 3 (left game) with MpSorc / AcctOne.
    const peerPkts = hMod.packets.get(2) ?? []
    expect(peerPkts.some((p) => p[0] === 0x5c)).toBe(true)
    const leave5a = peerPkts.find((p) => p[0] === 0x5a && p[1] === 0x03)
    expect(leave5a).toBeDefined()
    expect(leave5a!.byteLength).toBe(40)
    expect(leave5a![2]).toBe(4)
    expect(hMod.bridge.m.u32((hMod.bridge.pGame + 0x8c) >>> 0)).toBe(1)
    hMod.bridge.endGame()
  })

  it('kicks a client via kickClient (#10003): broadcasts 0x5A type 0 + 0x5C, saves, fires LeaveGame once, never underflows nClients', () => {
    const h = createEmptyRealmHarness({ accountsByChar: { MpSorc: 'AcctOne', MpPal: 'AcctTwo' } })
    const beforeFree: number[] = []
    h.bridge.onBeforeClientFree((cid) => beforeFree.push(cid))
    h.enterClient(1, 'MpSorc', 1, sorcSave)
    const palHandle = h.enterClient(2, 'MpPal', 3, palSave)
    expect(h.bridge.m.u32((h.bridge.pGame + 0x8c) >>> 0)).toBe(2)

    // Mutate Pal's gold so kick triggers SaveDatabaseCharacter for Pal and SaveUnchanged for Sorc.
    h.bridge.feedC2SPacket(2, encodeDropGoldPacket(palHandle.getPlayerUnitId(), 1))
    h.bridge.stepFrame()

    const preKickPktCount1 = (h.packets.get(1) ?? []).length
    const preKickPktCount2 = (h.packets.get(2) ?? []).length
    expect(h.bridge.kickClient(2)).toBe(true)
    expect(h.bridge.kickClient(2)).toBe(false)

    const postKick1 = (h.packets.get(1) ?? []).slice(preKickPktCount1)
    const postKick2 = (h.packets.get(2) ?? []).slice(preKickPktCount2)
    // Kicked client does not receive 0x5A / 0xB0 / 0x06 (matches real DLL kick-player recording).
    expect(postKick2).toEqual([])
    // Remaining client sees 40B S2C 0x5A type 0 color 4 (empty account) followed by 0x5C.
    const idx5a = postKick1.findIndex((p) => p[0] === 0x5a && p[1] === 0x00)
    const idx5c = postKick1.findIndex((p) => p[0] === 0x5c)
    expect(idx5a).toBeGreaterThanOrEqual(0)
    expect(idx5c).toBeGreaterThan(idx5a)
    const pkt5a = postKick1[idx5a]!
    expect(pkt5a.byteLength).toBe(40)
    expect(pkt5a[2]).toBe(4)
    expect(pkt5a[0x18]).toBe(0)

    expect(h.saves.map((s) => s.charName)).toEqual(['MpPal'])
    expect(h.unchanged.map((u) => u.charName)).toEqual(['MpSorc'])
    expect(h.left.length).toBe(1)
    expect(h.left[0]).toMatchObject({ clientId: 2, charName: 'MpPal', accountName: 'AcctTwo' })
    expect(beforeFree).toEqual([2])
    expect(h.bridge.m.u32((h.bridge.pGame + 0x8c) >>> 0)).toBe(1)
    h.bridge.endGame()
  })

  it('closes game idempotently via endGame (#10006 + 0x6FC4CE20) with B0/06, save, LeaveGame, CloseGame, and zero ladder callback', () => {
    const h = createEmptyRealmHarness({
      gameId: 9,
      ladder: true,
      expansion: true,
      accountsByChar: { MpSorc: 'LadderAcct' },
    })
    const ladderSave = withStatus(sorcSave, 0x40)
    const sorcHandle = h.enterClient(1, 'MpSorc', 1, ladderSave)
    h.bridge.feedC2SPacket(1, encodeDropGoldPacket(sorcHandle.getPlayerUnitId(), 1))
    // Step to frame >= 50 so lifeSeconds == Math.trunc(frame / 25) >= 2.
    for (let i = 0; i < 50; i++) h.bridge.stepFrame()
    const frameAtClose = h.bridge.frame

    const preEndCount = (h.packets.get(1) ?? []).length
    expect(h.bridge.isClosed).toBe(false)
    expect(h.bridge.endGame()).toBe(true)
    expect(h.bridge.isClosed).toBe(true)
    expect(h.bridge.endGame()).toBe(false)

    const endOpcodes = (h.packets.get(1) ?? []).slice(preEndCount).map((p) => p[0]!)
    expect(endOpcodes).toEqual([0xb0, 0x06])
    expect(h.saves.length).toBe(1)
    expect(h.saves[0]!.charName).toBe('MpSorc')
    // Stock #10006 calls 0x6FC74320 directly (NOT 0x6FC4C830/0x6FC4C910), so zero ladder callback!
    expect(h.ladderUpdates).toEqual([])
    expect(h.left.length).toBe(1)
    expect(h.left[0]).toMatchObject({ clientId: 1, charName: 'MpSorc', accountName: 'LadderAcct' })
    expect(h.closedGames).toEqual([
      {
        gameId: 9,
        gameTag: 0x44325850,
        totalEnter: 1,
        lifeSeconds: Math.trunc(frameAtClose / 25),
      },
    ])
    expect(h.bridge.m.u32((h.bridge.pGame + 0x8c) >>> 0)).toBe(0)

    // Classic game reports 'D2DV' (0x44324456).
    const hClassic = createEmptyRealmHarness({ gameId: 12, expansion: false })
    expect(hClassic.bridge.endGame()).toBe(true)
    expect(hClassic.closedGames).toEqual([
      { gameId: 12, gameTag: 0x44324456, totalEnter: 0, lifeSeconds: 0 },
    ])
  })

  it('enforces checkEmptyGameLifetime (#10024) on bridge memory pGame+0x1DC0', () => {
    const h = createEmptyRealmHarness({ gameId: 15 })
    const m = h.bridge.m
    const pg = h.bridge.pGame

    // Empty at frame 0: stamps emptySinceMs, stays open up to 300_000 ms.
    expect(h.bridge.checkEmptyGameLifetime(10_000)).toBe(false)
    expect(m.u32((pg + 0x1dc0) >>> 0)).toBe(10_000)
    expect(h.bridge.checkEmptyGameLifetime(310_000)).toBe(false)

    // Player enters -> checkEmptyGameLifetime resets pGame+0x1DC0 to 0.
    h.enterClient(1, 'MpSorc', 1, sorcSave)
    expect(h.bridge.checkEmptyGameLifetime(310_500)).toBe(false)
    expect(m.u32((pg + 0x1dc0) >>> 0)).toBe(0)

    // Player leaves -> empty again; frame is still <= 1500 so it lingers up to 300_000 ms then closes.
    h.bridge.feedC2SPacket(1, new Uint8Array([0x69]))
    h.bridge.stepFrame()
    expect(m.u32((pg + 0x8c) >>> 0)).toBe(0)
    expect(h.bridge.checkEmptyGameLifetime(400_000)).toBe(false)
    expect(m.u32((pg + 0x1dc0) >>> 0)).toBe(400_000)
    expect(h.bridge.checkEmptyGameLifetime(700_000)).toBe(false)
    expect(h.bridge.checkEmptyGameLifetime(700_001)).toBe(true)
    expect(h.bridge.isClosed).toBe(true)
    expect(h.closedGames.length).toBe(1)
    expect(h.bridge.checkEmptyGameLifetime(999_999)).toBe(false)

    // Instant close when 1500 < dwGameFrame < 7500.
    const hMid = createEmptyRealmHarness({ gameId: 16 })
    hMid.bridge.m.setU32((hMid.bridge.pGame + 0xa8) >>> 0, 2000)
    expect(hMid.bridge.checkEmptyGameLifetime(5_000)).toBe(true)
    expect(hMid.closedGames[0]!.lifeSeconds).toBe(80)
  })

  it('triggers saveAllPlayers (0x6FC4C830), UpdateCharacterLadder (+0x28), UpdateGameInformation (+0x2C), and sendSystemChatMessage (S2C 0x26)', () => {
    const h = createEmptyRealmHarness({
      gameId: 21,
      ladder: true,
      accountsByChar: { MpSorc: 'AcctLad', MpPal: 'AcctLadTwo' },
    })
    const sorcHandle = h.enterClient(1, 'MpSorc', 1, withStatus(sorcSave, 0x40))
    h.enterClient(2, 'MpPal', 3, withStatus(palSave, 0x40))

    // 1. saveAllPlayers fires SaveUnchanged/SaveDatabaseCharacter + UpdateCharacterLadder (+0x28) for both ladder players.
    expect(h.bridge.saveAllPlayers()).toBe(2)
    expect(h.unchanged.length + h.saves.length).toBe(2)
    expect(h.ladderUpdates.length).toBe(2)
    expect(h.ladderUpdates.map((u) => u.charName).sort()).toEqual(['MpPal', 'MpSorc'])
    const sorcLadder = h.ladderUpdates.find((u) => u.charName === 'MpSorc')!
    expect(sorcLadder.charClass).toBe(1)
    expect(sorcLadder.level).toBeGreaterThan(0)
    expect(sorcLadder.status & 0x40).toBe(0x40)
    expect(sorcLadder.playerInfo).toEqual(PLAYER_INFO)

    // 2. Level-up triggers kernel UpdateGameInformation (+0x2C) via registerRealmKernelCallbacks113c.
    const pSorc = sorcHandle.getPlayerPtr()
    const prevLevel = h.entered.find((e) => e.charName === 'MpSorc')!.level
    const nextExp = STATLIST_GetUnitStat113c(h.bridge.m, pSorc, 0x1e, 0) >>> 0
    STATLIST_SetUnitStat113c(h.bridge.m, pSorc, 0x0d, (nextExp + 1) | 0, 0)
    PLAYER_LevelUp_6FD0B090_113c(h.bridge.m, pSorc, h.bridge.pGame)
    expect(h.levelUps).toEqual([
      {
        gameId: 21,
        charName: 'MpSorc',
        charClass: 1,
        level: prevLevel + 1,
      },
    ])
    // Flush the level-up roster update packet queued by `PLAYER_LevelUp_6FD0B090_113c` before testing chat.
    h.bridge.stepFrame()

    // 3. sendSystemChatMessage (D2GSSendClientChatMessage -> S2C 0x26): single client & 'all' broadcast.
    const pre1 = (h.packets.get(1) ?? []).length
    const pre2 = (h.packets.get(2) ?? []).length
    expect(
      h.bridge.sendSystemChatMessage(1, 'Direct notice', {
        chatType: 0x04,
        color: 0x04,
        senderName: 'Server',
      }),
    ).toBe(1)
    expect(h.bridge.sendSystemChatMessage('all', 'Global alert', { color: 0x08 })).toBe(2)
    expect(h.bridge.sendSystemChatMessage(999, 'Missing')).toBe(0)

    const chat1 = (h.packets.get(1) ?? []).slice(pre1)
    const chat2 = (h.packets.get(2) ?? []).slice(pre2)
    expect(chat1.length).toBe(2)
    expect(chat2.length).toBe(1)

    // Verify exact d2server.dll 0x68003430 wire bytes: [0x26, 0x04, 0x00, 0x02, 0,0,0,0, 0x04, 0x00, "Server\0", "Direct notice\0"]
    const directPkt = chat1[0]!
    expect(Array.from(directPkt.subarray(0, 10))).toEqual([
      0x26, 0x04, 0x00, 0x02, 0x00, 0x00, 0x00, 0x00, 0x04, 0x00,
    ])
    const decodedDirect = decode0x26ChatMessage(directPkt)
    expect(decodedDirect).toMatchObject({
      type: 'Chat',
      kind: 'system',
      from: 'Server',
      text: 'Direct notice',
      color: 0x04,
      eventType: 0x04,
    })
    const decodedGlobal = decode0x26ChatMessage(chat2[0]!)
    expect(decodedGlobal).toMatchObject({
      type: 'Chat',
      kind: 'system',
      from: undefined,
      text: 'Global alert',
      color: 0x08,
      eventType: 0x04,
    })

    h.bridge.endGame()
    expect(h.bridge.saveAllPlayers()).toBe(0)
    expect(h.bridge.sendSystemChatMessage('all', 'After close')).toBe(0)
    expect(h.bridge.feedC2SPacket(1, new Uint8Array([0x69]))).toBe(false)
    const closedFrame = h.bridge.frame
    expect(h.bridge.stepFrame()).toBe(closedFrame)
  })

  it('Gate 2 regressions: blocks C2S 0x6C save upload, delivers 0xB0 on ByteStream alloc fail, avoids state-0 name shadowing, saves on abrupt ByteStream EOF, unregisters hooks on throw, gates slot54, clamps wrapped gameId', () => {
    // 1. gameId multiple of 0x10000 never wraps to 0
    const hWrap = createEmptyRealmHarness({ gameId: 0x10000 })
    expect(hWrap.bridge.m.u16((hWrap.bridge.pGame + 0x28) >>> 0)).toBe(1)
    hWrap.bridge.endGame()

    // 2. C2S 0x6C client-uploaded save chunks are ignored while awaiting host delivery
    const h6c = createEmptyRealmHarness()
    try {
      const handle = h6c.bridge.registerHeadlessClient(1, {
        defaultCharName: 'MpSorc',
        defaultCharClass: 1,
        wireFormat: 'uncompressed',
        logonComplete: true,
      })
      const gid6c = h6c.bridge.m.u16((h6c.bridge.pGame + 0x28) >>> 0)
      h6c.bridge.feedC2SPacket(1, encodeC2s0x68Logon(1, 'MpSorc', gid6c, TOKEN))
      h6c.bridge.stepFrame()
      expect(h6c.opcodes(1)).toEqual([0x01, 0x00])
      for (const ch of encodeC2s0x6cSaveChunks(sorcSave)) {
        h6c.bridge.feedC2SPacket(1, ch)
      }
      h6c.bridge.stepFrame()
      // Still awaiting host delivery: no S2C 0x02, locked flag (+0x178) still 1, buffer empty
      expect(h6c.opcodes(1)).toEqual([0x01, 0x00])
      expect(h6c.bridge.m.u32((handle.pClient + 0x178) >>> 0)).toBe(1)
      expect(h6c.bridge.m.u32((handle.pClient + 0x180) >>> 0)).toBe(0)
      // Host delivery still succeeds cleanly without buffer pollution
      expect(
        h6c.bridge.deliverRealmCharacter(1, {
          save: sorcSave,
          playerData: PLAYER_DATA,
          playerInfo: PLAYER_INFO,
        }),
      ).toBe(sorcSave.byteLength)
      expect(h6c.opcodes(1)).toEqual([0x01, 0x00, 0x02])
    } finally {
      h6c.bridge.endGame()
    }

    // 3. C2S 0x68 realm alloc failure flushes Queue-0 S2C 0xB0 onto a real ByteStream before closing
    const hAlloc = createEmptyRealmHarness({
      shouldFailRealmClientAlloc: () => true,
    })
    try {
      const [clientEnd, serverEnd] = createMemoryStreamPair('c-alloc', 's-alloc')
      const received: number[] = []
      clientEnd.onData((chunk) => {
        for (let i = 0; i < chunk.byteLength; i++) received.push(chunk[i]!)
      })
      hAlloc.bridge.attachClientStream(serverEnd, {
        clientId: 1,
        wireFormat: 'uncompressed',
        defaultCharName: 'FailStream',
        defaultCharClass: 1,
        logonComplete: true,
      })
      const gidAlloc = hAlloc.bridge.m.u16((hAlloc.bridge.pGame + 0x28) >>> 0)
      hAlloc.bridge.feedC2SPacket(1, encodeC2s0x68Logon(1, 'FailStream', gidAlloc, TOKEN))
      hAlloc.bridge.stepFrame()
      expect(hAlloc.unlocks.length).toBe(1)
      expect(received).toContain(0xb0)
    } finally {
      hAlloc.bridge.endGame()
    }

    // 4. Unauthenticated state-0 socket sharing the same default name never shadows real player callbacks,
    //    and kicking an unauthenticated socket does not broadcast spurious S2C 0x5A
    const hShadow = createEmptyRealmHarness()
    try {
      hShadow.bridge.registerHeadlessClient(1, {
        defaultCharName: 'MpSorc',
        defaultCharClass: 1,
        wireFormat: 'uncompressed',
        logonComplete: true,
      })
      const realHandle = hShadow.enterClient(2, 'MpSorc', 1, sorcSave)
      expect(hShadow.entered.map((e) => e.charName)).toEqual(['MpSorc'])
      const beforeUnauthKick = (hShadow.packets.get(2) ?? []).length
      expect(hShadow.bridge.kickClient(1)).toBe(true)
      const afterUnauthKick = (hShadow.packets.get(2) ?? []).slice(beforeUnauthKick)
      expect(afterUnauthKick.some((p) => p[0] === 0x5a)).toBe(false)
      // Real player drop gold + save still fires SaveDatabaseCharacter callback
      hShadow.bridge.feedC2SPacket(2, encodeDropGoldPacket(realHandle.getPlayerUnitId(), 1))
      hShadow.bridge.stepFrame()
      hShadow.bridge.feedC2SPacket(2, new Uint8Array([0x69]))
      hShadow.bridge.stepFrame()
      expect(hShadow.saves.length).toBe(1)
      expect(hShadow.left.length).toBe(1)
    } finally {
      hShadow.bridge.endGame()
    }

    // 5. Abrupt ByteStream EOF saves realm player, fires LeaveGame, and drops nClients to 0
    const hEof = createEmptyRealmHarness()
    try {
      const [clientEnd, serverEnd] = createMemoryStreamPair('c-eof', 's-eof')
      const handle = hEof.bridge.attachClientStream(serverEnd, {
        clientId: 1,
        wireFormat: 'uncompressed',
        defaultCharName: 'MpSorc',
        defaultCharClass: 1,
        logonComplete: true,
      })
      const gidEof = hEof.bridge.m.u16((hEof.bridge.pGame + 0x28) >>> 0)
      hEof.bridge.feedC2SPacket(1, encodeC2s0x68Logon(1, 'MpSorc', gidEof, TOKEN))
      hEof.bridge.stepFrame()
      expect(
        hEof.bridge.deliverRealmCharacter(1, {
          save: sorcSave,
          playerData: PLAYER_DATA,
          playerInfo: PLAYER_INFO,
        }),
      ).toBe(sorcSave.byteLength)
      hEof.bridge.feedC2SPacket(1, new Uint8Array([0x6b]))
      hEof.bridge.stepFrame()
      hEof.bridge.feedC2SPacket(1, encodeDropGoldPacket(handle.getPlayerUnitId(), 1))
      hEof.bridge.stepFrame()
      // Peer disconnects abruptly without sending C2S 0x69
      clientEnd.close({ kind: 'remote' })
      expect(hEof.saves.length).toBe(1)
      expect(hEof.left.length).toBe(1)
      expect(hEof.bridge.m.u32((hEof.bridge.pGame + 0x8c) >>> 0)).toBe(0)
    } finally {
      hEof.bridge.endGame()
    }

    // 6. slot54 (getLadderSeasonStart) is NOT called on expansion mismatch, and endGame cleans up
    //    registered kernel callbacks even when closeGame throws
    let slot54Calls = 0
    const bridgeThrow = D2gsKernelBridge113c.createEmptyRealmGame({
      drlgBundleData,
      initSeed: 0x12345678,
      objectSeed: 0x9abcdef0,
      gameId: 1,
      expansion: true,
      ladder: false,
      hardcore: false,
      difficulty: 0,
      realmHost: {
        findPlayerToken: () => ({ accountName: 'acct', playerData: PLAYER_DATA }),
        getDatabaseCharacter: () => {},
        getLadderSeasonStart: () => {
          slot54Calls++
          return { lo: 0, hi: 0 }
        },
        closeGame: () => {
          throw new Error('boom')
        },
      },
    })
    bridgeThrow.registerHeadlessClient(1, {
      defaultCharName: 'ClsSorc',
      defaultCharClass: 1,
      wireFormat: 'uncompressed',
      logonComplete: true,
    })
    bridgeThrow.feedC2SPacket(1, encodeC2s0x68Logon(1, 'ClsSorc', 1, TOKEN))
    bridgeThrow.stepFrame()
    bridgeThrow.deliverRealmCharacter(1, {
      save: withStatus(sorcSave, 0, 0x20),
      playerData: PLAYER_DATA,
      playerInfo: PLAYER_INFO,
    })
    bridgeThrow.feedC2SPacket(1, new Uint8Array([0x6b]))
    bridgeThrow.stepFrame()
    expect(slot54Calls).toBe(0)
    expect(() => bridgeThrow.endGame()).toThrow('boom')
    expect(getRealmKernelCallbacks113c(bridgeThrow.m, bridgeThrow.pGame)).toBeUndefined()
  })

  it('ignores C2S 0x15 /players variants in closed-realm games (bGameType = 0) and broadcasts them as normal chat via 0x6FCEDBB0', () => {
    const h = createEmptyRealmHarness()
    try {
      h.enterClient(1, 'MpSorc', 1, sorcSave)
      expect(h.bridge.m.u8((h.bridge.pGame + 0x6a) >>> 0)).toBe(0)
      expect(h.bridge.getPlayersX()).toBe(1)

      const pktList = h.packets.get(1) ?? []
      pktList.length = 0

      const lines = [
        'players set to 8',
        '/players 8',
        'players 8',
        'players: 8',
        'players set 8',
      ]
      for (const line of lines) {
        h.bridge.feedC2SPacket(1, encodeC2sChat(line))
        h.bridge.stepFrame()
      }
      // Paused queue-1 drain routes C2S 0x15 through the same handler.
      const pausedLine = 'players set to 6'
      h.bridge.feedC2SPacket(1, encodeC2sChat(pausedLine))
      h.bridge.pumpSystemOnlyWhilePaused()

      expect(h.bridge.getPlayersX()).toBe(1)
      expect(h.bridge.m.u32((h.bridge.pGame + 0x1d20) >>> 0)).toBe(1)
      expect(h.bridge.m.u32(0x6fd31c1c)).toBe(1)

      const chatPkts = pktList.filter((p) => p[0] === 0x26)
      expect(chatPkts.filter((p) => p[1] === 0x04)).toHaveLength(0)
      const normalTexts = chatPkts
        .filter((p) => p[1] === 0x01)
        .map((p) => decode0x26ChatMessage(p))
      for (const expectedText of [...lines, pausedLine]) {
        expect(normalTexts).toContainEqual(
          expect.objectContaining({
            type: 'Chat',
            from: 'MpSorc',
            text: expectedText,
          }),
        )
      }
    } finally {
      h.bridge.endGame()
    }

    // Explicit `gameType: 0` without `realmHost` keeps `pGame + 0x6A === 0` (not overwritten to 3)
    // and likewise refuses C2S 0x15 `/players` interception.
    const bareRealm = new LocalKernelD2gsAdapter113c({
      charName: 'MpSorc',
      classId: 1,
      gameType: 0,
    })
    try {
      expect(bareRealm.bridge.m.u8((bareRealm.bridge.pGame + 0x6a) >>> 0)).toBe(0)
      expect(bareRealm.getPlayersX()).toBe(1)
      bareRealm.bridge.feedC2SPacket(bareRealm.handle.clientId, encodeC2sChat('players set to 8'))
      bareRealm.bridge.stepFrame()
      expect(bareRealm.getPlayersX()).toBe(1)
      expect(bareRealm.bridge.m.u8((bareRealm.bridge.pGame + 0x6a) >>> 0)).toBe(0)
    } finally {
      bareRealm.leave()
    }
  })
})
