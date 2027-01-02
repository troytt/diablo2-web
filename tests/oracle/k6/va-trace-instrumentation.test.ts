/**
 * Hardened VA-trace instrumentation AST gate & pre-boot exemption freeze test suite.
 *
 * Verifies:
 * 1. Live repo `instrument-va-trace.py --check` and `--check --json` exact invariants
 *    (`4804` bound symbols, `4810` legitimate VA hits, `4810` unique VAs, `0` drift, `0` violations).
 * 2. Synthetic positive control on an isolated temp directory under `os.tmpdir()`.
 * 3. All 17+ adversarial AST bypass vectors (`OF`, `SF`, `NL`, `UNBOUND`, `DUPLICATE`, `NESTED`,
 *    `ALIASED_IMPORT`, `NAMESPACE_IMPORT`, `REEXPORT`, `DYNAMIC_IMPORT`, `DYNAMIC_EVAL`,
 *    `COMPUTED_ACCESS`, `DESTRUCTURING`, `LOCAL_ALIAS`, `INDIRECT_CALL`, `DYNAMIC_ARG`,
 *    `FORBIDDEN_IMPORT`, `VA_TRACE_TAMPER`, `UNUSED_IMPORT`, `DUPLICATE_SYMBOL_DECL`).
 * 4. Cryptographic + count freeze on `docs/oracle/k6-coverage/preboot-f1-f2-exemptions.json`
 *    (positive and in-memory negative controls).
 */
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  K6_PREBOOT_EXEMPTIONS_FREEZE_113C,
  K6_PREBOOT_EXEMPTIONS_PATH_113C,
  verifyK6PrebootExemptionsFreeze113c,
  type K6PrebootExemptionsFile113c,
} from '../../../tools/oracle/k6/k6-runtime-exec-exemptions.ts'
import { REPO_ROOT_113C } from '../../../tools/oracle/kern-replay/replay-113c.ts'
import {
  INSTRUMENT_PY,
  countRepoSourceFiles,
  REAL_VA_TRACE_SRC,
  runGateOnFixture,
  withFixture,
  type AstAuditReport,
} from './va-trace-gate-harness.ts'

function runSyntheticAudit(
  files: Record<string, string>,
  opts?: { viaPython?: boolean; auditFile?: string },
): { status: number | null; report: AstAuditReport; stderr: string } {
  return withFixture(files, (fx) => {
    const run = runGateOnFixture(fx, opts?.auditFile ? 'file' : 'root', opts)
    expect(run.report, `stderr=${run.stderr}`).not.toBeNull()
    return { status: run.status, report: run.report!, stderr: run.stderr }
  })
}

