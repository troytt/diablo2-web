/**
 * `#2098` (`[K9-4]`) Gate 2 challenger regressions for the out-of-frame S2C lockstep.
 *
 * Everything here mutates REAL committed recordings / real-DLL traces in memory (never on disk) and
 * requires the lockstep comparator, the TS replay gate, or the suite helper to report the tamper:
 *
 * 1. Independent recount over all committed play fixtures (own bucketing, no comparator): every
 *    F3+ recording packet has a positional real-DLL counterpart, every `SendUpdates` class packet
 *    is byte-identical, and no packet sits on a frame the lockstep never looks at. Queue-0 `0x8F`
 *    pongs are excluded here (their frame attribution has a dedicated suite).
 * 2. Mutation matrix on real recordings for `0x95`, `0x96`, `0x18`, `0x19`, `0x1A`, `0x1B`, `0x1C`
 *    and out-of-frame gold `0x1E`: delete / duplicate / swap / every single-byte flip / move across
 *    a frame boundary, on both the recording side and the real-DLL trace side.
 * 3. TS kernel perturbation (no mocks): shifting or freezing the `pClient+0x1B0` cadence counter
 *    during a real replay must break the lockstep.
 * 4. Capture-window boundaries, schema handling and the `0x16` / `0x58` normalizer rules.
 */

import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync, gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import {
  parsePlayRecordingBundle113c,
  replayPlayRecording113c,
  type PlayRecordingBundle113c,
} from '../../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'
import {
  compareOracleWithRecording,
  normalizeLockstepPacket,
} from '../../../tools/oracle/import-play-recording.ts'
import {
  iterNdjsonLines,
  readGzipBufferSync,
} from '../../../tools/oracle/lib/ndjson-gzip-lines.ts'
import { readPlayRecordingManifest } from '../../../tools/oracle/play-recording-manifest.ts'
import { assertPlayRecordingEntry } from '../play/play-recording-suite-helper.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const PLAY_ROOT = resolve(REPO_ROOT, 'tests/fixtures/oracle/play')
const TILES_PACK_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')

type FixtureDir = '.' | 'recordings' | 'bot-recordings'

interface CapLine {
  t: number
  conn: string
  dir: string
  hex: string
}

interface SlimRow {
  frame: number
  s2cPre?: string[]
  s2c: string[]
  s2cPost?: string[]
}

interface LoadedFixture {
  readonly name: string
  readonly bundle: PlayRecordingBundle113c
  readonly lastFrame: number
  readonly capHeader: string
  readonly capLines: readonly CapLine[]
  readonly oracleHeader: string
  readonly oracleRows: readonly SlimRow[]
  readonly oracleFullText: string
}

function loadFixture(dir: FixtureDir, name: string): LoadedFixture {
  const bundle = parsePlayRecordingBundle113c(
    JSON.parse(readFileSync(resolve(PLAY_ROOT, dir, `${name}.d2play.json`), 'utf8')),
  )
  const capRaw = bundle.d2cap.split('\n').filter((l) => l.trim().length > 0)
  const capLines = capRaw.slice(1).map((l) => JSON.parse(l) as CapLine)
  const oracleFullText = gunzipSync(
    readFileSync(resolve(PLAY_ROOT, dir, `${name}.dll-trace.ndjson.gz`)),
  ).toString('utf8')
  const oracleRaw = oracleFullText.split('\n').filter((l) => l.trim().length > 0)
  const oracleRows = oracleRaw.slice(1).map((l): SlimRow => {
    const row = JSON.parse(l) as SlimRow
    return {
      frame: row.frame,
      ...(row.s2cPre !== undefined ? { s2cPre: row.s2cPre } : {}),
      s2c: row.s2c,
      ...(row.s2cPost !== undefined ? { s2cPost: row.s2cPost } : {}),
    }
  })
  return {
    name,
    bundle,
    lastFrame: bundle.scenario.frames,
    capHeader: capRaw[0]!,
    capLines,
    oracleHeader: oracleRaw[0]!,
    oracleRows,
    oracleFullText,
  }
}

function emitCap(fx: LoadedFixture, lines: readonly CapLine[]): string {
  return `${[fx.capHeader, ...lines.map((l) => JSON.stringify(l))].join('\n')}\n`
}

function emitOracle(header: string, rows: readonly SlimRow[]): string {
  return `${[header, ...rows.map((r) => JSON.stringify(r))].join('\n')}\n`
}

function frameOfLine(l: CapLine): number {
  return (l.t - 1000) / 40
}

function isGameS2c(l: CapLine): boolean {
  return l.conn === 'game' && l.dir === 's2c'
}

function flipByte(hex: string, byteIndex: number, mask: number): string {
  const orig = Number.parseInt(hex.slice(byteIndex * 2, byteIndex * 2 + 2), 16)
  const flipped = (orig ^ mask).toString(16).padStart(2, '0')
  return `${hex.slice(0, byteIndex * 2)}${flipped}${hex.slice(byteIndex * 2 + 2)}`
}

function divergenceFrame(oracleText: string, capText: string, lastFrame: number): number | null {
  const report = compareOracleWithRecording(oracleText, capText, lastFrame)
  return report.firstDivergence === null ? null : report.firstDivergence.frame
}

/** Full strict verdict: zero F3+ divergence and an exact, complete Frame-2 join burst. */
function isFullLockstep(report: ReturnType<typeof compareOracleWithRecording>): boolean {
  return (
    report.firstDivergence === null &&
    report.matchingFrames === report.framesCompared &&
    report.joinOracleOrderMatches &&
    report.joinOraclePacketsMissingFromRecording === 0
  )
}

function cloneRows(rows: readonly SlimRow[]): SlimRow[] {
  return rows.map((r) => ({
    frame: r.frame,
    ...(r.s2cPre !== undefined ? { s2cPre: [...r.s2cPre] } : {}),
    s2c: [...r.s2c],
    ...(r.s2cPost !== undefined ? { s2cPost: [...r.s2cPost] } : {}),
  }))
}

