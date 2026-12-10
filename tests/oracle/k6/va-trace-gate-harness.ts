/**
 * Shared synthetic-fixture harness for the VA-trace AST gate tests.
 *
 * Builds an isolated miniature repository under `os.tmpdir()` (3-VA manifest, two bound kernel
 * files, a kernel index, the real pinned trace module, and one oracle harness file) and runs the
 * gate against it in any of its modes.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { REPO_ROOT_113C } from '../../../tools/oracle/kern-replay/replay-113c.ts'

export const INSTRUMENT_PY = join(REPO_ROOT_113C, 'tools/oracle/callgraph/instrument-va-trace.py')
export const AUDITOR_MJS = join(REPO_ROOT_113C, 'tools/oracle/callgraph/audit-va-trace-ast.mjs')
export const REAL_VA_TRACE_SRC = readFileSync(join(REPO_ROOT_113C, 'src/d2kern-113c/va-trace-113c.ts'), 'utf8')

export interface AstAuditViolation {
  readonly file: string
  readonly line: number
  readonly col: number
  readonly category: string
  readonly enclosingSymbol: string
  readonly detail: string
}

export interface AstAuditReport {
  readonly ok: boolean
  readonly mode: string
  readonly scope: string
  readonly auditedFiles: number
  readonly auditedFilesByRole: Readonly<Record<string, number>>
  readonly expectedBoundSymbols: number
  readonly expectedBoundVas: number
  readonly instrumentedSymbols: number
  readonly legitimateHits: number
  readonly uniqueLegitVas: number
  readonly dirtyPass1Files: number
  readonly appliedFiles: number
  readonly countsByCategory: Readonly<Record<string, number>>
  readonly violations: readonly AstAuditViolation[]
}

export const SYNTHETIC_MANIFEST = {
  functions: [
    {
      module: 'D2Common',
      va: '0x6FD51000',
      name: 'COMMON_Dual',
      status: 'diff-verified',
      kernFile: 'src/d2kern-113c/game/alpha.ts',
      tsSymbol: 'dualBoundFn',
    },
    {
      module: 'D2Game',
      va: '0x6FC41000',
      name: 'GAME_Dual',
      status: 'diff-verified',
      kernFile: 'src/d2kern-113c/game/alpha.ts',
      tsSymbol: 'dualBoundFn',
    },
    {
      module: 'D2Game',
      va: '0x6FC42000',
      name: 'GAME_Single',
      status: 'diff-verified',
      kernFile: 'src/d2kern-113c/game/beta.ts',
      tsSymbol: 'singleBoundFn',
    },
  ],
}

export const ALPHA_REL = 'src/d2kern-113c/game/alpha.ts'
export const BETA_REL = 'src/d2kern-113c/game/beta.ts'
export const INDEX_REL = 'src/d2kern-113c/index.ts'
export const VA_TRACE_REL = 'src/d2kern-113c/va-trace-113c.ts'
export const HARNESS_REL = 'tools/oracle/harness.ts'

export const CLEAN_ALPHA_TS = `import { hitD2CommonVa113c, hitD2GameVa113c } from '../va-trace-113c.ts'

export function dualBoundFn(x: number): number {
  hitD2CommonVa113c(0x6FD51000)
  hitD2GameVa113c(0x6FC41000)
  return x + 1
}
`

export const CLEAN_BETA_TS = `import { hitD2GameVa113c } from '../va-trace-113c.ts'

export function singleBoundFn(x: number): number {
  hitD2GameVa113c(0x6FC42000)
  return x * 2
}
`

export const CLEAN_INDEX_TS = `export { dualBoundFn } from './game/alpha.ts'
export { singleBoundFn } from './game/beta.ts'
`

export const CLEAN_HARNESS_TS = `import { beginVaTrace113c, endVaTrace113c, isVaTraceActive113c } from '../../src/d2kern-113c/va-trace-113c.ts'

export function runTrace(): Set<string> {
  beginVaTrace113c()
  if (!isVaTraceActive113c()) throw new Error('inactive')
  return endVaTrace113c()
}
`

/** File content, `null` to delete a baseline file, or a symlink target. */
export type FixtureEntry = string | null | { readonly symlinkTo: string }
export type FixtureFiles = Readonly<Record<string, FixtureEntry>>

export const ALLOWLIST_REL = 'tools/oracle/callgraph/va-trace-gate-allowlist.json'
export const HARNESS_PINS_REL = 'tools/oracle/callgraph/va-trace-harness-pins.json'

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** Pin document for trace-driving files, each with its sorted reachable kernel symbols. */
export function harnessPinsJson(pins: Readonly<Record<string, readonly string[]>>): string {
  const out: Record<string, { sha256: string; kernelSymbols: readonly string[] }> = {}
  for (const [file, symbols] of Object.entries(pins)) {
    out[file] = { sha256: sha256Hex(symbols.join('\n')), kernelSymbols: symbols }
  }
  return JSON.stringify({ pins: out }, null, 2)
}

