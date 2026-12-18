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
} from '../../src/server-host/index.ts'
import { FileRealmStorage } from '../storage/file-storage.ts'

export const PVPGN_CHARINFO_MAGIC = 0x12345678
export const PVPGN_CHARINFO_VERSION = 0x00010000
export const PVPGN_CHARINFO_MIN_HEADER_SIZE = 0x70
export const PVPGN_CHARINFO_SUMMARY_OFFSET = 0xb0
export const PVPGN_CHARINFO_FULL_SIZE = 0xc0

/** Authentic PvPGN `d2cs` unplayed `newbie.save` stub (`d2cs/d2charfile.h`). */
export const PVPGN_NEWBIE_SAVE_SIZE = 130
export const PVPGN_NEWBIE_SAVE_VERSION = 0x59
const PVPGN_CHARSAVE_MAGIC = 0xaa55aa55
const PVPGN_NEWBIE_CHARNAME_OFFSET = 0x08
const PVPGN_NEWBIE_STATUS_OFFSET = 0x18
const PVPGN_NEWBIE_CLASS_OFFSET = 0x22
const PVPGN_NEWBIE_STATUS_INIT = 0x01
const PVPGN_NEWBIE_STATUS_HARDCORE = 0x04
const PVPGN_NEWBIE_STATUS_DEAD = 0x08
const PVPGN_NEWBIE_STATUS_EXPANSION = 0x20
const PVPGN_NEWBIE_STATUS_LADDER = 0x40
const PVPGN_NEWBIE_STATUS_INIT_MASK =
  PVPGN_NEWBIE_STATUS_INIT |
  PVPGN_NEWBIE_STATUS_HARDCORE |
  PVPGN_NEWBIE_STATUS_EXPANSION |
  PVPGN_NEWBIE_STATUS_LADDER

/** Authentic PvPGN `t_d2ladderfile_header` (`{ bn_int maxtype; bn_int checksum; }`, 8 bytes). */
export const PVPGN_LADDER_HEADER_SIZE = 8
export const PVPGN_LADDER_CHECKSUM_OFFSET = 4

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
  const portrait = bytes.byteLength >= 0x92 ? bytes.slice(0x70, 0x92) : undefined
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

/**
 * Parses an authentic 130-byte PvPGN `d2cs` unplayed `newbie.save` stub (`version = 0x59` / 89,
 * per `pvpgn/src/d2cs/d2charfile.h` & `d2charsave_init`). Returns `null` if size, magic, version,
 * init/status flags, class bounds, or Classic class eligibility do not strictly match.
 */