interface Target {
  /** Frame whose real-DLL `s2cPost` carries the packet. */
  readonly frame: number
  readonly hex: string
  /** Index of the packet's row inside `oracleRows`. */
  readonly rowIndex: number
  /** Index inside that row's `s2cPost`. */
  readonly postIndex: number
  /** Index of the matching `.d2cap` line inside `capLines`. */
  readonly capIndex: number
}

/**
 * First F4+ (and `< lastFrame`) frame whose real-DLL `s2cPost` contains exactly one packet of
 * `opcodeHex` that is also unique among the recording's packets of that frame.
 */
function findTarget(fx: LoadedFixture, opcodeHex: string): Target {
  for (let rowIndex = 0; rowIndex < fx.oracleRows.length; rowIndex++) {
    const row = fx.oracleRows[rowIndex]!
    if (row.frame < 4 || row.frame >= fx.lastFrame) continue
    const post = row.s2cPost ?? []
    const hits = post.filter((h) => h.toLowerCase().startsWith(opcodeHex))
    if (hits.length !== 1) continue
    const hex = hits[0]!.toLowerCase()
    const capHits: number[] = []
    for (let i = 0; i < fx.capLines.length; i++) {
      const l = fx.capLines[i]!
      if (isGameS2c(l) && frameOfLine(l) === row.frame && l.hex.toLowerCase() === hex) {
        capHits.push(i)
      }
    }
    if (capHits.length !== 1) continue
    return {
      frame: row.frame,
      hex,
      rowIndex,
      postIndex: post.findIndex((h) => h.toLowerCase() === hex),
      capIndex: capHits[0]!,
    }
  }
  throw new Error(`${fx.name}: no usable F4+ s2cPost 0x${opcodeHex} packet`)
}

const MUTATION_CASES: readonly {
  readonly dir: FixtureDir
  readonly name: string
  readonly opcodes: readonly string[]
}[] = [
  { dir: '.', name: 'play-town-walk', opcodes: ['96'] },
  { dir: 'bot-recordings', name: 'g3-dark-wood', opcodes: ['95', '1a'] },
  { dir: 'bot-recordings', name: 'a5g2-crystalline-passage-seed1', opcodes: ['18', '1b'] },
  { dir: 'recordings', name: 'bar-combat-1', opcodes: ['19', '1e'] },
  { dir: 'bot-recordings', name: 'a5g4-a5q5-rite-of-passage', opcodes: ['1c'] },
]

function listAllFixtures(): { dir: FixtureDir; name: string }[] {
  const out: { dir: FixtureDir; name: string }[] = [{ dir: '.', name: 'play-town-walk' }]
  for (const dir of ['recordings', 'bot-recordings'] as const) {
    for (const file of readdirSync(resolve(PLAY_ROOT, dir))
      .filter((f) => f.endsWith('.d2play.json'))
      .sort()) {
      out.push({ dir, name: file.slice(0, -'.d2play.json'.length) })
    }
  }
  return out
}

/** `S2C 0x3E` zero-tail framing split, re-derived independently of the comparator. */
function splitOracle0x3e(list: readonly string[]): string[] {
  const out: string[] = []
  for (const hex of list) {
    if (hex.startsWith('3e') && hex.length === 68) {
      const used = Number.parseInt(hex.slice(2, 4), 16)
      if (used >= 2 && used <= 34 && /^(00)*$/.test(hex.slice(used * 2))) {
        out.push(hex.slice(0, used * 2))
        for (let i = used; i < 34; i++) out.push('00')
        continue
      }
    }
    out.push(hex)
  }
  return out
}

