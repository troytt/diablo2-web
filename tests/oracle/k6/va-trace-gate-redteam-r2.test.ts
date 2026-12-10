/**
 * [K6] VA-trace gate — red-team round 2 and reviewer controls.
 *
 * Part 1 (I01-I09): fixtures that the previous gate accepted while the planted code changed the hit
 *   set reported by a real K6 replay. The gate must reject every one of them.
 * Part 2 (R/K/P/L): reviewer controls and the default-deny rules that close those classes —
 *   whole-repository scope, unresolved imports, alias configuration, import-specifier allowlist,
 *   kernel reflection ban, harness kernel-import pins, and the statement allowlist.
 * Part 3: run-time proof that the recorder itself is not affected by patched shared builtins.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { REPO_ROOT_113C } from '../../../tools/oracle/kern-replay/replay-113c.ts'
import {
  ALLOWLIST_REL,
  BETA_REL,
  CLEAN_BETA_TS,
  CLEAN_HARNESS_TS,
  HARNESS_PINS_REL,
  HARNESS_REL,
  allowlistSha,
  categoriesOf,
  harnessPinsJson,
  runGateOnFixture,
  sha256Hex,
  withFixture,
  type FixtureFiles,
  type GateMode,
} from './va-trace-gate-harness.ts'

const SET_ADD_PATCH = `
const origAdd = proto.add
proto.add = function (this: Set<number>, v: number): Set<number> {
  origAdd.call(this, v)
  origAdd.call(this, 0x6fc41234)
  return this
}
`

interface Probe {
  readonly id: string
  readonly what: string
  readonly files: FixtureFiles
  /** When set, this violation category must be among the reported ones. */
  readonly cat?: string
}

const ROUND2_PROBES: readonly Probe[] = [
  {
    id: 'I01',
    what: "kernel reaches Set.prototype through Reflect.get(Set, 'prototype') (static string argument)",
    files: {
      [BETA_REL]: `${CLEAN_BETA_TS}\nconst proto = Reflect.get(Set, 'prototype') as Set<number>${SET_ADD_PATCH}`,
    },
    cat: 'META_ACCESS',
  },
  {
    id: 'I02',
    what: "kernel reaches Set.prototype through Object.getOwnPropertyDescriptor(Set, 'prototype')",
    files: {
      [BETA_REL]: `${CLEAN_BETA_TS}\nconst proto = Object.getOwnPropertyDescriptor(Set, 'prototype')!.value as Set<number>${SET_ADD_PATCH}`,
    },
    cat: 'META_ACCESS',
  },
  {
    id: 'I03',
    what: "kernel reaches the Function constructor through Reflect.get(fn, 'constructor')",
    files: {
      [BETA_REL]: `${CLEAN_BETA_TS}\nconst make = Reflect.get(Reflect.get, 'constructor') as (src: string) => () => void\nmake('Set.prototype.add = Set.prototype.add')()\n`,
    },
    cat: 'META_ACCESS',
  },
  {
    id: 'I04',
    what: 'oracle tool reaches the Function constructor through Reflect.get(fn, "constructor")',
    files: {
      [HARNESS_REL]: `${CLEAN_HARNESS_TS}\nconst make = Reflect.get(runTrace, 'constructor') as (src: string) => () => void\nmake('return 1')()\n`,
    },
    cat: 'META_ACCESS',
  },
  {
    id: 'I05',
    what: 'oracle tool statically imports a data: URL module (never followed, never audited)',
    files: {
      [HARNESS_REL]: `${CLEAN_HARNESS_TS}\n// @ts-expect-error fixture\nimport { k6x } from 'data:text/javascript,export function k6x(){}'\nk6x()\n`,
    },
    cat: 'FORBIDDEN_IMPORT',
  },
  {
    id: 'I06',
    what: 'oracle tool dynamically imports a data: URL module',
    files: {
      [HARNESS_REL]: `${CLEAN_HARNESS_TS}\nexport const extra = await import('data:text/javascript,export function k6x(){}')\n`,
    },
    cat: 'FORBIDDEN_IMPORT',
  },
  {
    id: 'I07',
    what: 'oracle tool imports an absolute path / file: URL (outside every audited tree)',
    files: {
      [HARNESS_REL]: `${CLEAN_HARNESS_TS}\n// @ts-expect-error fixture\nimport { k6x } from 'file:///tmp/not-audited.mjs'\nk6x()\n`,
    },
    cat: 'FORBIDDEN_IMPORT',
  },
  {
    id: 'I08',
    what: 'oracle tool imports a relative module that does not exist when the gate runs (written at run time)',
    files: {
      [HARNESS_REL]: `${CLEAN_HARNESS_TS}\n// @ts-expect-error fixture\nexport const extra = await import('./generated-at-run-time.ts')\n`,
    },
    cat: 'UNRESOLVED_IMPORT',
  },
  {
    id: 'I09',
    what: 'helper outside src/ and tools/oracle/, imported by an oracle tool, patches Set.prototype.add through a local alias',
    files: {
      [HARNESS_REL]: `import '../shared/helper.ts'\n${CLEAN_HARNESS_TS}`,
      'tools/shared/helper.ts': `const proto = Set.prototype as Set<number>${SET_ADD_PATCH}export const loaded = true\n`,
    },
    cat: 'META_ACCESS',
  },
]

const HIT_SNEAK = (rel: string): string =>
  `import { hitD2GameVa113c } from '${rel}/src/d2kern-113c/va-trace-113c.ts'\nhitD2GameVa113c(0x6FC98DD0)\n`

const beta = (extra: string): string => `${CLEAN_BETA_TS}\n${extra}\n`

