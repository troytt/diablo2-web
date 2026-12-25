#!/usr/bin/env node
/**
 * Unified single-parse Pass 1 (instrumentation) + Pass 2 (full TypeScript AST audit) VA-trace gate.
 *
 * Pass 1 (modes `check` and `apply`):
 *   Ensures every `ported` / `diff-verified` symbol in `manifest-113c.json` carries exact
 *   leading `hitD2CommonVa113c(0x...)` / `hitD2GameVa113c(0x...)` calls and exact imports.
 *
 * Pass 2 (modes `check`, `apply`, and `audit`):
 *   Parses every source file of the repository (no text prefilter, no per-directory opt-in) and
 *   rejects any reference to the hit API other than the manifest-bound leading calls.
 *
 * What the gate relies on, by kind:
 *
 *   By construction (not a gate rule): `src/server/va-trace-113c.ts` records hits in
 *   module-private typed arrays, uses zero uncaptured globals at run time, builds results through
 *   load-time-captured `Set` primitives, and verifies on `endVaTrace113c()` both result cardinality
 *   and own-descriptor identity and prototype chains (blocking stateful getters and `toJSON` /
 *   `Symbol.species` hijacks) of the `Set`, `%SetIteratorPrototype%`, `Map`,
 *   `%MapIteratorPrototype%`, `Array`, `%ArrayIteratorPrototype%`, `%IteratorPrototype%`, `Number`,
 *   `String`, `Boolean`, `parseInt`, `Error`, `Buffer`, `JSON`, and `Object` bindings and prototype
 *   methods used by trace consumers, so replacing shared builtin methods after module evaluation
 *   fails loudly instead of silently forging or altering recorded addresses.
 *
 *   By pinning (a change must edit a pinned, reviewed value):
 *   - the content digest of `va-trace-113c.ts` (`VA_TRACE_DEF_SHA256`);
 *   - `va-trace-harness-pins.json`: for every non-test file that imports the trace lifecycle, the
 *     kernel symbols reachable through its non-kernel import closure, PLUS the exact content SHA-256
 *     (`pinnedRunnerFiles`) of all 22 core K6 replay, exemption, showcase, CI-gate, and Vite/Vitest
 *     config/setup trust-chain files; additionally, every Vitest `setupFiles` entry and every pinned
 *     non-test K6 runner/driver importing `va-trace-113c.ts` is statically required to import
 *     `src/server/va-trace-113c.ts` as its very first non-`node:` static import so the recorder
 *     evaluates and captures builtin primitives before any setup or application module runs;
 *   - `va-trace-gate-allowlist.json`: individual existing statements that trip a general
 *     code-shape rule, each deduplicated and pinned to its exact `enclosingSymbol`, exact text, and
 *     exact occurrence `count` (rejecting missing symbols, duplicate entries, relocated statements,
 *     stale entries, and statement cloning via `ALLOWLIST_OVERUSE`). It cannot accept a hit-API
 *     violation, and files holding `DYNAMIC_IMPORT`, `DYNAMIC_EVAL`, or `src/client/` `META_ACCESS`
 *     allowlist entries are transitively importer-restricted (`allowedImporterPrefixes`, fail-closed
 *     default `[]`) and unreachable from trace drivers and Vitest setup closures.
 *
 *   By default-deny static rules:
 *   - Scope: every `.ts .tsx .mts .cts .js .jsx .mjs .cjs` file under the root (declaration files
 *     included). Only the top-level directories in `UNWALKED_TOP_LEVEL_DIRS` (git-ignored outputs and
 *     data-only asset trees) are not walked, and a file inside them is audited once audited code
 *     imports it. Symlinks (both walked and followed via imports), nested `node_modules`, relative
 *     imports into `node_modules`, shadow copies of the trace module, `vitest.workspace.*` /
 *     `vitest.projects.*` files (all extensions), and shadow/non-root `vitest.config.*` /
 *     `vite.config.*` files are rejected.
 *   - Hit API: outside the kernel no file may import or name the hit functions; the lifecycle
 *     functions may be imported by name only under `tests/`, `showcase/`, and `tools/`.
 *   - Imports: a specifier must be a relative path that resolves, when the gate runs, to an audited
 *     source file or a data asset, or a Node builtin, or a declared non-loader dependency in
 *     `package.json`. `data:`, `file:`, URL, absolute, '#'-subpath, undeclared, and run-time-computed
 *     specifiers are rejected, as are loader/VM/v8 builtins (`module`, `vm`, `inspector`, `repl`, `v8`),
 *     dynamic-loader packages (`tsx`, `vite` outside `vite.config.ts`, `@vitest/coverage-v8`, `esbuild`,
 *     `rollup`, `ts-node`, etc.), `'vitest'` outside test files, non-config `vitest/*` subpaths, and
 *     dynamic/CJS/re-exported `vitest` imports. The kernel may only import kernel `.ts` files.
 *   - Resolution config: `package.json` `imports` / `exports` / `workspaces` / `browser` / `main` /
 *     `module` / local dependency specifiers, TypeScript `paths` / `baseUrl` / `rootDirs` /
 *     `jsxImportSource` / `plugins` / `typeRoots` (and path-like `types` entries),
 *     module-remapping/transform/define/plugin/runner/execArgv/env members (including shorthand,
 *     computed, spread, `export ... from` re-exports, CJS `require`/`module.exports`, and
 *     helper-imported config) in `vite.config.ts` / `vitest.config.ts`, non-builtin `environment`/
 *     `pool` or local imports in `vitest.config.ts`, non-inline `plugins` entries in `vite.config.ts`,
 *     unverified/external/unwalked `setupFiles` / `globalSetup` entries, and installed packages linked
 *     back into the tree.
 *   - Dynamic code, test mocking & reflection (all audited files): `eval`, `Function`, `.constructor`,
 *     `createRequire`, `require` as a value, `getBuiltinModule`, `process.binding`,
 *     `_linkedBinding`, VM and Vite SSR-loader entry points, `import.meta` members outside a short
 *     allowlist; Vitest `vi`/`vitest` value-flow confinement (only direct static member reads of
 *     allowlisted methods inside test files), `expect.{extend,addEqualityTesters,addSnapshotSerializer}`,
 *     `vi.{mock,doMock,unmock,doUnmock,importActual,importMock,hoisted,stubGlobal}` and `vi.spyOn` on
 *     non-test/K6 (`tests/oracle/k6*`, `milestone-scope-gates.test.ts`) files or builtins/globals/
 *     prototypes/Node builtin modules; `Reflect`, `Proxy`, `getPrototypeOf`, `setPrototypeOf`,
 *     `getOwnPropertyDescriptor(s)`, `getOwnPropertyNames`, `getOwnPropertySymbols`, legacy
 *     `__proto__`/`__define*`/`__lookup*`; both binding and assignment destructuring (including TS
 *     wrapper expressions and run-time-keyed destructuring); static strings naming guarded members
 *     passed as call arguments; run-time-keyed reads, `.valueOf()`, or untracked value flows of
 *     global/host objects (including `globalThis.globalThis` / `window` chains); dynamic indexing on
 *     function/class/bound-function/Vitest mock-function/Node-builtin-module/empty-object literals or
 *     declared function names.
 *   - Builtins & prototypes (all audited files): writes (including `for..of` / `for..in` and
 *     destructuring LHS) through any `.prototype` (except `new.target.prototype`), re-binding or
 *     mutating properties on any builtin global (bare or via `globalThis.<Builtin>`) or Node builtin
 *     module namespace/default import, destructuring `prototype`, aliasing/spreading
 *     `Object.{defineProperty,defineProperties,assign}`, direct invocations (call, tagged template, or
 *     `new`) on `.prototype.<m>`, `.valueOf()` on builtins or prototypes, and untracked value escapes
 *     of immutable builtin objects or Node builtin modules (with `expect` matcher arguments scoped
 *     strictly to unshadowed `expect(...)` chains in non-K6 tests and primitive coercion callbacks
 *     restricted strictly to fresh inline array expressions).
 *   - Kernel additionally: `prototype`, `defineProperty`, `defineProperties` are rejected outright;
 *     an undeclared (host/global) identifier may be called, constructed, or read by static name
 *     (never `.valueOf`) and not used as a value; standard globals may not be shadowed.
 *   - A file that does not parse cleanly is rejected.
 *   - `check` / `apply` cannot be narrowed by `--audit-root` / `--audit-file`; `apply` writes nothing
 *     unless the post-edit tree passes Pass 2.
 *
 * What remains open (a parser cannot decide these; they rest on review or on the environment):
 *   1. A run-time-keyed member read chained through an ordinary non-literal non-function object
 *      (e.g. `const o = { a: 1 }; o[k1][k2]`) can reach `Function` via `Object.prototype.constructor`
 *      in any audited file without a runtime sandbox.
 *   2. An external patch to shared builtins executed before `va-trace-113c.ts` is first evaluated:
 *      Vitest `setupFiles` and K6 replay drivers are statically required to import `va-trace-113c.ts`
 *      as their very first non-`node:` static import (so all in-repo Vitest/replay setup closures
 *      execute post-load where `endVaTrace113c()` catches tampering via cardinality + own-descriptor
 *      identity and prototype chains across `Set`/`%SetIteratorPrototype%`/`Map`/
 *      `%MapIteratorPrototype%`/`Array`/`%ArrayIteratorPrototype%`/`%IteratorPrototype%`/`Number`/
 *      `String`/`Boolean`/`parseInt`/`Error`/`Buffer`/`JSON`/`Object`), but an external pre-load
 *      hook outside the audited graph (e.g. `NODE_OPTIONS` or a manual script run before load) that
 *      keeps count and own-descriptor identities consistent before module evaluation is not
 *      detectable in-process.
 *   3. Semantic misuse inside permitted boundaries: one manifest-bound kernel function calling
 *      another manifest-bound kernel function with fabricated arguments, or an unpinned non-K6
 *      harness calling a bound kernel function already in its pinned import list (all 22 core K6
 *      replay, exemption, showcase, CI-gate, and Vite/Vitest config/setup files are additionally
 *      content-pinned by SHA-256).
 *   4. Code outside the audited graph: package contents under `node_modules`; a source file rewritten
 *      on disk at run time before it is imported; files in unwalked directories executed by hand;
 *      process-level hooks (`NODE_OPTIONS`, loader flags).
 *   5. This script and its two JSON pin files are the trust root; a change to them is visible only
 *      in code review.
 *
 * Usage:
 *   node tools/oracle/callgraph/audit-va-trace-ast.mjs --mode check [--json]
 *   node tools/oracle/callgraph/audit-va-trace-ast.mjs --mode apply [--json]
 *   node tools/oracle/callgraph/audit-va-trace-ast.mjs --mode audit --audit-root <DIR> [--manifest <PATH>] [--json]
 *   node tools/oracle/callgraph/audit-va-trace-ast.mjs --mode audit --audit-file <FILE>... [--audit-root <DIR>] [--manifest <PATH>] [--json]
 *   node tools/oracle/callgraph/audit-va-trace-ast.mjs --mode check --emit-allowlist | --emit-harness-pins
 *     (prints candidate allowlist entries / the current harness pins for review; never writes a file)
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import { builtinModules, createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const DEFAULT_REPO_ROOT = path.resolve(__dirname, '..', '..', '..')
const VA_TRACE_DEF_REL = 'src/server/va-trace-113c.ts'
const KERN_PREFIX = 'src/server/'

/**
 * SHA-256 of `src/server/va-trace-113c.ts` (CRLF normalised to LF). Any edit to that file must be
 * reviewed and this digest updated in the same change; the gate fails closed otherwise.
 */
const VA_TRACE_DEF_SHA256 = 'aa602a9dd4920f2d4b46dc0f113f8cbaa8b44c862e1d125a9fe60c595a68698d'
const VA_TRACE_STEM_RE = /^va-trace-113c(?:\.|$)/i

const DONE_STATUSES = new Set(['ported', 'diff-verified'])
const HIT_FN_NAMES = new Set(['hitD2CommonVa113c', 'hitD2GameVa113c'])
const LIFECYCLE_FN_NAMES = new Set(['beginVaTrace113c', 'endVaTrace113c', 'isVaTraceActive113c'])
const EXPECTED_VA_TRACE_EXPORTS = new Set([
  'beginVaTrace113c',
  'endVaTrace113c',
  'isVaTraceActive113c',
  'hitD2GameVa113c',
  'hitD2CommonVa113c',
])

const HEX_VA_LITERAL_RE = /^0x[0-9A-Fa-f]{8}$/
const DLL_VA_TEXT_RE = /0x6F[CD][0-9A-Fa-f]{5}/i
const VA_TRACE_SPEC_RE = /va-trace-113c/i
const HIT_STMT_RE = /^\s*hitD2(?:Common|Game)Va113c\(0x[0-9A-Fa-f]{8}\);?\s*$/

const JS_TS_EXTS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'])
const RESOLVE_EXTS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.d.ts', '.d.mts', '.d.cts']
const JS_TO_TS_EXT = { '.js': ['.ts', '.tsx'], '.jsx': ['.tsx'], '.mjs': ['.mts'], '.cjs': ['.cts'] }

/** Identifier / property names that reach dynamic code evaluation. */
const DYNAMIC_EVAL_NAMES = new Set([
  'eval',
  'Function',
  'constructor',
  'runInThisContext',
  'runInNewContext',
  'runInContext',
  'compileFunction',
])
/** Identifier / property names that reach dynamic module loading. */
const DYNAMIC_LOAD_NAMES = new Set([
  'createRequire',
  'getBuiltinModule',
  'mainModule',
  'dlopen',
  '_linkedBinding',
  'ssrLoadModule',
  'ssrFixStacktrace',
  'createRunnableDevEnvironment',
  'moduleRunner',
])
/** Builtin modules that expose a loader, evaluator, test-mocking, SEA, or runtime flag hook. */
const BANNED_BUILTIN_MODULES = new Set(['module', 'vm', 'inspector', 'repl', 'v8', 'test', 'sea'])
/** Explicit allowlist of `node:`-scheme-only builtins permitted outside `BANNED_BUILTIN_MODULES`. */
const ALLOWED_NODE_SCHEME_ONLY_BUILTINS = new Set(['node:sqlite'])
/** Third-party dynamic loader / transpiler packages forbidden even when listed in devDependencies. */
const BANNED_LOADER_PACKAGES = new Set([
  'tsx',
  'vite',
  '@vitest/coverage-v8',
  'esbuild',
  'rollup',
  'ts-node',
  '@swc/core',
  'jiti',
  'sucrase',
  'babel-register',
  '@babel/register',
  '@babel/core',
])
/** Vitest `vi` APIs that replace modules or hoist mocks at load time. */
const BANNED_VITEST_MOCK_METHODS = new Set([
  'mock',
  'doMock',
  'unmock',
  'doUnmock',
  'importActual',
  'importMock',
  'hoisted',
  'resetModules',
  'dynamicImportSettled',
])
const VITEST_STUB_GLOBAL_METHOD = 'stubGlobal'
/** Vitest `vi` APIs explicitly permitted in non-K6 tests (everything else on `vi` is rejected). */
const ALLOWED_VITEST_VI_METHODS = new Set([
  'fn',
  'spyOn',
  'mocked',
  'setConfig',
  'useFakeTimers',
  'useRealTimers',
  'setSystemTime',
  'getMockedSystemTime',
  'getRealSystemTime',
  'advanceTimersByTime',
  'advanceTimersByTimeAsync',
  'advanceTimersToNextTimer',
  'advanceTimersToNextTimerAsync',
  'runAllTimers',
  'runAllTimersAsync',
  'runOnlyPendingTimers',
  'runOnlyPendingTimersAsync',
  'clearAllTimers',
  'getTimerCount',
  'clearAllMocks',
  'restoreAllMocks',
  'resetAllMocks',
  'unstubAllGlobals',
  'unstubAllEnvs',
  'isMockFunction',
  'waitFor',
  'waitUntil',
])
/** Vitest `expect` mutator APIs that can globally override matchers or equality checks. */
const BANNED_VITEST_EXPECT_METHODS = new Set(['extend', 'addEqualityTesters', 'addSnapshotSerializer'])
/** Vitest mock-builder chain methods that return the underlying mock function itself. */
const VITEST_MOCK_CHAIN_METHODS = new Set([
  'mockImplementation',
  'mockImplementationOnce',
  'mockReturnValue',
  'mockReturnValueOnce',
  'mockResolvedValue',
  'mockResolvedValueOnce',
  'mockRejectedValue',
  'mockRejectedValueOnce',
  'mockName',
  'mockClear',
  'mockReset',
  'mockRestore',
])
/** Names that always denote the global object (or, for `process`, a host object exposing loaders). */
const STRICT_GLOBAL_NAMES = new Set(['globalThis', 'global', 'process'])
/** Names that denote a global/host object unless the file declares a binding of that name. */
const AMBIENT_GLOBAL_NAMES = new Set(['window', 'self', 'frames', 'top', 'parent', 'module'])
/** Names that reach a builtin prototype (the trace module relies on Set / Number / String builtins). */
const PROTOTYPE_NAMES = new Set([
  'prototype',
  '__proto__',
  'getPrototypeOf',
  'setPrototypeOf',
  '__defineGetter__',
  '__defineSetter__',
])
const DEFINE_PROPERTY_NAMES = new Set(['defineProperty', 'defineProperties'])
const OBJECT_MUTATOR_NAMES = new Set([
  'defineProperty',
  'defineProperties',
  'assign',
  'setPrototypeOf',
  'set',
  '__defineGetter__',
  '__defineSetter__',
])
/** Builtin global constructors/namespaces whose static properties must never be mutated (e.g. `JSON.parse = ...`). */
const IMMUTABLE_BUILTIN_OBJECTS = new Set([
  'Set',
  'Map',
  'WeakMap',
  'WeakSet',
  'Object',
  'Array',
  'Number',
  'String',
  'Symbol',
  'Boolean',
  'BigInt',
  'Reflect',
  'Proxy',
  'JSON',
  'Math',
  'Function',
  'Promise',
  'Error',
  'RegExp',
  'Date',
  'Uint8Array',
  'Uint32Array',
  'Int8Array',
  'Int16Array',
  'Uint16Array',
  'Int32Array',
  'Float32Array',
  'Float64Array',
  'BigInt64Array',
  'BigUint64Array',
  'Uint8ClampedArray',
  'ArrayBuffer',
  'SharedArrayBuffer',
  'DataView',
  'Buffer',
  'URL',
])
/** Builtin global bindings that must never be reassigned or redefined on the global object. */
const BUILTIN_GLOBAL_NAMES = new Set([
  ...IMMUTABLE_BUILTIN_OBJECTS,
  'parseInt',
  'parseFloat',
  'globalThis',
])
/** Self-referential global properties that return the global/process object itself when read off a global object. */
const GLOBAL_SELF_PROPS = new Set(['globalThis', 'global', 'process', 'self', 'window', 'frames', 'top', 'parent'])
/** Builtins that may be passed as pure value coercion callbacks (`.map(Number)`, `.filter(Boolean)`). */
const PRIMITIVE_COERCION_BUILTINS = new Set(['Number', 'String', 'Boolean'])
/** Error classes permitted in Vitest `expect(...).toThrow(ErrorClass)` matchers. */
const ERROR_BUILTIN_NAMES = new Set([
  'Error',
  'TypeError',
  'RangeError',
  'SyntaxError',
  'ReferenceError',
  'EvalError',
  'URIError',
  'AggregateError',
])
/** Namespace builtins that are never valid constructor arguments for `toBeInstanceOf` / `expect.any`. */
const NON_CTOR_NAMESPACE_BUILTINS = new Set(['JSON', 'Math', 'Reflect', 'Object', 'Atomics', 'Intl'])
const ALLOWED_IMPORT_META_MEMBERS = new Set(['url', 'dirname', 'filename', 'env'])

/**
 * Top-level directories that are local, git-ignored outputs (build products, scratch space, vendored
 * references). They are not walked as roots; a file inside them is still audited as soon as audited
 * code imports it.
 */
const UNWALKED_TOP_LEVEL_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'dist-game',
  'dist-acts',
  '.tmp',
  'scratch',
  'proof',
  'bugs',
  'reference',
  '.agents',
  '.worktrees',
  // Data-only asset trees (served or read as bytes, never imported as modules).
  'public',
  'samples',
])
/** Trees whose files may import the trace lifecycle functions (never the hit functions). */
const HARNESS_PREFIXES = ['tests/', 'showcase/', 'tools/']
const BUNDLER_CONFIG_RE = /^(?:vite|vitest)\.(?:config|workspace)\.[cm]?[jt]sx?$/
const VITEST_CONFIG_RE = /^vitest\.(?:config|workspace)\.[cm]?[jt]sx?$/
const VITEST_WORKSPACE_OR_PROJECTS_RE = /^vitest\.(?:workspace|projects)\..+$/i
const ANY_VITEST_CONFIG_RE = /^vitest\.config\..+$/i
const ANY_VITE_CONFIG_RE = /^vite\.config\..+$/i
/** Bundler/test-runner config members that can remap, inject, or rewrite modules. */
const MODULE_REMAP_MEMBERS = new Set([
  'alias',
  'resolveId',
  'load',
  'transform',
  'resolveDynamicImport',
  'define',
  'esbuild',
  'oxc',
  'banner',
  'inject',
  'resolve',
])
const SETUP_FILES_MEMBERS = new Set(['setupFiles', 'globalSetup'])
/** Additional test-runner config keys forbidden in `vitest.config.*` (loader hooks, custom pools/envs, env overrides). */
const VITEST_FORBIDDEN_MEMBERS = new Set([
  'plugins',
  'execArgv',
  'poolOptions',
  'runner',
  'sequencer',
  'customPool',
  'deps',
  'env',
  'workspace',
  'projects',
  'browser',
  'typecheck',
  'benchmark',
  'environmentMatchGlobs',
])
const ALLOWED_VITEST_ENVIRONMENTS = new Set(['node', 'jsdom', 'happy-dom', 'edge-runtime'])
const ALLOWED_VITEST_POOLS = new Set(['threads', 'forks', 'vmThreads', 'vmForks'])
const TSCONFIG_RE = /^[jt]sconfig(?:\..+)?\.json$/
const LOCAL_DEP_SPEC_RE = /^(?:file|link|workspace|portal):/
const ALLOWLIST_REL = 'tools/oracle/callgraph/va-trace-gate-allowlist.json'
const HARNESS_PINS_REL = 'tools/oracle/callgraph/va-trace-harness-pins.json'
const CAPABILITY_ISOLATED_CATEGORIES = new Set(['DYNAMIC_IMPORT', 'DYNAMIC_EVAL'])
const PINNED_K6_RUNNER_FILES = [
  'vite.config.ts',
  'vitest.config.ts',
  'tests/setup-data-registry.ts',
  'tools/lib/node-map-loader.ts',
  'tools/oracle/k6/k6-replay.ts',
  'tools/oracle/k6-s2/k6-s2-replay.ts',
  'tools/oracle/k6-s3/k6-s3-replay.ts',
  'tools/oracle/k6/k6-runtime-exec-exemptions.ts',
  'tools/oracle/kern-replay/replay-113c.ts',
  'tools/oracle/kern-replay/gap-report.ts',
  'tools/oracle/kern-replay/import-graph.ts',
  'tools/oracle/kern-replay/report.ts',
  'tools/oracle/lib/trace-diff.ts',
  'tools/oracle/k6-showcase-server.ts',
  'tools/oracle/showcase-common.ts',
  'tests/oracle/k6/replay-k6-wave1.test.ts',
  'tests/oracle/k6/k6-showcase.test.ts',
  'tests/oracle/k6/k6-scenario-coverage-registry.test.ts',
  'tests/oracle/k6/va-trace-instrumentation.test.ts',
  'tests/oracle/k6-s2/replay-k6-wave4-scenarios.test.ts',
  'tests/oracle/k6-s2c/replay-k6-s2c-scenarios.test.ts',
  'tests/oracle/k6-s3/replay-k6-wave9-scenarios.test.ts',
  'tests/oracle/k6-s4/replay-k6-s4-scenarios.test.ts',
  'tests/oracle/milestone-scope-gates.test.ts',
]
const NODE_BUILTIN_MODULES = new Set(builtinModules.filter((name) => !name.startsWith('_')))

