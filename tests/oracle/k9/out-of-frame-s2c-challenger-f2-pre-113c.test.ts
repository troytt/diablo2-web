/**
 * `#2111` Challenger & Acceptance Suite (Step-11 `s2cPre` / `s2cPreByClient` Pre-Frame-2 Join Burst):
 *
 * 1. Single-client (`cid === 1`) tamper-rejection across all 7 former Option-B classes (`Items B..H`)
 *    plus premature `0x75`, premature merc `0x81`, duplicates, reordering, and byte mutations via
 *    `compareOracleWithRecording`, `strictLockstepViolations`, and `importPlayRecording`.
 * 2. Step-9 leading prefix strip boundary (`cid === 1`): strips ONLY an exact matched 4-packet
 *    `[0xAF, 0x01, 0x00, 0x02]` leading prefix (leaving synthetic captures without Step-9 logon
 *    untouched, and rejecting partial, reordered, interleaved, or duplicated Step-9 prefixes).
 * 3. Multi-client (`cid >= 2`) 0-strip exactness & tamper-rejection (`k9-long-hardcore-party-loot`):
 *    enforces byte-0 equality starting from `[0x01, 0x00, 0x02, 0x59, ...]` with ZERO stripping and
 *    wires any `s2cPreByClient[cid]` mismatch into `joinOk === false`, `firstDivergence`,
 *    `firstDivergenceClientId`, `byClient[cid].joinPreMatches === false`, and `strictLockstepViolations`.
 * 4. Anya Act 5 Q3 Scroll of Resistance (`D2Game:0x6FC6BF0D -> 0x6FC7B0B0 -> 0x6FC7A000`):
 *    verifies an Expansion character with quest `0x25` bit `7` emits the exact 4× `0x1D`
 *    (`0x27, 0x29, 0x2B, 0x2D`) resistance updates strictly between `0x6FCEC030` (`0x95/...`) and
 *    `0x03 LoadAct` (for `+10` Normal and `+30` Norm+NM+Hell), skips on Classic (`bExpansion == 0`),
 *    and compares cleanly through `compareOracleWithRecording` while rejecting any tamper of the 4 packets.
 * 5. Immediate right-hand & `item_aura` activation under deferred placement (`0x6FCC19A0 -> 0x6FCBA8D0`):
 *    verifies saved right-hand Paladin auras (`Fanaticism 122`, `Might 98`) and equipped `stat 151`
 *    (`item_aura`, Fanaticism `122` on `'qui'`) activate during Step-11 despite `pRoom === 0`.
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync, gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { writeD2sChecksum } from '../../../src/netproto/d2s/d2s-format.ts'
import {
  getDefault113cItemDataTables,
  parseD2CapJsonl,
  readD2sSave113c,
  writeD2sSave113c,
  type ItemData,
} from '../../../src/netproto/index.ts'
import {
  STATES_CheckState113c,
  STATLIST_GetUnitStat113c,
} from '../../../src/server/common/statlist.ts'
import {
  LocalKernelD2gsAdapter113c,
  PlayRecorder113c,
  exportPlayRecording113c,
  parsePlayRecordingBundle113c,
  playRecordingBase64ToBytes,
} from '../../../src/server-host/index.ts'
import {
  PLAY_RECORDING_JOIN_DLL_FRAME,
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
  oracleQueue0InputsForMultiClient,
} from '../../../tools/oracle/multi-client-replay.ts'
import { getSharedBootstrapResolver } from '../play/play-recording-suite-helper.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const PLAY_ROOT = resolve(REPO_ROOT, 'tests/fixtures/oracle/play')

const PONG_8F = `8f${'00'.repeat(32)}`

function flipByte(hex: string, byteIdx: number): string {
  const pos = byteIdx * 2
  const orig = Number.parseInt(hex.slice(pos, pos + 2), 16)
  const flipped = (orig ^ 0x55).toString(16).padStart(2, '0')
  return `${hex.slice(0, pos)}${flipped}${hex.slice(pos + 2)}`
}

function flipLastByte(hex: string): string {
  return flipByte(hex, hex.length / 2 - 1)
}

function mkOutOfFrameOracle(
  frames: readonly {
    readonly frame: number
    readonly s2cPre?: readonly string[]
    readonly s2c?: readonly string[]
    readonly s2cPost?: readonly string[]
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
      ...(row.s2cPost !== undefined && row.s2cPost.length > 0 ? { s2cPost: row.s2cPost } : {}),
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

/**
 * Rewrite only the S2C packets stamped at `targetFrame` inside a `.d2cap` JSONL stream while
 * leaving all non-S2C records and all other frames verbatim.
 */
function rewriteCapFrameS2c(
  d2capText: string,
  targetFrame: number,
  transform: (frameHexes: readonly string[]) => readonly string[],
): string {
  const targetT = 1000 + targetFrame * 40
  const lines = d2capText.trimEnd().split('\n')
  const origFrameHexes: string[] = []
  let firstIdx = -1
  const kept: string[] = []
  for (const line of lines) {
    if (line.trim().length === 0) continue
    const rec = JSON.parse(line) as { t?: number; conn?: string; dir?: string; hex?: string }
    if (rec.conn === 'game' && rec.dir === 's2c' && rec.t === targetT && typeof rec.hex === 'string') {
      if (firstIdx < 0) firstIdx = kept.length
      origFrameHexes.push(rec.hex)
    } else {
      kept.push(line)
    }
  }
  const mutated = transform(origFrameHexes).map((hex) =>
    JSON.stringify({ t: targetT, conn: 'game', dir: 's2c', hex }),
  )
  const insertAt = firstIdx >= 0 ? firstIdx : kept.length
  kept.splice(insertAt, 0, ...mutated)
  return `${kept.join('\n')}\n`
}

function loadPlayPair(relBase: string) {
  const bundlePath = resolve(PLAY_ROOT, `${relBase}.d2play.json`)
  const tracePath = resolve(PLAY_ROOT, `${relBase}.dll-trace.ndjson.gz`)
  const bundle = parsePlayRecordingBundle113c(JSON.parse(readFileSync(bundlePath, 'utf8')))
  const oracleText = gunzipSync(readFileSync(tracePath)).toString('utf8')
  return { bundlePath, tracePath, bundle, oracleText }
}

function getFrame2SuffixLen(oracleText: string): number {
  const f2Line = oracleText.split('\n').find((l) => l.startsWith('{"frame":2,'))
  if (f2Line === undefined) throw new Error('Missing Frame-2 row in oracle trace')
  const f2Row = JSON.parse(f2Line) as { s2c: string[]; s2cPost?: string[] }
  return expandOracle0x3eZeroTailPackets113c(
    [...f2Row.s2c, ...(f2Row.s2cPost ?? [])].map(normalizeS2cPacket113c),
  ).length
}

