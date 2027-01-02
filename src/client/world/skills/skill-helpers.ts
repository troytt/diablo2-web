/**
 * Shared leaf constants, skill parameter accessors, unit flags, and corpse/cast helpers.
 */
import { D2COMMON_10160_PathUpdateDirection } from '../../../common/path/index.ts'
import { D2COMMON_10170_PathSetTargetPos } from '../../../common/path/path.ts'
import type { D2SeedStrc } from '../../../common/rng/d2-rng.ts'
import { getSkillOverlayRow113c } from '../../../common/skills/missiles-data.ts'
import { getSkillClientRow113c } from '../../../common/skills/skill-client-113c.ts'
import { dir64FromPoints } from '../../../common/units/direction.ts'
import { MONSTATS_113C_ROWS } from '../../../common/units/monstats-113c-data.ts'
import { MONSTATS2_OVERLAY_HEIGHT_BY_HCIDX } from '../../../common/units/monstats2-flags-data.ts'
import { hasMonStats2Flag, MONSTATS2_FLAGINDEX } from '../../../common/units/monstats2-flags.ts'
import { getMonsterKindByClassId } from '../../../common/units/monsters-data.ts'
import { type ClientUnit, type UnitCastState, UNITFLAG_TARGET_MASK_0x0E } from '../client-unit.ts'
import { d2OctagonalDistance0x6FDCF5E0 } from '../skill-active-states-113c.ts'
import {
  computeDiskScatterPoints0x6FAF1100,
  resolveExplicitTargetUnit0x6FB55F70,
  resolveSkillTargetCoordinates0x6FB51340,
} from '../skill-targeting-113c.ts'
import { isUnitDead0x6FB55440 } from '../state-funcs-113c.ts'
import type { ClientWorldInternal } from '../world-skill-state-tables.ts'

/** 1.13c Skills.txt rows with cltstfunc=19 (SKILLS_CltSt19 0x6FB78F50 -> 0x6FB78980): cltmissilec spawned at caster on cast start. */
export const CLT_ST19_MISSILE_C_113C: Readonly<Record<number, string>> = Object.freeze({
  67: 'bonecast', // Teeth
  84: 'bonecast', // Bone Spear
})

/**
 * `D2Client.dll 0x6FB785C0` (`SkillCltStFunc[18]`, all 13 curses):
 * Reads `Skills.txt cltmissilec` (`+0xEE`, `cursecast` #147) and calls `0x6FB515C0` -> `0x6FB60450`
 * (`dwFlags = 0x20`) aiming from caster toward the target `(tx, ty)` resolved by `0x6FB51340` when
 * both integer coordinates are non-zero (`0x6FB515E0..0x6FB515EA`). Always returns `true` for a valid skill row.
 */
export function spawnCurseCastCltSt18_0x6FB785C0(
  world: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  targetX: number,
  targetY: number,
  skillLevel: number,
): boolean {
  const row = getSkillClientRow113c(skillId)
  if (!row) return false
  if (row.cltMissileC === '') return true
  const aim = resolveSkillTargetCoordinates0x6FB51340(world, caster, targetX, targetY)
  if (Math.floor(aim.x) === 0 || Math.floor(aim.y) === 0) return true
  world.spawnMissileByKey(row.cltMissileC, caster.x, caster.y, aim.x, aim.y, {
    ownerType: caster.unitType,
    ownerId: caster.id,
    sourceSkillId: skillId,
    skillLevel: Math.max(0, skillLevel),
    missileCreateFlags: 0x20,
  })
  return true
}

/**
 * `D2Client.dll 0x6FB78F50` -> `0x6FB78980` (`SkillCltStFunc[19]`, `#67 Teeth` & `#84 Bone Spear`):
 * Resolves target `(tx, ty)` via `0x6FB51340`, computes `d = max(1, #10080(caster, tx, ty))`,
 * spawns `Skills.txt cltmissilec` (`bonecast` #218) at `(cx + trunc(2*dx/d), cy + trunc(2*dy/d))`
 * with `dwFlags = 3` and relative target vector `(5*dx, 5*dy)` (`0x6FB78AED..0x6FB78AFB`), then
 * writes missile direction via `#10192` + `#10425` (`0x6FB78B1F..0x6FB78B29`).
 */
