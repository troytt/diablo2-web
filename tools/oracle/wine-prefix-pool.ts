/**
 * `#2110`: Reusable worker-exclusive Wine prefix pool for headless 1.13c oracle tooling.
 *
 * Allocates at most `size` (`<= concurrency`) persistent `WINEPREFIX` directories seeded once from
 * `$D2_ORACLE_ROOT/wine/prefix` via `cp -a` (preserving symlinked MPQs identically to
 * `tools/oracle/run-headless-oracle.sh`), enforces strict 1-slot-per-worker exclusivity at
 * runtime, and unconditionally stops `wineserver` (bounded `timeout 10 -w` with `-k9` fallback)
 * and removes every allocated directory on `dispose()`, thrown error, or `SIGINT`/`SIGTERM`.
 */

import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'

/** Directory name prefix for pool-owned Wine prefixes. */
export const WINE_PREFIX_POOL_DIR_PREFIX = 'd2oracle-pool-'
/** Directory name prefix for ephemeral prefixes created by `run-headless-oracle.sh`. */
export const EPHEMERAL_WINE_PREFIX_DIR_PREFIX = 'd2host-pfx.'

const DEFAULT_WINESERVER_WAIT_SECS = 10
const DEFAULT_WINESERVER_KILL9_WAIT_SECS = 2

/** Resolve the headless oracle root identically to `tools/oracle/run-headless-oracle.sh`. */
export function resolveOracleRoot(env: NodeJS.ProcessEnv = process.env): string {
  const envRoot = env.D2_ORACLE_ROOT
  if (envRoot !== undefined && envRoot.length > 0) return resolve(envRoot)
  return join(homedir(), '.local', 'opt', 'd2oracle')
}

/** Resolve the `wineserver` binary under an oracle root. */
export function resolveWineserverBin(oracleRoot: string): string {
  return join(oracleRoot, 'wine', 'root', 'usr', 'lib', 'x86_64-linux-gnu', 'wine', 'wineserver')
}

/**
 * Reject combining `--pool-wine-prefixes` with a caller-supplied non-empty `ORACLE_PREFIX` so we
 * never silently ignore or scrub an externally owned Wine prefix.
 */
export function assertNoOraclePrefixConflict(env: NodeJS.ProcessEnv = process.env): void {
  const explicit = env.ORACLE_PREFIX
  // Match `run-headless-oracle.sh` (`[ -n "${ORACLE_PREFIX:-}" ]`): reject any non-empty value,
  // including whitespace-only strings.
  if (explicit !== undefined && explicit.length > 0) {
    throw new Error(
      'Cannot combine --pool-wine-prefixes with an explicit ORACLE_PREFIX environment variable; unset ORACLE_PREFIX so the pool can manage isolated per-worker prefixes',
    )
  }
}

/**
 * Build child environment for `tools/oracle/run-headless-oracle.sh`: injects explicit
 * `ORACLE_PREFIX` (pooled slot path or `''` for ephemeral) and `TMPDIR`, removes `DISPLAY` and
 * `ORACLE_DISPLAY`, and preserves caller `ORACLE_BUILD` / `D2_ORACLE_ROOT`.
 */
export function buildHeadlessOracleEnv(
  baseEnv: NodeJS.ProcessEnv,
  opts: { readonly oraclePrefix: string; readonly tmpDir: string },
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...baseEnv,
    ORACLE_PREFIX: opts.oraclePrefix,
    TMPDIR: opts.tmpDir,
  }
  delete env.DISPLAY
  delete env.ORACLE_DISPLAY
  return env
}

/**
 * Stop any `wineserver` bound to `prefixDir` and wait for a clean shutdown within a bounded
 * timeout, escalating to `wineserver -k9` if the graceful wait times out or fails.
 */