/** Allowlist entry hash: category + whitespace-normalised statement text. */
export function allowlistSha(category: string, statement: string): string {
  return sha256Hex(`${category}\n${statement.replace(/\s+/g, ' ').trim()}`)
}

const BASELINE_FILES: Readonly<Record<string, string>> = {
  // The clean harness drives the trace and reaches no kernel symbol other than the trace lifecycle.
  [HARNESS_PINS_REL]: harnessPinsJson({ [HARNESS_REL]: [] }),
  [VA_TRACE_REL]: REAL_VA_TRACE_SRC,
  [INDEX_REL]: CLEAN_INDEX_TS,
  [ALPHA_REL]: CLEAN_ALPHA_TS,
  [BETA_REL]: CLEAN_BETA_TS,
  [HARNESS_REL]: CLEAN_HARNESS_TS,
}

export function writeFixtureFiles(rootDir: string, files: FixtureFiles): void {
  for (const [rel, entry] of Object.entries(files)) {
    const abs = join(rootDir, rel)
    if (entry === null) {
      rmSync(abs, { force: true })
      continue
    }
    mkdirSync(dirname(abs), { recursive: true })
    if (typeof entry === 'string') {
      writeFileSync(abs, entry, 'utf8')
    } else {
      symlinkSync(entry.symlinkTo, abs)
    }
  }
}

export interface Fixture {
  readonly root: string
  readonly manifestPath: string
  read(rel: string): string
}

/** Materialise the baseline fixture plus `files`, run `fn`, and always remove the directory. */
export function withFixture<T>(files: FixtureFiles, fn: (fx: Fixture) => T): T {
  const root = mkdtempSync(join(tmpdir(), 'd2w-va-audit-'))
  try {
    const manifestPath = join(root, 'manifest.json')
    writeFileSync(manifestPath, JSON.stringify(SYNTHETIC_MANIFEST, null, 2), 'utf8')
    writeFixtureFiles(root, { ...BASELINE_FILES, ...files })
    return fn({ root, manifestPath, read: (rel) => readFileSync(join(root, rel), 'utf8') })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

export interface GateRun {
  readonly status: number | null
  readonly report: AstAuditReport | null
  readonly stdout: string
  readonly stderr: string
}

function toGateRun(proc: { status: number | null; stdout: string; stderr: string }): GateRun {
  let report: AstAuditReport | null = null
  const out = proc.stdout.trim()
  if (out.startsWith('{')) {
    report = JSON.parse(out) as AstAuditReport
  }
  return { status: proc.status, report, stdout: proc.stdout, stderr: proc.stderr }
}

/** Run the Node auditor directly. */
export function runAuditor(args: readonly string[], cwd: string = REPO_ROOT_113C): GateRun {
  return toGateRun(spawnSync('node', [AUDITOR_MJS, ...args], { cwd, encoding: 'utf8' }))
}

/** Run the Python wrapper (the documented entry point). */
export function runWrapper(args: readonly string[], cwd: string = REPO_ROOT_113C): GateRun {
  return toGateRun(spawnSync('python3', ['-B', INSTRUMENT_PY, ...args], { cwd, encoding: 'utf8' }))
}

export type GateMode = 'root' | 'file' | 'check' | 'apply'

/** Run one gate mode against an already materialised fixture. */
export function runGateOnFixture(
  fx: Fixture,
  mode: GateMode,
  opts?: { viaPython?: boolean; auditFile?: string },
): GateRun {
  if (mode === 'check' || mode === 'apply') {
    return runAuditor(['--mode', mode, '--repo-root', fx.root, '--manifest', fx.manifestPath, '--json'])
  }
  const fileArgs = mode === 'file' && opts?.auditFile ? ['--audit-file', join(fx.root, opts.auditFile)] : []
  if (opts?.viaPython) {
    return runWrapper(['--audit-root', fx.root, ...fileArgs, '--manifest', fx.manifestPath, '--json'])
  }
  return runAuditor([
    '--mode',
    'audit',
    '--repo-root',
    REPO_ROOT_113C,
    '--audit-root',
    fx.root,
    ...fileArgs,
    '--manifest',
    fx.manifestPath,
    '--json',
  ])
}

export function categoriesOf(run: GateRun): string[] {
  return run.report ? Object.keys(run.report.countsByCategory) : []
}

const SOURCE_EXT_RE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/

/**
 * Independent count of the files the full-tree gate must parse: every tracked or untracked-but-not-ignored
 * source file in the repository, minus the gate script itself (the trust root).
 */
export function countRepoSourceFiles(repoRoot: string = REPO_ROOT_113C): number {
  const res = spawnSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  if (res.status !== 0) throw new Error(`git ls-files failed: ${res.stderr}`)
  const files = res.stdout.split('\0').filter((f) => SOURCE_EXT_RE.test(f))
  return files.filter((f) => f !== 'tools/oracle/callgraph/audit-va-trace-ast.mjs').length
}
