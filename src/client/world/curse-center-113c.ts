/**
 * 1.13c Necromancer curse AoE particle shower (Issue #993 item 11).
 *
 * D2Client.dll ground truth (disassembled from samples/d2/D2Client.dll, image base 0x6fab0000):
 *
 * - `SKILLS_CltDo30_Curse` (0x6fb78b40): `nAuraRange = D2Common_10786(Skills.txt aurarangecalc)` (0x6fb78bcf),
 *   `nVisualRadius = max(nAuraRange - 3, 2)` (0x6fb78bd4..0x6fb78bde), spawns ONE `cursecenter` (#191 = 0xbf,
 *   0x6fb78c1c) at the target and stores `wCltMissileA` (0x6fabcc76) and `nVisualRadius` (0x6fabcc7c) on it.
 * - `MISSMODE_CltDo17_CurseCenter` (0x6fb6bb40): `nElapsed < Missiles.txt CltParam1` (`cmp eax,[ebp+0x58]`,
 *   7 for cursecenter) and `nElapsed % 3 == 0` (0x6fb6bbc0..0x6fb6bbc9) → waves on elapsed 0, 3, 6. Each wave calls
 *   0x6fb6b210(nVisualRadius, wCltMissileA, skill, slvl, nChance, nStep) with
 *   `nChance = R > 4 ? R / 2 : R` and `nStep = R > 4 ? 2 : 1` (0x6fb6bbcb..0x6fb6bbdf). There is NO per-wave radius
 *   growth: all three waves cover the same disk.
 * - 0x6fb6b210 → 0x6fb66d40 (filled-disk scatter): for `dy = -R..R step nStep` (outer) and `dx = -R..R step nStep`
 *   (inner), if `dx² + dy² <= R²` and (`nChance <= 0` or `RAND(missile seed, nChance) == 0`, 0x6fb66e43..0x6fb66e87)
 *   it creates `wCltMissileA` at `(x + dx, y + dy)` in sub-tiles (0x6fb66e8d..0x6fb66f13). The offsets are in the
 *   map's sub-tile grid, so on screen the disk is the 2:1 isometric ground ellipse.
 */

import { d2Rand, type D2Seed } from '../../common/drlg/light-grid.ts'
import { MISSILE_CLT_COLS_113C, missileCltColsByName113c } from '../../common/skills/missile-clt-cols-113c.ts'
import type { ClientUnit } from './client-unit.ts'
import type { SpawnMissileOptions } from './world-skill-state-tables.ts'

type SpawnMissileFn = (
  missileKey: string,
  startX: number,
  startY: number,
  targetX: number,
  targetY: number,
  opts?: SpawnMissileOptions,
) => ClientUnit

export interface CurseCenterTickResult113c {
  /** True when D2Client.dll 0x6fb6bb40 removes the missile via MISSILE_RemoveClientSide (0x6fb61720). */
  readonly removeMissile: boolean
}

/**
 * MISSMODE_CltDo17_CurseCenter (0x6fb6bb40) for one `cursecenter` / `mindblast center` tick.
 * `elapsed` is the missile's frame count before this step (0 on the first tick).
 * Falls back from `curseSubMissileKey` (sParam1) to `Missiles.txt CltSubMissile1` (+0x1e, 0x6fb6bb82..0x6fb6bb86),
 * and signals clean client-side removal (`removeMissile: true`, matching 0x6fb61720) when the missile row is
 * missing, the resolved sub-missile is absent (0x6fb6bb8e), or the visual radius is unset / `<= 0` (0x6fb6bba4).
 */
export function tickCurseCenter113c(
  spawnMissileByKey: SpawnMissileFn,
  unit: ClientUnit,
  elapsed: number,
  hasRoomAt?: (x: number, y: number) => boolean,
): CurseCenterTickResult113c {
  const row = missileCltColsByName113c(unit.missileKey ?? '')
  if (row === undefined) {
    return { removeMissile: true }
  }
  let subKey = unit.curseSubMissileKey
  if (subKey === undefined || subKey === '') {
    const fallbackSubId = row.cltSubMissile[0]
    subKey = fallbackSubId >= 0 ? MISSILE_CLT_COLS_113C[fallbackSubId]?.name : undefined
  }
  if (subKey === undefined || subKey === '') {
    return { removeMissile: true }
  }
  const rawRadius = unit.curseVisualRadius
  if (rawRadius === undefined || !Number.isFinite(rawRadius)) {
    return { removeMissile: true }
  }
  const radius = Math.trunc(rawRadius)
  if (radius <= 0) {
    return { removeMissile: true }
  }
  const cltParam1 =
    row.cltParam[0] > 0
      ? row.cltParam[0]
      : unit.missileKey === 'mindblast center'
        ? MINDBLAST_CENTER_CLT_PARAM1_113C
        : CURSECENTER_CLT_PARAM1_113C
  if (!isCurseCenterWaveTick113c(elapsed, cltParam1)) {
    return { removeMissile: false }
  }
  // 0x6fb66d40 uses unit.seed; keep deterministic fallback if missileSeed was pre-seeded by tests.
  const scatterSeed = unit.missileSeed ?? unit.seed
  const subCols = missileCltColsByName113c(subKey)
  const subRandStart = subCols?.randStart ?? 0
  const cx = Math.floor(unit.x)
  const cy = Math.floor(unit.y)
  const { chance, step } = curseScatterParams113c(radius)
  const r2 = radius * radius
  for (let dy = -radius; dy <= radius; dy += step) {
    for (let dx = -radius; dx <= radius; dx += step) {
      if (dx * dx + dy * dy > r2) continue
      if (chance > 0 && d2Rand(scatterSeed, chance) !== 0) continue
      const sx = cx + dx
      const sy = cy + dy
      const rs = subRandStart > 0 ? d2Rand(scatterSeed, subRandStart) : undefined
      if (hasRoomAt && !hasRoomAt(sx, sy)) continue
      spawnMissileByKey(subKey, sx, sy, sx, sy, {
        ...(subCols !== undefined ? { classId: subCols.id } : {}),
        ownerType: unit.ownerType,
        ownerId: unit.ownerId,
        sourceSkillId: unit.sourceSkillId,
        skillLevel: unit.skillLevel,
        ...(rs !== undefined ? { startFrameOffset: rs } : {}),
      })
    }
  }
  return { removeMissile: false }
}

