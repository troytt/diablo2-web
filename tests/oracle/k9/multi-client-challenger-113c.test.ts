/**
 * `#2107` (`[K9-13]`): Independent Challenger Adversarial Regression Suite.
 *
 * Complements `multi-client-parity-113c.test.ts` with deep boundary, tamper,
 * stream-framing, 3-client determinism, downstream-metrics, fixture-hygiene,
 * shell-guard, and full-table kernel-fix behavioral coverage.
 */

import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'

import { STATLIST_GetUnitStat113c, STATLIST_SetUnitStat113c } from '../../../src/server/common/statlist.ts'
import { UNITROOM_RefreshUnit113c, UNITS_GetRoom113c } from '../../../src/server/common/unit.ts'
import { UNIT_SendFullUnitSyncToClient113c } from '../../../src/server/game/boot-init-gap-a-113c.ts'
import { D2GAME_MONSTER_SyncMonsterUnitToClient113c } from '../../../src/server/game/boot-init-gap-b-113c.ts'
import { PLAYERLIST_SetHostileDelayTick_6FD10090_113c } from '../../../src/server/game/k2-w2b8-113c.ts'
import { CLIENTS_AppendSaveDataChunk_6FC6A190_113c } from '../../../src/server/game/k2-w4b2-113c.ts'
import { PLRTRADE_TryInitiatePlayerTrade_6FC90D90_113c } from '../../../src/server/game/k2-w4b3-113c.ts'
import { PARTY_DispatchRelationAction_6FD10A70_113c } from '../../../src/server/game/k2-w5b9-113c.ts'
import { PLAYER_DrainRunStamina113c } from '../../../src/server/game/replay-kernel-113c.ts'
import { EVENT_SetEventFull113c } from '../../../src/server/game/timer-wheel.ts'
import { SparseMemory113c } from '../../../src/server/mem/sparse-memory.ts'
import { beginVaTrace113c, endVaTrace113c } from '../../../src/server/va-trace-113c.ts'
import { resolveC2sPacketSize } from '../../../src/netproto/d2gs/framing-c2s.ts'
import { createMemoryStreamPair, parseD2CapJsonl } from '../../../src/netproto/index.ts'
import {
  LocalKernelD2gsAdapter113c,
  parsePlayRecordingBundle113c,
  type PlayRecordingBundle113c,
} from '../../../src/server-host/index.ts'
import { replayPlayRecording113c } from '../../../src/server-host/play-recording-replay-113c.ts'
import { createUnitStateProbe, type OracleQueue0Input } from '../../../tools/oracle/import-play-recording.ts'
import { normalizeS2cPacket113c } from '../../../tools/oracle/lib/s2c-normalizer.ts'
import {
  compareMultiClientOracleWithRecording,
  encodeC2s0x68Logon,
  encodeC2s0x6cSaveChunks,
  recordMultiClientBundle113c,
  replayMultiClientPlayRecording113c,
} from '../../../tools/oracle/multi-client-replay.ts'
import { extractTraceEvidence } from '../../../tools/oracle/report-parity-metrics.ts'
import { getSharedBootstrapResolver } from '../play/play-recording-suite-helper.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const BOT_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/play/bot-recordings')
const SAVE_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k9')

const K9_MP_FIXTURES = [
  'k9-mp-party-xp-loot-tp',
  'k9-mp-trade-window',
  'k9-mp-hostile-pvp-ear',
  'k9-mp-chat-whisper-quest-share',
] as const

const K9_MP_SAVES = [
  'k9-mp-sorc-host.d2s',
  'k9-mp-pal-guest.d2s',
  'k9-mp-sorc-a1q2done.d2s',
] as const

interface RawTraceRow {
  readonly frame: number
  readonly q0?: readonly unknown[]
  readonly s2cPre?: readonly string[]
  readonly s2c?: readonly string[]
  readonly s2cPost?: readonly string[]
  readonly s2cPreByClient?: Readonly<Record<string, readonly string[]>>
  readonly s2cByClient?: Readonly<Record<string, readonly string[]>>
  readonly s2cPostByClient?: Readonly<Record<string, readonly string[]>>
  readonly s2cOverflow?: boolean
  readonly t0?: readonly (readonly number[])[]
  readonly t4?: readonly (readonly number[])[]
  readonly st?: readonly (readonly number[])[]
}

function hasD2GameVa(hits: ReadonlySet<string>, va: number): boolean {
  const lower = va.toString(16).toLowerCase()
  const upper = lower.toUpperCase()
  return hits.has(`D2Game:0x${upper}`) || hits.has(`D2Game:0x${lower}`)
}

function loadMpFixture(name: (typeof K9_MP_FIXTURES)[number]): {
  readonly bundle: PlayRecordingBundle113c
  readonly gzRaw: Buffer
  readonly oracleText: string
  readonly lines: readonly string[]
} {
  const bundle = parsePlayRecordingBundle113c(
    JSON.parse(readFileSync(resolve(BOT_DIR, `${name}.d2play.json`), 'utf8')),
  )
  const gzRaw = readFileSync(resolve(BOT_DIR, `${name}.dll-trace.ndjson.gz`))
  const oracleText = gunzipSync(gzRaw).toString('utf8')
  const lines = oracleText.split('\n')
  return { bundle, gzRaw, oracleText, lines }
}

function mutateTraceFrame(
  lines: readonly string[],
  targetFrame: number,
  mutator: (row: RawTraceRow) => Record<string, unknown>,
): string {
  let mutated = false
  const out = lines.map((line, idx) => {
    if (idx === 0 || line.trim().length === 0) return line
    const row = JSON.parse(line) as RawTraceRow
    if (row.frame !== targetFrame) return line
    mutated = true
    return JSON.stringify(mutator(row))
  })
  if (!mutated) {
    throw new Error(`mutateTraceFrame: frame ${targetFrame} not found`)
  }
  return out.join('\n')
}

function flipHexByte(hex: string, byteOffset: number): string {
  const pos = byteOffset * 2
  const flipped = (Number.parseInt(hex.slice(pos, pos + 2), 16) ^ 0x01)
    .toString(16)
    .padStart(2, '0')
  return `${hex.slice(0, pos)}${flipped}${hex.slice(pos + 2)}`
}

function computeD2sChecksum(bytes: Uint8Array): number {
  let acc = 0
  for (let i = 0; i < bytes.byteLength; i++) {
    const b = i >= 12 && i < 16 ? 0 : bytes[i]!
    const carry = (acc >>> 31) & 1
    acc = (((acc << 1) | carry) + b) >>> 0
  }
  return acc >>> 0
}

