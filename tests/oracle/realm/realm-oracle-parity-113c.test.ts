/**
 * Phase 1 Closed-Realm Oracle Parity Replay Suite (`tests/oracle/realm/`).
 *
 * Replays all 12 recorded real-DLL stock 1.13c closed-realm fixtures under
 * `tests/fixtures/oracle/realm/` against `D2gsKernelBridge113c.createEmptyRealmGame(...)`
 * using packed 1.13c DRLG data and exact recorded `initSeed`, `objectSeed`, game flags,
 * `seasonStart`, `playerInfo`, frame-tagged `c2s_recv` inputs, and host `shell_action`s.
 *
 * Enforces zero-compromise parity:
 * - Manifest completeness & SHA-256 digest verification for all 12 scenarios + starter saves;
 * - Exact S2C byte-for-byte parity per client against real `D2Game.dll` `D2Net.#10002` output
 *   (and `serverVsWireExactMatch === true` vs compressed client wire capture minus `0xAF 0x01`);
 * - Exact item-by-item engine callback sequence & field parity (`SetGameData`, `FindPlayerToken`,
 *   `GetDatabaseCharacter`, `slot54`, `EnterGame`, `SaveDatabaseCharacter`, `SaveUnchanged`,
 *   `UpdateCharacterLadder`, `UpdateGameInformation`, `LeaveGame`, `CloseGame`);
 * - Saved `.d2s` 2-byte length prefix, valid checksum, parsed attributes/flags/dead-bit parity,
 *   and timestamp-normalized byte-for-byte parity against recorded real-DLL save dumps;
 * - Black-box acceptance coverage for `validateRealmCharName_6FC4A110_113c` and
 *   `UnlockDatabaseCharacter (+0x20)`.
 */

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'

import {
  decodeGfStatSection,
  getDefault113cItemDataTables,
  readD2s,
  readItemListSection,
  verifyD2sChecksum,
  writeD2sChecksum,
} from '../../../src/netproto/index.ts'
import {
  D2gsKernelBridge113c,
  validateRealmCharName_6FC4A110_113c,
  type D2gsRealmHost113c,
  type D2gsRealmSaveCharInfo113c,
  type D2gsRealmUnlockCharInfo113c,
  type DrlgBundleData113c,
  type RealmFileTime113c,
} from '../../../src/server-host/index.ts'
import { normalizeS2cPacket113c } from '../../../tools/oracle/lib/s2c-normalizer.ts'
import { getSharedBootstrapResolver } from '../play/play-recording-suite-helper.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURES_DIR = resolve(HERE, '../../fixtures/oracle/realm')
const MANIFEST_PATH = resolve(FIXTURES_DIR, 'manifest.json')

const REQUIRED_PHASE1_SCENARIO_IDS: readonly string[] = [
  'first-player-empty-game',
  'second-player-join',
  'leave-modified',
  'leave-unchanged',
  'kick-player',
  'end-all-games',
  'end-all-games-ladder',
  'reject-ladder-in-nonladder',
  'reject-nonladder-in-ladder',
  'reject-ladder-expired-season',
  'hardcore-death-save',
  'softcore-death-control',
  'mp-trade-and-save',
  'mp-party-leave-rejoin',
]

interface ManifestScenarioEntry {
  readonly id: string
  readonly file: string
  readonly sha256: string
  readonly description: string
  readonly flagsHex: string
  readonly initSeedHex: string
  readonly objectSeedHex: string
  readonly summary: {
    readonly totalFrames: number
    readonly callbackNames: readonly string[]
    readonly saveDatabaseCharacterCount: number
    readonly saveUnchangedCount: number
    readonly updateCharacterLadderCount: number
  }
}

interface RealmManifestFile {
  readonly schemaVersion: number
  readonly stock113c: boolean
  readonly d2serverIni: boolean
  readonly savesDir: string
  readonly scenarios: readonly ManifestScenarioEntry[]
}

interface FixtureClientEntry {
  readonly charName: string
  readonly accountName: string
  readonly classId: number
  readonly token: number
  readonly clientId: number
  readonly saveFile: string
  readonly saveSha256: string
  readonly saveSize: number
}

interface FixturePacketRecord {
  readonly opcode: number
  readonly opcodeHex: string
  readonly len: number
  readonly hex: string
}

interface FixtureServerSendBatch {
  readonly frame: number
  readonly queue: number
  readonly packets: readonly FixturePacketRecord[]
}

interface FixtureExpectedS2cClient {
  readonly charName: string
  readonly serverSends: readonly FixtureServerSendBatch[]
  readonly serverPackets: readonly FixturePacketRecord[]
  readonly clientWirePackets: readonly FixturePacketRecord[]
  readonly serverUncompressedByteLength: number
  readonly clientWireByteLength: number
  readonly clientWireWithoutAfByteLength: number
  readonly serverVsWireExactMatch: boolean
  readonly serverVsWireMatchedPrefixCount: number
}

interface FixtureExpectedCallback {
  readonly frame: number
  readonly slot: string
  readonly slotIndex: number
  readonly name: string
  readonly ret: string
  readonly args: Readonly<Record<string, unknown>>
}

interface FixtureExpectedSave {
  readonly frame: number
  readonly seq: number
  readonly char: string
  readonly acct: string
  readonly size: number
  readonly prefixLen: number
  readonly d2sSize: number
  readonly checksumValid: boolean
  readonly sha256: string
  readonly d2sSha256: string
  readonly playerData: string
  readonly prefixedHex: string
  readonly d2sHex: string
  readonly parsed: {
    readonly name: string
    readonly classId: number
    readonly level: number
    readonly statusFlags: number
    readonly statusHex: string
    readonly isDead: boolean
    readonly isHardcore: boolean
    readonly gold: number
    readonly strength: number
    readonly statPts: number
    readonly hitpointsFixed: number
  }
}

