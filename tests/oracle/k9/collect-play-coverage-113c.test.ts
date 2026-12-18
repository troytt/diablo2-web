/**
 * [K9-14 / #2108] Unit tests for:
 * 1. Tier 3 INT3 play-recording coverage collector (`tools/oracle/k6/collect-play-coverage.ts`):
 *    Zero-Divergence Coupling Invariant, `--group`/`--only` filtering (rejecting diverged/blocked
 *    entries), `validateCoverageNdjson` strict header checks, deterministic gzip (`FLG=0x00, MTIME=0`),
 *    `collectPlayCoverage` end-to-end persistence & `--resume`, and `checkPlayCoverageDirectory`.
 * 2. Kernel 1.13c parity fixes unlocked by `k6-s2c` & `k6-s4` full-horizon lockstep replay:
 *    - `D2Game:0x6FC9ADF0` (`UNIT_FlushEventNotifyQueueToClient113c` `case 0x9A` 17-byte wire format)
 *    - `D2Common:0x6FD7C7C0` (`ITEMMODS_UpdateSetItemBonusStates113c` `addFunc=2, dwMask=0` keeps
 *      the item's own `state=0` magic sublist on `+0x3C` instead of tagging it `0x2000`)
 *    - `D2Game:0x6FCC19A0` (`SKILLS_ExecuteSkillDoFunc113c` does not fall back to `+0x0A/+0x0C`
 *      flag bytes when `wSrvDoFunc === 0` and `wSrvMissile < 0`)
 */
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { D2COMMON_SGPT_DATATABLES_VA_113C } from '../../../src/server/common/inline-helpers.ts'
import { ITEMMODS_UpdateSetItemBonusStates113c } from '../../../src/server/common/statlist.ts'
import { SKILLS_ExecuteSkillDoFunc113c } from '../../../src/server/game/a1c-post150-f786-f1040-113c.ts'
import { UNIT_FlushEventNotifyQueueToClient113c } from '../../../src/server/game/boot-init-gap-a-113c.ts'
import { SparseMemory113c } from '../../../src/server/mem/sparse-memory.ts'
import {
  MANIFEST_COMBINED_FUNCTION_COUNT,
  assertMultiClientBundleComplete,
  buildPlayCoverageScenarioJson,
  checkDeterministicGzipHeader,
  checkPlayCoverageDirectory,
  collectPlayCoverage,
  gzipDeterministic113c,
  isVerifiedZeroDivergenceEntry,
  parseCollectPlayCoverageCli,
  requiresOutOfFrameOracle,
  selectZeroDivergenceSources,
  validateCoverageNdjson,
  writePlayCoverageSaveFiles,
  type PlayRecordingSourceItem,
} from '../../../tools/oracle/k6/collect-play-coverage.ts'
import type { PlayRecordingBundle113c } from '../../../src/server-host/index.ts'
import type { PlayRecordingManifestEntry } from '../../../tools/oracle/play-recording-manifest.ts'

function makeEntry(overrides: Partial<PlayRecordingManifestEntry> = {}): PlayRecordingManifestEntry {
  return {
    name: 'sample-cell',
    frames: 300,
    inputs: 12,
    dllFramesCompared: 298,
    dllMatchingFrames: 298,
    dllFirstDivergence: null,
    dllFirstStateDivergence: null,
    outcome: 'zero-divergence',
    cellId: 'sample-cell',
    group: 'G1',
    frozenAt: 'deadbee@2026-01-01T00:00:00Z',
    ...overrides,
  }
}

function makeSampleCoverNdjson(toFrame: number): string {
  return [
    JSON.stringify({ k: 'hdr', from: 3, to: toFrame, entries: MANIFEST_COMBINED_FUNCTION_COUNT, hit: 2, otherThreadHits: 0 }),
    JSON.stringify({ m: 'D2Common', va: '0x6FD51000', f: 3 }),
    JSON.stringify({ m: 'D2Game', va: '0x6FC21000', f: 4 }),
    '',
  ].join('\n')
}