describe('[#2107] Challenger adversarial regressions: C2S 0x6C & stream framing', () => {
  it('enforces 1..0x1FFF encode bounds, assembles exact 0x1FFF via 0x6FC6A190, rejects invalid 0x6C with Queue-0 0xB4 [0x0E] in gameType=1 & 2, and accepts all-7+len chunks over attachClientStream', async () => {
    // 1. Encoder boundary coverage: 1B, maxChunk clamp (0 -> 1), max 0x1FFF (33 chunks), 0 & 0x2000 throw.
    const oneByte = encodeC2s0x6cSaveChunks(new Uint8Array([0x42]))
    expect(oneByte).toHaveLength(1)
    expect(oneByte[0]).toEqual(new Uint8Array([0x6c, 1, 1, 0, 0, 0, 0x42]))

    const clamped = encodeC2s0x6cSaveChunks(new Uint8Array(10), 0)
    expect(clamped).toHaveLength(10)
    expect(clamped.every((c) => c[1] === 1 && c.byteLength === 7)).toBe(true)

    const maxSave = new Uint8Array(0x1fff)
    for (let i = 0; i < maxSave.length; i++) maxSave[i] = (i * 13 + 7) & 0xff
    const maxChunks = encodeC2s0x6cSaveChunks(maxSave)
    expect(maxChunks).toHaveLength(33)
    expect(maxChunks.reduce((sum, c) => sum + c[1]!, 0)).toBe(0x1fff)
    for (const ch of maxChunks) {
      expect(ch[0]).toBe(0x6c)
      expect(ch.byteLength).toBe(6 + ch[1]!)
      expect(new DataView(ch.buffer, ch.byteOffset, ch.byteLength).getUint32(2, true)).toBe(0x1fff)
    }
    expect(() => encodeC2s0x6cSaveChunks(new Uint8Array(0))).toThrow(/0x1FFF/)
    expect(() => encodeC2s0x6cSaveChunks(new Uint8Array(0x2000))).toThrow(/0x1FFF/)

    // 2. Direct full 0x1FFF assembly via CLIENTS_AppendSaveDataChunk_6FC6A190_113c.
    const sm = new SparseMemory113c()
    sm.setU32(0x6fd31c18, 1)
    const pCl = 0x20000
    sm.fill(pCl, 0x520, 0)
    sm.setU32(pCl + 0x00, 9)
    sm.setU32(0x6fd307b8 + 9 * 4, pCl)
    const pData = 0x30000
    let lastRc = 0
    for (let idx = 0; idx < maxChunks.length; idx++) {
      const ch = maxChunks[idx]!
      const n = ch[1]!
      for (let i = 0; i < n; i++) sm.setU8(pData + i, ch[6 + i]!)
      lastRc = CLIENTS_AppendSaveDataChunk_6FC6A190_113c(sm, 9, pData, n, 0x1fff, 0)
      if (idx < maxChunks.length - 1) expect(lastRc).toBe(0)
    }
    expect(lastRc).toBe(1)
    expect(sm.u32(pCl + 0x180)).toBe(0x1fff)
    expect(sm.u32(pCl + 0x3d4) & 0x08).toBe(0x08)
    const pAssembled = sm.u32(pCl + 0x17c)
    expect(pAssembled).not.toBe(0)
    expect(sm.u8(pAssembled)).toBe(maxSave[0])
    expect(sm.u8(pAssembled + 0x1ffe)).toBe(maxSave[0x1ffe])

    // 3. Bridge gameType=2: missing, totalSize=0, chunkLen=0, truncated, totalSize=0x2000, partial 0x1FFF -> 0x0E + freed buffer.
    const resolver = await getSharedBootstrapResolver()
    const hostD2s = new Uint8Array(readFileSync(resolve(SAVE_DIR, 'k9-mp-sorc-host.d2s')))
    const palD2s = new Uint8Array(readFileSync(resolve(SAVE_DIR, 'k9-mp-pal-guest.d2s')))
    const host2D2s = new Uint8Array(readFileSync(resolve(SAVE_DIR, 'k9-mp-sorc-a1q2done.d2s')))

    const ad2 = new LocalKernelD2gsAdapter113c({
      charName: 'MpSorc',
      d2s: hostD2s,
      difficulty: 0,
      gameType: 2,
      mapSeed: 12345,
      resolveAreaBootstrap: resolver,
    })
    const m = ad2.bridge.m
    const pkts = new Map<number, Array<{ readonly q: number; readonly hex: string }>>()
    const unsub2 = ad2.bridge.onUncompressedS2CPacket((p) => {
      const list = pkts.get(p.clientId) ?? []
      list.push({ q: p.queue, hex: Buffer.from(p.bytes).toString('hex') })
      pkts.set(p.clientId, list)
    })
    try {
      ad2.bridge.stepFrame()

      const badCases: ReadonlyArray<readonly [number, string, readonly Uint8Array[]]> = [
        [2, 'MissPal', []],
        [3, 'ZeroSz', [new Uint8Array([0x6c, 2, 0, 0, 0, 0, 1, 2])]],
        [4, 'ZeroLen', [new Uint8Array([0x6c, 0, 10, 0, 0, 0])]],
        [5, 'TruncPkt', [new Uint8Array([0x6c, 10, 10, 0, 0, 0, 1, 2, 3, 4])]],
        [6, 'OverMax', [new Uint8Array([0x6c, 4, 0x00, 0x20, 0, 0, 1, 2, 3, 4])]],
        [7, 'ShortHdr', [new Uint8Array([0x6c, 1, 1, 0, 0])]],
      ]
      for (const [cid, name, chunks] of badCases) {
        const h = ad2.bridge.registerHeadlessClient(cid, {
          defaultCharName: name,
          defaultCharClass: 3,
          wireFormat: 'uncompressed',
          deferJoinTick: true,
          logonComplete: true,
        })
        ad2.bridge.feedC2SPacket(cid, encodeC2s0x68Logon(3, name, 1, 12345))
        for (const ch of chunks) ad2.bridge.feedC2SPacket(cid, ch)
        ad2.bridge.feedC2SPacket(cid, new Uint8Array([0x6b]))
        ad2.bridge.stepFrame()

        const errPkt = (pkts.get(cid) ?? []).find((p) => p.q === 0 && p.hex.startsWith('b4'))
        expect(errPkt?.hex, name).toBe('b40e000000')
        expect(h.getPlayerPtr(), name).toBe(0)
        expect(h.getClientState(), name).toBe(5)
        expect(m.u32((h.pClient + 0x17c) >>> 0), `${name} +0x17c`).toBe(0)
        expect(m.u32((h.pClient + 0x180) >>> 0), `${name} +0x180`).toBe(0)
      }

      // Partial 0x1FFF (32 * 255 = 8160B < 8191B) allocates buffer, then 0x6B rejects & frees.
      const hPart = ad2.bridge.registerHeadlessClient(8, {
        defaultCharName: 'PartMax',
        defaultCharClass: 3,
        wireFormat: 'uncompressed',
        deferJoinTick: true,
        logonComplete: true,
      })
      ad2.bridge.feedC2SPacket(8, encodeC2s0x68Logon(3, 'PartMax', 1, 12345))
      for (let i = 0; i < 32; i++) ad2.bridge.feedC2SPacket(8, maxChunks[i]!)
      ad2.bridge.stepFrame()
      expect(m.u32((hPart.pClient + 0x17c) >>> 0)).not.toBe(0)
      expect(m.u32((hPart.pClient + 0x180) >>> 0)).toBe(32 * 255)
      ad2.bridge.feedC2SPacket(8, new Uint8Array([0x6b]))
      ad2.bridge.stepFrame()
      expect((pkts.get(8) ?? []).find((p) => p.q === 0 && p.hex.startsWith('b4'))?.hex).toBe(
        'b40e000000',
      )
      expect(hPart.getPlayerPtr()).toBe(0)
      expect(hPart.getClientState()).toBe(5)
      expect(m.u32((hPart.pClient + 0x17c) >>> 0)).toBe(0)
      expect(m.u32((hPart.pClient + 0x180) >>> 0)).toBe(0)

      // All chunks framed as 7+chunkLen (D2Net:0x6FBF66AB / framing-c2s.ts) via feedC2SPacket.
      const hFeed7 = ad2.bridge.registerHeadlessClient(9, {
        defaultCharName: 'MpPal',
        defaultCharClass: 3,
        wireFormat: 'uncompressed',
        deferJoinTick: true,
        logonComplete: true,
      })
      ad2.bridge.feedC2SPacket(9, encodeC2s0x68Logon(3, 'MpPal', 1, 12345))
      for (const ch of encodeC2s0x6cSaveChunks(palD2s)) {
        const framed7 = new Uint8Array(ch.byteLength + 1)
        framed7.set(ch, 0)
        framed7[ch.byteLength] = 0xee
        expect(resolveC2sPacketSize(framed7, 0)).toBe(ch[1]! + 7)
        ad2.bridge.feedC2SPacket(9, framed7)
      }
      ad2.bridge.feedC2SPacket(9, new Uint8Array([0x6b]))
      ad2.bridge.stepFrame()
      expect(hFeed7.getPlayerPtr()).not.toBe(0)
      expect(m.u32((hFeed7.getPlayerPtr() + 0x04) >>> 0)).toBe(3)
      expect(hFeed7.getClientState()).toBe(4)
      expect(m.u32((hFeed7.pClient + 0x17c) >>> 0)).toBe(0)
      expect(m.u32((hFeed7.pClient + 0x180) >>> 0)).toBe(0)
      expect((pkts.get(9) ?? []).some((p) => p.q === 0 && p.hex.startsWith('b4'))).toBe(false)

      // End-to-end TCP framing path via attachClientStream (D2gsC2sFramer -> resolveC2sPacketSize -> 7+len).
      const [clientStream, serverStream] = createMemoryStreamPair()
      const hStream = ad2.bridge.attachClientStream(serverStream, {
        clientId: 10,
        defaultCharName: 'MpHost',
        defaultCharClass: 1,
        wireFormat: 'uncompressed',
        deferJoinTick: true,
        logonComplete: true,
      })
      clientStream.write(encodeC2s0x68Logon(1, 'MpHost', 1, 12345))
      for (const ch of encodeC2s0x6cSaveChunks(host2D2s)) {
        const framed7 = new Uint8Array(ch.byteLength + 1)
        framed7.set(ch, 0)
        clientStream.write(framed7)
      }
      clientStream.write(new Uint8Array([0x6b]))
      ad2.bridge.stepFrame()
      expect(hStream.getPlayerPtr()).not.toBe(0)
      expect(hStream.getClientState()).toBe(4)
      expect(m.u32((hStream.pClient + 0x17c) >>> 0)).toBe(0)
      expect(m.u32((hStream.pClient + 0x180) >>> 0)).toBe(0)
    } finally {
      unsub2()
    }

    // 4. gameType=1 (Open Battle.net) must also reject missing C2S 0x6C with Queue-0 0xB4 [0x0E].
    const ad1 = new LocalKernelD2gsAdapter113c({
      charName: 'MpSorc',
      d2s: hostD2s,
      difficulty: 0,
      gameType: 1,
      mapSeed: 12345,
      resolveAreaBootstrap: resolver,
    })
    const gt1Pkts: Array<{ readonly q: number; readonly hex: string }> = []
    const unsub1 = ad1.bridge.onUncompressedS2CPacket((p) => {
      if (p.clientId === 2) gt1Pkts.push({ q: p.queue, hex: Buffer.from(p.bytes).toString('hex') })
    })
    try {
      ad1.bridge.stepFrame()
      const hGt1 = ad1.bridge.registerHeadlessClient(2, {
        defaultCharName: 'OpenPal',
        defaultCharClass: 3,
        wireFormat: 'uncompressed',
        deferJoinTick: true,
        logonComplete: true,
      })
      ad1.bridge.feedC2SPacket(2, encodeC2s0x68Logon(3, 'OpenPal', 1, 12345))
      ad1.bridge.feedC2SPacket(2, new Uint8Array([0x6b]))
      ad1.bridge.stepFrame()
      expect(gt1Pkts.find((p) => p.q === 0 && p.hex.startsWith('b4'))?.hex).toBe('b40e000000')
      expect(hGt1.getPlayerPtr()).toBe(0)
      expect(hGt1.getClientState()).toBe(5)
    } finally {
      unsub1()
    }
  })
})

