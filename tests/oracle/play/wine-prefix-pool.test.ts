/**
 * `#2110`: Unit tests for:
 * 1. `tools/oracle/wine-prefix-pool.ts` (slot count, strict 1-slot-per-worker exclusivity,
 *    unconditional teardown + 0 leaked dirs, signal-listener hygiene, `ORACLE_PREFIX` conflict
 *    rejection, `buildHeadlessOracleEnv`, bounded `stopWineserverSync` `-k9` fallback).
 * 2. `tools/oracle/run-headless-oracle.sh` `cleanup()` / `scrub_prefix_state()` using fast fake
 *    `wine` + `wineserver` shims (zero real Wine overhead): pre-run & post-run artifact scrub,
 *    multi-client saves, exit-code preservation on failure, `wineserver -k` + bounded `-w` -> `-k9`
 *    fallback, and ephemeral `d2host-pfx.*` deletion on both success and failure.
 * 3. `tools/oracle/bench-headless-oracle.ts` CLI parsing, `compareRawSha256Maps`,
 *    `parseD2HostDoneLine` (with trailing `players=N`), `hasBenchmarkErrors`, and table output.
 */

import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import {
  BENCH_HEADLESS_ORACLE_USAGE,
  compareRawSha256Maps,
  formatPooledComparisonTable,
  hasBenchmarkErrors,
  parseBenchCli,
  parseD2HostDoneLine,
  type BenchReport,
  type PooledComparisonRow,
} from '../../../tools/oracle/bench-headless-oracle.ts'
import {
  WINE_PREFIX_POOL_DIR_PREFIX,
  assertNoOraclePrefixConflict,
  buildHeadlessOracleEnv,
  countLeakedPrefixDirs,
  createWinePrefixPool,
  stopWineserverSync,
} from '../../../tools/oracle/wine-prefix-pool.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const RUN_HEADLESS_SRC = resolve(REPO_ROOT, 'tools/oracle/run-headless-oracle.sh')

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

interface FakeHeadlessEnv {
  readonly work: string
  readonly scriptCopy: string
  readonly fakeRoot: string
  readonly fakeBuild: string
  readonly basePrefix: string
  readonly savePath: string
  readonly guestSavePath: string
  readonly logFile: string
  readonly preRunSnapshotFile: string
  readonly wineExitCodeFile: string
  readonly hangFirstWaitFlag: string
  readonly kill9MarkerFile: string
}