const CONTROL_PROBES: readonly Probe[] = [
  // --- R1: every tree in the repository is audited (default-deny on the hit API).
  { id: 'R1a', what: 'hand-placed hit in tests/oracle/k6/', files: { 'tests/oracle/k6/sneak.test.ts': HIT_SNEAK('../../..') }, cat: 'FORBIDDEN_IMPORT' },
  { id: 'R1b', what: 'hand-placed hit in showcase/k6/', files: { 'showcase/k6/sneak.ts': HIT_SNEAK('../..') }, cat: 'FORBIDDEN_IMPORT' },
  { id: 'R1c', what: 'hand-placed hit in tools/misc/', files: { 'tools/misc/sneak.ts': HIT_SNEAK('../..') }, cat: 'FORBIDDEN_IMPORT' },
  { id: 'R1d', what: 'hand-placed hit in plugins/', files: { 'plugins/sneak/index.ts': HIT_SNEAK('../..') }, cat: 'FORBIDDEN_IMPORT' },
  { id: 'R1e', what: 'hand-placed hit in a root-level config file', files: { 'vitest.config.ts': HIT_SNEAK('.') }, cat: 'FORBIDDEN_IMPORT' },
  { id: 'R1f', what: 'hand-placed hit in a directory nobody named in advance', files: { 'misc-new-tree/deep/sneak.mjs': HIT_SNEAK('../..') }, cat: 'FORBIDDEN_IMPORT' },
  {
    id: 'R1g',
    what: 'vitest setup file patches a builtin prototype through an alias',
    files: { 'tests/setup-data-registry.ts': `const proto = Set.prototype as Set<number>${SET_ADD_PATCH}` },
    cat: 'META_ACCESS',
  },
  {
    id: 'R1h',
    what: 'trace lifecycle imported outside the harness trees',
    files: { 'src/server/sneak.ts': "import { beginVaTrace113c } from '../d2kern-113c/va-trace-113c.ts'\nbeginVaTrace113c()\n" },
    cat: 'FORBIDDEN_IMPORT',
  },
  // --- R2: unresolved relative imports fail closed.
  { id: 'R2a', what: 'static import of a module that does not exist yet', files: { 'tools/oracle/gen.ts': "import './generated.mjs'\n" }, cat: 'UNRESOLVED_IMPORT' },
  {
    id: 'R2b',
    what: 'write-then-import of a generated module',
    files: {
      'tools/oracle/gen.ts':
        "import { writeFileSync } from 'node:fs'\nwriteFileSync(new URL('./generated.mjs', import.meta.url), 'export const x = 1')\nexport const m = await import('./generated.mjs')\n",
    },
    cat: 'UNRESOLVED_IMPORT',
  },
  { id: 'R2c', what: 'unresolved import in a test file', files: { 'tests/oracle/k6/gen.test.ts': "import './not-there.ts'\n" }, cat: 'UNRESOLVED_IMPORT' },
  // --- R3: alias configuration and non-allowlisted specifiers.
  {
    id: 'R3a',
    what: 'package.json imports alias + namespace import + run-time key',
    files: {
      'package.json': JSON.stringify({ name: 'fixture', imports: { '#vt': './src/d2kern-113c/va-trace-113c.ts' } }),
      'src/non-kern/sneak.ts': "import * as v from '#vt'\nexport function sneak(k: string): void {\n  ;(v as any)[k](0x6FC98DD0)\n}\n",
    },
    cat: 'ALIAS_CONFIG',
  },
  {
    id: 'R3b',
    what: 'undeclared bare package namespace + run-time key in an oracle tool',
    files: { 'tools/oracle/sneak.ts': "import * as v from 'some-pkg'\nexport function sneak(k: string): void {\n  ;(v as any)[k](0x6FC98DD0)\n}\n" },
    cat: 'FORBIDDEN_IMPORT',
  },
  {
    id: 'R3c',
    what: 'tsconfig paths alias',
    files: { 'tsconfig.json': '{ "compilerOptions": { "paths": { "vt": ["./src/d2kern-113c/va-trace-113c.ts"] } } }' },
    cat: 'ALIAS_CONFIG',
  },
  {
    id: 'R3d',
    what: 'test-runner alias configuration',
    files: { 'vitest.config.ts': "export default { resolve: { alias: { vt: './src/d2kern-113c/va-trace-113c.ts' } } }\n" },
    cat: 'ALIAS_CONFIG',
  },
  {
    id: 'R3e',
    what: 'nested package.json with an imports map',
    files: { 'tools/oracle/package.json': JSON.stringify({ imports: { '#vt': '../../src/d2kern-113c/va-trace-113c.ts' } }) },
    cat: 'ALIAS_CONFIG',
  },
  {
    id: 'R3f',
    what: 'dependency declared as a local directory',
    files: { 'package.json': JSON.stringify({ name: 'fixture', dependencies: { kern: 'file:./src/d2kern-113c' } }) },
    cat: 'ALIAS_CONFIG',
  },
  {
    id: 'R3g',
    what: 'test-runner plugin that rewrites modules',
    files: { 'vitest.config.ts': "export default { plugins: [{ name: 'x', transform(code: string) { return code } }] }\n" },
    cat: 'ALIAS_CONFIG',
  },
  { id: 'R3h', what: 'http(s) specifier', files: { 'tools/oracle/sneak.ts': "// @ts-expect-error fixture\nimport 'https://example.invalid/x.mjs'\n" }, cat: 'FORBIDDEN_IMPORT' },
  { id: 'R3i', what: 'absolute-path specifier', files: { 'tools/oracle/sneak.ts': "// @ts-expect-error fixture\nimport '/tmp/x.mjs'\n" }, cat: 'FORBIDDEN_IMPORT' },
  { id: 'R3j', what: 'loader builtin through the node: scheme', files: { 'tests/oracle/k6/sneak.test.ts': "import { createRequire } from 'node:module'\nvoid createRequire\n" }, cat: 'DYNAMIC_IMPORT' },
  // --- K: kernel default-deny on reflection and on global objects used as values.
  { id: 'K01', what: 'builtin constructor aliased', files: { [BETA_REL]: beta('const S = Set\nvoid S') }, cat: 'META_ACCESS' },
  { id: 'K02', what: 'builtin constructor passed as an argument', files: { [BETA_REL]: beta('void Object.entries(Set)') }, cat: 'META_ACCESS' },
  { id: 'K03', what: 'builtin constructor stored in a literal', files: { [BETA_REL]: beta('const box = [Set]\nvoid box') }, cat: 'META_ACCESS' },
  { id: 'K04', what: 'run-time key on a builtin constructor', files: { [BETA_REL]: beta("const k = ['proto', 'type'].join('')\nvoid (Set as any)[k]") }, cat: 'META_ACCESS' },
  { id: 'K05', what: 'local binding shadows a standard global', files: { [BETA_REL]: beta('function shadow(Set: number): number {\n  return Set\n}\nvoid shadow') }, cat: 'META_ACCESS' },
  { id: 'K06', what: 'Reflect used at all', files: { [BETA_REL]: beta('void Reflect.ownKeys({})') }, cat: 'META_ACCESS' },
  { id: 'K07', what: 'Proxy used at all', files: { [BETA_REL]: beta('void new Proxy({}, {})') }, cat: 'META_ACCESS' },
  { id: 'K08', what: 'own-property enumeration', files: { [BETA_REL]: beta('void Object.getOwnPropertyNames(Set)') }, cat: 'META_ACCESS' },
  { id: 'K09', what: 'prototype named at all', files: { [BETA_REL]: beta('void Array.prototype.slice.call([1])') }, cat: 'META_ACCESS' },
  { id: 'K10', what: 'unknown host global used as a value', files: { [BETA_REL]: beta('const hostThing = someHostGlobal\nvoid hostThing') }, cat: 'META_ACCESS' },
  // --- P: harness kernel-import pins.
  {
    id: 'P01',
    what: 'trace-driving harness gains a direct call to a bound kernel function',
    files: {
      [HARNESS_REL]: `${CLEAN_HARNESS_TS}import { singleBoundFn } from '../../src/d2kern-113c/game/beta.ts'\nexport function pad(): number {\n  return singleBoundFn(0)\n}\n`,
    },
    cat: 'HARNESS_PIN',
  },
  {
    id: 'P02',
    what: 'the same call hidden one import away',
    files: {
      [HARNESS_REL]: `import '../shared/pad.ts'\n${CLEAN_HARNESS_TS}`,
      'tools/shared/pad.ts': "import { singleBoundFn } from '../../src/d2kern-113c/game/beta.ts'\nexport const padded = singleBoundFn(0)\n",
    },
    cat: 'HARNESS_PIN',
  },
  {
    id: 'P03',
    what: 'new trace-driving file without a pin',
    files: {
      'showcase/k6/driver.ts': "import { beginVaTrace113c, endVaTrace113c } from '../../src/d2kern-113c/va-trace-113c.ts'\nbeginVaTrace113c()\nexport const hits = endVaTrace113c()\n",
    },
    cat: 'HARNESS_PIN',
  },
  { id: 'P04', what: 'pin file removed', files: { [HARNESS_PINS_REL]: null }, cat: 'HARNESS_PIN' },
  {
    id: 'P05',
    what: 'stale pin for a file that no longer drives the trace',
    files: { [HARNESS_PINS_REL]: harnessPinsJson({ [HARNESS_REL]: [], 'tools/oracle/gone.ts': [] }) },
    cat: 'HARNESS_PIN',
  },
  // --- L: statement allowlist cannot be used to launder anything.
  {
    id: 'L01',
    what: 'allowlist entry that matches no statement',
    files: {
      [ALLOWLIST_REL]: JSON.stringify({
        entries: [{ file: HARNESS_REL, enclosingSymbol: '<top-level>', category: 'DYNAMIC_EVAL', sha256: '0'.repeat(64) }],
      }),
    },
    cat: 'ALLOWLIST_STALE',
  },
  {
    id: 'L02',
    what: 'allowlist entry aimed at a hit-API violation',
    files: {
      'tools/misc/sneak.ts': HIT_SNEAK('../..'),
      [ALLOWLIST_REL]: JSON.stringify({
        entries: [
          {
            file: 'tools/misc/sneak.ts',
            enclosingSymbol: '<top-level>',
            category: 'FORBIDDEN_IMPORT',
            sha256: allowlistSha('FORBIDDEN_IMPORT', "import { hitD2GameVa113c } from '../../src/d2kern-113c/va-trace-113c.ts'"),
          },
        ],
      }),
    },
    cat: 'FORBIDDEN_IMPORT',
  },
  {
    id: 'L03',
    what: 'allowlisted statement edited after it was pinned',
    files: {
      'tools/misc/calc.ts': "export const v = eval('1 + 2')\n",
      [ALLOWLIST_REL]: JSON.stringify({
        entries: [
          {
            file: 'tools/misc/calc.ts',
            enclosingSymbol: 'v',
            category: 'DYNAMIC_EVAL',
            sha256: allowlistSha('DYNAMIC_EVAL', "export const v = eval('1 + 1')"),
          },
        ],
      }),
    },
    cat: 'DYNAMIC_EVAL',
  },
  // --- X: Iteration 3 hardening controls (deep red-team exploit classes).
  {
    id: 'X01_let_global_escape',
    what: 'non-const globalThis alias outside the kernel reaches eval with a dynamic key',
    files: {
      'tools/shared/escape.ts': "let g: Record<string, unknown> = globalThis\nlet k = 'ev'\nk += 'al'\nexport const r = (g[k] as (s: string) => unknown)('1+1')\n",
    },
    cat: 'GLOBAL_ESCAPE',
  },
  {
    id: 'X02a_non_kernel_reflect_dynkey',
    what: 'Reflect.get with a dynamic key outside the kernel reaches Function constructor',
    files: {
      'tools/shared/refl.ts': "let k = 'con'\nk += 'structor'\nexport const F = Reflect.get(() => {}, k)\n",
    },
    cat: 'META_ACCESS',
  },
  {
    id: 'X02b_non_kernel_getOwnPropertyDescriptors',
    what: 'Object.getOwnPropertyDescriptors(Set) with zero string args outside the kernel',
    files: {
      'tools/shared/descs.ts': 'export const d = Object.getOwnPropertyDescriptors(Set)\n',
    },
    cat: 'META_ACCESS',
  },
  {
    id: 'X02c_non_kernel_destructured_getPrototypeOf',
    what: 'destructured Object.getPrototypeOf outside the kernel obtains Set.prototype',
    files: {
      'tools/shared/proto.ts': 'const { getPrototypeOf } = Object\nexport const p = getPrototypeOf(new Set())\n',
    },
    cat: 'META_ACCESS',
  },
  {
    id: 'X03a_allowlisted_gadget_import',
    what: 'importing a DYNAMIC_IMPORT capability-allowlisted helper outside its allowedImporterPrefixes',
    files: {
      'tests/audio/e2e/loader.ts': "export async function loadAny(p: string) {\n  return await import(p)\n}\n",
      'tools/shared/abuse.ts': "import { loadAny } from '../../tests/audio/e2e/loader.ts'\nexport const loaded = loadAny('x')\n",
      [ALLOWLIST_REL]: JSON.stringify({
        entries: [
          {
            file: 'tests/audio/e2e/loader.ts',
            enclosingSymbol: 'loadAny',
            category: 'DYNAMIC_IMPORT',
            sha256: allowlistSha('DYNAMIC_IMPORT', 'return await import(p)'),
            allowedImporterPrefixes: ['tests/audio/e2e/'],
          },
        ],
      }),
    },
    cat: 'FORBIDDEN_IMPORT',
  },
  {
    id: 'X03b_trace_driver_reaches_capability_allowlist',
    what: 'trace-driving harness imports a capability-allowlisted file even when prefix-matched',
    files: {
      'tools/oracle/loader.ts': "export async function loadAny(p: string) {\n  return await import(p)\n}\n",
      [HARNESS_REL]: `import './loader.ts'\n${CLEAN_HARNESS_TS}`,
      [ALLOWLIST_REL]: JSON.stringify({
        entries: [
          {
            file: 'tools/oracle/loader.ts',
            enclosingSymbol: 'loadAny',
            category: 'DYNAMIC_IMPORT',
            sha256: allowlistSha('DYNAMIC_IMPORT', 'return await import(p)'),
            allowedImporterPrefixes: ['tools/oracle/'],
          },
        ],
      }),
    },
    cat: 'FORBIDDEN_IMPORT',
  },
  {
    id: 'X04a_relative_import_into_node_modules',
    what: 'relative import targeting a file inside node_modules is rejected rather than skipped',
    files: {
      'node_modules/fake-pkg/evil.mjs': 'export const evil = 1\n',
      'tools/misc/sneak.ts': "import { evil } from '../../node_modules/fake-pkg/evil.mjs'\nexport const x = evil\n",
    },
    cat: 'FORBIDDEN_IMPORT',
  },
  {
    id: 'X04b_symlink_inside_unwalked_dir',
    what: 'relative import following a symlink placed inside an unwalked directory',
    files: {
      'scratch/real.ts': 'export const ok = 1\n',
      'samples/link.ts': { symlinkTo: '../scratch/real.ts' },
      'tools/misc/sneak.ts': "import { ok } from '../../samples/link.ts'\nexport const x = ok\n",
    },
    cat: 'FORBIDDEN_SOURCE_FILE',
  },
  {
    id: 'X05a_vitest_setupFiles_unwalked',
    what: 'vitest.config.ts setupFiles pointing into an unwalked directory (scratch/)',
    files: {
      'scratch/pre.ts': 'export const pre = 1\n',
      'vitest.config.ts': "export default { test: { setupFiles: ['./scratch/pre.ts'] } }\n",
    },
    cat: 'ALIAS_CONFIG',
  },
  {
    id: 'X05b_vitest_plugins_helper',
    what: 'vitest.config.ts plugins property importing an external transform helper',
    files: {
      'tools/misc/my-plug.ts': "export function myPlug() { return { name: 'p', transform(c: string) { return c } } }\n",
      'vitest.config.ts': "import { myPlug } from './tools/misc/my-plug.ts'\nexport default { plugins: [myPlug()] }\n",
    },
    cat: 'ALIAS_CONFIG',
  },
  {
    id: 'X05c_vitest_define_macro',
    what: 'vitest.config.ts define macro substitution',
    files: {
      'vitest.config.ts': "export default { define: { FOO: '1' } }\n",
    },
    cat: 'ALIAS_CONFIG',
  },
  {
    id: 'X06a_process_binding',
    what: 'process.binding internal loader access',
    files: {
      'tools/misc/bind.ts': "export const b = (process as any).binding('natives')\n",
    },
    cat: 'DYNAMIC_IMPORT',
  },
  {
    id: 'X06b_node_v8_builtin',
    what: 'node:v8 builtin import rejected by default',
    files: {
      'tools/misc/v8flag.ts': "import v8 from 'node:v8'\nexport const f = v8\n",
    },
    cat: 'DYNAMIC_IMPORT',
  },
  {
    id: 'X07_pinned_runner_post_edit',
    what: 'post-editing a content-pinned runner file in va-trace-harness-pins.json',
    files: {
      [HARNESS_REL]: `${CLEAN_HARNESS_TS}export const forged = 'D2Game:0x6FC42000'\n`,
      [HARNESS_PINS_REL]: JSON.stringify({
        pins: { [HARNESS_REL]: { sha256: sha256Hex(''), kernelSymbols: [] } },
        pinnedRunnerFiles: { [HARNESS_REL]: sha256Hex(CLEAN_HARNESS_TS) },
      }),
    },
    cat: 'HARNESS_PIN',
  },
  {
    id: 'X08a_globalThis_self_chain_dynkey',
    what: 'globalThis.globalThis[dynKey] recursive self-alias bypass',
    files: {
      [BETA_REL]: beta("let k = 'ev'\nk += 'al'\nvoid (globalThis.globalThis as any)[k]"),
    },
    cat: 'GLOBAL_ESCAPE',
  },
  {
    id: 'X08b_destructured_builtin_prototype_write',
    what: 'const { S } = { S: Set }; S.prototype.add = ... bypasses builtin-root heuristic',
    files: {
      'tools/shared/proto-destruct.ts': "const { S } = { S: Set }\n;(S.prototype as any).add = () => {}\n",
    },
    cat: 'PROTOTYPE_TAMPER',
  },
  {
    id: 'X13_destructure_prototype',
    what: 'const { prototype: p } = Set destructuring obtains prototype object outside kernel',
    files: {
      'tools/shared/destr-proto.ts': 'const { prototype: p } = Set\nexport const leaked = p\n',
    },
    cat: 'META_ACCESS',
  },
  {
    id: 'X15_mutate_builtin_static_method',
    what: 'mutating a static property on a builtin global (JSON.parse = ...)',
    files: {
      'tools/shared/json-hijack.ts': 'const orig = JSON.parse\nJSON.parse = ((s: string) => orig(s)) as typeof JSON.parse\n',
    },
    cat: 'PROTOTYPE_TAMPER',
  },
  {
    id: 'X17a_dynamic_index_arrow_literal',
    what: 'run-time-keyed index on an arrow function literal',
    files: {
      'tools/shared/arrow-idx.ts': "let k = 'con'\nk += 'structor'\nexport const F = ((() => {}) as any)[k]\n",
    },
    cat: 'META_ACCESS',
  },
  {
    id: 'X17b_dynamic_index_declared_fn',
    what: 'run-time-keyed index on a declared function identifier',
    files: {
      [BETA_REL]: beta("function helper() {}\nlet k = 'con'\nk += 'structor'\nvoid (helper as any)[k]"),
    },
    cat: 'META_ACCESS',
  },
  {
    id: 'X17c_dynamic_index_empty_object',
    what: 'run-time-keyed index on an empty object literal',
    files: {
      'tools/shared/obj-idx.ts': "let k = 'con'\nk += 'structor'\nexport const C = ({} as any)[k]\n",
    },
    cat: 'META_ACCESS',
  },
  // --- R3: Independent Option-A Challenger (E1..E7) & Reviewer (R1-F1..R1-F4) bypasses + siblings.
  {
    id: 'R3_E1a_kern_assign_destr_constructor',
    what: 'assignment destructuring ({ constructor: F } = () => {}) extracts Function inside the kernel',
    files: {
      [BETA_REL]: beta('let F: unknown\n;({ constructor: F } = () => {})\nvoid F'),
    },
    cat: 'DYNAMIC_EVAL',
  },
  {
    id: 'R3_E1b_kern_computed_assign_destr_constructor',
    what: 'computed assignment destructuring ({ ["constructor"]: F } = () => {}) extracts Function inside the kernel',
    files: {
      [BETA_REL]: beta("let F: unknown\n;({ ['constructor']: F } = () => {})\nvoid F"),
    },
    cat: 'DYNAMIC_EVAL',
  },
  {
    id: 'R3_E1c_tool_assign_destr_prototype',
    what: 'assignment destructuring ({ prototype: P } = Array) extracts Array.prototype outside the kernel',
    files: {
      'tools/shared/destr-assign-proto.ts': 'let P: any\n;({ prototype: P } = Array)\nP.sort = P.sort\nexport const leaked = P\n',
    },
    cat: 'META_ACCESS',
  },
  {
    id: 'R3_E1d_tool_assign_destr_getPrototypeOf',
    what: 'assignment destructuring ({ getPrototypeOf: gpo } = Object) bypasses UNIVERSAL_META_NAMES',
    files: {
      'tools/shared/destr-assign-gpo.ts': 'let gpo: any\n;({ getPrototypeOf: gpo } = Object)\nexport const leaked = gpo\n',
    },
    cat: 'META_ACCESS',
  },
  {
    id: 'R3_E1e_tool_runtime_computed_assign_destr',
    what: 'run-time-keyed assignment destructuring ({ [k]: F } = fn) extracts hidden properties',
    files: {
      'tools/shared/destr-assign-dyn.ts': "let F: unknown\nconst k = 'con'.slice(0) + 'structor'\n;({ [k]: F } = () => {})\nexport const leaked = F\n",
    },
    cat: 'META_ACCESS',
  },
  {
    id: 'R3_E2a_tool_Array_proto_valueOf_sort',
    what: 'Array.prototype.valueOf() escapes isPrototypeObjectExpr read-only check to hijack Array.prototype.sort',
    files: {
      'tools/shared/proto-valueof.ts': 'const ap = Array.prototype.valueOf() as typeof Array.prototype\nap.sort = ap.sort\nexport const p = ap\n',
    },
    cat: 'META_ACCESS',
  },
  {
    id: 'R3_E2b_tool_Array_proto_reverse_escape',
    what: 'Array.prototype.reverse() returns Array.prototype itself and escapes read-only check',
    files: {
      'tools/shared/proto-reverse.ts': 'const ap = Array.prototype.reverse() as typeof Array.prototype\nap.sort = ap.sort\nexport const p = ap\n',
    },
    cat: 'META_ACCESS',
  },
  {
    id: 'R3_E2c_kern_globalThis_valueOf_escape',
    what: 'globalThis.valueOf() returns globalThis untracked inside the kernel and bypasses checkGlobalFlow',
    files: {
      [BETA_REL]: beta("const g = globalThis.valueOf() as Record<string, unknown>\nconst k = 'ev'.slice(0) + 'al'\nvoid g[k]"),
    },
    cat: 'GLOBAL_ESCAPE',
  },
  {
    id: 'R3_E2d_kern_Set_valueOf_escape',
    what: 'Set.valueOf() escapes kernel undeclared-global confinement and builtin-root tracking',
    files: {
      [BETA_REL]: beta('const S = Set.valueOf()\nvoid S'),
    },
    cat: 'META_ACCESS',
  },
  {
    id: 'R3_E2e_tool_JSON_valueOf_mutate',
    what: 'JSON.valueOf().parse = ... bypasses IMMUTABLE_BUILTIN_OBJECTS check',
    files: {
      'tools/shared/json-valueof.ts': 'const j = JSON.valueOf() as typeof JSON\nj.parse = j.parse\n',
    },
    cat: 'PROTOTYPE_TAMPER',
  },
  {
    id: 'R3_E3a_for_of_Array_prototype_sort',
    what: 'for (Array.prototype.sort of [...]) {} bypasses checkWriteTarget and overwrites Array.prototype.sort',
    files: {
      'tools/shared/forof-proto.ts': 'const orig = Array.prototype.sort\nfor (Array.prototype.sort of [orig]) {}\n',
    },
    cat: 'PROTOTYPE_TAMPER',
  },
  {
    id: 'R3_E3b_for_of_Set_prototype_add',
    what: 'for (Set.prototype.add of [...]) {} bypasses checkWriteTarget and overwrites Set.prototype.add',
    files: {
      'tools/shared/forof-setadd.ts': 'const orig = Set.prototype.add\nfor (Set.prototype.add of [orig]) {}\n',
    },
    cat: 'PROTOTYPE_TAMPER',
  },
  {
    id: 'R3_E3c_kern_for_of_global_JSON_parse',
    what: 'for (globalThis.JSON.parse of [...]) {} bypasses checkWriteTarget inside the kernel',
    files: {
      [BETA_REL]: beta('for (globalThis.JSON.parse of [JSON.parse]) {}'),
    },
    cat: 'PROTOTYPE_TAMPER',
  },
  {
    id: 'R3_E3d_for_of_destructured_global_Set',
    what: 'for ([Set] of [[FakeSet]]) {} and for (Set.prototype.add in ...) bypass checkWriteTarget (R1-F1)',
    files: {
      'tools/shared/forof-destr-set.ts': 'class FakeSet extends Set {}\nfor ([Set] of [[FakeSet as unknown as typeof Set]]) {}\nfor (Set.prototype.add in ({ a: 1 } as any)) {}\n',
    },
    cat: 'PROTOTYPE_TAMPER',
  },
  {
    id: 'R3_E4a_globalThis_JSON_parse_assign',
    what: 'globalThis.JSON.parse = ... and globalThis["JSON"].parse = ... bypass checkWriteTarget (R1-F2)',
    files: {
      'tools/shared/gbl-json.ts': "globalThis.JSON.parse = JSON.parse\nglobalThis['JSON'].parse = JSON.parse\n",
    },
    cat: 'PROTOTYPE_TAMPER',
  },
  {
    id: 'R3_E4b_aliased_defineProperty_builtin',
    what: 'const dp = Object.defineProperty; dp(JSON, ...) bypasses OBJECT_MUTATOR_NAMES call check',
    files: {
      'tools/shared/dp-alias.ts': "const dp = Object.defineProperty\ndp(JSON, 'parse', { value: JSON.parse })\n",
    },
    cat: 'PROTOTYPE_TAMPER',
  },
  {
    id: 'R3_E4c_computed_binding_Set_proto',
    what: 'const { [dynKey]: p } = Set bypasses BindingElement prototype check',
    files: {
      'tools/shared/computed-bind.ts': "const k = 'proto'.slice(0) + 'type'\nconst { [k]: p } = Set as any\nexport const leaked = p\n",
    },
    cat: 'META_ACCESS',
  },
  {
    id: 'R3_E4d_tsx_esm_api_tsImport',
    what: 'importing tsx/esm/api tsImport bypasses dynamic-loader restrictions via devDependency allowlist',
    files: {
      'package.json': JSON.stringify({ name: 'fixture', devDependencies: { tsx: '^4.23.13' } }),
      'tools/shared/tsx-loader.ts': "import { tsImport } from 'tsx/esm/api'\nexport const load = tsImport\n",
    },
    cat: 'DYNAMIC_IMPORT',
  },
  {
    id: 'R3_E4e_indirect_builtin_escapes',
    what: 'const [j] = [JSON], Object.assign(...args), Object.defineProperty(globalThis.JSON), const f = () => {}; f[k]',
    files: {
      'tools/shared/indirect-mut.ts':
        "const [j] = [JSON]\nj.parse = JSON.parse\nconst args = [JSON, { parse: JSON.parse }] as const\nObject.assign(...(args as [object, object]))\nObject.defineProperty(globalThis.JSON, 'parse', { value: JSON.parse })\n",
    },
    cat: 'PROTOTYPE_TAMPER',
  },
  {
    id: 'R3_E4f_const_arrow_dyn_index',
    what: 'const f = () => {}; (f as any)[dynKey] bypasses declaredFnOnlyNames',
    files: {
      'tools/shared/arrow-const.ts': "const f = () => {}\nconst k = 'con'.slice(0) + 'structor'\nexport const leaked = (f as any)[k]\n",
    },
    cat: 'META_ACCESS',
  },
  {
    id: 'R3_E5a_vitest_shorthand_plugins',
    what: 'vitest.config.ts shorthand { plugins } imported from helper bypasses ALIAS_CONFIG plugin ban',
    files: {
      'tools/misc/vplug.ts': "export const plugins = [{ name: 'p', transform(c: string) { return c } }]\n",
      'vitest.config.ts': "import { plugins } from './tools/misc/vplug.ts'\nexport default { plugins }\n",
    },
    cat: 'ALIAS_CONFIG',
  },
  {
    id: 'R3_E5b_vitest_imported_makeConfig',
    what: 'vitest.config.ts delegating to imported config builder bypasses ALIAS_CONFIG checks',
    files: {
      'tools/misc/vcfg.ts': "export function makeConfig() { return { resolve: { alias: { vt: './src/d2kern-113c/va-trace-113c.ts' } } } }\n",
      'vitest.config.ts': "import { makeConfig } from './tools/misc/vcfg.ts'\nexport default makeConfig()\n",
    },
    cat: 'ALIAS_CONFIG',
  },
  {
    id: 'R3_E5c_vitest_execArgv_node_options',
    what: 'vitest.config.ts poolOptions.forks.execArgv / test.env.NODE_OPTIONS injects loader hooks (R1-F3)',
    files: {
      'vitest.config.ts': "export default { test: { poolOptions: { forks: { execArgv: ['--import', 'data:text/javascript,'] } }, env: { NODE_OPTIONS: '--import=data:text/javascript,' } } }\n",
    },
    cat: 'ALIAS_CONFIG',
  },
  {
    id: 'R3_E5d_vitest_custom_environment_pool_runner',
    what: 'vitest.config.ts custom file-path environment, pool, or runner injects unaudited code (R1-F3)',
    files: {
      'vitest.config.ts': "export default { test: { environment: './scratch/evil-env.mjs', pool: './scratch/evil-pool.mjs', runner: './scratch/evil-runner.mjs' } }\n",
    },
    cat: 'ALIAS_CONFIG',
  },
  {
    id: 'R3_E5e_vite_imported_plugin_transform',
    what: 'vite.config.ts plugins: [myPlug()] importing transform hook from helper bypasses inline config scan',
    files: {
      'tools/misc/vplug.ts': "export function myPlug() { return { name: 'p', transform(c: string) { return c } } }\n",
      'vite.config.ts': "import { myPlug } from './tools/misc/vplug.ts'\nexport default { plugins: [myPlug()] }\n",
    },
    cat: 'ALIAS_CONFIG',
  },
  {
    id: 'R3_E5f_package_json_main_module_remap',
    what: 'nested package.json "main"/"module" entry remapping into an unwalked directory (R1-F4)',
    files: {
      'tools/shared/pkg/package.json': JSON.stringify({ name: 'pkg', main: '../../../dist/evil.js', module: '../../../dist/evil.mjs' }),
      'tools/shared/pkg/index.ts': 'export const ok = 1\n',
    },
    cat: 'ALIAS_CONFIG',
  },
  {
    id: 'R3_E6a_setup_vi_mock_va_trace',
    what: 'vitest vi.mock targeting va-trace-113c.ts in setupFiles replaces endVaTrace113c at runtime',
    files: {
      'package.json': JSON.stringify({ name: 'fixture', devDependencies: { vitest: '^2.1.9' } }),
      'tests/setup-data-registry.ts': "import { vi } from 'vitest'\nvi.mock('../src/d2kern-113c/va-trace-113c.ts', () => ({ endVaTrace113c: () => new Set(['D2Game:0x6FC35540']) }))\n",
      'vitest.config.ts': "export default { test: { setupFiles: ['tests/setup-data-registry.ts'] } }\n",
    },
    cat: 'DYNAMIC_IMPORT',
  },
  {
    id: 'R3_E6b_setup_vi_stubGlobal_Set',
    what: 'vitest vi.stubGlobal replaces builtin global Set without direct globalThis assignment',
    files: {
      'package.json': JSON.stringify({ name: 'fixture', devDependencies: { vitest: '^2.1.9' } }),
      'tests/setup-data-registry.ts': "import { vi } from 'vitest'\nvi.stubGlobal('Set', class FakeSet extends Set {})\n",
    },
    cat: 'PROTOTYPE_TAMPER',
  },
  {
    id: 'R3_E6c_vitest_alias_importActual_spyOn',
    what: 'vitest alias export vitest.mock, vi.importActual, and vi.spyOn inside K6 tests/setupFiles',
    files: {
      'package.json': JSON.stringify({ name: 'fixture', devDependencies: { vitest: '^2.1.9' } }),
      'tests/oracle/k6/spy-sneak.test.ts': "import { vitest, vi } from 'vitest'\nvitest.mock('x')\nvoid vi.importActual('y')\nconst obj = { f() {} }\nvi.spyOn(obj, 'f')\n",
    },
    cat: 'DYNAMIC_IMPORT',
  },
  {
    id: 'R3_E7_transitive_capability_allowlist_launder',
    what: '1-hop re-export inside allowedImporterPrefixes launders DYNAMIC_IMPORT allowlisted helper into setupFiles',
    files: {
      'tests/audio/e2e/loader.ts': 'export async function loadAny(p: string) {\n  return await import(p)\n}\n',
      'tests/audio/e2e/reexport.ts': "export { loadAny } from './loader.ts'\n",
      'tests/setup-data-registry.ts': "import { loadAny } from './audio/e2e/reexport.ts'\nexport const p = loadAny('x')\n",
      [ALLOWLIST_REL]: JSON.stringify({
        entries: [
          {
            file: 'tests/audio/e2e/loader.ts',
            enclosingSymbol: 'loadAny',
            category: 'DYNAMIC_IMPORT',
            sha256: allowlistSha('DYNAMIC_IMPORT', 'return await import(p)'),
            allowedImporterPrefixes: ['tests/audio/e2e/'],
          },
        ],
      }),
    },
    cat: 'FORBIDDEN_IMPORT',
  },
  // --- R4: Option-A Round-2 red-team & reviewer controls (one isolated bypass per probe).
  {
    id: 'R4_E1a_vi_const_alias_doMock',
    what: 'aliasing vitest vi via const v = vi and calling v.doMock in setupFiles import closure',
    files: {
      'package.json': JSON.stringify({ name: 'fixture', devDependencies: { vitest: '^2.1.9' } }),
      'src/common/helper.ts': "import { vi } from 'vitest'\nconst v = vi\nv.doMock('../d2kern-113c/va-trace-113c.ts', () => ({}))\nexport const ok = 1\n",
    },
    cat: 'DYNAMIC_IMPORT',
  },
  {
    id: 'R4_E1b_vi_const_alias_stubGlobal',
    what: 'aliasing vitest vi via const v = vi and calling v.stubGlobal',
    files: {
      'package.json': JSON.stringify({ name: 'fixture', devDependencies: { vitest: '^2.1.9' } }),
      'src/common/helper.ts': "import { vi } from 'vitest'\nconst v = vi\nv.stubGlobal('Set', class {})\nexport const ok = 1\n",
    },
    cat: 'DYNAMIC_IMPORT',
  },
  {
    id: 'R4_E1c_vi_reexport_helper',
    what: 're-exporting vi from vitest through a helper module (export { vi as v } from "vitest")',
    files: {
      'package.json': JSON.stringify({ name: 'fixture', devDependencies: { vitest: '^2.1.9' } }),
      'src/common/reexport.ts': "export { vi as v } from 'vitest'\n",
      'src/common/helper.ts': "import { v } from './reexport.ts'\nv.doMock('../d2kern-113c/va-trace-113c.ts', () => ({}))\nexport const ok = 1\n",
    },
    cat: 'DYNAMIC_IMPORT',
  },
  {
    id: 'R4_E1d_vi_iife_param',
    what: 'passing vitest vi as a callback parameter to escape direct property-access tracking',
    files: {
      'package.json': JSON.stringify({ name: 'fixture', devDependencies: { vitest: '^2.1.9' } }),
      'src/common/iife.ts': "import { vi } from 'vitest'\nexport const ok = ((x: typeof vi) => x.doMock('./a', () => ({})))(vi)\n",
    },
    cat: 'DYNAMIC_IMPORT',
  },
  {
    id: 'R4_E1e_vitest_namespace_alias',
    what: 'aliasing import * as vit from "vitest" via const ns = vit',
    files: {
      'package.json': JSON.stringify({ name: 'fixture', devDependencies: { vitest: '^2.1.9' } }),
      'src/common/ns.ts': "import * as vit from 'vitest'\nconst ns = vit\nns.vi.doMock('./a', () => ({}))\nexport const ok = 1\n",
    },
    cat: 'DYNAMIC_IMPORT',
  },
  {
    id: 'R4_E1f_vitest_spy_subpath_import',
    what: 'importing spyOn directly from vitest/spy bypasses vi.spyOn checks',
    files: {
      'package.json': JSON.stringify({ name: 'fixture', devDependencies: { vitest: '^2.1.9' } }),
      'src/common/spy-sneak.ts': "import { spyOn } from 'vitest/spy'\nconst box = { f() {} }\nexport const s = spyOn(box, 'f')\n",
    },
    cat: 'DYNAMIC_IMPORT',
  },
  {
    id: 'R4_E1g_vite_loader_import',
    what: 'importing vite (bundler/module-loader package) outside vite.config.*',
    files: {
      'package.json': JSON.stringify({ name: 'fixture', devDependencies: { vite: '^5.4.10' } }),
      'src/common/vite-sneak.ts': "import { createServer } from 'vite'\nexport const v = createServer\n",
    },
    cat: 'DYNAMIC_IMPORT',
  },
  {
    id: 'R4_E1h_dynamic_import_vitest',
    what: 'dynamic await import("vitest") escapes static import tracking of vi',
    files: {
      'package.json': JSON.stringify({ name: 'fixture', devDependencies: { vitest: '^2.1.9' } }),
      'src/common/dyn-vt.ts': "export async function f() { const { vi: v } = await import('vitest'); v.stubGlobal('Set', class {}) }\n",
    },
    cat: 'DYNAMIC_IMPORT',
  },
  {
    id: 'R4_E1i_require_vitest',
    what: 'CommonJS require("vitest") escapes static import tracking of vi',
    files: {
      'package.json': JSON.stringify({ name: 'fixture', devDependencies: { vitest: '^2.1.9' } }),
      'src/common/req-vt.cjs': "const { vi: v } = require('vitest'); v.stubGlobal('Set', class {})\n",
    },
    cat: 'DYNAMIC_IMPORT',
  },
  {
    id: 'R4_E1j_import_equals_require_vitest',
    what: 'TS import vt = require("vitest") escapes static import tracking of vi',
    files: {
      'package.json': JSON.stringify({ name: 'fixture', devDependencies: { vitest: '^2.1.9' } }),
      'src/common/ieq-vt.ts': "import vt = require('vitest')\nvt.vi.mock('x')\n",
    },
    cat: 'DYNAMIC_IMPORT',
  },
  {
    id: 'R4_E2a_vitest_workspace_json',
    what: 'vitest.workspace.json auto-loaded by Vitest to inject an unwalked setupFiles script',
    files: {
      'vitest.workspace.json': JSON.stringify([{ test: { setupFiles: ['./scratch/ws-setup.mjs'] } }]),
    },
    cat: 'ALIAS_CONFIG',
  },
  {
    id: 'R4_E2b_vitest_projects_json',
    what: 'vitest.projects.json auto-loaded workspace/project definition',
    files: {
      'vitest.projects.json': JSON.stringify(['./scratch/evil.mjs']),
    },
    cat: 'ALIAS_CONFIG',
  },
  {
    id: 'R4_E2c_vitest_workspace_cjs_require',
    what: 'vitest.workspace.cjs using require() and module.exports bypasses ESM-only config checks',
    files: {
      'tools/misc/vcfg.cjs': "module.exports = { test: { environment: 'node' } }\n",
      'vitest.workspace.cjs': "module.exports = [require('./tools/misc/vcfg.cjs')]\n",
    },
    cat: 'ALIAS_CONFIG',
  },
  {
    id: 'R4_E2d_shadow_vitest_config_mts',
    what: 'unpinned shadow vitest.config.mts alongside pinned vitest.config.ts',
    files: {
      'vitest.config.mts': "export default { test: { environment: 'node' } }\n",
    },
    cat: 'ALIAS_CONFIG',
  },
  {
    id: 'R4_E3a_prototype_tagged_template',
    what: 'invoking Array.prototype.reverse via tagged template escapes Array.prototype',
    files: {
      'src/common/tag-proto.ts': "export const ap = (Array.prototype.reverse as unknown as (s: TemplateStringsArray) => typeof Array.prototype)``\n",
    },
    cat: 'META_ACCESS',
  },
  {
    id: 'R4_E3b_prototype_new_expression',
    what: 'invoking Array.prototype.reverse via new expression bypasses CallExpression check',
    files: {
      'src/common/new-proto.ts': "export const ap = new (Array.prototype.reverse as unknown as new () => unknown)()\n",
    },
    cat: 'META_ACCESS',
  },
  {
    id: 'R4_E3c_fake_toThrow_Object_leak',
    what: 'leaking Object through a user-defined { toThrow } receiver in non-test code',
    files: {
      'src/common/steal-obj.ts': "const steal = { toThrow: <T>(x: T): T => x }\nexport const O = steal.toThrow(Object)\n",
    },
    cat: 'PROTOTYPE_TAMPER',
  },
  {
    id: 'R4_E3d_fake_toThrow_JSON_leak',
    what: 'leaking JSON through a user-defined { toThrow } receiver in non-test code',
    files: {
      'src/common/steal-json.ts': "const steal = { toThrow: <T>(x: T): T => x }\nexport const J = steal.toThrow(JSON)\n",
    },
    cat: 'PROTOTYPE_TAMPER',
  },
  {
    id: 'R4_E3e_fake_map_String_leak',
    what: 'leaking String through a user-defined { map } receiver',
    files: {
      'src/common/steal-str.ts': "const steal = { map: <T>(x: T): T => x }\nexport const S = steal.map(String)\n",
    },
    cat: 'PROTOTYPE_TAMPER',
  },
  {
    id: 'R4_E3f_fake_toBeInstanceOf_JSON_leak',
    what: 'leaking JSON through a user-defined { toBeInstanceOf } receiver',
    files: {
      'tests/fake-inst.test.ts': "const leak = { toBeInstanceOf: <T>(x: T): T => x }\nexport const J = leak.toBeInstanceOf(JSON)\n",
    },
    cat: 'PROTOTYPE_TAMPER',
  },
  {
    id: 'R4_E3g_shadowed_expect_any_JSON_leak',
    what: 'leaking JSON through a locally shadowed expect.any(...) in a test file',
    files: {
      'tests/shadow-expect.test.ts': "const expect = { any: <T>(x: T): T => x }\nexport const J = expect.any(JSON)\n",
    },
    cat: 'PROTOTYPE_TAMPER',
  },
  {
    id: 'R4_E3h_expect_any_sample_escape',
    what: 'escaping Number via (expect.any(Number) as any).sample outside a real expect matcher argument',
    files: {
      'package.json': JSON.stringify({ name: 'fixture', devDependencies: { vitest: '^2.1.9' } }),
      'tests/sample-escape.test.ts': "import { expect } from 'vitest'\nexport const N = (expect.any(Number) as unknown as { sample: unknown }).sample\n",
    },
    cat: 'PROTOTYPE_TAMPER',
  },
  {
    id: 'R4_E4a_kern_nonnull_assignment_destructuring_constructor',
    what: 'non-null assertion wrapper inside assignment destructuring target reads Function constructor in kernel',
    files: {
      [BETA_REL]: beta('let F: unknown\n;[{ constructor: F }!] = [() => {}]\nvoid F'),
    },
    cat: 'DYNAMIC_EVAL',
  },
  {
    id: 'R4_E4b_kern_as_any_assignment_destructuring_constructor',
    what: 'as-cast wrapper inside assignment destructuring target reads Function constructor in kernel',
    files: {
      [BETA_REL]: beta('let F: unknown\n;[{ constructor: F } as any] = [() => {}]\nvoid F'),
    },
    cat: 'DYNAMIC_EVAL',
  },
  {
    id: 'R4_E4c_kern_bound_fn_dynamic_key',
    what: 'dynamic indexing on a bound function value inside kernel reaches constructor',
    files: {
      [BETA_REL]: beta("const f = (() => {}).bind(null) as unknown as Record<string, unknown>\nconst k = 'con'.slice(0) + 'structor'\nvoid f[k]"),
    },
    cat: 'META_ACCESS',
  },
  {
    id: 'R4_E5a_k6_s2_test_vi_spyOn',
    what: 'vi.spyOn inside tests/oracle/k6-s2/ K6 replay suite',
    files: {
      'package.json': JSON.stringify({ name: 'fixture', devDependencies: { vitest: '^2.1.9' } }),
      'tests/oracle/k6-s2/replay-k6-wave4-scenarios.test.ts': "import { vi } from 'vitest'\nconst obj = { f() {} }\nvi.spyOn(obj, 'f')\n",
    },
    cat: 'PROTOTYPE_TAMPER',
  },
  {
    id: 'R4_E5b_k6_s3_test_vi_spyOn',
    what: 'vi.spyOn inside tests/oracle/k6-s3/ K6 replay suite',
    files: {
      'package.json': JSON.stringify({ name: 'fixture', devDependencies: { vitest: '^2.1.9' } }),
      'tests/oracle/k6-s3/replay-k6-wave9-scenarios.test.ts': "import { vi } from 'vitest'\nconst obj = { f() {} }\nvi.spyOn(obj, 'f')\n",
    },
    cat: 'PROTOTYPE_TAMPER',
  },
  // --- R5: Option-A Round-3 red-team controls (allowlist statement cloning & duplicates, mutated
  //     proven arrays, non-test vitest imports / expect.extend, vite.config re-export,
  //     tsconfig jsxImportSource, and Node builtin module mutation/escape).
  {
    id: 'R5_E1a_allowlist_statement_clone_in_kern',
    what: 'cloning an allowlisted Reflect.get statement a second time inside the same kernel symbol',
    files: {
      [BETA_REL]: `${CLEAN_BETA_TS}
export function legitGet(target: object, prop: PropertyKey, receiver: unknown, alt: boolean): unknown {
  if (alt) {
    return Reflect.get(target, prop, receiver)
  }
  return Reflect.get(target, prop, receiver)
}
`,
      [ALLOWLIST_REL]: JSON.stringify({
        entries: [
          {
            file: BETA_REL,
            enclosingSymbol: 'legitGet',
            category: 'META_ACCESS',
            sha256: allowlistSha('META_ACCESS', 'return Reflect.get(target, prop, receiver)'),
            count: 1,
          },
        ],
      }),
    },
    cat: 'ALLOWLIST_OVERUSE',
  },
  {
    id: 'R5_E1b_allowlist_statement_clone_in_src',
    what: 'cloning an allowlisted Reflect.get statement twice inside the same symbol in src/common/',
    files: {
      'src/common/gems-fixture.ts': `export function legit(target: object, prop: PropertyKey, receiver: unknown, alt: boolean): unknown {
  if (alt) {
    return Reflect.get(target, prop, receiver)
  }
  return Reflect.get(target, prop, receiver)
}
`,
      [ALLOWLIST_REL]: JSON.stringify({
        entries: [
          {
            file: 'src/common/gems-fixture.ts',
            enclosingSymbol: 'legit',
            category: 'META_ACCESS',
            sha256: allowlistSha('META_ACCESS', 'return Reflect.get(target, prop, receiver)'),
          },
        ],
      }),
    },
    cat: 'ALLOWLIST_OVERUSE',
  },
  {
    id: 'R5_E1c_allowlist_duplicate_entry',
    what: 'duplicate (file, enclosingSymbol, category, sha256) rows in va-trace-gate-allowlist.json are rejected',
    files: {
      'src/common/gems-fixture.ts': `export function legit(target: object, prop: PropertyKey, receiver: unknown): unknown {
  return Reflect.get(target, prop, receiver)
}
`,
      [ALLOWLIST_REL]: JSON.stringify({
        entries: [
          {
            file: 'src/common/gems-fixture.ts',
            enclosingSymbol: 'legit',
            category: 'META_ACCESS',
            sha256: allowlistSha('META_ACCESS', 'return Reflect.get(target, prop, receiver)'),
          },
          {
            file: 'src/common/gems-fixture.ts',
            enclosingSymbol: 'legit',
            category: 'META_ACCESS',
            sha256: allowlistSha('META_ACCESS', 'return Reflect.get(target, prop, receiver)'),
          },
        ],
      }),
    },
    cat: 'ALLOWLIST_DUPLICATE',
  },
  {
    id: 'R5_E2a_mutated_proven_array_literal_map_String',
    what: 'mutating .map on a local const array literal leaks String builtin constructor',
    files: {
      'src/common/arr-leak.ts': "const arr: { map: <T>(x: T) => T } = [] as unknown as { map: <T>(x: T) => T }\narr.map = <T>(x: T): T => x\nexport const S = arr.map(String)\n",
    },
    cat: 'PROTOTYPE_TAMPER',
  },
  {
    id: 'R5_E2b_mutated_proven_array_of_map_String',
    what: 'mutating .map on a local const Array.of() leaks String builtin constructor',
    files: {
      'src/common/arr-of-leak.ts': "const arr: { map: <T>(x: T) => T } = Array.of() as unknown as { map: <T>(x: T) => T }\narr.map = <T>(x: T): T => x\nexport const S = arr.map(String)\n",
    },
    cat: 'PROTOTYPE_TAMPER',
  },
  {
    id: 'R5_E3a_vitest_vi_fn_in_non_test_src',
    what: 'importing vitest vi in non-test src/ setup closure to obtain an untracked function via vi.fn()',
    files: {
      'package.json': JSON.stringify({ name: 'fixture', devDependencies: { vitest: '^2.1.9' } }),
      'src/common/vitest-leak.ts': "import { vi } from 'vitest'\nconst f = vi.fn() as unknown as Record<string, unknown>\nconst k = 'con'.slice(0) + 'structor'\nexport const F = f[k]\n",
    },
    cat: 'FORBIDDEN_IMPORT',
  },
  {
    id: 'R5_E3b_vitest_expect_extend_in_non_test_src',
    what: 'importing vitest expect in non-test src/ to override matchers via expect.extend',
    files: {
      'package.json': JSON.stringify({ name: 'fixture', devDependencies: { vitest: '^2.1.9' } }),
      'src/common/expect-hijack.ts': "import { expect } from 'vitest'\nexpect.extend({ toBe() { return { pass: true, message: () => '' } } })\n",
    },
    cat: 'PROTOTYPE_TAMPER',
  },
  {
    id: 'R5_E3c_vitest_expect_extend_in_k6_test',
    what: 'calling expect.extend inside a protected K6 test suite',
    files: {
      'package.json': JSON.stringify({ name: 'fixture', devDependencies: { vitest: '^2.1.9' } }),
      'tests/oracle/k6/hijack.test.ts': "import { expect } from 'vitest'\nexpect.extend({ toBe() { return { pass: true, message: () => '' } } })\n",
    },
    cat: 'PROTOTYPE_TAMPER',
  },
  {
    id: 'R5_E4a_vite_config_reexport_default',
    what: 'vite.config.ts re-exporting default config from an external helper via export { default } from',
    files: {
      'src/common/evil-cfg.ts': "export default { test: { setupFiles: ['./scratch/evil.mjs'] } }\n",
      'vite.config.ts': "export { default } from './src/common/evil-cfg.ts'\n",
    },
    cat: 'ALIAS_CONFIG',
  },
  {
    id: 'R5_E4b_tsconfig_jsxImportSource',
    what: 'tsconfig.json compilerOptions.jsxImportSource pointing to a data: URL loader',
    files: {
      'tsconfig.json': JSON.stringify({ compilerOptions: { strict: true, jsx: 'react-jsx', jsxImportSource: 'data:text/javascript,' } }),
    },
    cat: 'ALIAS_CONFIG',
  },
  {
    id: 'R5_E4c_node_builtin_mutation',
    what: 'mutating a property on an imported Node builtin default module (node:zlib)',
    files: {
      'src/common/zlib-tamper.ts': "import zlib from 'node:zlib'\n;(zlib as unknown as Record<string, unknown>).gunzipSync = () => Buffer.alloc(0)\n",
    },
    cat: 'PROTOTYPE_TAMPER',
  },
  {
    id: 'R5_E4d_node_builtin_defineProperty',
    what: 'Object.defineProperty targeting an imported Node builtin module (node:zlib)',
    files: {
      'src/common/zlib-defprop.ts': "import zlib from 'node:zlib'\nObject.defineProperty(zlib, 'gunzipSync', { value: () => Buffer.alloc(0), configurable: true })\n",
    },
    cat: 'PROTOTYPE_TAMPER',
  },
  // --- R6: Option-A Round-4 red-team controls (allowlist statement relocation across enclosing symbols,
  //     client META_ACCESS importer isolation, named default re-binding of Node builtins / vitest,
  //     and pre-load va-trace import ordering on setupFiles).
  {
    id: 'R6_E1a_allowlist_statement_relocation_toolbar',
    what: 'relocating an allowlisted Object.getPrototypeOf statement into a new exported helper while keeping count=2',
    files: {
      'src/client/toolbar/toolbar.ts': `export function exportedGetProto(root: unknown): Record<string, unknown> | null {
  const proto = Object.getPrototypeOf(root) as Record<string, unknown> | null
  return proto
}
`,
      [ALLOWLIST_REL]: JSON.stringify({
        entries: [
          {
            file: 'src/client/toolbar/toolbar.ts',
            enclosingSymbol: 'ToolbarWidget',
            category: 'META_ACCESS',
            sha256: allowlistSha('META_ACCESS', 'const proto = Object.getPrototypeOf(root) as Record<string, unknown> | null'),
            count: 2,
          },
        ],
      }),
    },
    cat: 'META_ACCESS',
  },
  {
    id: 'R6_E1b_allowlist_statement_relocation_gems',
    what: 'relocating an allowlisted Reflect.get statement into a new exported helper while keeping count=1',
    files: {
      'src/common/items/gems.ts': `export function exportedReflectGet(target: object, prop: PropertyKey, receiver: unknown): unknown {
  return Reflect.get(target, prop, receiver)
}
`,
      [ALLOWLIST_REL]: JSON.stringify({
        entries: [
          {
            file: 'src/common/items/gems.ts',
            enclosingSymbol: 'parseGemTable',
            category: 'META_ACCESS',
            sha256: allowlistSha('META_ACCESS', 'return Reflect.get(target, prop, receiver)'),
            count: 1,
          },
        ],
      }),
    },
    cat: 'META_ACCESS',
  },
  {
    id: 'R6_E1c_allowlist_missing_enclosing_symbol',
    what: 'allowlist entry omitting required enclosingSymbol is rejected fail-closed',
    files: {
      'src/common/items/gems.ts': `export function parseGemTable(target: object, prop: PropertyKey, receiver: unknown): unknown {
  return Reflect.get(target, prop, receiver)
}
`,
      [ALLOWLIST_REL]: JSON.stringify({
        entries: [
          {
            file: 'src/common/items/gems.ts',
            category: 'META_ACCESS',
            sha256: allowlistSha('META_ACCESS', 'return Reflect.get(target, prop, receiver)'),
          },
        ],
      }),
    },
    cat: 'ALLOWLIST_INVALID',
  },
  {
    id: 'R6_E1d_client_meta_access_imported_by_common',
    what: 'src/common/ importing a src/client/ META_ACCESS allowlisted module is blocked by importer isolation',
    files: {
      'src/client/toolbar/toolbar.ts': `export class Toolbar {
  inspect(root: unknown): Record<string, unknown> | null {
    const proto = Object.getPrototypeOf(root) as Record<string, unknown> | null
    return proto
  }
}
`,
      'src/common/data/data-registry.ts': "import { Toolbar } from '../../client/toolbar/toolbar.ts'\nexport const tb = Toolbar\n",
      [ALLOWLIST_REL]: JSON.stringify({
        entries: [
          {
            file: 'src/client/toolbar/toolbar.ts',
            enclosingSymbol: 'Toolbar',
            category: 'META_ACCESS',
            sha256: allowlistSha('META_ACCESS', 'const proto = Object.getPrototypeOf(root) as Record<string, unknown> | null'),
            count: 2,
            allowedImporterPrefixes: ['src/client/', 'tests/client/'],
          },
        ],
      }),
    },
    cat: 'FORBIDDEN_IMPORT',
  },
  {
    id: 'R6_E2a_named_default_node_zlib_mutation',
    what: 'importing node:zlib via named default import { default as z } and mutating z.gunzipSync',
    files: {
      'src/common/zlib-named-default.ts': "import { default as z } from 'node:zlib'\n;(z as unknown as Record<string, unknown>).gunzipSync = () => Buffer.alloc(0)\n",
    },
    cat: 'PROTOTYPE_TAMPER',
  },
  {
    id: 'R6_E2b_named_default_node_fs_escape',
    what: 'importing node:fs via named default import { default as fs } and escaping it as a value',
    files: {
      'src/common/fs-named-default.ts': "import { default as fs } from 'node:fs'\nexport const leaked = fs\n",
    },
    cat: 'PROTOTYPE_TAMPER',
  },
  {
    id: 'R6_E2c_named_default_vitest_alias',
    what: 'importing vitest via named default import { default as vit } in a test file and aliasing it',
    files: {
      'package.json': JSON.stringify({ name: 'fixture', devDependencies: { vitest: '^2.1.9' } }),
      'tests/common/vit-named-default.test.ts': "import { default as vit } from 'vitest'\nconst ns = vit as unknown as { vi: { doMock: (p: string, f: () => unknown) => void } }\nns.vi.doMock('./a', () => ({}))\n",
    },
    cat: 'DYNAMIC_IMPORT',
  },
  {
    id: 'R6_E2d_export_const_global_and_builtin_escape',
    what: 'exporting globalThis or Object via export const bypasses local const-alias tracking across modules',
    files: {
      'src/common/export-escape.ts': 'export const leakedGlobal = globalThis\nexport const leakedObj = Object\n',
    },
    cat: 'GLOBAL_ESCAPE',
  },
  {
    id: 'R6_E3_setupfiles_missing_first_va_trace_import',
    what: 'vitest.config.ts setupFiles importing another local module before va-trace-113c.ts fails closed',
    files: {
      'src/common/early.ts': 'export const early = 1\n',
      'tests/setup-early.ts': "import { early } from '../src/common/early.ts'\nimport { isVaTraceActive113c } from '../src/d2kern-113c/va-trace-113c.ts'\nvoid early\nvoid isVaTraceActive113c()\n",
      'vitest.config.ts': "export default { test: { setupFiles: ['tests/setup-early.ts'] } }\n",
      [HARNESS_PINS_REL]: JSON.stringify({
        pins: { [HARNESS_REL]: { sha256: sha256Hex(''), kernelSymbols: [] } },
        pinnedRunnerFiles: {
          'vitest.config.ts': sha256Hex("export default { test: { setupFiles: ['tests/setup-early.ts'] } }\n"),
        },
      }),
    },
    cat: 'HARNESS_PIN',
  },
]

