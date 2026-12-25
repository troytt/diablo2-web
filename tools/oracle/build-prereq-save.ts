#!/usr/bin/env npx tsx
/**
 * `#2054` — Prerequisite `.d2s` Save Builder, Act 1 Waypoint/Quest Layout Writer,
 * Mandatory Original-Game Write-Back (`tools/oracle/author-save.py`), and
 * Headless Real-DLL F3+ Behavioral Verification (`tools/oracle/run-headless-oracle.sh`).
 *
 * Binary layout ground truth: `kb/save/d2s-quests-waypoints-layout-113c.md`.
 *
 * Usage:
 *   npx tsx tools/oracle/build-prereq-save.ts --spec <spec.json> [--no-verify-dll]
 *   npx tsx tools/oracle/build-prereq-save.ts --build-k7-all [--no-verify-dll]
 *   npx tsx tools/oracle/build-prereq-save.ts --verify-only <save.d2s> [--spec <spec.json>]
 */

import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createMapServiceAreaLevelSource } from '../../src/client/map/map-service-area-source.ts'
import { getEmbeddedDropTables } from '../../src/common/items/embedded-drop-tables.ts'
import { getExpThreshold113c } from '../../src/common/progression/experience-113c.ts'
import {
  ITEM_FLAG_COMPACT,
  ITEM_FLAG_ETHEREAL,
  ITEM_FLAG_IDENTIFIED,
  ITEM_FLAG_PERSONALIZED,
  ITEM_FLAG_RUNEWORD,
  ITEM_FLAG_SOCKETED,
  asUnitId,
  createDefaultQuestData,
  createDefaultWaypointData,
  decode0x28QuestInfo,
  decode0x63WaypointMenu,
  encodeC2sInteract,
  encodeC2sRequestQuestData,
  getDefault113cItemDataTables,
  hexToBytes,
  parseD2CapJsonl,
  readD2sSave113c,
  verifyD2sChecksum,
  writeD2sSave113c,
  type D2sDecodedCharacterSave,
  type D2sItemInput,
  type ItemData,
  type ItemDataTables,
  type ItemQualityLevel,
  type LocalAreaBootstrapResolver,
} from '../../src/netproto/index.ts'
import {
  LocalKernelD2gsAdapter113c,
  PlayRecorder113c,
  exportPlayRecording113c,
  replayPlayRecording113c,
  type PlayRecordingBundle113c,
} from '../../src/server-host/index.ts'
import { WAYPOINT_AREA_IDS_113C } from '../../src/server-host/d2gs-kernel-bridge-113c.ts'
import { createAreaBootstrapResolver } from '../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../lib/node-map-loader.ts'
import { BotDriver } from './bot/bot-driver.ts'
import {
  readActiveUnits,
  readGeneratedLevelRooms,
  type ObservedObject,
  type ObservedPoint,
} from './bot/kernel-observer.ts'
import { chebyshevDist } from './bot/pathfinder.ts'
import {
  buildOracleScenarioJson,
  compareOracleWithRecording,
  oracleQueue0InputsFromScenario,
  strictLockstepViolations,
} from './import-play-recording.ts'
import { createUnitStateProbe } from './rerecord-play-recordings.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../..')
const DEFAULT_TILES_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')
const DEFAULT_K7_SPECS_PATH = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k7/k7-prereq-specs.json')

const CANONICAL_ORACLE_CHAR_NAME = 'Oracle'
const DEFAULT_VERIFY_SEED = 12345
const INVENTORY_COLS = 10
const INVENTORY_ROWS = 4
/** Classic personal stash dimensions (`Inventory.bin` rows 8/24: `gridX = 6, gridY = 4`). */
const CLASSIC_STASH_COLS = 6
const CLASSIC_STASH_ROWS = 4
/** Valid `.d2s` header `+0x24` `statusFlags` masks accepted by `PrereqSaveSpec`. */
const ALLOWED_PREREQ_STATUS_FLAGS: ReadonlySet<number> = new Set([0x00, 0x04, 0x20, 0x24])
/** Act 5 quest words scrubbed when authoring a Classic (`(statusFlags & 0x20) === 0`) save. */
const ACT5_QUEST_WORDS_TO_SCRUB: readonly number[] = [28, 34, 35, 36, 37, 38, 39, 40]
/** First Act 5 waypoint index in `WAYPOINT_AREA_IDS_113C` (`30..38` = Harrogath..WSK2). */
const ACT5_FIRST_WP_INDEX = 30

/** Canonical town waypoint object class IDs in 1.13c (`Objects.txt`). */
const TOWN_WAYPOINT_CLASS_IDS: ReadonlySet<number> = new Set([119, 156, 237, 398, 429])

const CLASS_ID_TO_EXP_NAME: Readonly<Record<number, string>> = {
  0: 'Amazon',
  1: 'Sorceress',
  2: 'Necromancer',
  3: 'Paladin',
  4: 'Barbarian',
  5: 'Druid',
  6: 'Assassin',
}

const CANONICAL_L40_BASE_SAVES: Readonly<Record<number, string>> = {
  0: 'tests/fixtures/oracle/saves/amazon-l40-passives.d2s',
  1: 'tests/fixtures/oracle/saves/sorceress-l40-elemental.d2s',
  2: 'tests/fixtures/oracle/saves/necromancer-l40-curses-summons.d2s',
  3: 'tests/fixtures/oracle/saves/paladin-l40-auras.d2s',
  4: 'tests/fixtures/oracle/saves/barbarian-l40-warcries.d2s',
  5: 'tests/fixtures/oracle/saves/druid-l40-base.d2s',
  6: 'tests/fixtures/oracle/saves/assassin-l40-base.d2s',
}

const CANONICAL_L1_BASE_SAVES: Readonly<Record<number, string>> = {
  0: 'tests/fixtures/oracle/saves/a1-amazon-l1.d2s',
  1: 'tests/fixtures/oracle/saves/a1-sorceress-l1.d2s',
  2: 'tests/fixtures/oracle/saves/a1-necromancer-l1.d2s',
  3: 'tests/fixtures/oracle/saves/a1-paladin-l1.d2s',
  5: 'tests/fixtures/oracle/saves/a1-druid-l1.d2s',
  6: 'tests/fixtures/oracle/saves/a1-assassin-l1.d2s',
}

const ALLOWED_PREREQ_SAVE_SPEC_KEYS: ReadonlySet<string> = new Set([
  'baseSave',
  'charName',
  'charClass',
  'level',
  'exp',
  'gold',
  'skills',
  'stats',
  'unequip',
  'c2s',
  'difficulty',
  'act',
  'progression',
  'statusFlags',
  'mapSeed',
  'unlockWaypointAreaIds',
  'questWords',
  'questWordsByDifficulty',
  'items',
  'mercItems',
  'outPath',
])

const ALLOWED_PREREQ_ITEM_SPEC_KEYS: ReadonlySet<string> = new Set([
  'code',
  'bodyLoc',
  'quality',
  'ilvl',
  'quantity',
  'identified',
  'totalSockets',
  'curDurability',
  'uniqueItemId',
  'stats',
])

const ALLOWED_SPEC_WRAPPER_KEYS: ReadonlySet<string> = new Set(['specs'])

export type PrereqSaveItemStatTuple =
  | readonly [number, number]
  | readonly [number, number, number]

export interface PrereqSaveItemSpec {
  readonly code: string
  readonly bodyLoc?: number | undefined
  readonly quality?: number | undefined
  readonly ilvl?: number | undefined
  readonly quantity?: number | undefined
  readonly identified?: boolean | undefined
  readonly totalSockets?: number | undefined
  readonly curDurability?: number | undefined
  readonly uniqueItemId?: number | undefined
  readonly stats?: readonly PrereqSaveItemStatTuple[] | undefined
}

export interface PrereqSaveSpec {
  readonly baseSave?: string | undefined
  /** Optional character name (`[A-Za-z][A-Za-z_-]{1,14}`, default `"Oracle"`). Required for distinct multi-client saves. */
  readonly charName?: string | undefined
  readonly charClass: 0 | 1 | 2 | 3 | 4 | 5 | 6
  readonly level?: number | undefined
  readonly exp?: number | undefined
  readonly gold?: number | undefined
  readonly skills?: readonly (readonly [number, number])[] | undefined
  readonly stats?: readonly (readonly [number, number])[] | undefined
  readonly unequip?: readonly number[] | undefined
  readonly c2s?: readonly string[] | undefined
  readonly difficulty: 0 | 1 | 2
  readonly act: 0 | 1 | 2 | 3 | 4
  readonly progression?: number | undefined
  readonly statusFlags?: number | undefined
  readonly mapSeed?: number | undefined
  readonly unlockWaypointAreaIds: readonly number[]
  readonly questWords: Readonly<Record<number, number>>
  readonly questWordsByDifficulty?:
    | Partial<Readonly<Record<0 | 1 | 2, Readonly<Record<number, number>>>>>
    | undefined
  readonly items?: readonly PrereqSaveItemSpec[] | undefined
  readonly mercItems?: readonly PrereqSaveItemSpec[] | undefined
  readonly outPath: string
}

export interface BuiltPrereqSaveBytes {
  readonly bytes: Uint8Array
  readonly parsed: D2sDecodedCharacterSave
  readonly equipSpecs: readonly (readonly [string, number, number, number])[]
  readonly expectedWaypointIndices: readonly number[]
  readonly expectedQuestWordsRaw: Readonly<Record<number, number>>
  readonly expectedQuestWordsNormalized: Readonly<Record<number, number>>
}

export interface HeadlessSaveVerificationReport {
  readonly savePath: string
  readonly frames: number
  readonly inputs: number
  readonly s2c28QuestWords: readonly number[]
  readonly s2c52Seen: boolean
  readonly s2c63WaypointIndices: readonly number[]
  /** Waypoint indices set in the `.d2s` bytes for the active difficulty, before any click. */
  readonly savedWaypointIndices: readonly number[]
  /** Waypoint index of the town the character loads into (the waypoint the verifier operates). */
  readonly townWaypointIndex: number
  /**
   * `true` when the `.d2s` did not have the town waypoint bit and the verifier's `C2S 0x13` on the
   * town waypoint set it, so `s2c63WaypointIndices` holds one index more than `savedWaypointIndices`.
   */
  readonly townWaypointActivatedByClick: boolean
  readonly dllFirstPacketDivergence: number | null
  readonly dllFirstStateDivergence: number | null
  readonly matchedItemCodes: readonly string[]
}

/**
 * Exact `D2Common.#10795` (`0x6FD7D140`, `QUESTRECORD_CopyBufferToRecord` with `bResetSessionBits = 1`)
 * load-time quest word normalization (`kb/save/d2s-quests-waypoints-layout-113c.md` §2.2):
 * For `wordIdx in 0..41`: clears bit 13 (`0x2000`) and bit 14 (`0x4000`), and sets bit 15 (`0x8000`)
 * when bit 1 (`0x0002`, `QFLAG_REWARDPENDING`) is set.
 */
export function normalizeQuestWordForLoad113c(wordIdx: number, rawWord: number): number {
  const w = rawWord & 0xffff
  if (wordIdx < 0 || wordIdx >= 42) {
    return w
  }
  let normalized = w & ~0x6000
  if ((normalized & 0x0002) !== 0) {
    normalized |= 0x8000
  }
  return normalized & 0xffff
}

/** Map a `Levels.txt` area ID to its canonical 1.13c waypoint index (`0..38`), throwing on invalid IDs. */
export function requireWaypointIndexForAreaId113c(areaId: number): number {
  if (!Number.isInteger(areaId)) {
    throw new RangeError(`Invalid waypoint areaId ${String(areaId)}: expected integer`)
  }
  const idx = WAYPOINT_AREA_IDS_113C.indexOf(areaId)
  if (idx < 0) {
    throw new RangeError(
      `Invalid 1.13c waypoint areaId ${String(areaId)}: not in WAYPOINT_AREA_IDS_113C (${WAYPOINT_AREA_IDS_113C.join(',')})`,
    )
  }
  return idx
}

/** Extract sorted unlocked waypoint indices (`0..38`) from a decoded `.d2s` for `difficulty`. */
export function readUnlockedWaypointIndices113c(
  parsed: D2sDecodedCharacterSave,
  difficulty: 0 | 1 | 2,
): number[] {
  const wpSlice = parsed.waypoints[difficulty]
  const indices: number[] = []
  for (let wpIdx = 0; wpIdx < WAYPOINT_AREA_IDS_113C.length; wpIdx++) {
    const byteIdx = 2 + (wpIdx >> 3)
    const bitMask = 1 << (wpIdx & 7)
    if (byteIdx < wpSlice.byteLength && (wpSlice[byteIdx]! & bitMask) !== 0) {
      indices.push(wpIdx)
    }
  }
  return indices
}

/**
 * Waypoint indices the real DLL holds in memory right after loading a `.d2s`, before any click.
 *
 * Per-difficulty slot load (`D2Game` `0x6FD0B4E0` / `0x6FC73040` -> `D2Common.#10979`
 * `0x6FDB7D60`, `kb/save/d2s-quests-waypoints-layout-113c.md` §3): the 16-byte slot is copied; a
 * slot whose header is `0x0000` or `0x0101` (not the current `0x0102`) has its saved bits dropped;
 * then waypoint-table entry 0 (index 0, Rogue Encampment) is always OR-ed in. The current Act's
 * town waypoint is NOT added by the load.
 */
export function readLoadedWaypointIndices113c(
  parsed: D2sDecodedCharacterSave,
  difficulty: 0 | 1 | 2,
): number[] {
  const wpSlice = parsed.waypoints[difficulty]
  const header = wpSlice.byteLength >= 2 ? wpSlice[0]! | (wpSlice[1]! << 8) : 0
  const saved = header === 0x0102 ? readUnlockedWaypointIndices113c(parsed, difficulty) : []
  return Array.from(new Set([0, ...saved])).sort((a, b) => a - b)
}

/** Resolve the canonical real-DLL base `.d2s` path when `spec.baseSave` is omitted. */
export function resolveCanonicalBaseSave(
  charClass: number,
  targetLevel?: number,
  repoRoot = REPO_ROOT,
): string {
  if (!Number.isInteger(charClass) || charClass < 0 || charClass > 6) {
    throw new RangeError(`Invalid charClass ${String(charClass)} (expected integer 0..6)`)
  }
  if (targetLevel !== undefined) {
    if (!Number.isInteger(targetLevel) || targetLevel < 1 || targetLevel > 99) {
      throw new RangeError(`Invalid targetLevel ${String(targetLevel)} (expected integer 1..99)`)
    }
  }
  const useL1 = targetLevel !== undefined && targetLevel < 40
  const table = useL1 ? CANONICAL_L1_BASE_SAVES : CANONICAL_L40_BASE_SAVES
  const rel = table[charClass]
  if (rel === undefined) {
    const tier = useL1 ? `level<40 (targetLevel=${String(targetLevel)})` : 'level>=40'
    throw new Error(
      `No canonical full .d2s base fixture exists for charClass=${String(charClass)} (${tier}); specify spec.baseSave explicitly`,
    )
  }
  const full = resolve(repoRoot, rel)
  if (!existsSync(full)) {
    throw new Error(`Canonical base save not found: ${full}`)
  }
  return full
}