describe('[#2098 challenger] independent zero-drop recount over every committed play fixture', () => {
  it('finds a positional real-DLL counterpart for every F3+ recording packet and no packet in an unseen bucket', () => {
    // Opcodes whose raw bytes may differ only inside disassembly-proven uninitialized padding.
    const PADDING_MASKED_OPCODES = new Set(['21', '22', '26', '27', '2a', '50', '58', '62', '82'])
    const OUT_OF_FRAME_CLASS = new Set(['95', '96', '18', '19', '1a', '1b', '1c', '16'])
    const notPong = (hex: string): boolean => !hex.startsWith('8f')

    const fixtures = listAllFixtures()
    expect(fixtures.length).toBeGreaterThanOrEqual(153)

    let f3RecordingPackets = 0
    let f3OutOfFrameClassRecording = 0
    let f3OutOfFrameClassOracle = 0
    const postOpcodes = new Set<string>()
    const problems: string[] = []

    for (const { dir, name } of fixtures) {
      const bundle = JSON.parse(
        readFileSync(resolve(PLAY_ROOT, dir, `${name}.d2play.json`), 'utf8'),
      ) as { scenario: { frames: number }; d2cap: string }
      const lastFrame = bundle.scenario.frames
      const oracleBuf = readGzipBufferSync(resolve(PLAY_ROOT, dir, `${name}.dll-trace.ndjson.gz`))
      const lineIter = iterNdjsonLines(oracleBuf)
      const firstLine = lineIter.next()
      const header = JSON.parse(firstLine.done ? '{}' : firstLine.value) as {
        s2cOutOfFrame?: unknown
      }
      if (header.s2cOutOfFrame !== true) problems.push(`${name}: header lacks s2cOutOfFrame`)

      const recording = new Map<number, string[]>()
      for (const raw of bundle.d2cap.split('\n')) {
        if (raw.trim().length === 0) continue
        const rec = JSON.parse(raw) as Partial<CapLine>
        if (rec.conn !== 'game' || rec.dir !== 's2c' || rec.t === undefined || rec.hex === undefined) {
          continue
        }
        const frame = (rec.t - 1000) / 40
        const list = recording.get(frame)
        if (list === undefined) recording.set(frame, [rec.hex.toLowerCase()])
        else list.push(rec.hex.toLowerCase())
      }
      // Frames the lockstep never visits must stay empty on the recording side ...
      for (const [frame, list] of recording) {
        if (frame < 2 || frame > lastFrame) {
          problems.push(`${name}: ${list.length} recording S2C packets on unseen frame ${frame}`)
        }
      }

      let seenLast = false
      for (const rawLine of lineIter) {
        const trimmed = rawLine.trim()
        if (trimmed.length === 0) continue
        const row = JSON.parse(trimmed) as SlimRow
        const pre = (row.s2cPre ?? []).map((h) => h.toLowerCase())
        const inFrame = row.s2c.map((h) => h.toLowerCase())
        const post = (row.s2cPost ?? []).map((h) => h.toLowerCase())
        if (row.frame === lastFrame) seenLast = true
        // ... and on the real-DLL side (frame 1 and anything past the scenario end).
        if (row.frame < 2 || row.frame > lastFrame) {
          if (pre.length + inFrame.length + post.length !== 0) {
            problems.push(`${name}: real-DLL packets on unseen frame ${row.frame}`)
          }
          continue
        }
        if (row.frame === 2) continue
        for (const h of post) postOpcodes.add(h.slice(0, 2))
        const oracle = splitOracle0x3e([...pre, ...inFrame, ...post]).filter(notPong)
        for (const h of oracle) {
          if (OUT_OF_FRAME_CLASS.has(h.slice(0, 2))) f3OutOfFrameClassOracle++
        }
        const rec = (recording.get(row.frame) ?? []).filter(notPong)
        f3RecordingPackets += rec.length
        if (oracle.length !== rec.length) {
          problems.push(`${name} F${row.frame}: ${rec.length} recording vs ${oracle.length} DLL`)
          continue
        }
        for (let k = 0; k < rec.length; k++) {
          const r = rec[k]!
          const o = oracle[k]!
          const op = r.slice(0, 2)
          if (OUT_OF_FRAME_CLASS.has(op)) f3OutOfFrameClassRecording++
          if (r === o) continue
          // Raw byte differences are tolerated only inside padding-masked opcodes, only when the
          // documented masks explain them, and never for a `SendUpdates` class packet.
          if (
            op !== o.slice(0, 2) ||
            r.length !== o.length ||
            !PADDING_MASKED_OPCODES.has(op) ||
            OUT_OF_FRAME_CLASS.has(op) ||
            normalizeLockstepPacket(r) !== normalizeLockstepPacket(o)
          ) {
            problems.push(`${name} F${row.frame}[${k}]: ${r} vs DLL ${o}`)
          }
        }
      }
      if (!seenLast) problems.push(`${name}: real-DLL trace has no row for final frame ${lastFrame}`)
    }

    expect(problems.slice(0, 20)).toEqual([])
    expect(problems.length).toBe(0)
    // 26,448 packets were dropped before `#2098`; the re-recorded corpus now carries more.
    expect(f3OutOfFrameClassRecording).toBeGreaterThanOrEqual(26_448)
    expect(f3OutOfFrameClassOracle).toBe(f3OutOfFrameClassRecording)
    expect(f3RecordingPackets).toBeGreaterThanOrEqual(330_000)
    for (const op of ['95', '96', '18', '19', '1a', '1b', '1c']) {
      expect(postOpcodes.has(op), `0x${op} present in committed F3+ s2cPost`).toBe(true)
    }
  }, 180_000)
})

