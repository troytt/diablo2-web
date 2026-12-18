/**
 * `#2053`: Unit and lifecycle tests for parameterized play-recording manifests,
 * strict schema validation, atomic upsert, null-safe divergence ratchets,
 * `import-play-recording.ts` (`--bot` / `--manifest-dir`), and
 * `rerecord-play-recordings.ts` (`--bot` / `--dir`, dual S2C + unit-state ratchets, blocked skip).
 */

import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync, gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import { parsePlayRecordingBundle113c } from '../../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'
import {
  PLAY_RECORDING_FIRST_LOCKSTEP_FRAME,
  importPlayRecording,
  parseImportPlayRecordingCli,
} from '../../../tools/oracle/import-play-recording.ts'
import {
  BOT_PLAY_RECORDINGS_DIR,
  MANUAL_PLAY_RECORDINGS_DIR,
  PLAY_RECORDING_MANIFEST_FILENAME,
  assertDocumentedExceptionsProven,
  auditPlayRecordingDirectory,
  computePlayRecordingOutcome,
  hasDivergenceRegressed,
  isDocumentedExceptionEntry,
  listDocumentedExceptionProblems,
  readPlayRecordingManifest,
  resolvePlayRecordingDir,
  upsertPlayRecordingManifestEntry,
  validatePlayRecordingManifest,
  validatePlayRecordingManifestEntry,
  writePlayRecordingManifestAtomic,
  type PlayRecordingManifestEntry,
} from '../../../tools/oracle/play-recording-manifest.ts'
import {
  parseRerecordPlayRecordingsCli,
  rerecordPlayRecordings,
} from '../../../tools/oracle/rerecord-play-recordings.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const PLAY_FIXTURES_ROOT = resolve(REPO_ROOT, 'tests/fixtures/oracle/play')
const TILES_PACK_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')

function makeValidBotZeroEntry(
  overrides: Partial<PlayRecordingManifestEntry> = {},
): PlayRecordingManifestEntry {
  return {
    name: 'g1-a1q1-den-of-evil',
    frames: 601,
    inputs: 7,
    dllFramesCompared: 599,
    dllMatchingFrames: 599,
    dllFirstDivergence: null,
    dllFirstStateDivergence: null,
    outcome: 'zero-divergence',
    cellId: 'g1-a1q1-den-of-evil',
    group: 'G1',
    frozenAt: '2026-12-06T00:00:00Z',
    ...overrides,
  }
}

function makeValidManualEntry(
  overrides: Partial<PlayRecordingManifestEntry> = {},
): PlayRecordingManifestEntry {
  return {
    name: 'manual-sample',
    issue: 2038,
    frames: 100,
    inputs: 5,
    dllFramesCompared: 98,
    dllMatchingFrames: 98,
    dllFirstDivergence: null,
    dllFirstStateDivergence: null,
    ...overrides,
  }
}

describe('[#2053] hasDivergenceRegressed null-safe truth table', () => {
  const cases: readonly {
    readonly prev: number | null
    readonly curr: number | null
    readonly expected: boolean
    readonly desc: string
  }[] = [
    { prev: null, curr: null, expected: false, desc: 'null -> null (remains zero divergence)' },
    { prev: null, curr: 0, expected: true, desc: 'null -> 0 (regressed from lockstep, avoids 0>=null bug)' },
    { prev: null, curr: 3, expected: true, desc: 'null -> F3 (regressed from lockstep)' },
    { prev: null, curr: 100, expected: true, desc: 'null -> F100 (avoids JS 100>=null coercion trap)' },
    { prev: 100, curr: null, expected: false, desc: 'F100 -> null (fixed to zero divergence)' },
    { prev: 100, curr: 100, expected: false, desc: 'F100 -> F100 (unchanged)' },
    { prev: 100, curr: 101, expected: false, desc: 'F100 -> F101 (improved, diverged later)' },
    { prev: 100, curr: 99, expected: true, desc: 'F100 -> F99 (regressed, diverged earlier)' },
    { prev: 100, curr: 0, expected: true, desc: 'F100 -> F0 (regressed to frame 0)' },
    { prev: 0, curr: 0, expected: false, desc: 'F0 -> F0 (unchanged)' },
    { prev: 0, curr: 5, expected: false, desc: 'F0 -> F5 (improved)' },
    { prev: 0, curr: null, expected: false, desc: 'F0 -> null (fixed)' },
  ]

  for (const tc of cases) {
    it(tc.desc, () => {
      expect(hasDivergenceRegressed(tc.prev, tc.curr)).toBe(tc.expected)
    })
  }

  it('rejects negative or non-integer frame arguments explicitly', () => {
    expect(() => hasDivergenceRegressed(-1, null)).toThrow(/Invalid previous divergence frame/)
    expect(() => hasDivergenceRegressed(null, -1)).toThrow(/Invalid current divergence frame/)
    expect(() => hasDivergenceRegressed(1.5, 2)).toThrow(/Invalid previous divergence frame/)
    expect(() => hasDivergenceRegressed(10, Number.NaN)).toThrow(/Invalid current divergence frame/)
  })

  it('evaluates S2C packet and unit-state regressions independently', () => {
    // Packet stayed lockstep (null -> null), but state regressed (null -> 42).
    expect(hasDivergenceRegressed(null, null)).toBe(false)
    expect(hasDivergenceRegressed(null, 42)).toBe(true)

    // Packet improved (50 -> null), but state regressed earlier (80 -> 40).
    expect(hasDivergenceRegressed(50, null)).toBe(false)
    expect(hasDivergenceRegressed(80, 40)).toBe(true)
  })
})

