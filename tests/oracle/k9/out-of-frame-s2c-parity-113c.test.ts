/**
 * `#2098` (`[K9-4]`) & `#2111` (Step-11 `s2cPre` alignment): regression suite for out-of-frame
 * real-DLL S2C capture (`s2cPre` / `s2cPost`), zero-drop F3+ lockstep comparison, strict
 * full-sequence Frame-2 `s2cPre` / `s2cPreByClient` equality across ALL 362 SP + 23 MP = 385
 * committed OOF pairs (+ `q0-ping-town-walk` probe = 386 total), real-DLL probe fixtures for
 * Queue-0 `C2S 0x6D -> S2C 0x8F` and `PlayerPos=1` `S2C 0x16`, fail-closed legacy/overflow/q0/
 * pong/s2cPre gates, and Phase-B TS parity fixes.
 */

import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync, gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import { hexToBytes, parseD2CapJsonl } from '../../../src/netproto/index.ts'
import {
  LocalKernelD2gsAdapter113c,
  PlayRecorder113c,
  exportPlayRecording113c,
  parsePlayRecordingBundle113c,
  playRecordingBase64ToBytes,
  replayPlayRecording113c,
} from '../../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'
import {
  PLAY_RECORDING_INPUT_FRAME_OFFSET,
  buildOracleScenarioJson,
  compareOracleWithRecording,
  importPlayRecording,
  oracleQueue0InputsFromScenario,
  strictLockstepViolations,
} from '../../../tools/oracle/import-play-recording.ts'
import {
  iterNdjsonLines,
  readGzipBufferSync,
} from '../../../tools/oracle/lib/ndjson-gzip-lines.ts'
import {
  expandOracle0x3eZeroTailPackets113c,
  normalizeS2cPacket113c,
} from '../../../tools/oracle/lib/s2c-normalizer.ts'
import {
  compareMultiClientOracleWithRecording,
  isMultiClientBundle,
  oracleQueue0InputsForMultiClient,
} from '../../../tools/oracle/multi-client-replay.ts'
import {
  OUT_OF_FRAME_PROBES_DIR,
  PLAYERPOS_PROBE_NAME,
  Q0_PING_PROBE_INPUTS,
  Q0_PING_PROBE_NAME,
} from '../../../tools/oracle/record-k9-out-of-frame-probes.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const PLAY_ROOT = resolve(REPO_ROOT, 'tests/fixtures/oracle/play')
const TILES_PACK_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')

interface CommittedPlayFixture {
  readonly name: string
  readonly bundlePath: string
  readonly tracePath: string
}

function listAllCommittedPlayFixtures(): CommittedPlayFixture[] {
  const out: CommittedPlayFixture[] = [
    {
      name: 'play-town-walk',
      bundlePath: resolve(PLAY_ROOT, 'play-town-walk.d2play.json'),
      tracePath: resolve(PLAY_ROOT, 'play-town-walk.dll-trace.ndjson.gz'),
    },
  ]
  for (const sub of ['recordings', 'bot-recordings'] as const) {
    const dir = resolve(PLAY_ROOT, sub)
    for (const file of readdirSync(dir)
      .filter((f) => f.endsWith('.d2play.json'))
      .sort()) {
      const name = file.slice(0, -'.d2play.json'.length)
      out.push({
        name,
        bundlePath: resolve(dir, file),
        tracePath: resolve(dir, `${name}.dll-trace.ndjson.gz`),
      })
    }
  }
  return out
}

function mkOutOfFrameOracle(
  frames: readonly {
    readonly frame: number
    readonly s2cPre?: readonly string[]
    readonly s2c?: readonly string[]
    readonly s2cPost?: readonly string[]
    readonly q0?: readonly string[]
    readonly s2cOverflow?: boolean
  }[],
): string {
  const header = JSON.stringify({
    schema: 'd2oracle/1',
    source: 'oracle',
    s2c: true,
    s2cOutOfFrame: true,
  })
  const rows = frames.map((row) =>
    JSON.stringify({
      frame: row.frame,
      ...(row.s2cPre !== undefined && row.s2cPre.length > 0 ? { s2cPre: row.s2cPre } : {}),
      s2c: row.s2c ?? [],
      ...(row.q0 !== undefined && row.q0.length > 0 ? { q0: row.q0 } : {}),
      ...(row.s2cPost !== undefined && row.s2cPost.length > 0 ? { s2cPost: row.s2cPost } : {}),
      ...(row.s2cOverflow === true ? { s2cOverflow: true } : {}),
    }),
  )
  return `${[header, ...rows].join('\n')}\n`
}

function mkCapFrames(records: readonly { readonly frame: number; readonly hex: string }[]): string {
  const header = JSON.stringify({ v: 1, meta: { createdAt: '2026-01-01T00:00:00.000Z' } })
  const lines = records.map((r) =>
    JSON.stringify({ t: 1000 + r.frame * 40, conn: 'game', dir: 's2c', hex: r.hex }),
  )
  return `${[header, ...lines].join('\n')}\n`
}

function flipByte(hex: string, byteIdx: number): string {
  const pos = byteIdx * 2
  const orig = Number.parseInt(hex.slice(pos, pos + 2), 16)
  const flipped = (orig ^ 0x55).toString(16).padStart(2, '0')
  return `${hex.slice(0, pos)}${flipped}${hex.slice(pos + 2)}`
}

function flipLastByte(hex: string): string {
  return flipByte(hex, hex.length / 2 - 1)
}

function countMapToSortedRecord(map: ReadonlyMap<string, number>): Record<string, number> {
  return Object.fromEntries([...map.entries()].sort(([a], [b]) => a.localeCompare(b)))
}

function listCommittedPlayFixturesByMode(): {
  readonly singleClient: CommittedPlayFixture[]
  readonly multiClient: CommittedPlayFixture[]
} {
  const singleClient: CommittedPlayFixture[] = []
  const multiClient: CommittedPlayFixture[] = []
  for (const fx of listAllCommittedPlayFixtures()) {
    const bundle = parsePlayRecordingBundle113c(JSON.parse(readFileSync(fx.bundlePath, 'utf8')))
    if (isMultiClientBundle(bundle)) {
      multiClient.push(fx)
    } else {
      singleClient.push(fx)
    }
  }
  return { singleClient, multiClient }
}