interface FixtureTimelineEvent {
  readonly seq: number
  readonly frame: number
  readonly kind: string
  readonly queue?: number
  readonly clientId?: number
  readonly len?: number
  readonly hex?: string
  readonly action?: string
  readonly char?: string
  readonly acct?: string
  readonly rejected?: boolean
  readonly playerInfoLo?: number
  readonly playerInfoHi?: number
  readonly playerData?: string
  readonly target?: string
}

interface RealmScenarioFixture {
  readonly schemaVersion: number
  readonly scenarioId: string
  readonly description: string
  readonly recordedWith: {
    readonly stock113c: boolean
    readonly d2serverIni: boolean
  }
  readonly game: {
    readonly gameId: number
    readonly gameName: string
    readonly gamePass: string
    readonly gameDesc: string
    readonly flags: number
    readonly flagsHex: string
    readonly arenaFlags: number
    readonly arenaFlagsHex: string
    readonly gameType: number
    readonly templateBytes: readonly [number, number, number]
    readonly difficulty: 0 | 1 | 2
    readonly expansion: boolean
    readonly ladder: boolean
    readonly hardcore: boolean
    readonly itemFormat: number
    readonly gameData: number
    readonly gameDataHex: string
    readonly initSeed: number
    readonly initSeedHex: string
    readonly objectSeed: number
    readonly objectSeedHex: string
    readonly seedFixed: number
    readonly gameSeedLo: number
    readonly gameSeedHi: number
    readonly monRegSeed: number
  }
  readonly hostConfig: {
    readonly seasonStart: RealmFileTime113c
    readonly playerInfo: RealmFileTime113c
    readonly playerData: number
    readonly rejectToken: number | null
    readonly persistSaves?: boolean
    readonly accountsByChar: Readonly<Record<string, string>>
  }
  readonly clients: readonly FixtureClientEntry[]
  readonly timeline: readonly FixtureTimelineEvent[]
  readonly expectedCallbacks: readonly FixtureExpectedCallback[]
  readonly expectedS2cByClient: Readonly<Record<string, FixtureExpectedS2cClient>>
  readonly expectedSaves: readonly FixtureExpectedSave[]
  readonly summary: {
    readonly totalFrames: number
    readonly callbackNames: readonly string[]
    readonly saveDatabaseCharacterCount: number
    readonly saveUnchangedCount: number
    readonly updateCharacterLadderCount: number
  }
}

interface NormalizedCallbackRecord {
  readonly frame: number
  readonly name: string
  readonly fields: Readonly<Record<string, unknown>>
}

interface CapturedS2cPacket {
  readonly frame: number
  readonly clientId: number
  readonly bytes: Uint8Array
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function fromHex(hex: string): Uint8Array {
  return new Uint8Array(Buffer.from(hex, 'hex'))
}

function toHex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('hex')
}

function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0
  for (let i = 0; i < chunks.length; i++) {
    total += chunks[i]!.byteLength
  }
  const out = new Uint8Array(total)
  let off = 0
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i]!
    out.set(c, off)
    off += c.byteLength
  }
  return out
}

function formatFirstByteDiff(actual: Uint8Array, expected: Uint8Array, label: string): string {
  const minLen = Math.min(actual.byteLength, expected.byteLength)
  for (let i = 0; i < minLen; i++) {
    if (actual[i] !== expected[i]) {
      const start = Math.max(0, i - 8)
      const endAct = Math.min(actual.byteLength, i + 24)
      const endExp = Math.min(expected.byteLength, i + 24)
      return (
        `${label}: first byte mismatch at offset ${i} (actualLen=${actual.byteLength}, expectedLen=${expected.byteLength})\n` +
        `  actual[${start}..${endAct}]:   ${toHex(actual.subarray(start, endAct))}\n` +
        `  expected[${start}..${endExp}]: ${toHex(expected.subarray(start, endExp))}`
      )
    }
  }
  if (actual.byteLength !== expected.byteLength) {
    return `${label}: length mismatch (actualLen=${actual.byteLength}, expectedLen=${expected.byteLength})`
  }
  return `${label}: exact match (${actual.byteLength} bytes)`
}

function formatFirstPacketDiff(
  actualPkts: readonly CapturedS2cPacket[],
  expectedPkts: readonly FixturePacketRecord[],
  label: string,
): string {
  const minLen = Math.min(actualPkts.length, expectedPkts.length)
  for (let i = 0; i < minLen; i++) {
    const act = actualPkts[i]!
    const exp = expectedPkts[i]!
    const actHex = normalizeS2cPacket113c(toHex(act.bytes))
    const expHex = normalizeS2cPacket113c(exp.hex)
    if (actHex !== expHex) {
      return (
        `${label}: first packet mismatch at pktIdx=${i} (actualCount=${actualPkts.length}, expectedCount=${expectedPkts.length})\n` +
        `  actual   (F=${act.frame}, op=0x${act.bytes[0]!.toString(16).padStart(2, '0')}, len=${act.bytes.byteLength}): ${actHex}\n` +
        `  expected (op=${exp.opcodeHex}, len=${exp.len}): ${expHex}`
      )
    }
  }
  if (actualPkts.length !== expectedPkts.length) {
    const nextSide =
      actualPkts.length > expectedPkts.length
        ? `extra actual pkt[${minLen}] F=${actualPkts[minLen]!.frame} hex=${toHex(actualPkts[minLen]!.bytes)}`
        : `missing expected pkt[${minLen}] op=${expectedPkts[minLen]!.opcodeHex} hex=${expectedPkts[minLen]!.hex}`
    return `${label}: packet count mismatch (actual=${actualPkts.length}, expected=${expectedPkts.length}); ${nextSide}`
  }
  return `${label}: exact packet match (${actualPkts.length} packets)`
}