/** Missiles.txt `cursecenter` (#191) CltParam1: waves fire while `elapsed < 7`. */
export const CURSECENTER_CLT_PARAM1_113C = 7

/** Missiles.txt `cursecenter` (#191) Range: lifetime in frames. */
export const CURSECENTER_RANGE_113C = 20

/** Missiles.txt `mindblast center` (#576) CltParam1: waves fire while `elapsed < 10` (0, 3, 6, 9). */
export const MINDBLAST_CENTER_CLT_PARAM1_113C = 10

/** Missiles.txt `mindblast center` (#576) Range: lifetime in frames. */
export const MINDBLAST_CENTER_RANGE_113C = 10

/** Skills.txt #273 Mind Blast aurarangecalc = par7 = 4 sub-tiles (SkillCltDoFunc[8] 0x6FAF1290). */
export const MINDBLAST_VISUAL_RADIUS_113C = 4

/** 0x6fb78bd4..0x6fb78bde: `max(nAuraRange - 3, 2)`; returns `0` cleanly for non-finite inputs. */
export function curseVisualRadius113c(auraRangeSubtiles: number): number {
  if (!Number.isFinite(auraRangeSubtiles)) {
    return 0
  }
  return Math.max(Math.trunc(auraRangeSubtiles) - 3, 2)
}

/**
 * `D2Client.dll 0x6FB78C2F..0x6FB78C5D` (`SKILLS_CltDo30_Curse`):
 * Frees any prior light (`0x6FB55420`), unconditionally allocates a type-1 red light
 * (`0x6FB58C20`, `radius = 1`, `intensity = 255`, `R = 255, G = 0, B = 0`, no light-quality gate),
 * and sets target radius `min(nVisualRadius, 18)` (`0x6FB58BE0`, ignoring `<= 0` so radius stays `1`).
 */
export function createCurseCenterLight0x6FB78C49(visualRadius: number): {
  readonly radius: number
  readonly targetRadius: number
  readonly red: number
  readonly green: number
  readonly blue: number
} {
  const targetRadius = Number.isFinite(visualRadius)
    ? Math.min(Math.max(1, Math.trunc(visualRadius)), 18)
    : 1
  return { radius: 1, targetRadius, red: 255, green: 0, blue: 0 }
}

/** 0x6fb6bbb4..0x6fb6bbc9: wave on `elapsed < CltParam1 && elapsed % 3 == 0`. */
export function isCurseCenterWaveTick113c(
  elapsed: number,
  cltParam1: number = CURSECENTER_CLT_PARAM1_113C,
): boolean {
  return elapsed >= 0 && elapsed < cltParam1 && elapsed % 3 === 0
}

/** 0x6fb6bbcb..0x6fb6bbdf: per-wave scatter parameters derived from the visual radius. */
export function curseScatterParams113c(radius: number): { readonly chance: number; readonly step: number } {
  if (radius > 4) {
    return { chance: Math.trunc(radius / 2), step: 2 }
  }
  return { chance: radius, step: 1 }
}

/**
 * 0x6fb66d40 filled-disk scatter for one wave. Consumes the missile seed exactly like the original (one RAND per
 * in-disk grid point when `chance > 0`) and returns the sub-tile spawn points in creation order.
 */
export function computeCurseScatterPoints113c(
  centerX: number,
  centerY: number,
  radius: number,
  seed: D2Seed,
): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = []
  if (!(radius > 0)) return out
  const { chance, step } = curseScatterParams113c(radius)
  const r2 = radius * radius
  for (let dy = -radius; dy <= radius; dy += step) {
    for (let dx = -radius; dx <= radius; dx += step) {
      if (dx * dx + dy * dy > r2) continue
      if (chance > 0 && d2Rand(seed, chance) !== 0) continue
      out.push({ x: centerX + dx, y: centerY + dy })
    }
  }
  return out
}