function withAnyaResistanceScrollBits(
  d2s: Uint8Array,
  opts: {
    readonly expansion: boolean
    readonly normal?: boolean
    readonly nightmare?: boolean
    readonly hell?: boolean
  },
): Uint8Array {
  const copy = new Uint8Array(d2s)
  // `.d2s` header `+0x24` `statusFlags`: bit `0x20` marks Expansion (LoD).
  copy[0x24] = opts.expansion ? (copy[0x24]! | 0x20) : (copy[0x24]! & ~0x20)
  // `Woo!` quest section starts at `+0x14F`, 10-byte header, then 3 × 96-byte difficulty blocks
  // (`48` uint16 LE quest slots each). Quest `0x25` (Act 5 Q3 Prison of Ice) bit `7` (`0x0080`)
  // marks Scroll of Resistance consumed (`D2Game:0x6FC7B0B0`).
  const flags = [opts.normal === true, opts.nightmare === true, opts.hell === true] as const
  const view = new DataView(copy.buffer, copy.byteOffset, copy.byteLength)
  for (let d = 0; d < 3; d++) {
    const off = 0x14f + 10 + d * 96 + 0x25 * 2
    const prev = view.getUint16(off, true)
    const next = flags[d] ? (prev | 0x0080) : (prev & ~0x0080)
    view.setUint16(off, next, true)
  }
  writeD2sChecksum(copy)
  return copy
}