/**
 * Normalizes a real-DLL `expectedCallbacks` entry to the host-independent fields shared with
 * `D2gsRealmHost113c` (excluding host-specific Wine pointer `pClient+0x68` and raw return addresses).
 */
function normalizeExpectedCallback(cb: FixtureExpectedCallback): NormalizedCallbackRecord {
  const a = cb.args
  switch (cb.name) {
    case 'SetGameData':
      return {
        frame: cb.frame,
        name: 'SetGameData',
        fields: { returnedGameData: Number(a.returnedGameData) >>> 0 },
      }
    case 'FindPlayerToken':
      return {
        frame: cb.frame,
        name: 'FindPlayerToken',
        fields: {
          charName: String(a.char),
          token: Number(a.token) >>> 0,
          gameId: Number(a.gameId) & 0xffff,
          accepted: Boolean(a.accepted),
          accountName: String(a.acct),
        },
      }
    case 'GetDatabaseCharacter':
      return {
        frame: cb.frame,
        name: 'GetDatabaseCharacter',
        fields: {
          clientId: Number(a.clientId) >>> 0,
          charName: String(a.char),
          accountName: String(a.acct),
        },
      }
    case 'slot54':
      return {
        frame: cb.frame,
        name: 'slot54',
        fields: {
          seasonLo: Number(a.seasonLo) >>> 0,
          seasonHi: Number(a.seasonHi) >>> 0,
        },
      }
    case 'EnterGame':
      return {
        frame: cb.frame,
        name: 'EnterGame',
        fields: {
          gameId: Number(a.gameId) & 0xffff,
          charName: String(a.char),
          charClass: Number(a.charClass) >>> 0,
          level: Number(a.level) | 0,
          status: Number(a.status) & 0xffff,
        },
      }
    case 'SaveDatabaseCharacter':
      return {
        frame: cb.frame,
        name: 'SaveDatabaseCharacter',
        fields: {
          charName: String(a.char),
          accountName: String(a.acct),
          size: Number(a.size) >>> 0,
          prefixLen: Number(a.prefixLen) >>> 0,
          playerData: Number(a.playerData) >>> 0,
        },
      }
    case 'SaveUnchanged':
      return {
        frame: cb.frame,
        name: 'SaveUnchanged',
        fields: {
          charName: String(a.char),
          accountName: String(a.acct),
        },
      }
    case 'UpdateCharacterLadder':
      return {
        frame: cb.frame,
        name: 'UpdateCharacterLadder',
        fields: {
          charName: String(a.char),
          charClass: Number(a.charClass) >>> 0,
          level: Number(a.level) | 0,
          experience: Number(a.exp) >>> 0,
          status: Number(a.status) & 0xffff,
          playerInfoLo: Number(a.playerInfoLo) >>> 0,
          playerInfoHi: Number(a.playerInfoHi) >>> 0,
        },
      }
    case 'UpdateGameInformation':
      return {
        frame: cb.frame,
        name: 'UpdateGameInformation',
        fields: {
          gameId: Number(a.gameId) & 0xffff,
          charName: String(a.char),
          charClass: Number(a.charClass) >>> 0,
          level: Number(a.level) | 0,
        },
      }
    case 'LeaveGame':
      return {
        frame: cb.frame,
        name: 'LeaveGame',
        fields: {
          gameId: Number(a.gameId) & 0xffff,
          charName: String(a.char),
          accountName: String(a.acct),
          charClass: Number(a.charClass) >>> 0,
          level: Number(a.level) | 0,
          experience: Number(a.expLow) >>> 0,
          status: Number(a.status) & 0xffff,
          locked: Number(a.locked) !== 0,
          playerData: Number(a.playerData) >>> 0,
          playerInfoLo: Number(a.playerInfoLo) >>> 0,
          playerInfoHi: Number(a.playerInfoHi) >>> 0,
        },
      }
    case 'CloseGame':
      return {
        frame: cb.frame,
        name: 'CloseGame',
        fields: {
          gameId: Number(a.gameId) & 0xffff,
          gameTag: Number(a.gameTag) >>> 0,
          totalEnter: Number(a.totalEnter) >>> 0,
          lifeSeconds: Number(a.lifeSeconds) | 0,
        },
      }
    default:
      return { frame: cb.frame, name: cb.name, fields: a }
  }
}

/**
 * Normalizes a `.d2s` image symmetrically for byte-for-byte comparison against real `D2Game.dll`:
 * 1. Zeroes the wall-clock Unix timestamp at `+0x30..+0x33`.
 * 2. When a corpse header is present, zeroes its first 4 bytes (`+4..+7` after corpse `"JM"`).
 *    Disassembly proof (`D2Game.dll:0x6FD0C260..0x6FD0C41B`): `sub esp, 0x20; push ebx; push edi;
 *    push ebp; push esi` never writes `[esp+0x24]`, then `0x6FD0C413: mov edx, [esp+0x24];
 *    mov [edi], edx` emits raw stack residue before `nCorpseX`/`nCorpseY`; `0x6FD0CF30` skips it.
 *    TS (`k2-w6b6-113c.ts`) always emits `0x00000000`, verified via `assertZeroCorpsePad`.
 * 3. Recomputes the header checksum at `+0x0C..+0x0F` (caller verifies the raw checksum first).
 */