describe('[#2098 challenger] mutation sensitivity on real recordings', () => {
  for (const mc of MUTATION_CASES) {
    it(`${mc.name}: every single-packet tamper of ${mc.opcodes.map((o) => `0x${o}`).join(' / ')} breaks the F3+ lockstep`, () => {
      const fx = loadFixture(mc.dir, mc.name)
      const slimOracle = emitOracle(fx.oracleHeader, fx.oracleRows)
      const baseCap = emitCap(fx, fx.capLines)

      // The slim trace (frame + S2C buckets only) must be judged exactly like the full trace.
      const full = compareOracleWithRecording(fx.oracleFullText, fx.bundle.d2cap, fx.lastFrame)
      const slim = compareOracleWithRecording(slimOracle, baseCap, fx.lastFrame)
      expect(slim).toEqual(full)
      expect(full.firstDivergence).toBeNull()
      expect(full.s2cOutOfFrame).toBe(true)
      expect(full.droppedInvisibleRecordingPackets).toBe(0)
      expect(full.matchingFrames).toBe(full.framesCompared)
      expect(full.oraclePackets).toBe(full.recordingPackets)

      for (const opcode of mc.opcodes) {
        const t = findTarget(fx, opcode)
        const label = `${mc.name} 0x${opcode} F${t.frame}`
        const capWith = (edit: (lines: CapLine[]) => void): string => {
          const lines = fx.capLines.map((l) => ({ ...l }))
          edit(lines)
          return emitCap(fx, lines)
        }
        const oracleWith = (edit: (rows: SlimRow[]) => void): string => {
          const rows = cloneRows(fx.oracleRows)
          edit(rows)
          return emitOracle(fx.oracleHeader, rows)
        }

        // --- recording (TS) side -----------------------------------------------------------
        // (a) delete
        expect(
          divergenceFrame(
            slimOracle,
            capWith((l) => {
              l.splice(t.capIndex, 1)
            }),
            fx.lastFrame,
          ),
          `${label}: delete from recording`,
        ).toBe(t.frame)
        // (b) duplicate
        expect(
          divergenceFrame(
            slimOracle,
            capWith((l) => {
              l.splice(t.capIndex, 0, { ...l[t.capIndex]! })
            }),
            fx.lastFrame,
          ),
          `${label}: duplicate in recording`,
        ).toBe(t.frame)
        // (c) swap with the closest preceding, different game S2C packet
        let prev = t.capIndex - 1
        while (
          prev >= 0 &&
          (!isGameS2c(fx.capLines[prev]!) || fx.capLines[prev]!.hex.toLowerCase() === t.hex)
        ) {
          prev--
        }
        expect(prev, `${label}: has a preceding packet to swap with`).toBeGreaterThanOrEqual(0)
        const prevFrame = frameOfLine(fx.capLines[prev]!)
        expect(prevFrame).toBeGreaterThanOrEqual(3)
        expect(
          divergenceFrame(
            slimOracle,
            capWith((l) => {
              const a = l[prev]!.hex
              l[prev]!.hex = l[t.capIndex]!.hex
              l[t.capIndex]!.hex = a
            }),
            fx.lastFrame,
          ),
          `${label}: swap with preceding packet (F${prevFrame})`,
        ).toBe(Math.min(prevFrame, t.frame))
        // (d) every single-byte flip, low bit and high bit (proves no mask hides any byte)
        for (let b = 0; b < t.hex.length / 2; b++) {
          for (const mask of [0x01, 0x80]) {
            expect(
              divergenceFrame(
                slimOracle,
                capWith((l) => {
                  l[t.capIndex]!.hex = flipByte(t.hex, b, mask)
                }),
                fx.lastFrame,
              ),
              `${label}: recording byte ${b} ^ 0x${mask.toString(16)}`,
            ).toBe(t.frame)
          }
        }
        // (e) move across a frame boundary, both directions
        expect(
          divergenceFrame(
            slimOracle,
            capWith((l) => {
              l[t.capIndex]!.t += 40
            }),
            fx.lastFrame,
          ),
          `${label}: recording packet moved to F${t.frame + 1}`,
        ).toBe(t.frame)
        expect(
          divergenceFrame(
            slimOracle,
            capWith((l) => {
              l[t.capIndex]!.t -= 40
            }),
            fx.lastFrame,
          ),
          `${label}: recording packet moved to F${t.frame - 1}`,
        ).toBe(t.frame - 1)

        // --- real-DLL trace side -----------------------------------------------------------
        expect(
          divergenceFrame(
            oracleWith((r) => {
              r[t.rowIndex]!.s2cPost!.splice(t.postIndex, 1)
            }),
            baseCap,
            fx.lastFrame,
          ),
          `${label}: delete from s2cPost`,
        ).toBe(t.frame)
        expect(
          divergenceFrame(
            oracleWith((r) => {
              r[t.rowIndex]!.s2cPost!.splice(t.postIndex, 0, t.hex)
            }),
            baseCap,
            fx.lastFrame,
          ),
          `${label}: duplicate in s2cPost`,
        ).toBe(t.frame)
        for (let b = 0; b < t.hex.length / 2; b++) {
          expect(
            divergenceFrame(
              oracleWith((r) => {
                r[t.rowIndex]!.s2cPost![t.postIndex] = flipByte(t.hex, b, 0x01)
              }),
              baseCap,
              fx.lastFrame,
            ),
            `${label}: s2cPost byte ${b} ^ 0x01`,
          ).toBe(t.frame)
        }
        // s2cPost(F) -> s2cPost(F + 1) and s2cPost(F - 1)
        expect(
          divergenceFrame(
            oracleWith((r) => {
              r[t.rowIndex]!.s2cPost!.splice(t.postIndex, 1)
              const next = r[t.rowIndex + 1]!
              expect(next.frame).toBe(t.frame + 1)
              next.s2cPost = [t.hex, ...(next.s2cPost ?? [])]
            }),
            baseCap,
            fx.lastFrame,
          ),
          `${label}: s2cPost(F) moved to s2cPost(F+1)`,
        ).toBe(t.frame)
        expect(
          divergenceFrame(
            oracleWith((r) => {
              r[t.rowIndex]!.s2cPost!.splice(t.postIndex, 1)
              const before = r[t.rowIndex - 1]!
              expect(before.frame).toBe(t.frame - 1)
              before.s2cPost = [...(before.s2cPost ?? []), t.hex]
            }),
            baseCap,
            fx.lastFrame,
          ),
          `${label}: s2cPost(F) moved to s2cPost(F-1)`,
        ).toBe(t.frame - 1)
        // Order across the in-frame / post-frame seam is enforced whenever it is observable.
        const row = fx.oracleRows[t.rowIndex]!
        if (row.s2c.length > 0 && row.s2c[0]!.toLowerCase() !== t.hex) {
          expect(
            divergenceFrame(
              oracleWith((r) => {
                r[t.rowIndex]!.s2cPost!.splice(t.postIndex, 1)
                r[t.rowIndex]!.s2c.unshift(t.hex)
              }),
              baseCap,
              fx.lastFrame,
            ),
            `${label}: s2cPost packet hoisted in front of the in-frame packets`,
          ).toBe(t.frame)
        }
      }
    }, 180_000)
  }

  it('bar-combat-2: the Frame-2 s2cPost 0x95 is part of the strict join-burst suffix', () => {
    const fx = loadFixture('recordings', 'bar-combat-2')
    const f2Index = fx.oracleRows.findIndex((r) => r.frame === 2)
    const f2 = fx.oracleRows[f2Index]!
    expect(f2.s2cPost).toEqual(['95f905c3c02f222f8242228f02'])
    const baseCap = emitCap(fx, fx.capLines)
    const clean = compareOracleWithRecording(
      emitOracle(fx.oracleHeader, fx.oracleRows),
      baseCap,
      fx.lastFrame,
    )
    expect(isFullLockstep(clean)).toBe(true)

    // DLL side: flip one byte of the F2 post-frame 0x95.
    const flipped = cloneRows(fx.oracleRows)
    flipped[f2Index]!.s2cPost = [flipByte(f2.s2cPost![0]!, 5, 0x01)]
    const r1 = compareOracleWithRecording(emitOracle(fx.oracleHeader, flipped), baseCap, fx.lastFrame)
    expect(isFullLockstep(r1), 'flipped real-DLL F2 s2cPost 0x95').toBe(false)

    // Recording side: delete the TS F2 0x95.
    const capIndex = fx.capLines.findIndex(
      (l) => isGameS2c(l) && frameOfLine(l) === 2 && l.hex.toLowerCase() === f2.s2cPost![0],
    )
    expect(capIndex).toBeGreaterThan(0)
    const lines = fx.capLines.map((l) => ({ ...l }))
    lines.splice(capIndex, 1)
    const r2 = compareOracleWithRecording(
      emitOracle(fx.oracleHeader, fx.oracleRows),
      emitCap(fx, lines),
      fx.lastFrame,
    )
    expect(isFullLockstep(r2), 'TS F2 0x95 deleted').toBe(false)
  }, 60_000)
})