/**
 * Reflective / meta-object names rejected across ALL audited files (default-deny; existing
 * legitimate statements are pinned by exact content hash in the allowlist file).
 */
const UNIVERSAL_META_NAMES = new Set([
  'Reflect',
  'Proxy',
  '__proto__',
  'getPrototypeOf',
  'setPrototypeOf',
  'getOwnPropertyDescriptor',
  'getOwnPropertyDescriptors',
  'getOwnPropertyNames',
  'getOwnPropertySymbols',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
])
/** Additional reflective / descriptor names rejected outright inside the kernel. */
const KERNEL_ONLY_META_NAMES = new Set(['prototype', 'defineProperty', 'defineProperties'])
/** Static strings that name a guarded member; passing one as a call argument is reflection by name. */
const GUARDED_KEY_STRINGS = new Set([
  'constructor',
  'prototype',
  '__proto__',
  'eval',
  'Function',
  'require',
  'createRequire',
  'getBuiltinModule',
  '_linkedBinding',
  'hitD2CommonVa113c',
  'hitD2GameVa113c',
])
/** Free identifiers that are plain values, not objects. */
const PLAIN_GLOBAL_VALUES = new Set(['undefined', 'NaN', 'Infinity'])
/** Standard global bindings; a kernel file may not declare a local binding with one of these names. */
const STANDARD_GLOBAL_NAMES = new Set([
  'Object', 'Function', 'Array', 'Number', 'String', 'Boolean', 'Symbol', 'BigInt', 'Math', 'JSON', 'Reflect',
  'Proxy', 'Promise', 'Set', 'Map', 'WeakMap', 'WeakSet', 'WeakRef', 'FinalizationRegistry', 'Date', 'RegExp',
  'Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'EvalError', 'URIError', 'AggregateError',
  'ArrayBuffer', 'SharedArrayBuffer', 'DataView', 'Atomics', 'Intl', 'Iterator', 'Int8Array', 'Uint8Array',
  'Uint8ClampedArray', 'Int16Array', 'Uint16Array', 'Int32Array', 'Uint32Array', 'Float32Array', 'Float64Array',
  'BigInt64Array', 'BigUint64Array', 'globalThis', 'eval', 'parseInt', 'parseFloat', 'isNaN', 'isFinite',
  'undefined', 'NaN', 'Infinity', 'console', 'structuredClone', 'queueMicrotask', 'setTimeout', 'setInterval',
])

function parseCliArgs(argv) {
  const opts = {
    mode: null,
    repoRoot: DEFAULT_REPO_ROOT,
    manifestPath: null,
    auditRoot: null,
    auditFiles: [],
    json: false,
    emit: null,
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--mode') {
      opts.mode = argv[++i]
    } else if (a === '--check') {
      opts.mode = 'check'
    } else if (a === '--apply') {
      opts.mode = 'apply'
    } else if (a === '--repo-root') {
      opts.repoRoot = path.resolve(argv[++i])
    } else if (a === '--manifest') {
      opts.manifestPath = path.resolve(argv[++i])
    } else if (a === '--audit-root') {
      opts.auditRoot = path.resolve(argv[++i])
    } else if (a === '--audit-file') {
      opts.auditFiles.push(argv[++i])
    } else if (a === '--json') {
      opts.json = true
    } else if (a === '--emit-allowlist' || a === '--emit-harness-pins') {
      opts.emit = a.slice(7)
    } else {
      throw new Error(`Unknown argument: ${a}`)
    }
  }
  if (!opts.mode) {
    opts.mode = opts.auditRoot || opts.auditFiles.length > 0 ? 'audit' : 'check'
  }
  if (!['check', 'apply', 'audit'].includes(opts.mode)) {
    throw new Error(`Invalid --mode: ${opts.mode}`)
  }
  if (opts.mode !== 'audit' && (opts.auditRoot || opts.auditFiles.length > 0)) {
    throw new Error(`--audit-root / --audit-file cannot narrow --mode ${opts.mode}; the full tree is always audited`)
  }
  if (opts.mode === 'audit' && !opts.auditRoot && opts.auditFiles.length === 0) {
    throw new Error('--mode audit requires --audit-root and/or --audit-file')
  }
  return opts
}

function loadTypeScript(repoRoot) {
  try {
    const req = createRequire(import.meta.url)
    return req('typescript')
  } catch {
    const req = createRequire(path.join(repoRoot, 'package.json'))
    return req('typescript')
  }
}

function toPosix(p) {
  return p.replace(/\\/g, '/')
}

function relPosix(base, abs) {
  return toPosix(path.relative(base, abs))
}

function isSourceFileName(name) {
  // Declaration files are included on purpose: a loader executes `./x.d.ts` like any other module.
  const ext = path.extname(name).toLowerCase()
  return JS_TS_EXTS.has(ext)
}

/**
 * Recursively collect every loadable source file under `dir`.
 * `onEntry(absPath, dirent)` sees every directory entry (any extension) so callers can reject
 * symlinks, nested `node_modules`, and shadow modules.
 */
function collectSourceFiles(dir, out = [], onEntry = null) {
  if (!fs.existsSync(dir)) return out
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === '.git') continue
    const abs = path.join(dir, ent.name)
    if (onEntry) onEntry(abs, ent)
    if (ent.isSymbolicLink() || ent.name === 'node_modules') continue
    if (ent.isDirectory()) {
      collectSourceFiles(abs, out, onEntry)
    } else if (ent.isFile() && isSourceFileName(ent.name)) {
      out.push(abs)
    }
  }
  return out
}

function scriptKindForFile(ts, filePath) {
  const ext = path.extname(filePath).toLowerCase()
  if (ext === '.tsx') return ts.ScriptKind.TSX
  if (ext === '.jsx') return ts.ScriptKind.JSX
  if (ext === '.js' || ext === '.mjs' || ext === '.cjs') return ts.ScriptKind.JS
  return ts.ScriptKind.TS
}

function sha256Normalized(text) {
  return crypto.createHash('sha256').update(text.replace(/\r\n/g, '\n'), 'utf8').digest('hex')
}

function isInsideDir(baseAbs, abs) {
  const rel = path.relative(baseAbs, abs)
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

/** Existing on-disk candidates a TS/JS loader could pick for a relative specifier. */
const regularFileMemo = new Map()
function isRegularFile(abs) {
  let hit = regularFileMemo.get(abs)
  if (hit === undefined) {
    try {
      hit = fs.statSync(abs).isFile()
    } catch {
      hit = false
    }
    regularFileMemo.set(abs, hit)
  }
  return hit
}

const resolveMemo = new Map()
function resolveRelativeSpecifier(importerAbs, spec) {
  const base = path.resolve(path.dirname(importerAbs), spec)
  let found = resolveMemo.get(base)
  if (found) return found
  found = []
  resolveMemo.set(base, found)
  const ext = path.extname(base).toLowerCase()
  if (JS_TS_EXTS.has(ext) && isRegularFile(base)) {
    // An explicit, existing source extension is what every loader picks.
    found.push(base)
    return found
  }
  const candidates = []
  for (const e of RESOLVE_EXTS) {
    candidates.push(base + e)
    candidates.push(path.join(base, 'index' + e))
  }
  if (JS_TO_TS_EXT[ext]) {
    for (const alt of JS_TO_TS_EXT[ext]) candidates.push(base.slice(0, -ext.length) + alt)
  }
  for (const c of candidates) {
    if (isSourceFileName(path.basename(c)) && isRegularFile(c)) found.push(c)
  }
  return found
}

function isCanonicalHitStatement(ts, sf, stmt) {
  if (!ts.isExpressionStatement(stmt)) return false
  const expr = stmt.expression
  if (!ts.isCallExpression(expr) || expr.questionDotToken) return false
  if (!ts.isIdentifier(expr.expression) || !HIT_FN_NAMES.has(expr.expression.text)) return false
  if (expr.arguments.length !== 1) return false
  const arg = expr.arguments[0]
  return ts.isNumericLiteral(arg) && HEX_VA_LITERAL_RE.test(arg.getText(sf))
}

function loadManifestBindings(manifestPath) {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  const byFile = new Map() // kernFile -> Map(tsSymbol -> Array<{ module, vaNum, vaHex }>)
  const byModVa = new Map() // `${module}:${vaNum}` -> { module, vaNum, vaHex, kernFile, tsSymbol }
  let expectedBoundVas = 0

  for (const fn of manifest.functions || []) {
    if (!DONE_STATUSES.has(fn.status)) continue
    if (!fn.kernFile || !fn.tsSymbol) continue
    if (fn.kernFile === 'src/server/va-trace-113c.ts') continue

    const kernFile = toPosix(fn.kernFile)
    const vaNum = Number.parseInt(fn.va, 16) >>> 0
    const vaHex = '0x' + vaNum.toString(16).toUpperCase().padStart(8, '0')
    const entry = { module: fn.module, vaNum, vaHex, kernFile, tsSymbol: fn.tsSymbol }

    let symMap = byFile.get(kernFile)
    if (!symMap) {
      symMap = new Map()
      byFile.set(kernFile, symMap)
    }
    let list = symMap.get(fn.tsSymbol)
    if (!list) {
      list = []
      symMap.set(fn.tsSymbol, list)
    }
    list.push(entry)
    byModVa.set(`${fn.module}:${vaNum}`, entry)
    expectedBoundVas++
  }

  let expectedBoundSymbols = 0
  for (const symMap of byFile.values()) {
    for (const list of symMap.values()) {
      list.sort((a, b) => (a.module < b.module ? -1 : a.module > b.module ? 1 : a.vaNum - b.vaNum))
      expectedBoundSymbols++
    }
  }

  return { byFile, byModVa, expectedBoundSymbols, expectedBoundVas }
}

function detectStyle(src) {
  let ext = '.ts'
  const impMatch = src.match(/from\s+['"](\.[^'"]+)['"]/)
  if (impMatch) {
    if (impMatch[1].endsWith('.ts')) ext = '.ts'
    else if (impMatch[1].endsWith('.js')) ext = '.js'
    else ext = ''
  }
  const semi = /from\s+['"][^'"]+['"];/.test(src) ? ';' : ''
  return { ext, semi }
}

/**
 * Pass 1: compute idempotent leading hitD2*Va113c edits & va-trace import edits on an already-parsed SourceFile.
 */
function runPass1OnFile(ts, sf, orig, absFile, relFile, kernDir, symMap) {
  const edits = []
  const neededHelpers = new Set()
  const topDecls = new Map()
  let lastImportEnd = 0
  let existingVaTraceImport = null

  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st)) {
      lastImportEnd = st.getEnd()
      const spec = st.moduleSpecifier.getText(sf).slice(1, -1)
      if (
        spec.endsWith('/va-trace-113c') ||
        spec.endsWith('/va-trace-113c.ts') ||
        spec.endsWith('/va-trace-113c.js') ||
        spec === './va-trace-113c' ||
        spec === './va-trace-113c.ts' ||
        spec === './va-trace-113c.js'
      ) {
        existingVaTraceImport = st
      }
    } else if (ts.isFunctionDeclaration(st) && st.name && st.body) {
      topDecls.set(st.name.text, { kind: 'fn', node: st, body: st.body })
    } else if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) {
        if (ts.isIdentifier(d.name) && d.initializer) {
          if (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer)) {
            topDecls.set(d.name.text, { kind: 'arrow', node: d.initializer, body: d.initializer.body })
          } else if (ts.isIdentifier(d.initializer)) {
            topDecls.set(d.name.text, { kind: 'alias', declStmt: st, decl: d, targetIdent: d.initializer.text })
          }
        }
      }
    }
  }

  for (const sym of symMap.keys()) {
    if (!topDecls.has(sym)) {
      return {
        missingSymbol: sym,
        nextText: orig,
        changed: false,
      }
    }
  }

  const { ext, semi } = detectStyle(orig)

  for (const [sym, info] of topDecls.entries()) {
    const entries = symMap.get(sym) || []
    for (const e of entries) {
      neededHelpers.add(e.module === 'D2Common' ? 'hitD2CommonVa113c' : 'hitD2GameVa113c')
    }

    const hitCalls = entries.map((e) => {
      const fnName = e.module === 'D2Common' ? 'hitD2CommonVa113c' : 'hitD2GameVa113c'
      return `${fnName}(${e.vaHex})${semi}`
    })

    if (info.kind === 'alias') {
      if (entries.length === 0) continue
      const isExported =
        info.declStmt.modifiers && info.declStmt.modifiers.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
      if (info.declStmt.declarationList.declarations.length !== 1) {
        throw new Error(`Multi-declarator alias not supported for ${sym} in ${relFile}`)
      }
      const prefix = isExported ? 'export ' : ''
      const replacement = `${prefix}function ${sym}(...args: Parameters<typeof ${info.targetIdent}>): ReturnType<typeof ${info.targetIdent}> {\n  ${hitCalls.join('\n  ')}\n  return ${info.targetIdent}(...args)${semi}\n}`
      edits.push({ start: info.declStmt.getStart(sf), end: info.declStmt.getEnd(), text: replacement })
      continue
    }

    const body = info.body
    if (!ts.isBlock(body)) {
      if (entries.length === 0) continue
      const exprText = body.getText(sf)
      const replacement = `{\n  ${hitCalls.join('\n  ')}\n  return ${exprText}${semi}\n}`
      edits.push({ start: body.getStart(sf), end: body.getEnd(), text: replacement })
      continue
    }

    const openBracePos = body.getStart(sf)
    const closeBracePos = body.getEnd() - 1
    const innerRaw = orig.slice(openBracePos + 1, closeBracePos)
    let innerLines = innerRaw.split('\n')

    // AST truth: the canonical-form hit statements that lead the body, wherever comments or
    // same-line layout put them.
    const leadingHitStmts = []
    for (const s of body.statements) {
      if (!isCanonicalHitStatement(ts, sf, s)) break
      leadingHitStmts.push(s)
    }

    let indent = '  '
    for (const ln of innerLines) {
      const m = ln.match(/^(\s+)\S/)
      if (m) {
        indent = m[1]
        break
      }
    }

    let idx = 0
    let hadNewlineAfterBrace = innerLines.length > 1
    if (hadNewlineAfterBrace && innerLines[0].trim() === '') {
      idx = 1
    }
    let strippedCount = 0
    while (idx < innerLines.length && HIT_STMT_RE.test(innerLines[idx])) {
      idx++
      strippedCount++
    }

    if (strippedCount !== leadingHitStmts.length) {
      // The line scan disagrees with the AST (comment before the hit, hit sharing a line, or a
      // hit-looking line inside a comment). Cut exactly the AST statements and re-derive the layout.
      const base = openBracePos + 1
      let work = innerRaw
      for (let i = leadingHitStmts.length - 1; i >= 0; i--) {
        const a = leadingHitStmts[i].getStart(sf) - base
        const b = leadingHitStmts[i].getEnd() - base
        const lineStart = work.lastIndexOf('\n', a - 1) + 1
        const nl = work.indexOf('\n', b)
        const lineEnd = nl === -1 ? work.length : nl
        const aloneOnLine = work.slice(lineStart, a).trim() === '' && work.slice(b, lineEnd).trim() === ''
        if (aloneOnLine && lineStart > 0 && nl !== -1) {
          work = work.slice(0, lineStart) + work.slice(nl + 1)
        } else {
          work = work.slice(0, a) + work.slice(b).replace(/^[ \t]+/, '')
        }
      }
      innerLines = work.split('\n')
      hadNewlineAfterBrace = innerLines.length > 1
      idx = hadNewlineAfterBrace && innerLines[0].trim() === '' ? 1 : 0
      strippedCount = leadingHitStmts.length
    }

    if (entries.length === 0 && strippedCount === 0) {
      continue
    }

    const remainingLines = innerLines.slice(idx)
    let newInner
    if (entries.length === 0) {
      newInner = (hadNewlineAfterBrace ? '\n' : '') + remainingLines.join('\n')
    } else {
      const hitBlock = hitCalls.map((c) => `${indent}${c}`).join('\n')
      if (remainingLines.length === 0 || (remainingLines.length === 1 && remainingLines[0].trim() === '')) {
        const closingIndentMatch = (remainingLines[0] || '').match(/^(\s*)$/)
        const closingIndent = closingIndentMatch ? closingIndentMatch[1] : ''
        newInner = `\n${hitBlock}\n${closingIndent}`
      } else if (!hadNewlineAfterBrace) {
        newInner = `\n${hitBlock}\n${indent}${remainingLines.join('\n').trim()}\n`
      } else {
        newInner = `\n${hitBlock}\n${remainingLines.join('\n')}`
      }
    }

    if (newInner !== innerRaw) {
      edits.push({ start: openBracePos + 1, end: closeBracePos, text: newInner })
    }
  }

  const relToTraceRaw = relPosix(path.dirname(absFile), path.join(kernDir, 'va-trace-113c'))
  const relSpec = (relToTraceRaw.startsWith('.') ? relToTraceRaw : './' + relToTraceRaw) + ext
  const helperNames = [...neededHelpers].sort()
  const desiredImportLine =
    helperNames.length > 0 ? `import { ${helperNames.join(', ')} } from '${relSpec}'${semi}` : ''

  if (existingVaTraceImport) {
    const curImportText = existingVaTraceImport.getText(sf)
    if (helperNames.length === 0) {
      let endPos = existingVaTraceImport.getEnd()
      if (orig[endPos] === '\r') endPos++
      if (orig[endPos] === '\n') endPos++
      edits.push({ start: existingVaTraceImport.getStart(sf), end: endPos, text: '' })
    } else if (curImportText !== desiredImportLine) {
      edits.push({
        start: existingVaTraceImport.getStart(sf),
        end: existingVaTraceImport.getEnd(),
        text: desiredImportLine,
      })
    }
  } else if (helperNames.length > 0) {
    if (lastImportEnd > 0) {
      edits.push({ start: lastImportEnd, end: lastImportEnd, text: `\n${desiredImportLine}` })
    } else {
      edits.push({ start: 0, end: 0, text: `${desiredImportLine}\n` })
    }
  }

  if (edits.length === 0) {
    return { missingSymbol: null, nextText: orig, changed: false }
  }

  edits.sort((a, b) => b.start - a.start)
  let nextText = orig
  for (const e of edits) {
    nextText = nextText.slice(0, e.start) + e.text + nextText.slice(e.end)
  }
  return { missingSymbol: null, nextText, changed: nextText !== orig }
}

function posOf(sf, node) {
  const lc = sf.getLineAndCharacterOfPosition(node.getStart(sf))
  return { line: lc.line + 1, col: lc.character + 1 }
}

function unwrapParensAndCasts(ts, expr) {
  let cur = expr
  let unwrappedParen = false
  while (cur) {
    if (ts.isParenthesizedExpression(cur)) {
      unwrappedParen = true
      cur = cur.expression
    } else if (
      ts.isAsExpression(cur) ||
      ts.isSatisfiesExpression(cur) ||
      ts.isTypeAssertionExpression(cur) ||
      ts.isNonNullExpression(cur)
    ) {
      cur = cur.expression
    } else {
      break
    }
  }
  return { expr: cur, unwrappedParen }
}

function tryEvalStaticString(ts, expr, constStrings, depth = 0) {
  if (!expr || depth > 16) return null
  const { expr: e } = unwrapParensAndCasts(ts, expr)
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) {
    return e.text
  }
  if (ts.isTemplateExpression(e)) {
    let out = e.head.text
    for (const span of e.templateSpans) {
      const part = tryEvalStaticString(ts, span.expression, constStrings, depth + 1)
      if (part === null) return null
      out += part + span.literal.text
    }
    return out
  }
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const l = tryEvalStaticString(ts, e.left, constStrings, depth + 1)
    if (l === null) return null
    const r = tryEvalStaticString(ts, e.right, constStrings, depth + 1)
    if (r === null) return null
    return l + r
  }
  if (ts.isIdentifier(e) && constStrings.has(e.text)) {
    return constStrings.get(e.text)
  }
  if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression)) {
    const method = e.expression.name.text
    if (method === 'fromCharCode' && ts.isIdentifier(e.expression.expression) && e.expression.expression.text === 'String') {
      const codes = []
      for (const arg of e.arguments) {
        if (!ts.isNumericLiteral(arg)) return null
        codes.push(Number(arg.text))
      }
      return String.fromCharCode(...codes)
    }
    if (method === 'concat') {
      let base = tryEvalStaticString(ts, e.expression.expression, constStrings, depth + 1)
      if (base === null) return null
      for (const arg of e.arguments) {
        const part = tryEvalStaticString(ts, arg, constStrings, depth + 1)
        if (part === null) return null
        base += part
      }
      return base
    }
    if (method === 'join' && ts.isArrayLiteralExpression(e.expression.expression)) {
      const sep =
        e.arguments.length === 0 ? ',' : tryEvalStaticString(ts, e.arguments[0], constStrings, depth + 1)
      if (sep === null) return null
      const parts = []
      for (const el of e.expression.expression.elements) {
        const p = tryEvalStaticString(ts, el, constStrings, depth + 1)
        if (p === null) return null
        parts.push(p)
      }
      return parts.join(sep)
    }
  }
  return null
}

function getPropertyNameText(ts, propName, constStrings) {
  if (!propName) return null
  if (ts.isIdentifier(propName) || ts.isStringLiteral(propName) || ts.isNoSubstitutionTemplateLiteral(propName)) {
    return propName.text
  }
  if (ts.isComputedPropertyName(propName)) {
    return tryEvalStaticString(ts, propName.expression, constStrings)
  }
  return null
}

function collectSimpleConstStrings(ts, sf) {
  const counts = new Map()
  const rawNodes = new Map()
  function scan(node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const list = node.parent
      const isConst = Boolean(list && ts.isVariableDeclarationList(list) && (list.flags & ts.NodeFlags.Const))
      const name = node.name.text
      counts.set(name, (counts.get(name) || 0) + 1)
      if (isConst && node.initializer) {
        rawNodes.set(name, node.initializer)
      }
    }
    ts.forEachChild(node, scan)
  }
  scan(sf)

  const resolved = new Map()
  for (let pass = 0; pass < 4; pass++) {
    let progressed = false
    for (const [name, init] of rawNodes.entries()) {
      if (counts.get(name) !== 1 || resolved.has(name)) continue
      const val = tryEvalStaticString(ts, init, resolved)
      if (val !== null) {
        resolved.set(name, val)
        progressed = true
      }
    }
    if (!progressed) break
  }
  return resolved
}