function normalizeD2sForOracleComparison(
  rawD2s: Uint8Array,
  assertZeroCorpsePad: boolean,
): Uint8Array {
  const copy = rawD2s.slice()
  if (copy.byteLength >= 0x34) {
    copy[0x30] = 0
    copy[0x31] = 0
    copy[0x32] = 0
    copy[0x33] = 0
  }
  if (copy.byteLength > 0x2fd) {
    const tables = getDefault113cItemDataTables()
    const gf = decodeGfStatSection(copy, 0x2fd)
    const afterSkills = gf.nextOffset + 32
    const playerItems = readItemListSection(copy, afterSkills, tables)
    const corpseOff = playerItems.nextOffset
    if (
      corpseOff + 4 <= copy.byteLength &&
      copy[corpseOff] === 0x4a &&
      copy[corpseOff + 1] === 0x4d
    ) {
      const view = new DataView(copy.buffer, copy.byteOffset, copy.byteLength)
      const corpseCount = view.getUint16(corpseOff + 2, true)
      if (corpseCount >= 1 && corpseOff + 16 <= copy.byteLength) {
        if (assertZeroCorpsePad) {
          expect(view.getUint32(corpseOff + 4, true)).toBe(0)
        }
        view.setUint32(corpseOff + 4, 0, true)
      }
    }
  }
  if (copy.byteLength >= 0x10) {
    writeD2sChecksum(copy)
  }
  return copy
}

function encodeC2s68Packet(
  charClass: number,
  charName: string,
  gameId: number,
  token: number,
): Uint8Array {
  const pkt = new Uint8Array(37)
  pkt[0] = 0x68
  const dv = new DataView(pkt.buffer)
  dv.setUint32(1, token >>> 0, true)
  dv.setUint16(5, gameId & 0xffff, true)
  pkt[7] = charClass & 0xff
  dv.setUint32(8, 0x0d, true)
  dv.setUint32(12, 0xed5dcc50, true)
  dv.setUint32(16, 0x91a519b6, true)
  pkt[20] = 0
  for (let i = 0; i < charName.length && i < 15; i++) {
    pkt[21 + i] = charName.charCodeAt(i) & 0xff
  }
  return pkt
}