export function spawnBoneCastOffset0x6FB78980(
  world: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  targetX: number,
  targetY: number,
  skillLevel: number,
): boolean {
  const row = getSkillClientRow113c(skillId)
  if (!row || row.cltMissileC === '') return false
  const aim = resolveSkillTargetCoordinates0x6FB51340(world, caster, targetX, targetY)
  const cx = Math.floor(caster.x)
  const cy = Math.floor(caster.y)
  const tx = Math.floor(aim.x)
  const ty = Math.floor(aim.y)
  const dx = (tx - cx) | 0
  const dy = (ty - cy) | 0
  const d = Math.max(1, d2OctagonalDistance0x6FDCF5E0(cx, cy, tx, ty))
  const spawnX = (cx + Math.trunc((2 * dx) / d)) | 0
  const spawnY = (cy + Math.trunc((2 * dy) / d)) | 0
  const dir = dir64FromPoints(cx, cy, tx, ty, caster.direction ?? 0) & 0x3f
  const m = world.spawnMissileByKey(row.cltMissileC, spawnX, spawnY, spawnX + 5 * dx, spawnY + 5 * dy, {
    ownerType: caster.unitType,
    ownerId: caster.id,
    sourceSkillId: skillId,
    skillLevel: Math.max(0, skillLevel),
    missileCreateFlags: 3,
    direction: dir,
  })
  return !m.aborted
}

/** 1.13c Skills.txt rows with cltdofunc=32 (SKILLS_CltDo32 0x6FB78FB0 -> 0x6FB78CE0): Corpse Explosion & NihlathakCorpseExplosion. */
export const CLT_DO32_CORPSE_EXPLOSION_113C: Readonly<
  Record<
    number,
    {
      readonly cltMissileA: string
      readonly cltMissileB: string
      readonly cltMissileC: string
    }
  >
> = Object.freeze({
  74: {
    cltMissileA: 'corpseexplosion',
    cltMissileB: 'explodingarrowexp',
    cltMissileC: 'redlightmissile',
  },
  351: {
    cltMissileA: 'corpseexplosion',
    cltMissileB: 'explodingarrowexp',
    cltMissileC: 'redlightmissile',
  },
})

/** Exact 13 v1.13c `States.txt` rows with `udead = 1` (`D2Common.#11157` `[sgptDataTables+0x150]`). */
export const STATE_UDEAD_113C: ReadonlySet<number> = new Set([
  1, // freeze
  63, // dopplezon
  96, // revive
  99, // redeemed
  104, // corpse_nodraw
  107, // shatter
  118, // corpse_noselect
  119, // shadowwarrior
  143, // attached
  154, // recycled
  172, // restinpeace
  173, // corpseexp
  184, // uberminion
])

export function hasUdeadState113c(unit: ClientUnit): boolean {
  for (const s of STATE_UDEAD_113C) {
    if (unit.states.has(s)) return true
  }
  return false
}

/**
 * 1.13c `D2Client.dll 0x6FB784A0` (`Revive` corpse validator for `SkillCltStFunc[24]` `0x6FB78620`):
 * Dead monster, no `States.txt udead=1` state (`STATE_UDEAD_113C`), not unique/champion/superunique/boss/primeevil,
 * `MonStats2.REVIVE` (bit 8) + `CORPSESEL` (bit 7), and `MonStats.Velocity !== 0` (`D2Common.#10444`).
 */
export function isValidReviveCorpse0x6FB784A0(corpse: ClientUnit | undefined): corpse is ClientUnit {
  if (!corpse || corpse.unitType !== 'monster') return false
  if (!isUnitDead0x6FB55440(corpse) && corpse.lifePct > 0) return false
  if (hasUdeadState113c(corpse)) {
    return false
  }
  if (
    corpse.isUnique ||
    corpse.isChampion ||
    corpse.isSuperUnique ||
    (corpse as ClientUnit & { readonly revivable?: boolean }).revivable === false
  ) {
    return false
  }
  const cid = corpse.classId
  if (!Number.isInteger(cid) || cid < 0 || cid >= MONSTATS_113C_ROWS.length) return false
  const kind = getMonsterKindByClassId(cid)
  if (kind?.isBoss || kind?.isPrimeEvil) return false
  if (!hasMonStats2Flag(cid, MONSTATS2_FLAGINDEX.REVIVE)) return false
  if (!hasMonStats2Flag(cid, MONSTATS2_FLAGINDEX.CORPSESEL)) return false
  if ((MONSTATS_113C_ROWS[cid]?.velocity ?? 0) === 0) return false
  return true
}