function isPlainRecord(raw: unknown): raw is Record<string, unknown> {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
}

function assertAllowedKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  label: string,
): void {
  const keys = Object.keys(obj)
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i]!
    if (!allowed.has(k)) {
      throw new Error(`Unknown field "${k}" in ${label}`)
    }
  }
}

function validateSkillOrStatPairs(
  raw: unknown,
  fieldName: 'skills' | 'stats',
): readonly (readonly [number, number])[] {
  if (!Array.isArray(raw)) {
    throw new TypeError(`Invalid ${fieldName}: expected array of [id, points] pairs`)
  }
  const out: (readonly [number, number])[] = []
  for (let i = 0; i < raw.length; i++) {
    const entry: unknown = raw[i]
    if (!Array.isArray(entry) || entry.length !== 2) {
      throw new TypeError(`Invalid ${fieldName}[${String(i)}]: expected [id, points] 2-tuple`)
    }
    const id: unknown = entry[0]
    const pts: unknown = entry[1]
    if (typeof id !== 'number' || !Number.isInteger(id) || id < 0 || id > 0xffff) {
      throw new RangeError(
        `Invalid ${fieldName}[${String(i)}][0] id=${String(id)} (expected integer 0..65535)`,
      )
    }
    if (typeof pts !== 'number' || !Number.isInteger(pts) || pts <= 0) {
      throw new RangeError(
        `Invalid ${fieldName}[${String(i)}][1] points=${String(pts)} (expected positive integer)`,
      )
    }
    out.push([id, pts])
  }
  return out
}

/** Strictly validate a single `PrereqSaveItemSpec` entry, rejecting unknown keys and invalid ranges. */
export function validatePrereqSaveItemSpec(
  raw: unknown,
  label = 'PrereqSaveItemSpec',
): PrereqSaveItemSpec {
  if (!isPlainRecord(raw)) {
    throw new TypeError(`Invalid ${label}: expected plain object`)
  }
  assertAllowedKeys(raw, ALLOWED_PREREQ_ITEM_SPEC_KEYS, label)

  if (typeof raw.code !== 'string') {
    throw new TypeError(`Invalid ${label}.code: expected string`)
  }
  const trimmedCode = raw.code.trim()
  if (trimmedCode.length < 3 || trimmedCode.length > 4 || !/^[\x21-\x7e]+$/.test(trimmedCode)) {
    throw new RangeError(`Invalid ${label}.code "${raw.code}" (expected 3-4 ASCII chars)`)
  }

  let bodyLoc: number | undefined
  if (raw.bodyLoc !== undefined) {
    if (
      typeof raw.bodyLoc !== 'number' ||
      !Number.isInteger(raw.bodyLoc) ||
      raw.bodyLoc < 1 ||
      raw.bodyLoc > 12
    ) {
      throw new RangeError(
        `Invalid ${label}.bodyLoc=${String(raw.bodyLoc)} (expected integer 1..12)`,
      )
    }
    bodyLoc = raw.bodyLoc
  }

  let quality: number | undefined
  if (raw.quality !== undefined) {
    if (
      typeof raw.quality !== 'number' ||
      !Number.isInteger(raw.quality) ||
      raw.quality < 1 ||
      raw.quality > 8
    ) {
      throw new RangeError(
        `Invalid ${label}.quality=${String(raw.quality)} (expected integer 1..8)`,
      )
    }
    quality = raw.quality
  }

  let ilvl: number | undefined
  if (raw.ilvl !== undefined) {
    if (
      typeof raw.ilvl !== 'number' ||
      !Number.isInteger(raw.ilvl) ||
      raw.ilvl < 1 ||
      raw.ilvl > 99
    ) {
      throw new RangeError(`Invalid ${label}.ilvl=${String(raw.ilvl)} (expected integer 1..99)`)
    }
    ilvl = raw.ilvl
  }

  let quantity: number | undefined
  if (raw.quantity !== undefined) {
    if (
      typeof raw.quantity !== 'number' ||
      !Number.isInteger(raw.quantity) ||
      raw.quantity < 0 ||
      raw.quantity > 511
    ) {
      throw new RangeError(
        `Invalid ${label}.quantity=${String(raw.quantity)} (expected 9-bit integer 0..511)`,
      )
    }
    if (bodyLoc !== undefined) {
      throw new RangeError(
        `Invalid ${label}: quantity cannot be combined with equipped bodyLoc=${String(bodyLoc)}`,
      )
    }
    quantity = raw.quantity
  }

  let identified: boolean | undefined
  if (raw.identified !== undefined) {
    if (typeof raw.identified !== 'boolean') {
      throw new TypeError(`Invalid ${label}.identified: expected boolean`)
    }
    if (raw.identified === false && bodyLoc !== undefined) {
      throw new RangeError(
        `Invalid ${label}: identified=false cannot be combined with equipped bodyLoc=${String(bodyLoc)}`,
      )
    }
    identified = raw.identified
  }

  let totalSockets: number | undefined
  if (raw.totalSockets !== undefined) {
    if (
      typeof raw.totalSockets !== 'number' ||
      !Number.isInteger(raw.totalSockets) ||
      raw.totalSockets < 0 ||
      raw.totalSockets > 6
    ) {
      throw new RangeError(
        `Invalid ${label}.totalSockets=${String(raw.totalSockets)} (expected integer 0..6)`,
      )
    }
    if (bodyLoc !== undefined) {
      throw new RangeError(
        `Invalid ${label}: totalSockets cannot be combined with equipped bodyLoc=${String(bodyLoc)}`,
      )
    }
    totalSockets = raw.totalSockets
  }

  let curDurability: number | undefined
  if (raw.curDurability !== undefined) {
    if (
      typeof raw.curDurability !== 'number' ||
      !Number.isInteger(raw.curDurability) ||
      raw.curDurability < 0 ||
      raw.curDurability > 255
    ) {
      throw new RangeError(
        `Invalid ${label}.curDurability=${String(raw.curDurability)} (expected integer 0..255)`,
      )
    }
    if (bodyLoc !== undefined) {
      throw new RangeError(
        `Invalid ${label}: curDurability cannot be combined with equipped bodyLoc=${String(bodyLoc)}`,
      )
    }
    curDurability = raw.curDurability
  }

  let uniqueItemId: number | undefined
  if (raw.uniqueItemId !== undefined) {
    if (
      typeof raw.uniqueItemId !== 'number' ||
      !Number.isInteger(raw.uniqueItemId) ||
      raw.uniqueItemId < 0 ||
      raw.uniqueItemId > 0xfff
    ) {
      throw new RangeError(
        `Invalid ${label}.uniqueItemId=${String(raw.uniqueItemId)} (expected 12-bit integer 0..4095)`,
      )
    }
    if (bodyLoc !== undefined) {
      throw new RangeError(
        `Invalid ${label}: uniqueItemId cannot be combined with equipped bodyLoc=${String(bodyLoc)}`,
      )
    }
    if (quality !== 7) {
      throw new RangeError(
        `Invalid ${label}: uniqueItemId=${String(raw.uniqueItemId)} requires quality=7 (Unique)`,
      )
    }
    uniqueItemId = raw.uniqueItemId
  }

  let stats: PrereqSaveItemStatTuple[] | undefined
  if (raw.stats !== undefined) {
    if (!Array.isArray(raw.stats)) {
      throw new TypeError(`Invalid ${label}.stats: expected array of [statId, value] or [statId, value, param] tuples`)
    }
    if (bodyLoc !== undefined) {
      throw new RangeError(
        `Invalid ${label}: stats cannot be combined with equipped bodyLoc=${String(bodyLoc)}`,
      )
    }
    stats = []
    for (let i = 0; i < raw.stats.length; i++) {
      const entry = raw.stats[i]
      if (!Array.isArray(entry) || (entry.length !== 2 && entry.length !== 3)) {
        throw new TypeError(`Invalid ${label}.stats[${String(i)}]: expected [statId, value] or [statId, value, param]`)
      }
      const statId = entry[0]
      const value = entry[1]
      const param = entry.length === 3 ? entry[2] : 0
      if (typeof statId !== 'number' || !Number.isInteger(statId) || statId < 0 || statId >= 511) {
        throw new RangeError(`Invalid ${label}.stats[${String(i)}].statId=${String(statId)} (expected 0..510)`)
      }
      if (typeof value !== 'number' || !Number.isInteger(value)) {
        throw new RangeError(`Invalid ${label}.stats[${String(i)}].value=${String(value)} (expected integer)`)
      }
      if (typeof param !== 'number' || !Number.isInteger(param) || param < 0) {
        throw new RangeError(`Invalid ${label}.stats[${String(i)}].param=${String(param)} (expected non-negative integer)`)
      }
      stats.push(entry.length === 3 ? [statId, value, param] : [statId, value])
    }
  }

  return {
    code: trimmedCode,
    ...(bodyLoc !== undefined ? { bodyLoc } : {}),
    ...(quality !== undefined ? { quality } : {}),
    ...(ilvl !== undefined ? { ilvl } : {}),
    ...(quantity !== undefined ? { quantity } : {}),
    ...(identified !== undefined ? { identified } : {}),
    ...(totalSockets !== undefined ? { totalSockets } : {}),
    ...(curDurability !== undefined ? { curDurability } : {}),
    ...(uniqueItemId !== undefined ? { uniqueItemId } : {}),
    ...(stats !== undefined ? { stats } : {}),
  }
}

/** Strictly validate a `questWords` map (plain non-array object, integer keys `0..47`, uint16 values). */
export function validateQuestWordsRecord(
  raw: unknown,
  label = 'questWords',
): Record<number, number> {
  if (!isPlainRecord(raw)) {
    throw new TypeError(`Invalid ${label}: expected plain object mapping quest word 0..47 -> uint16`)
  }
  const out: Record<number, number> = {}
  const entries = Object.entries(raw)
  for (let i = 0; i < entries.length; i++) {
    const rawKey = entries[i]![0]
    const rawVal = entries[i]![1]
    const wIdx = Number(rawKey)
    if (!Number.isInteger(wIdx) || wIdx < 0 || wIdx >= 48 || String(wIdx) !== rawKey.trim()) {
      throw new RangeError(`Invalid ${label} key "${rawKey}" (expected integer 0..47)`)
    }
    out[wIdx] = parseQuestWordValue(rawVal, rawKey)
  }
  return out
}

function validateQuestWordsByDifficultyRecord(
  raw: unknown,
  label = 'questWordsByDifficulty',
): Partial<Record<0 | 1 | 2, Record<number, number>>> {
  if (!isPlainRecord(raw)) {
    throw new TypeError(
      `Invalid ${label}: expected plain object mapping difficulty "0"|"1"|"2" -> questWords`,
    )
  }
  const out: Partial<Record<0 | 1 | 2, Record<number, number>>> = {}
  const entries = Object.entries(raw)
  for (let i = 0; i < entries.length; i++) {
    const rawDiffKey = entries[i]![0]
    const rawDiffVal = entries[i]![1]
    const diffNum = Number(rawDiffKey)
    if (
      (diffNum !== 0 && diffNum !== 1 && diffNum !== 2) ||
      String(diffNum) !== rawDiffKey.trim()
    ) {
      throw new RangeError(`Invalid ${label} difficulty key "${rawDiffKey}" (expected "0", "1", or "2")`)
    }
    out[diffNum] = validateQuestWordsRecord(rawDiffVal, `${label}["${rawDiffKey}"]`)
  }
  return out
}

function validateUnlockWaypointAreaIds(raw: unknown, label = 'unlockWaypointAreaIds'): number[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new RangeError(`${label} must be a non-empty array of valid 1.13c waypoint area IDs`)
  }
  const out: number[] = []
  for (let i = 0; i < raw.length; i++) {
    const areaId: unknown = raw[i]
    if (typeof areaId !== 'number') {
      throw new RangeError(`Invalid ${label}[${String(i)}]: expected integer area ID`)
    }
    requireWaypointIndexForAreaId113c(areaId)
    out.push(areaId)
  }
  return out
}

function validateItemsArray(raw: unknown, label = 'items'): PrereqSaveItemSpec[] {
  if (!Array.isArray(raw)) {
    throw new TypeError(`Invalid ${label}: expected array`)
  }
  const out: PrereqSaveItemSpec[] = []
  for (let i = 0; i < raw.length; i++) {
    out.push(validatePrereqSaveItemSpec(raw[i], `${label}[${String(i)}]`))
  }
  return out
}

function validateUnequipSlots(raw: unknown, label = 'unequip'): readonly number[] {
  if (!Array.isArray(raw)) {
    throw new TypeError(`Invalid ${label}: expected array of bodyLoc integers 1..12`)
  }
  const out: number[] = []
  for (let i = 0; i < raw.length; i++) {
    const slot: unknown = raw[i]
    if (typeof slot !== 'number' || !Number.isInteger(slot) || slot < 1 || slot > 12) {
      throw new RangeError(
        `Invalid ${label}[${String(i)}]=${String(slot)} (expected bodyLoc integer 1..12)`,
      )
    }
    out.push(slot)
  }
  return out
}

function validateC2sHexArray(raw: unknown, label = 'c2s'): readonly string[] {
  if (!Array.isArray(raw)) {
    throw new TypeError(`Invalid ${label}: expected array of hex C2S packet strings`)
  }
  const out: string[] = []
  for (let i = 0; i < raw.length; i++) {
    const pkt: unknown = raw[i]
    if (typeof pkt !== 'string') {
      throw new TypeError(`Invalid ${label}[${String(i)}]: expected hex string`)
    }
    const clean = pkt.replace(/\s+/g, '').toLowerCase()
    if (clean.length === 0 || clean.length % 2 !== 0 || !/^[0-9a-f]+$/.test(clean)) {
      throw new RangeError(
        `Invalid ${label}[${String(i)}]="${pkt}" (expected non-empty even-length hex string)`,
      )
    }
    out.push(clean)
  }
  return out
}

/**
 * Strictly validate a `PrereqSaveSpec` object, rejecting unknown keys and out-of-range values
 * with zero silent defaults.
 */
