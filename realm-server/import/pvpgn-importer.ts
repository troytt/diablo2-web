/**
 * Read-only offline PvPGN (`var/{users,charsave,charinfo,ladders}`) importer + CLI
 * (`realm-server/import/pvpgn-importer.ts`).
 *
 * Strictly read-only against the source PvPGN directory: never mutates source files and refuses
 * to write when `outDir` equals or is nested inside `pvpgnDir`.
 * - Preserves legacy `BNET\\acct\\passhash1` verbatim as `{ scheme: 'xsha1-v1', hex }` (40-char
 *   BE-word XSha1 hex) for transparent one-time upgrade to `scrypt-v1` on first login.
 * - Safely stores legacy Battle.net usernames (e.g. `[clan]bob`, dot-prefixed accounts, reserved
 *   stems) via deterministic `%xx` escaping.
 * - Converts Unix `time_t` timestamps to Windows 64-bit `FILETIME` (`unixSecondsToWindowsFileTime`)
 *   with priority: (1) `charinfo.createTime > 0`, (2) `.d2s` `lastPlayedTimestamp > 0`,
 *   (3) import timestamp.
 * - Uses `lstat()` (skipping symlinks), enforces strict per-file size caps before reading, and
 *   validates every `.d2s` with `validateRealmD2sBytes` so `--dry-run` and real imports agree 100%.
 * - Seeds ladder map from existing destination `storage.ladder.getAll()` on incremental/re-run
 *   imports so previously imported or backfilled ladder entries are never wiped!
 * - Parses `ladders/ladder.{D2DV,D2XP}` (binary with overlap rejection & record cap, XML with
 *   linear `indexOf` scanner & strict `/^\d+$/` numeric validation) and validates all names via
 *   `validateRealmCharName_6FC4A110_113c`.
 */

import { lstat, readdir, readFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  extractCharSummaryFromD2s,
  getDefault113cItemDataTables,
  type CharClassId,
  type D2sDecodedCharacterSave,
  type ItemDataTables,
} from '../../src/netproto/index.ts'
import {
  MAX_REALM_D2S_BYTES,
  RealmDomainError,
  buildStarterRealmD2s113c,
  canonicalRealmKey,
  charSummaryToJson,
  compareFileTime113c,
  compareLadderStoredEntries,
  isValidLegacyAccountName,
  resolveLadderModeFromStatus,
  unixSecondsToWindowsFileTime,
  validateRealmCharName_6FC4A110_113c,
  validateRealmD2sBytes,
  type RealmAccountRecord,
  type RealmCharacterMeta,
  type RealmFileTime113c,
  type RealmLadderStoredEntry,
  type RealmStorage,
} from '../../src/server-host/index.ts'
import { FileRealmStorage } from '../storage/file-storage.ts'
import {
  SqliteRealmStorage,
  canonicalizeDirectoryPath,
  canonicalizeSqliteDatabasePath,
} from '../storage/sqlite-storage.ts'

export const PVPGN_CHARINFO_MAGIC = 0x12345678
export const PVPGN_CHARINFO_VERSION = 0x00010000
export const PVPGN_CHARINFO_MIN_HEADER_SIZE = 0x70
export const PVPGN_CHARINFO_SUMMARY_OFFSET = 0xb0
export const PVPGN_CHARINFO_FULL_SIZE = 0xc0
const PVPGN_CHARINFO_PORTRAIT_OFFSET = 0x70
const PVPGN_CHARINFO_PORTRAIT_END = 0x92

/** Authentic PvPGN `d2cs` unplayed `newbie.save` stub (`d2cs/d2charfile.h`). */
export const PVPGN_CHARSAVE_MAGIC = 0xaa55aa55
export const PVPGN_NEWBIE_SAVE_SIZE = 130
export const PVPGN_NEWBIE_SAVE_VERSION = 0x59
const PVPGN_NEWBIE_CHARNAME_OFFSET = 0x08
const PVPGN_NEWBIE_STATUS_OFFSET = 0x18
const PVPGN_NEWBIE_CLASS_OFFSET = 0x22
const PVPGN_MAX_CHAR_CLASS_ID = 6
const PVPGN_MAX_CLASSIC_CHAR_CLASS_ID = 4
const PVPGN_STATUS_INIT = 0x01
const PVPGN_STATUS_HARDCORE = 0x04
const PVPGN_STATUS_DEAD = 0x08
const PVPGN_STATUS_EXPANSION = 0x20
const PVPGN_STATUS_LADDER = 0x40
const PVPGN_NEWBIE_STATUS_INIT_MASK =
  PVPGN_STATUS_INIT | PVPGN_STATUS_HARDCORE | PVPGN_STATUS_EXPANSION | PVPGN_STATUS_LADDER

/** Authentic PvPGN `t_d2ladderfile_header` (`{ bn_int maxtype; bn_int checksum; }`, 8 bytes). */
export const PVPGN_LADDER_HEADER_SIZE = 8
export const PVPGN_LADDER_CHECKSUM_OFFSET = 4
const PVPGN_LADDER_MAX_TYPES = 64
const PVPGN_LADDER_INDEX_ENTRY_SIZE = 12
const PVPGN_LADDER_RECORD_SIZE = 24
const PVPGN_LADDER_EXP_TYPE_MIN = 0x13
const PVPGN_LADDER_EXP_TYPE_MAX = 0x22

export const MAX_PVPGN_USER_FILE_BYTES = 256 * 1024 // 256 KiB
export const MAX_PVPGN_CHARINFO_BYTES = 4 * 1024 // 4 KiB (standard 192B)
export const MAX_PVPGN_CHARSAVE_BYTES = MAX_REALM_D2S_BYTES // 32 KiB
export const MAX_PVPGN_LADDER_FILE_BYTES = 16 * 1024 * 1024 // 16 MiB
export const MAX_PVPGN_LADDER_RECORDS = 100_000

const PASSHASH1_RE = /^[0-9a-fA-F]{40}$/
const UNSIGNED_INT_RE = /^\d+$/

export interface ParsedPvpgnUser {
  readonly username: string | null
  readonly passhash1: string | null
  readonly userId?: number | undefined
  readonly createdSec?: number | undefined
  readonly lastLoginSec?: number | undefined
  readonly banned: boolean
  readonly banReason?: string | undefined
  readonly rawKeys: ReadonlyMap<string, string>
}

export interface ParsedPvpgnCharInfoSummary {
  readonly experience: number
  readonly charStatus: number
  readonly charLevel: number
  readonly charClass: number
}

export interface ParsedPvpgnCharInfo {
  readonly createTime: number
  readonly lastTime: number
  readonly checksum: number
  readonly totalPlayTime: number
  readonly charName: string
  readonly accountName: string
  readonly realmName: string
  readonly portrait?: Uint8Array | undefined
  readonly summary?: ParsedPvpgnCharInfoSummary | undefined
}

export interface ParsedPvpgnNewbieSaveV89 {
  readonly charName: string
  readonly classId: CharClassId
  readonly status: number
  readonly expansion: boolean
  readonly hardcore: boolean
  readonly ladder: boolean
}

export interface ParsedPvpgnLadderFile {
  readonly ok: boolean
  readonly format: 'binary' | 'xml' | 'empty' | 'invalid'
  readonly entries: readonly RealmLadderStoredEntry[]
  readonly error?: string | undefined
}

export type PvpgnImportIssueCategory =
  | 'malformed_account'
  | 'duplicate_account'
  | 'malformed_charinfo'
  | 'missing_account'
  | 'missing_save'
  | 'orphan_save'
  | 'corrupt_save'
  | 'invalid_char_name'
  | 'duplicate_char'
  | 'malformed_ladder'

export interface PvpgnImportIssue {
  readonly category: PvpgnImportIssueCategory
  readonly file: string
  readonly reason: string
  readonly account?: string | undefined
  readonly charName?: string | undefined
}

export interface PvpgnImportProgressEvent {
  readonly stage: 'users' | 'characters' | 'orphans' | 'ladders' | 'done'
  readonly processed: number
  readonly total: number
}