describe('[#2053] computePlayRecordingOutcome & resolvePlayRecordingDir', () => {
  it('computes outcome from packet and state divergence', () => {
    expect(computePlayRecordingOutcome(null, null)).toBe('zero-divergence')
    expect(computePlayRecordingOutcome(12, null)).toBe('diverged')
    expect(computePlayRecordingOutcome(null, 12)).toBe('diverged')
    expect(computePlayRecordingOutcome(12, 8)).toBe('diverged')
  })

  it('resolves manual, bot, and custom paths and rejects empty input', () => {
    expect(resolvePlayRecordingDir('manual')).toBe(MANUAL_PLAY_RECORDINGS_DIR)
    expect(resolvePlayRecordingDir('bot')).toBe(BOT_PLAY_RECORDINGS_DIR)
    expect(resolvePlayRecordingDir('tests/fixtures/oracle/play/bot-recordings')).toBe(
      resolve('tests/fixtures/oracle/play/bot-recordings'),
    )
    expect(() => resolvePlayRecordingDir('')).toThrow(/Invalid play recording directory/)
    expect(() => resolvePlayRecordingDir('   ')).toThrow(/Invalid play recording directory/)
  })
})

describe('[#2053] strict manifest schema validation', () => {
  it('accepts the real manual manifest and the empty bot manifest on disk', () => {
    const manual = readPlayRecordingManifest(MANUAL_PLAY_RECORDINGS_DIR)
    expect(manual.recordings.length).toBe(13)
    expect(auditPlayRecordingDirectory(MANUAL_PLAY_RECORDINGS_DIR, 'manual').errors).toEqual([])

    const bot = readPlayRecordingManifest(BOT_PLAY_RECORDINGS_DIR)
    expect(Array.isArray(bot.recordings)).toBe(true)
    expect(auditPlayRecordingDirectory(BOT_PLAY_RECORDINGS_DIR, 'bot').errors).toEqual([])
  })

  it('accepts all three valid bot outcomes (zero-divergence, diverged, blocked)', () => {
    const manifest = validatePlayRecordingManifest({
      recordings: [
        makeValidBotZeroEntry(),
        makeValidBotZeroEntry({
          name: 'g1-diverged-cell',
          cellId: 'g1-diverged-cell',
          dllMatchingFrames: 500,
          dllFirstDivergence: 45,
          dllFirstStateDivergence: 30,
          outcome: 'diverged',
          issue: 2060,
          exceptionReason: 'Tracked divergence under investigation',
          exceptionKbProof: 'kb/network/d2game-walk-run-packet-gate-113c.md',
        }),
        {
          name: 'g2-blocked-cell',
          issue: 2061,
          frames: 0,
          inputs: 0,
          dllFramesCompared: 0,
          dllMatchingFrames: 0,
          dllFirstDivergence: null,
          dllFirstStateDivergence: null,
          outcome: 'blocked',
          cellId: 'g2-blocked-cell',
          group: 'G2',
          blockedFunction: '0x6FC81234',
          blockedError: 'Unimplemented quest trigger',
          exceptionReason: 'Documented blocked cell',
          exceptionKbProof: 'kb/network/d2game-walk-run-packet-gate-113c.md',
        },
      ],
    })
    expect(manifest.recordings.length).toBe(3)
  })

  it('rejects unknown top-level and entry keys', () => {
    expect(() =>
      validatePlayRecordingManifest({ recordings: [], unexpectedTopKey: true }),
    ).toThrow(/unknown top-level key/)
    expect(() =>
      validatePlayRecordingManifestEntry({
        ...makeValidBotZeroEntry(),
        unexpectedEntryKey: 'nope',
      }),
    ).toThrow(/unknown key/)
  })

  it('rejects malformed top-level shapes, duplicate names, and unsafe fixture stems', () => {
    expect(() => validatePlayRecordingManifest(null)).toThrow(/JSON object/)
    expect(() => validatePlayRecordingManifest([])).toThrow(/JSON object/)
    expect(() => validatePlayRecordingManifest({ recordings: 'bad' })).toThrow(/must be an array/)
    expect(() =>
      validatePlayRecordingManifest({
        recordings: [makeValidBotZeroEntry(), makeValidBotZeroEntry()],
      }),
    ).toThrow(/duplicate recording name/)
    expect(() =>
      validatePlayRecordingManifestEntry(makeValidBotZeroEntry({ name: '../escape' })),
    ).toThrow(/invalid fixture stem/)
    expect(() =>
      validatePlayRecordingManifestEntry(makeValidBotZeroEntry({ name: 'a/b' })),
    ).toThrow(/invalid fixture stem/)
  })

  it('rejects negative frames, bad counts, and non-integer issues', () => {
    expect(() =>
      validatePlayRecordingManifestEntry(makeValidBotZeroEntry({ frames: -1 })),
    ).toThrow(/frames must be a non-negative integer/)
    expect(() =>
      validatePlayRecordingManifestEntry(makeValidBotZeroEntry({ inputs: -2 })),
    ).toThrow(/inputs must be a non-negative integer/)
    expect(() =>
      validatePlayRecordingManifestEntry(makeValidBotZeroEntry({ dllFramesCompared: -1 })),
    ).toThrow(/dllFramesCompared must be a non-negative integer/)
    expect(() =>
      validatePlayRecordingManifestEntry(makeValidBotZeroEntry({ dllMatchingFrames: -1 })),
    ).toThrow(/dllMatchingFrames must be a non-negative integer/)
    expect(() =>
      validatePlayRecordingManifestEntry(
        makeValidBotZeroEntry({ dllFramesCompared: 10, dllMatchingFrames: 11 }),
      ),
    ).toThrow(/exceeds dllFramesCompared/)
    expect(() =>
      validatePlayRecordingManifestEntry(
        makeValidBotZeroEntry({
          dllFramesCompared: 10,
          dllMatchingFrames: 9,
          dllFirstDivergence: null,
        }),
      ),
    ).toThrow(/dllFirstDivergence is null/)
    expect(() =>
      validatePlayRecordingManifestEntry(
        makeValidBotZeroEntry({
          dllFramesCompared: 10,
          dllMatchingFrames: 10,
          dllFirstDivergence: 5,
          outcome: 'diverged',
        }),
      ),
    ).toThrow(/dllMatchingFrames \(10\) >= dllFramesCompared \(10\)/)
    expect(() =>
      validatePlayRecordingManifestEntry(
        makeValidBotZeroEntry({
          dllFramesCompared: 0,
          dllMatchingFrames: 0,
          dllFirstDivergence: 3,
          outcome: 'diverged',
        }),
      ),
    ).toThrow(/dllMatchingFrames \(0\) >= dllFramesCompared \(0\)/)
    expect(() =>
      validatePlayRecordingManifestEntry(
        makeValidBotZeroEntry({ dllFirstDivergence: -3, outcome: 'diverged' }),
      ),
    ).toThrow(/dllFirstDivergence must be null or a non-negative integer/)
    expect(() =>
      validatePlayRecordingManifestEntry(
        makeValidBotZeroEntry({ dllFirstStateDivergence: -1, outcome: 'diverged' }),
      ),
    ).toThrow(/dllFirstStateDivergence must be null or a non-negative integer/)
    expect(() =>
      validatePlayRecordingManifestEntry(makeValidBotZeroEntry({ issue: 0 })),
    ).toThrow(/issue must be a positive integer/)
    expect(() =>
      validatePlayRecordingManifestEntry(makeValidBotZeroEntry({ issue: -5 })),
    ).toThrow(/issue must be a positive integer/)
    expect(() =>
      validatePlayRecordingManifestEntry(makeValidBotZeroEntry({ issue: 12.5 })),
    ).toThrow(/issue must be a positive integer/)
    expect(() =>
      validatePlayRecordingManifestEntry({
        ...makeValidBotZeroEntry(),
        issue: '2038',
      }),
    ).toThrow(/issue must be a positive integer/)
  })

  it('[#2067] accepts a documented exception only with reason, tracked issue and an existing kb/ proof', () => {
    const KB_PROOF = 'kb/network/d2game-walk-run-packet-gate-113c.md'
    const diverged = { outcome: 'diverged' as const, dllFirstStateDivergence: 5 }

    // All three present: accepted, and the proof survives a parse round-trip.
    const ok = validatePlayRecordingManifestEntry(
      makeValidBotZeroEntry({
        ...diverged,
        issue: 2067,
        exceptionReason: 'documented',
        exceptionKbProof: KB_PROOF,
      }),
    )
    expect(ok.exceptionKbProof).toBe(KB_PROOF)
    expect(isDocumentedExceptionEntry(ok)).toBe(true)
    expect(listDocumentedExceptionProblems(ok)).toEqual([])

    // Missing kb proof.
    expect(() =>
      validatePlayRecordingManifestEntry(
        makeValidBotZeroEntry({ ...diverged, issue: 2067, exceptionReason: 'no kb proof at all' }),
      ),
    ).toThrow(/exceptionReason requires exceptionKbProof/)
    // Missing issue.
    expect(() =>
      validatePlayRecordingManifestEntry(
        makeValidBotZeroEntry({ ...diverged, exceptionReason: 'no issue', exceptionKbProof: KB_PROOF }),
      ),
    ).toThrow(/exceptionReason requires a positive integer tracking issue/)
    // Missing reason.
    expect(() =>
      validatePlayRecordingManifestEntry(
        makeValidBotZeroEntry({ ...diverged, issue: 2067, exceptionKbProof: KB_PROOF }),
      ),
    ).toThrow(/exceptionKbProof is only valid together with exceptionReason/)
    // Proof path outside kb/, not markdown, or escaping the repository.
    for (const bad of ['docs/oracle/coverage.md', 'kb/README', '/abs/kb/x.md', 'kb/../src/x.md', '']) {
      expect(() =>
        validatePlayRecordingManifestEntry(
          makeValidBotZeroEntry({
            ...diverged,
            issue: 2067,
            exceptionReason: 'bad proof path',
            exceptionKbProof: bad,
          }),
        ),
      ).toThrow(/exceptionKbProof/)
    }
    // An exception can never sit on a zero-divergence (covered) entry.
    expect(() =>
      validatePlayRecordingManifestEntry(
        makeValidBotZeroEntry({ issue: 2067, exceptionReason: 'covered?', exceptionKbProof: KB_PROOF }),
      ),
    ).toThrow(/never on a zero-divergence one/)

    // A well-formed proof path that does not exist on disk is reported and rejected.
    const missingProof = validatePlayRecordingManifestEntry(
      makeValidBotZeroEntry({
        ...diverged,
        issue: 2067,
        exceptionReason: 'proof file missing',
        exceptionKbProof: 'kb/quests/this-proof-does-not-exist-113c.md',
      }),
    )
    expect(listDocumentedExceptionProblems(missingProof)).toEqual([
      expect.stringMatching(/does not exist on disk/),
    ])
    expect(() => assertDocumentedExceptionsProven({ recordings: [missingProof] })).toThrow(
      /Invalid documented exception/,
    )
    expect(() => assertDocumentedExceptionsProven({ recordings: [ok] })).not.toThrow()
  })

  it('rejects invalid outcome, blocked missing blockedError/cellId, bad blockedFunction, and exceptionReason without issue', () => {
    expect(() =>
      validatePlayRecordingManifestEntry({
        ...makeValidBotZeroEntry(),
        outcome: 'passed',
      }),
    ).toThrow(/outcome must be/)
    expect(() =>
      validatePlayRecordingManifestEntry(
        makeValidBotZeroEntry({
          outcome: 'zero-divergence',
          dllFirstStateDivergence: 10,
        }),
      ),
    ).toThrow(/requires both dllFirstDivergence and dllFirstStateDivergence to be null/)
    expect(() =>
      validatePlayRecordingManifestEntry(
        makeValidBotZeroEntry({
          outcome: 'diverged',
          dllFirstDivergence: null,
          dllFirstStateDivergence: null,
        }),
      ),
    ).toThrow(/requires at least one non-null divergence frame/)
    expect(() =>
      validatePlayRecordingManifestEntry({
        name: 'g2-no-err',
        frames: 0,
        inputs: 0,
        dllFramesCompared: 0,
        dllMatchingFrames: 0,
        dllFirstDivergence: null,
        dllFirstStateDivergence: null,
        outcome: 'blocked',
        cellId: 'g2-no-err',
      }),
    ).toThrow(/requires a non-empty blockedError/)
    expect(() =>
      validatePlayRecordingManifestEntry({
        name: 'g2-no-cell',
        frames: 0,
        inputs: 0,
        dllFramesCompared: 0,
        dllMatchingFrames: 0,
        dllFirstDivergence: null,
        dllFirstStateDivergence: null,
        outcome: 'blocked',
        blockedError: 'Boom',
      }),
    ).toThrow(/requires a non-empty cellId/)
    expect(() =>
      validatePlayRecordingManifestEntry({
        name: 'g2-bad-va',
        frames: 0,
        inputs: 0,
        dllFramesCompared: 0,
        dllMatchingFrames: 0,
        dllFirstDivergence: null,
        dllFirstStateDivergence: null,
        outcome: 'blocked',
        cellId: 'g2-bad-va',
        blockedError: 'Boom',
        blockedFunction: 'not-a-va',
      }),
    ).toThrow(/blockedFunction must be an 8-digit hex VA/)
    expect(() =>
      validatePlayRecordingManifestEntry(
        makeValidBotZeroEntry({ blockedError: 'stale error' }),
      ),
    ).toThrow(/only valid when outcome === 'blocked'/)
    expect(() =>
      validatePlayRecordingManifestEntry(
        makeValidBotZeroEntry({
          outcome: 'diverged',
          dllFirstStateDivergence: 5,
          exceptionReason: 'Needs issue number',
        }),
      ),
    ).toThrow(/exceptionReason requires a positive integer tracking issue/)
  })
})

