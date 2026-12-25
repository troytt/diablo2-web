/**
 * `#2053`: Shared play-recording manifest schema, strict validator, atomic persistence,
 * directory resolution, and null-safe divergence ratchet helpers for both manual
 * (`tests/fixtures/oracle/play/recordings/`) and K7 bot
 * (`tests/fixtures/oracle/play/bot-recordings/`) recording directories.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../..')
let atomicTempSeq = 0

export const MANUAL_PLAY_RECORDINGS_DIR = join(REPO_ROOT, 'tests/fixtures/oracle/play/recordings')
export const BOT_PLAY_RECORDINGS_DIR = join(REPO_ROOT, 'tests/fixtures/oracle/play/bot-recordings')
export const PLAY_RECORDING_MANIFEST_FILENAME = 'manifest.json'

/** First DLL frame of the strict lockstep window (matches `PLAY_RECORDING_FIRST_LOCKSTEP_FRAME`). */
const PLAY_RECORDING_FIRST_LOCKSTEP_FRAME_LOCAL = 3

export type PlayRecordingOutcome = 'zero-divergence' | 'diverged' | 'blocked'
export type PlayRecordingDirectoryMode = 'manual' | 'bot'

export interface PlayRecordingManifestEntry {
  readonly name: string
  /** Required & unique integer Gitea issue on manual recordings (e.g. `2038`); optional on bot recordings (required only on Q2 documented exceptions). */
  readonly issue?: number
  readonly frames: number
  readonly inputs: number
  readonly dllFramesCompared: number
  dllMatchingFrames: number
  /** First frame (from F3 on) whose S2C packets differ from real DLL; `null` = full lockstep. */
  dllFirstDivergence: number | null
  /** First frame whose players/monsters (`id,class,mode,x,y,seedLo,seedHi`) differ from real DLL; `null` = identical every frame. */
  dllFirstStateDivergence: number | null
  // --- Optional K7 bot metadata (omitted on manual entries) ---
  readonly outcome?: PlayRecordingOutcome
  readonly cellId?: string
  readonly group?: string
  /**
   * Why a `diverged` / `blocked` bot cell is accepted as a documented exception. Requires a
   * tracked Gitea `issue` and an `exceptionKbProof`; never valid on a zero-divergence entry.
   */
  readonly exceptionReason?: string
  /**
   * Repo-relative markdown document under `kb/` holding the 1.13c disassembly proof for the exception.
   * Required together with `exceptionReason`; the file must exist on disk.
   */
  readonly exceptionKbProof?: string
  readonly blockedFunction?: string
  readonly blockedError?: string
  readonly frozenAt?: string
}

export interface PlayRecordingManifest {
  readonly recordings: PlayRecordingManifestEntry[]
}

export interface WritePlayRecordingManifestOptions {
  /** Override deterministic name sorting (`true` = sort by `name`; `false` = preserve order). */
  readonly sortByName?: boolean
}

export interface PlayRecordingDirectoryAudit {
  readonly mode: PlayRecordingDirectoryMode
  readonly dir: string
  readonly manifest: PlayRecordingManifest
  readonly bundleNames: readonly string[]
  readonly traceNames: readonly string[]
  readonly errors: readonly string[]
}

const ALLOWED_TOP_LEVEL_KEYS: ReadonlySet<string> = new Set(['recordings'])
const ALLOWED_ENTRY_KEYS: ReadonlySet<string> = new Set([
  'name',
  'issue',
  'frames',
  'inputs',
  'dllFramesCompared',
  'dllMatchingFrames',
  'dllFirstDivergence',
  'dllFirstStateDivergence',
  'outcome',
  'cellId',
  'group',
  'exceptionReason',
  'exceptionKbProof',
  'blockedFunction',
  'blockedError',
  'frozenAt',
])
const VALID_OUTCOMES: ReadonlySet<string> = new Set(['zero-divergence', 'diverged', 'blocked'])
const EXCEPTION_KB_PROOF_RE = /^kb\/[A-Za-z0-9._\-/]+\.md$/

