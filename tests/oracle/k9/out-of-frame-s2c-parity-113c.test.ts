/**
 * `#2098` (`[K9-4]`): regression suite for out-of-frame real-DLL S2C capture (`s2cPre` / `s2cPost`),
 * zero-drop F3+ lockstep comparison, strict Frame-2 `0x6FCEC030` join sync parity + Option-B census
 * pin for the 7 OPEN `#2097`-domain Frame-2 `s2cPre` classes, real-DLL probe fixtures for Queue-0
 * `C2S 0x6D -> S2C 0x8F` and `PlayerPos=1` `S2C 0x16`, fail-closed legacy/overflow/q0/pong gates,
 * and Phase-B TS parity fixes.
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
  it('pins exact zero-drop F3+ lockstep, Frame-2 0x6FCEC030 join sync, and logon pong counts across all 239 committed single-client traces', () => {
    const fixtures = listCommittedPlayFixturesByMode().singleClient
    expect(fixtures.length).toBe(239)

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
      const oracleText = gunzipSync(readFileSync(fx.tracePath)).toString('utf8')
      const lines = oracleText.split('\n')
      const header = JSON.parse(lines[0]!) as { s2cOutOfFrame?: unknown }
      expect(header.s2cOutOfFrame, `${fx.name}: trace header must set s2cOutOfFrame: true`).toBe(
        true,
      )

      const cmp = compareOracleWithRecording(oracleText, bundle.d2cap, bundle.scenario.frames, {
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

      for (let i = 1; i < lines.length; i++) {
        const ln = lines[i]!.trim()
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
    expect(totalF3OutOfFrame).toBe(32_369)
    expect(countMapToSortedRecord(f3PostOpCounts)).toEqual({
      '18': 821,
      '19': 5,
      '1a': 2_440,
      '1b': 1_067,
      '1c': 14,
      '1d': 2,
      '1e': 9,
      '1f': 5,
      '95': 23_282,
      '96': 4_723,
    })
    expect(totalJoinSyncPackets).toBe(547)
    expect(countMapToSortedRecord(f2SyncOpCounts)).toEqual({
      '19': 2,
      '1b': 2,
      '1c': 233,
      '1e': 7,
      '1f': 64,
      '95': 239,
    })
  }, 90_000)

  it('[#2107/#2109] pins exact zero-drop multi-client OOF lockstep (s2cPreByClient/s2cByClient/s2cPostByClient) across all 5 multi-client traces (4 K9-MP + 1 K9-LONG)', () => {
    const fixtures = listCommittedPlayFixturesByMode().multiClient
    expect(fixtures.length).toBe(5)

    const postJoinOpCounts = new Map<string, number>()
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

      const oracleText = gunzipSync(readFileSync(fx.tracePath)).toString('utf8')
      const lines = oracleText.split('\n')
      const header = JSON.parse(lines[0]!) as { s2cOutOfFrame?: unknown; clients?: unknown }
      expect(header.s2cOutOfFrame, `${fx.name}: s2cOutOfFrame: true`).toBe(true)
      expect(header.clients, `${fx.name}: header.clients`).toBe(clients.length)

      const cmp = compareMultiClientOracleWithRecording(oracleText, bundle, bundle.scenario, {
        expectedQueue0: oracleQueue0InputsForMultiClient(bundle.scenario),
      })
      expect(cmp.s2cOutOfFrame, `${fx.name}: report.s2cOutOfFrame`).toBe(true)
      expect(cmp.droppedInvisibleRecordingPackets, `${fx.name}: zero dropped packets`).toBe(0)
      expect(cmp.firstDivergence, `${fx.name}: zero S2C divergence across all clients`).toBeNull()
      expect(cmp.matchingFrames, `${fx.name}: all frames match`).toBe(cmp.framesCompared)
      expect(strictLockstepViolations(cmp), `${fx.name}: zero strict violations`).toEqual([])
      totalDropped += cmp.droppedInvisibleRecordingPackets

      for (let i = 1; i < lines.length; i++) {
        const ln = lines[i]!.trim()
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
    expect(totalPostJoinPrePackets).toBe(0)
    expect(totalPostJoinOutOfFrame).toBe(592)
    expect(countMapToSortedRecord(postJoinOpCounts)).toEqual({
      '18': 15,
      '19': 2,
      '1a': 56,
      '1d': 1,
      '1e': 1,
      '95': 283,
      '96': 234,
    })
  }, 60_000)

  it('pins the exact census of the 7 OPEN #2097-domain Frame-2 s2cPre divergence classes (Option B) so the gap cannot widen silently', () => {
    // Option-B scope decision: `#2098` closes Item A (`0x6FC6BEF2 -> 0x6FCEC030`, 547
    // packets strictly compared above across 239 committed single-client traces) and leaves the 7 `#2097`-domain
    // Frame-2 `s2cPre` classes (Items B-H in `kb/network/d2game-out-of-frame-s2c-sendupdates-113c.md`
    // §9) documented as OPEN for a dedicated follow-up issue. This census pin guarantees no class
    // can silently grow.
    // Note: `#2101` added `k9-core-stats-walk-shift-misc` (Item A `0x1B`) and
    // `k9-core-merc-a5-and-reload` (the first committed trace with a pre-hired equipped merc in the
    // `.d2s` save: `0x27`/`0x6D`/`0x9E`/`0x9F`/`0xA0`/`0xAC` and merc `0xAA` match 100% between DLL
    // `s2cPre` and TS prefix; TS also emits 1 premature `0x81` under OPEN Item D because TS links
    // `pPlayer` into `pGame + 0x1120` before `0x6FC6B5E4` placement). `#2103` added the 4 `K9-DIFF`
    // traces, `#2104` added the 10 `K9-RULES` Nightmare/Hell ruleset parity traces (`179`),
    // `#2105` added the 37 `K9-A5NMH` Act 5 NM/Hell guest monster sweep traces (`216`),
    // `#2109` added 5 single-client `K9-LONG` traces (`221`), `#2106` added 5 single-client
    // `K9-UBERS` Hell Pandemonium/DClone traces (`226`), `#2123`/`#2125` added 2 single-client
    // `K9-LONG` monster/MonAI traces (`k9-t2-flyingscimitar-l133`, `k9-t2-a4-windows-l106`; `228`),
    // `#2122` added 5 single-client `K9-LONG` dynamic-monster traces (`233`), and M4 added 5
    // single-client `K9-LONG` protocol-opcode traces (`k9-t2-s2c-0x8f-0x91-ping-welcome` [Queue-0
    // `0x6D -> 0x8F` in F12 `s2cPre`], `k9-t2-s2c-0x62-npc-close`, `k9-t2-s2c-0x6a-block-target`,
    // `k9-t2-s2c-0x9a-skill-proc-loc` [pre-hired merc], `k9-t2-s2c-0xa2-merc-expword` [pre-hired
    // merc]; `238` SP), and `#2125`/`#2126` added 1 single-client `K9-LONG` ambient-spawn trace
    // (`k9-t2-rogue2-monai60-l32` [`270:rogue2` / `MonAI 60`]; `239` SP with 0 unclassified
    // opcodes, plus 4 `#2107` `K9-MP` + 1 `#2109` `k9-long-hardcore-party-loot` = 5 multi-client
    // -> 244 total).
    const KNOWN_DLL_PRE_OPCODES = new Set([
      '03', '07', '0b', '15', '19', '1b', '1c', '1d', '1e', '1f', '21', '22', '23', '27', '28',
      '29', '53', '59', '5e', '5f', '6d', '76', '7e', '94', '95', '9c', '9d', '9e', '9f', 'a0',
      'aa', 'ac',
    ])
    const KNOWN_TS_PREFIX_OPCODES = new Set([
      '00', '01', '02', '03', '07', '0b', '15', '19', '1b', '1c', '1e', '1f', '21', '22', '23',
      '27', '28', '29', '53', '59', '5e', '6d', '75', '81', '94', '95', '9c', '9d', '9e', '9f',
      'a0', 'aa', 'ac', 'af',
    ])

    const fixtures = listCommittedPlayFixturesByMode().singleClient
    expect(fixtures.length).toBe(239)

    const dllPreOps = new Map<string, number>()
    const tsPrefixOps = new Map<string, number>()
    let dllPreTotal = 0
    let tsPrefixTotal = 0
    let itemBStat1d = 0
    let itemBStat1e = 0
    let itemBStat1f = 0
    let itemC0bOrder = 0
    let itemC94Order = 0
    let itemCPayloadsEqual = 0
    let itemD59CoordDiff = 0
    let itemFMissingEarly23 = 0
    let itemGMissingSpawn07 = 0
    let itemI22RawDiff = 0
    let itemI22NormalizedEqual = 0

    for (const fx of fixtures) {
      const bundle = parsePlayRecordingBundle113c(JSON.parse(readFileSync(fx.bundlePath, 'utf8')))
      const oracleText = gunzipSync(readFileSync(fx.tracePath)).toString('utf8')
      const f2Line = oracleText.split('\n').find((l) => l.startsWith('{"frame":2,'))
      expect(f2Line, `${fx.name}: Frame-2 oracle row`).toBeDefined()
      const f2Row = JSON.parse(f2Line!) as {
        s2cPre?: string[]
        s2c: string[]
        s2cPost?: string[]
      }
      const dllPre = (f2Row.s2cPre ?? []).map((h) => h.toLowerCase())
      const joinSuffixLen = expandOracle0x3eZeroTailPackets113c(
        [...f2Row.s2c, ...(f2Row.s2cPost ?? [])].map(normalizeS2cPacket113c),
      ).length

      const recF2 = parseD2CapJsonl(bundle.d2cap)
        .records.filter((r) => r.conn === 'game' && r.dir === 's2c' && r.t === 1080)
        .map((r) => r.hex.toLowerCase())
      const recNoPong = recF2.filter((h) => !h.startsWith('8f'))
      const tsPrefix = recNoPong.slice(0, recNoPong.length - joinSuffixLen)

      dllPreTotal += dllPre.length
      tsPrefixTotal += tsPrefix.length
      for (const h of dllPre) {
        const op = h.slice(0, 2)
        expect(KNOWN_DLL_PRE_OPCODES.has(op), `${fx.name}: unexpected DLL F2 s2cPre 0x${op}`).toBe(
          true,
        )
        dllPreOps.set(op, (dllPreOps.get(op) ?? 0) + 1)
      }
      for (const h of tsPrefix) {
        const op = h.slice(0, 2)
        expect(KNOWN_TS_PREFIX_OPCODES.has(op), `${fx.name}: unexpected TS F2 prefix 0x${op}`).toBe(
          true,
        )
        tsPrefixOps.set(op, (tsPrefixOps.get(op) ?? 0) + 1)
      }

      // Item B: `0x1D`/`0x1E`/`0x1F` outside the `0x6FCEC030` sync group (`0x6FC6BE1C` & `0x6FC6BEE7`).
      const syncStart = dllPre.findIndex((h) => h.startsWith('95') || h.startsWith('18') || h.startsWith('96'))
      const syncEnd = dllPre.findIndex((h, idx) => idx > syncStart && h.startsWith('03'))
      for (let i = 0; i < dllPre.length; i++) {
        if (i >= syncStart && i < syncEnd) continue
        const op = dllPre[i]!.slice(0, 2)
        if (op === '1d') itemBStat1d++
        else if (op === '1e') itemBStat1e++
        else if (op === '1f') itemBStat1f++
      }

      // Item C: `0x0B` before `0x29` in TS vs after in DLL; `0x94` after `0x22` in TS vs before in DLL.
      const dll0bIdx = dllPre.findIndex((h) => h.startsWith('0b'))
      const dll29Idx = dllPre.findIndex((h) => h.startsWith('29'))
      const ts0bIdx = tsPrefix.findIndex((h) => h.startsWith('0b'))
      const ts29Idx = tsPrefix.findIndex((h) => h.startsWith('29'))
      if (dll0bIdx > dll29Idx && ts0bIdx < ts29Idx) itemC0bOrder++
      const dll94Idx = dllPre.findIndex((h) => h.startsWith('94'))
      const dll22Idx = dllPre.findIndex((h) => h.startsWith('22'))
      const ts94Idx = tsPrefix.findIndex((h) => h.startsWith('94'))
      const ts22Idx = tsPrefix.findIndex((h) => h.startsWith('22'))
      if (dll94Idx < dll22Idx && ts94Idx > ts22Idx) itemC94Order++
      if (dllPre[dll0bIdx] === tsPrefix[ts0bIdx] && dllPre[dll94Idx] === tsPrefix[ts94Idx]) {
        itemCPayloadsEqual++
      }

      // Item D: `0x59` coords `(0,0)` in DLL vs spawn coords in TS.
      const dll59 = dllPre.filter((h) => h.startsWith('59'))
      const ts59 = tsPrefix.filter((h) => h.startsWith('59'))
      expect(dll59.length).toBe(1)
      expect(ts59.length).toBe(1)
      expect(dll59[0]!.slice(-8)).toBe('00000000')
      if (dll59[0] !== ts59[0]) itemD59CoordDiff++

      // Item F & G: missing early `0x23` and leading spawn-room `0x07`.
      itemFMissingEarly23 +=
        dllPre.filter((h) => h.startsWith('23')).length -
        tsPrefix.filter((h) => h.startsWith('23')).length
      itemGMissingSpawn07 +=
        dllPre.filter((h) => h.startsWith('07')).length -
        tsPrefix.filter((h) => h.startsWith('07')).length

      // Reference Item I: `0x22` byte `+0xA` stack residue (covered by existing `0x22` mask).
      const dll22 = dllPre.filter((h) => h.startsWith('22'))
      const ts22 = tsPrefix.filter((h) => h.startsWith('22'))
      if (dll22.join(',') !== ts22.join(',')) itemI22RawDiff++
      if (
        dll22.map(normalizeS2cPacket113c).join(',') === ts22.map(normalizeS2cPacket113c).join(',')
      ) {
        itemI22NormalizedEqual++
      }
    }

    // Exact totals across all 239 single-client fixtures:
    expect(dllPreTotal).toBe(14_920)
    expect(tsPrefixTotal).toBe(10_465)

    // Item B (OPEN): dual `0x1D`/`0x1E`/`0x1F` stat syncs outside `0x6FCEC030` = 4,298 missing
    expect(itemBStat1d).toBe(2_744)
    expect(itemBStat1e).toBe(566)
    expect(itemBStat1f).toBe(988)
    expect(itemBStat1d + itemBStat1e + itemBStat1f).toBe(4_298)
    expect(tsPrefixOps.get('1d') ?? 0).toBe(0)
    expect(tsPrefixOps.get('1e') ?? 0).toBe(7) // solely the 7 `0x6FCEC030` gold word packets (Item A)
    expect(tsPrefixOps.get('1f') ?? 0).toBe(64) // solely the 64 `0x6FCEC030` gold dword packets (Item A)
    expect(tsPrefixOps.get('1b') ?? 0).toBe(2) // solely the 2 `0x6FCEC030` exp word packets (Item A)

    // Item C (OPEN): `0x0B` and `0x94` ordering (payloads identical 239/239)
    expect(itemC0bOrder).toBe(239)
    expect(itemC94Order).toBe(239)
    expect(itemCPayloadsEqual).toBe(239)

    // Item D (OPEN): pre-placement `0x59` (0,0) + missing player `0xAA` (239; +3 matched merc `0xAA`)
    // & `0x76` + extra TS `0x75` + 3 premature pre-placement merc `0x81` (`k9-core-merc-a5-and-reload`,
    // `k9-t2-s2c-0x9a-skill-proc-loc`, `k9-t2-s2c-0xa2-merc-expword`)
    expect(itemD59CoordDiff).toBe(239)
    expect(dllPreOps.get('aa')).toBe(242)
    expect(tsPrefixOps.get('aa') ?? 0).toBe(3)
    expect(dllPreOps.get('76')).toBe(239)
    expect(tsPrefixOps.get('76') ?? 0).toBe(0)
    expect(dllPreOps.get('75') ?? 0).toBe(0)
    expect(tsPrefixOps.get('75')).toBe(239)
    expect(dllPreOps.get('81') ?? 0).toBe(0)
    expect(tsPrefixOps.get('81') ?? 0).toBe(3)

    // Pre-hired merc reloads (3 traces: `k9-core-merc-a5-and-reload`, `k9-t2-s2c-0x9a-skill-proc-loc`,
    // `k9-t2-s2c-0xa2-merc-expword`): 100% matched counts
    expect(dllPreOps.get('27')).toBe(3)
    expect(tsPrefixOps.get('27')).toBe(3)
    expect(dllPreOps.get('6d')).toBe(3)
    expect(tsPrefixOps.get('6d')).toBe(3)
    expect(dllPreOps.get('9e')).toBe(27)
    expect(tsPrefixOps.get('9e')).toBe(27)
    expect(dllPreOps.get('9f')).toBe(3)
    expect(tsPrefixOps.get('9f')).toBe(3)
    expect(dllPreOps.get('a0')).toBe(15)
    expect(tsPrefixOps.get('a0')).toBe(15)
    expect(dllPreOps.get('ac')).toBe(3)
    expect(tsPrefixOps.get('ac')).toBe(3)

    // Item E (OPEN): missing `0x5F`
    expect(dllPreOps.get('5f')).toBe(239)
    expect(tsPrefixOps.get('5f') ?? 0).toBe(0)

    // Item F (OPEN): missing early `0x23` (`0x6FD0CE7C`)
    expect(itemFMissingEarly23).toBe(160)
    expect(dllPreOps.get('23')).toBe(638)
    expect(tsPrefixOps.get('23')).toBe(478)

    // Item G (OPEN): missing leading spawn-room `0x07` (`0x6FC6B5B6`)
    expect(itemGMissingSpawn07).toBe(239)
    expect(dllPreOps.get('07')).toBe(2_153)
    expect(tsPrefixOps.get('07')).toBe(1_914)

    // Item H (OPEN): missing `0x7E` (`0x6FC6B61F`)
    expect(dllPreOps.get('7e')).toBe(239)
    expect(tsPrefixOps.get('7e') ?? 0).toBe(0)

    // Reference Item I (`0x22` masked residue) & Item J (Step-9 logon packets)
    expect(itemI22RawDiff).toBe(239)
    expect(itemI22NormalizedEqual).toBe(239)
    expect(tsPrefixOps.get('af')).toBe(239)
    expect(tsPrefixOps.get('01')).toBe(239)
    expect(tsPrefixOps.get('00')).toBe(239)
    expect(tsPrefixOps.get('02')).toBe(239)

    // Complete packet-count conservation check: zero unexplained F2 s2cPre packets across all 239 traces
    const accountedDiff =
      itemBStat1d +
      itemBStat1e +
      itemBStat1f +
      ((dllPreOps.get('aa') ?? 0) - (tsPrefixOps.get('aa') ?? 0)) +
      ((dllPreOps.get('76') ?? 0) - (tsPrefixOps.get('76') ?? 0)) -
      (tsPrefixOps.get('75') ?? 0) -
      (tsPrefixOps.get('81') ?? 0) +
      (dllPreOps.get('5f') ?? 0) +
      itemFMissingEarly23 +
      itemGMissingSpawn07 +
      (dllPreOps.get('7e') ?? 0) -
      ((tsPrefixOps.get('af') ?? 0) +
        (tsPrefixOps.get('01') ?? 0) +
        (tsPrefixOps.get('00') ?? 0) +
        (tsPrefixOps.get('02') ?? 0))
    expect(dllPreTotal - tsPrefixTotal).toBe(accountedDiff)
  }, 90_000)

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