export function validatePrereqSaveSpec(
  raw: unknown,
  options: { readonly requireOutPath?: boolean | undefined; readonly label?: string | undefined } = {},
): PrereqSaveSpec {
  const label = options.label ?? 'PrereqSaveSpec'
  const requireOutPath = options.requireOutPath !== false
  if (!isPlainRecord(raw)) {
    throw new TypeError(`Invalid ${label}: expected plain object`)
  }
  assertAllowedKeys(raw, ALLOWED_PREREQ_SAVE_SPEC_KEYS, label)

  let baseSave: string | undefined
  if (raw.baseSave !== undefined) {
    if (typeof raw.baseSave !== 'string' || raw.baseSave.trim().length === 0) {
      throw new TypeError(`Invalid ${label}.baseSave: expected non-empty string`)
    }
    baseSave = raw.baseSave
  }

  let charName: string | undefined
  if (raw.charName !== undefined) {
    if (typeof raw.charName !== 'string' || !/^[A-Za-z][A-Za-z_-]{1,14}$/.test(raw.charName)) {
      throw new TypeError(
        `Invalid ${label}.charName=${String(raw.charName)} (expected /^[A-Za-z][A-Za-z_-]{1,14}$/)`,
      )
    }
    charName = raw.charName
  }

  if (
    typeof raw.charClass !== 'number' ||
    !Number.isInteger(raw.charClass) ||
    raw.charClass < 0 ||
    raw.charClass > 6
  ) {
    throw new RangeError(
      `Invalid ${label}.charClass=${String(raw.charClass)} (expected integer 0..6)`,
    )
  }
  const charClass = raw.charClass as 0 | 1 | 2 | 3 | 4 | 5 | 6

  let level: number | undefined
  if (raw.level !== undefined) {
    if (
      typeof raw.level !== 'number' ||
      !Number.isInteger(raw.level) ||
      raw.level < 1 ||
      raw.level > 99
    ) {
      throw new RangeError(`Invalid ${label}.level=${String(raw.level)} (expected integer 1..99)`)
    }
    level = raw.level
  }

  let exp: number | undefined
  if (raw.exp !== undefined) {
    if (
      typeof raw.exp !== 'number' ||
      !Number.isInteger(raw.exp) ||
      raw.exp < 0 ||
      raw.exp > 0xffffffff
    ) {
      throw new RangeError(
        `Invalid ${label}.exp=${String(raw.exp)} (expected uint32 integer 0..4294967295)`,
      )
    }
    exp = raw.exp
  }

  let gold: number | undefined
  if (raw.gold !== undefined) {
    if (
      typeof raw.gold !== 'number' ||
      !Number.isInteger(raw.gold) ||
      raw.gold < 0 ||
      raw.gold > 0xffffffff
    ) {
      throw new RangeError(
        `Invalid ${label}.gold=${String(raw.gold)} (expected uint32 integer 0..4294967295)`,
      )
    }
    gold = raw.gold
  }

  const skills =
    raw.skills !== undefined ? validateSkillOrStatPairs(raw.skills, 'skills') : undefined
  const stats = raw.stats !== undefined ? validateSkillOrStatPairs(raw.stats, 'stats') : undefined
  const unequip =
    raw.unequip !== undefined ? validateUnequipSlots(raw.unequip, `${label}.unequip`) : undefined
  const c2s = raw.c2s !== undefined ? validateC2sHexArray(raw.c2s, `${label}.c2s`) : undefined

  if (raw.difficulty !== 0 && raw.difficulty !== 1 && raw.difficulty !== 2) {
    throw new RangeError(
      `Invalid ${label}.difficulty=${String(raw.difficulty)} (expected 0, 1, or 2)`,
    )
  }
  const difficulty = raw.difficulty as 0 | 1 | 2

  if (
    typeof raw.act !== 'number' ||
    !Number.isInteger(raw.act) ||
    raw.act < 0 ||
    raw.act > 4
  ) {
    throw new RangeError(`Invalid ${label}.act=${String(raw.act)} (expected integer 0..4)`)
  }
  const act = raw.act as 0 | 1 | 2 | 3 | 4

  let progression: number | undefined
  if (raw.progression !== undefined) {
    if (
      typeof raw.progression !== 'number' ||
      !Number.isInteger(raw.progression) ||
      raw.progression < 0 ||
      raw.progression > 15
    ) {
      throw new RangeError(
        `Invalid ${label}.progression=${String(raw.progression)} (expected integer 0..15)`,
      )
    }
    progression = raw.progression
  }

  let statusFlags: number | undefined
  if (raw.statusFlags !== undefined) {
    if (
      typeof raw.statusFlags !== 'number' ||
      !Number.isInteger(raw.statusFlags) ||
      !ALLOWED_PREREQ_STATUS_FLAGS.has(raw.statusFlags)
    ) {
      throw new RangeError(
        `Invalid ${label}.statusFlags=${String(raw.statusFlags)} (expected 0x00 Classic, 0x04 Classic HC, 0x20 LoD, or 0x24 LoD HC)`,
      )
    }
    statusFlags = raw.statusFlags
  }

  const isClassicSpec = statusFlags !== undefined && (statusFlags & 0x20) === 0
  if (isClassicSpec) {
    if (charClass > 4) {
      throw new RangeError(
        `Invalid ${label}.charClass=${String(charClass)} for Classic statusFlags=0x${statusFlags!.toString(16)} (expected 0..4; Druid/Assassin require Expansion 0x20)`,
      )
    }
    if (act > 3) {
      throw new RangeError(
        `Invalid ${label}.act=${String(act)} for Classic statusFlags=0x${statusFlags!.toString(16)} (expected 0..3; Act 5 requires Expansion 0x20)`,
      )
    }
    if (progression !== undefined && progression > 12) {
      throw new RangeError(
        `Invalid ${label}.progression=${String(progression)} for Classic statusFlags=0x${statusFlags!.toString(16)} (expected integer 0..12; Classic has 4 acts per difficulty)`,
      )
    }
  }

  let mapSeed: number | undefined
  if (raw.mapSeed !== undefined) {
    if (
      typeof raw.mapSeed !== 'number' ||
      !Number.isInteger(raw.mapSeed) ||
      raw.mapSeed <= 0 ||
      raw.mapSeed > 0xffffffff
    ) {
      throw new RangeError(
        `Invalid ${label}.mapSeed=${String(raw.mapSeed)} (expected uint32 integer 1..4294967295)`,
      )
    }
    mapSeed = raw.mapSeed
  }

  const unlockWaypointAreaIds = validateUnlockWaypointAreaIds(
    raw.unlockWaypointAreaIds,
    `${label}.unlockWaypointAreaIds`,
  )
  const questWords = validateQuestWordsRecord(raw.questWords, `${label}.questWords`)
  const questWordsByDifficulty =
    raw.questWordsByDifficulty !== undefined
      ? validateQuestWordsByDifficultyRecord(
          raw.questWordsByDifficulty,
          `${label}.questWordsByDifficulty`,
        )
      : undefined
  const items = raw.items !== undefined ? validateItemsArray(raw.items, `${label}.items`) : undefined
  const mercItems =
    raw.mercItems !== undefined ? validateItemsArray(raw.mercItems, `${label}.mercItems`) : undefined
  if (isClassicSpec) {
    for (let i = 0; i < unlockWaypointAreaIds.length; i++) {
      const wpIdx = requireWaypointIndexForAreaId113c(unlockWaypointAreaIds[i]!)
      if (wpIdx >= ACT5_FIRST_WP_INDEX) {
        throw new RangeError(
          `Invalid ${label}.unlockWaypointAreaIds[${String(i)}]=${String(unlockWaypointAreaIds[i])} for Classic statusFlags=0x${statusFlags!.toString(16)} (Act 5 waypoints require Expansion 0x20)`,
        )
      }
    }
    if (questWordsByDifficulty !== undefined) {
      for (const [dKey, qMap] of Object.entries(questWordsByDifficulty)) {
        if (qMap === undefined) continue
        for (const [wKey, wVal] of Object.entries(qMap)) {
          const wIdx = Number(wKey)
          if (ACT5_QUEST_WORDS_TO_SCRUB.includes(wIdx) && wVal !== 0) {
            throw new RangeError(
              `Invalid ${label}.questWordsByDifficulty["${dKey}"]: Classic save cannot set non-zero Act 5 quest word ${String(wIdx)}=0x${wVal.toString(16)}`,
            )
          }
        }
      }
    }
    if (mercItems !== undefined && mercItems.length > 0) {
      throw new RangeError(
        `Invalid ${label}.mercItems for Classic statusFlags=0x${statusFlags!.toString(16)} (Classic mercenaries cannot carry equipment)`,
      )
    }
  }
  if (mercItems !== undefined) {
    const usedBodyLocs = new Set<number>()
    for (let i = 0; i < mercItems.length; i++) {
      const mi = mercItems[i]!
      if (mi.bodyLoc !== 1 && mi.bodyLoc !== 3 && mi.bodyLoc !== 4) {
        throw new RangeError(
          `Invalid ${label}.mercItems[${String(i)}].bodyLoc=${String(mi.bodyLoc)} (merc items require bodyLoc 1, 3, or 4)`,
        )
      }
      if (usedBodyLocs.has(mi.bodyLoc)) {
        throw new RangeError(
          `Duplicate ${label}.mercItems bodyLoc=${String(mi.bodyLoc)}`,
        )
      }
      usedBodyLocs.add(mi.bodyLoc)
    }
  }

  let outPath = ''
  if (raw.outPath !== undefined) {
    if (typeof raw.outPath !== 'string' || raw.outPath.trim().length === 0) {
      throw new TypeError(`Invalid ${label}.outPath: expected non-empty string`)
    }
    outPath = raw.outPath
  } else if (requireOutPath) {
    throw new TypeError(`Missing required field ${label}.outPath (expected non-empty string)`)
  }

  return {
    ...(baseSave !== undefined ? { baseSave } : {}),
    ...(charName !== undefined ? { charName } : {}),
    charClass,
    ...(level !== undefined ? { level } : {}),
    ...(exp !== undefined ? { exp } : {}),
    ...(gold !== undefined ? { gold } : {}),
    ...(skills !== undefined ? { skills } : {}),
    ...(stats !== undefined ? { stats } : {}),
    ...(unequip !== undefined ? { unequip } : {}),
    ...(c2s !== undefined ? { c2s } : {}),
    difficulty,
    act,
    ...(progression !== undefined ? { progression } : {}),
    ...(statusFlags !== undefined ? { statusFlags } : {}),
    ...(mapSeed !== undefined ? { mapSeed } : {}),
    unlockWaypointAreaIds,
    questWords,
    ...(questWordsByDifficulty !== undefined ? { questWordsByDifficulty } : {}),
    ...(items !== undefined ? { items } : {}),
    ...(mercItems !== undefined ? { mercItems } : {}),
    outPath,
  }
}

/**
 * Strictly validate a parsed JSON spec file (either a single `PrereqSaveSpec` or a `{ specs: [...] }` wrapper),
 * rejecting unknown wrapper keys and malformed elements.
 */
export function validatePrereqSaveSpecFile(raw: unknown): PrereqSaveSpec[] {
  if (!isPlainRecord(raw)) {
    throw new TypeError('Invalid spec file: expected JSON object')
  }
  if ('specs' in raw) {
    assertAllowedKeys(raw, ALLOWED_SPEC_WRAPPER_KEYS, 'spec file wrapper')
    if (!Array.isArray(raw.specs) || raw.specs.length === 0) {
      throw new RangeError('Invalid spec file: "specs" must be a non-empty array')
    }
    const out: PrereqSaveSpec[] = []
    for (let i = 0; i < raw.specs.length; i++) {
      out.push(
        validatePrereqSaveSpec(raw.specs[i], {
          requireOutPath: true,
          label: `specs[${String(i)}]`,
        }),
      )
    }
    return out
  }
  return [validatePrereqSaveSpec(raw, { requireOutPath: true, label: 'spec' })]
}

/**
 * Strictly validate an optional expected spec passed to `verifySaveOnHeadlessDll`
 * (accepts either a full `PrereqSaveSpec` or a partial subset of its known fields; rejects unknown keys).
 */
export function validateExpectedVerifySpec(
  raw: unknown,
  label = 'expectedSpec',
): Partial<
  Pick<
    PrereqSaveSpec,
    'difficulty' | 'progression' | 'statusFlags' | 'unlockWaypointAreaIds' | 'questWords' | 'items' | 'mercItems'
  >
> {
  if (!isPlainRecord(raw)) {
    throw new TypeError(`Invalid ${label}: expected plain object`)
  }
  assertAllowedKeys(raw, ALLOWED_PREREQ_SAVE_SPEC_KEYS, label)

  if (raw.baseSave !== undefined && (typeof raw.baseSave !== 'string' || raw.baseSave.trim().length === 0)) {
    throw new TypeError(`Invalid ${label}.baseSave: expected non-empty string`)
  }
  if (
    raw.charClass !== undefined &&
    (typeof raw.charClass !== 'number' || !Number.isInteger(raw.charClass) || raw.charClass < 0 || raw.charClass > 6)
  ) {
    throw new RangeError(`Invalid ${label}.charClass=${String(raw.charClass)} (expected integer 0..6)`)
  }
  if (
    raw.level !== undefined &&
    (typeof raw.level !== 'number' || !Number.isInteger(raw.level) || raw.level < 1 || raw.level > 99)
  ) {
    throw new RangeError(`Invalid ${label}.level=${String(raw.level)} (expected integer 1..99)`)
  }
  if (
    raw.exp !== undefined &&
    (typeof raw.exp !== 'number' || !Number.isInteger(raw.exp) || raw.exp < 0 || raw.exp > 0xffffffff)
  ) {
    throw new RangeError(`Invalid ${label}.exp=${String(raw.exp)} (expected uint32 integer)`)
  }
  if (
    raw.gold !== undefined &&
    (typeof raw.gold !== 'number' || !Number.isInteger(raw.gold) || raw.gold < 0 || raw.gold > 0xffffffff)
  ) {
    throw new RangeError(`Invalid ${label}.gold=${String(raw.gold)} (expected uint32 integer)`)
  }
  if (raw.skills !== undefined) {
    validateSkillOrStatPairs(raw.skills, 'skills')
  }
  if (raw.stats !== undefined) {
    validateSkillOrStatPairs(raw.stats, 'stats')
  }
  if (raw.unequip !== undefined) {
    validateUnequipSlots(raw.unequip, `${label}.unequip`)
  }
  if (raw.c2s !== undefined) {
    validateC2sHexArray(raw.c2s, `${label}.c2s`)
  }
  if (raw.act !== undefined && (typeof raw.act !== 'number' || !Number.isInteger(raw.act) || raw.act < 0 || raw.act > 4)) {
    throw new RangeError(`Invalid ${label}.act=${String(raw.act)} (expected integer 0..4)`)
  }
  let progression: number | undefined
  if (raw.progression !== undefined) {
    if (
      typeof raw.progression !== 'number' ||
      !Number.isInteger(raw.progression) ||
      raw.progression < 0 ||
      raw.progression > 15
    ) {
      throw new RangeError(
        `Invalid ${label}.progression=${String(raw.progression)} (expected integer 0..15)`,
      )
    }
    progression = raw.progression
  }
  let statusFlags: number | undefined
  if (raw.statusFlags !== undefined) {
    if (
      typeof raw.statusFlags !== 'number' ||
      !Number.isInteger(raw.statusFlags) ||
      !ALLOWED_PREREQ_STATUS_FLAGS.has(raw.statusFlags)
    ) {
      throw new RangeError(
        `Invalid ${label}.statusFlags=${String(raw.statusFlags)} (expected 0x00, 0x04, 0x20, or 0x24)`,
      )
    }
    statusFlags = raw.statusFlags
  }
  if (
    raw.mapSeed !== undefined &&
    (typeof raw.mapSeed !== 'number' || !Number.isInteger(raw.mapSeed) || raw.mapSeed <= 0 || raw.mapSeed > 0xffffffff)
  ) {
    throw new RangeError(`Invalid ${label}.mapSeed=${String(raw.mapSeed)} (expected uint32 integer 1..4294967295)`)
  }
  if (raw.outPath !== undefined && (typeof raw.outPath !== 'string' || raw.outPath.trim().length === 0)) {
    throw new TypeError(`Invalid ${label}.outPath: expected non-empty string`)
  }

  let difficulty: 0 | 1 | 2 | undefined
  if (raw.difficulty !== undefined) {
    if (raw.difficulty !== 0 && raw.difficulty !== 1 && raw.difficulty !== 2) {
      throw new RangeError(`Invalid ${label}.difficulty=${String(raw.difficulty)} (expected 0, 1, or 2)`)
    }
    difficulty = raw.difficulty as 0 | 1 | 2
  }
  const unlockWaypointAreaIds =
    raw.unlockWaypointAreaIds !== undefined
      ? validateUnlockWaypointAreaIds(raw.unlockWaypointAreaIds, `${label}.unlockWaypointAreaIds`)
      : undefined
  const questWords =
    raw.questWords !== undefined
      ? validateQuestWordsRecord(raw.questWords, `${label}.questWords`)
      : undefined
  const items =
    raw.items !== undefined ? validateItemsArray(raw.items, `${label}.items`) : undefined
  const mercItems =
    raw.mercItems !== undefined ? validateItemsArray(raw.mercItems, `${label}.mercItems`) : undefined

  return {
    ...(difficulty !== undefined ? { difficulty } : {}),
    ...(progression !== undefined ? { progression } : {}),
    ...(statusFlags !== undefined ? { statusFlags } : {}),
    ...(unlockWaypointAreaIds !== undefined ? { unlockWaypointAreaIds } : {}),
    ...(questWords !== undefined ? { questWords } : {}),
    ...(items !== undefined ? { items } : {}),
    ...(mercItems !== undefined ? { mercItems } : {}),
  }
}