function setupFakeHeadlessHarness(work: string): FakeHeadlessEnv {
  const oracleDir = join(work, 'repo', 'tools', 'oracle')
  mkdirSync(join(oracleDir, 'hook'), { recursive: true })
  mkdirSync(join(oracleDir, 'headless'), { recursive: true })

  const scriptCopy = join(oracleDir, 'run-headless-oracle.sh')
  copyFileSync(RUN_HEADLESS_SRC, scriptCopy)
  chmodSync(scriptCopy, 0o755)

  for (const sub of ['hook/build.sh', 'headless/build.sh']) {
    const stub = join(oracleDir, sub)
    writeFileSync(stub, '#!/usr/bin/env bash\nexit 0\n')
    chmodSync(stub, 0o755)
  }

  const fakeBuild = join(work, 'build')
  mkdirSync(fakeBuild, { recursive: true })
  for (const f of ['d2oracle.dll', 'd2host-113c.exe', 'd2oracle-oof.dll', 'd2host-113c-oof.exe']) {
    writeFileSync(join(fakeBuild, f), `fake-${f}`)
  }

  const fakeRoot = join(work, 'oracle-root')
  const wineDir = join(fakeRoot, 'wine', 'root', 'usr', 'lib', 'x86_64-linux-gnu', 'wine')
  const basePrefix = join(fakeRoot, 'wine', 'prefix')
  mkdirSync(wineDir, { recursive: true })
  mkdirSync(join(basePrefix, 'drive_c', 'D2', 'Save'), { recursive: true })
  mkdirSync(join(basePrefix, 'drive_c', 'oracle', 'out'), { recursive: true })
  writeFileSync(join(basePrefix, 'drive_c', 'D2', 'D2Game.dll'), 'base-dll')
  writeFileSync(join(basePrefix, 'drive_c', 'D2', 'patch.txt'), 'keep-patch-txt')

  const logFile = join(work, 'events.log')
  const preRunSnapshotFile = join(work, 'prerun-files.txt')
  const wineExitCodeFile = join(work, 'wine-rc.txt')
  const hangFirstWaitFlag = join(work, 'hang-first-wait')
  const kill9MarkerFile = join(work, 'kill9-seen')

  const fakeWineserver = join(wineDir, 'wineserver')
  writeFileSync(
    fakeWineserver,
    `#!/usr/bin/env bash
set -euo pipefail
arg="\${1:-}"
echo "wineserver \${arg} WINEPREFIX=\${WINEPREFIX:-<unset>}" >> ${JSON.stringify(logFile)}
if [ "\$arg" = "-k9" ]; then
  touch ${JSON.stringify(kill9MarkerFile)}
  exit 0
fi
if [ "\$arg" = "-w" ] && [ -f ${JSON.stringify(hangFirstWaitFlag)} ] && [ ! -f ${JSON.stringify(kill9MarkerFile)} ]; then
  # Hang longer than ORACLE_WINESERVER_WAIT_SECS so timeout triggers -k9 fallback.
  sleep 30
  exit 0
fi
exit 0
`,
  )
  chmodSync(fakeWineserver, 0o755)

  const fakeWine = join(wineDir, 'wine')
  writeFileSync(
    fakeWine,
    `#!/usr/bin/env bash
set -euo pipefail
c="\$WINEPREFIX/drive_c"
echo "wine args=\$* WINEPREFIX=\${WINEPREFIX:-<unset>} ORACLE_DISPLAY=\${ORACLE_DISPLAY:-<unset>}" >> ${JSON.stringify(logFile)}
# Snapshot prefix files visible when wine launches (verifies pre-run scrub!).
(cd "\$c" && find . -type f | sort) > ${JSON.stringify(preRunSnapshotFile)}
# Emit fresh per-run artifacts that post-run cleanup must remove.
mkdir -p "\$c/oracle/out" "\$c/D2/Save" "\$c/users/tester/Temp" "\$c/users/tester/AppData/Local/Temp"
echo '{"format":"d2oracle/1","s2cOutOfFrame":true}' > "\$c/oracle/out/trace.ndjson"
echo '{"frame":2,"s2c":[]}' >> "\$c/oracle/out/trace.ndjson"
echo '{"legacy":1}' > "\$c/oracle/out/oracle.ndjson"
echo '{"va":"0x6fc31000"}' > "\$c/oracle/out/cover.ndjson"
echo '{"k":"hdr","frame":2}' > "\$c/oracle/out/snap-0002.ndjson"
echo '{"k":"hdr","frame":2}' > "\$c/oracle/out/snap_2.ndjson"
echo 'bin' > "\$c/oracle/out/coll_2.bin"
echo 'ok' > "\$c/oracle/out/log.txt"
echo 'done' > "\$c/oracle/out/done"
echo 'guest-save' > "\$c/D2/Save/ExtraRuntime.d2s"
echo 'fog-log' > "\$c/D2/D2261213.txt"
echo 'bnet-log' > "\$c/D2/BnetLog.txt"
echo 'dumped-bin' > "\$c/D2/runtime.bin"
echo 'tmp1' > "\$c/users/tester/Temp/run1.tmp"
echo 'tmp2' > "\$c/users/tester/AppData/Local/Temp/run2.tmp"
echo "[d2host-113c] done: frames=10 seed=1 diff=0 init_ms=10.00 sim_ms=5.00 total_ms=15.00 effective_fps=2000.0 players=1"
if [ -f ${JSON.stringify(wineExitCodeFile)} ]; then
  exit "$(cat ${JSON.stringify(wineExitCodeFile)})"
fi
exit 0
`,
  )
  chmodSync(fakeWine, 0o755)

  const savePath = join(work, 'Oracle.d2s')
  const guestSavePath = join(work, 'Guest.d2s')
  writeFileSync(savePath, 'fake-d2s-host')
  writeFileSync(guestSavePath, 'fake-d2s-guest')

  return {
    work,
    scriptCopy,
    fakeRoot,
    fakeBuild,
    basePrefix,
    savePath,
    guestSavePath,
    logFile,
    preRunSnapshotFile,
    wineExitCodeFile,
    hangFirstWaitFlag,
    kill9MarkerFile,
  }
}

function seedStalePrefixArtifacts(pfx: string): readonly string[] {
  const c = join(pfx, 'drive_c')
  const staleRelPaths = [
    'oracle/out/trace.ndjson',
    'oracle/out/oracle.ndjson',
    'oracle/out/cover.ndjson',
    'oracle/out/snap-0002.ndjson',
    'oracle/out/snap_2.ndjson',
    'oracle/out/coll_9.bin',
    'oracle/out/done',
    'oracle/scenario.txt',
    'oracle/menu.txt',
    'D2/Save/StalePrev.d2s',
    'D2/Save/StaleGuest.d2s',
    'D2/D2261212.txt',
    'D2/BnetLog.txt',
    'D2/stale-dump.bin',
    'users/tester/Temp/stale1.tmp',
    'users/tester/AppData/Local/Temp/stale2.tmp',
  ]
  for (const rel of staleRelPaths) {
    const abs = join(c, rel)
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, `stale:${rel}`)
  }
  // Essential D2 files that MUST survive scrubbing.
  writeFileSync(join(c, 'D2', 'D2Game.dll'), 'real-dll')
  writeFileSync(join(c, 'D2', 'patch.txt'), 'real-patch-txt')
  return staleRelPaths
}

