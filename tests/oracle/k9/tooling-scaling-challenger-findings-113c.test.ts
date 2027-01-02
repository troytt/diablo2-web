/**
 * `#2110` (`[K9-16]`): Independent Gate 2 Challenger finding-reproduction tests (MAJOR defects).
 *
 * Each test reproduces a genuine, concrete safety or fail-closed contract defect empirically
 * verified against HEAD (`115f6e3b`). Every test is deterministic, hermetic (fake Wine shims,
 * zero real Wine), and turns green once the corresponding root cause is fixed in product code:
 *
 * - F1 (MAJOR): `tools/oracle/run-headless-oracle.sh:339-353` fails to protect the golden base
 *   template `$D2_ORACLE_ROOT/wine/prefix` (absolute, trailing slash, or relative path) from
 *   being overwritten with `d2oracle.dll`/`d2host-113c.exe` and scrubbed in place.
 * - F2 (MAJOR): `tools/oracle/run-headless-oracle.sh:344-352,368-378` fails to reject symlinked
 *   `ORACLE_PREFIX` with trailing `/` or `/.` (POSIX `[ -L "$path/" ]` dereferences the symlink
 *   and scrubs the target), and fails to reject symlinked `drive_c/D2/Save`, `drive_c/oracle`,
 *   or `drive_c/oracle/out` (allowing `.d2s`/`scenario.txt`/`trace.ndjson` write escape outside
 *   the prefix with no post-run scrub).
 * - F3 (MAJOR): `tools/oracle/run-headless-oracle.sh:404` runs `"$W/wine"` synchronously in the
 *   foreground, blocking Bash `SIGTERM` trap delivery until Wine exits. Under cancellation with
 *   a grace timeout (`SIGTERM` -> `SIGKILL`, e.g. `timeout --foreground -k` or Node child cancel),
 *   `cleanup()` / `stop_wineserver()` never runs and ephemeral `d2host-pfx.*` dirs leak (while
 *   pooled prefixes remain unscrubbed).
 * - F4 (MAJOR): `tools/oracle/rerecord-play-recordings.ts:219-249` `extractRecordingD2sClassId()`
 *   does not verify the v1.13c `.d2s` header magic `0xAA55AA55` (`55 AA 55 AA` LE at `+0x00..+0x03`),
 *   silently returning `0` (Amazon) for all-zero 41-byte garbage or `3` (Paladin) for `0xDEADBEEF`.
 */