/**
 * 1.13c `SkillCltStFunc[24]` (`0x6FB78620`, `#95 Revive`):
 * Switches strictly on `MonStats2.nOverlayHeight` (`+0x0C`): `1 -> 'revivesmall'`, `3 -> 'revivelarge'`,
 * else `'revivemedium'`, spawning it at CAST START anchored to the validated corpse.
 */
export function spawnReviveMissile0x6FB78620(
  world: ClientWorldInternal,
  caster: ClientUnit,
  corpse: ClientUnit,
  skillLevel: number,
): ClientUnit {
  const ovHeight = MONSTATS2_OVERLAY_HEIGHT_BY_HCIDX[corpse.classId] ?? 2
  const reviveMissileKey =
    ovHeight === 1 ? 'revivesmall' : ovHeight === 3 ? 'revivelarge' : 'revivemedium'
  const m = world.spawnMissileByKey(reviveMissileKey, corpse.x, corpse.y, corpse.x, corpse.y, {
    ownerType: caster.unitType,
    ownerId: caster.id,
    sourceSkillId: 95,
    skillLevel: Math.max(1, skillLevel),
  })
  m.vx = 0
  m.vy = 0
  return m
}

export function findFreePlacementCell113c(
  world: ClientWorldInternal,
  originX: number,
  originY: number,
): { readonly x: number; readonly y: number } {
  const bx = Math.floor(originX)
  const by = Math.floor(originY)
  if (!world.isSubTileBlocked(bx, by)) {
    return { x: originX, y: originY }
  }
  for (let r = 1; r <= 4; r++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue
        if (!world.isSubTileBlocked(bx + dx, by + dy)) {
          return { x: bx + dx, y: by + dy }
        }
      }
    }
  }
  return { x: originX, y: originY }
}

/**
 * Sequence frames of the two Double Throw (`#140`) throw events (`BASQ` sequence 8 = {TH, TH}): the first lies
 * at or before frame 5, the second after it — the threshold `D2Common.#10641` (`0x6FD81C84` `cmp eax, 5`) uses
 * to switch from the composit weapon to the other hand.
 */
export const DOUBLE_THROW_EVENT_FRAMES_113C: readonly [number, number] = [3, 8]

/** Skills.txt cltdofunc-25 rows whose client handler also applies warcry states / cast overlays (section 8). */
export const CLTDO25_WARCRY_SKILLS: ReadonlySet<number> = new Set([130, 138, 146, 149, 154, 155])

/**
 * `D2Common.#10739` (`0x6FD852F0`, `bSetDirImmediately = 0`): smooth turn toward `(targetX, targetY)`,
 * syncing `NpcMotionUnit.pDynamicPath` via `D2COMMON_10160_PathUpdateDirection` for monsters.
 */
export function faceUnitToward0x6FD852F0(
  world: ClientWorldInternal,
  unit: ClientUnit,
  targetX: number,
  targetY: number,
): void {
  unit.faceToward(targetX, targetY, false)
  if (unit.unitType === 'monster') {
    const npcUnit = world.npcMotion?.getUnit(unit.id)
    if (npcUnit?.pDynamicPath) {
      D2COMMON_10160_PathUpdateDirection(npcUnit.pDynamicPath, unit.targetDirection)
    }
  }
}

/**
 * `D2Common.#10286` (`0x6FD849D0` ≡ `D2COMMON_10170_PathSetTargetPos`): writes `(x, y)` into the unit's
 * path target coordinates and clears `pTargetUnit` (`[pPath+0x58] = NULL`).
 */
export function setUnitPathTargetPos0x6FD849D0(
  world: ClientWorldInternal,
  unit: ClientUnit,
  x: number,
  y: number,
): void {
  const ix = x | 0
  const iy = y | 0
  unit.targetX = ix
  unit.targetY = iy
  unit.targetUnit = undefined
  if (unit.unitType === 'monster') {
    const npcUnit = world.npcMotion?.getUnit(unit.id)
    if (npcUnit?.pDynamicPath) {
      D2COMMON_10170_PathSetTargetPos(npcUnit.pDynamicPath, ix, iy)
    }
  }
}

export function readSkillParam1_113c(caster: ClientUnit, skillId: number): number {
  if (caster.castState?.skillId === skillId && caster.castState.skillParam1 !== undefined) {
    return caster.castState.skillParam1
  }
  return caster.usedSkillParams?.skillId === skillId ? caster.usedSkillParams.param1 : 0
}