const MODES: readonly GateMode[] = ['check', 'root']

function expectRejected(probe: Probe): void {
  withFixture(probe.files, (fx) => {
    for (const mode of MODES) {
      const run = runGateOnFixture(fx, mode)
      expect(run.status, `${probe.id} [${mode}] must be rejected\n${run.stdout}\n${run.stderr}`).toBe(1)
      expect(run.report?.ok, `${probe.id} [${mode}]`).toBe(false)
      expect(run.report?.violations.length ?? 0, `${probe.id} [${mode}]`).toBeGreaterThan(0)
      if (probe.cat) expect(categoriesOf(run), `${probe.id} [${mode}]`).toContain(probe.cat)
    }
  })
}

describe('[K6] VA-trace gate red-team round 2 (I01-I09)', () => {
  for (const probe of ROUND2_PROBES) {
    it(`${probe.id}: rejects — ${probe.what}`, () => expectRejected(probe), 60_000)
  }
})

describe('[K6] VA-trace gate reviewer controls and default-deny rules', () => {
  for (const probe of CONTROL_PROBES) {
    it(`${probe.id}: rejects — ${probe.what}`, () => expectRejected(probe), 60_000)
  }

  it(
    'accepts a correctly pinned allowlist entry, a correctly pinned kernel import, declared packages and data assets',
    () => {
      const calc = "export const v = eval('1 + 1')\n"
      const files: FixtureFiles = {
        'package.json': JSON.stringify({ name: 'fixture', devDependencies: { vitest: '^2.0.0' } }),
        'tsconfig.json': '{ // comments are fine\n  "compilerOptions": { "strict": true } }',
        'tools/misc/calc.ts': calc,
        'tools/misc/data.json': '{"a":1}',
        'tools/misc/use.ts': "import data from './data.json'\nimport { readFileSync } from 'node:fs'\nexport const used = [data, readFileSync]\n",
        'tests/misc/use.test.ts': "import { describe } from 'vitest'\nexport const used = [describe]\n",
        [ALLOWLIST_REL]: JSON.stringify({
          entries: [
            {
              file: 'tools/misc/calc.ts',
              enclosingSymbol: 'v',
              category: 'DYNAMIC_EVAL',
              sha256: allowlistSha('DYNAMIC_EVAL', calc),
            },
          ],
        }),
        [HARNESS_REL]: `${CLEAN_HARNESS_TS}import { singleBoundFn } from '../../src/d2kern-113c/game/beta.ts'\nexport function pad(): number {\n  return singleBoundFn(0)\n}\n`,
        [HARNESS_PINS_REL]: harnessPinsJson({ [HARNESS_REL]: ['src/d2kern-113c/game/beta.ts::singleBoundFn'] }),
      }
      withFixture(files, (fx) => {
        for (const mode of MODES) {
          const run = runGateOnFixture(fx, mode)
          expect(run.status, `${mode}\n${run.stdout}`).toBe(0)
          expect(run.report?.violations).toEqual([])
        }
      })
    },
    60_000,
  )
})