/**
 * A documented exception (Q2 rule): a `diverged` / `blocked` entry that is accepted because it
 * carries all three of `exceptionReason`, `exceptionKbProof` and a tracked Gitea `issue`.
 * It is never coverage and never an ordinary, unexplained divergence.
 */
export function isDocumentedExceptionEntry(entry: PlayRecordingManifestEntry): boolean {
  return entry.exceptionReason !== undefined
}

/**
 * Problems that make a documented exception unacceptable: a missing reason / issue / kb proof,
 * or a kb proof file that does not exist under `repoRoot`. Empty for a non-exception entry.
 */
export function listDocumentedExceptionProblems(
  entry: PlayRecordingManifestEntry,
  repoRoot: string = REPO_ROOT,
): string[] {
  if (entry.exceptionReason === undefined && entry.exceptionKbProof === undefined) return []
  const problems: string[] = []
  if (entry.exceptionReason === undefined || entry.exceptionReason.trim().length === 0) {
    problems.push(`exception "${entry.name}" has no exceptionReason`)
  }
  if (typeof entry.issue !== 'number' || !Number.isInteger(entry.issue) || entry.issue <= 0) {
    problems.push(`exception "${entry.name}" has no tracked Gitea issue`)
  }
  if (entry.exceptionKbProof === undefined) {
    problems.push(`exception "${entry.name}" has no exceptionKbProof (kb/ disassembly proof)`)
  } else if (
    !EXCEPTION_KB_PROOF_RE.test(entry.exceptionKbProof) ||
    entry.exceptionKbProof.includes('..')
  ) {
    problems.push(
      `exception "${entry.name}" exceptionKbProof "${entry.exceptionKbProof}" is not a repo-relative kb/ markdown path`,
    )
  } else if (!existsSync(join(repoRoot, entry.exceptionKbProof))) {
    problems.push(
      `exception "${entry.name}" exceptionKbProof "${entry.exceptionKbProof}" does not exist on disk`,
    )
  }
  return problems
}

/** Throws when any entry of `manifest` is a malformed or unproven documented exception. */
export function assertDocumentedExceptionsProven(
  manifest: PlayRecordingManifest,
  repoRoot: string = REPO_ROOT,
): void {
  const problems = manifest.recordings.flatMap((e) => listDocumentedExceptionProblems(e, repoRoot))
  if (problems.length > 0) {
    throw new Error(`Invalid documented exception(s): ${problems.join('; ')}`)
  }
}
const SAFE_RECORDING_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/
const HEX_VA_RE = /^0x[0-9A-Fa-f]{8}$/

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function assertNonNegativeInt(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new Error(`${label} must be a non-negative integer (got ${JSON.stringify(value)})`)
  }
  return value
}

function assertPositiveInt(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new Error(`${label} must be a positive integer (got ${JSON.stringify(value)})`)
  }
  return value
}

function assertNullableNonNegativeInt(value: unknown, label: string): number | null {
  if (value === null) return null
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new Error(`${label} must be null or a non-negative integer (got ${JSON.stringify(value)})`)
  }
  return value
}