/**
 * `src/server/va-trace-113c.ts` is accepted only when its content matches the pinned digest.
 * The export-shape messages below are diagnostics for a failed pin, not an independent rule set.
 */
function auditVaTraceDefinitionFile(ts, sf, relFile, addViolation) {
  const digest = sha256Normalized(sf.text)
  if (digest !== VA_TRACE_DEF_SHA256) {
    addViolation(
      relFile,
      sf,
      'VA_TRACE_TAMPER',
      '<top-level>',
      `va-trace-113c.ts content digest ${digest} does not match the pinned digest ${VA_TRACE_DEF_SHA256}`,
    )
  }

  const exportedFns = new Set()

  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) || ts.isImportEqualsDeclaration(st)) {
      addViolation(relFile, st, 'VA_TRACE_TAMPER', '<top-level>', 'va-trace-113c.ts must not contain imports')
    } else if (ts.isExportDeclaration(st) || ts.isExportAssignment(st)) {
      addViolation(relFile, st, 'VA_TRACE_TAMPER', '<top-level>', 'va-trace-113c.ts must not re-export or export default')
    } else {
      const hasExport = Boolean(st.modifiers && st.modifiers.some((m) => m.kind === ts.SyntaxKind.ExportKeyword))
      if (hasExport) {
        if (ts.isFunctionDeclaration(st) && st.name && st.body) {
          const name = st.name.text
          if (!EXPECTED_VA_TRACE_EXPORTS.has(name)) {
            addViolation(relFile, st, 'VA_TRACE_TAMPER', name, `Unexpected exported function '${name}' in va-trace-113c.ts`)
          } else if (exportedFns.has(name)) {
            addViolation(relFile, st, 'VA_TRACE_TAMPER', name, `Duplicate exported function '${name}' in va-trace-113c.ts`)
          } else {
            exportedFns.add(name)
          }
        } else {
          addViolation(relFile, st, 'VA_TRACE_TAMPER', '<top-level>', 'Unexpected non-function export in va-trace-113c.ts')
        }
      }
    }
  }

  for (const expected of EXPECTED_VA_TRACE_EXPORTS) {
    if (!exportedFns.has(expected)) {
      addViolation(relFile, sf, 'VA_TRACE_TAMPER', '<top-level>', `Missing required export '${expected}' in va-trace-113c.ts`)
    }
  }

}

function classifyFileRole(relFile) {
  if (relFile === VA_TRACE_DEF_REL) return 'va-trace-def'
  if (relFile.startsWith(KERN_PREFIX)) return 'd2kern'
  if (relFile.startsWith('tools/oracle/')) return 'tools-oracle'
  if (HARNESS_PREFIXES.some((prefix) => relFile.startsWith(prefix))) return 'harness'
  return 'other'
}

/** Roles that drive the trace (oracle tools, tests, showcase servers, other tooling). */
function isHarnessRole(role) {
  return role === 'tools-oracle' || role === 'harness'
}

function normalizeBuiltinSpecifier(spec) {
  const bare = spec.startsWith('node:') ? spec.slice(5) : spec
  const slash = bare.indexOf('/')
  return slash === -1 ? bare : bare.slice(0, slash)
}

function isRelativeSpecifier(spec) {
  return spec === '.' || spec === '..' || spec.startsWith('./') || spec.startsWith('../')
}

/**
 * True when `node` (typically an `ObjectLiteralExpression` or `ArrayLiteralExpression`) sits inside
 * an assignment destructuring LHS (regular assignment or `for..of` / `for..in` initializer), where
 * property keys are READS from the RHS rather than property definitions.
 */
function isInsideAssignmentDestructuringTarget(ts, node) {
  let cur = node
  while (cur && cur.parent) {
    const p = cur.parent
    if (
      ts.isParenthesizedExpression(p) ||
      ts.isNonNullExpression(p) ||
      ts.isAsExpression(p) ||
      ts.isSatisfiesExpression(p) ||
      ts.isTypeAssertionExpression(p) ||
      ts.isArrayLiteralExpression(p) ||
      ts.isObjectLiteralExpression(p) ||
      ts.isSpreadElement(p) ||
      ts.isSpreadAssignment(p) ||
      (ts.isPropertyAssignment(p) && p.initializer === cur)
    ) {
      cur = p
      continue
    }
    if (
      ts.isBinaryExpression(p) &&
      p.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      p.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
      p.left === cur
    ) {
      return true
    }
    if ((ts.isForOfStatement(p) || ts.isForInStatement(p)) && p.initializer === cur) {
      return true
    }
    return false
  }
  return false
}

/** True when `node` is the name of a member *definition* (not a read of that member). */
function isMemberDefinitionName(ts, node) {
  const p = node.parent
  if (!p || p.name !== node) return false
  if (ts.isPropertyAssignment(p)) {
    return !isInsideAssignmentDestructuringTarget(ts, p.parent)
  }
  return (
    ts.isMethodDeclaration(p) ||
    ts.isPropertyDeclaration(p) ||
    ts.isGetAccessorDeclaration(p) ||
    ts.isSetAccessorDeclaration(p) ||
    ts.isEnumMember(p) ||
    ts.isPropertySignature(p) ||
    ts.isMethodSignature(p)
  )
}

/** True when identifier `node` is evaluated as a value (not a member name or a declaration name). */
function isValueReference(ts, node) {
  const p = node.parent
  if (!p) return false
  if (ts.isPropertyAccessExpression(p) && p.name === node) return false
  if (ts.isQualifiedName(p)) return false
  if (isMemberDefinitionName(ts, node)) return false
  if (
    (ts.isVariableDeclaration(p) ||
      ts.isParameter(p) ||
      ts.isFunctionDeclaration(p) ||
      ts.isFunctionExpression(p) ||
      ts.isClassDeclaration(p) ||
      ts.isClassExpression(p) ||
      ts.isImportClause(p) ||
      ts.isNamespaceImport(p) ||
      ts.isImportSpecifier(p) ||
      ts.isImportEqualsDeclaration(p) ||
      ts.isModuleDeclaration(p) ||
      ts.isLabeledStatement(p) ||
      ts.isBreakStatement(p) ||
      ts.isContinueStatement(p) ||
      ts.isJsxAttribute(p)) &&
    p.name === node
  ) {
    return false
  }
  if (ts.isBindingElement(p) || ts.isImportSpecifier(p)) return false
  if ((ts.isBreakStatement(p) || ts.isContinueStatement(p)) && p.label === node) return false
  if (ts.isLabeledStatement(p) && p.label === node) return false
  if (ts.isExportSpecifier(p)) return p.propertyName ? p.propertyName === node : true
  return true
}

/**
 * Dynamic-code / dynamic-loader / global-object-flow audit shared by every audited role.
 * Returns the static relative module specifiers of the file so the caller can follow them.
 */