describe('[#2098] Out-of-frame real-DLL S2C parity & zero-drop F3+ lockstep', () => {
  it('pins exact zero-drop F3+ lockstep, Frame-2 0x6FCEC030 join sync, and logon pong counts across all 368 committed single-client traces', () => {
    const fixtures = listCommittedPlayFixturesByMode().singleClient
    expect(fixtures.length).toBe(368)

    const f3PreOpCounts = new Map<string, number>()
    const f3PostOpCounts = new Map<string, number>()
    const f2SyncOpCounts = new Map<string, number>()
    let totalF3OutOfFrame = 0
    let totalF3PrePackets = 0
    let totalDropped = 0
    let totalF2PostPackets = 0
    let totalJoinSyncPackets = 0

    for (const fx of fixtures) {
      const bundle = parsePlayRecordingBundle113c(JSON.parse(readFileSync(fx.bundlePath, 'utf8')))
      const oracleBuf = readGzipBufferSync(fx.tracePath)
      const lineIter = iterNdjsonLines(oracleBuf)
      const firstLine = lineIter.next()
      const header = JSON.parse(firstLine.done ? '{}' : firstLine.value) as {
        s2cOutOfFrame?: unknown
      }
      expect(header.s2cOutOfFrame, `${fx.name}: trace header must set s2cOutOfFrame: true`).toBe(
        true,
      )

      const cmp = compareOracleWithRecording(oracleBuf, bundle.d2cap, bundle.scenario.frames, {
        expectedQueue0: oracleQueue0InputsFromScenario(bundle.scenario),
      })
      expect(cmp.s2cOutOfFrame, `${fx.name}: report.s2cOutOfFrame`).toBe(true)
      expect(
        cmp.droppedInvisibleRecordingPackets,
        `${fx.name}: zero dropped F3+ recording packets`,
      ).toBe(0)
      expect(cmp.firstDivergence, `${fx.name}: zero F3+ S2C divergence`).toBeNull()
      expect(cmp.matchingFrames, `${fx.name}: all F3+ frames match`).toBe(cmp.framesCompared)
      expect(
        cmp.joinOraclePacketsMissingFromRecording,
        `${fx.name}: F2 missing packets`,
      ).toBe(0)
      expect(cmp.joinOracleOrderMatches, `${fx.name}: F2 contiguous suffix order`).toBe(true)
      expect(cmp.joinSyncMatches, `${fx.name}: F2 0x6FCEC030 join sync group`).toBe(true)
      expect(cmp.joinPreMatches, `${fx.name}: F2 Step-11 s2cPre full-sequence equality`).toBe(true)
      expect(cmp.joinPreMismatch, `${fx.name}: F2 Step-11 s2cPre mismatch`).toBeNull()
      expect(cmp.joinPreRecordingPackets, `${fx.name}: F2 Step-11 s2cPre packet count`).toBe(
        cmp.joinPreOraclePackets,
      )
      expect(cmp.joinHandshakePongs, `${fx.name}: exactly one F2 logon pong`).toBe(1)
      expect(cmp.joinHandshakePongIsLast, `${fx.name}: F2 logon pong is last`).toBe(true)
      expect(cmp.queue0InputsMatchScenario, `${fx.name}: Queue-0 input log matches`).toBe(true)
      expect(strictLockstepViolations(cmp), `${fx.name}: zero strict violations`).toEqual([])

      totalF3OutOfFrame += cmp.outOfFrameOraclePackets
      totalDropped += cmp.droppedInvisibleRecordingPackets
      totalJoinSyncPackets += cmp.joinSyncOraclePackets.length
      for (const hex of cmp.joinSyncOraclePackets) {
        const op = hex.slice(0, 2).toLowerCase()
        f2SyncOpCounts.set(op, (f2SyncOpCounts.get(op) ?? 0) + 1)
      }

      for (const rawLine of lineIter) {
        const ln = rawLine.trim()
        if (ln.length === 0) continue
        const row = JSON.parse(ln) as { frame: number; s2cPre?: string[]; s2cPost?: string[] }
        if (row.frame === 2 && Array.isArray(row.s2cPost)) {
          totalF2PostPackets += row.s2cPost.length
        } else if (row.frame >= 3) {
          if (Array.isArray(row.s2cPre)) {
            totalF3PrePackets += row.s2cPre.length
            for (const hex of row.s2cPre) {
              const op = hex.slice(0, 2).toLowerCase()
              f3PreOpCounts.set(op, (f3PreOpCounts.get(op) ?? 0) + 1)
            }
          }
          if (Array.isArray(row.s2cPost)) {
            for (const hex of row.s2cPost) {
              const op = hex.slice(0, 2).toLowerCase()
              f3PostOpCounts.set(op, (f3PostOpCounts.get(op) ?? 0) + 1)
            }
          }
        }
      }
    }

    expect(totalDropped).toBe(0)
    // 1 F3+ s2cPre packet: Queue-0 C2S 0x6D -> S2C 0x8F Pong in `k9-t2-s2c-0x8f-0x91-ping-welcome`
    expect(totalF3PrePackets).toBe(1)
    expect(countMapToSortedRecord(f3PreOpCounts)).toEqual({
      '8f': 1,
    })
    expect(totalF2PostPackets).toBe(1)
    expect(totalF3OutOfFrame).toBe(69_743)
    expect(countMapToSortedRecord(f3PostOpCounts)).toEqual({
      '18': 2_215,
      '19': 109,
      '1a': 3_206,
      '1b': 2_823,
      '1c': 56,
      '1d': 10,
      '1e': 10,
      '1f': 392,
      '95': 49_402,
      '96': 11_519,
    })
    expect(totalJoinSyncPackets).toBe(884)
    expect(countMapToSortedRecord(f2SyncOpCounts)).toEqual({
      '19': 2,
      '1b': 2,
      '1c': 360,
      '1e': 11,
      '1f': 141,
      '95': 368,
    })
  }, 240_000)

  it('[#2107/#2109/MP-GOLDEN] pins exact zero-drop multi-client OOF lockstep (s2cPreByClient/s2cByClient/s2cPostByClient) across all 23 multi-client traces (4 K9-MP + 1 K9-LONG + 7 MP-CORE + 11 MP-WORLD)', () => {
    const fixtures = listCommittedPlayFixturesByMode().multiClient
    expect(fixtures.length).toBe(23)

    const postJoinOpCounts = new Map<string, number>()
    const postJoinPreOpCounts = new Map<string, number>()
    let totalPostJoinOutOfFrame = 0
    let totalPostJoinPrePackets = 0
    let totalDropped = 0

    for (const fx of fixtures) {
      const bundle = parsePlayRecordingBundle113c(JSON.parse(readFileSync(fx.bundlePath, 'utf8')))
      const clients = bundle.scenario.clients ?? []
      expect(clients.length, `${fx.name}: >= 2 clients`).toBeGreaterThanOrEqual(2)
      const joinFrameByCid = new Map<string, number>()
      for (const cl of clients) {
        if (cl.clientId > 1) {
          expect(cl.joinFrame, `${fx.name}: cid=${cl.clientId} joinFrame >= 3`).toBeGreaterThanOrEqual(3)
        }
        joinFrameByCid.set(String(cl.clientId), cl.joinFrame)
      }

      const oracleBuf = readGzipBufferSync(fx.tracePath)
      const lineIter = iterNdjsonLines(oracleBuf)
      const firstLine = lineIter.next()
      const header = JSON.parse(firstLine.done ? '{}' : firstLine.value) as {
        s2cOutOfFrame?: unknown
        clients?: unknown
      }
      expect(header.s2cOutOfFrame, `${fx.name}: s2cOutOfFrame: true`).toBe(true)
      expect(header.clients, `${fx.name}: header.clients`).toBe(clients.length)

      const cmp = compareMultiClientOracleWithRecording(oracleBuf, bundle, bundle.scenario, {
        expectedQueue0: oracleQueue0InputsForMultiClient(bundle.scenario),
      })
      expect(cmp.s2cOutOfFrame, `${fx.name}: report.s2cOutOfFrame`).toBe(true)
      expect(cmp.droppedInvisibleRecordingPackets, `${fx.name}: zero dropped packets`).toBe(0)
      expect(cmp.firstDivergence, `${fx.name}: zero S2C divergence across all clients`).toBeNull()
      expect(cmp.matchingFrames, `${fx.name}: all frames match`).toBe(cmp.framesCompared)
      expect(cmp.joinPreMatches, `${fx.name}: aggregate Step-11 s2cPre match`).toBe(true)
      expect(cmp.joinPreMismatch, `${fx.name}: aggregate Step-11 s2cPre mismatch`).toBeNull()
      expect(cmp.joinPreRecordingPackets, `${fx.name}: aggregate Step-11 s2cPre count`).toBe(
        cmp.joinPreOraclePackets,
      )
      for (const cl of clients) {
        const cr = cmp.byClient[String(cl.clientId)]!
        expect(cr.joinPreMatches, `${fx.name} cid=${cl.clientId}: s2cPre match`).toBe(true)
        expect(cr.joinPreMismatch, `${fx.name} cid=${cl.clientId}: s2cPre mismatch`).toBeNull()
        expect(cr.joinPreRecordingPackets, `${fx.name} cid=${cl.clientId}: s2cPre count`).toBe(
          cr.joinPreOraclePackets,
        )
        expect(cr.firstDivergence, `${fx.name} cid=${cl.clientId}: zero divergence`).toBeNull()
      }
      expect(strictLockstepViolations(cmp), `${fx.name}: zero strict violations`).toEqual([])
      totalDropped += cmp.droppedInvisibleRecordingPackets

      for (const rawLine of lineIter) {
        const ln = rawLine.trim()
        if (ln.length === 0) continue
        const row = JSON.parse(ln) as {
          frame: number
          s2cPreByClient?: Record<string, string[]>
          s2cPostByClient?: Record<string, string[]>
        }
        for (const [cid, pkts] of Object.entries(row.s2cPreByClient ?? {})) {
          const jf = joinFrameByCid.get(cid) ?? 2
          if (row.frame > jf) {
            totalPostJoinPrePackets += pkts.length
            for (const hex of pkts) {
              const op = hex.slice(0, 2).toLowerCase()
              postJoinPreOpCounts.set(op, (postJoinPreOpCounts.get(op) ?? 0) + 1)
            }
          }
        }
        for (const [cid, pkts] of Object.entries(row.s2cPostByClient ?? {})) {
          const jf = joinFrameByCid.get(cid) ?? 2
          if (row.frame > jf) {
            totalPostJoinOutOfFrame += pkts.length
            for (const hex of pkts) {
              const op = hex.slice(0, 2).toLowerCase()
              postJoinOpCounts.set(op, (postJoinOpCounts.get(op) ?? 0) + 1)
            }
          }
        }
      }
    }

    expect(totalDropped).toBe(0)
    // Post-join s2cPre packets delivered to already-joined peers during peer join (3P..8P)
    // and peer leave (C2S 0x69 -> S2C 0x5C/0x5A/0x05/0x06), all strictly matched with 0 drops.
    expect(totalPostJoinPrePackets).toBe(286)
    expect(countMapToSortedRecord(postJoinPreOpCounts)).toEqual({
      '05': 12,
      '06': 12,
      '22': 8,
      '23': 1,
      '5a': 41,
      '5c': 41,
      '6d': 2,
      '75': 107,
      '77': 1,
      '7a': 6,
      '81': 2,
      '8d': 15,
      '92': 4,
      '9e': 18,
      '9f': 2,
      a0: 10,
      aa: 2,
      ac: 2,
    })
    expect(totalPostJoinOutOfFrame).toBe(7033)
    expect(countMapToSortedRecord(postJoinOpCounts)).toEqual({
      '18': 36,
      '19': 2,
      '1a': 580,
      '1b': 139,
      '1c': 5,
      '1d': 3,
      '1e': 4,
      '95': 3976,
      '96': 2288,
    })
  }, 240_000)

  it('[#2111] enforces strict full-sequence s2cPre / s2cPreByClient equality (Items B..H CLOSED) across all 368 SP + 23 MP = 391 committed OOF pairs plus q0-ping-town-walk (392 total)', () => {
    const KNOWN_SP_DLL_PRE_OPCODES = new Set([
      '03', '07', '0b', '15', '19', '1b', '1c', '1d', '1e', '1f', '21', '22', '23', '27', '28',
      '29', '53', '59', '5e', '5f', '6d', '76', '7b', '7e', '94', '95', '9c', '9d', '9e', '9f', 'a0',
      'aa', 'ac',
    ])
    const STEP9_LOGON_PREFIX_OPS = ['af', '01', '00', '02'] as const

    const { singleClient, multiClient } = listCommittedPlayFixturesByMode()
    expect(singleClient.length).toBe(368)
    expect(multiClient.length).toBe(23)

    const spProbeFixture: CommittedPlayFixture = {
      name: Q0_PING_PROBE_NAME,
      bundlePath: join(OUT_OF_FRAME_PROBES_DIR, `${Q0_PING_PROBE_NAME}.d2play.json`),
      tracePath: join(OUT_OF_FRAME_PROBES_DIR, `${Q0_PING_PROBE_NAME}.dll-trace.ndjson.gz`),
    }
    const allSingleClientFixtures: readonly CommittedPlayFixture[] = [
      ...singleClient,
      spProbeFixture,
    ]
    expect(allSingleClientFixtures.length + multiClient.length).toBe(392)

    const spDllPreOps = new Map<string, number>()
    const spTsPreOps = new Map<string, number>()
    let spDllPreTotal = 0
    let spTsPreTotal = 0
    let spItemBStat1d = 0
    let spItemBStat1e = 0
    let spItemBStat1f = 0
    let spItemC0bAfter29 = 0
    let spItemC94Before22 = 0
    let spItemDZeroCoords59 = 0
    let spStep9Stripped = 0

    for (let fxIdx = 0; fxIdx < allSingleClientFixtures.length; fxIdx++) {
      const fx = allSingleClientFixtures[fxIdx]!
      const isManifestSp = fxIdx < singleClient.length
      const bundle = parsePlayRecordingBundle113c(JSON.parse(readFileSync(fx.bundlePath, 'utf8')))
      const oracleBuf = readGzipBufferSync(fx.tracePath)
      let f2Line: string | undefined
      for (const ln of iterNdjsonLines(oracleBuf)) {
        if (ln.startsWith('{"frame":2,')) {
          f2Line = ln
          break
        }
      }
      expect(f2Line, `${fx.name}: Frame-2 oracle row`).toBeDefined()
      const f2Row = JSON.parse(f2Line!) as {
        s2cPre?: string[]
        s2c: string[]
        s2cPost?: string[]
      }
      const dllPreNorm = expandOracle0x3eZeroTailPackets113c(
        (f2Row.s2cPre ?? []).map(normalizeS2cPacket113c),
      )
      const joinSuffixLen = expandOracle0x3eZeroTailPackets113c(
        [...f2Row.s2c, ...(f2Row.s2cPost ?? [])].map(normalizeS2cPacket113c),
      ).length

      const recF2 = parseD2CapJsonl(bundle.d2cap)
        .records.filter((r) => r.conn === 'game' && r.dir === 's2c' && r.t === 1080)
        .map((r) => r.hex.toLowerCase())
      expect(recF2.length, `${fx.name}: F2 recording non-empty`).toBeGreaterThan(joinSuffixLen + 4)
      expect(recF2[recF2.length - 1]!.slice(0, 2), `${fx.name}: trailing F2 logon pong`).toBe('8f')
      const recNoPong = recF2.slice(0, -1)
      const rawTsPrefix = recNoPong.slice(0, recNoPong.length - joinSuffixLen)

      // Client 1 recording must begin with the exact 4-packet Step-9 logon prefix `[0xAF, 0x01, 0x00, 0x02]`.
      expect(
        rawTsPrefix.slice(0, 4).map((h) => h.slice(0, 2)),
        `${fx.name}: matched Step-9 leading prefix`,
      ).toEqual([...STEP9_LOGON_PREFIX_OPS])
      const tsPreNorm = expandOracle0x3eZeroTailPackets113c(
        rawTsPrefix.slice(4).map(normalizeS2cPacket113c),
      )

      // Strict packet-by-packet full-sequence equality for all 240 single-client OOF pairs!
      expect(tsPreNorm, `${fx.name}: strict full-sequence F2 s2cPre equality`).toEqual(dllPreNorm)

      if (!isManifestSp) continue
      spStep9Stripped++
      spDllPreTotal += dllPreNorm.length
      spTsPreTotal += tsPreNorm.length
      for (const h of dllPreNorm) {
        const op = h.slice(0, 2)
        expect(
          KNOWN_SP_DLL_PRE_OPCODES.has(op),
          `${fx.name}: unexpected DLL F2 s2cPre 0x${op}`,
        ).toBe(true)
        spDllPreOps.set(op, (spDllPreOps.get(op) ?? 0) + 1)
      }
      for (const h of tsPreNorm) {
        const op = h.slice(0, 2)
        spTsPreOps.set(op, (spTsPreOps.get(op) ?? 0) + 1)
      }

      // Item B (CLOSED): dual `0x1D`/`0x1E`/`0x1F` base-stat passes outside `0x6FCEC030`.
      const syncStart = tsPreNorm.findIndex(
        (h) => h.startsWith('95') || h.startsWith('18') || h.startsWith('96'),
      )
      const syncEnd = tsPreNorm.findIndex((h, idx) => idx > syncStart && h.startsWith('03'))
      for (let i = 0; i < tsPreNorm.length; i++) {
        if (i >= syncStart && i < syncEnd) continue
        const op = tsPreNorm[i]!.slice(0, 2)
        if (op === '1d') spItemBStat1d++
        else if (op === '1e') spItemBStat1e++
        else if (op === '1f') spItemBStat1f++
      }

      // Item C (CLOSED): `0x94` before `0x22`, `0x0B` after `0x29`.
      const idx0b = tsPreNorm.findIndex((h) => h.startsWith('0b'))
      const idx29 = tsPreNorm.findIndex((h) => h.startsWith('29'))
      const idx94 = tsPreNorm.findIndex((h) => h.startsWith('94'))
      const idx22 = tsPreNorm.findIndex((h) => h.startsWith('22'))
      if (idx0b > idx29) spItemC0bAfter29++
      if (idx94 >= 0 && idx22 >= 0 && idx94 < idx22) spItemC94Before22++

      // Item D (CLOSED): `0x59` carries `(0,0)` coords before placement, zero `0x75`, zero premature `0x81`.
      const ts59 = tsPreNorm.filter((h) => h.startsWith('59'))
      expect(ts59.length, `${fx.name}: single 0x59`).toBe(1)
      if (ts59[0]!.endsWith('00000000')) spItemDZeroCoords59++
    }

    // Exact closed-state totals across all 368 committed SP manifest traces (0 packet gap):
    expect(spStep9Stripped).toBe(368)
    expect(spDllPreTotal).toBe(24_040)
    expect(spTsPreTotal).toBe(24_040)
    expect(countMapToSortedRecord(spTsPreOps)).toEqual(countMapToSortedRecord(spDllPreOps))

    // All 7 former Option-B classes (Items B..H) verified CLOSED on TS recordings:
    expect(spItemBStat1d).toBe(4_288)
    expect(spItemBStat1e).toBe(822)
    expect(spItemBStat1f).toBe(1_506)
    expect(spItemC0bAfter29).toBe(368)
    expect(spItemC94Before22).toBe(368)
    expect(spItemDZeroCoords59).toBe(368)
    expect(spTsPreOps.get('aa')).toBe(371) // 368 player + 3 merc
    expect(spTsPreOps.get('76')).toBe(368)
    expect(spTsPreOps.get('75') ?? 0).toBe(0)
    expect(spTsPreOps.get('81') ?? 0).toBe(0) // zero premature pre-placement merc 0x81
    expect(spTsPreOps.get('5f')).toBe(368)
    expect(spTsPreOps.get('23')).toBe(951) // includes all early 0x6FD0CE7C 0x23 packets
    expect(spTsPreOps.get('07')).toBe(3_410) // includes all 368 leading spawn-room 0x07 packets
    expect(spTsPreOps.get('7e')).toBe(368)

    // Strict full-sequence `s2cPreByClient` equality across ALL 23 committed multi-client pairs:
    // `cid === 1` strips only the matched 4-packet Step-9 prefix; `cid >= 2` enforces 0-strip exactness
    // starting directly from `[0x01, 0x00, 0x02, 0x59, ...]`.
    let mpClientsChecked = 0
    let mpMidJoinClientsChecked = 0
    for (const fx of multiClient) {
      const bundle = parsePlayRecordingBundle113c(JSON.parse(readFileSync(fx.bundlePath, 'utf8')))
      const oracleBuf = readGzipBufferSync(fx.tracePath)
      const rowsByFrame = new Map<
        number,
        {
          s2cPreByClient?: Record<string, string[]>
          s2cByClient?: Record<string, string[]>
          s2cPostByClient?: Record<string, string[]>
        }
      >()
      const mpIter = iterNdjsonLines(oracleBuf)
      mpIter.next() // skip header
      for (const ln of mpIter) {
        const trimmed = ln.trim()
        if (trimmed.length === 0) continue
        const row = JSON.parse(trimmed) as {
          frame: number
          s2cPreByClient?: Record<string, string[]>
          s2cByClient?: Record<string, string[]>
          s2cPostByClient?: Record<string, string[]>
        }
        rowsByFrame.set(row.frame, row)
      }

      for (const cl of bundle.scenario.clients ?? []) {
        const cid = cl.clientId
        const cidKey = String(cid)
        const jf = cl.joinFrame
        const row = rowsByFrame.get(jf)
        expect(row, `${fx.name} cid=${cid}: joinFrame F${jf} oracle row`).toBeDefined()
        const dllPreNorm = expandOracle0x3eZeroTailPackets113c(
          (row!.s2cPreByClient?.[cidKey] ?? []).map(normalizeS2cPacket113c),
        )
        const dllSuffixLen = expandOracle0x3eZeroTailPackets113c(
          [...(row!.s2cByClient?.[cidKey] ?? []), ...(row!.s2cPostByClient?.[cidKey] ?? [])].map(
            normalizeS2cPacket113c,
          ),
        ).length

        const capText = cid === 1 ? bundle.d2cap : bundle.d2capByClient?.[cidKey]
        expect(capText, `${fx.name} cid=${cid}: d2cap text`).toBeDefined()
        const recJoin = parseD2CapJsonl(capText!)
          .records.filter(
            (r) => r.conn === 'game' && r.dir === 's2c' && (r.t - 1000) / 40 === jf,
          )
          .map((r) => r.hex.toLowerCase())

        if (cid === 1) {
          expect(recJoin[recJoin.length - 1]!.slice(0, 2), `${fx.name} cid=1: trailing pong`).toBe(
            '8f',
          )
          const rawPrefix = recJoin.slice(0, recJoin.length - 1 - dllSuffixLen)
          expect(
            rawPrefix.slice(0, 4).map((h) => h.slice(0, 2)),
            `${fx.name} cid=1: Step-9 prefix`,
          ).toEqual([...STEP9_LOGON_PREFIX_OPS])
          const tsPreNorm = expandOracle0x3eZeroTailPackets113c(
            rawPrefix.slice(4).map(normalizeS2cPacket113c),
          )
          expect(tsPreNorm, `${fx.name} cid=1: strict F2 s2cPre equality`).toEqual(dllPreNorm)
        } else {
          const rawPrefix = recJoin.slice(0, recJoin.length - dllSuffixLen)
          // cid >= 2 MUST match with ZERO stripping, beginning at `[0x01, 0x00, 0x02, 0x59, ...]`.
          expect(
            rawPrefix.slice(0, 4).map((h) => h.slice(0, 2)),
            `${fx.name} cid=${cid}: 0-strip leading ops`,
          ).toEqual(['01', '00', '02', '59'])
          const tsPreNorm = expandOracle0x3eZeroTailPackets113c(
            rawPrefix.map(normalizeS2cPacket113c),
          )
          expect(tsPreNorm, `${fx.name} cid=${cid}: strict 0-strip s2cPreByClient equality`).toEqual(
            dllPreNorm,
          )
          mpMidJoinClientsChecked++
        }
        mpClientsChecked++
      }
    }
    expect(mpClientsChecked).toBeGreaterThanOrEqual(38)
    expect(mpMidJoinClientsChecked).toBeGreaterThanOrEqual(19)
  }, 240_000)

  it('pins the exact Phase-B out-of-frame parity frames across real-DLL traces (ama-jav, pal-deffensive, bar-combat-1/2, a3g4)', () => {
    const readFrameRow = (
      relTrace: string,
      targetFrame: number,
    ): { s2c?: string[]; s2cPost?: string[] } => {
      const txt = gunzipSync(readFileSync(resolve(PLAY_ROOT, relTrace))).toString('utf8')
      for (const line of txt.split('\n').slice(1)) {
        if (!line.startsWith(`{"frame":${targetFrame},`)) continue
        return JSON.parse(line) as { s2c?: string[]; s2cPost?: string[] }
      }
      throw new Error(`Missing frame ${targetFrame} in ${relTrace}`)
    }

    // 1. `ama-jav` F67: `0x6FC6BEF2` pre-placement `(0, 0)` shadow triggers `0x96` WalkVerify on F67
    expect(readFrameRow('recordings/ama-jav.dll-trace.ndjson.gz', 67).s2cPost).toEqual([
      '96c681328bd588b255',
    ])

    // 2. `pal-deffensive` F21: `0x6FC6BEF2` pre-EVENT3 HP (`1058 -> 1057`) triggers `0x95` on F21
    expect(readFrameRow('recordings/pal-deffensive.dll-trace.ndjson.gz', 21).s2cPost).toEqual([
      '952104204171e0f0a268e2b008',
    ])

    // 3. `bar-combat-2` F2: end-of-F2 `0x6FC4BE20` emits `0x95` in F2 `s2cPost` after BO HP clamp
    expect(readFrameRow('recordings/bar-combat-2.dll-trace.ndjson.gz', 2).s2cPost).toEqual([
      '95f905c3c02f222f8242228f02',
    ])

    // 4. `bar-combat-1` F255/F272/F406 gold `0x1E` + F377 `0x19` captured directly in `s2cPost`
    expect(readFrameRow('recordings/bar-combat-1.dll-trace.ndjson.gz', 255).s2cPost).toContain(
      '1e0e7506',
    )
    expect(readFrameRow('recordings/bar-combat-1.dll-trace.ndjson.gz', 272).s2cPost).toContain(
      '1e0e5508',
    )
    expect(readFrameRow('recordings/bar-combat-1.dll-trace.ndjson.gz', 406).s2cPost).toContain(
      '1e0e1e08',
    )
    expect(readFrameRow('recordings/bar-combat-1.dll-trace.ndjson.gz', 377).s2cPost).toContain(
      '1901',
    )

    // 5. `a3g4-a3q6-mephisto-and-act4` F3764: post-`GAME_UpdateGameFrame` `0x6FC4D53F` runs `0x6FC4BE20`
    //    even on an Act 3 -> Act 4 transition frame (`dwClientState 5 -> 4`)
    expect(
      readFrameRow('bot-recordings/a3g4-a3q6-mephisto-and-act4.dll-trace.ndjson.gz', 3764).s2cPost,
    ).toEqual(['95978069003500776276e2de05'])
  })

  it('verifies committed real-DLL probe fixtures for Queue-0 C2S 0x6D -> S2C 0x8F and PlayerPos=1 S2C 0x16 (no fabricated payloads)', async () => {
    const pong8f = `8f${'00'.repeat(32)}`

    // 1. Committed real-DLL Queue-0 probe pair (`tests/fixtures/oracle/play/probes/q0-ping-town-walk.*`):
    //    3 in-game Queue-0 `C2S 0x6D` pings routed through `oracleQueue0`, logged in `"q0"`,
    //    answered in `"s2cPre"` on F12, F68 (mixed pre+in+post frame!), and F140.
    const q0Bundle = parsePlayRecordingBundle113c(
      JSON.parse(readFileSync(join(OUT_OF_FRAME_PROBES_DIR, `${Q0_PING_PROBE_NAME}.d2play.json`), 'utf8')),
    )
    const q0TraceText = gunzipSync(
      readFileSync(join(OUT_OF_FRAME_PROBES_DIR, `${Q0_PING_PROBE_NAME}.dll-trace.ndjson.gz`)),
    ).toString('utf8')

    const scenarioJson = buildOracleScenarioJson(q0Bundle, Q0_PING_PROBE_NAME, 'unused.d2s') as {
      oracleS2cOutOfFrame?: unknown
      oracleQueue0?: readonly { frame: number; c2s: string }[]
      inputs: readonly { frame: number; c2s: string }[]
    }
    expect(scenarioJson.oracleS2cOutOfFrame).toBe(true)
    expect(scenarioJson.inputs.filter((i) => i.c2s.toLowerCase().startsWith('6d'))).toEqual([])
    const expectedQ0 = Q0_PING_PROBE_INPUTS.map(([frame, c2s]) => ({
      frame: frame + PLAY_RECORDING_INPUT_FRAME_OFFSET,
      c2s,
    }))
    expect(scenarioJson.oracleQueue0).toEqual(expectedQ0)
    expect(oracleQueue0InputsFromScenario(q0Bundle.scenario)).toEqual(expectedQ0)

    const mapService = await loadMapServiceFromDir(TILES_PACK_DIR)
    const resolveAreaBootstrap = createAreaBootstrapResolver(
      createMapServiceAreaLevelSource(mapService),
    )
    const replayed = replayPlayRecording113c(q0Bundle, { resolveAreaBootstrap })
    expect(replayed.firstMismatch).toBeNull()

    const q0Cmp = compareOracleWithRecording(q0TraceText, q0Bundle.d2cap, q0Bundle.scenario.frames, {
      expectedQueue0: expectedQ0,
    })
    expect(q0Cmp.s2cOutOfFrame).toBe(true)
    expect(q0Cmp.droppedInvisibleRecordingPackets).toBe(0)
    expect(q0Cmp.firstDivergence).toBeNull()
    expect(q0Cmp.matchingFrames).toBe(q0Cmp.framesCompared)
    expect(q0Cmp.outOfFrameOraclePackets).toBe(8) // 3 s2cPre 0x8F + 5 s2cPost 0x96
    expect(q0Cmp.joinPreMatches).toBe(true)
    expect(q0Cmp.joinPreMismatch).toBeNull()
    expect(q0Cmp.joinPreRecordingPackets).toBe(q0Cmp.joinPreOraclePackets)
    expect(q0Cmp.queue0Inputs).toEqual(expectedQ0)
    expect(q0Cmp.queue0InputsMatchScenario).toBe(true)
    expect(strictLockstepViolations(q0Cmp)).toEqual([])

    // Verify F68 in the real-DLL probe carries all three buckets simultaneously in wire order:
    const f68Line = q0TraceText.split('\n').find((l) => l.startsWith('{"frame":68,'))
    expect(f68Line).toBeDefined()
    const f68Row = JSON.parse(f68Line!) as {
      q0?: string[]
      s2cPre?: string[]
      s2c: string[]
      s2cPost?: string[]
    }
    expect(f68Row.q0).toEqual(['6d78563412efcdab0000000000'])
    expect(f68Row.s2cPre).toEqual([pong8f])
    expect(f68Row.s2c.length).toBeGreaterThan(0)
    expect(f68Row.s2cPost?.length).toBeGreaterThan(0)

    // Tampering expectedQueue0 (C5 auditability) must be flagged by strictLockstepViolations:
    const q0MismatchCmp = compareOracleWithRecording(
      q0TraceText,
      q0Bundle.d2cap,
      q0Bundle.scenario.frames,
      { expectedQueue0: expectedQ0.slice(0, 2) },
    )
    expect(q0MismatchCmp.queue0InputsMatchScenario).toBe(false)
    expect(strictLockstepViolations(q0MismatchCmp)).toEqual(
      expect.arrayContaining([expect.stringMatching(/Queue-0 inputs logged by the host/)]),
    )

    // 2. Live TS kernel post-logon Queue-0 tick alignment: feeding C2S 0x6D after F5 queues it
    //    for the NEXT stepFrame() (F6), matching D2Game.#10040 (`s2cPre` of F6).
    const townBundle = parsePlayRecordingBundle113c(
      JSON.parse(readFileSync(resolve(PLAY_ROOT, 'play-town-walk.d2play.json'), 'utf8')),
    )
    const sc = townBundle.scenario
    const adapter = new LocalKernelD2gsAdapter113c({
      charName: sc.charName,
      d2s: playRecordingBase64ToBytes(townBundle.d2sBase64),
      difficulty: sc.difficulty,
      mapSeed: sc.seed,
      playersX: sc.playersX,
      resolveAreaBootstrap,
      playRecorder: new PlayRecorder113c(),
    })
    adapter.bridge.stepFrame() // F3
    adapter.bridge.stepFrame() // F4
    adapter.bridge.stepFrame() // F5
    expect(adapter.bridge.frame).toBe(5)
    expect(
      adapter.bridge.feedC2SPacket(adapter.handle.clientId, hexToBytes(`6d${'00'.repeat(12)}`)),
    ).toBe(true)
    adapter.bridge.stepFrame() // F6 dispatches Queue 0 at start of tick
    expect(adapter.bridge.frame).toBe(6)
    const recorded = exportPlayRecording113c(adapter)
    const s2cAtFrame = (frame: number): string[] =>
      parseD2CapJsonl(recorded.d2cap)
        .records.filter((r) => r.conn === 'game' && r.dir === 's2c' && (r.t - 1000) / 40 === frame)
        .map((r) => r.hex.toLowerCase())
    expect(s2cAtFrame(5)).toEqual([])
    expect(s2cAtFrame(6)).toEqual([pong8f])

    // 3. Committed real-DLL `PlayerPos = 1` probe (`tests/fixtures/oracle/play/probes/playerpos-town-walk.dll-trace.ndjson.gz`):
    //    captures authentic `S2C 0x16` packets via `pkt16_wrap` (`0x6FCAA2A0`) in `s2cPost`.
    const ppTraceText = gunzipSync(
      readFileSync(join(OUT_OF_FRAME_PROBES_DIR, `${PLAYERPOS_PROBE_NAME}.dll-trace.ndjson.gz`)),
    ).toString('utf8')
    const ppLines = ppTraceText.split('\n').filter((l) => l.trim().length > 0)
    const ppHeader = JSON.parse(ppLines[0]!) as { s2cOutOfFrame?: unknown }
    expect(ppHeader.s2cOutOfFrame).toBe(true)

    const realPkt16: { frame: number; hex: string }[] = []
    for (let i = 1; i < ppLines.length; i++) {
      const row = JSON.parse(ppLines[i]!) as { frame: number; s2cPost?: string[] }
      if (row.frame < 3 || !Array.isArray(row.s2cPost)) continue
      for (const hex of row.s2cPost) {
        if (hex.toLowerCase().startsWith('16')) {
          realPkt16.push({ frame: row.frame, hex: hex.toLowerCase() })
        }
      }
    }
    expect(realPkt16.length).toBe(36)
    expect(realPkt16[0]).toEqual({
      frame: 11,
      hex: '16160001000100000087174513000000000000000000',
    })
    for (const pkt of realPkt16) {
      expect(pkt.hex.length).toBe(44) // wLen = 9*1 + 13 = 22 bytes
      expect(pkt.hex.slice(2, 8)).toBe('160001') // wLen=0x0016, nCount=1
      // Deterministic zero tail from `D2Game:0x6FCAA442..0x6FCAA44B` (`rep stos` zero-fill)
      expect(pkt.hex.endsWith('00'.repeat(9))).toBe(true)
    }

    // Strict comparison of authentic real-DLL `0x16`: exact match passes, and flipping ANY byte
    // (including any of the 9 zero-filled trailing bytes — no mask per m2) MUST diverge!
    const authenticPkt16 = realPkt16[0]!.hex
    const oracle16 = mkOutOfFrameOracle([
      { frame: 2, s2c: ['04'] },
      { frame: 3, s2c: [], s2cPost: [authenticPkt16] },
    ])
    const cap16 = mkCapFrames([
      { frame: 2, hex: '04' },
      { frame: 3, hex: authenticPkt16 },
    ])
    const ok16 = compareOracleWithRecording(oracle16, cap16, 3)
    expect(ok16.firstDivergence).toBeNull()
    expect(ok16.outOfFrameOraclePackets).toBe(1)
    for (let b = 0; b < authenticPkt16.length / 2; b++) {
      expect(
        compareOracleWithRecording(
          oracle16,
          mkCapFrames([
            { frame: 2, hex: '04' },
            { frame: 3, hex: flipByte(authenticPkt16, b) },
          ]),
          3,
        ).firstDivergence?.frame,
        `authentic 0x16 byte +${b} flip must diverge`,
      ).toBe(3)
    }
  }, 60_000)

  it('rejects dropping, adding, or mutating ANY single s2cPre/s2cPost opcode on s2cOutOfFrame: true traces', () => {
    const cases: readonly {
      readonly label: string
      readonly bucket: 's2cPre' | 's2cPost'
      readonly hex: string
      readonly mutatedHex: string
    }[] = [
      {
        label: '0x95 HPMPPotUpdate',
        bucket: 's2cPost',
        hex: '952104204171e0f0a268e2b008',
        mutatedHex: flipLastByte('952104204171e0f0a268e2b008'),
      },
      {
        label: '0x96 WalkVerify',
        bucket: 's2cPost',
        hex: '96c681328bd588b255',
        mutatedHex: flipLastByte('96c681328bd588b255'),
      },
      {
        label: '0x18 HPMPUpdate',
        bucket: 's2cPost',
        hex: '183780074016000000000000000001',
        mutatedHex: flipLastByte('183780074016000000000000000001'),
      },
      {
        label: '0x19 GoldToInvByte',
        bucket: 's2cPost',
        hex: '1901',
        mutatedHex: '1902',
      },
      {
        label: '0x1A AddExpByte',
        bucket: 's2cPost',
        hex: '1a2a',
        mutatedHex: '1a2b',
      },
      {
        label: '0x1B AddExpWord',
        bucket: 's2cPost',
        hex: '1b3412',
        mutatedHex: '1b3512',
      },
      {
        label: '0x1C AddExpDword',
        bucket: 's2cPost',
        hex: '1c78563412',
        mutatedHex: '1c79563412',
      },
      {
        label: '0x8F Pong (F3+ s2cPre)',
        bucket: 's2cPre',
        hex: `8f${'00'.repeat(32)}`,
        mutatedHex: `8f01${'00'.repeat(31)}`,
      },
      {
        label: '0x1D Gold BaseAttributeByte (stat 0x0E)',
        bucket: 's2cPost',
        hex: '1d0e05',
        mutatedHex: '1d0e06',
      },
      {
        label: '0x1E Gold BaseAttributeWord (stat 0x0E)',
        bucket: 's2cPost',
        hex: '1e0e7506',
        mutatedHex: '1e0e7606',
      },
      {
        label: '0x1F Gold BaseAttributeDword (stat 0x0E)',
        bucket: 's2cPost',
        hex: '1f0e75060100',
        mutatedHex: '1f0e76060100',
      },
      {
        label: '0x16 MultipleUnitAssign (semantic coord flip)',
        bucket: 's2cPost',
        hex: `16160001000100000087174513${'00'.repeat(9)}`,
        mutatedHex: `16160001000100000088174513${'00'.repeat(9)}`,
      },
    ]

    for (const c of cases) {
      const f3Row =
        c.bucket === 's2cPre'
          ? { frame: 3, s2cPre: [c.hex], s2c: [] }
          : { frame: 3, s2c: [], s2cPost: [c.hex] }
      const oracleWithPkt = mkOutOfFrameOracle([{ frame: 2, s2c: ['04'] }, f3Row])
      const oracleEmptyF3 = mkOutOfFrameOracle([
        { frame: 2, s2c: ['04'] },
        { frame: 3, s2c: [] },
      ])
      const capWithPkt = mkCapFrames([
        { frame: 2, hex: '04' },
        { frame: 3, hex: c.hex },
      ])
      const capEmptyF3 = mkCapFrames([{ frame: 2, hex: '04' }])
      const capMutated = mkCapFrames([
        { frame: 2, hex: '04' },
        { frame: 3, hex: c.mutatedHex },
      ])

      const clean = compareOracleWithRecording(oracleWithPkt, capWithPkt, 3)
      expect(clean.firstDivergence, `${c.label}: clean match`).toBeNull()
      expect(clean.droppedInvisibleRecordingPackets, `${c.label}: 0 dropped`).toBe(0)

      expect(
        compareOracleWithRecording(oracleWithPkt, capEmptyF3, 3).firstDivergence?.frame,
        `${c.label}: drop from recording must fail`,
      ).toBe(3)

      expect(
        compareOracleWithRecording(oracleEmptyF3, capWithPkt, 3).firstDivergence?.frame,
        `${c.label}: extra in recording must fail`,
      ).toBe(3)

      expect(
        compareOracleWithRecording(oracleWithPkt, capMutated, 3).firstDivergence?.frame,
        `${c.label}: mutated byte must fail`,
      ).toBe(3)
    }
  })

  it('enforces fail-closed legacy mode (m1), s2cOverflow rejection (m4), F2 logon pong exact-1-last rule (M2e), and F2 join sync group (M1)', () => {
    const pong8f = `8f${'00'.repeat(32)}`
    const validJoinOracle = mkOutOfFrameOracle([
      { frame: 2, s2cPre: ['95378007401600000000000000', '0300'], s2c: ['04', '5a0204'] },
      { frame: 3, s2c: [] },
    ])
    const validCap = mkCapFrames([
      { frame: 2, hex: '95378007401600000000000000' },
      { frame: 2, hex: '0300' },
      { frame: 2, hex: '04' },
      { frame: 2, hex: '5a0204' },
      { frame: 2, hex: pong8f },
    ])

    // Baseline clean check passes strictLockstepViolations with empty expectedQueue0:
    const clean = compareOracleWithRecording(validJoinOracle, validCap, 3, { expectedQueue0: [] })
    expect(clean.joinPreMatches).toBe(true)
    expect(clean.joinPreMismatch).toBeNull()
    expect(clean.joinPreRecordingPackets).toBe(clean.joinPreOraclePackets)
    expect(strictLockstepViolations(clean)).toEqual([])

    // m1: Flag-less trace throws by default, and legacyInFrameOnlyTrace on a flagged trace also throws:
    const flaglessOracle = `${[
      JSON.stringify({ schema: 'd2oracle/1', source: 'oracle', s2c: true }),
      JSON.stringify({ frame: 2, s2c: ['04'] }),
      JSON.stringify({ frame: 3, s2c: [] }),
    ].join('\n')}\n`
    expect(() => compareOracleWithRecording(flaglessOracle, validCap, 3)).toThrow(
      /Real DLL trace lacks "s2cOutOfFrame": true/,
    )
    expect(() =>
      compareOracleWithRecording(validJoinOracle, validCap, 3, { legacyInFrameOnlyTrace: true }),
    ).toThrow(/legacyInFrameOnlyTrace was requested/)

    // m4: Any row carrying `"s2cOverflow": true` throws loudly:
    const overflowOracle = mkOutOfFrameOracle([
      { frame: 2, s2cPre: ['95378007401600000000000000', '0300'], s2c: ['04', '5a0204'] },
      { frame: 3, s2c: [], s2cOverflow: true },
    ])
    expect(() =>
      compareOracleWithRecording(overflowOracle, validCap, 3, { expectedQueue0: [] }),
    ).toThrow(/s2cOverflow/)

    // M2e: F2 logon pong must be exact count 1 AND the final F2 packet:
    const zeroPongCap = mkCapFrames([
      { frame: 2, hex: '95378007401600000000000000' },
      { frame: 2, hex: '0300' },
      { frame: 2, hex: '04' },
      { frame: 2, hex: '5a0204' },
    ])
    expect(
      strictLockstepViolations(
        compareOracleWithRecording(validJoinOracle, zeroPongCap, 3, { expectedQueue0: [] }),
      ),
    ).toEqual(expect.arrayContaining([expect.stringMatching(/F2 logon pong/)]))

    const twoPongsCap = mkCapFrames([
      { frame: 2, hex: pong8f },
      { frame: 2, hex: '95378007401600000000000000' },
      { frame: 2, hex: '0300' },
      { frame: 2, hex: '04' },
      { frame: 2, hex: '5a0204' },
      { frame: 2, hex: pong8f },
    ])
    expect(
      strictLockstepViolations(
        compareOracleWithRecording(validJoinOracle, twoPongsCap, 3, { expectedQueue0: [] }),
      ),
    ).toEqual(expect.arrayContaining([expect.stringMatching(/F2 logon pong/)]))

    const nonLastPongCap = mkCapFrames([
      { frame: 2, hex: '95378007401600000000000000' },
      { frame: 2, hex: '0300' },
      { frame: 2, hex: '04' },
      { frame: 2, hex: pong8f },
      { frame: 2, hex: '5a0204' },
    ])
    expect(
      strictLockstepViolations(
        compareOracleWithRecording(validJoinOracle, nonLastPongCap, 3, { expectedQueue0: [] }),
      ),
    ).toEqual(expect.arrayContaining([expect.stringMatching(/F2 logon pong/)]))

    // M1: F2 join sync group mismatch is rejected by strictLockstepViolations:
    const badSyncCap = mkCapFrames([
      { frame: 2, hex: '95378007401600000000000001' },
      { frame: 2, hex: '0300' },
      { frame: 2, hex: '04' },
      { frame: 2, hex: '5a0204' },
      { frame: 2, hex: pong8f },
    ])
    const badSyncCmp = compareOracleWithRecording(validJoinOracle, badSyncCap, 3, {
      expectedQueue0: [],
    })
    expect(badSyncCmp.joinSyncMatches).toBe(false)
    expect(strictLockstepViolations(badSyncCmp)).toEqual(
      expect.arrayContaining([expect.stringMatching(/F2 join sync group/)]),
    )
  })

  it('importPlayRecording enforces s2cOutOfFrame: true and rejects F3+ s2cPre/s2cPost tampers end-to-end', async () => {
    const bundle = parsePlayRecordingBundle113c(
      JSON.parse(readFileSync(resolve(PLAY_ROOT, 'play-town-walk.d2play.json'), 'utf8')),
    )
    const oracleText = gunzipSync(
      readFileSync(resolve(PLAY_ROOT, 'play-town-walk.dll-trace.ndjson.gz')),
    ).toString('utf8')
    const oracleLines = oracleText.split('\n')

    const tmpDir = mkdtempSync(join(tmpdir(), 'k9-oof-gate-'))
    try {
      const bundlePath = join(tmpDir, 'play-town-walk.d2play.json')
      writeFileSync(bundlePath, JSON.stringify(bundle))

      const runWithMutatedTrace = async (tag: string, mutatedLines: readonly string[]): Promise<void> => {
        writeFileSync(
          join(tmpDir, 'play-town-walk.dll-trace.ndjson.gz'),
          gzipSync(Buffer.from(mutatedLines.join('\n'), 'utf8')),
        )
        await importPlayRecording({
          bundlePath,
          name: 'play-town-walk',
          outDir: join(tmpDir, `out-${tag}`),
          manifestDir: tmpDir,
          verifyTs: false,
        })
      }

      // 1. Legacy header without `s2cOutOfFrame: true` MUST be rejected
      const legacyHeader = JSON.parse(oracleLines[0]!) as Record<string, unknown>
      delete legacyHeader.s2cOutOfFrame
      await expect(
        runWithMutatedTrace('legacy-hdr', [JSON.stringify(legacyHeader), ...oracleLines.slice(1)]),
      ).rejects.toThrow(/Real DLL trace lacks "s2cOutOfFrame": true/)

      // 2. Find first F3+ frame with `s2cPost` (`0x96` WalkVerify in play-town-walk)
      const postIdx = oracleLines.findIndex(
        (ln, i) => i > 0 && ln.includes('"s2cPost":[') && !ln.startsWith('{"frame":2,'),
      )
      expect(postIdx).toBeGreaterThan(0)
      const postRow = JSON.parse(oracleLines[postIdx]!) as {
        frame: number
        s2cPost: string[]
        [k: string]: unknown
      }

      // 2a. Dropping `s2cPost` `0x96` from the trace MUST fail lockstep at exact frame
      const droppedPostLines = [...oracleLines]
      const rowWithoutPost = { ...postRow }
      delete (rowWithoutPost as { s2cPost?: string[] }).s2cPost
      droppedPostLines[postIdx] = JSON.stringify(rowWithoutPost)
      await expect(runWithMutatedTrace('drop-96', droppedPostLines)).rejects.toThrow(
        new RegExp(`Real DLL lockstep diverged at F${postRow.frame}`),
      )

      // 2b. Mutating 1 byte of `s2cPost` `0x96` MUST fail lockstep at exact frame
      const mutatedPostLines = [...oracleLines]
      mutatedPostLines[postIdx] = JSON.stringify({
        ...postRow,
        s2cPost: [flipLastByte(postRow.s2cPost[0]!), ...postRow.s2cPost.slice(1)],
      })
      await expect(runWithMutatedTrace('mutate-96', mutatedPostLines)).rejects.toThrow(
        new RegExp(`Real DLL lockstep diverged at F${postRow.frame}`),
      )

      // 3. Injecting an extra `s2cPre` `0x8F` Pong on F10 MUST fail lockstep at F10
      const f10Idx = oracleLines.findIndex((ln) => ln.startsWith('{"frame":10,'))
      expect(f10Idx).toBeGreaterThan(0)
      const f10Row = JSON.parse(oracleLines[f10Idx]!) as Record<string, unknown>
      const extra8fLines = [...oracleLines]
      extra8fLines[f10Idx] = JSON.stringify({ ...f10Row, s2cPre: [`8f${'00'.repeat(32)}`] })
      await expect(runWithMutatedTrace('extra-8f', extra8fLines)).rejects.toThrow(
        /Real DLL lockstep diverged at F10/,
      )

      // 4. Injecting an extra out-of-frame gold `0x1E` (`1e0e7506`) on F10 MUST fail lockstep at F10
      const extraGoldLines = [...oracleLines]
      extraGoldLines[f10Idx] = JSON.stringify({ ...f10Row, s2cPost: ['1e0e7506'] })
      await expect(runWithMutatedTrace('extra-gold', extraGoldLines)).rejects.toThrow(
        /Real DLL lockstep diverged at F10/,
      )
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  }, 60_000)
})