describe('[#2098 challenger] TS kernel perturbation and replay gate (no mocks)', () => {
  /** `pClient + 0x1B0`: post-frame `0x6FC4BE20` cadence counter (`D2Game:0x6FC4BE20`). */
  const CLIENT_SYNC_CADENCE_OFFSET = 0x1b0

  it('g3-dark-wood: suppressing one post-frame 0x95 or freezing the cadence counter in the live kernel breaks the real-DLL lockstep', async () => {
    const mapService = await loadMapServiceFromDir(TILES_PACK_DIR)
    const resolveAreaBootstrap = createAreaBootstrapResolver(
      createMapServiceAreaLevelSource(mapService),
    )
    const fx = loadFixture('bot-recordings', 'g3-dark-wood')
    const first95 = findTarget(fx, '95')

    // Control: the untouched kernel reproduces the recording and stays in lockstep.
    const control = replayPlayRecording113c(fx.bundle, { resolveAreaBootstrap })
    expect(control.firstMismatch).toBeNull()
    expect(
      divergenceFrame(fx.oracleFullText, control.replayed.d2cap, fx.lastFrame),
      'control replay',
    ).toBeNull()

    // Perturbation 1: clear the cadence counter right before the frame of the first post-frame
    // `0x95`, which suppresses exactly that one emission (the `>= 10` cadence gate fails).
    const suppressed = replayPlayRecording113c(fx.bundle, {
      resolveAreaBootstrap,
      onFrame: (adapter) => {
        if (adapter.bridge.frame !== first95.frame - 1) return
        const addr = (adapter.handle.pClient + CLIENT_SYNC_CADENCE_OFFSET) >>> 0
        expect(adapter.bridge.m.u32(addr)).toBeGreaterThanOrEqual(9)
        adapter.bridge.m.setU32(addr, 0)
      },
    })
    expect(suppressed.firstMismatch, 'suppressed 0x95 vs committed .d2cap').not.toBeNull()
    const suppressedReport = compareOracleWithRecording(
      fx.oracleFullText,
      suppressed.replayed.d2cap,
      fx.lastFrame,
    )
    expect(suppressedReport.firstDivergence?.frame, 'suppressed 0x95 vs real DLL').toBe(first95.frame)
    expect(suppressedReport.firstDivergence!.oracle).toContain(first95.hex)
    expect(suppressedReport.firstDivergence!.recording).not.toContain(first95.hex)

    // Perturbation 2: freeze the counter at 0 every frame (suppresses the periodic sync).
    const frozen = replayPlayRecording113c(fx.bundle, {
      resolveAreaBootstrap,
      onFrame: (adapter) => {
        if (adapter.bridge.frame < 3) return
        adapter.bridge.m.setU32((adapter.handle.pClient + CLIENT_SYNC_CADENCE_OFFSET) >>> 0, 0)
      },
    })
    expect(frozen.firstMismatch, 'frozen cadence vs committed .d2cap').not.toBeNull()
    const frozenDiv = divergenceFrame(fx.oracleFullText, frozen.replayed.d2cap, fx.lastFrame)
    expect(frozenDiv, 'frozen cadence vs real DLL').not.toBeNull()
    expect(frozenDiv!).toBeLessThanOrEqual(first95.frame)
  }, 180_000)

  it('play-town-walk: corrupt handshake Queue-0 inputs and packets stamped outside the frame range fail the replay gate', async () => {
    const mapService = await loadMapServiceFromDir(TILES_PACK_DIR)
    const resolveAreaBootstrap = createAreaBootstrapResolver(
      createMapServiceAreaLevelSource(mapService),
    )
    const fx = loadFixture('.', 'play-town-walk')
    const sc = fx.bundle.scenario
    expect(sc.handshakeInputs.map((i) => `${i.queue}:${i.c2s.slice(0, 2)}`)).toEqual([
      '0:68',
      '0:6b',
      '0:6d',
    ])

    // Corrupt the Queue-0 `C2S 0x6D` handshake ping (payload byte), drop it, and re-queue it.
    const ping = sc.handshakeInputs[2]!
    const tampers: readonly (readonly [string, typeof sc.handshakeInputs])[] = [
      ['payload', [sc.handshakeInputs[0]!, sc.handshakeInputs[1]!, { ...ping, c2s: flipByte(ping.c2s, 1, 0x01) }]],
      ['dropped', [sc.handshakeInputs[0]!, sc.handshakeInputs[1]!]],
      ['queue', [sc.handshakeInputs[0]!, sc.handshakeInputs[1]!, { ...ping, queue: 1 }]],
      ['frame', [sc.handshakeInputs[0]!, sc.handshakeInputs[1]!, { ...ping, frame: ping.frame + 1 }]],
    ]
    for (const [tag, handshakeInputs] of tampers) {
      const tampered: PlayRecordingBundle113c = {
        ...fx.bundle,
        scenario: { ...sc, handshakeInputs },
      }
      const res = replayPlayRecording113c(tampered, { resolveAreaBootstrap })
      expect(res.firstMismatch?.kind, `handshake Queue-0 ${tag}`).toBe('handshake-inputs')
    }

    // Recording packets stamped after the final frame / before the join are invisible to the
    // per-frame comparator, so the TS replay gate has to reject them.
    const sample96 = fx.capLines.find((l) => isGameS2c(l) && l.hex.startsWith('96'))!
    for (const frame of [fx.lastFrame + 1, 1]) {
      const lines = fx.capLines.map((l) => ({ ...l }))
      const extra: CapLine = { ...sample96, t: 1000 + frame * 40 }
      if (frame > fx.lastFrame) lines.push(extra)
      else lines.unshift(extra)
      const tamperedCap = emitCap(fx, lines)
      const res = replayPlayRecording113c({ ...fx.bundle, d2cap: tamperedCap }, { resolveAreaBootstrap })
      expect(res.firstMismatch, `extra recording packet on F${frame}`).not.toBeNull()
      expect(res.s2cPacketsExpected).toBe(res.s2cPacketsActual + 1)
    }
  }, 180_000)
})