function replayRealmFixture(
  fixture: RealmScenarioFixture,
  drlgBundleData: DrlgBundleData113c,
): {
  readonly callbacks: readonly NormalizedCallbackRecord[]
  readonly saves: readonly D2gsRealmSaveCharInfo113c[]
  readonly s2cByClient: ReadonlyMap<number, readonly CapturedS2cPacket[]>
  readonly finalFrame: number
} {
  const saveBytesByChar = new Map<string, Uint8Array>()
  const clientMetaById = new Map<number, FixtureClientEntry>()
  for (const c of fixture.clients) {
    const rawSave = new Uint8Array(readFileSync(resolve(FIXTURES_DIR, c.saveFile)))
    expect(sha256Hex(rawSave)).toBe(c.saveSha256)
    expect(rawSave.byteLength).toBe(c.saveSize)
    saveBytesByChar.set(c.charName, rawSave)
    clientMetaById.set(c.clientId, c)
  }

  let recordingActive = true
  const callbacks: NormalizedCallbackRecord[] = []
  const capturedSaves: D2gsRealmSaveCharInfo113c[] = []
  let bridgeRef: D2gsKernelBridge113c | null = null
  const currentFrame = (): number => (bridgeRef !== null ? bridgeRef.frame : 0)

  const realmHost: D2gsRealmHost113c = {
    setGameData() {
      const val = fixture.game.gameData >>> 0
      if (recordingActive) {
        callbacks.push({
          frame: currentFrame(),
          name: 'SetGameData',
          fields: { returnedGameData: val },
        })
      }
      return val
    },
    findPlayerToken(charName, token, gameId) {
      const rejected =
        fixture.hostConfig.rejectToken !== null &&
        (token >>> 0) === (fixture.hostConfig.rejectToken >>> 0)
      const acct = rejected ? '' : (fixture.hostConfig.accountsByChar[charName] ?? '')
      if (recordingActive) {
        callbacks.push({
          frame: currentFrame(),
          name: 'FindPlayerToken',
          fields: {
            charName,
            token: token >>> 0,
            gameId: gameId & 0xffff,
            accepted: !rejected,
            accountName: acct,
          },
        })
      }
      if (rejected) return null
      return {
        accountName: acct,
        playerData: fixture.hostConfig.playerData >>> 0,
      }
    },
    getDatabaseCharacter(clientId, charName, accountName) {
      if (recordingActive) {
        callbacks.push({
          frame: currentFrame(),
          name: 'GetDatabaseCharacter',
          fields: {
            clientId: clientId >>> 0,
            charName,
            accountName,
          },
        })
      }
    },
    getLadderSeasonStart() {
      const lo = fixture.hostConfig.seasonStart.lo >>> 0
      const hi = fixture.hostConfig.seasonStart.hi >>> 0
      if (recordingActive) {
        callbacks.push({
          frame: currentFrame(),
          name: 'slot54',
          fields: { seasonLo: lo, seasonHi: hi },
        })
      }
      return { lo, hi }
    },
    enterGame(info) {
      if (recordingActive) {
        callbacks.push({
          frame: currentFrame(),
          name: 'EnterGame',
          fields: {
            gameId: info.gameId & 0xffff,
            charName: info.charName,
            charClass: info.charClass >>> 0,
            level: info.level | 0,
            status: info.status & 0xffff,
          },
        })
      }
    },
    saveDatabaseCharacter(info) {
      if (!recordingActive) return
      const prefixLen =
        info.prefixedBytes.byteLength >= 2
          ? (info.prefixedBytes[0]! | (info.prefixedBytes[1]! << 8)) & 0xffff
          : 0
      if (fixture.hostConfig.persistSaves === true && info.prefixedBytes.byteLength > 2) {
        saveBytesByChar.set(info.charName, info.prefixedBytes.subarray(2).slice())
      }
      capturedSaves.push(info)
      callbacks.push({
        frame: currentFrame(),
        name: 'SaveDatabaseCharacter',
        fields: {
          charName: info.charName,
          accountName: info.accountName,
          size: info.prefixedBytes.byteLength >>> 0,
          prefixLen,
          playerData: info.playerData >>> 0,
        },
      })
    },
    saveUnchanged(info) {
      if (!recordingActive) return
      callbacks.push({
        frame: currentFrame(),
        name: 'SaveUnchanged',
        fields: {
          charName: info.charName,
          accountName: info.accountName,
        },
      })
    },
    unlockDatabaseCharacter(info) {
      if (!recordingActive) return
      callbacks.push({
        frame: currentFrame(),
        name: 'UnlockDatabaseCharacter',
        fields: {
          gameData: info.gameData >>> 0,
          charName: info.charName,
          accountName: info.accountName,
        },
      })
    },
    updateCharacterLadder(info) {
      if (!recordingActive) return
      callbacks.push({
        frame: currentFrame(),
        name: 'UpdateCharacterLadder',
        fields: {
          charName: info.charName,
          charClass: info.charClass >>> 0,
          level: info.level | 0,
          experience: info.experience >>> 0,
          status: info.status & 0xffff,
          playerInfoLo: info.playerInfo.lo >>> 0,
          playerInfoHi: info.playerInfo.hi >>> 0,
        },
      })
    },
    updateGameInformation(info) {
      if (!recordingActive) return
      callbacks.push({
        frame: currentFrame(),
        name: 'UpdateGameInformation',
        fields: {
          gameId: info.gameId & 0xffff,
          charName: info.charName,
          charClass: info.charClass >>> 0,
          level: info.level | 0,
        },
      })
    },
    leaveGame(info) {
      if (!recordingActive) return
      callbacks.push({
        frame: currentFrame(),
        name: 'LeaveGame',
        fields: {
          gameId: info.gameId & 0xffff,
          charName: info.charName,
          accountName: info.accountName,
          charClass: info.charClass >>> 0,
          level: info.level | 0,
          experience: info.experience >>> 0,
          status: info.status & 0xffff,
          locked: info.locked,
          playerData: info.playerData >>> 0,
          playerInfoLo: info.playerInfo.lo >>> 0,
          playerInfoHi: info.playerInfo.hi >>> 0,
        },
      })
    },
    closeGame(info) {
      if (!recordingActive) return
      callbacks.push({
        frame: currentFrame(),
        name: 'CloseGame',
        fields: {
          gameId: info.gameId & 0xffff,
          gameTag: info.gameTag >>> 0,
          totalEnter: info.totalEnter >>> 0,
          lifeSeconds: info.lifeSeconds | 0,
        },
      })
    },
  }

  const bridge = D2gsKernelBridge113c.createEmptyRealmGame({
    realmHost,
    drlgBundleData,
    initSeed: fixture.game.initSeed >>> 0,
    objectSeed: fixture.game.objectSeed >>> 0,
    gameId: fixture.game.gameId & 0xffff,
    gameName: fixture.game.gameName,
    gamePassword: fixture.game.gamePass,
    gameDescription: fixture.game.gameDesc,
    templateBytes: fixture.game.templateBytes,
    difficulty: fixture.game.difficulty,
    expansion: fixture.game.expansion,
    ladder: fixture.game.ladder,
    hardcore: fixture.game.hardcore,
  })
  bridgeRef = bridge

  // Verify post-creation game header invariants match the real 1.13c DLL snapshot.
  expect(bridge.m.u32((bridge.pGame + 0x7c) >>> 0)).toBe(fixture.game.initSeed >>> 0)
  expect(bridge.m.u32((bridge.pGame + 0x80) >>> 0)).toBe(fixture.game.objectSeed >>> 0)
  expect(bridge.m.u32((bridge.pGame + 0xd0) >>> 0)).toBe(fixture.game.gameSeedLo >>> 0)
  expect(bridge.m.u32((bridge.pGame + 0xd4) >>> 0)).toBe(fixture.game.gameSeedHi >>> 0)
  expect(bridge.m.u32((bridge.pGame + 0xec) >>> 0)).toBe(fixture.game.monRegSeed >>> 0)

  const s2cByClient = new Map<number, CapturedS2cPacket[]>()
  const unsubS2c = bridge.onUncompressedS2CPacket((pkt) => {
    if (!recordingActive) return
    let list = s2cByClient.get(pkt.clientId)
    if (list === undefined) {
      list = []
      s2cByClient.set(pkt.clientId, list)
    }
    list.push({
      frame: bridge.frame,
      clientId: pkt.clientId,
      bytes: pkt.bytes.slice(),
    })
  })

  // Group driving timeline events (`c2s_recv` and `shell_action`) by exact recorded `dwGameFrame`.
  const drivingByFrame = new Map<number, FixtureTimelineEvent[]>()
  for (const ev of fixture.timeline) {
    if (ev.kind !== 'c2s_recv' && ev.kind !== 'shell_action') continue
    let list = drivingByFrame.get(ev.frame)
    if (list === undefined) {
      list = []
      drivingByFrame.set(ev.frame, list)
    }
    list.push(ev)
  }

  const registeredClients = new Set<number>()
  const ensureClientRegistered = (clientId: number): void => {
    if (registeredClients.has(clientId)) return
    registeredClients.add(clientId)
    const meta = clientMetaById.get(clientId)
    bridge.registerHeadlessClient(clientId, {
      defaultCharName: meta?.charName ?? 'Hero',
      defaultCharClass: (meta?.classId ?? 1) as 0 | 1 | 2 | 3 | 4 | 5 | 6,
      wireFormat: 'uncompressed',
      deferJoinTick: true,
      logonComplete: true,
    })
  }

  const totalFrames = fixture.summary.totalFrames
  let finalFrame = 0
  try {
    for (let f = 0; f <= totalFrames; f++) {
      expect(bridge.frame).toBe(f)
      const events = drivingByFrame.get(f)
      let hasQueuedC2s = false
      if (events !== undefined) {
        for (let i = 0; i < events.length; i++) {
          const ev = events[i]!
          if (ev.kind === 'c2s_recv') {
            const cid = (ev.clientId ?? 0) >>> 0
            const rawHex = ev.hex ?? ''
            // D2Net synthetic `0x70` disconnect sentinel arrives only after the client was removed.
            if (rawHex === '70') continue
            ensureClientRegistered(cid)
            bridge.feedC2SPacket(cid, fromHex(rawHex))
            hasQueuedC2s = true
          } else if (ev.kind === 'shell_action') {
            // Pump any preceding C2S packets recorded on this exact frame (e.g. `0x68` before
            // `deliver_char`) without incrementing `dwGameFrame`.
            if (hasQueuedC2s) {
              bridge.pumpInboundQueues()
              hasQueuedC2s = false
            }
            if (ev.action === 'deliver_char') {
              const cid = (ev.clientId ?? 0) >>> 0
              const charName = ev.char ?? ''
              const save = ev.rejected === true ? null : (saveBytesByChar.get(charName) ?? null)
              const playerDataNum =
                ev.playerData !== undefined
                  ? Number.parseInt(ev.playerData, 16) >>> 0
                  : fixture.hostConfig.playerData >>> 0
              const delivered = bridge.deliverRealmCharacter(cid, {
                save,
                playerData: playerDataNum,
                playerInfo: {
                  lo: (ev.playerInfoLo ?? fixture.hostConfig.playerInfo.lo) >>> 0,
                  hi: (ev.playerInfoHi ?? fixture.hostConfig.playerInfo.hi) >>> 0,
                },
              })
              if (ev.rejected !== true && save !== null) {
                expect(delivered).toBe(save.byteLength)
              }
            } else if (ev.action === 'kick') {
              const cid = (ev.clientId ?? 0) >>> 0
              expect(bridge.kickClient(cid)).toBe(true)
            } else if (ev.action === 'endall') {
              expect(bridge.endGame()).toBe(true)
            } else {
              throw new Error(`Unsupported shell_action "${String(ev.action)}" in ${fixture.scenarioId}`)
            }
          }
        }
      }

      if (f < totalFrames) {
        if (!bridge.isClosed) {
          bridge.stepFrame()
        }
      } else if (hasQueuedC2s && !bridge.isClosed) {
        // Final frame `totalFrames` has inbound C2S (e.g. `C2S 0x69` or rejected `C2S 0x6B`):
        // process on exact frame `totalFrames` without stepping to `totalFrames + 1`.
        bridge.pumpInboundQueues()
      }
    }
    finalFrame = bridge.frame
  } finally {
    recordingActive = false
    unsubS2c()
    if (!bridge.isClosed) {
      bridge.endGame()
    }
  }

  return {
    callbacks,
    saves: capturedSaves,
    s2cByClient,
    finalFrame,
  }
}

