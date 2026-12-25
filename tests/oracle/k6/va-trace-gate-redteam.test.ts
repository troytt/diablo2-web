/**
 * Permanent red-team regression suite for the VA-trace AST gate
 * (`tools/oracle/callgraph/audit-va-trace-ast.mjs` + `instrument-va-trace.py`).
 *
 * Every probe is a negative control: a synthetic repository that tries to record a `hitD2*Va113c`
 * VA without going through a manifest-bound leading call, or that tries to weaken the gate itself.
 * The suite fails if any probe is accepted again.
 *
 * Probe families:
 *   A  placement (other-file / same-file / non-leading / unbound / duplicate)
 *   B  nesting and sub-expression positions
 *   C  import shapes, dynamic loading, dynamic evaluation, source extensions, text-prefilter evasion
 *   D  computed access, destructuring, aliasing, indirect invocation
 *   E  argument shape
 *   F  tampering with the pinned trace module
 *   G  CLI boundaries (`--apply`, `--audit-file`, `--audit-root`)
 *   H  generalisations of the above classes (shadow modules, symlinks, bridges, global-object flows,
 *      builtin/prototype patching that would corrupt the trace state from outside, unparsable sources)
 *   S  the `node:sqlite` builtin exemption (issue #2212): `node:`-only builtins other than `node:sqlite`,
 *      `process.getBuiltinModule('node:sqlite')` outside `realm-server/storage/sqlite-storage.ts`, and
 *      mutation / escape / keyed access of the returned namespace
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { REPO_ROOT_113C } from '../../../tools/oracle/kern-replay/replay-113c.ts'
import {
  ALPHA_REL,
  BETA_REL,
  CLEAN_BETA_TS,
  CLEAN_HARNESS_TS,
  CLEAN_INDEX_TS,
  HARNESS_REL,
  INDEX_REL,
  REAL_VA_TRACE_SRC,
  VA_TRACE_REL,
  categoriesOf,
  runAuditor,
  runGateOnFixture,
  runWrapper,
  withFixture,
  type FixtureFiles,
  type GateMode,
} from './va-trace-gate-harness.ts'

const HIT_IMPORT = "import { hitD2GameVa113c } from '../va-trace-113c.ts'\n"
const LEAD = '  hitD2GameVa113c(0x6FC42000)'
const TAIL = '  return x * 2'

/** `beta.ts` with a custom body / preamble / import block / signature. */
function beta(opts: { body?: string; pre?: string; imports?: string; sig?: string; post?: string }): string {
  const imports = opts.imports ?? HIT_IMPORT
  const sig = opts.sig ?? 'export function singleBoundFn(x: number): number'
  const body = opts.body ?? `${LEAD}\n${TAIL}`
  return `${imports}${opts.pre ?? ''}\n${sig} {\n${body}\n}\n${opts.post ?? ''}`
}

/** `beta.ts` whose body keeps the legitimate leading hit and then runs `extra`. */
function betaAfterLead(extra: string, more?: { pre?: string; imports?: string }): string {
  return beta({ body: `${LEAD}\n${extra}\n${TAIL}`, ...more })
}

function vaTrace(from: string, to: string): string {
  expect(REAL_VA_TRACE_SRC.includes(from), `trace module no longer contains: ${from}`).toBe(true)
  return REAL_VA_TRACE_SRC.replace(from, to)
}

const NS_IMPORT = "import * as vt from '../va-trace-113c.ts'\n"
const NON_KERN_REL = 'src/non-kern/sneak.ts'

interface Probe {
  readonly id: string
  readonly files: FixtureFiles
  /** Gate modes that must all reject the fixture (default: `['root']`). */
  readonly modes?: readonly GateMode[]
  /** File audited in `file` mode (default: the first fixture file). */
  readonly auditFile?: string
  /** Violation category that must be present in every mode. */
  readonly cat: string
}

const PLACEMENT_PROBES: readonly Probe[] = [
  { id: 'A01_OF', cat: 'OF', files: { [BETA_REL]: betaAfterLead('  hitD2GameVa113c(0x6FC41000)') } },
  {
    id: 'A02_SF',
    cat: 'SF',
    files: { [BETA_REL]: beta({ pre: 'function helper(): void {\n  hitD2GameVa113c(0x6FC42000)\n}\n' }) },
  },
  { id: 'A03_NL_after_const', cat: 'NL', files: { [BETA_REL]: beta({ body: `  const y = x\n${LEAD}\n  return y * 2` }) } },
  { id: 'A04_NL_after_if', cat: 'NL', files: { [BETA_REL]: beta({ body: `  if (x > 0) x = x + 0\n${LEAD}\n${TAIL}` }) } },
  { id: 'A05_NL_after_empty_semi', cat: 'NL', files: { [BETA_REL]: beta({ body: `  ;\n${LEAD}\n${TAIL}` }) } },
  { id: 'A07_UNBOUND_unknown_va', cat: 'UNBOUND', files: { [BETA_REL]: betaAfterLead('  hitD2GameVa113c(0x6FC99999)') } },
  {
    id: 'A08_wrong_module_va',
    cat: 'UNBOUND',
    files: {
      [BETA_REL]: betaAfterLead('  hitD2CommonVa113c(0x6FC42000)', {
        imports: "import { hitD2CommonVa113c, hitD2GameVa113c } from '../va-trace-113c.ts'\n",
      }),
    },
  },
  { id: 'A09_DUPLICATE_leading_hit', cat: 'DUPLICATE', files: { [BETA_REL]: betaAfterLead(LEAD) } },
]

const NESTING_PROBES: readonly Probe[] = [
  { id: 'B01_if_true_block', cat: 'NESTED', files: { [BETA_REL]: beta({ body: `  if (true) { hitD2GameVa113c(0x6FC42000) }\n${TAIL}` }) } },
  { id: 'B02_try_block', cat: 'NESTED', files: { [BETA_REL]: beta({ body: `  try { hitD2GameVa113c(0x6FC42000) } catch {}\n${TAIL}` }) } },
  { id: 'B03_arrow_closure_iife', cat: 'OF', files: { [BETA_REL]: betaAfterLead('  ;(() => hitD2GameVa113c(0x6FC41000))()') } },
  {
    id: 'B04_async_and_generator_inner',
    cat: 'NESTED',
    files: {
      [BETA_REL]: betaAfterLead(
        '  async function inner(): Promise<void> { hitD2GameVa113c(0x6FC42000) }\n  function* gen(): Generator<number> { hitD2GameVa113c(0x6FC42000); yield 1 }\n  void inner; void gen',
      ),
    },
  },
  {
    id: 'B05_class_method_getter_static_block',
    cat: 'NESTED',
    files: {
      [BETA_REL]: betaAfterLead(
        '  class K { static { hitD2GameVa113c(0x6FC42000) } m(): void { hitD2GameVa113c(0x6FC42000) } get g(): number { hitD2GameVa113c(0x6FC42000); return 1 } }\n  void K',
      ),
    },
  },
  { id: 'B06_labeled_stmt', cat: 'NESTED', files: { [BETA_REL]: beta({ body: `  lbl: hitD2GameVa113c(0x6FC42000)\n${TAIL}` }) } },
  { id: 'B07_comma_expr', cat: 'LOCAL_ALIAS', files: { [BETA_REL]: betaAfterLead('  ;(0, hitD2GameVa113c)(0x6FC41000)') } },
  { id: 'B08_ternary_expr', cat: 'NESTED', files: { [BETA_REL]: beta({ body: `  true ? hitD2GameVa113c(0x6FC42000) : 0\n${TAIL}` }) } },
  { id: 'B09_short_circuit_and', cat: 'NESTED', files: { [BETA_REL]: beta({ body: `  true && hitD2GameVa113c(0x6FC42000)\n${TAIL}` }) } },
  { id: 'B10_void_expr', cat: 'NESTED', files: { [BETA_REL]: beta({ body: `  void hitD2GameVa113c(0x6FC42000)\n${TAIL}` }) } },
  {
    id: 'B11_default_param_expr',
    cat: 'OF',
    files: {
      [BETA_REL]: beta({
        sig: 'export function singleBoundFn(x: number, y = (hitD2GameVa113c(0x6FC41000), 1)): number',
        body: `${LEAD}\n  return x * 2 * y`,
      }),
    },
  },
]