function resolveRepoPath(rawPath: string, repoRoot = REPO_ROOT): string {
  return isAbsolute(rawPath) ? rawPath : resolve(repoRoot, rawPath)
}

function parseQuestWordValue(raw: unknown, keyLabel: string): number {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw <= 0xffff) {
    return raw
  }
  if (typeof raw === 'string' && /^0x[0-9a-fA-F]+$/.test(raw.trim())) {
    const parsed = parseInt(raw.trim().slice(2), 16)
    if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 0xffff) {
      return parsed
    }
  }
  throw new RangeError(`Invalid quest word value for word ${keyLabel}: ${String(raw)} (expected uint16 0..0xFFFF)`)
}

function findFreeInventoryCell(
  existingItems: readonly D2sItemInput[],
  width: number,
  height: number,
  tables: ItemDataTables,
): { readonly x: number; readonly y: number } {
  const occupied = new Uint8Array(INVENTORY_COLS * INVENTORY_ROWS)
  for (let i = 0; i < existingItems.length; i++) {
    const it = existingItems[i]! as Partial<ItemData>
    const isInventory =
      it.container === 'inventory' || (it.location === 0 && (it.storePage === 1 || it.storagePage === 1))
    if (!isInventory) continue
    const gx = it.gridX ?? it.x ?? 0
    const gy = it.gridY ?? it.y ?? 0
    const meta = typeof it.code === 'string' ? tables.getItemBaseMeta(it.code.trim()) : undefined
    const w = it.invWidth ?? meta?.invWidth ?? 1
    const h = it.invHeight ?? meta?.invHeight ?? 1
    for (let dy = 0; dy < h; dy++) {
      for (let dx = 0; dx < w; dx++) {
        const cx = gx + dx
        const cy = gy + dy
        if (cx >= 0 && cx < INVENTORY_COLS && cy >= 0 && cy < INVENTORY_ROWS) {
          occupied[cy * INVENTORY_COLS + cx] = 1
        }
      }
    }
  }

  for (let y = 0; y <= INVENTORY_ROWS - height; y++) {
    for (let x = 0; x <= INVENTORY_COLS - width; x++) {
      let fits = true
      for (let dy = 0; dy < height && fits; dy++) {
        for (let dx = 0; dx < width; dx++) {
          if (occupied[(y + dy) * INVENTORY_COLS + (x + dx)] !== 0) {
            fits = false
            break
          }
        }
      }
      if (fits) {
        return { x, y }
      }
    }
  }
  throw new Error(`No free ${String(width)}x${String(height)} inventory grid cell available`)
}

function deterministicItemGuid(code4: string, index: number): number {
  let h = (0x811c9dc5 ^ ((index + 1) * 0x01000193)) >>> 0
  for (let i = 0; i < code4.length; i++) {
    h = Math.imul(h ^ code4.charCodeAt(i), 0x01000193) >>> 0
  }
  return h === 0 ? 0x12345678 : h
}

function buildInventoryItemData(
  specItem: PrereqSaveItemSpec,
  existingItems: readonly D2sItemInput[],
  tables: ItemDataTables,
  itemOrdinal: number,
): ItemData {
  const code = specItem.code.trim()
  if (code.length < 3 || code.length > 4) {
    throw new RangeError(`Invalid item code "${specItem.code}" (expected 3-4 ASCII chars)`)
  }
  const meta = tables.getItemBaseMeta(code)
  if (meta === undefined) {
    throw new RangeError(`Unknown 1.13c item code "${code}" (not in default 1.13c item tables)`)
  }
  const rawCode = code.padEnd(4, ' ')
  const cell = findFreeInventoryCell(existingItems, meta.invWidth, meta.invHeight, tables)
  const quality = specItem.quality ?? 2
  if (!Number.isInteger(quality) || quality < 1 || quality > 8) {
    throw new RangeError(`Invalid item quality ${String(quality)} for "${code}" (expected 1..8)`)
  }
  const ilvl = specItem.ilvl ?? 12
  if (!Number.isInteger(ilvl) || ilvl < 1 || ilvl > 99) {
    throw new RangeError(`Invalid item ilvl ${String(ilvl)} for "${code}" (expected 1..99)`)
  }

  const nextId = existingItems.length + 1
  if (specItem.quantity !== undefined && !meta.stackable) {
    throw new RangeError(
      `Invalid item quantity=${String(specItem.quantity)} for non-stackable item "${code}"`,
    )
  }
  if (meta.compactSave) {
    if (specItem.identified === false) {
      throw new RangeError(`Invalid item identified=false for compact item "${code}"`)
    }
    if ((specItem.totalSockets ?? 0) > 0) {
      throw new RangeError(
        `Invalid item totalSockets=${String(specItem.totalSockets)} for compact item "${code}"`,
      )
    }
    if (specItem.curDurability !== undefined) {
      throw new RangeError(
        `Invalid item curDurability=${String(specItem.curDurability)} for compact item "${code}"`,
      )
    }
    if (specItem.uniqueItemId !== undefined) {
      throw new RangeError(
        `Invalid item uniqueItemId=${String(specItem.uniqueItemId)} for compact item "${code}"`,
      )
    }
    if (specItem.stats !== undefined && specItem.stats.length > 0) {
      throw new RangeError(`Invalid item stats for compact item "${code}"`)
    }
    const flags = (ITEM_FLAG_COMPACT | ITEM_FLAG_IDENTIFIED) >>> 0
    return {
      id: asUnitId(nextId),
      itemId: asUnitId(nextId),
      opcode: 0x9c,
      action: 4,
      category: 0,
      flags,
      rawFlags: flags,
      version: 101,
      location: 0,
      container: 'inventory',
      bodyLoc: 0,
      equippedSlot: 0,
      gridX: cell.x,
      gridY: cell.y,
      storePage: 1,
      storagePage: 1,
      worldX: 0,
      worldY: 0,
      x: cell.x,
      y: cell.y,
      code,
      rawCode,
      compact: true,
      simple: true,
      identified: true,
      socketed: false,
      ethereal: false,
      runeword: false,
      personalized: false,
      isEar: false,
      newItem: false,
      starterItem: false,
      broken: false,
      inSocket: false,
      equipped: false,
      socketedChildCount: 0,
      usedSockets: 0,
      totalSockets: 0,
      invWidth: meta.invWidth,
      invHeight: meta.invHeight,
      stats: [],
      setBonusStats: [],
      runewordStats: [],
    }
  }

  if (specItem.curDurability !== undefined && !meta.hasDurability) {
    throw new RangeError(
      `Invalid item curDurability=${String(specItem.curDurability)} for non-durability item "${code}"`,
    )
  }
  const identified = specItem.identified ?? true
  const totalSockets = specItem.totalSockets ?? 0
  const socketed = totalSockets > 0
  const flags =
    ((identified ? ITEM_FLAG_IDENTIFIED : 0) | (socketed ? ITEM_FLAG_SOCKETED : 0)) >>> 0
  const defense = meta.kind === 'armor' ? Math.max(1, meta.minDefense) : undefined
  const maxDurability = meta.hasDurability ? 12 : undefined
  const curDurability =
    maxDurability !== undefined
      ? specItem.curDurability !== undefined
        ? Math.max(0, Math.min(specItem.curDurability, maxDurability))
        : maxDurability
      : undefined
  const quantity = meta.stackable ? (specItem.quantity ?? 1) : undefined
  const tomeData = code === 'tbk' || code === 'ibk' ? (code === 'ibk' ? 1 : 0) : undefined
  return {
    id: asUnitId(nextId),
    itemId: asUnitId(nextId),
    opcode: 0x9c,
    action: 4,
    category: 0,
    flags,
    rawFlags: flags,
    version: 101,
    location: 0,
    container: 'inventory',
    bodyLoc: 0,
    equippedSlot: 0,
    gridX: cell.x,
    gridY: cell.y,
    storePage: 1,
    storagePage: 1,
    worldX: 0,
    worldY: 0,
    x: cell.x,
    y: cell.y,
    code,
    rawCode,
    compact: false,
    simple: false,
    identified,
    socketed,
    ethereal: false,
    runeword: false,
    personalized: false,
    isEar: false,
    newItem: false,
    starterItem: false,
    broken: false,
    inSocket: false,
    equipped: false,
    socketedChildCount: 0,
    usedSockets: 0,
    totalSockets,
    invWidth: meta.invWidth,
    invHeight: meta.invHeight,
    guid: deterministicItemGuid(rawCode, itemOrdinal),
    ilvl,
    quality: quality as ItemQualityLevel,
    ...(specItem.uniqueItemId !== undefined ? { uniqueItemId: specItem.uniqueItemId } : {}),
    ...(code === 'rin' || code === 'amu' || code === 'cm1' || code === 'cm2' || code === 'cm3' || code === 'jew'
      ? { graphicIndex: 0 }
      : {}),
    ...(defense !== undefined ? { defense } : {}),
    ...(maxDurability !== undefined
      ? { maxDurability, curDurability: curDurability!, durability: curDurability! }
      : {}),
    ...(tomeData !== undefined ? { tomeData } : {}),
    ...(quantity !== undefined ? { quantity } : {}),
    stats: (specItem.stats ?? []).map((tuple) => ({
      statId: tuple[0],
      value: tuple[1],
      param: tuple.length === 3 ? tuple[2] : 0,
    })),
    setBonusStats: [],
    runewordStats: [],
  }
}

let cachedExpansionItemCodes113c: ReadonlySet<string> | null = null

/**
 * Returns the exact set of Expansion-only (`version >= 100`) item codes from canonical 1.13c MPQ
 * `Weapons.txt`, `Armor.txt`, and `Misc.txt` (`getEmbeddedDropTables()`).
 */
export function getExpansionOnlyItemCodes113c(): ReadonlySet<string> {
  if (cachedExpansionItemCodes113c !== null) {
    return cachedExpansionItemCodes113c
  }
  const dropTables = getEmbeddedDropTables()
  const codes = new Set<string>()
  for (const w of dropTables.weapons.all) {
    if (w.version >= 100) codes.add(w.code.trim())
  }
  for (const a of dropTables.armor.all) {
    if (a.version >= 100) codes.add(a.code.trim())
  }
  for (const m of dropTables.misc.all) {
    if (m.version >= 100) codes.add(m.code.trim())
  }
  cachedExpansionItemCodes113c = codes
  return codes
}

export function isExpansionOnlyItemCode113c(code: string): boolean {
  return getExpansionOnlyItemCodes113c().has(code.trim())
}

function isStashItem(it: Partial<ItemData>): boolean {
  return (
    it.container === 'stash' ||
    (it.location === 0 && (it.storePage === 5 || it.storagePage === 5))
  )
}