describe('Phase 1 real-DLL 1.13c closed-realm oracle parity (all 14 scenarios)', () => {
  let manifest: RealmManifestFile
  let drlgBundleData: DrlgBundleData113c
  const fixturesById = new Map<string, RealmScenarioFixture>()

  beforeAll(async () => {
    manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as RealmManifestFile
    const resolver = await getSharedBootstrapResolver()
    const resolved = resolver({ act: 0, areaId: 1, difficulty: 0, mapSeed: 0x12345678 })
    if (resolved?.drlgBundleData === undefined) {
      throw new Error('Failed to load packed 1.13c DRLG bundle data from public/act-packs/tiles')
    }
    drlgBundleData = resolved.drlgBundleData

    for (const entry of manifest.scenarios) {
      const rawBytes = new Uint8Array(readFileSync(resolve(FIXTURES_DIR, entry.file)))
      expect(sha256Hex(rawBytes)).toBe(entry.sha256)
      const parsed = JSON.parse(Buffer.from(rawBytes).toString('utf8')) as RealmScenarioFixture
      fixturesById.set(entry.id, parsed)
    }
  })

  it('manifest pins all 14 stock 1.13c (no d2server.ini) recorded fixtures with valid SHA-256 digests', () => {
    expect(manifest.schemaVersion).toBe(1)
    expect(manifest.stock113c).toBe(true)
    expect(manifest.d2serverIni).toBe(false)
    const ids = manifest.scenarios.map((s) => s.id)
    expect(ids).toEqual(REQUIRED_PHASE1_SCENARIO_IDS)
    for (const id of REQUIRED_PHASE1_SCENARIO_IDS) {
      const fx = fixturesById.get(id)
      expect(fx).toBeDefined()
      expect(fx!.recordedWith.stock113c).toBe(true)
      expect(fx!.recordedWith.d2serverIni).toBe(false)
      expect(fx!.game.gameType).toBe(0)
    }
  })

  for (const scenarioId of REQUIRED_PHASE1_SCENARIO_IDS) {
    it(`[${scenarioId}] matches real 1.13c DLL byte-for-byte S2C, callback sequence, and save dumps`, () => {
      const fixture = fixturesById.get(scenarioId)
      if (fixture === undefined) {
        throw new Error(`Missing loaded fixture for scenario ${scenarioId}`)
      }

      const result = replayRealmFixture(fixture, drlgBundleData)

      // 1. S2C byte-for-byte parity per client against real D2Game.dll `D2Net.#10002` output
      const expectedClientIds = Object.keys(fixture.expectedS2cByClient).sort(
        (a, b) => Number(a) - Number(b),
      )
      for (const cidKey of expectedClientIds) {
        const cid = Number(cidKey)
        const expClient = fixture.expectedS2cByClient[cidKey]!
        expect(expClient.serverVsWireExactMatch).toBe(true)

        const actualPkts = result.s2cByClient.get(cid) ?? []
        const rawExpectedBytes = concatBytes(expClient.serverPackets.map((p) => fromHex(p.hex)))
        expect(rawExpectedBytes.byteLength).toBe(expClient.serverUncompressedByteLength)

        // Apply the repo's canonical symmetric uninitialized-stack-padding normalizer (strictly
        // the 9 disassembly-proven v1.13c opcodes, e.g. S2C 0x22 bytes +2/+0xA from 0x6FCAD570).
        const actualNormHexList = actualPkts.map((p) => normalizeS2cPacket113c(toHex(p.bytes)))
        const expectedNormHexList = expClient.serverPackets.map((p) =>
          normalizeS2cPacket113c(p.hex),
        )
        const actualBytes = concatBytes(actualNormHexList.map((h) => fromHex(h)))
        const expectedBytes = concatBytes(expectedNormHexList.map((h) => fromHex(h)))

        const pktsEqual =
          actualNormHexList.length === expectedNormHexList.length &&
          actualNormHexList.every((h, idx) => h === expectedNormHexList[idx])
        if (!pktsEqual) {
          const pktDiag = formatFirstPacketDiff(
            actualPkts,
            expClient.serverPackets,
            `[${scenarioId} client=${cid} (${expClient.charName})]`,
          )
          const byteDiag = formatFirstByteDiff(
            actualBytes,
            expectedBytes,
            `[${scenarioId} client=${cid} (${expClient.charName})]`,
          )
          throw new Error(`S2C parity divergence!\n${pktDiag}\n${byteDiag}`)
        }
        expect(actualBytes.byteLength).toBe(expectedBytes.byteLength)
        expect(actualPkts.length).toBe(expClient.serverPackets.length)
      }

      // 2. Callback sequence item-by-item parity (exact order, frame, and host-independent args)
      const expectedCallbacks = fixture.expectedCallbacks.map((cb) => normalizeExpectedCallback(cb))
      expect(result.callbacks.map((c) => c.name)).toEqual(fixture.summary.callbackNames)
      expect(result.callbacks).toEqual(expectedCallbacks)

      const saveDbCount = result.callbacks.filter((c) => c.name === 'SaveDatabaseCharacter').length
      const saveUnchCount = result.callbacks.filter((c) => c.name === 'SaveUnchanged').length
      const ladderCount = result.callbacks.filter((c) => c.name === 'UpdateCharacterLadder').length
      expect(saveDbCount).toBe(fixture.summary.saveDatabaseCharacterCount)
      expect(saveUnchCount).toBe(fixture.summary.saveUnchangedCount)
      expect(ladderCount).toBe(fixture.summary.updateCharacterLadderCount)

      // 3. Saved `.d2s` dumps: 2-byte prefix, valid checksum, parsed attributes/flags/dead-bit,
      //    and timestamp-normalized byte-for-byte parity vs real 1.13c DLL dumps.
      expect(result.saves.length).toBe(fixture.expectedSaves.length)
      for (let i = 0; i < fixture.expectedSaves.length; i++) {
        const expSave = fixture.expectedSaves[i]!
        const actSave = result.saves[i]!

        expect(actSave.charName).toBe(expSave.char)
        expect(actSave.accountName).toBe(expSave.acct)
        expect(actSave.playerData >>> 0).toBe(Number.parseInt(expSave.playerData, 16) >>> 0)

        expect(actSave.prefixedBytes.byteLength).toBe(expSave.size)
        const actPrefixLen = (actSave.prefixedBytes[0]! | (actSave.prefixedBytes[1]! << 8)) & 0xffff
        expect(actPrefixLen).toBe(expSave.prefixLen)
        expect(actSave.d2sBytes.byteLength).toBe(expSave.d2sSize)
        expect(expSave.checksumValid).toBe(true)
        expect(verifyD2sChecksum(actSave.d2sBytes)).toBe(true)

        const parsed = readD2s(actSave.d2sBytes)
        expect({
          name: parsed.name,
          classId: parsed.classId,
          level: parsed.level,
          statusFlags: parsed.statusFlags,
          isDead: (parsed.statusFlags & 0x08) !== 0,
          isHardcore: (parsed.statusFlags & 0x04) !== 0,
          gold: parsed.attributes.gold,
          strength: parsed.attributes.strength,
          statPts: parsed.attributes.statPts,
          hitpointsFixed: parsed.attributes.hitpointsFixed,
        }).toEqual({
          name: expSave.parsed.name,
          classId: expSave.parsed.classId,
          level: expSave.parsed.level,
          statusFlags: expSave.parsed.statusFlags,
          isDead: expSave.parsed.isDead,
          isHardcore: expSave.parsed.isHardcore,
          gold: expSave.parsed.gold,
          strength: expSave.parsed.strength,
          statPts: expSave.parsed.statPts,
          hitpointsFixed: expSave.parsed.hitpointsFixed,
        })

        const actNorm = normalizeD2sForOracleComparison(actSave.d2sBytes, true)
        const expNorm = normalizeD2sForOracleComparison(fromHex(expSave.d2sHex), false)
        if (toHex(actNorm) !== toHex(expNorm)) {
          throw new Error(
            formatFirstByteDiff(
              actNorm,
              expNorm,
              `[${scenarioId} save#${i} (${expSave.char}) normalized .d2s]`,
            ),
          )
        }
      }
    })
  }

  it('black-box acceptance: 0x6FC4A110 char name validation rejects malformed names before FindPlayerToken and UnlockDatabaseCharacter (+0x20) fires on alloc failure', () => {
    // Exhaustive `0x6FC4A110` boundary checks
    expect(validateRealmCharName_6FC4A110_113c('RealmHero')).toBe(true)
    expect(validateRealmCharName_6FC4A110_113c("O'Neill")).toBe(true)
    expect(validateRealmCharName_6FC4A110_113c('Dark-Knight')).toBe(true)
    expect(validateRealmCharName_6FC4A110_113c('Iron_Maiden')).toBe(true)
    expect(validateRealmCharName_6FC4A110_113c('A')).toBe(true)
    expect(validateRealmCharName_6FC4A110_113c('Abcdefghijklmno')).toBe(true)
    expect(validateRealmCharName_6FC4A110_113c('')).toBe(false)
    expect(validateRealmCharName_6FC4A110_113c('Abcdefghijklmnop')).toBe(false)
    expect(validateRealmCharName_6FC4A110_113c('-BadLead')).toBe(false)
    expect(validateRealmCharName_6FC4A110_113c('BadTrail_')).toBe(false)
    expect(validateRealmCharName_6FC4A110_113c("A'B-C")).toBe(false)
    expect(validateRealmCharName_6FC4A110_113c('Hero9')).toBe(false)
    expect(validateRealmCharName_6FC4A110_113c('Bad Space')).toBe(false)

    const tokenCalls: string[] = []
    const unlocks: D2gsRealmUnlockCharInfo113c[] = []
    const s2cOpcodesByClient = new Map<number, number[]>()

    const bridge = D2gsKernelBridge113c.createEmptyRealmGame({
      drlgBundleData,
      initSeed: 0x12345678,
      gameId: 1,
      shouldFailRealmClientAlloc: (_cid, name) => name === 'FailAlloc',
      realmHost: {
        setGameData: () => 0x47444154,
        findPlayerToken(charName) {
          tokenCalls.push(charName)
          return { accountName: 'TestAcct', playerData: 0x50524f42 }
        },
        getDatabaseCharacter() {},
        unlockDatabaseCharacter(info) {
          unlocks.push(info)
        },
      },
    })
    const unsub = bridge.onUncompressedS2CPacket((pkt) => {
      let list = s2cOpcodesByClient.get(pkt.clientId)
      if (list === undefined) {
        list = []
        s2cOpcodesByClient.set(pkt.clientId, list)
      }
      list.push(pkt.bytes[0]!)
    })

    try {
      // Invalid names in C2S 0x68 are silently dropped before `FindPlayerToken`
      for (const [cid, invalidName] of [
        [1, 'Hero123'],
        [2, '_Leading'],
        [3, 'Two-Dash-Name'],
      ] as const) {
        bridge.registerHeadlessClient(cid, {
          defaultCharName: 'Temp',
          defaultCharClass: 1,
          wireFormat: 'uncompressed',
          deferJoinTick: true,
          logonComplete: true,
        })
        bridge.feedC2SPacket(cid, encodeC2s68Packet(1, invalidName, 1, 0x1234))
        bridge.stepFrame()
        expect(s2cOpcodesByClient.get(cid) ?? []).toEqual([])
      }
      expect(tokenCalls).toEqual([])
      expect(unlocks).toEqual([])

      // Valid name whose client allocation fails triggers `UnlockDatabaseCharacter (+0x20)` + Queue-0 `0xB0`
      bridge.registerHeadlessClient(4, {
        defaultCharName: 'FailAlloc',
        defaultCharClass: 1,
        wireFormat: 'uncompressed',
        deferJoinTick: true,
        logonComplete: true,
      })
      bridge.feedC2SPacket(4, encodeC2s68Packet(1, 'FailAlloc', 1, 0x1234))
      bridge.stepFrame()

      expect(tokenCalls).toEqual(['FailAlloc'])
      expect(unlocks).toEqual([
        { gameData: 0x47444154, charName: 'FailAlloc', accountName: 'TestAcct' },
      ])
      expect(s2cOpcodesByClient.get(4) ?? []).toEqual([0xb0])
    } finally {
      unsub()
      bridge.endGame()
    }
  })
})