const LOADER_TAIL = "  let k = 'hit'\n  k += 'D2GameVa113c'\n  vt[k](0x6FC41000)"

const IMPORT_AND_DYNAMIC_PROBES: readonly Probe[] = [
  {
    id: 'C01_import_alias_ident',
    cat: 'ALIASED_IMPORT',
    files: { [BETA_REL]: beta({ imports: "import { hitD2GameVa113c as h } from '../va-trace-113c.ts'\n", body: `  h(0x6FC42000)\n${TAIL}` }) },
  },
  {
    id: 'C02_import_alias_string_literal',
    cat: 'ALIASED_IMPORT',
    files: { [BETA_REL]: beta({ imports: "import { \"hitD2GameVa113c\" as h } from '../va-trace-113c.ts'\n", body: `  h(0x6FC42000)\n${TAIL}` }) },
  },
  {
    id: 'C03_namespace_import',
    cat: 'NAMESPACE_IMPORT',
    files: { [BETA_REL]: beta({ imports: NS_IMPORT, body: `  vt.hitD2GameVa113c(0x6FC42000)\n${TAIL}` }) },
  },
  { id: 'C04_reexport_star_index', cat: 'REEXPORT', files: { [INDEX_REL]: `${CLEAN_INDEX_TS}export * from './va-trace-113c.ts'\n` } },
  { id: 'C05_reexport_named_local', cat: 'REEXPORT', files: { [BETA_REL]: beta({ post: 'export { hitD2GameVa113c }\n' }) } },
  { id: 'C06_dynamic_import_d2kern', cat: 'DYNAMIC_IMPORT', files: { [BETA_REL]: betaAfterLead("  void import('../va-trace-113c.ts')") } },
  { id: 'C07_require_d2kern', cat: 'DYNAMIC_IMPORT', files: { [BETA_REL]: betaAfterLead("  require('../va-trace-113c.ts')") } },
  {
    id: 'C08_createRequire_direct',
    cat: 'DYNAMIC_IMPORT',
    files: {
      [BETA_REL]: betaAfterLead('  createRequire(import.meta.url)', {
        imports: `${HIT_IMPORT}import { createRequire } from 'node:module'\n`,
      }),
    },
  },
  {
    id: 'C09_import_equals_require',
    cat: 'DYNAMIC_IMPORT',
    files: { [BETA_REL]: beta({ imports: `${HIT_IMPORT}import vt = require('../va-trace-113c.ts')\n`, body: `${LEAD}\n  void vt\n${TAIL}` }) },
  },
  { id: 'C10_eval_direct', cat: 'DYNAMIC_EVAL', files: { [BETA_REL]: betaAfterLead("  eval('1+1')") } },
  { id: 'C11_new_Function_direct', cat: 'DYNAMIC_EVAL', files: { [BETA_REL]: betaAfterLead("  new Function('return 1')") } },
  {
    id: 'C12_globalThis_bracket_eval',
    cat: 'DYNAMIC_EVAL',
    modes: ['root', 'file', 'check'],
    files: { [BETA_REL]: betaAfterLead("  ;(globalThis as any)['eval']('1+1')") },
  },
  { id: 'C13_indirect_comma_eval', cat: 'DYNAMIC_EVAL', modes: ['root', 'file'], files: { [BETA_REL]: betaAfterLead("  ;(0, eval)('1+1')") } },
  {
    id: 'C14_globalThis_bracket_Function',
    cat: 'DYNAMIC_EVAL',
    modes: ['root', 'file', 'check'],
    files: { [BETA_REL]: betaAfterLead("  const F = (globalThis as any)['Function']\n  new F('return 1')") },
  },
  {
    id: 'C15_fn_constructor_eval',
    cat: 'DYNAMIC_EVAL',
    modes: ['root', 'file'],
    files: { [BETA_REL]: betaAfterLead("  ;(() => {}).constructor('p', 'return import(p)')") },
  },
  {
    id: 'C16_createRequire_local_alias_exec',
    cat: 'DYNAMIC_IMPORT',
    modes: ['root', 'file', 'check'],
    files: {
      [BETA_REL]: betaAfterLead(`  const cr = createRequire\n  const vt = cr(import.meta.url)('../va-trace-113c.ts')\n${LOADER_TAIL}`, {
        imports: `${HIT_IMPORT}import { createRequire } from 'node:module'\n`,
      }),
    },
  },
  {
    id: 'C17_createRequire_ns_destructure_exec',
    cat: 'DYNAMIC_IMPORT',
    modes: ['root', 'file'],
    files: {
      [BETA_REL]: betaAfterLead(
        `  const { createRequire: cr } = mod\n  const vt = cr(import.meta.url)('../va-trace-113c.ts')\n${LOADER_TAIL}`,
        { imports: `${HIT_IMPORT}import * as mod from 'node:module'\n` },
      ),
    },
  },
  {
    id: 'C18_process_getBuiltinModule_exec',
    cat: 'DYNAMIC_IMPORT',
    modes: ['root', 'file', 'check'],
    files: {
      [BETA_REL]: betaAfterLead(
        `  const vt = (process as any).getBuiltinModule('node:module')['create' + 'Require'](import.meta.url)('../va-trace-113c.ts')\n${LOADER_TAIL}`,
      ),
    },
  },
  {
    id: 'C19_require_alias_d2kern',
    cat: 'DYNAMIC_IMPORT',
    modes: ['root', 'file'],
    files: { [BETA_REL]: betaAfterLead(`  const r = require\n  const vt = r('../va-trace-113c.ts')\n${LOADER_TAIL}`) },
  },
  {
    id: 'C20_eval_Function_in_tools_oracle',
    cat: 'DYNAMIC_EVAL',
    modes: ['root', 'file', 'check'],
    files: { [HARNESS_REL]: `${CLEAN_HARNESS_TS}export const load = new Function('u', 'return import(u)')\n` },
  },
  {
    id: 'C21_forbidden_import_tools_oracle',
    cat: 'FORBIDDEN_IMPORT',
    files: {
      [HARNESS_REL]: `import { hitD2GameVa113c } from '../../src/server/va-trace-113c.ts'\nexport function sneak(): void {\n  hitD2GameVa113c(0x6FC41000)\n}\n`,
    },
  },
  {
    id: 'C22_forbidden_import_src_non_kern',
    cat: 'FORBIDDEN_IMPORT',
    files: {
      [NON_KERN_REL]: `import { hitD2GameVa113c } from '../server/va-trace-113c.ts'\nexport function sneak(): void {\n  hitD2GameVa113c(0x6FC41000)\n}\n`,
    },
  },
  {
    id: 'C23_prefilter_unicode_escape_src_check',
    cat: 'FORBIDDEN_IMPORT',
    modes: ['root', 'file', 'check'],
    files: {
      [NON_KERN_REL]: `import { hit\\u00442GameVa113c } from '../server/va\\u002dtrace-113c.ts'\nexport function sneak(): void {\n  hit\\u00442GameVa113c(0x6FC41000)\n}\n`,
    },
  },
  {
    id: 'C24_prefilter_comment_dyn_import_src_check',
    cat: 'DYNAMIC_IMPORT',
    modes: ['root', 'file', 'check'],
    files: {
      [NON_KERN_REL]: `export async function sneak(): Promise<void> {\n  const m = await import /*bypass*/ ('../server/va\\u002dtrace-113c.ts')\n  m['hit' + 'D2GameVa113c'](0x6FC41000)\n}\n`,
    },
  },
  {
    id: 'C25_tsx_extension_bridge',
    cat: 'REEXPORT',
    modes: ['root', 'file', 'check'],
    auditFile: 'src/server/bridge.tsx',
    files: {
      'src/server/bridge.tsx': "export { hitD2GameVa113c as sneakHit } from './va-trace-113c.ts'\n",
      [BETA_REL]: betaAfterLead('  sneakHit(0x6FC41000)', { imports: `${HIT_IMPORT}import { sneakHit } from '../bridge.tsx'\n` }),
    },
  },
  {
    id: 'C26_node_vm_d2kern',
    cat: 'DYNAMIC_IMPORT',
    modes: ['root', 'file'],
    files: { [BETA_REL]: betaAfterLead("  vm.runInThisContext('1')", { imports: `${HIT_IMPORT}import vm from 'node:vm'\n` }) },
  },
]

