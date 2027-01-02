/**
 * `#2110`: Comprehensive unit tests for `tools/oracle/rerecord-play-recordings.ts` filtering:
 * - `--group <G1[,G2,...]>` (single, CSV, repeatable, trimming, empty-token & unknown rejection,
 *   all K9 Phase 2 groups, requirement of `--bot` or `--dir`)
 * - `--difficulty <0|1|2>` (single, CSV, repeatable, strict integer validation)
 * - `--class <0..6>` (single, CSV, repeatable, strict integer validation, `.d2s` `+0x28` decode
 *   including multi-client bundles and invalid/short save rejection)
 * - Composability with `--bot`, `--check`, `--allow-regression`, `--tiles`, and positional names
 * - End-to-end filtering behavior preserving untouched manifest entries and skipping blocked entries
 */

import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { writeD2sChecksum } from '../../../src/netproto/index.ts'
import {
  parsePlayRecordingBundle113c,
  playRecordingBase64ToBytes,
  playRecordingBytesToBase64,
  type PlayRecordingBundle113c,
} from '../../../src/server-host/index.ts'
import {
  ALL_BOT_RECORDING_GROUP_IDS,
  K9_RECORDING_GROUP_IDS,
  type BotRecordingGroupId,
} from '../../../tools/oracle/act-catalog-schema.ts'
import {
  readPlayRecordingManifest,
  writePlayRecordingManifestAtomic,
  type PlayRecordingManifestEntry,
} from '../../../tools/oracle/play-recording-manifest.ts'
import {
  D2S_CLASS_ID_OFFSET,
  RERECORD_PLAY_RECORDINGS_USAGE,
  extractRecordingD2sClassId,
  matchesRerecordBundleFilters,
  parseRerecordPlayRecordingsCli,
  rerecordPlayRecordings,
  type D2sCharClassId,
  type RecordingDifficulty,
} from '../../../tools/oracle/rerecord-play-recordings.ts'
import { getSharedBootstrapResolver } from './play-recording-suite-helper.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const PLAY_FIXTURES_ROOT = resolve(REPO_ROOT, 'tests/fixtures/oracle/play')
const BOT_FIXTURES_ROOT = resolve(PLAY_FIXTURES_ROOT, 'bot-recordings')
const SAMPLE_BUNDLE_PATH = resolve(PLAY_FIXTURES_ROOT, 'play-town-walk.d2play.json')
const SAMPLE_TRACE_PATH = resolve(PLAY_FIXTURES_ROOT, 'play-town-walk.dll-trace.ndjson.gz')

function makeSyntheticD2sBase64(classByte: number, length = 64): string {
  const buf = new Uint8Array(length)
  if (length >= 4) {
    buf[0] = 0x55
    buf[1] = 0xaa
    buf[2] = 0x55
    buf[3] = 0xaa
  }
  if (length > D2S_CLASS_ID_OFFSET) {
    buf[D2S_CLASS_ID_OFFSET] = classByte & 0xff
  }
  return playRecordingBytesToBase64(buf)
}

function makeBotEntry(
  name: string,
  group: BotRecordingGroupId,
  overrides: Partial<PlayRecordingManifestEntry> = {},
): PlayRecordingManifestEntry {
  return {
    name,
    frames: 100,
    inputs: 5,
    dllFramesCompared: 98,
    dllMatchingFrames: 98,
    dllFirstDivergence: null,
    dllFirstStateDivergence: null,
    outcome: 'zero-divergence',
    cellId: name,
    group,
    ...overrides,
  }
}