describe('[#2107] Challenger adversarial regressions: multi-client tamper, unitStateProbe & S2C 0x2606 mask', () => {
  it('catches 100% of per-client stream, map, pong, bundle, replay & q0-tuple tampers and fails closed on single-client replay', async () => {
    const { bundle, oracleText, lines } = loadMpFixture('k9-mp-trade-window')
    const rows = lines
      .slice(1)
      .filter((l) => l.trim().length > 0)
      .map((l) => JSON.parse(l) as RawTraceRow)

    // Locate concrete frames with non-empty packets for Client 1 & Client 2.
    const c2InRow = rows.find((r) => r.frame > 4 && (r.s2cByClient?.['2']?.length ?? 0) > 0)!
    const c2PostRow = rows.find((r) => r.frame > 4 && (r.s2cPostByClient?.['2']?.length ?? 0) > 0)!
    const c1InRow = rows.find((r) => r.frame > 4 && (r.s2cByClient?.['1']?.length ?? 0) > 0)!
    const c2JoinRow = rows.find((r) => r.frame === 4)!
    expect(c2InRow && c2PostRow && c1InRow && c2JoinRow).toBeTruthy()

    // (a) Single-byte flip in Client 2 s2cByClient (post-join)
    const rC2In = compareMultiClientOracleWithRecording(
      mutateTraceFrame(lines, c2InRow.frame, (r) => ({
        ...r,
        s2cByClient: {
          ...r.s2cByClient,
          '2': [flipHexByte(r.s2cByClient!['2']![0]!, r.s2cByClient!['2']![0]!.length / 2 - 1), ...r.s2cByClient!['2']!.slice(1)],
        },
      })),
      bundle,
      bundle.scenario,
    )
    expect(rC2In.firstDivergence?.frame).toBe(c2InRow.frame)
    expect(rC2In.firstDivergenceClientId).toBe(2)

    // (b) Single-byte flip in Client 2 s2cByClient on joinFrame (F4)
    const c2JoinIn = c2JoinRow.s2cByClient?.['2'] ?? []
    if (c2JoinIn.length > 0) {
      const rC2JoinIn = compareMultiClientOracleWithRecording(
        mutateTraceFrame(lines, 4, (r) => ({
          ...r,
          s2cByClient: {
            ...r.s2cByClient,
            '2': [flipHexByte(c2JoinIn[0]!, c2JoinIn[0]!.length / 2 - 1), ...c2JoinIn.slice(1)],
          },
        })),
        bundle,
        bundle.scenario,
      )
      expect(rC2JoinIn.firstDivergence?.frame).toBe(4)
      expect(rC2JoinIn.firstDivergenceClientId).toBe(2)
    }

    // (c) Single-byte flip in Client 2 s2cPostByClient
    const rC2Post = compareMultiClientOracleWithRecording(
      mutateTraceFrame(lines, c2PostRow.frame, (r) => ({
        ...r,
        s2cPostByClient: {
          ...r.s2cPostByClient,
          '2': [flipHexByte(r.s2cPostByClient!['2']![0]!, r.s2cPostByClient!['2']![0]!.length / 2 - 1), ...r.s2cPostByClient!['2']!.slice(1)],
        },
      })),
      bundle,
      bundle.scenario,
    )
    expect(rC2Post.firstDivergence?.frame).toBe(c2PostRow.frame)
    expect(rC2Post.firstDivergenceClientId).toBe(2)

    // (d) Single-byte flip in Client 2 joinFrame s2cPreByClient 0x95 sync group
    const rC2Sync = compareMultiClientOracleWithRecording(
      mutateTraceFrame(lines, 4, (r) => ({
        ...r,
        s2cPreByClient: {
          ...r.s2cPreByClient,
          '2': r.s2cPreByClient!['2']!.map((h) =>
            h.startsWith('95') ? flipHexByte(h, h.length / 2 - 1) : h,
          ),
        },
      })),
      bundle,
      bundle.scenario,
    )
    expect(rC2Sync.joinSyncMatches).toBe(false)
    expect(rC2Sync.firstDivergence?.frame).toBe(4)
    expect(rC2Sync.firstDivergenceClientId).toBe(2)

    // (e) Unexpected pre-join F3 packet for Client 2
    const rC2PreJoin = compareMultiClientOracleWithRecording(
      mutateTraceFrame(lines, 3, (r) => ({
        ...r,
        s2cByClient: { ...r.s2cByClient, '2': ['8f'] },
      })),
      bundle,
      bundle.scenario,
    )
    expect(rC2PreJoin.firstDivergence?.frame).toBe(3)
    expect(rC2PreJoin.firstDivergenceClientId).toBe(2)

    // (f) Single-byte flip in Client 1 s2cByClient
    const rC1In = compareMultiClientOracleWithRecording(
      mutateTraceFrame(lines, c1InRow.frame, (r) => ({
        ...r,
        s2cByClient: {
          ...r.s2cByClient,
          '1': [flipHexByte(r.s2cByClient!['1']![0]!, r.s2cByClient!['1']![0]!.length / 2 - 1), ...r.s2cByClient!['1']!.slice(1)],
        },
      })),
      bundle,
      bundle.scenario,
    )
    expect(rC1In.firstDivergence?.frame).toBe(c1InRow.frame)
    expect(rC1In.firstDivergenceClientId).toBe(1)

    // (g) Unexpected client key "3" in every *ByClient map, missing s2cByClient, and s2cOverflow
    for (const field of ['s2cPreByClient', 's2cByClient', 's2cPostByClient'] as const) {
      expect(
        () =>
          compareMultiClientOracleWithRecording(
            mutateTraceFrame(lines, 5, (r) => ({ ...r, [field]: { ...r[field], '3': ['00'] } })),
            bundle,
            bundle.scenario,
          ),
        `unexpected key "3" in ${field}`,
      ).toThrow()
    }
    expect(() =>
      compareMultiClientOracleWithRecording(
        mutateTraceFrame(lines, 5, (r) => {
          const copy: Record<string, unknown> = { ...r }
          delete copy['s2cByClient']
          return copy
        }),
        bundle,
        bundle.scenario,
      ),
    ).toThrow()
    expect(() =>
      compareMultiClientOracleWithRecording(
        mutateTraceFrame(lines, 5, (r) => ({ ...r, s2cOverflow: true })),
        bundle,
        bundle.scenario,
      ),
    ).toThrow()

    // (h) Client 2 joinFrame unexpected prefix 0x8F pong
    const c2CapLines = bundle.d2capByClient!['2']!.split('\n')
    c2CapLines.splice(
      1,
      0,
      JSON.stringify({
        t: 1000 + 4 * 40,
        conn: 'game',
        dir: 's2c',
        hex: '8f0000000000000000000000000000000000000000000000000000000000000000',
      }),
    )
    const rPong = compareMultiClientOracleWithRecording(
      oracleText,
      { ...bundle, d2capByClient: { ...bundle.d2capByClient!, '2': c2CapLines.join('\n') } },
      bundle.scenario,
    )
    expect(rPong.firstDivergence).not.toBeNull()
    expect(rPong.firstDivergenceClientId).toBe(2)
    expect(rPong.joinHandshakePongs).toBe(2)
    expect(rPong.joinHandshakePongIsLast).toBe(false)

    // (i) Queue-0 tuple clientId mismatch vs exact match
    const rQ0Mismatch = compareMultiClientOracleWithRecording(
      mutateTraceFrame(lines, 5, (r) => ({ ...r, q0: [[1, '6d0102030405060708']] })),
      bundle,
      bundle.scenario,
      {
        expectedQueue0: [
          { frame: 5, clientId: 2, c2s: '6d0102030405060708' },
        ] as unknown as readonly OracleQueue0Input[],
      },
    )
    expect(rQ0Mismatch.queue0InputsMatchScenario).toBe(false)
    const rQ0Match = compareMultiClientOracleWithRecording(
      mutateTraceFrame(lines, 5, (r) => ({ ...r, q0: [[2, '6d0102030405060708']] })),
      bundle,
      bundle.scenario,
      {
        expectedQueue0: [
          { frame: 5, clientId: 2, c2s: '6d0102030405060708' },
        ] as unknown as readonly OracleQueue0Input[],
      },
    )
    expect(rQ0Match.queue0InputsMatchScenario).toBe(true)

    // (j) Single-client replayPlayRecording113c fails closed on multi-client bundles
    expect(() => replayPlayRecording113c(bundle)).toThrow()

    // (k) replayMultiClientPlayRecording113c catches Client 1 mirror drift, d2s mismatch & paused input
    const resolver = await getSharedBootstrapResolver()
    expect(() =>
      replayMultiClientPlayRecording113c(
        { ...bundle, d2capByClient: { ...bundle.d2capByClient!, '1': `${bundle.d2cap}\n` } },
        { resolveAreaBootstrap: resolver },
      ),
    ).toThrow()
    expect(() =>
      replayMultiClientPlayRecording113c(
        {
          ...bundle,
          scenario: {
            ...bundle.scenario,
            clients: [
              { ...bundle.scenario.clients![0]!, d2sBase64: 'AAAA' },
              bundle.scenario.clients![1]!,
            ],
          },
        },
        { resolveAreaBootstrap: resolver },
      ),
    ).toThrow()
    expect(() =>
      replayMultiClientPlayRecording113c(
        {
          ...bundle,
          scenario: {
            ...bundle.scenario,
            frames: 6,
            inputs: [{ frame: 3, queue: 1, clientId: 1, c2s: '0300000000', paused: true }],
          },
        },
        { resolveAreaBootstrap: resolver },
      ),
    ).toThrow()

    // (l) parsePlayRecordingBundle113c rejects invalid multi-client schemas
    const c1 = bundle.scenario.clients![0]!
    const c2 = bundle.scenario.clients![1]!
    const invalidBundles: ReadonlyArray<readonly [string, unknown]> = [
      ['single_client_array', { ...bundle, scenario: { ...bundle.scenario, clients: [c1] } }],
      ['c1_joinFrame_3', { ...bundle, scenario: { ...bundle.scenario, clients: [{ ...c1, joinFrame: 3 }, c2] } }],
      ['c2_joinFrame_2', { ...bundle, scenario: { ...bundle.scenario, clients: [c1, { ...c2, joinFrame: 2 }] } }],
      ['dup_clientId', { ...bundle, scenario: { ...bundle.scenario, clients: [c1, { ...c2, clientId: 1, joinFrame: 2 }] } }],
      ['dup_charName_ci', { ...bundle, scenario: { ...bundle.scenario, clients: [c1, { ...c2, charName: c1.charName.toLowerCase() }] } }],
      ['input_unknown_cid', { ...bundle, scenario: { ...bundle.scenario, inputs: [{ frame: 5, queue: 1, clientId: 3, c2s: '0300000000' }] } }],
    ]
    for (const [label, candidate] of invalidBundles) {
      expect(() => parsePlayRecordingBundle113c(candidate), label).toThrow()
    }

    // (m) d2capByClient['2'] single-byte tamper is caught
    const c2Tampered = bundle.d2capByClient!['2']!.replace(
      c2InRow.s2cByClient!['2']![0]!,
      flipHexByte(c2InRow.s2cByClient!['2']![0]!, c2InRow.s2cByClient!['2']![0]!.length / 2 - 1),
    )
    expect(c2Tampered).not.toBe(bundle.d2capByClient!['2'])
    const rCapTamper = compareMultiClientOracleWithRecording(
      oracleText,
      { ...bundle, d2capByClient: { ...bundle.d2capByClient!, '2': c2Tampered } },
      bundle.scenario,
    )
    expect(rCapTamper.firstDivergence).not.toBeNull()
    expect(rCapTamper.firstDivergenceClientId).toBe(2)
  })

  it('createUnitStateProbe detects every Client-2 t0/st/t4 tamper on k9-mp-trade-window F5', async () => {
    const resolver = await getSharedBootstrapResolver()
    const { bundle, lines } = loadMpFixture('k9-mp-trade-window')
    const shortBundle: PlayRecordingBundle113c = {
      ...bundle,
      scenario: {
        ...bundle.scenario,
        frames: 6,
        inputs: bundle.scenario.inputs.filter((i) => i.frame < 6),
      },
    }

    // t0 layout: [id=0, cls=1, mode=2, x=3, y=4, ..., level=7, ..., exp=19, gold=20, ...]
    const mutations: ReadonlyArray<readonly [string, (r: RawTraceRow) => Record<string, unknown>]> = [
      ['t0_c2_x', (r) => ({ ...r, t0: r.t0!.map((u) => (u[0] === 2 ? u.map((v, i) => (i === 3 ? v + 1 : v)) : u)) })],
      ['t0_c2_mode', (r) => ({ ...r, t0: r.t0!.map((u) => (u[0] === 2 ? u.map((v, i) => (i === 2 ? 1 : v)) : u)) })],
      ['t0_c2_level', (r) => ({ ...r, t0: r.t0!.map((u) => (u[0] === 2 ? u.map((v, i) => (i === 7 ? 2 : v)) : u)) })],
      ['t0_c2_exp', (r) => ({ ...r, t0: r.t0!.map((u) => (u[0] === 2 ? u.map((v, i) => (i === 19 ? v + 1 : v)) : u)) })],
      ['t0_c2_gold', (r) => ({ ...r, t0: r.t0!.map((u) => (u[0] === 2 ? u.map((v, i) => (i === 20 ? v + 1 : v)) : u)) })],
      ['t0_c2_removed', (r) => ({ ...r, t0: r.t0!.filter((u) => u[0] !== 2) })],
      ['st_c2_added', (r) => ({ ...r, st: [...(r.st ?? []), [0, 2, 11]] })],
      ['st_c2_removed', (r) => ({ ...r, st: (r.st ?? []).filter((e) => !(e[0] === 0 && e[1] === 2)) })],
      ['t4_c2_item_owner', (r) => ({ ...r, t4: r.t4!.map((it) => (it[1] === 611 ? it.map((v, i) => (i === 10 ? 1 : v)) : it)) })],
    ]

    for (const [label, mut] of mutations) {
      const probe = createUnitStateProbe(mutateTraceFrame(lines, 5, mut))
      replayMultiClientPlayRecording113c(shortBundle, {
        resolveAreaBootstrap: resolver,
        onBeforeReplay: probe.onBeforeReplay,
        onFrame: probe.onFrame,
        onAfterReplay: probe.onAfterReplay,
      })
      const div = probe.finish()
      expect(div, label).not.toBeNull()
      expect(div!.frame, label).toBe(5)
    }
  })

  it('S2C 0x2606 normalizer masks strictly byte +9 on real F11 WhisperEcho while bytes +1/+8/+10 fail lockstep', () => {
    const { bundle, lines } = loadMpFixture('k9-mp-chat-whisper-quest-share')
    const flip2606 = (byteOffset: number) =>
      compareMultiClientOracleWithRecording(
        mutateTraceFrame(lines, 11, (r) => ({
          ...r,
          s2cByClient: {
            ...r.s2cByClient,
            '2': r.s2cByClient!['2']!.map((h) => (h.startsWith('2606') ? flipHexByte(h, byteOffset) : h)),
          },
        })),
        bundle,
        bundle.scenario,
      )

    const r1 = flip2606(1)
    const r8 = flip2606(8)
    const r9 = flip2606(9)
    const r10 = flip2606(10)
    expect(r1.firstDivergence?.frame).toBe(11)
    expect(r8.firstDivergence?.frame).toBe(11)
    expect(r8.firstDivergenceClientId).toBe(2)
    expect(r9.firstDivergence).toBeNull()
    expect(r10.firstDivergence?.frame).toBe(11)
    expect(r10.firstDivergenceClientId).toBe(2)

    // Strict length/parity/subtype bounds
    expect(normalizeS2cPacket113c('260600000000000000aa00')).toBe('260600000000000000aa00')
    expect(normalizeS2cPacket113c('260600000000000000aa00000')).toBe('260600000000000000aa00000')
    expect(normalizeS2cPacket113c('260100000000000000194d006100')).toBe('260100000000000000194d006100')
    expect(normalizeS2cPacket113c('2602000000000000000c4d006100')).toBe('2602000000000000000c4d006100')
    expect(normalizeS2cPacket113c('260600000000000000FF0000')).toBe('260600000000000000000000')
  })
})