describe('[#2098 challenger] capture-window boundaries on the real play-town-walk trace', () => {
  const PONG = `8f${'00'.repeat(32)}`

  it('rejects out-of-frame packets injected at the first lockstep frame, the last frame and Frame 2', () => {
    const fx = loadFixture('.', 'play-town-walk')
    const baseCap = emitCap(fx, fx.capLines)
    const idx = (frame: number): number => fx.oracleRows.findIndex((r) => r.frame === frame)
    const withRows = (edit: (rows: SlimRow[]) => void): string => {
      const rows = cloneRows(fx.oracleRows)
      edit(rows)
      return emitOracle(fx.oracleHeader, rows)
    }

    // First lockstep frame (F3) and final frame: a `SendUpdates` post-frame injection.
    for (const frame of [3, fx.lastFrame]) {
      expect(
        divergenceFrame(
          withRows((r) => {
            r[idx(frame)]!.s2cPost = ['1a01']
          }),
          baseCap,
          fx.lastFrame,
        ),
        `real-DLL s2cPost injected on F${frame}`,
      ).toBe(frame)
    }
    // Queue-0 pre-frame injections (mid-run and on the final frame) never pass.
    for (const frame of [40, fx.lastFrame]) {
      expect(
        divergenceFrame(
          withRows((r) => {
            r[idx(frame)]!.s2cPre = [PONG]
          }),
          baseCap,
          fx.lastFrame,
        ),
        `real-DLL s2cPre pong injected on F${frame}`,
      ).not.toBeNull()
    }
    // Recording side: an extra out-of-frame class packet on F3 / on the final frame.
    for (const frame of [3, fx.lastFrame]) {
      for (const hex of ['1a01', '1e0e7506', '1d0e05', '95378007401600000000000000']) {
        const lines = fx.capLines.map((l) => ({ ...l }))
        lines.push({ t: 1000 + frame * 40, conn: 'game', dir: 's2c', hex })
        expect(
          divergenceFrame(emitOracle(fx.oracleHeader, fx.oracleRows), emitCap(fx, lines), fx.lastFrame),
          `extra recording 0x${hex.slice(0, 2)} on F${frame}`,
        ).toBe(frame)
      }
      // An unsolicited recording pong is rejected too (frame attribution left open).
      const pongLines = fx.capLines.map((l) => ({ ...l }))
      pongLines.push({ t: 1000 + frame * 40, conn: 'game', dir: 's2c', hex: PONG })
      let pongVerdict: number | null | 'throws'
      try {
        pongVerdict = divergenceFrame(
          emitOracle(fx.oracleHeader, fx.oracleRows),
          emitCap(fx, pongLines),
          fx.lastFrame,
        )
      } catch {
        pongVerdict = 'throws'
      }
      expect(pongVerdict, `extra recording pong on F${frame}`).not.toBeNull()
    }
    // Frame 2: a post-frame packet the recording does not have breaks the strict join burst.
    const f2 = compareOracleWithRecording(
      withRows((r) => {
        r[idx(2)]!.s2cPost = ['95378007401600000000000000']
      }),
      baseCap,
      fx.lastFrame,
    )
    expect(isFullLockstep(f2)).toBe(false)

    // A trace that stops before the final frame is rejected loudly.
    expect(() =>
      compareOracleWithRecording(
        withRows((r) => {
          r.splice(idx(fx.lastFrame), 1)
        }),
        baseCap,
        fx.lastFrame,
      ),
    ).toThrow(/trace ends early/)
  }, 60_000)

  it('a 512-packet post-frame burst is compared packet by packet', () => {
    const fx = loadFixture('.', 'play-town-walk')
    const row = fx.oracleRows.findIndex((r) => r.frame === 40)
    expect(fx.oracleRows[row]!.s2c).toEqual([])
    expect(fx.oracleRows[row]!.s2cPre).toBeUndefined()
    const burst: string[] = []
    for (let i = 0; i < 512; i++) {
      burst.push(`1b${(i & 0xff).toString(16).padStart(2, '0')}${(i >> 8).toString(16).padStart(2, '0')}`)
    }
    const rows = cloneRows(fx.oracleRows)
    rows[row]!.s2cPost = burst
    const oracle = emitOracle(fx.oracleHeader, rows)
    const lines = fx.capLines.map((l) => ({ ...l }))
    const insertAt = lines.findIndex((l) => frameOfLine(l) > 40)
    const extra: CapLine[] = burst.map((hex) => ({ t: 1000 + 40 * 40, conn: 'game', dir: 's2c', hex }))
    lines.splice(insertAt, 0, ...extra)
    expect(divergenceFrame(oracle, emitCap(fx, lines), fx.lastFrame)).toBeNull()
    // Flip the very last packet of the burst, drop one from the middle, swap two neighbours.
    const flipped = lines.map((l) => ({ ...l }))
    flipped[insertAt + extra.length - 1]!.hex = '1bff00'
    expect(divergenceFrame(oracle, emitCap(fx, flipped), fx.lastFrame)).toBe(40)
    const dropped = lines.map((l) => ({ ...l }))
    dropped.splice(insertAt + 255, 1)
    expect(divergenceFrame(oracle, emitCap(fx, dropped), fx.lastFrame)).toBe(40)
    const swapped = lines.map((l) => ({ ...l }))
    const keep = swapped[insertAt + 300]!.hex
    swapped[insertAt + 300]!.hex = swapped[insertAt + 301]!.hex
    swapped[insertAt + 301]!.hex = keep
    expect(divergenceFrame(oracle, emitCap(fx, swapped), fx.lastFrame)).toBe(40)
  }, 60_000)
})