export function parsePvpgnNewbieSaveV89(bytes: Uint8Array): ParsedPvpgnNewbieSaveV89 | null {
  if (bytes.byteLength !== PVPGN_NEWBIE_SAVE_SIZE) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const magic = view.getUint32(0x00, true) >>> 0
  const version = view.getUint32(0x04, true) >>> 0
  if (magic !== PVPGN_CHARSAVE_MAGIC || version !== PVPGN_NEWBIE_SAVE_VERSION) {
    return null
  }
  const status = view.getUint16(PVPGN_NEWBIE_STATUS_OFFSET, true) & 0xffff
  if (
    (status & PVPGN_NEWBIE_STATUS_INIT) === 0 ||
    (status & PVPGN_NEWBIE_STATUS_DEAD) !== 0 ||
    (status & ~PVPGN_NEWBIE_STATUS_INIT_MASK) !== 0
  ) {
    return null
  }
  const classByte = bytes[PVPGN_NEWBIE_CLASS_OFFSET]! & 0xff
  if (classByte > 6) return null
  const expansion = (status & PVPGN_NEWBIE_STATUS_EXPANSION) !== 0
  // Druid (5) and Assassin (6) are Expansion-only classes.
  if (!expansion && classByte > 4) return null
  const charName = readFixedCString(bytes, PVPGN_NEWBIE_CHARNAME_OFFSET, 16).trim()
  if (charName.length === 0) return null
  return {
    charName,
    classId: classByte as CharClassId,
    status,
    expansion,
    hardcore: (status & PVPGN_NEWBIE_STATUS_HARDCORE) !== 0,
    ladder: (status & PVPGN_NEWBIE_STATUS_LADDER) !== 0,
  }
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
          ? 0x60
          : 0x40
        : parseOptionalUint(rawStatusStr)
    if (
      level === undefined ||
      level < 1 ||
      level > 99 ||
      experience === undefined ||
      experience > 0xffffffff ||
      rawClass === undefined ||
      rawClass > 6 ||
      rawStatus === undefined
    ) {
      continue
    }

    const status = (rawStatus | (defaultExpansion ? 0x20 : 0) | 0x40) & 0xffff
    const mode = resolveLadderModeFromStatus(status)
    mergeLadderMap(dedup, {
      mode,
      name,
      charClass: rawClass as CharClassId,
      level,
      experience: experience >>> 0,
      hardcore: (status & 0x04) !== 0,
      dead: (status & 0x08) !== 0,
      expansion: (status & 0x20) !== 0,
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
  if (firstNonWs < bytes.byteLength && bytes[firstNonWs] === 0x3c /* '<' */) {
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
  if (maxType === 0 || maxType > 64) {
    return {
      ok: false,
      format: 'invalid',
      entries: [],
      error: `Invalid binary ladder maxtype=${maxType}`,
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
  const indexEnd = PVPGN_LADDER_HEADER_SIZE + maxType * 12
  if (bytes.byteLength < indexEnd) {
    return {
      ok: false,
      format: 'invalid',
      entries: [],
      error: `Truncated binary ladder index table (need ${indexEnd}, have ${bytes.byteLength})`,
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
    const base = PVPGN_LADDER_HEADER_SIZE + i * 12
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
    const end = offset + count * 24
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
    const isExpansionType = range.type >= 0x13 && range.type <= 0x22
    for (let r = 0; r < range.count; r++) {
      const recOff = range.offset + r * 24
      const experience = view.getUint32(recOff, true) >>> 0
      const rawStatus = view.getUint16(recOff + 4, true) & 0xffff
      const level = bytes[recOff + 6]! & 0xff
      const chclass = bytes[recOff + 7]! & 0xff
      const charName = readFixedCString(bytes, recOff + 8, 16)
      if (!validateRealmCharName_6FC4A110_113c(charName) || level === 0 || level > 99 || chclass > 6) {
        continue
      }
      const status = (rawStatus | (defaultExpansion || isExpansionType ? 0x20 : 0) | 0x40) & 0xffff
      const mode = resolveLadderModeFromStatus(status)
      mergeLadderMap(dedup, {
        mode,
        name: charName,
        charClass: chclass as CharClassId,
        level,
        experience,
        hardcore: (status & 0x04) !== 0,
        dead: (status & 0x08) !== 0,
        expansion: (status & 0x20) !== 0,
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
 * Imports a PvPGN directory tree (`var/{users,charsave,charinfo,ladders}`) into a
 * `FileRealmStorage` layout without modifying anything in `pvpgnDir`.
 * When `dryRun: true`, performs full validation and produces the exact report while writing zero files.
 */
export async function importPvpgnDirectory(
  options: PvpgnImportOptions,
): Promise<PvpgnImportReport> {
  const pvpgnDir = resolve(options.pvpgnDir)
  const outDir = resolve(options.outDir)
  const dryRun = options.dryRun === true
  const varRoot = await resolvePvpgnVarRoot(pvpgnDir)

  if (!dryRun && (isSameOrSubPath(outDir, pvpgnDir) || isSameOrSubPath(outDir, varRoot))) {
    throw new RealmDomainError(
      'BAD_REQUEST',
      'outDir must not equal or be nested inside the read-only pvpgnDir source tree',
      400,
    )
  }

  const seasonStart: RealmFileTime113c = options.seasonStart ?? { lo: 0, hi: 0 }
  const nowMs = options.nowMs ?? Date.now()
  const nowSec = Math.floor(nowMs / 1000) >>> 0
  const tables: ItemDataTables = options.tables ?? getDefault113cItemDataTables()

  const usersDir = join(varRoot, 'users')
  const charsaveDir = join(varRoot, 'charsave')
  const charinfoDir = join(varRoot, 'charinfo')
  const laddersDir = join(varRoot, 'ladders')

  const storage = dryRun
    ? null
    : new FileRealmStorage({
        dataDir: outDir,
        maxBackupsPerChar: options.maxBackupsPerChar,
        tables,
      })
  if (storage !== null) {
    await storage.init(`pvpgn-import-${process.pid}-${nowMs}`)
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
    let newbieRejectReason: string | undefined

    // Convert authentic 130-byte PvPGN `d2cs` v89 `newbie.save` stubs (created in lobby, never
    // entered D2GS) into complete Level-1 1.13c v96 `.d2s` saves after cross-checking `charinfo`.
    if (rawSaveBytes.byteLength === PVPGN_NEWBIE_SAVE_SIZE) {
      const stub = parsePvpgnNewbieSaveV89(rawSaveBytes)
      if (stub !== null) {
        const nameMatches = stub.charName.toLowerCase() === rawChar.toLowerCase()
        const ciSummary = parsedInfo.summary
        const summaryMatches =
          ciSummary !== undefined &&
          ciSummary.experience === 0 &&
          ciSummary.charLevel === 1 &&
          ciSummary.charClass === stub.classId &&
          (ciSummary.charStatus & PVPGN_NEWBIE_STATUS_DEAD) === 0 &&
          (ciSummary.charStatus & PVPGN_NEWBIE_STATUS_INIT_MASK) === stub.status
        if (!nameMatches) {
          newbieRejectReason = `v89 newbie.save name "${stub.charName}" does not match charinfo "${rawChar}"`
        } else if (!summaryMatches) {
          newbieRejectReason =
            ciSummary === undefined
              ? 'v89 newbie.save requires full 192-byte charinfo summary for verification'
              : `v89 newbie.save metadata mismatch with charinfo summary (stub class=${stub.classId} status=0x${stub.status.toString(16)}, charinfo class=${ciSummary.charClass} status=0x${ciSummary.charStatus.toString(16)} level=${ciSummary.charLevel} exp=${ciSummary.experience})`
        } else if (!validateRealmCharName_6FC4A110_113c(rawChar)) {
          invalidCharNamesSkipped++
          issues.push({
            category: 'invalid_char_name',
            file: saveRef.fileName,
            account: canonicalAcct,
            charName: rawChar,
            reason: `Character name "${rawChar}" violates 1.13c 0x6FC4A110 naming rules`,
          })
          continue
        } else {
          const stubTsSec = parsedInfo.createTime > 0 ? parsedInfo.createTime : nowSec
          d2sBytes = buildStarterRealmD2s113c({
            name: rawChar,
            classId: stub.classId,
            expansion: stub.expansion,
            hardcore: stub.hardcore,
            ladder: stub.ladder,
            mapSeed: deterministicNewbieSeed(rawChar, stubTsSec),
            timestampSec: stubTsSec,
            tables,
          })
          wasNewbieStub = true
        }
      }
    }

    // Use the exact same validator as `FileCharacterStore.create` so `--dry-run` and real run agree.
    let decoded: D2sDecodedCharacterSave
    try {
      if (newbieRejectReason !== undefined) {
        throw new Error(newbieRejectReason)
      }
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
      (decoded.statusFlags & 0x40) !== 0 &&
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
}

// ─── CLI Entrypoint (only when executed directly) ────────────────────────────

function parseCliArgs(argv: readonly string[]): PvpgnImportOptions | null {
  let pvpgnDir = ''
  let outDir = ''
  let dryRun = false
  let seasonStartSec: number | undefined
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--dry-run') {
      dryRun = true
    } else if ((arg === '--pvpgn' || arg === '--in') && i + 1 < argv.length) {
      pvpgnDir = argv[++i]!
    } else if (arg === '--out' && i + 1 < argv.length) {
      outDir = argv[++i]!
    } else if (arg === '--season-start-unix' && i + 1 < argv.length) {
      seasonStartSec = Number(argv[++i]!)
    } else if (arg === '--help' || arg === '-h') {
      return null
    }
  }
  if (pvpgnDir.length === 0 || outDir.length === 0) return null
  return {
    pvpgnDir,
    outDir,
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
      'Usage: pvpgn-importer.ts --pvpgn <pvpgnDir> --out <dataDir> [--dry-run] [--season-start-unix <sec>]\n',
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