describe('[K9-14 / #2108] Tier 3 play-recording INT3 coverage pipeline', () => {
  it('enforces Zero-Divergence Coupling Invariant for both bot and manual manifest entries', () => {
    expect(isVerifiedZeroDivergenceEntry(makeEntry(), 'bot')).toBe(true)
    const manualClean = makeEntry()
    delete (manualClean as { outcome?: unknown }).outcome
    expect(isVerifiedZeroDivergenceEntry(manualClean, 'manual')).toBe(true)
    // Bot entries require explicit outcome === 'zero-divergence'
    expect(isVerifiedZeroDivergenceEntry(manualClean, 'bot')).toBe(false)
    // Any divergence, block, mismatch, or exception must be rejected
    expect(isVerifiedZeroDivergenceEntry(makeEntry({ outcome: 'diverged', dllFirstDivergence: 42 }), 'bot')).toBe(false)
    expect(isVerifiedZeroDivergenceEntry(makeEntry({ outcome: 'blocked', dllFramesCompared: 0, dllMatchingFrames: 0 }), 'bot')).toBe(false)
    expect(isVerifiedZeroDivergenceEntry(makeEntry({ dllFirstStateDivergence: 100 }), 'bot')).toBe(false)
    expect(isVerifiedZeroDivergenceEntry(makeEntry({ dllMatchingFrames: 297 }), 'bot')).toBe(false)
    expect(isVerifiedZeroDivergenceEntry(makeEntry({ exceptionReason: 'known', exceptionKbProof: 'kb/x.md' }), 'bot')).toBe(false)
  })

  it('filters by --group and throws when --only explicitly targets a diverged or blocked recording', () => {
    const clean: PlayRecordingSourceItem = {
      mode: 'bot',
      dir: '/tmp',
      name: 'ok-cell',
      group: 'K9-EXP',
      entry: makeEntry({ name: 'ok-cell', group: 'K9-EXP' }),
      bundlePath: '/tmp/ok-cell.d2play.json',
    }
    const diverged: PlayRecordingSourceItem = {
      mode: 'bot',
      dir: '/tmp',
      name: 'bad-cell',
      group: 'K9-EXP',
      entry: makeEntry({ name: 'bad-cell', group: 'K9-EXP', outcome: 'diverged', dllFirstDivergence: 9 }),
      bundlePath: '/tmp/bad-cell.d2play.json',
    }
    const otherGroup: PlayRecordingSourceItem = {
      mode: 'bot',
      dir: '/tmp',
      name: 'other-cell',
      group: 'G1',
      entry: makeEntry({ name: 'other-cell', group: 'G1' }),
      bundlePath: '/tmp/other-cell.d2play.json',
    }

    const res = selectZeroDivergenceSources([clean, diverged, otherGroup], { groups: ['K9-EXP'] })
    expect(res.selected.map((s) => s.name)).toEqual(['ok-cell'])
    expect(res.rejectedNonZeroDiv).toEqual(['bad-cell'])

    expect(() => selectZeroDivergenceSources([clean, diverged], { only: ['bad-cell'] })).toThrow(
      /zero-divergence/i,
    )
    expect(() => selectZeroDivergenceSources([clean], { only: ['missing-cell'] })).toThrow()
  })

  it('produces and checks deterministic PII-free gzip headers (FLG=0x00, MTIME=0, OS=0x03)', () => {
    const payload = Buffer.from(makeSampleCoverNdjson(120), 'utf8')
    const gz1 = gzipDeterministic113c(payload)
    const gz2 = gzipDeterministic113c(payload)
    expect(gz1.equals(gz2)).toBe(true)
    expect(gz1[3]).toBe(0x00)
    expect(gz1.readUInt32LE(4)).toBe(0)
    expect(gz1[9]).toBe(0x03)
    expect(checkDeterministicGzipHeader(gz1)).toBeNull()

    const badMtime = Buffer.from(gz1)
    badMtime.writeUInt32LE(1700000000, 4)
    expect(checkDeterministicGzipHeader(badMtime)).toMatch(/MTIME/)

    const badFlg = Buffer.from(gz1)
    badFlg[3] = 0x08 // FNAME
    expect(checkDeterministicGzipHeader(badFlg)).toMatch(/FLG/)
  })

  it('strictly validates cover.ndjson header, hit count, frame bounds, and otherThreadHits === 0', () => {
    const ok = validateCoverageNdjson(makeSampleCoverNdjson(300), 'ok', { from: 3, to: 300, entries: 4810 })
    expect(ok).toEqual({ from: 3, to: 300, entries: 4810, hit: 2, otherThreadHits: 0, d2CommonHits: 1, d2GameHits: 1 })

    const otherThread = makeSampleCoverNdjson(300).replace('"otherThreadHits":0', '"otherThreadHits":1')
    expect(() => validateCoverageNdjson(otherThread, 'bad-ot', { from: 3, to: 300 })).toThrow(/otherThreadHits/)

    const badEntries = makeSampleCoverNdjson(300).replace('4810', '4809')
    expect(() => validateCoverageNdjson(badEntries, 'bad-ent', { from: 3, to: 300, entries: 4810 })).toThrow(/entries/)

    const badHit = makeSampleCoverNdjson(300).replace('"hit":2', '"hit":3')
    expect(() => validateCoverageNdjson(badHit, 'bad-hit', { from: 3, to: 300 })).toThrow()

    expect(() => validateCoverageNdjson(makeSampleCoverNdjson(300), 'bad-to', { from: 3, to: 299 })).toThrow()
  })

  it('collects only zero-divergence recordings, supports --resume, and catches coupling violations in checkPlayCoverageDirectory', async () => {
    const root = mkdtempSync(join(tmpdir(), 'd2w-k9-cov-test-'))
    try {
      const manualDir = join(root, 'manual')
      const botDir = join(root, 'bot')
      const outDir = join(root, 'out')
      mkdirSync(manualDir, { recursive: true })
      mkdirSync(botDir, { recursive: true })
      mkdirSync(outDir, { recursive: true })

      writeFileSync(join(manualDir, 'manifest.json'), JSON.stringify({ recordings: [] }))
      writeFileSync(
        join(botDir, 'manifest.json'),
        JSON.stringify({
          recordings: [
            makeEntry({ name: 'good-one', cellId: 'good-one', frames: 50, dllFramesCompared: 48, dllMatchingFrames: 48 }),
            makeEntry({ name: 'div-one', cellId: 'div-one', frames: 50, outcome: 'diverged', dllFirstDivergence: 10, dllMatchingFrames: 7, dllFramesCompared: 48 }),
          ],
        }),
      )
      const minimalBundle = {
        format: 'd2play-v1',
        name: 'good-one',
        d2sBase64: Buffer.alloc(16).toString('base64'),
        d2cap: '{"k":"hdr"}\n',
        scenario: {
          name: 'good-one',
          description: 'synthetic unit test',
          seed: 1,
          save: 'good-one.d2s',
          difficulty: 0,
          playersX: 1,
          areaId: 1,
          charClass: 3,
          charName: 'TestHero',
          frames: 50,
          inputs: [],
          handshakeInputs: [],
        },
      }
      writeFileSync(join(botDir, 'good-one.d2play.json'), JSON.stringify(minimalBundle))
      writeFileSync(
        join(botDir, 'div-one.d2play.json'),
        JSON.stringify({ ...minimalBundle, name: 'div-one', scenario: { ...minimalBundle.scenario, name: 'div-one' } }),
      )

      let calls = 0
      const rep1 = await collectPlayCoverage({
        manualDir,
        botDir,
        outDir,
        concurrency: 2,
        runOracleCover: async (req) => {
          calls++
          return Buffer.from(makeSampleCoverNdjson(req.item.entry.frames), 'utf8')
        },
      })
      expect(calls).toBe(1)
      expect(rep1.selected).toBe(1)
      expect(rep1.collected).toBe(1)
      expect(rep1.unionD2CommonHits).toBe(1)
      expect(rep1.unionD2GameHits).toBe(1)
      expect(existsSync(join(outDir, 'good-one.coverage.ndjson.gz'))).toBe(true)
      expect(existsSync(join(outDir, 'div-one.coverage.ndjson.gz'))).toBe(false)

      const gzBytes = readFileSync(join(outDir, 'good-one.coverage.ndjson.gz'))
      expect(checkDeterministicGzipHeader(gzBytes)).toBeNull()
      expect(checkPlayCoverageDirectory({ manualDir, botDir, outDir }).ok).toBe(true)

      // --resume skips existing valid coverage file
      const rep2 = await collectPlayCoverage({
        manualDir,
        botDir,
        outDir,
        resume: true,
        runOracleCover: async () => {
          calls++
          return Buffer.from(makeSampleCoverNdjson(50), 'utf8')
        },
      })
      expect(calls).toBe(1)
      expect(rep2.skipped).toBe(1)

      // Planting a coverage file for a diverged recording must fail checkPlayCoverageDirectory
      writeFileSync(join(outDir, 'div-one.coverage.ndjson.gz'), gzipDeterministic113c(Buffer.from(makeSampleCoverNdjson(50))))
      const badCheck = checkPlayCoverageDirectory({ manualDir, botDir, outDir })
      expect(badCheck.ok).toBe(false)
      expect(badCheck.errors.some((e) => e.includes('div-one') && e.includes('zero-divergence'))).toBe(true)

      // Non-deterministic gzip (mtime != 0) is rejected too
      const nonDet = Buffer.from(gzipSync(Buffer.from(makeSampleCoverNdjson(50))))
      nonDet.writeUInt32LE(12345, 4)
      writeFileSync(join(outDir, 'good-one.coverage.ndjson.gz'), nonDet)
      const badGzCheck = checkPlayCoverageDirectory({ manualDir, botDir, outDir })
      expect(badGzCheck.ok).toBe(false)
      expect(badGzCheck.errors.some((e) => e.includes('MTIME'))).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('parses CLI flags cleanly', () => {
    const parsed = parseCollectPlayCoverageCli([
      '--group', 'K9-EXP,G1',
      '--only', 'a,b',
      '--concurrency', '4',
      '--resume',
      '--check',
      '--json',
    ])
    expect(parsed.groups).toEqual(['K9-EXP', 'G1'])
    expect(parsed.only).toEqual(['a', 'b'])
    expect(parsed.concurrency).toBe(4)
    expect(parsed.resume).toBe(true)
    expect(parsed.check).toBe(true)
    expect(parsed.json).toBe(true)
  })

  it('builds OOF multi-client scenario JSON, writes per-client .d2s saves, and validates d2capByClient completeness', () => {
    const c1Bytes = Buffer.from([0x55, 0xaa, 0x55, 0xaa, 0x01])
    const c2Bytes = Buffer.from([0x55, 0xaa, 0x55, 0xaa, 0x02])
    const mpBundle: PlayRecordingBundle113c = {
      format: 'd2play-v1',
      name: 'k9-mp-sample',
      d2sBase64: c1Bytes.toString('base64'),
      d2cap: '{"k":"hdr"}\n',
      d2capByClient: {
        '1': '{"k":"hdr"}\n',
        '2': '{"k":"hdr"}\n',
      },
      scenario: {
        name: 'k9-mp-sample',
        description: '2-client MP coverage scenario',
        seed: 42,
        save: 'host.d2s',
        difficulty: 0,
        playersX: 1,
        areaId: 1,
        charClass: 1,
        charName: 'MpHost',
        gameType: 2,
        frames: 250,
        clients: [
          {
            clientId: 1,
            charName: 'MpHost',
            charClass: 1,
            areaId: 1,
            joinFrame: 2,
            save: 'host.d2s',
            d2sBase64: c1Bytes.toString('base64'),
          },
          {
            clientId: 2,
            charName: 'MpGuest',
            charClass: 3,
            areaId: 1,
            joinFrame: 4,
            save: 'guest.d2s',
            d2sBase64: c2Bytes.toString('base64'),
          },
        ],
        inputs: [
          { frame: 5, queue: 1, clientId: 1, c2s: '5e0602000000' },
          { frame: 8, queue: 1, clientId: 2, c2s: '5e0801000000' },
          { frame: 10, queue: 0, clientId: 2, c2s: '6d000000000000000000000000' },
        ],
        handshakeInputs: [],
      },
    }

    const root = mkdtempSync(join(tmpdir(), 'd2w-k9-mp-cov-test-'))
    try {
      const prepared = writePlayCoverageSaveFiles(mpBundle, 'k9-mp-sample', root)
      expect(prepared.clientCount).toBe(2)
      expect(prepared.savePathsByClient).toBeDefined()
      expect(readFileSync(prepared.savePathsByClient!['1']!).equals(c1Bytes)).toBe(true)
      expect(readFileSync(prepared.savePathsByClient!['2']!).equals(c2Bytes)).toBe(true)

      const scn = buildPlayCoverageScenarioJson(mpBundle, 'k9-mp-sample', prepared.savePath, prepared.savePathsByClient)
      expect(scn['oracleS2cOutOfFrame']).toBe(true)
      expect(scn['oracleSnapshot']).toBeUndefined()
      expect(scn['oracleCover']).toEqual([3, 250])
      expect(scn['gameType']).toBe(2)
      expect(scn['save']).toBe(prepared.savePathsByClient!['1'])
      expect(scn['clients']).toEqual([
        { clientId: 1, joinFrame: 2, charName: 'MpHost', charClass: 1, save: prepared.savePathsByClient!['1'] },
        { clientId: 2, joinFrame: 4, charName: 'MpGuest', charClass: 3, save: prepared.savePathsByClient!['2'] },
      ])
      expect(scn['oracleQueue0']).toEqual([{ frame: 11, clientId: 2, c2s: '6d000000000000000000000000' }])
      expect(scn['inputs']).toEqual([
        { frame: 6, clientId: 1, c2s: '5e0602000000' },
        { frame: 9, clientId: 2, c2s: '5e0801000000' },
      ])

      // Incomplete d2capByClient fails loudly
      const missingClientCap: PlayRecordingBundle113c = {
        ...mpBundle,
        d2capByClient: { '1': '{"k":"hdr"}\n' },
      }
      expect(() => assertMultiClientBundleComplete(missingClientCap, 'k9-mp-sample')).toThrow(/clientId=2/)
      const noClientCaps: PlayRecordingBundle113c = {
        ...mpBundle,
        d2capByClient: undefined,
      }
      expect(() => assertMultiClientBundleComplete(noClientCaps, 'k9-mp-sample')).toThrow(/d2capByClient/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('routes oracleSpawnPortal/oracleSpawnMonster to the OOF binary with +1 frame shift and preserves optional oracle* directives', () => {
    const plainSp: PlayRecordingBundle113c = {
      format: 'd2play-v1',
      name: 'k9-plain-sp',
      d2sBase64: Buffer.alloc(16).toString('base64'),
      d2cap: '{"k":"hdr"}\n',
      scenario: {
        name: 'k9-plain-sp',
        description: 'plain sp',
        seed: 1,
        save: 'sp.d2s',
        difficulty: 0,
        playersX: 1,
        areaId: 1,
        charClass: 1,
        charName: 'PlainSorc',
        frames: 100,
        inputs: [],
        handshakeInputs: [],
      },
    }
    expect(requiresOutOfFrameOracle(plainSp)).toBe(false)

    const bundleWithSpawns = {
      ...plainSp,
      name: 'k9-uber-sample',
      scenario: {
        ...plainSp.scenario,
        name: 'k9-uber-sample',
        description: 'Pandemonium spawn directives + optional pass-through',
        seed: 7,
        save: 'uber.d2s',
        difficulty: 2,
        areaId: 109,
        charClass: 3,
        charName: 'UberPal',
        frames: 400,
        oracleSpawnPortal: [{ frame: 5, destLevel: 133, dx: 2, dy: 0, portalClass: 60, directCoords: 0 }],
        oracleSpawnMonster: [{ frame: 73, classId: 707, dx: 2, dy: 0, maxRadius: 4, flags: 0 }],
        oraclePlayerPosRegistry: true,
        oracleSnapshot: [2, 10],
        oracleCover: [1, 10],
      },
    } as unknown as PlayRecordingBundle113c

    expect(requiresOutOfFrameOracle(bundleWithSpawns)).toBe(true)
    expect(
      requiresOutOfFrameOracle({
        ...plainSp,
        scenario: { ...plainSp.scenario, oracleSpawnMonster: [{ frame: 10, classId: 333, dx: 2, dy: 0 }] },
      }),
    ).toBe(true)
    expect(
      requiresOutOfFrameOracle({
        ...plainSp,
        scenario: { ...plainSp.scenario, oracleSpawnPortal: [{ frame: 5, destLevel: 136 }] },
      }),
    ).toBe(true)

    const scn = buildPlayCoverageScenarioJson(bundleWithSpawns, 'k9-uber-sample', '/tmp/uber.d2s')
    // Must enable oracleS2cOutOfFrame so run-headless-oracle.sh selects d2host-113c-oof.exe + d2oracle-oof.dll
    expect(scn['oracleS2cOutOfFrame']).toBe(true)
    // Kernel frames shift +1 to DLL scenario frames via buildOracleScenarioJson
    expect(scn['oracleSpawnPortal']).toEqual([
      { frame: 6, destLevel: 133, dx: 2, dy: 0, portalClass: 60, directCoords: 0 },
    ])
    expect(scn['oracleSpawnMonster']).toEqual([
      { frame: 74, classId: 707, dx: 2, dy: 0, maxRadius: 4, flags: 0 },
    ])
    expect(scn['oraclePlayerPosRegistry']).toBe(true)
    // Managed coverage fields cannot be overridden or leaked from the source bundle
    expect(scn['oracleSnapshot']).toBeUndefined()
    expect(scn['oracleCover']).toEqual([3, 400])

    // Multi-client bundle with oracleSpawnPortal also selects OOF and shifts frames by +1
    const cBytes = Buffer.from([0x55, 0xaa, 0x55, 0xaa]).toString('base64')
    const mpWithSpawn: PlayRecordingBundle113c = {
      ...plainSp,
      name: 'k9-mp-uber',
      d2capByClient: { '1': '{"k":"hdr"}\n', '2': '{"k":"hdr"}\n' },
      scenario: {
        ...plainSp.scenario,
        name: 'k9-mp-uber',
        frames: 200,
        gameType: 2,
        clients: [
          { clientId: 1, charName: 'Host', charClass: 3, areaId: 109, joinFrame: 2, save: 'h.d2s', d2sBase64: cBytes },
          { clientId: 2, charName: 'Guest', charClass: 1, areaId: 109, joinFrame: 4, save: 'g.d2s', d2sBase64: cBytes },
        ],
        oracleSpawnPortal: [{ frame: 8, destLevel: 133, dx: 2, dy: 0, portalClass: 60, directCoords: 0 }],
      },
    }
    expect(requiresOutOfFrameOracle(mpWithSpawn)).toBe(true)
    const mpScn = buildPlayCoverageScenarioJson(mpWithSpawn, 'k9-mp-uber', '/tmp/h.d2s', {
      '1': '/tmp/h.d2s',
      '2': '/tmp/g.d2s',
    })
    expect(mpScn['oracleS2cOutOfFrame']).toBe(true)
    expect(mpScn['oracleSpawnPortal']).toEqual([
      { frame: 9, destLevel: 133, dx: 2, dy: 0, portalClass: 60, directCoords: 0 },
    ])

    // Tuple-form spawn entries on multi-client bundles shift frame[0] by +1 and enforce [3, frames]
    const mpTupleSpawn = {
      ...mpWithSpawn,
      scenario: {
        ...mpWithSpawn.scenario,
        oracleSpawnPortal: [[5, 136, 2, 0]],
      },
    } as unknown as PlayRecordingBundle113c
    const mpTupleScn = buildPlayCoverageScenarioJson(mpTupleSpawn, 'k9-mp-uber', '/tmp/h.d2s', {
      '1': '/tmp/h.d2s',
      '2': '/tmp/g.d2s',
    })
    expect(mpTupleScn['oracleSpawnPortal']).toEqual([[6, 136, 2, 0]])

    const mpTooEarlySpawn = {
      ...mpWithSpawn,
      scenario: {
        ...mpWithSpawn.scenario,
        oracleSpawnPortal: [{ frame: 1, destLevel: 136 }],
      },
    } as unknown as PlayRecordingBundle113c
    expect(() =>
      buildPlayCoverageScenarioJson(mpTooEarlySpawn, 'k9-mp-uber', '/tmp/h.d2s', {
        '1': '/tmp/h.d2s',
        '2': '/tmp/g.d2s',
      }),
    ).toThrow(RangeError)
  })

  it('hardens directory check (missing outDir, nested subdir orphan, OS!=0x03), NDJSON validation (dup VA, hit=0, float f, from<3), empty CLI flags, stale non-ZD unlink, and audit otherThreadHits!=0', async () => {
    const root = mkdtempSync(join(tmpdir(), 'd2w-k9-cov-harden-'))
    try {
      const manualDir = join(root, 'manual')
      const botDir = join(root, 'bot')
      const outDir = join(root, 'out')
      mkdirSync(manualDir, { recursive: true })
      mkdirSync(botDir, { recursive: true })
      writeFileSync(join(manualDir, 'manifest.json'), JSON.stringify({ recordings: [] }))
      writeFileSync(
        join(botDir, 'manifest.json'),
        JSON.stringify({
          recordings: [
            makeEntry({ name: 'ok-rec', cellId: 'ok-rec', frames: 40, dllFramesCompared: 38, dllMatchingFrames: 38 }),
            makeEntry({
              name: 'regressed-rec',
              cellId: 'regressed-rec',
              frames: 40,
              outcome: 'diverged',
              dllFirstDivergence: 12,
              dllFramesCompared: 38,
              dllMatchingFrames: 9,
            }),
          ],
        }),
      )

      // 1. Missing outDir fails closed
      const missingRes = checkPlayCoverageDirectory({ manualDir, botDir, outDir: join(root, 'does-not-exist') })
      expect(missingRes.ok).toBe(false)
      expect(missingRes.errors.some((e) => e.includes('does not exist'))).toBe(true)

      // 2. Non-Unix gzip OS byte (gz[9] !== 0x03) rejected
      const badOs = Buffer.from(gzipDeterministic113c(Buffer.from(makeSampleCoverNdjson(40), 'utf8')))
      badOs[9] = 0xff
      expect(checkDeterministicGzipHeader(badOs)).toMatch(/OS=0xff/)

      // 3. validateCoverageNdjson rejects hit===0, duplicate (m, va), non-integer f, and from<3
      const zeroHits = `${JSON.stringify({ k: 'hdr', from: 3, to: 40, entries: MANIFEST_COMBINED_FUNCTION_COUNT, hit: 0, otherThreadHits: 0 })}\n`
      expect(() => validateCoverageNdjson(zeroHits, 'zero-hit', { from: 3, to: 40 })).toThrow(/positive integer/)

      const dupVa = [
        JSON.stringify({ k: 'hdr', from: 3, to: 40, entries: MANIFEST_COMBINED_FUNCTION_COUNT, hit: 2, otherThreadHits: 0 }),
        JSON.stringify({ m: 'D2Game', va: '0x6FC21000', f: 3 }),
        JSON.stringify({ m: 'D2Game', va: '0x6fc21000', f: 5 }),
        '',
      ].join('\n')
      expect(() => validateCoverageNdjson(dupVa, 'dup-va', { from: 3, to: 40 })).toThrow(/duplicate/i)

      const floatFrame = [
        JSON.stringify({ k: 'hdr', from: 3, to: 40, entries: MANIFEST_COMBINED_FUNCTION_COUNT, hit: 1, otherThreadHits: 0 }),
        JSON.stringify({ m: 'D2Game', va: '0x6FC21000', f: 3.5 }),
        '',
      ].join('\n')
      expect(() => validateCoverageNdjson(floatFrame, 'float-f', { from: 3, to: 40 })).toThrow(/invalid hit frame/i)

      const preF3 = [
        JSON.stringify({ k: 'hdr', from: 2, to: 40, entries: MANIFEST_COMBINED_FUNCTION_COUNT, hit: 1, otherThreadHits: 0 }),
        JSON.stringify({ m: 'D2Game', va: '0x6FC21000', f: 2 }),
        '',
      ].join('\n')
      expect(() => validateCoverageNdjson(preF3, 'pre-f3')).toThrow(/hdr\.from=2/)

      // 4. Empty CLI values rejected
      expect(() => parseCollectPlayCoverageCli(['--out-dir', ''])).toThrow(/non-empty/)
      expect(() => parseCollectPlayCoverageCli(['--oracle-build', '   '])).toThrow(/non-empty/)

      // 5. collectPlayCoverage unlinks pre-existing stale coverage for rejectedNonZeroDiv entries
      mkdirSync(outDir, { recursive: true })
      const staleNonZdPath = join(outDir, 'regressed-rec.coverage.ndjson.gz')
      writeFileSync(staleNonZdPath, gzipDeterministic113c(Buffer.from(makeSampleCoverNdjson(40), 'utf8')))
      writeFileSync(
        join(botDir, 'ok-rec.d2play.json'),
        JSON.stringify({
          format: 'd2play-v1',
          name: 'ok-rec',
          d2sBase64: Buffer.alloc(16).toString('base64'),
          d2cap: '{"k":"hdr"}\n',
          scenario: {
            name: 'ok-rec',
            description: 'stale unlink test',
            seed: 1,
            save: 'ok-rec.d2s',
            difficulty: 0,
            playersX: 1,
            areaId: 1,
            charClass: 1,
            charName: 'OkSorc',
            frames: 40,
            inputs: [],
            handshakeInputs: [],
          },
        }),
      )
      await collectPlayCoverage({
        manualDir,
        botDir,
        outDir,
        runOracleCover: async () => Buffer.from(makeSampleCoverNdjson(40), 'utf8'),
      })
      expect(existsSync(staleNonZdPath)).toBe(false)
      expect(existsSync(join(outDir, 'ok-rec.coverage.ndjson.gz'))).toBe(true)

      // 6. Nested subdirectory coverage file is detected and rejected
      const subDir = join(outDir, 'nested')
      mkdirSync(subDir, { recursive: true })
      writeFileSync(
        join(subDir, 'ok-rec.coverage.ndjson.gz'),
        gzipDeterministic113c(Buffer.from(makeSampleCoverNdjson(40), 'utf8')),
      )
      const nestedCheck = checkPlayCoverageDirectory({ manualDir, botDir, outDir })
      expect(nestedCheck.ok).toBe(false)
      expect(nestedCheck.errors.some((e) => e.includes('nested') && e.includes('subdirectory'))).toBe(true)

      // 7. Standalone audit-dll-coverage.py rejects any .coverage.ndjson.gz with otherThreadHits != 0
      const repoRoot = resolve(import.meta.dirname, '../../..')
      const fakeRepo = join(root, 'fake-repo')
      const fakeAuditDir = join(fakeRepo, 'tools/oracle/k6')
      const fakeCgDir = join(fakeRepo, 'tools/oracle/callgraph')
      const fakeK9Dir = join(fakeRepo, 'tests/fixtures/oracle/k9-coverage')
      const fakeDocDir = join(fakeRepo, 'docs/oracle/k6-coverage')
      mkdirSync(fakeAuditDir, { recursive: true })
      mkdirSync(fakeCgDir, { recursive: true })
      mkdirSync(fakeK9Dir, { recursive: true })
      mkdirSync(fakeDocDir, { recursive: true })
      copyFileSync(join(repoRoot, 'tools/oracle/k6/audit-dll-coverage.py'), join(fakeAuditDir, 'audit-dll-coverage.py'))
      copyFileSync(join(repoRoot, 'tools/oracle/callgraph/manifest-113c.json'), join(fakeCgDir, 'manifest-113c.json'))
      writeFileSync(join(fakeDocDir, 'scenario-unreached.json'), JSON.stringify({ entries: [] }))
      const badThreadCov = [
        JSON.stringify({ k: 'hdr', from: 3, to: 10, entries: MANIFEST_COMBINED_FUNCTION_COUNT, hit: 1, otherThreadHits: 1 }),
        JSON.stringify({ m: 'D2Game', va: '0x6FC21000', f: 3 }),
        '',
      ].join('\n')
      writeFileSync(join(fakeK9Dir, 'bad-thread.coverage.ndjson.gz'), gzipDeterministic113c(Buffer.from(badThreadCov, 'utf8')))
      const auditRes = spawnSync('python3', ['-B', join(fakeAuditDir, 'audit-dll-coverage.py'), '--json'], {
        cwd: fakeRepo,
        encoding: 'utf8',
      })
      expect(auditRes.status).not.toBe(0)
      expect(auditRes.stderr).toMatch(/otherThreadHits=1/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('[K9-14 / #2108] Kernel 1.13c parity unit regressions (k6-s2c / k6-s4)', () => {
  it('D2Game:0x6FC9ADF0 case 0x9A encodes exact 17-byte triggered-skill-at-coords wire layout', () => {
    const m = new SparseMemory113c()
    const pClient = 0x100000
    const pUnit = 0x101000
    const pNode = 0x102000
    m.fill(pClient, 0x200, 0)
    m.fill(pUnit, 0x100, 0)
    m.fill(pNode, 0x20, 0)

    // Match k6s2c-act1-repair-merc-intro F521 golden: Nova (#48 = 0x30) lvl 1 at (0x161F, 0x16A2)
    m.setU32(pUnit + 0x00, 0) // UNIT_PLAYER
    m.setU32(pUnit + 0x0c, 1) // dwUnitId = 1
    m.setU32(pUnit + 0xec, pNode)
    m.setU32(pNode + 0x00, 0) // pNext
    m.setU8(pNode + 0x04, 0x9a)
    m.setU16(pNode + 0x08, 0x0030) // wSkillId
    m.setU8(pNode + 0x0a, 1) // bSkillLevel
    m.setU16(pNode + 0x0c, 0x161f) // wTargetX
    m.setU16(pNode + 0x0e, 0x16a2) // wTargetY
    m.setU8(pNode + 0x10, 0) // bExtra

    UNIT_FlushEventNotifyQueueToClient113c(m, pClient, pUnit)

    const pBufNode = m.u32(pClient + 0x1b8) >>> 0
    expect(pBufNode).not.toBe(0)
    const len = m.u32(pBufNode)
    expect(len).toBe(0x11)
    const hex = Array.from({ length: len }, (_, i) => m.u8(pBufNode + 4 + i).toString(16).padStart(2, '0')).join('')
    expect(hex).toBe('9a000100000030000000011f16a2160000')
  })

  it('D2Common:0x6FD7C7C0 addFunc=2 with dwMask=0 preserves state=0 magic sublist and deactivates state=0xA5', () => {
    const m = new SparseMemory113c()
    const sgpt = 0x200000
    const pSetItemsTbl = 0x204000
    const pItem = 0x210000
    const pItemData = 0x211000
    const pEx = 0x212000
    const pMagicSub = 0x213000
    const pSetSub = 0x214000
    m.fill(sgpt, 0x1000, 0)
    m.fill(pSetItemsTbl, 0x200, 0)
    m.fill(pItem, 0x100, 0)
    m.fill(pItemData, 0x80, 0)
    m.fill(pEx, 0x80, 0)
    m.fill(pMagicSub, 0x40, 0)
    m.fill(pSetSub, 0x40, 0)

    m.setU32(D2COMMON_SGPT_DATATABLES_VA_113C, sgpt)
    m.setU32(sgpt + 0xc18, pSetItemsTbl)
    m.setU32(sgpt + 0xc1c, 1)
    m.setU8(pSetItemsTbl + 0x87, 2) // addFunc = 2 (e.g. Arctic Furs)

    m.setU32(pItem + 0x00, 4) // UNIT_ITEM
    m.setU32(pItem + 0x0c, 16)
    m.setU32(pItem + 0x14, pItemData)
    m.setU32(pItem + 0x5c, pEx)
    m.setU32(pItemData + 0x00, 5) // ITEMQUAL_SET
    m.setU32(pItemData + 0x28, 0) // dwFileIndex = 0

    // D2StatListEx with active chain +0x3c: pSetSub (state=0xA5) -> pMagicSub (state=0)
    m.setU32(pEx + 0x08, 4)
    m.setU32(pEx + 0x0c, 16)
    m.setU32(pEx + 0x10, 0x80000000)
    m.setU32(pEx + 0x3c, pSetSub)
    m.setU32(pEx + 0x40, 0)

    m.setU32(pSetSub + 0x10, 0x40)
    m.setU32(pSetSub + 0x14, 0xa5) // STATE_ITEMSET1
    m.setU32(pSetSub + 0x2c, pMagicSub)
    m.setU32(pSetSub + 0x34, pEx)

    m.setU32(pMagicSub + 0x10, 0x40)
    m.setU32(pMagicSub + 0x14, 0) // item's own magic stats
    m.setU32(pMagicSub + 0x30, pSetSub)
    m.setU32(pMagicSub + 0x34, pEx)

    const ok = ITEMMODS_UpdateSetItemBonusStates113c(m, pItem, 0)
    expect(ok).toBe(1)
    // state=0 magic sublist MUST remain active on +0x3C without 0x2000!
    expect(m.u32(pMagicSub + 0x10) & 0x2000).toBe(0)
    expect(m.u32(pEx + 0x3c) >>> 0).toBe(pMagicSub)
    // state=0xA5 partial set bonus sublist MUST be deactivated with 0x2000 on +0x40!
    expect(m.u32(pSetSub + 0x10) & 0x2000).toBe(0x2000)
    expect(m.u32(pEx + 0x40) >>> 0).toBe(pSetSub)
  })

  it('D2Game:0x6FCC19A0 does not fall back to Skills.txt +0x0A/+0x0C flag bytes when wSrvDoFunc=0', () => {
    const m = new SparseMemory113c()
    const sgpt = 0x300000
    const pSkillsTbl = 0x304000
    const pGame = 0x310000
    const pUnit = 0x312000
    const pPath = 0x313000
    const pRoom = 0x314000
    const pInfo = 0x315000
    const pSkill = 0x316000
    m.fill(sgpt, 0x1000, 0)
    m.fill(pSkillsTbl, 0x300, 0)
    m.fill(pGame, 0x200, 0)
    m.fill(pUnit, 0x100, 0)
    m.fill(pPath, 0x80, 0)
    m.fill(pRoom, 0x80, 0)
    m.fill(pInfo, 0x40, 0)
    m.fill(pSkill, 0x40, 0)

    // Bind sgptDataTables for D2Common + D2Game IAT slot
    m.setU32(D2COMMON_SGPT_DATATABLES_VA_113C, sgpt)
    m.setU32(0x6fd1829c, 0x300ff0)
    m.setU32(0x300ff0, sgpt)
    m.setU32(sgpt + 0xb98, pSkillsTbl)
    m.setU32(sgpt + 0xba0, 1)

    // Skills.txt record 0: inTown=1 (+0x05 & 1), flag bytes +0x0A=5, +0x0C=5, wSrvDoFunc=0, wSrvMissile=-1
    m.setU8(pSkillsTbl + 0x05, 0x01)
    m.setU16(pSkillsTbl + 0x0a, 5)
    m.setU16(pSkillsTbl + 0x0c, 5)
    m.setU16(pSkillsTbl + 0x2e, 0)
    m.setU16(pSkillsTbl + 0x46, 0xffff)

    m.setU32(pUnit + 0x00, 0)
    m.setU32(pUnit + 0x2c, pPath)
    m.setU32(pUnit + 0xa8, pInfo)
    m.setU32(pPath + 0x1c, pRoom)
    m.setU32(pInfo + 0x0c, pSkill)
    m.setU32(pSkill + 0x00, pSkillsTbl)

    let dispatchedIdx: number | null = null
    const rc = SKILLS_ExecuteSkillDoFunc113c(
      m,
      pUnit,
      pGame,
      0,
      1,
      0,
      1,
      1,
      (doIdx) => {
        dispatchedIdx = doIdx
        return 1
      },
    )
    expect(dispatchedIdx).toBeNull()
    expect(rc).toBe(0)
  })
})