describe('[#2110] parseRerecordPlayRecordingsCli — --group, --difficulty, --class & composability', () => {
  it('parses --group single, CSV, repeatable, trimmed, deduplicated, and all K9 groups', () => {
    const single = parseRerecordPlayRecordingsCli(['--bot', '--group', 'G1'])
    expect(single.bot).toBe(true)
    expect(single.groups).toEqual(['G1'])

    const csvAndRepeat = parseRerecordPlayRecordingsCli([
      '--bot',
      '--group',
      ' K9-RULES , K9-A5NMH ',
      '--group',
      'K9-MP,K9-UBERS,K9-LONG,K9-RULES',
    ])
    expect(csvAndRepeat.groups).toEqual(['K9-RULES', 'K9-A5NMH', 'K9-MP', 'K9-UBERS', 'K9-LONG'])

    // Every single group in ALL_BOT_RECORDING_GROUP_IDS (23 Normal + 10 K9) is accepted.
    const allGroups = parseRerecordPlayRecordingsCli([
      '--bot',
      '--group',
      ALL_BOT_RECORDING_GROUP_IDS.join(','),
    ])
    expect(allGroups.groups).toEqual(ALL_BOT_RECORDING_GROUP_IDS)
    for (const k9g of K9_RECORDING_GROUP_IDS) {
      expect(allGroups.groups).toContain(k9g)
    }

    // `--group` is also accepted with `--dir`.
    const withDir = parseRerecordPlayRecordingsCli(['--dir', '/tmp/bot-dir', '--group', 'K9-DIFF'])
    expect(withDir.dir).toBe('/tmp/bot-dir')
    expect(withDir.groups).toEqual(['K9-DIFF'])
  })

  it('rejects unknown --group, empty tokens, missing value, and --group without --bot/--dir', () => {
    expect(() => parseRerecordPlayRecordingsCli(['--group', 'K9-DIFF'])).toThrow(
      /--group requires --bot/,
    )
    expect(() => parseRerecordPlayRecordingsCli(['--bot', '--group', 'NO_SUCH_GROUP'])).toThrow(
      /unknown group/i,
    )
    expect(() => parseRerecordPlayRecordingsCli(['--bot', '--group', 'G1,G99'])).toThrow(
      /unknown group/i,
    )
    expect(() => parseRerecordPlayRecordingsCli(['--bot', '--group', 'k9-diff'])).toThrow(
      /unknown group/i,
    )
    for (const bad of ['', '   ', 'G1,', ',G1', 'G1,,G2', 'G1, ,G2']) {
      expect(() => parseRerecordPlayRecordingsCli(['--bot', '--group', bad]), bad).toThrow(
        /empty/i,
      )
    }
    expect(() => parseRerecordPlayRecordingsCli(['--bot', '--group'])).toThrow(/requires a value/)
    expect(() => parseRerecordPlayRecordingsCli(['--bot', '--group', '--check'])).toThrow(
      /requires a value/,
    )
  })

  it('parses valid --difficulty (0, 1, 2) and rejects out-of-range / non-integer values', () => {
    expect(parseRerecordPlayRecordingsCli(['--difficulty', '0']).difficulties).toEqual([0])
    expect(parseRerecordPlayRecordingsCli(['--difficulty', '1']).difficulties).toEqual([1])
    expect(parseRerecordPlayRecordingsCli(['--difficulty', '2']).difficulties).toEqual([2])
    expect(
      parseRerecordPlayRecordingsCli(['--difficulty', '0, 2', '--difficulty', '2,1']).difficulties,
    ).toEqual([0, 2, 1])

    for (const bad of ['-1', '3', '9', 'abc', '1.5', '+1', '01', 'normal']) {
      expect(() => parseRerecordPlayRecordingsCli(['--difficulty', bad]), bad).toThrow(
        /--difficulty: invalid value/,
      )
    }
    for (const empty of ['', '  ', '1,', ',2', '0,,1']) {
      expect(() => parseRerecordPlayRecordingsCli(['--difficulty', empty]), empty).toThrow(/empty/i)
    }
    expect(() => parseRerecordPlayRecordingsCli(['--difficulty'])).toThrow(/requires a value/)
    expect(() => parseRerecordPlayRecordingsCli(['--difficulty', '--bot'])).toThrow(
      /requires a value/,
    )
  })

  it('parses valid --class (0..6) and rejects out-of-range / non-integer values', () => {
    for (let c = 0; c <= 6; c++) {
      expect(parseRerecordPlayRecordingsCli(['--class', String(c)]).classes).toEqual([c])
    }
    expect(
      parseRerecordPlayRecordingsCli(['--class', '1,3', '--class', '5, 1, 6']).classes,
    ).toEqual([1, 3, 5, 6])

    for (const bad of ['-1', '7', '10', 'abc', '2.5', '+0', '01', 'sor']) {
      expect(() => parseRerecordPlayRecordingsCli(['--class', bad]), bad).toThrow(
        /--class: invalid value/,
      )
    }
    for (const empty of ['', ' ', '0,', ',6', '1,,3']) {
      expect(() => parseRerecordPlayRecordingsCli(['--class', empty]), empty).toThrow(/empty/i)
    }
    expect(() => parseRerecordPlayRecordingsCli(['--class'])).toThrow(/requires a value/)
    expect(() => parseRerecordPlayRecordingsCli(['--class', '--check'])).toThrow(/requires a value/)
  })

  it('composes --group, --difficulty, --class with --bot, --check, --allow-regression, --tiles, and positional names', () => {
    const opts = parseRerecordPlayRecordingsCli([
      '--bot',
      '--group',
      'K9-DIFF,K9-RULES',
      '--difficulty',
      '1',
      '--difficulty',
      '2',
      '--class',
      '1',
      '--check',
      '--allow-regression',
      '--tiles',
      'custom/tiles',
      'rec-a',
      'rec-b',
    ])
    expect(opts).toEqual({
      bot: true,
      groups: ['K9-DIFF', 'K9-RULES'],
      difficulties: [1, 2],
      classes: [1],
      check: true,
      allowRegression: true,
      tilesDir: 'custom/tiles',
      names: ['rec-a', 'rec-b'],
    })

    const helpLong = parseRerecordPlayRecordingsCli(['--help'])
    const helpShort = parseRerecordPlayRecordingsCli(['-h'])
    expect(helpLong.help).toBe(true)
    expect(helpShort.help).toBe(true)
    expect(RERECORD_PLAY_RECORDINGS_USAGE).toContain('--group')
    expect(RERECORD_PLAY_RECORDINGS_USAGE).toContain('--difficulty')
    expect(RERECORD_PLAY_RECORDINGS_USAGE).toContain('--class')
    expect(RERECORD_PLAY_RECORDINGS_USAGE).toContain('--bot')
    expect(RERECORD_PLAY_RECORDINGS_USAGE).toContain('--check')
    expect(RERECORD_PLAY_RECORDINGS_USAGE).toContain('--allow-regression')
  })
})