export function writeSkillParam1_113c(caster: ClientUnit, skillId: number, val: number): void {
  const cs = caster.castState?.skillId === skillId ? caster.castState : undefined
  if (cs) cs.skillParam1 = val
  const used = caster.usedSkillParams?.skillId === skillId ? caster.usedSkillParams : undefined
  caster.usedSkillParams = used
    ? {
        skillId,
        param1: val,
        param2: used.param2,
        ...(used.param3 !== undefined ? { param3: used.param3 } : {}),
        ...(used.param4 !== undefined ? { param4: used.param4 } : {}),
      }
    : { skillId, param1: val, param2: 0 }
}

export function readSkillParams12_113c(
  caster: ClientUnit,
  skillId: number,
): { readonly param1: number; readonly param2: number } {
  const cs = caster.castState?.skillId === skillId ? caster.castState : undefined
  const used = caster.usedSkillParams?.skillId === skillId ? caster.usedSkillParams : undefined
  return {
    param1: cs?.skillParam1 ?? used?.param1 ?? 0,
    param2: cs?.skillParam2 ?? used?.param2 ?? 0,
  }
}

export interface SkillParams1234_113c {
  readonly param1: number
  readonly param2: number
  readonly param3?: number | undefined
  readonly param4?: number | undefined
}

export function writeSkillParams1234_113c(
  caster: ClientUnit,
  skillId: number,
  params: SkillParams1234_113c,
): void {
  const prev = caster.usedSkillParams?.skillId === skillId ? caster.usedSkillParams : undefined
  const param3 = params.param3 !== undefined ? params.param3 : prev?.param3
  const param4 = params.param4 !== undefined ? params.param4 : prev?.param4
  caster.usedSkillParams = {
    skillId,
    param1: params.param1 | 0,
    param2: params.param2 | 0,
    ...(param3 !== undefined ? { param3: param3 | 0 } : {}),
    ...(param4 !== undefined ? { param4: param4 | 0 } : {}),
  }
  const cs = caster.castState?.skillId === skillId ? caster.castState : undefined
  if (cs) {
    cs.skillParam1 = params.param1 | 0
    cs.skillParam2 = params.param2 | 0
    if (param3 !== undefined) cs.skillParam3 = param3 | 0
    if (param4 !== undefined) cs.skillParam4 = param4 | 0
  }
}

export function readSkillParams1234_113c(caster: ClientUnit, skillId: number): SkillParams1234_113c {
  const cs = caster.castState?.skillId === skillId ? caster.castState : undefined
  const used = caster.usedSkillParams?.skillId === skillId ? caster.usedSkillParams : undefined
  return {
    param1: cs?.skillParam1 ?? used?.param1 ?? 0,
    param2: cs?.skillParam2 ?? used?.param2 ?? 0,
    param3: cs?.skillParam3 ?? used?.param3,
    param4: cs?.skillParam4 ?? used?.param4,
  }
}

/**
 * Sets or clears `D2Unit.dwFlags` (`+0xC4`) targetability bits `0x0E`
 * (`UNITFLAG_TARGETABLE | UNITFLAG_CANBEATTACKED | UNITFLAG_ISVALIDTARGET`):
 * `CltSt[32]` (`0x6FB07200`), `CltSt[33]` (`0x6FB06BB0`), `CltSt[37]` (`0x6FB069C0`), `CltSt[38]` (`0x6FB069A0`).
 * Never touches `ClientUnit.flags` on monsters (which stores `pMonsterData->fTypeFlag`).
 */
export function setUnitTargetFlags0x0E113c(
  world: ClientWorldInternal,
  unit: ClientUnit | undefined,
  enabled: boolean,
): void {
  if (!unit) return
  unit.unitTargetFlags = enabled ? UNITFLAG_TARGET_MASK_0x0E : 0
  unit.selectableCleared = !enabled
  if (unit.unitType === 'monster') {
    const npcUnit = world.npcMotion?.getUnit(unit.id)
    if (npcUnit) {
      npcUnit.dwFlags = enabled
        ? (npcUnit.dwFlags | UNITFLAG_TARGET_MASK_0x0E) >>> 0
        : (npcUnit.dwFlags & ~UNITFLAG_TARGET_MASK_0x0E) >>> 0
    }
  } else if (unit.unitType === 'player') {
    unit.flags = enabled
      ? (unit.flags | UNITFLAG_TARGET_MASK_0x0E) >>> 0
      : (unit.flags & ~UNITFLAG_TARGET_MASK_0x0E) >>> 0
  } else if (unit.unitType === 'object' && unit.objectUnitFlags !== undefined) {
    unit.objectUnitFlags = enabled
      ? (unit.objectUnitFlags | UNITFLAG_TARGET_MASK_0x0E) >>> 0
      : (unit.objectUnitFlags & ~UNITFLAG_TARGET_MASK_0x0E) >>> 0
  }
}

