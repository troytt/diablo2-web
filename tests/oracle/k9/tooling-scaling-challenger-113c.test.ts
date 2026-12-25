/**
 * `#2110` (`[K9-16]`): Permanent hermetic adversarial regression tests covering:
 * 1. `tools/oracle/run-headless-oracle.sh` (via fast fake `wine`/`wineserver` shims):
 *    - Symlinks inside `D2/Save/` & `oracle/out/` & `D2/*.bin` are unlinked without touching targets
 *    - Hidden dotfiles, dash-prefixed filenames, and nested subdirectories are scrubbed
 *    - Paths containing spaces (`ORACLE_PREFIX`, `OUT`, `D2_ORACLE_ROOT`, scenario, save)
 *    - Output copy (`trace.ndjson`, `cover.ndjson`, `snap_2.ndjson`, `oracle.ndjson`) happens BEFORE scrub
 *      while `*.mpq` symlinks, `Game.exe`, `D2Game.dll`, and unrelated files stay intact
 *    - `DISPLAY` and `ORACLE_DISPLAY` both unset inside the Wine child environment
 *    - Invalid `ORACLE_PREFIX` forms (nonexistent, regular file, missing `drive_c/D2`, symlinked
 *      `drive_c`, symlinked `drive_c/D2`, symlinked `ORACLE_PREFIX`, whitespace, `/`) and
 *      `oraclePlayerPosRegistry` + `ORACLE_PREFIX` all fail closed without scrubbing
 *    - Empty `ORACLE_PREFIX=""` falls back to ephemeral `d2host-pfx.*` with 0 leaks
 *    - Non-zero Wine exit codes (`7`, `42`, `137`), missing `done` file, and `s2cOutOfFrame` header
 *      mismatch preserve exit status / fail closed, stop `wineserver`, and scrub pooled prefix
 *    - `wineserver -w` hang escalates to `wineserver -k9` + bounded `-w`
 *    - Mid-`cp -a` failure in ephemeral mode deletes partial `d2host-pfx.*` (0 leaks)
 *    - OOF <-> default binary swap (`d2oracle-oof.dll` <-> `d2oracle.dll`) on same pooled slot
 *    - `#2106` (`oracleSpawnPortal`/`oracleSpawnMonster`) & `#2107` (multi-client) flatteners preserved
 * 2. `tools/oracle/wine-prefix-pool.ts`:
 *    - Invalid `size`, missing/non-dir `basePrefixDir`, bad `dirPrefix`, bad `stopWineserverSync` args
 *    - Out-of-range worker indices, strict exclusivity where rejected overlap does NOT release lock
 *    - Sync & async callback throw recovery, sibling slot concurrency
 *    - Idempotent double-`dispose()`, post-dispose rejection, all-slot teardown despite `stopWineserver` throw
 *    - Real `cp -a` mid-seed rollback (0 leaked dirs, 0 leaked `SIGINT`/`SIGTERM` listeners)
 *    - Subprocess `SIGTERM` triggers `stopWineserver` + removes all `d2oracle-pool-*` dirs
 *    - `assertNoOraclePrefixConflict`, `buildHeadlessOracleEnv`, `countLeakedPrefixDirs`
 * 3. `tools/oracle/run-bot-parity-batch.ts` & `tools/oracle/bench-headless-oracle.ts`:
 *    - Empty/whitespace path flags, invalid `--concurrency`, explicit `ORACLE_PREFIX` rejected before seed
 *    - `--pool-wine-prefixes` x `--cover`: cache-only skips seeding; corrupt cached cover triggers backfill
 *      with pooled prefix + deterministic gzip (`OS=0x03`, `FLG=0`, `MTIME=0`); mixed batch with ZD,
 *      diverged (unlinks stale cover), genuine `otherThreadHits=1` (blocked + unlinks stale cover),
 *      missing `coverageRawBytes` (blocked + unlinks stale cover), and fatal error (`dispose()` runs)
 *    - `parseBenchCli`, `compareRawSha256Maps`, `hasBenchmarkErrors` edge cases
 * 4. `tools/oracle/rerecord-play-recordings.ts`:
 *    - Full invalid/valid CLI matrix for `--group`, `--difficulty`, `--class`, `--bot`/`--dir`
 *    - `.d2s` `+0x28` precedence over spoofed `scenario.charClass`, missing `difficulty` -> `0`,
 *      multi-client `clientId=1` fallback, truncated/out-of-range/bad-base64/empty-clients rejection
 *    - Full sweep across all 217 committed bot bundles (33 groups, 163/24/30 diff, all 7 classes,
 *      `0xAA55AA55` magic, filter consistency)
 *    - 0-match filter exits fast without loading packed tiles; non-`--check` preserves unmatched entries
 * 5. `docs/oracle/k9-summary.md` & R2 direct-Git structural invariants.
 */