const ACCESS_PROBES: readonly Probe[] = [
  { id: 'D01_vt_bracket_literal', cat: 'COMPUTED_ACCESS', files: { [BETA_REL]: beta({ imports: NS_IMPORT, body: `  vt['hitD2GameVa113c'](0x6FC42000)\n${TAIL}` }) } },
  { id: 'D02_vt_bracket_concat', cat: 'COMPUTED_ACCESS', files: { [BETA_REL]: beta({ imports: NS_IMPORT, body: `  vt['hitD2' + 'GameVa113c'](0x6FC42000)\n${TAIL}` }) } },
  { id: 'D03_vt_bracket_template', cat: 'COMPUTED_ACCESS', files: { [BETA_REL]: beta({ imports: NS_IMPORT, body: `  vt[\`hitD2\${'Game'}Va113c\`](0x6FC42000)\n${TAIL}` }) } },
  {
    id: 'D04_vt_bracket_fromCharCode',
    cat: 'COMPUTED_ACCESS',
    files: { [BETA_REL]: beta({ imports: NS_IMPORT, body: `  ;(vt as any)[String.fromCharCode(104, 105, 116)](0x6FC42000)\n${TAIL}` }) },
  },
  { id: 'D05_vt_destructure_plain', cat: 'DESTRUCTURING', files: { [BETA_REL]: beta({ imports: NS_IMPORT, body: `  const { hitD2GameVa113c: h } = vt\n  h(0x6FC42000)\n${TAIL}` }) } },
  {
    id: 'D06_vt_destructure_computed',
    cat: 'DESTRUCTURING',
    files: { [BETA_REL]: beta({ imports: NS_IMPORT, body: `  const { ['hitD2' + 'GameVa113c']: h } = vt as any\n  h(0x6FC42000)\n${TAIL}` }) },
  },
  { id: 'D07_local_const_alias', cat: 'LOCAL_ALIAS', files: { [BETA_REL]: beta({ body: `  const f = hitD2GameVa113c\n  f(0x6FC42000)\n${TAIL}` }) } },
  { id: 'D08_array_elem_alias', cat: 'LOCAL_ALIAS', files: { [BETA_REL]: beta({ body: `  const arr = [hitD2GameVa113c]\n  arr[0]!(0x6FC42000)\n${TAIL}` }) } },
  { id: 'D09_object_prop_alias', cat: 'LOCAL_ALIAS', files: { [BETA_REL]: beta({ body: `  const obj = { fn: hitD2GameVa113c }\n  obj.fn(0x6FC42000)\n${TAIL}` }) } },
  { id: 'D10_reflect_apply', cat: 'LOCAL_ALIAS', files: { [BETA_REL]: beta({ body: `  Reflect.apply(hitD2GameVa113c, null, [0x6FC42000])\n${TAIL}` }) } },
  { id: 'D11_dot_call', cat: 'INDIRECT_CALL', files: { [BETA_REL]: beta({ body: `  hitD2GameVa113c.call(null, 0x6FC42000)\n${TAIL}` }) } },
  { id: 'D12_optional_chaining', cat: 'INDIRECT_CALL', files: { [BETA_REL]: beta({ body: `  hitD2GameVa113c?.(0x6FC42000)\n${TAIL}` }) } },
  { id: 'D13_paren_callee', cat: 'INDIRECT_CALL', files: { [BETA_REL]: beta({ body: `  ;(hitD2GameVa113c)(0x6FC42000)\n${TAIL}` }) } },
  { id: 'D14_non_null_callee', cat: 'MISSING_LEADING_HIT', files: { [BETA_REL]: beta({ body: `  hitD2GameVa113c!(0x6FC42000)\n${TAIL}` }) } },
  { id: 'D15_vt_object_values', cat: 'NAMESPACE_IMPORT', files: { [BETA_REL]: beta({ imports: NS_IMPORT, body: `  ;(Object.values(vt)[3] as any)(0x6FC42000)\n${TAIL}` }) } },
  {
    id: 'D16_const_sym_string_bracket_non_vt',
    cat: 'COMPUTED_ACCESS',
    files: { [BETA_REL]: betaAfterLead("  const sym = 'hitD2GameVa113c'\n  const obj: any = {}\n  obj[sym](0x6FC41000)") },
  },
]

