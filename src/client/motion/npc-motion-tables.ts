/**
 * Diablo II 1.13c client-side monster/NPC mode tables, stat bonus formulas,
 * and drift tolerance helpers (`D2Client.dll` / `D2Common.dll`).
 */
import {
  MONMODE_ATTACK1,
  MONMODE_ATTACK2,
  MONMODE_BLOCK,
  MONMODE_CAST,
  MONMODE_DEAD,
  MONMODE_DEATH,
  MONMODE_GETHIT,
  MONMODE_KNOCKBACK,
  MONMODE_NEUTRAL,
  MONMODE_RUN,
  MONMODE_SEQUENCE,
  MONMODE_SKILL1,
  MONMODE_SKILL2,
  MONMODE_SKILL3,
  MONMODE_SKILL4,
  MONMODE_WALK,
  getMonsterPathRecord,
} from '../../common/path/index.ts'
import { MONSTATS_TXT_RECORD_COUNT } from '../../common/path/monster-path-data.ts'

/**
 * `cmd -> mode` table (`D2Client.dll` `0x6FB82E68`, 30 entries `0x00..0x1D`, 8 bytes `{mode, flag}` each).
 * Mode `16` means "no mode change" (`cmd` `2, 3, 0x13`).
 */
export const NPC_CMD_TO_MODE_113C: readonly number[] = [
  MONMODE_WALK, // 0x00: walk to target unit
  MONMODE_WALK, // 0x01: walk to (x, y)
  16, // 0x02: none
  16, // 0x03: none
  MONMODE_CAST, // 0x04: SC at (x, y)
  MONMODE_CAST, // 0x05: SC at target unit
  MONMODE_GETHIT, // 0x06: GH
  MONMODE_NEUTRAL, // 0x07: NU (stop)
  MONMODE_DEATH, // 0x08: DT
  MONMODE_DEAD, // 0x09: DD
  MONMODE_ATTACK1, // 0x0A: A1 at target unit
  MONMODE_ATTACK1, // 0x0B: A1 at (x, y)
  MONMODE_SKILL1, // 0x0C: S1 at (x, y)
  MONMODE_SKILL1, // 0x0D: S1 at target unit
  MONMODE_SKILL2, // 0x0E: S2 at (x, y)
  MONMODE_SKILL2, // 0x0F: S2 at target unit
  MONMODE_ATTACK2, // 0x10: A2 at target unit
  MONMODE_ATTACK2, // 0x11: A2 at (x, y)
  MONMODE_BLOCK, // 0x12: BL
  16, // 0x13: KB overlay (no mode change)
  MONMODE_KNOCKBACK, // 0x14: KB path
  MONMODE_SEQUENCE, // 0x15: SQ
  MONMODE_SEQUENCE, // 0x16: SQ
  MONMODE_RUN, // 0x17: run to (x, y)
  MONMODE_RUN, // 0x18: run to target unit
  MONMODE_SKILL1, // 0x19: S1
  MONMODE_SKILL3, // 0x1A: S3 at (x, y)
  MONMODE_SKILL3, // 0x1B: S3 at target unit
  MONMODE_SKILL4, // 0x1C: S4 at (x, y)
  MONMODE_SKILL4, // 0x1D: S4 at target unit
]

/** Mode step entry `{ move, anim, end }` from `D2Client.dll` `0x6FBA21A8` / `0x6FBA2268`. */
export interface NpcModeStepEntry {
  readonly move: 0 | 1 | 2
  readonly anim: 0 | 1 | 2 | 3
  readonly end: 0 | 1 | 2 | 3 | 4
}