import { spawn, spawnSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync, gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'

import {
  parsePlayRecordingBundle113c,
  playRecordingBase64ToBytes,
  playRecordingBytesToBase64,
} from '../../../src/server-host/index.ts'
import { ALL_BOT_RECORDING_GROUP_IDS } from '../../../tools/oracle/act-catalog-schema.ts'
import {
  compareRawSha256Maps,
  hasBenchmarkErrors,
  parseBenchCli,
  type BenchReport,
  type ConcurrencyLevelReport,
} from '../../../tools/oracle/bench-headless-oracle.ts'
import { checkDeterministicGzipHeader } from '../../../tools/oracle/k6/collect-play-coverage.ts'
import { readPlayRecordingManifest } from '../../../tools/oracle/play-recording-manifest.ts'
import { UngroundedQuestMilestoneMaskError } from '../../../tools/oracle/report-parity-metrics.ts'
import {
  D2S_CLASS_ID_OFFSET,
  extractRecordingD2sClassId,
  matchesRerecordBundleFilters,
  parseRerecordPlayRecordingsCli,
  rerecordPlayRecordings,
  type D2sCharClassId,
  type RecordingDifficulty,
} from '../../../tools/oracle/rerecord-play-recordings.ts'
import {
  parseBotParityBatchCli,
  runBotParityBatch,
} from '../../../tools/oracle/run-bot-parity-batch.ts'
import {
  EPHEMERAL_WINE_PREFIX_DIR_PREFIX,
  WINE_PREFIX_POOL_DIR_PREFIX,
  assertNoOraclePrefixConflict,
  buildHeadlessOracleEnv,
  countLeakedPrefixDirs,
  createWinePrefixPool,
  stopWineserverSync,
} from '../../../tools/oracle/wine-prefix-pool.ts'
import { getSharedBootstrapResolver } from '../play/play-recording-suite-helper.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const RUN_HEADLESS_SRC = resolve(REPO_ROOT, 'tools/oracle/run-headless-oracle.sh')
const BOT_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/play/bot-recordings')
const MANUAL_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/play/recordings')
const K9_COV_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/k9-coverage')
const ACT1_CATALOG_PATH = resolve(REPO_ROOT, 'tools/oracle/act1-normal-catalog.json')
const SUMMARY_PATH = resolve(REPO_ROOT, 'docs/oracle/k9-summary.md')
const TSX_BIN = resolve(REPO_ROOT, 'node_modules/.bin/tsx')

interface ShimHarness {
  readonly work: string
  readonly scriptCopy: string
  readonly fakeRoot: string
  readonly fakeBuild: string
  readonly basePrefix: string
  readonly realMpq: string
  readonly savePath: string
  readonly savePath2: string
  readonly logFile: string
}

function createShimHarness(work: string, opts: { readonly withSpaces?: boolean } = {}): ShimHarness {
  const repoSub = opts.withSpaces === true ? 'repo dir' : 'repo'
  const rootSub = opts.withSpaces === true ? 'oracle root' : 'oracle-root'
  const buildSub = opts.withSpaces === true ? 'build dir' : 'build'
  const oracleDir = join(work, repoSub, 'tools', 'oracle')
  mkdirSync(join(oracleDir, 'hook'), { recursive: true })
  mkdirSync(join(oracleDir, 'headless'), { recursive: true })

  const scriptCopy = join(oracleDir, 'run-headless-oracle.sh')
  copyFileSync(RUN_HEADLESS_SRC, scriptCopy)
  chmodSync(scriptCopy, 0o755)
  for (const sub of ['hook/build.sh', 'headless/build.sh']) {
    const p = join(oracleDir, sub)
    writeFileSync(p, '#!/usr/bin/env bash\nexit 0\n')
    chmodSync(p, 0o755)
  }

  const fakeBuild = join(work, buildSub)
  mkdirSync(fakeBuild, { recursive: true })
  writeFileSync(join(fakeBuild, 'd2oracle.dll'), 'DEFAULT_DLL')
  writeFileSync(join(fakeBuild, 'd2host-113c.exe'), 'DEFAULT_EXE')
  writeFileSync(join(fakeBuild, 'd2oracle-oof.dll'), 'OOF_DLL')
  writeFileSync(join(fakeBuild, 'd2host-113c-oof.exe'), 'OOF_EXE')

  const fakeRoot = join(work, rootSub)
  const wineDir = join(fakeRoot, 'wine', 'root', 'usr', 'lib', 'x86_64-linux-gnu', 'wine')
  const basePrefix = join(fakeRoot, 'wine', 'prefix')
  mkdirSync(wineDir, { recursive: true })
  mkdirSync(join(basePrefix, 'drive_c', 'D2', 'Save'), { recursive: true })
  mkdirSync(join(basePrefix, 'drive_c', 'oracle', 'out'), { recursive: true })
  mkdirSync(join(basePrefix, 'drive_c', 'users', 'tester', 'Temp'), { recursive: true })
  mkdirSync(join(basePrefix, 'drive_c', 'users', 'tester', 'AppData', 'Local', 'Temp'), {
    recursive: true,
  })
  writeFileSync(join(basePrefix, 'drive_c', 'D2', 'Game.exe'), 'BASE_GAME')
  writeFileSync(join(basePrefix, 'drive_c', 'D2', 'D2Game.dll'), 'BASE_D2GAME')
  writeFileSync(join(basePrefix, 'drive_c', 'D2', 'readme.txt'), 'KEEP_README')
  const realMpq = join(work, 'd2data-real.mpq')
  writeFileSync(realMpq, 'MPQ_PAYLOAD')
  symlinkSync(realMpq, join(basePrefix, 'drive_c', 'D2', 'd2data.mpq'))

  const logFile = join(work, 'shim.log')
  const wineShim = join(wineDir, 'wine')
  writeFileSync(
    wineShim,
    `#!/usr/bin/env bash
set -euo pipefail
dll_tag="$(cat "$WINEPREFIX/drive_c/D2/d2oracle.dll" 2>/dev/null || echo missing)"
exe_tag="$(cat "$WINEPREFIX/drive_c/D2/d2host-113c.exe" 2>/dev/null || echo missing)"
echo "WINE pfx=$WINEPREFIX dll=$dll_tag exe=$exe_tag disp=\${DISPLAY-<unset>} odisp=\${ORACLE_DISPLAY-<unset>} args=$*" >> "$SHIM_LOG"
if [ -n "\${SHIM_WINE_RC:-}" ] && [ "$SHIM_WINE_RC" != "0" ]; then
  printf 'failure-log\\n' > "$WINEPREFIX/drive_c/oracle/out/log.txt"
  printf 'dirty-fog\\n' > "$WINEPREFIX/drive_c/D2/D2999999.txt"
  printf 'dirty-bnet\\n' > "$WINEPREFIX/drive_c/D2/BnetLog.txt"
  printf 'dirty-bin\\n' > "$WINEPREFIX/drive_c/D2/dump.bin"
  printf 'dirty-dot\\n' > "$WINEPREFIX/drive_c/D2/Save/.dirty_fail"
  exit "$SHIM_WINE_RC"
fi
oof_val="\${SHIM_OOF_HDR:-}"
if [ -z "$oof_val" ]; then
  if [ "$dll_tag" = "OOF_DLL" ]; then oof_val=true; else oof_val=false; fi
fi
printf '{"type":"hdr","s2cOutOfFrame":%s}\\n{"frame":3,"s2c":[]}\\n' "$oof_val" > "$WINEPREFIX/drive_c/oracle/out/trace.ndjson"
printf 'COVER_PAYLOAD\\n' > "$WINEPREFIX/drive_c/oracle/out/cover.ndjson"
printf 'SNAP2_PAYLOAD\\n' > "$WINEPREFIX/drive_c/oracle/out/snap_2.ndjson"
printf 'ORACLE_PAYLOAD\\n' > "$WINEPREFIX/drive_c/oracle/out/oracle.ndjson"
printf 'dot-out\\n' > "$WINEPREFIX/drive_c/oracle/out/.hidden_out"
mkdir -p "$WINEPREFIX/drive_c/oracle/out/nested"
printf 'nest-out\\n' > "$WINEPREFIX/drive_c/oracle/out/nested/item"
printf 'dot-save\\n' > "$WINEPREFIX/drive_c/D2/Save/.hidden_save"
printf 'fog\\n' > "$WINEPREFIX/drive_c/D2/D2261212.txt"
printf 'bnet\\n' > "$WINEPREFIX/drive_c/D2/BnetLog.txt"
printf 'bin\\n' > "$WINEPREFIX/drive_c/D2/skills.bin"
printf 'tmp1\\n' > "$WINEPREFIX/drive_c/users/tester/Temp/a.tmp"
printf 'tmp2\\n' > "$WINEPREFIX/drive_c/users/tester/AppData/Local/Temp/b.tmp"
if [ "\${SHIM_NO_DONE:-0}" != "1" ]; then
  touch "$WINEPREFIX/drive_c/oracle/out/done"
fi
echo "[d2host-113c] done: frames=10 seed=7 diff=0 init_ms=1.0 sim_ms=2.0 total_ms=3.0 effective_fps=3333.3 players=1"
`,
  )
  chmodSync(wineShim, 0o755)

  const wsShim = join(wineDir, 'wineserver')
  writeFileSync(
    wsShim,
    `#!/usr/bin/env bash
set -euo pipefail
echo "WINESERVER pfx=$WINEPREFIX arg=\${1:-}" >> "$SHIM_LOG"
if [ "\${1:-}" = "-k9" ]; then
  touch "$WINEPREFIX/.k9_marker" 2>/dev/null || true
  exit 0
fi
if [ "\${1:-}" = "-w" ] && [ "\${SHIM_WS_HANG:-0}" = "1" ] && [ ! -f "$WINEPREFIX/.k9_marker" ]; then
  sleep 20
fi
exit 0
`,
  )
  chmodSync(wsShim, 0o755)

  const saveDir = opts.withSpaces === true ? join(work, 'save dir') : work
  mkdirSync(saveDir, { recursive: true })
  const savePath = join(saveDir, 'hero one.d2s')
  const savePath2 = join(saveDir, 'hero two.d2s')
  writeFileSync(savePath, makeD2sBytes(3))
  writeFileSync(savePath2, makeD2sBytes(1))

  return { work, scriptCopy, fakeRoot, fakeBuild, basePrefix, realMpq, savePath, savePath2, logFile }
}

function makeD2sBytes(classByte: number, length = 64, magic = 0xaa55aa55): Uint8Array {
  const buf = new Uint8Array(length)
  if (length >= 4) {
    buf[0] = magic & 0xff
    buf[1] = (magic >>> 8) & 0xff
    buf[2] = (magic >>> 16) & 0xff
    buf[3] = (magic >>> 24) & 0xff
  }
  if (length > D2S_CLASS_ID_OFFSET) {
    buf[D2S_CLASS_ID_OFFSET] = classByte & 0xff
  }
  return buf
}

function clonePrefix(src: string, dst: string): void {
  mkdirSync(dst, { recursive: true })
  const res = spawnSync('cp', ['-a', `${src}/.`, `${dst}/`], { encoding: 'utf8' })
  if (res.status !== 0) {
    throw new Error(`cp -a failed: ${res.stderr}`)
  }
}

function makeDummyLevel(overrides: Partial<ConcurrencyLevelReport> = {}): ConcurrencyLevelReport {
  return {
    prefixMode: 'pooled',
    concurrency: 1,
    recordingCount: 1,
    totalFrames: 100,
    poolSeedWallMs: 10,
    batchWallMs: 100,
    batchWallExclSeedMs: 90,
    speedupVsSerial: 1,
    speedupVsEphemeralSameConcurrency: 1,
    speedupVsEphemeralSameConcurrencyExclSeed: 1,
    aggregateFps: 1000,
    sumWrapperWallMs: 90,
    sumHostTotalMs: 50,
    sumHostInitMs: 20,
    sumHostSimMs: 30,
    meanWrapperWallMs: 90,
    meanHostInitMs: 20,
    meanHostSimMs: 30,
    meanHostTotalMs: 50,
    meanWrapperOverheadMs: 40,
    failures: 0,
    totalRetries: 0,
    byteIdentityMatched: 1,
    byteIdentityChecked: 1,
    byteIdentityAllMatch: true,
    leakedPrefixDirs: 0,
    recordings: [],
    ...overrides,
  }
}

function makeDummyReport(overrides: Partial<BenchReport> = {}): BenchReport {
  return {
    timestampIso: '2026-01-01T00:00:00.000Z',
    host: {
      cpuModel: 'test-cpu',
      logicalCpus: 4,
      ramGiB: 16,
      platform: 'linux',
      arch: 'x64',
      nodeVersion: 'v24.0.0',
      wineVersion: 'wine-10.0',
    },
    recordingCount: 1,
    totalFrames: 100,
    poolWinePrefixes: true,
    buildWarmupMs: 5,
    ts: null,
    baselineParity: null,
    wine: [makeDummyLevel()],
    pooledComparison: null,
    ...overrides,
  }
}

describe('[#2110 Challenger] run-headless-oracle.sh adversarial shim probes', () => {
  it('handles spaces in all paths, copies outputs before scrub, removes dotfiles/dash-files/subdirs, preserves symlink targets and D2 base files, and unsets DISPLAY + ORACLE_DISPLAY', () => {
    const work = mkdtempSync(join(tmpdir(), 'd2w-c2110-sh-'))
    try {
      const h = createShimHarness(work, { withSpaces: true })
      const pfx = join(work, 'pooled prefix with spaces')
      clonePrefix(h.basePrefix, pfx)

      // External victim targets pointed to by symlinks inside Save/, oracle/out/, and D2/*.bin.
      const victimDir = join(work, 'victim dir')
      mkdirSync(victimDir, { recursive: true })
      const victimDirSentinel = join(victimDir, 'sentinel.txt')
      writeFileSync(victimDirSentinel, 'KEEP_DIR_SENTINEL')
      const victimOutFile = join(work, 'victim-out.txt')
      writeFileSync(victimOutFile, 'KEEP_OUT_FILE')
      const victimBinFile = join(work, 'victim-bin.bin')
      writeFileSync(victimBinFile, 'KEEP_BIN_FILE')

      symlinkSync(victimDir, join(pfx, 'drive_c', 'D2', 'Save', 'evil-dir'))
      symlinkSync(victimOutFile, join(pfx, 'drive_c', 'oracle', 'out', 'evil-file'))
      symlinkSync(victimBinFile, join(pfx, 'drive_c', 'D2', 'evil-link.bin'))
      writeFileSync(join(pfx, 'drive_c', 'D2', 'Save', '.pre-dot'), 'stale')
      writeFileSync(join(pfx, 'drive_c', 'D2', 'Save', '-dash-name.d2s'), 'stale')
      mkdirSync(join(pfx, 'drive_c', 'D2', 'Save', 'nested-save-dir'), { recursive: true })
      writeFileSync(join(pfx, 'drive_c', 'D2', 'Save', 'nested-save-dir', 'old.d2s'), 'stale')
      writeFileSync(join(pfx, 'drive_c', 'oracle', 'out', '.pre-out-dot'), 'stale')
      writeFileSync(join(pfx, 'drive_c', 'oracle', 'menu.txt'), 'stale')

      const scnDir = join(work, 'scn dir')
      const outDir = join(work, 'out dir')
      mkdirSync(scnDir, { recursive: true })
      mkdirSync(outDir, { recursive: true })
      const scnPath = join(scnDir, 'my scenario.json')
      const outPath = join(outDir, 'my trace.ndjson')
      writeFileSync(
        scnPath,
        JSON.stringify({
          frames: 10,
          seed: 7,
          save: h.savePath,
          charName: 'HeroOne',
          oracleS2cOutOfFrame: true,
          inputs: [],
        }),
      )

      const res = spawnSync('bash', [h.scriptCopy, scnPath, outPath], {
        encoding: 'utf8',
        timeout: 15_000,
        env: {
          ...process.env,
          DISPLAY: ':99',
          ORACLE_DISPLAY: ':42',
          D2_ORACLE_ROOT: h.fakeRoot,
          ORACLE_BUILD: h.fakeBuild,
          ORACLE_PREFIX: pfx,
          SHIM_LOG: h.logFile,
        },
      })
      expect(res.status, res.stderr).toBe(0)

      // External symlink targets MUST remain untouched.
      expect(readFileSync(victimDirSentinel, 'utf8')).toBe('KEEP_DIR_SENTINEL')
      expect(readFileSync(victimOutFile, 'utf8')).toBe('KEEP_OUT_FILE')
      expect(readFileSync(victimBinFile, 'utf8')).toBe('KEEP_BIN_FILE')

      // Outputs MUST have been copied BEFORE scrub.
      expect(readFileSync(outPath, 'utf8')).toContain('"s2cOutOfFrame":true')
      expect(readFileSync(join(`${outPath}.d`, 'cover.ndjson'), 'utf8')).toBe('COVER_PAYLOAD\n')
      expect(readFileSync(join(`${outPath}.d`, 'snap_2.ndjson'), 'utf8')).toBe('SNAP2_PAYLOAD\n')
      expect(readFileSync(join(`${outPath}.d`, 'oracle.ndjson'), 'utf8')).toBe('ORACLE_PAYLOAD\n')

      // Pooled prefix runtime state MUST be completely empty (including dotfiles & dash-files).
      expect(readdirSync(join(pfx, 'drive_c', 'oracle', 'out'))).toEqual([])
      expect(readdirSync(join(pfx, 'drive_c', 'D2', 'Save'))).toEqual([])
      expect(existsSync(join(pfx, 'drive_c', 'oracle', 'scenario.txt'))).toBe(false)
      expect(existsSync(join(pfx, 'drive_c', 'oracle', 'menu.txt'))).toBe(false)
      expect(readdirSync(join(pfx, 'drive_c', 'users', 'tester', 'Temp'))).toEqual([])
      expect(
        readdirSync(join(pfx, 'drive_c', 'users', 'tester', 'AppData', 'Local', 'Temp')),
      ).toEqual([])
      const d2Entries = readdirSync(join(pfx, 'drive_c', 'D2'))
      expect(d2Entries.filter((f) => f.endsWith('.bin'))).toEqual([])
      expect(d2Entries.filter((f) => /^D2.*\.txt$/.test(f) || f === 'BnetLog.txt')).toEqual([])

      // Base install files and MPQ symlink MUST survive untouched.
      expect(lstatSync(join(pfx, 'drive_c', 'D2', 'd2data.mpq')).isSymbolicLink()).toBe(true)
      expect(readFileSync(join(pfx, 'drive_c', 'D2', 'Game.exe'), 'utf8')).toBe('BASE_GAME')
      expect(readFileSync(join(pfx, 'drive_c', 'D2', 'D2Game.dll'), 'utf8')).toBe('BASE_D2GAME')
      expect(readFileSync(join(pfx, 'drive_c', 'D2', 'readme.txt'), 'utf8')).toBe('KEEP_README')

      // Both DISPLAY and ORACLE_DISPLAY unset; wineserver -k followed by -w.
      const logLines = readFileSync(h.logFile, 'utf8').trim().split('\n')
      expect(logLines[0]).toContain('disp=<unset> odisp=<unset>')
      expect(logLines[1]).toContain('WINESERVER')
      expect(logLines[1]).toContain('arg=-k')
      expect(logLines[2]).toContain('arg=-w')
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('rejects broken/invalid ORACLE_PREFIX forms & playerPos+pool, and falls back to ephemeral on empty ORACLE_PREFIX=""', () => {
    const work = mkdtempSync(join(tmpdir(), 'd2w-c2110-inv-'))
    try {
      const h = createShimHarness(work)
      const scnPath = join(work, 'scn.json')
      writeFileSync(
        scnPath,
        JSON.stringify({ frames: 10, seed: 1, save: h.savePath, charName: 'Hero', inputs: [] }),
      )

      const regFile = join(work, 'regular-file')
      writeFileSync(regFile, 'x')
      const noD2 = join(work, 'no-d2')
      mkdirSync(join(noD2, 'drive_c'), { recursive: true })
      const realTarget = join(work, 'real-target')
      clonePrefix(h.basePrefix, realTarget)
      writeFileSync(join(realTarget, 'drive_c', 'D2', 'Save', 'keep.d2s'), 'INTACT')
      const symPfx = join(work, 'sym-pfx')
      symlinkSync(realTarget, symPfx)
      const symDriveC = join(work, 'sym-drivec')
      mkdirSync(symDriveC, { recursive: true })
      symlinkSync(join(realTarget, 'drive_c'), join(symDriveC, 'drive_c'))
      const symD2 = join(work, 'sym-d2')
      mkdirSync(join(symD2, 'drive_c'), { recursive: true })
      symlinkSync(join(realTarget, 'drive_c', 'D2'), join(symD2, 'drive_c', 'D2'))

      for (const [label, badPfx] of [
        ['missing', join(work, 'does-not-exist')],
        ['regfile', regFile],
        ['no-d2', noD2],
        ['sym-pfx', symPfx],
        ['sym-drivec', symDriveC],
        ['sym-d2', symD2],
        ['whitespace', '   '],
        ['root', '/'],
      ] as const) {
        const res = spawnSync('bash', [h.scriptCopy, scnPath, join(work, `${label}.ndjson`)], {
          encoding: 'utf8',
          timeout: 15_000,
          env: {
            ...process.env,
            D2_ORACLE_ROOT: h.fakeRoot,
            ORACLE_BUILD: h.fakeBuild,
            ORACLE_PREFIX: badPfx,
            SHIM_LOG: h.logFile,
          },
        })
        expect(res.status, label).not.toBe(0)
        expect(res.stderr, label).toMatch(/invalid ORACLE_PREFIX/)
      }
      expect(readFileSync(join(realTarget, 'drive_c', 'D2', 'Save', 'keep.d2s'), 'utf8')).toBe(
        'INTACT',
      )

      // oraclePlayerPosRegistry must reject explicit ORACLE_PREFIX before scrubbing.
      const ppScn = join(work, 'pp.json')
      writeFileSync(
        ppScn,
        JSON.stringify({
          frames: 10,
          seed: 1,
          save: h.savePath,
          charName: 'Hero',
          oracleS2cOutOfFrame: true,
          oraclePlayerPosRegistry: true,
          inputs: [],
        }),
      )
      const ppRes = spawnSync('bash', [h.scriptCopy, ppScn, join(work, 'pp.ndjson')], {
        encoding: 'utf8',
        timeout: 15_000,
        env: {
          ...process.env,
          D2_ORACLE_ROOT: h.fakeRoot,
          ORACLE_BUILD: h.fakeBuild,
          ORACLE_PREFIX: realTarget,
          SHIM_LOG: h.logFile,
        },
      })
      expect(ppRes.status).not.toBe(0)
      expect(readFileSync(join(realTarget, 'drive_c', 'D2', 'Save', 'keep.d2s'), 'utf8')).toBe(
        'INTACT',
      )
      expect(existsSync(h.logFile)).toBe(false)

      // Empty ORACLE_PREFIX="" falls back cleanly to ephemeral d2host-pfx.* and leaves 0 leaks.
      const ephTmp = join(work, 'eph-tmp')
      mkdirSync(ephTmp, { recursive: true })
      const empRes = spawnSync('bash', [h.scriptCopy, scnPath, join(work, 'emp.ndjson')], {
        encoding: 'utf8',
        timeout: 15_000,
        env: {
          ...process.env,
          D2_ORACLE_ROOT: h.fakeRoot,
          ORACLE_BUILD: h.fakeBuild,
          ORACLE_PREFIX: '',
          TMPDIR: ephTmp,
          SHIM_LOG: h.logFile,
        },
      })
      expect(empRes.status, empRes.stderr).toBe(0)
      expect(countLeakedPrefixDirs(ephTmp)).toBe(0)
      expect(readFileSync(h.logFile, 'utf8')).toContain(
        `pfx=${join(ephTmp, EPHEMERAL_WINE_PREFIX_DIR_PREFIX)}`,
      )
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('preserves exit codes 7/42/137, rejects missing done and OOF header mismatch, escalates hung wineserver -w to -k9, and cleans up on mid-cp ephemeral failure', () => {
    const work = mkdtempSync(join(tmpdir(), 'd2w-c2110-rc-'))
    let unreadablePath: string | null = null
    try {
      const h = createShimHarness(work)
      const pfx = join(work, 'pfx')
      clonePrefix(h.basePrefix, pfx)
      const scnPath = join(work, 'scn.json')
      writeFileSync(
        scnPath,
        JSON.stringify({ frames: 10, seed: 1, save: h.savePath, charName: 'Hero', inputs: [] }),
      )

      for (const code of [7, 42, 137]) {
        const log = join(work, `rc-${code}.log`)
        const res = spawnSync('bash', [h.scriptCopy, scnPath, join(work, `rc-${code}.ndjson`)], {
          encoding: 'utf8',
          timeout: 15_000,
          env: {
            ...process.env,
            D2_ORACLE_ROOT: h.fakeRoot,
            ORACLE_BUILD: h.fakeBuild,
            ORACLE_PREFIX: pfx,
            SHIM_LOG: log,
            SHIM_WINE_RC: String(code),
          },
        })
        expect(res.status, `exit ${code}`).toBe(code)
        expect(readdirSync(join(pfx, 'drive_c', 'D2', 'Save'))).toEqual([])
        expect(readdirSync(join(pfx, 'drive_c', 'oracle', 'out'))).toEqual([])
        expect(readdirSync(join(pfx, 'drive_c', 'D2')).filter((f) => f.endsWith('.bin'))).toEqual(
          [],
        )
        const wsLines = readFileSync(log, 'utf8')
          .split('\n')
          .filter((l) => l.startsWith('WINESERVER'))
        expect(wsLines.map((l) => l.split('arg=')[1])).toEqual(['-k', '-w'])
      }

      // Missing `done` file fails closed with exit 1 and scrubs.
      const noDoneRes = spawnSync('bash', [h.scriptCopy, scnPath, join(work, 'nodone.ndjson')], {
        encoding: 'utf8',
        timeout: 15_000,
        env: {
          ...process.env,
          D2_ORACLE_ROOT: h.fakeRoot,
          ORACLE_BUILD: h.fakeBuild,
          ORACLE_PREFIX: pfx,
          SHIM_LOG: join(work, 'nodone.log'),
          SHIM_NO_DONE: '1',
        },
      })
      expect(noDoneRes.status).toBe(1)
      expect(readdirSync(join(pfx, 'drive_c', 'oracle', 'out'))).toEqual([])

      // Trace header s2cOutOfFrame mismatch fails closed with exit 1 and scrubs.
      const hdrMisRes = spawnSync('bash', [h.scriptCopy, scnPath, join(work, 'hdrmis.ndjson')], {
        encoding: 'utf8',
        timeout: 15_000,
        env: {
          ...process.env,
          D2_ORACLE_ROOT: h.fakeRoot,
          ORACLE_BUILD: h.fakeBuild,
          ORACLE_PREFIX: pfx,
          SHIM_LOG: join(work, 'hdrmis.log'),
          SHIM_OOF_HDR: 'true',
        },
      })
      expect(hdrMisRes.status).toBe(1)
      expect(hdrMisRes.stderr).toMatch(/s2cOutOfFrame/)
      expect(readdirSync(join(pfx, 'drive_c', 'oracle', 'out'))).toEqual([])

      // Hung `wineserver -w` escalates to `-k9` + bounded `-w`.
      const hangLog = join(work, 'hang.log')
      const hangRes = spawnSync('bash', [h.scriptCopy, scnPath, join(work, 'hang.ndjson')], {
        encoding: 'utf8',
        timeout: 15_000,
        env: {
          ...process.env,
          D2_ORACLE_ROOT: h.fakeRoot,
          ORACLE_BUILD: h.fakeBuild,
          ORACLE_PREFIX: pfx,
          SHIM_LOG: hangLog,
          SHIM_WS_HANG: '1',
          ORACLE_WINESERVER_WAIT_SECS: '1',
          ORACLE_WINESERVER_KILL9_WAIT_SECS: '1',
        },
      })
      expect(hangRes.status, hangRes.stderr).toBe(0)
      const hangWs = readFileSync(hangLog, 'utf8')
        .split('\n')
        .filter((l) => l.startsWith('WINESERVER'))
        .map((l) => l.split('arg=')[1])
      expect(hangWs).toEqual(['-k', '-w', '-k9', '-w'])

      // Mid-`cp -a` failure in ephemeral mode leaves 0 leaked d2host-pfx.* directories.
      unreadablePath = join(h.basePrefix, 'drive_c', 'unreadable.dat')
      writeFileSync(unreadablePath, 'locked')
      chmodSync(unreadablePath, 0o000)
      const ephFailTmp = join(work, 'eph-fail-tmp')
      mkdirSync(ephFailTmp, { recursive: true })
      const envNoPfx: NodeJS.ProcessEnv = {
        ...process.env,
        D2_ORACLE_ROOT: h.fakeRoot,
        ORACLE_BUILD: h.fakeBuild,
        TMPDIR: ephFailTmp,
        SHIM_LOG: join(work, 'cpfail.log'),
      }
      delete envNoPfx.ORACLE_PREFIX
      const cpFailRes = spawnSync('bash', [h.scriptCopy, scnPath, join(work, 'cpfail.ndjson')], {
        encoding: 'utf8',
        timeout: 15_000,
        env: envNoPfx,
      })
      expect(cpFailRes.status).not.toBe(0)
      expect(countLeakedPrefixDirs(ephFailTmp)).toBe(0)
    } finally {
      if (unreadablePath !== null && existsSync(unreadablePath)) {
        chmodSync(unreadablePath, 0o644)
      }
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('preserves #2106 spawnportal/spawnmonster and #2107 multi-client flatteners and swaps OOF/default binaries on the same pooled slot', () => {
    const work = mkdtempSync(join(tmpdir(), 'd2w-c2110-flt-'))
    try {
      const h = createShimHarness(work)
      const pfx = join(work, 'pfx')
      clonePrefix(h.basePrefix, pfx)

      // Malformed multi-client (duplicate clientId) rejected with non-zero status.
      const badMp = join(work, 'bad-mp.json')
      writeFileSync(
        badMp,
        JSON.stringify({
          frames: 15,
          seed: 1,
          save: h.savePath,
          charName: 'P1',
          oracleS2cOutOfFrame: true,
          clients: [
            { clientId: 1, charName: 'P1', save: h.savePath },
            { clientId: 1, charName: 'P2', save: h.savePath2 },
          ],
          inputs: [],
        }),
      )
      const badMpRes = spawnSync('bash', [h.scriptCopy, badMp, join(work, 'bad-mp.ndjson')], {
        encoding: 'utf8',
        timeout: 15_000,
        env: { ...process.env, D2_ORACLE_ROOT: h.fakeRoot, ORACLE_BUILD: h.fakeBuild },
      })
      expect(badMpRes.status).not.toBe(0)
      expect(badMpRes.stderr).toMatch(/duplicate clientId/)

      // #2106 oracleSpawnPortal + oracleSpawnMonster flattened cleanly (OOF=1).
      const uberScn = join(work, 'uber.json')
      const uberOut = join(work, 'uber.ndjson')
      writeFileSync(
        uberScn,
        JSON.stringify({
          frames: 20,
          seed: 42,
          difficulty: 2,
          save: h.savePath,
          charName: 'UberPal',
          oracleS2cOutOfFrame: true,
          oracleSpawnPortal: [{ frame: 5, destLevel: 136, dx: 2, dy: -3 }],
          oracleSpawnMonster: [
            { frame: 8, classId: 333, dx: 4, dy: 1, maxRadius: 6, flags: 0xff },
          ],
          inputs: [],
        }),
      )
      const uberRes = spawnSync('bash', [h.scriptCopy, uberScn, uberOut], {
        encoding: 'utf8',
        timeout: 15_000,
        env: {
          ...process.env,
          D2_ORACLE_ROOT: h.fakeRoot,
          ORACLE_BUILD: h.fakeBuild,
          ORACLE_PREFIX: pfx,
          SHIM_LOG: h.logFile,
        },
      })
      expect(uberRes.status, uberRes.stderr).toBe(0)
      const flattened = readFileSync(join(`${uberOut}.d`, 'scenario.txt'), 'utf8')
      expect(flattened).toContain('spawnportal 5 136 2 -3 60 0')
      expect(flattened).toContain('spawnmonster 8 333 4 1 6 ff')

      // Swap back to default (OOF=0), then OOF=1 multi-client on the exact same pooled slot.
      const defScn = join(work, 'def.json')
      writeFileSync(
        defScn,
        JSON.stringify({
          frames: 10,
          seed: 1,
          save: h.savePath,
          charName: 'DefChr',
          oracleS2cOutOfFrame: false,
          inputs: [],
        }),
      )
      const defRes = spawnSync('bash', [h.scriptCopy, defScn, join(work, 'def.ndjson')], {
        encoding: 'utf8',
        timeout: 15_000,
        env: {
          ...process.env,
          D2_ORACLE_ROOT: h.fakeRoot,
          ORACLE_BUILD: h.fakeBuild,
          ORACLE_PREFIX: pfx,
          SHIM_LOG: h.logFile,
        },
      })
      expect(defRes.status, defRes.stderr).toBe(0)

      const mpScn = join(work, 'mp.json')
      const mpOut = join(work, 'mp.ndjson')
      writeFileSync(
        mpScn,
        JSON.stringify({
          frames: 15,
          seed: 9,
          save: h.savePath,
          charName: 'MpHost',
          oracleS2cOutOfFrame: true,
          clients: [
            { clientId: 1, charName: 'MpHost', joinFrame: 2, save: h.savePath },
            { clientId: 2, charName: 'MpAlly', joinFrame: 4, save: h.savePath2 },
          ],
          inputs: [{ frame: 5, clientId: 2, c2s: '6d' }],
        }),
      )
      const mpRes = spawnSync('bash', [h.scriptCopy, mpScn, mpOut], {
        encoding: 'utf8',
        timeout: 15_000,
        env: {
          ...process.env,
          D2_ORACLE_ROOT: h.fakeRoot,
          ORACLE_BUILD: h.fakeBuild,
          ORACLE_PREFIX: pfx,
          SHIM_LOG: h.logFile,
        },
      })
      expect(mpRes.status, mpRes.stderr).toBe(0)
      expect(readFileSync(join(`${mpOut}.d`, 'scenario.txt'), 'utf8')).toContain(
        'client 2 4 MpAlly Save\\MpAlly.d2s',
      )
      expect(readdirSync(join(pfx, 'drive_c', 'D2', 'Save'))).toEqual([])

      const wineLines = readFileSync(h.logFile, 'utf8')
        .split('\n')
        .filter((l) => l.startsWith('WINE '))
      expect(wineLines[0]).toContain('dll=OOF_DLL exe=OOF_EXE')
      expect(wineLines[1]).toContain('dll=DEFAULT_DLL exe=DEFAULT_EXE')
      expect(wineLines[2]).toContain('dll=OOF_DLL exe=OOF_EXE')
      expect(wineLines[2]).toContain('--clients 2')
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })
})

describe('[#2110 Challenger] wine-prefix-pool concurrency, teardown & signal torture', () => {
  it('rejects invalid pool options, enforces lock preservation on overlap rejection, recovers from sync/async callback throws, and handles double/active dispose cleanly', async () => {
    const work = mkdtempSync(join(tmpdir(), 'd2w-c2110-pool-'))
    const sigIntBefore = process.listenerCount('SIGINT')
    const sigTermBefore = process.listenerCount('SIGTERM')
    try {
      for (const badSize of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
        await expect(
          createWinePrefixPool({
            size: badSize,
            parentDir: work,
            env: {},
            seedPrefix: () => {},
            installSignalHandlers: false,
          }),
        ).rejects.toThrow(RangeError)
      }
      for (const badPrefix of ['', 'a/b', 'a\\b', '../escape']) {
        await expect(
          createWinePrefixPool({
            size: 1,
            parentDir: work,
            env: {},
            dirPrefix: badPrefix,
            seedPrefix: () => {},
            installSignalHandlers: false,
          }),
        ).rejects.toThrow(RangeError)
      }
      await expect(
        createWinePrefixPool({
          size: 1,
          parentDir: work,
          env: {},
          basePrefixDir: join(work, 'missing-base'),
          installSignalHandlers: false,
        }),
      ).rejects.toThrow(/Missing base Wine prefix/)

      const fileBase = join(work, 'file-base')
      writeFileSync(fileBase, 'not-a-dir')
      await expect(
        createWinePrefixPool({
          size: 1,
          parentDir: work,
          env: {},
          basePrefixDir: fileBase,
          installSignalHandlers: false,
        }),
      ).rejects.toThrow(/Missing base Wine prefix/)

      // stopWineserverSync rejects invalid positive-integer timeouts.
      const dummyDir = join(work, 'ws-dir')
      const dummyBin = join(work, 'ws-bin')
      mkdirSync(dummyDir, { recursive: true })
      writeFileSync(dummyBin, '#!/usr/bin/env bash\nexit 0\n')
      expect(() => stopWineserverSync(dummyDir, dummyBin, { waitSeconds: 0 })).toThrow(RangeError)
      expect(() => stopWineserverSync(dummyDir, dummyBin, { kill9WaitSeconds: 1.5 })).toThrow(
        RangeError,
      )

      // Exclusivity: rejected concurrent overlap MUST NOT unlock slot 0 for a 3rd caller!
      const poolDir = join(work, 'pool')
      mkdirSync(poolDir, { recursive: true })
      const stopped: string[] = []
      const pool = await createWinePrefixPool({
        size: 2,
        parentDir: poolDir,
        env: {},
        seedPrefix: (_base, target) => {
          mkdirSync(join(target, 'drive_c', 'D2'), { recursive: true })
        },
        stopWineserver: (pfx) => {
          stopped.push(pfx)
          if (stopped.length === 1) {
            throw new Error('simulated stop error on slot 0')
          }
        },
        installSignalHandlers: true,
      })
      expect(pool.size).toBe(2)
      expect(Object.isFrozen(pool.prefixes)).toBe(true)

      for (const badIdx of [-1, 2, 1.5, Number.NaN]) {
        expect(() => pool.getWorkerPrefix(badIdx)).toThrow(RangeError)
        await expect(pool.withWorkerPrefix(badIdx, async () => 'x')).rejects.toThrow(RangeError)
      }

      let releaseSlot0!: () => void
      const firstHolder = pool.withWorkerPrefix(0, async (pfx) => {
        await new Promise<void>((r) => {
          releaseSlot0 = r
        })
        return pfx
      })
      // Sibling slot 1 works concurrently without blocking or conflict.
      const sibling = await pool.withWorkerPrefix(1, async (pfx) => pfx)
      expect(sibling).toBe(pool.prefixes[1])

      // 2nd and 3rd overlapping callers on slot 0 MUST BOTH reject (lock remains held!).
      await expect(pool.withWorkerPrefix(0, async () => 'overlap-1')).rejects.toThrow(
        /exclusivity violation/i,
      )
      await expect(pool.withWorkerPrefix(0, async () => 'overlap-2')).rejects.toThrow(
        /exclusivity violation/i,
      )
      releaseSlot0()
      expect(await firstHolder).toBe(pool.prefixes[0])

      // Both sync throw and async rejection inside callback release the slot cleanly.
      await expect(
        pool.withWorkerPrefix(
          0,
          (() => {
            throw new Error('sync callback boom')
          }) as unknown as (p: string) => Promise<void>,
        ),
      ).rejects.toThrow(/sync callback boom/)
      await expect(
        pool.withWorkerPrefix(0, async () => {
          throw new Error('async callback boom')
        }),
      ).rejects.toThrow(/async callback boom/)
      expect(await pool.withWorkerPrefix(0, async (p) => p)).toBe(pool.prefixes[0])

      // dispose() stops and deletes ALL slots even when slot 0's stopWineserver throws;
      // second dispose() is idempotent, and post-dispose borrows reject.
      expect(() => pool.dispose()).toThrow(/simulated stop error on slot 0/)
      expect(pool.disposed).toBe(true)
      expect(stopped).toHaveLength(2)
      expect(countLeakedPrefixDirs(poolDir)).toBe(0)
      expect(() => pool.dispose()).not.toThrow()
      expect(stopped).toHaveLength(2)
      expect(() => pool.getWorkerPrefix(0)).toThrow(/disposed/i)
      await expect(pool.withWorkerPrefix(0, async () => 'x')).rejects.toThrow(/disposed/i)

      // dispose() while a worker is actively borrowing a slot still removes all prefix dirs & detaches signals.
      const activePoolDir = join(work, 'active-pool')
      mkdirSync(activePoolDir, { recursive: true })
      const activePool = await createWinePrefixPool({
        size: 1,
        parentDir: activePoolDir,
        env: {},
        seedPrefix: (_b, t) => {
          mkdirSync(join(t, 'drive_c', 'D2'), { recursive: true })
        },
        stopWineserver: () => {},
        installSignalHandlers: true,
      })
      let finishActive!: () => void
      const activeRun = activePool.withWorkerPrefix(0, async () => {
        await new Promise<void>((r) => {
          finishActive = r
        })
      })
      activePool.dispose()
      finishActive()
      await activeRun
      expect(activePool.disposed).toBe(true)
      expect(countLeakedPrefixDirs(activePoolDir)).toBe(0)

      // Env & leak-counter helpers.
      expect(() => assertNoOraclePrefixConflict({ ORACLE_PREFIX: '/tmp/ext' })).toThrow(
        /ORACLE_PREFIX/,
      )
      expect(() => assertNoOraclePrefixConflict({ ORACLE_PREFIX: '' })).not.toThrow()
      expect(() => assertNoOraclePrefixConflict({})).not.toThrow()

      const env = buildHeadlessOracleEnv(
        {
          ORACLE_DISPLAY: ':99',
          ORACLE_BUILD: '/custom/build',
          D2_ORACLE_ROOT: '/custom/root',
          ORACLE_PREFIX: '/old/pfx',
          TMPDIR: '/old/tmp',
        },
        { oraclePrefix: '/slot/0', tmpDir: '/slot/tmp' },
      )
      expect(env.ORACLE_DISPLAY).toBeUndefined()
      expect(env.ORACLE_BUILD).toBe('/custom/build')
      expect(env.D2_ORACLE_ROOT).toBe('/custom/root')
      expect(env.ORACLE_PREFIX).toBe('/slot/0')
      expect(env.TMPDIR).toBe('/slot/tmp')

      expect(countLeakedPrefixDirs(join(work, 'nonexistent-parent'))).toBe(0)
      const countDir = join(work, 'leak-check')
      mkdirSync(join(countDir, `${WINE_PREFIX_POOL_DIR_PREFIX}a`), { recursive: true })
      mkdirSync(join(countDir, `${EPHEMERAL_WINE_PREFIX_DIR_PREFIX}b`), { recursive: true })
      mkdirSync(join(countDir, 'unrelated-dir'), { recursive: true })
      expect(countLeakedPrefixDirs(countDir)).toBe(2)

      // Zero leaked signal listeners.
      expect(process.listenerCount('SIGINT')).toBe(sigIntBefore)
      expect(process.listenerCount('SIGTERM')).toBe(sigTermBefore)
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('rolls back all allocated dirs and detaches signal handlers when real cp -a fails mid-seed', async () => {
    const work = mkdtempSync(join(tmpdir(), 'd2w-c2110-cpfail-'))
    const badFile = join(work, 'base', 'drive_c', 'locked.bin')
    const sigIntBefore = process.listenerCount('SIGINT')
    const sigTermBefore = process.listenerCount('SIGTERM')
    try {
      mkdirSync(join(work, 'base', 'drive_c', 'D2'), { recursive: true })
      writeFileSync(badFile, 'no-read')
      chmodSync(badFile, 0o000)
      const poolParent = join(work, 'pools')
      mkdirSync(poolParent, { recursive: true })
      await expect(
        createWinePrefixPool({
          size: 3,
          parentDir: poolParent,
          basePrefixDir: join(work, 'base'),
          env: {},
          stopWineserver: () => {},
          installSignalHandlers: true,
        }),
      ).rejects.toThrow(/Failed to seed pooled Wine prefix/)
      expect(countLeakedPrefixDirs(poolParent)).toBe(0)
      expect(process.listenerCount('SIGINT')).toBe(sigIntBefore)
      expect(process.listenerCount('SIGTERM')).toBe(sigTermBefore)
    } finally {
      if (existsSync(badFile)) chmodSync(badFile, 0o644)
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('disposes all pooled prefix directories on SIGTERM in a child process', async () => {
    const work = mkdtempSync(join(tmpdir(), 'd2w-c2110-sigterm-'))
    try {
      const poolModulePath = resolve(REPO_ROOT, 'tools/oracle/wine-prefix-pool.ts')
      const scriptPath = join(work, 'hold-pool.mts')
      const readyFile = join(work, 'ready.pid')
      const stoppedFile = join(work, 'stopped.log')
      const poolDir = join(work, 'pools')
      mkdirSync(poolDir, { recursive: true })
      writeFileSync(
        scriptPath,
        `import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createWinePrefixPool } from ${JSON.stringify(poolModulePath)}
async function main() {
  await createWinePrefixPool({
    size: 2,
    parentDir: ${JSON.stringify(poolDir)},
    env: {},
    seedPrefix: (_b, t) => { mkdirSync(join(t, 'drive_c', 'D2'), { recursive: true }) },
    stopWineserver: (pfx) => { appendFileSync(${JSON.stringify(stoppedFile)}, pfx + '\\n') },
    installSignalHandlers: true,
  })
  writeFileSync(${JSON.stringify(readyFile)}, String(process.pid))
  setTimeout(() => {}, 20000)
}
main().catch((e) => { console.error(e); process.exit(2) })
`,
      )
      const child = spawn(TSX_BIN, [scriptPath], { cwd: REPO_ROOT, stdio: 'ignore' })
      const deadline = Date.now() + 15_000
      while (!existsSync(readyFile) || readFileSync(readyFile, 'utf8').trim().length === 0) {
        if (Date.now() > deadline) {
          child.kill('SIGKILL')
          throw new Error('Timed out waiting for child WinePrefixPool to become ready')
        }
        await new Promise((r) => setTimeout(r, 50))
      }
      const targetPid = Number.parseInt(readFileSync(readyFile, 'utf8').trim(), 10)
      expect(countLeakedPrefixDirs(poolDir)).toBe(2)

      const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
        (resolveExit) => {
          child.on('close', (code, signal) => resolveExit({ code, signal }))
        },
      )
      process.kill(targetPid, 'SIGTERM')
      const ended = await exitPromise
      expect(ended.signal === 'SIGTERM' || ended.code === 143).toBe(true)
      expect(countLeakedPrefixDirs(poolDir)).toBe(0)
      const stoppedLines = readFileSync(stoppedFile, 'utf8').trim().split('\n')
      expect(stoppedLines).toHaveLength(2)
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  }, 25_000)
})

describe('[#2110 Challenger] run-bot-parity-batch & bench-headless-oracle adversarial checks', () => {
  it('validates CLI & programmatic error contracts and rejects ORACLE_PREFIX before pool seeding', async () => {
    for (const badArgs of [
      ['--out-dir', ''],
      ['--out-dir', '   '],
      ['--cover-dir', ''],
      ['--cover-dir', '   '],
      ['--catalog', ''],
      ['--tiles', '   '],
      ['--work-dir', ''],
      ['--concurrency', '0'],
      ['--concurrency', '-1'],
      ['--concurrency', '17'],
      ['--concurrency', '01'],
      ['--concurrency', '1.5'],
      ['--concurrency', 'abc'],
    ]) {
      expect(() => parseBotParityBatchCli(badArgs), badArgs.join(' ')).toThrow()
    }

    await expect(runBotParityBatch({ outDir: '   ' })).rejects.toThrow(/--out-dir/)
    await expect(runBotParityBatch({ outDir: '/tmp/unused', coverDir: '' })).rejects.toThrow(
      /--cover-dir/,
    )

    const prev = process.env.ORACLE_PREFIX
    process.env.ORACLE_PREFIX = '/tmp/caller-owned-prefix'
    let seedCalled = false
    try {
      await expect(
        runBotParityBatch({
          outDir: '/tmp/unused',
          poolWinePrefixes: true,
          hooks: {
            createPrefixPool: async () => {
              seedCalled = true
              throw new Error('must not seed pool when ORACLE_PREFIX is set')
            },
          },
        }),
      ).rejects.toThrow(/ORACLE_PREFIX/)
      expect(seedCalled).toBe(false)
    } finally {
      if (prev === undefined) delete process.env.ORACLE_PREFIX
      else process.env.ORACLE_PREFIX = prev
    }
  })

  it('skips pool seeding when cache+covers are valid, backfills corrupt cache with pooled prefix + det gzip, handles otherThreadHits=1 / diverged / missing-cover, and disposes on fatal error', async () => {
    const work = mkdtempSync(join(tmpdir(), 'd2w-c2110-batch-'))
    const prevOp = process.env.ORACLE_PREFIX
    delete process.env.ORACLE_PREFIX
    try {
      const resolver = await getSharedBootstrapResolver()
      const act1Catalog = JSON.parse(readFileSync(ACT1_CATALOG_PATH, 'utf8')) as {
        readonly cells: readonly Record<string, unknown>[]
      }
      const baseCell = act1Catalog.cells.find((c) => c['cellId'] === 'g1-town-and-blood-moor')!
      const botManifest = readPlayRecordingManifest(BOT_DIR)
      const baseEntry = botManifest.recordings.find((r) => r.name === 'g1-town-and-blood-moor')!
      const bRaw = readFileSync(join(BOT_DIR, 'g1-town-and-blood-moor.d2play.json'))
      const tGz = readFileSync(join(BOT_DIR, 'g1-town-and-blood-moor.dll-trace.ndjson.gz'))
      const cGz = readFileSync(join(K9_COV_DIR, 'g1-town-and-blood-moor.coverage.ndjson.gz'))
      const traceRaw = gunzipSync(tGz)
      const covRaw = gunzipSync(cGz)
      const covLines = covRaw.toString('utf8').split('\n').filter((l) => l.length > 0)
      const covHdr = JSON.parse(covLines[0]!) as Record<string, unknown>

      // Diverged trace variant (flip one F10 S2C packet byte or inject dummy byte).
      const traceLines = traceRaw.toString('utf8').split('\n')
      const f10Idx = traceLines.findIndex((l) => l.includes('"frame":10,'))
      const f10Obj = JSON.parse(traceLines[f10Idx]!) as { s2c?: string[] }
      f10Obj.s2c = [...(f10Obj.s2c ?? []), '00']
      const divTraceLines = [...traceLines]
      divTraceLines[f10Idx] = JSON.stringify(f10Obj)
      const divTraceRaw = Buffer.from(divTraceLines.join('\n'), 'utf8')

      // Genuine otherThreadHits=1 cover (exact hit count preserved).
      const othCovRaw = Buffer.from(
        `${JSON.stringify({ ...covHdr, otherThreadHits: 1 })}\n${covLines.slice(1).join('\n')}\n`,
        'utf8',
      )

      // 1. Cache-only run -> pool MUST NOT be seeded and Wine MUST NOT be invoked.
      const singleCat = join(work, 'single-cat.json')
      writeFileSync(singleCat, JSON.stringify({ ...act1Catalog, cells: [baseCell] }))
      const cacheOut = join(work, 'cache-out')
      const cacheCov = join(work, 'cache-cov')
      mkdirSync(cacheOut, { recursive: true })
      mkdirSync(cacheCov, { recursive: true })
      writeFileSync(join(cacheOut, 'g1-town-and-blood-moor.d2play.json'), bRaw)
      writeFileSync(join(cacheOut, 'g1-town-and-blood-moor.dll-trace.ndjson.gz'), tGz)
      writeFileSync(join(cacheOut, 'manifest.json'), JSON.stringify({ recordings: [baseEntry] }))
      writeFileSync(join(cacheCov, 'g1-town-and-blood-moor.coverage.ndjson.gz'), cGz)

      let cachePoolSeeds = 0
      let cacheWineCalls = 0
      const cacheRes = await runBotParityBatch({
        catalogPath: singleCat,
        outDir: cacheOut,
        cover: true,
        coverDir: cacheCov,
        poolWinePrefixes: true,
        concurrency: 2,
        workDir: join(work, 'w1'),
        hooks: {
          resolveAreaBootstrap: resolver,
          createPrefixPool: async (sz, pd) => {
            cachePoolSeeds++
            return createWinePrefixPool({
              size: sz,
              parentDir: pd,
              env: {},
              seedPrefix: () => {},
              stopWineserver: () => {},
              installSignalHandlers: false,
            })
          },
          runWine: async () => {
            cacheWineCalls++
            throw new Error('Wine should not run on valid cached trace + cover')
          },
        },
      })
      expect(cachePoolSeeds).toBe(0)
      expect(cacheWineCalls).toBe(0)
      expect(cacheRes.counts.zeroDivergence).toBe(1)

      // 2. Corrupt cached cover -> triggers backfill using pooled prefix + writes deterministic gzip!
      writeFileSync(
        join(cacheCov, 'g1-town-and-blood-moor.coverage.ndjson.gz'),
        Buffer.from('corrupt-not-gzip'),
      )
      let bfPoolSeeds = 0
      let bfDisposed = false
      let bfSeenPrefix: string | undefined
      let bfSeenCover = false
      const bfWork = join(work, 'w2')
      const bfRes = await runBotParityBatch({
        catalogPath: singleCat,
        outDir: cacheOut,
        cover: true,
        coverDir: cacheCov,
        poolWinePrefixes: true,
        concurrency: 2,
        workDir: bfWork,
        hooks: {
          resolveAreaBootstrap: resolver,
          createPrefixPool: async (sz, pd) => {
            bfPoolSeeds++
            const p = await createWinePrefixPool({
              size: sz,
              parentDir: pd,
              env: {},
              seedPrefix: () => {},
              stopWineserver: () => {},
              installSignalHandlers: false,
            })
            return {
              ...p,
              get disposed() {
                return p.disposed
              },
              dispose() {
                bfDisposed = true
                p.dispose()
              },
            }
          },
          runWine: async (req) => {
            bfSeenPrefix = req.oraclePrefix
            bfSeenCover = req.collectCover === true
            return { oracleText: traceRaw.toString('utf8'), rawBytes: traceRaw, coverageRawBytes: covRaw }
          },
        },
      })
      expect(bfPoolSeeds).toBe(1)
      expect(bfSeenPrefix).toBeTruthy()
      expect(bfSeenCover).toBe(true)
      expect(bfDisposed).toBe(true)
      expect(bfRes.counts.zeroDivergence).toBe(1)
      const rewrittenGz = readFileSync(join(cacheCov, 'g1-town-and-blood-moor.coverage.ndjson.gz'))
      expect(checkDeterministicGzipHeader(rewrittenGz)).toBeNull()
      expect(rewrittenGz[3]).toBe(0x00) // FLG
      expect(rewrittenGz.readUInt32LE(4)).toBe(0) // MTIME
      expect(rewrittenGz[9]).toBe(0x03) // OS = Unix

      // 3. Mixed 5-cell sequential (c=1) pooled x --cover: ZD, diverged, otherThreadHits=1, missing cover, ZD reuse.
      const ids = ['g1-m-zd1', 'g1-m-div', 'g1-m-oth', 'g1-m-nocov', 'g1-m-zd2']
      const mixCells = ids.map((id) => ({ ...baseCell, cellId: id }))
      const mixCat = join(work, 'mix-cat.json')
      writeFileSync(mixCat, JSON.stringify({ ...act1Catalog, cells: mixCells }))
      const mixOut = join(work, 'mix-out')
      const mixCov = join(work, 'mix-cov')
      mkdirSync(mixOut, { recursive: true })
      mkdirSync(mixCov, { recursive: true })
      for (const id of ids) {
        writeFileSync(join(mixOut, `${id}.d2play.json`), bRaw)
        writeFileSync(join(mixOut, `${id}.dll-trace.ndjson.gz`), gzipSync(traceRaw))
        // Pre-seed stale covers on div / oth / nocov to prove they get unlinked!
        if (id !== 'g1-m-zd1' && id !== 'g1-m-zd2') {
          writeFileSync(join(mixCov, `${id}.coverage.ndjson.gz`), cGz)
        }
      }
      writeFileSync(
        join(mixOut, 'manifest.json'),
        JSON.stringify({ recordings: ids.map((id) => ({ ...baseEntry, name: id, cellId: id })) }),
      )
      const usedPrefixes = new Set<string>()
      let mixDisposed = false
      const mixRes = await runBotParityBatch({
        catalogPath: mixCat,
        outDir: mixOut,
        cover: true,
        coverDir: mixCov,
        rerecordDll: true,
        poolWinePrefixes: true,
        concurrency: 1,
        workDir: join(work, 'w3'),
        hooks: {
          resolveAreaBootstrap: resolver,
          createPrefixPool: async (sz, pd) => {
            const p = await createWinePrefixPool({
              size: sz,
              parentDir: pd,
              env: {},
              seedPrefix: () => {},
              stopWineserver: () => {},
              installSignalHandlers: false,
            })
            return {
              ...p,
              get disposed() {
                return p.disposed
              },
              dispose() {
                mixDisposed = true
                p.dispose()
              },
            }
          },
          runWine: async (req) => {
            expect(req.oraclePrefix).toBeTruthy()
            usedPrefixes.add(req.oraclePrefix!)
            if (req.cell.cellId === 'g1-m-div') {
              return { oracleText: divTraceRaw.toString('utf8'), rawBytes: divTraceRaw, coverageRawBytes: covRaw }
            }
            if (req.cell.cellId === 'g1-m-oth') {
              return { oracleText: traceRaw.toString('utf8'), rawBytes: traceRaw, coverageRawBytes: othCovRaw }
            }
            if (req.cell.cellId === 'g1-m-nocov') {
              return { oracleText: traceRaw.toString('utf8'), rawBytes: traceRaw }
            }
            return { oracleText: traceRaw.toString('utf8'), rawBytes: traceRaw, coverageRawBytes: covRaw }
          },
        },
      })
      expect(mixDisposed).toBe(true)
      expect(usedPrefixes.size).toBe(1) // All 5 cells cleanly reused the exact same slot 0!
      const outcomeById = new Map(mixRes.executed.map((r) => [r.cellId, r.outcome]))
      expect(outcomeById.get('g1-m-zd1')).toBe('zero-divergence')
      expect(outcomeById.get('g1-m-div')).toBe('diverged')
      expect(outcomeById.get('g1-m-oth')).toBe('blocked')
      expect(outcomeById.get('g1-m-nocov')).toBe('blocked')
      expect(outcomeById.get('g1-m-zd2')).toBe('zero-divergence')
      expect(
        mixRes.executed.find((r) => r.cellId === 'g1-m-oth')?.blockedError,
      ).toMatch(/otherThreadHits=1/)
      expect(existsSync(join(mixCov, 'g1-m-zd1.coverage.ndjson.gz'))).toBe(true)
      expect(existsSync(join(mixCov, 'g1-m-zd2.coverage.ndjson.gz'))).toBe(true)
      expect(existsSync(join(mixCov, 'g1-m-div.coverage.ndjson.gz'))).toBe(false)
      expect(existsSync(join(mixCov, 'g1-m-oth.coverage.ndjson.gz'))).toBe(false)
      expect(existsSync(join(mixCov, 'g1-m-nocov.coverage.ndjson.gz'))).toBe(false)

      // 4. Fatal throw (UngroundedQuestMilestoneMaskError) STILL disposes pool with 0 leaks!
      let fatalDisposed = false
      const fatalWork = join(work, 'w4')
      await expect(
        runBotParityBatch({
          catalogPath: singleCat,
          outDir: cacheOut,
          cover: true,
          coverDir: cacheCov,
          rerecordDll: true,
          poolWinePrefixes: true,
          concurrency: 1,
          workDir: fatalWork,
          hooks: {
            resolveAreaBootstrap: resolver,
            createPrefixPool: async (sz, pd) => {
              const p = await createWinePrefixPool({
                size: sz,
                parentDir: pd,
                env: {},
                seedPrefix: () => {},
                stopWineserver: () => {},
                installSignalHandlers: false,
              })
              return {
                ...p,
                get disposed() {
                  return p.disposed
                },
                dispose() {
                  fatalDisposed = true
                  p.dispose()
                },
              }
            },
            runWine: async () => {
              throw new UngroundedQuestMilestoneMaskError('fatal mask error')
            },
          },
        }),
      ).rejects.toThrow(UngroundedQuestMilestoneMaskError)
      expect(fatalDisposed).toBe(true)
      expect(readdirSync(fatalWork)).toEqual([])
    } finally {
      if (prevOp !== undefined) process.env.ORACLE_PREFIX = prevOp
      rmSync(work, { recursive: true, force: true })
    }
  }, 30_000)

  it('rejects malformed bench-headless-oracle CLI args and detects missing keys, 1-byte SHA mismatches, leaks, and failures', () => {
    for (const bad of [
      ['--concurrency', ''],
      ['--concurrency', '0'],
      ['--concurrency', '-2'],
      ['--concurrency', '65'],
      ['--concurrency', '1,,4'],
      ['--concurrency', ',1'],
      ['--concurrency', 'abc'],
      ['--recordings', ''],
      ['--recordings', 'a,,b'],
      ['--max-retries', '-1'],
      ['--max-retries', 'abc'],
      ['--json', '   '],
      ['--dir', ''],
      ['--tiles', '   '],
      ['--work-dir', ''],
      ['--bogus-flag'],
    ]) {
      expect(() => parseBenchCli(bad), bad.join(' ')).toThrow()
    }

    const h1 = 'a'.repeat(64)
    const h1Flip = `${'a'.repeat(63)}b`
    const missActual = compareRawSha256Maps(
      ['x', 'y'],
      new Map([
        ['x', h1],
        ['y', h1],
      ]),
      new Map([['x', h1]]),
    )
    expect(missActual.allMatch).toBe(false)
    expect(missActual.mismatches).toEqual([{ name: 'y', expected: h1, actual: null }])

    const missExpected = compareRawSha256Maps(['x'], new Map(), new Map([['x', h1]]))
    expect(missExpected.allMatch).toBe(false)
    expect(missExpected.mismatches).toEqual([{ name: 'x', expected: null, actual: h1 }])

    const oneByte = compareRawSha256Maps(
      ['x'],
      new Map([['x', h1]]),
      new Map([['x', h1Flip]]),
    )
    expect(oneByte.allMatch).toBe(false)
    expect(oneByte.matched).toBe(0)

    const cleanErrs = hasBenchmarkErrors(makeDummyReport())
    expect(cleanErrs).toEqual([])

    const dirtyErrs = hasBenchmarkErrors(
      makeDummyReport({
        ts: {
          mapLoadMs: 1,
          totalFrames: 10,
          totalFramesStepped: 8,
          totalWallMs: 5,
          aggregateFps: 1600,
          mismatchCount: 1,
          recordings: [],
        },
        baselineParity: [
          {
            name: 'ama-bow',
            framesCompared: 10,
            matchingFrames: 9,
            s2cFirstDivergenceFrame: 5,
            unitStateFirstDivergenceFrame: 6,
          },
        ],
        wine: [
          makeDummyLevel({
            failures: 1,
            byteIdentityAllMatch: false,
            byteIdentityMatched: 0,
            leakedPrefixDirs: 2,
          }),
        ],
        pooledComparison: [
          {
            concurrency: 1,
            ephemeralWallMs: 200,
            pooledWallInclSeedMs: 150,
            pooledWallExclSeedMs: 120,
            poolSeedWallMs: 30,
            speedupInclSeed: 1.33,
            speedupExclSeed: 1.67,
            sha256MatchedVsEphemeralBaseline: 0,
            sha256MatchedVsEphemeralSameC: 0,
            sha256Total: 1,
            allSha256Match: false,
            mismatchedRecordings: ['ama-bow'],
            ephemeralLeakedPrefixDirs: 1,
            pooledLeakedPrefixDirs: 0,
          },
        ],
      }),
    )
    expect(dirtyErrs.length).toBe(8)
  })
})

describe('[#2110 Challenger] rerecord-play-recordings adversarial matrix & 217-bundle corpus sweep', () => {
  it('enforces strict CLI & programmatic validation for --group, --difficulty, --class, and .d2s +0x28 extraction', async () => {
    for (const bad of [
      ['--bot', '--group', ''],
      ['--bot', '--group', 'A1-G1,,A1-G2'],
      ['--bot', '--group', 'G1,,G2'],
      ['--bot', '--group', 'INVALID'],
      ['--bot', '--group', 'a1-g1'],
      ['--bot', '--group', 'g1'],
      ['--group', 'K9-UBERS'],
      ['--bot', '--difficulty', '-1'],
      ['--bot', '--difficulty', '3'],
      ['--bot', '--difficulty', '01'],
      ['--bot', '--difficulty', '1.0'],
      ['--bot', '--difficulty', ''],
      ['--bot', '--difficulty', 'nm'],
      ['--bot', '--difficulty', '+1'],
      ['--bot', '--class', '-1'],
      ['--bot', '--class', '7'],
      ['--bot', '--class', '255'],
      ['--bot', '--class', '01'],
      ['--bot', '--class', ''],
      ['--bot', '--class', 'sor'],
      ['--bot', '--class', '+2'],
      ['--bot', '--dir', '/tmp/x'],
      ['--dir', '   '],
      ['--tiles', ''],
    ]) {
      expect(() => parseRerecordPlayRecordingsCli(bad), bad.join(' ')).toThrow()
    }

    const combined = parseRerecordPlayRecordingsCli([
      '--bot',
      '--group',
      'K9-UBERS,K9-DIFF',
      '--group',
      'K9-LONG,K9-UBERS',
      '--difficulty',
      '0,2',
      '--difficulty',
      '1',
      '--class',
      '0,1,2,3,4,5,6',
    ])
    expect(combined.groups).toEqual(['K9-UBERS', 'K9-DIFF', 'K9-LONG'])
    expect(combined.difficulties).toEqual([0, 2, 1])
    expect(combined.classes).toEqual([0, 1, 2, 3, 4, 5, 6])

    // Rejects --group against the manual manifest via --dir.
    await expect(
      rerecordPlayRecordings({ dir: MANUAL_DIR, groups: ['K9-UBERS'], check: true }),
    ).rejects.toThrow(/manual manifest/)

    // 0-match filter exits fast without loading packed tiles (verified with nonexistent tilesDir).
    const zeroMatch = await rerecordPlayRecordings({
      bot: true,
      groups: ['G1'],
      difficulties: [2],
      classes: [6],
      check: true,
      tilesDir: '/tmp/nonexistent-tiles-dir-must-not-be-loaded',
    })
    expect(zeroMatch.failed).toBe(false)
    expect(zeroMatch.entries).toEqual([])

    // extractRecordingD2sClassId: truncated, out-of-range class, bad base64, empty clients[].
    expect(() =>
      extractRecordingD2sClassId({
        name: 'short',
        d2sBase64: playRecordingBytesToBase64(makeD2sBytes(1, D2S_CLASS_ID_OFFSET)),
      }),
    ).toThrow(/too short/)
    for (const badCls of [7, 9, 255]) {
      expect(() =>
        extractRecordingD2sClassId({
          name: 'badcls',
          d2sBase64: playRecordingBytesToBase64(makeD2sBytes(badCls)),
        }),
      ).toThrow(/invalid \.d2s class byte/)
    }
    expect(() => extractRecordingD2sClassId({ name: 'badb64', d2sBase64: 'not!valid' })).toThrow(
      /base64/,
    )
    expect(() =>
      extractRecordingD2sClassId({
        name: 'empty-mp',
        d2sBase64: '',
        scenario: { clients: [] },
      }),
    ).toThrow(/empty base64/)

    // Multi-client fallback selects clientId === 1 even when listed second.
    expect(
      extractRecordingD2sClassId({
        name: 'mp-c1',
        d2sBase64: '',
        scenario: {
          clients: [
            { clientId: 2, d2sBase64: playRecordingBytesToBase64(makeD2sBytes(5)) },
            { clientId: 1, d2sBase64: playRecordingBytesToBase64(makeD2sBytes(3)) },
          ],
        },
      }),
    ).toBe(3)

    // Missing difficulty defaults to 0; .d2s byte +0x28 takes precedence over spoofed scenario.charClass.
    const palBundle = parsePlayRecordingBundle113c(
      JSON.parse(readFileSync(join(BOT_DIR, 'g1-blood-moor-paladin.d2play.json'), 'utf8')),
    )
    const spoofed = {
      ...palBundle,
      scenario: { ...palBundle.scenario, difficulty: undefined, charClass: 0 },
    } as unknown as ReturnType<typeof parsePlayRecordingBundle113c>
    expect(
      matchesRerecordBundleFilters(spoofed, {
        difficultyFilter: new Set<RecordingDifficulty>([0]),
        classFilter: new Set<D2sCharClassId>([3]),
      }),
    ).toBe(true)
    expect(
      matchesRerecordBundleFilters(spoofed, {
        difficultyFilter: null,
        classFilter: new Set<D2sCharClassId>([0]),
      }),
    ).toBe(false)
  })

  it('parses and classifies all 371 committed bot bundles with exact group/difficulty/class partitions and valid 0xAA55AA55 magic', () => {
    const manifest = readPlayRecordingManifest(BOT_DIR)
    expect(manifest.recordings).toHaveLength(371)
    const allowed = new Set<string>(ALL_BOT_RECORDING_GROUP_IDS)
    const byGroup = new Map<string, number>()
    const byDiff = new Map<number, number>()
    const byClass = new Map<number, number>()

    for (const entry of manifest.recordings) {
      expect(entry.group).toBeDefined()
      expect(allowed.has(entry.group!)).toBe(true)
      byGroup.set(entry.group!, (byGroup.get(entry.group!) ?? 0) + 1)

      const bundle = parsePlayRecordingBundle113c(
        JSON.parse(readFileSync(join(BOT_DIR, `${entry.name}.d2play.json`), 'utf8')),
      )
      const d2sBytes = playRecordingBase64ToBytes(bundle.d2sBase64)
      const magic =
        (d2sBytes[0]! | (d2sBytes[1]! << 8) | (d2sBytes[2]! << 16) | (d2sBytes[3]! << 24)) >>> 0
      expect(magic, `${entry.name} .d2s magic`).toBe(0xaa55aa55)

      const cls = extractRecordingD2sClassId(bundle)
      const diff = (bundle.scenario.difficulty ?? 0) as RecordingDifficulty
      byClass.set(cls, (byClass.get(cls) ?? 0) + 1)
      byDiff.set(diff, (byDiff.get(diff) ?? 0) + 1)
      expect(
        matchesRerecordBundleFilters(bundle, {
          difficultyFilter: new Set([diff]),
          classFilter: new Set([cls]),
        }),
      ).toBe(true)
    }

    expect(byGroup.size).toBe(36)
    expect([...byGroup.values()].reduce((a, b) => a + b, 0)).toBe(371)
    expect(Object.fromEntries([...byDiff.entries()].sort((a, b) => a[0] - b[0]))).toEqual({
      0: 253,
      1: 51,
      2: 67,
    })
    // All 7 LoD classes (0..6) represented and sum to 371.
    expect(byClass.size).toBe(7)
    expect([...byClass.values()].reduce((a, b) => a + b, 0)).toBe(371)
    for (let c = 0; c <= 6; c++) {
      expect(byClass.get(c) ?? 0, `class ${c}`).toBeGreaterThan(0)
    }
  })
})

describe('[#2110 Challenger] docs/oracle/k9-summary.md & R2 direct-Git invariants', () => {
  it('contains all 20 MS #41 issues, all 33 bot groups, existing repo paths, explicit CLOSED status for all 7 F2 s2cPre classes (#2111), zero TBD/placeholders, and zero Git LFS', () => {
    const summary = readFileSync(SUMMARY_PATH, 'utf8')
    expect(summary).not.toMatch(/\b(TBD|TODO|FIXME|XXX)\b/)

    // Zero Git LFS configuration (R2 direct-Git decision).
    const gitattributes = resolve(REPO_ROOT, '.gitattributes')
    if (existsSync(gitattributes)) {
      expect(readFileSync(gitattributes, 'utf8')).not.toMatch(/filter=lfs/)
    }

    // All 20 MS #41 issues cited.
    const expectedIssues = [2090, 2091, 2092, ...Array.from({ length: 17 }, (_, i) => 2094 + i)]
    for (const num of expectedIssues) {
      expect(summary, `issue #${num}`).toContain(`#${num}`)
    }

    // All 33 K9 bot recording groups appear in §6.3 breakdown (K9-T3 / MP-CORE / MP-WORLD are post-K9 suites).
    const k9Groups = ALL_BOT_RECORDING_GROUP_IDS.filter(
      (gid) => gid !== 'K9-T3' && gid !== 'MP-CORE' && gid !== 'MP-WORLD',
    )
    expect(k9Groups).toHaveLength(33)
    for (const gid of k9Groups) {
      expect(summary, `group ${gid}`).toContain(`\`${gid}\``)
    }

    // All 7 Frame-2 s2cPre join-burst classes (Items B..H) explicitly marked CLOSED (#2111).
    for (const item of ['B', 'C', 'D', 'E', 'F', 'G', 'H']) {
      expect(summary, `F2 item ${item}`).toMatch(
        new RegExp(`\\|\\s*\\*\\*${item}\\*\\*\\s*\\|\\s*\\*\\*CLOSED\\*\\*\\s*\\|`),
      )
    }
    expect(summary).toContain('CLOSED in `#2111`')

    // Every backticked concrete repo path resolves on disk.
    const pathRe = /`((?:tools|docs|tests|kb|src)\/[A-Za-z0-9_./-]+)`/g
    for (const match of summary.matchAll(pathRe)) {
      const rel = match[1]!
      if (rel.endsWith('/') || rel.includes('*') || rel.includes('..')) continue
      expect(existsSync(resolve(REPO_ROOT, rel)), `cited path ${rel}`).toBe(true)
    }
  })
})