function auditDynamicCode(ts, sf, relFile, role, constStrings, addViolationRaw, env) {
  const relativeSpecifiers = []
  // Everything reported from here is a general code-shape rule (never a hit-API rule), so a reviewed,
  // content-pinned allowlist entry may accept an individual existing statement.
  const addViolation = (file, node, category, sym, detail) => addViolationRaw(file, node, category, sym, detail, true)
  const isKernel = role === 'd2kern'
  const isTestFile = /(?:\.test|\.spec)\.[cm]?[jt]sx?$/.test(relFile)
  const isProtectedK6Test =
    relFile.startsWith('tests/oracle/k6/') ||
    relFile.startsWith('tests/oracle/k6-') ||
    relFile === 'tests/oracle/milestone-scope-gates.test.ts'
  const baseName = path.posix.basename(relFile)
  const isBundlerConfig = BUNDLER_CONFIG_RE.test(baseName)
  const isVitestConfig = VITEST_CONFIG_RE.test(baseName)

  function staticMemberName(expr) {
    if (ts.isPropertyAccessExpression(expr)) return expr.name.text
    if (ts.isElementAccessExpression(expr)) return tryEvalStaticString(ts, expr.argumentExpression, constStrings)
    return null
  }

  function isBoundFunctionCall(raw) {
    const { expr } = unwrapParensAndCasts(ts, raw)
    if (!expr || !ts.isCallExpression(expr)) return false
    const callee = unwrapParensAndCasts(ts, expr.expression).expr
    if (!callee || (!ts.isPropertyAccessExpression(callee) && !ts.isElementAccessExpression(callee))) return false
    return staticMemberName(callee) === 'bind'
  }

  function isNodeSqliteGetBuiltinCallExpr(expr, checkShadow = true) {
    if (!expr || !ts.isCallExpression(expr) || expr.questionDotToken) return false
    const prop = expr.expression
    if (!ts.isPropertyAccessExpression(prop) || prop.questionDotToken) return false
    if (prop.name.text !== 'getBuiltinModule') return false
    if (!ts.isIdentifier(prop.expression) || prop.expression.text !== 'process') return false
    if (checkShadow && declaredNames.has('process')) return false
    if (expr.arguments.length !== 1) return false
    const arg = expr.arguments[0]
    if (!ts.isStringLiteral(arg)) return false
    return arg.text === 'node:sqlite'
  }

  function isSafeNodeSqliteBuiltinCall(identNode) {
    if (relFile !== 'realm-server/storage/sqlite-storage.ts') return false
    const prop = identNode.parent
    if (!prop || !ts.isPropertyAccessExpression(prop) || prop.name !== identNode || prop.questionDotToken) {
      return false
    }
    const call = prop.parent
    if (!call || !ts.isCallExpression(call) || call.expression !== prop) return false
    return isNodeSqliteGetBuiltinCallExpr(call, true)
  }

  function isVitestExpectImportSpecifier(n) {
    if (!ts.isImportSpecifier(n)) return false
    const imported = (n.propertyName ?? n.name).text
    if (imported !== 'expect' || n.name.text !== 'expect') return false
    const importDecl = n.parent?.parent?.parent
    return Boolean(
      importDecl &&
        ts.isImportDeclaration(importDecl) &&
        ts.isStringLiteral(importDecl.moduleSpecifier) &&
        importDecl.moduleSpecifier.text === 'vitest',
    )
  }

  function isNodeBuiltinSpecifier(spec) {
    const isNodeScheme = spec.startsWith('node:')
    const bare = isNodeScheme ? spec.slice(5) : spec
    const builtinRoot = normalizeBuiltinSpecifier(spec)
    return (
      NODE_BUILTIN_MODULES.has(bare) ||
      (isNodeScheme &&
        (NODE_BUILTIN_MODULES.has(builtinRoot) ||
          (ALLOWED_NODE_SCHEME_ONLY_BUILTINS.has(spec) && NODE_BUILTIN_MODULES.has(spec))))
    )
  }

  // Bindings declared anywhere in the file (used to disambiguate ambient locals, function-only names, `expect`, Node builtins, & vitest `vi`).
  const declaredNames = new Set()
  const declaredFnNames = new Set()
  const declaredVarLikeNames = new Set()
  const constIdentAliases = [] // Array<[lhsName, rhsName]> for tracking `const g = f`
  const deferredVarInits = [] // Array<[lhsName, initExpr]> checked for `vi.fn(...)` after collect()
  const vitestViNames = new Set()
  const vitestNsNames = new Set()
  const vitestExpectNames = new Set()
  const nodeBuiltinNamespaces = new Set()
  let expectShadowed = false
  let mentionsGlobalName = false
  ;(function collect(node) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const spec = node.moduleSpecifier.text
      if (spec === 'vitest' || spec.startsWith('vitest/')) {
        if (node.importClause?.name) {
          vitestNsNames.add(node.importClause.name.text)
        }
        const nb = node.importClause?.namedBindings
        if (nb && ts.isNamespaceImport(nb)) {
          vitestNsNames.add(nb.name.text)
        } else if (nb && ts.isNamedImports(nb)) {
          for (const el of nb.elements) {
            const imported = (el.propertyName ?? el.name).text
            if (imported === 'default') vitestNsNames.add(el.name.text)
            if (imported === 'vi' || imported === 'vitest') vitestViNames.add(el.name.text)
            if (imported === 'expect') vitestExpectNames.add(el.name.text)
          }
        }
      } else if (isNodeBuiltinSpecifier(spec)) {
        if (node.importClause?.name) {
          nodeBuiltinNamespaces.add(node.importClause.name.text)
        }
        const nb = node.importClause?.namedBindings
        if (nb && ts.isNamespaceImport(nb)) {
          nodeBuiltinNamespaces.add(nb.name.text)
        } else if (nb && ts.isNamedImports(nb)) {
          for (const el of nb.elements) {
            const imported = (el.propertyName ?? el.name).text
            if (imported === 'default') nodeBuiltinNamespaces.add(el.name.text)
          }
        }
      }
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      const spec = tryEvalStaticString(ts, node.moduleReference.expression, constStrings)
      if (spec !== null && isNodeBuiltinSpecifier(spec)) {
        nodeBuiltinNamespaces.add(node.name.text)
      }
    }
    if (ts.isFunctionDeclaration(node) && node.name && ts.isIdentifier(node.name)) {
      declaredFnNames.add(node.name.text)
    } else if (ts.isClassDeclaration(node) && node.name && ts.isIdentifier(node.name)) {
      declaredFnNames.add(node.name.text)
    } else if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer
    ) {
      const { expr: init } = unwrapParensAndCasts(ts, node.initializer)
      if (
        ts.isCallExpression(init) &&
        ts.isIdentifier(init.expression) &&
        init.expression.text === 'require' &&
        init.arguments.length >= 1
      ) {
        const reqSpec = tryEvalStaticString(ts, init.arguments[0], constStrings)
        if (reqSpec !== null && isNodeBuiltinSpecifier(reqSpec)) {
          nodeBuiltinNamespaces.add(node.name.text)
        }
      }
      if (isNodeSqliteGetBuiltinCallExpr(init, false)) {
        nodeBuiltinNamespaces.add(node.name.text)
      }
      if (
        ts.isArrowFunction(init) ||
        ts.isFunctionExpression(init) ||
        ts.isClassExpression(init) ||
        isBoundFunctionCall(init)
      ) {
        declaredFnNames.add(node.name.text)
      } else if (
        ts.isIdentifier(init) &&
        ts.isVariableDeclarationList(node.parent) &&
        (node.parent.flags & ts.NodeFlags.Const) !== 0
      ) {
        constIdentAliases.push([node.name.text, init.text])
      } else {
        deferredVarInits.push([node.name.text, init])
      }
    } else if (
      (ts.isVariableDeclaration(node) ||
        ts.isParameter(node) ||
        ts.isBindingElement(node) ||
        ts.isImportEqualsDeclaration(node) ||
        ts.isImportClause(node) ||
        ts.isNamespaceImport(node) ||
        ts.isImportSpecifier(node)) &&
      node.name &&
      ts.isIdentifier(node.name)
    ) {
      declaredVarLikeNames.add(node.name.text)
    }
    if (
      (ts.isVariableDeclaration(node) ||
        ts.isParameter(node) ||
        ts.isBindingElement(node) ||
        ts.isFunctionDeclaration(node) ||
        ts.isFunctionExpression(node) ||
        ts.isClassDeclaration(node) ||
        ts.isClassExpression(node) ||
        ts.isEnumDeclaration(node) ||
        ts.isModuleDeclaration(node) ||
        ts.isImportEqualsDeclaration(node) ||
        ts.isImportClause(node) ||
        ts.isNamespaceImport(node) ||
        ts.isImportSpecifier(node)) &&
      node.name &&
      ts.isIdentifier(node.name)
    ) {
      const nm = node.name.text
      declaredNames.add(nm)
      if (nm === 'expect' && !isVitestExpectImportSpecifier(node)) {
        expectShadowed = true
      }
      if (isKernel && STANDARD_GLOBAL_NAMES.has(nm)) {
        addViolation(relFile, node.name, 'META_ACCESS', '<top-level>', `Kernel code may not declare a binding named like the standard global '${nm}'`)
      }
    }
    if (ts.isIdentifier(node) && (STRICT_GLOBAL_NAMES.has(node.text) || AMBIENT_GLOBAL_NAMES.has(node.text))) {
      mentionsGlobalName = true
    }
    ts.forEachChild(node, collect)
  })(sf)
  if (!declaredNames.has('vi')) vitestViNames.add('vi')
  if (!declaredNames.has('vitest')) vitestViNames.add('vitest')
  if (!declaredNames.has('expect')) vitestExpectNames.add('expect')

  function isVitestNsExpr(raw) {
    const { expr: node } = unwrapParensAndCasts(ts, raw)
    return Boolean(node && ts.isIdentifier(node) && isValueReference(ts, node) && vitestNsNames.has(node.text))
  }

  function isVitestViExpr(raw) {
    const { expr: node } = unwrapParensAndCasts(ts, raw)
    if (!node) return false
    if (ts.isIdentifier(node)) return isValueReference(ts, node) && vitestViNames.has(node.text)
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const { expr: obj } = unwrapParensAndCasts(ts, node.expression)
      const m = staticMemberName(node)
      return ts.isIdentifier(obj) && vitestNsNames.has(obj.text) && (m === 'vi' || m === 'vitest')
    }
    return false
  }

  function isVitestExpectExpr(raw) {
    const { expr: node } = unwrapParensAndCasts(ts, raw)
    if (!node) return false
    if (ts.isIdentifier(node)) return isValueReference(ts, node) && vitestExpectNames.has(node.text)
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const { expr: obj } = unwrapParensAndCasts(ts, node.expression)
      return ts.isIdentifier(obj) && vitestNsNames.has(obj.text) && staticMemberName(node) === 'expect'
    }
    return false
  }

  function isVitestMockFnExpr(raw, depth = 0) {
    if (depth > 8) return false
    const { expr } = unwrapParensAndCasts(ts, raw)
    if (!expr) return false
    if (ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr)) {
      const m = staticMemberName(expr)
      return isVitestViExpr(expr.expression) && (m === 'fn' || m === 'spyOn' || m === 'mocked')
    }
    if (ts.isCallExpression(expr)) {
      const callee = unwrapParensAndCasts(ts, expr.expression).expr
      if (!callee || (!ts.isPropertyAccessExpression(callee) && !ts.isElementAccessExpression(callee))) return false
      const m = staticMemberName(callee)
      if (isVitestViExpr(callee.expression) && (m === 'fn' || m === 'spyOn' || m === 'mocked')) return true
      if (m !== null && VITEST_MOCK_CHAIN_METHODS.has(m)) {
        return isVitestMockFnExpr(callee.expression, depth + 1)
      }
    }
    return false
  }

  for (const [lhs, init] of deferredVarInits) {
    if (isVitestMockFnExpr(init)) {
      declaredFnNames.add(lhs)
    } else {
      declaredVarLikeNames.add(lhs)
    }
  }

  const declaredFnOnlyNames = new Set()
  for (const fnName of declaredFnNames) {
    if (!declaredVarLikeNames.has(fnName)) declaredFnOnlyNames.add(fnName)
  }
  while (true) {
    let progressed = false
    for (const [lhs, rhs] of constIdentAliases) {
      if (!declaredVarLikeNames.has(lhs) && declaredFnOnlyNames.has(rhs) && !declaredFnOnlyNames.has(lhs)) {
        declaredFnOnlyNames.add(lhs)
        progressed = true
      }
    }
    if (!progressed) break
  }

  // Track aliases of imported Node builtin module default/namespace objects (`const z = zlib`),
  // while respecting inner-scope local variables that shadow a module name (e.g. `const path = new DynamicPath()`).
  const nodeBuiltinAliases = new Map() // name -> Array<scope node>
  const nodeBuiltinShadowScopes = new Map() // name -> Array<scope node>
  if (nodeBuiltinNamespaces.size > 0) {
    ;(function scanShadows(node) {
      if (
        (ts.isVariableDeclaration(node) ||
          ts.isParameter(node) ||
          ts.isBindingElement(node) ||
          ts.isFunctionDeclaration(node) ||
          ts.isClassDeclaration(node)) &&
        node.name &&
        ts.isIdentifier(node.name) &&
        nodeBuiltinNamespaces.has(node.name.text)
      ) {
        let isAliasToBuiltin = false
        if (ts.isVariableDeclaration(node) && node.initializer) {
          const { expr: init } = unwrapParensAndCasts(ts, node.initializer)
          if (ts.isIdentifier(init) && nodeBuiltinNamespaces.has(init.text)) isAliasToBuiltin = true
          if (
            ts.isCallExpression(init) &&
            ts.isIdentifier(init.expression) &&
            init.expression.text === 'require' &&
            init.arguments.length >= 1
          ) {
            const reqSpec = tryEvalStaticString(ts, init.arguments[0], constStrings)
            if (reqSpec !== null && isNodeBuiltinSpecifier(reqSpec)) isAliasToBuiltin = true
          }
          if (isNodeSqliteGetBuiltinCallExpr(init, false)) isAliasToBuiltin = true
        }
        if (!isAliasToBuiltin) {
          const sc = ts.isParameter(node) ? node.parent : scopeOf(node)
          let list = nodeBuiltinShadowScopes.get(node.name.text)
          if (!list) nodeBuiltinShadowScopes.set(node.name.text, (list = []))
          if (!list.includes(sc)) list.push(sc)
        }
      }
      ts.forEachChild(node, scanShadows)
    })(sf)
    const isShadowedBuiltin = (idNode) => {
      const scopes = nodeBuiltinShadowScopes.get(idNode.text)
      return Boolean(scopes && scopes.some((s) => idNode.pos >= s.pos && idNode.end <= s.end))
    }
    const isNodeBuiltinIdent = (idNode) => {
      if (nodeBuiltinNamespaces.has(idNode.text) && !isShadowedBuiltin(idNode)) return true
      const aliasScopes = nodeBuiltinAliases.get(idNode.text)
      return Boolean(aliasScopes && aliasScopes.some((s) => idNode.pos >= s.pos && idNode.end <= s.end))
    }
    while (true) {
      let progressed = false
      ;(function scan(node) {
        if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
          const { expr: init } = unwrapParensAndCasts(ts, node.initializer)
          if (
            (ts.isIdentifier(init) && isNodeBuiltinIdent(init)) ||
            isNodeSqliteGetBuiltinCallExpr(init, true)
          ) {
            const sc = scopeOf(node)
            let scopes = nodeBuiltinAliases.get(node.name.text)
            if (!scopes) nodeBuiltinAliases.set(node.name.text, (scopes = []))
            if (!scopes.includes(sc)) {
              scopes.push(sc)
              progressed = true
            }
          }
        }
        if (
          ts.isBinaryExpression(node) &&
          node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          ts.isIdentifier(node.left)
        ) {
          const { expr: rhs } = unwrapParensAndCasts(ts, node.right)
          if (
            (ts.isIdentifier(rhs) && isNodeBuiltinIdent(rhs)) ||
            isNodeSqliteGetBuiltinCallExpr(rhs, true)
          ) {
            const sc = scopeOf(node)
            let scopes = nodeBuiltinAliases.get(node.left.text)
            if (!scopes) nodeBuiltinAliases.set(node.left.text, (scopes = []))
            if (!scopes.includes(sc)) {
              scopes.push(sc)
              progressed = true
            }
          }
        }
        ts.forEachChild(node, scan)
      })(sf)
      if (!progressed) break
    }
  }

  function isNodeBuiltinNamespaceExpr(raw) {
    const { expr: node } = unwrapParensAndCasts(ts, raw)
    if (!node) return false
    if (isNodeSqliteGetBuiltinCallExpr(node, true)) return true
    if (!ts.isIdentifier(node) || !isValueReference(ts, node)) return false
    if (nodeBuiltinNamespaces.has(node.text)) {
      const shadows = nodeBuiltinShadowScopes.get(node.text)
      if (!shadows || !shadows.some((s) => node.pos >= s.pos && node.end <= s.end)) return true
    }
    const aliasScopes = nodeBuiltinAliases.get(node.text)
    return Boolean(aliasScopes && aliasScopes.some((s) => node.pos >= s.pos && node.end <= s.end))
  }

  const isGlobalObjectName = (name) =>
    STRICT_GLOBAL_NAMES.has(name) || (AMBIENT_GLOBAL_NAMES.has(name) && !declaredNames.has(name))

  function climbTransparent(node) {
    let e = node
    let p = node.parent
    while (
      p &&
      (ts.isParenthesizedExpression(p) ||
        ts.isAsExpression(p) ||
        ts.isSatisfiesExpression(p) ||
        ts.isTypeAssertionExpression(p) ||
        ts.isNonNullExpression(p))
    ) {
      e = p
      p = p.parent
    }
    return { e, p }
  }

  function scopeOf(node) {
    let cur = node.parent
    while (cur && !ts.isBlock(cur) && !ts.isSourceFile(cur) && !ts.isModuleBlock(cur) && !ts.isCaseBlock(cur)) {
      if (ts.isForStatement(cur) || ts.isForInStatement(cur) || ts.isForOfStatement(cur)) break
      cur = cur.parent
    }
    return cur || sf
  }

  // `const g = globalThis as ...` (including `globalThis.globalThis`) aliases: name -> Array<scope node>.
  const globalAliases = new Map()
  const isGlobalAliasRef = (node) => {
    const scopes = globalAliases.get(node.text)
    if (!scopes) return false
    return scopes.some((s) => node.pos >= s.pos && node.end <= s.end)
  }
  function isGlobalObjectExpr(raw) {
    const { expr: node } = unwrapParensAndCasts(ts, raw)
    if (!node) return false
    if (ts.isIdentifier(node)) {
      return isValueReference(ts, node) && (isGlobalObjectName(node.text) || isGlobalAliasRef(node))
    }
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      if (!isGlobalObjectExpr(node.expression)) return false
      const name = staticMemberName(node)
      return name !== null && GLOBAL_SELF_PROPS.has(name)
    }
    return false
  }
  const isGlobalObjectRef = (node) => isGlobalObjectExpr(node)

  if (mentionsGlobalName) {
    while (true) {
      let progressed = false
      ;(function scan(node) {
        if (
          ts.isVariableDeclaration(node) &&
          ts.isIdentifier(node.name) &&
          node.initializer &&
          ts.isVariableDeclarationList(node.parent) &&
          node.parent.flags & ts.NodeFlags.Const
        ) {
          if (isGlobalObjectExpr(node.initializer)) {
            const scope = scopeOf(node)
            let scopes = globalAliases.get(node.name.text)
            if (!scopes) {
              scopes = []
              globalAliases.set(node.name.text, scopes)
            }
            if (!scopes.includes(scope)) {
              scopes.push(scope)
              progressed = true
            }
          }
        }
        ts.forEachChild(node, scan)
      })(sf)
      if (!progressed) break
    }
  }

  function checkModuleSpecifier(node, spec) {
    if (isRelativeSpecifier(spec)) {
      relativeSpecifiers.push({ node, spec })
      if (isKernel) {
        const ext = path.posix.extname(spec).toLowerCase()
        if (JS_TS_EXTS.has(ext) && ext !== '.ts' && ext !== '.js') {
          addViolationRaw(relFile, node, 'FORBIDDEN_IMPORT', '<top-level>', `Kernel import '${spec}' targets a non-.ts source file`)
        }
      }
      return
    }
    if (isKernel) {
      addViolationRaw(relFile, node, 'FORBIDDEN_IMPORT', '<top-level>', `Non-relative import '${spec}' is forbidden inside src/server/`)
      if (BANNED_BUILTIN_MODULES.has(normalizeBuiltinSpecifier(spec))) {
        addViolationRaw(relFile, node, 'DYNAMIC_IMPORT', '<top-level>', `Loader/evaluator builtin module '${spec}' is forbidden in audited source files`)
      }
      return
    }
    // Default-deny: a non-relative specifier must be a Node builtin or a declared dependency.
    // This rejects data:, file:, http(s):, absolute paths, '#' subpath imports and undeclared packages.
    const isNodeScheme = spec.startsWith('node:')
    const bare = isNodeScheme ? spec.slice(5) : spec
    const builtinRoot = normalizeBuiltinSpecifier(spec)
    if (
      NODE_BUILTIN_MODULES.has(bare) ||
      (isNodeScheme &&
        (NODE_BUILTIN_MODULES.has(builtinRoot) ||
          (ALLOWED_NODE_SCHEME_ONLY_BUILTINS.has(spec) && NODE_BUILTIN_MODULES.has(spec))))
    ) {
      if (BANNED_BUILTIN_MODULES.has(builtinRoot)) {
        addViolation(relFile, node, 'DYNAMIC_IMPORT', '<top-level>', `Loader/evaluator builtin module '${spec}' is forbidden in audited source files`)
      }
      return
    }
    if (spec === 'vitest' || spec.startsWith('vitest/')) {
      if (ts.isExportDeclaration(node)) {
        addViolation(relFile, node, 'DYNAMIC_IMPORT', '<top-level>', `Re-exporting from '${spec}' is forbidden in audited source files`)
        return
      }
      if (ts.isCallExpression(node) || ts.isImportEqualsDeclaration(node)) {
        addViolation(relFile, node, 'DYNAMIC_IMPORT', '<top-level>', `Dynamic or CommonJS loading of '${spec}' is forbidden in audited source files`)
        return
      }
      if (spec.startsWith('vitest/')) {
        const okVitestConfigImport =
          isVitestConfig &&
          spec === 'vitest/config' &&
          ts.isImportDeclaration(node) &&
          Boolean(
            node.importClause?.isTypeOnly ||
              (!node.importClause?.name &&
                node.importClause?.namedBindings &&
                ts.isNamedImports(node.importClause.namedBindings) &&
                node.importClause.namedBindings.elements.every((el) => {
                  const imp = (el.propertyName ?? el.name).text
                  return el.isTypeOnly || imp === 'defineConfig' || imp === 'mergeConfig' || imp === 'configDefaults'
                })),
          )
        if (!okVitestConfigImport) {
          addViolation(relFile, node, 'DYNAMIC_IMPORT', '<top-level>', `Vitest subpath import '${spec}' is forbidden in audited source files`)
          return
        }
      } else if (!isTestFile) {
        addViolation(relFile, node, 'FORBIDDEN_IMPORT', '<top-level>', `Importing '${spec}' is forbidden outside test files`)
        return
      }
    }
    const parts = spec.split('/')
    const pkgName = spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]
    if (BANNED_LOADER_PACKAGES.has(pkgName)) {
      const okViteConfigImport =
        pkgName === 'vite' &&
        spec === 'vite' &&
        relFile === 'vite.config.ts' &&
        ts.isImportDeclaration(node) &&
        Boolean(
          node.importClause?.isTypeOnly ||
            (!node.importClause?.name &&
              node.importClause?.namedBindings &&
              ts.isNamedImports(node.importClause.namedBindings) &&
              node.importClause.namedBindings.elements.every((el) => {
                const imp = (el.propertyName ?? el.name).text
                return el.isTypeOnly || imp === 'defineConfig'
              })),
        )
      if (!okViteConfigImport) {
        addViolation(relFile, node, 'DYNAMIC_IMPORT', '<top-level>', `Dynamic-loader package '${spec}' is forbidden in audited source files`)
        return
      }
    }
    if (!isNodeScheme && /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/.test(pkgName) && env.allowedPackages.has(pkgName)) {
      return
    }
    addViolationRaw(relFile, node, 'FORBIDDEN_IMPORT', '<top-level>', `Import specifier '${spec}' is neither a relative path, a Node builtin, nor a declared dependency`)
  }

  function flagName(node, name, how) {
    if (UNIVERSAL_META_NAMES.has(name) || (isKernel && KERNEL_ONLY_META_NAMES.has(name))) {
      addViolation(relFile, node, 'META_ACCESS', '<top-level>', `${how} reflective member '${name}' is forbidden here`)
      return true
    }
    if (DYNAMIC_EVAL_NAMES.has(name)) {
      addViolation(relFile, node, 'DYNAMIC_EVAL', '<top-level>', `${how} dynamic-evaluation primitive '${name}' is forbidden in audited source files`)
      return true
    }
    if (DYNAMIC_LOAD_NAMES.has(name) || name === 'require') {
      addViolation(relFile, node, 'DYNAMIC_IMPORT', '<top-level>', `${how} dynamic-loader primitive '${name}' is forbidden in audited source files`)
      return true
    }
    return false
  }

  function isExportedVarDecl(vd) {
    const stmt = vd?.parent?.parent
    return Boolean(
      stmt &&
        ts.isVariableStatement(stmt) &&
        stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword),
    )
  }

  function checkGlobalFlow(node) {
    const { e, p } = climbTransparent(node)
    const label = ts.isIdentifier(node) ? node.text : node.getText(sf).replace(/\s+/g, ' ').slice(0, 48)
    if (!p) return
    if (ts.isPropertyAccessExpression(p) && p.expression === e) {
      const member = p.name.text
      if (member === 'binding') {
        addViolation(relFile, p, 'DYNAMIC_IMPORT', '<top-level>', `Internal loader access '${label}.binding' is forbidden`)
      } else if (member === 'valueOf') {
        addViolation(relFile, p, 'GLOBAL_ESCAPE', '<top-level>', `Escaping the global object via '${label}.valueOf' is forbidden`)
      } else if (isKernel && BUILTIN_GLOBAL_NAMES.has(member) && !STRICT_GLOBAL_NAMES.has(member) && !AMBIENT_GLOBAL_NAMES.has(member)) {
        const { e: pe, p: pp } = climbTransparent(p)
        if (!isReadOnlyUse(pe, pp, true, false, false)) {
          addViolation(relFile, p, 'META_ACCESS', '<top-level>', `Global '${label}.${member}' may be called or read by static name in the kernel, not used as a value`)
        }
      }
      return
    }
    if (ts.isElementAccessExpression(p) && p.expression === e) {
      const arg = p.argumentExpression
      const key = tryEvalStaticString(ts, arg, constStrings)
      if (key === 'binding') {
        addViolation(relFile, p, 'DYNAMIC_IMPORT', '<top-level>', `Internal loader access '${label}["binding"]' is forbidden`)
        return
      }
      if (key === 'valueOf') {
        addViolation(relFile, p, 'GLOBAL_ESCAPE', '<top-level>', `Escaping the global object via '${label}["valueOf"]' is forbidden`)
        return
      }
      if (ts.isNumericLiteral(arg) || key !== null) return
      addViolation(relFile, p, 'GLOBAL_ESCAPE', '<top-level>', `Run-time-keyed access on the global object via '${label}' is forbidden`)
      return
    }
    if (ts.isTypeOfExpression(p)) return
    if (
      ts.isBinaryExpression(p) &&
      p.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      p.left === e &&
      ts.isPropertyAccessExpression(node) &&
      node.name.text === 'window' &&
      relFile.startsWith('tests/')
    ) {
      return // DOM unit tests temporarily assign `(globalThis as ...).window = fakeWin`
    }
    if (
      ts.isDeleteExpression(p) &&
      p.expression === e &&
      ts.isPropertyAccessExpression(node) &&
      node.name.text === 'window' &&
      relFile.startsWith('tests/')
    ) {
      return
    }
    if (ts.isBinaryExpression(p)) {
      const op = p.operatorToken.kind
      if (
        op === ts.SyntaxKind.EqualsEqualsEqualsToken ||
        op === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
        op === ts.SyntaxKind.EqualsEqualsToken ||
        op === ts.SyntaxKind.ExclamationEqualsToken ||
        (op === ts.SyntaxKind.InKeyword && p.right === e)
      ) {
        return
      }
    }
    if (
      ts.isVariableDeclaration(p) &&
      p.initializer === e &&
      ts.isIdentifier(p.name) &&
      ts.isVariableDeclarationList(p.parent) &&
      (p.parent.flags & ts.NodeFlags.Const) !== 0 &&
      !isExportedVarDecl(p)
    ) {
      return // tracked local alias; every use of the alias is checked by this same function
    }
    // Browser client UI modules legitimately pass DOM `window` to event-listener helpers.
    if (ts.isIdentifier(node) && node.text === 'window' && relFile.startsWith('src/client/')) return
    addViolation(relFile, node, 'GLOBAL_ESCAPE', '<top-level>', `Untracked flow of the global object via '${label}' is forbidden`)
  }

  // Local names bound to an immutable builtin object (`const P = Set` or `const P = globalThis.Set`), resolved lazily.
  let builtinAliases = null
  function isBuiltinRoot(id) {
    if (IMMUTABLE_BUILTIN_OBJECTS.has(id.text) && !declaredNames.has(id.text)) return true
    if (builtinAliases === null) {
      builtinAliases = new Set()
      while (true) {
        let progressed = false
        ;(function scan(node) {
          if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
            const { expr: init } = unwrapParensAndCasts(ts, node.initializer)
            const directBuiltin =
              ts.isIdentifier(init) &&
              ((IMMUTABLE_BUILTIN_OBJECTS.has(init.text) && !declaredNames.has(init.text)) || builtinAliases.has(init.text))
            const viaGlobalBuiltin =
              (ts.isPropertyAccessExpression(init) || ts.isElementAccessExpression(init)) &&
              isGlobalObjectExpr(init.expression) &&
              IMMUTABLE_BUILTIN_OBJECTS.has(staticMemberName(init) ?? '')
            if ((directBuiltin || viaGlobalBuiltin) && !builtinAliases.has(node.name.text)) {
              builtinAliases.add(node.name.text)
              progressed = true
            }
          }
          if (
            ts.isBinaryExpression(node) &&
            node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
            ts.isIdentifier(node.left)
          ) {
            const { expr: rhs } = unwrapParensAndCasts(ts, node.right)
            const directBuiltin =
              ts.isIdentifier(rhs) &&
              ((IMMUTABLE_BUILTIN_OBJECTS.has(rhs.text) && !declaredNames.has(rhs.text)) || builtinAliases.has(rhs.text))
            const viaGlobalBuiltin =
              (ts.isPropertyAccessExpression(rhs) || ts.isElementAccessExpression(rhs)) &&
              isGlobalObjectExpr(rhs.expression) &&
              IMMUTABLE_BUILTIN_OBJECTS.has(staticMemberName(rhs) ?? '')
            if ((directBuiltin || viaGlobalBuiltin) && !builtinAliases.has(node.left.text)) {
              builtinAliases.add(node.left.text)
              progressed = true
            }
          }
          ts.forEachChild(node, scan)
        })(sf)
        if (!progressed) break
      }
    }
    return builtinAliases.has(id.text)
  }

  /** True when `raw` evaluates to an immutable builtin global (bare, aliased, or via `globalThis.<Builtin>`). */
  function isBuiltinRootExpr(raw) {
    const { expr: node } = unwrapParensAndCasts(ts, raw)
    if (!node) return false
    if (ts.isIdentifier(node)) return isValueReference(ts, node) && isBuiltinRoot(node)
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      if (!isGlobalObjectExpr(node.expression)) return false
      const name = staticMemberName(node)
      return name !== null && IMMUTABLE_BUILTIN_OBJECTS.has(name)
    }
    return false
  }

  /**
   * True when a member chain reaches any `.prototype` (except `new.target.prototype`), `__proto__`,
   * or `getPrototypeOf(...)`. Removing any local-class exemption prevents alias/destructuring bypasses.
   */
  function mentionsPrototype(expr) {
    let cur = unwrapParensAndCasts(ts, expr).expr
    while (cur && (ts.isPropertyAccessExpression(cur) || ts.isElementAccessExpression(cur))) {
      const name = staticMemberName(cur)
      const { expr: obj } = unwrapParensAndCasts(ts, cur.expression)
      if (name !== null && PROTOTYPE_NAMES.has(name)) {
        if (name === 'prototype' && ts.isMetaProperty(obj) && obj.keywordToken === ts.SyntaxKind.NewKeyword) {
          return false
        }
        return true
      }
      cur = obj
    }
    if (cur && ts.isCallExpression(cur)) {
      const calleeName = staticMemberName(unwrapParensAndCasts(ts, cur.expression).expr)
      return calleeName === 'getPrototypeOf'
    }
    return false
  }

  /** Any `<expr>.prototype` (except `new.target.prototype`), `x.__proto__`, or `getPrototypeOf(...)`. */
  function isPrototypeObjectExpr(e) {
    if (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) {
      const name = staticMemberName(e)
      if (name === '__proto__') return true
      if (name === 'prototype') {
        const { expr: obj } = unwrapParensAndCasts(ts, e.expression)
        if (ts.isMetaProperty(obj) && obj.keywordToken === ts.SyntaxKind.NewKeyword) return false
        return true
      }
      return false
    }
    if (ts.isCallExpression(e)) {
      return staticMemberName(unwrapParensAndCasts(ts, e.expression).expr) === 'getPrototypeOf'
    }
    return false
  }

  function isRealExpectCallChain(raw) {
    if (expectShadowed) return false
    let cur = unwrapParensAndCasts(ts, raw).expr
    while (cur && ts.isPropertyAccessExpression(cur)) {
      const m = cur.name.text
      if (m !== 'not' && m !== 'resolves' && m !== 'rejects') return false
      cur = unwrapParensAndCasts(ts, cur.expression).expr
    }
    if (!cur || !ts.isCallExpression(cur)) return false
    const callee = unwrapParensAndCasts(ts, cur.expression).expr
    return Boolean(callee && ts.isIdentifier(callee) && callee.text === 'expect')
  }

  function isInsideRealExpectMatcherArg(callNode) {
    if (expectShadowed) return false
    let { e: cur, p } = climbTransparent(callNode)
    while (p) {
      if (
        ts.isArrayLiteralExpression(p) ||
        ts.isObjectLiteralExpression(p) ||
        ts.isSpreadElement(p) ||
        ts.isSpreadAssignment(p) ||
        (ts.isPropertyAssignment(p) && p.initializer === cur)
      ) {
        ;({ e: cur, p } = climbTransparent(p))
        continue
      }
      if (ts.isCallExpression(p) && p.arguments.includes(cur)) {
        const callee = unwrapParensAndCasts(ts, p.expression).expr
        if (ts.isPropertyAccessExpression(callee)) {
          if (isRealExpectCallChain(callee.expression)) return true
          const recv = unwrapParensAndCasts(ts, callee.expression).expr
          const m = callee.name.text
          if (
            ts.isIdentifier(recv) &&
            recv.text === 'expect' &&
            (m === 'objectContaining' || m === 'arrayContaining')
          ) {
            ;({ e: cur, p } = climbTransparent(p))
            continue
          }
        }
      }
      return false
    }
    return false
  }

  function isProvenArrayExpr(raw, depth = 0) {
    if (depth > 8) return false
    const { expr } = unwrapParensAndCasts(ts, raw)
    if (!expr) return false
    if (ts.isArrayLiteralExpression(expr)) return true
    if (ts.isCallExpression(expr)) {
      const callee = unwrapParensAndCasts(ts, expr.expression).expr
      if (ts.isPropertyAccessExpression(callee)) {
        const m = callee.name.text
        const recv = unwrapParensAndCasts(ts, callee.expression).expr
        if (isBuiltinRootExpr(recv)) {
          const recvName = ts.isIdentifier(recv) ? recv.text : staticMemberName(recv)
          if (recvName === 'Object' && (m === 'keys' || m === 'values' || m === 'entries')) return true
          if (recvName === 'Array' && (m === 'from' || m === 'of')) return true
        }
        if (
          (m === 'map' || m === 'filter' || m === 'slice' || m === 'concat' || m === 'flat' || m === 'flatMap') &&
          isProvenArrayExpr(recv, depth + 1)
        ) {
          return true
        }
      }
    }
    return false
  }

  /** True when `e` (already climbed through casts) is only read from or compared, never handed on. */
  function isReadOnlyUse(e, p, allowCall, allowConstAlias = false, allowSafeBuiltinArg = false) {
    if (!p) return false
    if (ts.isPropertyAccessExpression(p) && p.expression === e) {
      const m = p.name.text
      if (m === 'valueOf') return false
      if (!allowCall) {
        // Direct invocation (call, `new`, or tagged template) on a `.prototype` object (e.g.
        // `Array.prototype.reverse()`, `(Array.prototype.reverse as any)` ``, `new (Array.prototype.reverse as any)()`)
        // can return the prototype itself or mutate it; legitimate code uses `.prototype.<m>.call/apply(...)`.
        const { e: pe, p: pp } = climbTransparent(p)
        if (
          pp &&
          ((ts.isCallExpression(pp) && pp.expression === pe) ||
            (ts.isNewExpression(pp) && pp.expression === pe) ||
            (ts.isTaggedTemplateExpression(pp) && pp.tag === pe))
        ) {
          return false
        }
      }
      return true
    }
    if (ts.isElementAccessExpression(p) && p.expression === e) {
      const isNum = ts.isNumericLiteral(p.argumentExpression)
      const key = tryEvalStaticString(ts, p.argumentExpression, constStrings)
      if (!isNum && key === null) return false
      if (key === 'valueOf') return false
      if (!allowCall) {
        const { e: pe, p: pp } = climbTransparent(p)
        if (
          pp &&
          ((ts.isCallExpression(pp) && pp.expression === pe) ||
            (ts.isNewExpression(pp) && pp.expression === pe) ||
            (ts.isTaggedTemplateExpression(pp) && pp.tag === pe))
        ) {
          return false
        }
      }
      return true
    }
    if (allowCall && (ts.isCallExpression(p) || ts.isNewExpression(p)) && p.expression === e) return true
    if (allowCall && ts.isExpressionWithTypeArguments(p) && p.expression === e) return true
    if (ts.isTypeOfExpression(p)) return true
    if (ts.isBinaryExpression(p)) {
      const op = p.operatorToken.kind
      return (
        op === ts.SyntaxKind.EqualsEqualsEqualsToken ||
        op === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
        op === ts.SyntaxKind.EqualsEqualsToken ||
        op === ts.SyntaxKind.ExclamationEqualsToken ||
        (op === ts.SyntaxKind.InstanceOfKeyword && p.right === e)
      )
    }
    if (
      allowConstAlias &&
      ts.isVariableDeclaration(p) &&
      p.initializer === e &&
      ts.isIdentifier(p.name) &&
      ts.isVariableDeclarationList(p.parent) &&
      (p.parent.flags & ts.NodeFlags.Const) !== 0 &&
      !isExportedVarDecl(p)
    ) {
      return true // tracked local alias in `builtinAliases` / `nodeBuiltinAliases`
    }
    if (allowSafeBuiltinArg && ts.isCallExpression(p) && p.arguments.includes(e)) {
      const calleeExpr = unwrapParensAndCasts(ts, p.expression).expr
      const calleeName = staticMemberName(calleeExpr)
      if (isTestFile && !isProtectedK6Test && !expectShadowed && ts.isPropertyAccessExpression(calleeExpr)) {
        if (
          (calleeName === 'toThrow' || calleeName === 'toThrowError') &&
          isRealExpectCallChain(calleeExpr.expression) &&
          ts.isIdentifier(e) &&
          ERROR_BUILTIN_NAMES.has(e.text)
        ) {
          return true
        }
        if (
          calleeName === 'toBeInstanceOf' &&
          isRealExpectCallChain(calleeExpr.expression) &&
          ts.isIdentifier(e) &&
          !NON_CTOR_NAMESPACE_BUILTINS.has(e.text)
        ) {
          return true
        }
        if (
          calleeName === 'any' &&
          ts.isIdentifier(calleeExpr.expression) &&
          calleeExpr.expression.text === 'expect' &&
          ts.isIdentifier(e) &&
          !NON_CTOR_NAMESPACE_BUILTINS.has(e.text) &&
          isInsideRealExpectMatcherArg(p)
        ) {
          return true
        }
      }
      if (
        ts.isIdentifier(e) &&
        PRIMITIVE_COERCION_BUILTINS.has(e.text) &&
        ts.isPropertyAccessExpression(calleeExpr) &&
        p.arguments.length === 1 &&
        p.arguments[0] === e &&
        (calleeName === 'map' || calleeName === 'filter' || calleeName === 'every' || calleeName === 'some') &&
        isProvenArrayExpr(calleeExpr.expression)
      ) {
        return true
      }
    }
    return false
  }

  /** Reject writes that could replace a builtin the trace module depends on. */
  function checkWriteTarget(target) {
    const { expr: t } = unwrapParensAndCasts(ts, target)
    if (ts.isArrayLiteralExpression(t)) {
      for (const el of t.elements) checkWriteTarget(ts.isSpreadElement(el) ? el.expression : el)
      return
    }
    if (ts.isObjectLiteralExpression(t)) {
      for (const prop of t.properties) {
        if (ts.isShorthandPropertyAssignment(prop)) checkWriteTarget(prop.name)
        else if (ts.isPropertyAssignment(prop)) checkWriteTarget(prop.initializer)
        else if (ts.isSpreadAssignment(prop)) checkWriteTarget(prop.expression)
      }
      return
    }
    if (ts.isBinaryExpression(t) && t.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      checkWriteTarget(t.left) // destructuring default: `[Set = x] = ...`
      return
    }
    if (ts.isIdentifier(t)) {
      if (BUILTIN_GLOBAL_NAMES.has(t.text) && !declaredNames.has(t.text)) {
        addViolation(relFile, t, 'PROTOTYPE_TAMPER', '<top-level>', `Reassigning builtin global '${t.text}' is forbidden`)
      }
      return
    }
    if (ts.isPropertyAccessExpression(t) || ts.isElementAccessExpression(t)) {
      if (mentionsPrototype(t)) {
        addViolation(relFile, t, 'PROTOTYPE_TAMPER', '<top-level>', 'Writing through a prototype object is forbidden')
        return
      }
      const name = staticMemberName(t)
      const { expr: obj } = unwrapParensAndCasts(ts, t.expression)
      if (name !== null && BUILTIN_GLOBAL_NAMES.has(name) && isGlobalObjectRef(obj)) {
        addViolation(relFile, t, 'PROTOTYPE_TAMPER', '<top-level>', `Redefining builtin global '${name}' on the global object is forbidden`)
        return
      }
      if (isBuiltinRootExpr(obj)) {
        addViolation(relFile, t, 'PROTOTYPE_TAMPER', '<top-level>', `Mutating property on builtin global '${obj.getText(sf)}' is forbidden`)
      } else if (isNodeBuiltinNamespaceExpr(obj)) {
        addViolation(relFile, t, 'PROTOTYPE_TAMPER', '<top-level>', `Mutating property on Node builtin module '${obj.getText(sf)}' is forbidden`)
      }
    }
  }

  function inspectSetupFilesConfig(propNode, initExpr) {
    const { expr: val } = unwrapParensAndCasts(ts, initExpr)
    const items = ts.isArrayLiteralExpression(val) ? val.elements : [val]
    for (const item of items) {
      const spec = tryEvalStaticString(ts, item, constStrings)
      if (spec === null || spec.length === 0) {
        addViolationRaw(relFile, item, 'ALIAS_CONFIG', '<top-level>', `Bundler/test-runner '${propNode.name.getText(sf)}' must list only static relative paths`)
        continue
      }
      if (
        path.isAbsolute(spec) ||
        /^[a-z][a-z0-9+.-]*:/i.test(spec) ||
        spec.startsWith('#') ||
        spec.includes('node_modules')
      ) {
        addViolationRaw(relFile, item, 'ALIAS_CONFIG', '<top-level>', `Bundler/test-runner '${propNode.name.getText(sf)}' entry '${spec}' must stay inside audited repository trees`)
        continue
      }
      const relSpec = isRelativeSpecifier(spec) ? spec : `./${spec}`
      relativeSpecifiers.push({ node: item, spec: relSpec, fromSetupFiles: true })
    }
  }

  function walk(node, inType) {
    let nextInType = inType
    if (!inType) {
      if (isBundlerConfig && ts.isExportDeclaration(node) && !node.isTypeOnly) {
        addViolationRaw(relFile, node, 'ALIAS_CONFIG', '<top-level>', 'Re-export declarations are forbidden in bundler/test-runner configuration')
      }
      if (
        (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) ||
        ts.isInterfaceDeclaration(node) ||
        ts.isTypeAliasDeclaration(node) ||
        ts.isTypeParameterDeclaration(node) ||
        (ts.isModuleDeclaration(node) &&
          (Boolean(node.modifiers?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword)) ||
            (node.flags & ts.NodeFlags.GlobalAugmentation) !== 0)) ||
        (ts.isHeritageClause(node) && node.token === ts.SyntaxKind.ImplementsKeyword) ||
        // `export { a } from './x'` / `export type { T }` name another module's bindings or types.
        (ts.isExportDeclaration(node) && (node.moduleSpecifier !== undefined || node.isTypeOnly)) ||
        (ts.isExportSpecifier(node) && node.isTypeOnly)
      ) {
        if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
          checkModuleSpecifier(node, node.moduleSpecifier.text)
        }
        nextInType = true
      }
    }

    if (!nextInType) {
      if (ts.isWithStatement(node)) {
        addViolation(relFile, node, 'GLOBAL_ESCAPE', '<top-level>', "'with' statements are forbidden in audited source files")
      }

      // Writes that could swap out builtins used by the trace module.
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
      ) {
        checkWriteTarget(node.left)
      } else if (
        (ts.isForOfStatement(node) || ts.isForInStatement(node)) &&
        !ts.isVariableDeclarationList(node.initializer)
      ) {
        checkWriteTarget(node.initializer)
      } else if (
        (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
        (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)
      ) {
        checkWriteTarget(node.operand)
      } else if (ts.isDeleteExpression(node)) {
        checkWriteTarget(node.expression)
      } else if (ts.isCallExpression(node) && node.arguments.length >= 1) {
        const calleeExpr = unwrapParensAndCasts(ts, node.expression).expr
        const calleeName = ts.isIdentifier(calleeExpr) ? calleeExpr.text : staticMemberName(calleeExpr)
        if (calleeName !== null && OBJECT_MUTATOR_NAMES.has(calleeName)) {
          if (ts.isSpreadElement(node.arguments[0])) {
            addViolation(relFile, node, 'PROTOTYPE_TAMPER', '<top-level>', `Spread argument to '${calleeName}(...)' is forbidden`)
          } else {
            const { expr: firstArg } = unwrapParensAndCasts(ts, node.arguments[0])
            if (
              mentionsPrototype(firstArg) ||
              isGlobalObjectRef(firstArg) ||
              isBuiltinRootExpr(firstArg) ||
              isNodeBuiltinNamespaceExpr(firstArg)
            ) {
              addViolation(relFile, node, 'PROTOTYPE_TAMPER', '<top-level>', `'${calleeName}(...)' on a prototype, builtin global, Node builtin module, or global object is forbidden`)
            }
          }
        }
      }

      // Vitest `vi` mock / stubGlobal / spyOn guards (explicit allowlist on `vi` members) + `expect` mutator guard.
      if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
        if (isVitestViExpr(node.expression)) {
          const vMember = staticMemberName(node)
          if (vMember === null) {
            addViolation(relFile, node, 'DYNAMIC_IMPORT', '<top-level>', "Run-time-keyed access on Vitest 'vi' is forbidden")
          } else if (BANNED_VITEST_MOCK_METHODS.has(vMember)) {
            addViolation(relFile, node, 'DYNAMIC_IMPORT', '<top-level>', `Vitest 'vi.${vMember}' is forbidden in audited source files`)
          } else if (vMember === VITEST_STUB_GLOBAL_METHOD || vMember === 'stubEnv') {
            addViolation(relFile, node, 'PROTOTYPE_TAMPER', '<top-level>', `Vitest 'vi.${vMember}' is forbidden in audited source files`)
          } else if (vMember === 'spyOn') {
            const { e: se, p: sp } = climbTransparent(node)
            const isDirectCall = Boolean(sp && ts.isCallExpression(sp) && sp.expression === se)
            if (!isTestFile || isProtectedK6Test) {
              addViolation(relFile, node, 'PROTOTYPE_TAMPER', '<top-level>', "Vitest 'vi.spyOn' is forbidden outside non-K6 unit tests")
            } else if (!isDirectCall) {
              addViolation(relFile, node, 'PROTOTYPE_TAMPER', '<top-level>', "Aliasing Vitest 'vi.spyOn' is forbidden")
            } else if (sp.arguments.length >= 1) {
              const arg0 = sp.arguments[0]
              if (
                ts.isSpreadElement(arg0) ||
                mentionsPrototype(arg0) ||
                isGlobalObjectExpr(arg0) ||
                isBuiltinRootExpr(arg0) ||
                isNodeBuiltinNamespaceExpr(arg0)
              ) {
                addViolation(relFile, sp, 'PROTOTYPE_TAMPER', '<top-level>', "Vitest 'vi.spyOn' on a prototype, builtin global, Node builtin module, or global object is forbidden")
              }
            }
          } else if (!isTestFile) {
            addViolation(relFile, node, 'FORBIDDEN_IMPORT', '<top-level>', `Vitest 'vi.${vMember}' is forbidden outside test files`)
          } else if (!ALLOWED_VITEST_VI_METHODS.has(vMember)) {
            addViolation(relFile, node, 'DYNAMIC_IMPORT', '<top-level>', `Unallowlisted Vitest 'vi.${vMember}' is forbidden in audited source files`)
          }
        }
        if (isVitestExpectExpr(node.expression)) {
          const eMember = staticMemberName(node)
          if (eMember === null) {
            addViolation(relFile, node, 'PROTOTYPE_TAMPER', '<top-level>', "Run-time-keyed access on Vitest 'expect' is forbidden")
          } else if (BANNED_VITEST_EXPECT_METHODS.has(eMember)) {
            addViolation(relFile, node, 'PROTOTYPE_TAMPER', '<top-level>', `Vitest 'expect.${eMember}' is forbidden in audited source files`)
          }
        }
        // Forbid aliasing or `.call`/`.apply`/`.bind` on `Object.{defineProperty,defineProperties,assign}`.
        const mutName = staticMemberName(node)
        if (
          (mutName === 'defineProperty' || mutName === 'defineProperties' || mutName === 'assign') &&
          isBuiltinRootExpr(node.expression)
        ) {
          const { e: me, p: mp } = climbTransparent(node)
          if (!(mp && ts.isCallExpression(mp) && mp.expression === me)) {
            addViolation(relFile, node, 'PROTOTYPE_TAMPER', '<top-level>', `Aliasing or invoking '${mutName}' indirectly is forbidden`)
          }
        }
      }
      // Default-deny on Vitest `vi` / namespace value flows: may only be accessed directly by static property name.
      if (ts.isExpression(node) && (isVitestViExpr(node) || isVitestNsExpr(node))) {
        const { e, p } = climbTransparent(node)
        const okDirectRead =
          (ts.isPropertyAccessExpression(p) && p.expression === e && p.name.text !== 'valueOf') ||
          (ts.isElementAccessExpression(p) &&
            p.expression === e &&
            (() => {
              const k = tryEvalStaticString(ts, p.argumentExpression, constStrings)
              return k !== null && k !== 'valueOf'
            })())
        if (!okDirectRead) {
          addViolation(
            relFile,
            node,
            'DYNAMIC_IMPORT',
            '<top-level>',
            "Vitest 'vi' / namespace may only be accessed directly by static property name, never aliased, destructured, exported, or passed as a value",
          )
        }
      }

      // Default-deny on Vitest `expect` value flows: may only be called (`expect(...)`) or read by static property name.
      if (ts.isExpression(node) && isVitestExpectExpr(node)) {
        const { e, p } = climbTransparent(node)
        const okExpectUse =
          (ts.isCallExpression(p) && p.expression === e) ||
          (ts.isPropertyAccessExpression(p) && p.expression === e && p.name.text !== 'valueOf') ||
          (ts.isElementAccessExpression(p) &&
            p.expression === e &&
            (() => {
              const k = tryEvalStaticString(ts, p.argumentExpression, constStrings)
              return k !== null && k !== 'valueOf'
            })())
        if (!okExpectUse) {
          addViolation(
            relFile,
            node,
            'PROTOTYPE_TAMPER',
            '<top-level>',
            "Vitest 'expect' may only be called or read directly by static property name, never aliased, destructured, exported, or passed as a value",
          )
        }
      }

      // Default-deny on Node builtin module default/namespace imports: may only be read by static property
      // name, destructured via static ObjectBindingPattern, compared, or bound to a tracked `const` alias.
      if (ts.isExpression(node) && isNodeBuiltinNamespaceExpr(node)) {
        const { e, p } = climbTransparent(node)
        const okStaticDestructure = Boolean(
          p && ts.isVariableDeclaration(p) && p.initializer === e && ts.isObjectBindingPattern(p.name),
        )
        if (!okStaticDestructure && !isReadOnlyUse(e, p, true, true, false)) {
          addViolation(
            relFile,
            node,
            'PROTOTYPE_TAMPER',
            '<top-level>',
            `Untracked value escape of Node builtin module '${node.getText(sf)}' is forbidden`,
          )
        }
      }

      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        if (node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
          if (isVitestConfig && isRelativeSpecifier(node.moduleSpecifier.text)) {
            addViolationRaw(relFile, node, 'ALIAS_CONFIG', '<top-level>', `Local import '${node.moduleSpecifier.text}' is forbidden in vitest configuration`)
          }
          checkModuleSpecifier(node, node.moduleSpecifier.text)
        }
      } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
        if (isVitestConfig) {
          addViolationRaw(relFile, node, 'ALIAS_CONFIG', '<top-level>', 'CommonJS import=require is forbidden in vitest configuration')
        }
        const spec = tryEvalStaticString(ts, node.moduleReference.expression, constStrings)
        if (spec !== null) checkModuleSpecifier(node, spec)
      } else if (ts.isCallExpression(node)) {
        const isImportCall = node.expression.kind === ts.SyntaxKind.ImportKeyword
        const isDirectRequire = ts.isIdentifier(node.expression) && node.expression.text === 'require'
        if (isVitestConfig && (isImportCall || isDirectRequire)) {
          addViolationRaw(relFile, node, 'ALIAS_CONFIG', '<top-level>', 'Dynamic import() or require() is forbidden in vitest configuration')
        }
        if ((isImportCall || isDirectRequire) && node.arguments.length >= 1) {
          const spec = tryEvalStaticString(ts, node.arguments[0], constStrings)
          if (spec !== null) checkModuleSpecifier(node, spec)
        }
      } else if (ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword) {
        const { e, p } = climbTransparent(node)
        const okMember =
          p && ts.isPropertyAccessExpression(p) && p.expression === e && ALLOWED_IMPORT_META_MEMBERS.has(p.name.text)
        if (!okMember) {
          addViolation(relFile, node, 'DYNAMIC_IMPORT', '<top-level>', 'import.meta may only be read through .url / .dirname / .filename / .env')
        }
      } else if (ts.isIdentifier(node) && !isMemberDefinitionName(ts, node)) {
        const name = node.text
        if (name === 'require') {
          const p = node.parent
          const directCall = ts.isCallExpression(p) && p.expression === node && !p.questionDotToken
          if (!directCall) flagName(node, name, 'Reference to')
        } else if (
          name === 'getBuiltinModule' &&
          relFile === 'realm-server/storage/sqlite-storage.ts' &&
          !isKernel &&
          !isVitestConfig &&
          isSafeNodeSqliteBuiltinCall(node)
        ) {
          // Narrowly allow `process.getBuiltinModule('node:sqlite')` solely in sqlite-storage.ts
          // because vite-node@2.1.9 strips `node:` from `node:sqlite` when running Vitest suites.
        } else if (!flagName(node, name, 'Reference to') && isGlobalObjectRef(node)) {
          checkGlobalFlow(node)
        }
      } else if (ts.isPropertyAccessExpression(node)) {
        if (isGlobalObjectExpr(node)) checkGlobalFlow(node)
      } else if (ts.isElementAccessExpression(node)) {
        const key = tryEvalStaticString(ts, node.argumentExpression, constStrings)
        if (key !== null) {
          flagName(node, key, 'Computed access to')
        } else if (!ts.isNumericLiteral(node.argumentExpression)) {
          const { expr: obj } = unwrapParensAndCasts(ts, node.expression)
          if (
            ts.isArrowFunction(obj) ||
            ts.isFunctionExpression(obj) ||
            ts.isClassExpression(obj) ||
            isBoundFunctionCall(obj) ||
            isVitestMockFnExpr(obj) ||
            (ts.isObjectLiteralExpression(obj) && obj.properties.length === 0) ||
            (ts.isIdentifier(obj) && declaredFnOnlyNames.has(obj.text)) ||
            isBuiltinRootExpr(obj) ||
            isNodeBuiltinNamespaceExpr(obj)
          ) {
            addViolation(relFile, node, 'META_ACCESS', '<top-level>', 'Run-time-keyed access on a function, builtin, Node builtin module, or empty object literal is forbidden')
          }
        }
        if (isGlobalObjectExpr(node)) checkGlobalFlow(node)
      } else if (ts.isBindingElement(node)) {
        const key = node.propertyName
          ? getPropertyNameText(ts, node.propertyName, constStrings)
          : ts.isIdentifier(node.name)
            ? node.name.text
            : null
        if (key === 'prototype') {
          addViolation(relFile, node, 'META_ACCESS', '<top-level>', "Destructuring 'prototype' is forbidden")
        } else if (key === null && node.propertyName && ts.isComputedPropertyName(node.propertyName)) {
          addViolation(relFile, node, 'META_ACCESS', '<top-level>', 'Run-time-keyed destructuring is forbidden')
        } else if (key !== null && node.propertyName && !ts.isIdentifier(node.propertyName)) {
          flagName(node, key, 'Destructuring of')
        }
      } else if (ts.isPropertyAssignment(node) && isInsideAssignmentDestructuringTarget(ts, node.parent)) {
        const key = getPropertyNameText(ts, node.name, constStrings)
        if (key === 'prototype') {
          addViolation(relFile, node, 'META_ACCESS', '<top-level>', "Destructuring 'prototype' is forbidden")
        } else if (key === null && ts.isComputedPropertyName(node.name)) {
          addViolation(relFile, node, 'META_ACCESS', '<top-level>', 'Run-time-keyed destructuring is forbidden')
        } else if (key !== null && !ts.isIdentifier(node.name)) {
          flagName(node, key, 'Destructuring of')
        }
      } else if (ts.isShorthandPropertyAssignment(node) && isInsideAssignmentDestructuringTarget(ts, node.parent)) {
        const key = node.name.text
        if (key === 'prototype') {
          addViolation(relFile, node, 'META_ACCESS', '<top-level>', "Destructuring 'prototype' is forbidden")
        } else {
          flagName(node, key, 'Destructuring of')
        }
      }

      // A prototype object may only be read by static name (never `.valueOf`, never directly called as
      // receiver `X.prototype.m(...)`, never aliased, passed on, or keyed at run time).
      if (ts.isExpression(node) && isPrototypeObjectExpr(node)) {
        const { e, p } = climbTransparent(node)
        if (!isReadOnlyUse(e, p, false, false, false)) {
          addViolation(relFile, node, 'META_ACCESS', '<top-level>', 'A prototype object may only be read from, not called directly, aliased, passed on, or keyed at run time')
        }
      }

      // Immutable builtin globals (bare, aliased, or via `globalThis.<Builtin>`) may only be called,
      // constructed, read by static name (never `.valueOf`), compared, or bound to a tracked `const` alias.
      if (ts.isExpression(node) && isBuiltinRootExpr(node)) {
        const { e, p } = climbTransparent(node)
        if (!isReadOnlyUse(e, p, true, true, true)) {
          addViolation(relFile, node, 'PROTOTYPE_TAMPER', '<top-level>', `Untracked value escape of builtin global '${node.getText(sf)}' is forbidden`)
        }
      }

      // Reflection by name: a static string naming a guarded member handed to any call.
      if ((ts.isCallExpression(node) || ts.isNewExpression(node)) && node.arguments) {
        for (const arg of node.arguments) {
          const text = tryEvalStaticString(ts, arg, constStrings)
          if (text !== null && GUARDED_KEY_STRINGS.has(text)) {
            addViolation(relFile, arg, 'META_ACCESS', '<top-level>', `Static string '${text}' names a guarded member and may not be passed as an argument`)
          }
        }
      }

      // Kernel default-deny: a free (undeclared) identifier is a host/global object. It may be called,
      // constructed, read from by static name (never `.valueOf`), or compared; it may not flow anywhere as a value.
      if (
        isKernel &&
        ts.isIdentifier(node) &&
        isValueReference(ts, node) &&
        !declaredNames.has(node.text) &&
        !PLAIN_GLOBAL_VALUES.has(node.text) &&
        !STRICT_GLOBAL_NAMES.has(node.text) &&
        !AMBIENT_GLOBAL_NAMES.has(node.text) &&
        !HIT_FN_NAMES.has(node.text)
      ) {
        const { e, p } = climbTransparent(node)
        if (!isReadOnlyUse(e, p, true, false, false)) {
          addViolation(relFile, node, 'META_ACCESS', '<top-level>', `Global '${node.text}' may be called or read by static name in the kernel, not used as a value`)
        }
      }

      if (isBundlerConfig) {
        const checkConfigMemberKey = (ownerNode, propNameNode) => {
          const key = getPropertyNameText(ts, propNameNode, constStrings)
          if (key === null) {
            addViolationRaw(relFile, ownerNode, 'ALIAS_CONFIG', '<top-level>', 'Non-static computed property name is forbidden in bundler/test-runner configuration')
            return null
          }
          if (MODULE_REMAP_MEMBERS.has(key) || (isVitestConfig && VITEST_FORBIDDEN_MEMBERS.has(key))) {
            addViolationRaw(relFile, ownerNode, 'ALIAS_CONFIG', '<top-level>', `Forbidden bundler/test-runner configuration member '${key}'`)
          }
          return key
        }
        if (ts.isPropertyAssignment(node)) {
          const propKey = checkConfigMemberKey(node, node.name)
          if (propKey !== null && SETUP_FILES_MEMBERS.has(propKey)) {
            inspectSetupFilesConfig(node, node.initializer)
          }
          if (isVitestConfig && propKey === 'environment') {
            const envVal = tryEvalStaticString(ts, node.initializer, constStrings)
            if (envVal === null || !ALLOWED_VITEST_ENVIRONMENTS.has(envVal)) {
              addViolationRaw(relFile, node.initializer, 'ALIAS_CONFIG', '<top-level>', `Vitest 'environment' must be a builtin environment literal (found ${node.initializer.getText(sf)})`)
            }
          }
          if (isVitestConfig && propKey === 'pool') {
            const poolVal = tryEvalStaticString(ts, node.initializer, constStrings)
            if (poolVal === null || !ALLOWED_VITEST_POOLS.has(poolVal)) {
              addViolationRaw(relFile, node.initializer, 'ALIAS_CONFIG', '<top-level>', `Vitest 'pool' must be a builtin pool literal (found ${node.initializer.getText(sf)})`)
            }
          }
          if (!isVitestConfig && propKey === 'plugins') {
            const { expr: plugs } = unwrapParensAndCasts(ts, node.initializer)
            if (!ts.isArrayLiteralExpression(plugs)) {
              addViolationRaw(relFile, node.initializer, 'ALIAS_CONFIG', '<top-level>', "Vite 'plugins' must be an inline array literal of inline plugin objects")
            } else {
              for (const el of plugs.elements) {
                const { expr: item } = unwrapParensAndCasts(ts, el)
                if (!ts.isObjectLiteralExpression(item)) {
                  addViolationRaw(relFile, el, 'ALIAS_CONFIG', '<top-level>', "Vite 'plugins' entries must be inline object literals (imported/helper plugins are forbidden)")
                } else {
                  for (const prop of item.properties) {
                    if (ts.isSpreadAssignment(prop)) {
                      addViolationRaw(relFile, prop, 'ALIAS_CONFIG', '<top-level>', "Spread property inside Vite plugin object literal is forbidden")
                    }
                  }
                }
              }
            }
          }
        } else if (ts.isShorthandPropertyAssignment(node)) {
          const propKey = node.name.text
          if (MODULE_REMAP_MEMBERS.has(propKey) || (isVitestConfig && VITEST_FORBIDDEN_MEMBERS.has(propKey))) {
            addViolationRaw(relFile, node, 'ALIAS_CONFIG', '<top-level>', `Forbidden shorthand configuration member '${propKey}' in bundler/test-runner configuration`)
          } else if (SETUP_FILES_MEMBERS.has(propKey) || propKey === 'plugins' || (isVitestConfig && (propKey === 'environment' || propKey === 'pool'))) {
            addViolationRaw(relFile, node, 'ALIAS_CONFIG', '<top-level>', `Shorthand '${propKey}' is forbidden in bundler/test-runner configuration`)
          }
        } else if (
          ts.isMethodDeclaration(node) ||
          ts.isGetAccessorDeclaration(node) ||
          ts.isSetAccessorDeclaration(node)
        ) {
          checkConfigMemberKey(node, node.name)
        } else if (ts.isSpreadAssignment(node) && isVitestConfig) {
          addViolationRaw(relFile, node, 'ALIAS_CONFIG', '<top-level>', 'Spread properties are forbidden in vitest configuration')
        } else if (
          isVitestConfig &&
          ts.isBinaryExpression(node) &&
          node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
          node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
        ) {
          const { expr: lhs } = unwrapParensAndCasts(ts, node.left)
          const isModuleExports =
            (ts.isIdentifier(lhs) && lhs.text === 'exports') ||
            ((ts.isPropertyAccessExpression(lhs) || ts.isElementAccessExpression(lhs)) &&
              (() => {
                const { expr: base } = unwrapParensAndCasts(ts, lhs.expression)
                return (
                  ts.isIdentifier(base) &&
                  ((base.text === 'module' && staticMemberName(lhs) === 'exports') || base.text === 'exports')
                )
              })())
          if (isModuleExports) {
            addViolationRaw(relFile, node, 'ALIAS_CONFIG', '<top-level>', 'CommonJS module.exports / exports assignments are forbidden in vitest configuration')
          }
        } else if (ts.isExportAssignment(node)) {
          const { expr: exp } = unwrapParensAndCasts(ts, node.expression)
          let okExport = ts.isObjectLiteralExpression(exp)
          if (!okExport && ts.isCallExpression(exp)) {
            const callee = unwrapParensAndCasts(ts, exp.expression).expr
            if (ts.isIdentifier(callee) && callee.text === 'defineConfig' && exp.arguments.length === 1) {
              const { expr: arg0 } = unwrapParensAndCasts(ts, exp.arguments[0])
              okExport = ts.isObjectLiteralExpression(arg0)
            }
          }
          if (!okExport) {
            addViolationRaw(relFile, node, 'ALIAS_CONFIG', '<top-level>', 'Bundler/test-runner default export must be a static object literal or defineConfig({ ... })')
          }
        }
      }
    }

    ts.forEachChild(node, (child) => walk(child, nextInType))
  }

  walk(sf, false)
  return relativeSpecifiers
}