import { spawn, spawnSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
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
import { describe, expect, it } from 'vitest'

import { playRecordingBytesToBase64 } from '../../../src/server-host/index.ts'
import {
  D2S_CLASS_ID_OFFSET,
  extractRecordingD2sClassId,
} from '../../../tools/oracle/rerecord-play-recordings.ts'
import { countLeakedPrefixDirs } from '../../../tools/oracle/wine-prefix-pool.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const RUN_HEADLESS_SRC = resolve(REPO_ROOT, 'tools/oracle/run-headless-oracle.sh')

interface FindingShim {
  readonly scriptCopy: string
  readonly fakeRoot: string
  readonly fakeBuild: string
  readonly basePrefix: string
  readonly savePath: string
  readonly scnPath: string
  readonly logFile: string
  readonly winePidFile: string
}

function makeFindingShim(work: string, opts: { readonly sleepSecs?: number } = {}): FindingShim {
  const oracleDir = join(work, 'repo', 'tools', 'oracle')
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
  writeFileSync(join(basePrefix, 'drive_c', 'D2', 'Save', 'base_sentinel.d2s'), 'BASE_SAVE')
  writeFileSync(join(basePrefix, 'drive_c', 'D2', 'base_sentinel.bin'), 'BASE_BIN')
  writeFileSync(join(basePrefix, 'drive_c', 'D2', 'D2123456.txt'), 'BASE_LOG')
  writeFileSync(join(basePrefix, 'drive_c', 'oracle', 'out', 'base_sentinel.txt'), 'BASE_OUT')

  const logFile = join(work, 'events.log')
  const winePidFile = join(work, 'wine.pid')
  const wineBody =
    opts.sleepSecs !== undefined
      ? `#!/usr/bin/env bash
echo "WINE_START pfx=$WINEPREFIX pid=$$" >> ${JSON.stringify(logFile)}
echo $$ > ${JSON.stringify(winePidFile)}
exec sleep ${String(opts.sleepSecs)}
`
      : `#!/usr/bin/env bash
set -euo pipefail
echo "WINE_RUN pfx=$WINEPREFIX" >> ${JSON.stringify(logFile)}
printf '{"type":"hdr","s2cOutOfFrame":false}\\n{"frame":3,"s2c":[]}\\n' > "$WINEPREFIX/drive_c/oracle/out/trace.ndjson"
touch "$WINEPREFIX/drive_c/oracle/out/done"
echo "[d2host-113c] done: frames=5 seed=1 diff=0 init_ms=1.0 sim_ms=1.0 total_ms=2.0 effective_fps=2500.0 players=1"
`
  const wineBin = join(wineDir, 'wine')
  writeFileSync(wineBin, wineBody)
  chmodSync(wineBin, 0o755)

  const wsBin = join(wineDir, 'wineserver')
  writeFileSync(
    wsBin,
    `#!/usr/bin/env bash
echo "WINESERVER arg=\${1:-} pfx=$WINEPREFIX" >> ${JSON.stringify(logFile)}
exit 0
`,
  )
  chmodSync(wsBin, 0o755)

  const savePath = join(work, 'hero.d2s')
  const d2s = new Uint8Array(64)
  d2s[0] = 0x55
  d2s[1] = 0xaa
  d2s[2] = 0x55
  d2s[3] = 0xaa
  d2s[D2S_CLASS_ID_OFFSET] = 3
  writeFileSync(savePath, d2s)

  const scnPath = join(work, 'scn.json')
  writeFileSync(
    scnPath,
    JSON.stringify({ frames: 5, seed: 1, save: savePath, charName: 'Hero', inputs: [] }),
  )

  return { scriptCopy, fakeRoot, fakeBuild, basePrefix, savePath, scnPath, logFile, winePidFile }
}

function killPidIfAlive(pidFile: string): void {
  if (!existsSync(pidFile)) return
  const pid = Number.parseInt(readFileSync(pidFile, 'utf8').trim(), 10)
  if (Number.isInteger(pid) && pid > 1) {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      // Already terminated.
    }
  }
}

async function runWithSigtermAndGrace(
  h: FindingShim,
  opts: { readonly oraclePrefix: string | undefined; readonly tmpDir: string; readonly outPath: string },
): Promise<{
  readonly code: number | null
  readonly signal: NodeJS.Signals | null
  readonly elapsedAfterSigtermMs: number
  readonly hitGraceKill: boolean
}> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    D2_ORACLE_ROOT: h.fakeRoot,
    ORACLE_BUILD: h.fakeBuild,
    TMPDIR: opts.tmpDir,
  }
  if (opts.oraclePrefix === undefined) delete env.ORACLE_PREFIX
  else env.ORACLE_PREFIX = opts.oraclePrefix

  const child = spawn('bash', [h.scriptCopy, h.scnPath, opts.outPath], {
    env,
    stdio: 'ignore',
  })
  const waitStart = Date.now()
  while (!existsSync(h.winePidFile) || readFileSync(h.winePidFile, 'utf8').trim().length === 0) {
    if (Date.now() - waitStart > 10_000) {
      child.kill('SIGKILL')
      throw new Error('Timed out waiting for fake Wine process to start')
    }
    await new Promise((r) => setTimeout(r, 30))
  }

  let hitGraceKill = false
  const tSig = Date.now()
  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((res) => {
    child.on('close', (code, signal) => res({ code, signal }))
  })
  // Mirrors Node child timeout / `timeout --foreground -k 2.5`: SIGTERM to bash, then SIGKILL.
  child.kill('SIGTERM')
  const graceTimer = setTimeout(() => {
    hitGraceKill = true
    child.kill('SIGKILL')
  }, 2500)
  const outcome = await closed
  clearTimeout(graceTimer)
  return {
    code: outcome.code,
    signal: outcome.signal,
    elapsedAfterSigtermMs: Date.now() - tSig,
    hitGraceKill,
  }
}