describe('[#2110] extractRecordingD2sClassId & matchesRerecordBundleFilters', () => {
  it('decodes .d2s class byte at offset +0x28 for classes 0..6 and ignores mismatched scenario.charClass', () => {
    const sample = parsePlayRecordingBundle113c(JSON.parse(readFileSync(SAMPLE_BUNDLE_PATH, 'utf8')))
    for (let cls = 0 as D2sCharClassId; cls <= 6; cls = (cls + 1) as D2sCharClassId) {
      const b64 = makeSyntheticD2sBase64(cls)
      expect(extractRecordingD2sClassId({ name: `cls-${String(cls)}`, d2sBase64: b64 })).toBe(cls)

      // Intentionally set scenario.charClass to a different value to prove `.d2s` +0x28 is authoritative.
      const patched: PlayRecordingBundle113c = {
        ...sample,
        d2sBase64: b64,
        scenario: { ...sample.scenario, charClass: (cls + 1) % 7, difficulty: (cls % 3) as RecordingDifficulty },
      }
      expect(
        matchesRerecordBundleFilters(patched, {
          difficultyFilter: new Set([(cls % 3) as RecordingDifficulty]),
          classFilter: new Set([cls]),
        }),
      ).toBe(true)
      expect(
        matchesRerecordBundleFilters(patched, {
          difficultyFilter: null,
          classFilter: new Set([((cls + 1) % 7) as D2sCharClassId]),
        }),
      ).toBe(false)
    }
  })

  it('handles multi-client bundles (primary d2sBase64 and Client 1 fallback) and rejects invalid/short saves', () => {
    const palB64 = makeSyntheticD2sBase64(3)
    const sorB64 = makeSyntheticD2sBase64(1)
    const barB64 = makeSyntheticD2sBase64(4)

    // Primary d2sBase64 present -> uses Client 1's primary save.
    expect(
      extractRecordingD2sClassId({
        name: 'mp-primary',
        d2sBase64: sorB64,
        scenario: {
          clients: [
            { clientId: 1, d2sBase64: sorB64 },
            { clientId: 2, d2sBase64: palB64 },
          ],
        },
      }),
    ).toBe(1)

    // Empty top-level d2sBase64 -> falls back to clientId=1 even when unordered.
    expect(
      extractRecordingD2sClassId({
        name: 'mp-fallback-c1',
        d2sBase64: '',
        scenario: {
          clients: [
            { clientId: 2, d2sBase64: barB64 },
            { clientId: 1, d2sBase64: palB64 },
          ],
        },
      }),
    ).toBe(3)

    // Fallback to clients[0] when clientId=1 is absent, and whitespace-only d2sBase64 falls back to Client 1.
    expect(
      extractRecordingD2sClassId({
        name: 'mp-fallback-first',
        d2sBase64: '',
        scenario: { clients: [{ clientId: 2, d2sBase64: barB64 }] },
      }),
    ).toBe(4)
    expect(
      extractRecordingD2sClassId({
        name: 'mp-whitespace-fallback',
        d2sBase64: '   \n\t  ',
        scenario: { clients: [{ clientId: 1, d2sBase64: palB64 }] },
      }),
    ).toBe(3)

    // Short (< 41 bytes), bad .d2s magic, out-of-range class byte (> 6), empty, and corrupt base64 fail loudly.
    expect(() =>
      extractRecordingD2sClassId({ name: 'too-short', d2sBase64: makeSyntheticD2sBase64(1, 40) }),
    ).toThrow(/too short/)
    expect(() =>
      extractRecordingD2sClassId({
        name: 'bad-magic',
        d2sBase64: Buffer.alloc(41, 0).toString('base64'),
      }),
    ).toThrow(/invalid \.d2s header magic 0x00000000/)
    expect(() =>
      extractRecordingD2sClassId({ name: 'bad-class-7', d2sBase64: makeSyntheticD2sBase64(7) }),
    ).toThrow(/invalid \.d2s class byte 7/)
    expect(() =>
      extractRecordingD2sClassId({ name: 'bad-class-255', d2sBase64: makeSyntheticD2sBase64(255) }),
    ).toThrow(/invalid \.d2s class byte 255/)
    expect(() => extractRecordingD2sClassId({ name: 'empty', d2sBase64: '' })).toThrow(
      /invalid or empty base64/,
    )
    expect(() => extractRecordingD2sClassId({ name: 'bad-b64', d2sBase64: '!!!not-b64!!!' })).toThrow(
      /invalid or empty base64/,
    )
  })

  it('decodes real committed K9-DIFF, K9-MP, K9-UBERS, and K9-LONG recording bundles cleanly', () => {
    const manifestPath = join(BOT_FIXTURES_ROOT, 'manifest.json')
    expect(existsSync(manifestPath)).toBe(true)
    const manifest = readPlayRecordingManifest(BOT_FIXTURES_ROOT)
    const targetGroups = new Set(['K9-DIFF', 'K9-MP', 'K9-UBERS', 'K9-LONG'])
    const sampleEntries = manifest.recordings.filter(
      (e) => e.group !== undefined && targetGroups.has(e.group),
    )
    const observedGroups = new Set(sampleEntries.map((e) => e.group))
    expect(observedGroups).toEqual(targetGroups)
    for (const entry of sampleEntries) {
      const bundle = parsePlayRecordingBundle113c(
        JSON.parse(readFileSync(join(BOT_FIXTURES_ROOT, `${entry.name}.d2play.json`), 'utf8')),
      )
      const cls = extractRecordingD2sClassId(bundle)
      expect(cls).toBeGreaterThanOrEqual(0)
      expect(cls).toBeLessThanOrEqual(6)
      expect(cls).toBe(bundle.scenario.charClass)
    }
  })
})