describe('[#2107] Challenger adversarial regressions: kernel fixes & downstream metrics', () => {
  it('handles u32 wraparound and unmapped 0x6FD18D10 in 0x6FD10090 & 0x6FC90D90', () => {
    const m = new SparseMemory113c()
    const pPlr = 0x10000
    const pData = 0x11000
    m.fill(pPlr, 0x100, 0)
    m.fill(pData, 0x180, 0)
    m.setU32(pPlr + 0x14, pData)
    m.setU32(0x6fd18d10, 0xffff_f800)
    PLAYERLIST_SetHostileDelayTick_6FD10090_113c(m, pPlr, pPlr, 0)
    expect(m.u32(pData + 0x160)).toBe(0xffff_f800)
    m.setU32(0x6fd18d10, 0x0000_0028)
    PLAYERLIST_SetHostileDelayTick_6FD10090_113c(m, pPlr, pPlr, 0)
    expect(m.u32(pData + 0x160)).toBe(0x0000_0028)

    // 0x6FC90D90 trade cooldown across 32-bit wraparound
    const pGame = 0x30000
    const pSrc = 0x31000
    const pTgt = 0x32000
    const pSrcD = 0x33000
    const pTgtD = 0x34000
    const pCl = 0x35000
    const pBuf = 0x37000
    m.fill(pGame, 0x1200, 0)
    m.setU32(pGame + 0x70, 1)
    for (const addr of [pSrc, pTgt, pSrcD, pTgtD]) m.fill(addr, 0x200, 0)
    m.fill(pCl, 0x500, 0)
    m.fill(pBuf, 0x220, 0)
    m.setU32(pCl + 0x1b8, pBuf)
    m.setU32(pCl + 0x1bc, pBuf)
    m.setU32(pSrc + 0x0c, 1)
    m.setU32(pSrc + 0x14, pSrcD)
    m.setU32(pSrcD + 0x9c, pCl)
    m.setU32(pTgt + 0x0c, 2)
    m.setU32(pTgt + 0x14, pTgtD)

    // (0x0000_0400 - 0xFFFF_F800) >>> 0 = 0xC00 (3072 > 3000? wait tradeState=0 writes tick)
    m.setU32(pTgtD + 0x58, 0xffff_f800)
    m.setU32(pSrcD + 0x54, 0)
    m.setU32(0x6fd18d10, 0x0000_0400)
    PLRTRADE_TryInitiatePlayerTrade_6FC90D90_113c(m, pSrc, pTgt, pGame)
    expect(m.u32(pSrcD + 0x54)).toBe(0x0000_0400)

    // tradeState=1 while (0x0C00 - 0xFFFF_F800) >>> 0 = 0x1400 (5120 ms) -> blocked, stays 0
    m.setU32(pSrcD + 0x50, 1)
    m.setU32(pSrcD + 0x54, 0)
    m.setU32(0x6fd18d10, 0x0000_0c00)
    PLRTRADE_TryInitiatePlayerTrade_6FC90D90_113c(m, pSrc, pTgt, pGame)
    expect(m.u32(pSrcD + 0x54)).toBe(0)

    // High-bit tick (0xFFFF_FE00) stored verbatim without signed truncation
    m.setU32(pSrcD + 0x50, 0)
    m.setU32(pSrcD + 0x54, 0xffff_f000)
    m.setU32(0x6fd18d10, 0xffff_fe00)
    PLRTRADE_TryInitiatePlayerTrade_6FC90D90_113c(m, pSrc, pTgt, pGame)
    expect(m.u32(pSrcD + 0x54)).toBe(0xffff_fe00)

    // Unmapped 0x6FD18D10 returns 0 cleanly without throwing
    const mUnmapped = new SparseMemory113c()
    mUnmapped.fill(pGame, 0x1200, 0)
    mUnmapped.setU32(pGame + 0x70, 1)
    for (const addr of [pSrc, pTgt, pSrcD, pTgtD]) mUnmapped.fill(addr, 0x200, 0)
    mUnmapped.setU32(pSrc + 0x14, pSrcD)
    mUnmapped.setU32(pTgt + 0x14, pTgtD)
    mUnmapped.setU32(pSrcD + 0x50, 1)
    mUnmapped.setU32(pTgtD + 0x58, 0xffff_0000)
    expect(() => PLRTRADE_TryInitiatePlayerTrade_6FC90D90_113c(mUnmapped, pSrc, pTgt, pGame)).not.toThrow()
  })

  it('verifies all 8 0x6FD10A70 default handlers, Event 0x0D -> 0x6FC93570, 0x6FC9AC50 sound filter, all 20 0x6FC9B0A0/0x6FCEB8F0 modes (both branches), incremental 0x6FCEB950 peer 0x0D, and in-town vs out-of-town stamina drain', async () => {
    const resolver = await getSharedBootstrapResolver()
    const hostD2s = new Uint8Array(readFileSync(resolve(SAVE_DIR, 'k9-mp-sorc-host.d2s')))
    const palD2s = new Uint8Array(readFileSync(resolve(SAVE_DIR, 'k9-mp-pal-guest.d2s')))
    const ad = new LocalKernelD2gsAdapter113c({
      charName: 'MpSorc',
      d2s: hostD2s,
      difficulty: 0,
      gameType: 2,
      mapSeed: 12345,
      resolveAreaBootstrap: resolver,
    })
    ad.bridge.stepFrame()
    const h2 = ad.bridge.registerHeadlessClient(2, {
      defaultCharName: 'MpPal',
      defaultCharClass: 3,
      wireFormat: 'uncompressed',
      deferJoinTick: true,
      logonComplete: true,
    })
    ad.bridge.feedC2SPacket(2, encodeC2s0x68Logon(3, 'MpPal', 1, 12345))
    for (const ch of encodeC2s0x6cSaveChunks(palD2s)) ad.bridge.feedC2SPacket(2, ch)
    ad.bridge.feedC2SPacket(2, new Uint8Array([0x6b]))
    ad.bridge.stepFrame()

    const m = ad.bridge.m
    const pGame = ad.bridge.pGame
    const p1 = ad.handle.getPlayerPtr()
    const p2 = h2.getPlayerPtr()
    const id1 = ad.handle.getPlayerUnitId()
    const id2 = h2.getPlayerUnitId()
    const c1 = ad.handle.pClient
    const c2 = h2.pClient
    const bridgeInternal = ad.bridge as unknown as {
      flushAllClientQueuesToSink(): void
      drainSinkToConsumers(): void
    }
    const drainAll = (): Array<{ readonly cid: number; readonly hex: string }> => {
      const got: Array<{ readonly cid: number; readonly hex: string }> = []
      const unsub = ad.bridge.onUncompressedS2CPacket((p) =>
        got.push({ cid: p.clientId, hex: Buffer.from(p.bytes).toString('hex') }),
      )
      bridgeInternal.flushAllClientQueuesToSink()
      bridgeInternal.drainSinkToConsumers()
      unsub()
      return got
    }
    drainAll()

    // (a) All 8 non-NULL 0x6FD1A3B0 default-switch actions (1..4, 6..9) without callback hook
    const origC1Flags = m.u8((c1 + 0x0a) >>> 0)
    m.setU8((c1 + 0x0a) >>> 0, origC1Flags | 0x04) // enable Hardcore bit for action 1 loot consent
    const actions: ReadonlyArray<readonly [number, number, number, number, number]> = [
      [1, id2, p1, 1, 0x6fd10f40],
      [2, id2, p1, 1, 0x6fd10ee0],
      [3, id2, p1, 1, 0x6fd10e80],
      [4, id2, p1, 1, 0x6fd11130],
      [4, id2, p1, 0, 0x6fd11130],
      [6, id2, p1, 0, 0x6fd10870],
      [7, id2, p1, 0, 0x6fd10900],
      [6, id2, p1, 0, 0x6fd10870],
      [8, id1, p2, 0, 0x6fd10d50],
      [9, id2, p2, 0, 0x6fd110f0],
    ]
    for (const [act, tgtId, srcPtr, extra, expectedVa] of actions) {
      beginVaTrace113c()
      const rc = PARTY_DispatchRelationAction_6FD10A70_113c(m, tgtId, act, pGame, srcPtr, extra)
      const hits = endVaTrace113c()
      expect(rc, `action ${act}`).toBe(0)
      expect(hasD2GameVa(hits, expectedVa), `action ${act} -> 0x${expectedVa.toString(16)}`).toBe(true)
    }
    for (const invalidAct of [0, 5, 10, -1]) {
      expect(PARTY_DispatchRelationAction_6FD10A70_113c(m, id2, invalidAct, pGame, p1, 0)).toBe(0)
    }
    m.setU8((c1 + 0x0a) >>> 0, origC1Flags)
    drainAll()

    // (b) UNIT_PLAYER Event 0x0D dispatches to D2Game:0x6FC93570 on live stepFrame()
    const pD1 = m.u32((p1 + 0x14) >>> 0) >>> 0
    m.setU32((pD1 + 0x4c) >>> 0, 7)
    EVENT_SetEventFull113c(m, pGame, p1, 13, ad.bridge.frame + 1, 0, 0, 0)
    beginVaTrace113c()
    ad.bridge.stepFrame()
    const evHits = endVaTrace113c()
    m.setU32((pD1 + 0x4c) >>> 0, 0)
    expect(hasD2GameVa(evHits, 0x6fc93570)).toBe(true)
    drainAll()

    // (c) 0x6FC9AC50 targeted NPC sound filter vs broadcast
    let pMon = 0
    for (let b = 0; b < 128 && pMon === 0; b++) pMon = m.u32((pGame + 0x1320 + b * 4) >>> 0) >>> 0
    expect(pMon).not.toBe(0)
    const origMF = m.u32((pMon + 0xc4) >>> 0)
    const origMS = m.u16((pMon + 0x6e) >>> 0)
    const origMO = m.u32((pMon + 0x70) >>> 0)
    m.setU32((pMon + 0xc4) >>> 0, 0x400)
    m.setU16((pMon + 0x6e) >>> 0, 0x0025)
    m.setU32((pMon + 0x70) >>> 0, p2) // targeted strictly to Client 2
    D2GAME_MONSTER_SyncMonsterUnitToClient113c(m, pGame, pMon, c1, 1)
    D2GAME_MONSTER_SyncMonsterUnitToClient113c(m, pGame, pMon, c2, 1)
    const targeted2c = drainAll().filter((x) => x.hex.startsWith('2c'))
    expect(targeted2c).toHaveLength(1)
    expect(targeted2c[0]!.cid).toBe(2)
    expect(targeted2c[0]!.hex.endsWith('2500')).toBe(true)

    m.setU32((pMon + 0x70) >>> 0, 0) // broadcast when pOwner == NULL
    D2GAME_MONSTER_SyncMonsterUnitToClient113c(m, pGame, pMon, c1, 1)
    D2GAME_MONSTER_SyncMonsterUnitToClient113c(m, pGame, pMon, c2, 1)
    const broadcast2c = drainAll().filter((x) => x.hex.startsWith('2c'))
    expect(broadcast2c).toHaveLength(2)
    expect(broadcast2c.map((x) => x.cid).sort()).toEqual([1, 2])
    m.setU32((pMon + 0xc4) >>> 0, origMF)
    m.setU16((pMon + 0x6e) >>> 0, origMS)
    m.setU32((pMon + 0x70) >>> 0, origMO)

    // (d) 0x6FC9B0A0 -> 0x6FCEB8F0 all 20 modes on both default & custom-callee branches (40/40 VA hits)
    const modeToVa: readonly number[] = [
      0x6fced2c0, 0x6fced190, 0x6fcee150, 0x6fcee150, 0x6fceb950,
      0x6fced190, 0x6fcee150, 0x6fcee310, 0x6fcee310, 0x6fceb950,
      0x6fcee310, 0x6fcee310, 0x6fcee310, 0x6fcee310, 0x6fcee310,
      0x6fcee310, 0x6fcee310, 0x6fceb950, 0x6fcee310, 0x6fceba20,
    ]
    const origMode = m.u32((p2 + 0x10) >>> 0)
    for (let mode = 0; mode < 20; mode++) {
      m.setU32((p2 + 0x10) >>> 0, mode)
      beginVaTrace113c()
      UNIT_SendFullUnitSyncToClient113c(m, c1, p2, 0, undefined, pGame)
      const defHits = endVaTrace113c()
      drainAll()
      expect(hasD2GameVa(defHits, modeToVa[mode]!), `default mode ${mode}`).toBe(true)

      beginVaTrace113c()
      UNIT_SendFullUnitSyncToClient113c(m, c1, p2, 0, {}, pGame)
      const custHits = endVaTrace113c()
      drainAll()
      expect(hasD2GameVa(custHits, modeToVa[mode]!), `custom mode ${mode}`).toBe(true)
    }
    const expectedPeer0d: ReadonlyArray<readonly [number, string]> = [
      [0, '0d000200000008'],
      [1, '0d000200000007'],
      [4, '0d000200000006'],
      [5, '0d000200000007'],
      [9, '0d000200000012'],
      [17, '0d000200000009'],
    ]
    for (const [mode, prefix] of expectedPeer0d) {
      m.setU32((p2 + 0x10) >>> 0, mode)
      UNIT_SendFullUnitSyncToClient113c(m, c1, p2, 0, undefined, pGame)
      const peerHexes = drainAll().filter((x) => x.cid === 1).map((x) => x.hex)
      expect(peerHexes.some((h) => h.startsWith(prefix)), `peer mode ${mode}`).toBe(true)
    }
    // 0x6FCED190 skips self on mode 5; 0x6FCEB950 emits self on mode 4.
    m.setU32((p2 + 0x10) >>> 0, 5)
    UNIT_SendFullUnitSyncToClient113c(m, c2, p2, 0, undefined, pGame)
    expect(drainAll().filter((x) => x.cid === 2 && x.hex.startsWith('0d0002000000'))).toHaveLength(0)
    m.setU32((p2 + 0x10) >>> 0, 4)
    UNIT_SendFullUnitSyncToClient113c(m, c2, p2, 0, undefined, pGame)
    expect(drainAll().filter((x) => x.cid === 2 && x.hex.startsWith('0d000200000006'))).toHaveLength(1)

    // (e) Incremental room sync (0x6FCEB950) sends peer S2C 0x0D for mode 4 (0x06) & mode 9 (0x12)
    for (const [mode, expectedPrefix] of [
      [4, '0d000200000006'],
      [9, '0d000200000012'],
    ] as const) {
      const got: string[] = []
      const unsub = ad.bridge.onUncompressedS2CPacket((p) => {
        if (p.clientId === 1 && p.bytes[0] === 0x0d && p.bytes[2] === 2) {
          got.push(Buffer.from(p.bytes).toString('hex'))
        }
      })
      m.setU32((p2 + 0x10) >>> 0, mode)
      m.setU32((p2 + 0xc4) >>> 0, ((m.u32((p2 + 0xc4) >>> 0) & ~0x10) | 0x01) >>> 0)
      UNITROOM_RefreshUnit113c(m, p2)
      ad.bridge.stepFrame()
      unsub()
      expect(got.some((h) => h.startsWith(expectedPrefix)), `incremental peer mode ${mode}`).toBe(true)
    }
    m.setU32((p2 + 0x10) >>> 0, origMode)

    // (f) PLAYER_DrainRunStamina113c: in-town = no drain (rc=1); out-of-town drains & returns 0 at 0.
    const origStam = STATLIST_GetUnitStat113c(m, p1, 10, 0)
    const pPath1 = m.u32((p1 + 0x2c) >>> 0) >>> 0
    const origRoom1 = UNITS_GetRoom113c(m, p1)
    expect(origRoom1).not.toBe(0)
    STATLIST_SetUnitStat113c(m, p1, 10, 5000, 0)
    expect(PLAYER_DrainRunStamina113c(m, p1)).toBe(1)
    expect(STATLIST_GetUnitStat113c(m, p1, 10, 0)).toBe(5000)

    // Temporarily detach from town room (DUNGEON_CheckRoomIsTown113c(m, 0) === 0) to verify out-of-town drain.
    m.setU32((pPath1 + 0x1c) >>> 0, 0)
    try {
      expect(PLAYER_DrainRunStamina113c(m, p1)).toBe(1)
      expect(STATLIST_GetUnitStat113c(m, p1, 10, 0)).toBeLessThan(5000)
      STATLIST_SetUnitStat113c(m, p1, 10, 1, 0)
      expect(PLAYER_DrainRunStamina113c(m, p1)).toBe(0)
      expect(STATLIST_GetUnitStat113c(m, p1, 10, 0)).toBe(0)
    } finally {
      m.setU32((pPath1 + 0x1c) >>> 0, origRoom1)
      STATLIST_SetUnitStat113c(m, p1, 10, origStam, 0)
    }

    // Also pin the live Den of Evil F4877->F4878 stamina=0 RUN(3)->WALK(2) + peer S2C 0x0F walk sync.
    const { lines: chatLines } = loadMpFixture('k9-mp-chat-whisper-quest-share')
    const chatRows = chatLines
      .slice(1)
      .filter((l) => l.trim().length > 0)
      .map((l) => JSON.parse(l) as RawTraceRow)
    const f4877 = chatRows.find((r) => r.frame === 4877)!
    const f4878 = chatRows.find((r) => r.frame === 4878)!
    const p1F4877 = f4877.t0!.find((u) => u[0] === 1)!
    const p1F4878 = f4878.t0!.find((u) => u[0] === 1)!
    expect(p1F4877[2]).toBe(3) // RUN
    expect(p1F4877[16]).toBe(20) // stamina > 0
    expect(p1F4878[2]).toBe(2) // WALK
    expect(p1F4878[16]).toBe(0) // stamina exhausted
    expect((f4878.s2cByClient?.['2'] ?? []).some((h) => h.startsWith('0f000100000001'))).toBe(true)
  })

  it('extractTraceEvidence skips Client-1 mirror arrays when *ByClient is present and attributes same-frame s2cPreByClient S2C 0x23 skills before row.in casts', () => {
    const syntheticTrace = `${[
      JSON.stringify({ schema: 'd2oracle/1', s2cOutOfFrame: true, clients: 2 }),
      JSON.stringify({
        frame: 4,
        t0: [
          [1, 1, 5, 100, 100, 0, 0, 1],
          [2, 3, 5, 101, 101, 0, 0, 1],
        ],
        s2cPre: ['fb00'],
        s2cPreByClient: {
          '1': ['230001000000802400ffffffff'], // left hand (0x80) = skill 36 (Fire Bolt)
          '2': ['230002000000006100ffffffff', '5e010100'], // right hand (0x00) = skill 97 (Smite)
        },
        in: [
          [0, '5e0602000000', 1],
          [0, '5e0801000000', 2],
          [0, '0500000000', 1], // left-skill cast by Client 1 -> 36
          [0, '0c00000000', 2], // right-skill cast by Client 2 -> 97
        ],
        s2c: ['fc00', '5d0120040500'],
        s2cByClient: {
          '1': ['8b0200000001', '5d0120040500'],
          '2': ['8c0100000001', '5d0120040400', '7701'],
        },
        s2cPost: ['fd00'],
        s2cPostByClient: {
          '1': ['9500'],
          '2': ['9600'],
        },
      }),
    ].join('\n')}\n`

    const ev = extractTraceEvidence(syntheticTrace, 'challenger-synth-mp')
    expect(ev.observedS2cOpcodes).not.toContain(0xfb)
    expect(ev.observedS2cOpcodes).not.toContain(0xfc)
    expect(ev.observedS2cOpcodes).not.toContain(0xfd)
    for (const op of [0x23, 0x5d, 0x5e, 0x77, 0x8b, 0x8c, 0x95, 0x96]) {
      expect(ev.observedS2cOpcodes, `opcode 0x${op.toString(16)}`).toContain(op)
    }
    expect(ev.quest.questStatus5D).toHaveLength(2) // NOT 3 (Client-1 mirror not double-counted)
    expect(ev.castSkillIds).toContain(36)
    expect(ev.castSkillIds).toContain(97)
    expect(ev.unattributedCastPackets).toBe(0)
  })
})