describe('[#2110 Challenger Findings] MAJOR defects requiring fix', () => {
  it('F1: refuses ORACLE_PREFIX pointing to the golden base template $D2_ORACLE_ROOT/wine/prefix (absolute, trailing slash, or relative) without writing or scrubbing', () => {
    const work = mkdtempSync(join(tmpdir(), 'd2w-f2110-f1-'))
    try {
      const h = makeFindingShim(work)
      const cases: readonly { readonly label: string; readonly pfx: string; readonly cwd?: string }[] = [
        { label: 'absolute', pfx: h.basePrefix },
        { label: 'trailing-slash', pfx: `${h.basePrefix}/` },
        { label: 'relative', pfx: './prefix', cwd: join(h.fakeRoot, 'wine') },
      ]
      for (const c of cases) {
        const res = spawnSync('bash', [h.scriptCopy, h.scnPath, join(work, `${c.label}.ndjson`)], {
          encoding: 'utf8',
          timeout: 15_000,
          ...(c.cwd !== undefined ? { cwd: c.cwd } : {}),
          env: {
            ...process.env,
            D2_ORACLE_ROOT: h.fakeRoot,
            ORACLE_BUILD: h.fakeBuild,
            ORACLE_PREFIX: c.pfx,
          },
        })
        expect(res.status, `F1 (${c.label}) must fail closed`).not.toBe(0)
        expect(existsSync(join(h.basePrefix, 'drive_c', 'D2', 'Save', 'base_sentinel.d2s'))).toBe(
          true,
        )
        expect(existsSync(join(h.basePrefix, 'drive_c', 'D2', 'base_sentinel.bin'))).toBe(true)
        expect(existsSync(join(h.basePrefix, 'drive_c', 'D2', 'D2123456.txt'))).toBe(true)
        expect(existsSync(join(h.basePrefix, 'drive_c', 'oracle', 'out', 'base_sentinel.txt'))).toBe(
          true,
        )
        expect(existsSync(join(h.basePrefix, 'drive_c', 'D2', 'd2oracle.dll'))).toBe(false)
      }
      expect(existsSync(h.logFile)).toBe(false)
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('F2: rejects symlinked ORACLE_PREFIX with trailing "/" or "/." and rejects symlinked drive_c/D2/Save, drive_c/oracle, or drive_c/oracle/out', () => {
    const work = mkdtempSync(join(tmpdir(), 'd2w-f2110-f2-'))
    try {
      const h = makeFindingShim(work)

      // 2a. Symlinked ORACLE_PREFIX with trailing slash and "/." must fail closed identically to bare symlink.
      const realTarget = join(work, 'real-pfx')
      mkdirSync(join(realTarget, 'drive_c', 'D2', 'Save'), { recursive: true })
      mkdirSync(join(realTarget, 'drive_c', 'oracle', 'out'), { recursive: true })
      const targetSentinel = join(realTarget, 'drive_c', 'D2', 'Save', 'keep.d2s')
      writeFileSync(targetSentinel, 'MUST_SURVIVE')
      const symLink = join(work, 'sym-pfx')
      symlinkSync(realTarget, symLink)

      for (const [label, pfx] of [
        ['trailing-slash', `${symLink}/`],
        ['dot-suffix', `${symLink}/.`],
      ] as const) {
        const res = spawnSync('bash', [h.scriptCopy, h.scnPath, join(work, `${label}.ndjson`)], {
          encoding: 'utf8',
          timeout: 15_000,
          env: {
            ...process.env,
            D2_ORACLE_ROOT: h.fakeRoot,
            ORACLE_BUILD: h.fakeBuild,
            ORACLE_PREFIX: pfx,
          },
        })
        expect(res.status, `F2a (${label}) must reject symlink ORACLE_PREFIX`).not.toBe(0)
        expect(existsSync(targetSentinel), `F2a (${label}) must not scrub symlink target`).toBe(true)
      }

      // 2b. Symlinked drive_c/D2/Save must not allow copying .d2s outside the prefix.
      const victimSave = join(work, 'victim-save')
      mkdirSync(victimSave, { recursive: true })
      writeFileSync(join(victimSave, 'keep.txt'), 'KEEP')
      const pfxSymSave = join(work, 'pfx-sym-save')
      mkdirSync(join(pfxSymSave, 'drive_c', 'D2'), { recursive: true })
      mkdirSync(join(pfxSymSave, 'drive_c', 'oracle', 'out'), { recursive: true })
      symlinkSync(victimSave, join(pfxSymSave, 'drive_c', 'D2', 'Save'))
      const rSave = spawnSync('bash', [h.scriptCopy, h.scnPath, join(work, 'sym-save.ndjson')], {
        encoding: 'utf8',
        timeout: 15_000,
        env: {
          ...process.env,
          D2_ORACLE_ROOT: h.fakeRoot,
          ORACLE_BUILD: h.fakeBuild,
          ORACLE_PREFIX: pfxSymSave,
        },
      })
      expect(rSave.status, 'F2b: symlinked D2/Save must fail closed').not.toBe(0)
      expect(existsSync(join(victimSave, 'Hero.d2s'))).toBe(false)
      expect(existsSync(join(victimSave, 'keep.txt'))).toBe(true)

      // 2c. Symlinked drive_c/oracle/out must not allow writing trace.ndjson outside the prefix.
      const victimOut = join(work, 'victim-out')
      mkdirSync(victimOut, { recursive: true })
      writeFileSync(join(victimOut, 'keep.txt'), 'KEEP')
      const pfxSymOut = join(work, 'pfx-sym-out')
      mkdirSync(join(pfxSymOut, 'drive_c', 'D2', 'Save'), { recursive: true })
      mkdirSync(join(pfxSymOut, 'drive_c', 'oracle'), { recursive: true })
      symlinkSync(victimOut, join(pfxSymOut, 'drive_c', 'oracle', 'out'))
      const rOut = spawnSync('bash', [h.scriptCopy, h.scnPath, join(work, 'sym-out.ndjson')], {
        encoding: 'utf8',
        timeout: 15_000,
        env: {
          ...process.env,
          D2_ORACLE_ROOT: h.fakeRoot,
          ORACLE_BUILD: h.fakeBuild,
          ORACLE_PREFIX: pfxSymOut,
        },
      })
      expect(rOut.status, 'F2c: symlinked oracle/out must fail closed').not.toBe(0)
      expect(existsSync(join(victimOut, 'trace.ndjson'))).toBe(false)
      expect(existsSync(join(victimOut, 'keep.txt'))).toBe(true)

      // 2d. Symlinked drive_c/oracle must not allow writing scenario.txt outside the prefix.
      const victimOracle = join(work, 'victim-oracle')
      mkdirSync(join(victimOracle, 'out'), { recursive: true })
      writeFileSync(join(victimOracle, 'keep.txt'), 'KEEP')
      const pfxSymOracle = join(work, 'pfx-sym-oracle')
      mkdirSync(join(pfxSymOracle, 'drive_c', 'D2', 'Save'), { recursive: true })
      symlinkSync(victimOracle, join(pfxSymOracle, 'drive_c', 'oracle'))
      const rOracle = spawnSync(
        'bash',
        [h.scriptCopy, h.scnPath, join(work, 'sym-oracle.ndjson')],
        {
          encoding: 'utf8',
          timeout: 15_000,
          env: {
            ...process.env,
            D2_ORACLE_ROOT: h.fakeRoot,
            ORACLE_BUILD: h.fakeBuild,
            ORACLE_PREFIX: pfxSymOracle,
          },
        },
      )
      expect(rOracle.status, 'F2d: symlinked drive_c/oracle must fail closed').not.toBe(0)
      expect(existsSync(join(victimOracle, 'scenario.txt'))).toBe(false)
      expect(existsSync(join(victimOracle, 'keep.txt'))).toBe(true)
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('F3: interrupts active Wine promptly on SIGTERM, runs stop_wineserver, scrubs pooled prefix, and leaks 0 ephemeral d2host-pfx.* dirs', async () => {
    const work = mkdtempSync(join(tmpdir(), 'd2w-f2110-f3-'))
    const hEph = makeFindingShim(join(work, 'eph'), { sleepSecs: 15 })
    const hPool = makeFindingShim(join(work, 'pool'), { sleepSecs: 15 })
    try {
      // 3a. Ephemeral mode: SIGTERM must trigger cleanup() before 2.5s grace SIGKILL -> 0 leaked d2host-pfx.*.
      const ephTmp = join(work, 'eph-tmp')
      mkdirSync(ephTmp, { recursive: true })
      const ephRes = await runWithSigtermAndGrace(hEph, {
        oraclePrefix: undefined,
        tmpDir: ephTmp,
        outPath: join(work, 'eph.ndjson'),
      })
      expect(ephRes.hitGraceKill, 'F3a: bash must not block SIGTERM waiting on Wine').toBe(false)
      expect(ephRes.code === 143 || ephRes.signal === 'SIGTERM').toBe(true)
      expect(countLeakedPrefixDirs(ephTmp), 'F3a: 0 leaked d2host-pfx.* after SIGTERM').toBe(0)
      expect(readFileSync(hEph.logFile, 'utf8')).toContain('WINESERVER arg=-k')

      // 3b. Pooled mode: SIGTERM must interrupt Wine promptly, stop wineserver, and scrub D2/Save & oracle/out.
      const pooledPfx = join(work, 'pooled-pfx')
      mkdirSync(join(pooledPfx, 'drive_c', 'D2', 'Save'), { recursive: true })
      mkdirSync(join(pooledPfx, 'drive_c', 'oracle', 'out'), { recursive: true })
      const poolRes = await runWithSigtermAndGrace(hPool, {
        oraclePrefix: pooledPfx,
        tmpDir: work,
        outPath: join(work, 'pool.ndjson'),
      })
      expect(poolRes.hitGraceKill, 'F3b: bash must not block SIGTERM waiting on Wine').toBe(false)
      expect(poolRes.code === 143 || poolRes.signal === 'SIGTERM').toBe(true)
      expect(readFileSync(hPool.logFile, 'utf8')).toContain('WINESERVER arg=-k')
      expect(readdirSync(join(pooledPfx, 'drive_c', 'D2', 'Save'))).toEqual([])
      expect(readdirSync(join(pooledPfx, 'drive_c', 'oracle', 'out'))).toEqual([])
      expect(existsSync(join(pooledPfx, 'drive_c', 'oracle', 'scenario.txt'))).toBe(false)
    } finally {
      killPidIfAlive(hEph.winePidFile)
      killPidIfAlive(hPool.winePidFile)
      rmSync(work, { recursive: true, force: true })
    }
  }, 20_000)

  it('F4: extractRecordingD2sClassId rejects corrupt .d2s header magic (must equal 0xAA55AA55 LE at offset +0x00)', () => {
    const allZero = new Uint8Array(D2S_CLASS_ID_OFFSET + 1)
    expect(
      () =>
        extractRecordingD2sClassId({
          name: 'corrupt-zero',
          d2sBase64: playRecordingBytesToBase64(allZero),
        }),
      'F4: all-zero 41B buffer must not silently return class 0 (Amazon)',
    ).toThrow(/magic|d2s/i)

    const deadBeef = new Uint8Array(64)
    deadBeef[0] = 0xef
    deadBeef[1] = 0xbe
    deadBeef[2] = 0xad
    deadBeef[3] = 0xde
    deadBeef[D2S_CLASS_ID_OFFSET] = 3
    expect(
      () =>
        extractRecordingD2sClassId({
          name: 'corrupt-deadbeef',
          d2sBase64: playRecordingBytesToBase64(deadBeef),
        }),
      'F4: 0xDEADBEEF header must not silently return class 3 (Paladin)',
    ).toThrow(/magic|d2s/i)

    const swapped = new Uint8Array(64)
    swapped[0] = 0xaa
    swapped[1] = 0x55
    swapped[2] = 0xaa
    swapped[3] = 0x55
    swapped[D2S_CLASS_ID_OFFSET] = 1
    expect(
      () =>
        extractRecordingD2sClassId({
          name: 'corrupt-swapped-endian',
          d2sBase64: playRecordingBytesToBase64(swapped),
        }),
      'F4: big-endian AA 55 AA 55 header must be rejected',
    ).toThrow(/magic|d2s/i)

    expect(
      () =>
        extractRecordingD2sClassId({
          name: 'corrupt-mp-client1',
          d2sBase64: '',
          scenario: {
            clients: [{ clientId: 1, d2sBase64: playRecordingBytesToBase64(deadBeef) }],
          },
        }),
      'F4: multi-client Client 1 save with corrupt magic must be rejected',
    ).toThrow(/magic|d2s/i)
  })
})