export function stopWineserverSync(
  prefixDir: string,
  wineserverBin: string,
  opts: {
    readonly waitSeconds?: number | undefined
    readonly kill9WaitSeconds?: number | undefined
  } = {},
): void {
  if (!existsSync(prefixDir) || !existsSync(wineserverBin)) return
  const waitSecs = opts.waitSeconds ?? DEFAULT_WINESERVER_WAIT_SECS
  const kill9WaitSecs = opts.kill9WaitSeconds ?? DEFAULT_WINESERVER_KILL9_WAIT_SECS
  if (!Number.isInteger(waitSecs) || waitSecs < 1) {
    throw new RangeError(`waitSeconds must be a positive integer (got ${String(waitSecs)})`)
  }
  if (!Number.isInteger(kill9WaitSecs) || kill9WaitSecs < 1) {
    throw new RangeError(`kill9WaitSeconds must be a positive integer (got ${String(kill9WaitSecs)})`)
  }
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    WINEPREFIX: prefixDir,
    WINESERVER: wineserverBin,
  }

  spawnSync(wineserverBin, ['-k'], {
    env,
    stdio: 'ignore',
    timeout: Math.max(5000, waitSecs * 1000),
  })

  const waitRes = spawnSync('timeout', [String(waitSecs), wineserverBin, '-w'], {
    env,
    stdio: 'ignore',
    timeout: (waitSecs + 2) * 1000,
  })
  if (waitRes.status !== 0) {
    spawnSync(wineserverBin, ['-k9'], {
      env,
      stdio: 'ignore',
      timeout: 5000,
    })
    spawnSync('timeout', [String(kill9WaitSecs), wineserverBin, '-w'], {
      env,
      stdio: 'ignore',
      timeout: (kill9WaitSecs + 2) * 1000,
    })
  }
}

/** Count leftover ephemeral (`d2host-pfx.*`) or pooled (`d2oracle-pool-*`) prefix directories. */
export function countLeakedPrefixDirs(
  parentDir: string,
  prefixes: readonly string[] = [EPHEMERAL_WINE_PREFIX_DIR_PREFIX, WINE_PREFIX_POOL_DIR_PREFIX],
): number {
  if (!existsSync(parentDir)) return 0
  let count = 0
  for (const entry of readdirSync(parentDir)) {
    if (prefixes.some((p) => entry.startsWith(p))) {
      count++
    }
  }
  return count
}

function defaultSeedPrefixAsync(
  basePrefixDir: string,
  targetPrefixDir: string,
  activeChildren: Set<ChildProcess>,
): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn('cp', ['-a', `${basePrefixDir}/.`, `${targetPrefixDir}/`], {
      stdio: ['ignore', 'ignore', 'pipe'],
    })
    activeChildren.add(child)
    const errChunks: Buffer[] = []
    child.stderr.on('data', (chunk: Buffer) => {
      errChunks.push(chunk)
    })
    child.on('error', (err) => {
      activeChildren.delete(child)
      rejectPromise(err)
    })
    child.on('close', (code, signal) => {
      activeChildren.delete(child)
      if (code === 0) {
        resolvePromise()
        return
      }
      const detail = Buffer.concat(errChunks).toString('utf8').trim().slice(-400)
      rejectPromise(
        new Error(
          `Failed to seed pooled Wine prefix from ${basePrefixDir} (rc=${String(code)}, signal=${String(signal)}): ${detail}`,
        ),
      )
    })
  })
}

export interface WinePrefixPoolOptions {
  /** Number of worker-exclusive Wine prefix slots (`>= 1`, should be `<= concurrency`). */
  readonly size: number
  /** Parent directory holding `d2oracle-pool-*` prefix directories (defaults to `os.tmpdir()`). */
  readonly parentDir?: string | undefined
  /** Override oracle root (defaults to `resolveOracleRoot(env)`). */
  readonly oracleRoot?: string | undefined
  /** Override base Wine prefix template directory (defaults to `<oracleRoot>/wine/prefix`). */
  readonly basePrefixDir?: string | undefined
  /** Override `wineserver` binary path used during teardown. */
  readonly wineserverBin?: string | undefined
  /** Environment checked for conflicting `ORACLE_PREFIX` and `D2_ORACLE_ROOT`. */
  readonly env?: NodeJS.ProcessEnv | undefined
  /** Temp directory prefix (defaults to `WINE_PREFIX_POOL_DIR_PREFIX`). */
  readonly dirPrefix?: string | undefined
  /** Register `SIGINT` / `SIGTERM` cleanup hooks until `dispose()` (defaults to `true`). */
  readonly installSignalHandlers?: boolean | undefined
  /** Optional custom seeder (useful in unit tests without copying the 1.2 GiB Wine prefix). */
  readonly seedPrefix?: ((basePrefixDir: string, targetPrefixDir: string) => void | Promise<void>) | undefined
  /** Optional custom `wineserver` stopper (useful in unit tests). */
  readonly stopWineserver?: ((prefixDir: string, wineserverBin: string) => void) | undefined
}