/**
 * Pass 2: Full TypeScript Compiler API AST audit on a single SourceFile.
 */
function runPass2OnFile(ts, sf, relFile, bindings, stats, addViolation, env) {
  const role = classifyFileRole(relFile)
  if (role === 'va-trace-def') {
    auditVaTraceDefinitionFile(ts, sf, relFile, addViolation)
    return []
  }

  const symMap = role === 'd2kern' ? bindings.byFile.get(relFile) || new Map() : new Map()
  const neededHelpers = new Set()
  for (const entries of symMap.values()) {
    for (const e of entries) {
      neededHelpers.add(e.module === 'D2Common' ? 'hitD2CommonVa113c' : 'hitD2GameVa113c')
    }
  }

  const constStrings = collectSimpleConstStrings(ts, sf)

  // 0. Dynamic-code / loader / global-object audit (all roles) + import-boundary rule for the kernel.
  const relativeSpecifiers = auditDynamicCode(ts, sf, relFile, role, constStrings, addViolation, env)
  if (role === 'd2kern') {
    for (const { node, spec } of relativeSpecifiers) {
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(relFile), spec))
      if (!target.startsWith(KERN_PREFIX)) {
        addViolation(relFile, node, 'FORBIDDEN_IMPORT', '<top-level>', `Import '${spec}' leaves src/server/`)
      }
    }
  }

  const permittedCallNodes = new Set()
  const permittedHitIdentNodes = new Set()
  const handledIdentNodes = new Set()
  const vaTraceNamespaces = new Set()
  const aliasedHitNames = new Map() // localName -> 'D2Common' | 'D2Game'
  const matchedLeadingVas = new Map() // sym -> Set(`${module}:${vaNum}`)
  const importedHitHelpers = new Set()

  // 1. Audit ImportDeclarations (and track createRequire / va-trace namespaces / aliases)
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st)) continue
    const spec = ts.isStringLiteral(st.moduleSpecifier) ? st.moduleSpecifier.text : null
    if (!spec) continue

    if (!VA_TRACE_SPEC_RE.test(spec)) continue

    const clause = st.importClause
    if (!clause) {
      addViolation(relFile, st, 'FORBIDDEN_IMPORT', '<top-level>', `Side-effect import of '${spec}' is forbidden`)
      continue
    }
    if (clause.isTypeOnly) {
      addViolation(relFile, st, 'FORBIDDEN_IMPORT', '<top-level>', `Type-only import of '${spec}' is forbidden`)
      continue
    }
    if (clause.name) {
      vaTraceNamespaces.add(clause.name.text)
      addViolation(relFile, clause.name, 'NAMESPACE_IMPORT', '<top-level>', `Default import '${clause.name.text}' from '${spec}' is forbidden`)
    }
    const nb = clause.namedBindings
    if (nb && ts.isNamespaceImport(nb)) {
      vaTraceNamespaces.add(nb.name.text)
      addViolation(relFile, nb, 'NAMESPACE_IMPORT', '<top-level>', `Namespace import '* as ${nb.name.text}' from '${spec}' is forbidden`)
      continue
    }
    if (nb && ts.isNamedImports(nb)) {
      for (const el of nb.elements) {
        const localName = el.name.text
        const importedName = el.propertyName
          ? ts.isIdentifier(el.propertyName) || ts.isStringLiteral(el.propertyName)
            ? el.propertyName.text
            : el.propertyName.getText(sf)
          : localName

        if (el.isTypeOnly) {
          addViolation(relFile, el, 'FORBIDDEN_IMPORT', '<top-level>', `Type-only import specifier '${importedName}' from '${spec}' is forbidden`)
          handledIdentNodes.add(el.name)
          if (el.propertyName && ts.isIdentifier(el.propertyName)) handledIdentNodes.add(el.propertyName)
          continue
        }

        if (el.propertyName) {
          addViolation(
            relFile,
            el,
            'ALIASED_IMPORT',
            '<top-level>',
            `Aliased import '${importedName} as ${localName}' from '${spec}' is forbidden`,
          )
          handledIdentNodes.add(el.name)
          if (ts.isIdentifier(el.propertyName)) handledIdentNodes.add(el.propertyName)
          if (HIT_FN_NAMES.has(importedName)) {
            aliasedHitNames.set(localName, importedName === 'hitD2CommonVa113c' ? 'D2Common' : 'D2Game')
          }
          continue
        }

        if (role === 'd2kern') {
          if (HIT_FN_NAMES.has(localName)) {
            if (relFile === 'src/server/index.ts') {
              addViolation(relFile, el, 'FORBIDDEN_IMPORT', '<top-level>', `Importing '${localName}' in index.ts is forbidden`)
              handledIdentNodes.add(el.name)
            } else if (!neededHelpers.has(localName) || importedHitHelpers.has(localName)) {
              addViolation(relFile, el, 'UNUSED_IMPORT', '<top-level>', `Unused or duplicate import '${localName}' in ${relFile}`)
              handledIdentNodes.add(el.name)
            } else {
              importedHitHelpers.add(localName)
              permittedHitIdentNodes.add(el.name)
            }
          } else {
            addViolation(relFile, el, 'FORBIDDEN_IMPORT', '<top-level>', `Forbidden va-trace import '${localName}' inside src/server/`)
            handledIdentNodes.add(el.name)
          }
        } else if (isHarnessRole(role)) {
          if (LIFECYCLE_FN_NAMES.has(localName)) {
            // Legitimate lifecycle import (beginVaTrace113c / endVaTrace113c / isVaTraceActive113c)
          } else {
            addViolation(relFile, el, 'FORBIDDEN_IMPORT', '<top-level>', `Forbidden import '${localName}' from '${spec}' in ${relFile}`)
            handledIdentNodes.add(el.name)
          }
        } else {
          addViolation(relFile, el, 'FORBIDDEN_IMPORT', '<top-level>', `Forbidden import '${localName}' from '${spec}' outside src/server/`)
          handledIdentNodes.add(el.name)
        }
      }
    }
  }

  // 2. Inspect top-level manifest-bound symbol bodies in `src/server/` and build permittedCallNodes
  if (role === 'd2kern' && symMap.size > 0) {
    const topBodies = new Map() // sym -> { node, body }
    for (const st of sf.statements) {
      let sym = null
      let body = null
      let declNode = st
      if (ts.isFunctionDeclaration(st) && st.name && st.body) {
        sym = st.name.text
        body = st.body
        declNode = st.name
      } else if (ts.isVariableStatement(st) && st.declarationList.declarations.length === 1) {
        const d = st.declarationList.declarations[0]
        if (
          ts.isIdentifier(d.name) &&
          d.initializer &&
          (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer)) &&
          ts.isBlock(d.initializer.body)
        ) {
          sym = d.name.text
          body = d.initializer.body
          declNode = d.name
        }
      }
      if (!sym || !symMap.has(sym)) continue
      if (topBodies.has(sym)) {
        addViolation(relFile, declNode, 'DUPLICATE_SYMBOL_DECL', sym, `Duplicate top-level declaration of bound symbol '${sym}'`)
        continue
      }
      topBodies.set(sym, { node: declNode, body })
    }

    for (const [sym, expectedEntries] of symMap.entries()) {
      const info = topBodies.get(sym)
      if (!info) {
        addViolation(relFile, sf, 'MISSING_LEADING_HIT', sym, `Missing top-level bound symbol '${sym}' in ${relFile}`)
        continue
      }

      const remaining = new Map() // key -> entry
      for (const e of expectedEntries) {
        remaining.set(`${e.module}:${e.vaNum}`, e)
      }
      const matched = new Set()
      matchedLeadingVas.set(sym, matched)

      const k = expectedEntries.length
      const limit = Math.min(k, info.body.statements.length)
      for (let i = 0; i < limit; i++) {
        const stmt = info.body.statements[i]
        if (!ts.isExpressionStatement(stmt)) continue
        const expr = stmt.expression
        if (!ts.isCallExpression(expr) || expr.questionDotToken) continue
        if (!ts.isIdentifier(expr.expression) || !HIT_FN_NAMES.has(expr.expression.text)) continue
        if (expr.arguments.length !== 1) continue
        const arg = expr.arguments[0]
        if (!ts.isNumericLiteral(arg)) continue
        const rawArgText = arg.getText(sf)
        if (!HEX_VA_LITERAL_RE.test(rawArgText)) continue
        const mod = expr.expression.text === 'hitD2CommonVa113c' ? 'D2Common' : 'D2Game'
        const vaNum = Number.parseInt(rawArgText, 16) >>> 0
        const key = `${mod}:${vaNum}`
        if (!remaining.has(key)) continue

        remaining.delete(key)
        matched.add(key)
        permittedCallNodes.add(expr)
        permittedHitIdentNodes.add(expr.expression)
        stats.legitimateHits++
        stats.uniqueLegitVasSet.add(key)
      }

      if (remaining.size > 0) {
        for (const e of remaining.values()) {
          addViolation(
            relFile,
            info.node,
            'MISSING_LEADING_HIT',
            sym,
            `Missing required leading ${e.module === 'D2Common' ? 'hitD2CommonVa113c' : 'hitD2GameVa113c'}(${e.vaHex}) in '${sym}'`,
          )
        }
      } else {
        stats.instrumentedSymbols++
      }
    }
  }

  // Helper to classify any unauthorized direct/aliased call to hitD2CommonVa113c / hitD2GameVa113c
  function classifyUnauthorizedHitCall(callNode, mod, enclosingTopSym, nestDepth) {
    if (callNode.arguments.length !== 1) {
      addViolation(
        relFile,
        callNode,
        'DYNAMIC_ARG',
        enclosingTopSym,
        `hit call must have exactly 1 8-hex-digit literal argument (found ${callNode.arguments.length})`,
      )
      return
    }
    const arg = callNode.arguments[0]
    if (!ts.isNumericLiteral(arg) || !HEX_VA_LITERAL_RE.test(arg.getText(sf))) {
      addViolation(
        relFile,
        callNode,
        'DYNAMIC_ARG',
        enclosingTopSym,
        `Non-literal or malformed VA argument '${arg.getText(sf)}' in hit call`,
      )
      return
    }

    const rawArgText = arg.getText(sf)
    const vaNum = Number.parseInt(rawArgText, 16) >>> 0
    const vaHex = '0x' + vaNum.toString(16).toUpperCase().padStart(8, '0')
    const key = `${mod}:${vaNum}`
    const manifestEntry = bindings.byModVa.get(key)

    if (!manifestEntry) {
      addViolation(
        relFile,
        callNode,
        'UNBOUND',
        enclosingTopSym,
        `Unauthorized hit for unbound/wrong-module VA ${mod}:${vaHex}`,
      )
      return
    }
    if (manifestEntry.kernFile !== relFile) {
      addViolation(
        relFile,
        callNode,
        'OF',
        enclosingTopSym,
        `Other-file hit ${mod}:${vaHex} belongs to ${manifestEntry.kernFile}::${manifestEntry.tsSymbol}`,
      )
      return
    }
    if (manifestEntry.tsSymbol !== enclosingTopSym) {
      addViolation(
        relFile,
        callNode,
        'SF',
        enclosingTopSym,
        `Same-file wrong-symbol hit ${mod}:${vaHex} belongs to '${manifestEntry.tsSymbol}', not '${enclosingTopSym}'`,
      )
      return
    }
    if (nestDepth > 0) {
      addViolation(
        relFile,
        callNode,
        'NESTED',
        enclosingTopSym,
        `Nested hit ${mod}:${vaHex} inside control-flow/closure/sub-expression of '${enclosingTopSym}'`,
      )
      return
    }
    if (matchedLeadingVas.get(enclosingTopSym)?.has(key)) {
      addViolation(
        relFile,
        callNode,
        'DUPLICATE',
        enclosingTopSym,
        `Duplicate hit ${mod}:${vaHex} inside '${enclosingTopSym}'`,
      )
      return
    }
    addViolation(
      relFile,
      callNode,
      'NL',
      enclosingTopSym,
      `Non-leading hit ${mod}:${vaHex} inside '${enclosingTopSym}'`,
    )
  }

  const K = ts.SyntaxKind
  const nestingKinds = new Set([
    K.Block,
    K.IfStatement,
    K.ForStatement,
    K.ForInStatement,
    K.ForOfStatement,
    K.WhileStatement,
    K.DoStatement,
    K.SwitchStatement,
    K.CaseClause,
    K.DefaultClause,
    K.TryStatement,
    K.CatchClause,
    K.WithStatement,
    K.ArrowFunction,
    K.FunctionExpression,
    K.FunctionDeclaration,
    K.ClassDeclaration,
    K.ClassExpression,
    K.MethodDeclaration,
    K.GetAccessor,
    K.SetAccessor,
    K.Constructor,
    K.ConditionalExpression,
    K.BinaryExpression,
  ])
  function isNestingNode(node, topBodyNode) {
    return node !== topBodyNode && nestingKinds.has(node.kind)
  }

  // 3. Full-AST recursive walk over the ENTIRE SourceFile
  function walk(node, enclosingTopSym, topBodyNode, nestDepth) {
    let nextSym = enclosingTopSym
    let nextTopBody = topBodyNode
    let nextDepth = nestDepth

    // Determine top-level symbol boundary
    if (node.parent === sf) {
      if (ts.isFunctionDeclaration(node) && node.name && node.body) {
        nextSym = node.name.text
        nextTopBody = node.body
        nextDepth = 0
      } else if (ts.isVariableStatement(node) && node.declarationList.declarations.length === 1) {
        const d = node.declarationList.declarations[0]
        if (ts.isIdentifier(d.name)) {
          nextSym = d.name.text
          if (
            d.initializer &&
            (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer)) &&
            ts.isBlock(d.initializer.body)
          ) {
            nextTopBody = d.initializer.body
            nextDepth = 0
          } else {
            nextTopBody = null
            nextDepth = 1
          }
        }
      } else if (ts.isClassDeclaration(node) && node.name) {
        nextSym = node.name.text
        nextTopBody = null
        nextDepth = 1
      }
    } else if (node !== sf) {
      // Top-level arrow/function-expr node itself is the initializer of the top-level variable;
      // do not increment depth for the top-level function expression itself, only for inner nesting.
      const isTopVarFn =
        topBodyNode !== null &&
        (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
        node.body === topBodyNode
      if (!isTopVarFn && isNestingNode(node, topBodyNode)) {
        nextDepth = nestDepth + 1
      }
    }

    // (a) ExportDeclaration re-exports
    if (ts.isExportDeclaration(node)) {
      const modSpec =
        node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) ? node.moduleSpecifier.text : null
      if (modSpec && VA_TRACE_SPEC_RE.test(modSpec)) {
        addViolation(relFile, node, 'REEXPORT', nextSym, `Re-exporting from '${modSpec}' is forbidden`)
        if (node.exportClause && ts.isNamedExports(node.exportClause)) {
          for (const el of node.exportClause.elements) {
            handledIdentNodes.add(el.name)
            if (el.propertyName && ts.isIdentifier(el.propertyName)) handledIdentNodes.add(el.propertyName)
          }
        }
      } else if (node.exportClause && ts.isNamedExports(node.exportClause)) {
        for (const el of node.exportClause.elements) {
          const origName = el.propertyName ? el.propertyName.text : el.name.text
          if (
            HIT_FN_NAMES.has(origName) ||
            HIT_FN_NAMES.has(el.name.text) ||
            aliasedHitNames.has(origName) ||
            vaTraceNamespaces.has(origName)
          ) {
            addViolation(relFile, el, 'REEXPORT', nextSym, `Re-exporting va-trace symbol '${origName}' is forbidden`)
            handledIdentNodes.add(el.name)
            if (el.propertyName && ts.isIdentifier(el.propertyName)) handledIdentNodes.add(el.propertyName)
          }
        }
      }
    }

    // (b) ExportAssignment (`export default ...`)
    if (ts.isExportAssignment(node)) {
      const { expr } = unwrapParensAndCasts(ts, node.expression)
      if (
        ts.isIdentifier(expr) &&
        (HIT_FN_NAMES.has(expr.text) || aliasedHitNames.has(expr.text) || vaTraceNamespaces.has(expr.text))
      ) {
        addViolation(relFile, node, 'REEXPORT', nextSym, `Default re-export of '${expr.text}' is forbidden`)
        handledIdentNodes.add(expr)
      }
    }

    // (c) ImportEqualsDeclaration (`import x = require(...)`)
    if (ts.isImportEqualsDeclaration(node)) {
      if (role === 'd2kern') {
        addViolation(relFile, node, 'DYNAMIC_IMPORT', nextSym, `import-equals '${node.name.text} = require(...)' is forbidden in src/server/`)
      } else if (ts.isExternalModuleReference(node.moduleReference)) {
        const spec = tryEvalStaticString(ts, node.moduleReference.expression, constStrings)
        if (spec === null || VA_TRACE_SPEC_RE.test(spec)) {
          addViolation(relFile, node, 'DYNAMIC_IMPORT', nextSym, `Forbidden import-equals targeting '${spec ?? '<dynamic>'}'`)
        }
      }
    }

    // (d) CallExpression
    if (ts.isCallExpression(node)) {
      if (permittedCallNodes.has(node)) {
        // Legitimate auto-instrumented leading hit call — nothing inside its arguments can be unsafe
        // because Step 2 verified exact single 8-hex-digit NumericLiteral.
        return
      }

      const rawCallee = node.expression
      const { expr: callee, unwrappedParen } = unwrapParensAndCasts(ts, rawCallee)

      // Dynamic `import(...)`
      if (callee.kind === ts.SyntaxKind.ImportKeyword) {
        if (role === 'd2kern') {
          addViolation(relFile, node, 'DYNAMIC_IMPORT', nextSym, 'Dynamic import() is forbidden in src/server/')
        } else {
          const spec = node.arguments.length === 1 ? tryEvalStaticString(ts, node.arguments[0], constStrings) : null
          if (spec === null) {
            // A run-time specifier can name any module; only a content-pinned existing statement may keep one.
            addViolation(relFile, node, 'DYNAMIC_IMPORT', nextSym, `Forbidden dynamic import('<non-static>')`, true)
          } else if (VA_TRACE_SPEC_RE.test(spec)) {
            addViolation(relFile, node, 'DYNAMIC_IMPORT', nextSym, `Forbidden dynamic import('${spec}')`)
          }
        }
      }

      // `require(...)` (every other `require` / `createRequire` shape is rejected by auditDynamicCode)
      const isRequireCall = ts.isIdentifier(callee) && callee.text === 'require'

      if (isRequireCall) {
        if (role === 'd2kern') {
          addViolation(relFile, node, 'DYNAMIC_IMPORT', nextSym, 'require() is forbidden in src/server/')
        } else {
          const spec = node.arguments.length === 1 ? tryEvalStaticString(ts, node.arguments[0], constStrings) : null
          if (spec === null || VA_TRACE_SPEC_RE.test(spec)) {
            addViolation(relFile, node, 'DYNAMIC_IMPORT', nextSym, `Forbidden require('${spec ?? '<non-static>'}')`)
          }
        }
      }

      // Direct, parenthesized, optional-chained, or aliased hitD2*Va113c calls
      if (ts.isIdentifier(callee) && (HIT_FN_NAMES.has(callee.text) || aliasedHitNames.has(callee.text))) {
        handledIdentNodes.add(callee)
        if (node.questionDotToken || unwrappedParen) {
          addViolation(
            relFile,
            node,
            'INDIRECT_CALL',
            nextSym,
            `Indirect/parenthesized/optional call to '${callee.text}' is forbidden`,
          )
        } else {
          const mod = HIT_FN_NAMES.has(callee.text)
            ? callee.text === 'hitD2CommonVa113c'
              ? 'D2Common'
              : 'D2Game'
            : aliasedHitNames.get(callee.text)
          // Check if this call is a standalone direct ExpressionStatement inside topBodyNode (nestDepth === 0)
          const effectiveDepth =
            nextDepth > 0 ||
            !topBodyNode ||
            !node.parent ||
            !ts.isExpressionStatement(node.parent) ||
            node.parent.parent !== topBodyNode
              ? Math.max(nextDepth, 1)
              : 0
          // Wait: if it IS a direct ExpressionStatement inside topBodyNode and nestDepth === 0, effectiveDepth is 0
          // (allowing NL / DUPLICATE classification cleanly!).
          classifyUnauthorizedHitCall(node, mod, nextSym, effectiveDepth)
        }
      } else if (ts.isPropertyAccessExpression(callee)) {
        const prop = callee.name.text
        const { expr: target } = unwrapParensAndCasts(ts, callee.expression)
        if (HIT_FN_NAMES.has(prop)) {
          addViolation(
            relFile,
            node,
            'INDIRECT_CALL',
            nextSym,
            `Member-access call '.${prop}(...)' is forbidden`,
          )
          handledIdentNodes.add(callee.name)
        } else if (
          (prop === 'call' || prop === 'apply' || prop === 'bind') &&
          ts.isIdentifier(target) &&
          (HIT_FN_NAMES.has(target.text) || aliasedHitNames.has(target.text))
        ) {
          addViolation(
            relFile,
            node,
            'INDIRECT_CALL',
            nextSym,
            `Indirect '${target.text}.${prop}(...)' invocation is forbidden`,
          )
          handledIdentNodes.add(target)
        }
      }
    }

    // (e) NewExpression (`new Function(...)`, `new hitD2GameVa113c(...)`)
    if (ts.isNewExpression(node)) {
      const { expr: callee } = unwrapParensAndCasts(ts, node.expression)
      if (ts.isIdentifier(callee) && (HIT_FN_NAMES.has(callee.text) || aliasedHitNames.has(callee.text))) {
        addViolation(relFile, node, 'INDIRECT_CALL', nextSym, `Constructing '${callee.text}' via new is forbidden`)
        handledIdentNodes.add(callee)
      }
    }

    // (f) TaggedTemplateExpression (hitD2GameVa113c`...`)
    if (ts.isTaggedTemplateExpression(node)) {
      const { expr: tag } = unwrapParensAndCasts(ts, node.tag)
      if (ts.isIdentifier(tag) && (HIT_FN_NAMES.has(tag.text) || aliasedHitNames.has(tag.text))) {
        addViolation(relFile, node, 'INDIRECT_CALL', nextSym, `Tagged template invocation of '${tag.text}' is forbidden`)
        handledIdentNodes.add(tag)
      }
    }

    // (g) ElementAccessExpression (`vt['hitD2GameVa113c']`, `vt['hitD2' + 'GameVa113c']`, ``vt[`hitD2GameVa113c`]``, `vt[dynKey]`)
    if (ts.isElementAccessExpression(node)) {
      const keyStr = tryEvalStaticString(ts, node.argumentExpression, constStrings)
      const { expr: obj } = unwrapParensAndCasts(ts, node.expression)
      if (keyStr !== null && HIT_FN_NAMES.has(keyStr)) {
        addViolation(relFile, node, 'COMPUTED_ACCESS', nextSym, `Computed property access ['${keyStr}'] is forbidden`)
      } else if (ts.isIdentifier(obj) && vaTraceNamespaces.has(obj.text)) {
        addViolation(
          relFile,
          node,
          'COMPUTED_ACCESS',
          nextSym,
          `Computed property access on va-trace namespace '${obj.text}' is forbidden`,
        )
      } else if (
        (keyStr === 'call' || keyStr === 'apply' || keyStr === 'bind') &&
        ts.isIdentifier(obj) &&
        (HIT_FN_NAMES.has(obj.text) || aliasedHitNames.has(obj.text))
      ) {
        addViolation(
          relFile,
          node,
          'INDIRECT_CALL',
          nextSym,
          `Computed indirect access '${obj.text}["${keyStr}"]' is forbidden`,
        )
        handledIdentNodes.add(obj)
      }
    }

    // (h) BindingElement destructuring (`const { hitD2GameVa113c: h } = vt`, `const { ['hitD2' + 'GameVa113c']: h } = vt`)
    if (ts.isBindingElement(node)) {
      const propText = node.propertyName
        ? getPropertyNameText(ts, node.propertyName, constStrings)
        : ts.isIdentifier(node.name)
          ? node.name.text
          : null
      if (propText !== null && HIT_FN_NAMES.has(propText)) {
        addViolation(relFile, node, 'DESTRUCTURING', nextSym, `Destructuring '${propText}' is forbidden`)
        if (node.propertyName && ts.isIdentifier(node.propertyName)) handledIdentNodes.add(node.propertyName)
        if (ts.isIdentifier(node.name)) handledIdentNodes.add(node.name)
      }
    }

    // (i) Nuclear Catch-All: EVERY Identifier matching hitD2CommonVa113c / hitD2GameVa113c outside permittedHitIdentNodes
    if (ts.isIdentifier(node) && HIT_FN_NAMES.has(node.text)) {
      if (!permittedHitIdentNodes.has(node) && !handledIdentNodes.has(node)) {
        const p = node.parent
        let cat = 'ILLEGAL_REF'
        let detail = `Unauthorized reference to '${node.text}'`
        if (
          (ts.isPropertyAccessExpression(p) && p.expression === node) ||
          ts.isParenthesizedExpression(p) ||
          ts.isTaggedTemplateExpression(p) ||
          ts.isNewExpression(p) ||
          (ts.isCallExpression(p) && p.expression === node && p.questionDotToken)
        ) {
          cat = 'INDIRECT_CALL'
          detail = `Indirect invocation/property access on '${node.text}'`
        } else if (
          ts.isVariableDeclaration(p) ||
          ts.isBinaryExpression(p) ||
          ts.isPropertyAssignment(p) ||
          ts.isShorthandPropertyAssignment(p) ||
          ts.isArrayLiteralExpression(p) ||
          ts.isReturnStatement(p) ||
          (ts.isCallExpression(p) && p.arguments.includes(node))
        ) {
          cat = 'LOCAL_ALIAS'
          detail = `Aliasing or passing '${node.text}' as a value is forbidden`
        }
        addViolation(relFile, node, cat, nextSym, detail)
      }
    }

    ts.forEachChild(node, (child) => walk(child, nextSym, nextTopBody, nextDepth))
  }

  walk(sf, '<top-level>', null, 0)
  return relativeSpecifiers
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2))
  const ts = loadTypeScript(opts.repoRoot)
  const baseRoot = opts.mode === 'audit' && opts.auditRoot ? opts.auditRoot : opts.repoRoot

  // Resolve manifest path: explicit --manifest > <auditRoot>/tools/oracle/callgraph/manifest-113c.json > <repoRoot>/...
  let manifestPath = opts.manifestPath
  if (!manifestPath) {
    const auditManifest = path.join(baseRoot, 'tools', 'oracle', 'callgraph', 'manifest-113c.json')
    if (opts.mode === 'audit' && fs.existsSync(auditManifest)) {
      manifestPath = auditManifest
    } else {
      manifestPath = path.join(opts.repoRoot, 'tools', 'oracle', 'callgraph', 'manifest-113c.json')
    }
  }

  const bindings = loadManifestBindings(manifestPath)
  const violations = []
  const countsByCategory = {}

  // Content-pinned allowlist of individual existing statements that trip a general code-shape rule.
  // An entry never applies to a hit-API rule, duplicates are forbidden, every entry must declare
  // `enclosingSymbol` (blocking statement relocation across symbols), and every entry must match its
  // exact pinned occurrence `count` (default 1) — catching stale entries and statement cloning.
  const allowlistPath = path.join(baseRoot, ...ALLOWLIST_REL.split('/'))
  const allowlist = new Map() // `${file}\n${enclosingSymbol}\n${category}\n${sha256}` -> { entry, expectedCount, used }
  if (fs.existsSync(allowlistPath)) {
    const doc = JSON.parse(fs.readFileSync(allowlistPath, 'utf8'))
    for (const entry of doc.entries || []) {
      const sym = entry.enclosingSymbol
      if (typeof sym !== 'string' || sym.length === 0) {
        violations.push({
          file: entry.file || ALLOWLIST_REL,
          line: 1,
          col: 1,
          category: 'ALLOWLIST_INVALID',
          enclosingSymbol: '<top-level>',
          detail: `Allowlist entry for ${entry.category} (${String(entry.sha256).slice(0, 12)}) is missing required 'enclosingSymbol'`,
        })
        countsByCategory.ALLOWLIST_INVALID = (countsByCategory.ALLOWLIST_INVALID || 0) + 1
        continue
      }
      const key = `${entry.file}\n${sym}\n${entry.category}\n${entry.sha256}`
      const expectedCount = entry.count === undefined ? 1 : entry.count
      if (!Number.isInteger(expectedCount) || expectedCount < 1) {
        violations.push({
          file: entry.file || ALLOWLIST_REL,
          line: 1,
          col: 1,
          category: 'ALLOWLIST_INVALID',
          enclosingSymbol: sym,
          detail: `Allowlist entry for ${entry.category} (${String(entry.sha256).slice(0, 12)}) has invalid count ${JSON.stringify(entry.count)}`,
        })
        countsByCategory.ALLOWLIST_INVALID = (countsByCategory.ALLOWLIST_INVALID || 0) + 1
        continue
      }
      if (allowlist.has(key)) {
        violations.push({
          file: entry.file,
          line: 1,
          col: 1,
          category: 'ALLOWLIST_DUPLICATE',
          enclosingSymbol: sym,
          detail: `Duplicate allowlist entry for ${entry.category} in '${sym}' (${entry.sha256.slice(0, 12)}); consolidate into a single entry with explicit 'count'`,
        })
        countsByCategory.ALLOWLIST_DUPLICATE = (countsByCategory.ALLOWLIST_DUPLICATE || 0) + 1
        continue
      }
      allowlist.set(key, { entry, expectedCount, used: 0 })
    }
  }
  const emittedAllowlist = []

  function enclosingTopLevelSymbolOf(node) {
    let cur = node
    let top = null
    while (cur) {
      if (cur.parent && ts.isSourceFile(cur.parent)) {
        top = cur
        break
      }
      cur = cur.parent
    }
    if (!top) return '<top-level>'
    if (
      (ts.isFunctionDeclaration(top) ||
        ts.isClassDeclaration(top) ||
        ts.isEnumDeclaration(top) ||
        ts.isModuleDeclaration(top)) &&
      top.name &&
      ts.isIdentifier(top.name)
    ) {
      return top.name.text
    }
    if (ts.isVariableStatement(top)) {
      let d = node
      while (d && d !== top) {
        if (ts.isVariableDeclaration(d) && d.parent === top.declarationList && ts.isIdentifier(d.name)) {
          return d.name.text
        }
        d = d.parent
      }
      const first = top.declarationList.declarations[0]
      if (first && ts.isIdentifier(first.name)) return first.name.text
    }
    return '<top-level>'
  }

  function pinnedStatementOf(node) {
    let cur = node
    while (cur && cur.parent) {
      if (
        ts.isParameter(cur) ||
        ts.isPropertyDeclaration(cur) ||
        (ts.isStatement(cur) && !ts.isBlock(cur))
      ) {
        return cur
      }
      cur = cur.parent
    }
    return node
  }

  function addViolation(file, node, category, enclosingSymbol, detail, pinnable = false) {
    let line = 1
    let col = 1
    let resolvedSym = enclosingSymbol
    if (node && typeof node.getSourceFile === 'function') {
      const sf = node.getSourceFile()
      if (sf) {
        const pos = posOf(sf, node)
        line = pos.line
        col = pos.col
        if (pinnable) {
          const pinSym = enclosingTopLevelSymbolOf(node)
          if (resolvedSym === '<top-level>') resolvedSym = pinSym
          const stmt = pinnedStatementOf(node)
          const text = stmt.getText(sf).replace(/\s+/g, ' ').trim()
          const sha256 = crypto.createHash('sha256').update(`${category}\n${text}`, 'utf8').digest('hex')
          const hit = allowlist.get(`${file}\n${pinSym}\n${category}\n${sha256}`)
          if (hit) {
            hit.used++
            return
          }
          emittedAllowlist.push({
            file,
            enclosingSymbol: pinSym,
            category,
            sha256,
            statement: text.length > 160 ? `${text.slice(0, 157)}...` : text,
          })
        }
      }
    }
    violations.push({ file, line, col, category, enclosingSymbol: resolvedSym, detail })
    countsByCategory[category] = (countsByCategory[category] || 0) + 1
  }

  // Declared dependencies of the audited root: the only bare specifiers non-kernel code may import.
  const env = { allowedPackages: new Set() }
  try {
    const rootPkg = JSON.parse(fs.readFileSync(path.join(baseRoot, 'package.json'), 'utf8'))
    for (const group of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
      for (const name of Object.keys(rootPkg[group] || {})) env.allowedPackages.add(name)
    }
  } catch {
    // No readable package.json: no bare package specifier is allowed.
  }

  const stats = {
    auditedFiles: 0,
    auditedFilesByRole: {},
    instrumentedSymbols: 0,
    legitimateHits: 0,
    uniqueLegitVasSet: new Set(),
    dirtyPass1Files: 0,
  }

  const kernDir = path.join(baseRoot, 'src', 'server')
  const scope = opts.mode !== 'audit' ? 'full-tree' : opts.auditFiles.length > 0 ? 'audit-file' : 'audit-root'
  const followImports = scope !== 'audit-file'

  const queue = [] // Array<{ absFile, relFile, runPass1 }>
  const queued = new Set()
  function enqueue(absFile, runPass1) {
    if (queued.has(absFile)) return
    queued.add(absFile)
    // The running gate script itself is the trust root and is not self-audited.
    if (absFile === __filename) return
    queue.push({ absFile, relFile: relPosix(baseRoot, absFile), runPass1 })
  }

  const configFiles = [] // package.json / tsconfig*.json seen while walking

  /** Reject directory entries that a loader could use to bypass or shadow audited modules. */
  function inspectEntry(abs, ent) {
    const rel = relPosix(baseRoot, abs)
    if (ent.isSymbolicLink()) {
      addViolation(rel, null, 'FORBIDDEN_SOURCE_FILE', '<top-level>', `Symlink inside an audited tree: ${rel}`)
      return
    }
    if (ent.name === 'node_modules') {
      addViolation(rel, null, 'FORBIDDEN_SOURCE_FILE', '<top-level>', `Nested node_modules inside an audited tree: ${rel}`)
      return
    }
    if (VA_TRACE_STEM_RE.test(ent.name) && rel !== VA_TRACE_DEF_REL) {
      addViolation(rel, null, 'VA_TRACE_TAMPER', '<top-level>', `Shadow module/directory for va-trace-113c: ${rel}`)
    }
    if (ent.isFile() && rel.startsWith(KERN_PREFIX) && isSourceFileName(ent.name) && !ent.name.endsWith('.ts')) {
      addViolation(rel, null, 'FORBIDDEN_SOURCE_FILE', '<top-level>', `Only .ts sources may exist inside src/server/: ${rel}`)
    }
    if (ent.isFile() && VITEST_WORKSPACE_OR_PROJECTS_RE.test(ent.name)) {
      addViolation(rel, null, 'ALIAS_CONFIG', '<top-level>', `Vitest workspace/projects file is forbidden: ${rel}`)
    }
    if (ent.isFile() && ANY_VITEST_CONFIG_RE.test(ent.name) && rel !== 'vitest.config.ts') {
      addViolation(rel, null, 'ALIAS_CONFIG', '<top-level>', `Shadow or non-root Vitest config file is forbidden: ${rel}`)
    }
    if (ent.isFile() && ANY_VITE_CONFIG_RE.test(ent.name) && rel !== 'vite.config.ts') {
      addViolation(rel, null, 'ALIAS_CONFIG', '<top-level>', `Shadow or non-root Vite config file is forbidden: ${rel}`)
    }
    if (ent.isFile() && (ent.name === 'package.json' || TSCONFIG_RE.test(ent.name))) {
      configFiles.push(abs)
    }
  }

  /**
   * Whole tree, default-deny: the kernel first (+ Pass 1 when requested), then every other source file
   * under the root. Only the pinned local-output directories at the top level are not walked.
   */
  function enqueueWholeTree(withPass1) {
    const seenKernRel = new Set()
    for (const absFile of collectSourceFiles(kernDir, [], inspectEntry).sort()) {
      const relFile = relPosix(baseRoot, absFile)
      seenKernRel.add(relFile)
      const runPass1 =
        withPass1 && relFile.endsWith('.ts') && relFile !== VA_TRACE_DEF_REL && relFile !== 'src/server/index.ts'
      enqueue(absFile, runPass1)
    }
    if (fs.existsSync(kernDir)) {
      for (const expectedRel of bindings.byFile.keys()) {
        if (!seenKernRel.has(expectedRel)) {
          addViolation(expectedRel, null, 'MISSING_MANIFEST_FILE', '<top-level>', `Manifest-bound file missing on disk: ${expectedRel}`)
        }
      }
      if (!seenKernRel.has(VA_TRACE_DEF_REL)) {
        addViolation(VA_TRACE_DEF_REL, null, 'VA_TRACE_TAMPER', '<top-level>', `Pinned trace module missing on disk: ${VA_TRACE_DEF_REL}`)
      }
    }
    // Every file is parsed; there is deliberately no text prefilter and no per-directory opt-in.
    const rest = []
    for (const ent of fs.readdirSync(baseRoot, { withFileTypes: true })) {
      if (UNWALKED_TOP_LEVEL_DIRS.has(ent.name)) continue
      const abs = path.join(baseRoot, ent.name)
      inspectEntry(abs, ent)
      if (ent.isSymbolicLink()) continue
      if (ent.isDirectory()) {
        collectSourceFiles(abs, rest, (childAbs, childEnt) => {
          if (childAbs !== kernDir && !isInsideDir(kernDir, childAbs)) inspectEntry(childAbs, childEnt)
        })
      } else if (ent.isFile() && isSourceFileName(ent.name)) {
        rest.push(abs)
      }
    }
    for (const absFile of rest.sort()) enqueue(absFile, false)
    auditModuleResolutionConfig()
  }

  /** Alias / package-resolution configuration that could map a specifier onto the kernel. */
  function auditModuleResolutionConfig() {
    const flag = (abs, detail) => addViolation(relPosix(baseRoot, abs), null, 'ALIAS_CONFIG', '<top-level>', detail)
    const seenTsconfig = new Set()
    const checkTsconfig = (abs) => {
      if (seenTsconfig.has(abs)) return
      seenTsconfig.add(abs)
      const parsed = ts.parseConfigFileTextToJson(abs, fs.readFileSync(abs, 'utf8'))
      if (parsed.error || !parsed.config || typeof parsed.config !== 'object') {
        flag(abs, 'Unreadable TypeScript project configuration')
        return
      }
      const co = parsed.config.compilerOptions
      if (co && typeof co === 'object') {
        for (const key of ['paths', 'baseUrl', 'rootDirs', 'jsxImportSource', 'plugins', 'typeRoots']) {
          if (co[key] !== undefined) flag(abs, `compilerOptions.${key} can remap or inject module resolution and is forbidden`)
        }
        if (Array.isArray(co.types)) {
          for (const t of co.types) {
            if (typeof t !== 'string' || /[/.:\\]/.test(t)) {
              flag(abs, `compilerOptions.types entry ${JSON.stringify(t)} must be a bare package name, not a path or URL`)
            }
          }
        }
      }
      const ext = parsed.config.extends
      for (const e of Array.isArray(ext) ? ext : ext !== undefined ? [ext] : []) {
        if (typeof e !== 'string' || !isRelativeSpecifier(e)) {
          flag(abs, `'extends' must be a relative path inside the audited root (found ${JSON.stringify(e)})`)
          continue
        }
        const base = path.resolve(path.dirname(abs), e)
        const target = isRegularFile(base) ? base : base + '.json'
        if (!isRegularFile(target) || !isInsideDir(baseRoot, target)) {
          flag(abs, `'extends' target ${JSON.stringify(e)} is missing or outside the audited root`)
        } else {
          checkTsconfig(target)
        }
      }
    }
    for (const abs of configFiles) {
      if (path.basename(abs) !== 'package.json') {
        checkTsconfig(abs)
        continue
      }
      let pkg
      try {
        pkg = JSON.parse(fs.readFileSync(abs, 'utf8'))
      } catch {
        flag(abs, 'Unreadable package.json')
        continue
      }
      if (!pkg || typeof pkg !== 'object') continue
      for (const key of ['imports', 'exports', 'workspaces', 'browser', 'main', 'module']) {
        if (pkg[key] !== undefined) flag(abs, `package.json '${key}' can remap module specifiers and is forbidden`)
      }
      for (const group of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'overrides', 'resolutions']) {
        const deps = pkg[group]
        if (!deps || typeof deps !== 'object') continue
        for (const [name, spec] of Object.entries(deps)) {
          if (typeof spec !== 'string' || LOCAL_DEP_SPEC_RE.test(spec) || spec.startsWith('.') || spec.startsWith('/')) {
            flag(abs, `package.json ${group}['${name}'] must be a registry version, not a local or structured specifier`)
          }
        }
      }
    }
    // Installed packages that are links back into the audited tree.
    const nm = path.join(baseRoot, 'node_modules')
    let realRoot
    try {
      realRoot = fs.realpathSync(baseRoot)
    } catch {
      realRoot = baseRoot
    }
    const checkLink = (abs) => {
      let real
      try {
        if (!fs.lstatSync(abs).isSymbolicLink()) return
        real = fs.realpathSync(abs)
      } catch {
        return
      }
      if (isInsideDir(realRoot, real) && !real.split(path.sep).includes('node_modules')) {
        flag(abs, 'Installed package is a link into the audited tree')
      }
    }
    let entries = []
    try {
      entries = fs.readdirSync(nm)
    } catch {
      entries = []
    }
    for (const name of entries) {
      if (name === '.bin') continue
      const abs = path.join(nm, name)
      if (name.startsWith('@')) {
        let scoped = []
        try {
          scoped = fs.readdirSync(abs)
        } catch {
          scoped = []
        }
        for (const sub of scoped) checkLink(path.join(abs, sub))
      } else {
        checkLink(abs)
      }
    }
  }

  if (scope === 'full-tree') {
    enqueueWholeTree(true)
  } else if (scope === 'audit-file') {
    for (const rawPath of opts.auditFiles) {
      // Relative paths belong to --audit-root when one is given; they never fall back to another tree.
      const absFile = path.isAbsolute(rawPath)
        ? path.normalize(rawPath)
        : opts.auditRoot
          ? path.resolve(opts.auditRoot, rawPath)
          : path.resolve(rawPath)
      if (!isInsideDir(baseRoot, absFile)) {
        throw new Error(`--audit-file ${rawPath} resolves outside the audited root ${baseRoot}`)
      }
      const st = fs.lstatSync(absFile)
      if (!st.isFile()) {
        throw new Error(`--audit-file ${rawPath} is not a regular file`)
      }
      enqueue(absFile, false)
    }
  } else {
    enqueueWholeTree(false)
  }

  const pendingWrites = [] // Array<{ absFile, text }>
  // Harness pinning inputs: per non-kernel file, its direct kernel imports and non-kernel import edges.
  const kernelImportsOf = new Map() // relFile -> Set<`${kernRel}::${name}`>
  const nonKernelEdgesOf = new Map() // relFile -> Set<relFile>
  const importersOf = new Map() // targetRel -> Array<{ importerRel, node }>
  const lifecycleImporters = new Set() // relFiles that import the trace lifecycle
  const setupFileTargets = new Set() // relFiles loaded via vitest.config setupFiles/globalSetup
  const firstNonNodeImportTarget = new Map() // relFile -> resolved relFile | raw spec | null

  function findFirstNonNodeValueImport(sf, absFile) {
    for (const st of sf.statements) {
      if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier)) continue
      const clause = st.importClause
      if (clause) {
        if (clause.isTypeOnly) continue
        const nb = clause.namedBindings
        if (
          !clause.name &&
          nb &&
          ts.isNamedImports(nb) &&
          nb.elements.length > 0 &&
          nb.elements.every((el) => el.isTypeOnly)
        ) {
          continue
        }
      }
      const spec = st.moduleSpecifier.text
      const isNodeScheme = spec.startsWith('node:')
      const bare = isNodeScheme ? spec.slice(5) : spec
      const builtinRoot = normalizeBuiltinSpecifier(spec)
      if (
        NODE_BUILTIN_MODULES.has(bare) ||
        (isNodeScheme &&
          (NODE_BUILTIN_MODULES.has(builtinRoot) ||
            (ALLOWED_NODE_SCHEME_ONLY_BUILTINS.has(spec) && NODE_BUILTIN_MODULES.has(spec))))
      ) {
        continue
      }
      if (isRelativeSpecifier(spec)) {
        const targets = resolveRelativeSpecifier(absFile, spec)
        return targets.length === 1 ? relPosix(baseRoot, targets[0]) : spec
      }
      return spec
    }
    return null
  }
  let realBaseRoot = baseRoot
  try {
    realBaseRoot = fs.realpathSync(baseRoot)
  } catch {
    realBaseRoot = baseRoot
  }

  function importedNamesOf(node) {
    if (ts.isImportDeclaration(node)) {
      const names = []
      const clause = node.importClause
      if (!clause) return ['<side-effect>']
      if (clause.name) names.push('default')
      const nb = clause.namedBindings
      if (nb && ts.isNamespaceImport(nb)) names.push('*')
      if (nb && ts.isNamedImports(nb)) {
        for (const el of nb.elements) names.push((el.propertyName ?? el.name).text)
      }
      return names
    }
    if (ts.isExportDeclaration(node) && node.exportClause && ts.isNamedExports(node.exportClause)) {
      return node.exportClause.elements.map((el) => (el.propertyName ?? el.name).text)
    }
    return ['*']
  }

  for (let qi = 0; qi < queue.length; qi++) {
    const { absFile, relFile, runPass1 } = queue[qi]
    const orig = fs.readFileSync(absFile, 'utf8')
    const kind = scriptKindForFile(ts, absFile)
    let sf = ts.createSourceFile(absFile, orig, ts.ScriptTarget.Latest, true, kind)

    if (runPass1) {
      const symMap = bindings.byFile.get(relFile) || new Map()
      const p1 = runPass1OnFile(ts, sf, orig, absFile, relFile, kernDir, symMap)
      if (p1.missingSymbol) {
        addViolation(
          relFile,
          sf,
          'MISSING_LEADING_HIT',
          p1.missingSymbol,
          `Missing top-level symbol '${p1.missingSymbol}' in ${relFile}`,
        )
      } else if (p1.changed) {
        stats.dirtyPass1Files++
        if (opts.mode === 'apply') {
          // Buffered: nothing reaches the disk unless the whole post-edit tree passes Pass 2.
          pendingWrites.push({ absFile, text: p1.nextText })
          sf = ts.createSourceFile(absFile, p1.nextText, ts.ScriptTarget.Latest, true, kind)
        } else {
          addViolation(relFile, sf, 'PASS1_DRIFT', '<top-level>', `Out-of-date Pass 1 instrumentation in ${relFile}`)
        }
      }
    }

    // Fail closed when the parser had to recover: the audited AST must be the code that runs.
    if (sf.parseDiagnostics && sf.parseDiagnostics.length > 0) {
      const d = sf.parseDiagnostics[0]
      const lc = sf.getLineAndCharacterOfPosition(d.start ?? 0)
      violations.push({
        file: relFile,
        line: lc.line + 1,
        col: lc.character + 1,
        category: 'PARSE_ERROR',
        enclosingSymbol: '<top-level>',
        detail: `Source does not parse cleanly (${sf.parseDiagnostics.length} syntax error(s))`,
      })
      countsByCategory.PARSE_ERROR = (countsByCategory.PARSE_ERROR || 0) + 1
    }

    const role = classifyFileRole(relFile)
    firstNonNodeImportTarget.set(relFile, findFirstNonNodeValueImport(sf, absFile))
    const relativeSpecifiers = runPass2OnFile(ts, sf, relFile, bindings, stats, addViolation, env)
    stats.auditedFiles++
    stats.auditedFilesByRole[role] = (stats.auditedFilesByRole[role] || 0) + 1

    const isKernelFile = role === 'd2kern' || role === 'va-trace-def'
    for (const { node, spec, fromSetupFiles } of relativeSpecifiers) {
      const targets = resolveRelativeSpecifier(absFile, spec)
      for (const target of targets) {
        const targetRel = relPosix(baseRoot, target)
        if (fromSetupFiles) setupFileTargets.add(targetRel)
        let impList = importersOf.get(targetRel)
        if (!impList) importersOf.set(targetRel, (impList = []))
        impList.push({ importerRel: relFile, node })
      }
      if (!isKernelFile) {
        for (const target of targets) {
          const targetRel = relPosix(baseRoot, target)
          if (targetRel === VA_TRACE_DEF_REL) {
            lifecycleImporters.add(relFile)
          } else if (targetRel.startsWith(KERN_PREFIX)) {
            let set = kernelImportsOf.get(relFile)
            if (!set) kernelImportsOf.set(relFile, (set = new Set()))
            for (const name of importedNamesOf(node)) set.add(`${targetRel}::${name}`)
          } else {
            let set = nonKernelEdgesOf.get(relFile)
            if (!set) nonKernelEdgesOf.set(relFile, (set = new Set()))
            set.add(targetRel)
          }
        }
      }
      if (targets.length === 0) {
        if (fromSetupFiles) {
          addViolation(relFile, node, 'ALIAS_CONFIG', '<top-level>', `Bundler/test-runner setup file '${spec}' does not resolve to an auditable source file`)
          continue
        }
        // Fail closed: a relative specifier must name code the gate can read now, or a plain data asset.
        const assetPath = path.resolve(path.dirname(absFile), spec.replace(/[?#].*$/, ''))
        const assetExt = path.extname(assetPath).toLowerCase()
        if (!isRegularFile(assetPath) || JS_TS_EXTS.has(assetExt) || assetExt === '.node' || assetExt === '.wasm') {
          addViolation(relFile, node, 'UNRESOLVED_IMPORT', '<top-level>', `Relative import '${spec}' does not resolve to an auditable source file or a data asset`)
        }
        continue
      }
      if (followImports) {
        for (const target of targets) {
          const targetRel = relPosix(baseRoot, target)
          if (target.split(path.sep).includes('node_modules')) {
            addViolation(relFile, node, 'FORBIDDEN_IMPORT', '<top-level>', `Relative import '${spec}' targeting node_modules is forbidden`)
            continue
          }
          if (!isInsideDir(baseRoot, target)) {
            addViolation(relFile, node, fromSetupFiles ? 'ALIAS_CONFIG' : 'IMPORT_ESCAPE', '<top-level>', `Import '${spec}' resolves outside the audited root`)
            continue
          }
          const topDir = targetRel.split('/')[0]
          if (fromSetupFiles && UNWALKED_TOP_LEVEL_DIRS.has(topDir)) {
            addViolation(relFile, node, 'ALIAS_CONFIG', '<top-level>', `Bundler/test-runner setup file '${spec}' may not target unwalked directory '${topDir}'`)
            continue
          }
          let realTarget = target
          try {
            if (fs.lstatSync(target).isSymbolicLink()) {
              addViolation(relFile, node, 'FORBIDDEN_SOURCE_FILE', '<top-level>', `Import '${spec}' targets a symlink: ${targetRel}`)
              continue
            }
            realTarget = fs.realpathSync(target)
          } catch {
            addViolation(relFile, node, 'UNRESOLVED_IMPORT', '<top-level>', `Import '${spec}' cannot be resolved cleanly on disk`)
            continue
          }
          if (!isInsideDir(realBaseRoot, realTarget) || realTarget.split(path.sep).includes('node_modules')) {
            addViolation(relFile, node, 'IMPORT_ESCAPE', '<top-level>', `Import '${spec}' resolves outside the audited root via symlink`)
            continue
          }
          if (relPosix(realBaseRoot, realTarget) !== targetRel) {
            addViolation(relFile, node, 'FORBIDDEN_SOURCE_FILE', '<top-level>', `Import '${spec}' traverses a symlink: ${targetRel}`)
            continue
          }
          if (queued.has(target)) continue
          enqueue(target, false)
        }
      }
    }
  }

  // Overuse (statement cloning beyond pinned `count`) is always an error in every scope.
  for (const { entry, expectedCount, used } of allowlist.values()) {
    if (used > expectedCount) {
      violations.push({
        file: entry.file,
        line: 1,
        col: 1,
        category: 'ALLOWLIST_OVERUSE',
        enclosingSymbol: '<top-level>',
        detail: `Allowlist entry for ${entry.category} (${entry.sha256.slice(0, 12)}) matched ${used} time(s), exceeding pinned count ${expectedCount}`,
      })
      countsByCategory.ALLOWLIST_OVERUSE = (countsByCategory.ALLOWLIST_OVERUSE || 0) + 1
    }
  }

  // Stale/underused allowlist entries are errors, and capability-isolated allowlist files (DYNAMIC_IMPORT /
  // DYNAMIC_EVAL) may only be imported from their pinned allowedImporterPrefixes (fail-closed default []).
  const restrictedCapabilityFiles = new Map() // relFile -> Array<prefix>
  if (scope !== 'audit-file') {
    for (const { entry, expectedCount, used } of allowlist.values()) {
      if (used < expectedCount) {
        violations.push({
          file: entry.file,
          line: 1,
          col: 1,
          category: 'ALLOWLIST_STALE',
          enclosingSymbol: '<top-level>',
          detail:
            used === 0
              ? `Allowlist entry for ${entry.category} (${entry.sha256.slice(0, 12)}) no longer matches any statement`
              : `Allowlist entry for ${entry.category} (${entry.sha256.slice(0, 12)}) matched ${used} time(s), fewer than pinned count ${expectedCount}`,
        })
        countsByCategory.ALLOWLIST_STALE = (countsByCategory.ALLOWLIST_STALE || 0) + 1
      }
      const needsImporterIsolation =
        CAPABILITY_ISOLATED_CATEGORIES.has(entry.category) ||
        (entry.file.startsWith('src/client/') && entry.category === 'META_ACCESS') ||
        Array.isArray(entry.allowedImporterPrefixes)
      if (needsImporterIsolation) {
        const prefixes = Array.isArray(entry.allowedImporterPrefixes) ? entry.allowedImporterPrefixes : []
        const prev = restrictedCapabilityFiles.get(entry.file)
        if (!prev) {
          restrictedCapabilityFiles.set(entry.file, prefixes)
        } else {
          // Intersect if multiple capability/isolated entries exist for the same file.
          restrictedCapabilityFiles.set(
            entry.file,
            prev.filter((p) => prefixes.includes(p)),
          )
        }
      }
    }
    for (const [targetRel, allowedPrefixes] of restrictedCapabilityFiles.entries()) {
      const visited = new Set([targetRel])
      const work = [targetRel]
      while (work.length > 0) {
        const cur = work.pop()
        for (const { importerRel, node } of importersOf.get(cur) || []) {
          const permitted = allowedPrefixes.some((prefix) =>
            prefix.endsWith('/') ? importerRel.startsWith(prefix) : importerRel === prefix,
          )
          if (!permitted) {
            addViolation(
              importerRel,
              node,
              'FORBIDDEN_IMPORT',
              '<top-level>',
              `Transitively importing capability-allowlisted file '${targetRel}' from '${importerRel}' (via '${cur}') is forbidden`,
            )
          } else if (!visited.has(importerRel)) {
            visited.add(importerRel)
            work.push(importerRel)
          }
        }
      }
    }
  }

  // Harness pinning: every non-test file that drives the trace (imports its lifecycle) has the set of
  // kernel symbols reachable through its non-kernel import closure pinned by digest, and the core K6
  // replay/exemption/Vitest-setup trust chain is content-pinned by SHA-256 (`pinnedRunnerFiles`).
  const harnessPins = {}
  const actualRunnerDigests = {}
  if (scope !== 'audit-file') {
    for (const relFile of [...lifecycleImporters].sort()) {
      const seen = new Set()
      const stack = [relFile]
      const symbols = new Set()
      while (stack.length > 0) {
        const cur = stack.pop()
        if (seen.has(cur)) continue
        seen.add(cur)
        if (restrictedCapabilityFiles.has(cur)) {
          violations.push({
            file: relFile,
            line: 1,
            col: 1,
            category: 'FORBIDDEN_IMPORT',
            enclosingSymbol: '<top-level>',
            detail: `Trace-driving file transitively reaches capability-allowlisted file '${cur}'`,
          })
          countsByCategory.FORBIDDEN_IMPORT = (countsByCategory.FORBIDDEN_IMPORT || 0) + 1
        }
        for (const sym of kernelImportsOf.get(cur) || []) symbols.add(sym)
        for (const next of nonKernelEdgesOf.get(cur) || []) stack.push(next)
      }
      if (relFile.startsWith('tests/')) continue
      const list = [...symbols].sort()
      harnessPins[relFile] = {
        sha256: crypto.createHash('sha256').update(list.join('\n'), 'utf8').digest('hex'),
        kernelSymbols: list,
      }
    }
    const pinsPath = path.join(baseRoot, ...HARNESS_PINS_REL.split('/'))
    let pinsDoc = {}
    if (fs.existsSync(pinsPath)) {
      pinsDoc = JSON.parse(fs.readFileSync(pinsPath, 'utf8')) || {}
    }
    const pinned = pinsDoc.pins || {}
    const pinnedRunners = pinsDoc.pinnedRunnerFiles || {}
    const pinViolation = (file, detail) => {
      violations.push({ file, line: 1, col: 1, category: 'HARNESS_PIN', enclosingSymbol: '<top-level>', detail })
      countsByCategory.HARNESS_PIN = (countsByCategory.HARNESS_PIN || 0) + 1
    }
    for (const [relFile, actual] of Object.entries(harnessPins)) {
      const want = pinned[relFile]
      if (!want) {
        pinViolation(relFile, `Trace-driving file has no pinned kernel-import digest in ${HARNESS_PINS_REL}`)
      } else if (want.sha256 !== actual.sha256) {
        pinViolation(relFile, `Kernel symbols reachable from this trace-driving file changed (pinned ${String(want.sha256).slice(0, 12)}, now ${actual.sha256.slice(0, 12)}, ${actual.kernelSymbols.length} symbols)`)
      }
    }
    for (const relFile of Object.keys(pinned)) {
      if (!harnessPins[relFile]) pinViolation(relFile, 'Pinned trace-driving file no longer exists or no longer imports the trace lifecycle')
    }
    // Content-digest pins for core K6 replay & exemption measurement runners.
    const runnerFilesToCheck = new Set(Object.keys(pinnedRunners))
    for (const relFile of PINNED_K6_RUNNER_FILES) {
      if (isRegularFile(path.join(baseRoot, ...relFile.split('/')))) {
        runnerFilesToCheck.add(relFile)
      }
    }
    for (const relFile of [...runnerFilesToCheck].sort()) {
      const absRunner = path.join(baseRoot, ...relFile.split('/'))
      if (!isRegularFile(absRunner)) {
        pinViolation(relFile, `Pinned runner file is missing on disk: ${relFile}`)
        continue
      }
      const actualSha = sha256Normalized(fs.readFileSync(absRunner, 'utf8'))
      actualRunnerDigests[relFile] = actualSha
      const wantSha = pinnedRunners[relFile]
      if (!wantSha) {
        pinViolation(relFile, `Core K6 runner/exemption file has no content digest in ${HARNESS_PINS_REL} (pinnedRunnerFiles)`)
      } else if (wantSha !== actualSha) {
        pinViolation(relFile, `Pinned runner file content changed (pinned ${String(wantSha).slice(0, 12)}, now ${actualSha.slice(0, 12)})`)
      }
    }
    // Pre-load ordering guard: Vitest setupFiles and pinned non-test K6 drivers importing va-trace-113c.ts
    // must import va-trace-113c.ts as their very first non-node: static import so builtin primitives are
    // captured before any setup or application module evaluates.
    const mustLoadTraceFirst = new Set(setupFileTargets)
    for (const relFile of PINNED_K6_RUNNER_FILES) {
      if (lifecycleImporters.has(relFile) && !relFile.startsWith('tests/')) {
        mustLoadTraceFirst.add(relFile)
      }
    }
    for (const relFile of [...mustLoadTraceFirst].sort()) {
      const firstTarget = firstNonNodeImportTarget.get(relFile)
      if (firstTarget !== VA_TRACE_DEF_REL) {
        pinViolation(
          relFile,
          `File must import '${VA_TRACE_DEF_REL}' as its very first non-node: static import (found ${JSON.stringify(firstTarget ?? null)})`,
        )
      }
    }
  }

  if (opts.emit) {
    let payload
    if (opts.emit === 'allowlist') {
      const grouped = new Map()
      for (const e of emittedAllowlist) {
        const k = `${e.file}\n${e.enclosingSymbol}\n${e.category}\n${e.sha256}`
        const cur = grouped.get(k)
        if (cur) {
          cur.count = (cur.count || 1) + 1
        } else {
          grouped.set(k, { ...e })
        }
      }
      payload = {
        note: 'Candidate entries only; every entry must be reviewed before it is committed.',
        entries: [...grouped.values()],
      }
    } else {
      payload = { pins: harnessPins, pinnedRunnerFiles: actualRunnerDigests }
    }
    process.stdout.write(JSON.stringify(payload, null, 2) + '\n')
    process.exit(0)
  }

  let appliedFiles = 0
  if (opts.mode === 'apply' && violations.length === 0) {
    for (const w of pendingWrites) {
      fs.writeFileSync(w.absFile, w.text, 'utf8')
      appliedFiles++
    }
  }

  violations.sort((a, b) =>
    a.file !== b.file
      ? a.file < b.file
        ? -1
        : 1
      : a.line !== b.line
        ? a.line - b.line
        : a.col !== b.col
          ? a.col - b.col
          : a.category < b.category
            ? -1
            : a.category > b.category
              ? 1
              : 0,
  )

  const ok = violations.length === 0 && (opts.mode !== 'check' || stats.dirtyPass1Files === 0)
  const report = {
    ok,
    mode: opts.mode,
    scope,
    auditedFiles: stats.auditedFiles,
    auditedFilesByRole: stats.auditedFilesByRole,
    expectedBoundSymbols: bindings.expectedBoundSymbols,
    expectedBoundVas: bindings.expectedBoundVas,
    instrumentedSymbols: stats.instrumentedSymbols,
    legitimateHits: stats.legitimateHits,
    uniqueLegitVas: stats.uniqueLegitVasSet.size,
    dirtyPass1Files: stats.dirtyPass1Files,
    appliedFiles,
    countsByCategory,
    violations,
  }

  if (opts.json) {
    process.stdout.write(JSON.stringify(report, null, 2) + '\n')
    process.exit(ok ? 0 : 1)
  }

  if (!ok) {
    for (const v of violations) {
      console.error(`${v.file}:${v.line}:${v.col} [${v.category}] (${v.enclosingSymbol}) — ${v.detail}`)
    }
    const label = opts.mode === 'apply' ? 'APPLY FAILED' : opts.mode === 'audit' ? 'AUDIT FAILED' : 'CHECK FAILED'
    console.error(
      `[instrument-va-trace] ${label}: ${violations.length} violation(s), ${stats.dirtyPass1Files} dirty Pass 1 file(s)`,
    )
    process.exit(1)
  }

  if (opts.mode === 'apply') {
    console.log(
      `[instrument-va-trace] APPLY OK: updated ${appliedFiles} file(s) (${stats.instrumentedSymbols} instrumented kernel symbols, ${stats.legitimateHits} legitimate VA hits, 0 unauthorized hits)`,
    )
  } else if (opts.mode === 'audit') {
    console.log(
      `[instrument-va-trace] ${scope === 'audit-file' ? 'PARTIAL AUDIT OK' : 'AUDIT OK'} (${stats.auditedFiles} audited files, ${stats.instrumentedSymbols} instrumented kernel symbols, ${stats.legitimateHits} legitimate VA hits, 0 unauthorized hits)`,
    )
  } else {
    console.log(
      `[instrument-va-trace] CHECK OK (${stats.instrumentedSymbols} instrumented kernel symbols, ${stats.legitimateHits} legitimate VA hits, 0 unauthorized hits)`,
    )
  }
}

try {
  main()
} catch (err) {
  console.error(`[instrument-va-trace] FATAL: ${err instanceof Error ? err.message : String(err)}`)
  process.exit(2)
}