describe('[#2098 challenger] schema handling', () => {
  it('a trace without the out-of-frame header flag never silently hides packets and is refused by the committed-recording gate', async () => {
    const fx = loadFixture('recordings', 'bar-combat-1')
    const legacyHeader = JSON.parse(fx.oracleHeader) as Record<string, unknown>
    delete legacyHeader.s2cOutOfFrame
    const legacyRows = fx.oracleRows.map((r): SlimRow => ({ frame: r.frame, s2c: [...r.s2c] }))
    const modern = compareOracleWithRecording(fx.oracleFullText, fx.bundle.d2cap, fx.lastFrame)
    expect(modern.outOfFrameOraclePackets).toBeGreaterThan(80)
    // A flag-less trace is either refused outright, or the report says so and counts every
    // recording packet it did not compare.
    let legacy: ReturnType<typeof compareOracleWithRecording> | null
    try {
      legacy = compareOracleWithRecording(
        emitOracle(JSON.stringify(legacyHeader), legacyRows),
        emitCap(fx, fx.capLines),
        fx.lastFrame,
      )
    } catch {
      legacy = null
    }
    if (legacy !== null) {
      expect(legacy.s2cOutOfFrame).toBe(false)
      expect(legacy.outOfFrameOraclePackets).toBe(0)
      if (legacy.firstDivergence === null) {
        expect(legacy.droppedInvisibleRecordingPackets).toBe(modern.outOfFrameOraclePackets)
        expect(legacy.recordingPackets).toBe(modern.recordingPackets - modern.outOfFrameOraclePackets)
      }
    }

    // Every non-`true` spelling of the flag must be refused for committed recordings.
    const manifest = readPlayRecordingManifest(resolve(PLAY_ROOT, 'recordings'))
    const entry = manifest.recordings.find((e) => e.name === 'bar-combat-1')!
    const fullLines = fx.oracleFullText.split('\n')
    for (const flag of [undefined, false, 'true', 1, null]) {
      const header = JSON.parse(fullLines[0]!) as Record<string, unknown>
      if (flag === undefined) delete header.s2cOutOfFrame
      else header.s2cOutOfFrame = flag
      const tmp = mkdtempSync(join(tmpdir(), 'k9-chal-legacy-'))
      try {
        writeFileSync(join(tmp, 'bar-combat-1.d2play.json'), JSON.stringify(fx.bundle))
        writeFileSync(
          join(tmp, 'bar-combat-1.dll-trace.ndjson.gz'),
          gzipSync(Buffer.from([JSON.stringify(header), ...fullLines.slice(1)].join('\n'), 'utf8')),
        )
        await expect(
          assertPlayRecordingEntry(tmp, 'manual', entry),
          `header s2cOutOfFrame=${JSON.stringify(flag)}`,
        ).rejects.toThrow(/s2cOutOfFrame|out-of-frame/i)
      } finally {
        rmSync(tmp, { recursive: true, force: true })
      }
    }
  }, 120_000)

  it('new-schema rows with missing or malformed out-of-frame buckets diverge instead of passing', () => {
    const fx = loadFixture('.', 'play-town-walk')
    const t = findTarget(fx, '96')
    const baseCap = emitCap(fx, fx.capLines)
    const rawRows = fx.oracleRows.map((r) => JSON.stringify(r))
    const withRawRow = (json: string): string =>
      `${[fx.oracleHeader, ...rawRows.map((l, i) => (i === t.rowIndex ? json : l))].join('\n')}\n`
    const row = fx.oracleRows[t.rowIndex]!

    // Bucket missing entirely / empty / wrong JSON type: the recording's packet is unmatched.
    const malformed: readonly unknown[] = [undefined, [], null, t.hex, { 0: t.hex }, 1]
    for (const value of malformed) {
      const tampered: Record<string, unknown> = { frame: row.frame, s2c: row.s2c }
      if (value !== undefined) tampered.s2cPost = value
      expect(
        divergenceFrame(withRawRow(JSON.stringify(tampered)), baseCap, fx.lastFrame),
        `s2cPost=${JSON.stringify(value)}`,
      ).toBe(t.frame)
    }
    // Mis-spelled keys are not silently accepted as the real bucket.
    for (const key of ['s2cpost', 'S2cPost', 's2c_post', 's2cPOST']) {
      const tampered: Record<string, unknown> = { frame: row.frame, s2c: row.s2c, [key]: row.s2cPost }
      expect(
        divergenceFrame(withRawRow(JSON.stringify(tampered)), baseCap, fx.lastFrame),
        key,
      ).toBe(t.frame)
    }
    // Non-string packet entries fail loudly rather than being coerced.
    expect(() =>
      compareOracleWithRecording(
        withRawRow(JSON.stringify({ frame: row.frame, s2c: row.s2c, s2cPost: [150] })),
        baseCap,
        fx.lastFrame,
      ),
    ).toThrow()
  }, 60_000)
})