function assertNonEmptyString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${label} must be a non-empty string (got ${JSON.stringify(value)})`)
  }
  return value
}

function compareByName(a: PlayRecordingManifestEntry, b: PlayRecordingManifestEntry): number {
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0
}

/** True when an entry carries K7 bot metadata or omits the manual-required `issue` field. */
export function isBotManifestEntry(entry: PlayRecordingManifestEntry): boolean {
  return (
    entry.outcome !== undefined ||
    entry.cellId !== undefined ||
    entry.group !== undefined ||
    entry.exceptionReason !== undefined ||
    entry.exceptionKbProof !== undefined ||
    entry.blockedFunction !== undefined ||
    entry.blockedError !== undefined ||
    entry.frozenAt !== undefined ||
    entry.issue === undefined
  )
}

/** True when `dir` resolves to the canonical K7 bot recordings directory. */
export function isBotManifestDir(dir: string): boolean {
  return resolve(dir) === BOT_PLAY_RECORDINGS_DIR
}

function shouldSortManifestByName(
  dir: string,
  recordings: readonly PlayRecordingManifestEntry[],
  explicit?: boolean,
): boolean {
  if (explicit !== undefined) return explicit
  const absDir = resolve(dir)
  if (absDir === MANUAL_PLAY_RECORDINGS_DIR) return false
  if (absDir === BOT_PLAY_RECORDINGS_DIR) return true
  return recordings.some((entry) => isBotManifestEntry(entry))
}

/**
 * Resolve a recording directory shortcut (`'manual'`, `'bot'`) or explicit filesystem path.
 * Rejects empty/whitespace paths explicitly.
 */
export function resolvePlayRecordingDir(mode: 'manual' | 'bot' | string): string {
  if (typeof mode !== 'string' || mode.trim().length === 0) {
    throw new Error(`Invalid play recording directory specifier: ${JSON.stringify(mode)}`)
  }
  if (mode === 'manual') return MANUAL_PLAY_RECORDINGS_DIR
  if (mode === 'bot') return BOT_PLAY_RECORDINGS_DIR
  return resolve(mode)
}

/**
 * Compute canonical non-blocked outcome from S2C packet and unit-state first-divergence frames.
 */
export function computePlayRecordingOutcome(
  dllFirstDivergence: number | null,
  dllFirstStateDivergence: number | null,
): 'zero-divergence' | 'diverged' {
  return dllFirstDivergence === null && dllFirstStateDivergence === null
    ? 'zero-divergence'
    : 'diverged'
}

/**
 * Null-safe non-regression ratchet predicate for first-divergence frames.
 *
 * `null` denotes zero divergence (full lockstep). A regression occurs when:
 * - `prev === null` and `curr !== null` (previously lockstep, now diverged), OR
 * - `prev !== null` and `curr !== null && curr < prev` (diverged strictly earlier).
 *
 * Prevents JavaScript's `100 >= null` (`100 >= 0`) silent coercion bug.
 */
export function hasDivergenceRegressed(prev: number | null, curr: number | null): boolean {
  if (prev !== null && (!Number.isInteger(prev) || prev < 0)) {
    throw new Error(`Invalid previous divergence frame: ${String(prev)}`)
  }
  if (curr !== null && (!Number.isInteger(curr) || curr < 0)) {
    throw new Error(`Invalid current divergence frame: ${String(curr)}`)
  }
  return prev === null ? curr !== null : curr !== null && curr < prev
}

/**
 * Strictly validate and normalize a single `PlayRecordingManifestEntry`.
 * Rejects unknown keys, negative frames, non-integer `issue`, invalid `outcome`,
 * `blocked` entries missing `blockedError`/`cellId`, and `exceptionReason` without `issue`.
 */
export function validatePlayRecordingManifestEntry(
  raw: unknown,
  contextLabel = 'manifest entry',
): PlayRecordingManifestEntry {
  if (!isPlainObject(raw)) {
    throw new Error(`${contextLabel} must be a JSON object`)
  }
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_ENTRY_KEYS.has(key)) {
      throw new Error(`${contextLabel} contains unknown key ${JSON.stringify(key)}`)
    }
  }

  const name = assertNonEmptyString(raw.name, `${contextLabel}.name`)
  if (!SAFE_RECORDING_NAME_RE.test(name) || name.includes('..')) {
    throw new Error(
      `${contextLabel}.name has invalid fixture stem ${JSON.stringify(name)} (expected ${SAFE_RECORDING_NAME_RE.source})`,
    )
  }
  const label = `${contextLabel} (${name})`

  const issue =
    raw.issue !== undefined ? assertPositiveInt(raw.issue, `${label}.issue`) : undefined
  const frames = assertNonNegativeInt(raw.frames, `${label}.frames`)
  const inputs = assertNonNegativeInt(raw.inputs, `${label}.inputs`)
  const dllFramesCompared = assertNonNegativeInt(
    raw.dllFramesCompared,
    `${label}.dllFramesCompared`,
  )
  const dllMatchingFrames = assertNonNegativeInt(
    raw.dllMatchingFrames,
    `${label}.dllMatchingFrames`,
  )
  if (dllMatchingFrames > dllFramesCompared) {
    throw new Error(
      `${label}.dllMatchingFrames (${dllMatchingFrames}) exceeds dllFramesCompared (${dllFramesCompared})`,
    )
  }
  const dllFirstDivergence = assertNullableNonNegativeInt(
    raw.dllFirstDivergence,
    `${label}.dllFirstDivergence`,
  )
  const dllFirstStateDivergence = assertNullableNonNegativeInt(
    raw.dllFirstStateDivergence,
    `${label}.dllFirstStateDivergence`,
  )

  let outcome: PlayRecordingOutcome | undefined
  if (raw.outcome !== undefined) {
    if (typeof raw.outcome !== 'string' || !VALID_OUTCOMES.has(raw.outcome)) {
      throw new Error(
        `${label}.outcome must be 'zero-divergence' | 'diverged' | 'blocked' (got ${JSON.stringify(raw.outcome)})`,
      )
    }
    outcome = raw.outcome as PlayRecordingOutcome
  }

  const cellId =
    raw.cellId !== undefined ? assertNonEmptyString(raw.cellId, `${label}.cellId`) : undefined
  const group =
    raw.group !== undefined ? assertNonEmptyString(raw.group, `${label}.group`) : undefined
  const exceptionReason =
    raw.exceptionReason !== undefined
      ? assertNonEmptyString(raw.exceptionReason, `${label}.exceptionReason`)
      : undefined
  let exceptionKbProof: string | undefined
  if (raw.exceptionKbProof !== undefined) {
    exceptionKbProof = assertNonEmptyString(raw.exceptionKbProof, `${label}.exceptionKbProof`)
    if (!EXCEPTION_KB_PROOF_RE.test(exceptionKbProof) || exceptionKbProof.includes('..')) {
      throw new Error(
        `${label}.exceptionKbProof must be a repo-relative kb/ markdown path like "kb/quests/example-113c.md" (got ${JSON.stringify(exceptionKbProof)})`,
      )
    }
  }
  let blockedFunction: string | undefined
  if (raw.blockedFunction !== undefined) {
    blockedFunction = assertNonEmptyString(raw.blockedFunction, `${label}.blockedFunction`)
    if (!HEX_VA_RE.test(blockedFunction)) {
      throw new Error(
        `${label}.blockedFunction must be an 8-digit hex VA like "0x6FC81234" (got ${JSON.stringify(blockedFunction)})`,
      )
    }
  }
  const blockedError =
    raw.blockedError !== undefined
      ? assertNonEmptyString(raw.blockedError, `${label}.blockedError`)
      : undefined
  const frozenAt =
    raw.frozenAt !== undefined
      ? assertNonEmptyString(raw.frozenAt, `${label}.frozenAt`)
      : undefined

  if (dllFirstDivergence === null && dllMatchingFrames !== dllFramesCompared) {
    throw new Error(
      `${label}: dllFirstDivergence is null but dllMatchingFrames (${dllMatchingFrames}) !== dllFramesCompared (${dllFramesCompared})`,
    )
  }
  if (dllFirstDivergence !== null && dllMatchingFrames >= dllFramesCompared) {
    throw new Error(
      `${label}: dllFirstDivergence is F${dllFirstDivergence} but dllMatchingFrames (${dllMatchingFrames}) >= dllFramesCompared (${dllFramesCompared})`,
    )
  }
  if (exceptionReason !== undefined && issue === undefined) {
    throw new Error(
      `${label}: exceptionReason requires a positive integer tracking issue (Q2 rule)`,
    )
  }
  if (exceptionReason !== undefined && exceptionKbProof === undefined) {
    throw new Error(
      `${label}: exceptionReason requires exceptionKbProof, a kb/ document with the disassembly proof (Q2 rule)`,
    )
  }
  if (exceptionKbProof !== undefined && exceptionReason === undefined) {
    throw new Error(`${label}: exceptionKbProof is only valid together with exceptionReason`)
  }
  if (
    exceptionReason !== undefined &&
    outcome !== 'blocked' &&
    dllFirstDivergence === null &&
    dllFirstStateDivergence === null
  ) {
    throw new Error(
      `${label}: exceptionReason is only valid on a diverged or blocked entry, never on a zero-divergence one`,
    )
  }
  if (outcome === 'zero-divergence') {
    if (dllFirstDivergence !== null || dllFirstStateDivergence !== null) {
      throw new Error(
        `${label}: outcome 'zero-divergence' requires both dllFirstDivergence and dllFirstStateDivergence to be null`,
      )
    }
  } else if (outcome === 'diverged') {
    if (dllFirstDivergence === null && dllFirstStateDivergence === null) {
      throw new Error(
        `${label}: outcome 'diverged' requires at least one non-null divergence frame`,
      )
    }
  } else if (outcome === 'blocked') {
    if (blockedError === undefined) {
      throw new Error(`${label}: outcome 'blocked' requires a non-empty blockedError`)
    }
    if (cellId === undefined) {
      throw new Error(`${label}: outcome 'blocked' requires a non-empty cellId`)
    }
  }
  if (outcome !== 'blocked' && (blockedError !== undefined || blockedFunction !== undefined)) {
    throw new Error(
      `${label}: blockedError/blockedFunction are only valid when outcome === 'blocked'`,
    )
  }

  return {
    name,
    ...(issue !== undefined ? { issue } : {}),
    frames,
    inputs,
    dllFramesCompared,
    dllMatchingFrames,
    dllFirstDivergence,
    dllFirstStateDivergence,
    ...(outcome !== undefined ? { outcome } : {}),
    ...(cellId !== undefined ? { cellId } : {}),
    ...(group !== undefined ? { group } : {}),
    ...(exceptionReason !== undefined ? { exceptionReason } : {}),
    ...(exceptionKbProof !== undefined ? { exceptionKbProof } : {}),
    ...(blockedFunction !== undefined ? { blockedFunction } : {}),
    ...(blockedError !== undefined ? { blockedError } : {}),
    ...(frozenAt !== undefined ? { frozenAt } : {}),
  }
}

/**
 * Strictly validate a full `PlayRecordingManifest` JSON payload.
 * Rejects unknown top-level keys, non-array `recordings`, invalid entries, and duplicate names.
 */
export function validatePlayRecordingManifest(
  raw: unknown,
  contextLabel = 'play recording manifest',
): PlayRecordingManifest {
  if (!isPlainObject(raw)) {
    throw new Error(`${contextLabel} must be a JSON object`)
  }
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_TOP_LEVEL_KEYS.has(key)) {
      throw new Error(`${contextLabel} contains unknown top-level key ${JSON.stringify(key)}`)
    }
  }
  if (!Array.isArray(raw.recordings)) {
    throw new Error(`${contextLabel}.recordings must be an array`)
  }

  const recordings: PlayRecordingManifestEntry[] = []
  const seenNames = new Set<string>()
  for (let i = 0; i < raw.recordings.length; i++) {
    const entry = validatePlayRecordingManifestEntry(
      raw.recordings[i],
      `${contextLabel}.recordings[${i}]`,
    )
    if (seenNames.has(entry.name)) {
      throw new Error(`${contextLabel} contains duplicate recording name ${JSON.stringify(entry.name)}`)
    }
    seenNames.add(entry.name)
    recordings.push(entry)
  }

  return { recordings }
}

/**
 * Read and strictly validate `<dir>/manifest.json`.
 */
export function readPlayRecordingManifest(dir: string): PlayRecordingManifest {
  const absDir = resolve(dir)
  const manifestPath = join(absDir, PLAY_RECORDING_MANIFEST_FILENAME)
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(manifestPath, 'utf8'))
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    throw new Error(`Failed to read manifest at ${manifestPath}: ${msg}`)
  }
  return validatePlayRecordingManifest(parsed, manifestPath)
}

/**
 * Atomically write UTF-8 text or binary bytes to `filePath` via a sibling hidden temp file
 * (`<dir>/.<name>.<pid>.<seq>.tmp`) + `fs.renameSync`.
 */
export function writeFileAtomic(filePath: string, content: string | Uint8Array): void {
  const absPath = resolve(filePath)
  const dir = dirname(absPath)
  const base = basename(absPath)
  mkdirSync(dir, { recursive: true })
  const tmpPath = join(dir, `.${base}.${process.pid}.${++atomicTempSeq}.tmp`)
  try {
    if (typeof content === 'string') {
      writeFileSync(tmpPath, content, 'utf8')
    } else {
      writeFileSync(tmpPath, content)
    }
    renameSync(tmpPath, absPath)
  } catch (err) {
    rmSync(tmpPath, { force: true })
    throw err
  }
}

/**
 * Validate and atomically write `<dir>/manifest.json` via `<dir>/.manifest.json.<pid>.<seq>.tmp` +
 * `fs.renameSync`. Preserves order on manual manifests and sorts deterministically by `name` on
 * bot manifests (unless overridden via `options.sortByName`).
 */
export function writePlayRecordingManifestAtomic(
  dir: string,
  manifest: PlayRecordingManifest,
  options?: WritePlayRecordingManifestOptions,
): void {
  const absDir = resolve(dir)
  const validated = validatePlayRecordingManifest(manifest, join(absDir, PLAY_RECORDING_MANIFEST_FILENAME))
  const sortByName = shouldSortManifestByName(absDir, validated.recordings, options?.sortByName)
  const recordings = sortByName
    ? [...validated.recordings].sort(compareByName)
    : [...validated.recordings]
  const normalized: PlayRecordingManifest = { recordings }

  const manifestPath = join(absDir, PLAY_RECORDING_MANIFEST_FILENAME)
  writeFileAtomic(manifestPath, `${JSON.stringify(normalized, null, 2)}\n`)
}

/**
 * Atomically insert or replace a single entry by `entry.name` in `<dir>/manifest.json`.
 * Creates a new manifest if `<dir>/manifest.json` does not exist yet; fails loudly if an existing
 * manifest is malformed. Sorts deterministically by `name` for bot manifests while preserving
 * order on manual manifests.
 */
export function upsertPlayRecordingManifestEntry(
  dir: string,
  entry: PlayRecordingManifestEntry,
  options?: WritePlayRecordingManifestOptions,
): PlayRecordingManifest {
  const absDir = resolve(dir)
  const validatedEntry = validatePlayRecordingManifestEntry(entry, 'upsert entry')
  const manifestPath = join(absDir, PLAY_RECORDING_MANIFEST_FILENAME)
  const existing = existsSync(manifestPath)
    ? readPlayRecordingManifest(absDir)
    : ({ recordings: [] } as PlayRecordingManifest)

  const nextRecordings: PlayRecordingManifestEntry[] = []
  let replaced = false
  for (const current of existing.recordings) {
    if (current.name === validatedEntry.name) {
      nextRecordings.push(validatedEntry)
      replaced = true
    } else {
      nextRecordings.push(current)
    }
  }
  if (!replaced) {
    nextRecordings.push(validatedEntry)
  }

  const sortByName = shouldSortManifestByName(absDir, nextRecordings, options?.sortByName)
  const finalRecordings = sortByName ? [...nextRecordings].sort(compareByName) : nextRecordings
  const nextManifest: PlayRecordingManifest = { recordings: finalRecordings }
  writePlayRecordingManifestAtomic(absDir, nextManifest, { sortByName })
  return nextManifest
}

/**
 * Audit a manual or bot play-recording directory against its `manifest.json` and on-disk
 * `*.d2play.json` / `*.dll-trace.ndjson.gz` fixtures.
 */
export function auditPlayRecordingDirectory(
  dir: string,
  mode: PlayRecordingDirectoryMode,
): PlayRecordingDirectoryAudit {
  const absDir = resolve(dir)
  const manifest = readPlayRecordingManifest(absDir)
  const onDisk = readdirSync(absDir)
  const bundleNames = onDisk
    .filter((f) => f.endsWith('.d2play.json'))
    .map((f) => f.slice(0, -12))
    .sort()
  const traceNames = onDisk
    .filter((f) => f.endsWith('.dll-trace.ndjson.gz'))
    .map((f) => f.slice(0, -20))
    .sort()

  const errors: string[] = []
  for (const r of manifest.recordings) {
    for (const problem of listDocumentedExceptionProblems(r)) {
      errors.push(problem)
    }
  }

  if (mode === 'manual') {
    const names = manifest.recordings.map((r) => r.name)
    const sortedNames = [...names].sort()
    if (JSON.stringify(sortedNames) !== JSON.stringify(bundleNames)) {
      errors.push(
        `manual manifest bundles mismatch: manifest=[${sortedNames.join(',')}] disk=[${bundleNames.join(',')}]`,
      )
    }
    if (JSON.stringify(sortedNames) !== JSON.stringify(traceNames)) {
      errors.push(
        `manual manifest traces mismatch: manifest=[${sortedNames.join(',')}] disk=[${traceNames.join(',')}]`,
      )
    }
    const seenIssues = new Set<number>()
    for (const r of manifest.recordings) {
      if (r.issue === undefined || !Number.isInteger(r.issue) || r.issue <= 0) {
        errors.push(`manual entry ${r.name} is missing a positive integer issue`)
      } else if (seenIssues.has(r.issue)) {
        errors.push(`manual entry ${r.name} duplicates issue #${r.issue}`)
      } else {
        seenIssues.add(r.issue)
      }
      if (r.outcome !== undefined) {
        errors.push(`manual entry ${r.name} must not set bot-only field outcome`)
      }
      const expectedCompared = r.frames - PLAY_RECORDING_FIRST_LOCKSTEP_FRAME_LOCAL + 1
      if (r.dllFramesCompared !== expectedCompared) {
        errors.push(
          `manual entry ${r.name}: dllFramesCompared (${r.dllFramesCompared}) !== ${expectedCompared}`,
        )
      }
      if (r.dllMatchingFrames <= 0) {
        errors.push(`manual entry ${r.name}: dllMatchingFrames must be > 0`)
      }
      if (r.dllMatchingFrames > r.dllFramesCompared) {
        errors.push(
          `manual entry ${r.name}: dllMatchingFrames (${r.dllMatchingFrames}) > dllFramesCompared (${r.dllFramesCompared})`,
        )
      }
    }
  } else {
    const nonBlocked = manifest.recordings.filter((r) => r.outcome !== 'blocked')
    const blocked = manifest.recordings.filter((r) => r.outcome === 'blocked')
    const nonBlockedNames = nonBlocked.map((r) => r.name).sort()
    if (JSON.stringify(nonBlockedNames) !== JSON.stringify(bundleNames)) {
      errors.push(
        `bot manifest non-blocked bundles mismatch: manifest=[${nonBlockedNames.join(',')}] disk=[${bundleNames.join(',')}]`,
      )
    }
    if (JSON.stringify(nonBlockedNames) !== JSON.stringify(traceNames)) {
      errors.push(
        `bot manifest non-blocked traces mismatch: manifest=[${nonBlockedNames.join(',')}] disk=[${traceNames.join(',')}]`,
      )
    }
    const bundleSet = new Set(bundleNames)
    const traceSet = new Set(traceNames)
    for (const r of blocked) {
      if (bundleSet.has(r.name)) {
        errors.push(`blocked bot entry ${r.name} has orphan ${r.name}.d2play.json on disk`)
      }
      if (traceSet.has(r.name)) {
        errors.push(`blocked bot entry ${r.name} has orphan ${r.name}.dll-trace.ndjson.gz on disk`)
      }
    }
    for (const r of nonBlocked) {
      const expectedCompared = Math.max(0, r.frames - PLAY_RECORDING_FIRST_LOCKSTEP_FRAME_LOCAL + 1)
      if (r.dllFramesCompared !== expectedCompared) {
        errors.push(
          `bot entry ${r.name}: dllFramesCompared (${r.dllFramesCompared}) !== ${expectedCompared}`,
        )
      }
      if (r.dllMatchingFrames > r.dllFramesCompared) {
        errors.push(
          `bot entry ${r.name}: dllMatchingFrames (${r.dllMatchingFrames}) > dllFramesCompared (${r.dllFramesCompared})`,
        )
      }
      if (r.outcome === 'zero-divergence' && r.dllMatchingFrames !== r.dllFramesCompared) {
        errors.push(
          `bot entry ${r.name}: outcome 'zero-divergence' requires dllMatchingFrames === dllFramesCompared`,
        )
      }
    }
  }

  return {
    mode,
    dir: absDir,
    manifest,
    bundleNames,
    traceNames,
    errors,
  }
}