describe('[K6] Hardened Full-AST VA-trace instrumentation gate & exemption freeze', () => {
  it(
    'passes live repo instrument-va-trace.py --check with exact human summary',
    () => {
      const plain = spawnSync('python3', ['-B', INSTRUMENT_PY, '--check'], {
        cwd: REPO_ROOT_113C,
        encoding: 'utf8',
      })
      expect(plain.status, plain.stderr).toBe(0)
      expect(plain.stdout).toContain(
        '[instrument-va-trace] CHECK OK (4804 instrumented kernel symbols, 4810 legitimate VA hits, 0 unauthorized hits)',
      )
    },
    180_000,
  )

  it(
    'passes live repo instrument-va-trace.py --check --json with exact pinned counts',
    () => {
      const jsonProc = spawnSync('python3', ['-B', INSTRUMENT_PY, '--check', '--json'], {
        cwd: REPO_ROOT_113C,
        encoding: 'utf8',
      })
      expect(jsonProc.status, jsonProc.stderr).toBe(0)
      const report = JSON.parse(jsonProc.stdout) as AstAuditReport
      expect(report.ok).toBe(true)
      expect(report.mode).toBe('check')
      expect(report.expectedBoundSymbols).toBe(4804)
      expect(report.expectedBoundVas).toBe(4810)
      expect(report.instrumentedSymbols).toBe(4804)
      expect(report.legitimateHits).toBe(4810)
      expect(report.uniqueLegitVas).toBe(4810)
      expect(report.dirtyPass1Files).toBe(0)
      expect(report.countsByCategory).toEqual({})
      expect(report.violations).toEqual([])
      // Whole-repository scope, no text prefilter, no per-directory opt-in: the gate parses exactly the
      // source files git knows about (tracked or untracked-and-not-ignored), minus its own script.
      expect(report.scope).toBe('full-tree')
      expect(report.auditedFiles).toBe(countRepoSourceFiles())
      expect(report.auditedFilesByRole['va-trace-def']).toBe(1)
      expect(report.auditedFilesByRole['d2kern']).toBeGreaterThanOrEqual(154)
      // Post-K10-07 (#2118) harness count is ~1137 after removing legacy src/server tests; exact total checked above.
      expect(report.auditedFilesByRole['harness']).toBeGreaterThanOrEqual(1000)
    },
    180_000,
  )

  it(
    'passes synthetic positive control via both Python wrapper and Node auditor',
    () => {
      for (const viaPython of [true, false]) {
        const { status, report } = runSyntheticAudit({}, { viaPython })
        expect(status).toBe(0)
        expect(report.ok).toBe(true)
        expect(report.instrumentedSymbols).toBe(2)
        expect(report.legitimateHits).toBe(3)
        expect(report.uniqueLegitVas).toBe(3)
        expect(report.violations).toEqual([])
      }
    },
    30_000,
  )

  it(
    'rejects OF, SF, NL, UNBOUND, and DUPLICATE unauthorized hitD2*Va113c calls',
    () => {
      // (1) OF — via Python wrapper
      {
        const { status, report } = runSyntheticAudit(
          {
            'src/server/game/beta.ts': `import { hitD2GameVa113c } from '../va-trace-113c.ts'
export function singleBoundFn(x: number): number {
  hitD2GameVa113c(0x6FC42000)
  hitD2GameVa113c(0x6FC41000)
  return x
}
`,
          },
          { viaPython: true },
        )
        expect(status).toBe(1)
        expect(report.ok).toBe(false)
        expect(report.countsByCategory['OF']).toBeGreaterThanOrEqual(1)
      }

      // (2) SF — same file, wrong symbol (also exercises --audit-file via Python wrapper)
      {
        const { status, report } = runSyntheticAudit(
          {
            'src/server/game/beta.ts': `import { hitD2GameVa113c } from '../va-trace-113c.ts'
export function singleBoundFn(x: number): number {
  hitD2GameVa113c(0x6FC42000)
  return helperFn(x)
}
function helperFn(x: number): number {
  hitD2GameVa113c(0x6FC42000)
  return x + 1
}
`,
          },
          { viaPython: true, auditFile: 'src/server/game/beta.ts' },
        )
        expect(status).toBe(1)
        expect(report.ok).toBe(false)
        expect(report.countsByCategory['SF']).toBeGreaterThanOrEqual(1)
      }

      // (3) NL — non-leading hit inside bound symbol
      {
        const { status, report } = runSyntheticAudit({
          'src/server/game/beta.ts': `import { hitD2GameVa113c } from '../va-trace-113c.ts'
export function singleBoundFn(x: number): number {
  const y = x + 1
  hitD2GameVa113c(0x6FC42000)
  return y
}
`,
        })
        expect(status).toBe(1)
        expect(report.ok).toBe(false)
        expect(report.countsByCategory['NL']).toBeGreaterThanOrEqual(1)
        expect(report.countsByCategory['MISSING_LEADING_HIT']).toBeGreaterThanOrEqual(1)
      }

      // (4) UNBOUND — unknown VA and wrong-module VA
      {
        const { status, report } = runSyntheticAudit({
          'src/server/game/beta.ts': `import { hitD2GameVa113c } from '../va-trace-113c.ts'
export function singleBoundFn(x: number): number {
  hitD2GameVa113c(0x6FC42000)
  hitD2GameVa113c(0x6FC99999)
  hitD2GameVa113c(0x6FD51000)
  return x
}
`,
        })
        expect(status).toBe(1)
        expect(report.ok).toBe(false)
        expect(report.countsByCategory['UNBOUND']).toBeGreaterThanOrEqual(2)
      }

      // (5) DUPLICATE — repeated bound VA inside the same symbol
      {
        const { status, report } = runSyntheticAudit({
          'src/server/game/beta.ts': `import { hitD2GameVa113c } from '../va-trace-113c.ts'
export function singleBoundFn(x: number): number {
  hitD2GameVa113c(0x6FC42000)
  hitD2GameVa113c(0x6FC42000)
  return x
}
`,
        })
        expect(status).toBe(1)
        expect(report.ok).toBe(false)
        expect(report.countsByCategory['DUPLICATE']).toBeGreaterThanOrEqual(1)
      }
    },
    30_000,
  )

  it(
    'rejects NESTED hits in branches, loops, closures, inner functions, class methods, and getters',
    () => {
      const { status, report } = runSyntheticAudit({
        'src/server/game/beta.ts': `import { hitD2GameVa113c } from '../va-trace-113c.ts'
export function singleBoundFn(x: number): number {
  hitD2GameVa113c(0x6FC42000)
  if (x > 0) {
    hitD2GameVa113c(0x6FC42000)
  }
  for (let i = 0; i < 1; i++) {
    hitD2GameVa113c(0x6FC42000)
  }
  const arrow = () => {
    hitD2GameVa113c(0x6FC42000)
  }
  function inner() {
    hitD2GameVa113c(0x6FC42000)
  }
  class Holder {
    m() {
      hitD2GameVa113c(0x6FC42000)
    }
    get g() {
      hitD2GameVa113c(0x6FC42000)
      return 1
    }
  }
  arrow()
  inner()
  return new Holder().g
}
`,
      })
      expect(status).toBe(1)
      expect(report.ok).toBe(false)
      expect(report.countsByCategory['NESTED']).toBeGreaterThanOrEqual(6)
    },
    30_000,
  )

  it(
    'rejects ALIASED_IMPORT (identifier & string literal), NAMESPACE_IMPORT, REEXPORT, and UNUSED_IMPORT',
    () => {
      // (7a) ALIASED_IMPORT (identifier)
      {
        const { status, report } = runSyntheticAudit({
          'src/server/game/beta.ts': `import { hitD2GameVa113c as h } from '../va-trace-113c.ts'
export function singleBoundFn(x: number): number {
  h(0x6FC42000)
  return x
}
`,
        })
        expect(status).toBe(1)
        expect(report.ok).toBe(false)
        expect(report.countsByCategory['ALIASED_IMPORT']).toBeGreaterThanOrEqual(1)
      }

      // (7b) ALIASED_IMPORT (string-literal specifier)
      {
        const { status, report } = runSyntheticAudit({
          'src/server/game/beta.ts': `import { 'hitD2GameVa113c' as h } from '../va-trace-113c.ts'
export function singleBoundFn(x: number): number {
  h(0x6FC42000)
  return x
}
`,
        })
        expect(status).toBe(1)
        expect(report.ok).toBe(false)
        expect(report.countsByCategory['ALIASED_IMPORT']).toBeGreaterThanOrEqual(1)
      }

      // (8) NAMESPACE_IMPORT
      {
        const { status, report } = runSyntheticAudit({
          'src/server/game/beta.ts': `import * as vt from '../va-trace-113c.ts'
export function singleBoundFn(x: number): number {
  vt.hitD2GameVa113c(0x6FC42000)
  return x
}
`,
        })
        expect(status).toBe(1)
        expect(report.ok).toBe(false)
        expect(report.countsByCategory['NAMESPACE_IMPORT']).toBeGreaterThanOrEqual(1)
      }

      // (9) REEXPORT (named + wildcard in index.ts)
      {
        const { status, report } = runSyntheticAudit({
          'src/server/index.ts': `export { dualBoundFn } from './game/alpha.ts'
export { singleBoundFn } from './game/beta.ts'
export { hitD2GameVa113c as h } from './va-trace-113c.ts'
export * from './va-trace-113c.ts'
`,
        })
        expect(status).toBe(1)
        expect(report.ok).toBe(false)
        expect(report.countsByCategory['REEXPORT']).toBeGreaterThanOrEqual(2)
      }

      // UNUSED_IMPORT & DUPLICATE_SYMBOL_DECL
      {
        const { status, report } = runSyntheticAudit({
          'src/server/game/beta.ts': `import { hitD2CommonVa113c, hitD2GameVa113c } from '../va-trace-113c.ts'
export function singleBoundFn(x: number): number {
  hitD2GameVa113c(0x6FC42000)
  return x
}
export function singleBoundFn(x: number): number {
  return x
}
`,
        })
        expect(status).toBe(1)
        expect(report.ok).toBe(false)
        expect(report.countsByCategory['UNUSED_IMPORT']).toBeGreaterThanOrEqual(1)
        expect(report.countsByCategory['DUPLICATE_SYMBOL_DECL']).toBeGreaterThanOrEqual(1)
      }
    },
    30_000,
  )

  it(
    'rejects DYNAMIC_IMPORT, DYNAMIC_EVAL, COMPUTED_ACCESS, DESTRUCTURING, LOCAL_ALIAS, INDIRECT_CALL, and DYNAMIC_ARG',
    () => {
      // (10) DYNAMIC_IMPORT & DYNAMIC_EVAL
      {
        const { status, report } = runSyntheticAudit({
          'src/server/game/beta.ts': `import { createRequire } from 'node:module'
import { hitD2GameVa113c } from '../va-trace-113c.ts'
import vtEq = require('../va-trace-113c.ts')
export async function singleBoundFn(x: number): Promise<number> {
  hitD2GameVa113c(0x6FC42000)
  const a = await import('../va-trace-113c.ts')
  const b = require('../va-trace-113c.ts')
  const c = createRequire(import.meta.url)('../va-trace-113c.ts')
  eval('1 + 1')
  const fn = new Function('return 1')
  return x + (a && b && c && vtEq && fn ? 1 : 0)
}
`,
        })
        expect(status).toBe(1)
        expect(report.ok).toBe(false)
        expect(report.countsByCategory['DYNAMIC_IMPORT']).toBeGreaterThanOrEqual(4)
        expect(report.countsByCategory['DYNAMIC_EVAL']).toBeGreaterThanOrEqual(2)
      }

      // (11) COMPUTED_ACCESS (string literal, template literal, string concat)
      {
        const { status, report } = runSyntheticAudit({
          'src/server/game/beta.ts': `import * as vt from '../va-trace-113c.ts'
export function singleBoundFn(x: number): number {
  vt['hitD2GameVa113c'](0x6FC42000)
  vt[\`hitD2GameVa113c\`](0x6FC42000)
  vt['hitD2' + 'GameVa113c'](0x6FC42000)
  return x
}
`,
        })
        expect(status).toBe(1)
        expect(report.ok).toBe(false)
        expect(report.countsByCategory['COMPUTED_ACCESS']).toBeGreaterThanOrEqual(3)
      }

      // (12) DESTRUCTURING (standard & computed property)
      {
        const { status, report } = runSyntheticAudit({
          'src/server/game/beta.ts': `import * as vt from '../va-trace-113c.ts'
export function singleBoundFn(x: number): number {
  const { hitD2GameVa113c: h1 } = vt
  const { ['hitD2' + 'GameVa113c']: h2 } = vt
  h1(0x6FC42000)
  h2(0x6FC42000)
  return x
}
`,
        })
        expect(status).toBe(1)
        expect(report.ok).toBe(false)
        expect(report.countsByCategory['DESTRUCTURING']).toBeGreaterThanOrEqual(2)
      }

      // (13) LOCAL_ALIAS
      {
        const { status, report } = runSyntheticAudit({
          'src/server/game/beta.ts': `import { hitD2GameVa113c } from '../va-trace-113c.ts'
export function singleBoundFn(x: number): number {
  hitD2GameVa113c(0x6FC42000)
  const f = hitD2GameVa113c
  f(0x6FC42000)
  Reflect.apply(hitD2GameVa113c, null, [0x6FC42000])
  return x
}
`,
        })
        expect(status).toBe(1)
        expect(report.ok).toBe(false)
        expect(report.countsByCategory['LOCAL_ALIAS']).toBeGreaterThanOrEqual(2)
      }

      // (14) INDIRECT_CALL (.call, .apply, .bind, ?.(...), (fn)(...), tagged template, new)
      {
        const { status, report } = runSyntheticAudit({
          'src/server/game/beta.ts': `import { hitD2GameVa113c } from '../va-trace-113c.ts'
export function singleBoundFn(x: number): number {
  hitD2GameVa113c(0x6FC42000)
  hitD2GameVa113c.call(null, 0x6FC42000)
  hitD2GameVa113c.apply(null, [0x6FC42000])
  const bound = hitD2GameVa113c.bind(null, 0x6FC42000)
  hitD2GameVa113c?.(0x6FC42000)
  ;(hitD2GameVa113c)(0x6FC42000)
  ;(hitD2GameVa113c as unknown as (s: TemplateStringsArray) => void)\`0x6FC42000\`
  new (hitD2GameVa113c as unknown as new (va: number) => unknown)(0x6FC42000)
  bound()
  return x
}
`,
        })
        expect(status).toBe(1)
        expect(report.ok).toBe(false)
        expect(report.countsByCategory['INDIRECT_CALL']).toBeGreaterThanOrEqual(7)
      }

      // (15) DYNAMIC_ARG (variable, binary expr, parenthesized literal, decimal literal)
      {
        const { status, report } = runSyntheticAudit({
          'src/server/game/beta.ts': `import { hitD2GameVa113c } from '../va-trace-113c.ts'
export function singleBoundFn(va: number): number {
  hitD2GameVa113c(0x6FC42000)
  hitD2GameVa113c(va)
  hitD2GameVa113c(0x6FC00000 + 0x42000)
  hitD2GameVa113c((0x6FC42000))
  hitD2GameVa113c(1875124224)
  return va
}
`,
        })
        expect(status).toBe(1)
        expect(report.ok).toBe(false)
        expect(report.countsByCategory['DYNAMIC_ARG']).toBeGreaterThanOrEqual(4)
      }
    },
    30_000,
  )

  it(
    'rejects FORBIDDEN_IMPORT in tools/oracle & non-d2kern src, and VA_TRACE_TAMPER in va-trace-113c.ts',
    () => {
      // (16) FORBIDDEN_IMPORT in tools/oracle/ and non-d2kern src/ (tested via Python wrapper)
      {
        const { status, report } = runSyntheticAudit(
          {
            'tools/oracle/kern-replay/replay-113c.ts': `import { beginVaTrace113c, endVaTrace113c, hitD2GameVa113c } from '../../../src/server/va-trace-113c.ts'
export function replay(): Set<string> {
  beginVaTrace113c()
  hitD2GameVa113c(0x6FC42000)
  return endVaTrace113c()
}
`,
            'src/server-host/sneaky.ts': `import { hitD2GameVa113c } from '../server/va-trace-113c.ts'
export function sneak(): void {
  hitD2GameVa113c(0x6FC42000)
}
`,
          },
          { viaPython: true },
        )
        expect(status).toBe(1)
        expect(report.ok).toBe(false)
        expect(report.countsByCategory['FORBIDDEN_IMPORT']).toBeGreaterThanOrEqual(2)
      }

      // (17) VA_TRACE_TAMPER in src/server/va-trace-113c.ts
      {
        const tampered = REAL_VA_TRACE_SRC.replace('  resetHits()\n  active = true', '  resetHits()\n  active = true\n  d2GameSeen[0x42000] = 1')
        expect(tampered).not.toBe(REAL_VA_TRACE_SRC)
        const { status, report } = runSyntheticAudit({
          'src/server/va-trace-113c.ts': tampered,
        })
        expect(status).toBe(1)
        expect(report.ok).toBe(false)
        expect(report.countsByCategory['VA_TRACE_TAMPER']).toBeGreaterThanOrEqual(1)
      }
    },
    30_000,
  )

  it('verifies frozen preboot-f1-f2-exemptions.json counts and dual SHA-256 digests and rejects mutations', () => {
    const raw = readFileSync(K6_PREBOOT_EXEMPTIONS_PATH_113C, 'utf8')
    const report = verifyK6PrebootExemptionsFreeze113c(raw)
    expect(report).toEqual(K6_PREBOOT_EXEMPTIONS_FREEZE_113C)

    // Negative 1: adding 1 extra VA to a scenario
    const added = JSON.parse(raw) as {
      scenarios: Record<string, { d2GamePrebootOnlyVas: string[] }>
      vaMetadata: Record<string, { symbol: string; reason: string }>
    }
    added.scenarios['k6-bloodmoor-consumables-auras-combat']!.d2GamePrebootOnlyVas.push('D2Game:0x6FC99999')
    added.vaMetadata['D2Game:0x6FC99999'] = { symbol: 'FAKE_Added', reason: 'fake' }
    expect(() => verifyK6PrebootExemptionsFreeze113c(JSON.stringify(added, null, 2))).toThrow(
      /Preboot exemptions freeze violation/,
    )

    // Negative 2: swapping 1 VA (same entry count, different digest)
    const swapped = JSON.parse(raw) as {
      scenarios: Record<string, { d2GamePrebootOnlyVas: string[] }>
      vaMetadata: Record<string, { symbol: string; reason: string }>
    }
    const nonEmptyEntry = Object.values(swapped.scenarios).find((s) => s.d2GamePrebootOnlyVas.length > 0)
    expect(nonEmptyEntry).toBeDefined()
    const list = nonEmptyEntry!.d2GamePrebootOnlyVas
    const oldVa = list[0]!
    list[0] = 'D2Game:0x6FC99998'
    swapped.vaMetadata['D2Game:0x6FC99998'] = { symbol: 'FAKE_Swapped', reason: 'swapped' }
    const stillUsed = Object.values(swapped.scenarios).some((s) => s.d2GamePrebootOnlyVas.includes(oldVa))
    if (!stillUsed) delete swapped.vaMetadata[oldVa]
    expect(() => verifyK6PrebootExemptionsFreeze113c(JSON.stringify(swapped, null, 2))).toThrow(
      /Preboot exemptions freeze violation/,
    )

    // Negative 3: mutating a metadata reason string (same counts, different canonical + raw SHA-256)
    const mutatedReason = JSON.parse(raw) as {
      vaMetadata: Record<string, { symbol: string; reason: string }>
    }
    const firstKey = Object.keys(mutatedReason.vaMetadata)[0]!
    mutatedReason.vaMetadata[firstKey]!.reason += ' (tampered)'
    expect(() => verifyK6PrebootExemptionsFreeze113c(JSON.stringify(mutatedReason, null, 2))).toThrow(
      /canonicalSha256/,
    )

    // Negative 4: trailing whitespace tamper (same canonical SHA-256, different raw SHA-256)
    expect(() => verifyK6PrebootExemptionsFreeze113c(raw + '\n')).toThrow(/rawSha256/)

    // Type-level check ensuring K6PrebootExemptionsFile113c stays exported and valid
    const typed: K6PrebootExemptionsFile113c = JSON.parse(raw) as K6PrebootExemptionsFile113c
    expect(typed.bootFrame).toBe(2)
  })
})