export interface WinePrefixPool {
  readonly size: number
  readonly parentDir: string
  readonly prefixes: readonly string[]
  readonly seedWallMs: number
  readonly disposed: boolean
  /** Return the exclusive prefix directory assigned to `workerIdx` (`0 <= workerIdx < size`). */
  getWorkerPrefix(workerIdx: number): string
  /**
   * Run `fn` with strict runtime exclusivity on `workerIdx`'s prefix directory. Throws loudly if
   * two concurrent invocations attempt to borrow the same worker slot simultaneously.
   */
  withWorkerPrefix<T>(workerIdx: number, fn: (prefixDir: string) => Promise<T>): Promise<T>
  /**
   * Idempotently stop `wineserver` (bounded wait + `-k9` fallback) for every allocated prefix,
   * remove all pooled prefix directories, and detach signal handlers.
   */
  dispose(): void
}

/**
 * Allocate and seed a pool of `options.size` worker-exclusive Wine prefixes.
 * On any seeding failure, all already-allocated prefix directories are disposed before throwing.
 */
export async function createWinePrefixPool(
  options: WinePrefixPoolOptions,
): Promise<WinePrefixPool> {
  const env = options.env ?? process.env
  assertNoOraclePrefixConflict(env)

  if (!Number.isInteger(options.size) || options.size < 1) {
    throw new RangeError(`WinePrefixPool size must be a positive integer (got ${String(options.size)})`)
  }

  const oracleRoot = options.oracleRoot !== undefined ? resolve(options.oracleRoot) : resolveOracleRoot(env)
  const basePrefixDir =
    options.basePrefixDir !== undefined
      ? resolve(options.basePrefixDir)
      : join(oracleRoot, 'wine', 'prefix')
  const wineserverBin =
    options.wineserverBin !== undefined
      ? resolve(options.wineserverBin)
      : resolveWineserverBin(oracleRoot)
  const parentDir = resolve(options.parentDir ?? tmpdir())
  const dirPrefix = options.dirPrefix ?? WINE_PREFIX_POOL_DIR_PREFIX
  if (dirPrefix.length === 0 || dirPrefix.includes('/') || dirPrefix.includes('\\') || dirPrefix.includes('..')) {
    throw new RangeError(`WinePrefixPool dirPrefix must be a simple filename prefix (got ${JSON.stringify(dirPrefix)})`)
  }
  const activeSeedChildren = new Set<ChildProcess>()
  const seedFn =
    options.seedPrefix ??
    ((base: string, target: string) => defaultSeedPrefixAsync(base, target, activeSeedChildren))
  const stopFn = options.stopWineserver ?? stopWineserverSync
  const installSignals = options.installSignalHandlers !== false

  if (options.seedPrefix === undefined) {
    if (!existsSync(basePrefixDir) || !statSync(basePrefixDir).isDirectory()) {
      throw new Error(`Missing base Wine prefix template directory: ${basePrefixDir}`)
    }
    const baseD2Dir = join(basePrefixDir, 'drive_c', 'D2')
    if (!existsSync(baseD2Dir) || !statSync(baseD2Dir).isDirectory()) {
      throw new Error(`Invalid base Wine prefix template (missing drive_c/D2): ${basePrefixDir}`)
    }
  }

  mkdirSync(parentDir, { recursive: true })

  const allocated: string[] = []
  const inUse = new Set<number>()
  let isDisposed = false
  let signalHandlersAttached = false

  const handleSignal = (sig: NodeJS.Signals): void => {
    try {
      dispose()
    } finally {
      if (process.listenerCount(sig) === 0) {
        process.kill(process.pid, sig)
      }
    }
  }
  const onSigInt = (): void => {
    handleSignal('SIGINT')
  }
  const onSigTerm = (): void => {
    handleSignal('SIGTERM')
  }

  const detachSignals = (): void => {
    if (!signalHandlersAttached) return
    signalHandlersAttached = false
    process.off('SIGINT', onSigInt)
    process.off('SIGTERM', onSigTerm)
  }

  const dispose = (): void => {
    if (isDisposed) return
    isDisposed = true
    detachSignals()
    for (const child of activeSeedChildren) {
      try {
        child.kill('SIGKILL')
      } catch {
        // Already terminated.
      }
    }
    activeSeedChildren.clear()
    const errors: unknown[] = []
    for (let i = 0; i < allocated.length; i++) {
      const pfx = allocated[i]!
      try {
        stopFn(pfx, wineserverBin)
      } catch (err: unknown) {
        errors.push(err)
      }
      try {
        rmSync(pfx, { recursive: true, force: true })
      } catch (err: unknown) {
        errors.push(err)
      }
    }
    inUse.clear()
    if (errors.length > 0) {
      throw errors[0]
    }
  }

  if (installSignals) {
    process.on('SIGINT', onSigInt)
    process.on('SIGTERM', onSigTerm)
    signalHandlersAttached = true
  }

  const t0 = performance.now()
  try {
    for (let i = 0; i < options.size; i++) {
      allocated.push(mkdtempSync(join(parentDir, dirPrefix)))
    }
    // Defer invocation via `.then()` so a synchronous throw on slot k>0 still awaits all
    // already-started async seeders via `Promise.allSettled` before rolling back & disposing.
    const settled = await Promise.allSettled(
      allocated.map((targetDir) => Promise.resolve().then(() => seedFn(basePrefixDir, targetDir))),
    )
    const firstFailure = settled.find((r): r is PromiseRejectedResult => r.status === 'rejected')
    if (firstFailure !== undefined) {
      throw firstFailure.reason
    }
    if (isDisposed) {
      throw new Error('WinePrefixPool was disposed while seeding')
    }
  } catch (err: unknown) {
    dispose()
    throw err
  }
  const seedWallMs = performance.now() - t0
  const frozenPrefixes: readonly string[] = Object.freeze([...allocated])

  const getWorkerPrefix = (workerIdx: number): string => {
    if (isDisposed) {
      throw new Error('WinePrefixPool has already been disposed')
    }
    if (!Number.isInteger(workerIdx) || workerIdx < 0 || workerIdx >= frozenPrefixes.length) {
      throw new RangeError(
        `Worker slot index ${String(workerIdx)} out of range [0, ${String(frozenPrefixes.length - 1)}]`,
      )
    }
    return frozenPrefixes[workerIdx]!
  }

  const withWorkerPrefix = async <T>(
    workerIdx: number,
    fn: (prefixDir: string) => Promise<T>,
  ): Promise<T> => {
    const pfx = getWorkerPrefix(workerIdx)
    if (inUse.has(workerIdx)) {
      throw new Error(
        `WinePrefixPool exclusivity violation: worker slot ${String(workerIdx)} (${pfx}) is already in use`,
      )
    }
    inUse.add(workerIdx)
    try {
      return await fn(pfx)
    } finally {
      inUse.delete(workerIdx)
    }
  }

  return {
    size: frozenPrefixes.length,
    parentDir,
    prefixes: frozenPrefixes,
    seedWallMs,
    get disposed(): boolean {
      return isDisposed
    },
    getWorkerPrefix,
    withWorkerPrefix,
    dispose,
  }
}