describe('[#2098 challenger] normalizer nearest neighbours (0x16 tail, 0x58 byte +6)', () => {
  const ENTRY_A = '000100000087174513'
  const ENTRY_B = '000200000090174613'
  const pkt16 = (entries: readonly string[], tail: string, wLen?: number): string => {
    const len = wLen ?? 9 * entries.length + 13
    const lo = (len & 0xff).toString(16).padStart(2, '0')
    const hi = (len >> 8).toString(16).padStart(2, '0')
    return `16${lo}${hi}${entries.length.toString(16).padStart(2, '0')}${entries.join('')}${tail}`
  }
  const same = (a: string, b: string): boolean => normalizeLockstepPacket(a) === normalizeLockstepPacket(b)

  it('0x16: no header or unit-entry byte is ever masked, and malformed framing is never masked', () => {
    const zeros = '00'.repeat(9)
    const junk = 'de'.repeat(9)
    // Every header / entry byte of a 1-entry and a 2-entry batch stays strictly compared.
    for (const entries of [[ENTRY_A], [ENTRY_A, ENTRY_B]]) {
      for (const tail of [zeros, junk]) {
        const base = pkt16(entries, tail)
        const semanticBytes = 4 + 9 * entries.length
        for (let b = 0; b < semanticBytes; b++) {
          for (const mask of [0x01, 0x80]) {
            expect(
              same(base, flipByte(base, b, mask)),
              `${entries.length} entries, byte ${b} ^ 0x${mask.toString(16)}`,
            ).toBe(false)
          }
        }
      }
    }
    // In a 2-entry batch the bytes where a 1-entry batch keeps its tail are entry data.
    const two = pkt16([ENTRY_A, ENTRY_B], zeros)
    for (let b = 13; b < 22; b++) expect(same(two, flipByte(two, b, 0x80)), `byte ${b}`).toBe(false)

    // Malformed framing (length field / count / truncation disagree) is left untouched.
    expect(same(pkt16([ENTRY_A], zeros, 23), pkt16([ENTRY_A], junk, 23))).toBe(false)
    expect(same(pkt16([ENTRY_A], zeros, 21), pkt16([ENTRY_A], junk, 21))).toBe(false)
    expect(same(`${pkt16([ENTRY_A], zeros)}00`, `${pkt16([ENTRY_A], junk)}00`)).toBe(false)
    expect(same(pkt16([ENTRY_A], zeros).slice(0, -2), pkt16([ENTRY_A], junk).slice(0, -2))).toBe(false)
    expect(same(`160d0000${zeros}`, `160d0000${junk}`)).toBe(false)
    const mixed = `161f0001${ENTRY_A}${ENTRY_B}`
    expect(same(`${mixed}${zeros}`, `${mixed}${junk}`)).toBe(false)
    // Other opcodes that merely look like a batch are untouched.
    expect(same(`96${pkt16([ENTRY_A], zeros).slice(2)}`, `96${pkt16([ENTRY_A], junk).slice(2)}`)).toBe(false)
  })

  it('0x16 through the comparator: any header or unit-entry difference diverges', () => {
    const header = JSON.stringify({ schema: 'd2oracle/1', source: 'oracle', s2c: true, s2cOutOfFrame: true })
    // Authentic real-DLL shape (`PlayerPos = 1` probe): one entry, nine zero trailing bytes.
    const dll = pkt16([ENTRY_A], '00'.repeat(9))
    const oracle = `${[
      header,
      JSON.stringify({ frame: 2, s2c: ['04'] }),
      JSON.stringify({ frame: 3, s2c: [], s2cPost: [dll] }),
    ].join('\n')}\n`
    const cap = (hex: string): string =>
      `${[
        JSON.stringify({ format: 'd2cap-v1' }),
        JSON.stringify({ t: 1080, conn: 'game', dir: 's2c', hex: '04' }),
        JSON.stringify({ t: 1120, conn: 'game', dir: 's2c', hex }),
      ].join('\n')}\n`
    expect(divergenceFrame(oracle, cap(dll), 3)).toBeNull()
    for (let b = 0; b < 13; b++) {
      expect(divergenceFrame(oracle, cap(flipByte(dll, b, 0x01)), 3), `byte ${b}`).toBe(3)
    }
    // Dropping, duplicating or re-timing the batch diverges as well.
    expect(divergenceFrame(oracle, cap('04').replace('"t":1120', '"t":1080'), 3)).toBe(3)
  })

  it('0x58: byte +6 stays strictly compared outside uiType 0x00 / 0x01 / 0x04 / 0x06 / 0x07 and on non-7-byte packets', () => {
    const MASKED = new Set([0x00, 0x01, 0x04, 0x06, 0x07])
    for (let uiType = 0; uiType < 256; uiType++) {
      const ui = uiType.toString(16).padStart(2, '0')
      const a = `58f6000000${ui}00`
      if (!MASKED.has(uiType)) {
        for (const pad of ['01', '87', '8d', 'ff']) {
          expect(same(a, `58f6000000${ui}${pad}`), `uiType 0x${ui} byte +6 = 0x${pad}`).toBe(false)
        }
      }
      // Unit id and uiType bytes are never masked, for any uiType.
      for (let byte = 0; byte < 6; byte++) {
        for (const mask of [0x01, 0x80]) {
          expect(same(a, flipByte(a, byte, mask)), `uiType 0x${ui} byte +${byte}`).toBe(false)
        }
      }
    }
    // Wrong lengths are never masked.
    expect(same('58f600000000', '58f60000008d')).toBe(false)
    expect(same('58f600000000008d', '58f6000000000000')).toBe(false)
    // Committed real-DLL instance (`a2g5-a2q2-a2q6-true-tomb-duriel-act3` F2312): semantic uiType 5.
    expect(same('58f60000000501', '58f60000000500')).toBe(false)
  })
})