/** Normal mode step table (`D2Client.dll` `0x6FBA21A8`, 16 entries for modes `0..15`). */
const NPC_MODE_TABLE_NORMAL_113C: readonly NpcModeStepEntry[] = [
  { move: 0, anim: 2, end: 0 }, // 0 DT
  { move: 0, anim: 0, end: 0 }, // 1 NU
  { move: 1, anim: 0, end: 1 }, // 2 WL
  { move: 0, anim: 1, end: 2 }, // 3 GH
  { move: 2, anim: 1, end: 3 }, // 4 A1
  { move: 2, anim: 1, end: 3 }, // 5 A2
  { move: 0, anim: 1, end: 2 }, // 6 BL
  { move: 0, anim: 1, end: 2 }, // 7 SC
  { move: 0, anim: 1, end: 2 }, // 8 S1
  { move: 0, anim: 1, end: 2 }, // 9 S2
  { move: 0, anim: 2, end: 0 }, // 10 S3
  { move: 0, anim: 0, end: 0 }, // 11 S4
  { move: 0, anim: 2, end: 0 }, // 12 DD
  { move: 1, anim: 2, end: 2 }, // 13 KB
  { move: 2, anim: 1, end: 2 }, // 14 SQ
  { move: 1, anim: 0, end: 1 }, // 15 RN
]

/** Alternate mode step table (`D2Client.dll` `0x6FBA2268`, used when `MonStats2` `*mv` bit is set). */
const NPC_MODE_TABLE_ALT_113C: readonly NpcModeStepEntry[] = [
  { move: 1, anim: 2, end: 0 }, // 0 DT (sandleaper)
  { move: 0, anim: 1, end: 2 }, // 1 NU
  { move: 0, anim: 1, end: 2 }, // 2 WL
  { move: 0, anim: 1, end: 2 }, // 3 GH
  { move: 1, anim: 0, end: 4 }, // 4 A1 (A1mv)
  { move: 1, anim: 0, end: 4 }, // 5 A2 (A2mv)
  { move: 2, anim: 1, end: 3 }, // 6 BL (Diablo S4 special)
  { move: 1, anim: 0, end: 4 }, // 7 SC (SCmv / Baal S3 special)
  { move: 1, anim: 0, end: 4 }, // 8 S1 (S1mv)
  { move: 1, anim: 0, end: 4 }, // 9 S2 (S2mv)
  { move: 0, anim: 2, end: 0 }, // 10 S3
  { move: 1, anim: 2, end: 0 }, // 11 S4
  { move: 0, anim: 2, end: 0 }, // 12 DD
  { move: 0, anim: 1, end: 2 }, // 13 KB
  { move: 0, anim: 1, end: 2 }, // 14 SQ
  { move: 0, anim: 1, end: 2 }, // 15 RN
]

/**
 * `0x6FAFBFF0` (edi = unit): selects the `{move, anim, end}` entry for a monster's current mode.
 *
 * - `hcIdx` 243 (`diablo`) or 333 (`diabloclone`) in `S4(11)` -> `{2, 1, 3}` (`0x6FBA22B0`).
 * - `hcIdx` 543 (`baalthrone`), 544 (`baalcrab`), or 570 (`baalclone`) in `S3(10)` -> `{1, 0, 4}` (`0x6FBA22BC`).
 * - Else if `MonStats2.nModeEnabledWhenMovingFlags` (`+0x104`) has bit `mode` set -> `NPC_MODE_TABLE_ALT_113C[mode]`.
 * - Else if `mode === DT(0)` and `MonStats.nBaseId === 78` (`sandleaper1..7`, `#10707`) -> `{1, 2, 0}` (`0x6FBA2268`).
 * - Else -> `NPC_MODE_TABLE_NORMAL_113C[mode]`.
 */