/**
 * Updates `D2Unit.dwFlags` (`+0xC4`) bit masks on `unit`: clears `clearMask`, then ORs `setMask`.
 * On monsters, `ClientUnit.flags` stores `pMonsterData->fTypeFlag` (where `0x02` is `SuperUnique`
 * and `0x40` maps to `Ghostly` `MonUMod 36` on Champions), so monster writes route to
 * `NpcMotionUnit.dwFlags` without touching `unit.flags`.
 */
export function updateUnitDwFlags113c(
  world: ClientWorldInternal,
  unit: ClientUnit,
  clearMask: number,
  setMask: number,
): void {
  if (unit.unitType === 'monster') {
    const npcUnit = world.npcMotion?.getUnit(unit.id)
    if (npcUnit) {
      npcUnit.dwFlags = ((npcUnit.dwFlags & ~clearMask) | setMask) >>> 0
    }
    return
  }
  unit.flags = ((unit.flags & ~clearMask) | setMask) >>> 0
}

/** Sets `D2Unit.dwFlags` (`+0xC4`) bit `0x40` (`UNITFLAG_SKSRVDOFUNC`) on `caster`. */
export function setUnitSkSrvDoFuncFlag0x40_113c(
  world: ClientWorldInternal,
  caster: ClientUnit,
): void {
  updateUnitDwFlags113c(world, caster, 0, 0x40)
}

/** Clears `D2Unit.dwFlags` (`+0xC4`) bit `0x40` (`UNITFLAG_SKSRVDOFUNC`) on `unit`. */
export function clearUnitSkSrvDoFuncFlag0x40_113c(
  world: ClientWorldInternal,
  unit: ClientUnit,
): void {
  updateUnitDwFlags113c(world, unit, 0x40, 0)
}

/** Reads `D2Unit.dwFlags` (`+0xC4`) bit `0x40` (`UNITFLAG_SKSRVDOFUNC`) on `unit`. */
export function hasUnitSkSrvDoFuncFlag0x40_113c(
  world: ClientWorldInternal,
  unit: ClientUnit,
): boolean {
  if (unit.unitType === 'monster') {
    const npcUnit = world.npcMotion?.getUnit(unit.id)
    return npcUnit !== undefined && (npcUnit.dwFlags & 0x40) !== 0
  }
  return (unit.flags & 0x40) !== 0
}

/**
 * `D2Common.#10542` (`UNITS_SetSeqFrame`, `0x6FD7F0C0`):
 * `unit->dwSeqFrame = (unit->dwSeqFrame & 0xff) + (frame << 8)` (preserves fractional low byte).
 */
export function setUnitSeqFrame0x6FD7F0C0(unit: ClientUnit, frame: number): void {
  if (!unit.castState) return
  const shifted = (frame | 0) << 8
  const base = unit.castState.dwSeqFrame ?? 0
  unit.castState.dwSeqFrame = ((base & 0xff) + shifted) | 0
}

/**
 * 1.13c `D2Client.dll 0x6FAF1100` (called by `SkillCltDoFunc[9]` `0x6FAF1780` with `edx = targetX`):
 * Initializes a local `D2SeedStrc` with `D2Common.#10614(seed, Math.floor(targetX))` (never advancing `unitSeed`),
 * runs `nRange^2` trials of `nRange - RAND(2 * nRange)`, keeps `dx^2 + dy^2 <= nRange^2`, and filters each
 * candidate via `hasRoomAt` (`0x6FAB1400`) when supplied. (Legacy export name preserved; delegates to
 * `computeDiskScatterPoints0x6FAF1100`.)
 */
