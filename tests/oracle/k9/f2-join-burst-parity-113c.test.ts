/**
 * `#2097` `[K9-3]` Frame-2 join-burst S2C parity, pre-`0x03` `0x9C`/`0x9D` item-stream order,
 * and player init fields `+0x48` (`dwFrameCountPrecise`), `+0x4C` (`wAnimSpeed`), `+0xC8` (`dwFlags2`).
 *
 * Binary provenance: `kb/engine/d2game-frame2-join-burst-113c.md` (`D2Game.dll` `0x6FC4D9B0`,
 * `0x6FC4C120`, `0x6FC6BCC0`, `0x6FC6B500`, `0x6FC6B400`, `0x6FC988B0`, `0x6FCF51A0`,
 * `0x6FD01D90`, `0x6FD00860`, `D2Common.dll` `0x6FD835F0`, `0x6FD80DC0`).
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync, gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import { parseD2CapJsonl } from '../../../src/netproto/index.ts'
import {
  LocalKernelD2gsAdapter113c,
  PlayRecorder113c,
  exportPlayRecording113c,
  parsePlayRecordingBundle113c,
  playRecordingBase64ToBytes,
} from '../../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'
import {
  PLAY_RECORDING_JOIN_DLL_FRAME,
  compareOracleWithRecording,
  importPlayRecording,
} from '../../../tools/oracle/import-play-recording.ts'
import { readGzipBufferSync } from '../../../tools/oracle/lib/ndjson-gzip-lines.ts'
import {
  BOT_PLAY_RECORDINGS_DIR,
  MANUAL_PLAY_RECORDINGS_DIR,
  readPlayRecordingManifest,
} from '../../../tools/oracle/play-recording-manifest.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const PLAY_FIXTURES_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/play')
const NETPROTO_CAPTURE_PATH = resolve(
  REPO_ROOT,
  'tests/fixtures/netproto/02-d2gs-town-walk-chat.d2cap',
)
const TILES_PACK_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')

let cachedResolver: ReturnType<typeof createAreaBootstrapResolver> | null = null
async function getResolver(): Promise<ReturnType<typeof createAreaBootstrapResolver>> {
  if (cachedResolver === null) {
    const mapService = await loadMapServiceFromDir(TILES_PACK_DIR)
    expect(mapService.getDrlgBundleData()).not.toBeNull()
    cachedResolver = createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))
  }
  return cachedResolver
}

function readBundleD2s(path: string): Uint8Array {
  const bundle = parsePlayRecordingBundle113c(JSON.parse(readFileSync(path, 'utf8')))
  return playRecordingBase64ToBytes(bundle.d2sBase64)
}

function rewriteD2sExpansionFlag(d2s: Uint8Array, expansion: boolean): Uint8Array {
  const copy = new Uint8Array(d2s)
  // `.d2s` header offset `0x24` is `statusFlags`: bit `0x20` marks Expansion (`LoD`).
  copy[0x24] = expansion ? (copy[0x24]! | 0x20) : (copy[0x24]! & ~0x20)
  // Recompute v96 `.d2s` checksum at offset `0x0C` (roll-left-1 + byte).
  copy[0x0c] = 0
  copy[0x0d] = 0
  copy[0x0e] = 0
  copy[0x0f] = 0
  let sum = 0
  for (let i = 0; i < copy.length; i++) {
    sum = (((sum << 1) | (sum >>> 31)) + copy[i]!) >>> 0
  }
  new DataView(copy.buffer, copy.byteOffset, copy.byteLength).setUint32(0x0c, sum, true)
  return copy
}

describe('[K9-3] #2097 Frame-2 join-burst parity, 0x9C/0x9D order & player init fields', () => {
  it('initializes player +0x48 (dwFrameCountPrecise), +0x4C (wAnimSpeed) and +0xC8 (dwFlags2 Classic vs Expansion)', async () => {
    const resolveAreaBootstrap = await getResolver()

    // 1. Paladin from `play-town-walk` (Expansion): `+0x48 = 0x1000`, `+0x4C = 0x80`, `+0xC8 = 0x06000002`.
    const townWalkD2s = readBundleD2s(resolve(PLAY_FIXTURES_DIR, 'play-town-walk.d2play.json'))
    const expAdapter = new LocalKernelD2gsAdapter113c({
      d2s: townWalkD2s,
      mapSeed: 0x12345678,
      resolveAreaBootstrap,
    })
    const pExpPlayer = expAdapter.handle.getPlayerPtr()
    expect(pExpPlayer).not.toBe(0)
    expect(expAdapter.bridge.m.u32((pExpPlayer + 0x48) >>> 0)).toBe(0x1000)
    expect(expAdapter.bridge.m.u32((pExpPlayer + 0x4c) >>> 0)).toBe(0x80)
    expect(expAdapter.bridge.m.u32((pExpPlayer + 0xc8) >>> 0)).toBe(0x06000002)
    expAdapter.leave()

    // 2. Classic (`bExpansion == 0`) clears bit `0x02000000`, leaving `+0xC8 = 0x04000002`.
    const classicD2s = rewriteD2sExpansionFlag(townWalkD2s, false)
    const clsAdapter = new LocalKernelD2gsAdapter113c({
      d2s: classicD2s,
      mapSeed: 0x12345678,
      resolveAreaBootstrap,
    })
    const pClsPlayer = clsAdapter.handle.getPlayerPtr()
    expect(pClsPlayer).not.toBe(0)
    expect(clsAdapter.bridge.m.u32((pClsPlayer + 0x48) >>> 0)).toBe(0x1000)
    expect(clsAdapter.bridge.m.u32((pClsPlayer + 0x4c) >>> 0)).toBe(0x80)
    expect(clsAdapter.bridge.m.u32((pClsPlayer + 0xc8) >>> 0)).toBe(0x04000002)
    clsAdapter.leave()

    // 3. Class-specific `AnimData.d2` lookup (never hardcoded to Paladin `0x1000`/`0x80`):
    //    unarmed Druid (class 5) = `(0x0A00, 0x60)`, unarmed Assassin (class 6) = `(0x0C00, 0x40)`.
    const expectedByClass: ReadonlyArray<{
      readonly classId: 0 | 1 | 2 | 3 | 4 | 5 | 6
      readonly frameCountPrecise: number
      readonly animSpeed: number
    }> = [
      { classId: 0, frameCountPrecise: 0x1000, animSpeed: 0x50 },
      { classId: 1, frameCountPrecise: 0x1000, animSpeed: 0x50 },
      { classId: 2, frameCountPrecise: 0x1000, animSpeed: 0x50 },
      { classId: 3, frameCountPrecise: 0x1000, animSpeed: 0x80 },
      { classId: 4, frameCountPrecise: 0x1000, animSpeed: 0x50 },
      { classId: 5, frameCountPrecise: 0x0a00, animSpeed: 0x60 },
      { classId: 6, frameCountPrecise: 0x0c00, animSpeed: 0x40 },
    ]
    for (const { classId, frameCountPrecise, animSpeed } of expectedByClass) {
      const a = new LocalKernelD2gsAdapter113c({
        charName: `Cls${classId}`,
        classId,
        mapSeed: 0x12345678,
        resolveAreaBootstrap,
      })
      const p = a.handle.getPlayerPtr()
      expect(a.bridge.m.u32((p + 0x48) >>> 0), `class ${classId} +0x48`).toBe(frameCountPrecise)
      expect(a.bridge.m.u32((p + 0x4c) >>> 0), `class ${classId} +0x4C`).toBe(animSpeed)
      expect(a.bridge.m.u32((p + 0xc8) >>> 0), `class ${classId} +0xC8`).toBe(0x06000002)
      a.leave()
    }
  })

  it('streams owned 0x9C/0x9D items, 0x94, 0x7B, and 0x23 strictly BEFORE 0x03/0x53/0x07/0x15 (matching 02-d2gs-town-walk-chat.d2cap)', async () => {
    // 1. Verify the real D2GS capture baseline itself obeys the order.
    const realCap = parseD2CapJsonl(readFileSync(NETPROTO_CAPTURE_PATH, 'utf8'))
    const realOps = realCap.records
      .filter((r) => r.conn === 'game' && r.dir === 's2c')
      .map((r) => r.hex.slice(0, 2).toLowerCase())
    const realFirst03 = realOps.indexOf('03')
    expect(realFirst03).toBeGreaterThan(0)
    expect(realOps.slice(0, realFirst03).some((op) => op === '9c' || op === '9d')).toBe(true)
    expect(realOps.slice(0, realFirst03)).toContain('94')
    expect(realOps.slice(0, realFirst03)).toContain('23')

    // 2. Verify TS kernel join burst on `play-town-walk` obeys the exact same pre-`0x03` order.
    const resolveAreaBootstrap = await getResolver()
    const d2s = readBundleD2s(resolve(PLAY_FIXTURES_DIR, 'play-town-walk.d2play.json'))
    const adapter = new LocalKernelD2gsAdapter113c({
      d2s,
      mapSeed: 0x12345678,
      playRecorder: new PlayRecorder113c(),
      resolveAreaBootstrap,
    })
    const exported = exportPlayRecording113c(adapter, { name: 'join-order-check' })
    adapter.leave()

    const cap = parseD2CapJsonl(exported.d2cap)
    const joinOps = cap.records
      .filter((r) => r.conn === 'game' && r.dir === 's2c' && r.t === 1000 + 40 * PLAY_RECORDING_JOIN_DLL_FRAME)
      .map((r) => r.hex.slice(0, 2).toLowerCase())

    const idx03 = joinOps.indexOf('03')
    const idx53 = joinOps.indexOf('53')
    const idx07 = joinOps.indexOf('07')
    const idx15 = joinOps.indexOf('15')
    const idx04 = joinOps.indexOf('04')
    expect(idx03).toBeGreaterThan(0)
    expect(idx53).toBe(idx03 + 1)
    expect(idx07).toBeGreaterThan(idx53)
    expect(idx15).toBeGreaterThan(idx07)
    expect(idx04).toBeGreaterThan(idx15)

    // Authentic Step-11 pre-`0x03` order (`D2Game:0x6FC6BCC0`, closed in `#2111`):
    // `0x59(0,0)` (no `0x75`) -> `0xAA` -> `0x76` -> `0x94` -> item load (`0x22`) -> quests
    // (`0x5E`/`0x28`/`0x29`) -> `0x0B` -> `0x5F` -> 1st copy-list stats -> `0x9C`/`0x9D` ->
    // `0x23`×2 -> 2nd copy-list stats -> `0x95` -> `0x03`/`0x53` -> `0x07`×N -> `0x15` -> `0x7E`.
    const before03 = joinOps.slice(0, idx03)
    const idx59 = before03.indexOf('59')
    const idxAa = before03.indexOf('aa')
    const idx76 = before03.indexOf('76')
    const idx94 = before03.indexOf('94')
    const idx22 = before03.indexOf('22')
    const idx29 = before03.indexOf('29')
    const idx0b = before03.indexOf('0b')
    const idx5f = before03.indexOf('5f')
    const firstItemIdx = before03.findIndex((op) => op === '9c' || op === '9d')
    const lastItemIdx = Math.max(before03.lastIndexOf('9c'), before03.lastIndexOf('9d'))
    const first23Idx = before03.indexOf('23')
    const last23Idx = before03.lastIndexOf('23')
    expect(before03).not.toContain('75')
    expect(idx59).toBeGreaterThanOrEqual(0)
    expect(idxAa).toBe(idx59 + 1)
    expect(idx76).toBe(idxAa + 1)
    expect(idx94).toBe(idx76 + 1)
    expect(idx22).toBeGreaterThan(idx94)
    expect(idx29).toBeGreaterThan(idx22)
    expect(idx0b).toBe(idx29 + 1)
    expect(idx5f).toBe(idx0b + 1)
    expect(firstItemIdx).toBeGreaterThan(idx5f)
    expect(first23Idx).toBeGreaterThan(lastItemIdx)
    expect(last23Idx).toBe(first23Idx + 1)
    expect(joinOps[idx15 + 1]).toBe('7e')

    // Authentic Frame-2 `0x6FC4D9B0` tail: 1st `0x48` -> `0x04` -> 2nd `0x48` -> `0x5B` -> `0x65` -> `0x8D` -> `0x5A`.
    expect(joinOps[idx04 - 1]).toBe('48')
    expect(joinOps.slice(idx04, idx04 + 6)).toEqual(['04', '48', '5b', '65', '8d', '5a'])
  })

  it('passes strict F2 zero-missing and exact contiguous suffix match across ALL committed recordings (play-town-walk + manual + bot)', () => {
    const manualManifest = readPlayRecordingManifest(MANUAL_PLAY_RECORDINGS_DIR)
    const botManifest = readPlayRecordingManifest(BOT_PLAY_RECORDINGS_DIR)

    const targets: Array<{ readonly name: string; readonly dir: string }> = [
      { name: 'play-town-walk', dir: PLAY_FIXTURES_DIR },
      ...manualManifest.recordings
        .filter((e) => e.outcome !== 'blocked')
        .map((e) => ({ name: e.name, dir: MANUAL_PLAY_RECORDINGS_DIR })),
      ...botManifest.recordings
        .filter((e) => e.outcome !== 'blocked')
        .map((e) => ({ name: e.name, dir: BOT_PLAY_RECORDINGS_DIR })),
    ]
    expect(targets.length).toBeGreaterThanOrEqual(153)

    let totalF2Packets = 0
    for (const target of targets) {
      const bundle = parsePlayRecordingBundle113c(
        JSON.parse(readFileSync(join(target.dir, `${target.name}.d2play.json`), 'utf8')),
      )
      const oracleBuf = readGzipBufferSync(
        join(target.dir, `${target.name}.dll-trace.ndjson.gz`),
      )
      const report = compareOracleWithRecording(oracleBuf, bundle.d2cap, bundle.scenario.frames)
      expect(report.firstDivergence, `${target.name} F3+ divergence`).toBeNull()
      expect(report.joinOraclePackets, `${target.name} F2 packet count`).toBeGreaterThan(0)
      expect(
        report.joinOraclePacketsMissingFromRecording,
        `${target.name} F2 missing packets: ${report.joinOracleMissingPackets.join(', ')}`,
      ).toBe(0)
      expect(
        report.joinOracleOrderMatches,
        `${target.name} F2 order mismatch: ${JSON.stringify(report.joinFirstOrderMismatch)}`,
      ).toBe(true)
      expect(report.joinFirstOrderMismatch, `${target.name} F2 mismatch detail`).toBeNull()
      expect(
        report.joinPreMatches,
        `${target.name} Step-11 s2cPre mismatch: ${String(report.joinPreMismatch)}`,
      ).toBe(true)
      expect(report.joinPreMismatch, `${target.name} Step-11 s2cPre mismatch detail`).toBeNull()
      totalF2Packets += report.joinOraclePackets
    }
    expect(totalF2Packets).toBeGreaterThan(8000)
  }, 180_000)

  it('strict F2 exact-suffix gate rejects dropped, swapped, duplicated, interleaved, trailing, and pre-0x03-shadowed F2 packets', async () => {
    const bundlePath = resolve(PLAY_FIXTURES_DIR, 'play-town-walk.d2play.json')
    const tracePath = resolve(PLAY_FIXTURES_DIR, 'play-town-walk.dll-trace.ndjson.gz')
    const bundle = parsePlayRecordingBundle113c(JSON.parse(readFileSync(bundlePath, 'utf8')))
    const oracleText = gunzipSync(readFileSync(tracePath)).toString('utf8')

    // Baseline passes cleanly.
    const clean = compareOracleWithRecording(oracleText, bundle.d2cap, bundle.scenario.frames)
    expect(clean.joinOraclePacketsMissingFromRecording).toBe(0)
    expect(clean.joinOracleOrderMatches).toBe(true)
    expect(clean.joinFirstOrderMismatch).toBeNull()

    const lines = bundle.d2cap.trimEnd().split('\n')
    const idx03 = lines.findIndex((l) => l.includes('"t":1080') && l.includes('"hex":"03'))
    const idx04 = lines.findIndex((l) => l.includes('"t":1080') && l.includes('"hex":"04"'))
    const idx5b = lines.findIndex((l) => l.includes('"t":1080') && l.includes('"hex":"5b'))
    const idx65 = lines.findIndex((l) => l.includes('"t":1080') && l.includes('"hex":"65'))
    const idx5a = lines.findIndex((l) => l.includes('"t":1080') && l.includes('"hex":"5a'))
    expect(idx03).toBeGreaterThan(0)
    expect(idx04).toBeGreaterThan(idx03)
    expect(idx5b).toBeGreaterThan(idx04)
    expect(idx65).toBe(idx5b + 1)
    expect(idx5a).toBeGreaterThan(idx65)

    // Locate the exact start of the F2 `joinOracle` suffix in `lines` (`idx5a - (joinOraclePackets - 1)`).
    const oracleLines = oracleText.split('\n')
    const f2LineIdx = oracleLines.findIndex((l) => l.includes('"frame":2,'))
    expect(f2LineIdx).toBeGreaterThan(0)
    const f2Row = JSON.parse(oracleLines[f2LineIdx]!) as { frame: number; s2c: string[] }
    const f2FirstHex = f2Row.s2c[0]!.toLowerCase()
    const f2SecondHex = f2Row.s2c[1]!.toLowerCase()
    expect(f2FirstHex).not.toBe(f2SecondHex)
    const idxF2First = lines.findIndex((l, i) => i > idx03 && l.includes('"t":1080') && l.includes(`"hex":"${f2FirstHex}"`))
    expect(idxF2First).toBeGreaterThan(idx03)
    expect(lines[idxF2First + 1]).toContain(`"hex":"${f2SecondHex}"`)

    // Tamper 1: Drop one F2 packet (`0x65`) -> missing = 1, exact-suffix fails.
    const droppedD2cap = lines.filter((_, i) => i !== idx65).join('\n') + '\n'
    const droppedCmp = compareOracleWithRecording(oracleText, droppedD2cap, bundle.scenario.frames)
    expect(droppedCmp.firstDivergence).toBeNull()
    expect(droppedCmp.joinOraclePacketsMissingFromRecording).toBe(1)
    expect(droppedCmp.joinOracleMissingPackets[0]?.slice(0, 2)).toBe('65')
    expect(droppedCmp.joinOracleOrderMatches).toBe(false)
    expect(droppedCmp.joinFirstOrderMismatch).not.toBeNull()

    // Tamper 2: Swap adjacent F2 packets (`0x5B` <-> `0x65`) -> multiset missing = 0, exact-suffix fails at `0x5B`.
    const swappedLines = [...lines]
    swappedLines[idx5b] = lines[idx65]!
    swappedLines[idx65] = lines[idx5b]!
    const swappedCmp = compareOracleWithRecording(
      oracleText,
      swappedLines.join('\n') + '\n',
      bundle.scenario.frames,
    )
    expect(swappedCmp.firstDivergence).toBeNull()
    expect(swappedCmp.joinOraclePacketsMissingFromRecording).toBe(0)
    expect(swappedCmp.joinOracleOrderMatches).toBe(false)
    expect(swappedCmp.joinFirstOrderMismatch?.expectedHex.slice(0, 2)).toBe('5b')
    expect(swappedCmp.joinFirstOrderMismatch?.actualHex?.slice(0, 2)).toBe('65')

    // Tamper 3 (Bypass 1): Duplicated F2 packet (`3× 0x48` after `0x04`) -> multiset missing = 0, exact-suffix fails.
    const dup48Lines = [...lines]
    dup48Lines.splice(idx04 + 1, 0, lines[idx04 + 1]!)
    const dup48Cmp = compareOracleWithRecording(
      oracleText,
      dup48Lines.join('\n') + '\n',
      bundle.scenario.frames,
    )
    expect(dup48Cmp.firstDivergence).toBeNull()
    expect(dup48Cmp.joinOraclePacketsMissingFromRecording).toBe(0)
    expect(dup48Cmp.joinOracleOrderMatches).toBe(false)
    expect(dup48Cmp.joinFirstOrderMismatch).not.toBeNull()

    // Tamper 4 (Bypass 2): Spurious packet interleaved inside F2 (`1d0400` between `0x5B` and `0x65`).
    const interleavedLines = [...lines]
    interleavedLines.splice(
      idx65,
      0,
      '{"t":1080,"conn":"game","dir":"s2c","hex":"1d0400"}',
    )
    const interleavedCmp = compareOracleWithRecording(
      oracleText,
      interleavedLines.join('\n') + '\n',
      bundle.scenario.frames,
    )
    expect(interleavedCmp.firstDivergence).toBeNull()
    expect(interleavedCmp.joinOraclePacketsMissingFromRecording).toBe(0)
    expect(interleavedCmp.joinOracleOrderMatches).toBe(false)
    expect(interleavedCmp.joinFirstOrderMismatch).not.toBeNull()

    // Tamper 5 (Bypass 3): Trailing extra packet appended after `0x5A`.
    const trailingLines = [...lines]
    trailingLines.splice(
      idx5a + 1,
      0,
      '{"t":1080,"conn":"game","dir":"s2c","hex":"1d0400"}',
    )
    const trailingCmp = compareOracleWithRecording(
      oracleText,
      trailingLines.join('\n') + '\n',
      bundle.scenario.frames,
    )
    expect(trailingCmp.firstDivergence).toBeNull()
    expect(trailingCmp.joinOraclePacketsMissingFromRecording).toBe(0)
    expect(trailingCmp.joinOracleOrderMatches).toBe(false)
    expect(trailingCmp.joinFirstOrderMismatch).not.toBeNull()

    // Tamper 6 (Bypass 4): Shadowed swap (`joinOracle[0] <-> joinOracle[1]`) with an earlier
    // pre-`0x03` copy of `joinOracle[0]` (which fooled a greedy subsequence scan!).
    const shadowedLines = [...lines]
    shadowedLines[idxF2First] = lines[idxF2First + 1]!
    shadowedLines[idxF2First + 1] = lines[idxF2First]!
    shadowedLines.splice(
      idx03,
      0,
      `{"t":1080,"conn":"game","dir":"s2c","hex":"${f2FirstHex}"}`,
    )
    const shadowedCmp = compareOracleWithRecording(
      oracleText,
      shadowedLines.join('\n') + '\n',
      bundle.scenario.frames,
    )
    expect(shadowedCmp.firstDivergence).toBeNull()
    expect(shadowedCmp.joinOraclePacketsMissingFromRecording).toBe(0)
    expect(shadowedCmp.joinOracleOrderMatches).toBe(false)
    expect(shadowedCmp.joinFirstOrderMismatch?.oracleIndex).toBe(0)
    expect(shadowedCmp.joinFirstOrderMismatch?.expectedHex).toBe(f2FirstHex)
    expect(shadowedCmp.joinFirstOrderMismatch?.actualHex).toBe(f2SecondHex)

    // Verify `importPlayRecording` enforces the strict F2 exact-suffix gate end-to-end (TS replay
    // matches `bundle.d2cap`, while Frame 2 of the temporary oracle trace diverges in all 6 ways).
    const tmpDir = mkdtempSync(join(tmpdir(), 'k9-f2-gate-'))
    try {
      const cleanBundlePath = join(tmpDir, 'play-town-walk.d2play.json')
      writeFileSync(cleanBundlePath, JSON.stringify(bundle))

      const runImportWithOracleF2 = async (tag: string, mutatedS2c: readonly string[]): Promise<void> => {
        const mutatedLines = [...oracleLines]
        mutatedLines[f2LineIdx] = JSON.stringify({ ...f2Row, s2c: mutatedS2c })
        writeFileSync(
          join(tmpDir, 'play-town-walk.dll-trace.ndjson.gz'),
          gzipSync(Buffer.from(mutatedLines.join('\n'), 'utf8')),
        )
        await importPlayRecording({
          bundlePath: cleanBundlePath,
          name: 'play-town-walk',
          outDir: join(tmpDir, `out-${tag}`),
          manifestDir: tmpDir,
          verifyTs: false,
        })
      }

      // 1. Missing F2 packet (`oracle` has an extra `0x65` missing from recording).
      await expect(
        runImportWithOracleF2('missing', [...f2Row.s2c, '65010000000000']),
      ).rejects.toThrow(/Real DLL F2 join burst diverged: missing=1\//)

      // 2. Swapped `0x5B` <-> `0x65` (`missing=0`, exact-suffix fails).
      const o5b = f2Row.s2c.findIndex((h) => h.startsWith('5b'))
      const o65 = f2Row.s2c.findIndex((h) => h.startsWith('65'))
      const s2cSwapped = [...f2Row.s2c]
      s2cSwapped[o5b] = f2Row.s2c[o65]!
      s2cSwapped[o65] = f2Row.s2c[o5b]!
      await expect(
        runImportWithOracleF2('swapped', s2cSwapped),
      ).rejects.toThrow(/Real DLL F2 join burst diverged: missing=0\/.*suffix mismatch/)

      // 3. Duplicated F2 packet in recording (oracle expects 1× `0x48` instead of 2× `0x48`).
      const o48 = f2Row.s2c.findIndex((h) => h.startsWith('48'))
      expect(o48).toBeGreaterThan(0)
      await expect(
        runImportWithOracleF2('dup48', f2Row.s2c.filter((_, i) => i !== o48)),
      ).rejects.toThrow(/Real DLL F2 join burst diverged: missing=0\/.*suffix mismatch/)

      // 4. Interleaved packet in recording (oracle omits `0x65` between `0x5B` and `0x8D`).
      await expect(
        runImportWithOracleF2('interleaved', f2Row.s2c.filter((_, i) => i !== o65)),
      ).rejects.toThrow(/Real DLL F2 join burst diverged: missing=0\/.*suffix mismatch/)

      // 5. Trailing extra packet in recording (oracle ends at `0x8D`, recording has extra `0x5A`).
      await expect(
        runImportWithOracleF2('trailing', f2Row.s2c.slice(0, -1)),
      ).rejects.toThrow(/Real DLL F2 join burst diverged: missing=0\/.*suffix mismatch/)

      // 6. Shadowed swap at head of F2 (`s2c[0] <-> s2c[1]`).
      const s2cHeadSwapped = [...f2Row.s2c]
      s2cHeadSwapped[0] = f2Row.s2c[1]!
      s2cHeadSwapped[1] = f2Row.s2c[0]!
      await expect(
        runImportWithOracleF2('shadowed-swap', s2cHeadSwapped),
      ).rejects.toThrow(/Real DLL F2 join burst diverged: missing=0\/.*suffix mismatch at oracle\[0\]/)
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