function scrubItemsForClassic113c(
  rawItems: readonly D2sItemInput[],
  tables: ItemDataTables,
): D2sItemInput[] {
  const expansionCodes = getExpansionOnlyItemCodes113c()
  const kept: D2sItemInput[] = []
  const stashOccupied = new Uint8Array(CLASSIC_STASH_COLS * CLASSIC_STASH_ROWS)

  const canPlaceInClassicStash = (gx: number, gy: number, w: number, h: number): boolean => {
    if (gx < 0 || gy < 0 || gx + w > CLASSIC_STASH_COLS || gy + h > CLASSIC_STASH_ROWS) {
      return false
    }
    for (let dy = 0; dy < h; dy++) {
      for (let dx = 0; dx < w; dx++) {
        if (stashOccupied[(gy + dy) * CLASSIC_STASH_COLS + (gx + dx)] !== 0) {
          return false
        }
      }
    }
    return true
  }

  const markClassicStash = (gx: number, gy: number, w: number, h: number): void => {
    for (let dy = 0; dy < h; dy++) {
      for (let dx = 0; dx < w; dx++) {
        stashOccupied[(gy + dy) * CLASSIC_STASH_COLS + (gx + dx)] = 1
      }
    }
  }

  for (let i = 0; i < rawItems.length; i++) {
    const it = rawItems[i]! as ItemData
    if (it.location === 6 || Boolean(it.inSocket)) {
      continue
    }
    const flatChildren: ItemData[] = []
    while (i + 1 < rawItems.length) {
      const next = rawItems[i + 1]! as ItemData
      if (next.location === 6 || Boolean(next.inSocket)) {
        flatChildren.push(next)
        i++
      } else {
        break
      }
    }

    const code = typeof it.code === 'string' ? it.code.trim() : ''
    if (expansionCodes.has(code)) {
      continue
    }
    // Classic has no Crafted item quality (`8`, Horadric Cube LoD crafting).
    if (it.quality === 8) {
      continue
    }
    const isEquipped = it.container === 'equipment' || it.location === 1
    // Classic has no weapon switch (bodyLoc 11/12).
    if (isEquipped && (it.bodyLoc === 11 || it.bodyLoc === 12)) {
      continue
    }

    const scrubExpansionItemFlags = (item: ItemData): ItemData => {
      const hasRuneword =
        Boolean(item.runeword) ||
        (((item.flags ?? 0) & ITEM_FLAG_RUNEWORD) !== 0) ||
        (((item.rawFlags ?? 0) & ITEM_FLAG_RUNEWORD) !== 0)
      const hasPersonalized =
        Boolean(item.personalized) ||
        (((item.flags ?? 0) & ITEM_FLAG_PERSONALIZED) !== 0) ||
        (((item.rawFlags ?? 0) & ITEM_FLAG_PERSONALIZED) !== 0)
      const hasEthereal =
        Boolean(item.ethereal) ||
        (((item.flags ?? 0) & ITEM_FLAG_ETHEREAL) !== 0) ||
        (((item.rawFlags ?? 0) & ITEM_FLAG_ETHEREAL) !== 0)
      if (!hasRuneword && !hasPersonalized && !hasEthereal) {
        return item
      }
      const clearMask = (ITEM_FLAG_RUNEWORD | ITEM_FLAG_PERSONALIZED | ITEM_FLAG_ETHEREAL) >>> 0
      const cleanFlags = ((item.flags ?? 0) & ~clearMask) >>> 0
      const cleanRawFlags = ((item.rawFlags ?? item.flags ?? 0) & ~clearMask) >>> 0
      return {
        ...item,
        flags: cleanFlags,
        rawFlags: cleanRawFlags,
        ...(hasRuneword ? { runeword: false, runewordData: undefined, runewordStats: [] } : {}),
        ...(hasPersonalized ? { personalized: false, personalizedName: undefined } : {}),
        ...(hasEthereal ? { ethereal: false } : {}),
      }
    }

    const keptFlatChildren = flatChildren
      .filter((c) => !expansionCodes.has(typeof c.code === 'string' ? c.code.trim() : ''))
      .map(scrubExpansionItemFlags)
    const keptNestedChildren = (it.socketedItems ?? [])
      .filter((c) => !expansionCodes.has(typeof c.code === 'string' ? c.code.trim() : ''))
      .map(scrubExpansionItemFlags)
    const childCount =
      keptFlatChildren.length > 0 ? keptFlatChildren.length : keptNestedChildren.length

    let adjustedHost: ItemData = scrubExpansionItemFlags({
      ...it,
      ...(it.socketedItems !== undefined ? { socketedItems: keptNestedChildren } : {}),
      socketedChildCount: childCount,
      usedSockets: childCount,
    })

    if (isStashItem(adjustedHost)) {
      const meta = tables.getItemBaseMeta(code)
      const w = adjustedHost.invWidth ?? meta?.invWidth ?? 1
      const h = adjustedHost.invHeight ?? meta?.invHeight ?? 1
      const origX = adjustedHost.gridX ?? adjustedHost.x ?? 0
      const origY = adjustedHost.gridY ?? adjustedHost.y ?? 0
      let placedX = -1
      let placedY = -1
      if (canPlaceInClassicStash(origX, origY, w, h)) {
        placedX = origX
        placedY = origY
      } else {
        outer: for (let y = 0; y <= CLASSIC_STASH_ROWS - h; y++) {
          for (let x = 0; x <= CLASSIC_STASH_COLS - w; x++) {
            if (canPlaceInClassicStash(x, y, w, h)) {
              placedX = x
              placedY = y
              break outer
            }
          }
        }
      }
      if (placedX < 0 || placedY < 0) {
        continue
      }
      markClassicStash(placedX, placedY, w, h)
      adjustedHost = {
        ...adjustedHost,
        gridX: placedX,
        gridY: placedY,
        x: placedX,
        y: placedY,
      }
    }

    kept.push(adjustedHost)
    for (let c = 0; c < keptFlatChildren.length; c++) {
      kept.push({ ...keptFlatChildren[c]! })
    }
  }
  return kept
}

/**
 * Pure `.d2s` binary patcher: validates all spec constraints strictly, updates `Woo!` quests,
 * `WS` waypoints, `difficultyLocation`, optional `progression`/`statusFlags`/`mapSeed`, and
 * inventory items, and re-encodes via `writeD2sSave113c` with verified size (`0x08`) and
 * rotating-add checksum (`0x0C`).
 */
export function buildPrereqSaveBytes(
  baseBytes: Uint8Array,
  spec: Omit<PrereqSaveSpec, 'baseSave' | 'outPath'>,
  tables: ItemDataTables = getDefault113cItemDataTables(),
): BuiltPrereqSaveBytes {
  const validated = validatePrereqSaveSpec(spec, { requireOutPath: false })

  const base = readD2sSave113c(baseBytes, tables)
  if (base.classId !== validated.charClass) {
    throw new Error(
      `Base save classId=${String(base.classId)} does not match spec charClass=${String(validated.charClass)}`,
    )
  }
  if (validated.level !== undefined && validated.level < base.level) {
    throw new RangeError(
      `Target level ${String(validated.level)} is lower than base save level ${String(base.level)} (cannot de-level in 1.13c)`,
    )
  }

  const effectiveStatusFlags =
    validated.statusFlags !== undefined ? validated.statusFlags : base.statusFlags
  const isExpansion = (effectiveStatusFlags & 0x20) !== 0
  const effectiveProgression =
    validated.progression !== undefined ? validated.progression : base.progression

  if (!isExpansion) {
    if (validated.charClass > 4) {
      throw new RangeError(
        `Classic save (statusFlags=0x${effectiveStatusFlags.toString(16)}) cannot use expansion classId=${String(validated.charClass)}`,
      )
    }
    if (validated.act > 3) {
      throw new RangeError(
        `Classic save (statusFlags=0x${effectiveStatusFlags.toString(16)}) cannot start in Act 5 (act=${String(validated.act)})`,
      )
    }
    if (effectiveProgression > 12) {
      throw new RangeError(
        `Classic save (statusFlags=0x${effectiveStatusFlags.toString(16)}) cannot have progression=${String(effectiveProgression)} (expected 0..12; Classic has 4 acts per difficulty)`,
      )
    }
  }

  // Validate and deduplicate waypoint indices strictly against WAYPOINT_AREA_IDS_113C.
  const wpSet = new Set<number>()
  for (let i = 0; i < validated.unlockWaypointAreaIds.length; i++) {
    const areaId = validated.unlockWaypointAreaIds[i]!
    const wpIdx = requireWaypointIndexForAreaId113c(areaId)
    if (!isExpansion && wpIdx >= ACT5_FIRST_WP_INDEX) {
      throw new RangeError(
        `Classic save cannot unlock Act 5 waypoint areaId=${String(areaId)} (wpIdx=${String(wpIdx)})`,
      )
    }
    wpSet.add(wpIdx)
  }
  const expectedWaypointIndices = Array.from(wpSet).sort((a, b) => a - b)

  const waypointsRaw = new Uint8Array(80)
  if (base.waypointsRaw.byteLength === 80) {
    waypointsRaw.set(base.waypointsRaw)
  } else {
    waypointsRaw.set(createDefaultWaypointData())
  }
  if (!isExpansion) {
    // Scrub Act 5 waypoints (indices 30..38) across all 3 difficulties for Classic saves.
    for (let d = 0; d < 3; d++) {
      const slot = 8 + d * 24
      for (let wpIdx = ACT5_FIRST_WP_INDEX; wpIdx < WAYPOINT_AREA_IDS_113C.length; wpIdx++) {
        const byteOff = slot + 2 + (wpIdx >> 3)
        waypointsRaw[byteOff] = waypointsRaw[byteOff]! & ~(1 << (wpIdx & 7))
      }
    }
  }
  const wpSlotBase = 8 + validated.difficulty * 24
  waypointsRaw.fill(0, wpSlotBase, wpSlotBase + 24)
  waypointsRaw[wpSlotBase] = 0x02
  waypointsRaw[wpSlotBase + 1] = 0x01
  for (let i = 0; i < expectedWaypointIndices.length; i++) {
    const wpIdx = expectedWaypointIndices[i]!
    const byteOff = wpSlotBase + 2 + (wpIdx >> 3)
    const bitMask = 1 << (wpIdx & 7)
    waypointsRaw[byteOff] = (waypointsRaw[byteOff]! | bitMask) & 0xff
  }

  // Validate and apply quest words for target difficulty.
  const questsRaw = new Uint8Array(298)
  if (base.questsRaw.byteLength === 298) {
    questsRaw.set(base.questsRaw)
  } else {
    questsRaw.set(createDefaultQuestData())
  }
  const qView = new DataView(questsRaw.buffer, questsRaw.byteOffset, questsRaw.byteLength)
  if (!isExpansion) {
    // Scrub Act 5 quest words across all 3 difficulties for Classic saves.
    for (let d = 0; d < 3; d++) {
      const dBase = 10 + d * 96
      for (let k = 0; k < ACT5_QUEST_WORDS_TO_SCRUB.length; k++) {
        qView.setUint16(dBase + ACT5_QUEST_WORDS_TO_SCRUB[k]! * 2, 0, true)
      }
    }
  }
  if (validated.questWordsByDifficulty !== undefined) {
    for (const d of [0, 1, 2] as const) {
      const perDiff = validated.questWordsByDifficulty[d]
      if (perDiff === undefined) continue
      const dBase = 10 + d * 96
      for (const [k, wordVal] of Object.entries(perDiff)) {
        const wIdx = Number(k)
        if (!isExpansion && ACT5_QUEST_WORDS_TO_SCRUB.includes(wIdx) && wordVal !== 0) {
          throw new RangeError(
            `Classic save cannot set non-zero Act 5 quest word ${String(wIdx)}=0x${wordVal.toString(16)} in questWordsByDifficulty["${String(d)}"]`,
          )
        }
        qView.setUint16(dBase + wIdx * 2, wordVal, true)
      }
    }
  }
  const qDiffBase = 10 + validated.difficulty * 96
  const expectedQuestWordsRaw: Record<number, number> = {}
  const expectedQuestWordsNormalized: Record<number, number> = {}

  for (let w = 0; w < 48; w++) {
    const baseVal = qView.getUint16(qDiffBase + w * 2, true)
    expectedQuestWordsRaw[w] = baseVal
    expectedQuestWordsNormalized[w] = normalizeQuestWordForLoad113c(w, baseVal)
  }

  const questEntries = Object.entries(validated.questWords)
  for (let i = 0; i < questEntries.length; i++) {
    const entry = questEntries[i]!
    const wIdx = Number(entry[0])
    const wordVal = entry[1]!
    if (!isExpansion && ACT5_QUEST_WORDS_TO_SCRUB.includes(wIdx) && wordVal !== 0) {
      throw new RangeError(
        `Classic save cannot set non-zero Act 5 quest word ${String(wIdx)}=0x${wordVal.toString(16)}`,
      )
    }
    qView.setUint16(qDiffBase + wIdx * 2, wordVal, true)
    expectedQuestWordsRaw[wIdx] = wordVal
    expectedQuestWordsNormalized[wIdx] = normalizeQuestWordForLoad113c(wIdx, wordVal)
  }

  // Update active difficulty / act bytes (0xA8..0xAA).
  const difficultyLocation = new Uint8Array(3)
  difficultyLocation.set(base.difficultyLocation.subarray(0, 3))
  for (let d = 0; d < 3; d++) {
    let actNibble = difficultyLocation[d]! & 0x07
    if (!isExpansion && actNibble > 3) {
      actNibble = 0
    }
    difficultyLocation[d] = actNibble
  }
  difficultyLocation[validated.difficulty] = (0x80 | (validated.act & 0x07)) & 0xff

  // Handle items: drop starter equipped slots listed in `unequip` before equipping new gear so
  // `author_equip_item` never swaps occupied starter items onto the cursor; equipped items go to
  // author-save.py `oracleEquip`; inventory items are encoded directly.
  const unequipSet = new Set<number>(validated.unequip ?? [])
  const rawBaseItems: D2sItemInput[] = base.items
    .filter((it) => {
      if (unequipSet.size === 0) return true
      const isEquipped = it.container === 'equipment' || it.location === 1
      return !(isEquipped && unequipSet.has(it.bodyLoc))
    })
    .map((it) => ({ ...it }))
  const items: D2sItemInput[] = isExpansion
    ? rawBaseItems
    : scrubItemsForClassic113c(rawBaseItems, tables)
  const corpseItems: readonly D2sItemInput[] = isExpansion
    ? base.corpseItems
    : scrubItemsForClassic113c(base.corpseItems, tables)
  const equipSpecs: (readonly [string, number, number, number])[] = []
  if (validated.items !== undefined) {
    for (let i = 0; i < validated.items.length; i++) {
      const specItem = validated.items[i]!
      const code = specItem.code.trim()
      if (tables.getItemBaseMeta(code) === undefined) {
        throw new RangeError(`Unknown 1.13c item code "${specItem.code}"`)
      }
      if (!isExpansion && isExpansionOnlyItemCode113c(code)) {
        throw new RangeError(
          `Classic save cannot include expansion-only item code "${code}" (version >= 100 in 1.13c tables)`,
        )
      }
      if (!isExpansion && (specItem.bodyLoc === 11 || specItem.bodyLoc === 12)) {
        throw new RangeError(
          `Classic save cannot equip weapon-switch slot bodyLoc=${String(specItem.bodyLoc)}`,
        )
      }
      if (specItem.bodyLoc !== undefined) {
        equipSpecs.push([
          code,
          specItem.bodyLoc,
          specItem.quality ?? 2,
          specItem.ilvl ?? validated.level ?? base.level,
        ])
      } else {
        const invItem = buildInventoryItemData(specItem, items, tables, i)
        items.push(invItem)
      }
    }
  }

  const mapSeed = validated.mapSeed !== undefined ? validated.mapSeed : base.mapSeed
  let merc = isExpansion
    ? base.merc
    : {
        dead: false,
        flags: 0,
        isDead: false,
        seed: 0,
        guid: 0,
        nameId: 0,
        typeId: 0,
        experience: 0,
        items: [],
      }
  let mercItems: readonly D2sItemInput[] | undefined = isExpansion ? base.mercItems : []
  const ironGolem = isExpansion ? base.ironGolem : null
  if (validated.mercItems !== undefined && validated.mercItems.length > 0) {
    if (!isExpansion) {
      throw new RangeError('Classic save cannot include mercItems')
    }
    if (base.merc === undefined || base.merc.seed === 0) {
      throw new Error('mercItems requires a base save with an existing hired mercenary (merc.seed != 0)')
    }
    const builtMercItems: ItemData[] = []
    for (let i = 0; i < validated.mercItems.length; i++) {
      const mi = validated.mercItems[i]!
      const code = mi.code.trim()
      const meta = tables.getItemBaseMeta(code)
      if (meta === undefined) {
        throw new RangeError(`Unknown 1.13c merc item code "${mi.code}"`)
      }
      if (meta.compactSave) {
        throw new RangeError(`Merc item "${code}" cannot be a compact item`)
      }
      const bodyLoc = mi.bodyLoc!
      const ilvl = mi.ilvl ?? validated.level ?? base.level
      const quality = (mi.quality ?? 2) as ItemQualityLevel
      const defense = meta.kind === 'armor' ? Math.max(1, meta.minDefense) : undefined
      const maxDurability = meta.hasDurability ? 20 : undefined
      const curDurability =
        maxDurability !== undefined
          ? mi.curDurability !== undefined
            ? Math.max(0, Math.min(mi.curDurability, maxDurability))
            : maxDurability
          : undefined
      builtMercItems.push({
        id: asUnitId(100 + i),
        itemId: asUnitId(100 + i),
        opcode: 0x9c,
        action: 0,
        category: 0,
        flags: ITEM_FLAG_IDENTIFIED,
        rawFlags: ITEM_FLAG_IDENTIFIED,
        version: 101,
        location: 1,
        container: 'equipment',
        bodyLoc,
        equippedSlot: bodyLoc,
        gridX: 0,
        gridY: 0,
        storePage: 0,
        storagePage: 0,
        worldX: 0,
        worldY: 0,
        x: 0,
        y: 0,
        code,
        rawCode: code.padEnd(4, ' '),
        compact: false,
        simple: false,
        identified: true,
        socketed: false,
        ethereal: false,
        runeword: false,
        personalized: false,
        isEar: false,
        newItem: false,
        starterItem: false,
        broken: false,
        inSocket: false,
        equipped: true,
        socketedChildCount: 0,
        usedSockets: 0,
        totalSockets: 0,
        invWidth: meta.invWidth,
        invHeight: meta.invHeight,
        guid: deterministicItemGuid(code.padEnd(4, ' '), 1000 + i),
        ilvl,
        quality,
        ...(defense !== undefined ? { defense } : {}),
        ...(maxDurability !== undefined
          ? { maxDurability, curDurability: curDurability!, durability: curDurability! }
          : {}),
        stats: [],
        setBonusStats: [],
        runewordStats: [],
      })
    }
    merc = { ...base.merc, items: builtMercItems }
    mercItems = builtMercItems
  }

  const targetCharName = validated.charName ?? CANONICAL_ORACLE_CHAR_NAME
  const bytes = writeD2sSave113c(
    {
      ...base,
      name: targetCharName,
      statusFlags: effectiveStatusFlags,
      isExpansion,
      isHardcore: (effectiveStatusFlags & 0x04) !== 0,
      isDead: (effectiveStatusFlags & 0x08) !== 0,
      progression: effectiveProgression,
      ...(isExpansion
        ? {}
        : {
            activeWeapon: 0,
            altLeftSkill: 0,
            altRightSkill: 0,
            leftRightSkills: [base.leftSkill, base.rightSkill, 0, 0] as const,
          }),
      activeDifficulty: validated.difficulty,
      activeAct: validated.act,
      difficultyLocation,
      mapSeed,
      quests: undefined,
      questsRaw,
      waypoints: undefined,
      waypointsRaw,
      items,
      corpseItems,
      ironGolem,
      ironGolemItem: ironGolem,
      ...(merc !== undefined ? { merc } : {}),
      ...(mercItems !== undefined ? { mercItems } : {}),
    },
    tables,
  )

  if (!verifyD2sChecksum(bytes)) {
    throw new Error('Internal error: writeD2sSave113c produced invalid checksum')
  }
  const parsed = readD2sSave113c(bytes, tables)
  return {
    bytes,
    parsed,
    equipSpecs,
    expectedWaypointIndices,
    expectedQuestWordsRaw,
    expectedQuestWordsNormalized,
  }
}