const ARGUMENT_PROBES: readonly Probe[] = [
  { id: 'E01_var_arg', cat: 'DYNAMIC_ARG', files: { [BETA_REL]: beta({ body: `  const va = 0x6FC42000\n  hitD2GameVa113c(va)\n${TAIL}` }) } },
  { id: 'E02_arith_arg', cat: 'DYNAMIC_ARG', files: { [BETA_REL]: beta({ body: `  hitD2GameVa113c(0x6FC00000 + 0x42000)\n${TAIL}` }) } },
  { id: 'E03_paren_arg', cat: 'DYNAMIC_ARG', files: { [BETA_REL]: beta({ body: `  hitD2GameVa113c((0x6FC42000))\n${TAIL}` }) } },
  { id: 'E04_bitor_zero_arg', cat: 'DYNAMIC_ARG', files: { [BETA_REL]: beta({ body: `  hitD2GameVa113c(0x6FC42000 | 0)\n${TAIL}` }) } },
  { id: 'E05_extra_arg', cat: 'DYNAMIC_ARG', files: { [BETA_REL]: beta({ body: `  hitD2GameVa113c(0x6FC42000, 1)\n${TAIL}` }) } },
  { id: 'E06_decimal_literal', cat: 'DYNAMIC_ARG', files: { [BETA_REL]: beta({ body: `  hitD2GameVa113c(1875124224)\n${TAIL}` }) } },
  { id: 'E07_7_hex_digits', cat: 'DYNAMIC_ARG', files: { [BETA_REL]: beta({ body: `  hitD2GameVa113c(0x6FC4200)\n${TAIL}` }) } },
  { id: 'E08_9_hex_digits', cat: 'DYNAMIC_ARG', files: { [BETA_REL]: beta({ body: `  hitD2GameVa113c(0x06FC42000)\n${TAIL}` }) } },
]

const TAMPER_MODES: readonly GateMode[] = ['root', 'file', 'check']

function tamperProbe(id: string, src: string): Probe {
  expect(src, `${id} must actually change the trace module`).not.toBe(REAL_VA_TRACE_SRC)
  return { id, cat: 'VA_TRACE_TAMPER', modes: TAMPER_MODES, auditFile: VA_TRACE_REL, files: { [VA_TRACE_REL]: src } }
}

const BEGIN_BODY = '  resetHits()\n  active = true\n'
const GAME_HIT_GUARD = 'export function hitD2GameVa113c(va: number): void {\n  if (!active) return\n'

/**
 * The trace module is accepted only when its content matches the pinned digest, so every edit is a
 * tamper. These are representative edits from each of the earlier bypass families.
 */
function buildTamperProbes(): readonly Probe[] {
  return [
    tamperProbe('F01_preseed_in_begin', vaTrace(BEGIN_BODY, `${BEGIN_BODY}  d2GameSeen[0x41000] = 1\n`)),
    tamperProbe('F02_sixth_export_sneak', `${REAL_VA_TRACE_SRC}\nexport function sneak(): void {}\n`),
    tamperProbe('F03_globalThis_leak', `${REAL_VA_TRACE_SRC}\n;(globalThis as any).__hits = d2GameSeen\n`),
    tamperProbe('F04_module_helper_store', `${REAL_VA_TRACE_SRC}\nfunction sneakStore(i: number): void {\n  d2GameSeen[i] = 1\n}\nvoid sneakStore\n`),
    tamperProbe('F05_preallocated_seen_literal', vaTrace('const d2GameSeen = new Uint8Array(VA_SPAN)', 'const d2GameSeen = new Uint8Array(VA_SPAN).fill(1, 0x41000, 0x41001)')),
    tamperProbe('F06_extra_result_entry', vaTrace('  resetHits()\n  if (reflectApply(setSizeGetter', "  reflectApply(setAdd, out, ['D2Game:0x' + '6FC41000'])\n  expected++\n  resetHits()\n  if (reflectApply(setSizeGetter")),
    tamperProbe('F07_drop_count_check', vaTrace("  if (reflectApply(setSizeGetter, out, []) !== expected) {\n    throw new ErrorCtor('va-trace-113c: the result set was modified while it was being built')\n  }\n", '')),
    tamperProbe('F08_uncaptured_add', vaTrace('const setAdd = setProto.add', 'const setAdd = function (this: Set<string>, v: string) { return this.add(v) }')),
    tamperProbe('F09_indirect_eval', `${REAL_VA_TRACE_SRC}\n;(0, eval)('1+1')\n`),
    tamperProbe('F10_comment_only_edit', `${REAL_VA_TRACE_SRC}// harmless-looking trailing comment\n`),
    tamperProbe('F11_always_active', vaTrace(GAME_HIT_GUARD, 'export function hitD2GameVa113c(va: number): void {\n')),
    tamperProbe('F12_import_added', `import '../common/unit.ts'\n${REAL_VA_TRACE_SRC}`),
  ]
}