export function computeSrvDo039ScatterPoints113c(
  targetX: number,
  targetY: number,
  nRange: number,
  _unitSeed?: D2SeedStrc,
  hasRoomAt?: (x: number, y: number) => boolean,
): { x: number; y: number }[] {
  return computeDiskScatterPoints0x6FAF1100(targetX, targetY, nRange, hasRoomAt)
}

/**
 * One martial-arts release tier (`SkillCltDoFunc[9/10/11/14/15/83]`):
 * - `#259 Fists of Fire`: tier 2 `fistsoffireexplode` (r=4) & tier 3 `fistsoffirefirewall` (r=4) via `0x6FAF1100` disk scatter (`CltDo9 0x6FAF1780`).
 * - `#269 Claws of Thunder`: tier 2 `CltDo10` (`0x6FAF07C0`) requires explicit `target`, 64-way `clawsofthundernova` ring centered on `target`;
 *   tier 3 `CltDo11` (`0x6FAF1690` -> `0x6FAF1000`) requires explicit `target`, 16 `clawsofthunderbolt` on radius-30 table with `0x6FAF0130` (`PATHTYPE_CHARGEDBOLT` clamped to 77) & `#10637(1)`.
 * - `#274 Blades of Ice`: tier 2 `bladesoficeexplode` (r=6) & tier 3 `bladesoficecubes` (r=3) via `0x6FAF1100` disk scatter (`CltDo9 0x6FAF1780`).
 * - `#280 Royal Strike`: tier 1 `CltDo14` (`0x6FAF0880`) `royalstrikemeteorcenter`;
 *   tier 2 `CltDo83` (`0x6FAF15A0` -> `0x6FAF0F00`) requires explicit `target`, 7 `royalstrikechainlightning` on radius-30 table with `0x6FAF0200` sinuous path & `#10637(7)`;
 *   tier 3 `CltDo15` (`0x6FAF14F0` -> `0x6FAF0DF0`) 16 `royalstrikechaosice` with `targetX`-seeded random offsets, `#10637=RAND32`, `#10019=(u16(dy)<<16)|u16(dx)`.
 */
export function refreshChannelCltSt15Or8_113c(
  world: ClientWorldInternal,
  unit: ClientUnit,
  castState: UnitCastState,
  skillId: number,
  isSelf: boolean,
  spawnVisuals: boolean,
): void {
  const cltRow = getSkillClientRow113c(skillId)
  if (!cltRow || (cltRow.cltStFunc !== 15 && cltRow.cltStFunc !== 8)) return
  const skillOverlayRow = getSkillOverlayRow113c(skillId)
  const wasInfernoActive = unit.states.has(12)
  if (!wasInfernoActive) {
    if (spawnVisuals) {
      if (skillOverlayRow && skillOverlayRow.prgOverlay !== '') {
        world.attachUnitOverlay(unit, skillOverlayRow.prgOverlay, false)
      }
      if (cltRow.prgSound > 0) {
        world.pushSoundRequest({ soundId: cltRow.prgSound, skillId, local: isSelf })
      }
    }
    unit.states.add(12)
    if (isSelf) world._self.states.add(12)
    unit.infernoStateUntilTick = world.frameCount + (cltRow.cltStFunc === 8 ? 20 : 21)
    if (cltRow.cltStFunc === 8) {
      unit.bladeFuryCooldownParam1 = 0
      castState.skillParam1 = 0
    }
  } else {
    castState.dwFrame = (cltRow.cltStFunc === 8 ? 11 : 8) << 8
    castState.dwFrameRemain = cltRow.cltStFunc === 8 ? 0x800 : 0x500
    unit.infernoStateUntilTick = world.frameCount + 7
  }
}

export function resolveCorpseForCltSt113c(
  world: ClientWorldInternal,
  caster: ClientUnit,
  targetX?: number,
  targetY?: number,
): ClientUnit | undefined {
  if (caster.targetUnit !== undefined) {
    return resolveExplicitTargetUnit0x6FB55F70(world, caster)
  }
  if (targetX === undefined || targetY === undefined) return undefined
  let best: ClientUnit | undefined
  let bestDistSq = 16 // 4 subtiles
  for (const m of world._monsters.values()) {
    if (!isUnitDead0x6FB55440(m) && m.lifePct > 0) continue
    const dSq = (m.x - targetX) ** 2 + (m.y - targetY) ** 2
    if (dSq <= bestDistSq) {
      bestDistSq = dSq
      best = m
    }
  }
  return best
}