/**
 * Mandatory Stage 1: write-back a patched `.d2s` through the original 1.13c game
 * (`tools/oracle/author-save.py` -> Save & Exit) so `D2Game.dll` writes the final `.d2s`.
 */
export function writeBackSaveViaAuthorSave(
  preWritebackBytes: Uint8Array,
  spec: PrereqSaveSpec,
  built: BuiltPrereqSaveBytes,
  options: { readonly repoRoot?: string | undefined; readonly tables?: ItemDataTables | undefined } = {},
): D2sDecodedCharacterSave {
  const repoRoot = options.repoRoot ?? REPO_ROOT
  const tables = options.tables ?? getDefault113cItemDataTables()
  const outAbs = resolveRepoPath(spec.outPath, repoRoot)

  const workDir = mkdtempSync(join(tmpdir(), 'build-prereq-save-'))
  try {
    const prePath = join(workDir, 'pre-writeback.d2s')
    writeFileSync(prePath, preWritebackBytes)

    let targetExp: number | undefined = spec.exp
    if (targetExp === undefined && spec.level !== undefined && spec.level > built.parsed.level) {
      const className = CLASS_ID_TO_EXP_NAME[spec.charClass]
      targetExp = getExpThreshold113c(spec.level - 1, className)
    }

    const authorSpec: Record<string, unknown> = {
      base: prePath,
      difficulty: spec.difficulty,
      seed: spec.mapSeed ?? DEFAULT_VERIFY_SEED,
      charName: spec.charName ?? CANONICAL_ORACLE_CHAR_NAME,
    }
    if (targetExp !== undefined) {
      authorSpec.exp = targetExp
    }
    if (spec.gold !== undefined) {
      authorSpec.gold = spec.gold
    }
    if (spec.skills !== undefined && spec.skills.length > 0) {
      authorSpec.skills = spec.skills.map((pair) => [pair[0], pair[1]])
    }
    if (spec.stats !== undefined && spec.stats.length > 0) {
      authorSpec.stats = spec.stats.map((pair) => [pair[0], pair[1]])
    }
    if (spec.c2s !== undefined && spec.c2s.length > 0) {
      authorSpec.c2s = [...spec.c2s]
    }
    if (built.equipSpecs.length > 0) {
      authorSpec.equip = built.equipSpecs.map((e) => [e[0], e[1], e[2], e[3]])
    }

    const authorSpecPath = join(workDir, 'author-spec.json')
    writeFileSync(authorSpecPath, JSON.stringify(authorSpec, null, 2) + '\n', 'utf8')
    mkdirSync(dirname(outAbs), { recursive: true })

    const authorScript = resolve(repoRoot, 'tools/oracle/author-save.py')
    const proc = spawnSync('python3', ['-B', authorScript, authorSpecPath, outAbs], {
      cwd: repoRoot,
      encoding: 'utf8',
    })
    if (proc.status !== 0) {
      throw new Error(
        `author-save.py failed (exit=${String(proc.status)}):\nstdout: ${proc.stdout}\nstderr: ${proc.stderr}`,
      )
    }

    const finalBytes = new Uint8Array(readFileSync(outAbs))
    if (!verifyD2sChecksum(finalBytes)) {
      throw new Error(`Game-written .d2s failed checksum verification: ${outAbs}`)
    }
    const finalParsed = readD2sSave113c(finalBytes, tables)
    assertSaveMatchesSpecPostWriteback(finalParsed, spec, built)
    return finalParsed
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }
}

function assertItemsPresentInSave(
  actualItems: readonly {
    readonly code: string
    readonly bodyLoc: number
    readonly compact: boolean
    readonly identified?: boolean | undefined
    readonly totalSockets?: number | undefined
    readonly curDurability?: number | undefined
    readonly maxDurability?: number | undefined
    readonly quality?: number | undefined
    readonly quantity?: number | undefined
    readonly uniqueItemId?: number | undefined
  }[],
  expectedItems: readonly PrereqSaveItemSpec[],
  contextLabel: string,
): void {
  const used = new Uint8Array(actualItems.length)
  for (let i = 0; i < expectedItems.length; i++) {
    const req = expectedItems[i]!
    const reqCode = req.code.trim()
    let matchedIdx = -1
    for (let j = 0; j < actualItems.length; j++) {
      if (used[j] !== 0) continue
      const it = actualItems[j]!
      if (it.code.trim() !== reqCode) continue
      if (req.bodyLoc !== undefined && it.bodyLoc !== req.bodyLoc) continue
      if (req.quality !== undefined && !it.compact && it.quality !== req.quality) continue
      if (req.uniqueItemId !== undefined && !it.compact && it.uniqueItemId !== req.uniqueItemId) continue
      if (req.quantity !== undefined && it.quantity !== req.quantity) continue
      if (req.identified !== undefined && !it.compact && it.identified !== req.identified) continue
      if (req.totalSockets !== undefined && !it.compact && it.totalSockets !== req.totalSockets) {
        continue
      }
      if (req.curDurability !== undefined && !it.compact) {
        const expectedDur =
          it.maxDurability !== undefined
            ? Math.max(0, Math.min(req.curDurability, it.maxDurability))
            : req.curDurability
        if (it.curDurability !== expectedDur) continue
      }
      matchedIdx = j
      break
    }
    if (matchedIdx < 0) {
      throw new Error(
        `${contextLabel}: missing requested item[${String(i)}] code="${reqCode}" bodyLoc=${String(req.bodyLoc ?? 'any')} quality=${String(req.quality ?? 'any')} quantity=${String(req.quantity ?? 'any')} identified=${String(req.identified ?? 'any')} totalSockets=${String(req.totalSockets ?? 'any')} curDurability=${String(req.curDurability ?? 'any')}`,
      )
    }
    used[matchedIdx] = 1
  }
}

/** Verify post-writeback `.d2s` matches expected character, waypoints, normalized quest words, and items. */
export function assertSaveMatchesSpecPostWriteback(
  finalParsed: D2sDecodedCharacterSave,
  spec: Pick<
    PrereqSaveSpec,
    | 'charName'
    | 'charClass'
    | 'difficulty'
    | 'act'
    | 'level'
    | 'progression'
    | 'statusFlags'
    | 'questWordsByDifficulty'
    | 'items'
    | 'mercItems'
  >,
  built: Pick<BuiltPrereqSaveBytes, 'expectedWaypointIndices' | 'expectedQuestWordsNormalized'>,
): void {
  const expectedName = spec.charName ?? CANONICAL_ORACLE_CHAR_NAME
  if (finalParsed.name !== expectedName) {
    throw new Error(`Post-writeback charName="${finalParsed.name}" (expected "${expectedName}")`)
  }
  if (finalParsed.classId !== spec.charClass) {
    throw new Error(
      `Post-writeback classId=${String(finalParsed.classId)} (expected ${String(spec.charClass)})`,
    )
  }
  if (finalParsed.activeDifficulty !== spec.difficulty) {
    throw new Error(
      `Post-writeback activeDifficulty=${String(finalParsed.activeDifficulty)} (expected ${String(spec.difficulty)})`,
    )
  }
  if (finalParsed.activeAct !== spec.act) {
    throw new Error(
      `Post-writeback activeAct=${String(finalParsed.activeAct)} (expected ${String(spec.act)})`,
    )
  }
  if (spec.progression !== undefined && finalParsed.progression !== spec.progression) {
    throw new Error(
      `Post-writeback progression=${String(finalParsed.progression)} (expected ${String(spec.progression)})`,
    )
  }
  if (spec.statusFlags !== undefined && finalParsed.statusFlags !== spec.statusFlags) {
    throw new Error(
      `Post-writeback statusFlags=0x${finalParsed.statusFlags.toString(16)} (expected 0x${spec.statusFlags.toString(16)})`,
    )
  }
  if (spec.level !== undefined && finalParsed.level < spec.level) {
    throw new Error(
      `Post-writeback level=${String(finalParsed.level)} < requested level=${String(spec.level)}`,
    )
  }

  const actualWpIndices = readUnlockedWaypointIndices113c(finalParsed, spec.difficulty)
  const expectedWpKey = built.expectedWaypointIndices.join(',')
  const actualWpKey = actualWpIndices.join(',')
  if (actualWpKey !== expectedWpKey) {
    throw new Error(
      `Post-writeback waypoint mismatch: actual=[${actualWpKey}] expected=[${expectedWpKey}]`,
    )
  }

  const actualQuests = finalParsed.quests[spec.difficulty]
  for (let w = 0; w < 48; w++) {
    const expected = built.expectedQuestWordsNormalized[w] ?? 0
    const actual = actualQuests[w] ?? 0
    if (actual !== expected) {
      throw new Error(
        `Post-writeback quest word ${String(w)} mismatch: actual=0x${actual.toString(16)} expected=0x${expected.toString(16)}`,
      )
    }
  }
  if (spec.questWordsByDifficulty !== undefined) {
    for (const d of [0, 1, 2] as const) {
      if (d === spec.difficulty) continue
      const perDiff = spec.questWordsByDifficulty[d]
      if (perDiff === undefined) continue
      const diffQuests = finalParsed.quests[d]
      for (const [k, rawWord] of Object.entries(perDiff)) {
        const wIdx = Number(k)
        const expected = normalizeQuestWordForLoad113c(wIdx, rawWord)
        const actual = diffQuests[wIdx] ?? 0
        if (actual !== expected) {
          throw new Error(
            `Post-writeback difficulty=${String(d)} quest word ${String(wIdx)} mismatch: actual=0x${actual.toString(16)} expected=0x${expected.toString(16)}`,
          )
        }
      }
    }
  }

  if (spec.items !== undefined) {
    assertItemsPresentInSave(finalParsed.items, spec.items, 'Post-writeback save')
  }
  if (spec.mercItems !== undefined) {
    assertItemsPresentInSave(finalParsed.mercItems ?? [], spec.mercItems, 'Post-writeback save mercItems')
  }
}

/**
 * Waypoint indices the real DLL must report in `S2C 0x63` after the verifier operates the town
 * waypoint of the Act the save loads into.
 *
 * Operating a waypoint object (`Objects.txt` `OperateFn 23`) calls `WAYPOINT_ActivateWaypoint`
 * (`D2Common.#11154`, `0x6FDB7C20`, `kb/save/d2s-quests-waypoints-layout-113c.md` §3) for that
 * waypoint before the menu packet is built, so the town bit is always present in `S2C 0x63` even
 * when the `.d2s` bytes do not have it.
 *
 * - With `specUnlockWaypointAreaIds`: exactly the spec's set. The spec is the author's statement
 *   of the in-game result and must itself list the town.
 * - Without a spec: the waypoints the DLL holds after load (`readLoadedWaypointIndices113c`) plus
 *   the town waypoint index, for every Act.
 */