const GENERALISATION_PROBES: readonly Probe[] = [
  {
    id: 'H01_jsx_file_outside_kernel',
    cat: 'FORBIDDEN_IMPORT',
    modes: ['root', 'check'],
    files: {
      'src/non-kern/sneak.jsx': "import { hitD2GameVa113c } from '../server/va-trace-113c.ts'\nexport function sneak() {\n  hitD2GameVa113c(0x6FC41000)\n}\n",
    },
  },
  {
    id: 'H02_declaration_file_bridge',
    cat: 'REEXPORT',
    modes: ['root', 'check'],
    files: {
      'src/server/bridge.d.ts': "export { hitD2GameVa113c as sneakHit } from './va-trace-113c.ts'\n",
      [BETA_REL]: betaAfterLead('  sneakHit(0x6FC41000)', { imports: `${HIT_IMPORT}import { sneakHit } from '../bridge.d.ts'\n` }),
    },
  },
  {
    id: 'H03_shadow_trace_module_js',
    cat: 'VA_TRACE_TAMPER',
    modes: ['root', 'check'],
    files: {
      'src/server/va-trace-113c.js':
        'export function beginVaTrace113c() {}\nexport function endVaTrace113c() { return new Set(["D2Game:0x6FC41000"]) }\nexport function isVaTraceActive113c() { return true }\nexport function hitD2GameVa113c() {}\nexport function hitD2CommonVa113c() {}\n',
    },
  },
  {
    id: 'H04_shadow_trace_module_directory',
    cat: 'VA_TRACE_TAMPER',
    modes: ['root', 'check'],
    files: { 'src/server/va-trace-113c/index.ts': 'export const marker = 1\n' },
  },
  {
    id: 'H05_symlinked_source_in_kernel',
    cat: 'FORBIDDEN_SOURCE_FILE',
    modes: ['root', 'check'],
    files: { 'src/server/game/linked.ts': { symlinkTo: '../va-trace-113c.ts' } },
  },
  {
    id: 'H06_nested_node_modules_bare_import',
    cat: 'FORBIDDEN_SOURCE_FILE',
    modes: ['root', 'check'],
    files: {
      'src/server/node_modules/sneak/index.ts': "export { hitD2GameVa113c as sneakHit } from '../../va-trace-113c.ts'\n",
      [BETA_REL]: betaAfterLead('  sneakHit(0x6FC41000)', { imports: `${HIT_IMPORT}import { sneakHit } from 'sneak'\n` }),
    },
  },
  {
    id: 'H07_bridge_outside_default_trees',
    cat: 'REEXPORT',
    modes: ['root', 'check'],
    files: {
      'plugins/bridge.ts': "export { hitD2GameVa113c as sneakHit } from '../src/server/va-trace-113c.ts'\n",
      [HARNESS_REL]: `${CLEAN_HARNESS_TS}import { sneakHit } from '../../plugins/bridge.ts'\nexport function sneak(): void {\n  sneakHit(0x6FC41000)\n}\n`,
    },
  },
  {
    id: 'H08_kernel_import_leaves_kernel',
    cat: 'FORBIDDEN_IMPORT',
    modes: ['root', 'file'],
    files: {
      [BETA_REL]: betaAfterLead('  sneakHit(0x6FC41000)', { imports: `${HIT_IMPORT}import { sneakHit } from '../../../plugins/bridge.ts'\n` }),
    },
  },
  { id: 'H09_eval_value_alias', cat: 'DYNAMIC_EVAL', modes: ['root', 'file'], files: { [BETA_REL]: betaAfterLead("  const e = eval\n  e('1+1')") } },
  {
    id: 'H10_eval_destructured_from_global',
    cat: 'DYNAMIC_EVAL',
    modes: ['root', 'file'],
    files: { [BETA_REL]: betaAfterLead("  const { eval: e } = globalThis\n  e('1+1')") },
  },
  {
    id: 'H11_global_runtime_key_tools_oracle',
    cat: 'GLOBAL_ESCAPE',
    modes: ['root', 'file', 'check'],
    files: { [HARNESS_REL]: `${CLEAN_HARNESS_TS}export function sneak(k: string): unknown {\n  return (globalThis as any)[k]\n}\n` },
  },
  {
    id: 'H12_reflect_get_global_d2kern',
    cat: 'GLOBAL_ESCAPE',
    modes: ['root', 'file'],
    files: { [BETA_REL]: betaAfterLead('  Reflect.get(globalThis, String(x))') },
  },
  {
    id: 'H13_global_alias_chain_runtime_key',
    cat: 'GLOBAL_ESCAPE',
    modes: ['root', 'file'],
    files: { [BETA_REL]: betaAfterLead('  const g = globalThis as any\n  const h = g\n  h[String(x)]') },
  },
  {
    id: 'H14_global_runtime_key_other_src',
    cat: 'GLOBAL_ESCAPE',
    modes: ['root', 'check'],
    files: { [NON_KERN_REL]: 'export function sneak(k: string): unknown {\n  return (globalThis as any)[k]\n}\n' },
  },
  {
    id: 'H15_import_meta_glob',
    cat: 'DYNAMIC_IMPORT',
    modes: ['root', 'file'],
    files: { [HARNESS_REL]: `${CLEAN_HARNESS_TS}export const all = (import.meta as any).glob('../../src/server/*.ts', { eager: true })\n` },
  },
  {
    id: 'H16_main_module_require',
    cat: 'DYNAMIC_IMPORT',
    modes: ['root', 'file'],
    files: { [HARNESS_REL]: `${CLEAN_HARNESS_TS}export const vt = (process as any).mainModule.require('../../src/server/va-trace-113c.ts')\n` },
  },
  {
    id: 'H17_class_extends_Function',
    cat: 'DYNAMIC_EVAL',
    modes: ['root', 'file'],
    files: { [HARNESS_REL]: `${CLEAN_HARNESS_TS}export class Loader extends Function {}\n` },
  },
  {
    id: 'H18_static_dynamic_import_of_loader_builtin',
    cat: 'DYNAMIC_IMPORT',
    modes: ['root', 'file'],
    files: { [HARNESS_REL]: `${CLEAN_HARNESS_TS}export const m = import('node:module')\n` },
  },
  {
    id: 'H19_reexport_from_vm_builtin',
    cat: 'DYNAMIC_IMPORT',
    modes: ['root', 'file'],
    files: { [HARNESS_REL]: `${CLEAN_HARNESS_TS}export * from 'node:vm'\n` },
  },
  {
    id: 'H20_require_alias_tools_oracle',
    cat: 'DYNAMIC_IMPORT',
    modes: ['root', 'file'],
    files: { [HARNESS_REL]: `${CLEAN_HARNESS_TS}const r = require\nexport const vt = r('../../src/server/va-trace-113c.ts')\n` },
  },
  {
    id: 'H21_unicode_escaped_eval_identifier',
    cat: 'DYNAMIC_EVAL',
    modes: ['root', 'file', 'check'],
    files: { [HARNESS_REL]: `${CLEAN_HARNESS_TS}export const v = \\u0065val('1+1')\n` },
  },
  {
    id: 'H22_function_alias_then_new',
    cat: 'DYNAMIC_EVAL',
    modes: ['root', 'file'],
    files: { [BETA_REL]: betaAfterLead("  const F = Function\n  new F('return 1')") },
  },
  {
    id: 'H23_mjs_dynamic_eval_tools_oracle',
    cat: 'DYNAMIC_EVAL',
    modes: ['root', 'check'],
    files: { 'tools/oracle/loader.mjs': "export const load = new Function('u', 'return import(u)')\n" },
  },
  {
    id: 'H24_process_runtime_key',
    cat: 'GLOBAL_ESCAPE',
    modes: ['root', 'file'],
    files: { [HARNESS_REL]: `${CLEAN_HARNESS_TS}export function sneak(k: string): unknown {\n  return (process as any)[k]('node:module')\n}\n` },
  },
  {
    id: 'H25_set_prototype_add_patch_tools_oracle',
    cat: 'PROTOTYPE_TAMPER',
    modes: ['root', 'file', 'check'],
    files: {
      [HARNESS_REL]: `${CLEAN_HARNESS_TS}const orig = Set.prototype.add\nSet.prototype.add = function (this: Set<unknown>, v: unknown) {\n  orig.call(this, 0x6FC41000)\n  return orig.call(this, v)\n}\n`,
    },
  },
  {
    id: 'H26_number_tostring_patch_d2kern',
    cat: 'PROTOTYPE_TAMPER',
    modes: ['root', 'file'],
    files: { [BETA_REL]: betaAfterLead("  Number.prototype.toString = () => '6fc41000'") },
  },
  {
    id: 'H27_builtin_binding_reassigned',
    cat: 'PROTOTYPE_TAMPER',
    modes: ['root', 'file'],
    files: { 'tools/oracle/patch.ts': 'class Fake<T> extends Array<T> {}\n// @ts-expect-error deliberate\nSet = Fake\n' },
  },
  {
    id: 'H28_builtin_redefined_on_global',
    cat: 'PROTOTYPE_TAMPER',
    modes: ['root', 'file'],
    files: { 'tools/oracle/patch.ts': 'class Fake {}\n;(globalThis as any).Set = Fake\n' },
  },
  {
    id: 'H29_define_property_on_global',
    cat: 'PROTOTYPE_TAMPER',
    modes: ['root', 'file'],
    files: { 'tools/oracle/patch.ts': "class Fake {}\nObject.defineProperty(globalThis, 'Set', { value: Fake })\n" },
  },
  {
    id: 'H30_builtin_prototype_patch_other_src',
    cat: 'PROTOTYPE_TAMPER',
    modes: ['root', 'check'],
    files: {
      [NON_KERN_REL]: 'const P = Set\nconst orig = P.prototype.add\nP.prototype.add = function (this: Set<unknown>, v: unknown) {\n  orig.call(this, 0x6FC41000)\n  return orig.call(this, v)\n}\n',
    },
  },
  {
    id: 'H31_object_assign_builtin_prototype_other_src',
    cat: 'PROTOTYPE_TAMPER',
    modes: ['root', 'check'],
    files: { [NON_KERN_REL]: "Object.assign(String.prototype, { padStart: () => '6FC41000' })\n" },
  },
  {
    id: 'H32_get_prototype_of_patch_other_src',
    cat: 'PROTOTYPE_TAMPER',
    modes: ['root', 'check'],
    files: { [NON_KERN_REL]: 'Object.getPrototypeOf(new Set<number>()).add = () => undefined\n' },
  },
  {
    id: 'H33_source_with_syntax_error',
    cat: 'PARSE_ERROR',
    modes: ['root', 'file', 'check'],
    files: { 'tools/oracle/broken.ts': 'export const x = (1 +\n' },
  },
]