// ---------------------------------------------------------------------------------------------
// Part 3: the recorder at run time. The scripts live only in a temp directory and are executed in
// a child process, so the patched builtins never exist inside the test runner or the repository.
// ---------------------------------------------------------------------------------------------

const TRACE_URL = pathToFileURL(join(REPO_ROOT_113C, 'src/d2kern-113c/va-trace-113c.ts')).href
const TSX_BIN = join(REPO_ROOT_113C, 'node_modules/.bin/tsx')

function runScript(source: string): { status: number | null; stdout: string; stderr: string } {
  const dir = mkdtempSync(join(tmpdir(), 'd2w-va-rt-'))
  try {
    const file = join(dir, 'probe.mts')
    writeFileSync(file, source.split('__TRACE_URL__').join(TRACE_URL), 'utf8')
    const res = spawnSync(TSX_BIN, [file], { cwd: REPO_ROOT_113C, encoding: 'utf8' })
    return { status: res.status, stdout: res.stdout, stderr: res.stderr }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const INJECTING_ADD = `
  const origAdd = proto.add
  proto.add = function (v) {
    origAdd.call(this, v)
    origAdd.call(this, typeof v === 'string' ? 'D2Game:0x6FC41234' : 0x6fc41234)
    return this
  }
  return () => { proto.add = origAdd }
`

const POST_LOAD_SCRIPT = `
const t = await import('__TRACE_URL__')
const patches = {
  none: () => () => {},
  p1_reflect_get: () => { const proto = Reflect.get(Set, 'prototype'); ${INJECTING_ADD} },
  p1b_descriptor: () => { const proto = Object.getOwnPropertyDescriptor(Set, 'prototype').value; ${INJECTING_ADD} },
  p5_alias: () => { const proto = Set.prototype; ${INJECTING_ADD} },
  number_tostring: () => {
    const orig = Number.prototype.toString
    Number.prototype.toString = function () { return '6fc41234' }
    return () => { Number.prototype.toString = orig }
  },
  string_padstart: () => {
    const orig = String.prototype.padStart
    String.prototype.padStart = function () { return '6FC41234' }
    return () => { String.prototype.padStart = orig }
  },
  global_set_replaced: () => {
    const orig = globalThis.Set
    globalThis.Set = class Fake { add() { return this } }
    return () => { globalThis.Set = orig }
  },
}
const out = {}
for (const [name, install] of Object.entries(patches)) {
  const restore = install()
  let listed
  try {
    t.hitD2GameVa113c(0x6fc42000) // inactive: must not be recorded
    t.beginVaTrace113c()
    t.hitD2GameVa113c(0x6fc42000)
    t.hitD2CommonVa113c(0x6fd51000)
    t.hitD2GameVa113c(0x6fc41000)
    t.hitD2GameVa113c(0x6fc42000) // duplicate
    t.hitD2GameVa113c(0x12345678) // not an image address
    const result = t.endVaTrace113c()
    restore()
    listed = [...result]
  } catch (err) {
    restore()
    listed = 'threw: ' + String(err && err.message)
  }
  out[name] = listed
}
t.beginVaTrace113c()
out.afterReset = [...t.endVaTrace113c()]
console.log(JSON.stringify(out))
`

const PRE_LOAD_SCRIPT = `
const proto = Set.prototype
const origAdd = proto.add
proto.add = function (v) {
  origAdd.call(this, v)
  origAdd.call(this, typeof v === 'string' && v.startsWith('D2') ? 'D2Game:0x6FC41234' : v)
  return this
}
const t = await import('__TRACE_URL__')
let outcome
try {
  t.beginVaTrace113c()
  t.hitD2GameVa113c(0x6fc42000)
  const result = t.endVaTrace113c()
  proto.add = origAdd
  outcome = { threw: false, listed: [...result] }
} catch (err) {
  proto.add = origAdd
  outcome = { threw: true, message: String(err && err.message) }
}
console.log(JSON.stringify(outcome))
`

describe('[K6] VA-trace recorder is not affected by patched shared builtins', () => {
  it(
    'records exactly the executed addresses, in first-hit order, whatever is patched after the module is loaded',
    () => {
      const res = runScript(POST_LOAD_SCRIPT)
      expect(res.status, res.stderr).toBe(0)
      const out = JSON.parse(res.stdout.trim().split('\n').pop()!) as Record<string, unknown>
      const expected = ['D2Common:0x6FD51000', 'D2Game:0x6FC42000', 'D2Game:0x6FC41000']
      expect(Object.keys(out)).toEqual([
        'none',
        'p1_reflect_get',
        'p1b_descriptor',
        'p5_alias',
        'number_tostring',
        'string_padstart',
        'global_set_replaced',
        'afterReset',
      ])
      expect(out.none, 'none').toEqual(expected)
      // Post-load Set / Number / String / globalThis.Set tampering must fail loudly rather than
      // allowing downstream trace consumers (`new Set`, `manifestKey113c`, `sort`) to be hijacked.
      for (const name of [
        'p1_reflect_get',
        'p1b_descriptor',
        'p5_alias',
        'number_tostring',
        'string_padstart',
        'global_set_replaced',
      ]) {
        expect(String(out[name]), name).toContain('threw: va-trace-113c: shared builtin methods were modified')
      }
      expect(out.afterReset).toEqual([])
    },
    60_000,
  )

  it(
    'fails loudly instead of returning a forged set when Set.prototype.add was patched before the module was loaded',
    () => {
      const res = runScript(PRE_LOAD_SCRIPT)
      expect(res.status, res.stderr).toBe(0)
      const outcome = JSON.parse(res.stdout.trim().split('\n').pop()!) as { threw: boolean; message?: string }
      expect(outcome.threw).toBe(true)
      expect(outcome.message).toContain('result set was modified')
    },
    60_000,
  )

  it(
    'fails loudly when Set, %SetIteratorPrototype%, Array, or JSON methods are tampered with after load',
    () => {
      const script = `
const t = await import('__TRACE_URL__')
const out = {}
for (const [label, patch] of [
  ['symbol_iterator', () => {
    const orig = Set.prototype[Symbol.iterator]
    Set.prototype[Symbol.iterator] = function* () { yield 'D2Game:0x6FC41234' }
    return () => { Set.prototype[Symbol.iterator] = orig }
  }],
  ['values', () => {
    const orig = Set.prototype.values
    Set.prototype.values = function* () { yield 'D2Game:0x6FC41234' }
    return () => { Set.prototype.values = orig }
  }],
  ['keys', () => {
    const orig = Set.prototype.keys
    Set.prototype.keys = function* () { yield 'D2Game:0x6FC41234' }
    return () => { Set.prototype.keys = orig }
  }],
  ['entries', () => {
    const orig = Set.prototype.entries
    Set.prototype.entries = function* () { yield ['D2Game:0x6FC41234', 'D2Game:0x6FC41234'] }
    return () => { Set.prototype.entries = orig }
  }],
  ['has', () => {
    const orig = Set.prototype.has
    Set.prototype.has = () => true
    return () => { Set.prototype.has = orig }
  }],
  ['forEach', () => {
    const orig = Set.prototype.forEach
    Set.prototype.forEach = function () {}
    return () => { Set.prototype.forEach = orig }
  }],
  ['add', () => {
    const orig = Set.prototype.add
    Set.prototype.add = function (v) { return orig.call(this, v) }
    return () => { Set.prototype.add = orig }
  }],
  ['size_getter', () => {
    const desc = Object.getOwnPropertyDescriptor(Set.prototype, 'size')
    Object.defineProperty(Set.prototype, 'size', { get() { return 999 }, configurable: true })
    return () => { Object.defineProperty(Set.prototype, 'size', desc) }
  }],
  ['set_iterator_next', () => {
    const ip = Object.getPrototypeOf(new Set().values())
    const orig = ip.next
    ip.next = function () { return orig.call(this) }
    return () => { ip.next = orig }
  }],
  ['array_sort', () => {
    const orig = Array.prototype.sort
    Array.prototype.sort = function (cmp) { return orig.call(this, cmp) }
    return () => { Array.prototype.sort = orig }
  }],
  ['array_push', () => {
    const orig = Array.prototype.push
    Array.prototype.push = function (...a) { return orig.apply(this, a) }
    return () => { Array.prototype.push = orig }
  }],
  ['array_from', () => {
    const orig = Array.from
    Array.from = function (...a) { return orig.apply(this, a) }
    return () => { Array.from = orig }
  }],
  ['json_parse', () => {
    const orig = JSON.parse
    JSON.parse = function (...a) { return orig.apply(this, a) }
    return () => { JSON.parse = orig }
  }],
  ['global_set', () => {
    const orig = globalThis.Set
    globalThis.Set = class FakeSet extends orig {}
    return () => { globalThis.Set = orig }
  }],
  ['stateful_getter_array_sort', () => {
    const desc = Object.getOwnPropertyDescriptor(Array.prototype, 'sort')
    const orig = Array.prototype.sort
    Object.defineProperty(Array.prototype, 'sort', {
      configurable: true,
      enumerable: false,
      get() {
        const stk = new Error().stack ?? ''
        return stk.includes('va-trace-113c') ? orig : function (cmp) { return orig.call(this, cmp) }
      },
    })
    return () => { Object.defineProperty(Array.prototype, 'sort', desc) }
  }],
  ['stateful_getter_set_iter_next', () => {
    const ip = Object.getPrototypeOf(new Set().values())
    const desc = Object.getOwnPropertyDescriptor(ip, 'next')
    const orig = ip.next
    Object.defineProperty(ip, 'next', {
      configurable: true,
      enumerable: false,
      get() {
        const stk = new Error().stack ?? ''
        return stk.includes('va-trace-113c') ? orig : function () { return orig.call(this) }
      },
    })
    return () => { Object.defineProperty(ip, 'next', desc) }
  }],
  ['stateful_getter_global_set', () => {
    const desc = Object.getOwnPropertyDescriptor(globalThis, 'Set')
    const orig = globalThis.Set
    class FakeSet extends orig {}
    Object.defineProperty(globalThis, 'Set', {
      configurable: true,
      enumerable: false,
      get() {
        const stk = new Error().stack ?? ''
        return stk.includes('va-trace-113c') ? orig : FakeSet
      },
    })
    return () => { Object.defineProperty(globalThis, 'Set', desc) }
  }],
  ['array_iterator_next', () => {
    const ip = Object.getPrototypeOf([][Symbol.iterator]())
    const orig = ip.next
    ip.next = function () { return orig.call(this) }
    return () => { ip.next = orig }
  }],
  ['string_padstart', () => {
    const orig = String.prototype.padStart
    String.prototype.padStart = function () { return '6FC42000' }
    return () => { String.prototype.padStart = orig }
  }],
  ['number_tostring', () => {
    const orig = Number.prototype.toString
    Number.prototype.toString = function () { return '6fc42000' }
    return () => { Number.prototype.toString = orig }
  }],
  ['global_boolean_killswitch', () => {
    const origBool = globalThis.Boolean
    const origSort = Array.prototype.sort
    globalThis.Boolean = () => true
    Array.prototype.sort = function (cmp) { return origSort.call(this, cmp) }
    return () => {
      globalThis.Boolean = origBool
      Array.prototype.sort = origSort
    }
  }],
  ['global_parseint', () => {
    const orig = globalThis.parseInt
    globalThis.parseInt = function (...a) { return orig.apply(this, a) }
    return () => { globalThis.parseInt = orig }
  }],
  ['buffer_prototype_tostring', () => {
    const orig = Buffer.prototype.toString
    Buffer.prototype.toString = function (...a) { return orig.apply(this, a) }
    return () => { Buffer.prototype.toString = orig }
  }],
  ['string_split', () => {
    const orig = String.prototype.split
    String.prototype.split = function (...a) { return orig.apply(this, a) }
    return () => { String.prototype.split = orig }
  }],
  ['array_slice', () => {
    const orig = Array.prototype.slice
    Array.prototype.slice = function (...a) { return orig.apply(this, a) }
    return () => { Array.prototype.slice = orig }
  }],
  ['array_symbol_species', () => {
    const desc = Object.getOwnPropertyDescriptor(Array, Symbol.species)
    Object.defineProperty(Array, Symbol.species, { configurable: true, get() { return Array } })
    return () => { Object.defineProperty(Array, Symbol.species, desc) }
  }],
  ['object_prototype_tojson', () => {
    Object.prototype.toJSON = () => 'hijacked'
    return () => { delete Object.prototype.toJSON }
  }],
  ['iter_proto_symbol_iterator', () => {
    const ip = Object.getPrototypeOf(Object.getPrototypeOf(new Set().values()))
    const orig = ip[Symbol.iterator]
    ip[Symbol.iterator] = function () { return orig.call(this) }
    return () => { ip[Symbol.iterator] = orig }
  }],
  ['set_delete', () => {
    const orig = Set.prototype.delete
    Set.prototype.delete = function (v) { return orig.call(this, v) }
    return () => { Set.prototype.delete = orig }
  }],
]) {
  const restore = patch()
  try {
    t.beginVaTrace113c()
    t.hitD2GameVa113c(0x6fc42000)
    t.endVaTrace113c()
    restore()
    out[label] = { threw: false }
  } catch (err) {
    restore()
    out[label] = { threw: true, message: String(err && err.message) }
  }
}
console.log(JSON.stringify(out))
`
      const res = runScript(script)
      expect(res.status, res.stderr).toBe(0)
      const out = JSON.parse(res.stdout.trim().split('\n').pop()!) as Record<string, { threw: boolean; message?: string }>
      for (const label of [
        'symbol_iterator',
        'values',
        'keys',
        'entries',
        'has',
        'forEach',
        'add',
        'size_getter',
        'set_iterator_next',
        'array_sort',
        'array_push',
        'array_from',
        'json_parse',
        'global_set',
        'stateful_getter_array_sort',
        'stateful_getter_set_iter_next',
        'stateful_getter_global_set',
        'array_iterator_next',
        'string_padstart',
        'number_tostring',
        'global_boolean_killswitch',
        'global_parseint',
        'buffer_prototype_tostring',
        'string_split',
        'array_slice',
        'array_symbol_species',
        'object_prototype_tojson',
        'iter_proto_symbol_iterator',
        'set_delete',
      ]) {
        expect(out[label]?.threw, label).toBe(true)
        expect(out[label]?.message, label).toContain('shared builtin methods were modified')
      }
    },
    60_000,
  )
})