export interface PvpgnImportOptions {
  readonly pvpgnDir: string
  readonly outDir: string
  readonly storage?: 'file' | 'sqlite' | undefined
  readonly sqlitePath?: string | undefined
  readonly dryRun?: boolean | undefined
  readonly seasonStart?: RealmFileTime113c | undefined
  readonly nowMs?: number | undefined
  readonly maxBackupsPerChar?: number | undefined
  readonly tables?: ItemDataTables | undefined
  readonly onProgress?: ((event: PvpgnImportProgressEvent) => void) | undefined
}

export interface PvpgnImportReport {
  readonly dryRun: boolean
  readonly pvpgnDir: string
  readonly outDir: string
  readonly accountsImported: number
  readonly malformedAccountsSkipped: number
  readonly duplicateAccountsSkipped: number
  readonly charsImported: number
  readonly newbieSavesConverted: number
  readonly orphanSavesSkipped: number
  readonly missingSavesSkipped: number
  readonly missingAccountCharsSkipped: number
  readonly malformedCharinfoSkipped: number
  readonly invalidCharNamesSkipped: number
  readonly duplicateCharsSkipped: number
  readonly corruptSavesSkipped: number
  readonly ladderEntries: number
  readonly ladderFilesParsed: readonly string[]
  readonly orphanSaves: readonly string[]
  readonly missingSaves: readonly string[]
  readonly corruptSaves: readonly string[]
  readonly issues: readonly PvpgnImportIssue[]
}

function unescapePvpgnQuoted(raw: string, expandWhitespaceEscapes: boolean): string {
  let out = ''
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!
    if (ch === '\\' && i + 1 < raw.length) {
      const next = raw[i + 1]!
      if (next === '\\' || next === '"') {
        out += next
        i++
        continue
      }
      if (expandWhitespaceEscapes) {
        if (next === 'n') {
          out += '\n'
          i++
          continue
        }
        if (next === 'r') {
          out += '\r'
          i++
          continue
        }
        if (next === 't') {
          out += '\t'
          i++
          continue
        }
      }
    }
    out += ch
  }
  return out
}

function parseQuotedPair(line: string): readonly [string, string] | null {
  const trimmed = line.trim()
  if (trimmed.length === 0 || trimmed.startsWith('#') || trimmed.startsWith(';')) {
    return null
  }
  if (!trimmed.startsWith('"')) return null
  let i = 1
  let rawKey = ''
  while (i < trimmed.length) {
    const ch = trimmed[i]!
    if (ch === '\\' && i + 1 < trimmed.length) {
      rawKey += ch + trimmed[i + 1]!
      i += 2
      continue
    }
    if (ch === '"') break
    rawKey += ch
    i++
  }
  if (i >= trimmed.length || trimmed[i] !== '"') return null
  i++
  while (i < trimmed.length && (trimmed[i] === ' ' || trimmed[i] === '\t')) i++
  if (trimmed[i] !== '=') return null
  i++
  while (i < trimmed.length && (trimmed[i] === ' ' || trimmed[i] === '\t')) i++
  if (trimmed[i] !== '"') return null
  i++
  let rawVal = ''
  while (i < trimmed.length) {
    const ch = trimmed[i]!
    if (ch === '\\' && i + 1 < trimmed.length) {
      rawVal += ch + trimmed[i + 1]!
      i += 2
      continue
    }
    if (ch === '"') break
    rawVal += ch
    i++
  }
  if (i >= trimmed.length || trimmed[i] !== '"') return null
  return [unescapePvpgnQuoted(rawKey, false), unescapePvpgnQuoted(rawVal, true)]
}

function parseOptionalUint(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined
  const trimmed = raw.trim()
  if (!UNSIGNED_INT_RE.test(trimmed)) return undefined
  const num = Number(trimmed)
  if (!Number.isSafeInteger(num) || num < 0) return undefined
  return num
}

/** Parses a PvPGN plain-text flat account file (`var/users/<account>`), stripping any UTF-8 BOM. */
export function parsePvpgnUserFile(text: string): ParsedPvpgnUser {
  const withoutBom = text.startsWith('\uFEFF') ? text.slice(1) : text
  const rawKeys = new Map<string, string>()
  const lines = withoutBom.split(/\r?\n/)
  for (const line of lines) {
    const pair = parseQuotedPair(line)
    if (pair === null) continue
    rawKeys.set(pair[0].toLowerCase(), pair[1])
  }
  const username = rawKeys.get('bnet\\acct\\username') ?? null
  const passhashRaw = rawKeys.get('bnet\\acct\\passhash1') ?? null
  const passhash1 =
    passhashRaw !== null && PASSHASH1_RE.test(passhashRaw) ? passhashRaw.toLowerCase() : null
  const userId = parseOptionalUint(rawKeys.get('bnet\\acct\\userid'))
  const createdSec = parseOptionalUint(rawKeys.get('bnet\\acct\\ctime'))
  const lastLoginSec = parseOptionalUint(rawKeys.get('bnet\\acct\\lastlogin_time'))
  const lockRaw = (rawKeys.get('bnet\\auth\\lock') ?? '').trim().toLowerCase()
  const banned = lockRaw === 'true' || lockRaw === '1'
  const lockReasonRaw = (rawKeys.get('bnet\\auth\\lockreason') ?? '').trim()
  return {
    username,
    passhash1,
    ...(userId !== undefined ? { userId } : {}),
    ...(createdSec !== undefined ? { createdSec } : {}),
    ...(lastLoginSec !== undefined ? { lastLoginSec } : {}),
    banned,
    ...(banned && lockReasonRaw.length > 0 ? { banReason: lockReasonRaw } : {}),
    rawKeys,
  }
}

function readFixedCString(bytes: Uint8Array, offset: number, maxLen: number): string {
  let out = ''
  const end = Math.min(bytes.byteLength, offset + maxLen)
  for (let i = offset; i < end; i++) {
    const ch = bytes[i]!
    if (ch === 0) break
    out += String.fromCharCode(ch)
  }
  return out
}

/**
 * Parses a PvPGN `d2cs` 192-byte character info file (`var/charinfo/<acct>/<char>`).
 * Returns `null` if size, magic (`0x12345678`), or version (`0x00010000`) do not match.
 */
export function parsePvpgnCharInfo(bytes: Uint8Array): ParsedPvpgnCharInfo | null {
  if (bytes.byteLength < PVPGN_CHARINFO_MIN_HEADER_SIZE) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const magic = view.getUint32(0x00, true) >>> 0
  const version = view.getUint32(0x04, true) >>> 0
  if (magic !== PVPGN_CHARINFO_MAGIC || version !== PVPGN_CHARINFO_VERSION) {
    return null
  }
  const createTime = view.getUint32(0x08, true) >>> 0
  const lastTime = view.getUint32(0x0c, true) >>> 0
  const checksum = view.getUint32(0x10, true) >>> 0
  const totalPlayTime = view.getUint32(0x14, true) >>> 0
  const charName = readFixedCString(bytes, 0x30, 16)
  const accountName = readFixedCString(bytes, 0x40, 16)
  const realmName = readFixedCString(bytes, 0x50, 32)
  const portrait =
    bytes.byteLength >= PVPGN_CHARINFO_PORTRAIT_END
      ? bytes.slice(PVPGN_CHARINFO_PORTRAIT_OFFSET, PVPGN_CHARINFO_PORTRAIT_END)
      : undefined
  const summary: ParsedPvpgnCharInfoSummary | undefined =
    bytes.byteLength >= PVPGN_CHARINFO_FULL_SIZE
      ? {
          experience: view.getUint32(PVPGN_CHARINFO_SUMMARY_OFFSET + 0x00, true) >>> 0,
          charStatus: view.getUint32(PVPGN_CHARINFO_SUMMARY_OFFSET + 0x04, true) >>> 0,
          charLevel: view.getUint32(PVPGN_CHARINFO_SUMMARY_OFFSET + 0x08, true) >>> 0,
          charClass: view.getUint32(PVPGN_CHARINFO_SUMMARY_OFFSET + 0x0c, true) >>> 0,
        }
      : undefined
  return {
    createTime,
    lastTime,
    checksum,
    totalPlayTime,
    charName,
    accountName,
    realmName,
    ...(portrait !== undefined ? { portrait } : {}),
    ...(summary !== undefined ? { summary } : {}),
  }
}

type InspectPvpgnNewbieSaveV89Result =
  | { readonly kind: 'not_v89' }
  | { readonly kind: 'invalid'; readonly reason: string }
  | { readonly kind: 'ok'; readonly stub: ParsedPvpgnNewbieSaveV89 }