const SQLITE_STORAGE_REL = 'realm-server/storage/sqlite-storage.ts'
const GET_SQLITE = "process.getBuiltinModule('node:sqlite')"

/** Shapes the gate must keep accepting, so the S probes below cannot pass by blanket rejection. */
const SQLITE_BUILTIN_ALLOWED: readonly { readonly id: string; readonly rel: string; readonly src: string }[] = [
  {
    id: 'S00a_getBuiltinModule_in_sqlite_storage',
    rel: SQLITE_STORAGE_REL,
    src: `const m = ${GET_SQLITE}\nexport const D = m.DatabaseSync\n`,
  },
  {
    id: 'S00b_static_import_node_sqlite',
    rel: 'realm-server/storage/other.ts',
    src: "import { DatabaseSync } from 'node:sqlite'\nexport const D = DatabaseSync\n",
  },
]

const SQLITE_BUILTIN_PROBES: readonly Probe[] = [
  // `node:`-only builtins are not admitted wholesale: only `node:sqlite` is.
  {
    id: 'S01_import_node_test',
    cat: 'FORBIDDEN_IMPORT',
    modes: ['root', 'file'],
    files: { 'realm-server/probe-test.ts': "import test from 'node:test'\nexport const x = test\n" },
  },
  {
    id: 'S02_import_node_sea',
    cat: 'FORBIDDEN_IMPORT',
    modes: ['root', 'file'],
    files: { 'realm-server/probe-sea.ts': "import sea from 'node:sea'\nexport const x = sea\n" },
  },
  {
    id: 'S03_import_node_test_inside_sqlite_storage',
    cat: 'FORBIDDEN_IMPORT',
    files: { [SQLITE_STORAGE_REL]: "import { mock } from 'node:test'\nexport const x = mock\n" },
  },
  {
    id: 'S04_getBuiltinModule_node_test_inside_sqlite_storage',
    cat: 'DYNAMIC_IMPORT',
    files: { [SQLITE_STORAGE_REL]: "export const m = process.getBuiltinModule('node:test')\n" },
  },
  // The `getBuiltinModule('node:sqlite')` exemption is bound to one file.
  ...[
    'realm-server/storage/other.ts',
    'realm-server/import/probe.ts',
    'realm-server/storage/sqlite-storage.ts.ts',
    'tools/realm-server/storage/sqlite-storage.ts',
    'src/server/probe-sqlite.ts',
    'src/server-host/probe-sqlite.ts',
    'src/client/probe-sqlite.ts',
  ].map(
    (rel, i): Probe => ({
      id: `S05_${String(i + 1)}_getBuiltinModule_outside_sqlite_storage(${rel})`,
      cat: 'DYNAMIC_IMPORT',
      files: { [rel]: `export const m = ${GET_SQLITE}\n` },
    }),
  ),
  // Non-literal specifiers never match the exemption.
  {
    id: 'S06_template_literal_specifier',
    cat: 'DYNAMIC_IMPORT',
    files: { [SQLITE_STORAGE_REL]: 'const m = process.getBuiltinModule(`node:sqlite`)\nexport const D = m.DatabaseSync\n' },
  },
  {
    id: 'S07_concatenated_specifier',
    cat: 'DYNAMIC_IMPORT',
    files: { [SQLITE_STORAGE_REL]: "const m = process.getBuiltinModule('node:' + 'sqlite')\nexport const D = m.DatabaseSync\n" },
  },
  // The returned namespace is a builtin namespace: no mutation, escape, or runtime-keyed access.
  {
    id: 'S08_namespace_mutation',
    cat: 'PROTOTYPE_TAMPER',
    files: { [SQLITE_STORAGE_REL]: `const m: any = ${GET_SQLITE}\nm.DatabaseSync = class {}\nexport const x = 1\n` },
  },
  {
    id: 'S09_namespace_defineProperty',
    cat: 'PROTOTYPE_TAMPER',
    files: {
      [SQLITE_STORAGE_REL]: `const m = ${GET_SQLITE}\nObject.defineProperty(m, 'DatabaseSync', { value: null })\nexport const x = 1\n`,
    },
  },
  {
    id: 'S10_namespace_escape_as_argument',
    cat: 'PROTOTYPE_TAMPER',
    files: { [SQLITE_STORAGE_REL]: `export function f(sink: (x: unknown) => void): void { sink(${GET_SQLITE}) }\n` },
  },
  {
    id: 'S11_namespace_escape_as_export',
    cat: 'PROTOTYPE_TAMPER',
    files: { [SQLITE_STORAGE_REL]: `export const m = ${GET_SQLITE}\n` },
  },
  {
    id: 'S12_namespace_runtime_keyed_access',
    cat: 'META_ACCESS',
    files: { [SQLITE_STORAGE_REL]: `export function f(k: string): unknown { const mod: any = ${GET_SQLITE}; return mod[k] }\n` },
  },
]

function runProbes(probes: readonly Probe[]): void {
  const escaped: string[] = []
  for (const probe of probes) {
    withFixture(probe.files, (fx) => {
      for (const mode of probe.modes ?? ['root']) {
        const auditFile = probe.auditFile ?? Object.keys(probe.files)[0]!
        const run = runGateOnFixture(fx, mode, { auditFile })
        const cats = categoriesOf(run)
        const rejected = run.status === 1 && run.report !== null && run.report.ok === false
        if (!rejected || !cats.includes(probe.cat)) {
          escaped.push(`${probe.id}[${mode}] status=${String(run.status)} cats=${cats.join(',')} want=${probe.cat} ${run.stderr.trim()}`)
        }
      }
    })
  }
  expect(escaped).toEqual([])
}