describe('[#2110] WinePrefixPool — allocation, strict exclusivity, teardown & env guards', () => {
  it('allocates exact size dirs, enforces 1-slot-per-worker exclusivity, cleans up in dispose, and leaks zero signal listeners', async () => {
    const parent = mkdtempSync(join(tmpdir(), 'd2w-pool-unit-'))
    const sigIntBefore = process.listenerCount('SIGINT')
    const sigTermBefore = process.listenerCount('SIGTERM')
    const seeded: string[] = []
    const stopped: string[] = []

    try {
      const pool = await createWinePrefixPool({
        size: 3,
        parentDir: parent,
        basePrefixDir: join(parent, 'unused-base'),
        wineserverBin: '/fake/wineserver',
        env: { D2_ORACLE_ROOT: parent },
        seedPrefix: (_base, target) => {
          seeded.push(target)
          writeFileSync(join(target, 'seeded.ok'), '1')
        },
        stopWineserver: (pfx) => {
          // Verify wineserver is stopped BEFORE prefix removal.
          expect(existsSync(pfx)).toBe(true)
          stopped.push(pfx)
        },
      })

      expect(pool.size).toBe(3)
      expect(pool.disposed).toBe(false)
      expect(pool.prefixes).toHaveLength(3)
      expect(new Set(pool.prefixes).size).toBe(3)
      for (const pfx of pool.prefixes) {
        expect(basename(pfx).startsWith(WINE_PREFIX_POOL_DIR_PREFIX)).toBe(true)
        expect(existsSync(join(pfx, 'seeded.ok'))).toBe(true)
      }
      expect(seeded).toHaveLength(3)
      expect(countLeakedPrefixDirs(parent)).toBe(3)
      expect(process.listenerCount('SIGINT')).toBe(sigIntBefore + 1)
      expect(process.listenerCount('SIGTERM')).toBe(sigTermBefore + 1)

      // Bounds check.
      expect(() => pool.getWorkerPrefix(-1)).toThrow(RangeError)
      expect(() => pool.getWorkerPrefix(3)).toThrow(RangeError)

      // Concurrent borrow of distinct slots succeeds cleanly.
      const seenActive = new Set<string>()
      await Promise.all(
        [0, 1, 2].map((slot) =>
          pool.withWorkerPrefix(slot, async (pfx) => {
            expect(seenActive.has(pfx)).toBe(false)
            seenActive.add(pfx)
            await delay(15)
            seenActive.delete(pfx)
          }),
        ),
      )

      // Concurrent borrow of the SAME worker slot throws loudly!
      const holdSlot0 = pool.withWorkerPrefix(0, async () => {
        await delay(40)
        return 'ok'
      })
      await expect(
        pool.withWorkerPrefix(0, async () => 'collision'),
      ).rejects.toThrow(/exclusivity violation/)
      expect(await holdSlot0).toBe('ok')

      // Thrown error inside withWorkerPrefix still releases slot cleanly.
      await expect(
        pool.withWorkerPrefix(1, async () => {
          throw new Error('boom')
        }),
      ).rejects.toThrow('boom')
      const reusedAfterThrow = await pool.withWorkerPrefix(1, async (pfx) => pfx)
      expect(reusedAfterThrow).toBe(pool.getWorkerPrefix(1))

      // Dispose is idempotent, stops every wineserver, removes all dirs, and detaches signal handlers.
      pool.dispose()
      pool.dispose()
      expect(pool.disposed).toBe(true)
      expect(stopped).toEqual([...pool.prefixes])
      expect(countLeakedPrefixDirs(parent)).toBe(0)
      expect(process.listenerCount('SIGINT')).toBe(sigIntBefore)
      expect(process.listenerCount('SIGTERM')).toBe(sigTermBefore)
      expect(() => pool.getWorkerPrefix(0)).toThrow(/disposed/)
    } finally {
      rmSync(parent, { recursive: true, force: true })
    }
  })

  it('disposes all already-allocated prefix dirs with 0 leaks when seeding fails midway', async () => {
    const parent = mkdtempSync(join(tmpdir(), 'd2w-pool-seedfail-'))
    let count = 0
    try {
      await expect(
        createWinePrefixPool({
          size: 4,
          parentDir: parent,
          env: {},
          seedPrefix: async (_base, target) => {
            const idx = count++
            writeFileSync(join(target, 'partial'), '1')
            if (idx === 2) throw new Error('disk full simulated')
          },
          stopWineserver: () => {},
        }),
      ).rejects.toThrow('disk full simulated')
      expect(countLeakedPrefixDirs(parent)).toBe(0)

      // F5: a synchronous throw on slot 1 while slot 0 is still seeding asynchronously must await
      // slot 0 via Promise.allSettled before disposing, leaving 0 recreated/leaked dirs.
      let slot0Resolved = false
      let slotIdx = 0
      await expect(
        createWinePrefixPool({
          size: 2,
          parentDir: parent,
          env: {},
          installSignalHandlers: false,
          seedPrefix: (_base, target) => {
            const idx = slotIdx++
            if (idx === 0) {
              return new Promise<void>((resolveSeed) => {
                setTimeout(() => {
                  mkdirSync(join(target, 'drive_c', 'D2'), { recursive: true })
                  slot0Resolved = true
                  resolveSeed()
                }, 40)
              })
            }
            throw new Error('sync boom on slot 1')
          },
          stopWineserver: () => {},
        }),
      ).rejects.toThrow('sync boom on slot 1')
      expect(slot0Resolved).toBe(true)
      expect(countLeakedPrefixDirs(parent)).toBe(0)

      // Default seeder rejects a base prefix directory missing drive_c/D2 before allocating slots.
      const emptyBase = join(parent, 'empty-base')
      mkdirSync(emptyBase, { recursive: true })
      await expect(
        createWinePrefixPool({
          size: 1,
          parentDir: parent,
          basePrefixDir: emptyBase,
          env: {},
          installSignalHandlers: false,
        }),
      ).rejects.toThrow(/missing drive_c\/D2/)
      expect(countLeakedPrefixDirs(parent)).toBe(0)
    } finally {
      rmSync(parent, { recursive: true, force: true })
    }
  })

  it('rejects explicit ORACLE_PREFIX conflict and builds sanitized child env', async () => {
    expect(() => assertNoOraclePrefixConflict({ ORACLE_PREFIX: '/tmp/user-pfx' })).toThrow(
      /Cannot combine --pool-wine-prefixes with an explicit ORACLE_PREFIX/,
    )
    // F7: whitespace-only ORACLE_PREFIX matches shell `[ -n ]` and is also rejected.
    expect(() => assertNoOraclePrefixConflict({ ORACLE_PREFIX: '   ' })).toThrow(/ORACLE_PREFIX/)
    expect(() => assertNoOraclePrefixConflict({ ORACLE_PREFIX: '' })).not.toThrow()
    expect(() => assertNoOraclePrefixConflict({})).not.toThrow()

    await expect(
      createWinePrefixPool({
        size: 1,
        env: { ORACLE_PREFIX: '/tmp/existing' },
        seedPrefix: () => {},
      }),
    ).rejects.toThrow(/ORACLE_PREFIX/)

    const childEnv = buildHeadlessOracleEnv(
      {
        PATH: '/usr/bin',
        ORACLE_BUILD: '/tmp/my-build',
        D2_ORACLE_ROOT: '/tmp/my-root',
        DISPLAY: ':0',
        ORACLE_DISPLAY: ':99',
        ORACLE_PREFIX: '/tmp/old',
      },
      { oraclePrefix: '/tmp/pool-0', tmpDir: '/tmp/run-tmp' },
    )
    expect(childEnv.ORACLE_PREFIX).toBe('/tmp/pool-0')
    expect(childEnv.TMPDIR).toBe('/tmp/run-tmp')
    expect(childEnv.ORACLE_BUILD).toBe('/tmp/my-build')
    expect(childEnv.D2_ORACLE_ROOT).toBe('/tmp/my-root')
    expect('DISPLAY' in childEnv).toBe(false)
    expect('ORACLE_DISPLAY' in childEnv).toBe(false)
  })

  it('stopWineserverSync escalates from timed-out -w to -k9 + brief -w', () => {
    const work = mkdtempSync(join(tmpdir(), 'd2w-ws-stop-'))
    try {
      const pfx = join(work, 'pfx')
      mkdirSync(pfx, { recursive: true })
      const log = join(work, 'ws.log')
      const k9Flag = join(work, 'k9')
      const ws = join(work, 'wineserver')
      writeFileSync(
        ws,
        `#!/usr/bin/env bash
echo "\$1|\${WINEPREFIX:-}" >> ${JSON.stringify(log)}
if [ "\$1" = "-k9" ]; then touch ${JSON.stringify(k9Flag)}; exit 0; fi
if [ "\$1" = "-w" ] && [ ! -f ${JSON.stringify(k9Flag)} ]; then sleep 20; fi
exit 0
`,
      )
      chmodSync(ws, 0o755)
      stopWineserverSync(pfx, ws, { waitSeconds: 1, kill9WaitSeconds: 1 })
      const calls = readFileSync(log, 'utf8').trim().split('\n')
      expect(calls).toEqual([`-k|${pfx}`, `-w|${pfx}`, `-k9|${pfx}`, `-w|${pfx}`])
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  }, 15_000)
})

describe('[#2110] run-headless-oracle.sh cleanup() & scrub_prefix_state() (shim tests)', () => {
  it('scrubs stale state pre-run and post-run on pooled ORACLE_PREFIX (including multi-client saves, cover/snap/bin/Fog/Temp) after wineserver -k && -w', () => {
    const work = mkdtempSync(join(tmpdir(), 'd2w-sh-pooled-ok-'))
    try {
      const h = setupFakeHeadlessHarness(work)
      const pooledPfx = join(work, 'pooled-slot-0')
      const stalePaths = seedStalePrefixArtifacts(pooledPfx)

      const scnPath = join(work, 'scn.json')
      writeFileSync(
        scnPath,
        JSON.stringify({
          seed: 1,
          save: h.savePath,
          frames: 10,
          difficulty: 0,
          charName: 'HostChar',
          oracleS2cOutOfFrame: true,
          clients: [
            { clientId: 1, joinFrame: 2, charName: 'HostChar', charClass: 1, save: h.savePath },
            { clientId: 2, joinFrame: 4, charName: 'GuestChar', charClass: 3, save: h.guestSavePath },
          ],
          inputs: [],
        }),
      )
      const outPath = join(work, 'out.ndjson')
      const res = spawnSync('bash', [h.scriptCopy, scnPath, outPath], {
        encoding: 'utf8',
        timeout: 15_000,
        env: {
          ...process.env,
          D2_ORACLE_ROOT: h.fakeRoot,
          ORACLE_BUILD: h.fakeBuild,
          ORACLE_PREFIX: pooledPfx,
          ORACLE_DISPLAY: ':77',
        },
      })
      expect(res.status, res.stderr).toBe(0)

      // Outputs were copied to $OUT and $OUT.d BEFORE post-run scrubbing!
      expect(existsSync(outPath)).toBe(true)
      expect(existsSync(`${outPath}.d/cover.ndjson`)).toBe(true)
      expect(existsSync(`${outPath}.d/snap-0002.ndjson`)).toBe(true)

      // Pre-run snapshot proves stale files were scrubbed BEFORE wine launched, while fresh
      // scenario + both multi-client saves + base D2 files were present.
      const preRun = readFileSync(h.preRunSnapshotFile, 'utf8').trim().split('\n')
      expect(preRun).toContain('./oracle/scenario.txt')
      expect(preRun).toContain('./D2/Save/HostChar.d2s')
      expect(preRun).toContain('./D2/Save/GuestChar.d2s')
      expect(preRun).toContain('./D2/D2Game.dll')
      expect(preRun).toContain('./D2/patch.txt')
      for (const stale of stalePaths) {
        if (stale === 'oracle/scenario.txt') continue
        expect(preRun, `stale ${stale} must be scrubbed pre-run`).not.toContain(`./${stale}`)
      }

      // Pooled prefix directory still exists, essential D2 files survive, and ALL per-run state is gone.
      expect(existsSync(pooledPfx)).toBe(true)
      const c = join(pooledPfx, 'drive_c')
      expect(existsSync(join(c, 'D2', 'D2Game.dll'))).toBe(true)
      expect(existsSync(join(c, 'D2', 'patch.txt'))).toBe(true)
      const mustBeGone = [
        ...stalePaths,
        'D2/Save/HostChar.d2s',
        'D2/Save/GuestChar.d2s',
        'D2/Save/ExtraRuntime.d2s',
        'D2/D2261213.txt',
        'D2/runtime.bin',
        'oracle/out/coll_2.bin',
        'oracle/out/log.txt',
        'users/tester/Temp/run1.tmp',
        'users/tester/AppData/Local/Temp/run2.tmp',
      ]
      for (const rel of mustBeGone) {
        expect(existsSync(join(c, rel)), `post-run scrub missed ${rel}`).toBe(false)
      }

      // wineserver -k followed by -w with exact WINEPREFIX, and ORACLE_DISPLAY unset.
      const events = readFileSync(h.logFile, 'utf8').trim().split('\n')
      expect(events[0]).toContain(`WINEPREFIX=${pooledPfx}`)
      expect(events[0]).toContain('ORACLE_DISPLAY=<unset>')
      expect(events.slice(1)).toEqual([
        `wineserver -k WINEPREFIX=${pooledPfx}`,
        `wineserver -w WINEPREFIX=${pooledPfx}`,
      ])
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('preserves non-zero exit code on wine failure, escalates hung wineserver -w to -k9, and still scrubs pooled prefix', () => {
    const work = mkdtempSync(join(tmpdir(), 'd2w-sh-pooled-fail-'))
    try {
      const h = setupFakeHeadlessHarness(work)
      const pooledPfx = join(work, 'pooled-slot-fail')
      seedStalePrefixArtifacts(pooledPfx)
      writeFileSync(h.wineExitCodeFile, '42')
      writeFileSync(h.hangFirstWaitFlag, '1')

      const scnPath = join(work, 'scn.json')
      writeFileSync(
        scnPath,
        JSON.stringify({
          seed: 1,
          save: h.savePath,
          frames: 10,
          difficulty: 0,
          oracleS2cOutOfFrame: true,
          inputs: [],
        }),
      )
      const outPath = join(work, 'out.ndjson')
      const res = spawnSync('bash', [h.scriptCopy, scnPath, outPath], {
        encoding: 'utf8',
        timeout: 15_000,
        env: {
          ...process.env,
          D2_ORACLE_ROOT: h.fakeRoot,
          ORACLE_BUILD: h.fakeBuild,
          ORACLE_PREFIX: pooledPfx,
          ORACLE_WINESERVER_WAIT_SECS: '1',
          ORACLE_WINESERVER_KILL9_WAIT_SECS: '1',
        },
      })
      expect(res.status).toBe(42)

      // Hung -w timed out and escalated cleanly to -k9 + brief -w.
      const events = readFileSync(h.logFile, 'utf8').trim().split('\n')
      expect(events.slice(1)).toEqual([
        `wineserver -k WINEPREFIX=${pooledPfx}`,
        `wineserver -w WINEPREFIX=${pooledPfx}`,
        `wineserver -k9 WINEPREFIX=${pooledPfx}`,
        `wineserver -w WINEPREFIX=${pooledPfx}`,
      ])

      // Post-run scrub still fired inside trap cleanup EXIT!
      const c = join(pooledPfx, 'drive_c')
      expect(existsSync(join(c, 'oracle', 'out', 'cover.ndjson'))).toBe(false)
      expect(existsSync(join(c, 'oracle', 'out', 'snap-0002.ndjson'))).toBe(false)
      expect(existsSync(join(c, 'oracle', 'out', 'oracle.ndjson'))).toBe(false)
      expect(existsSync(join(c, 'oracle', 'scenario.txt'))).toBe(false)
      expect(existsSync(join(c, 'D2', 'Save', 'Oracle.d2s'))).toBe(false)
      expect(existsSync(join(c, 'D2', 'D2261213.txt'))).toBe(false)
      expect(existsSync(join(c, 'D2', 'runtime.bin'))).toBe(false)
      expect(existsSync(join(c, 'D2', 'D2Game.dll'))).toBe(true)
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  }, 15_000)

  it('removes ephemeral d2host-pfx.* prefix dir on both success and failure (0 leaks)', () => {
    const work = mkdtempSync(join(tmpdir(), 'd2w-sh-ephemeral-'))
    try {
      const h = setupFakeHeadlessHarness(work)
      const pfxTmp = join(work, 'tmp-pfx')
      mkdirSync(pfxTmp, { recursive: true })
      const scnPath = join(work, 'scn.json')
      writeFileSync(
        scnPath,
        JSON.stringify({
          seed: 1,
          save: h.savePath,
          frames: 10,
          difficulty: 0,
          oracleS2cOutOfFrame: true,
          inputs: [],
        }),
      )

      const baseEnv: NodeJS.ProcessEnv = {
        ...process.env,
        D2_ORACLE_ROOT: h.fakeRoot,
        ORACLE_BUILD: h.fakeBuild,
        ORACLE_PREFIX: '',
        TMPDIR: pfxTmp,
      }

      const okRes = spawnSync('bash', [h.scriptCopy, scnPath, join(work, 'ok.ndjson')], {
        encoding: 'utf8',
        timeout: 15_000,
        env: baseEnv,
      })
      expect(okRes.status, okRes.stderr).toBe(0)
      expect(countLeakedPrefixDirs(pfxTmp)).toBe(0)

      writeFileSync(h.wineExitCodeFile, '17')
      const failRes = spawnSync('bash', [h.scriptCopy, scnPath, join(work, 'fail.ndjson')], {
        encoding: 'utf8',
        timeout: 15_000,
        env: baseEnv,
      })
      expect(failRes.status).toBe(17)
      expect(countLeakedPrefixDirs(pfxTmp)).toBe(0)
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('fails closed on nonexistent, missing-D2, or symlink ORACLE_PREFIX and never traverses symlinked Temp dirs during scrub', () => {
    const work = mkdtempSync(join(tmpdir(), 'd2w-sh-guards-'))
    try {
      const h = setupFakeHeadlessHarness(work)
      const scnPath = join(work, 'scn.json')
      writeFileSync(
        scnPath,
        JSON.stringify({
          seed: 1,
          save: h.savePath,
          frames: 10,
          difficulty: 0,
          oracleS2cOutOfFrame: true,
          inputs: [],
        }),
      )

      const runWithPfx = (pfx: string, label: string) =>
        spawnSync('bash', [h.scriptCopy, scnPath, join(work, `${label}.ndjson`)], {
          encoding: 'utf8',
          timeout: 15_000,
          env: {
            ...process.env,
            D2_ORACLE_ROOT: h.fakeRoot,
            ORACLE_BUILD: h.fakeBuild,
            ORACLE_PREFIX: pfx,
          },
        })

      // 1. Nonexistent path fails closed without creating it.
      const missingPfx = join(work, 'does-not-exist')
      const rMissing = runWithPfx(missingPfx, 'missing')
      expect(rMissing.status).not.toBe(0)
      expect(rMissing.stderr).toMatch(/invalid ORACLE_PREFIX/)
      expect(existsSync(missingPfx)).toBe(false)

      // 2. Existing dir lacking drive_c/D2 fails closed.
      const emptyDir = join(work, 'empty-dir')
      mkdirSync(emptyDir, { recursive: true })
      const rEmpty = runWithPfx(emptyDir, 'empty')
      expect(rEmpty.status).not.toBe(0)
      expect(rEmpty.stderr).toMatch(/missing non-symlink drive_c\/D2/)

      // 3. Symlink ORACLE_PREFIX fails closed and preserves target files untouched.
      const realPfx = join(work, 'real-pfx')
      seedStalePrefixArtifacts(realPfx)
      const symPfx = join(work, 'sym-pfx')
      symlinkSync(realPfx, symPfx)
      const rSym = runWithPfx(symPfx, 'sym')
      expect(rSym.status).not.toBe(0)
      expect(rSym.stderr).toMatch(/invalid ORACLE_PREFIX/)
      expect(existsSync(join(realPfx, 'drive_c', 'oracle', 'out', 'cover.ndjson'))).toBe(true)

      // 4. Symlinked Temp dir inside a valid prefix is skipped (external sentinel survives!).
      const outsideDir = join(work, 'outside-secret')
      mkdirSync(outsideDir, { recursive: true })
      const sentinel = join(outsideDir, 'keep-me.txt')
      writeFileSync(sentinel, 'untouched')
      const safePfx = join(work, 'safe-pfx')
      mkdirSync(join(safePfx, 'drive_c', 'D2', 'Save'), { recursive: true })
      mkdirSync(join(safePfx, 'drive_c', 'oracle', 'out'), { recursive: true })
      mkdirSync(join(safePfx, 'drive_c', 'users', 'ext'), { recursive: true })
      symlinkSync(outsideDir, join(safePfx, 'drive_c', 'users', 'ext', 'Temp'))
      const rSafe = runWithPfx(safePfx, 'safe')
      expect(rSafe.status, rSafe.stderr).toBe(0)
      expect(existsSync(sentinel)).toBe(true)
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })
})

describe('[#2110] bench-headless-oracle helpers — CLI, SHA-256 comparison & reporting', () => {
  it('parses --pool-wine-prefixes, --concurrency, --verify-determinism, --json, and --help', () => {
    const def = parseBenchCli([])
    expect(def.poolWinePrefixes).toBe(false)
    expect(def.concurrencyLevels).toEqual([1, 2, 4, 8])

    const pooled = parseBenchCli([
      '--pool-wine-prefixes',
      '--concurrency',
      '1,4',
      '--json',
      '/tmp/bench.json',
      '--skip-ts',
    ])
    expect(pooled.poolWinePrefixes).toBe(true)
    expect(pooled.verifyDeterminism).toBe(true)
    expect(pooled.concurrencyLevels).toEqual([1, 4])
    expect(pooled.jsonOutPath).toBe('/tmp/bench.json')
    expect(pooled.skipTs).toBe(true)

    expect(parseBenchCli(['--help']).help).toBe(true)
    expect(BENCH_HEADLESS_ORACLE_USAGE).toContain('--pool-wine-prefixes')
    expect(() => parseBenchCli(['--concurrency', '0'])).toThrow(/out of range/)
    expect(() => parseBenchCli(['--concurrency', ''])).toThrow(/--concurrency/)
    expect(() => parseBenchCli(['--concurrency', '1,,4'])).toThrow(/empty token/)
    expect(() => parseBenchCli(['--concurrency', '1,'])).toThrow(/empty token/)
    expect(() => parseBenchCli(['--concurrency', '1,1'])).toThrow(/Duplicate concurrency/)
    expect(() => parseBenchCli(['--concurrency', '01,4'])).toThrow(/Invalid concurrency/)
    expect(() => parseBenchCli(['--json', '   '])).toThrow(/non-empty/)
    expect(() => parseBenchCli(['--unknown'])).toThrow(/Unknown option/)
  })

  it('parses [d2host-113c] done lines with trailing players=N and detects SHA-256 mismatches & leaks', () => {
    const parsed = parseD2HostDoneLine(
      '[d2host-113c] done: frames=1000 seed=42 diff=0 init_ms=410.25 sim_ms=190.50 total_ms=600.75 effective_fps=5249.3 players=4\n',
    )
    expect(parsed).toEqual({
      frames: 1000,
      seed: 42,
      diff: 0,
      initMs: 410.25,
      simMs: 190.5,
      totalMs: 600.75,
      effectiveFps: 5249.3,
    })

    const expected = new Map([
      ['a', 'deadbeef'],
      ['b', 'cafebabe'],
    ])
    const identical = new Map([
      ['a', 'deadbeef'],
      ['b', 'cafebabe'],
    ])
    const diverged = new Map([
      ['a', 'deadbeef'],
      ['b', '00000000'],
    ])
    expect(compareRawSha256Maps(['a', 'b'], expected, identical)).toEqual({
      total: 2,
      matched: 2,
      allMatch: true,
      mismatches: [],
    })
    const bad = compareRawSha256Maps(['a', 'b'], expected, diverged)
    expect(bad.allMatch).toBe(false)
    expect(bad.matched).toBe(1)
    expect(bad.mismatches).toEqual([{ name: 'b', expected: 'cafebabe', actual: '00000000' }])

    // F8 / m3: empty recording list and empty SHA-256 digests never count as matches.
    expect(compareRawSha256Maps([], new Map(), new Map())).toEqual({
      total: 0,
      matched: 0,
      allMatch: false,
      mismatches: [],
    })
    const emptyDigest = compareRawSha256Maps(['a'], new Map([['a', '']]), new Map([['a', '']]))
    expect(emptyDigest.allMatch).toBe(false)
    expect(emptyDigest.matched).toBe(0)
    expect(emptyDigest.mismatches).toEqual([{ name: 'a', expected: '', actual: '' }])

    const row: PooledComparisonRow = {
      concurrency: 4,
      ephemeralWallMs: 24_000,
      pooledWallInclSeedMs: 10_000,
      pooledWallExclSeedMs: 6_000,
      poolSeedWallMs: 4_000,
      speedupInclSeed: 2.4,
      speedupExclSeed: 4.0,
      sha256MatchedVsEphemeralBaseline: 13,
      sha256MatchedVsEphemeralSameC: 12,
      sha256Total: 13,
      allSha256Match: false,
      mismatchedRecordings: ['sor-fire'],
      ephemeralLeakedPrefixDirs: 0,
      pooledLeakedPrefixDirs: 1,
    }
    const table = formatPooledComparisonTable([row])
    expect(table).toContain('2.40x')
    expect(table).toContain('4.00x')
    expect(table).toContain('12/13')

    const dummyReport: BenchReport = {
      timestampIso: '1970-01-01T00:00:00.000Z',
      host: {
        cpuModel: 'test',
        logicalCpus: 4,
        ramGiB: 16,
        platform: 'linux',
        arch: 'x64',
        nodeVersion: 'v24',
        wineVersion: 'wine-10',
      },
      recordingCount: 13,
      totalFrames: 20622,
      poolWinePrefixes: true,
      buildWarmupMs: 0,
      ts: null,
      baselineParity: null,
      wine: [],
      pooledComparison: [row],
    }
    const errs = hasBenchmarkErrors(dummyReport)
    expect(errs.some((e) => e.includes('sor-fire'))).toBe(true)
    expect(errs.some((e) => e.includes('leaked prefix dirs'))).toBe(true)
  })
})
