/**
 * `#2107` (`[K9-13]`): Multi-Client (`2+` Players) Real-DLL Oracle Parity & Kernel Regression Suite.
 *
 * Covers:
 * 1. Wire-format contracts for `C2S 0x68` / canonical 6-byte `C2S 0x6C` (`D2Game:0x6FCEB0DB ->
 *    0x6FC4AAC0`, `framing-c2s.ts` compatibility, `totalSize < 0x2000`), `deterministicGzipSync`
 *    (`FLG = 0x00, MTIME = 0`), `buildMultiClientOracleScenarioJson`, and single-client neutrality.
 * 2. Fail-closed `compareMultiClientOracleWithRecording` & `replayPlayRecording113c` invariants
 *    (missing `s2cOutOfFrame`, header `clients` mismatch, unexpected client keys, missing
 *    `s2cByClient`, and per-client `s2cPostByClient` single-byte tamper detection).
 * 3. Narrow symmetric `S2C 0x26` type `0x06` (`WhisperEcho`) byte `+9` normalizer proof
 *    (`D2Game:0x6FCEDE9B`, `D2Client:0x6FB2F780`).
 * 4. Unit & live-bridge regression tests for `#2107` multi-client fixes: canonical 6-byte
 *    `C2S 0x6C` save upload + `7+len` framed chunk + `CLIENTS_FreeSaveDataBuffer` (`0x6FC69630`)
 *    cleanup + missing/incomplete/oversized `0x6C` Queue-0 `S2C 0xB4 [0x0E,0,0,0]` rejection on
 *    `C2S 0x6B` (`0x6FC761D1`), `0x6FD10090` direct scalar `GetTickCount` IAT read, `0x6FC90D90`
 *    trade cooldown tick, and `0x6FD10A70` default `switch` dispatch (including HC loot action `1`
 *    via `0x6FD10F40` and invite/cancel actions `6`/`7` via `0x6FD10870`/`0x6FD10900` without an
 *    `onDispatchAction` hook).
 * 5. End-to-end deterministic multi-client TS replay & deep protocol/state verification across all
 *    4 committed `K9-MP` real-DLL zero-divergence recordings (`joinFrame >= 3`, symmetric
 *    `oraclePackets === recordingPackets`, party/XP/loot/TP, trade cancel+swap, hostile/mute/
 *    squelch/17% PvP/ear/gold/0-XP-loss/respawn, chat/whisper/A1Q2 lockout `0x5E`/shared A1Q1 Den
 *    clear, plus exact trace anchors for `0x6FC9AC50` F66 targeted `0x2C` sound filter,
 *    `0x6FC9B0A0` F836 peer run `0x0F`, `0x6FC99BC4` F4878 stamina=0 `mode 3->2`, `0x6FCEB950` F231
 *    peer GetHit `0x0D`).
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'

import { SparseMemory113c } from '../../../src/server/mem/sparse-memory.ts'
import { PARTY_GetPlayerRelationState113c } from '../../../src/server/game/k2-sunit-spawn-w1-113c.ts'
import { PLAYERLIST_SetHostileDelayTick_6FD10090_113c } from '../../../src/server/game/k2-w2b8-113c.ts'
import { PLRTRADE_TryInitiatePlayerTrade_6FC90D90_113c } from '../../../src/server/game/k2-w4b3-113c.ts'
import { PARTY_DispatchRelationAction_6FD10A70_113c } from '../../../src/server/game/k2-w5b9-113c.ts'
import { resolveC2sPacketSize } from '../../../src/netproto/d2gs/framing-c2s.ts'
import { computeD2sChecksum, parseD2CapJsonl } from '../../../src/netproto/index.ts'
import {
  LocalKernelD2gsAdapter113c,
  isMultiClientPlayBundle113c,
  parsePlayRecordingBundle113c,
  type PlayRecordingBundle113c,
} from '../../../src/server-host/index.ts'
import { replayPlayRecording113c } from '../../../src/server-host/play-recording-replay-113c.ts'
import {
  buildOracleScenarioJson,
  strictLockstepViolations,
} from '../../../tools/oracle/import-play-recording.ts'
import { normalizeS2cPacket113c } from '../../../tools/oracle/lib/s2c-normalizer.ts'
import {
  buildMultiClientOracleScenarioJson,
  compareMultiClientOracleWithRecording,
  deterministicGzipSync,
  encodeC2s0x68Logon,
  encodeC2s0x6cSaveChunks,
  oracleQueue0InputsForMultiClient,
  replayMultiClientPlayRecording113c,
} from '../../../tools/oracle/multi-client-replay.ts'
import { getSharedBootstrapResolver } from '../play/play-recording-suite-helper.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const BOT_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/play/bot-recordings')
const PLAY_TOWN_WALK = resolve(REPO_ROOT, 'tests/fixtures/oracle/play/play-town-walk.d2play.json')

const K9_MP_FIXTURES = [
  'k9-mp-party-xp-loot-tp',
  'k9-mp-trade-window',
  'k9-mp-hostile-pvp-ear',
  'k9-mp-chat-whisper-quest-share',
] as const

interface TraceRow {
  readonly frame: number
  readonly s2cPreByClient?: Readonly<Record<string, readonly string[]>>
  readonly s2cByClient?: Readonly<Record<string, readonly string[]>>
  readonly s2cPostByClient?: Readonly<Record<string, readonly string[]>>
  readonly t0?: readonly (readonly number[])[]
  readonly t4?: readonly (readonly number[])[]
}

function loadMpFixture(name: (typeof K9_MP_FIXTURES)[number]): {
  readonly bundle: PlayRecordingBundle113c
  readonly gzRaw: Buffer
  readonly oracleText: string
  readonly header: Record<string, unknown>
  readonly rows: readonly TraceRow[]
} {
  const bundle = parsePlayRecordingBundle113c(
    JSON.parse(readFileSync(resolve(BOT_DIR, `${name}.d2play.json`), 'utf8')),
  )
  const gzRaw = readFileSync(resolve(BOT_DIR, `${name}.dll-trace.ndjson.gz`))
  const oracleText = gunzipSync(gzRaw).toString('utf8')
  const lines = oracleText.split('\n').filter((l) => l.trim().length > 0)
  const header = JSON.parse(lines[0]!) as Record<string, unknown>
  const rows = lines.slice(1).map((l) => JSON.parse(l) as TraceRow)
  return { bundle, gzRaw, oracleText, header, rows }
}

function collectClientS2cOpcodes(rows: readonly TraceRow[], cid: string): Set<string> {
  const ops = new Set<string>()
  for (const r of rows) {
    for (const bucket of [r.s2cPreByClient?.[cid], r.s2cByClient?.[cid], r.s2cPostByClient?.[cid]]) {
      if (bucket === undefined) continue
      for (const hex of bucket) {
        ops.add(hex.slice(0, 2).toLowerCase())
      }
    }
  }
  return ops
}

function collectAllClientS2c(
  rows: readonly TraceRow[],
  cid: string,
): Array<{ readonly frame: number; readonly phase: 'pre' | 'in' | 'post'; readonly hex: string }> {
  const out: Array<{
    readonly frame: number
    readonly phase: 'pre' | 'in' | 'post'
    readonly hex: string
  }> = []
  for (const r of rows) {
    for (const [phase, list] of [
      ['pre', r.s2cPreByClient?.[cid]],
      ['in', r.s2cByClient?.[cid]],
      ['post', r.s2cPostByClient?.[cid]],
    ] as const) {
      if (list === undefined) continue
      for (const hex of list) {
        out.push({ frame: r.frame, phase, hex: hex.toLowerCase() })
      }
    }
  }
  return out
}

function extractT0Row(row: TraceRow, unitId: number): readonly number[] | undefined {
  return row.t0?.find((u) => u[0] === unitId)
}

describe('[#2107] Multi-client (2+ players) harness contracts & fail-closed gates', () => {
  it('encodes C2S 0x68 logon, C2S 0x6C <=255B save chunks, and deterministic gzip headers (FLG=0, MTIME=0)', () => {
    const logon = encodeC2s0x68Logon(3, 'MpPal', 1, 12345)
    expect(logon.byteLength).toBe(37)
    expect(logon[0]).toBe(0x68)
    const dv = new DataView(logon.buffer)
    expect(dv.getUint32(1, true)).toBe(12345)
    expect(dv.getUint16(5, true)).toBe(1)
    expect(logon[7]).toBe(3)
    expect(dv.getUint32(8, true)).toBe(0x0d)
    expect(Buffer.from(logon.subarray(21, 26)).toString('ascii')).toBe('MpPal')
    expect(logon[26]).toBe(0)

    // Canonical 1.13c 6-byte C2S 0x6C header (D2Game:0x6FCEB0DB -> 0x6FC4AAC0):
    // [0x6C, u8 nChunkLen, u32 LE nTotalSize, u8 data[nChunkLen]] (dwSaveArg178=0 server-side).
    const fakeSave = new Uint8Array(600)
    for (let i = 0; i < fakeSave.length; i++) fakeSave[i] = (i * 37 + 11) & 0xff
    const chunks = encodeC2s0x6cSaveChunks(fakeSave)
    expect(chunks.map((c) => c[1])).toEqual([255, 255, 90])
    const reassembled = new Uint8Array(600)
    let off = 0
    for (const ch of chunks) {
      const chunkLen = ch[1]!
      expect(ch[0]).toBe(0x6c)
      expect(ch.byteLength).toBe(6 + chunkLen)
      expect(new DataView(ch.buffer, ch.byteOffset, ch.byteLength).getUint32(2, true)).toBe(600)
      // Compatible with D2Net:0x6FBF66AB / framing-c2s.ts TCP wire length (chunkLen + 7).
      const tcpFramed = new Uint8Array(ch.byteLength + 1)
      tcpFramed.set(ch, 0)
      expect(resolveC2sPacketSize(tcpFramed, 0)).toBe(chunkLen + 7)
      reassembled.set(ch.subarray(6), off)
      off += chunkLen
    }
    expect(reassembled).toEqual(fakeSave)
    // D2Game:0x6FCEB0DB requires 0 < totalSize < 0x2000.
    expect(() => encodeC2s0x6cSaveChunks(new Uint8Array(0))).toThrow(/0x1FFF/)
    expect(() => encodeC2s0x6cSaveChunks(new Uint8Array(0x2000))).toThrow(/0x1FFF/)
    expect(() => encodeC2s0x6cSaveChunks(new Uint8Array(0x2001))).toThrow(/0x1FFF/)

    const gz = deterministicGzipSync(Buffer.from('{"schema":"d2oracle/1"}\n', 'utf8'))
    expect(gz[0]).toBe(0x1f)
    expect(gz[1]).toBe(0x8b)
    expect(gz[3]).toBe(0x00) // FLG
    expect(gz.readUInt32LE(4)).toBe(0) // MTIME
    expect(gz[9]).toBe(0x03) // OS=Unix
  })

  it('preserves single-client scenario neutrality while emitting multi-client clients[] and per-client inputs', () => {
    const single = parsePlayRecordingBundle113c(JSON.parse(readFileSync(PLAY_TOWN_WALK, 'utf8')))
    expect(isMultiClientPlayBundle113c(single)).toBe(false)
    const singleJson = buildOracleScenarioJson(single, 'play-town-walk', '/tmp/s.d2s')
    expect('clients' in singleJson).toBe(false)

    const { bundle: mp } = loadMpFixture('k9-mp-trade-window')
    expect(isMultiClientPlayBundle113c(mp)).toBe(true)
    const mpJson = buildMultiClientOracleScenarioJson(mp, 'k9-mp-trade-window', {
      '1': '/tmp/c1.d2s',
      '2': '/tmp/c2.d2s',
    })
    expect(mpJson.oracleS2cOutOfFrame).toBe(true)
    expect(mpJson.clients).toEqual([
      { clientId: 1, joinFrame: 2, charName: 'MpSorc', charClass: 1, save: '/tmp/c1.d2s' },
      { clientId: 2, joinFrame: 4, charName: 'MpPal', charClass: 3, save: '/tmp/c2.d2s' },
    ])
    const inputs = mpJson.inputs as Array<{ clientId: number; frame: number; c2s: string }>
    expect(inputs.some((i) => i.clientId === 1)).toBe(true)
    expect(inputs.some((i) => i.clientId === 2)).toBe(true)
  })

  it('compareMultiClientOracleWithRecording fails closed on missing OOF flag, client-count mismatch, and Client 2 s2cPostByClient tamper', () => {
    const { bundle, oracleText } = loadMpFixture('k9-mp-trade-window')
    const lines = oracleText.split('\n')
    const hdr = JSON.parse(lines[0]!) as Record<string, unknown>

    // 1. Missing s2cOutOfFrame
    const noOof = [JSON.stringify({ ...hdr, s2cOutOfFrame: false }), ...lines.slice(1)].join('\n')
    expect(() => compareMultiClientOracleWithRecording(noOof, bundle, bundle.scenario)).toThrow(
      /s2cOutOfFrame/,
    )

    // 2. Client count mismatch
    const wrongCnt = [JSON.stringify({ ...hdr, clients: 3 }), ...lines.slice(1)].join('\n')
    expect(() => compareMultiClientOracleWithRecording(wrongCnt, bundle, bundle.scenario)).toThrow(
      /clients=3/,
    )

    // 3. Flip a single byte in Client 2's post-join s2cPostByClient (or s2cByClient) stream
    let tamperedFrame = -1
    const tamperedLines = lines.map((ln, idx) => {
      if (idx === 0 || tamperedFrame !== -1 || ln.trim().length === 0) return ln
      const row = JSON.parse(ln) as {
        frame: number
        s2cPostByClient?: Record<string, string[]>
      }
      const c2Post = row.s2cPostByClient?.['2']
      if (row.frame > 4 && Array.isArray(c2Post) && c2Post.length > 0) {
        tamperedFrame = row.frame
        const orig = c2Post[0]!
        const lastByte = (Number.parseInt(orig.slice(-2), 16) ^ 0x01).toString(16).padStart(2, '0')
        return JSON.stringify({
          ...row,
          s2cPostByClient: {
            ...row.s2cPostByClient,
            '2': [`${orig.slice(0, -2)}${lastByte}`, ...c2Post.slice(1)],
          },
        })
      }
      return ln
    })
    expect(tamperedFrame).toBeGreaterThan(4)
    const cmp = compareMultiClientOracleWithRecording(
      tamperedLines.join('\n'),
      bundle,
      bundle.scenario,
      { expectedQueue0: oracleQueue0InputsForMultiClient(bundle.scenario) },
    )
    expect(cmp.firstDivergenceClientId).toBe(2)
    expect(cmp.firstDivergence?.frame).toBe(tamperedFrame)
    expect(cmp.matchingFrames).toBe(cmp.framesCompared - 1)
    expect(cmp.byClient['2']?.firstDivergence?.frame).toBe(tamperedFrame)
    expect(cmp.byClient['1']?.firstDivergence).toBeNull()

    // 4. Reject unexpected client key in s2cByClient
    const extraKeyLines = lines.map((ln, idx) => {
      if (idx !== 3 || ln.trim().length === 0) return ln
      const row = JSON.parse(ln) as { s2cByClient?: Record<string, string[]> }
      return JSON.stringify({
        ...row,
        s2cByClient: { ...row.s2cByClient, '3': ['8f'] },
      })
    })
    expect(() =>
      compareMultiClientOracleWithRecording(extraKeyLines.join('\n'), bundle, bundle.scenario),
    ).toThrow(/unexpected client key "3"/)

    // 5. Reject missing s2cByClient on a frame >= 2
    const missingMapLines = lines.map((ln, idx) => {
      if (idx !== 3 || ln.trim().length === 0) return ln
      const row = JSON.parse(ln) as Record<string, unknown>
      const { s2cByClient: _omitted, ...rest } = row
      return JSON.stringify(rest)
    })
    expect(() =>
      compareMultiClientOracleWithRecording(missingMapLines.join('\n'), bundle, bundle.scenario),
    ).toThrow(/missing required "s2cByClient"/)

    // 6. Single-client replayPlayRecording113c fails closed on multi-client bundles
    expect(() => replayPlayRecording113c(bundle)).toThrow(/replayMultiClientPlayRecording113c/)
  })

  it('normalizes only uninitialized byte +9 of S2C 0x26 type 0x06 (WhisperEcho), keeping all other chat types & semantic bytes intact', () => {
    const echoA = '260600000000000002a74d70486f7374006f6d7700'
    const echoB = '260600000000000002004d70486f7374006f6d7700'
    expect(normalizeS2cPacket113c(echoA)).toBe(echoB)
    expect(normalizeS2cPacket113c(echoB)).toBe(echoB)

    // Semantic byte +8 (bColor) and text bytes remain strictly unmasked.
    const echoDiffColor = '260600000000000005004d70486f7374006f6d7700'
    expect(normalizeS2cPacket113c(echoDiffColor)).not.toBe(echoB)

    // Public chat (type 0x01) and whisper receive (type 0x02) are NEVER masked.
    const pubChat = '260100020100000005ff4d70486f737400686900'
    const whisperRecv = '260200000000000002ff4d7050616c00686900'
    expect(normalizeS2cPacket113c(pubChat)).toBe(pubChat)
    expect(normalizeS2cPacket113c(whisperRecv)).toBe(whisperRecv)
  })
})

describe('[#2107] Unit regression tests for multi-client kernel fixes', () => {
  it('PLAYERLIST_SetHostileDelayTick (0x6FD10090) reads direct scalar virtual tick at 0x6FD18D10 (never dereferencing mapped addresses) and honors hooks.getTickCount', () => {
    const m = new SparseMemory113c()
    const pPlr = 0x10000
    const pPlrData = 0x11000
    m.fill(pPlr, 0x100, 0)
    m.fill(pPlrData, 0x180, 0)
    m.setU32(pPlr + 0x00, 0) // UNIT_PLAYER
    m.setU32(pPlr + 0x14, pPlrData)

    // Case A: scalar virtual clock stored directly at 0x6FD18D10
    m.setU32(0x6fd18d10, 0x0010_2340)
    PLAYERLIST_SetHostileDelayTick_6FD10090_113c(m, pPlr, pPlr, 0)
    expect(m.u32(pPlrData + 0x160)).toBe(0x0010_2340)

    // Case B: scalar value that happens to collide with a mapped page is NOT dereferenced as a pointer
    const mappedTickValue = 0x0010_5000
    m.setU32(mappedTickValue, 0xdead_beef)
    m.setU32(0x6fd18d10, mappedTickValue)
    PLAYERLIST_SetHostileDelayTick_6FD10090_113c(m, pPlr, pPlr, 0)
    expect(m.u32(pPlrData + 0x160)).toBe(mappedTickValue)

    // Case C: explicit hooks.getTickCount override
    PLAYERLIST_SetHostileDelayTick_6FD10090_113c(m, pPlr, pPlr, 0, {
      getTickCount: () => 0x0055_6677,
    })
    expect(m.u32(pPlrData + 0x160)).toBe(0x0055_6677)
  })

  it('PLRTRADE_TryInitiatePlayerTrade (0x6FC90D90) reads scalar virtual clock tick from 0x6FD18D10 when onGetTickCount hook is omitted', () => {
    const m = new SparseMemory113c()
    const pGame = 0x30000
    const pSrc = 0x31000
    const pTgt = 0x32000
    const pSrcData = 0x33000
    const pTgtData = 0x34000
    const pSrcClient = 0x35000
    m.fill(pGame, 0x1200, 0)
    m.setU32(pGame + 0x70, 1) // bExpansion = 1 (not classic Diablo drop-blocked)
    for (const a of [pSrc, pTgt, pSrcData, pTgtData]) {
      m.fill(a, 0x200, 0)
    }
    m.fill(pSrcClient, 0x500, 0)
    const pHeadBuf = 0x37000
    m.fill(pHeadBuf, 0x220, 0)
    m.setU32(pSrcClient + 0x1b8, pHeadBuf)
    m.setU32(pSrcClient + 0x1bc, pHeadBuf)
    m.setU32(pSrc + 0x0c, 1)
    m.setU32(pSrc + 0x14, pSrcData)
    m.setU32(pSrcData + 0x54, 0x0010_4000) // dwLastTradeWarnTick (> 0x3e8 ago)
    m.setU32(pSrcData + 0x9c, pSrcClient)
    m.setU32(pTgt + 0x0c, 2)
    m.setU32(pTgt + 0x14, pTgtData)
    m.setU32(pTgtData + 0x58, 0x0010_5000) // dwTradeCancelTick (< 0x1388 ago)
    // Virtual clock at 0x6FD18D10 = 0x0010_5800 -> enters cooldown warn branch and writes 0x0010_5800 to pSrcData + 0x54
    // (old bug defaulted ebpTick to 0, failing the warn branch and leaving +0x54 untouched).
    m.setU32(0x6fd18d10, 0x0010_5800)
    PLRTRADE_TryInitiatePlayerTrade_6FC90D90_113c(m, pSrc, pTgt, pGame)
    expect(m.u32(pSrcData + 0x54)).toBe(0x0010_5800)
  })

  it('PARTY_DispatchRelationAction (0x6FD10A70) maps action indices to the 8 D2Game@0x6FD1A3B0 handlers by default', () => {
    const m = new SparseMemory113c()
    const pGame = 0x40000
    const pSrc = 0x42000
    const pTgt = 0x43000
    m.fill(pGame, 0x1400, 0)
    m.fill(pSrc, 0x100, 0)
    m.fill(pTgt, 0x100, 0)
    m.setU32(pSrc + 0x0c, 1)
    m.setU32(pTgt + 0x0c, 2)
    // Link target player (unitId = 2) into pGame + 0x1120 player hash bucket 2
    m.setU32(pGame + 0x1120 + 2 * 4, pTgt)
    // Verify custom dispatch hook still sees exact 0x6FD1A3B0 handler VA for all 8 actions
    const expectedVas: Readonly<Record<number, number>> = {
      1: 0x6fd10f40,
      2: 0x6fd10ee0,
      3: 0x6fd10e80,
      4: 0x6fd11130,
      6: 0x6fd10870,
      7: 0x6fd10900,
      8: 0x6fd10d50,
      9: 0x6fd110f0,
    }
    for (const [actStr, va] of Object.entries(expectedVas)) {
      const act = Number(actStr)
      let seenVa = 0
      PARTY_DispatchRelationAction_6FD10A70_113c(m, 2, act, pGame, pSrc, 1, (_m, fn) => {
        seenVa = fn >>> 0
      })
      expect(seenVa, `action ${act}`).toBe(va)
    }
  })

  it('gameType=2 bridge enforces canonical 6B C2S 0x6C, rejects oversized/missing/partial uploads with Queue-0 S2C 0xB4 [0x0E], frees save buffer (0x6FC69630), and runs default 0x6FD10A70 switch for actions 1 (HC loot) & 6->7 (invite/cancel)', async () => {
    const resolver = await getSharedBootstrapResolver()
    const hostD2s = new Uint8Array(
      readFileSync(resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k9/k9-mp-sorc-host.d2s')),
    )
    const palD2s = new Uint8Array(
      readFileSync(resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k9/k9-mp-pal-guest.d2s')),
    )
    const adapter = new LocalKernelD2gsAdapter113c({
      charName: 'MpSorc',
      d2s: hostD2s,
      difficulty: 0,
      gameType: 2,
      mapSeed: 0x12345678,
      resolveAreaBootstrap: resolver,
    })
    const pktsByCid = new Map<
      number,
      Array<{ readonly queue: number; readonly bytes: Uint8Array }>
    >()
    const unsub = adapter.bridge.onUncompressedS2CPacket((pkt) => {
      let list = pktsByCid.get(pkt.clientId)
      if (list === undefined) {
        list = []
        pktsByCid.set(pkt.clientId, list)
      }
      list.push({ queue: pkt.queue, bytes: pkt.bytes.slice() })
    })
    try {
      const m = adapter.bridge.m
      const pGame = adapter.bridge.pGame
      adapter.bridge.stepFrame()

      // (a) Oversized C2S 0x6C (totalSize = 0x2000) is dropped -> C2S 0x6B emits 5B Queue-0
      //     S2C 0xB4 [0x0E, 0, 0, 0], sets dwClientState=5, and NEVER clones Client 1.
      const h2 = adapter.bridge.registerHeadlessClient(2, {
        defaultCharName: 'NoSavePal',
        defaultCharClass: 3,
        wireFormat: 'uncompressed',
        deferJoinTick: true,
        logonComplete: true,
      })
      adapter.bridge.feedC2SPacket(2, encodeC2s0x68Logon(3, 'NoSavePal', 1, 0x12345678))
      adapter.bridge.feedC2SPacket(
        2,
        new Uint8Array([0x6c, 4, 0x00, 0x20, 0x00, 0x00, 0x55, 0xaa, 0x55, 0xaa]),
      )
      adapter.bridge.feedC2SPacket(2, new Uint8Array([0x6b]))
      adapter.bridge.stepFrame()
      const c2Err = (pktsByCid.get(2) ?? []).find((p) => p.queue === 0 && p.bytes[0] === 0xb4)
      expect(c2Err?.bytes).toEqual(new Uint8Array([0xb4, 0x0e, 0x00, 0x00, 0x00]))
      expect(h2.getPlayerPtr()).toBe(0)
      expect(h2.getClientState()).toBe(5)
      expect(m.u32((h2.pClient + 0x17c) >>> 0)).toBe(0)
      expect(m.u32((h2.pClient + 0x180) >>> 0)).toBe(0)

      // (b) Incomplete C2S 0x6C upload (only 1 of N chunks) -> C2S 0x6B rejects with error 0x0E
      //     and frees the partial save buffer.
      const palChunks = encodeC2s0x6cSaveChunks(palD2s)
      expect(palChunks.length).toBeGreaterThan(1)
      const h3 = adapter.bridge.registerHeadlessClient(3, {
        defaultCharName: 'PartPal',
        defaultCharClass: 3,
        wireFormat: 'uncompressed',
        deferJoinTick: true,
        logonComplete: true,
      })
      adapter.bridge.feedC2SPacket(3, encodeC2s0x68Logon(3, 'PartPal', 1, 0x12345678))
      adapter.bridge.feedC2SPacket(3, palChunks[0]!)
      adapter.bridge.feedC2SPacket(3, new Uint8Array([0x6b]))
      adapter.bridge.stepFrame()
      const c3Err = (pktsByCid.get(3) ?? []).find((p) => p.queue === 0 && p.bytes[0] === 0xb4)
      expect(c3Err?.bytes).toEqual(new Uint8Array([0xb4, 0x0e, 0x00, 0x00, 0x00]))
      expect(h3.getPlayerPtr()).toBe(0)
      expect(h3.getClientState()).toBe(5)
      expect(m.u32((h3.pClient + 0x17c) >>> 0)).toBe(0)
      expect(m.u32((h3.pClient + 0x180) >>> 0)).toBe(0)

      // (b2) R4-BUG-1: completed short uploads (totalSize = 1, 7, 8, 64, 0xAE, incl. dwVersion=96
      //      at +0x04 so 0x6FC73170 would otherwise read unloaded bytes at +0x04/+0xAB) must reject
      //      cleanly with Queue-0 S2C 0xB4 [0x09], free buffers, clear +0x3D4 bit 0x08, and leave
      //      pGame->nClients (+0x8C) === 1.
      let shortCid = 10
      for (const sz of [1, 7, 8, 64, 0xae]) {
        const cid = shortCid++
        const nm = `Shrt${sz}`
        const payload = new Uint8Array(sz)
        if (sz >= 8) {
          const dv = new DataView(payload.buffer)
          dv.setUint32(0, 0xaa55aa55, true)
          dv.setUint32(4, 96, true) // > 0x5B triggers +0x0C/+0x30/+0x34/+0xAB in 0x6FC73170
        }
        const hs = adapter.bridge.registerHeadlessClient(cid, {
          defaultCharName: nm,
          defaultCharClass: 3,
          wireFormat: 'uncompressed',
          deferJoinTick: true,
          logonComplete: true,
        })
        adapter.bridge.feedC2SPacket(cid, encodeC2s0x68Logon(3, nm, 1, 0x12345678))
        for (const ch of encodeC2s0x6cSaveChunks(payload)) {
          adapter.bridge.feedC2SPacket(cid, ch)
        }
        adapter.bridge.feedC2SPacket(cid, new Uint8Array([0x6b]))
        expect(() => adapter.bridge.stepFrame(), `totalSize=${sz}`).not.toThrow()
        const err = (pktsByCid.get(cid) ?? []).find((p) => p.queue === 0 && p.bytes[0] === 0xb4)
        expect(err?.bytes, `totalSize=${sz}`).toEqual(new Uint8Array([0xb4, 0x09, 0x00, 0x00, 0x00]))
        expect(hs.getPlayerPtr(), `totalSize=${sz}`).toBe(0)
        expect(hs.getClientState(), `totalSize=${sz}`).toBe(5)
        expect(m.u32((hs.pClient + 0x17c) >>> 0), `totalSize=${sz}`).toBe(0)
        expect(m.u32((hs.pClient + 0x180) >>> 0), `totalSize=${sz}`).toBe(0)
        expect(m.u32((hs.pClient + 0x3d4) >>> 0) & 0x18, `totalSize=${sz}`).toBe(0)
        expect(m.u32((pGame + 0x8c) >>> 0), `totalSize=${sz}`).toBe(1)
      }

      // (b3) R4-BUG-2: checksum-valid save with corrupted 0x2C9..0x2CA NPC intro magic (expected
      //      0x7701 per D2Game:0x6FD0B440) must reject cleanly with S2C 0xB4 [0x09], free buffers,
      //      and unlink without throwing RangeError out of normalizeInitialNpcIntroBuffer113c.
      const badNpcD2s = palD2s.slice()
      badNpcD2s[0x2c9] = 0x00
      badNpcD2s[0x2ca] = 0x00
      const badNpcDv = new DataView(badNpcD2s.buffer, badNpcD2s.byteOffset, badNpcD2s.byteLength)
      badNpcDv.setUint32(0x0c, 0, true)
      badNpcDv.setUint32(0x0c, computeD2sChecksum(badNpcD2s) >>> 0, true)
      const hNpc = adapter.bridge.registerHeadlessClient(20, {
        defaultCharName: 'BadNpc',
        defaultCharClass: 3,
        wireFormat: 'uncompressed',
        deferJoinTick: true,
        logonComplete: true,
      })
      adapter.bridge.feedC2SPacket(20, encodeC2s0x68Logon(3, 'BadNpc', 1, 0x12345678))
      for (const ch of encodeC2s0x6cSaveChunks(badNpcD2s)) {
        adapter.bridge.feedC2SPacket(20, ch)
      }
      adapter.bridge.feedC2SPacket(20, new Uint8Array([0x6b]))
      expect(() => adapter.bridge.stepFrame(), 'badNpcIntro').not.toThrow()
      const npcErr = (pktsByCid.get(20) ?? []).find((p) => p.queue === 0 && p.bytes[0] === 0xb4)
      expect(npcErr?.bytes).toEqual(new Uint8Array([0xb4, 0x09, 0x00, 0x00, 0x00]))
      expect(hNpc.getPlayerPtr()).toBe(0)
      expect(hNpc.getClientState()).toBe(5)
      expect(m.u32((hNpc.pClient + 0x17c) >>> 0)).toBe(0)
      expect(m.u32((hNpc.pClient + 0x180) >>> 0)).toBe(0)
      expect(m.u32((hNpc.pClient + 0x3d4) >>> 0) & 0x18).toBe(0)
      expect(m.u32((pGame + 0x8c) >>> 0)).toBe(1)

      // (c) Valid canonical 6-byte C2S 0x6C upload (plus trailing pad byte on final chunk to
      //     confirm 7+chunkLen framing-c2s.ts compatibility) loads distinct Paladin (class 3)
      //     and frees pClient save buffer via CLIENTS_FreeSaveDataBuffer (0x6FC69630).
      const h4 = adapter.bridge.registerHeadlessClient(4, {
        defaultCharName: 'MpPal',
        defaultCharClass: 3,
        wireFormat: 'uncompressed',
        deferJoinTick: true,
        logonComplete: true,
      })
      adapter.bridge.feedC2SPacket(4, encodeC2s0x68Logon(3, 'MpPal', 1, 0x12345678))
      for (let i = 0; i < palChunks.length; i++) {
        const ch = palChunks[i]!
        if (i === palChunks.length - 1) {
          const framed7 = new Uint8Array(ch.byteLength + 1)
          framed7.set(ch, 0)
          expect(resolveC2sPacketSize(framed7, 0)).toBe(ch[1]! + 7)
          adapter.bridge.feedC2SPacket(4, framed7)
        } else {
          adapter.bridge.feedC2SPacket(4, ch)
        }
      }
      adapter.bridge.feedC2SPacket(4, new Uint8Array([0x6b]))
      adapter.bridge.stepFrame()
      const p1 = adapter.handle.getPlayerPtr()
      const p4 = h4.getPlayerPtr()
      const p4Id = h4.getPlayerUnitId()
      expect(p4).not.toBe(0)
      expect(m.u32((p4 + 0x04) >>> 0)).toBe(3) // Paladin, not Sorceress (1)
      expect(m.u32((h4.pClient + 0x17c) >>> 0)).toBe(0)
      expect(m.u32((h4.pClient + 0x180) >>> 0)).toBe(0)
      expect(m.u32((h4.pClient + 0x3d4) >>> 0) & 0x10).toBe(0)
      expect((pktsByCid.get(4) ?? []).some((p) => p.queue === 0 && p.bytes[0] === 0xb4)).toBe(false)

      // (d) Direct PARTY_DispatchRelationAction_6FD10A70_113c default switch (NO onDispatchAction
      //     bypass!) covering action 1 (0x6FD10F40 HC loot enable/disable) & actions 6->7
      //     (0x6FD10870 invite -> 0x6FD10900 cancel invite).
      const c4Before = (pktsByCid.get(4) ?? []).length
      const pC1Flags = (adapter.handle.pClient + 0x0a) >>> 0
      m.setU8(pC1Flags, (m.u8(pC1Flags) | 0x04) & 0xff) // enable Hardcore flag on source client
      expect(PARTY_DispatchRelationAction_6FD10A70_113c(m, p4Id, 1, pGame, p1, 1)).toBe(0)
      expect(PARTY_DispatchRelationAction_6FD10A70_113c(m, p4Id, 1, pGame, p1, 0)).toBe(0)

      expect(PARTY_DispatchRelationAction_6FD10A70_113c(m, p4Id, 6, pGame, p1, 0)).toBe(0)
      expect(PARTY_GetPlayerRelationState113c(m, p1, p4) & 0xffff).toBe(4) // invited
      expect(PARTY_GetPlayerRelationState113c(m, p4, p1) & 0xffff).toBe(2) // pending invite
      expect(PARTY_DispatchRelationAction_6FD10A70_113c(m, p4Id, 7, pGame, p1, 0)).toBe(0)
      expect(PARTY_GetPlayerRelationState113c(m, p1, p4) & 0xffff).toBe(0) // cancelled
      expect(PARTY_GetPlayerRelationState113c(m, p4, p1) & 0xffff).toBe(0)

      adapter.bridge.stepFrame()
      const c4After = (pktsByCid.get(4) ?? []).slice(c4Before).map((p) => p.bytes)
      const rel5aActions = c4After
        .filter((b) => b[0] === 0x5a && b[1] === 0x07)
        .map((b) => b[7]!)
      // 0x02 = HC loot allowed (female Sorc), 0x0b = HC loot revoked, 0x05 = invite, 0x06 = cancel
      expect(rel5aActions).toEqual(expect.arrayContaining([0x02, 0x0b, 0x05, 0x06]))
      // S2C 0x8C (11B): [0x8C, u32 dwOwnerGuid@1..4, u32 dwTargetGuid@5..8, u16 wFlags@9..10]
      const rel8cFlags = c4After
        .filter((b) => b[0] === 0x8c && b.byteLength === 11)
        .map((b) => (b[9]! | (b[10]! << 8)) & 0xffff)
      expect(rel8cFlags).toEqual([0x0001, 0x0000])
      // S2C 0x8B (6B): [0x8B, u32 dwUnitId@1..4, u8 bRelationState@5] (2=pending invite -> 0=cleared)
      const rel8bStates = c4After.filter((b) => b[0] === 0x8b && b.byteLength === 6).map((b) => b[5]!)
      expect(rel8bStates).toEqual([2, 0])
    } finally {
      unsub()
    }
  }, 30_000)
})

describe('[#2107] Committed K9-MP 2-client real-DLL parity recordings (all 4 scenarios)', () => {
  it('enforces joinFrame >= 3, s2cOutOfFrame: true, deterministic gzip headers, and zero strict lockstep violations on all 4 fixtures', () => {
    for (const name of K9_MP_FIXTURES) {
      const { bundle, gzRaw, oracleText, header } = loadMpFixture(name)
      expect(gzRaw[3], `${name}: gzip FLG=0x00`).toBe(0x00)
      expect(gzRaw.readUInt32LE(4), `${name}: gzip MTIME=0`).toBe(0)
      expect(header.s2cOutOfFrame, `${name}: s2cOutOfFrame`).toBe(true)
      expect(header.clients, `${name}: header.clients`).toBe(2)

      const clients = bundle.scenario.clients ?? []
      expect(clients.length, `${name}: 2 clients`).toBe(2)
      expect(clients.find((c) => c.clientId === 1)?.joinFrame).toBe(2)
      expect(clients.find((c) => c.clientId === 2)?.joinFrame).toBeGreaterThanOrEqual(3)

      const cmp = compareMultiClientOracleWithRecording(oracleText, bundle, bundle.scenario, {
        expectedQueue0: oracleQueue0InputsForMultiClient(bundle.scenario),
      })
      expect(cmp.firstDivergence, `${name}: zero S2C divergence`).toBeNull()
      expect(cmp.matchingFrames, `${name}: full match`).toBe(cmp.framesCompared)
      expect(cmp.oraclePackets, `${name}: symmetric total packet counts`).toBe(cmp.recordingPackets)
      for (const cid of ['1', '2']) {
        expect(cmp.byClient[cid]?.oraclePackets, `${name}: cid=${cid} symmetric counts`).toBe(
          cmp.byClient[cid]?.recordingPackets,
        )
      }
      expect(strictLockstepViolations(cmp), `${name}: zero strict violations`).toEqual([])
    }
  })

  it('replays k9-mp-trade-window and k9-mp-hostile-pvp-ear deterministically (byte-identical across two runs)', async () => {
    const resolver = await getSharedBootstrapResolver()
    for (const name of ['k9-mp-trade-window', 'k9-mp-hostile-pvp-ear'] as const) {
      const { bundle } = loadMpFixture(name)
      const r1 = replayMultiClientPlayRecording113c(bundle, { resolveAreaBootstrap: resolver })
      const r2 = replayMultiClientPlayRecording113c(bundle, { resolveAreaBootstrap: resolver })
      expect(r1.firstMismatch, `${name}: r1 mismatch`).toBeNull()
      expect(r2.firstMismatch, `${name}: r2 mismatch`).toBeNull()
      expect(r1.replayed.d2capByClient, `${name}: deterministic across runs`).toEqual(
        r2.replayed.d2capByClient,
      )
    }
  }, 30_000)

  it('k9-mp-party-xp-loot-tp: verifies C2S 0x5E invite/accept/leave, S2C 0x8B/0x8C/0x8D, shared proximity XP, loot pickup, and cross-player TP', () => {
    const { bundle, rows } = loadMpFixture('k9-mp-party-xp-loot-tp')
    const partyActions = bundle.scenario.inputs
      .filter((i) => i.c2s.toLowerCase().startsWith('5e'))
      .map((i) => i.c2s.slice(2, 4).toLowerCase())
    expect(partyActions).toEqual(expect.arrayContaining(['06', '08', '09']))
    expect(bundle.scenario.inputs.some((i) => i.c2s.toLowerCase().startsWith('16'))).toBe(true)
    expect(bundle.scenario.inputs.some((i) => i.c2s.toLowerCase().startsWith('20'))).toBe(true)

    const c1Ops = collectClientS2cOpcodes(rows, '1')
    const c2Ops = collectClientS2cOpcodes(rows, '2')
    for (const op of ['5a', '5b', '60', '82', '8b', '8c', '8d']) {
      expect(c1Ops.has(op), `cid=1 S2C 0x${op}`).toBe(true)
      expect(c2Ops.has(op), `cid=2 S2C 0x${op}`).toBe(true)
    }

    // t0 columns: [0..7]=id,class,mode,x,y,seedLo,seedHi,level; [8..21]=stats [0,1,2,3,6,7,8,9,10,11,12,13,14,15] -> xp=idx 19
    const f5 = rows.find((r) => r.frame === 5)!
    const fLast = rows[rows.length - 1]!
    const p1Start = extractT0Row(f5, 1)!
    const p2Start = extractT0Row(f5, 2)!
    const p1End = extractT0Row(fLast, 1)!
    const p2End = extractT0Row(fLast, 2)!
    expect(p1End[19]!).toBeGreaterThan(p1Start[19]!) // shared XP on P1
    expect(p2End[19]!).toBeGreaterThan(p2Start[19]!) // shared XP on P2
    // P2 entered Blood Moor (area 2) and returned to Rogue Encampment (area 1) via P1's TP
    expect(rows.some((r) => extractT0Row(r, 2)?.[7] === 2)).toBe(true)
    expect(p2End[7]).toBe(1)
  })

  it('k9-mp-trade-window: verifies cancel rollback, uncheck, S2C 0x77/0x78/0x79, and atomic item + gold swap (5000->4700 / 3000->3300)', () => {
    const { bundle, rows } = loadMpFixture('k9-mp-trade-window')
    const tradeBtns = bundle.scenario.inputs
      .filter((i) => i.c2s.toLowerCase().startsWith('4f'))
      .map((i) => i.c2s.slice(2, 4).toLowerCase())
    expect(tradeBtns).toEqual(expect.arrayContaining(['02', '03', '04', '07', '08']))

    for (const cid of ['1', '2']) {
      const ops = collectClientS2cOpcodes(rows, cid)
      for (const op of ['77', '78', '79']) {
        expect(ops.has(op), `cid=${cid} S2C 0x${op}`).toBe(true)
      }
    }

    // stat 14 (gold) is index 20 in t0 row
    const f5 = rows.find((r) => r.frame === 5)!
    const fLast = rows[rows.length - 1]!
    expect(extractT0Row(f5, 1)![20]).toBe(5000)
    expect(extractT0Row(f5, 2)![20]).toBe(3000)
    expect(extractT0Row(fLast, 1)![20]).toBe(4700)
    expect(extractT0Row(fLast, 2)![20]).toBe(3300)
    // Verify El (r01, class 610) & Eld (r02, class 611) swapped ownerId (t4 idx 10)
    const r01Start = f5.t4?.find((it) => it[1] === 610)
    const r02Start = f5.t4?.find((it) => it[1] === 611)
    const r01End = fLast.t4?.find((it) => it[1] === 610)
    const r02End = fLast.t4?.find((it) => it[1] === 611)
    expect(r01Start?.[10]).toBe(1)
    expect(r02Start?.[10]).toBe(2)
    expect(r01End?.[10]).toBe(2)
    expect(r02End?.[10]).toBe(1)
  })

  it('k9-mp-hostile-pvp-ear: verifies mute/squelch/hostile (0x5D), 17% PvP scaling, ear + gold drop, 0 XP loss, peer 0x0D GetHit, and 0x41 respawn', () => {
    const { bundle, rows } = loadMpFixture('k9-mp-hostile-pvp-ear')
    const relButtons = bundle.scenario.inputs
      .filter((i) => i.c2s.toLowerCase().startsWith('5d'))
      .map((i) => i.c2s.slice(2, 4).toLowerCase())
    expect(relButtons).toEqual(expect.arrayContaining(['02', '03', '04']))
    expect(bundle.scenario.inputs.some((i) => i.c2s.toLowerCase() === '41')).toBe(true)

    for (const cid of ['1', '2']) {
      const ops = collectClientS2cOpcodes(rows, cid)
      for (const op of ['5a', '74', '8c', '8e']) {
        expect(ops.has(op), `cid=${cid} S2C 0x${op}`).toBe(true)
      }
    }

    const f5 = rows.find((r) => r.frame === 5)!
    const fLast = rows[rows.length - 1]!
    const p2Start = extractT0Row(f5, 2)!
    const p2End = extractT0Row(fLast, 2)!
    const p2MaxHp = p2Start[13]! // stat 7
    const p2StartXp = p2Start[19]! // stat 13
    const p2StartGold = p2Start[20]! // stat 14

    // 17% PvP scaling: P2 survives at least one hit (0 < hp < maxHp) before dying (mode 0 or 17)
    expect(
      rows.some((r) => {
        const p2 = extractT0Row(r, 2)
        return p2 !== undefined && p2[12]! > 0 && p2[12]! < p2MaxHp
      }),
    ).toBe(true)
    expect(rows.some((r) => extractT0Row(r, 2)?.[2] === 17)).toBe(true)
    // Ear item dropped on ground (itemMode=3, earLevel idx 28 > 0)
    expect(rows.some((r) => r.t4?.some((it) => it[2] === 3 && it[28]! > 0))).toBe(true)
    // PvP gold dropped, 0 XP loss on PK, respawned in Area 1 alive
    expect(p2End[20]!).toBeLessThan(p2StartGold)
    expect(p2End[19]!).toBe(p2StartXp)
    expect(p2End[7]).toBe(1)
    expect(p2End[12]!).toBeGreaterThan(0)
    // Regression anchor for Fix 6 (`0x6FCEB950` peer S2C 0x0D GetHit mode 0x06 on cid=1 for unit 2)
    expect(
      collectAllClientS2c(rows, '1').some((p) => p.hex.startsWith('0d000200000006')),
    ).toBe(true)
    // Regression anchor for Fix 5 (`0x6FC9AC50` targeted NPC greeting 0x2C on F66 not leaked to cid=1)
    const f66 = rows.find((r) => r.frame === 66)!
    expect((f66.s2cByClient?.['2'] ?? []).some((h) => h.startsWith('2c'))).toBe(true)
    expect((f66.s2cByClient?.['1'] ?? []).some((h) => h.startsWith('2c'))).toBe(false)
  })

  it('k9-mp-chat-whisper-quest-share: verifies chat/whisper/echo, A1Q2 lockout 0x5E, shared A1Q1 clear, peer 0x0F spawn sync, and stamina=0 walk transition', () => {
    const { bundle, rows } = loadMpFixture('k9-mp-chat-whisper-quest-share')
    const c1Pkts = collectAllClientS2c(rows, '1')
    const c2Pkts = collectAllClientS2c(rows, '2')

    // Public chat (0x26 type 0x01) on both, whisper recv (0x02) on cid=1, whisper echo (0x06) on cid=2, unknown target (0x5A type 0x04)
    expect(c1Pkts.some((p) => p.hex.startsWith('2601'))).toBe(true)
    expect(c2Pkts.some((p) => p.hex.startsWith('2601'))).toBe(true)
    expect(c1Pkts.some((p) => p.hex.startsWith('2602'))).toBe(true)
    expect(c2Pkts.some((p) => p.hex.startsWith('2606'))).toBe(true)
    expect(c1Pkts.some((p) => p.hex.startsWith('5a04'))).toBe(true)

    // A1Q2 creator-completed lockout via S2C 0x5E (byte[3] === 0x00) on BOTH DLL trace and TS d2cap for cid=2
    const dllC2_5e = c2Pkts.find((p) => p.frame === 4 && p.hex.startsWith('5e'))
    expect(dllC2_5e?.hex.slice(0, 10)).toBe('5e01010001')
    const tsC2_5e = parseD2CapJsonl(bundle.d2capByClient!['2']!).records.find(
      (r) => r.dir === 's2c' && r.hex.toLowerCase().startsWith('5e'),
    )
    expect(tsC2_5e?.hex.toLowerCase().slice(0, 10)).toBe('5e01010001')

    // Shared A1Q1 Den of Evil countdown (S2C 0x5D: 5..1 remaining) & shared final S2C 0x28 Q1=0x2012 on BOTH clients
    for (const [label, pkts, expectedQ2] of [
      ['cid=1', c1Pkts, 0x0001],
      ['cid=2', c2Pkts, 0x0000],
    ] as const) {
      expect(pkts.some((p) => p.hex === '5d0120040500'), `${label}: 5 left`).toBe(true)
      expect(pkts.some((p) => p.hex === '5d0120040100'), `${label}: 1 left`).toBe(true)
      const q28s = pkts.filter((p) => p.hex.startsWith('28') && p.hex.length === 206)
      const lastBuf = Buffer.from(q28s[q28s.length - 1]!.hex, 'hex')
      expect(lastBuf.readUInt16LE(9), `${label}: A1Q1 cleared & reward pending`).toBe(0x2012)
      expect(lastBuf.readUInt16LE(11), `${label}: A1Q2 word`).toBe(expectedQ2)
    }

    // Regression anchor for Fix 7 (`0x6FC9B0A0` peer running spawn emits 0x0F mode 0x17 between 0xAA and 0x76)
    const f836 = rows.find((r) => r.frame === 836)?.s2cByClient?.['1'] ?? []
    const idxAa = f836.findIndex((h) => h.startsWith('aa0002000000'))
    const idx0f = f836.findIndex((h) => h.startsWith('0f000200000017'))
    const idx76 = f836.findIndex((h) => h.startsWith('760002000000'))
    expect(idxAa).toBeGreaterThanOrEqual(0)
    expect(idx0f).toBeGreaterThan(idxAa)
    expect(idx76).toBeGreaterThan(idx0f)

    // Regression anchor for Fix 8 (`0x6FC99BC4..0x6FC99BD5` stamina=0 mid-run switches mode 3->2 + broadcasts 0x0F walk)
    expect(
      rows.some((r, idx) => {
        if (idx === 0) return false
        const prev = extractT0Row(rows[idx - 1]!, 1)
        const cur = extractT0Row(r, 1)
        return prev !== undefined && cur !== undefined && prev[2] === 3 && cur[2] === 2 && cur[16] === 0
      }),
    ).toBe(true)
  })
})