describe('[#2111] Single-client (cid=1) s2cPre tamper-rejection across all 7 former Option-B classes', () => {
  it('rejects dropping, duplicating, reordering, or mutating any Step-11 s2cPre packet (Items B..H + premature 0x75/0x81)', () => {
    const ama = loadPlayPair('recordings/ama-jav')
    const amaSuffixLen = getFrame2SuffixLen(ama.oracleText)
    const amaExpectedQ0 = oracleQueue0InputsFromScenario(ama.bundle.scenario)

    // Baseline passes cleanly.
    const amaClean = compareOracleWithRecording(
      ama.oracleText,
      ama.bundle.d2cap,
      ama.bundle.scenario.frames,
      { expectedQueue0: amaExpectedQ0 },
    )
    expect(amaClean.joinPreMatches).toBe(true)
    expect(amaClean.joinPreMismatch).toBeNull()
    expect(amaClean.joinPreRecordingPackets).toBe(amaClean.joinPreOraclePackets)
    expect(strictLockstepViolations(amaClean)).toEqual([])

    const mutateAmaPre = (
      fn: (pre: string[]) => string[],
    ): string =>
      rewriteCapFrameS2c(ama.bundle.d2cap, PLAY_RECORDING_JOIN_DLL_FRAME, (framePkts) => {
        const pong = framePkts[framePkts.length - 1]!
        const noPong = framePkts.slice(0, -1)
        const suffix = noPong.slice(noPong.length - amaSuffixLen)
        const step9 = noPong.slice(0, 4)
        const pre = noPong.slice(4, noPong.length - amaSuffixLen)
        return [...step9, ...fn(pre), ...suffix, pong]
      })

    const amaTamperCases: ReadonlyArray<{
      readonly name: string
      readonly mutate: (pre: string[]) => string[]
    }> = [
      {
        name: 'Item D: mutate 0x59 coords from (0,0) to non-zero spawn coords',
        mutate: (pre) => {
          const i = pre.findIndex((h) => h.toLowerCase().startsWith('59'))
          expect(i).toBeGreaterThanOrEqual(0)
          const out = [...pre]
          out[i] = `${out[i]!.slice(0, -8)}87174513`
          return out
        },
      },
      {
        name: 'Item D: drop player 0xAA state sync',
        mutate: (pre) => {
          const i = pre.findIndex((h) => h.toLowerCase().startsWith('aa'))
          expect(i).toBeGreaterThanOrEqual(0)
          return [...pre.slice(0, i), ...pre.slice(i + 1)]
        },
      },
      {
        name: 'Item D: drop player 0x76 hover clear',
        mutate: (pre) => {
          const i = pre.findIndex((h) => h.toLowerCase().startsWith('76'))
          expect(i).toBeGreaterThanOrEqual(0)
          return [...pre.slice(0, i), ...pre.slice(i + 1)]
        },
      },
      {
        name: 'Item D: inject premature 0x75 unit roster packet before placement',
        mutate: (pre) => {
          const i = pre.findIndex((h) => h.toLowerCase().startsWith('59'))
          expect(i).toBeGreaterThanOrEqual(0)
          return [...pre.slice(0, i + 1), `75${'00'.repeat(12)}`, ...pre.slice(i + 1)]
        },
      },
      {
        name: 'Item C: reorder 0x94 after 0x22 (legacy pre-#2111 order)',
        mutate: (pre) => {
          const i94 = pre.findIndex((h) => h.toLowerCase().startsWith('94'))
          const i22 = pre.findIndex((h) => h.toLowerCase().startsWith('22'))
          expect(i94).toBeGreaterThanOrEqual(0)
          expect(i22).toBeGreaterThan(i94)
          const out = [...pre]
          const [pkt94] = out.splice(i94, 1)
          const newI22 = out.findIndex((h) => h.toLowerCase().startsWith('22'))
          out.splice(newI22 + 1, 0, pkt94!)
          return out
        },
      },
      {
        name: 'Item C: reorder 0x0B before 0x29 (legacy pre-#2111 order)',
        mutate: (pre) => {
          const i29 = pre.findIndex((h) => h.toLowerCase().startsWith('29'))
          const i0b = pre.findIndex((h) => h.toLowerCase().startsWith('0b'))
          expect(i29).toBeGreaterThanOrEqual(0)
          expect(i0b).toBeGreaterThan(i29)
          const out = [...pre]
          const [pkt0b] = out.splice(i0b, 1)
          out.splice(i29, 0, pkt0b!)
          return out
        },
      },
      {
        name: 'Item E: drop 0x5F PortalFlags',
        mutate: (pre) => {
          const i = pre.findIndex((h) => h.toLowerCase().startsWith('5f'))
          expect(i).toBeGreaterThanOrEqual(0)
          return [...pre.slice(0, i), ...pre.slice(i + 1)]
        },
      },
      {
        name: 'Item E: mutate 0x5F PortalFlags payload',
        mutate: (pre) => {
          const i = pre.findIndex((h) => h.toLowerCase().startsWith('5f'))
          expect(i).toBeGreaterThanOrEqual(0)
          const out = [...pre]
          out[i] = flipLastByte(out[i]!)
          return out
        },
      },
      {
        name: 'Item E: duplicate 0x5F PortalFlags',
        mutate: (pre) => {
          const i = pre.findIndex((h) => h.toLowerCase().startsWith('5f'))
          expect(i).toBeGreaterThanOrEqual(0)
          return [...pre.slice(0, i), pre[i]!, ...pre.slice(i)]
        },
      },
      {
        name: 'Item B: drop 0x1D base stat from Pass 1 (0x6FC6BE1C)',
        mutate: (pre) => {
          const i = pre.findIndex((h) => h.toLowerCase().startsWith('1d'))
          expect(i).toBeGreaterThanOrEqual(0)
          return [...pre.slice(0, i), ...pre.slice(i + 1)]
        },
      },
      {
        name: 'Item B: drop 0x1D/0x1E/0x1F base stat from Pass 2 (0x6FC6BEE7)',
        mutate: (pre) => {
          const syncIdx = pre.findIndex((h) => h.toLowerCase().startsWith('95'))
          expect(syncIdx).toBeGreaterThan(0)
          let lastPass2 = -1
          for (let i = syncIdx - 1; i >= 0; i--) {
            const op = pre[i]!.slice(0, 2).toLowerCase()
            if (op === '1d' || op === '1e' || op === '1f') {
              lastPass2 = i
              break
            }
          }
          expect(lastPass2).toBeGreaterThanOrEqual(0)
          return [...pre.slice(0, lastPass2), ...pre.slice(lastPass2 + 1)]
        },
      },
      {
        name: 'Item B: mutate 1 byte of 0x1D base-stat value',
        mutate: (pre) => {
          const i = pre.findIndex((h) => h.toLowerCase().startsWith('1d'))
          expect(i).toBeGreaterThanOrEqual(0)
          const out = [...pre]
          out[i] = flipLastByte(out[i]!)
          return out
        },
      },
      {
        name: 'Item F: drop early 0x23 hand-skill restore (0x6FD0CE7C before 0x29)',
        mutate: (pre) => {
          const i29 = pre.findIndex((h) => h.toLowerCase().startsWith('29'))
          const early23 = pre.findIndex((h, idx) => idx < i29 && h.toLowerCase().startsWith('23'))
          expect(early23).toBeGreaterThanOrEqual(0)
          return [...pre.slice(0, early23), ...pre.slice(early23 + 1)]
        },
      },
      {
        name: 'Item G: drop leading spawn-room 0x07 (0x6FC6B5B6)',
        mutate: (pre) => {
          const i = pre.findIndex((h) => h.toLowerCase().startsWith('07'))
          expect(i).toBeGreaterThanOrEqual(0)
          return [...pre.slice(0, i), ...pre.slice(i + 1)]
        },
      },
      {
        name: 'Item H: drop trailing 0x7E (0x6FC6B61F)',
        mutate: (pre) => {
          const i = pre.findIndex((h) => h.toLowerCase().startsWith('7e'))
          expect(i).toBeGreaterThanOrEqual(0)
          return [...pre.slice(0, i), ...pre.slice(i + 1)]
        },
      },
      {
        name: 'Item H: mutate trailing 0x7E payload byte',
        mutate: (pre) => {
          const i = pre.findIndex((h) => h.toLowerCase().startsWith('7e'))
          expect(i).toBeGreaterThanOrEqual(0)
          const out = [...pre]
          out[i] = '7e01000000'
          return out
        },
      },
      {
        name: 'Non-masked byte mutation inside 0x22 (only byte +0xA is masked)',
        mutate: (pre) => {
          const i = pre.findIndex((h) => h.toLowerCase().startsWith('22'))
          expect(i).toBeGreaterThanOrEqual(0)
          const out = [...pre]
          out[i] = flipByte(out[i]!, 8)
          return out
        },
      },
    ]

    for (const tc of amaTamperCases) {
      const tamperedCap = mutateAmaPre(tc.mutate)
      const cmp = compareOracleWithRecording(ama.oracleText, tamperedCap, ama.bundle.scenario.frames, {
        expectedQueue0: amaExpectedQ0,
      })
      expect(cmp.joinPreMatches, `${tc.name}: joinPreMatches must be false`).toBe(false)
      expect(cmp.joinPreMismatch, `${tc.name}: joinPreMismatch must be populated`).not.toBeNull()
      expect(strictLockstepViolations(cmp), `${tc.name}: strictLockstepViolations`).toEqual(
        expect.arrayContaining([expect.stringMatching(/F2 join s2cPre burst \(Step 11\)/)]),
      )
    }

    // Item D (merc): injecting a premature merc `0x81` before `0x03`/`0x15` in a pre-hired merc
    // recording (`k9-core-merc-a5-and-reload`) MUST fail `joinPreMatches` and `strictLockstepViolations`.
    const merc = loadPlayPair('bot-recordings/k9-core-merc-a5-and-reload')
    const mercSuffixLen = getFrame2SuffixLen(merc.oracleText)
    const mercExpectedQ0 = oracleQueue0InputsFromScenario(merc.bundle.scenario)
    const mercClean = compareOracleWithRecording(
      merc.oracleText,
      merc.bundle.d2cap,
      merc.bundle.scenario.frames,
      { expectedQueue0: mercExpectedQ0 },
    )
    expect(mercClean.joinPreMatches).toBe(true)
    expect(strictLockstepViolations(mercClean)).toEqual([])

    const mercPremature81Cap = rewriteCapFrameS2c(
      merc.bundle.d2cap,
      PLAY_RECORDING_JOIN_DLL_FRAME,
      (framePkts) => {
        const pong = framePkts[framePkts.length - 1]!
        const noPong = framePkts.slice(0, -1)
        const suffix = noPong.slice(noPong.length - mercSuffixLen)
        const step9 = noPong.slice(0, 4)
        const pre = noPong.slice(4, noPong.length - mercSuffixLen)
        const idx03 = pre.findIndex((h) => h.toLowerCase().startsWith('03'))
        expect(idx03).toBeGreaterThan(0)
        const fake81 = `810107000f0100000001000000${'00'.repeat(7)}`
        return [...step9, ...pre.slice(0, idx03), fake81, ...pre.slice(idx03), ...suffix, pong]
      },
    )
    const mercBad = compareOracleWithRecording(
      merc.oracleText,
      mercPremature81Cap,
      merc.bundle.scenario.frames,
      { expectedQueue0: mercExpectedQ0 },
    )
    expect(mercBad.joinPreMatches).toBe(false)
    expect(mercBad.joinPreMismatch).not.toBeNull()
    expect(strictLockstepViolations(mercBad)).toEqual(
      expect.arrayContaining([expect.stringMatching(/F2 join s2cPre burst \(Step 11\)/)]),
    )
  })

  it('importPlayRecording rejects tampered Frame-2 s2cPre in real-DLL trace end-to-end', async () => {
    const pair = loadPlayPair('play-town-walk')
    const lines = pair.oracleText.split('\n')
    const f2Idx = lines.findIndex((l) => l.startsWith('{"frame":2,'))
    expect(f2Idx).toBeGreaterThan(0)
    const f2Row = JSON.parse(lines[f2Idx]!) as { s2cPre: string[]; [k: string]: unknown }
    expect(f2Row.s2cPre[f2Row.s2cPre.length - 1]!.toLowerCase()).toBe('7e00000000')

    const tmpDir = mkdtempSync(join(tmpdir(), 'k9-f2-pre-gate-'))
    try {
      const bundlePath = join(tmpDir, 'play-town-walk.d2play.json')
      writeFileSync(bundlePath, JSON.stringify(pair.bundle))

      // Drop trailing `0x7E` from oracle Frame-2 `s2cPre` -> `importPlayRecording` MUST reject!
      const mutatedLines = [...lines]
      mutatedLines[f2Idx] = JSON.stringify({
        ...f2Row,
        s2cPre: f2Row.s2cPre.slice(0, -1),
      })
      writeFileSync(
        join(tmpDir, 'play-town-walk.dll-trace.ndjson.gz'),
        gzipSync(Buffer.from(mutatedLines.join('\n'), 'utf8')),
      )
      await expect(
        importPlayRecording({
          bundlePath,
          name: 'play-town-walk',
          outDir: join(tmpDir, 'out-drop-7e'),
          manifestDir: tmpDir,
          verifyTs: false,
        }),
      ).rejects.toThrow(/F2 join s2cPre burst \(Step 11\)/)
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  }, 60_000)
})

describe('[#2111] Step-9 leading prefix strip boundary (cid=1)', () => {
  const step9Af = 'af01'
  const step901 = '0100040000000000'
  const step900 = '00'
  const step902 = '02'
  const basePre = ['5901000000034865726f00000000000000000000000000000000', '95378007401600000000000000', '0300', '7e00000000']
  const baseSuffix = ['04', '5a0204']
  const oracle = mkOutOfFrameOracle([
    { frame: 2, s2cPre: basePre, s2c: baseSuffix },
    { frame: 3, s2c: [] },
  ])

  const runCapWithLeading = (leading: readonly string[]) => {
    const cap = mkCapFrames([
      ...leading.map((hex) => ({ frame: 2, hex })),
      ...basePre.map((hex) => ({ frame: 2, hex })),
      ...baseSuffix.map((hex) => ({ frame: 2, hex })),
      { frame: 2, hex: PONG_8F },
    ])
    return compareOracleWithRecording(oracle, cap, 3, { expectedQueue0: [] })
  }

  it('strips ONLY an exact matched 4-packet [0xAF, 0x01, 0x00, 0x02] prefix and leaves synthetic no-Step-9 captures strictly compared', () => {
    // Exact matched 4-packet Step-9 prefix passes.
    const withStep9 = runCapWithLeading([step9Af, step901, step900, step902])
    expect(withStep9.joinPreMatches).toBe(true)
    expect(withStep9.joinPreMismatch).toBeNull()
    expect(withStep9.joinPreRecordingPackets).toBe(basePre.length)
    expect(strictLockstepViolations(withStep9)).toEqual([])

    // Synthetic capture without Step-9 logon passes with 0 stripping.
    const syntheticNoStep9 = runCapWithLeading([])
    expect(syntheticNoStep9.joinPreMatches).toBe(true)
    expect(syntheticNoStep9.joinPreMismatch).toBeNull()
    expect(syntheticNoStep9.joinPreRecordingPackets).toBe(basePre.length)
    expect(strictLockstepViolations(syntheticNoStep9)).toEqual([])

    // Boundary rejections: partial, reordered, interleaved, extra, or duplicated Step-9 prefixes.
    const badPrefixes: ReadonlyArray<{ readonly label: string; readonly leading: readonly string[] }> = [
      { label: 'missing 0x02 (3 packets)', leading: [step9Af, step901, step900] },
      { label: 'missing 0xAF (3 packets)', leading: [step901, step900, step902] },
      { label: 'reordered [0xAF, 0x00, 0x01, 0x02]', leading: [step9Af, step900, step901, step902] },
      { label: 'reordered [0xAF, 0x01, 0x02, 0x00]', leading: [step9Af, step901, step902, step900] },
      { label: 'extra packet inside Step-9 prefix', leading: [step9Af, step901, step900, '75000000', step902] },
      { label: 'extra packet right after Step-9 prefix', leading: [step9Af, step901, step900, step902, '02'] },
      { label: 'duplicated 4-packet Step-9 prefix', leading: [step9Af, step901, step900, step902, step9Af, step901, step900, step902] },
    ]
    for (const tc of badPrefixes) {
      const cmp = runCapWithLeading(tc.leading)
      expect(cmp.joinPreMatches, `${tc.label}: joinPreMatches must be false`).toBe(false)
      expect(cmp.joinPreMismatch, `${tc.label}: joinPreMismatch must be non-null`).not.toBeNull()
      expect(strictLockstepViolations(cmp), `${tc.label}: strictLockstepViolations`).toEqual(
        expect.arrayContaining([expect.stringMatching(/F2 join s2cPre burst \(Step 11\)/)]),
      )
    }
  })
})

describe('[#2111] Multi-client (cid >= 2) 0-strip exactness & tamper-rejection', () => {
  it('enforces 0-strip byte-0 s2cPreByClient equality for cid >= 2 and fails joinOk/firstDivergence on any tamper', () => {
    const mp = loadPlayPair('bot-recordings/k9-long-hardcore-party-loot')
    const expectedQ0 = oracleQueue0InputsForMultiClient(mp.bundle.scenario)
    const c2JoinFrame = mp.bundle.scenario.clients!.find((c) => c.clientId === 2)!.joinFrame
    expect(c2JoinFrame).toBeGreaterThanOrEqual(3)

    // Baseline passes cleanly for all clients.
    const clean = compareMultiClientOracleWithRecording(
      mp.oracleText,
      mp.bundle,
      mp.bundle.scenario,
      { expectedQueue0: expectedQ0 },
    )
    expect(clean.joinPreMatches).toBe(true)
    expect(clean.joinPreMismatch).toBeNull()
    expect(clean.firstDivergence).toBeNull()
    expect(clean.matchingFrames).toBe(clean.framesCompared)
    expect(clean.byClient['1']!.joinPreMatches).toBe(true)
    expect(clean.byClient['2']!.joinPreMatches).toBe(true)
    expect(strictLockstepViolations(clean)).toEqual([])

    const c2RowLine = mp.oracleText.split('\n').find((l) => l.startsWith(`{"frame":${c2JoinFrame},`))
    expect(c2RowLine).toBeDefined()
    const c2Row = JSON.parse(c2RowLine!) as {
      s2cPreByClient?: Record<string, string[]>
      s2cByClient?: Record<string, string[]>
      s2cPostByClient?: Record<string, string[]>
    }
    const c2DllPre = c2Row.s2cPreByClient?.['2'] ?? []
    expect(c2DllPre.slice(0, 4).map((h) => h.slice(0, 2).toLowerCase())).toEqual([
      '01',
      '00',
      '02',
      '59',
    ])
    const c2SuffixLen = expandOracle0x3eZeroTailPackets113c(
      [...(c2Row.s2cByClient?.['2'] ?? []), ...(c2Row.s2cPostByClient?.['2'] ?? [])].map(
        normalizeS2cPacket113c,
      ),
    ).length

    const mutateCid2Pre = (fn: (pre: string[]) => string[]) => {
      const mutatedC2Cap = rewriteCapFrameS2c(
        mp.bundle.d2capByClient!['2']!,
        c2JoinFrame,
        (framePkts) => {
          const suffix = framePkts.slice(framePkts.length - c2SuffixLen)
          const pre = framePkts.slice(0, framePkts.length - c2SuffixLen)
          return [...fn(pre), ...suffix]
        },
      )
      return {
        ...mp.bundle,
        d2capByClient: {
          ...mp.bundle.d2capByClient,
          '2': mutatedC2Cap,
        },
      }
    }

    const mpCid2TamperCases: ReadonlyArray<{
      readonly name: string
      readonly mutate: (pre: string[]) => string[]
    }> = [
      {
        name: 'cid=2 0-strip guard: prepending 0xAF before [0x01, 0x00, 0x02] must NOT be stripped',
        mutate: (pre) => ['af01', ...pre],
      },
      {
        name: 'cid=2 0-strip guard: dropping leading 0x01 GameFlags',
        mutate: (pre) => pre.slice(1),
      },
      {
        name: 'cid=2 Item D: mutate 0x59 coords from (0,0) to non-zero',
        mutate: (pre) => {
          const i = pre.findIndex((h) => h.toLowerCase().startsWith('59'))
          expect(i).toBeGreaterThanOrEqual(0)
          const out = [...pre]
          out[i] = `${out[i]!.slice(0, -8)}87174513`
          return out
        },
      },
      {
        name: 'cid=2 Item D: drop 0xAA or 0x76',
        mutate: (pre) => {
          const i = pre.findIndex((h) => h.toLowerCase().startsWith('76'))
          expect(i).toBeGreaterThanOrEqual(0)
          return [...pre.slice(0, i), ...pre.slice(i + 1)]
        },
      },
      {
        name: 'cid=2 Item C: reorder 0x0B before 0x29',
        mutate: (pre) => {
          const i29 = pre.findIndex((h) => h.toLowerCase().startsWith('29'))
          const i0b = pre.findIndex((h) => h.toLowerCase().startsWith('0b'))
          expect(i0b).toBeGreaterThan(i29)
          const out = [...pre]
          const [pkt0b] = out.splice(i0b, 1)
          out.splice(i29, 0, pkt0b!)
          return out
        },
      },
      {
        name: 'cid=2 Item E: drop 0x5F PortalFlags',
        mutate: (pre) => {
          const i = pre.findIndex((h) => h.toLowerCase().startsWith('5f'))
          expect(i).toBeGreaterThanOrEqual(0)
          return [...pre.slice(0, i), ...pre.slice(i + 1)]
        },
      },
      {
        name: 'cid=2 Item B: drop 0x1D base stat',
        mutate: (pre) => {
          const i = pre.findIndex((h) => h.toLowerCase().startsWith('1d'))
          expect(i).toBeGreaterThanOrEqual(0)
          return [...pre.slice(0, i), ...pre.slice(i + 1)]
        },
      },
      {
        name: 'cid=2 Item F: drop early 0x23 hand-skill restore',
        mutate: (pre) => {
          const i29 = pre.findIndex((h) => h.toLowerCase().startsWith('29'))
          const early23 = pre.findIndex((h, idx) => idx < i29 && h.toLowerCase().startsWith('23'))
          expect(early23).toBeGreaterThanOrEqual(0)
          return [...pre.slice(0, early23), ...pre.slice(early23 + 1)]
        },
      },
      {
        name: 'cid=2 Item G: drop leading spawn-room 0x07',
        mutate: (pre) => {
          const i = pre.findIndex((h) => h.toLowerCase().startsWith('07'))
          expect(i).toBeGreaterThanOrEqual(0)
          return [...pre.slice(0, i), ...pre.slice(i + 1)]
        },
      },
      {
        name: 'cid=2 Item H: mutate trailing 0x7E',
        mutate: (pre) => {
          const i = pre.findIndex((h) => h.toLowerCase().startsWith('7e'))
          expect(i).toBeGreaterThanOrEqual(0)
          const out = [...pre]
          out[i] = '7e01000000'
          return out
        },
      },
    ]

    for (const tc of mpCid2TamperCases) {
      const tamperedBundle = mutateCid2Pre(tc.mutate)
      const cmp = compareMultiClientOracleWithRecording(
        mp.oracleText,
        tamperedBundle,
        mp.bundle.scenario,
        { expectedQueue0: expectedQ0 },
      )
      expect(cmp.joinPreMatches, `${tc.name}: top-level joinPreMatches`).toBe(false)
      expect(cmp.joinPreMismatch, `${tc.name}: top-level joinPreMismatch`).not.toBeNull()
      expect(cmp.byClient['2']!.joinPreMatches, `${tc.name}: cid=2 joinPreMatches`).toBe(false)
      expect(cmp.byClient['2']!.joinPreMismatch, `${tc.name}: cid=2 joinPreMismatch`).not.toBeNull()
      expect(cmp.byClient['2']!.firstDivergence?.frame, `${tc.name}: cid=2 firstDivOnJoin`).toBe(
        c2JoinFrame,
      )
      expect(cmp.firstDivergence?.frame, `${tc.name}: top-level firstDivergence`).toBe(c2JoinFrame)
      expect(cmp.firstDivergenceClientId, `${tc.name}: firstDivergenceClientId`).toBe(2)
      expect(cmp.matchingFrames, `${tc.name}: joinOk === false lowers matchingFrames`).toBeLessThan(
        cmp.framesCompared,
      )
      expect(strictLockstepViolations(cmp), `${tc.name}: strictLockstepViolations`).toEqual(
        expect.arrayContaining([expect.stringMatching(/F2 join s2cPre burst \(Step 11\)/)]),
      )
    }

    // Tampering cid=1 Frame-2 `s2cPre` in a multi-client bundle must ALSO fail!
    const c1RowLine = mp.oracleText.split('\n').find((l) => l.startsWith('{"frame":2,'))
    expect(c1RowLine).toBeDefined()
    const c1Row = JSON.parse(c1RowLine!) as {
      s2cByClient?: Record<string, string[]>
      s2cPostByClient?: Record<string, string[]>
    }
    const c1SuffixLen = expandOracle0x3eZeroTailPackets113c(
      [...(c1Row.s2cByClient?.['1'] ?? []), ...(c1Row.s2cPostByClient?.['1'] ?? [])].map(
        normalizeS2cPacket113c,
      ),
    ).length
    const tamperedC1Cap = rewriteCapFrameS2c(
      mp.bundle.d2cap,
      PLAY_RECORDING_JOIN_DLL_FRAME,
      (framePkts) => {
        const pong = framePkts[framePkts.length - 1]!
        const noPong = framePkts.slice(0, -1)
        const suffix = noPong.slice(noPong.length - c1SuffixLen)
        const step9 = noPong.slice(0, 4)
        const pre = noPong.slice(4, noPong.length - c1SuffixLen)
        const idx7e = pre.findIndex((h) => h.toLowerCase().startsWith('7e'))
        expect(idx7e).toBeGreaterThanOrEqual(0)
        return [...step9, ...pre.slice(0, idx7e), ...pre.slice(idx7e + 1), ...suffix, pong]
      },
    )
    // Fail-closed mirror check: mismatched `d2cap` vs `d2capByClient['1']` must throw.
    expect(() =>
      compareMultiClientOracleWithRecording(
        mp.oracleText,
        { ...mp.bundle, d2cap: tamperedC1Cap },
        mp.bundle.scenario,
        { expectedQueue0: expectedQ0 },
      ),
    ).toThrow(/d2capByClient\['1'\] does not match bundle\.d2cap/)

    const tamperedC1Bundle = {
      ...mp.bundle,
      d2cap: tamperedC1Cap,
      d2capByClient: {
        ...mp.bundle.d2capByClient,
        '1': tamperedC1Cap,
      },
    }
    const c1Cmp = compareMultiClientOracleWithRecording(
      mp.oracleText,
      tamperedC1Bundle,
      mp.bundle.scenario,
      { expectedQueue0: expectedQ0 },
    )
    expect(c1Cmp.joinPreMatches).toBe(false)
    expect(c1Cmp.byClient['1']!.joinPreMatches).toBe(false)
    expect(strictLockstepViolations(c1Cmp)).toEqual(
      expect.arrayContaining([expect.stringMatching(/F2 join s2cPre burst \(Step 11\)/)]),
    )
  })
})

describe('[#2111] Anya Act 5 Q3 Scroll of Resistance (0x6FC6BF0D -> 0x6FC7B0B0 -> 0x6FC7A000)', () => {
  it('emits 4× 0x1D (0x27, 0x29, 0x2B, 0x2D) between 0x6FCEC030 and 0x03 LoadAct for Expansion characters, skips on Classic, and compares strictly', async () => {
    const resolveAreaBootstrap = await getSharedBootstrapResolver()
    const townBundle = parsePlayRecordingBundle113c(
      JSON.parse(readFileSync(resolve(PLAY_ROOT, 'play-town-walk.d2play.json'), 'utf8')),
    )
    const baseD2s = playRecordingBase64ToBytes(townBundle.d2sBase64)

    const bootAndExtractF2SyncWindow = (
      d2s: Uint8Array,
    ): {
      readonly betweenVitalsAnd03: readonly string[]
      readonly resists: readonly [number, number, number, number]
    } => {
      const adapter = new LocalKernelD2gsAdapter113c({
        d2s,
        difficulty: 0,
        mapSeed: townBundle.scenario.seed,
        resolveAreaBootstrap,
        playRecorder: new PlayRecorder113c(),
      })
      try {
        const pPlayer = adapter.handle.getPlayerPtr()
        expect(pPlayer).not.toBe(0)
        const resists: [number, number, number, number] = [
          STATLIST_GetUnitStat113c(adapter.bridge.m, pPlayer, 0x27, 0) | 0,
          STATLIST_GetUnitStat113c(adapter.bridge.m, pPlayer, 0x29, 0) | 0,
          STATLIST_GetUnitStat113c(adapter.bridge.m, pPlayer, 0x2b, 0) | 0,
          STATLIST_GetUnitStat113c(adapter.bridge.m, pPlayer, 0x2d, 0) | 0,
        ]
        const exported = exportPlayRecording113c(adapter, { name: 'anya-check' })
        const f2Hexes = parseD2CapJsonl(exported.d2cap)
          .records.filter(
            (r) =>
              r.conn === 'game' &&
              r.dir === 's2c' &&
              r.t === 1000 + 40 * PLAY_RECORDING_JOIN_DLL_FRAME,
          )
          .map((r) => r.hex.toLowerCase())
        const vitalsIdx = f2Hexes.findIndex(
          (h) => h.startsWith('95') || h.startsWith('18') || h.startsWith('96'),
        )
        const loadActIdx = f2Hexes.findIndex((h, idx) => idx > vitalsIdx && h.startsWith('03'))
        expect(vitalsIdx).toBeGreaterThan(0)
        expect(loadActIdx).toBeGreaterThan(vitalsIdx)
        return {
          betweenVitalsAnd03: f2Hexes.slice(vitalsIdx + 1, loadActIdx),
          resists,
        }
      } finally {
        adapter.leave()
      }
    }

    // 1. Control: Expansion with 0 Anya scrolls -> zero resistance 0x1D packets between 0x95 and 0x03.
    const ctrl = bootAndExtractF2SyncWindow(
      withAnyaResistanceScrollBits(baseD2s, { expansion: true }),
    )
    expect(
      ctrl.betweenVitalsAnd03.filter((h) => /^1d(27|29|2b|2d)/.test(h)),
      'control: 0 Anya 0x1D packets',
    ).toEqual([])

    // 2. Expansion with Normal Anya scroll (quest 0x25 bit 7 -> +10 = 0x0A).
    const norm = bootAndExtractF2SyncWindow(
      withAnyaResistanceScrollBits(baseD2s, { expansion: true, normal: true }),
    )
    expect(norm.betweenVitalsAnd03.slice(-4)).toEqual(['1d270a', '1d290a', '1d2b0a', '1d2d0a'])
    expect(norm.resists).toEqual(ctrl.resists.map((r) => r + 10))

    // 3. Expansion with Normal + Nightmare + Hell Anya scrolls (+30 = 0x1E).
    const all3 = bootAndExtractF2SyncWindow(
      withAnyaResistanceScrollBits(baseD2s, {
        expansion: true,
        normal: true,
        nightmare: true,
        hell: true,
      }),
    )
    expect(all3.betweenVitalsAnd03.slice(-4)).toEqual(['1d271e', '1d291e', '1d2b1e', '1d2d1e'])
    expect(all3.resists).toEqual(ctrl.resists.map((r) => r + 30))

    // 4. Classic (`bExpansion === 0`) skips `0x6FC6BF0D -> 0x6FC7B0B0` even if quest bits are set.
    const classic = bootAndExtractF2SyncWindow(
      withAnyaResistanceScrollBits(baseD2s, {
        expansion: false,
        normal: true,
        nightmare: true,
        hell: true,
      }),
    )
    expect(
      classic.betweenVitalsAnd03.filter((h) => /^1d(27|29|2b|2d)/.test(h)),
      'classic skips Anya 0x6FC7B0B0',
    ).toEqual([])

    // 5. Comparator compatibility: Anya 4× 0x1D tail between `0x95` and `0x03` passes both
    //    `joinSyncMatches` and `joinPreMatches`, while tampering any Anya byte fails `joinPreMatches`.
    const anyaPre = [
      '95378007401600000000000000',
      '1d271e',
      '1d291e',
      '1d2b1e',
      '1d2d1e',
      '0300',
    ]
    const anyaOracle = mkOutOfFrameOracle([
      { frame: 2, s2cPre: anyaPre, s2c: ['04', '5a0204'] },
      { frame: 3, s2c: [] },
    ])
    const anyaCap = mkCapFrames([
      ...anyaPre.map((hex) => ({ frame: 2, hex })),
      { frame: 2, hex: '04' },
      { frame: 2, hex: '5a0204' },
      { frame: 2, hex: PONG_8F },
    ])
    const anyaOk = compareOracleWithRecording(anyaOracle, anyaCap, 3, { expectedQueue0: [] })
    expect(anyaOk.joinSyncMatches).toBe(true)
    expect(anyaOk.joinPreMatches).toBe(true)
    expect(strictLockstepViolations(anyaOk)).toEqual([])

    const anyaTamperedCap = mkCapFrames([
      { frame: 2, hex: '95378007401600000000000000' },
      { frame: 2, hex: '1d271f' },
      { frame: 2, hex: '1d291e' },
      { frame: 2, hex: '1d2b1e' },
      { frame: 2, hex: '1d2d1e' },
      { frame: 2, hex: '0300' },
      { frame: 2, hex: '04' },
      { frame: 2, hex: '5a0204' },
      { frame: 2, hex: PONG_8F },
    ])
    const anyaBad = compareOracleWithRecording(anyaOracle, anyaTamperedCap, 3, {
      expectedQueue0: [],
    })
    expect(anyaBad.joinPreMatches).toBe(false)
    expect(strictLockstepViolations(anyaBad)).toEqual(
      expect.arrayContaining([expect.stringMatching(/F2 join s2cPre burst \(Step 11\)/)]),
    )

    // Dropping one of the 4 Anya packets (leaving 3× 0x1D) must also fail both joinSync and joinPre.
    const anyaDroppedCap = mkCapFrames([
      { frame: 2, hex: '95378007401600000000000000' },
      { frame: 2, hex: '1d271e' },
      { frame: 2, hex: '1d291e' },
      { frame: 2, hex: '1d2b1e' },
      { frame: 2, hex: '0300' },
      { frame: 2, hex: '04' },
      { frame: 2, hex: '5a0204' },
      { frame: 2, hex: PONG_8F },
    ])
    const anyaDrop = compareOracleWithRecording(anyaOracle, anyaDroppedCap, 3, {
      expectedQueue0: [],
    })
    expect(anyaDrop.joinPreMatches).toBe(false)
    expect(strictLockstepViolations(anyaDrop)).toEqual(
      expect.arrayContaining([expect.stringMatching(/F2 join s2cPre burst \(Step 11\)/)]),
    )
  }, 60_000)
})

describe('[#2111] Immediate right-hand & item_aura activation under deferred placement (0x6FCC19A0 -> 0x6FCBA8D0)', () => {
  const TABLES = getDefault113cItemDataTables()

  it('activates saved immediate right-hand Paladin auras (Fanaticism 122 & Might 98) during Step-11 despite pRoom === 0 and emits Frame-2 0xA8', async () => {
    const resolveAreaBootstrap = await getSharedBootstrapResolver()
    const townBundle = parsePlayRecordingBundle113c(
      JSON.parse(readFileSync(resolve(PLAY_ROOT, 'play-town-walk.d2play.json'), 'utf8')),
    )
    const base = readD2sSave113c(playRecordingBase64ToBytes(townBundle.d2sBase64), TABLES)

    const cases: ReadonlyArray<{
      readonly name: string
      readonly skillId: number
      readonly skillLevel: number
      readonly expectedState: number
      readonly expectedStateHex: string
    }> = [
      {
        name: 'Fanaticism (122) level 15 -> state 49 (0x31)',
        skillId: 122,
        skillLevel: 15,
        expectedState: 49,
        expectedStateHex: '31',
      },
      {
        name: 'Might (98) level 10 -> state 33 (0x21)',
        skillId: 98,
        skillLevel: 10,
        expectedState: 33,
        expectedStateHex: '21',
      },
    ]

    for (const tc of cases) {
      const skills = new Uint8Array(base.skillLevels)
      skills[tc.skillId - 96] = tc.skillLevel
      const d2s = writeD2sSave113c(
        {
          ...base,
          level: 40,
          attributes: { ...base.attributes, level: 40 },
          skills,
          skillLevels: skills,
          leftRightSkills: [0, tc.skillId, 0, 0],
          leftSkill: 0,
          rightSkill: tc.skillId,
        },
        TABLES,
      )
      const adapter = new LocalKernelD2gsAdapter113c({
        d2s,
        difficulty: 0,
        mapSeed: townBundle.scenario.seed,
        resolveAreaBootstrap,
        playRecorder: new PlayRecorder113c(),
      })
      try {
        const pPlayer = adapter.handle.getPlayerPtr()
        expect(pPlayer, tc.name).not.toBe(0)
        expect(
          STATES_CheckState113c(adapter.bridge.m, pPlayer, tc.expectedState),
          `${tc.name}: state active post-join`,
        ).not.toBe(0)

        const exported = exportPlayRecording113c(adapter, { name: `aura-${tc.skillId}` })
        const f2Hexes = parseD2CapJsonl(exported.d2cap)
          .records.filter(
            (r) =>
              r.conn === 'game' &&
              r.dir === 's2c' &&
              r.t === 1000 + 40 * PLAY_RECORDING_JOIN_DLL_FRAME,
          )
          .map((r) => r.hex.toLowerCase())
        const idx7e = f2Hexes.indexOf('7e00000000')
        expect(idx7e, `${tc.name}: Step-11 0x7E boundary`).toBeGreaterThan(0)
        const f2InFrame = f2Hexes.slice(idx7e + 1)
        const matchingA8 = f2InFrame.filter(
          (h) => h.startsWith('a80001000000') && h.slice(14, 16) === tc.expectedStateHex,
        )
        expect(
          matchingA8.length,
          `${tc.name}: Frame-2 s2c must emit 0xA8 for state 0x${tc.expectedStateHex}`,
        ).toBeGreaterThanOrEqual(1)
      } finally {
        adapter.leave()
      }
    }
  }, 60_000)

  it('activates equipped immediate item_aura (stat 151, Fanaticism 122, value 9 on qui) during Step-11 despite pRoom === 0 (matching DLL Frame-2 a9000100000031 & active 0xA8 when wearable)', async () => {
    const resolveAreaBootstrap = await getSharedBootstrapResolver()
    const townBundle = parsePlayRecordingBundle113c(
      JSON.parse(readFileSync(resolve(PLAY_ROOT, 'play-town-walk.d2play.json'), 'utf8')),
    )
    const base = readD2sSave113c(playRecordingBase64ToBytes(townBundle.d2sBase64), TABLES)
    const quiItemAura: ItemData = {
      id: 0,
      itemId: 0,
      opcode: 0x9c,
      action: 0,
      category: 0,
      version: 101,
      code: 'qui',
      rawCode: 'qui ',
      location: 1,
      container: 'equipment',
      bodyLoc: 3,
      equippedSlot: 3,
      equipped: true,
      storePage: 0,
      storagePage: 0,
      gridX: 0,
      gridY: 0,
      worldX: 0,
      worldY: 0,
      x: 0,
      y: 0,
      invWidth: 2,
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
      quality: 4,
      magicPrefixId: 0,
      magicSuffixId: 1,
      ilvl: 35,
      defense: 10,
      durability: 20,
      curDurability: 20,
      maxDurability: 20,
      stats: [{ statId: 151, param: 122, value: 9 }],
      setBonusStats: [],
      runewordStats: [],
    }

    // 1. Level-1 Paladin (`play-town-walk` base): Step-11 `0x6FCCDB30 -> 0x6FCC19A0 -> 0x6FCBA8D0`
    //    activates state 49 (0x31) despite `pRoom === 0`, then Frame-2 `0x6FCF51A0` clears it on
    //    requirement check, emitting exact real-DLL `a9000100000031` in Frame-2 `s2c`.
    const d2sLvl1 = writeD2sSave113c(
      {
        ...base,
        leftRightSkills: [0, 0, 0, 0],
        leftSkill: 0,
        rightSkill: 0,
        items: [...base.items.filter((it) => it.bodyLoc !== 3), quiItemAura],
      },
      TABLES,
    )
    const lvl1Adapter = new LocalKernelD2gsAdapter113c({
      d2s: d2sLvl1,
      difficulty: 0,
      mapSeed: townBundle.scenario.seed,
      resolveAreaBootstrap,
      playRecorder: new PlayRecorder113c(),
    })
    try {
      const exp1 = exportPlayRecording113c(lvl1Adapter, { name: 'item-aura-lvl1' })
      const f2Hexes1 = parseD2CapJsonl(exp1.d2cap)
        .records.filter(
          (r) =>
            r.conn === 'game' &&
            r.dir === 's2c' &&
            r.t === 1000 + 40 * PLAY_RECORDING_JOIN_DLL_FRAME,
        )
        .map((r) => r.hex.toLowerCase())
      const idx7e1 = f2Hexes1.indexOf('7e00000000')
      expect(idx7e1).toBeGreaterThan(0)
      expect(
        f2Hexes1.slice(idx7e1 + 1),
        'level-1 item_aura must emit Frame-2 a9000100000031 proving Step-11 activation',
      ).toContain('a9000100000031')
    } finally {
      lvl1Adapter.leave()
    }

    // 2. Level-40 Paladin (meets equipment reqs, rightSkill=0, Fanaticism skill=0): state 49 (0x31)
    //    activated in Step-11 stays active through Frame-2 and emits `0xA8` for state 0x31.
    const zeroSkills = new Uint8Array(base.skillLevels)
    zeroSkills[122 - 96] = 0
    const d2sLvl40 = writeD2sSave113c(
      {
        ...base,
        level: 40,
        attributes: { ...base.attributes, level: 40 },
        skills: zeroSkills,
        skillLevels: zeroSkills,
        leftRightSkills: [0, 0, 0, 0],
        leftSkill: 0,
        rightSkill: 0,
        items: [...base.items.filter((it) => it.bodyLoc !== 3), quiItemAura],
      },
      TABLES,
    )
    const lvl40Adapter = new LocalKernelD2gsAdapter113c({
      d2s: d2sLvl40,
      difficulty: 0,
      mapSeed: townBundle.scenario.seed,
      resolveAreaBootstrap,
      playRecorder: new PlayRecorder113c(),
    })
    try {
      const pPlayer = lvl40Adapter.handle.getPlayerPtr()
      expect(pPlayer).not.toBe(0)
      expect(
        STATES_CheckState113c(lvl40Adapter.bridge.m, pPlayer, 49),
        'level-40 equipped item_aura Fanaticism state 49 active post-join',
      ).not.toBe(0)
      const exp40 = exportPlayRecording113c(lvl40Adapter, { name: 'item-aura-lvl40' })
      const f2Hexes40 = parseD2CapJsonl(exp40.d2cap)
        .records.filter(
          (r) =>
            r.conn === 'game' &&
            r.dir === 's2c' &&
            r.t === 1000 + 40 * PLAY_RECORDING_JOIN_DLL_FRAME,
        )
        .map((r) => r.hex.toLowerCase())
      const idx7e40 = f2Hexes40.indexOf('7e00000000')
      expect(idx7e40).toBeGreaterThan(0)
      const matchingA8 = f2Hexes40
        .slice(idx7e40 + 1)
        .filter((h) => h.startsWith('a80001000000') && h.slice(14, 16) === '31')
      expect(matchingA8.length, 'level-40 item_aura emits Frame-2 0xA8 for state 0x31').toBeGreaterThanOrEqual(
        1,
      )
    } finally {
      lvl40Adapter.leave()
    }
  }, 60_000)
})