export function computeExpectedWaypointMenuIndices113c(
  loadedWaypointIndices: readonly number[],
  townWaypointIndex: number,
  specUnlockWaypointAreaIds?: readonly number[] | undefined,
): number[] {
  const indices =
    specUnlockWaypointAreaIds !== undefined
      ? specUnlockWaypointAreaIds.map((id) => requireWaypointIndexForAreaId113c(id))
      : [...loadedWaypointIndices, townWaypointIndex]
  return Array.from(new Set(indices)).sort((a, b) => a - b)
}

function findActiveTownWaypoint(
  adapter: LocalKernelD2gsAdapter113c,
  areaId: number,
): ObservedObject | undefined {
  const units = readActiveUnits(adapter)
  return units.objects.find(
    (o) => o.levelId === areaId && TOWN_WAYPOINT_CLASS_IDS.has(o.classId),
  )
}

function findRoom2TownWaypointPreset(
  adapter: LocalKernelD2gsAdapter113c,
  areaId: number,
): ObservedPoint | null {
  const room2s = readGeneratedLevelRooms(adapter, areaId)
  for (let i = 0; i < room2s.length; i++) {
    const pre = room2s[i]!.presets.find(
      (p) => p.unitType === 2 && TOWN_WAYPOINT_CLASS_IDS.has(p.classId),
    )
    if (pre !== undefined) {
      return { x: pre.x, y: pre.y }
    }
  }
  return null
}

function computeTownRoom2Center(
  adapter: LocalKernelD2gsAdapter113c,
  areaId: number,
): ObservedPoint | null {
  const room2s = readGeneratedLevelRooms(adapter, areaId)
  if (room2s.length === 0) return null
  let minX = Number.MAX_SAFE_INTEGER
  let minY = Number.MAX_SAFE_INTEGER
  let maxX = Number.MIN_SAFE_INTEGER
  let maxY = Number.MIN_SAFE_INTEGER
  for (let i = 0; i < room2s.length; i++) {
    const r = room2s[i]!
    if (r.subX < minX) minX = r.subX
    if (r.subY < minY) minY = r.subY
    if (r.subX + r.subW > maxX) maxX = r.subX + r.subW
    if (r.subY + r.subH > maxY) maxY = r.subY + r.subH
  }
  return { x: (minX + maxX) >> 1, y: (minY + maxY) >> 1 }
}

/**
 * Pure TS helper: drives `LocalKernelD2gsAdapter113c` from spawn to the town waypoint on a `.d2s`
 * save across ALL 5 Act towns (`L1` Obj 119, `L40` Obj 156, `L75` Obj 237, `L103` Obj 398,
 * `L109` Obj 429), injects F3+ `C2S 0x40` (RequestQuestLog) and `C2S 0x13` (Interact town
 * waypoint), and exports a deterministic `PlayRecordingBundle113c` verified via byte-identical TS
 * replay.
 *
 * When a town waypoint is outside the initial spawn `Room1` ring (Act 2 `L40` Lut Gholein and
 * Act 3 `L75` Kurast Docks), locates its `Room2` preset (or walks progressively through town via
 * `C2S 0x03` as `Room1`s and preset units stream in) until the waypoint spawns in `Room1`, then
 * walks adjacent via live A* without any ±32 bounding clamp and emits `C2S 0x13`.
 */
export function buildHeadlessVerificationRecording(
  d2sBytes: Uint8Array,
  options: {
    readonly name: string
    readonly resolveAreaBootstrap: LocalAreaBootstrapResolver
    readonly seed?: number | undefined
    readonly tables?: ItemDataTables | undefined
  },
): {
  readonly bundle: PlayRecordingBundle113c
  readonly wpUnitId: number
  /** `Levels.txt` id of the town the character loaded into; its waypoint is the one operated. */
  readonly townAreaId: number
  readonly tsQuestWords: readonly number[]
  readonly tsWaypointIndices: readonly number[]
  readonly ts52Seen: boolean
} {
  const tables = options.tables ?? getDefault113cItemDataTables()
  const parsed = readD2sSave113c(d2sBytes, tables)
  const seed = options.seed ?? DEFAULT_VERIFY_SEED
  const recorder = new PlayRecorder113c()
  const adapter = new LocalKernelD2gsAdapter113c({
    charName: parsed.name,
    d2s: d2sBytes,
    difficulty: parsed.activeDifficulty,
    mapSeed: seed,
    playersX: 1,
    playRecorder: recorder,
    resolveAreaBootstrap: options.resolveAreaBootstrap,
    tables,
  })
  const clientId = adapter.handle.clientId

  // Advance past F2 join frame to F5, then emit F3+ C2S 0x40 RequestQuestLog.
  for (let i = 0; i < 3; i++) {
    adapter.bridge.stepFrame()
  }
  adapter.bridge.feedC2SPacket(clientId, encodeC2sRequestQuestData())
  for (let i = 0; i < 4; i++) {
    adapter.bridge.stepFrame()
  }

  // Discover and walk progressively to the town waypoint via genuine C2S 0x03 packets across all 5 Acts.
  const driver = new BotDriver(adapter, { maxFrames: 1200 })
  const townAreaId = driver.currentAreaId
  const allowedTownLevels: ReadonlySet<number> = new Set([townAreaId])

  let wp = findActiveTownWaypoint(adapter, townAreaId)
  if (wp === undefined) {
    let preset = findRoom2TownWaypointPreset(adapter, townAreaId)
    if (preset === null) {
      // In large preset towns (`L40` Lut Gholein, `L75` Kurast Docks), distant Room2 `pPresetUnits`
      // stream in as the player approaches town center. Walk toward the Room2 center first.
      const center = computeTownRoom2Center(adapter, townAreaId)
      if (center !== null) {
        driver.walkTo(center.x, center.y, {
          arrivalRadius: 6,
          maxFrames: 260,
          allowedLevelIds: allowedTownLevels,
          engageBlockingMonsters: false,
          stopWhen: () =>
            findActiveTownWaypoint(adapter, townAreaId) !== undefined ||
            findRoom2TownWaypointPreset(adapter, townAreaId) !== null,
        })
      }
      wp = findActiveTownWaypoint(adapter, townAreaId)
      preset = findRoom2TownWaypointPreset(adapter, townAreaId)
    }

    if (wp === undefined && preset === null) {
      // Fallback: systematically sweep town Room2s until the waypoint spawns or its preset loads.
      driver.exploreCurrentLevel({
        maxFrames: 500,
        engageMonsters: false,
        engageBlockingMonsters: false,
        walkMaxFramesPerRoom: 80,
        stopWhen: () =>
          findActiveTownWaypoint(adapter, townAreaId) !== undefined ||
          findRoom2TownWaypointPreset(adapter, townAreaId) !== null,
      })
      wp = findActiveTownWaypoint(adapter, townAreaId)
      preset = findRoom2TownWaypointPreset(adapter, townAreaId)
    }

    if (wp === undefined && preset !== null) {
      driver.walkTo(preset.x, preset.y, {
        arrivalRadius: 5,
        maxFrames: 320,
        allowedLevelIds: allowedTownLevels,
        engageBlockingMonsters: false,
        stopWhen: () => {
          const loaded = findActiveTownWaypoint(adapter, townAreaId)
          if (loaded === undefined) return false
          const pNow = driver.observePlayer()
          return chebyshevDist(pNow.x, pNow.y, loaded.x, loaded.y) <= 12
        },
      })
      wp = findActiveTownWaypoint(adapter, townAreaId)
    }
  }

  if (wp === undefined) {
    throw new Error(
      `Town waypoint object not found in active or generated town rooms (areaId=${String(townAreaId)})`,
    )
  }

  driver.walkTo(wp.x, wp.y, {
    arrivalRadius: 3,
    maxFrames: 320,
    allowedLevelIds: allowedTownLevels,
    engageBlockingMonsters: false,
  })

  // Ensure arrival within waypoint interact radius before sending C2S 0x13.
  wp = findActiveTownWaypoint(adapter, townAreaId) ?? wp
  for (let f = 0; f < 25; f++) {
    const plr = driver.observePlayer()
    if (chebyshevDist(plr.x, plr.y, wp.x, wp.y) <= 4) {
      break
    }
    adapter.bridge.stepFrame()
  }

  const wpUnitId = wp.unitId
  // If a town waypoint spawns unlit (`animMode === 0`), activate it first (`0 -> 1`) before opening S2C 0x63.
  if (wp.animMode === 0) {
    adapter.bridge.feedC2SPacket(
      clientId,
      encodeC2sInteract({ unitType: 'object', id: asUnitId(wpUnitId) }),
    )
    for (let f = 0; f < 10; f++) {
      adapter.bridge.stepFrame()
      const fresh = findActiveTownWaypoint(adapter, townAreaId)
      if (fresh !== undefined && fresh.animMode !== 0) break
    }
  }

  const plrBeforeInteract = driver.observePlayer()
  if (
    !plrBeforeInteract.isInteracting ||
    plrBeforeInteract.interactType !== 2 ||
    plrBeforeInteract.interactUnitId !== wpUnitId
  ) {
    adapter.bridge.feedC2SPacket(
      clientId,
      encodeC2sInteract({ unitType: 'object', id: asUnitId(wpUnitId) }),
    )
  }
  for (let f = 0; f < 10; f++) {
    adapter.bridge.stepFrame()
  }

  const bundle = exportPlayRecording113c(adapter, { name: options.name })
  const replay = replayPlayRecording113c(bundle, {
    resolveAreaBootstrap: options.resolveAreaBootstrap,
    tables,
  })
  if (replay.firstMismatch !== null) {
    throw new Error(
      `Verification recording TS replay mismatch (${replay.firstMismatch.kind} @ ${String(replay.firstMismatch.index)}): expected=${replay.firstMismatch.expected} actual=${replay.firstMismatch.actual}`,
    )
  }

  const cap = parseD2CapJsonl(bundle.d2cap)
  let tsQuestWords: number[] | null = null
  let tsWaypointIndices: number[] | null = null
  let ts52Seen = false
  for (let i = 0; i < cap.records.length; i++) {
    const rec = cap.records[i]!
    if (rec.conn !== 'game' || rec.dir !== 's2c') continue
    if (rec.t < 1000 + 40 * 3) continue
    const bytes = hexToBytes(rec.hex)
    const op = bytes[0]
    if (op === 0x28 && bytes.byteLength === 103) {
      const ev = decode0x28QuestInfo(bytes)
      if (ev.type === 'QuestState' && ev.quests !== undefined) {
        tsQuestWords = Array.from(ev.quests)
      }
    } else if (op === 0x52 && bytes.byteLength === 42) {
      ts52Seen = true
    } else if (op === 0x63 && bytes.byteLength === 21) {
      const ev = decode0x63WaypointMenu(bytes)
      if (ev.type === 'WaypointMenu') {
        tsWaypointIndices = [...ev.open].sort((a, b) => a - b)
      }
    }
  }
  if (tsQuestWords === null) {
    throw new Error('TS verification recording did not emit F3+ S2C 0x28 on C2S 0x40')
  }
  if (!ts52Seen) {
    throw new Error('TS verification recording did not emit F3+ S2C 0x52 on C2S 0x40')
  }
  if (tsWaypointIndices === null) {
    throw new Error('TS verification recording did not emit F3+ S2C 0x63 on town waypoint C2S 0x13')
  }

  return {
    bundle,
    wpUnitId,
    townAreaId,
    tsQuestWords,
    tsWaypointIndices,
    ts52Seen,
  }
}

interface OracleTraceRow {
  readonly frame?: number | undefined
  readonly in?: readonly (readonly [number, string])[] | undefined
  readonly s2c?: readonly string[] | undefined
  readonly t4?: readonly (readonly number[])[] | undefined
}

/**
 * Mandatory Stage 2: run headless real 1.13c `D2Game.dll` (`tools/oracle/run-headless-oracle.sh`)
 * with F3+ active `C2S 0x40` + town waypoint `C2S 0x13` and assert exact quest words (`S2C 0x28`),
 * quest log status (`S2C 0x52`), waypoint mask (`S2C 0x63`), zero S2C packet divergence, and zero
 * unit-state divergence against the TS kernel.
 */