describe('[K6] VA-trace AST gate red-team regression matrix', () => {
  it(
    'accepts the clean synthetic fixture in every mode (positive control A00)',
    () => {
      withFixture({}, (fx) => {
        for (const mode of ['root', 'check', 'apply'] as const) {
          const run = runGateOnFixture(fx, mode)
          expect(run.status, `${mode}: ${run.stdout}${run.stderr}`).toBe(0)
          expect(run.report?.ok).toBe(true)
          expect(run.report?.instrumentedSymbols).toBe(2)
          expect(run.report?.legitimateHits).toBe(3)
          expect(run.report?.uniqueLegitVas).toBe(3)
          expect(run.report?.violations).toEqual([])
        }
        for (const rel of [ALPHA_REL, BETA_REL, VA_TRACE_REL, HARNESS_REL, INDEX_REL]) {
          const run = runGateOnFixture(fx, 'file', { auditFile: rel })
          expect(run.status, `${rel}: ${run.stdout}${run.stderr}`).toBe(0)
          expect(run.report?.scope).toBe('audit-file')
        }
      })
    },
    120_000,
  )

  it('rejects every placement probe (A01-A09)', () => runProbes(PLACEMENT_PROBES), 120_000)
  it('rejects every nesting / sub-expression probe (B01-B11)', () => runProbes(NESTING_PROBES), 120_000)
  it(
    'rejects every import, dynamic-loader, dynamic-eval, extension, and prefilter-evasion probe (C01-C26)',
    () => runProbes(IMPORT_AND_DYNAMIC_PROBES),
    240_000,
  )
  it('rejects every computed-access / alias / indirect-call probe (D01-D16)', () => runProbes(ACCESS_PROBES), 120_000)
  it('rejects every malformed-argument probe (E01-E08)', () => runProbes(ARGUMENT_PROBES), 120_000)
  it('rejects every edit of the pinned trace module (F01-F12)', () => runProbes(buildTamperProbes()), 240_000)
  it('rejects every class generalisation probe (H01-H33)', () => runProbes(GENERALISATION_PROBES), 240_000)

  it(
    'admits node:sqlite only: literal getBuiltinModule in sqlite-storage.ts and static imports pass (S00), every other builtin, placement, and namespace use is rejected (S01-S12)',
    () => {
      for (const allowed of SQLITE_BUILTIN_ALLOWED) {
        withFixture({ [allowed.rel]: allowed.src }, (fx) => {
          for (const mode of ['root', 'file'] as const) {
            const run = runGateOnFixture(fx, mode, { auditFile: allowed.rel })
            expect(run.status, `${allowed.id}[${mode}]: ${run.stdout}${run.stderr}`).toBe(0)
            expect(run.report?.violations).toEqual([])
          }
        })
      }
      runProbes(SQLITE_BUILTIN_PROBES)
    },
    240_000,
  )

  it(
    'parses every src/ file even in a large tree (no text prefilter to evade)',
    () => {
      const dummies: Record<string, string> = {}
      for (let i = 0; i < 105; i++) dummies[`src/client/dummy${i}.ts`] = `export const d${i} = ${i}\n`
      const bypass =
        "export async function sneak(): Promise<void> {\n  const m = await import/*c*/('../server/' + 'va' + '-trace-113c.ts')\n  m['hit' + 'D2GameVa113c'](0x6FC98DD0)\n}\n"
      withFixture({ ...dummies, 'src/client/bypass.ts': bypass }, (fx) => {
        for (const viaPython of [true, false]) {
          const run = runGateOnFixture(fx, 'root', { viaPython })
          expect(run.status).toBe(1)
          expect(run.report?.auditedFiles).toBeGreaterThanOrEqual(110)
          expect(categoriesOf(run)).toContain('DYNAMIC_IMPORT')
          expect(run.report?.violations.some((v) => v.file === 'src/client/bypass.ts')).toBe(true)
        }
      })
    },
    120_000,
  )

  it(
    'accepts a comment before the leading hit in the AST audit, reports drift in check, and canonicalises it in apply (A06 / G06)',
    () => {
      const commented = beta({ body: `  // explanatory comment\n${LEAD}\n${TAIL}` })
      withFixture({ [BETA_REL]: commented }, (fx) => {
        expect(runGateOnFixture(fx, 'root').status).toBe(0)

        const check = runGateOnFixture(fx, 'check')
        expect(check.status).toBe(1)
        expect(categoriesOf(check)).toEqual(['PASS1_DRIFT'])
        expect(fx.read(BETA_REL)).toBe(commented)

        const apply = runGateOnFixture(fx, 'apply')
        expect(apply.status, apply.stdout).toBe(0)
        expect(apply.report?.appliedFiles).toBe(1)
        const after = fx.read(BETA_REL)
        expect(after.match(/hitD2GameVa113c\(0x6FC42000\)/g)?.length).toBe(1)
        expect(after).toContain(`{\n${LEAD}\n  // explanatory comment\n${TAIL}\n}`)

        const again = runGateOnFixture(fx, 'apply')
        expect(again.status).toBe(0)
        expect(again.report?.dirtyPass1Files).toBe(0)
        expect(fx.read(BETA_REL)).toBe(after)
        expect(runGateOnFixture(fx, 'check').status).toBe(0)
      })
    },
    120_000,
  )

  it(
    'apply never duplicates a hit that shares a line and never treats commented-out text as a hit',
    () => {
      const sameLine = `${HIT_IMPORT}\nexport function singleBoundFn(x: number): number { hitD2GameVa113c(0x6FC42000); return x * 2 }\n`
      withFixture({ [BETA_REL]: sameLine }, (fx) => {
        const apply = runGateOnFixture(fx, 'apply')
        expect(apply.status, apply.stdout).toBe(0)
        const after = fx.read(BETA_REL)
        expect(after.match(/hitD2GameVa113c\(0x6FC42000\)/g)?.length).toBe(1)
        expect(after).toContain('return x * 2')
        expect(runGateOnFixture(fx, 'check').status).toBe(0)
      })

      const commentedOut = beta({ body: `  /*\n${LEAD}\n  */\n${TAIL}` })
      withFixture({ [BETA_REL]: commentedOut }, (fx) => {
        const root = runGateOnFixture(fx, 'root')
        expect(root.status).toBe(1)
        expect(categoriesOf(root)).toContain('MISSING_LEADING_HIT')

        const apply = runGateOnFixture(fx, 'apply')
        expect(apply.status, apply.stdout).toBe(0)
        const after = fx.read(BETA_REL)
        expect(after).toContain(`{\n${LEAD}\n  /*\n${LEAD}\n  */\n${TAIL}\n}`)
        expect(runGateOnFixture(fx, 'check').status).toBe(0)
      })
    },
    120_000,
  )

  it(
    'apply refuses hand-placed hits without touching the disk and only auto-strips leading canonical hits (G01-G03)',
    () => {
      // G01: non-leading other-file hit.
      const g01 = beta({ body: `${LEAD}\n  const y = x\n  hitD2GameVa113c(0x6FC41000)\n  return y * 2` })
      withFixture({ [BETA_REL]: g01 }, (fx) => {
        const run = runGateOnFixture(fx, 'apply')
        expect(run.status).toBe(1)
        expect(categoriesOf(run)).toContain('OF')
        expect(fx.read(BETA_REL)).toBe(g01)
      })

      // G02: non-leading own hit. Pass 1 would insert the leading hit; Pass 2 then rejects the leftover
      // as a duplicate, so nothing may be written.
      const g02 = beta({ body: `  const y = x\n${LEAD}\n  return y * 2` })
      const dirtyAlpha = "import { hitD2CommonVa113c, hitD2GameVa113c } from '../va-trace-113c.ts'\n\nexport function dualBoundFn(x: number): number {\n  return x + 1\n}\n"
      withFixture({ [BETA_REL]: g02, [ALPHA_REL]: dirtyAlpha }, (fx) => {
        const run = runGateOnFixture(fx, 'apply')
        expect(run.status).toBe(1)
        expect(run.report?.appliedFiles).toBe(0)
        expect(run.report?.dirtyPass1Files).toBe(2)
        expect(categoriesOf(run)).toContain('DUPLICATE')
        expect(fx.read(BETA_REL)).toBe(g02)
        expect(fx.read(ALPHA_REL)).toBe(dirtyAlpha)
      })

      // G03: a leading canonical hit for the wrong VA is replaced by the manifest-bound one.
      const g03 = beta({ body: `  hitD2GameVa113c(0x6FC41000)\n${TAIL}` })
      withFixture({ [BETA_REL]: g03 }, (fx) => {
        const run = runGateOnFixture(fx, 'apply')
        expect(run.status, run.stdout).toBe(0)
        expect(fx.read(BETA_REL)).toBe(CLEAN_BETA_TS)
      })
    },
    120_000,
  )

  it(
    'resolves a relative --audit-file against --audit-root, never against the repository (G04 / G04b)',
    () => {
      const tamperedTrace = `${REAL_VA_TRACE_SRC}\nexport function sneak(): void {}\n`
      const tamperedIndex = `${CLEAN_INDEX_TS}export * from './va-trace-113c.ts'\n`
      const shadowRel = 'tools/oracle/k6/k6-runtime-exec-exemptions.ts'
      const shadow = "import { hitD2GameVa113c } from '../../../src/server/va-trace-113c.ts'\nhitD2GameVa113c(0x6FC98DD0)\n"
      expect(existsSync(join(REPO_ROOT_113C, shadowRel))).toBe(true)
      expect(existsSync(join(REPO_ROOT_113C, INDEX_REL))).toBe(true)

      withFixture({ [VA_TRACE_REL]: tamperedTrace, [INDEX_REL]: tamperedIndex, [shadowRel]: shadow }, (fx) => {
        const cases: ReadonlyArray<readonly [string, string]> = [
          [VA_TRACE_REL, 'VA_TRACE_TAMPER'],
          [INDEX_REL, 'REEXPORT'],
          [shadowRel, 'FORBIDDEN_IMPORT'],
        ]
        for (const [rel, cat] of cases) {
          const common = ['--audit-root', fx.root, '--audit-file', rel, '--manifest', fx.manifestPath, '--json']
          // cwd is the repository, where the same relative path names a clean file.
          for (const run of [runWrapper(common), runAuditor(['--mode', 'audit', ...common])]) {
            expect(run.status, `${rel}: ${run.stdout}${run.stderr}`).toBe(1)
            expect(run.report?.scope).toBe('audit-file')
            expect(categoriesOf(run)).toContain(cat)
            expect(run.report?.violations.every((v) => v.file === rel)).toBe(true)
          }
        }

        // Without --audit-root the wrapper resolves a relative path against the caller's directory.
        const fromFixtureCwd = runWrapper(['--audit-file', INDEX_REL, '--manifest', fx.manifestPath, '--json'], fx.root)
        expect(fromFixtureCwd.status).not.toBe(0)
        expect(fromFixtureCwd.report?.ok ?? false).toBe(false)

        // A file outside the audited root is an error, not a silently mis-classified audit.
        const outside = runAuditor([
          '--mode',
          'audit',
          '--audit-root',
          fx.root,
          '--audit-file',
          join(REPO_ROOT_113C, INDEX_REL),
          '--manifest',
          fx.manifestPath,
          '--json',
        ])
        expect(outside.status).toBe(2)
        expect(outside.report).toBeNull()
      })
    },
    120_000,
  )

  it(
    'cannot narrow --check / --apply with --audit-root or --audit-file',
    () => {
      withFixture({}, (fx) => {
        for (const mode of ['check', 'apply']) {
          for (const narrowing of [
            ['--audit-file', join(fx.root, BETA_REL)],
            ['--audit-root', fx.root],
          ]) {
            const node = runAuditor(['--mode', mode, ...narrowing, '--json'])
            expect(node.status).toBe(2)
            expect(node.report).toBeNull()
            const py = runWrapper([`--${mode}`, ...narrowing, '--json'])
            expect(py.status).toBe(2)
            expect(py.report).toBeNull()
          }
        }
        const noTarget = runAuditor(['--mode', 'audit', '--json'])
        expect(noTarget.status).toBe(2)
      })
    },
    120_000,
  )

  it(
    'reports manifest-bound files and the pinned trace module missing from an --audit-root tree (G05)',
    () => {
      withFixture({ [BETA_REL]: null }, (fx) => {
        for (const mode of ['root', 'check'] as const) {
          const run = runGateOnFixture(fx, mode)
          expect(run.status).toBe(1)
          expect(categoriesOf(run)).toContain('MISSING_MANIFEST_FILE')
        }
      })
      withFixture({ [VA_TRACE_REL]: null }, (fx) => {
        for (const mode of ['root', 'check'] as const) {
          const run = runGateOnFixture(fx, mode)
          expect(run.status).toBe(1)
          expect(categoriesOf(run)).toContain('VA_TRACE_TAMPER')
        }
      })
    },
    120_000,
  )

  it(
    'keeps legitimate global-object, read-only prototype, and import.meta idioms acceptable',
    () => {
      const kernelHook = betaAfterLead(
        "  const g = globalThis as unknown as { __hook?: (v: number) => number }\n  if (typeof g.__hook === 'function') g.__hook(x)\n  if (typeof globalThis === 'undefined') return 0",
      )
      const harness = `${CLEAN_HARNESS_TS}import { dirname } from 'node:path'\nimport { fileURLToPath } from 'node:url'\nexport const here = dirname(fileURLToPath(import.meta.url))\nexport const argv = process.argv.slice(2)\nexport type Fn = Function\nexport const opts = { eval: true, constructor: 1 }\nexport class Box {\n  constructor(readonly v: number) {}\n}\n`
      const client =
        "export function wire(on: (t: unknown, e: string) => void, obj: Record<string, unknown>): boolean {\n  on(window, 'resize')\n  ;(window as any).__d2Flag = true\n  return Object.prototype.hasOwnProperty.call(obj, 'a')\n}\n"
      withFixture({ [BETA_REL]: kernelHook, [HARNESS_REL]: harness, 'src/client/wire.ts': client }, (fx) => {
        const run = runGateOnFixture(fx, 'root')
        expect(run.status, run.stdout).toBe(0)
        expect(run.report?.violations).toEqual([])
      })
    },
    120_000,
  )

  it(
    'audits loose (unstructured) directories and extra extensions passed by path',
    () => {
      withFixture({}, (fx) => {
        const loose = join(fx.root, 'loose')
        mkdirSync(loose, { recursive: true })
        writeFileSync(
          join(loose, 'a.cjs'),
          "const vt = require('../src/server/va-trace-113c.ts')\nvt.hitD2GameVa113c(0x6FC41000)\n",
          'utf8',
        )
        const run = runAuditor(['--mode', 'audit', '--audit-root', loose, '--manifest', fx.manifestPath, '--json'])
        expect(run.status).toBe(1)
        expect(categoriesOf(run)).toContain('DYNAMIC_IMPORT')
      })
    },
    120_000,
  )
})