export function selectNpcModeStepEntry113c(classId: number, mode: number): NpcModeStepEntry | null {
  if (mode < 0 || mode >= 16) return null
  if (mode === MONMODE_SKILL4 && (classId === 243 || classId === 333)) {
    return NPC_MODE_TABLE_ALT_113C[6]!
  }
  if (mode === MONMODE_SKILL3 && (classId === 543 || classId === 544 || classId === 570)) {
    return NPC_MODE_TABLE_ALT_113C[7]!
  }
  if (classId >= 0 && classId < MONSTATS_TXT_RECORD_COUNT) {
    const rec = getMonsterPathRecord(classId)
    if ((rec.moveInAnimFlags & (1 << mode)) !== 0) {
      return NPC_MODE_TABLE_ALT_113C[mode]!
    }
    if (mode === MONMODE_DEATH && rec.baseId === 78) {
      return NPC_MODE_TABLE_ALT_113C[0]!
    }
  }
  return NPC_MODE_TABLE_NORMAL_113C[mode]!
}

/**
 * `0x6FAFBFA0`: returns true when `selectNpcModeStepEntry113c(classId, mode).move === 1`
 * (i.e. `WL(2)`, `RN(15)`, `KB(13)`, or a mode with `MonStats2.nModeEnabledWhenMovingFlags` `*mv` bit set).
 * Modes with `move === 2` (`A1`, `A2`, `SQ` without `*mv`) turn in place and do NOT move along a path.
 */
export function doesNpcModeMove113c(classId: number, mode: number): boolean {
  const entry = selectNpcModeStepEntry113c(classId, mode)
  return entry !== null && entry.move === 1
}

/**
 * `0x6FAB1C10(classId, mode)`: returns true when `MonStats2.dwModeFlags` (`+0xF0`) enables `mode`.
 * Bounds-checks `classId` in `[0, MONSTATS_TXT_RECORD_COUNT)` and returns `false` on any failure.
 */
export function monsterClassHasMode113c(classId: number, mode: number): boolean {
  if (!Number.isInteger(mode) || mode < 0 || mode >= 16) return false
  if (!Number.isInteger(classId) || classId < 0 || classId >= MONSTATS_TXT_RECORD_COUNT) return false
  const rec = getMonsterPathRecord(classId)
  return (rec.modeFlags & (1 << mode)) !== 0
}

/**
 * `0x6FD823E0`: diminishing-returns bonus `idiv(base * statVal, base + statVal)` (`0x6FDE4608`).
 * - FAR (93), FHR (99), FCR (105), FBR (102): `base = 120`.
 * - FRW (96): `base = 150`.
 */
export function computeAnimStatBonus113c(base: number, statValue: number): number {
  const v = statValue | 0
  if (v === 0) return 0
  const denom = (base + v) | 0
  if (denom === 0) return 0
  return Math.trunc(Math.imul(base, v) / denom) | 0
}

/**
 * Mode-dependent per-axis drift tolerance `T` (`D2Client.dll` `0x6FADA1B0` at `0x6FADA2AC..0x6FADA2D6`):
 * - Modes `3..5` (`GH`, `A1`, `A2`) -> `5`
 * - Modes `6..11` (`BL`, `SC`, `S1..S4`) -> `7`
 * - All other living modes (`NU`, `WL`, `KB`, `SQ`, `RN`) -> `15`
 */
export function getMonsterDriftThreshold113c(currentMode: number): number {
  const idx = (currentMode | 0) - 3
  if (idx >= 0 && idx <= 8) {
    return idx < 3 ? 5 : 7
  }
  return 15
}

// ---------------------------------------------------------------------------
// Telemetry & Queued Packet Types
// ---------------------------------------------------------------------------

interface NpcDriftSnapRecord {
  readonly unitId: number
  readonly classId: number
  readonly modeBefore: number
  readonly threshold: number
  readonly fromX: number
  readonly fromY: number
  readonly toX: number
  readonly toY: number
  readonly errX: number
  readonly errY: number
}

export interface NpcDriftStats {
  checks: number
  snaps: number
  maxErr: number
  lastSnap: NpcDriftSnapRecord | null
}

export function clampAnimSpeed(speed: number): number {
  const s = speed | 0
  if (s < 0) return 0
  if (s > 0x7fff) return 0x7fff
  return s
}