describe('[#2053] atomic writes, upsert ordering & directory audits', () => {
  it('writes atomically, sorts bot entries deterministically by name, and leaves no temp files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'd2w-bot-manifest-atomic-'))
    try {
      upsertPlayRecordingManifestEntry(
        dir,
        makeValidBotZeroEntry({ name: 'g2-zeta', cellId: 'g2-zeta', group: 'G2' }),
      )
      upsertPlayRecordingManifestEntry(
        dir,
        makeValidBotZeroEntry({ name: 'g1-alpha', cellId: 'g1-alpha', group: 'G1' }),
      )
      upsertPlayRecordingManifestEntry(
        dir,
        makeValidBotZeroEntry({ name: 'g3-mid', cellId: 'g3-mid', group: 'G3' }),
      )

      // Replacing an existing entry updates in place while preserving sorted order.
      const updated = upsertPlayRecordingManifestEntry(
        dir,
        makeValidBotZeroEntry({
          name: 'g2-zeta',
          cellId: 'g2-zeta',
          group: 'G2',
          dllFirstStateDivergence: 44,
          outcome: 'diverged',
        }),
      )
      expect(updated.recordings.map((r) => r.name)).toEqual(['g1-alpha', 'g2-zeta', 'g3-mid'])
      expect(updated.recordings[1]?.outcome).toBe('diverged')
      expect(updated.recordings[1]?.dllFirstStateDivergence).toBe(44)

      // No leftover .tmp files in directory.
      expect(readdirSync(dir)).toEqual([PLAY_RECORDING_MANIFEST_FILENAME])

      // Invalid write must throw and leave previous valid manifest untouched.
      expect(() =>
        writePlayRecordingManifestAtomic(dir, {
          recordings: [makeValidBotZeroEntry({ frames: -99 })],
        }),
      ).toThrow(/non-negative integer/)
      const reloaded = readPlayRecordingManifest(dir)
      expect(reloaded.recordings.map((r) => r.name)).toEqual(['g1-alpha', 'g2-zeta', 'g3-mid'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('preserves insertion/existing order when upserting manual entries', () => {
    const dir = mkdtempSync(join(tmpdir(), 'd2w-manual-manifest-order-'))
    try {
      upsertPlayRecordingManifestEntry(
        dir,
        makeValidManualEntry({ name: 'zeta-rec', issue: 2050 }),
      )
      upsertPlayRecordingManifestEntry(
        dir,
        makeValidManualEntry({ name: 'alpha-rec', issue: 2038 }),
      )
      const afterUpdate = upsertPlayRecordingManifestEntry(
        dir,
        makeValidManualEntry({ name: 'zeta-rec', issue: 2050, inputs: 9 }),
      )
      expect(afterUpdate.recordings.map((r) => r.name)).toEqual(['zeta-rec', 'alpha-rec'])
      expect(afterUpdate.recordings[0]?.inputs).toBe(9)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('auditPlayRecordingDirectory catches orphan blocked files and manual issue violations', () => {
    const dir = mkdtempSync(join(tmpdir(), 'd2w-manifest-audit-'))
    try {
      // Bot mode: blocked entry with orphan .d2play.json must be flagged.
      writePlayRecordingManifestAtomic(dir, {
        recordings: [
          {
            name: 'g2-blocked-orphan',
            frames: 0,
            inputs: 0,
            dllFramesCompared: 0,
            dllMatchingFrames: 0,
            dllFirstDivergence: null,
            dllFirstStateDivergence: null,
            outcome: 'blocked',
            cellId: 'g2-blocked-orphan',
            blockedError: 'Blocked error',
          },
        ],
      })
      writeFileSync(join(dir, 'g2-blocked-orphan.d2play.json'), '{}')
      const botAudit = auditPlayRecordingDirectory(dir, 'bot')
      expect(botAudit.errors.some((e) => e.includes('orphan'))).toBe(true)

      // Manual mode: duplicate issue or missing issue must be flagged.
      rmSync(join(dir, 'g2-blocked-orphan.d2play.json'))
      writePlayRecordingManifestAtomic(
        dir,
        {
          recordings: [
            makeValidManualEntry({ name: 'm1', issue: 2038 }),
            makeValidManualEntry({ name: 'm2', issue: 2038 }),
          ],
        },
        { sortByName: false },
      )
      writeFileSync(join(dir, 'm1.d2play.json'), '{}')
      writeFileSync(join(dir, 'm1.dll-trace.ndjson.gz'), '')
      writeFileSync(join(dir, 'm2.d2play.json'), '{}')
      writeFileSync(join(dir, 'm2.dll-trace.ndjson.gz'), '')
      const manualAudit = auditPlayRecordingDirectory(dir, 'manual')
      expect(manualAudit.errors.some((e) => e.includes('duplicates issue #2038'))).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('[#2053] CLI flag parsing for import & rerecord tools', () => {
  it('parses import-play-recording --bot / --manifest-dir flags while preserving default outDir', () => {
    const plain = parseImportPlayRecordingCli(['sample.d2play.json'])
    expect(plain.bundlePath).toBe('sample.d2play.json')
    expect(plain.outDir).toBeUndefined()
    expect(plain.manifestDir).toBeUndefined()
    expect(plain.bot).toBeUndefined()

    const botOpts = parseImportPlayRecordingCli([
      'sample.d2play.json',
      '--bot',
      '--cell-id',
      'g1-cell',
      '--group',
      'G1',
      '--issue',
      '2060',
      '--allow-diverged',
    ])
    expect(botOpts.bot).toBe(true)
    expect(botOpts.cellId).toBe('g1-cell')
    expect(botOpts.group).toBe('G1')
    expect(botOpts.issue).toBe(2060)
    expect(botOpts.allowDiverged).toBe(true)

    expect(() =>
      parseImportPlayRecordingCli(['sample.d2play.json', '--bot', '--manifest-dir', '/tmp/x']),
    ).toThrow(/Cannot specify both --bot and --manifest-dir/)
    expect(() =>
      parseImportPlayRecordingCli(['sample.d2play.json', '--issue', 'abc']),
    ).toThrow(/--issue must be a positive integer/)
  })

  it('parses rerecord-play-recordings --bot / --dir / --check / --allow-regression flags', () => {
    const def = parseRerecordPlayRecordingsCli([])
    expect(def.dir).toBeUndefined()
    expect(def.bot).toBeUndefined()
    expect(def.check).toBe(false)
    expect(def.allowRegression).toBe(false)

    const bot = parseRerecordPlayRecordingsCli(['--bot', '--check', 'g1-a'])
    expect(bot.bot).toBe(true)
    expect(bot.check).toBe(true)
    expect(bot.names).toEqual(['g1-a'])

    const custom = parseRerecordPlayRecordingsCli(['--dir', '/tmp/recs', '--allow-regression'])
    expect(custom.dir).toBe('/tmp/recs')
    expect(custom.allowRegression).toBe(true)

    expect(() =>
      parseRerecordPlayRecordingsCli(['--bot', '--dir', '/tmp/recs']),
    ).toThrow(/Cannot specify both --bot and --dir/)
    expect(() => parseRerecordPlayRecordingsCli(['--unknown'])).toThrow(/Unknown option/)
  })
})

describe('[#2053] sample bot recording end-to-end import + rerecord ratchet lifecycle', () => {
  it('imports into a bot manifest dir, skips blocked entries, ratchets both S2C and unit-state regressions, and preserves bot metadata', async () => {
    const workDir = mkdtempSync(join(tmpdir(), 'd2w-bot-lifecycle-'))
    try {
      const splitOutDir = join(workDir, 'split-out')
      const botManifestDir = join(workDir, 'bot-recordings')
      const sampleName = 'g1-town-walk-sample'
      const sampleBundleSrc = join(PLAY_FIXTURES_ROOT, 'play-town-walk.d2play.json')
      const sampleTraceSrc = join(PLAY_FIXTURES_ROOT, 'play-town-walk.dll-trace.ndjson.gz')
      const sampleBundle = parsePlayRecordingBundle113c(
        JSON.parse(readFileSync(sampleBundleSrc, 'utf8')),
      )
      const localBundlePath = join(workDir, `${sampleName}.d2play.json`)
      writeFileSync(localBundlePath, JSON.stringify({ ...sampleBundle, name: sampleName }))

      // 1. Manifest upsert without --oracle or existing trace must fail loudly (no fake DLL metrics).
      await expect(
        importPlayRecording({
          bundlePath: localBundlePath,
          outDir: splitOutDir,
          manifestDir: botManifestDir,
          cellId: sampleName,
          group: 'G1',
        }),
      ).rejects.toThrow(/requires --oracle or an existing/)

      // 2. Copy pre-recorded real-DLL trace into manifest dir and import -> upserts zero-divergence bot entry.
      const manifestTracePath = join(botManifestDir, `${sampleName}.dll-trace.ndjson.gz`)
      writePlayRecordingManifestAtomic(botManifestDir, { recordings: [] })
      copyFileSync(sampleTraceSrc, manifestTracePath)

      const imported = await importPlayRecording({
        bundlePath: localBundlePath,
        outDir: splitOutDir,
        manifestDir: botManifestDir,
        tilesDir: TILES_PACK_DIR,
        cellId: sampleName,
        group: 'G1',
        frozenAt: '2026-12-06T00:00:00Z',
      })
      expect(imported.name).toBe(sampleName)
      expect(imported.outDir).toBe(splitOutDir)
      expect(existsSync(join(botManifestDir, `${sampleName}.d2play.json`))).toBe(true)
      expect(imported.manifestEntry?.outcome).toBe('zero-divergence')
      expect(imported.manifestEntry?.issue).toBeUndefined()
      expect(imported.manifestEntry?.dllFirstDivergence).toBeNull()
      expect(imported.manifestEntry?.dllFirstStateDivergence).toBeNull()
      expect(imported.manifestEntry?.cellId).toBe(sampleName)
      expect(imported.manifestEntry?.group).toBe('G1')

      // 3. Add a blocked entry to the same bot manifest.
      const blockedEntry: PlayRecordingManifestEntry = {
        name: 'g2-blocked-sample',
        issue: 2061,
        frames: 0,
        inputs: 0,
        dllFramesCompared: 0,
        dllMatchingFrames: 0,
        dllFirstDivergence: null,
        dllFirstStateDivergence: null,
        outcome: 'blocked',
        cellId: 'g2-blocked-sample',
        group: 'G2',
        blockedFunction: '0x6FC81234',
        blockedError: 'Synthetic blocked error',
        exceptionReason: 'Documented synthetic blocked cell',
        exceptionKbProof: 'kb/network/d2game-walk-run-packet-gate-113c.md',
      }
      upsertPlayRecordingManifestEntry(botManifestDir, blockedEntry)
      expect(auditPlayRecordingDirectory(botManifestDir, 'bot').errors).toEqual([])

      // Load tiles once for fast repeated rerecord runs.
      const mapService = await loadMapServiceFromDir(TILES_PACK_DIR)
      const resolveAreaBootstrap = createAreaBootstrapResolver(
        createMapServiceAreaLevelSource(mapService),
      )

      // 4. Clean rerecord: skips blocked entry and keeps zero-divergence + metadata intact.
      const cleanRes = await rerecordPlayRecordings({
        dir: botManifestDir,
        resolveAreaBootstrap,
      })
      expect(cleanRes.failed).toBe(false)
      expect(cleanRes.entries.find((e) => e.name === 'g2-blocked-sample')?.skippedBlocked).toBe(
        true,
      )
      const cleanZero = cleanRes.manifest.recordings.find((r) => r.name === sampleName)
      expect(cleanZero?.outcome).toBe('zero-divergence')
      expect(cleanZero?.cellId).toBe(sampleName)
      expect(cleanZero?.group).toBe('G1')
      expect(cleanZero?.frozenAt).toBe('2026-12-06T00:00:00Z')
      expect(cleanZero?.dllFramesCompared).toBe(
        sampleBundle.scenario.frames - PLAY_RECORDING_FIRST_LOCKSTEP_FRAME + 1,
      )

      // 5. Unit-state-only regression (S2C packets stay 100% identical, t0 player X differs at F15).
      //    Must be caught by the extended dual ratchet and refused without --allow-regression!
      const cleanTraceText = gunzipSync(readFileSync(sampleTraceSrc)).toString('utf8')
      const stateTamperedText = cleanTraceText
        .split('\n')
        .map((line) => {
          if (line.startsWith('{"frame":15,')) {
            const row = JSON.parse(line) as { frame: number; t0: number[][] }
            const mutatedT0 = row.t0.map((u, idx) =>
              idx === 0
                ? [u[0]!, u[1]!, u[2]!, u[3]! + 1, u[4]!, u[5]!, u[6]!, ...u.slice(7)]
                : u,
            )
            return JSON.stringify({ ...row, t0: mutatedT0 })
          }
          return line
        })
        .join('\n')
      writeFileSync(manifestTracePath, gzipSync(Buffer.from(stateTamperedText, 'utf8')))

      const stateBlockedRes = await rerecordPlayRecordings({
        dir: botManifestDir,
        resolveAreaBootstrap,
      })
      expect(stateBlockedRes.failed).toBe(true)
      const stateSum = stateBlockedRes.entries.find((e) => e.name === sampleName)
      expect(stateSum?.packetRegressed).toBe(false)
      expect(stateSum?.stateRegressed).toBe(true)
      expect(stateSum?.nextFirstDivergence).toBeNull()
      expect(stateSum?.nextFirstStateDivergence).toBe(15)
      // Manifest on disk was NOT overwritten on regression.
      const afterRejected = readPlayRecordingManifest(botManifestDir)
      expect(
        afterRejected.recordings.find((r) => r.name === sampleName)?.dllFirstStateDivergence,
      ).toBeNull()

      // 6. With allowRegression: true, updates to outcome: 'diverged' while preserving metadata.
      const allowedRes = await rerecordPlayRecordings({
        dir: botManifestDir,
        allowRegression: true,
        resolveAreaBootstrap,
      })
      expect(allowedRes.failed).toBe(false)
      const afterAllowed = readPlayRecordingManifest(botManifestDir)
      const divergedRec = afterAllowed.recordings.find((r) => r.name === sampleName)
      expect(divergedRec?.outcome).toBe('diverged')
      expect(divergedRec?.dllFirstDivergence).toBeNull()
      expect(divergedRec?.dllFirstStateDivergence).toBe(15)
      expect(divergedRec?.cellId).toBe(sampleName)
      expect(divergedRec?.group).toBe('G1')
      expect(divergedRec?.frozenAt).toBe('2026-12-06T00:00:00Z')
      // Blocked entry remained completely untouched.
      expect(afterAllowed.recordings.find((r) => r.name === 'g2-blocked-sample')).toEqual(
        blockedEntry,
      )

      // 7. S2C packet regression (prev dllFirstDivergence was null, now diverges at F10).
      const pktTamperedText = stateTamperedText
        .split('\n')
        .map((line) => {
          if (line.startsWith('{"frame":10,')) {
            const row = JSON.parse(line) as { frame: number; s2c?: string[] }
            return JSON.stringify({ ...row, s2c: [...(row.s2c ?? []), '8a010203'] })
          }
          return line
        })
        .join('\n')
      writeFileSync(manifestTracePath, gzipSync(Buffer.from(pktTamperedText, 'utf8')))
      const pktBlockedRes = await rerecordPlayRecordings({
        dir: botManifestDir,
        resolveAreaBootstrap,
      })
      expect(pktBlockedRes.failed).toBe(true)
      const pktSum = pktBlockedRes.entries.find((e) => e.name === sampleName)
      expect(pktSum?.packetRegressed).toBe(true)
      expect(pktSum?.stateRegressed).toBe(false)
      expect(pktSum?.nextFirstDivergence).toBe(10)

      // 8. Restoring clean trace promotes outcome back to 'zero-divergence' without --allow-regression.
      copyFileSync(sampleTraceSrc, manifestTracePath)
      const recoveredRes = await rerecordPlayRecordings({
        dir: botManifestDir,
        resolveAreaBootstrap,
      })
      expect(recoveredRes.failed).toBe(false)
      const recoveredRec = readPlayRecordingManifest(botManifestDir).recordings.find(
        (r) => r.name === sampleName,
      )
      expect(recoveredRec?.outcome).toBe('zero-divergence')
      expect(recoveredRec?.dllFirstDivergence).toBeNull()
      expect(recoveredRec?.dllFirstStateDivergence).toBeNull()
      expect(recoveredRec?.cellId).toBe(sampleName)
      expect(recoveredRec?.group).toBe('G1')
    } finally {
      rmSync(workDir, { recursive: true, force: true })
    }
  }, 120_000)

  it('enforces zero-divergence gate for both S2C packet and unit-state divergence unless allowDiverged is set, and validates entry/manifest before writing files', async () => {
    const workDir = mkdtempSync(join(tmpdir(), 'd2w-import-gates-'))
    try {
      const splitOutDir = join(workDir, 'split-out')
      const sampleBundleSrc = join(PLAY_FIXTURES_ROOT, 'play-town-walk.d2play.json')
      const sampleTraceSrc = join(PLAY_FIXTURES_ROOT, 'play-town-walk.dll-trace.ndjson.gz')
      const sampleBundle = parsePlayRecordingBundle113c(
        JSON.parse(readFileSync(sampleBundleSrc, 'utf8')),
      )
      const cleanTraceText = gunzipSync(readFileSync(sampleTraceSrc)).toString('utf8')

      // 1. `--manifest-dir manual` without `--issue` or with bot-only fields MUST fail loudly
      //    without touching the manual recordings directory.
      const manualBundlePath = join(workDir, 'manual-guard.d2play.json')
      writeFileSync(manualBundlePath, JSON.stringify({ ...sampleBundle, name: 'manual-guard' }))
      await expect(
        importPlayRecording({
          bundlePath: manualBundlePath,
          outDir: splitOutDir,
          manifestDir: 'manual',
        }),
      ).rejects.toThrow(/requires --issue/)
      await expect(
        importPlayRecording({
          bundlePath: manualBundlePath,
          outDir: splitOutDir,
          manifestDir: 'manual',
          issue: 9999,
          cellId: 'not-allowed-in-manual',
        }),
      ).rejects.toThrow(/does not accept bot-only fields/)
      expect(existsSync(join(MANUAL_PLAY_RECORDINGS_DIR, 'manual-guard.d2play.json'))).toBe(false)

      // 2. Unit-state-only divergence on existing-trace manifest upsert:
      //    MUST fail without allowDiverged (and write zero files to manifestDir),
      //    and MUST succeed with allowDiverged: true.
      const stateDir = join(workDir, 'bot-state-div')
      const stateName = 'g1-state-div-import'
      const stateBundlePath = join(workDir, `${stateName}.d2play.json`)
      writeFileSync(stateBundlePath, JSON.stringify({ ...sampleBundle, name: stateName }))
      writePlayRecordingManifestAtomic(stateDir, { recordings: [] })
      const stateTamperedText = cleanTraceText
        .split('\n')
        .map((line) => {
          if (line.startsWith('{"frame":15,')) {
            const row = JSON.parse(line) as { frame: number; t0: number[][] }
            const mutatedT0 = row.t0.map((u, idx) =>
              idx === 0
                ? [u[0]!, u[1]!, u[2]!, u[3]! + 1, u[4]!, u[5]!, u[6]!, ...u.slice(7)]
                : u,
            )
            return JSON.stringify({ ...row, t0: mutatedT0 })
          }
          return line
        })
        .join('\n')
      writeFileSync(
        join(stateDir, `${stateName}.dll-trace.ndjson.gz`),
        gzipSync(Buffer.from(stateTamperedText, 'utf8')),
      )

      await expect(
        importPlayRecording({
          bundlePath: stateBundlePath,
          outDir: splitOutDir,
          manifestDir: stateDir,
          tilesDir: TILES_PACK_DIR,
          cellId: stateName,
          group: 'G1',
        }),
      ).rejects.toThrow(/Real DLL unit-state diverged at F15/)
      expect(existsSync(join(stateDir, `${stateName}.d2play.json`))).toBe(false)
      expect(readPlayRecordingManifest(stateDir).recordings).toEqual([])

      const allowedState = await importPlayRecording({
        bundlePath: stateBundlePath,
        outDir: splitOutDir,
        manifestDir: stateDir,
        tilesDir: TILES_PACK_DIR,
        cellId: stateName,
        group: 'G1',
        allowDiverged: true,
      })
      expect(allowedState.manifestEntry?.outcome).toBe('diverged')
      expect(allowedState.manifestEntry?.dllFirstDivergence).toBeNull()
      expect(allowedState.manifestEntry?.dllFirstStateDivergence).toBe(15)
      expect(existsSync(join(stateDir, `${stateName}.d2play.json`))).toBe(true)

      // 3. S2C packet divergence on existing-trace manifest upsert:
      //    MUST fail without allowDiverged (zero bundle written), succeed with allowDiverged: true.
      const pktDir = join(workDir, 'bot-pkt-div')
      const pktName = 'g1-pkt-div-import'
      const pktBundlePath = join(workDir, `${pktName}.d2play.json`)
      writeFileSync(pktBundlePath, JSON.stringify({ ...sampleBundle, name: pktName }))
      writePlayRecordingManifestAtomic(pktDir, { recordings: [] })
      const pktTamperedText = cleanTraceText
        .split('\n')
        .map((line) => {
          if (line.startsWith('{"frame":10,')) {
            const row = JSON.parse(line) as { frame: number; s2c?: string[] }
            return JSON.stringify({ ...row, s2c: [...(row.s2c ?? []), '8a010203'] })
          }
          return line
        })
        .join('\n')
      writeFileSync(
        join(pktDir, `${pktName}.dll-trace.ndjson.gz`),
        gzipSync(Buffer.from(pktTamperedText, 'utf8')),
      )

      await expect(
        importPlayRecording({
          bundlePath: pktBundlePath,
          outDir: splitOutDir,
          manifestDir: pktDir,
          tilesDir: TILES_PACK_DIR,
          cellId: pktName,
          group: 'G1',
        }),
      ).rejects.toThrow(/Real DLL lockstep diverged at F10/)
      expect(existsSync(join(pktDir, `${pktName}.d2play.json`))).toBe(false)
      expect(readPlayRecordingManifest(pktDir).recordings).toEqual([])

      const allowedPkt = await importPlayRecording({
        bundlePath: pktBundlePath,
        outDir: splitOutDir,
        manifestDir: pktDir,
        tilesDir: TILES_PACK_DIR,
        cellId: pktName,
        group: 'G1',
        allowDiverged: true,
      })
      expect(allowedPkt.manifestEntry?.outcome).toBe('diverged')
      expect(allowedPkt.manifestEntry?.dllFirstDivergence).toBe(10)
      expect(allowedPkt.manifestEntry?.dllFirstStateDivergence).toBeNull()
      expect(existsSync(join(pktDir, `${pktName}.d2play.json`))).toBe(true)

      // 4. Validation runs BEFORE writing fixtures into targetManifestDir:
      //    corrupt existing manifest.json OR invalid entry metadata (blank group) must fail
      //    before copying `<name>.d2play.json` into targetManifestDir.
      const corruptDir = join(workDir, 'bot-corrupt')
      const corruptName = 'g1-corrupt-guard'
      const corruptBundlePath = join(workDir, `${corruptName}.d2play.json`)
      writeFileSync(corruptBundlePath, JSON.stringify({ ...sampleBundle, name: corruptName }))
      writePlayRecordingManifestAtomic(corruptDir, { recordings: [] })
      copyFileSync(sampleTraceSrc, join(corruptDir, `${corruptName}.dll-trace.ndjson.gz`))

      // Blank group fails entry validation before bundle is written.
      await expect(
        importPlayRecording({
          bundlePath: corruptBundlePath,
          outDir: splitOutDir,
          manifestDir: corruptDir,
          tilesDir: TILES_PACK_DIR,
          group: '   ',
        }),
      ).rejects.toThrow(/group must be a non-empty string/)
      expect(existsSync(join(corruptDir, `${corruptName}.d2play.json`))).toBe(false)

      // Corrupt manifest.json fails manifest pre-check before bundle is written.
      writeFileSync(join(corruptDir, PLAY_RECORDING_MANIFEST_FILENAME), '{"notValid": true}\n')
      await expect(
        importPlayRecording({
          bundlePath: corruptBundlePath,
          outDir: splitOutDir,
          manifestDir: corruptDir,
          tilesDir: TILES_PACK_DIR,
          cellId: corruptName,
          group: 'G1',
        }),
      ).rejects.toThrow(/unknown top-level key/)
      expect(existsSync(join(corruptDir, `${corruptName}.d2play.json`))).toBe(false)
    } finally {
      rmSync(workDir, { recursive: true, force: true })
    }
  }, 120_000)
})