export async function verifySaveOnHeadlessDll(
  savePath: string,
  expectedSpec?: Partial<
    Pick<
      PrereqSaveSpec,
      'difficulty' | 'progression' | 'statusFlags' | 'unlockWaypointAreaIds' | 'questWords' | 'items'
    >
  >,
  options: {
    readonly repoRoot?: string | undefined
    readonly tilesDir?: string | undefined
    readonly seed?: number | undefined
    readonly resolveAreaBootstrap?: LocalAreaBootstrapResolver | undefined
  } = {},
): Promise<HeadlessSaveVerificationReport> {
  const validatedExpected =
    expectedSpec !== undefined ? validateExpectedVerifySpec(expectedSpec) : undefined
  const repoRoot = options.repoRoot ?? REPO_ROOT
  const saveAbs = resolveRepoPath(savePath, repoRoot)
  const tables = getDefault113cItemDataTables()
  const d2sBytes = new Uint8Array(readFileSync(saveAbs))
  if (!verifyD2sChecksum(d2sBytes)) {
    throw new Error(`verifySaveOnHeadlessDll: checksum mismatch for ${saveAbs}`)
  }
  const parsed = readD2sSave113c(d2sBytes, tables)
  if (
    validatedExpected?.difficulty !== undefined &&
    parsed.activeDifficulty !== validatedExpected.difficulty
  ) {
    throw new Error(
      `verifySaveOnHeadlessDll: activeDifficulty=${String(parsed.activeDifficulty)} does not match expected difficulty=${String(validatedExpected.difficulty)} for ${saveAbs}`,
    )
  }
  if (
    validatedExpected?.progression !== undefined &&
    parsed.progression !== validatedExpected.progression
  ) {
    throw new Error(
      `verifySaveOnHeadlessDll: progression=${String(parsed.progression)} does not match expected progression=${String(validatedExpected.progression)} for ${saveAbs}`,
    )
  }
  if (
    validatedExpected?.statusFlags !== undefined &&
    parsed.statusFlags !== validatedExpected.statusFlags
  ) {
    throw new Error(
      `verifySaveOnHeadlessDll: statusFlags=0x${parsed.statusFlags.toString(16)} does not match expected statusFlags=0x${validatedExpected.statusFlags.toString(16)} for ${saveAbs}`,
    )
  }
  if (validatedExpected?.items !== undefined) {
    for (let i = 0; i < validatedExpected.items.length; i++) {
      const code = validatedExpected.items[i]!.code.trim()
      if (tables.getItemBaseMeta(code) === undefined) {
        throw new RangeError(`verifySaveOnHeadlessDll: unknown 1.13c item code "${code}"`)
      }
    }
    assertItemsPresentInSave(parsed.items, validatedExpected.items, `verifySaveOnHeadlessDll (${saveAbs})`)
  }
  if (validatedExpected?.mercItems !== undefined) {
    assertItemsPresentInSave(
      parsed.mercItems ?? [],
      validatedExpected.mercItems,
      `verifySaveOnHeadlessDll mercItems (${saveAbs})`,
    )
  }
  const savedWaypointIndices = readUnlockedWaypointIndices113c(parsed, parsed.activeDifficulty)
  const loadedWaypointIndices = readLoadedWaypointIndices113c(parsed, parsed.activeDifficulty)

  const expectedQuestWords: number[] = Array.from(parsed.quests[parsed.activeDifficulty]).map(
    (w, idx) => normalizeQuestWordForLoad113c(idx, w),
  )
  if (validatedExpected?.questWords !== undefined) {
    const entries = Object.entries(validatedExpected.questWords)
    for (let i = 0; i < entries.length; i++) {
      const wIdx = Number(entries[i]![0])
      const rawVal = entries[i]![1]!
      expectedQuestWords[wIdx] = normalizeQuestWordForLoad113c(wIdx, rawVal)
    }
  }

  let resolveAreaBootstrap = options.resolveAreaBootstrap
  if (resolveAreaBootstrap === undefined) {
    const mapService = await loadMapServiceFromDir(options.tilesDir ?? DEFAULT_TILES_DIR)
    resolveAreaBootstrap = createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))
  }

  const verifyName = `verify-${basename(saveAbs, '.d2s').replace(/[^a-zA-Z0-9-]/g, '-')}`
  const rec = buildHeadlessVerificationRecording(d2sBytes, {
    name: verifyName,
    resolveAreaBootstrap,
    seed: options.seed ?? DEFAULT_VERIFY_SEED,
    tables,
  })

  const townWaypointIndex = requireWaypointIndexForAreaId113c(rec.townAreaId)
  const expectedWpIndices = computeExpectedWaypointMenuIndices113c(
    loadedWaypointIndices,
    townWaypointIndex,
    validatedExpected?.unlockWaypointAreaIds,
  )

  const workDir = mkdtempSync(join(tmpdir(), 'verify-prereq-dll-'))
  try {
    const scnPath = join(workDir, 'scenario.json')
    const tracePath = join(workDir, 'trace.ndjson')
    const scenarioObj = buildOracleScenarioJson(rec.bundle, verifyName, saveAbs)
    writeFileSync(scnPath, JSON.stringify(scenarioObj, null, 2) + '\n', 'utf8')

    const headlessScript = resolve(repoRoot, 'tools/oracle/run-headless-oracle.sh')
    const proc = spawnSync('bash', [headlessScript, scnPath, tracePath], {
      cwd: repoRoot,
      encoding: 'utf8',
    })
    if (proc.status !== 0 || !existsSync(tracePath)) {
      throw new Error(
        `run-headless-oracle.sh failed (exit=${String(proc.status)}):\nstdout: ${proc.stdout}\nstderr: ${proc.stderr}`,
      )
    }

    const oracleText = readFileSync(tracePath, 'utf8')
    const lines = oracleText
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0)

    let dll28Words: number[] | null = null
    let dll52Seen = false
    let dll63Waypoints: number[] | null = null
    let lastT4Count = 0
    let firstRejectedInput: { frame: number; rc: number; c2s: string } | null = null

    for (let i = 1; i < lines.length; i++) {
      const row = JSON.parse(lines[i]!) as OracleTraceRow
      if (row.frame === undefined) continue
      if (row.in !== undefined) {
        for (let k = 0; k < row.in.length; k++) {
          const rc = row.in[k]![0]
          if (rc !== 0 && firstRejectedInput === null) {
            firstRejectedInput = { frame: row.frame, rc, c2s: row.in[k]![1] }
          }
        }
      }
      if (row.frame >= 3 && row.s2c !== undefined) {
        for (let k = 0; k < row.s2c.length; k++) {
          const pkt = hexToBytes(row.s2c[k]!)
          const op = pkt[0]
          if (op === 0x28 && pkt.byteLength === 103) {
            const ev = decode0x28QuestInfo(pkt)
            if (ev.type === 'QuestState' && ev.quests !== undefined) {
              dll28Words = Array.from(ev.quests)
            }
          } else if (op === 0x52 && pkt.byteLength === 42) {
            dll52Seen = true
          } else if (op === 0x63 && pkt.byteLength === 21) {
            const ev = decode0x63WaypointMenu(pkt)
            if (ev.type === 'WaypointMenu') {
              dll63Waypoints = [...ev.open].sort((a, b) => a - b)
            }
          }
        }
      }
      if (row.t4 !== undefined) {
        lastT4Count = row.t4.length
      }
    }

    if (firstRejectedInput !== null) {
      // A non-zero handler return means the real DLL refused an input that the TS kernel accepted
      // while the recording was driven. The two sides had usually drifted apart earlier, so name
      // the first S2C / unit-state divergence alongside the refused input.
      const cmpForContext = compareOracleWithRecording(
        oracleText,
        rec.bundle.d2cap,
        rec.bundle.scenario.frames,
        { expectedQueue0: oracleQueue0InputsFromScenario(rec.bundle.scenario) },
      )
      const probeForContext = createUnitStateProbe(oracleText)
      replayPlayRecording113c(rec.bundle, {
        resolveAreaBootstrap,
        tables,
        onBeforeReplay: probeForContext.onBeforeReplay,
        onFrame: probeForContext.onFrame,
        onAfterReplay: probeForContext.onAfterReplay,
      })
      const stateForContext = probeForContext.finish()
      const pktFrame =
        cmpForContext.firstDivergence === null
          ? 'none'
          : `F${String(cmpForContext.firstDivergence.frame)}`
      const stateFrame = stateForContext === null ? 'none' : `F${String(stateForContext.frame)}`
      throw new Error(
        `Real D2Game.dll returned rc=${String(firstRejectedInput.rc)} for C2S "${firstRejectedInput.c2s}" on frame ${String(firstRejectedInput.frame)} (first S2C packet divergence vs TS kernel: ${pktFrame}; first unit-state divergence vs TS kernel: ${stateFrame})`,
      )
    }
    if (dll28Words === null) {
      throw new Error(`Real D2Game.dll trace for ${saveAbs} did not emit F3+ S2C 0x28`)
    }
    if (!dll52Seen) {
      throw new Error(`Real D2Game.dll trace for ${saveAbs} did not emit F3+ S2C 0x52`)
    }
    if (dll63Waypoints === null) {
      throw new Error(`Real D2Game.dll trace for ${saveAbs} did not emit F3+ S2C 0x63`)
    }

    for (let w = 0; w < 48; w++) {
      if (dll28Words[w] !== expectedQuestWords[w]) {
        throw new Error(
          `Real D2Game.dll S2C 0x28 quest word ${String(w)} mismatch for ${saveAbs}: dll=0x${dll28Words[w]!.toString(16)} expected=0x${expectedQuestWords[w]!.toString(16)}`,
        )
      }
    }
    if (dll63Waypoints.join(',') !== expectedWpIndices.join(',')) {
      throw new Error(
        `Real D2Game.dll S2C 0x63 waypoint mask mismatch for ${saveAbs}: dll=[${dll63Waypoints.join(',')}] expected=[${expectedWpIndices.join(',')}]`,
      )
    }
    if (lastT4Count < parsed.items.length) {
      throw new Error(
        `Real D2Game.dll loaded fewer items (${String(lastT4Count)}) than .d2s item count (${String(parsed.items.length)}) for ${saveAbs}`,
      )
    }

    const cmp = compareOracleWithRecording(oracleText, rec.bundle.d2cap, rec.bundle.scenario.frames, {
      expectedQueue0: oracleQueue0InputsFromScenario(rec.bundle.scenario),
    })
    if (cmp.firstDivergence !== null) {
      throw new Error(
        `S2C packet divergence on ${saveAbs} at F${String(cmp.firstDivergence.frame)}: oracle=${JSON.stringify(cmp.firstDivergence.oracle)} ts=${JSON.stringify(cmp.firstDivergence.recording)}`,
      )
    }
    const strictViolations = strictLockstepViolations(cmp)
    if (strictViolations.length > 0) {
      throw new Error(`Real DLL lockstep rejected on ${saveAbs}: ${strictViolations.join('; ')}`)
    }

    const probe = createUnitStateProbe(oracleText)
    replayPlayRecording113c(rec.bundle, {
      resolveAreaBootstrap,
      tables,
      onBeforeReplay: probe.onBeforeReplay,
      onFrame: probe.onFrame,
      onAfterReplay: probe.onAfterReplay,
    })
    const stateDiv = probe.finish()
    if (stateDiv !== null) {
      throw new Error(
        `Unit-state divergence on ${saveAbs} at F${String(stateDiv.frame)} (${stateDiv.kind}${stateDiv.field !== undefined ? `:${stateDiv.field}` : ''}): oracle=${JSON.stringify(stateDiv.oracle)} ts=${JSON.stringify(stateDiv.kernel)}`,
      )
    }

    const matchedItemCodes = parsed.items.map((it) => it.code.trim())
    return {
      savePath: saveAbs,
      frames: rec.bundle.scenario.frames,
      inputs: rec.bundle.scenario.inputs.length,
      s2c28QuestWords: dll28Words,
      s2c52Seen: dll52Seen,
      s2c63WaypointIndices: dll63Waypoints,
      savedWaypointIndices,
      townWaypointIndex,
      townWaypointActivatedByClick: !savedWaypointIndices.includes(townWaypointIndex),
      dllFirstPacketDivergence: null,
      dllFirstStateDivergence: null,
      matchedItemCodes,
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }
}

/** End-to-end build pipeline: patch bytes -> mandatory `author-save.py` write-back -> optional headless DLL check. */
export async function buildAndVerifyPrereqSave(
  spec: PrereqSaveSpec,
  options: {
    readonly repoRoot?: string | undefined
    readonly tilesDir?: string | undefined
    readonly verifyDll?: boolean | undefined
    readonly resolveAreaBootstrap?: LocalAreaBootstrapResolver | undefined
  } = {},
): Promise<{
  readonly outPath: string
  readonly finalParsed: D2sDecodedCharacterSave
  readonly dllReport: HeadlessSaveVerificationReport | null
}> {
  const validated = validatePrereqSaveSpec(spec, { requireOutPath: true })
  const repoRoot = options.repoRoot ?? REPO_ROOT
  const tables = getDefault113cItemDataTables()
  const basePath =
    validated.baseSave !== undefined
      ? resolveRepoPath(validated.baseSave, repoRoot)
      : resolveCanonicalBaseSave(validated.charClass, validated.level, repoRoot)
  const baseBytes = new Uint8Array(readFileSync(basePath))
  const built = buildPrereqSaveBytes(baseBytes, validated, tables)
  const finalParsed = writeBackSaveViaAuthorSave(built.bytes, validated, built, { repoRoot, tables })

  let dllReport: HeadlessSaveVerificationReport | null = null
  if (options.verifyDll !== false) {
    dllReport = await verifySaveOnHeadlessDll(validated.outPath, validated, {
      repoRoot,
      tilesDir: options.tilesDir,
      seed: validated.mapSeed ?? DEFAULT_VERIFY_SEED,
      resolveAreaBootstrap: options.resolveAreaBootstrap,
    })
  }
  return {
    outPath: resolveRepoPath(validated.outPath, repoRoot),
    finalParsed,
    dllReport,
  }
}

async function runCli(argv: readonly string[]): Promise<void> {
  let specPath: string | undefined
  let verifyOnlyPath: string | undefined
  let buildK7All = false
  let verifyDll = true

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--spec' && argv[i + 1] !== undefined) {
      specPath = argv[++i]!
    } else if (arg === '--verify-only' && argv[i + 1] !== undefined) {
      verifyOnlyPath = argv[++i]!
    } else if (arg === '--build-k7-all') {
      buildK7All = true
    } else if (arg === '--no-verify-dll') {
      verifyDll = false
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        [
          'Usage:',
          '  npx tsx tools/oracle/build-prereq-save.ts --spec <spec.json> [--no-verify-dll]',
          '  npx tsx tools/oracle/build-prereq-save.ts --build-k7-all [--no-verify-dll]',
          '  npx tsx tools/oracle/build-prereq-save.ts --verify-only <save.d2s> [--spec <spec.json>]',
        ].join('\n'),
      )
      return
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`)
    }
  }

  if (verifyOnlyPath !== undefined) {
    const expectedSpec =
      specPath !== undefined
        ? validateExpectedVerifySpec(JSON.parse(readFileSync(resolveRepoPath(specPath), 'utf8')))
        : undefined
    const report = await verifySaveOnHeadlessDll(verifyOnlyPath, expectedSpec)
    console.log(
      `[build-prereq-save] VERIFIED ${basename(report.savePath)}: frames=${String(report.frames)} inputs=${String(report.inputs)} wp=[${report.s2c63WaypointIndices.join(',')}] savedWp=[${report.savedWaypointIndices.join(',')}] townWp=${String(report.townWaypointIndex)}${report.townWaypointActivatedByClick ? ' (activated by the verifier click)' : ''} items=${String(report.matchedItemCodes.length)} pktDiv=null stateDiv=null`,
    )
    return
  }

  let specs: PrereqSaveSpec[]
  if (buildK7All) {
    specs = validatePrereqSaveSpecFile(JSON.parse(readFileSync(DEFAULT_K7_SPECS_PATH, 'utf8')))
  } else if (specPath !== undefined) {
    specs = validatePrereqSaveSpecFile(JSON.parse(readFileSync(resolveRepoPath(specPath), 'utf8')))
  } else {
    throw new Error('Specify --spec <spec.json>, --build-k7-all, or --verify-only <save.d2s>')
  }

  let sharedResolver: LocalAreaBootstrapResolver | undefined
  if (verifyDll) {
    const mapService = await loadMapServiceFromDir(DEFAULT_TILES_DIR)
    sharedResolver = createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))
  }

  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i]!
    const res = await buildAndVerifyPrereqSave(spec, {
      verifyDll,
      resolveAreaBootstrap: sharedResolver,
    })
    const wpStr = readUnlockedWaypointIndices113c(res.finalParsed, spec.difficulty).join(',')
    const dllStr =
      res.dllReport !== null
        ? `dllVerify=PASS(F3..${String(res.dllReport.frames)},wp=[${res.dllReport.s2c63WaypointIndices.join(',')}],pktDiv=null,stateDiv=null)`
        : 'dllVerify=skipped'
    console.log(
      `[build-prereq-save] BUILT ${basename(res.outPath)} (${String(readFileSync(res.outPath).byteLength)}B) wp=[${wpStr}] items=${String(res.finalParsed.items.length)} ${dllStr}`,
    )
  }
}

const isMain =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))

if (isMain) {
  runCli(process.argv.slice(2)).catch((err: unknown) => {
    console.error('[build-prereq-save] ERROR:', err instanceof Error ? err.message : String(err))
    process.exitCode = 1
  })
}