function inspectPvpgnNewbieSaveV89(bytes: Uint8Array): InspectPvpgnNewbieSaveV89Result {
  if (bytes.byteLength !== PVPGN_NEWBIE_SAVE_SIZE) {
    return { kind: 'not_v89' }
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const magic = view.getUint32(0x00, true) >>> 0
  const version = view.getUint32(0x04, true) >>> 0
  if (magic !== PVPGN_CHARSAVE_MAGIC || version !== PVPGN_NEWBIE_SAVE_VERSION) {
    return { kind: 'not_v89' }
  }
  const status = view.getUint16(PVPGN_NEWBIE_STATUS_OFFSET, true) & 0xffff
  if ((status & PVPGN_STATUS_DEAD) !== 0) {
    return {
      kind: 'invalid',
      reason: `v89 newbie.save has dead flag (0x08) set (status=0x${status.toString(16)})`,
    }
  }
  if ((status & PVPGN_STATUS_INIT) === 0) {
    return {
      kind: 'invalid',
      reason: `v89 newbie.save missing INIT flag (0x01) (status=0x${status.toString(16)})`,
    }
  }
  if ((status & ~PVPGN_NEWBIE_STATUS_INIT_MASK) !== 0) {
    return {
      kind: 'invalid',
      reason: `v89 newbie.save has unsupported status bits (status=0x${status.toString(16)})`,
    }
  }
  const classByte = bytes[PVPGN_NEWBIE_CLASS_OFFSET]! & 0xff
  if (classByte > PVPGN_MAX_CHAR_CLASS_ID) {
    return {
      kind: 'invalid',
      reason: `v89 newbie.save has out-of-range classId=${classByte} (expected 0..${PVPGN_MAX_CHAR_CLASS_ID})`,
    }
  }
  const expansion = (status & PVPGN_STATUS_EXPANSION) !== 0
  // Druid (5) and Assassin (6) are Expansion-only classes.
  if (!expansion && classByte > PVPGN_MAX_CLASSIC_CHAR_CLASS_ID) {
    return {
      kind: 'invalid',
      reason: `v89 newbie.save has illegal Classic Expansion-only classId=${classByte} (Druid/Assassin require Expansion)`,
    }
  }
  const charName = readFixedCString(bytes, PVPGN_NEWBIE_CHARNAME_OFFSET, 16).trim()
  if (charName.length === 0) {
    return {
      kind: 'invalid',
      reason: 'v89 newbie.save has empty character name at offset 0x08',
    }
  }
  return {
    kind: 'ok',
    stub: {
      charName,
      classId: classByte as CharClassId,
      status,
      expansion,
      hardcore: (status & PVPGN_STATUS_HARDCORE) !== 0,
      ladder: (status & PVPGN_STATUS_LADDER) !== 0,
    },
  }
}

/**
 * Parses an authentic 130-byte PvPGN `d2cs` unplayed `newbie.save` stub (`version = 0x59` / 89,
 * per `pvpgn/src/d2cs/d2charfile.h` & `d2charsave_init`). Returns `null` if size, magic, version,
 * init/status flags, class bounds, or Classic class eligibility do not strictly match.
 */
export function parsePvpgnNewbieSaveV89(bytes: Uint8Array): ParsedPvpgnNewbieSaveV89 | null {
  const inspected = inspectPvpgnNewbieSaveV89(bytes)
  return inspected.kind === 'ok' ? inspected.stub : null
}

type TryConvertPvpgnNewbieSaveV89Result =
  | { readonly kind: 'not_v89' }
  | { readonly kind: 'converted'; readonly d2sBytes: Uint8Array }
  | { readonly kind: 'invalid_char_name'; readonly reason: string }
  | { readonly kind: 'corrupt'; readonly reason: string }

function tryConvertPvpgnNewbieSaveV89(params: {
  readonly rawSaveBytes: Uint8Array
  readonly rawChar: string
  readonly parsedInfo: ParsedPvpgnCharInfo
  readonly nowSec: number
  readonly tables: ItemDataTables
}): TryConvertPvpgnNewbieSaveV89Result {
  const inspected = inspectPvpgnNewbieSaveV89(params.rawSaveBytes)
  if (inspected.kind === 'not_v89') {
    return { kind: 'not_v89' }
  }
  if (inspected.kind === 'invalid') {
    return { kind: 'corrupt', reason: inspected.reason }
  }
  const { stub } = inspected
  const { rawChar, parsedInfo, nowSec, tables } = params

  if (stub.charName.toLowerCase() !== rawChar.toLowerCase()) {
    return {
      kind: 'corrupt',
      reason: `v89 newbie.save name "${stub.charName}" does not match charinfo "${rawChar}"`,
    }
  }

  const ciSummary = parsedInfo.summary
  const summaryMatches =
    ciSummary !== undefined &&
    ciSummary.experience === 0 &&
    ciSummary.charLevel === 1 &&
    ciSummary.charClass === stub.classId &&
    (ciSummary.charStatus & PVPGN_STATUS_DEAD) === 0 &&
    (ciSummary.charStatus & PVPGN_NEWBIE_STATUS_INIT_MASK) === stub.status
  if (!summaryMatches) {
    return {
      kind: 'corrupt',
      reason:
        ciSummary === undefined
          ? 'v89 newbie.save requires full 192-byte charinfo summary for verification'
          : `v89 newbie.save metadata mismatch with charinfo summary (stub class=${stub.classId} status=0x${stub.status.toString(16)}, charinfo class=${ciSummary.charClass} status=0x${ciSummary.charStatus.toString(16)} level=${ciSummary.charLevel} exp=${ciSummary.experience})`,
    }
  }

  if (!validateRealmCharName_6FC4A110_113c(rawChar)) {
    return {
      kind: 'invalid_char_name',
      reason: `Character name "${rawChar}" violates 1.13c 0x6FC4A110 naming rules`,
    }
  }

  const stubTsSec = parsedInfo.createTime > 0 ? parsedInfo.createTime : nowSec
  const d2sBytes = buildStarterRealmD2s113c({
    name: rawChar,
    classId: stub.classId,
    expansion: stub.expansion,
    hardcore: stub.hardcore,
    ladder: stub.ladder,
    mapSeed: deterministicNewbieSeed(rawChar, stubTsSec),
    timestampSec: stubTsSec,
    tables,
  })
  return { kind: 'converted', d2sBytes }
}

function deterministicNewbieSeed(charName: string, timestampSec: number): number {
  let hash = 0x811c9dc5
  const lower = charName.toLowerCase()
  for (let i = 0; i < lower.length; i++) {
    hash ^= lower.charCodeAt(i) & 0xff
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  hash ^= timestampSec >>> 0
  hash = Math.imul(hash, 0x01000193) >>> 0
  return hash === 0 ? 1 : hash
}

/**
 * Computes the PvPGN `d2ladder_checksum` (`d2dbs/d2ladder.cpp:783`): rotate-left-1 + byte
 * over the entire file with the 4-byte `checksum` field at offset `4` treated as zero.
 */
export function computePvpgnLadderChecksum(bytes: Uint8Array): number {
  let checksum = 0
  for (let i = 0; i < bytes.byteLength; i++) {
    const ch =
      i >= PVPGN_LADDER_CHECKSUM_OFFSET && i < PVPGN_LADDER_CHECKSUM_OFFSET + 4 ? 0 : bytes[i]!
    const carry = checksum >>> 31
    checksum = (((checksum << 1) >>> 0) + ch + carry) >>> 0
  }
  return checksum >>> 0
}

function unescapeXmlEntities(raw: string): string {
  return raw
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

function isXmlTagBoundary(ch: string | undefined): boolean {
  return ch === '>' || ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '/'
}

/** Linear-time XML element extractor (no regex backtracking). */
function extractXmlTagLinear(block: string, blockLower: string, tagLower: string): string | undefined {
  const openNeedle = `<${tagLower}`
  const closeNeedle = `</${tagLower}>`
  let searchFrom = 0
  while (searchFrom < blockLower.length) {
    const start = blockLower.indexOf(openNeedle, searchFrom)
    if (start < 0) return undefined
    const afterName = blockLower[start + openNeedle.length]
    if (!isXmlTagBoundary(afterName)) {
      searchFrom = start + openNeedle.length
      continue
    }
    const gt = blockLower.indexOf('>', start + openNeedle.length)
    if (gt < 0) return undefined
    if (blockLower[gt - 1] === '/') return ''
    const end = blockLower.indexOf(closeNeedle, gt + 1)
    if (end < 0) return undefined
    const inner = block.slice(gt + 1, end)
    if (inner.includes('<')) return undefined
    return inner.trim()
  }
  return undefined
}

function parseXmlLadderLinear(
  text: string,
  defaultExpansion: boolean,
  updatedAtMs: number,
  maxRecords: number,
): ParsedPvpgnLadderFile {
  const lower = text.toLowerCase()
  const dedup = new Map<string, RealmLadderStoredEntry>()
  let cursor = 0
  let blocksSeen = 0

  while (cursor < lower.length) {
    const openIdx = lower.indexOf('<char', cursor)
    if (openIdx < 0) break
    const afterChar = lower[openIdx + 5]
    if (!isXmlTagBoundary(afterChar)) {
      cursor = openIdx + 5
      continue
    }
    const gtIdx = lower.indexOf('>', openIdx + 5)
    if (gtIdx < 0) break
    if (lower[gtIdx - 1] === '/') {
      cursor = gtIdx + 1
      continue
    }
    const closeIdx = lower.indexOf('</char>', gtIdx + 1)
    if (closeIdx < 0) break
    cursor = closeIdx + 7
    blocksSeen++
    if (blocksSeen > maxRecords) {
      return {
        ok: false,
        format: 'invalid',
        entries: [],
        error: `XML ladder record count exceeds cap (${maxRecords})`,
      }
    }

    const body = text.slice(gtIdx + 1, closeIdx)
    const bodyLower = lower.slice(gtIdx + 1, closeIdx)
    const rawName = extractXmlTagLinear(body, bodyLower, 'name')
    const rawLevel = extractXmlTagLinear(body, bodyLower, 'level')
    const rawExp = extractXmlTagLinear(body, bodyLower, 'experience')
    const rawClassStr = extractXmlTagLinear(body, bodyLower, 'class')
    const rawStatusStr = extractXmlTagLinear(body, bodyLower, 'status')

    if (rawName === undefined) continue
    const name = unescapeXmlEntities(rawName).trim()
    if (!validateRealmCharName_6FC4A110_113c(name)) continue

    // Strict decimal validation — empty `<class></class>` MUST NOT coerce to Amazon `0`!
    const level = parseOptionalUint(rawLevel)
    const experience = parseOptionalUint(rawExp)
    const rawClass = parseOptionalUint(rawClassStr)
    const rawStatus =
      rawStatusStr === undefined
        ? defaultExpansion
          ? PVPGN_STATUS_EXPANSION | PVPGN_STATUS_LADDER
          : PVPGN_STATUS_LADDER
        : parseOptionalUint(rawStatusStr)
    if (
      level === undefined ||
      level < 1 ||
      level > 99 ||
      experience === undefined ||
      experience > 0xffffffff ||
      rawClass === undefined ||
      rawClass > PVPGN_MAX_CHAR_CLASS_ID ||
      rawStatus === undefined
    ) {
      continue
    }

    const status =
      (rawStatus | (defaultExpansion ? PVPGN_STATUS_EXPANSION : 0) | PVPGN_STATUS_LADDER) & 0xffff
    const mode = resolveLadderModeFromStatus(status)
    mergeLadderMap(dedup, {
      mode,
      name,
      charClass: rawClass as CharClassId,
      level,
      experience: experience >>> 0,
      hardcore: (status & PVPGN_STATUS_HARDCORE) !== 0,
      dead: (status & PVPGN_STATUS_DEAD) !== 0,
      expansion: (status & PVPGN_STATUS_EXPANSION) !== 0,
      ladder: true,
      progression: (status >>> 8) & 0x1f,
      updatedAt: updatedAtMs,
    })
  }

  if (blocksSeen === 0 && !lower.includes('<ladder') && !lower.includes('<d2ladder')) {
    return { ok: false, format: 'invalid', entries: [], error: 'Unrecognized XML ladder file' }
  }
  return {
    ok: true,
    format: 'xml',
    entries: Array.from(dedup.values()).sort(compareLadderStoredEntries),
  }
}

function isXmlStarterByte(byte: number): boolean {
  return (
    byte === 0x3f /* '?' */ ||
    byte === 0x21 /* '!' */ ||
    (byte >= 0x41 && byte <= 0x5a) /* 'A'..'Z' */ ||
    (byte >= 0x61 && byte <= 0x7a) /* 'a'..'z' */ ||
    byte === 0x5f /* '_' */
  )
}

/**
 * Parses a PvPGN `ladder.D2DV` / `ladder.D2XP` file (classic binary `t_d2ladderfile_*` with
 * overlap rejection & record cap, or PvPGN XML dump via linear scanning).
 */
export function parsePvpgnLadderFile(
  bytes: Uint8Array,
  defaultExpansion: boolean,
  updatedAtMs: number,
  maxRecords = MAX_PVPGN_LADDER_RECORDS,
): ParsedPvpgnLadderFile {
  if (bytes.byteLength === 0) {
    return { ok: true, format: 'empty', entries: [] }
  }
  if (bytes.byteLength > MAX_PVPGN_LADDER_FILE_BYTES) {
    return {
      ok: false,
      format: 'invalid',
      entries: [],
      error: `Ladder file exceeds maximum size (${bytes.byteLength} > ${MAX_PVPGN_LADDER_FILE_BYTES})`,
    }
  }

  // Detect XML ladder snapshot (skipping optional UTF-8 BOM + ASCII whitespace).
  // Require a valid XML starter byte after '<' (0x3c) so a binary ladder with
  // maxType === 60 (LE u32 [0x3c, 0x00, 0x00, 0x00]) is never misclassified as XML.
  let firstNonWs =
    bytes.byteLength >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0
  while (
    firstNonWs < bytes.byteLength &&
    (bytes[firstNonWs] === 0x20 ||
      bytes[firstNonWs] === 0x09 ||
      bytes[firstNonWs] === 0x0d ||
      bytes[firstNonWs] === 0x0a)
  ) {
    firstNonWs++
  }
  if (
    firstNonWs + 1 < bytes.byteLength &&
    bytes[firstNonWs] === 0x3c /* '<' */ &&
    isXmlStarterByte(bytes[firstNonWs + 1]!)
  ) {
    const text = Buffer.from(
      bytes.buffer,
      bytes.byteOffset + firstNonWs,
      bytes.byteLength - firstNonWs,
    ).toString('utf8')
    return parseXmlLadderLinear(text, defaultExpansion, updatedAtMs, maxRecords)
  }

  // Binary PvPGN `d2cs_d2dbs_ladder.h` format:
  //   header (8 bytes): { u32 maxtype (1..64), u32 checksum }
  //   index[maxtype]:   { u32 type, u32 offset, u32 number } (12 bytes each)
  //   records at offset: number * { u32 experience, u16 status, u8 level, u8 chclass, char name[16] } (24 bytes each)
  if (bytes.byteLength < PVPGN_LADDER_HEADER_SIZE) {
    return {
      ok: false,
      format: 'invalid',
      entries: [],
      error: `Binary ladder file too short (${bytes.byteLength} bytes, minimum ${PVPGN_LADDER_HEADER_SIZE})`,
    }
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const maxType = view.getUint32(0, true) >>> 0
  const storedChecksum = view.getUint32(PVPGN_LADDER_CHECKSUM_OFFSET, true) >>> 0
  if (maxType === 0 || maxType > PVPGN_LADDER_MAX_TYPES) {
    return {
      ok: false,
      format: 'invalid',
      entries: [],
      error: `Invalid binary ladder maxtype=${maxType}`,
    }
  }
  const indexEnd = PVPGN_LADDER_HEADER_SIZE + maxType * PVPGN_LADDER_INDEX_ENTRY_SIZE
  if (bytes.byteLength < indexEnd) {
    return {
      ok: false,
      format: 'invalid',
      entries: [],
      error: `Truncated binary ladder index table (need ${indexEnd}, have ${bytes.byteLength})`,
    }
  }
  const computedChecksum = computePvpgnLadderChecksum(bytes)
  if (storedChecksum !== computedChecksum) {
    return {
      ok: false,
      format: 'invalid',
      entries: [],
      error: `Binary ladder checksum mismatch (stored=0x${storedChecksum.toString(16).padStart(8, '0')}, computed=0x${computedChecksum.toString(16).padStart(8, '0')})`,
    }
  }

  // Validate bounds, total record cap, and reject overlapping index ranges (amplification DoS).
  const ranges: Array<{
    readonly index: number
    readonly type: number
    readonly offset: number
    readonly count: number
    readonly end: number
  }> = []
  let totalRecords = 0
  for (let i = 0; i < maxType; i++) {
    const base = PVPGN_LADDER_HEADER_SIZE + i * PVPGN_LADDER_INDEX_ENTRY_SIZE
    const type = view.getUint32(base, true) >>> 0
    const offset = view.getUint32(base + 4, true) >>> 0
    const count = view.getUint32(base + 8, true) >>> 0
    if (count === 0) continue
    totalRecords += count
    if (totalRecords > maxRecords) {
      return {
        ok: false,
        format: 'invalid',
        entries: [],
        error: `Binary ladder record count exceeds cap (${maxRecords})`,
      }
    }
    const end = offset + count * PVPGN_LADDER_RECORD_SIZE
    if (offset < indexEnd || end > bytes.byteLength || end < offset) {
      return {
        ok: false,
        format: 'invalid',
        entries: [],
        error: `Ladder index ${i} out of bounds (offset=${offset}, count=${count}, size=${bytes.byteLength})`,
      }
    }
    ranges.push({ index: i, type, offset, count, end })
  }

  ranges.sort((a, b) => a.offset - b.offset)
  for (let i = 1; i < ranges.length; i++) {
    const prev = ranges[i - 1]!
    const cur = ranges[i]!
    if (prev.end > cur.offset) {
      return {
        ok: false,
        format: 'invalid',
        entries: [],
        error: `Overlapping binary ladder ranges between indices ${prev.index} and ${cur.index}`,
      }
    }
  }

  const dedup = new Map<string, RealmLadderStoredEntry>()
  for (const range of ranges) {
    // PvPGN `ladder.D2DV` stores all 35 ladder types: 0x00..0x12 Classic, 0x13..0x22 Expansion.
    const isExpansionType =
      range.type >= PVPGN_LADDER_EXP_TYPE_MIN && range.type <= PVPGN_LADDER_EXP_TYPE_MAX
    for (let r = 0; r < range.count; r++) {
      const recOff = range.offset + r * PVPGN_LADDER_RECORD_SIZE
      const experience = view.getUint32(recOff, true) >>> 0
      const rawStatus = view.getUint16(recOff + 4, true) & 0xffff
      const level = bytes[recOff + 6]! & 0xff
      const chclass = bytes[recOff + 7]! & 0xff
      const charName = readFixedCString(bytes, recOff + 8, 16)
      if (
        !validateRealmCharName_6FC4A110_113c(charName) ||
        level === 0 ||
        level > 99 ||
        chclass > PVPGN_MAX_CHAR_CLASS_ID
      ) {
        continue
      }
      const status =
        (rawStatus |
          (defaultExpansion || isExpansionType ? PVPGN_STATUS_EXPANSION : 0) |
          PVPGN_STATUS_LADDER) &
        0xffff
      const mode = resolveLadderModeFromStatus(status)
      mergeLadderMap(dedup, {
        mode,
        name: charName,
        charClass: chclass as CharClassId,
        level,
        experience,
        hardcore: (status & PVPGN_STATUS_HARDCORE) !== 0,
        dead: (status & PVPGN_STATUS_DEAD) !== 0,
        expansion: (status & PVPGN_STATUS_EXPANSION) !== 0,
        ladder: true,
        progression: (status >>> 8) & 0x1f,
        updatedAt: updatedAtMs,
      })
    }
  }
  return {
    ok: true,
    format: 'binary',
    entries: Array.from(dedup.values()).sort(compareLadderStoredEntries),
  }
}

function mergeLadderMap(
  map: Map<string, RealmLadderStoredEntry>,
  candidate: RealmLadderStoredEntry,
): void {
  const key = `${candidate.mode}:${candidate.name.toLowerCase()}`
  const existing = map.get(key)
  if (existing === undefined || compareLadderStoredEntries(candidate, existing) < 0) {
    map.set(key, candidate)
  }
}

async function isRealDirectory(dirPath: string): Promise<boolean> {
  try {
    const st = await lstat(dirPath)
    return !st.isSymbolicLink() && st.isDirectory()
  } catch {
    return false
  }
}

async function listSubEntries(dirPath: string): Promise<string[]> {
  if (!(await isRealDirectory(dirPath))) return []
  try {
    const names = await readdir(dirPath)
    // Preserve dot-prefixed legacy Battle.net account names; only exclude '.' and '..'.
    return names
      .filter((n) => n !== '.' && n !== '..')
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  } catch {
    return []
  }
}

async function resolvePvpgnVarRoot(pvpgnDir: string): Promise<string> {
  const varCandidate = join(pvpgnDir, 'var')
  if (await isRealDirectory(varCandidate)) return varCandidate
  return pvpgnDir
}

function isSameOrSubPath(candidate: string, ancestor: string): boolean {
  const normCand = resolve(candidate)
  const normAnc = resolve(ancestor)
  if (normCand === normAnc) return true
  const prefix = normAnc.endsWith(sep) ? normAnc : normAnc + sep
  return normCand.startsWith(prefix)
}

/**
 * Canonical location of a read-only source directory, for overlap comparison only. A source that
 * cannot be canonicalized (for example because it is not a directory) keeps its lexical path: the
 * import then simply finds nothing to read, as it always has.
 */
function canonicalizeSourceDirForComparison(dirPath: string, label: string): string {
  try {
    return canonicalizeDirectoryPath(dirPath, label)
  } catch {
    return dirPath
  }
}

/**
 * Imports a PvPGN directory tree (`var/{users,charsave,charinfo,ladders}`) into a
 * `FileRealmStorage` layout without modifying anything in `pvpgnDir`.
 * When `dryRun: true`, performs full validation and produces the exact report while writing zero files.
 */
export async function importPvpgnDirectory(
  options: PvpgnImportOptions,
): Promise<PvpgnImportReport> {
  if (
    typeof options.pvpgnDir !== 'string' ||
    options.pvpgnDir.trim().length === 0 ||
    options.pvpgnDir.includes('\0')
  ) {
    throw new RealmDomainError('BAD_REQUEST', 'pvpgnDir must be a non-empty path', 400)
  }
  if (
    typeof options.outDir !== 'string' ||
    options.outDir.trim().length === 0 ||
    options.outDir.includes('\0')
  ) {
    throw new RealmDomainError('BAD_REQUEST', 'outDir must be a non-empty path', 400)
  }
  if (
    options.sqlitePath !== undefined &&
    (typeof options.sqlitePath !== 'string' ||
      options.sqlitePath.trim().length === 0 ||
      options.sqlitePath.includes('\0'))
  ) {
    throw new RealmDomainError('BAD_REQUEST', 'sqlitePath must be a non-empty path', 400)
  }
  const pvpgnDir = resolve(options.pvpgnDir)
  const outDir = resolve(options.outDir)
  const storageKind = options.storage ?? 'file'
  if (storageKind !== 'file' && storageKind !== 'sqlite') {
    throw new RealmDomainError(
      'BAD_REQUEST',
      `Unsupported PvPGN importer storage backend "${String(storageKind)}" (expected "file" or "sqlite")`,
      400,
    )
  }
  const resolvedSqlitePath =
    storageKind === 'sqlite'
      ? resolve(options.sqlitePath ?? join(outDir, 'realm.sqlite'))
      : undefined
  const dryRun = options.dryRun === true
  const varRoot = await resolvePvpgnVarRoot(pvpgnDir)

  // Directories are resolved to their canonical location (a symlinked `outDir` / `pvpgnDir` is
  // followed, not rejected); only the SQLite file and its sidecars must be regular files. Writes
  // go to the canonical location, and the source-tree guard compares both spellings.
  let targetDataDir = outDir
  let targetSqlitePath = resolvedSqlitePath
  if (!dryRun) {
    const realPvpgnDir = canonicalizeSourceDirForComparison(pvpgnDir, 'pvpgnDir')
    const realVarRoot = canonicalizeSourceDirForComparison(varRoot, 'pvpgnDir')
    if (storageKind === 'file') {
      const realOutDir = canonicalizeDirectoryPath(outDir, 'outDir')
      if (
        isSameOrSubPath(outDir, pvpgnDir) ||
        isSameOrSubPath(outDir, varRoot) ||
        isSameOrSubPath(realOutDir, realPvpgnDir) ||
        isSameOrSubPath(realOutDir, realVarRoot)
      ) {
        throw new RealmDomainError(
          'BAD_REQUEST',
          'outDir must not equal or be nested inside the read-only pvpgnDir source tree',
          400,
        )
      }
      targetDataDir = realOutDir
    }
    if (resolvedSqlitePath !== undefined) {
      const realSqlitePath = canonicalizeSqliteDatabasePath(resolvedSqlitePath, 'sqlitePath')
      if (
        isSameOrSubPath(resolvedSqlitePath, pvpgnDir) ||
        isSameOrSubPath(resolvedSqlitePath, varRoot) ||
        isSameOrSubPath(realSqlitePath, realPvpgnDir) ||
        isSameOrSubPath(realSqlitePath, realVarRoot)
      ) {
        throw new RealmDomainError(
          'BAD_REQUEST',
          'sqlitePath must not equal or be nested inside the read-only pvpgnDir source tree',
          400,
        )
      }
      targetSqlitePath = realSqlitePath
    }
  }

  const seasonStart: RealmFileTime113c = options.seasonStart ?? { lo: 0, hi: 0 }
  const nowMs = options.nowMs ?? Date.now()
  const nowSec = Math.floor(nowMs / 1000) >>> 0
  const tables: ItemDataTables = options.tables ?? getDefault113cItemDataTables()

  const usersDir = join(varRoot, 'users')
  const charsaveDir = join(varRoot, 'charsave')
  const charinfoDir = join(varRoot, 'charinfo')
  const laddersDir = join(varRoot, 'ladders')

  let storage: RealmStorage | null = null
  try {
    if (!dryRun) {
      if (targetSqlitePath !== undefined) {
        const sqliteStorage = new SqliteRealmStorage({
          sqlitePath: targetSqlitePath,
          maxBackupsPerChar: options.maxBackupsPerChar,
          tables,
        })
        storage = sqliteStorage
        await sqliteStorage.init(`pvpgn-import-${process.pid}-${nowMs}`)
      } else {
        const fileStorage = new FileRealmStorage({
          dataDir: targetDataDir,
          maxBackupsPerChar: options.maxBackupsPerChar,
          tables,
        })
        storage = fileStorage
        await fileStorage.init(`pvpgn-import-${process.pid}-${nowMs}`, { hydrateSessions: false })
      }
    }

  const issues: PvpgnImportIssue[] = []
  const orphanSaves: string[] = []
  const missingSaves: string[] = []
  const corruptSaves: string[] = []
  const ladderFilesParsed: string[] = []

  let accountsImported = 0
  let malformedAccountsSkipped = 0
  let duplicateAccountsSkipped = 0
  let charsImported = 0
  let newbieSavesConverted = 0
  let missingAccountCharsSkipped = 0
  let malformedCharinfoSkipped = 0
  let invalidCharNamesSkipped = 0
  let duplicateCharsSkipped = 0
  let corruptSavesSkipped = 0

  // ── 1. Import accounts (`var/users/*`) ─────────────────────────────────────
  const importedAccounts = new Map<string, string>() // lowerKey -> displayUsername
  const skippedMalformedAccounts = new Set<string>()
  const userFiles = await listSubEntries(usersDir)

  for (let i = 0; i < userFiles.length; i++) {
    const fileName = userFiles[i]!
    const fullPath = join(usersDir, fileName)
    const st = await lstat(fullPath).catch(() => null)
    if (st === null || st.isSymbolicLink() || !st.isFile()) continue
    if (st.size > MAX_PVPGN_USER_FILE_BYTES) {
      malformedAccountsSkipped++
      skippedMalformedAccounts.add(canonicalRealmKey(fileName))
      issues.push({
        category: 'malformed_account',
        file: fileName,
        reason: `Account file exceeds maximum size (${st.size} > ${MAX_PVPGN_USER_FILE_BYTES})`,
      })
      continue
    }

    const rawText = await readFile(fullPath, 'utf8')
    const parsed = parsePvpgnUserFile(rawText)
    const candidateName = (parsed.username ?? '').trim()

    if (candidateName.length === 0 || !isValidLegacyAccountName(candidateName)) {
      malformedAccountsSkipped++
      skippedMalformedAccounts.add(canonicalRealmKey(candidateName || fileName))
      issues.push({
        category: 'malformed_account',
        file: fileName,
        reason:
          candidateName.length === 0
            ? 'Missing BNET\\acct\\username'
            : `Invalid legacy account name "${candidateName}"`,
      })
      continue
    }

    const acctKey = canonicalRealmKey(candidateName)
    if (parsed.passhash1 === null) {
      malformedAccountsSkipped++
      skippedMalformedAccounts.add(acctKey)
      issues.push({
        category: 'malformed_account',
        file: fileName,
        account: candidateName,
        reason: 'Missing or malformed BNET\\acct\\passhash1 (expected exactly 40 hex characters)',
      })
      continue
    }

    if (importedAccounts.has(acctKey)) {
      duplicateAccountsSkipped++
      issues.push({
        category: 'duplicate_account',
        file: fileName,
        account: candidateName,
        reason: `Duplicate account key "${acctKey}"`,
      })
      continue
    }

    const record: RealmAccountRecord = {
      username: candidateName,
      passwordHash: { scheme: 'xsha1-v1', hex: parsed.passhash1 },
      banned: parsed.banned,
      ...(parsed.banReason !== undefined ? { banReason: parsed.banReason } : {}),
      ...(parsed.userId !== undefined ? { legacyUserId: parsed.userId } : {}),
      createdAt: parsed.createdSec !== undefined ? parsed.createdSec * 1000 : nowMs,
      ...(parsed.lastLoginSec !== undefined ? { lastLoginAt: parsed.lastLoginSec * 1000 } : {}),
    }

    if (storage !== null) {
      const exists = await storage.accounts.getByUsername(candidateName)
      if (exists !== null) {
        duplicateAccountsSkipped++
        importedAccounts.set(acctKey, exists.username)
        issues.push({
          category: 'duplicate_account',
          file: fileName,
          account: candidateName,
          reason: `Account "${candidateName}" already exists in destination storage`,
        })
        continue
      }
      await storage.accounts.create(record)
    }
    importedAccounts.set(acctKey, candidateName)
    accountsImported++
    options.onProgress?.({ stage: 'users', processed: i + 1, total: userFiles.length })
  }

  // ── 2. Index `var/charsave/*` (case-insensitive, skip symlinks) ───────────
  interface CharSaveEntry {
    readonly fileName: string
    readonly fullPath: string
    readonly sizeBytes: number
    matched: boolean
  }
  const charSaveByKey = new Map<string, CharSaveEntry>()
  const allCharSaves: CharSaveEntry[] = []
  const saveFiles = await listSubEntries(charsaveDir)
  for (const fileName of saveFiles) {
    const fullPath = join(charsaveDir, fileName)
    const st = await lstat(fullPath).catch(() => null)
    if (st === null || st.isSymbolicLink() || !st.isFile()) continue
    const entry: CharSaveEntry = { fileName, fullPath, sizeBytes: st.size, matched: false }
    allCharSaves.push(entry)
    const lower = fileName.toLowerCase()
    if (!charSaveByKey.has(lower)) {
      charSaveByKey.set(lower, entry)
    }
    if (lower.endsWith('.d2s')) {
      const stem = lower.slice(0, -4)
      if (!charSaveByKey.has(stem)) {
        charSaveByKey.set(stem, entry)
      }
    }
  }

  // ── 3. Seed ladder from destination storage so re-imports never wipe rows ─
  const ladderMap = new Map<string, RealmLadderStoredEntry>()
  if (storage !== null) {
    const existingLadder = await storage.ladder.getAll()
    for (const row of existingLadder) {
      mergeLadderMap(ladderMap, row)
    }
  }

  // ── 4. Walk `var/charinfo/<account>/<char>` and link `.d2s` saves ─────────
  const importedChars = new Set<string>()
  const charInfoAcctDirs = await listSubEntries(charinfoDir)

  interface PendingCharInfoFile {
    readonly acctDir: string
    readonly charFile: string
    readonly relPath: string
    readonly fullPath: string
    readonly sizeBytes: number
  }
  const charInfoFiles: PendingCharInfoFile[] = []
  for (const acctDir of charInfoAcctDirs) {
    const acctPath = join(charinfoDir, acctDir)
    const st = await lstat(acctPath).catch(() => null)
    if (st === null || st.isSymbolicLink() || !st.isDirectory()) continue
    const files = await listSubEntries(acctPath)
    for (const charFile of files) {
      const fullPath = join(acctPath, charFile)
      const fst = await lstat(fullPath).catch(() => null)
      if (fst === null || fst.isSymbolicLink() || !fst.isFile()) continue
      charInfoFiles.push({
        acctDir,
        charFile,
        relPath: `${acctDir}/${charFile}`,
        fullPath,
        sizeBytes: fst.size,
      })
    }
  }

  for (let i = 0; i < charInfoFiles.length; i++) {
    const item = charInfoFiles[i]!
    if (item.sizeBytes > MAX_PVPGN_CHARINFO_BYTES) {
      malformedCharinfoSkipped++
      issues.push({
        category: 'malformed_charinfo',
        file: item.relPath,
        account: item.acctDir,
        charName: item.charFile,
        reason: `charinfo file exceeds maximum size (${item.sizeBytes} > ${MAX_PVPGN_CHARINFO_BYTES})`,
      })
      continue
    }
    const infoBuf = await readFile(item.fullPath)
    const infoBytes = new Uint8Array(infoBuf.buffer, infoBuf.byteOffset, infoBuf.byteLength)
    const parsedInfo = parsePvpgnCharInfo(infoBytes)
    if (parsedInfo === null) {
      malformedCharinfoSkipped++
      issues.push({
        category: 'malformed_charinfo',
        file: item.relPath,
        account: item.acctDir,
        charName: item.charFile,
        reason:
          'Invalid PvPGN charinfo header (expected magic 0x12345678, version 0x00010000, len >= 112)',
      })
      continue
    }

    const rawAcct = parsedInfo.accountName.trim() || item.acctDir
    const acctKey = canonicalRealmKey(rawAcct)
    const rawChar = parsedInfo.charName.trim() || item.charFile
    const charKey = canonicalRealmKey(rawChar)

    const saveRef = charSaveByKey.get(charKey) ?? charSaveByKey.get(item.charFile.toLowerCase())
    if (saveRef !== undefined) {
      saveRef.matched = true
    }

    const canonicalAcct = importedAccounts.get(acctKey)
    if (canonicalAcct === undefined) {
      missingAccountCharsSkipped++
      const reason = skippedMalformedAccounts.has(acctKey)
        ? `Owning account "${rawAcct}" was skipped as malformed`
        : `Owning account "${rawAcct}" not found in var/users`
      issues.push({
        category: 'missing_account',
        file: item.relPath,
        account: rawAcct,
        charName: rawChar,
        reason,
      })
      continue
    }

    if (saveRef === undefined) {
      missingSaves.push(item.relPath)
      issues.push({
        category: 'missing_save',
        file: item.relPath,
        account: canonicalAcct,
        charName: rawChar,
        reason: `No matching charsave file for "${rawChar}"`,
      })
      continue
    }

    if (saveRef.sizeBytes > MAX_PVPGN_CHARSAVE_BYTES) {
      corruptSavesSkipped++
      corruptSaves.push(saveRef.fileName)
      issues.push({
        category: 'corrupt_save',
        file: saveRef.fileName,
        account: canonicalAcct,
        charName: rawChar,
        reason: `.d2s save exceeds maximum size (${saveRef.sizeBytes} > ${MAX_PVPGN_CHARSAVE_BYTES})`,
      })
      continue
    }

    const saveBuf = await readFile(saveRef.fullPath)
    const rawSaveBytes = new Uint8Array(saveBuf.buffer, saveBuf.byteOffset, saveBuf.byteLength).slice()
    let d2sBytes: Uint8Array = rawSaveBytes
    let wasNewbieStub = false

    // Convert authentic 130-byte PvPGN `d2cs` v89 `newbie.save` stubs (created in lobby, never
    // entered D2GS) into complete Level-1 1.13c v96 `.d2s` saves after cross-checking `charinfo`.
    const newbieResult = tryConvertPvpgnNewbieSaveV89({
      rawSaveBytes,
      rawChar,
      parsedInfo,
      nowSec,
      tables,
    })
    if (newbieResult.kind === 'invalid_char_name') {
      invalidCharNamesSkipped++
      issues.push({
        category: 'invalid_char_name',
        file: saveRef.fileName,
        account: canonicalAcct,
        charName: rawChar,
        reason: newbieResult.reason,
      })
      continue
    }
    if (newbieResult.kind === 'corrupt') {
      corruptSavesSkipped++
      corruptSaves.push(saveRef.fileName)
      issues.push({
        category: 'corrupt_save',
        file: saveRef.fileName,
        account: canonicalAcct,
        charName: rawChar,
        reason: newbieResult.reason,
      })
      continue
    }
    if (newbieResult.kind === 'converted') {
      d2sBytes = newbieResult.d2sBytes
      wasNewbieStub = true
    }

    // Use the exact same validator as `FileCharacterStore.create` so `--dry-run` and real run agree.
    let decoded: D2sDecodedCharacterSave
    try {
      decoded = validateRealmD2sBytes(d2sBytes, tables, MAX_PVPGN_CHARSAVE_BYTES)
    } catch (err) {
      corruptSavesSkipped++
      corruptSaves.push(saveRef.fileName)
      issues.push({
        category: 'corrupt_save',
        file: saveRef.fileName,
        account: canonicalAcct,
        charName: rawChar,
        reason: err instanceof Error ? err.message : String(err),
      })
      continue
    }

    const canonicalCharName = decoded.name.trim() || rawChar
    if (!validateRealmCharName_6FC4A110_113c(canonicalCharName)) {
      invalidCharNamesSkipped++
      issues.push({
        category: 'invalid_char_name',
        file: saveRef.fileName,
        account: canonicalAcct,
        charName: canonicalCharName,
        reason: `Character name "${canonicalCharName}" violates 1.13c 0x6FC4A110 naming rules`,
      })
      continue
    }

    const finalCharKey = canonicalRealmKey(canonicalCharName)
    if (importedChars.has(finalCharKey)) {
      duplicateCharsSkipped++
      issues.push({
        category: 'duplicate_char',
        file: item.relPath,
        account: canonicalAcct,
        charName: canonicalCharName,
        reason: `Duplicate character name "${canonicalCharName}"`,
      })
      continue
    }

    // Exact Unix -> Windows FILETIME priority (SPEC.md §5.6):
    // 1. charinfo.createTime > 0
    // 2. .d2s lastPlayedTimestamp (+0x30) > 0
    // 3. import timestamp
    const creationUnixSec =
      parsedInfo.createTime > 0
        ? parsedInfo.createTime
        : decoded.lastPlayedTimestamp > 0
          ? decoded.lastPlayedTimestamp
          : nowSec
    const updatedUnixSec =
      parsedInfo.lastTime > 0
        ? parsedInfo.lastTime
        : decoded.lastPlayedTimestamp > 0
          ? decoded.lastPlayedTimestamp
          : creationUnixSec
    const playerInfoFileTime = unixSecondsToWindowsFileTime(creationUnixSec)
    const summaryJson = charSummaryToJson(extractCharSummaryFromD2s(d2sBytes, tables))
    const meta: RealmCharacterMeta = {
      charName: canonicalCharName,
      accountName: canonicalAcct,
      createdAt: creationUnixSec * 1000,
      updatedAt: updatedUnixSec * 1000,
      playerInfoFileTime,
      summary: summaryJson,
    }

    if (storage !== null) {
      const exists = await storage.characters.getMeta(canonicalCharName)
      if (exists !== null) {
        duplicateCharsSkipped++
        importedChars.add(finalCharKey)
        issues.push({
          category: 'duplicate_char',
          file: item.relPath,
          account: canonicalAcct,
          charName: canonicalCharName,
          reason: `Character "${canonicalCharName}" already exists in destination storage`,
        })
        continue
      }
      await storage.characters.create(meta, d2sBytes)
    }
    importedChars.add(finalCharKey)
    charsImported++
    if (wasNewbieStub) {
      newbieSavesConverted++
    }

    // Backfill ladder for active ladder characters.
    if (
      (decoded.statusFlags & PVPGN_STATUS_LADDER) !== 0 &&
      compareFileTime113c(playerInfoFileTime, seasonStart) > 0
    ) {
      mergeLadderMap(ladderMap, {
        mode: resolveLadderModeFromStatus(decoded.statusFlags),
        name: canonicalCharName,
        charClass: decoded.classId,
        level: Math.max(1, Math.min(99, decoded.level)),
        experience: decoded.attributes.experience >>> 0,
        hardcore: decoded.isHardcore,
        dead: decoded.isDead,
        expansion: decoded.isExpansion,
        ladder: true,
        progression: decoded.progression & 0x1f,
        updatedAt: updatedUnixSec * 1000,
      })
    }
    options.onProgress?.({ stage: 'characters', processed: i + 1, total: charInfoFiles.length })
  }

  // ── 5. Detect orphan `var/charsave/*` without matching `charinfo` ─────────
  for (let i = 0; i < allCharSaves.length; i++) {
    const entry = allCharSaves[i]!
    if (!entry.matched) {
      orphanSaves.push(entry.fileName)
      issues.push({
        category: 'orphan_save',
        file: entry.fileName,
        reason: 'charsave file has no matching entry under var/charinfo/<account>/<char>',
      })
    }
  }
  options.onProgress?.({
    stage: 'orphans',
    processed: allCharSaves.length,
    total: allCharSaves.length,
  })

  // ── 6. Parse `var/ladders/ladder.{D2DV,D2XP}` & merge with seeded+backfill ─
  const ladderDirFiles = await listSubEntries(laddersDir)
  for (const fileName of ladderDirFiles) {
    const lower = fileName.toLowerCase()
    if (
      lower !== 'ladder.d2dv' &&
      lower !== 'ladder.d2xp' &&
      lower !== 'ladder.d2dv.xml' &&
      lower !== 'ladder.d2xp.xml'
    ) {
      continue
    }
    const fullPath = join(laddersDir, fileName)
    const st = await lstat(fullPath).catch(() => null)
    if (st === null || st.isSymbolicLink() || !st.isFile()) continue
    if (st.size > MAX_PVPGN_LADDER_FILE_BYTES) {
      issues.push({
        category: 'malformed_ladder',
        file: fileName,
        reason: `Ladder file exceeds maximum size (${st.size} > ${MAX_PVPGN_LADDER_FILE_BYTES})`,
      })
      continue
    }
    const defaultExpansion = lower.includes('d2xp')
    const rawBuf = await readFile(fullPath)
    const rawBytes = new Uint8Array(rawBuf.buffer, rawBuf.byteOffset, rawBuf.byteLength)
    const parsedLadder = parsePvpgnLadderFile(rawBytes, defaultExpansion, nowMs)
    if (!parsedLadder.ok) {
      issues.push({
        category: 'malformed_ladder',
        file: fileName,
        reason: parsedLadder.error ?? 'Failed to parse ladder file',
      })
      continue
    }
    ladderFilesParsed.push(fileName)
    for (const entry of parsedLadder.entries) {
      mergeLadderMap(ladderMap, entry)
    }
  }

  const finalLadder = Array.from(ladderMap.values()).sort(compareLadderStoredEntries)
  if (storage !== null) {
    await storage.ladder.replaceAll(finalLadder)
  }
  options.onProgress?.({
    stage: 'ladders',
    processed: finalLadder.length,
    total: finalLadder.length,
  })
  options.onProgress?.({ stage: 'done', processed: 1, total: 1 })

  return {
    dryRun,
    pvpgnDir,
    outDir,
    accountsImported,
    malformedAccountsSkipped,
    duplicateAccountsSkipped,
    charsImported,
    newbieSavesConverted,
    orphanSavesSkipped: orphanSaves.length,
    missingSavesSkipped: missingSaves.length,
    missingAccountCharsSkipped,
    malformedCharinfoSkipped,
    invalidCharNamesSkipped,
    duplicateCharsSkipped,
    corruptSavesSkipped,
    ladderEntries: finalLadder.length,
    ladderFilesParsed,
    orphanSaves,
    missingSaves,
    corruptSaves,
    issues,
  }
  } finally {
    storage?.close?.()
  }
}

// ─── CLI Entrypoint (only when executed directly) ────────────────────────────

function parseCliArgs(argv: readonly string[]): PvpgnImportOptions | null {
  let pvpgnDir = ''
  let outDir = ''
  let storage: 'file' | 'sqlite' = 'file'
  let sqlitePath: string | undefined
  let dryRun = false
  let seasonStartSec: number | undefined
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--help' || arg === '-h') {
      return null
    } else if (arg === '--dry-run') {
      dryRun = true
    } else if (arg === '--pvpgn' || arg === '--in') {
      if (i + 1 >= argv.length || argv[i + 1]!.startsWith('-')) return null
      pvpgnDir = argv[++i]!
    } else if (arg.startsWith('--pvpgn=')) {
      pvpgnDir = arg.slice('--pvpgn='.length)
    } else if (arg.startsWith('--in=')) {
      pvpgnDir = arg.slice('--in='.length)
    } else if (arg === '--out') {
      if (i + 1 >= argv.length || argv[i + 1]!.startsWith('-')) return null
      outDir = argv[++i]!
    } else if (arg.startsWith('--out=')) {
      outDir = arg.slice('--out='.length)
    } else if (arg.startsWith('--storage=')) {
      const val = arg.slice('--storage='.length)
      if (val !== 'file' && val !== 'sqlite') return null
      storage = val
    } else if (arg === '--storage') {
      if (i + 1 >= argv.length || argv[i + 1]!.startsWith('-')) return null
      const val = argv[++i]!
      if (val !== 'file' && val !== 'sqlite') return null
      storage = val
    } else if (arg.startsWith('--sqlite-path=')) {
      sqlitePath = arg.slice('--sqlite-path='.length)
    } else if (arg === '--sqlite-path') {
      if (i + 1 >= argv.length || argv[i + 1]!.startsWith('-')) return null
      sqlitePath = argv[++i]!
    } else if (arg === '--season-start-unix') {
      if (i + 1 >= argv.length) return null
      const raw = argv[++i]!
      if (raw.trim().length === 0 || (raw.startsWith('-') && !Number.isFinite(Number(raw)))) {
        return null
      }
      seasonStartSec = Number(raw)
    } else if (arg.startsWith('--season-start-unix=')) {
      const raw = arg.slice('--season-start-unix='.length)
      if (raw.trim().length === 0) return null
      seasonStartSec = Number(raw)
    } else {
      return null
    }
  }
  if (pvpgnDir.length === 0) return null
  if (sqlitePath !== undefined && storage !== 'sqlite') return null
  if (sqlitePath !== undefined && sqlitePath.trim().length === 0) return null
  if (outDir.length === 0) {
    if (storage === 'sqlite' && sqlitePath !== undefined && sqlitePath.length > 0) {
      outDir = resolve(sqlitePath, '..')
    } else {
      return null
    }
  }
  return {
    pvpgnDir,
    outDir,
    storage,
    ...(sqlitePath !== undefined ? { sqlitePath } : {}),
    dryRun,
    ...(seasonStartSec !== undefined && Number.isFinite(seasonStartSec)
      ? { seasonStart: unixSecondsToWindowsFileTime(seasonStartSec) }
      : {}),
  }
}

const isDirectCli =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  typeof process.argv[1] === 'string' &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isDirectCli) {
  const opts = parseCliArgs(process.argv.slice(2))
  if (opts === null) {
    process.stderr.write(
      'Usage: pvpgn-importer.ts --pvpgn <pvpgnDir> --out <dataDir> [--storage=file|sqlite] [--sqlite-path=<path>] [--dry-run] [--season-start-unix <sec>]\n',
    )
    process.exitCode = 2
  } else {
    importPvpgnDirectory(opts)
      .then((report) => {
        process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
      })
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.stack ?? err.message : String(err)
        process.stderr.write(`PvPGN import failed: ${msg}\n`)
        process.exitCode = 1
      })
  }
}