describe('[#2107] Challenger adversarial regressions: 3-client determinism, fixture hygiene & shell guards', () => {
  it('records and deterministically replays a 3-client session with staggered joinFrames (2/4/6), 3-way party & isolated per-client Queue-0 ping routing', async () => {
    const resolver = await getSharedBootstrapResolver()
    const sorc = new Uint8Array(readFileSync(resolve(SAVE_DIR, 'k9-mp-sorc-host.d2s')))
    const pal = new Uint8Array(readFileSync(resolve(SAVE_DIR, 'k9-mp-pal-guest.d2s')))
    const host = new Uint8Array(readFileSync(resolve(SAVE_DIR, 'k9-mp-sorc-a1q2done.d2s')))

    const { bundle } = recordMultiClientBundle113c({
      name: 'challenger-3p-determinism',
      description: '3-client staggered join + party + isolated Queue-0 pings',
      seed: 0x0badc0de,
      frames: 20,
      clients: [
        { clientId: 1, joinFrame: 2, charName: 'MpSorc', charClass: 1, saveName: 'k9-mp-sorc-host.d2s', d2sBytes: sorc },
        { clientId: 2, joinFrame: 4, charName: 'MpPal', charClass: 3, saveName: 'k9-mp-pal-guest.d2s', d2sBytes: pal },
        { clientId: 3, joinFrame: 6, charName: 'MpHost', charClass: 1, saveName: 'k9-mp-sorc-a1q2done.d2s', d2sBytes: host },
      ],
      resolveAreaBootstrap: resolver,
      onTick(ctx) {
        if (ctx.frame === 8) {
          const id2 = ctx.getPlayerUnitId(2)
          const id3 = ctx.getPlayerUnitId(3)
          const inv2 = new Uint8Array([0x5e, 0x06, id2 & 0xff, (id2 >> 8) & 0xff, 0, 0])
          const inv3 = new Uint8Array([0x5e, 0x06, id3 & 0xff, (id3 >> 8) & 0xff, 0, 0])
          ctx.sendC2s(1, inv2, 1)
          ctx.sendC2s(1, inv3, 1)
        } else if (ctx.frame === 9) {
          // Queue-0 ping on Client 2 only (dispatched on frame 10)
          ctx.sendC2s(2, new Uint8Array([0x6d, 1, 2, 3, 4, 5, 6, 7, 8]), 0)
        } else if (ctx.frame === 11) {
          // Queue-0 ping on Client 3 only (dispatched on frame 12)
          ctx.sendC2s(3, new Uint8Array([0x6d, 11, 12, 13, 14, 15, 16, 17, 18]), 0)
        }
      },
    })

    expect(Object.keys(bundle.d2capByClient ?? {}).sort()).toEqual(['1', '2', '3'])
    const replay = replayMultiClientPlayRecording113c(bundle, { resolveAreaBootstrap: resolver })
    expect(replay.firstMismatch).toBeNull()

    // Confirm Queue-0 S2C 0x8F pong is isolated strictly to the pinging client on F10 (cid=2) and F12 (cid=3).
    const pongsAtFrame = (cid: string, frame: number): number => {
      const targetT = 1000 + frame * 40
      return parseD2CapJsonl(bundle.d2capByClient![cid]!).records.filter(
        (r) => r.dir === 's2c' && r.t === targetT && r.hex.toLowerCase().startsWith('8f'),
      ).length
    }
    expect([pongsAtFrame('1', 10), pongsAtFrame('2', 10), pongsAtFrame('3', 10)]).toEqual([0, 1, 0])
    expect([pongsAtFrame('1', 12), pongsAtFrame('2', 12), pongsAtFrame('3', 12)]).toEqual([0, 0, 1])
  })

  it('verifies deterministic gzip headers, exact Client-1 mirror parity on every frame of all 4 K9-MP traces, and valid checksums/timestamps on all 3 K9-MP .d2s saves', () => {
    for (const name of K9_MP_FIXTURES) {
      const { gzRaw, lines } = loadMpFixture(name)
      expect(gzRaw[0], `${name} magic0`).toBe(0x1f)
      expect(gzRaw[1], `${name} magic1`).toBe(0x8b)
      expect(gzRaw[2], `${name} cm`).toBe(8)
      expect(gzRaw[3], `${name} FLG`).toBe(0x00)
      expect(gzRaw.readUInt32LE(4), `${name} MTIME`).toBe(0)
      expect(gzRaw[9], `${name} OS`).toBe(0x03)

      for (let i = 1; i < lines.length; i++) {
        const ln = lines[i]!
        if (ln.trim().length === 0) continue
        const r = JSON.parse(ln) as RawTraceRow
        expect(r.s2cPre ?? [], `${name} F${r.frame} s2cPre mirror`).toEqual(r.s2cPreByClient?.['1'] ?? [])
        expect(r.s2c ?? [], `${name} F${r.frame} s2c mirror`).toEqual(r.s2cByClient?.['1'] ?? [])
        expect(r.s2cPost ?? [], `${name} F${r.frame} s2cPost mirror`).toEqual(r.s2cPostByClient?.['1'] ?? [])
      }
    }

    for (const saveName of K9_MP_SAVES) {
      const buf = readFileSync(resolve(SAVE_DIR, saveName))
      expect(buf.readUInt32LE(0), `${saveName} magic`).toBe(0xaa55aa55)
      expect(buf.readUInt32LE(4), `${saveName} version`).toBe(96)
      expect(buf.readUInt32LE(8), `${saveName} size`).toBe(buf.byteLength)
      expect(buf.readUInt32LE(12), `${saveName} checksum`).toBe(computeD2sChecksum(buf))
      expect(buf.readUInt32LE(0x30), `${saveName} timestamp`).toBeGreaterThan(0)
    }
  })

  it('run-oracle.sh rejects unsafe ORACLE_CHAR_NAME (rc=2) and run-headless-oracle.sh rejects malformed multi-client scenario specs', () => {
    const work = mkdtempSync(join(tmpdir(), 'k9-mp-shell-guards-'))
    try {
      const fakeRoot = join(work, 'no-oracle')
      const isoDir = join(work, 'oracle-copy')
      mkdirSync(join(isoDir, 'hook'), { recursive: true })
      const runOracleCopy = join(isoDir, 'run-oracle.sh')
      copyFileSync(resolve(REPO_ROOT, 'tools/oracle/run-oracle.sh'), runOracleCopy)
      chmodSync(runOracleCopy, 0o755)
      const noopBuild = join(isoDir, 'hook', 'build.sh')
      writeFileSync(noopBuild, '#!/usr/bin/env bash\nexit 0\n')
      chmodSync(noopBuild, 0o755)
      const dummyMenu = join(work, 'menu.txt')
      writeFileSync(dummyMenu, '# dummy\n')
      const dummySave = join(work, 'save.d2s')
      writeFileSync(dummySave, 'dummy')
      const fakePfx = join(work, 'pfx')
      mkdirSync(join(fakePfx, 'drive_c', 'D2'), { recursive: true })

      for (const badName of ['../evil', 'a/b', 'a\\b', 'has space', 'SixteenCharsLong', 'foo$bar']) {
        const res = spawnSync('bash', [runOracleCopy, dummyMenu, join(work, 'out'), '5'], {
          cwd: REPO_ROOT,
          encoding: 'utf8',
          timeout: 10_000,
          env: {
            ...process.env,
            D2_ORACLE_ROOT: fakeRoot,
            ORACLE_PREFIX: fakePfx,
            ORACLE_BUILD: join(work, 'no-build'),
            ORACLE_SAVE: dummySave,
            ORACLE_CHAR_NAME: badName,
          },
        })
        expect(res.status, `run-oracle.sh ${badName}`).toBe(2)
        expect(res.stderr, `run-oracle.sh ${badName} stderr`).toMatch(/invalid ORACLE_CHAR_NAME/i)
      }

      const hlDir = join(work, 'headless-copy')
      mkdirSync(join(hlDir, 'hook'), { recursive: true })
      mkdirSync(join(hlDir, 'headless'), { recursive: true })
      const runHeadlessCopy = join(hlDir, 'run-headless-oracle.sh')
      copyFileSync(resolve(REPO_ROOT, 'tools/oracle/run-headless-oracle.sh'), runHeadlessCopy)
      chmodSync(runHeadlessCopy, 0o755)
      for (const sub of ['hook/build.sh', 'headless/build.sh']) {
        const stub = join(hlDir, sub)
        writeFileSync(stub, '#!/usr/bin/env bash\necho "STUB_BUILD_CALLED" >&2\nexit 99\n')
        chmodSync(stub, 0o755)
      }
      const baseSave = 'tests/fixtures/oracle/saves/k9/k9-mp-sorc-host.d2s'
      const guestSave = 'tests/fixtures/oracle/saves/k9/k9-mp-pal-guest.d2s'
      const c1 = { clientId: 1, joinFrame: 2, charName: 'MpSorc', charClass: 1, save: baseSave }
      const c2 = { clientId: 2, joinFrame: 4, charName: 'MpPal', charClass: 3, save: guestSave }
      const baseScn = { seed: 1, save: baseSave, frames: 10, difficulty: 0, oracleS2cOutOfFrame: true, clients: [c1, c2] }

      const badScenarios: ReadonlyArray<readonly [string, Record<string, unknown>, RegExp]> = [
        ['empty_clients', { ...baseScn, clients: [] }, /clients must be a list of 1\.\.8/i],
        ['nine_clients', { ...baseScn, clients: Array.from({ length: 9 }, (_, i) => ({ clientId: i + 1, joinFrame: i === 0 ? 2 : 4, charName: `P${i + 1}`, charClass: 1, save: baseSave })) }, /clients must be a list of 1\.\.8/i],
        ['missing_oof', { ...baseScn, oracleS2cOutOfFrame: false }, /oracleS2cOutOfFrame/i],
        ['missing_c1', { ...baseScn, clients: [{ ...c1, clientId: 2, joinFrame: 4 }, { ...c2, clientId: 3, joinFrame: 5 }] }, /must include clientId=1/i],
        ['dup_cid', { ...baseScn, clients: [c1, { ...c2, clientId: 1, joinFrame: 2 }] }, /invalid or duplicate clientId/i],
        ['dup_name_ci', { ...baseScn, clients: [c1, { ...c2, charName: 'mpsorc' }] }, /duplicate client charName/i],
        ['c1_jf3', { ...baseScn, clients: [{ ...c1, joinFrame: 3 }, c2] }, /client 1 must have joinFrame=2/i],
        ['c2_jf_gt_frames', { ...baseScn, clients: [c1, { ...c2, joinFrame: 99 }] }, /joinFrame 99 is outside/i],
        ['bad_client_charName', { ...baseScn, clients: [c1, { ...c2, charName: '../evil' }] }, /invalid client charName/i],
        ['bad_input_cid', { ...baseScn, inputs: [{ frame: 5, clientId: 3, c2s: '0300000000' }] }, /targets unknown clientId=3/i],
        ['bad_input_hex_odd', { ...baseScn, inputs: [{ frame: 5, clientId: 2, c2s: '030' }] }, /invalid hex payload/i],
        ['bad_q0_cid', { ...baseScn, oracleQueue0: [{ frame: 5, clientId: 3, c2s: '6d0102030405060708' }] }, /targets unknown clientId=3/i],
        ['bad_q0_hex', { ...baseScn, oracleQueue0: [{ frame: 5, clientId: 2, c2s: '6dzz' }] }, /invalid hex payload/i],
      ]
      for (const [label, scn, expectedStderr] of badScenarios) {
        const scnPath = join(work, `${label}.json`)
        const outPath = join(work, `${label}.ndjson`)
        writeFileSync(scnPath, JSON.stringify(scn))
        const res = spawnSync('bash', [runHeadlessCopy, scnPath, outPath], {
          cwd: REPO_ROOT,
          encoding: 'utf8',
          timeout: 10_000,
          env: { ...process.env, D2_ORACLE_ROOT: fakeRoot, ORACLE_BUILD: join(work, 'no-build') },
        })
        expect(res.status, label).not.toBe(0)
        expect(res.status, `${label} must not reach build.sh`).not.toBe(99)
        expect(res.stderr, `${label} stderr`).toMatch(expectedStderr)
      }
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })
})