describe('[#2110] rerecordPlayRecordings — end-to-end intersection filtering', () => {
  it('filters by --group, --difficulty, --class, and positional names while leaving non-matching entries intact', async () => {
    const workDir = mkdtempSync(join(tmpdir(), 'd2w-rerecord-filter-'))
    try {
      const botDir = join(workDir, 'bot-recordings')
      const baseBundle = parsePlayRecordingBundle113c(
        JSON.parse(readFileSync(SAMPLE_BUNDLE_PATH, 'utf8')),
      )
      const baseClass = extractRecordingD2sClassId(baseBundle)
      const altClass = ((baseClass + 2) % 7) as D2sCharClassId

      const writeFixture = (
        name: string,
        difficulty: RecordingDifficulty,
        classId: D2sCharClassId,
      ): void => {
        const d2s = new Uint8Array(playRecordingBase64ToBytes(baseBundle.d2sBase64))
        if (d2s[D2S_CLASS_ID_OFFSET] !== classId) {
          d2s[D2S_CLASS_ID_OFFSET] = classId
          writeD2sChecksum(d2s)
        }
        const variant: PlayRecordingBundle113c = {
          ...baseBundle,
          name,
          d2sBase64: playRecordingBytesToBase64(d2s),
          scenario: {
            ...baseBundle.scenario,
            name,
            difficulty,
            charClass: classId,
          },
        }
        writeFileSync(join(botDir, `${name}.d2play.json`), JSON.stringify(variant))
        copyFileSync(SAMPLE_TRACE_PATH, join(botDir, `${name}.dll-trace.ndjson.gz`))
      }

      const frames = baseBundle.scenario.frames
      const inputs = baseBundle.scenario.inputs.length
      const compared = Math.max(0, frames - 2)
      const entries: PlayRecordingManifestEntry[] = [
        makeBotEntry('g1-norm-base', 'G1', {
          frames,
          inputs,
          dllFramesCompared: compared,
          dllMatchingFrames: 0,
          dllFirstDivergence: 3,
          dllFirstStateDivergence: 3,
          outcome: 'diverged',
        }),
        makeBotEntry('k9-diff-nm-base', 'K9-DIFF', {
          frames,
          inputs,
          dllFramesCompared: compared,
          dllMatchingFrames: 0,
          dllFirstDivergence: 3,
          dllFirstStateDivergence: 3,
          outcome: 'diverged',
        }),
        makeBotEntry('k9-diff-hell-alt', 'K9-DIFF', {
          frames,
          inputs,
          dllFramesCompared: compared,
          dllMatchingFrames: 0,
          dllFirstDivergence: 3,
          dllFirstStateDivergence: 3,
          outcome: 'diverged',
        }),
        makeBotEntry('k9-diff-blocked', 'K9-DIFF', {
          frames: 0,
          inputs: 0,
          dllFramesCompared: 0,
          dllMatchingFrames: 0,
          dllFirstDivergence: null,
          dllFirstStateDivergence: null,
          outcome: 'blocked',
          blockedError: 'synthetic blocked entry without bundle',
        }),
      ]
      writePlayRecordingManifestAtomic(botDir, { recordings: entries })
      writeFixture('g1-norm-base', 0, baseClass)
      writeFixture('k9-diff-nm-base', 1, baseClass)
      writeFixture('k9-diff-hell-alt', 2, altClass)
      // Deliberately do NOT write a bundle for `k9-diff-blocked`!

      const resolveAreaBootstrap = await getSharedBootstrapResolver()

      // 1. `--group G1` selects only `g1-norm-base` and preserves all 4 manifest entries.
      const g1Only = await rerecordPlayRecordings({
        dir: botDir,
        groups: ['G1'],
        check: true,
        resolveAreaBootstrap,
      })
      expect(g1Only.entries.map((e) => e.name)).toEqual(['g1-norm-base'])
      expect(g1Only.manifest.recordings).toHaveLength(4)

      // 2. `--group K9-DIFF --difficulty 0` matches 0 entries (without crashing on missing blocked bundle
      //    and without requiring resolveAreaBootstrap to load tiles!).
      const zeroMatch = await rerecordPlayRecordings({
        dir: botDir,
        groups: ['K9-DIFF'],
        difficulties: [0],
        check: true,
      })
      expect(zeroMatch.entries).toEqual([])
      expect(zeroMatch.failed).toBe(false)

      // 3. `--group K9-DIFF --class <baseClass>` matches only `k9-diff-nm-base` (skips blocked cleanly).
      //    Note: `g1-norm-base` has baseClass too, excluded by `--group K9-DIFF`; `k9-diff-hell-alt`
      //    has altClass, excluded by `--class`.
      const byGroupAndClass = await rerecordPlayRecordings({
        dir: botDir,
        groups: ['K9-DIFF'],
        classes: [baseClass],
        check: true,
        allowRegression: true,
        resolveAreaBootstrap,
      })
      expect(byGroupAndClass.entries.map((e) => e.name)).toEqual(['k9-diff-nm-base'])

      // 4. `--group K9-DIFF` without bundle filter includes the blocked entry (skippedBlocked=true)
      //    and composes with positional `names`.
      const blockedByPositional = await rerecordPlayRecordings({
        dir: botDir,
        groups: ['K9-DIFF'],
        names: ['k9-diff-blocked'],
        check: true,
      })
      expect(blockedByPositional.entries).toHaveLength(1)
      expect(blockedByPositional.entries[0]?.name).toBe('k9-diff-blocked')
      expect(blockedByPositional.entries[0]?.skippedBlocked).toBe(true)

      // 5. Intersection of `--group G1` and positional `k9-diff-nm-base` yields 0 matches cleanly.
      const disjointIntersection = await rerecordPlayRecordings({
        dir: botDir,
        groups: ['G1'],
        names: ['k9-diff-nm-base'],
        check: true,
      })
      expect(disjointIntersection.entries).toEqual([])
      expect(disjointIntersection.failed).toBe(false)

      // 6. Programmatic validation rejects invalid group/difficulty/class and `--group` on manual manifest.
      await expect(
        rerecordPlayRecordings({
          dir: botDir,
          groups: ['BAD_GROUP' as BotRecordingGroupId],
          check: true,
        }),
      ).rejects.toThrow(/unknown group/i)
      await expect(
        rerecordPlayRecordings({
          dir: botDir,
          difficulties: [3 as RecordingDifficulty],
          check: true,
        }),
      ).rejects.toThrow(/--difficulty: invalid value/)
      await expect(
        rerecordPlayRecordings({
          dir: botDir,
          classes: [7 as D2sCharClassId],
          check: true,
        }),
      ).rejects.toThrow(/--class: invalid value/)
      await expect(
        rerecordPlayRecordings({
          dir: resolve(PLAY_FIXTURES_ROOT, 'recordings'),
          groups: ['G1'],
          check: true,
        }),
      ).rejects.toThrow(/manual manifest/i)
    } finally {
      rmSync(workDir, { recursive: true, force: true })
    }
  }, 60_000)
})
