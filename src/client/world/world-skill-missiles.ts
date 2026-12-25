/**
 * Client-side Skill Missiles, Overlays, Cast Spawners, and Audio Dispatchers (`src/client/world/world-skill-missiles.ts`).
 */

import { createZeroTraj3d113c, setTraj3dPosition113c, stepTraj3dZ } from './quest-fx-horadric-113c.ts'
import { LOB_DEFAULT_AZ, lobFrames, lobTraj3d } from './missile-lob-113c.ts'
import {
  convertMonsterSoundMode113c,
  isUnshippedMonsterSoundId113c,
  resolveUnitMonSoundRow113c,
  type MonSoundRow113c,
} from '../../common/audio/mon-sounds-113c.ts'
import {
  getMissileSoundEntry113c,
  getSkillSoundEntry113c,
  normalizePlayerClassCode113c,
} from '../../common/audio/skill-sounds-113c.ts'
import { ISO_GROUND_ASPECT_RATIO } from '../../common/data/blizzard-table.js'
import { computeDiminishingReturns } from '../../common/data/calc-ast.ts'
import { SKILLS_BY_ID } from '../../common/data/skills-catalog.ts'
import { CANONICAL_CHARSTATS, CHARACTER_CLASS_CODES } from '../../common/units/classes.ts'
import { resolveEffectiveUnitGfx113c } from '../../common/units/unit-transform-mode-113c.ts'
import { getMonsterSpawnInfo113c } from '../../common/units/mon-spawn-info-113c.ts'
import {
  getMonsterInfernoAnim0x6FB06DA0,
  getMonsterMountOffsetS70x6FB1A6B0,
} from '../../common/units/mon-skill-client-data-113c.ts'
import { collisionGetFreeCoordinates, isBlockedWithUnitSize } from '../../common/world/act-spawn-location.ts'
import {
  D2COMMON_10170_PathSetTargetPos,
  D2COMMON_10190_PATH_SetDistance,
  PATH_AllocDynamicPath,
  PATH_GetVelocity,
  PATH_RecacheRoomIfNeeded,
  PATH_AddCollisionFootprintForUnit,
  PATH_RemoveCollisionFootprintForUnit,
  PATH_SetFootprintCollisionMask,
  PATH_SetMoveTestCollisionMask,
  PATH_SetPrecisionX,
  PATH_SetPrecisionY,
  PATH_SetStepNum,
  PATH_SetUnitDeadCollision,
  PATH_SetVelocity,
  PATH_UpdateClientCoords,
} from '../../common/path/path.ts'
import {
  UNIT_MONSTER,
  UNIT_PLAYER,
  type PathCollisionGrid,
  type PathRoom,
  type PathUnit,
} from '../../common/path/types.ts'
import {
  D2COMMON_10160_PathUpdateDirection,
  D2COMMON_10212_PATH_SetMoveFlags,
  D2Common_10142,
  D2Common_10153,
  D2Common_10231,
  PATH_ComputePathBlessedHammer_6FDB6920,
  PATH_ComputePathChargedBolt_6FDB6AA0,
  PATH_GetNumberOfPathPoints,
  PATH_SetNewDistance,
  PATH_SetTargetUnit,
  PATH_SetType,
  buildAdjacentRoomLists,
  getMonsterModeBaseAnimSpeed256,
  getMonsterModeBaseFrameCount113c,
  getMonsterSequenceSteps113c,
  resolveMonsterSequenceFrame113c,
  resolveMonsterSkillAnimMode113c,
} from '../../common/path/index.ts'
import { doesNpcModeMove113c } from '../motion/npc-motion.ts'
import {
  SEED_InitLowSeed,
  SEED_InitSeed,
  SEED_RollLimitedRandomNumber,
  SEED_RollRandomNumber,
  type D2SeedStrc,
} from '../../common/rng/d2-rng.ts'
import {
  CANONICAL_113C_MISSILES,
  getMissileTxtData,
  getOverlayTxtData,
  getSkillCastOverlay,
  getSkillOverlayRow113c,
  resolveRuntimeOverlayTxtData,
} from '../../common/skills/missiles-data.ts'
import {
  CLTDO25_RING_X_113C,
  CLTDO25_RING_Y_113C,
  cltDo25RingEntries113c,
  cltDo25Velocity113c,
  getCltDo25Skill113c,
  missileTxtVelocity113c,
} from '../../common/skills/cltdo25-ring-113c.ts'
import {
  PLAYER_SEQUENCES_113C,
  getSkillAnimModes,
  resolveSkillSequenceFrame,
} from '../../common/skills/skill-anim-modes.ts'
import {
  getAttackWeaponInfo,
  isInMeleeRange113c,
  resolveMissileNameById113c,
} from '../../common/skills/weapon-combat-meta.ts'
import {
  isItemTypeThrowable0x6FD74C30,
  isThrowingPotionType0x6FD730F0,
  itemIsType0x6FD74430,
  readItemStat113c,
  resolveItemMissileTypeId0x6FD72F50,
} from '../../common/items/active-weapon-113c.ts'
import { isSkillAllowedInTown } from '../../common/skills/skills-meta.ts'
import {
  computeActionFrameTicks,
  computeOneShotDurationMs,
  computeSequenceDurationMs,
  getCharAnimClip113c,
  resolveEquippedWeaponClass,
} from '../../common/units/char-anim-speed.ts'
import { dir64FromPoints } from '../../common/units/direction.ts'
import { unitTypeFromId, unitTypeToId } from '../../netproto/index.ts'
import { isTownNpcHcIdx } from '../../common/units/npc-table.ts'
import {
  MONSTATS2_FLAGINDEX,
  canMonsterClassBeCursed113c,
  computeOverlayYOffset113c,
  hasMonStats2Flag,
} from '../../common/units/monstats2-flags.ts'
import { MONSTATS2_OVERLAY_HEIGHT_BY_HCIDX } from '../../common/units/monstats2-flags-data.ts'
import { getMonsterKindByClassId } from '../../common/units/monsters-data.ts'
import { getMonsterSizeXByHcIdx } from '../../common/units/monster-mapping.ts'
import {
  PLAYER_SOUND_TABLE_0x6FBA7694,
  resolve0x2CPlaySound113c,
  resolveBlockSoundId113c,
  resolveHitClassSoundIds113c,
  type WorldSoundRequest,
} from '../audio/d2gs-play-sound-113c.ts'
import {
  computeFootstepDebounceTicks113c,
  computeFootstepVolume113c,
  decodeDt1TileFootstepMaterial0x6FAD1E80,
  isFootstepStepFrame113c,
  isMonsterFootstepMode113c,
  isMonsterNeutralSoundMode113c,
  isPlayerFootstepMode113c,
  resolveFootstepSoundId113c,
  resolvePlayerFootstepSoundId113c,
  resolveSndUnitIdentity113c,
} from '../audio/footstep-113c.ts'
import { OVERLAY_TXT_ROWS } from '../render/overlay-txt-rows.ts'
import { STATE_OVERLAYS } from '../render/overlays-meta.ts'
import { reportMissingArt } from '../../client/scene/missing-art.ts'
import { removeUnitOverlay113c, syncBoneArmorOverlays113c } from './bone-armor-overlays-113c.ts'
import { applyClientMonsterInitOverlays113c } from './monster-overlays-113c.ts'
import {
  catapultBallTraj3d,
  getMonsterChainDirection0x6FD6A330,
} from './boss-death-cltdo-113c.ts'
import {
  ClientUnit,
  UNITFLAG_TARGET_MASK_0x0E,
  isUnitTargetableCleared113c,
  type ClientUnitOverlay,
  type UnitCastState,
} from './client-unit.ts'
import { isAlliedCombatMonster113c } from './world-missile-stepper.ts'
import { TRAJ_FIXED_SHIFT } from './quest-fx-horadric-113c.ts'
import {
  CURSECENTER_RANGE_113C,
  MINDBLAST_CENTER_RANGE_113C,
  MINDBLAST_VISUAL_RADIUS_113C,
  createCurseCenterLight0x6FB78C49,
  curseVisualRadius113c,
  tickCurseCenter113c,
} from './curse-center-113c.ts'
import { playStateCastOverlay113c } from './state-cast-overlay-113c.ts'
import { stateOnSoundRequest113c } from './state-on-sound-113c.ts'
import {
  BLAZE_STATE_ID_113C,
  ENCHANT_STATE_ID_113C,
  STUNNED_STATE_ID_113C,
  addPredictedTimedState113c,
  arcticBlastRangeFrames113c,
  blazeStateDurationFrames113c,
  infernoFlameRangeFrames113c,
  warCryStunFrames113c,
} from './state-ids-113c.ts'
import { calculatePierceStats } from '../../common/skills/amazon-passive.ts'
import { getSkillClientRow113c } from '../../common/skills/skill-client-113c.ts'
import { isTownLevel } from '../../common/world/scene-population.ts'
import { resolvePlayerHitClassIndex113c, stSoundDelayFrames113c } from '../../common/audio/hit-class-sound-113c.ts'
import { MONSTATS_113C_ROWS } from '../../common/units/monstats-113c-data.ts'
import type { UnitType } from '../../netproto/index.ts'
import {
  CLT_RING16_DX_113C,
  CLT_RING16_DY_113C,
  POISONEXPLOSIONCLOUD_113C,
  computeCltDo17FanAimPoints113c,
  poisonExplosionCloudOffsets113c,
  ringMissileSpeedSubTilesPerTick113c,
} from './nec-poison-bone-113c.ts'
import { chainLightningHits113c, lightningStrikeHits113c } from './chain-lightning-clthit16-113c.ts'
import { fogCos, fogSin } from '../weather/fog-sin-table.ts'
import { areClientUnitsHostile0x6FB562A0, isUnitDead0x6FB55440, spawnBloodParticles0x6FAFC500 } from './state-funcs-113c.ts'
import { d2OctagonalDistance0x6FDCF5E0 } from './skill-active-states-113c.ts'
import {
  MARTIAL_RING64_DX_113C,
  MARTIAL_RING64_DY_113C,
  checkMissileSpawnCollision0x6FB51410,
  checkPlayerAmmo0x6FB50A30,
  checkPlayerAttackWeapon0x6FB50EA0,
  checkPlayerThrowStart0x6FB50E70,
  checkSkillLineOfSight0x6FB51D2E,
  checkStationarySpawnRange0x6FB51540,
  computeCltDo09DiskScatter0x6FAF1100,
  computeDiskScatterPoints0x6FAF1100,
  computeSinuousPath0x6FAF0200,
  computeStrafeRollbackIntervalTicks113c,
  facingFallbackCoordinates0x6FB50B30,
  findNextTargetByGuid0x6FB51A50,
  initMultiSwingStart113c,
  initStrafeStart0x6FAC5500,
  isUnitInMeleeRange0x6FD826C0,
  isValidIronGolemItem0x6FB782A0,
  matchesUnitFilter0x6FB51620,
  resolveActivePlayerWeapon0x6FD81B90,
  resolveBowArrowModifier0x6FDA0D40,
  resolveExplicitTargetUnit0x6FB55F70,
  resolveOwnerBaseSkillLevel113c,
  resolveSkillTargetCoordinates0x6FB51340,
  skillTargetOrFacing0x6FB51340,
  resolveWeaponSwingSoundId0x6FAD2280,
  runMultiSwingDoStep113c,
  spawnScatteredDiagonalMissiles0x6FB52380,
} from './skill-targeting-113c.ts'
import {
  ALL_CURSE_TARGET_OVERLAY_SET,
  ALL_PALADIN_AURA_STATES,
  ALL_TYPE1_CURSE_STATES,
  CROSSBOW_ITEM_CODES,
  CURSE_CLT_MISSILE_A,
  CURSE_SKILL_STATES,
  CURSE_TARGET_OVERLAYS,
  LINEAR_SKILL_MISSILES,
  OVERLAY_INDICES_NOT_REPLACED,
  PALADIN_AURA_SKILL_STATES,
  SELF_BUFF_SKILL_STATES,
  SKILL_CLT_MISSILE_AB_113C,
  getCurseRadiusSubtiles113c,
  getMonsterModeMissile113c,
  type ClientWorldInternal,
  type SpawnMissileOptions,
} from './world-skill-state-tables.ts'

/** 1.13c Skills.txt rows with cltstfunc=19 (SKILLS_CltSt19 0x6FB78F50 -> 0x6FB78980): cltmissilec spawned at caster on cast start. */
const CLT_ST19_MISSILE_C_113C: Readonly<Record<number, string>> = Object.freeze({
  67: 'bonecast', // Teeth
  84: 'bonecast', // Bone Spear
})

/**
 * `D2Client.dll 0x6FB785C0` (`SkillCltStFunc[18]`, all 13 curses):
 * Reads `Skills.txt cltmissilec` (`+0xEE`, `cursecast` #147) and calls `0x6FB515C0` -> `0x6FB60450`
 * (`dwFlags = 0x20`) aiming from caster toward the target `(tx, ty)` resolved by `0x6FB51340` when
 * both integer coordinates are non-zero (`0x6FB515E0..0x6FB515EA`). Always returns `true` for a valid skill row.
 */
function spawnCurseCastCltSt18_0x6FB785C0(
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
function spawnBoneCastOffset0x6FB78980(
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
const CLT_DO32_CORPSE_EXPLOSION_113C: Readonly<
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

export function pushSoundRequestImpl(this: ClientWorldInternal, req: WorldSoundRequest): void {
  if (req.soundId !== undefined && isUnshippedMonsterSoundId113c(req.soundId)) {
    return
  }
  const clean: Record<string, unknown> = {}
  if (req.kind !== undefined) clean.kind = req.kind
  if (req.soundId !== undefined) clean.soundId = req.soundId
  if (req.speechSoundId !== undefined) clean.speechSoundId = req.speechSoundId
  if (req.stingerSoundId !== undefined) {
    clean.stingerSoundId = req.stingerSoundId
  } else if (req.soundId !== undefined && req.soundId >= 4685 && req.soundId <= 4698) {
    clean.stingerSoundId = req.soundId
  }
  if (req.eventCode !== undefined) clean.eventCode = req.eventCode
  if (req.skillId !== undefined) clean.skillId = req.skillId
  if (req.charclass !== undefined) clean.charclass = req.charclass
  if (req.flag !== undefined) clean.flag = req.flag
  if (req.weaponSoundId !== undefined) clean.weaponSoundId = req.weaponSoundId
  if (req.missileId !== undefined) clean.missileId = req.missileId
  if (req.entityId !== undefined) clean.entityId = req.entityId
  if (req.prog !== undefined) clean.prog = req.prog
  if (req.local !== undefined) clean.local = req.local
  if (req.unitId !== undefined) clean.unitId = req.unitId
  if (req.unitType !== undefined) clean.unitType = req.unitType
  if (req.classId !== undefined) clean.classId = req.classId
  if (req.unit !== undefined) {
    const uType = req.unit.unitType
    const uId = req.unit.id
    const isLocalPlayer =
      req.unit.isLocalPlayer ??
      (uType === 'player' && (uId === this.selfId || this.selfId === 0))
    const unitObj = this.getUnit(uType, uId)
    const resolvedX =
      req.unit.x ??
      req.x ??
      (unitObj ? unitObj.x : isLocalPlayer ? this._self.x : 0)
    const resolvedY =
      req.unit.y ??
      req.y ??
      (unitObj ? unitObj.y : isLocalPlayer ? this._self.y : 0)
    clean.unit = {
      unitType: uType,
      id: uId,
      x: resolvedX,
      y: resolvedY,
      ...(isLocalPlayer ? { isLocalPlayer: true } : {}),
    }
    clean.x = req.x ?? resolvedX
    clean.y = req.y ?? resolvedY
  } else {
    if (req.x !== undefined) clean.x = req.x
    if (req.y !== undefined) clean.y = req.y
  }
  if (req.delayTicks !== undefined) clean.delayTicks = req.delayTicks
  if (req.stingerDelayTicks !== undefined) clean.stingerDelayTicks = req.stingerDelayTicks
  if (req.stingerDurationTicks !== undefined) clean.stingerDurationTicks = req.stingerDurationTicks
  if (req.muteBgmDurationTicks !== undefined) clean.muteBgmDurationTicks = req.muteBgmDurationTicks
  if (req.resumeBlock !== undefined) clean.resumeBlock = req.resumeBlock
  if (req.deferTowerSpeech !== undefined) clean.deferTowerSpeech = req.deferTowerSpeech
  if (req.a2 !== undefined) clean.a2 = req.a2
  if (req.cjkSubtitleCode !== undefined) clean.cjkSubtitleCode = req.cjkSubtitleCode
  if (req.doSoundId !== undefined) clean.doSoundId = req.doSoundId
  if (req.forceStop !== undefined) clean.forceStop = req.forceStop
  if (req.volume !== undefined) clean.volume = req.volume
  if (req.volumeOverride !== undefined) clean.volumeOverride = req.volumeOverride
  const queue: WorldSoundRequest[] = this._soundRequests
  const entityId = req.entityId
  if (req.kind === 'missile-tick' && entityId !== undefined) {
    // A travel-sound position update supersedes the previous one for the same missile (#991): keep one per id
    // so a crowd of looping missiles (Andariel's death fire) cannot flood the queue.
    const prev = queue.findIndex(q => q.kind === 'missile-tick' && q.entityId === entityId)
    if (prev >= 0) {
      queue[prev] = clean as unknown as WorldSoundRequest
      return
    }
  }
  if (req.kind === 'unit-loop-start' && req.soundId !== undefined) {
    const cleanUnit = clean.unit as { readonly unitType?: string; readonly id?: number } | undefined
    for (let i = queue.length - 1; i >= 0; i--) {
      const q = queue[i]!
      const sameUnitOrLocal =
        cleanUnit !== undefined
          ? q.unit?.unitType === cleanUnit.unitType && q.unit?.id === cleanUnit.id
          : q.unit === undefined && Boolean(q.local) === Boolean(clean.local)
      if (!sameUnitOrLocal) continue
      if (
        (q.kind === 'unit-sound-stop' && q.soundId === req.soundId) ||
        q.kind === 'unit-loop-stop'
      ) {
        break
      }
      if (q.kind === 'unit-loop-start' && q.soundId === req.soundId) {
        queue[i] = clean as unknown as WorldSoundRequest
        return
      }
    }
  }
  if (entityId !== undefined) {
    const tracked = this._soundMissileIds as Set<number> | undefined
    if (req.kind === 'missile-spawn') tracked?.add(entityId)
    else if (req.kind === 'missile-destroy') tracked?.delete(entityId)
  }
  if (req.unit !== undefined && req.unit.unitType === 'object') {
    const trackedObjects = this._soundLoopObjectIds as Set<number> | undefined
    if (req.kind === 'unit-loop-start') trackedObjects?.add(req.unit.id)
    else if (req.kind === 'unit-loop-stop') trackedObjects?.delete(req.unit.id)
  }
  queue.push(clean as unknown as WorldSoundRequest)
  while (queue.length > WORLD_SOUND_QUEUE_CAP) {
    // Evict the oldest droppable request. Lifecycle requests (missile-destroy stops a looping travel sound,
    // speech-stop / npc-cancel stop speech) are never dropped, or the sound they stop would play forever (#991).
    const victim = queue.findIndex(q => !isLifecycleSoundRequest(q))
    if (victim < 0) break
    queue.splice(victim, 1)
  }
}

/** Soft cap of the per-frame world sound queue (droppable requests only). */
export const WORLD_SOUND_QUEUE_CAP = 64

/** Requests that stop a running sound; dropping them leaks the sound (e.g. a looping travel or object sound). */
export function isLifecycleSoundRequest(req: WorldSoundRequest): boolean {
  return (
    req.kind === 'missile-destroy' ||
    req.kind === 'unit-loop-stop' ||
    req.kind === 'unit-sound-stop' ||
    req.kind === 'skill-cast-stop' ||
    req.kind === 'speech-stop' ||
    req.kind === 'npc-cancel'
  )
}

/**
 * 1.13c `D2Client.dll` `D2LeapGravityTable113c` at `0x6FB85F54` (used by `SKILLS_CltDo46_Leap` `0x6FB765B0`
 * and `SKILLS_CltDo47_LeapAttack` `0x6FB76AA0`):
 * - Velocity for player is CharStatsTxt.nRunSpeed << 8 (9 << 8 = 2304) per 0x6FB75F20 / 0x6FB765B0,
 *   which translates to 9 / 16 = 0.5625 sub-tiles/tick in 16.16 fixed-point (velMag = 9).
 * - Gravity is piecewise linear from .rdata 0x6FB85F54:
 *   - dist < 27: rawGravity = -270 * dist + 8462
 *   - dist >= 27: rawGravity = -72 * dist + 1224
 *   - gravity = max(500, rawGravity), accelZ = -gravity
 * - Trajectory calculation per UNIT_SetTrajectoryTargetZ (0x6FB77C80) & UNIT_StepTrajectoryZ (0x6FB77FB0):
 *   - rawTicks = (intDist * 16) / 9
 *   - flightTicks = rawTicks > 1 ? rawTicks - 1 : 1
 *   - initialVelZ = Math.trunc(-Math.trunc((flightTicks * flightTicks * accelZ) / 2) / flightTicks)
 *   - peakZ = Math.max(1, Math.round((flightTicks * flightTicks * gravity) / 16384))
 */
export const LEAP_SETUP_TABLE_113C: readonly { readonly velMag: number; readonly peakZ: number }[] =
  Object.freeze([
    { velMag: 9, peakZ: 34 },
    { velMag: 9, peakZ: 127 },
    { velMag: 9, peakZ: 216 },
    { velMag: 9, peakZ: 70 },
  ])

export interface LeapTrajectoryParams113c {
  readonly sizeIdx: number
  readonly velMag: number
  readonly peakZ: number
  readonly stepSpeed: number
  readonly totalTicks: number
  readonly initialVelZ: number
  readonly accelZ: number
}

/**
 * Computes 1.13c Leap / Leap Attack trajectory parameters from integer jump distance in sub-tiles
 * and velocity magnitude (`MonStats.Run` for monsters, `CharStats.RunVelocity = 9` for players)
 * (`D2Client.dll` `0x6FB75F20` + `0x6FB765B0` + `UNIT_SetTrajectoryTargetZ` `0x6FB77C80`).
 */
export function computeLeapTrajectoryParams113c(
  distSubtiles: number,
  velMagInput = 9,
): LeapTrajectoryParams113c {
  const safeDist = Number.isFinite(distSubtiles) && distSubtiles > 0 ? distSubtiles : 1
  const intDist = Math.max(1, Math.trunc(safeDist))
  const velMag =
    Number.isFinite(velMagInput) && Math.trunc(velMagInput) > 0 ? Math.trunc(velMagInput) : 1
  const stepSpeed = velMag / 16 // velMag / 16 sub-tiles/tick (0.5625 for player Run=9, 0.625 for Run=10)
  // 1.13c SKILLS_InitLeapTrajectory 0x6FB76608..0x6FB7661D + UNIT_SetTrajectoryTargetZ 0x6FB77CA7:
  // rawTicks = (intDist << 16) / (velMag << 12); flightTicks = max(1, rawTicks > 1 ? rawTicks - 1 : rawTicks)
  const rawTicks = Math.trunc((intDist << 16) / (velMag << 12))
  const flightTicks = Math.max(1, rawTicks > 1 ? rawTicks - 1 : rawTicks)

  // 1.13c D2Client.dll 0x6FB76625..0x6FB7665E (.rdata 0x6FB85F54):
  const rawGravity = intDist < 27 ? -270 * intDist + 8462 : -72 * intDist + 1224
  const gravity = Math.max(500, rawGravity)
  const accelZ = -gravity

  // 1.13c UNIT_SetTrajectoryTargetZ (0x6FB77C80):
  const initialVelZ = Math.trunc(-Math.trunc((flightTicks * flightTicks * accelZ) / 2) / flightTicks)
  // Continuous midpoint estimate retained on the struct; runtime stepping uses pure 21.11 fixed-point z >> 11.
  const peakZ = Math.max(1, Math.round((flightTicks * flightTicks * gravity) / 16384))
  const sizeIdx = Math.min(3, Math.max(0, (intDist - 1) >> 3))

  return {
    sizeIdx,
    velMag,
    peakZ,
    stepSpeed,
    totalTicks: flightTicks,
    initialVelZ,
    accelZ,
  }
}

/**
 * 1.13c Paladin Charge (#107) velocity computation (D2Client.dll 0x6FADC073..0x6FADC103 / D2Game.dll 0x6FCB9762..0x6FCB97FA):
 * - baseVel: CharStatsTxt.nRunSpeed << 8 (9 << 8 = 2304) for player; (animSpeed || 9) << 8 for monster
 * - velPct: Math.max(50, stat67VelocityPercent)
 * - totalPct: 150 + velPct (Skills.txt Param1 = 150)
 * - dwVelocity: Math.trunc((baseVel * totalPct) / 100)
 * - stepSpeed: dwVelocity / 4096 sub-tiles/tick (1.125 sub-tiles/tick at base velocity)
 */
export function computeChargeVelocity113c(
  stat67VelocityPercent = 0,
  baseRunSpeed = 9,
): { dwVelocity: number; stepSpeed: number } {
  const velPct = Math.max(50, stat67VelocityPercent)
  const totalPct = 150 + velPct
  const baseVel = baseRunSpeed << 8
  const dwVelocity = Math.trunc((baseVel * totalPct) / 100)
  const stepSpeed = dwVelocity / 4096
  return { dwVelocity, stepSpeed }
}

export function emitSkillCastSoundImpl(this: ClientWorldInternal, opts: {
  readonly skillId?: number | undefined
  readonly charclass?: string | number | undefined
  readonly x?: number | undefined
  readonly y?: number | undefined
  readonly unitId?: number | undefined
  readonly local?: boolean | undefined
  readonly unitType?: UnitType | undefined
  readonly itemOrigin?: boolean | undefined
}): void {
  const skillId = Number(opts.skillId ?? 0)
  if (!Number.isFinite(skillId) || skillId <= 0) return
  const entry = getSkillSoundEntry113c(skillId)
  if (!entry) return
  // 1.13c 0x6FB52141..0x6FB52158: stsoundclass only for a player unit (`[unit] == 0`) whose classId equals the
  // skill's charclass (`byte [skill+0xC]`); callers pass `charclass` only for player casters (no self fallback).
  const cls = opts.charclass !== undefined ? normalizePlayerClassCode113c(opts.charclass) : undefined
  // 0x6FB52077..0x6FB52095 / 0x6FB52137: an item cast (nSkillOrigin != -1) replaces stsound with ItemCastSound
  // (+0x122) when set, and then plays no stsoundclass.
  const itemCastSound = opts.itemOrigin ? (getSkillClientRow113c(skillId)?.itemCastSound ?? 0) : 0
  const soundId =
    itemCastSound > 0
      ? itemCastSound
      : cls && entry.charclass === cls && entry.stsoundclass > 0
        ? entry.stsoundclass
        : entry.stsound
  if (soundId <= 0) return
  // 1.13c 0x6FB5209C..0x6FB520CC: Skills.txt `stsounddelay` is a flag; the delay is
  // max(0, (frames[hitClass] * 256 + 128) / unit->animSpeed - 3) frames (0x6FAD2220, table 0x6FBA5538).
  let stDelay = 0
  if (entry.stsounddelay > 0 && opts.unitId !== undefined) {
    const caster =
      (opts.unitType !== undefined ? this.getUnit(opts.unitType, Number(opts.unitId)) : undefined) ??
      this.getUnit('player', Number(opts.unitId))
    if (caster) {
      const hitClass =
        caster.unitType === 'monster'
          ? (MONSTATS_113C_ROWS[caster.classId]?.hitClass ?? 0)
          : resolvePlayerHitClassIndex113c(
              caster.id === this.selfId || this.selfId === 0
                ? Array.from(this._containers.equipment.values())
                : Array.from(this.resolvePlayerActiveEquipment(caster.id, false) ?? []),
            )
      stDelay = stSoundDelayFrames113c(hitClass, caster.animStepSpeed256 ?? 256)
    }
  }
  const isLocal =
    opts.local ??
    (opts.unitId !== undefined
      ? opts.unitId === this.selfId || (this.selfId === 0 && opts.unitId === 1)
      : true)
  const numUnitId = opts.unitId !== undefined ? Number(opts.unitId) : undefined
  const unitRef =
    numUnitId !== undefined && Number.isFinite(numUnitId)
      ? {
          unitType: opts.unitType !== undefined ? unitTypeFromId(opts.unitType) : ('player' as const),
          id: numUnitId,
          ...(opts.x !== undefined ? { x: Number(opts.x) } : {}),
          ...(opts.y !== undefined ? { y: Number(opts.y) } : {}),
          isLocalPlayer: isLocal,
        }
      : undefined
  if (skillId === 151 && unitRef !== undefined) {
    this.pushSoundRequest({
      kind: 'unit-sound-stop',
      soundId: 2531,
      skillId: 151,
      unitId: numUnitId,
      unit: unitRef,
      ...(opts.x !== undefined ? { x: Number(opts.x) } : {}),
      ...(opts.y !== undefined ? { y: Number(opts.y) } : {}),
      local: isLocal,
    })
  }
  this.pushSoundRequest({
    kind: 'skill-cast',
    soundId,
    skillId,
    ...(cls ? { charclass: cls } : {}),
    ...(opts.x !== undefined ? { x: Number(opts.x) } : {}),
    ...(opts.y !== undefined ? { y: Number(opts.y) } : {}),
    ...(numUnitId !== undefined ? { unitId: numUnitId } : {}),
    ...(unitRef !== undefined ? { unit: unitRef } : {}),
    local: isLocal,
    ...(stDelay > 0 ? { delayTicks: stDelay } : {}),
  })
}

/**
 * Maps a 1.13c weapon class (`hth`, `bow`, `xbw`, `1hs`, `2hs`, `1ht`, `2ht`, `stf`, `ht1`, `ht2`)
 * or skill ID (`1` Kick, `2`/`4` Throw) to its canonical `Sounds.txt` swing/release sound ID (`D2Client.dll` `0x6fb39a10`).
 */
export function resolveWeaponClassSwingSoundId113c(wclass?: string, skillId?: number): number {
  if (skillId === 1) return 255 // weapon_kick_1
  if (skillId === 2 || skillId === 4) return 259 // weapon_throw_1
  const wc = (wclass ?? 'hth').trim().toLowerCase()
  switch (wc) {
    case 'bow':
      return 309 // weapon_bow_1
    case 'xbw':
      return 317 // weapon_xbow_1
    case '1ht':
      return 286 // weapon_1ht_1
    case '2ht':
      return 292 // weapon_2ht_1
    case 'stf':
      return 298 // weapon_staff_1
    case '2hs':
      return 274 // weapon_2hs_small_1
    case '1hs':
    case '1ss':
    case '1js':
    case '1jt':
    case '1st':
    case 'ht1':
    case 'ht2':
    case 'orb':
    case 'wnd':
      return 262 // weapon_1hs_small_1
    case 'hth':
    default:
      return 251 // weapon_punch_1
  }
}

export function resolvePlayerWeaponClassForUnit113c(
  world: ClientWorldInternal,
  unit: ClientUnit | undefined,
): string {
  const resolvedId = unit && unit.id > 0 ? unit.id : world.selfId
  const isSelf = resolvedId === world.selfId || world.selfId === 0
  const unitAny = unit as { readonly weaponClass?: string; readonly wclass?: string } | undefined
  const explicitWclass = unitAny?.weaponClass ?? unitAny?.wclass
  const raw =
    explicitWclass ??
    (isSelf
      ? resolveEquippedWeaponClass(Array.from(world._containers.equipment.values()))
      : resolveEquippedWeaponClass(
          Array.from(world.resolvePlayerActiveEquipment(resolvedId, false) ?? []),
        ))
  return (raw || 'hth').trim().toLowerCase() || 'hth'
}

export function resolveUnitWeaponSwingSoundId113c(
  world: ClientWorldInternal,
  unitId?: number,
  skillId?: number,
): number {
  const resolvedId = unitId !== undefined && unitId > 0 ? unitId : world.selfId
  const unit = resolvedId !== 0 ? world.getUnit('player', resolvedId) : undefined
  const wclass = resolvePlayerWeaponClassForUnit113c(world, unit)
  return resolveWeaponClassSwingSoundId113c(wclass, skillId)
}

/**
 * `D2Client.dll 0x6FAC4F40` (`SkillCltDoFunc[16]`, `#10 Jab`) per-sequence-frame event dispatcher:
 * walks newly entered sequence frames (`PLAYER_SEQUENCES_113C[seqNum][wclass]` for player `SQ` mode 18,
 * or `getMonsterSequenceSteps113c` for monster `SQ` mode 14) and emits `emitSkillKeyframeSound` for each
 * frame with `event` in `{1, 2, 3}` (per `0x6FACC22F..0x6FACC258` / `0x6FAFF36B..0x6FAFF3A3`).
 * `emitSkillKeyframeSoundImpl` gates `CltDo[16]` strictly on `flag === 3` (`cmp byte [esi+0x4e], 3`).
 */
export function advanceCltDo16JabSeqEvents0x6FAC4F40(
  world: ClientWorldInternal,
  unit: ClientUnit,
  elapsedMs: number,
): void {
  const cs = unit.castState
  if (!cs || cs.cltStFailed === true || unit.dead) return
  if (getSkillClientRow113c(cs.skillId)?.cltDoFunc !== 16) return
  let steps: readonly { readonly event: number }[] | undefined
  if (unit.unitType === 'player' && cs.mode === 18) {
    const animModes = getSkillAnimModes(cs.skillId)
    const seqByWc = animModes.seqNum > 0 ? PLAYER_SEQUENCES_113C[animModes.seqNum] : undefined
    if (seqByWc) {
      const wclass = resolvePlayerWeaponClassForUnit113c(world, unit)
      steps = seqByWc[wclass] && seqByWc[wclass]!.length > 0 ? seqByWc[wclass] : seqByWc['hth']
    }
  } else if (unit.unitType === 'monster' && cs.mode === 14) {
    steps = getMonsterSequenceSteps113c(unit.classId, cs.skillId)
  }
  if (!steps || steps.length === 0) return
  const stepSpeed =
    cs.stepSpeed256 !== undefined && Number.isFinite(cs.stepSpeed256) && cs.stepSpeed256 > 0
      ? Math.trunc(cs.stepSpeed256)
      : 256
  const safeElapsed = Math.max(0, Number.isFinite(elapsedMs) ? elapsedMs : 0)
  const rawFrame = Math.floor(((safeElapsed / 40) * stepSpeed) / 256)
  const endFrame = Math.min(steps.length - 1, rawFrame)
  const prevFrame = cs.lastSeqEventFrame ?? -1
  if (endFrame <= prevFrame) return
  const isSelf = unit.unitType === 'player' && (unit.id === world.selfId || world.selfId === 0)
  for (let f = prevFrame + 1; f <= endFrame; f += 1) {
    const ev = steps[f]!.event
    if (ev === 1 || ev === 2 || ev === 3) {
      world.emitSkillKeyframeSound({
        skillId: cs.skillId,
        flag: ev,
        x: unit.x,
        y: unit.y,
        unitId: unit.id,
        unitType: unit.unitType,
        local: isSelf,
      })
    }
  }
  cs.lastSeqEventFrame = endFrame
}

export function emitSkillKeyframeSoundImpl(this: ClientWorldInternal, opts: {
  readonly skillId?: number | undefined
  readonly flag?: number | undefined
  readonly x?: number | undefined
  readonly y?: number | undefined
  readonly unitId?: number | undefined
  readonly local?: boolean | undefined
  readonly weaponSoundId?: number | undefined
  readonly unitType?: UnitType | undefined
}): void {
  const skillId = Number(opts.skillId ?? 0)
  if (!Number.isFinite(skillId) || skillId < 0) return
  const entry = getSkillSoundEntry113c(skillId)
  if (!entry) return
  const flag = opts.flag ?? 1
  // 1.13c SkillCltDoFunc[16] Jab (D2Client 0x6FAC4F43..0x6FAC4FB2):
  // returns 1 silently on any `bActionFlag (+0x4E) !== 3`; on `flag === 3` plays `dosound a` (+0x102)
  // for players ([esi] == 0) or `dosound b` (+0x104) for monsters ([esi] == 1). `dosound` (+0x100) and
  // `weaponsnd` are 0 for Jab, and `PLRMODE_SEQUENCE` (18) emits no 0x6FAD42B0 swing sound (0x6FAD461C[18]=6).
  // All other skills read only `dosound` (+0x100) in the client Do tail 0x6FB52E5F.
  const isCltDo16 = getSkillClientRow113c(skillId)?.cltDoFunc === 16
  if (isCltDo16 && flag !== 3) return
  const caster =
    opts.unitId !== undefined
      ? ((opts.unitType !== undefined ? this.getUnit(opts.unitType, opts.unitId) : undefined) ??
        this.getUnit('player', opts.unitId) ??
        this._monsters.get(opts.unitId))
      : undefined
  const casterType = opts.unitType ?? caster?.unitType
  const soundId = isCltDo16
    ? casterType === 'player'
      ? entry.dosoundA
      : casterType === 'monster'
        ? entry.dosoundB
        : 0
    : entry.dosound
  const needsWeaponSound =
    !isCltDo16 &&
    (entry.weaponsnd > 0 ||
      skillId === 0 ||
      skillId === 1 ||
      skillId === 2 ||
      skillId === 4 ||
      skillId === 5 ||
      skillId === 6 ||
      skillId === 7 ||
      skillId === 11 ||
      skillId === 12 ||
      skillId === 22)
  const resolvedWeaponSoundId =
    opts.weaponSoundId ??
    (needsWeaponSound ? resolveUnitWeaponSwingSoundId113c(this, opts.unitId, skillId) : undefined)
  const effSoundId = soundId > 0 ? soundId : (resolvedWeaponSoundId ?? 0)
  if (effSoundId <= 0) return
  this.pushSoundRequest({
    kind: 'skill-keyframe',
    soundId: effSoundId,
    doSoundId: soundId,
    skillId,
    flag,
    ...(resolvedWeaponSoundId !== undefined && resolvedWeaponSoundId > 0
      ? { weaponSoundId: resolvedWeaponSoundId }
      : {}),
    ...(opts.x !== undefined ? { x: Number(opts.x) } : {}),
    ...(opts.y !== undefined ? { y: Number(opts.y) } : {}),
    ...(opts.unitId !== undefined ? { unitId: Number(opts.unitId) } : {}),
    ...(opts.local !== undefined ? { local: opts.local } : {}),
  })
}

export function emitMissileSpawnSoundImpl(this: ClientWorldInternal, opts: {
  readonly missileId?: number | string | undefined
  readonly entityId?: number | undefined
  readonly x?: number | undefined
  readonly y?: number | undefined
}): void {
  if (opts.missileId === undefined) return
  const entry = getMissileSoundEntry113c(opts.missileId)
  if (!entry || entry.travelSound <= 0) return
  this.pushSoundRequest({
    kind: 'missile-spawn',
    soundId: entry.travelSound,
    missileId: entry.id,
    ...(opts.entityId !== undefined ? { entityId: Number(opts.entityId) } : {}),
    ...(opts.x !== undefined ? { x: Number(opts.x) } : {}),
    ...(opts.y !== undefined ? { y: Number(opts.y) } : {}),
  })
}

export function emitMissileImpactSoundImpl(this: ClientWorldInternal, opts: {
  readonly missileId?: number | string | undefined
  readonly entityId?: number | undefined
  readonly x?: number | undefined
  readonly y?: number | undefined
  readonly prog?: boolean | undefined
}): void {
  if (opts.missileId === undefined) return
  const entry = getMissileSoundEntry113c(opts.missileId)
  if (!entry) return
  // D2Client.dll 0x6FB615E1..0x6FB615F8: ClientHitExplode plays strictly HitSound (+0x14); never falls back to ProgSound.
  const soundId = opts.prog ? entry.progSound : entry.hitSound
  if (soundId <= 0) return
  this.pushSoundRequest({
    kind: 'missile-impact',
    soundId,
    missileId: entry.id,
    ...(opts.entityId !== undefined ? { entityId: Number(opts.entityId) } : {}),
    ...(opts.x !== undefined ? { x: Number(opts.x) } : {}),
    ...(opts.y !== undefined ? { y: Number(opts.y) } : {}),
    ...(opts.prog !== undefined ? { prog: Boolean(opts.prog) } : {}),
  })
}

export function emitUnitDeathSoundImpl(this: ClientWorldInternal, opts: {
  readonly unitType?: number | string | undefined
  readonly unitId?: number | undefined
  readonly classId?: number | undefined
  readonly soundId?: number | undefined
  readonly x?: number | undefined
  readonly y?: number | undefined
}): void {
  const unitId = opts.unitId !== undefined ? Number(opts.unitId) : undefined
  if (unitId !== undefined && unitId > 0) {
    if (this._deadSoundUnitIds.has(unitId)) {
      return
    }
    this._deadSoundUnitIds.add(unitId)
  }
  let soundId = opts.soundId !== undefined ? Number(opts.soundId) : 0
  let delayTicks: number | undefined
  if (soundId <= 0) {
    const isPlayer = opts.unitType === 0 || opts.unitType === 'player'
    if (isPlayer) {
      const pUnit = unitId !== undefined ? this.getUnit('player', unitId) : undefined
      // D2Client.dll 0x6FAD364E / 0x6FAD36D0: STATE_INVIS (146) or STATE_FREEZE (1) or hitClass 0xA0 suppresses vocal.
      if (pUnit?.states?.has(146) || pUnit?.states?.has(1) || ((pUnit?.hitClass ?? 0) & 0xf0) === 0xa0) {
        return
      }
      const sndId = pUnit ? resolveSndUnitIdentity113c(pUnit) : undefined
      if (sndId?.transformed) {
        const monRow = resolveUnitMonSoundRow113c({ classId: sndId.classId })
        soundId = monRow?.deathSound && monRow.deathSound > 0 ? monRow.deathSound : 0
        if (monRow && monRow.deaDelay > 0) delayTicks = monRow.deaDelay
      } else {
        const clsIdx = Math.max(0, Math.min(6, Number(opts.classId ?? this._self.charClass ?? 0)))
        soundId = PLAYER_SOUND_TABLE_0x6FBA7694[clsIdx]?.death1 ?? 2883
        delayTicks = 1 // 0x6FAD3630: player death vocal uses delay=1
      }
    } else {
      const mUnit = unitId !== undefined ? this._monsters.get(unitId) : undefined
      // D2Client.dll 0x6FAD364E / 0x6FAD36D0: STATE_INVIS (146) or STATE_FREEZE (1) skips death vocal!
      if (mUnit?.states?.has(146) || mUnit?.states?.has(1)) return
      const explicitClassId = opts.classId !== undefined ? Number(opts.classId) : -1
      if (!mUnit && explicitClassId < 0) return
      const monRow = resolveUnitMonSoundRow113c(
        mUnit ?? { classId: explicitClassId },
      )
      soundId = monRow?.deathSound && monRow.deathSound > 0 ? monRow.deathSound : 0
      if (monRow && monRow.deaDelay > 0) {
        delayTicks = monRow.deaDelay
      }
    }
  }
  if (soundId <= 0) return
  this.pushSoundRequest({
    kind: 'unit-death',
    soundId,
    ...(opts.unitType !== undefined ? { unitType: opts.unitType } : {}),
    ...(unitId !== undefined ? { unitId } : {}),
    ...(opts.classId !== undefined ? { classId: Number(opts.classId) } : {}),
    ...(opts.x !== undefined ? { x: Number(opts.x) } : {}),
    ...(opts.y !== undefined ? { y: Number(opts.y) } : {}),
    ...(delayTicks !== undefined && delayTicks > 0 ? { delayTicks } : {}),
  })
  // D2Client.dll 0x6FAD3741..0x6FAD3768: Diablo death follow-ups when deathSound == 0x2E9 (745):
  // 0x2EA (746 diablo_death_schwing, delay 106t) and 0x2EB (747 diablo_death_hit, delay 193t).
  if (soundId === 745) {
    this.pushSoundRequest({
      soundId: 746,
      ...(opts.unitType !== undefined ? { unitType: opts.unitType } : {}),
      ...(unitId !== undefined ? { unitId } : {}),
      ...(opts.x !== undefined ? { x: Number(opts.x) } : {}),
      ...(opts.y !== undefined ? { y: Number(opts.y) } : {}),
      delayTicks: 106,
    })
    this.pushSoundRequest({
      soundId: 747,
      ...(opts.unitType !== undefined ? { unitType: opts.unitType } : {}),
      ...(unitId !== undefined ? { unitId } : {}),
      ...(opts.x !== undefined ? { x: Number(opts.x) } : {}),
      ...(opts.y !== undefined ? { y: Number(opts.y) } : {}),
      delayTicks: 193,
    })
  }
}

function queryUnitTileFootstepMaterial113c(world: ClientWorldInternal, unit: ClientUnit): number | undefined {
  if (typeof world.queryTileFootstepMaterial === 'function') {
    return world.queryTileFootstepMaterial(unit.x, unit.y)
  }
  const getter = (world as any)._tileMaterialGetter as ((x: number, y: number) => number) | undefined
  if (typeof getter !== 'function') return undefined
  const flags = getter(Math.trunc(unit.x), Math.trunc(unit.y))
  if (flags > 0) {
    const mat = decodeDt1TileFootstepMaterial0x6FAD1E80(flags)
    if (mat > 0) return mat
  }
  return undefined
}

export function emitMonsterModeSoundImpl(this: ClientWorldInternal, unit: ClientUnit, rawMode: number, skillId?: number): void {
  if (unit.unitType !== 'monster') return
  const unitRef = {
    unitType: 'monster' as const,
    id: unit.id,
    x: unit.x,
    y: unit.y,
  }
  const isCritter = hasMonStats2Flag(unit.classId, MONSTATS2_FLAGINDEX.CRITTER)
  const emitHitClassSounds = (effMode: number) => {
    // D2Client.dll 0x6fad364e: STATE_INVIS (146) suppresses entire PlayHitAndDeathSounds.
    if (unit.states?.has(146)) return
    const hitClass = unit.hitClass ?? 0
    if (hitClass <= 0) return
    for (const hitSoundId of resolveHitClassSoundIds113c(hitClass, {
      isCritter,
      mode: effMode,
      unitType: 1,
    })) {
      this.pushSoundRequest({
        soundId: hitSoundId,
        unit: unitRef,
        x: unit.x,
        y: unit.y,
      })
    }
  }
  const row: MonSoundRow113c | undefined = resolveUnitMonSoundRow113c(unit)
  if (!row) {
    if (rawMode === 0) {
      if (unit.id > 0) {
        if (this._deadSoundUnitIds.has(unit.id)) return
        this._deadSoundUnitIds.add(unit.id)
      }
      if (!unit.states?.has(146)) {
        emitHitClassSounds(0)
      }
    } else if (rawMode === 3 || rawMode === 13) {
      if (!unit.states?.has(146)) {
        emitHitClassSounds(rawMode)
      }
    } else if (rawMode === 6) {
      const blockSnd = resolveBlockSoundId113c(unit.hitClass ?? 0)
      if (blockSnd > 0) {
        unit.lastModeSoundTick = this.frameCount
        ;(unit as any)._lastModeSoundTick = this.frameCount
        ;(this as any)._lastCombatSoundTick = this.frameCount
        this.pushSoundRequest({ soundId: blockSnd, unit: unitRef, x: unit.x, y: unit.y })
      }
    }
    return
  }
  const effSkillId = skillId ?? unit.castState?.skillId ?? unit.lastSkillId
  const mode = convertMonsterSoundMode113c(row, rawMode, effSkillId)
  const emitMonsterFootstepCycle = () => {
    // D2Client.dll 0x6FAD3C00:
    // - FsCnt <= 0 -> return without emitting footsteps
    // - Debounce: 2/3 * stepTicks (0x6FAD3D04..0x6FAD3D14)
    // - Scale fsOff by animSpeed (256 / animSpeed)
    // - Main footstep (`row.footstep`) ALWAYS plays on each step with terrain/DT1 material + running (+24 on mode 15)
    // - `FsPrb` (0..100) gates ONLY `row.footstepLayer`
    const fsCnt = row.fsCnt
    if (fsCnt <= 0) return
    const npcUnit = this.npcMotion.getUnit(unit.id)
    const animSpeed256 = Math.max(1, npcUnit?.wAnimSpeed || 256)
    const cycleTicks =
      npcUnit && npcUnit.wFrameCount > 0
        ? Math.max(1, Math.floor(npcUnit.wFrameCount / animSpeed256))
        : Math.max(1, unit.totalFrames || 8)
    const stepInterval = Math.max(1, Math.floor(cycleTicks / fsCnt))
    const debounceTicks = computeFootstepDebounceTicks113c(stepInterval, fsCnt)
    const lastFsTick = unit.lastFootstepTick ?? ((unit as any)._lastFootstepTick as number | undefined) ?? -100
    const firstStepElapsed = Math.max(0, this.frameCount - lastFsTick)
    if (firstStepElapsed < debounceTicks && lastFsTick >= 0) return
    unit.lastFootstepTick = this.frameCount
    ;(unit as any)._lastFootstepTick = this.frameCount
    const isRunning = mode === 15
    const tileMat = queryUnitTileFootstepMaterial113c(this, unit)
    const mainFsId = resolveFootstepSoundId113c(row.footstep, this.areaId, isRunning, tileMat)
    const scaledFsOff = Math.floor((row.fsOff * 256) / animSpeed256)
    // Emit only the entry step here; subsequent steps in the animation cycle are driven by tickUnitFootsteps25Hz113cImpl
    // so mode-entry + 25Hz tick never double-emit footsteps.
    const stepVol = computeFootstepVolume113c(false, firstStepElapsed, stepInterval)
    if (mainFsId > 0) {
      this.pushSoundRequest({
        soundId: mainFsId,
        unit: unitRef,
        x: unit.x,
        y: unit.y,
        volume: stepVol,
        ...(scaledFsOff > 0 ? { delayTicks: scaledFsOff } : {}),
      })
    }
    if (row.footstepLayer > 0 && row.fsPrb > 0) {
      const selfUnit = this.selfId !== 0 ? this.getUnit('player', this.selfId) : undefined
      const pSeed = selfUnit?.seed ?? unit.seed
      const playLayer =
        row.fsPrb >= 100 ||
        ((SEED_RollLimitedRandomNumber(pSeed, 100) >>> 0) < row.fsPrb)
      if (playLayer) {
        this.pushSoundRequest({
          soundId: row.footstepLayer,
          unit: unitRef,
          x: unit.x,
          y: unit.y,
          ...(scaledFsOff > 0 ? { delayTicks: scaledFsOff } : {}),
        })
      }
    }
  }
  switch (mode) {
    case 0: {
      // DT: DeathSound + DeaDelay (deduped per unitId via _deadSoundUnitIds)
      if (unit.id > 0) {
        if (this._deadSoundUnitIds.has(unit.id)) return
        this._deadSoundUnitIds.add(unit.id)
      }
      // D2Client.dll 0x6FAD364E: STATE_INVIS (146) suppresses entire PlayHitAndDeathSounds (impact + vocals).
      if (unit.states?.has(146)) return
      emitHitClassSounds(0)
      // D2Client.dll 0x6FAD36B2..0x6FAD36CB: mode === 0 (DT) unconditionally stops prior monster sounds.
      this.pushSoundRequest({ kind: 'unit-loop-stop', unit: unitRef, x: unit.x, y: unit.y })
      // D2Client.dll 0x6FAD36D0..0x6FAD36ED: skip monster death vocal when STATE_FREEZE (1) or hitClass 0xA0 is active!
      if (unit.states?.has(1) || ((unit.hitClass ?? 0) & 0xf0) === 0xa0) return
      if (row.deathSound > 0) {
        unit.lastModeSoundTick = this.frameCount
        ;(unit as any)._lastModeSoundTick = this.frameCount
        this.pushSoundRequest({
          kind: 'unit-death',
          soundId: row.deathSound,
          unit: unitRef,
          unitType: 1,
          unitId: unit.id,
          classId: unit.classId,
          x: unit.x,
          y: unit.y,
          ...(row.deaDelay > 0 ? { delayTicks: row.deaDelay } : {}),
        })
        // 0x6FAD3741..0x6FAD3768: Diablo death follow-ups 746@+106t & 747@+193t when deathSound == 745.
        if (row.deathSound === 745) {
          this.pushSoundRequest({ soundId: 746, unit: unitRef, x: unit.x, y: unit.y, delayTicks: 106 })
          this.pushSoundRequest({ soundId: 747, unit: unitRef, x: unit.x, y: unit.y, delayTicks: 193 })
        }
      }
      break
    }
    case 3:
    case 13: {
      // GH (3) / KB (13): STATE_INVIS (146) suppresses entire function; STATE_FREEZE (1) / 0xA0 suppresses vocal.
      if (unit.states?.has(146)) return
      emitHitClassSounds(mode)
      // D2Client.dll 0x6FAD371F -> 0x6FB37BD0: suppress GH/KB hit vocal while active speech is playing.
      if (unit.states?.has(1) || ((unit.hitClass ?? 0) & 0xf0) === 0xa0 || this.isSpeechPlaying?.()) return
      if (row.hitSound > 0) {
        unit.lastModeSoundTick = this.frameCount
        ;(unit as any)._lastModeSoundTick = this.frameCount
        this.pushSoundRequest({
          soundId: row.hitSound,
          unit: unitRef,
          x: unit.x,
          y: unit.y,
          ...(row.hitDelay > 0 ? { delayTicks: row.hitDelay } : {}),
        })
      }
      break
    }
    case 6: {
      // D2Client.dll 0x6FAD2D60 -> 0x6FAD21C0: monster BL (mode 6) block sound + timestamp updates.
      const blockSnd = resolveBlockSoundId113c(unit.hitClass ?? 0)
      if (blockSnd > 0) {
        unit.lastModeSoundTick = this.frameCount
        ;(unit as any)._lastModeSoundTick = this.frameCount
        ;(this as any)._lastCombatSoundTick = this.frameCount
        this.pushSoundRequest({
          soundId: blockSnd,
          unit: unitRef,
          x: unit.x,
          y: unit.y,
        })
      }
      break
    }
    case 4: {
      // A1: Attack1 (Att1Prb / Att1Del) + Weapon1 (Wea1Del / Wea1Vol)
      if (row.attack1 > 0) {
        const playAtt1 =
          row.att1Prb <= 0 ||
          row.att1Prb >= 100 ||
          ((SEED_RollRandomNumber(unit.seed) >>> 0) % 100) < row.att1Prb
        if (playAtt1) {
          ;(unit as any)._lastModeSoundTick = this.frameCount
          this.pushSoundRequest({
            soundId: row.attack1,
            unit: unitRef,
            x: unit.x,
            y: unit.y,
            ...(row.att1Del > 0 ? { delayTicks: row.att1Del } : {}),
          })
        }
      }
      if (row.weapon1 > 0) {
        ;(unit as any)._lastModeSoundTick = this.frameCount
        this.pushSoundRequest({
          soundId: row.weapon1,
          unit: unitRef,
          x: unit.x,
          y: unit.y,
          ...(row.wea1Del > 0 ? { delayTicks: row.wea1Del } : {}),
          ...(row.wea1Vol > 0 ? { volume: row.wea1Vol } : {}),
        })
      }
      break
    }
    case 5: {
      // A2: Attack2 (Att2Prb / Att2Del) + Weapon2 (Wea2Del / Wea2Vol)
      if (row.attack2 > 0) {
        const playAtt2 =
          row.att2Prb <= 0 ||
          row.att2Prb >= 100 ||
          ((SEED_RollRandomNumber(unit.seed) >>> 0) % 100) < row.att2Prb
        if (playAtt2) {
          ;(unit as any)._lastModeSoundTick = this.frameCount
          this.pushSoundRequest({
            soundId: row.attack2,
            unit: unitRef,
            x: unit.x,
            y: unit.y,
            ...(row.att2Del > 0 ? { delayTicks: row.att2Del } : {}),
          })
        }
      }
      if (row.weapon2 > 0) {
        ;(unit as any)._lastModeSoundTick = this.frameCount
        this.pushSoundRequest({
          soundId: row.weapon2,
          unit: unitRef,
          x: unit.x,
          y: unit.y,
          ...(row.wea2Del > 0 ? { delayTicks: row.wea2Del } : {}),
          ...(row.wea2Vol > 0 ? { volume: row.wea2Vol } : {}),
        })
      }
      break
    }
    case 8: {
      if (row.skill1 > 0) {
        ;(unit as any)._lastModeSoundTick = this.frameCount
        this.pushSoundRequest({
          soundId: row.skill1,
          unit: unitRef,
          x: unit.x,
          y: unit.y,
        })
      }
      // 0x6FAD3C61: classId 110 (vulture1) emits footsteps in mode 8 (S1)
      if (unit.classId === 110) {
        emitMonsterFootstepCycle()
      }
      break
    }
    case 9: {
      if (row.skill2 > 0) {
        ;(unit as any)._lastModeSoundTick = this.frameCount
        this.pushSoundRequest({
          soundId: row.skill2,
          unit: unitRef,
          x: unit.x,
          y: unit.y,
        })
      }
      break
    }
    case 10: {
      if (row.skill3 > 0) {
        ;(unit as any)._lastModeSoundTick = this.frameCount
        this.pushSoundRequest({
          soundId: row.skill3,
          unit: unitRef,
          x: unit.x,
          y: unit.y,
        })
      }
      break
    }
    case 11: {
      if (row.skill4 > 0) {
        ;(unit as any)._lastModeSoundTick = this.frameCount
        this.pushSoundRequest({
          soundId: row.skill4,
          unit: unitRef,
          x: unit.x,
          y: unit.y,
        })
      }
      break
    }
    case 1: {
      // 0x6FAD3C55: classId 15 (foulcrow1) emits footsteps in mode 1 (NU)
      if (unit.classId === 15) {
        emitMonsterFootstepCycle()
      }
      tryEmitMonsterNeutralSound113cImpl.call(this, unit, row)
      break
    }
    case 2:
    case 15: {
      // 0x6FAD3C61: vulture1 (classId 110) ONLY emits footsteps in mode 8, NEVER modes 2 or 15!
      if (isMonsterFootstepMode113c(unit.classId, mode)) {
        emitMonsterFootstepCycle()
      }
      break
    }
    default:
      break
  }
}

/**
 * `D2Client.dll 0x6FAD3C00`: Continuous per-frame 25 Hz footstep scheduler for players & monsters,
 * using `0x6FB395D0` circular-distance local-minimum frame sync (`isFootstepStepFrame113c`),
 * `2/3 * stepTicks` debounce (`computeFootstepDebounceTicks113c`), shapeshift identity (`resolveSndUnitIdentity113c`),
 * and DT1 tile material lookup (`0x6FAD26A0`).
 */
export function tickUnitFootsteps25Hz113cImpl(this: ClientWorldInternal, unit: ClientUnit): void {
  if (unit.dead) return
  const sndId = resolveSndUnitIdentity113c(unit)
  const tileMat = queryUnitTileFootstepMaterial113c(this, unit)
  if (sndId.unitType === 'player') {
    if (!isPlayerFootstepMode113c(sndId.mode)) return
    const speed256 = Math.max(1, unit.animStepSpeed256 ?? 256)
    const frameCount256 = Math.max(1, (unit.totalFrames || 8) << 8)
    const stepLen = Math.max(1, Math.floor(frameCount256 / 2))
    const curFrame256 = ((this.frameCount * speed256) % frameCount256) | 0
    if (!isFootstepStepFrame113c(curFrame256, speed256, 0, stepLen)) return
    const stepTicks = Math.max(1, Math.floor(stepLen / speed256))
    const debounce = computeFootstepDebounceTicks113c(stepTicks, 2)
    const lastTick = unit.lastFootstepTick ?? ((unit as any)._lastFootstepTick as number | undefined) ?? -100
    const elapsed = Math.max(0, this.frameCount - lastTick)
    if (elapsed < debounce && lastTick >= 0) return
    unit.lastFootstepTick = this.frameCount
    ;(unit as any)._lastFootstepTick = this.frameCount
    const isLocal = unit.id === this.selfId || this.selfId === 0
    const fsId = resolvePlayerFootstepSoundId113c(sndId.classId, sndId.mode, this.areaId, tileMat)
    if (fsId > 0) {
      this.pushSoundRequest({
        soundId: fsId,
        unit: { unitType: 'player', id: unit.id, x: unit.x, y: unit.y },
        x: unit.x,
        y: unit.y,
        volume: computeFootstepVolume113c(isLocal, elapsed, stepTicks),
      })
    }
    return
  }
  if (sndId.unitType === 'monster') {
    if (!isMonsterFootstepMode113c(sndId.classId, sndId.mode)) return
    const row = resolveUnitMonSoundRow113c({ classId: sndId.classId })
    if (!row || row.fsCnt <= 0) return
    const npcUnit = unit.unitType === 'monster' ? this.npcMotion.getUnit(unit.id) : undefined
    const speed256 = Math.max(1, npcUnit?.wAnimSpeed || unit.animStepSpeed256 || 256)
    const frameCount256 = Math.max(1, npcUnit?.wFrameCount || ((unit.totalFrames || 8) << 8))
    const stepLen = Math.max(1, Math.floor(frameCount256 / row.fsCnt))
    const curFrame256 = npcUnit ? npcUnit.wFrame : ((this.frameCount * speed256) % frameCount256) | 0
    const fsOff256 = (row.fsOff << 8) % stepLen
    if (!isFootstepStepFrame113c(curFrame256, speed256, fsOff256, stepLen)) return
    const stepTicks = Math.max(1, Math.floor(stepLen / speed256))
    const debounce = computeFootstepDebounceTicks113c(stepTicks, row.fsCnt)
    const lastTick = unit.lastFootstepTick ?? ((unit as any)._lastFootstepTick as number | undefined) ?? -100
    const elapsed = Math.max(0, this.frameCount - lastTick)
    if (elapsed < debounce && lastTick >= 0) return
    unit.lastFootstepTick = this.frameCount
    ;(unit as any)._lastFootstepTick = this.frameCount
    const isLocal = unit.unitType === 'player' && (unit.id === this.selfId || this.selfId === 0)
    const mainFsId = resolveFootstepSoundId113c(row.footstep, this.areaId, sndId.mode === 15, tileMat)
    const unitRef = { unitType: unit.unitType, id: unit.id, x: unit.x, y: unit.y }
    if (mainFsId > 0) {
      this.pushSoundRequest({
        soundId: mainFsId,
        unit: unitRef,
        x: unit.x,
        y: unit.y,
        volume: computeFootstepVolume113c(isLocal, elapsed, stepTicks),
      })
    }
    if (row.footstepLayer > 0 && row.fsPrb > 0) {
      const selfUnit = this.selfId !== 0 ? this.getUnit('player', this.selfId) : undefined
      const pSeed = selfUnit?.seed ?? unit.seed
      if (row.fsPrb >= 100 || (SEED_RollLimitedRandomNumber(pSeed, 100) >>> 0) < row.fsPrb) {
        this.pushSoundRequest({
          soundId: row.footstepLayer,
          unit: unitRef,
          x: unit.x,
          y: unit.y,
        })
      }
    }
  }
}

/**
 * D2Client.dll 0x6FAD3905..0x6FAD3A20: per-frame monster Neutral sound check (`#1534`):
 * - Skips town rooms (`D2Common #10057` at `0x6FAD39DB`), NOT owned minions.
 * - Uses 700px isometric ellipse (`0x6FB381B0`: `dx^2 + (2*dy)^2 <= 490000`).
 * - Allows `neuTime >= 0` and does NOT defer the initial check.
 */
export function tryEmitMonsterNeutralSound113cImpl(
  this: ClientWorldInternal,
  unit: ClientUnit,
  rowArg?: MonSoundRow113c,
): void {
  if (unit.unitType !== 'monster' || unit.dead || isTownNpcHcIdx(unit.classId)) return
  if (!isMonsterNeutralSoundMode113c(unit.classId, unit.mode)) return
  const unitArea = this.resolveAreaFromRevealedRooms(unit.x, unit.y) || this.areaId
  if (isTownLevel(unitArea)) return
  const row = rowArg ?? resolveUnitMonSoundRow113c(unit)
  if (!row || row.neutral <= 0 || row.neuTime < 0) return
  if (this._self.x !== 0 || this._self.y !== 0) {
    // 0x6FB381B0: 700px isometric ellipse (isoDx = (dx - dy) * 16, isoDy = (dx + dy) * 8)
    const dSubX = unit.x - this._self.x
    const dSubY = unit.y - this._self.y
    const isoDx = (dSubX - dSubY) * 16
    const isoDy = (dSubX + dSubY) * 8
    if (isoDx * isoDx + 4 * isoDy * isoDy > 490000) return
  }
  const globalDelay = (this as any)._globalNeutralSoundDelay ?? 0
  if (this.frameCount - (this._lastGlobalNeutralSoundTick ?? -200) < globalDelay) return
  const lastNeuTick = ((unit as any)._lastNeutralSoundTick as number | undefined) ?? -row.neuTime - 1
  if (this.frameCount - lastNeuTick < row.neuTime) return
  const lastModeTick =
    unit.lastModeSoundTick ??
    ((unit as any)._lastModeSoundTick as number | undefined) ??
    -row.neuTime - 1
  if (this.frameCount - lastModeTick < row.neuTime) return
  const selfUnit = this.selfId !== 0 ? this.getUnit('player', this.selfId) : undefined
  const pSeed = selfUnit?.seed ?? unit.seed
  if ((SEED_RollLimitedRandomNumber(pSeed, 15) >>> 0) !== 0) return
  this._lastGlobalNeutralSoundTick = this.frameCount
  ;(this as any)._globalNeutralSoundDelay = 30 + (SEED_RollLimitedRandomNumber(pSeed, 61) >>> 0)
  ;(unit as any)._lastNeutralSoundTick = this.frameCount
  this.pushSoundRequest({
    soundId: row.neutral,
    unit: { unitType: 'monster', id: unit.id, x: unit.x, y: unit.y },
    x: unit.x,
    y: unit.y,
  })
}

const OVERLAY_TXT_ROW_BY_NAME: ReadonlyMap<string, { readonly index: number; readonly row: (typeof OVERLAY_TXT_ROWS)[number] }> = new Map(
  OVERLAY_TXT_ROWS.map((row, index) => [row.name.trim().toLowerCase(), { index, row }]),
)

export function attachUnitOverlayImpl(
  this: ClientWorldInternal,
  unit: ClientUnit,
  overlayToken: string,
  loop = false,
  opts?: {
    readonly startFrameJitter?: number | undefined
    readonly animRateJitter?: number | undefined
  },
): ClientUnitOverlay {
  const cleanToken = overlayToken.trim().toLowerCase()
  const matched = OVERLAY_TXT_ROW_BY_NAME.get(cleanToken)
  if (matched === undefined) {
    reportMissingArt(
      'overlay',
      cleanToken || overlayToken,
      `attachUnitOverlay: '${overlayToken}' is not a 1.13c Overlay.txt row`,
    )
    return undefined as unknown as ClientUnitOverlay
  }
  const { index: overlayIndex, row } = matched
  // D2Client.dll 0x6FB1B33C..0x6FB1B34A: skip expansion overlays (version >= 100) in Classic mode.
  const isExpansion = this.clientExpansion !== false && this.expansion !== false
  if (!isExpansion && (row.version ?? 0) >= 100) {
    return undefined as unknown as ClientUnitOverlay
  }
  const totalFrames = Math.max(1, row.frames)
  // D2Client.dll 0x6FB1B53E..0x6FB1B578: exclusive rand bounds [0, jitter - 1].
  const rateJitter =
    opts?.animRateJitter !== undefined && opts.animRateJitter > 0
      ? Math.floor(Math.random() * opts.animRateJitter)
      : 0
  const startFrame =
    opts?.startFrameJitter !== undefined && opts.startFrameJitter > 0
      ? Math.floor(Math.random() * Math.min(totalFrames, opts.startFrameJitter))
      : 0
  const animRate = Math.max(1, row.animRate + rateJitter)
  const maxTicks = Math.max(1, Math.ceil((totalFrames * 16) / animRate))
  // Overlay.txt `Trans` draw level passed through unclamped (0 none .. 5 modulate);
  // the drawable layer maps it via `overlayTransToBlendMode`.
  const blendMode = row.trans
  const entry: ClientUnitOverlay = {
    overlayId: this._nextOverlayId++,
    token: cleanToken,
    frame: startFrame,
    totalFrames,
    animRate,
    loop,
    blendMode,
    xOffset: row.xOffset,
    yOffset: computeOverlayYOffset113c(row, unit),
    preDraw: row.preDraw !== 0,
    startedAtMs: Date.now(),
    ageTicks: 0,
    maxTicks,
    lightRadius: row.radius,
    lightColor: [row.red, row.green, row.blue] as const,
    ...(row.loopWaitTime > 0 ? { loopWaitTime: row.loopWaitTime } : {}),
  }
  // D2Client.dll 0x6FB1B363..0x6FB1B38D: reject clientNoDraw (unit+0xc8 bit 18) and ALL MonStats2.NOOVLY monsters.
  if (
    unit.clientNoDraw !== true &&
    !(unit.unitType === 'monster' && hasMonStats2Flag(unit.classId, MONSTATS2_FLAGINDEX.NOOVLY))
  ) {
    // D2Client.dll 0x6FB1B3AB..0x6FB1B3C5: remove first prior same-ID overlay except 0x8C..0x8E & 0x9E.
    if (!OVERLAY_INDICES_NOT_REPLACED.has(overlayIndex)) {
      removeUnitOverlay113c(unit, overlayIndex)
    }
    unit.overlays.push(entry)
  }
  return entry
}

export function attachServerOverlayImpl(
  this: ClientWorldInternal,
  unit: ClientUnit,
  overlayIndex: number,
  opts?: {
    readonly startFrameJitter?: number | undefined
    readonly animRateJitter?: number | undefined
  },
): ClientUnitOverlay | undefined {
  const row = Number.isInteger(overlayIndex) ? OVERLAY_TXT_ROWS[overlayIndex] : undefined
  if (row === undefined) return undefined
  // D2Client.dll 0x6FB1B33C..0x6FB1B34A: skip expansion overlays (version >= 100) in Classic mode.
  const isExpansion = this.clientExpansion !== false && this.expansion !== false
  if (!isExpansion && (row.version ?? 0) >= 100) return undefined
  const token = row.name.trim().toLowerCase()
  if (unit.clientNoDraw === true) return undefined
  // D2Client.dll 0x6FB1B379..0x6FB1B38D: block ALL overlays on monsters with MonStats2.NOOVLY (bit 2).
  if (
    unit.unitType === 'monster' &&
    hasMonStats2Flag(unit.classId, MONSTATS2_FLAGINDEX.NOOVLY)
  ) {
    return undefined
  }
  // D2Client.dll 0x6FB1B3AB..0x6FB1B3C5: remove first prior same-ID overlay except 0x8C..0x8E & 0x9E (which stack!).
  if (!OVERLAY_INDICES_NOT_REPLACED.has(overlayIndex)) {
    removeUnitOverlay113c(unit, overlayIndex)
  }
  // D2Client.dll 0x6FB1B53E..0x6FB1B578: exclusive rand bounds [0, jitter - 1].
  const rateJitter =
    opts?.animRateJitter !== undefined && opts.animRateJitter > 0
      ? Math.floor(Math.random() * opts.animRateJitter)
      : 0
  const startFrame =
    opts?.startFrameJitter !== undefined && opts.startFrameJitter > 0
      ? Math.floor(Math.random() * Math.min(Math.max(1, row.frames), opts.startFrameJitter))
      : 0
  const animRate = row.animRate + rateJitter
  const entry: ClientUnitOverlay = {
    overlayId: this._nextOverlayId++,
    token,
    frame: startFrame,
    totalFrames: row.frames,
    animRate,
    loop: false,
    blendMode: row.trans,
    xOffset: row.xOffset,
    yOffset: computeOverlayYOffset113c(row, unit),
    preDraw: row.preDraw !== 0,
    startedAtMs: Date.now(),
    ageTicks: 0,
    maxTicks: animRate > 0 ? Math.ceil((row.frames * 16) / animRate) : Number.POSITIVE_INFINITY,
    lightRadius: row.radius,
    lightColor: [row.red, row.green, row.blue] as const,
    ...(row.loopWaitTime > 0 ? { loopWaitTime: row.loopWaitTime } : {}),
  }
  unit.overlays = [...unit.overlays, entry]
  return entry
}

/**
 * D2Client.dll 0x6FB50B30: 8-way facing offset table `(dir64 >> 3) & 7` used by `0x6FB63307..0x6FB63379`
 * when a moving missile's start and target coincide.
 */
const SAME_TILE_FACING_DX_0x6FB50B30: readonly number[] = [0, -1, -2, -1, 0, 1, 2, 1]
const SAME_TILE_FACING_DY_0x6FB50B30: readonly number[] = [2, 1, 0, -1, -2, -1, 0, 1]

export function spawnMissileByKeyImpl(
  this: ClientWorldInternal,
  missileKey: string,
  startX: number,
  startY: number,
  targetX: number,
  targetY: number,
  opts?: SpawnMissileOptions,
): ClientUnit {
  const cleanKey = missileKey.trim().toLowerCase()
  const data = getMissileTxtData(cleanKey)
  const canonical = CANONICAL_113C_MISSILES[cleanKey]
  const rawRow = canonical
  const classId = opts?.classId ?? canonical?.id ?? data.id ?? 0
  const id = opts?.id ?? this._nextMissileId++
  // D2Client 0x6fb63417..0x6fb63429 uses the create-struct level (`pParam+0x30`) as-is in
  // `Range + LevRange * level`; level 0 (e.g. S2C 0x73 @0x1E = 0) is not raised to 1 (#1655).
  const level = opts?.skillLevel ?? 1

  // Resolve owner unit early (used by SlowMissiles 0x6FB6323D, same-tile facing 0x6FB63307, pierce 0x6FB60A60, bow draw stop 0x6FB636E4).
  const ownerUnit: ClientUnit | undefined =
    opts?.ownerId !== undefined && opts?.ownerType !== undefined
      ? this.getUnit(opts.ownerType, opts.ownerId)
      : opts?.rawOwnerType !== undefined
        ? undefined
        : opts?.ownerId !== undefined
          ? this.getUnit('player', opts.ownerId)
          : opts?.ownerType === 'player'
            ? this.getUnit('player', this.selfId || 1)
            : undefined
  const isSelfOwner =
    ownerUnit?.unitType === 'player' && (ownerUnit.id === this.selfId || this.selfId === 0)

  // D2Client 0x6FB63208..0x6FB6322B: initial velocity = Vel + trunc(slvl * VelLev / 8) (NO MaxVel clamp!).
  // Flags & 0x10 (opts.rawVelocity): raw fixed-point velocity before *75/100 (no << 8).
  const velLev = data.velLev ?? 0
  let preSlowVel: number
  if (opts?.rawVelocity !== undefined && Number.isFinite(opts.rawVelocity)) {
    preSlowVel = Math.trunc(opts.rawVelocity)
  } else {
    let effVel = data.vel + Math.trunc((level * velLev) / 8)
    if (opts?.velocity !== undefined && Number.isFinite(opts.velocity)) {
      effVel = opts.velocity
    }
    preSlowVel = effVel > 0 ? effVel << 8 : 0
  }

  // D2Client 0x6FB63233..0x6FB63289: SlowMissiles (state 0x57 = 87, stat 0xA1 = 161) applies to ANY owner
  // when Missiles.txt CanSlow (dwFlags bit 3) is set: scales velocity by nSlowPct/100 BEFORE *75/100,
  // and later extends range by range += trunc(range * 100 / nSlowPct) at 0x6FB63450..0x6FB6346B.
  let nSlowPct = 100
  const canSlow = rawRow?.canSlow ?? data.canSlow ?? true
  if (ownerUnit && canSlow && ownerUnit.states?.has(87)) {
    const rawStat161 =
      ownerUnit.stats?.get(161) || (isSelfOwner ? (this._self.stats.get(161) ?? 0) : 0)
    // Skills.txt #17 Slow Missiles sets aurastat1=skill_handofathena (161) = 33; default 33 when state 87
    // arrived via S2C 0xA8 without a separate stat 161 packet.
    nSlowPct = rawStat161 > 0 ? rawStat161 : 33
    if (preSlowVel > 0 && nSlowPct !== 100) {
      preSlowVel = Math.trunc((preSlowVel * nSlowPct) / 100)
    }
  }
  const dwVelocity = preSlowVel > 0 ? Math.trunc((preSlowVel * 75) / 100) : 0
  const speedSubTilesPerTick = dwVelocity > 0 ? (16 * dwVelocity) / 65536 : 0

  let aimX = targetX
  let aimY = targetY
  // D2Client 0x6FB632ED..0x6FB633B6: for moving missiles (dwVelocity > 0), same-tile aim uses owner's
  // 8-way facing offset (0x6FB50B30), and |dx| >= 100 || |dy| >= 100 aborts creation (returns NULL).
  if (
    dwVelocity > 0 &&
    !(Math.hypot(targetX - startX, targetY - startY) <= 1e-5 && opts?.verticalDescentPerTick !== undefined && opts.verticalDescentPerTick > 0)
  ) {
    if (Math.hypot(aimX - startX, aimY - startY) <= 1e-5 && ownerUnit) {
      const dir8 = (ownerUnit.direction >> 3) & 7
      aimX = startX + SAME_TILE_FACING_DX_0x6FB50B30[dir8]!
      aimY = startY + SAME_TILE_FACING_DY_0x6FB50B30[dir8]!
    }
    const deltaIntX = Math.abs(Math.floor(aimX) - Math.floor(startX))
    const deltaIntY = Math.abs(Math.floor(aimY) - Math.floor(startY))
    if (deltaIntX >= 100 || deltaIntY >= 100) {
      const aborted = new ClientUnit({
        unitType: 'missile',
        id,
        classId,
        name: cleanKey,
        x: startX,
        y: startY,
        mode: 1,
        direction: opts?.direction !== undefined ? opts.direction & 0x3f : 0,
        ownerType: opts?.ownerType,
        ownerId: opts?.ownerId,
      })
      aborted.missileKey = cleanKey
      aborted.aborted = true
      return aborted
    }
  }

  const dx = aimX - startX
  const dy = aimY - startY
  const dist = Math.hypot(dx, dy)
  const dir64 =
    opts?.direction !== undefined
      ? opts.direction & 0x3f
      : dir64FromPoints(
          startX,
          startY,
          aimX,
          aimY,
          ownerUnit && Number.isInteger(ownerUnit.direction) ? ownerUnit.direction & 0x3f : 0,
        )

  let vx = 0
  let vy = 0
  if (
    speedSubTilesPerTick > 0 &&
    !(dist <= 1e-5 && opts?.verticalDescentPerTick !== undefined && opts.verticalDescentPerTick > 0)
  ) {
    if (dist > 1e-5) {
      vx = (dx / dist) * speedSubTilesPerTick
      vy = (dy / dist) * speedSubTilesPerTick
    } else if (ownerUnit) {
      const dir8 = ((ownerUnit.direction ?? 0) >> 3) & 7
      const fdx = SAME_TILE_FACING_DX_0x6FB50B30[dir8]!
      const fdy = SAME_TILE_FACING_DY_0x6FB50B30[dir8]!
      const flen = Math.hypot(fdx, fdy) || 1
      vx = (fdx / flen) * speedSubTilesPerTick
      vy = (fdy / flen) * speedSubTilesPerTick
    } else {
      vx = speedSubTilesPerTick
      vy = 0
    }
  }

  const totalFrames = Math.max(1, data.animLen || 1)
  const animSpeed = Math.max(1, data.animSpeed || 16)
  const loopAnim = opts?.loopAnim ?? (data.loopAnim !== 0)
  // 1.13c D2Client.dll 0x6FB63408..0x6FB63488 (Issues #1091, #1132, #1514):
  // - If dwFlags & 0x8000 (opts.maxTicks): range = opts.maxTicks
  // - Else:
  //   range = data.range + level * data.levRange
  //   if (dwFlags & 0x08 && row.subLoop): range += (subStop - subStart) * opts.subLoopCount
  //   if (nSlowPct != 0 && nSlowPct != 100): range += trunc(range * 100 / nSlowPct) (0x6FB63450..0x6FB6346B)
  // - If dwFlags & 0x200 (opts.startFrameOffset): range -= opts.startFrameOffset
  let computedRange: number
  if (opts?.maxTicks !== undefined) {
    computedRange = opts.maxTicks
  } else {
    computedRange = data.range + level * (data.levRange ?? 0)
    if (
      opts?.subLoopCount !== undefined &&
      opts.subLoopCount !== 0 &&
      rawRow?.subLoop &&
      (opts.missileCreateFlags === undefined || (opts.missileCreateFlags & 0x08) !== 0)
    ) {
      const subSpan = (rawRow.subStop ?? 0) - (rawRow.subStart ?? 0)
      computedRange += subSpan * opts.subLoopCount
    }
    const effRangeSlowPct =
      opts?.rangePct !== undefined && opts.rangePct !== 0 ? opts.rangePct : nSlowPct
    if (effRangeSlowPct !== 0 && effRangeSlowPct !== 100) {
      computedRange += Math.trunc((computedRange * 100) / effRangeSlowPct)
    }
  }
  if (opts?.startFrameOffset !== undefined && opts.startFrameOffset !== 0) {
    computedRange -= opts.startFrameOffset
  }
  const maxTicks = Math.max(1, computedRange)

  const unit = new ClientUnit({
    unitType: 'missile',
    id,
    classId,
    name: cleanKey,
    x: startX,
    y: startY,
    mode: 1,
    direction: dir64,
    ownerType: opts?.ownerType,
    ownerId: opts?.ownerId,
  })
  unit.missileKey = cleanKey
  unit.rawOwnerType = opts?.rawOwnerType
  unit.missileCreateFlags = opts?.missileCreateFlags
  unit.targetX = aimX
  unit.targetY = aimY
  if (opts?.targetUnit !== undefined) {
    unit.homingTarget = opts.targetUnit
    if (rawRow?.pCltHitFunc === 13) {
      unit.cltCountdown = 1
    }
  }
  unit.vx = vx
  unit.vy = vy
  unit.accel = data.accel ?? 0
  unit.dwVelocity = dwVelocity
  unit.dwMaxVelocity = (data.maxVel ?? 0) << 8
  unit.dwAccel = data.accel ?? 0
  unit.dwAccelCounter = 0
  if (opts?.fixedDirection === true) {
    unit.fixedDirection = true
  }
  unit.ageTicks = 0
  unit.maxTicks = maxTicks
  // 1.13c D2Client.dll 0x6FB6348D..0x6FB634A8 (#10837) & 0x6FB63527..0x6FB6353F (Issue #1511):
  // Activate is the minimum elapsed frame count before unit collision activates (unit.ageTicks >= cltActivateTicks).
  const activateVal = opts?.activateOverride ?? rawRow?.activate ?? data.activate ?? 0
  unit.cltActivateTicks = Math.max(0, activateVal)
  const initStepsVal = rawRow?.initSteps ?? data.initSteps ?? 0
  unit.initSteps = initStepsVal
  if (initStepsVal !== 0) {
    unit.clientInitStepsFlag = true
  }
  if (opts?.subLoopCount !== undefined) {
    unit.subLoops = opts.subLoopCount
  }
  unit.xoffset = rawRow?.xoffset ?? data.xoffset ?? 0
  unit.yoffset = rawRow?.yoffset ?? data.yoffset ?? 0
  unit.zoffset = rawRow?.zoffset ?? data.zoffset ?? 0
  const randStart = rawRow?.randStart ?? 0
  const rawInitFrame = opts?.initialFrame ?? opts?.startFrameOffset
  const initFrame =
    rawInitFrame !== undefined
      ? ((rawInitFrame % totalFrames) + totalFrames) % totalFrames
      : randStart > 0
        ? id % Math.min(totalFrames, randStart)
        : 0
  unit.initialFrame = rawInitFrame !== undefined || randStart > 0 ? initFrame : undefined
  unit.frame = initFrame
  unit.totalFrames = totalFrames
  unit.animSpeed = animSpeed
  unit.loopAnim = loopAnim
  unit.numDirections = data.numDirections || 1
  // Missiles.txt SubLoop / SubStart / SubStop (D2MissilesTxt +0x180/+0x181/+0x182, read by the D2Client missile
  // creator at 0x6FB63441). Every value comes from the row (Issue #1092); an empty SubStart cell is 0 in the
  // compiled table, which the canonical rows encode by omitting the field.
  if (rawRow?.subLoop && rawRow.subStop !== undefined) {
    unit.subLoop = Number(rawRow.subLoop)
    unit.subStart = rawRow.subStart ?? 0
    unit.subStop = rawRow.subStop
  }
  unit.explosionMissile = data.explosionMissile || ''
  unit.alwaysExplode = Boolean(rawRow?.alwaysExplode)
  unit.hitUnitIds = new Set<number>()
  unit.piercedTargets = unit.hitUnitIds
  unit.altitude = opts?.altitude
  unit.verticalDescentPerTick = opts?.verticalDescentPerTick
  if (opts?.trajectoryFlags !== undefined) {
    unit.trajectoryFlags = opts.trajectoryFlags
  }
  unit.missileSeed = opts?.missileSeed ? { lo: opts.missileSeed.lo >>> 0, hi: opts.missileSeed.hi >>> 0 } : undefined
  const defaultLowSeed = (Math.imul(id, 0x9e3779b9) ^ Math.imul(this.frameCount + 1, 0x85ebca6b)) >>> 0
  SEED_InitLowSeed(unit.seed, opts?.missileSeed ? opts.missileSeed.lo >>> 0 : defaultLowSeed)
  if (opts?.missileSeed?.hi !== undefined) {
    unit.seed.hi = opts.missileSeed.hi >>> 0
  }
  // D2Client 0x6FB63570 (flags & 0x2000): random 64-way direction via unit.seed.
  if (opts?.randomDirection === true) {
    unit.direction = SEED_RollLimitedRandomNumber(unit.seed, 64) & 0x3f
  }
  // 1.13c lobbed missiles (0x6FB6359C flags & 0x400 distance-clamped range, 0x6FB635DC flags & 0x100 ballistic Z lob + dir lock):
  const isLobbedMissile113c =
    opts?.lob === true ||
    cleanKey === 'bomb in air' ||
    cleanKey === 'shock field in air' ||
    cleanKey === 'baal spawn monsters' ||
    opts?.sourceSkillId === 251 ||
    opts?.sourceSkillId === 286 ||
    cleanKey === 'pantherpotorange' ||
    cleanKey === 'pantherpotgreen' ||
    cleanKey === 'oilpotion' ||
    cleanKey === 'explosivepotion' ||
    cleanKey === 'fulminatingpotion' ||
    cleanKey === 'rancidgasepotion' ||
    cleanKey === 'chokinggaspoition' ||
    cleanKey === 'stranglinggaspotion'
  const shouldClampLobRange =
    opts?.lobClampRange !== false &&
    (opts?.lobClampRange === true || isLobbedMissile113c) &&
    opts?.maxTicks === undefined &&
    dwVelocity > 0
  if (shouldClampLobRange) {
    // 0x6FB6359C (flags & 0x400): clamps distance 0 -> 1 inside lobFrames so zero-distance lobs never skip clamping.
    const frames = lobFrames(dist, dwVelocity)
    unit.maxTicks = frames
    unit.vx = (aimX - startX) / frames
    unit.vy = (aimY - startY) / frames
  }
  if (isLobbedMissile113c && dwVelocity > 0) {
    const frames = unit.maxTicks
    const lobHeight = opts?.lobHeight !== undefined ? Math.max(0, opts.lobHeight) : 0x1e
    unit.alwaysExplode = true
    unit.traj3d = lobTraj3d(frames, lobHeight, opts?.lobAz ?? LOB_DEFAULT_AZ)
    // 0x6fb635f5: the create steps the new trajectory once (0x6fb77fb0).
    unit.altitude = stepTraj3dZ(unit.traj3d)
    // 0x6fb635fa..0x6fb63615: flag 0x100 sets direction = (tx + ty) & 0x3f and locks direction (#10520(path, 0)).
    if (opts?.direction === undefined) {
      unit.direction = (Math.floor(aimX) + Math.floor(aimY)) & 0x3f
    }
    unit.fixedDirection = true
  }
  // 1.13c Missiles.txt Pierce column (D2Client.dll 0x6FB6363C -> 0x6FB60A60):
  // Only Missiles.txt Pierce=1 rows can pierce (guidedarrow #86 has Pierce=0 in 1.13c!).
  // Reads stat 156 (item_pierce) + stat 166 (skill_pierce) without double-counting self stats;
  // owner stat 328 (0x148) is the RNG LOW SEED passed to SEED_InitLowSeed (0x6FB60AFC..0x6FB60B0F), NOT pierce%!
  // Remote players (0x6FB60AE6..0x6FB60AFA) force totalPiercePct = 100 (0x64) with lowSeed = 0 when stat156+stat166 > 0.
  const canPierce = Boolean(rawRow?.pierce)
  unit.canPierce = canPierce
  unit.pierceCount = 0
  if (typeof opts?.pierceRemaining === 'number') {
    const rem = canPierce ? Math.min(4, Math.max(0, Math.floor(opts.pierceRemaining))) : 0
    unit.pierceRemaining = rem
    unit.pierce = rem > 0
  } else if (opts?.pierce !== undefined) {
    unit.pierce = opts.pierce
  } else if (canPierce) {
    const pierceOwner =
      ownerUnit ??
      (opts?.rawOwnerType === undefined && opts?.ownerId === undefined && !opts?.ownerType
        ? this.getUnit('player', this.selfId || 1)
        : undefined)
    const isSelfPierceOwner =
      pierceOwner?.unitType === 'player' && (pierceOwner.id === this.selfId || this.selfId === 0)
    const ownerStat166 = pierceOwner?.stats?.get(166) ?? 0
    const ownerStat156 = pierceOwner?.stats?.get(156) ?? 0
    const selfStat166 = isSelfPierceOwner && ownerStat166 === 0 ? (this._self.stats.get(166) ?? 0) : 0
    const selfStat156 = isSelfPierceOwner && ownerStat156 === 0 ? (this._self.stats.get(156) ?? 0) : 0
    const statPierce = ownerStat166 + ownerStat156 + selfStat166 + selfStat156
    const ownerAny = pierceOwner as unknown as Record<string, unknown> | undefined
    const propSkillPierce = typeof ownerAny?.skill_pierce === 'number' ? ownerAny.skill_pierce : 0
    const propItemPierce = typeof ownerAny?.item_pierce === 'number' ? ownerAny.item_pierce : 0
    const propPiercePct =
      typeof ownerAny?.pierceChancePct === 'number'
        ? ownerAny.pierceChancePct
        : typeof ownerAny?.pierce === 'number'
          ? ownerAny.pierce
          : ownerAny?.pierce === true
            ? 100
            : 0
    let pierceSlvl = 0
    if (ownerAny?.skills instanceof Map) {
      pierceSlvl = Number(ownerAny.skills.get(33) ?? 0)
    } else if (ownerAny?.skills && typeof ownerAny.skills === 'object') {
      pierceSlvl = Number((ownerAny.skills as Record<number, unknown>)[33] ?? 0)
    }
    if (pierceSlvl <= 0 && pierceOwner) {
      pierceSlvl = (pierceOwner.stats.get(107, 33) ?? 0) + (pierceOwner.stats.get(97, 33) ?? 0)
    }
    if (pierceSlvl <= 0 && isSelfPierceOwner) {
      pierceSlvl = this._self.skills.get(33) ?? 0
    }
    const passivePiercePct =
      pierceSlvl > 0 && statPierce === 0 && propSkillPierce === 0
        ? calculatePierceStats(pierceSlvl, opts?.sourceSkillId).chancePct
        : 0
    const rawPierceTotal = statPierce + propSkillPierce + propItemPierce + propPiercePct + passivePiercePct
    const isRemotePlayerOwner =
      pierceOwner !== undefined &&
      pierceOwner.unitType === 'player' &&
      this.selfId > 0 &&
      pierceOwner.id !== this.selfId
    const totalPiercePct =
      rawPierceTotal > 0
        ? isRemotePlayerOwner
          ? 100
          : Math.min(100, rawPierceTotal)
        : 0
    let nPierce = 0
    if (totalPiercePct > 0) {
      // 0x6FB60AE6..0x6FB60B46: local player/monster seeds pierce LCG from owner stat 0x148 (328);
      // remote player seeds from 0 with totalPiercePct = 100 -> 4 pierces.
      const pierceSeed: D2SeedStrc = { lo: 0, hi: 666 }
      const rawOwnerSeed328 = isRemotePlayerOwner
        ? 0
        : (pierceOwner?.stats.get(328) ??
          (isSelfPierceOwner ? (this._self.stats.get(328) ?? 0) : 0))
      if (rawOwnerSeed328 !== 0 || isRemotePlayerOwner) {
        SEED_InitLowSeed(pierceSeed, rawOwnerSeed328 >>> 0)
      } else {
        pierceSeed.lo = unit.seed.lo
        pierceSeed.hi = unit.seed.hi
      }
      for (let i = 0; i < 4; i++) {
        if (SEED_RollLimitedRandomNumber(pierceSeed, 100) >= totalPiercePct) break
        nPierce++
      }
    }
    unit.pierceRemaining = nPierce
    unit.pierce = nPierce > 0
  } else {
    unit.pierceRemaining = 0
    unit.pierce = false
  }
  unit.originX = opts?.originX ?? startX
  unit.originY = opts?.originY ?? startY
  unit.jitterIndex = opts?.jitterIndex
  unit.emitterKind = opts?.emitterKind ?? (cleanKey === 'frozenorb' ? 'frozenorb' : undefined)
  unit.startedAtMs = Date.now()
  unit.startedAtTick = this.frameCount
  unit.sourceSkillId = opts?.sourceSkillId
  unit.skillLevel = level
  if (opts?.noLight === true) unit.missileNoLight = true

  if (opts?.sinuousSeed !== undefined) {
    // 1.13c D2Client.dll 0x6FAF0200 (`#280 Royal Strike` tier 2 `royalstrikechainlightning`):
    // clamps range >= 78 to 77 and populates sinuous zigzag waypoints (`0x6FB86500`/`0x6FB864E0`, flip every 15 steps).
    if (unit.maxTicks > 0x4d) {
      unit.maxTicks = 0x4d
    }
    const waypoints = computeSinuousPath0x6FAF0200(
      startX,
      startY,
      aimX,
      aimY,
      unit.maxTicks,
      opts.sinuousSeed,
    )
    unit.pathWaypoints = waypoints
    unit.pathWaypointIndex = 0
    if (waypoints.length > 0 && speedSubTilesPerTick > 0) {
      const wp0 = waypoints[0]!
      const wpDx = wp0.x - startX
      const wpDy = wp0.y - startY
      const wpDist = Math.hypot(wpDx, wpDy)
      if (wpDist > 1e-5) {
        unit.vx = (wpDx / wpDist) * speedSubTilesPerTick
        unit.vy = (wpDy / wpDist) * speedSubTilesPerTick
        unit.direction = dir64FromPoints(startX, startY, wp0.x, wp0.y, unit.direction)
      }
    }
  } else if (opts?.blessedHammerPath === true) {
    // 1.13c D2Common.#10647(pPath, 0x0E) + #10334 -> PATH_ComputePathBlessedHammer (0x6FDB6920):
    // 77-waypoint cursor-independent outward spiral using exact Fog.dll #10083/#10084 LUT.
    unit.pathType = 0x0e
    const waypoints = PATH_ComputePathBlessedHammer_6FDB6920(startX, startY, fogCos, fogSin)
    unit.pathWaypoints = waypoints
    unit.pathWaypointIndex = 0
    if (waypoints.length > 0 && speedSubTilesPerTick > 0) {
      const wp0 = waypoints[0]!
      const wpDx = wp0.x - startX
      const wpDy = wp0.y - startY
      const wpDist = Math.hypot(wpDx, wpDy)
      if (wpDist > 1e-5) {
        unit.vx = (wpDx / wpDist) * speedSubTilesPerTick
        unit.vy = (wpDy / wpDist) * speedSubTilesPerTick
        if (!unit.fixedDirection) {
          unit.direction = dir64FromPoints(startX, startY, wp0.x, wp0.y, unit.direction)
        }
      }
    }
  } else if (
    opts?.skipChargedBoltPath !== true &&
    (cleanKey === 'chargedbolt' ||
      cleanKey === 'chargedstrikebolt' ||
      cleanKey === 'clawsofthunderbolt' ||
      cleanKey === 'sentrychargedbolt' ||
      cleanKey === 'imp charged bolt' ||
      cleanKey === 'lightunique' ||
      cleanKey === 'buglightning' ||
      cleanKey === 'diabwallmaker' ||
      cleanKey === 'catapultchargedballbolt' ||
      cleanKey === 'radamentholybolt' ||
      cleanKey === 'vines' ||
      ((cleanKey === 'lightjavalinexplosion' ||
        cleanKey === 'advlightjavexplode' ||
        cleanKey === 'firestormmaker' ||
        cleanKey === 'twister' ||
        cleanKey === 'tornado') &&
        (opts?.jitterIndex !== undefined || opts?.chargedBoltSeed !== undefined)))
  ) {
    // 1.13c SKILLS_InitChargedBolt (0x6FC61F50), SKILLS_CltInitChargedBolt (0x6FB23B60, 0x4D cap),
    // CltHit46 init callback (0x6FB60290, 0xFF cap), & SKILLS_CltInitDiabWallMaker (0x6FB06D00):
    // 0x6FB23B74..0x6FB23B87 clamps BOTH remaining and total frames unconditionally to 0x4D (77) when >= 0x4E (78);
    // 0x6FB23B90..0x6FB23B9C seeds lowSeed = D2Common.#10983(pPath) (uint16 targetX after 0x6FB50B30) + nInitArg, hiSeed = 0x29A.
    const maxCbSteps =
      opts?.chargedBoltMaxSteps ?? (cleanKey === 'catapultchargedballbolt' ? 0xff : 0x4d)
    if (unit.maxTicks > maxCbSteps) {
      unit.maxTicks = maxCbSteps
    }
    const nInitArg = opts?.jitterIndex ?? 0
    const lowSeed =
      opts?.chargedBoltSeed !== undefined
        ? opts.chargedBoltSeed >>> 0
        : (((Math.floor(aimX) & 0xffff) + nInitArg) >>> 0)
    let useChargedBoltPath = true
    let pathLowSeed = lowSeed
    let pathHighSeed = 0x29a
    if (cleanKey === 'diabwallmaker') {
      // 1.13c SKILLS_CltInitDiabWallMaker (0x6FB06D00):
      // Seeds missile RNG from targetX + jitterIndex (hi = 666), then rolls RAND(100):
      // < 20 (20%): SKIPS PATHTYPE_CHARGEDBOLT (straight-line missile);
      // >= 20 (80%): uses PATHTYPE_CHARGEDBOLT with post-roll RNG state.
      const wallSeed: D2SeedStrc = { lo: 0, hi: 666 }
      SEED_InitLowSeed(wallSeed, lowSeed)
      const roll = SEED_RollLimitedRandomNumber(wallSeed, 100)
      if (roll < 20) {
        useChargedBoltPath = false
      } else {
        pathLowSeed = wallSeed.lo
        pathHighSeed = wallSeed.hi
      }
    }
    if (useChargedBoltPath) {
      unit.pathType = 0x0a
      const waypoints = PATH_ComputePathChargedBolt_6FDB6AA0(
        startX,
        startY,
        aimX,
        aimY,
        Math.min(unit.maxTicks, maxCbSteps),
        pathLowSeed,
        pathHighSeed,
      )
      unit.pathWaypoints = waypoints
      unit.pathWaypointIndex = 0
      if (waypoints.length > 0 && speedSubTilesPerTick > 0) {
        const wp0 = waypoints[0]!
        const wpDx = wp0.x - startX
        const wpDy = wp0.y - startY
        const wpDist = Math.hypot(wpDx, wpDy)
        if (wpDist > 1e-5) {
          unit.vx = (wpDx / wpDist) * speedSubTilesPerTick
          unit.vy = (wpDy / wpDist) * speedSubTilesPerTick
          if (!unit.fixedDirection) {
            unit.direction = dir64FromPoints(startX, startY, wp0.x, wp0.y, unit.direction)
          }
        }
      }
    }
  }

  this._units.set(unit.key, unit)

  // 1.13c D2Client.dll MISSMODE_CltDo09_MeteorCenter (0x6fb68f00):
  // meteorcenter (#101), vampiremeteorcenter (#133), and royalstrikemeteorcenter (#564) are stationary
  // AlwaysExplode=1 controllers; their CltSubMissile1 (`meteor`) and CltSubMissile2 (`meteortail`) are
  // spawned on elapsed === 0 inside `CltDo[9]` (`stepMissileUnitImpl`), covering both local cast and S2C 0x73.
  if (
    cleanKey === 'meteorcenter' ||
    cleanKey === 'vampiremeteorcenter' ||
    cleanKey === 'royalstrikemeteorcenter'
  ) {
    unit.vx = 0
    unit.vy = 0
    unit.alwaysExplode = true
  } else if (
    (cleanKey === 'meteor' ||
      cleanKey === 'vampiremeteor' ||
      cleanKey === 'royalstrikemeteor') &&
    opts?.expandSubMissiles !== false
  ) {
    const descentFrames = Math.max(1, unit.maxTicks - 1)
    const skyX = targetX - (15 * descentFrames) / 32
    const skyY = targetY
    const initAlt = opts?.altitude ?? 25 * descentFrames
    unit.originX = targetX
    unit.originY = targetY
    unit.x = skyX
    unit.y = skyY
    unit.altitude = initAlt
    unit.vx = 15 / 32
    unit.vy = 0
    unit.pierce = true
    unit.alwaysExplode = true
    const tailKey =
      cleanKey === 'royalstrikemeteor' ? 'royalstrikemeteortail' : 'meteortail'
    const tail = this.spawnMissileByKey(tailKey, skyX, skyY, targetX, targetY, {
      ownerType: opts?.ownerType,
      ownerId: opts?.ownerId,
      sourceSkillId: opts?.sourceSkillId ?? 56,
      skillLevel: level,
      maxTicks: unit.maxTicks,
      altitude: initAlt,
      originX: targetX,
      originY: targetY,
      pierce: true,
      expandSubMissiles: false,
    })
    tail.vx = 15 / 32
    tail.vy = 0
    tail.alwaysExplode = false
    tail.explosionMissile = ''
  }

  const spawnSoundEntry = getMissileSoundEntry113c(classId > 0 ? classId : cleanKey)
  this.emitMissileSpawnSound({
    missileId: classId > 0 ? classId : cleanKey,
    entityId: unit.id,
    x: unit.x,
    y: unit.y,
  })
  // D2Client.dll 0x6FB636E4..0x6FB63700: when TravelSound starts on a missile with an owner,
  // stop sound 0x13A (314 = `weapon_bow_draw_1`) on the owner unit.
  if (spawnSoundEntry && spawnSoundEntry.travelSound > 0 && ownerUnit) {
    this.pushSoundRequest({
      kind: 'unit-sound-stop',
      soundId: 0x13a,
      unitId: ownerUnit.id,
      unit: {
        unitType: ownerUnit.unitType,
        id: ownerUnit.id,
        x: ownerUnit.x,
        y: ownerUnit.y,
      },
      x: ownerUnit.x,
      y: ownerUnit.y,
    })
  }

  return unit
}

export function resolveRangedAttackMissileKey113c(
  world: ClientWorldInternal,
  caster: ClientUnit,
  _mode = caster.mode,
): 'magicarrow' | 'explodingarrow' | 'arrow' | 'bolt' | undefined {
  return resolveBowArrowModifier0x6FDA0D40(world, caster)?.missileKey
}

/**
 * 1.13c `SkillCltDoFunc[24]` (`0x6FB24D50` -> `0x6FB24930`, `#41 Inferno` & `#230 Arctic Blast`):
 * Spawns 1 flame/cold stream missile immediately on every Do/channel tick (NO priming skip, NO `+0.5` offset),
 * choosing `cltmissilea` vs `cltmissileb` via `SEED_RollLimitedRandomNumber(caster.seed, 2)`,
 * evaluating `calc1 = ln12 / 2`, and scaling `animSpeed = (AnimLen << 8) / calc1` (`animSpeed` in 1/16ths)
 * for BOTH `#41` and `#230`.
 */
export function spawnCltDo24InfernoTick0x6FB24930(
  world: ClientWorldInternal,
  caster: ClientUnit,
  skillId: 41 | 230,
  targetX: number,
  targetY: number,
  skillLevel: number,
): ClientUnit {
  const sLvl = Math.max(1, skillLevel)
  const maxTicks =
    skillId === 230 ? arcticBlastRangeFrames113c(sLvl) : infernoFlameRangeFrames113c(sLvl)
  const variant = SEED_RollLimitedRandomNumber(caster.seed, 2)
  const mKey =
    skillId === 230
      ? variant === 0
        ? 'arcticblast1'
        : 'arcticblast2'
      : variant === 0
        ? 'infernoflame1'
        : 'infernoflame2'
  const rawDx = targetX - caster.x
  const rawDy = targetY - caster.y
  const rawDist = Math.hypot(rawDx, rawDy)
  const angle =
    rawDist > 0.05
      ? Math.atan2(rawDy, rawDx)
      : (((caster.direction ?? 0) & 63) / 64) * Math.PI * 2
  const aimX = caster.x + Math.cos(angle) * 16
  const aimY = caster.y + Math.sin(angle) * 16
  const m = world.spawnMissileByKey(mKey, caster.x, caster.y, aimX, aimY, {
    ownerType: caster.unitType,
    ownerId: caster.id,
    sourceSkillId: skillId,
    skillLevel: sLvl,
    maxTicks,
    pierce: true,
  })
  const animLen = getMissileTxtData(mKey).animLen || 16
  // 0x6FB23BC0: (AnimLen << 8) / calc1 in 1/256ths -> animSpeed in 1/16ths = Math.max(1, Math.floor((animLen * 16) / maxTicks))
  m.animSpeed = Math.max(1, Math.floor((animLen * 16) / Math.max(1, maxTicks)))
  return m
}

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
    (corpse as any).revivable === false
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

function findFreePlacementCell113c(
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

export function isCrossbowEquippedImpl(this: ClientWorldInternal, caster: ClientUnit): boolean {
  if (resolveRangedAttackMissileKey113c(this, caster) === 'bolt') {
    return true
  }
  if (caster.unitType === 'player') {
    const isSelf = caster.id === this.selfId || this.selfId === 0
    if (isSelf) {
      const eqWeapon =
        this._containers.equipmentBySlot.get(4) ?? this._containers.equipmentBySlot.get(5)
      if (eqWeapon) {
        const code = (eqWeapon.code ?? '').trim().toLowerCase()
        if (CROSSBOW_ITEM_CODES.has(code)) return true
      }
    }
    const activeEq = this.resolvePlayerActiveEquipment?.(caster.id, isSelf)
    if (activeEq) {
      for (const item of activeEq) {
        const code = (item.code ?? '').trim().toLowerCase()
        if (CROSSBOW_ITEM_CODES.has(code)) return true
      }
    }
    const casterAny = caster as unknown as Record<string, unknown>
    if (casterAny.isCrossbow === true) return true
    const weaponCode =
      casterAny.weaponCode ?? casterAny.equippedWeaponCode ?? caster.itemCode ?? caster.itemData?.code
    if (typeof weaponCode === 'string' && CROSSBOW_ITEM_CODES.has(weaponCode.trim().toLowerCase())) {
      return true
    }
    const weaponType = casterAny.equippedWeaponType ?? casterAny.weaponItemType
    if (
      typeof weaponType === 'string' &&
      (weaponType.toLowerCase() === 'crossbow' || weaponType.toLowerCase() === 'xbow')
    ) {
      return true
    }
  }
  return false
}

/**
 * Sequence frames of the two Double Throw (`#140`) throw events (`BASQ` sequence 8 = {TH, TH}): the first lies
 * at or before frame 5, the second after it — the threshold `D2Common.#10641` (`0x6FD81C84` `cmp eax, 5`) uses
 * to switch from the composit weapon to the other hand.
 */
const DOUBLE_THROW_EVENT_FRAMES_113C: readonly [number, number] = [3, 8]

export function resolveThrowMissileKeyForCasterImpl(
  this: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  checkSkill = false,
  seqFrame = 0,
): string | null {
  // D2Common.#10641 (0x6FD81B90) active weapon -> D2Common.#10321 (0x6FD72F50) Items.txt `missiletype`.
  const weapon = resolveActivePlayerWeapon0x6FD81B90(this, caster, skillId, checkSkill, seqFrame)
  if (!weapon) return null
  const missileId = resolveItemMissileTypeId0x6FD72F50(weapon)
  if (missileId <= 0) return null
  return resolveMissileNameById113c(missileId)
}

export function resolveCastActionFrameDelayMsImpl(
  this: ClientWorldInternal,
  unit: ClientUnit,
  mode: number,
  skillId: number,
  _seqNum: number,
  stepSpeed256: number,
  durationMs: number,
): number {
  if (unit.unitType !== 'player') return 0
  if (
    skillId === 159 ||
    skillId === 161 ||
    skillId === 162 ||
    skillId === 166 ||
    skillId === 167 ||
    skillId === 176 ||
    skillId === 180 ||
    skillId === 198 ||
    skillId === 206 ||
    skillId === 216 ||
    skillId === 284 ||
    skillId === 287 ||
    skillId === 288 ||
    skillId === 293 ||
    skillId === 294 ||
    skillId === 301 ||
    skillId === 303 ||
    skillId === 304 ||
    skillId === 305 ||
    skillId === 307 ||
    skillId === 314 ||
    skillId === 320 ||
    skillId === 325 ||
    skillId === 352
  ) {
    return 0
  }
  const step = stepSpeed256 > 0 ? stepSpeed256 : 256
  const isSelf = unit.id === this.selfId || this.selfId === 0
  const wclass = resolvePlayerWeaponClassForUnit113c(this, unit)
  if (mode === 18) {
    // SQ sequence clips (mode 18): walk the canonical SequenceTbls.cpp player sequence
    // with the unit's equipped weapon class and fire on the first event frame.
    const maxTicks = Math.max(1, Math.ceil(durationMs / 40))
    for (let ticks = 0; ticks <= maxTicks; ticks += 1) {
      const rec = resolveSkillSequenceFrame(skillId, wclass, ticks, step)
      if (rec && rec.event !== 0) return Math.min(durationMs, ticks * 40)
    }
    return 0
  }
  const eff = resolveEffectiveUnitGfx113c({
    unitType: 'player',
    classId: unit.classId,
    mode,
    hasState: (st) => unit.states.has(st) || (isSelf && this._self.states.has(st)),
  })
  const morphMonsterClassId = eff.transformed && eff.unitType === 'monster' ? eff.classId : undefined
  const clip = getCharAnimClip113c(unit.classId, mode, {
    weaponClass: wclass,
    morphMonsterClassId,
  })
  const actionFrame = clip?.actionFrame ?? 0
  if (!(actionFrame > 0)) return 0
  return Math.min(durationMs, computeActionFrameTicks(actionFrame, step) * 40)
}

/** Skills.txt cltdofunc-25 rows whose client handler also applies warcry states / cast overlays (section 8). */
const CLTDO25_WARCRY_SKILLS: ReadonlySet<number> = new Set([130, 138, 146, 149, 154, 155])

/**
 * 0x6FB50DB0(0) / D2Game sub_6FD14170: 64 creates of `missileKey` from (centerX, centerY) toward the 64-entry
 * radius-30 offset table with an explicit velocity (param flag 4). `diabfire` (id 176) alternates param flag 0x4000,
 * so every second create has no light. Lifetime is the missile's own Range + LevRange*lvl.
 */
export function spawnCltDo25Ring113c(
  world: ClientWorldInternal,
  missileKey: string,
  centerX: number,
  centerY: number,
  velocity: number,
  opts: Pick<SpawnMissileOptions, 'ownerType' | 'ownerId' | 'sourceSkillId' | 'skillLevel'>,
): ClientUnit[] {
  const row = CANONICAL_113C_MISSILES[missileKey.trim().toLowerCase()]
  if (row === undefined) {
    return []
  }
  const out: ClientUnit[] = []
  for (const entry of cltDo25RingEntries113c(row.id)) {
    out.push(
      world.spawnMissileByKey(row.name, centerX, centerY, centerX + entry.dx, centerY + entry.dy, {
        ...opts,
        velocity,
        ...(entry.noLight ? { noLight: true } : {}),
      }),
    )
  }
  return out
}

/**
 * 1.13c `Skills.txt` rows with `cltdofunc = 54` (`0x6FB08C90` -> `0x6FB08370` -> `0x6FB06E10`, Issue #1173):
 * - `#178 FetishInferno`: `cltmissilea = 'fetishinferno1'` (#338), `cltmissileb = 'fetishinferno2'` (#339), `Param2 = 7`
 * - `#317 Baal Inferno`: `cltmissilea = 'baal inferno'` (#522), `cltmissileb = ''`, `Param2 = 12`
 * - `#319 MegademonInferno`: `cltmissilea = 'fetishinferno1'` (#338), `cltmissileb = 'fetishinferno2'` (#339), `Param2 = 7`
 * - `#323 Horror Arctic Blast`: `cltmissilea = 'frozenhorror arcticblast1'` (#531), `cltmissileb = 'frozenhorror arcticblast1'` (#531), `Param2 = 7`
 */
export interface CltDo54InfernoSpec113c {
  readonly cltMissileA: string
  readonly cltMissileB: string
  readonly param2: number
}

export const CLT_DO54_INFERNO_113C: Readonly<Record<number, CltDo54InfernoSpec113c>> = Object.freeze({
  178: Object.freeze({ cltMissileA: 'fetishinferno1', cltMissileB: 'fetishinferno2', param2: 7 }),
  317: Object.freeze({ cltMissileA: 'baal inferno', cltMissileB: '', param2: 12 }),
  319: Object.freeze({ cltMissileA: 'fetishinferno1', cltMissileB: 'fetishinferno2', param2: 7 }),
  323: Object.freeze({
    cltMissileA: 'frozenhorror arcticblast1',
    cltMissileB: 'frozenhorror arcticblast1',
    param2: 7,
  }),
})

const CLT_DO54_VEL_DELTA_TABLE_113C = [-2, -1, 0, 1, 2] as const

/**
 * `D2Common.#10739` (`0x6FD852F0`, `bSetDirImmediately = 0`): smooth turn toward `(targetX, targetY)`,
 * syncing `NpcMotionUnit.pDynamicPath` via `D2COMMON_10160_PathUpdateDirection` for monsters.
 */
function faceUnitToward0x6FD852F0(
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
function setUnitPathTargetPos0x6FD849D0(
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

function readSkillParam1_113c(caster: ClientUnit, skillId: number): number {
  if (caster.castState?.skillId === skillId && caster.castState.skillParam1 !== undefined) {
    return caster.castState.skillParam1
  }
  return caster.usedSkillParams?.skillId === skillId ? caster.usedSkillParams.param1 : 0
}

function writeSkillParam1_113c(caster: ClientUnit, skillId: number, val: number): void {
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

function readSkillParams12_113c(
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

interface SkillParams1234_113c {
  readonly param1: number
  readonly param2: number
  readonly param3?: number | undefined
  readonly param4?: number | undefined
}

function writeSkillParams1234_113c(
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

function readSkillParams1234_113c(caster: ClientUnit, skillId: number): SkillParams1234_113c {
  const cs = caster.castState?.skillId === skillId ? caster.castState : undefined
  const used = caster.usedSkillParams?.skillId === skillId ? caster.usedSkillParams : undefined
  return {
    param1: cs?.skillParam1 ?? used?.param1 ?? 0,
    param2: cs?.skillParam2 ?? used?.param2 ?? 0,
    param3: cs?.skillParam3 ?? used?.param3,
    param4: cs?.skillParam4 ?? used?.param4,
  }
}

const LEAP_PLAYER_FOOTPRINT_113C = 0x80
const LEAP_MONSTER_FOOTPRINT_113C = 0x100
const LEAP_PLAYER_COLMASK_113C = 0x1c09
const LEAP_MONSTER_COLMASK_113C = 0x3c01
const LEAP_CORPSE_FOOTPRINT_113C = 0x8000
const WW_LOOP_SOUND_ID_113C = 0x9e3 // 2531 (barbarian_whirlwind)
const LEAP_LAND_SOUND_ID_113C = 0x9d5 // 2517 (barbarian_leap_land)
const SPEECH_CODE_IMPOSSIBLE_113C = 0x13 // 19 ("I can't do that")

let monStatsIdToHcIdxCache: Map<string, number> | undefined

/** `D2Client.dll 0x6FB76B02..0x6FB76B3D`: resolves `MonStats.wBaseId` (`+0x02`) hcIdx (`-1` if invalid). */
function resolveMonsterBaseId0x6FB76B02(classId: number): number {
  if (!Number.isInteger(classId) || classId < 0 || classId >= MONSTATS_113C_ROWS.length) {
    return -1
  }
  const row = MONSTATS_113C_ROWS[classId]
  if (!row) return -1
  if (!row.baseId || row.baseId === row.id) return row.hcIdx
  if (!monStatsIdToHcIdxCache) {
    monStatsIdToHcIdxCache = new Map<string, number>()
    for (const r of MONSTATS_113C_ROWS) {
      if (r && r.id) monStatsIdToHcIdxCache.set(r.id, r.hcIdx)
    }
  }
  return monStatsIdToHcIdxCache.get(row.baseId) ?? -1
}

function resolveUnitPathUnit113c(
  world: ClientWorldInternal,
  unit: ClientUnit,
  createPlayerPath = true,
): PathUnit | null {
  if (unit.unitType === 'monster') {
    return world.npcMotion?.getUnit(unit.id) ?? null
  }
  if (unit.unitType === 'player') {
    if (!createPlayerPath) {
      return (
        (world as unknown as { _playerPathUnits?: Map<number, PathUnit> })._playerPathUnits?.get(
          unit.id,
        ) ?? null
      )
    }
    return world.resolvePathUnitForNpcMotion?.(0, unit.id) ?? null
  }
  return null
}

/** Syncs `unit.x`/`unit.y` to `npcMotion`, existing player `pDynamicPath`, and `_self` (if local). */
export function syncUnitPosToPath113c(world: ClientWorldInternal, unit: ClientUnit): void {
  const isSelf = unit.unitType === 'player' && (unit.id === world.selfId || world.selfId === 0)
  if (isSelf) {
    world._self.x = unit.x
    world._self.y = unit.y
  }
  if (unit.unitType === 'monster') {
    world.npcMotion?.syncSkillDisplacement(unit.id, unit.x, unit.y, unit.direction)
  } else if (unit.unitType === 'player') {
    const pathUnit = resolveUnitPathUnit113c(world, unit, false)
    const pPath = pathUnit?.pDynamicPath
    if (pathUnit && pPath) {
      const oldSx = pPath.dwPrecisionX >>> 16
      const oldSy = pPath.dwPrecisionY >>> 16
      const px = (Math.round(unit.x * 65536) + 0x8000) >>> 0
      const py = (Math.round(unit.y * 65536) + 0x8000) >>> 0
      const newSx = px >>> 16
      const newSy = py >>> 16
      const movedSubTile = newSx !== oldSx || newSy !== oldSy
      const hadFootprint =
        movedSubTile && pPath.pRoom !== null ? PATH_RemoveCollisionFootprintForUnit(pathUnit, true) : false
      const room = world.npcMotion?.findOrCreateRoomAt(newSx, newSy, pPath.pRoom) ?? null
      if (room) pPath.pRoom = room
      PATH_SetPrecisionX(pPath, px)
      PATH_SetPrecisionY(pPath, py)
      PATH_UpdateClientCoords(pPath)
      if (hadFootprint && pPath.pRoom !== null) {
        PATH_AddCollisionFootprintForUnit(pathUnit)
      }
    }
  }
}

/** `D2Common.#10589` (`0x6FD80F80`): unit collision size X (`1..3`). */
function resolveUnitCollisionSize0x6FD80F80(unit: ClientUnit): number {
  if (unit.unitType === 'monster') return getMonsterSizeXByHcIdx(unit.classId)
  if (unit.unitType === 'player') return 2
  if (unit.unitType === 'object') return unit.objectMeta?.sizeX ?? 1
  return 1
}

/** `D2Common.#10123` (`0x6FD845D0`): reads `pPath->dwCollisionPattern` (`+0x48`), defaulting from unit size. */
function resolveUnitCollisionPattern0x6FD845D0(world: ClientWorldInternal, unit: ClientUnit): number {
  const pathUnit = resolveUnitPathUnit113c(world, unit, false)
  if (pathUnit?.pDynamicPath) {
    return pathUnit.pDynamicPath.dwCollisionPattern | 0
  }
  if (unit.collisionPattern !== undefined) {
    return unit.collisionPattern | 0
  }
  const size = resolveUnitCollisionSize0x6FD80F80(unit)
  return size >= 3 ? 2 : 1
}

/** `D2Client.dll 0x6FB75F82..0x6FB75FAA`: `MonStats.Run` (`+0x34`) for monsters or `CharStats.RunVelocity` (`+0x41`) for players. */
function resolveLeapRunVelocity0x6FB75F82(unit: ClientUnit): number | null {
  if (unit.unitType === 'monster') {
    const monRow =
      Number.isInteger(unit.classId) && unit.classId >= 0 && unit.classId < MONSTATS_113C_ROWS.length
        ? MONSTATS_113C_ROWS[unit.classId]
        : undefined
    if (!monRow) return null
    return monRow.run | 0
  }
  const code = CHARACTER_CLASS_CODES[unit.classId]
  const stats = code !== undefined ? CANONICAL_CHARSTATS[code] : undefined
  return (stats?.runVelocity ?? 9) | 0
}

function alignUnitFrameRemain0x100(world: ClientWorldInternal, unit: ClientUnit): void {
  const npcUnit = unit.unitType === 'monster' ? world.npcMotion?.getUnit(unit.id) : undefined
  const cs = unit.castState
  if (npcUnit) {
    const nextRemain = ((npcUnit.wFrameCount & ~0xff) + 0x100) | 0
    npcUnit.wFrameCount = nextRemain
    if (cs) cs.dwFrameRemain = nextRemain
  } else if (cs) {
    cs.dwFrameRemain = (((cs.dwFrameRemain ?? 0) & ~0xff) + 0x100) | 0
  }
}

function emitWhirlwindStopSound0x6FB7655D(world: ClientWorldInternal, unit: ClientUnit): void {
  const isSelf = unit.unitType === 'player' && (unit.id === world.selfId || world.selfId === 0)
  world.pushSoundRequest({
    kind: 'unit-sound-stop',
    soundId: WW_LOOP_SOUND_ID_113C,
    skillId: 151,
    unitId: unit.id,
    unit: {
      unitType: unit.unitType,
      id: unit.id,
      x: unit.x,
      y: unit.y,
      ...(isSelf ? { isLocalPlayer: true } : {}),
    },
    x: unit.x,
    y: unit.y,
    local: isSelf,
  })
}

/** `D2Client.dll 0x6FAD3200`: emits player voice line (e.g. `0x13` = `impossible1`) with active-speech & 75-tick dedup. */
function emitPlayerSpeech0x6FAD3200(
  world: ClientWorldInternal,
  unit: ClientUnit,
  code: number,
): void {
  if (unit.unitType !== 'player') return
  const isLocal = world.selfId !== 0 && unit.id === world.selfId
  if (isLocal && (unit.mode === 0x11 || world.isSelfDead)) return
  if (code >= 19 && code <= 24) {
    if (world.isSpeechPlaying?.()) return
    const wState = world as unknown as {
      _last0x2CVoiceCode?: number
      _last0x2CVoiceTick?: number
    }
    if (
      wState._last0x2CVoiceCode === code &&
      world.frameCount - (wState._last0x2CVoiceTick ?? -100) < 75
    ) {
      return
    }
    wState._last0x2CVoiceCode = code
    wState._last0x2CVoiceTick = world.frameCount
  }
  const resolved = resolve0x2CPlaySound113c(
    code,
    {
      unitType: 'player',
      id: unit.id,
      classId: unit.classId,
      x: unit.x,
      y: unit.y,
      mode: unit.mode,
      isLocalPlayer: isLocal,
    },
    {
      localPlayerId: world.selfId,
      localPlayerX: world._self.x,
      localPlayerY: world._self.y,
    },
  )
  if (resolved !== null) {
    world.pushSoundRequest(resolved)
  }
}

/** `D2Client.dll 0x6FAD2FB0(pUnit, bRun)`: terrain-adjusted footstep sound ID (`0` when none). */
function resolveUnitFootstepSound0x6FAD2FB0(
  world: ClientWorldInternal,
  unit: ClientUnit,
  running: boolean,
): number {
  const sndId = resolveSndUnitIdentity113c(unit)
  const tileMat = queryUnitTileFootstepMaterial113c(world, unit)
  if (sndId.unitType === 'player') {
    return resolvePlayerFootstepSoundId113c(sndId.classId, running ? 3 : 2, world.areaId, tileMat)
  }
  if (sndId.unitType === 'monster') {
    const row = resolveUnitMonSoundRow113c({ classId: sndId.classId })
    if (!row || row.footstep <= 0) return 0
    return resolveFootstepSoundId113c(row.footstep, world.areaId, running, tileMat)
  }
  return 0
}

/** `D2Common.#10851` (`0x6FD9CE90`): pattern-based collision test against `mask`. */
export function isBlockedWithPattern0x6FD9CE90(
  world: ClientWorldInternal,
  x: number,
  y: number,
  pattern: number,
  mask: number,
  fromX?: number,
  fromY?: number,
): boolean {
  const size =
    pattern === 0 ? 1 : pattern === 2 || pattern === 4 ? 3 : pattern === 1 || pattern === 3 || pattern === 5 ? 2 : -1
  if (size < 0) return true
  return isBlockedWithUnitSize(
    (cx, cy) => world.isSubTileBlockedByMask113c(cx, cy, mask, fromX, fromY),
    x,
    y,
    size,
  )
}

/**
 * `D2Client.dll 0x6FB7743B..0x6FB774FB` / `D2Game.dll 0x6FC4838D..0x6FC4841D`:
 * Runs `D2Common.#10334` (`D2Common_10142`, `PATHTYPE_STRAIGHT = 7`) with move-test mask `0x0C01`
 * (`COLLIDE_WALL | COLLIDE_OBJECT | COLLIDE_DOOR`) and `bAllowInTown = 0`, returning the computed
 * path waypoints and truncated final point `(PathPoints[n - 1].X, PathPoints[n - 1].Y)`, or `null`
 * if `#10334` returns `0` (flush against a wall, out of bounds / outside near rooms, delta > 100,
 * or monster targeting a town room).
 */
export function computeWhirlwindPath0x6FB77370(
  world: ClientWorldInternal,
  caster: ClientUnit,
  rawTargetX: number,
  rawTargetY: number,
): {
  readonly destX: number
  readonly destY: number
  readonly waypoints: readonly { readonly x: number; readonly y: number }[]
} | null {
  const ux = Math.floor(caster.x)
  const uy = Math.floor(caster.y)
  const tx = Math.floor(rawTargetX)
  const ty = Math.floor(rawTargetY)
  if (ux === tx && uy === ty) return null
  if (Math.abs(tx - ux) > 100 || Math.abs(ty - uy) > 100) return null

  const footprintOverlay = new Map<number, number>()
  const sharedGrid: PathCollisionGrid = {
    get(x: number, y: number): number {
      const key = ((x & 0xffff) << 16) | (y & 0xffff)
      const ov = footprintOverlay.get(key)
      if (ov !== undefined) return ov
      return world.getSubTileCollisionWord113c(x, y)
    },
    set(x: number, y: number, value: number): void {
      const key = ((x & 0xffff) << 16) | (y & 0xffff)
      footprintOverlay.set(key, value & 0xffff)
    },
  }

  let startRoom: PathRoom | null = null
  const revealed = world.getRevealedRoomRects() as readonly {
    readonly areaId: number
    readonly subX: number
    readonly subY: number
    readonly subW: number
    readonly subH: number
  }[]
  if (revealed.length > 0) {
    const rooms: (PathRoom & { adjacentRooms: readonly PathRoom[] })[] = []
    for (let i = 0; i < revealed.length; i += 1) {
      const r = revealed[i]!
      rooms.push({
        subX: r.subX,
        subY: r.subY,
        subW: r.subW,
        subH: r.subH,
        isTown: isTownLevel(r.areaId),
        adjacentRooms: [],
        grid: sharedGrid,
      })
    }
    const adjMap = buildAdjacentRoomLists(rooms)
    for (let i = 0; i < rooms.length; i += 1) {
      const r = rooms[i]!
      r.adjacentRooms = adjMap.get(r) ?? [r]
      if (!startRoom && ux >= r.subX && uy >= r.subY && ux < r.subX + r.subW && uy < r.subY + r.subH) {
        startRoom = r
      }
    }
    if (!startRoom) return null
  } else {
    const minX = Math.min(ux, tx) - 48
    const minY = Math.min(uy, ty) - 48
    const maxX = Math.max(ux, tx) + 48
    const maxY = Math.max(uy, ty) + 48
    const singleRoom: PathRoom & { adjacentRooms: readonly PathRoom[] } = {
      subX: minX,
      subY: minY,
      subW: maxX - minX + 1,
      subH: maxY - minY + 1,
      isTown: isTownLevel(world.areaId),
      adjacentRooms: [],
      grid: sharedGrid,
    }
    singleRoom.adjacentRooms = [singleRoom]
    startRoom = singleRoom
  }

  const isPlayer = caster.unitType === 'player'
  const safeClassId =
    !isPlayer && (caster.classId < 0 || caster.classId >= MONSTATS_113C_ROWS.length)
      ? 0
      : caster.classId
  const pathUnit: PathUnit = {
    dwUnitType: isPlayer ? UNIT_PLAYER : UNIT_MONSTER,
    dwClassId: safeClassId,
    dwUnitId: caster.id >>> 0,
    dwAnimMode: caster.mode | 0,
    dwFlags: 1,
    dwFlagEx: 0,
    pDynamicPath: null,
    pStaticPath: null,
    objectTxt: null,
  }
  const pPath = PATH_AllocDynamicPath(startRoom, ux, uy, pathUnit, 0)
  // Align unit size & collision pattern with the live client unit.
  const unitSize = resolveUnitCollisionSize0x6FD80F80(caster)
  const colPattern = resolveUnitCollisionPattern0x6FD845D0(world, caster)
  pPath.dwUnitSize = unitSize
  pPath.dwCollisionPattern = colPattern
  // 0x6FB7743B: move-test mask = 0x0C01 (COLLIDE_WALL | COLLIDE_OBJECT | COLLIDE_DOOR), pathType = 7.
  PATH_SetMoveTestCollisionMask(pPath, 0x0c01)
  PATH_SetType(pPath, 7)
  D2COMMON_10170_PathSetTargetPos(pPath, tx, ty)

  const nPoints = D2Common_10142(pPath, pathUnit, 0)
  if (nPoints <= 0) return null

  const waypoints: { readonly x: number; readonly y: number }[] = []
  for (let i = 0; i < nPoints; i += 1) {
    const pt = pPath.PathPoints[i]!
    const prev = waypoints.length > 0 ? waypoints[waypoints.length - 1]! : { x: ux, y: uy }
    if (pt.X !== prev.x || pt.Y !== prev.y) {
      waypoints.push({ x: pt.X, y: pt.Y })
    }
  }
  if (waypoints.length === 0) return null
  const last = waypoints[waypoints.length - 1]!
  return { destX: last.x, destY: last.y, waypoints }
}

/**
 * `D2Common.dll sub_6FD5D580` (`halveUntilSubtileStep` + `COLLISION_TryTeleportUnitCollisionMask`):
 * Advances `(curX, curY)` toward `(targetX, targetY)` by at most `stepBudget`, subdividing into
 * `<= 0.5` sub-tile sub-steps so fast movement (`Charge` >= 1.125/tick, high-FRW `Whirlwind`) can
 * never tunnel through thin walls or cut across solid diagonal corners.
 * Checks the unit's full 1.13c collision `pattern` (`+` cross for `sizeX = 2`) against `moveMask`
 * whenever crossing into a new sub-tile.
 */
export function stepAlongSubTileSegment113c(
  world: ClientWorldInternal,
  caster: ClientUnit,
  curX: number,
  curY: number,
  targetX: number,
  targetY: number,
  stepBudget: number,
  moveMask: number,
  patternOverride?: number,
): {
  readonly x: number
  readonly y: number
  readonly blocked: boolean
  readonly reached: boolean
  readonly consumed: number
} {
  const dx = targetX - curX
  const dy = targetY - curY
  const dist = Math.hypot(dx, dy)
  if (dist <= 1e-6 || stepBudget <= 0) {
    return { x: curX, y: curY, blocked: false, reached: dist <= 0.05, consumed: 0 }
  }
  const move = Math.min(dist, stepBudget)
  const mx = (dx / dist) * move
  const my = (dy / dist) * move
  const maxAxis = Math.max(Math.abs(mx), Math.abs(my))
  const subSteps = Math.max(1, Math.ceil(maxAxis * 2))
  const pattern = patternOverride ?? resolveUnitCollisionPattern0x6FD845D0(world, caster)

  const toSubTile = (v: number): number => Math.floor(v + 0.5)
  let x = curX
  let y = curY
  let prevIx = toSubTile(x)
  let prevIy = toSubTile(y)
  // 1.13c COLLISION_TryTeleportUnitCollisionMask (#10551 / 0x6FD9C540): temporarily lift the unit's own
  // presence footprint (0x1000 | 0x80/0x100) while probing candidate cells so a moving unit cannot self-block
  // on its own center COLLIDE_NO_PATH (0x1000) bit during Charge (0x1C09 / 0x3C01).
  const pathUnit = resolveUnitPathUnit113c(world, caster, false)
  const liftedOwnFootprint =
    pathUnit?.pDynamicPath && pathUnit.pDynamicPath.pRoom !== null
      ? PATH_RemoveCollisionFootprintForUnit(pathUnit, true)
      : false
  try {
    for (let i = 1; i <= subSteps; i += 1) {
      const candX = curX + (mx * i) / subSteps
      const candY = curY + (my * i) / subSteps
      const candIx = toSubTile(candX)
      const candIy = toSubTile(candY)
      if (candIx !== prevIx || candIy !== prevIy) {
        if (isBlockedWithPattern0x6FD9CE90(world, candIx, candIy, pattern, moveMask, prevIx, prevIy)) {
          return { x, y, blocked: true, reached: false, consumed: Math.hypot(x - curX, y - curY) }
        }
        // Prevent diagonal corner squeezing even for size-1 units (`pattern === 0`).
        if (
          pattern === 0 &&
          candIx !== prevIx &&
          candIy !== prevIy &&
          (world.isSubTileBlockedByMask113c(candIx, prevIy, moveMask, prevIx, prevIy) ||
            world.isSubTileBlockedByMask113c(prevIx, candIy, moveMask, prevIx, prevIy))
        ) {
          return { x, y, blocked: true, reached: false, consumed: Math.hypot(x - curX, y - curY) }
        }
        prevIx = candIx
        prevIy = candIy
      }
      x = candX
      y = candY
    }
  } finally {
    if (liftedOwnFootprint && pathUnit?.pDynamicPath && pathUnit.pDynamicPath.pRoom !== null) {
      PATH_AddCollisionFootprintForUnit(pathUnit)
    }
  }
  const reached = dist <= stepBudget + 1e-6
  return {
    x: reached ? targetX : x,
    y: reached ? targetY : y,
    blocked: false,
    reached,
    consumed: move,
  }
}

/** `D2Common.#10864` (`0x6FD9E750` -> `0x6FD9AD20`): returns `true` when Bresenham ray `[start, end]` is clear of `mask`. */
function isRayClear0x6FD9E750(
  world: ClientWorldInternal,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  mask: number,
): boolean {
  let x = Math.floor(x0)
  let y = Math.floor(y0)
  const ex = Math.floor(x1)
  const ey = Math.floor(y1)
  const dx = Math.abs(ex - x)
  const dy = Math.abs(ey - y)
  const sx = ex < x ? -1 : 1
  const sy = ey < y ? -1 : 1
  const xMajor = dx >= dy
  const major = xMajor ? dx : dy
  const minor = xMajor ? dy : dx
  let acc = 0
  for (let step = 0; step <= major; step += 1) {
    if ((mask & 0x0804) !== 0 && world.isSubTileMissileBlocked(x, y, 3)) return false
    if (world.isSubTileBlockedByMask113c(x, y, mask, x0, y0)) return false
    acc += minor
    if (xMajor) {
      x += sx
      if (acc >= major) {
        acc -= major
        y += sy
      }
    } else {
      y += sy
      if (acc >= major) {
        acc -= major
        x += sx
      }
    }
  }
  return true
}

/** `D2Client.dll 0x6FB75FE0`: verifies `(x, y)` is in a reachable near room and (unless `InTown`) not a town room. */
function checkSkillTargetRoom0x6FB75FE0(
  world: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  x: number,
  y: number,
): boolean {
  let targetArea: number
  if (world._revealedRooms.size > 0) {
    const rooms = world.resolveNearRoom0x6FAB1400(caster.x, caster.y, x, y) as {
      readonly fromArea: number
      readonly targetArea: number
    }
    if (rooms.fromArea <= 0 || rooms.targetArea <= 0) return false
    targetArea = rooms.targetArea
  } else {
    targetArea = world.areaId
  }
  if (!isSkillAllowedInTown(skillId) && isTownLevel(targetArea)) return false
  return true
}

/**
 * `D2Client.dll 0x6FB766A0`: clamps player Leap (`#132`) target to `aurarangecalc` (`dm12(Param1, Param2, slvl)`),
 * then tries `(x, y)` and two perpendicular `[-2, 2]` offsets with `#10509` (radius 50, mask `0x1c09`),
 * `#10851` (mask `0x1c09`), `#10864` ray (mask `0x804`), and `#10080 <= maxRange`. Emits speech `0x13` for
 * players when all 3 attempts fail.
 */
function findLeapLandingPos0x6FB766A0(
  world: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  skillLevel: number,
  inX: number,
  inY: number,
): { readonly x: number; readonly y: number } | null {
  const row = getSkillClientRow113c(skillId)
  if (!row) return null
  const ux = Math.floor(caster.x)
  const uy = Math.floor(caster.y)
  const maxRange = computeDiminishingReturns(row.params[0] ?? 4, row.params[1] ?? 30, skillLevel)
  let x = Math.floor(inX)
  let y = Math.floor(inY)
  const dist = Math.max(1, d2OctagonalDistance0x6FDCF5E0(ux, uy, x, y))
  if (dist > maxRange) {
    x = ux + Math.trunc(((x - ux) * maxRange) / dist)
    y = uy + Math.trunc(((y - uy) * maxRange) / dist)
  }
  const clamp2 = (v: number): number => (v <= -2 ? -2 : v >= 2 ? 2 : v)
  const stepX = clamp2(y - uy)
  const stepY = clamp2(ux - x)
  const unitSize = resolveUnitCollisionSize0x6FD80F80(caster)
  const pattern = resolveUnitCollisionPattern0x6FD845D0(world, caster)
  const isCellBlocked = (cx: number, cy: number): boolean =>
    world.isSubTileBlockedByMask113c(cx, cy, LEAP_PLAYER_COLMASK_113C, ux, uy)

  const candidates: readonly (readonly [number, number])[] = [
    [x, y],
    [x + stepX, y + stepY],
    [x - stepX, y - stepY],
  ]
  for (const [candX, candY] of candidates) {
    if (world._revealedRooms.size > 0) {
      const rooms = world.resolveNearRoom0x6FAB1400(ux, uy, candX, candY) as {
        readonly fromArea: number
        readonly targetArea: number
      }
      if (rooms.fromArea <= 0 || rooms.targetArea <= 0) continue
    }
    const free = collisionGetFreeCoordinates(
      (cx, cy) => !isBlockedWithUnitSize(isCellBlocked, cx, cy, unitSize),
      candX,
      candY,
      50,
      1,
    )
    if (!free) continue
    if (isBlockedWithPattern0x6FD9CE90(world, free.x, free.y, pattern, LEAP_PLAYER_COLMASK_113C, ux, uy)) {
      continue
    }
    if (!isRayClear0x6FD9E750(world, ux, uy, free.x, free.y, 0x0804)) continue
    if (d2OctagonalDistance0x6FDCF5E0(ux, uy, free.x, free.y) <= maxRange) {
      return free
    }
  }
  if (caster.unitType === 'player') {
    emitPlayerSpeech0x6FAD3200(world, caster, SPEECH_CODE_IMPOSSIBLE_113C)
  }
  return null
}

/**
 * `D2Common.#10566` (`0x6FDA1870`, `SKILLS_FindMeleeTargetPosition`):
 * - Fails if explicit `target` is already in melee range (`#11138`) or `#10080` distance is `0`.
 * - Overshoots 2 sub-tiles past target: `out = tgt + trunc(((tgt - unit) << 1) / dist)`.
 * - If `#10851(out, pattern, 0x1c09)` is blocked, searches via `#10509` (radius 50, `unitSize`, mask `0x1c09`) around `tgt`.
 * - Verifies `#10864` ray clear of `0x804` and destination room reachable & non-town (`0x6FD9F120`).
 */
function findMeleeTargetPosition0x6FDA1870(
  world: ClientWorldInternal,
  unit: ClientUnit,
  target: ClientUnit | undefined,
  targetX?: number,
  targetY?: number,
): { readonly x: number; readonly y: number } | null {
  if (target && isUnitInMeleeRange0x6FD826C0(world, unit, target, 0)) {
    return null
  }
  const ux = Math.floor(unit.x)
  const uy = Math.floor(unit.y)
  const tx = target ? Math.floor(target.x) : Math.floor(targetX ?? unit.targetX ?? 0)
  const ty = target ? Math.floor(target.y) : Math.floor(targetY ?? unit.targetY ?? 0)
  const dist = d2OctagonalDistance0x6FDCF5E0(ux, uy, tx, ty)
  if (dist === 0) return null
  if (world._revealedRooms.size > 0 && world.resolveAreaFromRevealedRooms(ux, uy) <= 0) {
    return null
  }
  let outX = tx + Math.trunc(((tx - ux) << 1) / dist)
  let outY = ty + Math.trunc(((ty - uy) << 1) / dist)
  const pattern = resolveUnitCollisionPattern0x6FD845D0(world, unit)
  if (isBlockedWithPattern0x6FD9CE90(world, outX, outY, pattern, LEAP_PLAYER_COLMASK_113C, ux, uy)) {
    const unitSize = resolveUnitCollisionSize0x6FD80F80(unit)
    const isCellBlocked = (cx: number, cy: number): boolean =>
      world.isSubTileBlockedByMask113c(cx, cy, LEAP_PLAYER_COLMASK_113C, ux, uy)
    const free = collisionGetFreeCoordinates(
      (cx, cy) => !isBlockedWithUnitSize(isCellBlocked, cx, cy, unitSize),
      tx,
      ty,
      50,
      1,
    )
    if (!free) return null
    outX = free.x
    outY = free.y
  }
  if (!isRayClear0x6FD9E750(world, ux, uy, outX, outY, 0x0804)) return null
  const destArea =
    world._revealedRooms.size > 0
      ? (
          world.resolveNearRoom0x6FAB1400(ux, uy, outX, outY) as {
            readonly fromArea: number
            readonly targetArea: number
          }
        ).targetArea
      : world.areaId
  if (world._revealedRooms.size > 0 && destArea <= 0) return null
  if (isTownLevel(destArea)) return null
  return { x: outX, y: outY }
}

/**
 * `D2Client.dll 0x6FB53040` (`QueueMeleeAttackFallback`, called by Charge `0x6FADBFEA`,
 * Whirlwind `CltSt[31]` `0x6FB77423`, and Leap Attack `CltSt[30]` `0x6FB7760B`):
 * Builds command `0x16` with `skillId = 0` (Attack), `owner = -1`, `targetType/targetId` (or `6/-1` when NULL),
 * `flag = 1`, transitioning `unit` into an in-place Attack1 (`mode 7` player / `mode 4` monster) without entering
 * movement state (`18`) or Whirlwind (`174`), and returns `true` (`mov eax, 1`).
 */
export function queueMeleeAttackFallback0x6FB53040(
  world: ClientWorldInternal,
  unit: ClientUnit,
  target: ClientUnit | undefined,
  nowMs?: number,
): boolean {
  const isSelf = unit.unitType === 'player' && (unit.id === world.selfId || world.selfId === 0)
  const isMon = unit.unitType === 'monster'
  const attackMode = isMon ? 4 : 7
  const targetType = target ? unitTypeToId(target.unitType) : 6
  const targetId = target ? target.id : -1
  const tx = target ? target.x : unit.x
  const ty = target ? target.y : unit.y
  const now = world.resolveEventNowMs(nowMs)

  unit.lastSkillId = 0
  unit.usedSkillFlags = 0
  unit.moveMode = 'stop'
  unit.mode = attackMode
  unit.activeSeqMode = undefined
  unit.states.remove(18)
  unit.states.remove(174)
  if (isSelf) {
    world._self.states.delete(18)
    world._self.states.delete(174)
    world._self.mode = attackMode
  }
  if (target) {
    unit.faceToward(target.x, target.y, true)
  }

  let frames = 12
  let baseSpeed = 256
  let effRate = 0
  let stepSpeed256 = 256
  let durationMs = computeOneShotDurationMs(frames, stepSpeed256)
  if (unit.unitType === 'player') {
    const animParams = world.resolvePlayerAnimSpeed(attackMode, unit.id, 0)
    frames = animParams.frames
    baseSpeed = animParams.baseSpeed
    effRate = animParams.effRate
    stepSpeed256 = animParams.stepSpeed256
    durationMs = animParams.durationMs
  } else if (isMon) {
    const npcUnit = world.npcMotion?.getUnit(unit.id)
    if (npcUnit) {
      npcUnit.lastSkillId = 0
      D2COMMON_10212_PATH_SetMoveFlags(npcUnit, 0)
      if (npcUnit.pDynamicPath) {
        D2Common_10153(npcUnit.pDynamicPath)
        unit.moving = false
      }
      world.npcMotion.changeAnimMode0x6FADA6C0(npcUnit, attackMode, true)
      if (npcUnit.wAnimSpeed > 0) stepSpeed256 = npcUnit.wAnimSpeed
      unit.animStepSpeed256 = npcUnit.wAnimSpeed
    }
    frames = getMonsterModeBaseFrameCount113c(unit.classId, attackMode, 0)
    baseSpeed = getMonsterModeBaseAnimSpeed256(unit.classId, attackMode)
    durationMs = computeOneShotDurationMs(frames, stepSpeed256)
  }

  const castState: UnitCastState = {
    skillId: 0,
    skillLevel: 1,
    targetX: tx,
    targetY: ty,
    ...(target ? { targetUnit: { unitType: target.unitType, id: target.id } } : {}),
    mode: attackMode,
    startedAtMs: now,
    untilMs: now + durationMs,
    castOverlayToken: undefined,
    durationMs,
    elapsedMs: 0,
    stepSpeed256,
    frames,
    baseSpeed,
    effRate,
    chargeInPlaceAttack: true,
    chargeTargetType: targetType,
    chargeTargetId: targetId,
  }
  unit.castState = castState
  unit.modeUntilMs = now + durationMs
  unit.modeDurationMs = durationMs
  unit.modeElapsedMs = 0
  unit.animStepSpeed256 = stepSpeed256
  unit.animEffRate = effRate
  if (isSelf) {
    world._self.castState = castState
  }
  return true
}

/**
 * `D2Client.dll 0x6FB76060` (`RestoreLeapCollision`):
 * Clears reserved pattern collision at `(x, y)` via `#11073` when `x !== 0 && y !== 0`
 * (`0x100` monster / `0x80` player), restores footprint (`#11056`), move-test mask (`#11164`:
 * `0x3c01` monster / `0x1c09` player), and `pathType` (`#10647`: `2` monster / `7` player),
 * and calls `D2Common.#10084(unit, 0)` when the unit is dead.
 */
export function restoreLeapCollision0x6FB76060(
  world: ClientWorldInternal,
  unit: ClientUnit,
  x: number,
  y: number,
): void {
  const isMon = unit.unitType === 'monster'
  const footprint = isMon ? LEAP_MONSTER_FOOTPRINT_113C : LEAP_PLAYER_FOOTPRINT_113C
  const colMask = isMon ? LEAP_MONSTER_COLMASK_113C : LEAP_PLAYER_COLMASK_113C
  const pathType = isMon ? 2 : 7
  const ix = x | 0
  const iy = y | 0
  const pattern = resolveUnitCollisionPattern0x6FD845D0(world, unit)
  if (ix !== 0 && iy !== 0) {
    world.clearSubTileCollisionPattern113c(ix, iy, pattern, footprint, unit.x, unit.y)
  }
  const isDeadUnit =
    unit.dead || (isMon ? unit.mode === 0 || unit.mode === 12 : unit.mode === 0 || unit.mode === 17)
  unit.footprintCollisionMask = isDeadUnit && isMon ? LEAP_CORPSE_FOOTPRINT_113C : footprint
  unit.collisionMask = colMask
  unit.pathType = pathType
  const pathUnit = resolveUnitPathUnit113c(world, unit, false)
  const pPath = pathUnit?.pDynamicPath
  if (pathUnit && pPath) {
    PATH_SetFootprintCollisionMask(pPath, footprint)
    PATH_SetMoveTestCollisionMask(pPath, colMask)
    PATH_SetType(pPath, pathType)
    if (isDeadUnit) {
      PATH_SetUnitDeadCollision(pathUnit, 0)
    }
  }
}

/**
 * `D2Client.dll 0x6FB77290` (Leap / Leap Attack force-stop, called by S2C `0xA5` `0x6FB5F86F` and
 * 50-tick failsafe `0x6FB531E7` for `srvdofunc` `0x4D`/`0x4E`):
 * - No-op if current footprint (`#10259`) already equals default (`0x80` player / `0x100` monster).
 * - Reads saved `(Param1, Param2)` from used skill (or current unit pos when absent), clears reserved
 *   collision via `#11073`, repositions living unit to `(p1, p2)` (`0x6FB57E20`), and calls `0x6FB76060`.
 * - Does NOT attach any `'dust'` overlay.
 */
export function forceStopLeap0x6FB77290(world: ClientWorldInternal, unit: ClientUnit): boolean {
  const isMon = unit.unitType === 'monster'
  const defaultFootprint = isMon ? LEAP_MONSTER_FOOTPRINT_113C : LEAP_PLAYER_FOOTPRINT_113C
  const pathUnit = resolveUnitPathUnit113c(world, unit, false)
  const curFootprint =
    unit.footprintCollisionMask !== undefined
      ? unit.footprintCollisionMask
      : pathUnit?.pDynamicPath
        ? pathUnit.pDynamicPath.nFootprintCollisionMask
        : unit.unitType === 'player'
          ? LEAP_PLAYER_FOOTPRINT_113C
          : undefined
  if (curFootprint === defaultFootprint) return false

  const activeSkillId =
    unit.castState && (unit.castState.skillId === 132 || unit.castState.skillId === 143)
      ? unit.castState.skillId
      : unit.usedSkillParams &&
          (unit.usedSkillParams.skillId === 132 || unit.usedSkillParams.skillId === 143)
        ? unit.usedSkillParams.skillId
        : undefined
  let p1 = Math.floor(unit.x)
  let p2 = Math.floor(unit.y)
  if (activeSkillId !== undefined) {
    const saved = readSkillParams12_113c(unit, activeSkillId)
    if (saved.param1 !== 0 || saved.param2 !== 0) {
      p1 = saved.param1 | 0
      p2 = saved.param2 | 0
    }
  }
  const pattern = resolveUnitCollisionPattern0x6FD845D0(world, unit)
  world.clearSubTileCollisionPattern113c(p1, p2, pattern, defaultFootprint, unit.x, unit.y)
  const isDeadUnit =
    unit.dead || (isMon ? unit.mode === 0 || unit.mode === 12 : unit.mode === 0 || unit.mode === 17)
  if (!isDeadUnit) {
    // 0x6FB57E20(unit, p1, p2, 0): skips dead units (0x6FB57E80..0x6FB57EBF).
    unit.x = p1
    unit.y = p2
    unit.targetX = p1
    unit.targetY = p2
    syncUnitPosToPath113c(world, unit)
  }
  restoreLeapCollision0x6FB76060(world, unit, p1, p2)
  return true
}

/**
 * `D2Client.dll 0x6FB75F20` (`InitLeapPath`):
 * Reads `(Param1, Param2)` (`0` -> return `false`), sets `usedSkillFlags = 0x1101` (`#10137`),
 * clears move-test (`#11164`) and footprint (`#11056`) collision masks to `0`, sets path target
 * `(Param1, Param2)` (`#10286`), sets `pathType = 9` (`#10647`), sets velocity to `MonStats.Run << 8`
 * (monsters) or `CharStats.RunVelocity << 8` (players) (`#10488`), and runs `#10334`.
 */
export function initLeapPath0x6FB75F20(
  world: ClientWorldInternal,
  unit: ClientUnit,
  skillId: number,
): boolean {
  const pathUnit = resolveUnitPathUnit113c(world, unit, true)
  const pPath = pathUnit?.pDynamicPath
  if (!pathUnit || !pPath) return false
  const { param1: p1, param2: p2 } = readSkillParams12_113c(unit, skillId)
  if (p1 === 0 || p2 === 0) return false
  const runVel = resolveLeapRunVelocity0x6FB75F82(unit)
  if (runVel === null) return false

  unit.usedSkillFlags = 0x1101
  if (unit.castState && unit.castState.skillId === skillId) {
    unit.castState.leapPhaseFlags = 0x100
  }
  unit.collisionMask = 0
  unit.footprintCollisionMask = 0
  unit.pathType = 9
  const dwVelocity = (runVel << 8) | 0
  unit.dwVelocity = dwVelocity

  PATH_SetMoveTestCollisionMask(pPath, 0)
  PATH_SetFootprintCollisionMask(pPath, 0)
  D2COMMON_10170_PathSetTargetPos(pPath, p1, p2)
  unit.targetX = p1
  unit.targetY = p2
  unit.targetUnit = undefined
  PATH_SetType(pPath, 9)
  PATH_SetVelocity(pPath, dwVelocity, '..\\Source\\D2Client\\SKILLS\\SkillsBar.cpp', 0x237)
  D2Common_10142(pPath, pathUnit, 0)
  return true
}

/**
 * `D2Client.dll 0x6FB765B0` (`InitLeapTrajectory`):
 * Reads `vel = #10777(pPath) >> 8` (`0` -> return `undefined`), `dist = max(1, #10080(unit, p1, p2))`,
 * `rawTicks = (dist << 16) / (vel << 12)`, `flightTicks = max(1, rawTicks > 1 ? rawTicks - 1 : rawTicks)`,
 * gravity from `.rdata 0x6FB85F54`, and initializes `unit.traj3d` via `0x6FB77C80` (`lobTraj3d`).
 */
export function initLeapTrajectory0x6FB765B0(
  world: ClientWorldInternal,
  unit: ClientUnit,
  skillId: number,
): LeapTrajectoryParams113c | undefined {
  const pathUnit = resolveUnitPathUnit113c(world, unit, false)
  const pPath = pathUnit?.pDynamicPath
  if (!pPath && unit.dwVelocity === undefined) return undefined
  const { param1: p1, param2: p2 } = readSkillParams12_113c(unit, skillId)
  const rawVel = pPath ? PATH_GetVelocity(pPath) : (unit.dwVelocity ?? 0)
  const velMag = rawVel >> 8
  if (velMag === 0) return undefined
  const dist = Math.max(1, d2OctagonalDistance0x6FDCF5E0(unit.x, unit.y, p1, p2))
  const params = computeLeapTrajectoryParams113c(dist, velMag)
  unit.traj3d = {
    ...lobTraj3d(params.totalTicks, 0, params.accelZ),
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    ax: 0,
    ay: 0,
  }
  unit.altitude = 0
  const cs = unit.castState?.skillId === skillId ? unit.castState : undefined
  if (cs) {
    cs.leapVelMag = params.velMag
    cs.leapPeakZ = params.peakZ
    cs.leapTotalTicks = params.totalTicks
    cs.leapSizeIdx = params.sizeIdx
    cs.leapPosZ = 0
    cs.leapVelZ = params.initialVelZ
    cs.leapAccelZ = params.accelZ
    cs.leapTick = 0
  }
  return params
}

/**
 * `D2Client.dll 0x6FB76150`: `sandleaper1` (`BaseId === 78`) post-leap bounce/retreat.
 * Looks up `(Param3, Param4)` target unit; if found, sets `usedSkillFlags = 1`, rewinds `dwSeqFrame`
 * to `12`, aligns `+0x48`, clears move flags/target unit, computes `(3*landX - 2*tx, 3*landY - 2*ty)`,
 * skips town destinations, and initializes `PATHTYPE_KNOCKBACK_CLIENT` (`11`, `nDist = 5`).
 */
function runSandLeaperLanding0x6FB76150(
  world: ClientWorldInternal,
  unit: ClientUnit,
  skillId: number,
  landX: number,
  landY: number,
): void {
  const pathUnit = resolveUnitPathUnit113c(world, unit, false)
  const pPath = pathUnit?.pDynamicPath
  if (!pathUnit || !pPath) return
  const params = readSkillParams1234_113c(unit, skillId)
  if (params.param3 === undefined || params.param4 === undefined) return
  if (params.param3 < 0 || params.param3 > 5) return
  const target = world.getUnit(unitTypeFromId(params.param3 as 0 | 1 | 2 | 3 | 4 | 5), params.param4)
  if (!target) return

  unit.usedSkillFlags = 1
  setUnitSeqFrame0x6FD7F0C0(unit, 12)
  alignUnitFrameRemain0x100(world, unit)
  D2COMMON_10212_PATH_SetMoveFlags(pathUnit, 0)
  PATH_RecacheRoomIfNeeded(pPath)
  PATH_SetNewDistance(pPath, 5)
  PATH_SetStepNum(pPath, 1)
  PATH_SetTargetUnit(pPath, null)

  const runX = (3 * (landX | 0) - 2 * Math.floor(target.x)) | 0
  const runY = (3 * (landY | 0) - 2 * Math.floor(target.y)) | 0
  if (world._revealedRooms.size > 0) {
    const rooms = world.resolveNearRoom0x6FAB1400(unit.x, unit.y, runX, runY) as {
      readonly fromArea: number
      readonly targetArea: number
    }
    if (rooms.targetArea > 0 && isTownLevel(rooms.targetArea)) return
  } else if (isTownLevel(world.areaId)) {
    return
  }
  D2COMMON_10170_PathSetTargetPos(pPath, runX, runY)
  PATH_SetType(pPath, 11)
  D2COMMON_10190_PATH_SetDistance(pPath, 5)
  D2Common_10142(pPath, pathUnit, 0)
  unit.pathType = 11
  unit.targetX = runX
  unit.targetY = runY
  unit.targetUnit = undefined
}

/**
 * `D2Client.dll 0x6FB76AA0` (`StepAndLandLeap`, returns `false` while airborne, `true` on landing):
 * - Airborne (`(z >> 11) !== 0 && (unitTileX !== p1 || unitTileY !== p2)`): holds `dwSeqFrame` via `#10542`
 *   (`10` player, `8` `MonStats.BaseId === 0x4E` `sandleaper1`, `12` if `#10080 < 2` else `10` for
 *   `MonStats.BaseId === 0x21C` `ancientbarb1`, `0` other monsters) and aligns `+0x48` (`(r & ~0xff) + 0x100`).
 * - Landing: calls `0x6FB76060`, zeroes 3D trajectory pos, attaches overlay `0x50` (`'dust'`) iff `bLandingDust`,
 *   plays terrain footstep `0x6FAD2FB0(unit, 1)`, plays `0x9D5` (`2517`) for players only, and calls
 *   `0x6FB76150` for `sandleaper1` (`BaseId === 0x4E`).
 */
export function stepAndLandLeap0x6FB76AA0(
  world: ClientWorldInternal,
  unit: ClientUnit,
  skillId: number,
  bLandingDust: boolean,
): boolean {
  const { param1: p1, param2: p2 } = readSkillParams12_113c(unit, skillId)
  const zPx = unit.traj3d !== undefined ? unit.traj3d.z >> TRAJ_FIXED_SHIFT : 0
  const isMon = unit.unitType === 'monster'
  const baseId = isMon ? resolveMonsterBaseId0x6FB76B02(unit.classId) : -1

  if (zPx !== 0 && (Math.floor(unit.x) !== p1 || Math.floor(unit.y) !== p2)) {
    let holdFrame = 10
    if (isMon) {
      if (baseId === 0x4e) {
        holdFrame = 8
      } else if (baseId === 0x21c) {
        holdFrame = d2OctagonalDistance0x6FDCF5E0(unit.x, unit.y, p1, p2) < 2 ? 12 : 10
      } else {
        holdFrame = 0
      }
    }
    setUnitSeqFrame0x6FD7F0C0(unit, holdFrame)
    alignUnitFrameRemain0x100(world, unit)
    return false
  }

  restoreLeapCollision0x6FB76060(world, unit, p1, p2)
  if (unit.traj3d !== undefined) {
    unit.traj3d.x = 0
    unit.traj3d.y = 0
    unit.traj3d.z = 0
  }
  unit.altitude = 0
  if (bLandingDust) {
    world.attachUnitOverlay(unit, 'dust', false)
  }
  const isSelf = unit.unitType === 'player' && (unit.id === world.selfId || world.selfId === 0)
  const unitRef = {
    unitType: unit.unitType,
    id: unit.id,
    x: unit.x,
    y: unit.y,
    ...(isSelf ? { isLocalPlayer: true } : {}),
  }
  const fsId = resolveUnitFootstepSound0x6FAD2FB0(world, unit, true)
  if (fsId > 0) {
    world.pushSoundRequest({
      soundId: fsId,
      unitId: unit.id,
      unit: unitRef,
      x: unit.x,
      y: unit.y,
      local: isSelf,
    })
  }
  if (isMon) {
    if (baseId === 0x4e) {
      runSandLeaperLanding0x6FB76150(world, unit, skillId, p1, p2)
    }
  } else {
    world.pushSoundRequest({
      kind: 'sound',
      soundId: LEAP_LAND_SOUND_ID_113C,
      unitId: unit.id,
      unit: unitRef,
      x: unit.x,
      y: unit.y,
      local: isSelf,
    })
  }
  return true
}

/**
 * `SkillCltDoFunc[43]` (`D2Client.dll 0x6FB76ED0`, `Skills.txt` `#132 Leap`):
 * 3-phase flag machine (`0x100` -> `stepAndLandLeap0x6FB76AA0(true)`, `0x02` -> `restoreLeapCollision0x6FB76060(curX, curY)`
 * + flags `0`, `0x80` -> `initLeapPath0x6FB75F20` + `initLeapTrajectory0x6FB765B0`, else sets flags `0x1000`
 * for non-monsters only so `sandleaper1`'s `usedSkillFlags = 1` from `0x6FB76150` is preserved).
 */
export function runCltDo43Leap0x6FB76ED0(
  world: ClientWorldInternal,
  caster: ClientUnit,
  skillId = 132,
): boolean {
  const flags = caster.usedSkillFlags ?? 0
  if ((flags & 0x100) !== 0) {
    const landed = stepAndLandLeap0x6FB76AA0(world, caster, skillId, true)
    if (!landed && (flags & 0x02) === 0) {
      return false
    }
  }
  if ((flags & 0x02) !== 0) {
    restoreLeapCollision0x6FB76060(world, caster, Math.floor(caster.x), Math.floor(caster.y))
    caster.usedSkillFlags = 0
    return true
  }
  if ((flags & 0x80) !== 0) {
    initLeapPath0x6FB75F20(world, caster, skillId)
    initLeapTrajectory0x6FB765B0(world, caster, skillId)
    return true
  }
  if (caster.unitType !== 'monster') {
    caster.usedSkillFlags = 0x1000
  }
  if (caster.castState && caster.castState.skillId === skillId) {
    caster.castState.leapPhaseFlags = 0x1000
  }
  return true
}

/**
 * `SkillCltDoFunc[44]` (`D2Client.dll 0x6FB76D00`, `Skills.txt` `#143 Leap Attack`):
 * Shares the 3-phase `0x100`/`0x02`/`0x80` machine with `CltDo[43]`; on touchdown, resolves saved
 * `(Param3, Param4)` target or falls back to radius-3 GUID search (`0xA783`), faces target and plays
 * weapon swing sound (`0x6FAD2280`) on hit, or sets fast-finish `0x400` on miss, then sets flags `0x1000`.
 */
export function runCltDo44LeapAttack0x6FB76D00(
  world: ClientWorldInternal,
  caster: ClientUnit,
  skillId = 143,
): { readonly landed: boolean; readonly hitTarget: boolean; readonly forceStopped: boolean; readonly ok: boolean } {
  const flags = caster.usedSkillFlags ?? 0
  let landed = false
  let hitTarget = false
  if ((flags & 0x100) !== 0) {
    landed = stepAndLandLeap0x6FB76AA0(world, caster, skillId, true)
    if (!landed && (flags & 0x02) === 0) {
      return { landed: false, hitTarget: false, forceStopped: false, ok: false }
    }
    if (landed) {
      const params = readSkillParams1234_113c(caster, skillId)
      const savedType = params.param3 ?? caster.castState?.chargeTargetType
      const savedId = params.param4 ?? caster.castState?.chargeTargetId
      let landTarget: ClientUnit | undefined
      if (savedType !== undefined && savedType !== 6 && savedType >= 0 && savedType <= 5 && savedId !== undefined) {
        landTarget = world.getUnit(unitTypeFromId(savedType as 0 | 1 | 2 | 3 | 4 | 5), savedId)
      }
      if (!landTarget) {
        landTarget = findNextTargetByGuid0x6FB51A50(
          world,
          caster,
          caster.x,
          caster.y,
          3,
          0x0503,
          -1,
        ).target
      }
      if (landTarget) {
        caster.faceToward(landTarget.x, landTarget.y, true)
        const isSelf = caster.unitType === 'player' && (caster.id === world.selfId || world.selfId === 0)
        const swingSnd = resolveWeaponSwingSoundId0x6FAD2280(world, caster)
        if (swingSnd > 0) {
          world.pushSoundRequest({
            kind: 'skill-keyframe',
            soundId: swingSnd,
            skillId,
            unitId: caster.id,
            unit: {
              unitType: caster.unitType,
              id: caster.id,
              x: caster.x,
              y: caster.y,
              ...(isSelf ? { isLocalPlayer: true } : {}),
            },
            x: caster.x,
            y: caster.y,
            local: isSelf,
          })
        }
        hitTarget = true
      } else {
        caster.animStepSpeed256 = 0x400
      }
    }
  }
  if ((flags & 0x02) !== 0) {
    restoreLeapCollision0x6FB76060(world, caster, Math.floor(caster.x), Math.floor(caster.y))
    caster.usedSkillFlags = 0
    return { landed, hitTarget, forceStopped: true, ok: true }
  }
  if ((flags & 0x80) !== 0) {
    initLeapPath0x6FB75F20(world, caster, skillId)
    initLeapTrajectory0x6FB765B0(world, caster, skillId)
    return { landed: false, hitTarget: false, forceStopped: false, ok: true }
  }
  caster.usedSkillFlags = 0x1000
  if (caster.castState && caster.castState.skillId === skillId) {
    caster.castState.leapPhaseFlags = 0x1000
  }
  return { landed, hitTarget, forceStopped: false, ok: hitTarget }
}

/**
 * `SkillCltDoFunc[45]` (`D2Client.dll 0x6FB764B0`, `Skills.txt` `#151 Whirlwind`):
 * - `(flags & 3) === 3`: clears reserved destination collision at `(Param1, Param2)` (`#11073`),
 *   restores footprint (`0x80` player / `0x100` monster, `#11056`) & move-test mask (`0x1c09` / `0x3c01`, `#11164`),
 *   clears `usedSkillFlags = 0` (`#10137`), and stops loop sound `0x9E3` (`2531`).
 * - Else `(flags & 1) !== 0`: rewinds `dwSeqFrame` to `3` (`#10542`) and sets `[unit+0x48] = 0x500`
 *   (`dwFrameRemain` / `npcUnit.wFrameCount`).
 * - Never attaches `'whirlwind'` overlay or mutates state `174` (driven solely by server `aurastate`).
 */
export function runCltDo45Whirlwind0x6FB764B0(
  world: ClientWorldInternal,
  caster: ClientUnit,
  skillId = 151,
  emitStopSound = true,
): boolean {
  const isPlayer = caster.unitType === 'player'
  const footprint = isPlayer ? LEAP_PLAYER_FOOTPRINT_113C : LEAP_MONSTER_FOOTPRINT_113C
  const moveMask = isPlayer ? LEAP_PLAYER_COLMASK_113C : LEAP_MONSTER_COLMASK_113C
  const { param1: p1, param2: p2 } = readSkillParams12_113c(caster, skillId)
  const flags = caster.usedSkillFlags ?? 0
  if ((flags & 0x03) === 0x03) {
    if (p1 !== 0 || p2 !== 0) {
      const pattern = resolveUnitCollisionPattern0x6FD845D0(world, caster)
      world.clearSubTileCollisionPattern113c(p1, p2, pattern, footprint, caster.x, caster.y)
    }
    caster.footprintCollisionMask = footprint
    caster.collisionMask = moveMask
    const pathUnit = resolveUnitPathUnit113c(world, caster, false)
    if (pathUnit?.pDynamicPath) {
      PATH_SetFootprintCollisionMask(pathUnit.pDynamicPath, footprint)
      PATH_SetMoveTestCollisionMask(pathUnit.pDynamicPath, moveMask)
    }
    caster.usedSkillFlags = 0
    if (emitStopSound) {
      emitWhirlwindStopSound0x6FB7655D(world, caster)
    }
    return true
  }
  if ((flags & 0x01) !== 0) {
    setUnitSeqFrame0x6FD7F0C0(caster, 3)
    const npcUnit = caster.unitType === 'monster' ? world.npcMotion?.getUnit(caster.id) : undefined
    if (npcUnit) {
      npcUnit.wFrameCount = 0x500
    }
    if (caster.castState) {
      caster.castState.dwFrameRemain = 0x500
    }
  }
  return true
}

type MovementCltStResult113c =
  | { readonly ok: false }
  | { readonly ok: true; readonly fallbackAttack: true; readonly target: ClientUnit | undefined }
  | {
      readonly ok: true
      readonly fallbackAttack: false
      readonly destX: number
      readonly destY: number
      readonly waypoints?: readonly { readonly x: number; readonly y: number }[] | undefined
      readonly params: SkillParams1234_113c
    }

/**
 * Shared implementation of `CltSt[29]` (`0x6FB776C0`, `#132 Leap`), `CltSt[30]` (`0x6FB77550`,
 * `#143 Leap Attack`), and `CltSt[31]` (`0x6FB77370`, `#151 Whirlwind`).
 */
function runMovementSkillCltSt113c(
  world: ClientWorldInternal,
  caster: ClientUnit,
  cltStFunc: 29 | 30 | 31,
  skillId: number,
  targetX: number | undefined,
  targetY: number | undefined,
  skillLevel: number,
  prevCastSkillId: number | undefined,
  prevUsedSkillFlags: number,
): MovementCltStResult113c {
  const isSelf = caster.unitType === 'player' && (caster.id === world.selfId || world.selfId === 0)
  if (isSelf) {
    if (caster.states.has(54)) return { ok: false }
    if (prevCastSkillId === skillId && (prevUsedSkillFlags & 0x01) !== 0) return { ok: false }
  }
  const ux = Math.floor(caster.x)
  const uy = Math.floor(caster.y)

  if (cltStFunc === 31) {
    // D2Client.dll 0x6FB77370 (CltSt[31], #151 Whirlwind):
    // 0x6FB7737D: player (0) or monster (1) only; 0x6FB77408..23: in-melee Attack1 fallback (0x6FB53040).
    if (caster.unitType !== 'player' && caster.unitType !== 'monster') return { ok: false }
    const coords = resolveSkillTargetCoordinates0x6FB51340(world, caster, targetX, targetY)
    const target = resolveExplicitTargetUnit0x6FB55F70(world, caster)
    if (target && isUnitInMeleeRange0x6FD826C0(world, caster, target, 0)) {
      return { ok: true, fallbackAttack: true, target }
    }
    const isPlayer = caster.unitType === 'player'
    const restoreMask = isPlayer ? LEAP_PLAYER_COLMASK_113C : LEAP_MONSTER_COLMASK_113C
    const footprint = isPlayer ? LEAP_PLAYER_FOOTPRINT_113C : LEAP_MONSTER_FOOTPRINT_113C
    const pattern = resolveUnitCollisionPattern0x6FD845D0(world, caster)
    const pathUnit = resolveUnitPathUnit113c(world, caster, false)
    // 0x6FB7743B..0x6FB774FB: compute PATHTYPE_STRAIGHT (7) with 0x0C01 via D2Common.#10334 (bAllowInTown=0).
    // On failure (0 points: flush against wall, out of near-rooms, delta > 100), restore 0x1C09/0x3C01 and fail.
    const wwPath = computeWhirlwindPath0x6FB77370(world, caster, coords.x, coords.y)
    if (!wwPath) {
      caster.collisionMask = restoreMask
      if (pathUnit?.pDynamicPath) {
        PATH_SetMoveTestCollisionMask(pathUnit.pDynamicPath, restoreMask)
      }
      return { ok: false }
    }
    const { destX, destY, waypoints } = wwPath
    // 0x6FB774C3: moveTestMask = 0x401 during WW; 0x6FB774FE..0x6FB7750F: reserve truncated destination cell.
    caster.collisionMask = 0x0401
    if (pathUnit?.pDynamicPath) {
      PATH_SetMoveTestCollisionMask(pathUnit.pDynamicPath, 0x0401)
      PATH_SetType(pathUnit.pDynamicPath, 7)
    }
    caster.pathType = 7
    world.setSubTileCollisionPattern113c(destX, destY, pattern, footprint, ux, uy)
    const params: SkillParams1234_113c = { param1: destX, param2: destY }
    writeSkillParams1234_113c(caster, skillId, params)
    caster.usedSkillFlags = 1
    return { ok: true, fallbackAttack: false, destX, destY, waypoints, params }
  }

  if (cltStFunc === 30) {
    // D2Client.dll 0x6FB77550 (CltSt[30], #143 Leap Attack):
    // #10566 landing resolution -> in-melee 0x6FB53040 fallback -> player speech 0x13 on failure.
    const target = resolveExplicitTargetUnit0x6FB55F70(world, caster)
    const pos = findMeleeTargetPosition0x6FDA1870(world, caster, target, targetX, targetY)
    if (!pos) {
      if (target && isUnitInMeleeRange0x6FD826C0(world, caster, target, 0)) {
        return { ok: true, fallbackAttack: true, target }
      }
      if (caster.unitType !== 'monster') {
        emitPlayerSpeech0x6FAD3200(world, caster, SPEECH_CODE_IMPOSSIBLE_113C)
      }
      return { ok: false }
    }
    if (world._revealedRooms.size > 0 && world.resolveAreaFromRevealedRooms(ux, uy) <= 0) {
      return { ok: false }
    }
    const pattern = resolveUnitCollisionPattern0x6FD845D0(world, caster)
    // 0x6FB77649: v1.13c pushes hardcoded mask 0x80 for both players and monsters.
    world.setSubTileCollisionPattern113c(pos.x, pos.y, pattern, LEAP_PLAYER_FOOTPRINT_113C, ux, uy)
    const params: SkillParams1234_113c = target
      ? { param1: pos.x, param2: pos.y, param3: unitTypeToId(target.unitType), param4: target.id }
      : { param1: pos.x, param2: pos.y, param3: 6 }
    writeSkillParams1234_113c(caster, skillId, params)
    caster.usedSkillFlags = 0x1080
    return { ok: true, fallbackAttack: false, destX: pos.x, destY: pos.y, params }
  }

  // D2Client.dll 0x6FB776C0 (CltSt[29], #132 Leap):
  const isMon = caster.unitType === 'monster'
  let destX = 0
  let destY = 0
  let noTargetMonsterParam4: number | undefined
  if (isMon) {
    const target = resolveExplicitTargetUnit0x6FB55F70(world, caster)
    let rawX: number
    let rawY: number
    if (target) {
      // 0x6FB77776..0x6FB777A5: monster overshoot dest = (2*tx - cx, 2*ty - cy).
      rawX = (2 * Math.floor(target.x) - ux) | 0
      rawY = (2 * Math.floor(target.y) - uy) | 0
    } else {
      const coords = resolveSkillTargetCoordinates0x6FB51340(world, caster, targetX, targetY)
      rawX = Math.floor(coords.x)
      rawY = Math.floor(coords.y)
      noTargetMonsterParam4 = -1
    }
    const unitSize = resolveUnitCollisionSize0x6FD80F80(caster)
    const isCellBlocked = (cx: number, cy: number): boolean =>
      world.isSubTileBlockedByMask113c(cx, cy, LEAP_MONSTER_COLMASK_113C, ux, uy)
    const free = collisionGetFreeCoordinates(
      (cx, cy) => !isBlockedWithUnitSize(isCellBlocked, cx, cy, unitSize),
      rawX,
      rawY,
      50,
      1,
    )
    if (!free) return { ok: false }
    destX = free.x
    destY = free.y
  } else {
    const coords = resolveSkillTargetCoordinates0x6FB51340(world, caster, targetX, targetY)
    if (!checkSkillTargetRoom0x6FB75FE0(world, caster, skillId, coords.x, coords.y)) {
      return { ok: false }
    }
    const landed = findLeapLandingPos0x6FB766A0(world, caster, skillId, skillLevel, coords.x, coords.y)
    if (!landed) return { ok: false }
    destX = landed.x
    destY = landed.y
  }
  const pattern = resolveUnitCollisionPattern0x6FD845D0(world, caster)
  // 0x6FB77841: v1.13c pushes hardcoded mask 0x80 for both players and monsters.
  world.setSubTileCollisionPattern113c(destX, destY, pattern, LEAP_PLAYER_FOOTPRINT_113C, ux, uy)
  let param3: number | undefined
  let param4: number | undefined = noTargetMonsterParam4
  if (isMon) {
    const recheckTarget = resolveExplicitTargetUnit0x6FB55F70(world, caster)
    if (recheckTarget) {
      param3 = unitTypeToId(recheckTarget.unitType)
      param4 = recheckTarget.id
    }
  }
  const params: SkillParams1234_113c = {
    param1: destX,
    param2: destY,
    ...(param3 !== undefined ? { param3 } : {}),
    ...(param4 !== undefined ? { param4 } : {}),
  }
  writeSkillParams1234_113c(caster, skillId, params)
  // 0x6FB77891: push 0x1080; call D2Common.#10137.
  caster.usedSkillFlags = 0x1080
  return { ok: true, fallbackAttack: false, destX, destY, params }
}

/**
 * `D2Client.dll 0x6FB06DA0` (called by `SkillCltDoFunc[56]` `0x6FB08B80` at `0x6FB08C6C`):
 * Holds/rewinds the channeling unit's cast animation frame using `MonStats2.InfernoAnim` (`+0x109`).
 * - Monster (`unitType === 1`): looks up `MonStats2` (`0x6FAB1260`). If `Skills.txt monanim` (`+0x11`)
 *   is `0x0e` (`MONMODE_SEQUENCE`), calls `D2Common.#10542(unit, infernoAnim - 1)` and sets
 *   `[unit+0x48] = (infernoAnim + 1) << 8`. Otherwise (including `#193 DiabLight`, `monanim = 7` `SC`),
 *   sets `[unit+0x44] = (infernoAnim << 8) - 0x100` (`0x800` for Diablo/DClone/UberDiablo).
 * - Non-monster: calls `D2Common.#10542(unit, 8)` and sets `[unit+0x48] = 0x500`.
 */
function holdDiabLightAnimFrame0x6FB06DA0(
  world: ClientWorldInternal,
  caster: ClientUnit,
  monAnim: number,
): void {
  const cs = caster.castState
  if (caster.unitType === 'monster') {
    const infernoAnim = getMonsterInfernoAnim0x6FB06DA0(caster.classId)
    if (infernoAnim === undefined) return
    const npcUnit = world.npcMotion?.getUnit(caster.id)
    if (monAnim === 0x0e) {
      setUnitSeqFrame0x6FD7F0C0(caster, infernoAnim - 1)
      const remain = ((infernoAnim + 1) << 8) | 0
      if (npcUnit) npcUnit.wFrameCount = remain
      if (cs) cs.dwFrameRemain = remain
    } else {
      const holdFrame = ((infernoAnim << 8) - 0x100) | 0
      if (npcUnit) npcUnit.wFrame = holdFrame
      if (cs) cs.dwFrame = holdFrame
    }
    return
  }
  setUnitSeqFrame0x6FD7F0C0(caster, 8)
  if (cs) cs.dwFrameRemain = 0x500
}

/**
 * 1.13c `SkillCltDoFunc[54]` (`0x6FB08C90` -> `0x6FB08370` -> `0x6FB06E10`, Issue #1173):
 * Re-resolves live target coordinates via `0x6FB51340` (which always returns 1, substituting
 * `0x6FB50B30` facing offset when either coordinate is 0), rotates the caster toward `(tx, ty)`
 * via `D2Common.#10739` (`bInstant = 0`, `0x6FB08D24`), computes `rangeFrames = clamp(Param2 + slvl - 1, 1, 255)`,
 * and spawns 2 flame puffs per tick with `velocity = Vel + [-2,-1,0,1,2][rand % 5]` and
 * `animSpeed = max(1, floor((AnimLen * 16) / rangeFrames))`.
 */
export function spawnCltDo54InfernoTick113c(
  world: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  targetX: number,
  targetY: number,
  skillLevel = 1,
): ClientUnit[] {
  const spec = CLT_DO54_INFERNO_113C[skillId]
  if (!spec) return []
  const slvl = Math.max(1, skillLevel)
  const rangeFrames = Math.max(1, Math.min(255, spec.param2 + slvl - 1))
  const aim = resolveSkillTargetCoordinates0x6FB51340(world, caster, targetX, targetY)
  faceUnitToward0x6FD852F0(world, caster, aim.x, aim.y)
  const coincident =
    Math.floor(aim.x) === Math.floor(caster.x) && Math.floor(aim.y) === Math.floor(caster.y)
  const dest = coincident ? facingFallbackCoordinates0x6FB50B30(caster) : aim
  const destX = dest.x
  const destY = dest.y

  const out: ClientUnit[] = []
  for (let i = 0; i < 2; i++) {
    const pickB =
      spec.cltMissileB !== '' && (SEED_RollRandomNumber(caster.seed) & 1) !== 0
    const mKey = pickB ? spec.cltMissileB : spec.cltMissileA
    const row = getMissileTxtData(mKey)
    // 1.13c 0x6FB08370 (0x6FB0838C..0x6FB083BF): roll caster.seed BEFORE velocity-delta table;
    // when (r & 3) !== 0 (75% of puffs), tag MISSILEFLAG_NOLIGHT (0x4025 -> noLight: true).
    const lightRoll = SEED_RollRandomNumber(caster.seed)
    const noLight = (lightRoll & 3) !== 0
    const velDelta =
      CLT_DO54_VEL_DELTA_TABLE_113C[(SEED_RollRandomNumber(caster.seed) >>> 0) % 5] ?? 0
    const velocity = Math.max(1, row.vel + velDelta)
    const animSpeed = Math.max(1, Math.floor((Math.max(1, row.animLen) * 16) / rangeFrames))
    const m = world.spawnMissileByKey(mKey, caster.x, caster.y, destX, destY, {
      ownerType: caster.unitType,
      ownerId: caster.id,
      sourceSkillId: skillId,
      skillLevel: slvl,
      maxTicks: rangeFrames,
      velocity,
      pierce: true,
      noLight,
      missileCreateFlags: noLight ? 0x4025 : 0x25,
    })
    m.animSpeed = animSpeed
    out.push(m)
  }
  return out
}

const CLT_DO56_VEL_DELTA_TABLE_113C = [-1, -3, -2, -1, 0] as const

/**
 * 1.13c `SkillCltDoFunc[56]` (`0x6FB08B80` -> `0x6FB08370` -> `0x6FB06E10` + `0x6FB06DA0`, `Skills.txt` #193 `DiabLight`, Issue #1174):
 * - Checks the `cltcalc1` cadence gate (`Param1 + 1 < cltcalc1` -> stores `Param1 + 1` and returns `undefined`, else zeroes `Param1`).
 * - Re-resolves live target coordinates via `0x6FB51340` and rotates caster via `D2Common.#10739` (`bInstant = 0`, `0x6FB08C4A`).
 * - Rolls `caster.seed` (`(r & 3) !== 0` -> 75% `MISSILEFLAG_NOLIGHT 0x4025`) BEFORE the 5-entry velocity delta roll.
 * - Rewinds/holds caster cast frame via `0x6FB06DA0` (`MonStats2.InfernoAnim` `+0x109`, `skills.bin #193 monanim = 7`).
 */
export function spawnCltDo56DiabLightTick113c(
  world: ClientWorldInternal,
  caster: ClientUnit,
  targetX: number,
  targetY: number,
  skillLevel = 1,
): ClientUnit | undefined {
  const skillRow = getSkillClientRow113c(193)
  const rawCalc1 = skillRow?.cltCalc[0] ?? ''
  const cadence = rawCalc1 !== '' && Number.isFinite(Number(rawCalc1)) ? Math.trunc(Number(rawCalc1)) : 0
  const nextCount = (readSkillParam1_113c(caster, 193) | 0) + 1
  if (nextCount < cadence) {
    writeSkillParam1_113c(caster, 193, nextCount)
    return undefined
  }
  writeSkillParam1_113c(caster, 193, 0)
  const slvl = Math.max(1, skillLevel)
  const row = getMissileTxtData('diablight')
  const rangeFrames = Math.max(1, Math.min(255, 30 + slvl - 1))
  const aim = resolveSkillTargetCoordinates0x6FB51340(world, caster, targetX, targetY)
  faceUnitToward0x6FD852F0(world, caster, aim.x, aim.y)
  const coincident =
    Math.floor(aim.x) === Math.floor(caster.x) && Math.floor(aim.y) === Math.floor(caster.y)
  const dest = coincident ? facingFallbackCoordinates0x6FB50B30(caster) : aim
  const destX = dest.x
  const destY = dest.y
  // 1.13c 0x6FB08370: roll caster.seed BEFORE velocity-delta table; 75% get MISSILEFLAG_NOLIGHT (0x4025).
  const lightRoll = SEED_RollRandomNumber(caster.seed)
  const noLight = (lightRoll & 3) !== 0
  const velDelta =
    CLT_DO56_VEL_DELTA_TABLE_113C[(SEED_RollRandomNumber(caster.seed) >>> 0) % 5] ?? 0
  const velocity = Math.max(1, row.vel + velDelta)
  const animSpeed = Math.max(1, Math.floor((Math.max(1, row.animLen) * 16) / rangeFrames))
  const m = world.spawnMissileByKey('diablight', caster.x, caster.y, destX, destY, {
    ownerType: caster.unitType,
    ownerId: caster.id,
    sourceSkillId: 193,
    skillLevel: slvl,
    maxTicks: rangeFrames,
    velocity,
    pierce: true,
    noLight,
    missileCreateFlags: noLight ? 0x4025 : 0x25,
  })
  m.animSpeed = animSpeed
  // 0x6FB08C6C: skills.bin row 193 +0x11 monanim = 7 (SC, MONMODE_CAST != 0x0e SQ).
  holdDiabLightAnimFrame0x6FB06DA0(world, caster, 7)
  return m
}

const CLT_DO71_VEL_DELTA_TABLE_113C = [-2, -1, 0, 1, 2] as const

/**
 * 1.13c `SkillCltDoFunc[71]` (`0x6FB757D0`, `Skills.txt` #282 `Imp Inferno`):
 * - Spawns ONLY 1 flame per tick chosen via `SEED_RollLimitedRandomNumber(caster.seed, 2)` (`impinfernoflame1`/`2`).
 * - Refreshes target coordinates from live `caster.targetUnit` if present.
 * - `posZ = 8 + trunc(caster.altitude)` (`cltcalc1 = 8 + 0x6FB77EC0(pCaster)`).
 * - Integer `velZ = trunc((-2 * posZ) / rangeFrames)` (0 px/tick for unmounted imp at slvl >= 2!).
 */
export function spawnCltDo71ImpInfernoTick113c(
  world: ClientWorldInternal,
  caster: ClientUnit,
  targetX: number,
  targetY: number,
  skillLevel = 1,
): ClientUnit[] {
  const slvl = Math.max(1, skillLevel)
  const rangeFrames = Math.max(1, Math.min(255, 16 + slvl - 1))
  const posZ = 8 + Math.trunc(caster.altitude ?? 0)
  // 0x6FB7596D..0x6FB75989: integer idiv trunc((-2 * posZ) / rangeFrames)
  const velZ = Math.trunc((-2 * posZ) / rangeFrames)
  const verticalDescentPerTick = velZ === 0 ? 0 : -velZ

  let tx = targetX
  let ty = targetY
  const liveTarget = resolveExplicitTargetUnit0x6FB55F70(world, caster)
  if (liveTarget && (liveTarget.x !== 0 || liveTarget.y !== 0)) {
    tx = liveTarget.x
    ty = liveTarget.y
  }
  const dx = tx - caster.x
  const dy = ty - caster.y
  const angle =
    Math.hypot(dx, dy) > 1e-5
      ? Math.atan2(dy, dx)
      : (((caster.direction ?? 0) & 63) / 64) * Math.PI * 2
  const destX = Math.hypot(dx, dy) > 1e-5 ? tx : caster.x + Math.cos(angle) * 16
  const destY = Math.hypot(dx, dy) > 1e-5 ? ty : caster.y + Math.sin(angle) * 16

  const pick = SEED_RollLimitedRandomNumber(caster.seed, 2)
  const mKey = pick === 0 ? 'impinfernoflame1' : 'impinfernoflame2'
  const row = getMissileTxtData(mKey)
  const velDelta =
    CLT_DO71_VEL_DELTA_TABLE_113C[(SEED_RollRandomNumber(caster.seed) >>> 0) % 5] ?? 0
  const velocity = Math.max(1, row.vel + velDelta)
  const animSpeed = Math.max(1, Math.floor((Math.max(1, row.animLen) * 16) / rangeFrames))
  const m = world.spawnMissileByKey(mKey, caster.x, caster.y, destX, destY, {
    ownerType: caster.unitType,
    ownerId: caster.id,
    sourceSkillId: 282,
    skillLevel: slvl,
    maxTicks: rangeFrames,
    velocity,
    pierce: true,
    altitude: posZ,
    verticalDescentPerTick,
  })
  m.animSpeed = animSpeed
  return [m]
}

/**
 * 1.13c `SkillCltDoFunc[77]` (`0x6FB75BA0`, `Skills.txt` #311 `'mon inferno sentry'`):
 * - Compares `world.frameCount` against `CltSt[52]` expiry tick (clearing `STATE_INFERNO = 12` on expiry).
 * - Evaluates `calc1 = ln34/2 + skill('Wake of Fire Sentry' #262).blvl` via `resolveOwnerBaseSkillLevel113c`
 *   (NEVER `caster.stats.get(262)` which is `item_absorb_slash`!).
 * - Spawns 1 random flame (`'inferno sentry 1'`/`'inferno sentry 2'`) per tick with `altitude = -37` (`cltcalc1`),
 *   `trajectoryFlags = 0x20`, `animSpeed = max(1, floor((15 * 16) / range))`, and clears `caster.flags &= ~0x40`.
 */
export function spawnCltDo77MonInfernoSentryTick0x6FB75BA0(
  world: ClientWorldInternal,
  caster: ClientUnit,
  targetX: number,
  targetY: number,
  skillLevel = 1,
): ClientUnit | undefined {
  const expiryTick = caster.castState?.skillParam1 ?? caster.infernoStateUntilTick
  if (expiryTick !== undefined && world.frameCount > expiryTick) {
    caster.states.remove(12)
    caster.infernoStateUntilTick = undefined
    return undefined
  }
  const wofBlvl = resolveOwnerBaseSkillLevel113c(world, caster, 262)
  const maxTicks = Math.max(1, 20 + wofBlvl)
  const dx = targetX - caster.x
  const dy = targetY - caster.y
  const angle =
    Math.hypot(dx, dy) > 1e-5
      ? Math.atan2(dy, dx)
      : (((caster.direction ?? 0) & 63) / 64) * Math.PI * 2
  const tx = Math.hypot(dx, dy) > 1e-5 ? targetX : caster.x + Math.cos(angle) * 16
  const ty = Math.hypot(dx, dy) > 1e-5 ? targetY : caster.y + Math.sin(angle) * 16
  const pick = SEED_RollLimitedRandomNumber(caster.seed, 2)
  const mKey = pick === 0 ? 'inferno sentry 1' : 'inferno sentry 2'
  const row = getMissileTxtData(mKey)
  const m = world.spawnMissileByKey(mKey, caster.x, caster.y, tx, ty, {
    ownerType: caster.unitType,
    ownerId: caster.id,
    sourceSkillId: 311,
    skillLevel: Math.max(1, skillLevel),
    maxTicks,
    pierce: true,
    altitude: -37,
    trajectoryFlags: 0x20,
  })
  const animLen = row.animLen || 15
  m.animSpeed = Math.max(1, Math.floor((animLen * 16) / maxTicks))
  clearUnitSkSrvDoFuncFlag0x40_113c(world, caster)
  return m
}

/**
 * 1.13c `D2Client.dll 0x6FB078F0` (`STATE_SPIDERLAY = 22`, `Skills.txt` #173 `SpiderLay`):
 * Moving monster outside town spawns `'spidergoolay'` (#143, `vel = 3`) behind its rounded 8-way facing
 * (`[(-2,-2),(0,-2),(2,-2),(2,0),(2,2),(0,2),(-2,2),(-2,0)]`) aimed at `(x + 3*dx, y + 3*dy)` and plays sound `1830` (`spider_web_1`).
 */
const SPIDERLAY_REAR_OFFSETS_0x6FB078F0: readonly (readonly [number, number])[] = Object.freeze([
  [-2, -2],
  [0, -2],
  [2, -2],
  [2, 0],
  [2, 2],
  [0, 2],
  [-2, 2],
  [-2, 0],
])

export function tickSpiderLayTrail0x6FB078F0(
  world: ClientWorldInternal,
  unit: ClientUnit,
  forceSubtileChanged = false,
  overrideSubX?: number,
  overrideSubY?: number,
): ClientUnit | undefined {
  if (unit.unitType !== 'monster' || isUnitDead0x6FB55440(unit)) return undefined
  if (!unit.states.has(22)) return undefined
  const isMoving =
    forceSubtileChanged ||
    unit.moving ||
    unit.mode === 2 ||
    unit.mode === 15 ||
    Boolean((unit as any)._wasMovingThisTick)
  if (!isMoving) return undefined
  const bx = overrideSubX ?? Math.floor(unit.x)
  const by = overrideSubY ?? Math.floor(unit.y)
  const unitAny = unit as unknown as { _spiderLayLastSubX?: number; _spiderLayLastSubY?: number }
  // D2Client:0x6FB07903 -> D2Common.#10203 (0x6FD5CE90): fire only when crossing into a new subtile.
  if (!forceSubtileChanged && unitAny._spiderLayLastSubX === bx && unitAny._spiderLayLastSubY === by) {
    return undefined
  }
  unitAny._spiderLayLastSubX = bx
  unitAny._spiderLayLastSubY = by
  const dir8 = (((unit.direction ?? 0) + 4) >> 3) & 7
  const [dx, dy] = SPIDERLAY_REAR_OFFSETS_0x6FB078F0[dir8]!
  const rx = bx + dx
  const ry = by + dy
  // D2Client:0x6FB079F2: test town status on the rear spawn coordinate's room (falling back to world.areaId).
  const rearArea =
    world._revealedRooms.size > 0
      ? world.resolveAreaFromRevealedRooms(rx, ry) || world.areaId
      : world.areaId
  if (isTownLevel(rearArea)) return undefined
  const slvl = Math.max(1, unit.skills.get(173) ?? unit.skillLevel ?? 1)
  const m = world.spawnMissileByKey('spidergoolay', rx, ry, bx + 3 * dx, by + 3 * dy, {
    classId: 143,
    ownerType: 'monster',
    ownerId: unit.id,
    sourceSkillId: 173,
    skillLevel: slvl,
    velocity: 3,
    missileCreateFlags: 0x25,
  })
  world.pushSoundRequest({
    kind: 'sound',
    soundId: 1830, // spider_web_1
    skillId: 173,
    unitId: unit.id,
    unit: { unitType: 'monster', id: unit.id, x: unit.x, y: unit.y },
    x: unit.x,
    y: unit.y,
    local: false,
  })
  return m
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
function setUnitSeqFrame0x6FD7F0C0(unit: ClientUnit, frame: number): void {
  if (!unit.castState) return
  const shifted = (frame | 0) << 8
  const base = unit.castState.dwSeqFrame ?? 0
  unit.castState.dwSeqFrame = ((base & 0xff) + shifted) | 0
}

/**
 * `SkillCltDoFunc[52]` (`0x6FB06700`, `#176 Submerge`) and `SkillCltDoFunc[47]` (`0x6FB06740`, `#162 MagottDown`):
 * Byte-for-byte identical in v1.13c. Queries `curFrame = [unit+0x44] >> 8` (`D2Common.#10569`),
 * unconditionally clears `bActionFrame` (`[unit+0x4e] = 0`), and when `curFrame <= 0` zeroes
 * `dwSeqSpeed` (`[unit+0x3c] = 0`) to halt sequence progression.
 */
function runCltDoSubmergeOrMagottDown0x6FB06700(
  world: ClientWorldInternal,
  caster: ClientUnit,
): boolean {
  const npcUnit = caster.unitType === 'monster' ? world.npcMotion?.getUnit(caster.id) : undefined
  const curFrame = (npcUnit ? npcUnit.wFrame : (caster.castState?.dwFrame ?? 0)) >> 8
  if (npcUnit) {
    npcUnit.wActionFrame = 0
  }
  if (curFrame <= 0) {
    if (npcUnit) npcUnit.wSeqSpeed = 0
    if (caster.castState) caster.castState.dwSeqSpeed = 0
  }
  return true
}

/**
 * `SkillCltDoFunc[46]` (`0x6FB06780`, `#159 MaggotEgg`):
 * Unconditionally clears `dwSeqSpeed` (`[unit+0x3c] = 0`) without touching `bActionFrame` (`+0x4e`).
 */
function runCltDo46MaggotEgg0x6FB06780(world: ClientWorldInternal, caster: ClientUnit): boolean {
  const npcUnit = caster.unitType === 'monster' ? world.npcMotion?.getUnit(caster.id) : undefined
  if (npcUnit) npcUnit.wSeqSpeed = 0
  if (caster.castState) caster.castState.dwSeqSpeed = 0
  return true
}

/**
 * `SkillCltDoFunc[49]` (`0x6FB06B20`, `#166 Swarm Move`: `calc1=11`, `calc2=19`):
 * When `usedSkillFlags & 0x2`, clears flags to `0` (`#10137`) and jumps sequence frame to `calc2` (`19`);
 * otherwise jumps sequence frame to `calc1` (`11`) via `D2Common.#10542`.
 */
function runCltDo49SwarmMove0x6FB06B20(caster: ClientUnit): boolean {
  const flags = caster.usedSkillFlags ?? 0
  let targetFrame = 11
  if ((flags & 0x2) !== 0) {
    caster.usedSkillFlags = 0
    targetFrame = 19
  }
  setUnitSeqFrame0x6FD7F0C0(caster, targetFrame)
  return true
}

/**
 * `SkillCltDoFunc[50]` (`0x6FB069E0`, `#167 Nest` & `#320 EvilHutSpawner`):
 * Reads `(x, y)` from `Param2`/`Param3` (`#10649`/`#10179`); if either is `0` returns `false`.
 * Zeroes both params (`#10554`/`#10748`), resolves the target room via `0x6FAB1400` (`NULL` -> `false`),
 * and clears pattern `1` collision mask `0x100` (`D2Common.#11073`).
 */
function runCltDo50NestClear0x6FB069E0(
  world: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
): boolean {
  const cs = caster.castState?.skillId === skillId ? caster.castState : undefined
  const used = caster.usedSkillParams?.skillId === skillId ? caster.usedSkillParams : undefined
  const nx = cs?.skillParam2 ?? used?.param2 ?? caster.nestCollisionX ?? 0
  const ny = cs?.skillParam3 ?? used?.param3 ?? caster.nestCollisionY ?? 0
  if (nx === 0 || ny === 0) return false
  if (cs) {
    cs.skillParam2 = 0
    cs.skillParam3 = 0
  }
  if (used) {
    caster.usedSkillParams = { skillId, param1: used.param1, param2: 0, param3: 0 }
  }
  caster.nestCollisionX = 0
  caster.nestCollisionY = 0
  return world.clearSubTileCollisionPattern113c(nx, ny, 1, 0x100, caster.x, caster.y) === true
}

/**
 * `SkillCltDoFunc[62]` (`0x6FB06C40`, `#206 Mosquito`: `Skills.txt Param1 = 12`):
 * Reads `targetId = Param2` (`#10649`) and `targetType = Param3` (`#10179`).
 * - If target unit is absent: sets `Param1 = 0` (`#10243`) and returns `false`.
 * - If `D2Common.#11138(caster, target, 0)` is false: returns `false` without clearing `Param1`.
 * - Decrements `Param1` (`rem = Param1 - 1`); if `rem <= 0` returns `false` without writing `Param1`.
 * - Otherwise writes `Param1 = rem`, rewinds `dwSeqFrame` to `Skills.txt Param1` (`12`, `#10542`),
 *   and aligns `[caster+0x48] = ([caster+0x48] & ~0xff) + 0x100`.
 */
function runCltDo62Mosquito0x6FB06C40(
  world: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
): boolean {
  const row = getSkillClientRow113c(skillId)
  if (!row) return false
  const cs = caster.castState?.skillId === skillId ? caster.castState : undefined
  const used = caster.usedSkillParams?.skillId === skillId ? caster.usedSkillParams : undefined
  const param1 = cs?.skillParam1 ?? used?.param1 ?? 0
  const targetId = cs?.skillParam2 ?? used?.param2 ?? 0
  const targetType = cs?.skillParam3 ?? used?.param3 ?? -1
  const target =
    targetType >= 0 && targetType <= 5 ? world.getUnit(unitTypeFromId(targetType as UnitType), targetId) : undefined
  const writeParam1 = (val: number): void => {
    if (cs) cs.skillParam1 = val
    if (used) {
      caster.usedSkillParams = {
        skillId,
        param1: val,
        param2: used.param2,
        ...(used.param3 !== undefined ? { param3: used.param3 } : {}),
      }
    }
  }
  if (!target) {
    writeParam1(0)
    return false
  }
  if (!isUnitInMeleeRange0x6FD826C0(world, caster, target, 0)) {
    return false
  }
  const rem = (param1 | 0) - 1
  if (rem <= 0) {
    return false
  }
  writeParam1(rem)
  const rewindFrame = row.params[0] ?? 12
  setUnitSeqFrame0x6FD7F0C0(caster, rewindFrame)
  const npcUnit = caster.unitType === 'monster' ? world.npcMotion?.getUnit(caster.id) : undefined
  if (npcUnit) {
    const nextRemain = ((npcUnit.wFrameCount & ~0xff) + 0x100) | 0
    npcUnit.wFrameCount = nextRemain
    if (cs) cs.dwFrameRemain = nextRemain
  } else if (cs) {
    cs.dwFrameRemain = (((cs.dwFrameRemain ?? 0) & ~0xff) + 0x100) | 0
  }
  return true
}

/**
 * Spawns `#161 MagottUp` debris (`CltSt[32]` `0x6FB0724C..0x6FB072B8`):
 * `'sand pile'` (`#76`, `cltmissileb`) when the caster's room is in Act 2 (`areaId 40..74`,
 * `D2Common.#10331 -> #10826 -> #10459 == 1`), otherwise `'dirt pile'` (`#322`, `cltmissilea`).
 */
function spawnMagottUpPile0x6FB0724C(
  world: ClientWorldInternal,
  caster: ClientUnit,
  x: number,
  y: number,
  skillLevel: number,
): void {
  const row = getSkillClientRow113c(161)
  if (!row || row.cltMissileA === '') return
  const roomArea =
    world._revealedRooms.size > 0
      ? world.resolveAreaFromRevealedRooms(Math.floor(x), Math.floor(y))
      : world.areaId
  const isAct2 = roomArea >= 40 && roomArea <= 74
  const pileKey = isAct2 && row.cltMissileB !== '' ? row.cltMissileB : row.cltMissileA
  const pile = world.spawnMissileByKey(pileKey, x, y, x, y, {
    ownerType: caster.unitType,
    ownerId: caster.id,
    sourceSkillId: 161,
    skillLevel: Math.max(1, skillLevel),
  })
  pile.vx = 0
  pile.vy = 0
}

/**
 * 1.13c `SkillCltDoFunc[59]` (`0x6FB06790`, `Skills.txt` #198 `DiabRun`: `calc1=20`, `Param1..6=[8,14,5,13,16,6]`):
 * - Frame 5: launches charge pathing (`vel = max(0x100, applyPct(20<<8, stat67, 100))`, `pathType = 1`, `usedSkillFlags = 1`).
 * - Frame 13: loops sequence back to `dwFrame = 6 << 8`, `dwFrameRemain = 16 << 8`.
 * - Arrival (`dist <= 1`) or `usedSkillFlags & 2`: clears flags, jumps to `dwFrame = 14 << 8`, `dwFrameRemain = 8 << 8`.
 */
export function stepCltDo59DiabRun0x6FB06790(
  world: ClientWorldInternal,
  caster: ClientUnit,
  targetX: number,
  targetY: number,
): boolean {
  const cs = caster.castState
  if (!cs || cs.skillId !== 198) return false
  const curFrame = (cs.dwFrame ?? 0) >> 8
  const dx = targetX - caster.x
  const dy = targetY - caster.y
  const dist = Math.hypot(dx, dy)

  if (cs.diabRunPhase === 1) {
    if (dist <= 1 || ((caster.usedSkillFlags ?? 0) & 2) !== 0) {
      caster.usedSkillFlags = 0
      cs.diabRunPhase = 2
      cs.dwFrame = 14 << 8
      cs.dwFrameRemain = 8 << 8
      return true
    }
    const stepSpeed = cs.chargeStepSpeed ?? (20 << 8) / 4096
    const step = Math.min(dist, stepSpeed)
    if (dist > 1e-5) {
      const nx = caster.x + (dx / dist) * step
      const ny = caster.y + (dy / dist) * step
      if (world.isSubTileBlocked(nx, ny)) {
        caster.usedSkillFlags = 0
        cs.diabRunPhase = 2
        cs.dwFrame = 14 << 8
        cs.dwFrameRemain = 8 << 8
        return true
      }
      caster.x = nx
      caster.y = ny
      caster.targetX = nx
      caster.targetY = ny
      if (caster.unitType === 'monster') {
        world.npcMotion.syncSkillDisplacement(caster.id, nx, ny, caster.direction)
      }
    }
    if (Math.hypot(targetX - caster.x, targetY - caster.y) <= 1) {
      caster.usedSkillFlags = 0
      cs.diabRunPhase = 2
      cs.dwFrame = 14 << 8
      cs.dwFrameRemain = 8 << 8
      return true
    }
  }

  if (curFrame >= 5 && (cs.diabRunPhase ?? 0) === 0) {
    const stat67 = caster.velocityPercent ?? caster.stats.get(67) ?? 0
    const rawVel = 20 << 8
    const vel = Math.max(0x100, Math.trunc((rawVel * Math.max(0, 100 + stat67)) / 100))
    cs.chargeVelocity = vel
    cs.chargeStepSpeed = vel / 4096
    cs.diabRunPhase = 1
    ;(cs as any).pathType = 1
    caster.usedSkillFlags = 1
    return true
  }

  if (curFrame >= 13 && cs.diabRunPhase === 1) {
    cs.dwFrame = 6 << 8
    cs.dwFrameRemain = 16 << 8
    return true
  }
  return true
}

/** Exact v1.13c `MonSeq.txt` `seq_queendeath` (54 rows, indices `0x00..0x35` -> DT sprite frames). */
export const SEQ_QUEENDEATH_FRAMES_113C: readonly number[] = Object.freeze([
  // 0x00..0x16: DT 0..22 (event=1 at 0x16 -> curFrame=22)
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22,
  // 0x17..0x26: DT 21..6 (event=1 at 0x26 -> curFrame=6)
  21, 20, 19, 18, 17, 16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6,
  // 0x27..0x35: DT 23,23..29,29,30 (event=1 at 0x35 -> curFrame=30 = 0x1e)
  23, 23, 24, 24, 25, 25, 26, 26, 27, 27, 28, 28, 29, 29, 30,
])

/**
 * Advances `QueenDeath` (`#216`) along `MonSeq.txt` `seq_queendeath` (`dwSeqFrame` `+0x38` separate from
 * decoded sprite `dwFrame` `+0x44` per `D2Common:0x6FD7F100`/`0x6FD7E6E0`) and triggers `stepCltDo64QueenDeath0x6FB07860`
 * on the three `event = 1` sequence indices (`0x16`, `0x26`, `0x35`).
 */
export function advanceQueenDeathSequenceTick0x6FB07860(
  world: ClientWorldInternal,
  caster: ClientUnit,
  step256: number,
): boolean {
  const cs = caster.castState
  if (!cs || cs.skillId !== 216) return false
  const prevSeqFixed = cs.dwSeqFrame ?? cs.dwFrame ?? 0
  const prevSeq = prevSeqFixed >> 8
  const nextSeqFixed = prevSeqFixed + step256
  const nextSeq = Math.min(SEQ_QUEENDEATH_FRAMES_113C.length - 1, nextSeqFixed >> 8)
  cs.dwSeqFrame = nextSeqFixed
  cs.dwFrame = SEQ_QUEENDEATH_FRAMES_113C[nextSeq]! << 8
  for (const evIdx of [0x16, 0x26, 0x35] as const) {
    if (prevSeq < evIdx && nextSeq >= evIdx) {
      cs.dwFrame = SEQ_QUEENDEATH_FRAMES_113C[evIdx]! << 8
      stepCltDo64QueenDeath0x6FB07860(world, caster)
      break
    }
  }
  return true
}

/**
 * 1.13c `SkillCltDoFunc[64]` (`0x6FB07860`, `Skills.txt` #216 `QueenDeath`):
 * Emits ZERO missiles. 3-frame death animation state machine on decoded sprite `curFrame = dwFrame >> 8`:
 * - Frame `6` (`seqIdx 0x26`): `D2Common.#10542(unit, 7)` (`dwSeqFrame = 7 << 8`), `dwFrameRemain = 0x3200`.
 * - Frame `0x16` (22, `seqIdx 0x16`): if `conv < 4`, increments `conv` (lets `MonSeq` play `0x17..0x26` down to 6);
 *   else `D2Common.#10542(unit, 0x28)` (`dwSeqFrame = 0x28 << 8`, `dwFrameRemain = 0x1100`).
 * - Frame `0x1e` (30, `seqIdx 0x35`): transitions to `MONMODE_DEAD = 12` and sets `UNITFLAG_DEAD (0x10000)`.
 */
export function stepCltDo64QueenDeath0x6FB07860(
  world: ClientWorldInternal,
  caster: ClientUnit,
): boolean {
  const cs = caster.castState
  if (!cs || cs.skillId !== 216) return false
  const curFrame = (cs.dwFrame ?? 0) >> 8
  if (curFrame === 6) {
    cs.dwSeqFrame = 7 << 8
    cs.dwFrame = SEQ_QUEENDEATH_FRAMES_113C[7]! << 8
    cs.dwFrameRemain = 0x3200
    return true
  }
  if (curFrame === 0x16) {
    const conv = cs.queenDeathConvulsions ?? 0
    if (conv < 4) {
      cs.queenDeathConvulsions = conv + 1
    } else {
      cs.dwSeqFrame = 0x28 << 8
      cs.dwFrame = SEQ_QUEENDEATH_FRAMES_113C[0x28]! << 8
      cs.dwFrameRemain = 0x1100
    }
    return true
  }
  if (curFrame === 0x1e) {
    caster.mode = 12
    caster.dead = true
    caster.flags = (caster.flags | 0x10000) >>> 0
    const npcUnit = world.npcMotion.getUnit(caster.id)
    if (npcUnit) {
      world.npcMotion.changeAnimMode0x6FADA6C0(npcUnit, 12, true)
      npcUnit.dwFlags = (npcUnit.dwFlags | 0x10000) >>> 0
    }
    world.clearUnitCastState(caster)
    return true
  }
  return true
}

/**
 * 1.13c `Skills.txt` monster teleport family with `cltstfunc = 48` (`0x6FB74550`) and
 * `cltdofunc = 73` (`0x6FB744D0`) / `cltdofunc = 74` (`0x6FB75050`, Issues #1190, #1191):
 * - `#292 Teleport 2`: `cltmissilea = ''`, `cltmissileb = ''`
 * - `#329 Baal Teleport`: `cltmissilea = ''`, `cltmissileb = 'baalteleport'` (#613)
 * - `#330 Imp Teleport`: `cltmissilea = 'imp teleport'` (#451), `cltmissileb = 'imp teleport'` (#451)
 * - `#331 Baal Clone Teleport`: `cltmissilea = 'baalclonedeath'` (#614), `cltmissileb = 'baalteleport'` (#613)
 */
export interface CltDo73TeleportSpec113c {
  readonly cltMissileA?: string
  readonly cltMissileB?: string
}

export const CLT_DO73_74_TELEPORT_113C: Readonly<Record<number, CltDo73TeleportSpec113c>> =
  Object.freeze({
    292: Object.freeze({}),
    329: Object.freeze({ cltMissileB: 'baalteleport' }),
    330: Object.freeze({ cltMissileA: 'imp teleport', cltMissileB: 'imp teleport' }),
    331: Object.freeze({ cltMissileA: 'baalclonedeath', cltMissileB: 'baalteleport' }),
  })

/**
 * 1.13c `SkillCltStFunc[47]` (`0x6FB752E0`, `Skills.txt` #287/#288/#303/#304/#305, Issue #1199):
 * Catapult skills lob `cltmissilea` with `Range = 25` (`cltcalc1 = 16`) and `AlwaysExplode = 1`.
 */
export const CLT_ST47_CATAPULT_BALL_113C: Readonly<Record<number, string>> = Object.freeze({
  287: 'catapultchargedball',
  288: 'catapult spike ball',
  303: 'catapult cold ball',
  304: 'catapult plague ball',
  305: 'catapult meteor ball',
})

/**
 * Exact `D2Client.dll 0x6FB87078` / `0x6FB87098` 8-entry direction offset table for
 * `SkillCltStFunc[49]` (`0x6FB75C70` -> `0x6FB75730`, `Skills.txt` #294 `Vine Attack`), indexed by `i & 7`.
 */
export const CLT_ST49_VINE_OCTANT_OFFSETS_113C: readonly (readonly [number, number])[] =
  Object.freeze([
    [0, 1],
    [0, -1],
    [1, 0],
    [-1, 0],
    [1, 1],
    [-1, -1],
    [-1, 1],
    [1, -1],
  ])

/**
 * Exact `D2Client.dll 0x6FB073A0` (`SkillCltDoFunc[48]`, `Skills.txt` #164 `AndrialSpray`):
 * Composed 8x9 target offset table `D2Common.#10740(0x6FB85CD0[dir8]) + D2Common.#10740(0x6FB85CD8[dir8*9 + step])`.
 * Missiles spawn AT CASTER `(caster.x, caster.y)` (base offset is added to TARGET point, NOT spawn origin!).
 */
export const ANDARIAL_SPRAY_SPAWN_OFFSET_113C: readonly (readonly [number, number])[] = Object.freeze([
  [0, 0],
  [0, 0],
  [0, 0],
  [0, 0],
  [0, 0],
  [0, 0],
  [0, 0],
  [0, 0],
])

export const ANDARIAL_SPRAY_FAN_OFFSETS_113C: readonly (readonly (readonly [number, number])[])[] =
  Object.freeze([
    [[0, 6], [1, 5], [2, 5], [2, 4], [3, 3], [4, 2], [5, 2], [5, 1], [6, 0]],
    [[-3, 3], [-2, 3], [-2, 4], [-1, 3], [0, 3], [1, 3], [2, 4], [2, 3], [3, 3]],
    [[-6, 0], [-5, 1], [-5, 2], [-4, 2], [-3, 3], [-2, 4], [-2, 5], [-1, 5], [0, 6]],
    [[-3, -3], [-3, -2], [-4, -2], [-3, -1], [-3, 0], [-3, 1], [-4, 2], [-3, 2], [-3, 3]],
    [[0, -6], [-1, -5], [-2, -5], [-2, -4], [-3, -3], [-4, -2], [-5, -2], [-5, -1], [-6, 0]],
    [[3, -3], [2, -3], [1, -4], [1, -3], [0, -3], [-1, -3], [-1, -4], [-2, -3], [-3, -3]],
    [[6, 0], [5, -1], [5, -2], [4, -2], [3, -3], [2, -4], [2, -5], [1, -5], [0, -6]],
    [[3, 3], [3, 2], [4, 2], [3, 1], [3, 0], [3, -1], [4, -2], [3, -2], [3, -3]],
  ])

/**
 * 1.13c `SkillCltDoFunc[48]` (`0x6FB073A0`, `#164 AndrialSpray`):
 * Emits 1 `'andarielspray'` bolt at CASTER `(caster.x, caster.y)` for sequence step `0..8`
 * using rounded `dir8 = ((dir64 + 4) >> 3) & 7` (`D2Common.#10266`) and the exact composed
 * `D2Common.#10740(0x6FB85CD0[dir8]) + D2Common.#10740(0x6FB85CD8[dir8*9 + step])` target offset.
 */
export function spawnCltDo48AndrialSprayStep0x6FB073A0(
  world: ClientWorldInternal,
  caster: ClientUnit,
  targetX: number,
  targetY: number,
  skillLevel: number,
  step: number,
): ClientUnit {
  const clampedStep = Math.max(0, Math.min(8, Math.trunc(step)))
  const lockedTx = (caster.castState as any)?.andarialSprayTargetX ?? targetX
  const lockedTy = (caster.castState as any)?.andarialSprayTargetY ?? targetY
  const dir64 =
    lockedTx !== caster.x || lockedTy !== caster.y
      ? dir64FromPoints(caster.x, caster.y, lockedTx, lockedTy, caster.direction ?? 0)
      : (caster.direction ?? 0) & 63
  const dir8 = ((dir64 + 4) >> 3) & 7
  const fanRow = ANDARIAL_SPRAY_FAN_OFFSETS_113C[dir8] ?? ANDARIAL_SPRAY_FAN_OFFSETS_113C[0]!
  const [fx, fy] = fanRow[clampedStep]!
  return world.spawnMissileByKey('andarielspray', caster.x, caster.y, caster.x + fx, caster.y + fy, {
    ownerType: caster.unitType,
    ownerId: caster.id,
    sourceSkillId: 164,
    skillLevel: Math.max(1, skillLevel),
    maxTicks: 40,
    pierce: true,
  })
}

/**
 * 1.13c `SkillCltDoFunc[60]` (`0x6FB07D50`, `Skills.txt` #203 `DesertTurret`):
 * Returns `[]` when `dx === 0 && dy === 0`; uses signed truncation by `6` (`Math.trunc(relX / 6)`, `Math.trunc(relY / 6)`).
 */
export function computeCltDo60DesertTurretShots113c(
  startX: number,
  startY: number,
  targetX: number,
  targetY: number,
  count = 3,
): { sx: number; sy: number; tx: number; ty: number }[] {
  const cx = Math.floor(startX)
  const cy = Math.floor(startY)
  const dx = Math.floor(targetX) - cx
  const dy = Math.floor(targetY) - cy
  if (dx === 0 && dy === 0) {
    return []
  }
  let stepX = 0
  let stepY = 0
  if (dx < 0) {
    if (dy < 0) {
      stepX = 2
      stepY = -2
    } else if (dy > 0) {
      stepX = -2
      stepY = -2
    } else {
      stepX = 0
      stepY = -2
    }
  } else if (dx > 0) {
    if (dy < 0) {
      stepX = 2
      stepY = 2
    } else if (dy > 0) {
      stepX = -2
      stepY = 2
    } else {
      stepX = 0
      stepY = 2
    }
  } else {
    if (dy < 0) {
      stepX = 2
      stepY = 0
    } else {
      stepX = -2
      stepY = 0
    }
  }
  const half = count >> 1
  let relX = dx - half * stepX
  let relY = dy - half * stepY
  const out: { sx: number; sy: number; tx: number; ty: number }[] = []
  for (let i = 0; i < count; i++) {
    // 0x6FB07EEA..0x6FB07F16: imul 0x2aaaaaab (ceil(2^32 / 6)) -> signed truncation by 6!
    const sx = cx + Math.trunc(relX / 6)
    const sy = cy + Math.trunc(relY / 6)
    out.push({
      sx,
      sy,
      tx: sx + relX,
      ty: sy + relY,
    })
    relX += stepX
    relY += stepY
  }
  return out
}

/**
 * 1.13c `SkillCltStFunc[44]` (`0x6FB07540`, `Skills.txt` #213 `HellMeteor`):
 * D2Trajectory uses 11-bit fixed-point Z (`TRAJ_FIXED_SHIFT = 11`, scale = 2048):
 * - `downPosZ = 0xafc800 >> 11 = 5625` px, `downVelZ = -51200 >> 11 = -25` px/tick (`downStep = 25`),
 * - `upVelZ = +30720 >> 11 = +15` px/tick (`upStep = -15`),
 * - `upBall` (`hellmeteorball` #337) keeps its Missiles.txt `Range = 225` (NOT 50),
 * - Descending missiles enforce `checkStationarySpawnRange0x6FB51540` (`dist^2 <= 10000`).
 */
export function spawnHellMeteorCltSt44_113c(
  world: ClientWorldInternal,
  caster: ClientUnit,
  targetX: number,
  targetY: number,
  skillLevel = 1,
): void {
  const slvl = Math.max(1, skillLevel)
  const ownerType = caster.unitType
  const ownerId = caster.id
  const downAlt = 0xafc800 >> TRAJ_FIXED_SHIFT // 5625
  const downStep = 51200 >> TRAJ_FIXED_SHIFT // 25
  const upStep = -(30720 >> TRAJ_FIXED_SHIFT) // -15 (ascends by 15 px/tick)

  if (checkStationarySpawnRange0x6FB51540(caster, targetX, targetY)) {
    const down = world.spawnMissileByKey('hellmeteordown', targetX, targetY, targetX, targetY, {
      ownerType,
      ownerId,
      sourceSkillId: 213,
      skillLevel: slvl,
      maxTicks: 225,
      altitude: downAlt,
      verticalDescentPerTick: downStep,
    })
    down.vx = 0
    down.vy = 0
    down.alwaysExplode = true

    const downBall = world.spawnMissileByKey('hellmeteorball', targetX, targetY, targetX, targetY, {
      ownerType,
      ownerId,
      sourceSkillId: 213,
      skillLevel: slvl,
      maxTicks: 225,
      altitude: downAlt,
      verticalDescentPerTick: downStep,
    })
    downBall.vx = 0
    downBall.vy = 0
  }

  const up = world.spawnMissileByKey('hellmeteorup', caster.x, caster.y, caster.x, caster.y, {
    ownerType,
    ownerId,
    sourceSkillId: 213,
    skillLevel: slvl,
    maxTicks: 50,
    altitude: 0,
    verticalDescentPerTick: upStep,
  })
  up.vx = 0
  up.vy = 0

  // 0x6FB07637: upBall ('hellmeteorball' #337) keeps Missiles.txt Range = 225 (no maxTicks override!).
  const upBall = world.spawnMissileByKey('hellmeteorball', caster.x, caster.y, caster.x, caster.y, {
    ownerType,
    ownerId,
    sourceSkillId: 213,
    skillLevel: slvl,
    altitude: 0,
    verticalDescentPerTick: upStep,
  })
  upBall.vx = 0
  upBall.vy = 0

  for (const launchKey of ['hellmeteorlaunch2', 'hellmeteorlaunch1'] as const) {
    const launch = world.spawnMissileByKey(launchKey, caster.x, caster.y, caster.x, caster.y, {
      ownerType,
      ownerId,
      sourceSkillId: 213,
      skillLevel: slvl,
      maxTicks: 22,
    })
    launch.vx = 0
    launch.vy = 0
    launch.animSpeed = 8
  }
}

/**
 * 1.13c Skills.txt #277 ('Blade Shield') + Missiles.txt #553 ('blade shield attachment', pCltDoFunc=57 @ 0x6FB66F60):
 * Ensures exactly one 'blade shield attachment' missile unit is anchored to `owner` while state 158 ('bladeshield')
 * is active, with Range=500 + LevRange=100 * slvl frames.
 */
export function ensureBladeShieldAttachment113c(
  world: ClientWorldInternal,
  owner: ClientUnit,
  skillLevel?: number,
): ClientUnit {
  const isSelf =
    owner.unitType === 'player' && (owner.id === world.selfId || world.selfId === 0)
  const resolvedLevel = Math.max(
    1,
    skillLevel ??
      (isSelf ? world._self.skills.get(277) : undefined) ??
      (owner as any).bladeShieldSkillLevel ??
      owner.skillLevel ??
      1,
  )
  ;(owner as any).bladeShieldSkillLevel = resolvedLevel
  for (const u of world._units.values()) {
    if (
      u.unitType === 'missile' &&
      u.missileKey === 'blade shield attachment' &&
      u.ownerType === owner.unitType &&
      u.ownerId === owner.id
    ) {
      u.x = owner.x
      u.y = owner.y
      u.vx = 0
      u.vy = 0
      u.skillLevel = resolvedLevel
      u.ageTicks = 0
      u.maxTicks = 500 + resolvedLevel * 100
      return u
    }
  }
  const attachment = world.spawnMissileByKey(
    'blade shield attachment',
    owner.x,
    owner.y,
    owner.x,
    owner.y,
    {
      ownerType: owner.unitType,
      ownerId: owner.id,
      sourceSkillId: 277,
      skillLevel: resolvedLevel,
    },
  )
  attachment.vx = 0
  attachment.vy = 0
  return attachment
}

/**
 * 1.13c `D2Common_11050` (`0x6FDA54E0`, `MonStats.txt` `MissA1`..`MissSQ`, Issue #1162):
 * Spawns the monster's mode projectile for `mode` (`4=A1`, `5=A2`, `7=C`, `8=S1`, `9=S2`, `10=S3`, `11=S4`, `14=SQ`)
 * from `(unit.x, unit.y)` toward its target.
 */
export function spawnMonsterModeMissileImpl(
  this: ClientWorldInternal,
  unit: ClientUnit,
  mode = unit.mode,
  targetX?: number,
  targetY?: number,
): ClientUnit | undefined {
  if (unit.unitType !== 'monster' || unit.dead) return undefined
  const missileKey =
    getMonsterModeMissile113c(unit.classId, mode) ??
    (mode === 4 || mode === 5 ? resolveRangedAttackMissileKey113c(this, unit, mode) : undefined)
  if (!missileKey) return undefined

  let tx = targetX
  let ty = targetY
  if (
    tx === undefined ||
    ty === undefined ||
    !Number.isFinite(tx) ||
    !Number.isFinite(ty) ||
    (tx === unit.x && ty === unit.y)
  ) {
    tx = undefined
    ty = undefined
    if (unit.targetUnit) {
      const tUnit = this.getUnit(unit.targetUnit.unitType as any, unit.targetUnit.id)
      if (tUnit && (tUnit.x !== unit.x || tUnit.y !== unit.y)) {
        tx = tUnit.x
        ty = tUnit.y
      } else if (
        (unit.targetUnit.unitType === 'player' || (unit.targetUnit.unitType as unknown) === 0) &&
        (unit.targetUnit.id === this.selfId || this.selfId === 0) &&
        (this._self.x !== unit.x || this._self.y !== unit.y)
      ) {
        tx = this._self.x
        ty = this._self.y
      }
    }
    if (
      (tx === undefined || ty === undefined) &&
      unit.targetX !== undefined &&
      unit.targetY !== undefined &&
      (unit.targetX !== 0 || unit.targetY !== 0) &&
      (unit.targetX !== unit.x || unit.targetY !== unit.y)
    ) {
      tx = unit.targetX
      ty = unit.targetY
    }
    if (
      (tx === undefined || ty === undefined) &&
      !this.isFriendlyOrNonHostileMonster(unit) &&
      (this._self.x !== 0 || this._self.y !== 0) &&
      (this._self.x !== unit.x || this._self.y !== unit.y)
    ) {
      tx = this._self.x
      ty = this._self.y
    }
    if ((tx === undefined || ty === undefined) && this.isFriendlyOrNonHostileMonster(unit)) {
      let bestHostile: ClientUnit | undefined
      let bestDist = Infinity
      for (const m of this._monsters.values()) {
        if (m.dead || m.id === unit.id || this.isFriendlyOrNonHostileMonster(m)) continue
        const d = Math.hypot(m.x - unit.x, m.y - unit.y)
        if (d > 1e-5 && d < bestDist) {
          bestDist = d
          bestHostile = m
        }
      }
      if (bestHostile) {
        tx = bestHostile.x
        ty = bestHostile.y
      }
    }
    if (tx === undefined || ty === undefined) {
      const dirAngle = (((unit.direction ?? 0) & 63) / 64) * Math.PI * 2
      tx = unit.x + Math.cos(dirAngle) * 10
      ty = unit.y + Math.sin(dirAngle) * 10
    }
  }

  ;(unit as any)._lastModeMissileMode = mode
  return this.spawnMissileByKey(missileKey, unit.x, unit.y, tx, ty, {
    ownerType: 'monster',
    ownerId: unit.id,
    sourceSkillId: unit.lastSkillId ?? 0,
    skillLevel: Math.max(1, unit.skillLevel ?? 1),
  })
}

/**
 * 1.13c `SKILLS_CltDo20_Strafe` (`0x6FAC5820`, `Skills.txt` #26 `Strafe`):
 * Fires 1 `cltmissilea` (`'multipleshotarrow'`) or `cltmissileb` (`'multipleshotbolt'`) at the saved target
 * `(skillParam2, skillParam3)` or next `0xA283` enemy in `aurarangecalc = 35` (or raw cursor coords when none;
 * NEVER an angular fan), decrements `skillParam1`, and rolls back `dwFrame` by `Param6 = 50%` ONLY when a hostile
 * exists in range (ascending `dwUnitId` wrap-around via `0x6FB51A50`). With 0 hostiles, fires 1 straight arrow
 * and returns `rolledBack: false`.
 */
export function stepStrafeDo0x6FAC5820(
  world: ClientWorldInternal,
  caster: ClientUnit,
  targetX: number,
  targetY: number,
  skillLevel: number,
): { readonly missile: ClientUnit; readonly rolledBack: boolean; readonly intervalTicks: number; readonly ok: boolean } {
  const startX = caster.x
  const startY = caster.y
  const isXBow = world.isCrossbowEquipped(caster)
  const cltAb = SKILL_CLT_MISSILE_AB_113C[26]!
  const missileKey = isXBow ? cltAb.cltMissileB : cltAb.cltMissileA
  const slvl = Math.max(1, skillLevel)
  const cs = caster.castState?.skillId === 26 ? caster.castState : undefined

  let curTarget: ClientUnit | undefined
  let lastGuid = -1
  if (cs && cs.skillParam2 !== undefined && cs.skillParam3 !== undefined && cs.skillParam3 >= 0) {
    const saved = world.getUnit(unitTypeFromId(cs.skillParam2 as any), cs.skillParam3)
    if (
      saved &&
      Math.hypot(saved.x - startX, saved.y - startY) <= 35 &&
      matchesUnitFilter0x6FB51620(world, caster, saved, 0xa283)
    ) {
      curTarget = saved
      lastGuid = saved.id
    }
  }
  if (!curTarget) {
    const first = findNextTargetByGuid0x6FB51A50(world, caster, startX, startY, 35, 0x0003, lastGuid)
    curTarget = first.target
    if (curTarget) lastGuid = curTarget.id
  }

  const aimX = curTarget ? curTarget.x : targetX
  const aimY = curTarget ? curTarget.y : targetY
  caster.faceToward(aimX, aimY, true)
  const missile = world.spawnMissileByKey(missileKey, startX, startY, aimX, aimY, {
    ownerType: caster.unitType,
    ownerId: caster.id,
    sourceSkillId: 26,
    skillLevel: slvl,
  })

  if (cs) {
    const prevRem = cs.skillParam1 ?? cs.strafeTotalShots ?? 1
    const rem = Math.max(0, prevRem - 1)
    cs.skillParam1 = rem
    if (rem > 0) {
      // 0x6FAC5A45..0x6FAC5AA1: find next hostile in 35 subtiles via ascending dwUnitId wrap-around.
      // If NO hostile exists in range (`je 0x6fac5aa1`), return WITHOUT rolling back (only 1 straight arrow).
      const next = findNextTargetByGuid0x6FB51A50(world, caster, startX, startY, 35, 0x0003, lastGuid).target
      if (next) {
        caster.faceToward(next.x, next.y, true)
        cs.skillParam2 = unitTypeToId(next.unitType)
        cs.skillParam3 = next.id
        const { rolledDwFrame, intervalTicks } = computeStrafeRollbackIntervalTicks113c(
          cs.frames ?? 12,
          cs.stepSpeed256 ?? caster.animStepSpeed256 ?? 256,
        )
        cs.dwFrame = rolledDwFrame
        cs.strafeIntervalTicks = intervalTicks
        return { missile, rolledBack: true, intervalTicks, ok: true }
      }
      cs.skillParam1 = 0
      return { missile, rolledBack: false, intervalTicks: 0, ok: false }
    }
  }

  return { missile, rolledBack: false, intervalTicks: 0, ok: true }
}

export function fireSingleStrafeShot113c(
  world: ClientWorldInternal,
  caster: ClientUnit,
  targetX: number,
  targetY: number,
  skillLevel: number,
  _shotIndex = 0,
  _totalShots = 1,
): ClientUnit {
  return stepStrafeDo0x6FAC5820(world, caster, targetX, targetY, skillLevel).missile
}

export function spawnMissilesForSkillImpl(
  this: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  targetX: number,
  targetY: number,
  skillLevel = 1,
  isSecondHand = false,
): boolean | void {
  const ownerType = caster.unitType
  const ownerId = caster.id
  const startX = caster.x
  const startY = caster.y
  // D2Client.dll 0x6FB51340 (0x6FB513EB..0x6FB513FB): a target with EITHER coordinate 0 is replaced by the
  // facing point of 0x6FB50B30 (caster position + 8-direction offset), for every CltDo that reads its target.
  const pathTargetX = targetX
  const pathTargetY = targetY
  {
    const aim = skillTargetOrFacing0x6FB51340(caster, targetX, targetY)
    targetX = aim.x
    targetY = aim.y
  }
  const dx = targetX - startX
  const dy = targetY - startY
  const baseAngle = dx === 0 && dy === 0 ? 0 : Math.atan2(dy, dx)

  if (caster.unitType === 'monster' && skillId === 0) {
    // 1.13c D2Common_11050 (0x6FDA54E0) / SkillCltDoFunc[1] (0x6FB52230 -> D2Common.#10709 0x6FDA0D40):
    const bowMod = resolveBowArrowModifier0x6FDA0D40(this, caster)
    const modeMissileKey =
      (bowMod?.isModifierOverride ? bowMod.missileKey : undefined) ??
      getMonsterModeMissile113c(caster.classId, caster.mode) ??
      getMonsterModeMissile113c(caster.classId, 4) ??
      bowMod?.missileKey
    setUnitSkSrvDoFuncFlag0x40_113c(this, caster)
    if (modeMissileKey) {
      const tx = dx === 0 && dy === 0 ? startX + Math.cos(baseAngle) * 10 : targetX
      const ty = dx === 0 && dy === 0 ? startY + Math.sin(baseAngle) * 10 : targetY
      ;(caster as any)._lastModeMissileMode = caster.mode
      this.spawnMissileByKey(modeMissileKey, startX, startY, tx, ty, {
        ownerType,
        ownerId,
        sourceSkillId: 0,
        skillLevel: bowMod?.overrideSkillLevel ?? skillLevel,
      })
    }
    return true
  }

  if (skillId === 183 || skillId === 202 || skillId === 336) {
    // 1.13c SkillCltDoFunc[66] (0x6FB08790, Skills.txt #183 MissileSkill1, #202 HireableMissile, #336 RogueMissile):
    // 1) Sets caster.flags |= 0x40 (UNITFLAG_SKSRVDOFUNC).
    // 2) Queries D2Common.#10709 (0x6FDA0D40): if missileId > 0 && missileId !== 31 (Bolt) -> spawns that
    //    arrow-modifier override (magicarrow #27 / explodingarrow #41) directly with slvl = overrideSkillLevel.
    // 3) Otherwise spawns Skills.txt cltmissilea (#336 -> 'rogue1' #120; #183 & #202 have empty cltmissilea -> 0 missiles).
    setUnitSkSrvDoFuncFlag0x40_113c(this, caster)
    const bowMod = resolveBowArrowModifier0x6FDA0D40(this, caster)
    const tx = dx === 0 && dy === 0 ? startX + Math.cos(baseAngle) * 10 : targetX
    const ty = dx === 0 && dy === 0 ? startY + Math.sin(baseAngle) * 10 : targetY
    if (bowMod && bowMod.isModifierOverride) {
      this.spawnMissileByKey(bowMod.missileKey, startX, startY, tx, ty, {
        ownerType,
        ownerId,
        sourceSkillId: skillId,
        skillLevel: bowMod.overrideSkillLevel ?? skillLevel,
      })
      return true
    }
    const cltMissileA = skillId === 336 ? 'rogue1' : ''
    if (cltMissileA === '') {
      return false
    }
    this.spawnMissileByKey(cltMissileA, startX, startY, tx, ty, {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel,
    })
    return true
  }

  if (caster.unitType === 'player' && (skillId === 0 || skillId === 5)) {
    // 1.13c SkillCltDoFunc[1] (0x6FB52230 -> D2Common.#10709 0x6FDA0D40):
    // ORs UNITFLAG_SKSRVDOFUNC (0x40), resolves active-slot bow/crossbow projectile including
    // stat 157 (item_magicarrow -> magicarrow #27, slvl=statVal) and stat 158 (item_explosivearrow -> explodingarrow #41, slvl=statVal).
    setUnitSkSrvDoFuncFlag0x40_113c(this, caster)
    const bowMod = resolveBowArrowModifier0x6FDA0D40(this, caster)
    if (bowMod) {
      const tx = dx === 0 && dy === 0 ? startX + Math.cos(baseAngle) * 10 : targetX
      const ty = dx === 0 && dy === 0 ? startY + Math.sin(baseAngle) * 10 : targetY
      this.spawnMissileByKey(bowMod.missileKey, startX, startY, tx, ty, {
        ownerType,
        ownerId,
        sourceSkillId: skillId,
        skillLevel: bowMod.overrideSkillLevel ?? skillLevel,
      })
    }
    return true
  }

  const cltSt19MissileC = CLT_ST19_MISSILE_C_113C[skillId]
  if (
    cltSt19MissileC !== undefined &&
    !(caster.castState?.skillId === skillId && (caster.castState as any).cltSt19Spawned)
  ) {
    // 1.13c SkillCltStFunc[19] (0x6FB78F50 -> 0x6FB78980): ensure cltmissilec (#218 bonecast) is spawned at
    // the 2-subtile forward offset even when spawnMissilesForSkill is invoked directly without startUnitCastAnim.
    spawnBoneCastOffset0x6FB78980(this, caster, skillId, targetX, targetY, skillLevel)
  }

  if (skillId === 3) {
    // #3 Unsummon: cltstfunc 3 (0x6FB51110) only validates the targeted own pet and cltdofunc is 0. The pet is
    // despawned by the server (SKILLS_SrvDo004_Unsummon -> S2C UnitRemove / 0x7A action 0), never client-side.
    return
  }

  if (skillId === 179) {
    // 1.13c Skills.txt #179 ZakarumHeal (SrvDoFunc=94 @ 0x6FC29AF0, cltdofunc=empty, castoverlay='healing', tgtoverlay='receiving'):
    // spawns 0 missiles; tgtoverlay is attached by the client Do tail (0x6FB52EA4, runSkillDoTargetTail113c).
    return
  }

  if (skillId === 335) {
    // #335 DoomKnightMissile (Oblivion Knight), SkillCltDoFunc[94] SKILLS_CltDo94_DoomKnightMissile (0x6FB08990):
    // fires cltmissilea + element, element = monster S3 component [pMonsterData+0x0e] (compVariants[10]).
    // 0x6FB089E2..0x6FB089F7 defaults to 0 (`xor cl, cl`) when non-monster or missing component data;
    // out-of-range offsets return cleanly (0x6FB089FE..0x6FB08A66) without throwing.
    const rawElement = caster.unitType === 'monster' ? caster.compVariants?.[10] : 0
    const element = rawElement === undefined ? 0 : rawElement
    if (!Number.isInteger(element) || element < 0 || element > 3) {
      return
    }
    this.spawnMissileByKey(`undeadmissile${String(element + 1)}`, startX, startY, targetX, targetY, {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel,
    })
    return
  }

  if (skillId === 338) {
    // #338 NecromageMissile (Skeletal Mage), SkillCltDoFunc[95] SKILLS_CltDo95_NecromageMissile (0x6FB088B0):
    // fires cltmissilea + element, element = monster S4 component [pMonsterData+0x0f] (compVariants[11]).
    // 0x6FB08902..0x6FB08917 defaults to 0 (`xor cl, cl`) when non-monster or missing component data;
    // out-of-range offsets return cleanly (0x6FB0891E..0x6FB08986) without throwing.
    const rawElement = caster.unitType === 'monster' ? caster.compVariants?.[11] : 0
    const element = rawElement === undefined ? 0 : rawElement
    if (!Number.isInteger(element) || element < 0 || element > 3) {
      return
    }
    this.spawnMissileByKey(`necromage${String(element + 1)}`, startX, startY, targetX, targetY, {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel,
    })
    return
  }

  // 0. Amazon & Sorceress Summons, Melee triggers, Buffs & Special Trajectories
  if (skillId === 8 || skillId === 17) {
    // #8 Inner Sight / #17 Slow Missiles: cast overlay on caster, innersight overlay on nearby monsters
    // 1.13c Skills.txt: fixed 20 subtiles (13.33 yards) radius (Param1 = 20 for #8, Param2 = 20 for #17), does NOT scale with slvl!
    const castOverlay = skillId === 8 ? 'cast_innersight' : 'cast_slowmissiles'
    const stateId = skillId === 8 ? 17 : 87
    this.attachUnitOverlay(caster, castOverlay, false)
    const radius = 20
    for (const m of this._monsters.values()) {
      if (m.dead || this.isFriendlyOrNonHostileMonster(m) || !canMonsterClassBeCursed113c(m.classId)) continue
      if (Math.hypot(m.x - startX, m.y - startY) <= radius) {
        m.states.add(stateId)
        if (stateId === 87) {
          // Skills.txt #17 Slow Missiles: aurastat1 = skill_handofathena (stat 161) = 33
          m.stats.set(161, 33)
        }
        this.attachUnitOverlay(m, 'innersight', true)
      }
    }
    return
  }

  if (skillId === 10 || skillId === 19) {
    // #10 Jab / #19 Impale: pure physical melee skills (cltmissilea = empty, tgtoverlay = empty)
    return true
  }

  if (skillId === 30) {
    // #30 Fend (SkillCltDoFunc[21] 0x6FAC4FD0): client multi-swing melee rollback (Param2 = 60%).
    if (!caster.castState || caster.castState.skillId !== 30) {
      const nowMs = this._clockMs ?? Date.now()
      caster.castState = {
        skillId: 30,
        targetX,
        targetY,
        mode: caster.unitType === 'player' ? 7 : 4,
        startedAtMs: nowMs,
        untilMs: nowMs + 480,
        frames: 12,
        stepSpeed256: caster.animStepSpeed256 ?? 256,
        missileSpawned: true,
      }
      initMultiSwingStart113c(this, caster, 30, skillLevel)
    }
    return runMultiSwingDoStep113c(this, caster, 30, skillLevel).ok
  }

  if (skillId === 14) {
    // #14 Power Strike (1.13c Skills.txt row 14): melee hit with tgtoverlay = lightning (no cltmissilea)
    const targetMon = findHostileMeleeTargetMonster113c(this, caster, targetX, targetY, 4)
    if (targetMon) {
      this.attachUnitOverlay(targetMon, 'lightning', false)
    }
    return
  }

  if (skillId === 24) {
    // #24 Charged Strike (1.13c SkillCltDoFunc[19] 0x6FAC5AB0):
    // Strictly requires explicit target unit (#10392, returns false if NULL), attaches NO overlay
    // (Skills.txt #24 tgtoverlay is empty), spawns 3 + floor(slvl/5) 'chargedstrikebolt' (#215)
    // from (pTarget.x, pTarget.y) aimed at (2*pTarget.x - caster.x, 2*pTarget.y - caster.y) with
    // 0-based nInitArgs = 0..count-1 (lowSeed = pathTargetX + i in 0x6FB23B60).
    const explicitTarget = resolveExplicitTargetUnit0x6FB55F70(this, caster)
    if (!explicitTarget || isUnitDead0x6FB55440(explicitTarget)) {
      return false
    }
    const count = 3 + Math.floor(Math.max(1, skillLevel) / 5)
    const ox = explicitTarget.x
    const oy = explicitTarget.y
    const aimX = 2 * ox - caster.x
    const aimY = 2 * oy - caster.y
    for (let i = 0; i < count; i++) {
      this.spawnMissileByKey('chargedstrikebolt', ox, oy, aimX, aimY, {
        ownerType,
        ownerId,
        sourceSkillId: skillId,
        skillLevel,
        jitterIndex: i,
      })
    }
    return true
  }

  if (skillId === 26) {
    // #26 Strafe (1.13c SkillCltStFunc[13] 0x6FAC5500 & SkillCltDoFunc[20] 0x6FAC5820):
    // Fires 1 arrow/bolt at saved target (or cursor when 0 hostiles -> returns without rollback!).
    const slvl = Math.max(1, skillLevel)
    const nowMs = this._clockMs ?? Date.now()
    if (!caster.castState || caster.castState.skillId !== 26) {
      caster.castState = {
        skillId: 26,
        targetX,
        targetY,
        mode: caster.unitType === 'player' ? 7 : 4,
        startedAtMs: nowMs,
        untilMs: nowMs + 480,
        durationMs: 480,
        elapsedMs: 0,
        frames: 12,
        stepSpeed256: caster.animStepSpeed256 ?? 256,
        missileSkillLevel: slvl,
        missileSpawned: true,
      }
      if (!initStrafeStart0x6FAC5500(this, caster, slvl)) {
        return false
      }
    } else if (caster.castState.skillParam1 === undefined) {
      if (!initStrafeStart0x6FAC5500(this, caster, slvl)) {
        return false
      }
    }
    const cs = caster.castState!
    const stepRes = stepStrafeDo0x6FAC5820(this, caster, targetX, targetY, slvl)
    cs.strafeShotsFired = (cs.strafeShotsFired ?? 0) + 1
    cs.strafeTargetX = targetX
    cs.strafeTargetY = targetY
    cs.strafeSkillLevel = slvl
    if (stepRes.rolledBack && (cs.skillParam1 ?? 0) > 0) {
      const intervalTicks = Math.max(1, stepRes.intervalTicks)
      const remainingShots = cs.skillParam1 ?? 0
      const remainingMs = remainingShots * intervalTicks * 40 + 40
      const elapsed = cs.elapsedMs ?? 0
      cs.durationMs = elapsed + remainingMs
      cs.untilMs = Math.max(cs.untilMs, cs.startedAtMs + elapsed + remainingMs)
      cs.strafeTotalShots = cs.strafeShotsFired + remainingShots
      cs.strafeIntervalTicks = intervalTicks
      cs.strafeNextShotTick = this.frameCount + intervalTicks
      return true
    }
    cs.strafeTotalShots = cs.strafeShotsFired
    cs.strafeNextShotTick = undefined
    return stepRes.ok
  }

  if (skillId === 28) {
    let existingServerDecoy: ClientUnit | undefined
    for (const m of Array.from(this._units.values())) {
      if (m.unitType === 'monster' && m.classId === 356 && !m.dead) {
        if (m.id < 900000) {
          existingServerDecoy = m
        } else {
          m.dead = true
          m.mode = 12
          this._units.delete(m.key)
          this._monsters.delete(m.id)
          this._pets.delete(m.id)
          this.npcMotion.removeMonster(m.id)
        }
      }
    }
    if (existingServerDecoy) {
      existingServerDecoy.ownerType = 'player'
      existingServerDecoy.ownerId = caster.id
      if (!existingServerDecoy.overlays.some((o) => o.token === 'dopllezon_appear')) {
        this.attachUnitOverlay(existingServerDecoy, 'dopllezon_appear', false)
      }
      return
    }
    // #28 Decoy (Dopplezon): summon monster hcIdx=356, sumoverlay=dopllezon_appear
    const summonId = 900000 + Math.floor(Math.random() * 90000)
    const decoyUnit = new ClientUnit({
      unitType: 'monster',
      id: summonId,
      classId: 356, // dopplezon
      x: targetX,
      y: targetY,
      mode: 1, // NU
      direction: caster.direction,
    })
    decoyUnit.ownerType = 'player'
    decoyUnit.ownerId = caster.id
    decoyUnit.name = 'Decoy'
    decoyUnit.nameZh = '诱饵'
    decoyUnit.states.add(63) // dopplezon disguise (States.txt row 63, gfxtype=2, gfxclass=0)
    this._units.set(decoyUnit.key, decoyUnit)
    this._monsters.set(decoyUnit.id, decoyUnit)
    this._pets.set(decoyUnit.id, {
      unitId: decoyUnit.id,
      ownerId: caster.id,
      petType: 6, // dopplezon
      classId: 356,
      lifePct: 128,
      isDead: false,
    })
    this.attachUnitOverlay(decoyUnit, 'dopllezon_appear', false)
    return
  }

  if (skillId === 32) {
    let existingServerValk: ClientUnit | undefined
    for (const m of Array.from(this._units.values())) {
      if (m.unitType === 'monster' && m.classId === 357 && !m.dead) {
        if (m.id < 900000) {
          existingServerValk = m
        } else {
          m.dead = true
          m.mode = 12
          this._units.delete(m.key)
          this._monsters.delete(m.id)
          this._pets.delete(m.id)
          this.npcMotion.removeMonster(m.id)
        }
      }
    }
    if (existingServerValk) {
      existingServerValk.ownerType = 'player'
      existingServerValk.ownerId = caster.id
      existingServerValk.states.add(93)
      playStateCastOverlay113c(this, existingServerValk, 93)
      if (!existingServerValk.overlays.some((o) => o.token === 'valkyrie')) {
        this.attachUnitOverlay(existingServerValk, 'valkyrie', true)
      }
      return
    }
    // #32 Valkyrie: summon monster hcIdx=357, sumoverlay=valkyriestart, state=valkyrie
    const summonId = 910000 + Math.floor(Math.random() * 90000)
    const valkUnit = new ClientUnit({
      unitType: 'monster',
      id: summonId,
      classId: 357, // valkyrie
      x: targetX,
      y: targetY,
      mode: 1, // NU
      direction: caster.direction,
    })
    valkUnit.ownerType = 'player'
    valkUnit.ownerId = caster.id
    valkUnit.name = 'Valkyrie'
    valkUnit.nameZh = '女武神'
    valkUnit.states.add(93) // valkyrie
    this._units.set(valkUnit.key, valkUnit)
    this._monsters.set(valkUnit.id, valkUnit)
    this._pets.set(valkUnit.id, {
      unitId: valkUnit.id,
      ownerId: caster.id,
      petType: 7, // valkyrie
      classId: 357,
      lifePct: 128,
      isDead: false,
    })
    playStateCastOverlay113c(this, valkUnit, 93)
    this.attachUnitOverlay(valkUnit, 'valkyrie', true)
    return
  }

  if (skillId === 34) {
    // #34 Lightning Strike (1.13c SkillCltDoFunc[22] 0x6FAC5660):
    // Strictly requires explicit pTarget = 0x6FB55F70(caster) (monster OR player; returns false if NULL),
    // attaches NO overlay (Skills.txt #34 tgtoverlay is empty), searches radius 20 around pTarget via
    // 0x6FB51860 (filter 0xA283, ascending dwUnitId wrap-around past pTarget.id), and spawns 'lightningstrike'
    // (#232) from (pTarget.x, pTarget.y) toward that unit with cltCountdown = 2 + slvl - 1.
    const explicitTarget = resolveExplicitTargetUnit0x6FB55F70(this, caster)
    if (!explicitTarget || isUnitDead0x6FB55440(explicitTarget)) {
      return false
    }
    const nextRes = findNextTargetByGuid0x6FB51A50(
      this,
      caster,
      explicitTarget.x,
      explicitTarget.y,
      20,
      0x0003,
      explicitTarget.id,
    )
    const secondUnit = nextRes.target
    if (!secondUnit) {
      return false
    }
    const ls = this.spawnMissileByKey(
      'lightningstrike',
      explicitTarget.x,
      explicitTarget.y,
      secondUnit.x,
      secondUnit.y,
      {
        ownerType,
        ownerId,
        sourceSkillId: skillId,
        skillLevel,
        pierce: false,
      },
    )
    // SkillCltDoFunc[22] (0x6fac577c-0x6fac57f0): #10637(missile, calc2) = bounce count for MissCltHitFunc[16].
    ls.cltCountdown = lightningStrikeHits113c(skillLevel)
    ls.originX = explicitTarget.x
    ls.originY = explicitTarget.y
    ls.hitUnitIds = new Set<number>([explicitTarget.id])
    return true
  }

  if (skillId === 41) {
    // #41 Inferno: 1.13c SkillCltDoFunc[24] (0x6FB24D50 -> 0x6FB24930):
    // Spawns 1 missile immediately on every Do call (no Param1 priming skip) at caster origin,
    // choosing cltmissilea vs cltmissileb via RAND(caster.seed, 2) and scaling animSpeed=(AnimLen<<8)/calc1.
    spawnCltDo24InfernoTick0x6FB24930(this, caster, 41, targetX, targetY, skillLevel)
    return true
  }

  if (skillId === 62) {
    // #62 Hydra (Issue #1168): 1.13c Skills.txt srvstfunc=14, srvdofunc=144, cltstfunc=17 (0x6FB23C10), cltdofunc=empty.
    // Client does not synthesize ghost hydra units in _monsters or _pets; summoned hydras are server-authoritative.
    return
  }

  if (CLT_DO54_INFERNO_113C[skillId] !== undefined) {
    // 1.13c SkillCltDoFunc[54] (0x6FB08C90 -> 0x6FB08370 -> 0x6FB06E10, Issue #1173):
    // #178 FetishInferno, #317 Baal Inferno, #319 MegademonInferno, #323 Horror Arctic Blast.
    return spawnCltDo54InfernoTick113c(this, caster, skillId, pathTargetX, pathTargetY, skillLevel).length > 0
  }

  if (skillId === 193) {
    // 1.13c Skills.txt #193 DiabLight (cltstfunc=40 @ 0x6FB06930, cltdofunc=56 @ 0x6FB08B80, Issue #1174):
    // Spawns 1 'diablight' (#172, Pierce=1, Param2=30) per channeled frame after cadence gate & target refresh.
    return spawnCltDo56DiabLightTick113c(this, caster, pathTargetX, pathTargetY, skillLevel) !== undefined
  }

  if (skillId === 164) {
    // 1.13c Skills.txt #164 AndrialSpray (cltstfunc=34 @ 0x6FB07120, cltdofunc=48 @ 0x6FB073A0):
    // Fires ONLY 1 'andarielspray' bolt per sequence event frame (step = clamp(curFrame - 4, 0, 8), sweeping
    // across 9 sequence frames), spawned AT CASTER (caster.x, caster.y) with rounded dir8 = ((dir64 + 4) >> 3) & 7.
    const cs = caster.castState?.skillId === 164 ? (caster.castState as any) : undefined
    const curFrame = cs?.dwFrame !== undefined ? cs.dwFrame >> 8 : 4
    const step =
      cs?.andarialSprayStep !== undefined
        ? Number(cs.andarialSprayStep)
        : Math.max(0, Math.min(8, curFrame - 4))
    spawnCltDo48AndrialSprayStep0x6FB073A0(this, caster, targetX, targetY, skillLevel, step)
    if (cs) {
      cs.andarialSprayStep = step + 1
    }
    return true
  }

  if (skillId === 192) {
    // 1.13c Skills.txt #192 PrimePoisonNova (cltdofunc=55 @ 0x6FB081F0):
    // Ring 1 (8 even entries) uses rawVelocity = Param1 << 6 (2 << 6 = 128);
    // Ring 2 (8 odd entries) uses rawVelocity = Param2 << 6 (4 << 6 = 256) (NOT << 7!);
    // Missiles.txt #220 'primepoisoncloud' has Pierce empty (do NOT force pierce: true).
    const slvl = Math.max(1, skillLevel)
    const subLoops = Math.max(0, slvl - 1)
    const sx = Math.floor(startX)
    const sy = Math.floor(startY)
    for (let i = 0; i < 16; i += 2) {
      const rx = CLT_RING16_DX_113C[i]!
      const ry = CLT_RING16_DY_113C[i]!
      this.spawnMissileByKey('primepoisoncloud', sx, sy, sx + rx, sy + ry, {
        classId: 220,
        ownerType,
        ownerId,
        sourceSkillId: skillId,
        skillLevel: slvl,
        rawVelocity: 2 << 6,
        ...(subLoops > 0 ? { subLoopCount: subLoops } : {}),
      })
    }
    for (let i = 1; i < 16; i += 2) {
      const rx = CLT_RING16_DX_113C[i]!
      const ry = CLT_RING16_DY_113C[i]!
      this.spawnMissileByKey('primepoisoncloud', sx, sy, sx + rx, sy + ry, {
        classId: 220,
        ownerType,
        ownerId,
        sourceSkillId: skillId,
        skillLevel: slvl,
        rawVelocity: 4 << 6,
        ...(subLoops > 0 ? { subLoopCount: subLoops } : {}),
      })
    }
    return true
  }

  if (skillId === 203) {
    // 1.13c Skills.txt #203 DesertTurret (cltdofunc=60 @ 0x6FB07D50, calc1=3):
    // Returns false when dx === 0 && dy === 0; uses / 6 spawn origin offset; does NOT force alwaysExplode.
    const shots = computeCltDo60DesertTurretShots113c(startX, startY, targetX, targetY, 3)
    if (shots.length === 0) {
      return false
    }
    for (const shot of shots) {
      this.spawnMissileByKey('desertfireball', shot.sx, shot.sy, shot.tx, shot.ty, {
        ownerType,
        ownerId,
        sourceSkillId: skillId,
        skillLevel,
      })
    }
    return true
  }

  if (skillId === 204) {
    // 1.13c Skills.txt #204 ArcaneTower (cltdofunc=61 @ 0x6FB07BB0):
    // Requires confirmed explicit target unit (0x6FB55F70, returns false if NULL);
    // D2Trajectory 11-bit fixed-point Z: posZ = 0x3C000 >> 11 = 120 px, velZ = -0x3000 >> 11 = -6 px/tick,
    // trajectoryFlags = 8 ((flags & ~1) | 8; flags &= ~0x20).
    const confirmedTarget = resolveExplicitTargetUnit0x6FB55F70(this, caster)
    if (!confirmedTarget) {
      return false
    }
    const zAlt = 0x3c000 >> TRAJ_FIXED_SHIFT // 120
    const zStep = 0x3000 >> TRAJ_FIXED_SHIFT // 6
    for (let i = 0; i < 64; i++) {
      const rx = CLTDO25_RING_X_113C[i]!
      const ry = CLTDO25_RING_Y_113C[i]!
      this.spawnMissileByKey('lightningtowernova', startX, startY, startX + rx, startY + ry, {
        ownerType,
        ownerId,
        sourceSkillId: skillId,
        skillLevel,
        altitude: zAlt,
        verticalDescentPerTick: zStep,
        trajectoryFlags: 8,
      })
    }
    return true
  }

  if (skillId === 177) {
    // 1.13c Skills.txt #177 FetishAura (cltdofunc=53 @ 0x6FB084D0 -> 0x6FB66D40):
    // aurarangecalc = ln12 (P1=10, P2=50) -> radius = max(1, auraRange - 6) = max(1, 4 + 50*(slvl-1));
    // scans full disk dx^2 + dy^2 <= radius^2 (checking room validity when revealedRooms present) and spawns
    // 'curseeffectred' (#142) with 1 / cltcalc1 (1/3) probability per tile and randomized initialFrame.
    const slvl = Math.max(1, skillLevel)
    const auraRange = 10 + 50 * (slvl - 1)
    const radius = Math.max(1, Math.min(64, auraRange - 6))
    const rSq = radius * radius
    const baseX = Math.floor(targetX)
    const baseY = Math.floor(targetY)
    const checkRooms = this._revealedRooms.size > 0
    const animLen = Math.max(1, getMissileTxtData('curseeffectred').animLen || 12)
    for (let oy = -radius; oy <= radius; oy++) {
      for (let ox = -radius; ox <= radius; ox++) {
        if (ox * ox + oy * oy > rSq) continue
        const cx = baseX + ox
        const cy = baseY + oy
        if (checkRooms && this.resolveAreaFromRevealedRooms(cx, cy) <= 0) continue
        if (SEED_RollLimitedRandomNumber(caster.seed, 3) !== 0) continue
        const initFrame = SEED_RollLimitedRandomNumber(caster.seed, animLen)
        const m = this.spawnMissileByKey('curseeffectred', cx, cy, cx, cy, {
          ownerType,
          ownerId,
          sourceSkillId: skillId,
          skillLevel: slvl,
          initialFrame: initFrame,
        })
        m.vx = 0
        m.vy = 0
      }
    }
    return true
  }

  if (skillId === 213) {
    // 1.13c Skills.txt #213 HellMeteor (cltstfunc=44 @ 0x6FB07540, cltdofunc=empty, Issue #1172):
    // When spawnMissilesForSkill is invoked directly without applySkillCastToUnit, run cltstfunc=44 here.
    if (!(caster.castState?.skillId === 213 && (caster.castState as any).cltSt44Spawned)) {
      spawnHellMeteorCltSt44_113c(this, caster, targetX, targetY, skillLevel)
    }
    return
  }

  // 1. Single-bolt linear projectiles
  // Skills 2/4 (Throw / Left Hand Throw — CltDoFunc[2] @ 0x6FB52F60):
  // - ORs UNITFLAG_SKSRVDOFUNC (0x40) first (0x6FB52F6E);
  // - weapon = D2Common.#10641(unit, 0): NULL -> return 0 without spawning (0x6FB52F81);
  // - missile = D2Common.#10321(weapon) (Items.txt `missiletype`);
  // - item type == 0x26 (`tpot`, #11088): lob through 0x6FB69A80 at the 0x6FB51340 coordinates, slvl pushed as
  //   the constant 1 (0x6FB52FB8); otherwise 0x6FB515C0(unit, missile, skillId, 1) (0x6FB52FD8), which spawns
  //   nothing when either 0x6FB51340 coordinate is 0. Returns 1 in both cases.
  if (skillId === 2 || skillId === 4) {
    setUnitSkSrvDoFuncFlag0x40_113c(this, caster)
    const weapon = resolveActivePlayerWeapon0x6FD81B90(this, caster, skillId)
    if (!weapon) return false
    const missileId = resolveItemMissileTypeId0x6FD72F50(weapon)
    const key = missileId > 0 ? resolveMissileNameById113c(missileId) : null
    if (key) {
      const isTpot = isThrowingPotionType0x6FD730F0(weapon)
      this.spawnMissileByKey(key, startX, startY, targetX, targetY, {
        ownerType,
        ownerId,
        sourceSkillId: skillId,
        skillLevel: 1,
        ...(isTpot ? { lob: true, lobClampRange: true, lobHeight: 0x1e } : {}),
      })
    }
    return true
  }
  // 140 Double Throw (Skills.txt row 140: SrvDoFunc 74 / CltDoFunc 42 @ 0x6FB771D0):
  // - weapon = D2Common.#10641(unit, 1); `weapsel` 3 picks hand 5 (composit weapon) up to sequence frame 5 and
  //   hand 6 (the other weapon) afterwards (0x6FD81C59..0x6FD81C9A); NULL -> return 0;
  // - ORs UNITFLAG_SKSRVDOFUNC (0x40) once the sequence frame reaches 9 (0x6FB771EB..0x6FB771FA);
  // - returns 0 only when the weapon is NOT type-throwable (#10711) yet carries stat 125 (`item_throwable`)
  //   (0x6FB77201..0x6FB77218);
  // - missile = #10321(weapon): <= 0 or >= Missiles.txt row count -> return 0 (0x6FB77229..0x6FB7723B);
  // - item type `tpot` (0x26, #10744) lobs through 0x6FB69A80, anything else goes through 0x6FB515C0, both with
  //   the skill level the dispatcher passed.
  if (skillId === 140) {
    const weapon = resolveActivePlayerWeapon0x6FD81B90(
      this,
      caster,
      skillId,
      true,
      isSecondHand ? DOUBLE_THROW_EVENT_FRAMES_113C[1] : DOUBLE_THROW_EVENT_FRAMES_113C[0],
    )
    if (!weapon) return false
    if (isSecondHand) {
      setUnitSkSrvDoFuncFlag0x40_113c(this, caster)
    }
    if (!isItemTypeThrowable0x6FD74C30(weapon) && readItemStat113c(weapon, 125) !== 0) return false
    const missileId = resolveItemMissileTypeId0x6FD72F50(weapon)
    const key = missileId > 0 ? resolveMissileNameById113c(missileId) : null
    if (!key) return false
    const isTpot = itemIsType0x6FD74430(weapon, 'tpot')
    this.spawnMissileByKey(
      key,
      startX,
      startY,
      dx === 0 && dy === 0 ? startX + Math.cos(baseAngle) * 30 : targetX,
      dx === 0 && dy === 0 ? startY + Math.sin(baseAngle) * 30 : targetY,
      {
        ownerType,
        ownerId,
        sourceSkillId: skillId,
        skillLevel,
        ...(isTpot ? { lob: true, lobClampRange: true, lobHeight: 0x1e } : {}),
      },
    )
    return true
  }
  if (skillId === 22 || skillId === 93 || skillId === 211) {
    // 1.13c SkillCltDoFunc[18] (D2Client.dll 0x6FAC5C40): #22 Guided Arrow, #93 Bone Spirit, #211 MonBoneSpirit.
    // - Sets UNITFLAG_SKSRVDOFUNC (0x40) on caster (0x6FAC5C80).
    // - Resolves target coords via 0x6FB51340 and explicit target via 0x6FB55F70 (no dead filter here;
    //   MissCltDo[7] 0x6FB62EB0 checks liveness/hostility per tick).
    // - flags = 0x20 when lockedTarget != NULL, else 0x420 (0x6FB6359C flight-time range via D2Common.#10080
    //   octagonal distance clamped 0 -> 1, without altering vx/vy or inventing a 10-subtile cast-on-self offset).
    // - Stores TargetX (#10637) = lockedTarget ? 1 : 2 and TargetY (#10019) = ((s16)(ty - cy) << 16) + (s16)(tx - cx)
    //   (exact `movsx; shl 16; add` at 0x6FAC5D65..0x6FAC5D6E). Skips both if 0x6FB630F0 aborted (returns true).
    const missileKey = skillId === 22 ? 'guidedarrow' : skillId === 93 ? 'bonespirit' : 'monbonespirit'
    setUnitSkSrvDoFuncFlag0x40_113c(this, caster)
    const aim = resolveSkillTargetCoordinates0x6FB51340(this, caster, pathTargetX, pathTargetY)
    const lockedTarget = aim.target
    const createFlags = lockedTarget !== undefined ? 0x20 : 0x420
    const sameTileTarget =
      lockedTarget !== undefined &&
      lockedTarget !== caster &&
      Math.floor(lockedTarget.x) === Math.floor(startX) &&
      Math.floor(lockedTarget.y) === Math.floor(startY)
    const facingFallback = sameTileTarget ? facingFallbackCoordinates0x6FB50B30(caster) : undefined
    const spawnTargetX = facingFallback !== undefined ? facingFallback.x : aim.x
    const spawnTargetY = facingFallback !== undefined ? facingFallback.y : aim.y
    const mUnit = this.spawnMissileByKey(missileKey, startX, startY, spawnTargetX, spawnTargetY, {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel,
      missileCreateFlags: createFlags,
      lobClampRange: false,
      ...(lockedTarget !== undefined && !sameTileTarget
        ? { targetUnit: { unitType: lockedTarget.unitType, id: lockedTarget.id } }
        : {}),
    })
    if (mUnit.aborted === true) {
      return true
    }
    if (lockedTarget !== undefined) {
      mUnit.cltCountdown = 1
    } else {
      mUnit.homingTarget = undefined
      mUnit.cltCountdown = 2
      const dwVel = mUnit.dwVelocity ?? 0
      if (dwVel > 0) {
        const octDist = d2OctagonalDistance0x6FDCF5E0(
          Math.floor(startX),
          Math.floor(startY),
          Math.floor(mUnit.targetX ?? spawnTargetX),
          Math.floor(mUnit.targetY ?? spawnTargetY),
        )
        mUnit.maxTicks = lobFrames(octDist, dwVel)
      }
    }
    const dx16 = ((Math.trunc(aim.x) - Math.trunc(startX)) << 16) >> 16
    const dy16 = ((Math.trunc(aim.y) - Math.trunc(startY)) << 16) >> 16
    mUnit.cltCountdownY = ((dy16 << 16) + dx16) | 0
    return true
  }
  const linear = LINEAR_SKILL_MISSILES[skillId]
  if (linear) {
    const destX = dx === 0 && dy === 0 ? startX + Math.cos(baseAngle) * 10 : targetX
    const destY = dx === 0 && dy === 0 ? startY + Math.sin(baseAngle) * 10 : targetY
    const srcSkillId = skillId === 313 ? 271 : skillId === 324 ? 276 : skillId
    const mUnit = this.spawnMissileByKey(linear.key, startX, startY, destX, destY, {
      ownerType,
      ownerId,
      sourceSkillId: srcSkillId,
      skillLevel,
      pierce: linear.pierce,
    })
    if (skillId === 53) {
      // SkillCltDoFunc[27] (0x6fb23e80): #10637(missile, calc1) = bounce count read by MissCltHitFunc[16].
      mUnit.cltCountdown = chainLightningHits113c(skillLevel)
    }
    if (skillId === 16 || skillId === 342) {
      mUnit.explosionMissile = 'explodingarrowexp'
      mUnit.alwaysExplode = true
    } else if (skillId === 27 || skillId === 31 || skillId === 343) {
      mUnit.alwaysExplode = true
    } else if (skillId === 25) {
      mUnit.alwaysExplode = true
    }
    return
  }

  // 2a. CltDoFunc 23 Charged Bolt family (#38 Charged Bolt, #186 PrimeBolt, #306 BoltSentry, #322 ImpBolt, Issue #1164):
  // 1.13c srvdofunc[17] (0x6FC63B60) / cltdofunc[23] (0x6FB24AC0) spawns all bolts at the caster position aiming at
  // the exact same target coordinates; divergence comes from PATHTYPE_CHARGEDBOLT (0x6FDB6AA0) random-walk waypoints.
  if (skillId === 38 || skillId === 186 || skillId === 306 || skillId === 322) {
    let missileKey = 'chargedbolt'
    let count = Math.min(24, 2 + Math.max(1, skillLevel))
    if (skillId === 186) {
      // Skills.txt #186 PrimeBolt: cltmissilea=chargedbolt, calc1=lvl+2
      missileKey = 'chargedbolt'
      count = Math.max(1, skillLevel) + 2
    } else if (skillId === 306) {
      // Skills.txt #306 BoltSentry (0x6FB24AC0): cltmissilea=sentrychargedbolt,
      // calc1 = ln12 + skill('Shock Field'.blvl)/3 (Param1=5, Param2=0); never reads ItemStatCost stat 256!
      const shockWebBlvl = resolveOwnerBaseSkillLevel113c(this, caster, 256)
      missileKey = 'sentrychargedbolt'
      count = 5 + Math.floor(shockWebBlvl / 3)
    } else if (skillId === 322) {
      // Skills.txt #322 ImpBolt: cltmissilea='imp charged bolt', calc1=lvl+2
      missileKey = 'imp charged bolt'
      count = Math.max(1, skillLevel) + 2
    }
    const tx = dx === 0 && dy === 0 ? startX + Math.cos(baseAngle) * 20 : targetX
    const ty = dx === 0 && dy === 0 ? startY + Math.sin(baseAngle) * 20 : targetY
    for (let i = 0; i < count; i++) {
      // 0x6FB24AC0 -> 0x6FB23B60: 0-based nInitArgs = 0..count-1 (lowSeed = pathTargetX + i).
      this.spawnMissileByKey(missileKey, startX, startY, tx, ty, {
        ownerType,
        ownerId,
        sourceSkillId: skillId,
        skillLevel,
        jitterIndex: i,
      })
    }
    return true
  }

  // 2b. SkillCltDoFunc[17] (0x6FAC5DA0) perpendicular fan family:
  // #12 Multiple Shot (calc1=min(24,ln12), calc2=1), #67 Teeth (calc1=min(24,ln12), calc2=0),
  // #191 PrimePoisonball (cltmissilea='poisonball', calc1=3, calc2=1), #243 Shock Wave (cltmissilea='shockwave', calc1=5, calc2=0).
  if (skillId === 67 || skillId === 12 || skillId === 191 || skillId === 243) {
    const missileKey =
      skillId === 67
        ? 'teeth'
        : skillId === 191
          ? 'poisonball'
          : skillId === 243
            ? 'shockwave'
            : this.isCrossbowEquipped(caster)
              ? 'multipleshotbolt'
              : 'multipleshotarrow'
    const count =
      skillId === 191
        ? 3
        : skillId === 243
          ? 5
          : Math.min(24, 1 + Math.max(1, skillLevel))
    // 0x6FAC5EF6..0x6FAC5F1D -> 0x6FB6348F (flags |= 0x800): activateOverride = eval(calc2).
    const activateOverride = skillId === 12 || skillId === 191 ? 1 : 0
    for (const aim of computeCltDo17FanAimPoints113c(startX, startY, targetX, targetY, count)) {
      this.spawnMissileByKey(missileKey, startX, startY, aim.x, aim.y, {
        ownerType,
        ownerId,
        sourceSkillId: skillId,
        skillLevel,
        activateOverride,
        ...(skillId === 243 ? { pierce: true } : {}),
      })
    }
    return true
  }

  // 3. SkillCltDoFunc 25 (0x6FB23CB0 -> 0x6FB51020(-1) -> 0x6FB50DB0): every Skills.txt row with cltdofunc 25
  // (Frost Nova 44, Nova 48, Poison Nova 92, the warcries 130/138/146/149/154/155, PrimeIceNova 190, DiabFire 195,
  // Baal Nova 316, MephFrostNova 346, Trap Nova 353) fires 64 cltmissilea around the caster from the 64-entry
  // radius-30 table, velocity = Vel + VelLev*lvl/8 + cltcalc1, lifetime = Missiles.txt Range + LevRange*lvl.
  const cltDo25 = getCltDo25Skill113c(skillId)
  if (cltDo25 !== undefined) {
    const ringMissile = getMissileTxtData(cltDo25.cltMissileA)
    spawnCltDo25Ring113c(this, cltDo25.cltMissileA, startX, startY, cltDo25Velocity113c(cltDo25, ringMissile, skillLevel), {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel,
    })
    // The warcries continue to section 8 for their states / cast overlays; the ring itself is complete here.
    if (!CLTDO25_WARCRY_SKILLS.has(skillId)) return
  }

  // 4. SkillCltDoFunc[35] (D2Client.dll 0x6FADBE30, #112 Blessed Hammer):
  // Sets UNITFLAG_SKSRVDOFUNC (0x40), resolves target via 0x6FB51340, creates 'blessedhammer' (#92) with
  // flags = 0x20, then assigns PATHTYPE_BLESSEDHAMMER (0x0E) via D2Common.#10647 + #10334 (0x6FDB6920).
  if (skillId === 112) {
    setUnitSkSrvDoFuncFlag0x40_113c(this, caster)
    const aim = resolveSkillTargetCoordinates0x6FB51340(this, caster, pathTargetX, pathTargetY)
    const hammer = this.spawnMissileByKey('blessedhammer', startX, startY, aim.x, aim.y, {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel,
      missileCreateFlags: 0x20,
      originX: startX,
      originY: startY,
      blessedHammerPath: true,
    })
    return hammer.aborted !== true
  }

  // 5. Sub-missile emitter: Frozen Orb (64)
  if (skillId === 64) {
    const tx = dx === 0 && dy === 0 ? startX + 16 : targetX
    const ty = dx === 0 && dy === 0 ? startY : targetY
    this.spawnMissileByKey('frozenorb', startX, startY, tx, ty, {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel,
      pierce: true,
      emitterKind: 'frozenorb',
    })
    return
  }

  // 6. Ground / Skyfall / Instant-target spells
  // Static Field (#42) & Telekinesis (#43): 1.13c Skills.txt has an EMPTY tgtoverlay for
  // both — no target overlay is attached client-side (the old 'staticfield' /
  // 'telekinesis' attachments were invented tokens absent from Overlay.txt and aborted
  // the render loop via pushOverlayLight, Issue #955). Static Field's caster visual is
  // its real castOverlay 'light_cast_1', applied by the generic cast path.

  if (skillId === 46) {
    // #46 Blaze: Skills.txt aurastate=blaze -> States.txt id 13 (id 12 is 'inferno', nosend=1).
    // Duration = auralencalc dm12 over Skills.txt Param1=50 / Param2=500 (frames).
    // Patch lifetime derives from Missiles.txt blaze Range=90 + LevRange=25 * slvl.
    caster.states.add(BLAZE_STATE_ID_113C)
    caster.lastBlazeX = startX
    caster.lastBlazeY = startY
    caster.skillLevel = Math.max(1, skillLevel)
    caster.blazeSkillLevel = skillLevel
    caster.blazeUntilTick = this.frameCount + blazeStateDurationFrames113c(skillLevel)
    const b = this.spawnMissileByKey('blaze', startX, startY, startX, startY, {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel,
    })
    b.vx = 0
    b.vy = 0
    return
  }

  if (skillId === 52) {
    // #52 Enchant: Skills.txt TargetAlly=1, TargetPet=1, aurastate=enchant (16);
    // States.txt row 16 castoverlay=enchant (one-shot).
    const enchantTarget = resolveEnchantTargetUnit113c(this, caster, targetX, targetY)
    applyEnchantStateToTarget113c(this, enchantTarget, true)
    return
  }

  if (skillId === 51 || skillId === 170 || skillId === 188 || skillId === 321) {
    // 1.13c SkillCltDoFunc[26] (0x6FB24770):
    // Enforces collision check 0x6FB51410 (mask 0x05) and non-town target room (0x6FB24838..56),
    // spawns the two perpendicular *firewallmaker missiles FIRST at native Missiles.txt Vel=12
    // targeting (tx - dy, ty + dx) & (tx + dy, ty - dx) where d = caster - target, THEN stationary
    // center *firewall with Range + LevRange * slvl (0x6FB63417).
    const slvl = Math.max(1, skillLevel)
    const makerKey =
      skillId === 170 || skillId === 188
        ? 'vampirefirewallmaker'
        : skillId === 321
          ? 'countessfirewallmaker'
          : 'firewallmaker'
    const centerKey =
      skillId === 170 || skillId === 188
        ? 'vampirefirewall'
        : skillId === 321
          ? 'countessfirewall'
          : 'firewall'
    const makerRow = getMissileTxtData(makerKey)
    const centerRow = getMissileTxtData(centerKey)
    if (!checkMissileSpawnCollision0x6FB51410(this, targetX, targetY, makerRow.size || 1)) {
      return false
    }
    const targetArea =
      this._revealedRooms.size > 0
        ? this.resolveAreaFromRevealedRooms(targetX, targetY)
        : this.areaId
    if (isTownLevel(targetArea)) {
      return false
    }
    const makerRange = makerRow.range + (makerRow.levRange ?? 0) * slvl
    const centerRange = centerRow.range + (centerRow.levRange ?? 0) * slvl
    let ddx = startX - targetX
    let ddy = startY - targetY
    if (ddx === 0 && ddy === 0) {
      ddx = 0
      ddy = 10
    }
    const perpTargets: readonly (readonly [number, number])[] = [
      [targetX - ddy, targetY + ddx],
      [targetX + ddy, targetY - ddx],
    ]
    for (const [destX, destY] of perpTargets) {
      this.spawnMissileByKey(makerKey, targetX, targetY, destX, destY, {
        ownerType,
        ownerId,
        sourceSkillId: skillId,
        skillLevel: slvl,
        maxTicks: makerRange,
        pierce: true,
      })
    }
    const centerWall = this.spawnMissileByKey(centerKey, targetX, targetY, targetX, targetY, {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel: slvl,
      maxTicks: centerRange,
    })
    centerWall.vx = 0
    centerWall.vy = 0
    return true
  }

  if (skillId === 56 || skillId === 171) {
    // #56 Meteor / #171 VampireMeteor (SkillCltDoFunc[28] 0x6FB23DF0):
    // Enforces 0x6FB51410 (mask 0x05) & 0x6FB51540 (x!=0 && y!=0 && distSq<=10000).
    const centerKey = skillId === 171 ? 'vampiremeteorcenter' : 'meteorcenter'
    const mRow = getMissileTxtData(centerKey)
    if (
      !checkMissileSpawnCollision0x6FB51410(this, targetX, targetY, mRow.size || 1) ||
      !checkStationarySpawnRange0x6FB51540(caster, targetX, targetY)
    ) {
      return false
    }
    this.spawnMissileByKey(centerKey, targetX, targetY, targetX, targetY, {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel,
      maxTicks: 60,
    })
    return true
  }

  if (skillId === 59) {
    // Blizzard (#59): SkillCltDoFunc[28] (0x6FB23DF0) enforces 0x6FB51410 & 0x6FB51540.
    const mRow = getMissileTxtData('blizzardcenter')
    if (
      !checkMissileSpawnCollision0x6FB51410(this, targetX, targetY, mRow.size || 1) ||
      !checkStationarySpawnRange0x6FB51540(caster, targetX, targetY)
    ) {
      return false
    }
    this.spawnMissileByKey('blizzardcenter', targetX, targetY, targetX, targetY, {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel,
      emitterKind: 'blizzard_controller',
      maxTicks: 100,
    })
    return true
  }

  if (skillId === 205) {
    // #205 MonBlizzard (1.13c SkillCltDoFunc[28] 0x6FB23DF0, cltmissilea='monblizcenter' #106):
    // Enforces 0x6FB51410 & 0x6FB51540; Range=25, LevRange=15 -> lifetime = 25 + 15 * slvl (0x6FB63417).
    const mRow = getMissileTxtData('monblizcenter')
    if (
      !checkMissileSpawnCollision0x6FB51410(this, targetX, targetY, mRow.size || 1) ||
      !checkStationarySpawnRange0x6FB51540(caster, targetX, targetY)
    ) {
      return false
    }
    const slvl = Math.max(1, skillLevel)
    const maxTicks = 25 + 15 * slvl
    this.spawnMissileByKey('monblizcenter', targetX, targetY, targetX, targetY, {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel: slvl,
      maxTicks,
    })
    return true
  }

  const cltDo32 = CLT_DO32_CORPSE_EXPLOSION_113C[skillId]
  if (cltDo32 !== undefined) {
    // Corpse Explosion (#74) / NihlathakCorpseExplosion (#351)
    // (SkillCltDoFunc[32] 0x6FB78FB0 -> 0x6FB78CE0 + 0x6FB52380):
    // Resolves target corpse (explicit target unit, saved CltSt[21] (skillParam1..3), or dead selectable corpse
    // within 4 subtiles), branches by MonStats2 SMALL/LARGE/MEDIUM flags using 0x6FB52380 scatter, spawns
    // explodingarrowexp + redlightmissile with hardcoded skillLevel=2 (30 ticks), and plays tgtsound fallback when corpseUnit is NULL.
    let corpseUnit = resolveExplicitTargetUnit0x6FB55F70(this, caster)
    if (
      corpseUnit &&
      !(
        corpseUnit.unitType === 'monster' &&
        isUnitDead0x6FB55440(corpseUnit) &&
        !hasUdeadState113c(corpseUnit)
      )
    ) {
      corpseUnit = undefined
    }
    // Param1..3 written by CltSt[21] (0x6FB78330): from the running cast, else from the used-skill snapshot an
    // item cast (0x6FB79030 -> 0x6FB51CF0) left on the unit.
    const savedParams =
      caster.castState?.skillId === skillId &&
      caster.castState.skillParam1 !== undefined &&
      caster.castState.skillParam2 !== undefined &&
      caster.castState.skillParam3 !== undefined
        ? {
            param1: caster.castState.skillParam1,
            param2: caster.castState.skillParam2,
            param3: caster.castState.skillParam3,
          }
        : caster.usedSkillParams?.skillId === skillId && caster.usedSkillParams.param3 !== undefined
          ? caster.usedSkillParams
          : undefined
    const savedClassId = savedParams?.param3
    const hasSavedCoords = savedParams !== undefined
    if (!corpseUnit && !hasSavedCoords) {
      let bestDistSq = 16 // 4 subtiles radius squared
      for (const m of this._monsters.values()) {
        if (!isUnitDead0x6FB55440(m) && m.lifePct > 0) continue
        if (hasUdeadState113c(m)) {
          continue
        }
        const cdx = m.x - targetX
        const cdy = m.y - targetY
        const dSq = cdx * cdx + cdy * cdy
        if (dSq <= bestDistSq) {
          bestDistSq = dSq
          corpseUnit = m
        }
      }
    }
    const corpseClassId = corpseUnit ? corpseUnit.classId : savedClassId
    if (corpseClassId === undefined || corpseClassId < 0) {
      return false
    }
    setUnitSkSrvDoFuncFlag0x40_113c(this, caster)
    if (corpseUnit) {
      corpseUnit.states.add(104)
    }
    const cx = corpseUnit ? corpseUnit.x : (savedParams?.param1 ?? targetX)
    const cy = corpseUnit ? corpseUnit.y : (savedParams?.param2 ?? targetY)
    const isSmall = hasMonStats2Flag(corpseClassId, MONSTATS2_FLAGINDEX.SMALL)
    const isLarge = !isSmall && hasMonStats2Flag(corpseClassId, MONSTATS2_FLAGINDEX.LARGE)
    if (isSmall) {
      // 0x6FB78DE6: SMALL (bit 10) -> 1x corpseexplosion (r=0), 0 blood submissiles
      spawnScatteredDiagonalMissiles0x6FB52380(
        this,
        caster,
        cltDo32.cltMissileA,
        1,
        0,
        cx,
        cy,
        skillId,
        skillLevel,
      )
    } else if (isLarge) {
      // 0x6FB78E15: LARGE (bit 11) -> 3x corpseexplosion (r=3) + 4x bigblood1 (r=2)
      spawnScatteredDiagonalMissiles0x6FB52380(
        this,
        caster,
        cltDo32.cltMissileA,
        3,
        3,
        cx,
        cy,
        skillId,
        skillLevel,
      )
      spawnScatteredDiagonalMissiles0x6FB52380(
        this,
        caster,
        'bigblood1',
        4,
        2,
        cx,
        cy,
        skillId,
        skillLevel,
      )
    } else {
      // 0x6FB78E54: MEDIUM -> 2x corpseexplosion (r=2) + 3x bigblood2 (r=1)
      spawnScatteredDiagonalMissiles0x6FB52380(
        this,
        caster,
        cltDo32.cltMissileA,
        2,
        2,
        cx,
        cy,
        skillId,
        skillLevel,
      )
      spawnScatteredDiagonalMissiles0x6FB52380(
        this,
        caster,
        'bigblood2',
        3,
        1,
        cx,
        cy,
        skillId,
        skillLevel,
      )
    }
    const expM = this.spawnMissileByKey(cltDo32.cltMissileB, cx, cy, cx, cy, {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel,
    })
    expM.vx = 0
    expM.vy = 0
    // 0x6FB78EEF: cltmissilec = redlightmissile (#151, Range=10, LevRange=10) with hardcoded skillLevel = 2 -> 30 ticks!
    const redLight = this.spawnMissileByKey(cltDo32.cltMissileC, cx, cy, cx, cy, {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel: 2,
    })
    redLight.vx = 0
    redLight.vy = 0
    // 0x6FB78F12: when target corpse unit vanished (corpseUnit == NULL), play tgtsound fallback on explodingarrowexp.
    if (!corpseUnit) {
      const tgtSound = getSkillSoundEntry113c(skillId)?.tgtsound ?? 0
      if (tgtSound > 0) {
        this.pushSoundRequest({
          kind: 'skill-keyframe',
          soundId: tgtSound,
          skillId,
          unitId: expM.id,
          unit: { unitType: 'missile', id: expM.id, x: cx, y: cy },
          x: cx,
          y: cy,
          local: caster.unitType === 'player' && (caster.id === this.selfId || this.selfId === 0),
        })
      }
    }
    return true
  }

  if (skillId === 214) {
    // 1.13c Skills.txt #214 RegurgitatorEat (cltdofunc=63 @ 0x6FB08A70 -> 0x6FB52380):
    // Spawns AT CASTER (caster.x, caster.y) with exact counts 1 'corpseexplosion' (radius=2) and
    // 5 'bigblood1' (radius=4, full Missiles.txt Range=128); NEVER mutates STATE_CORPSE_NODRAW (104) locally!
    spawnScatteredDiagonalMissiles0x6FB52380(
      this,
      caster,
      'corpseexplosion',
      1,
      2,
      startX,
      startY,
      214,
      skillLevel,
    )
    spawnScatteredDiagonalMissiles0x6FB52380(
      this,
      caster,
      'bigblood1',
      5,
      4,
      startX,
      startY,
      214,
      skillLevel,
    )
    return true
  }

  if (skillId === 83) {
    // Poison Explosion (Skills.txt cltdofunc=33, SKILLS_CltDo33 0x6FB78C90 -> 0x6FB78710):
    // Reads snapshotted Param1..3 (x, y, monClassId) written by CltSt[21] (castState or usedSkillParams),
    // sets caster.flags |= 0x40 (0x6FB787AC), spawns cltmissilea (poisoncorpseexplosion, flags=0x2001),
    // spawns cltmissilec (greenlightmissile #152) with hardcoded skillLevel = 2 (0x6FB78816 -> 30 frames),
    // emits the 8-point cltmissileb (poisonexplosioncloud) ring via 0x6FB66BC0(step=2), and when
    // 0x6FB55F70(caster) is NULL plays tgtsound (2458) directly on the poisoncorpseexplosion missile (0x6FB78852).
    const cltRow = getSkillClientRow113c(skillId)
    if (!cltRow || cltRow.cltMissileA === '') return false
    const savedParams =
      caster.castState?.skillId === skillId &&
      caster.castState.skillParam1 !== undefined &&
      caster.castState.skillParam2 !== undefined &&
      caster.castState.skillParam3 !== undefined
        ? {
            param1: caster.castState.skillParam1,
            param2: caster.castState.skillParam2,
            param3: caster.castState.skillParam3,
          }
        : caster.usedSkillParams?.skillId === skillId && caster.usedSkillParams.param3 !== undefined
          ? caster.usedSkillParams
          : undefined
    let cx: number
    let cy: number
    if (savedParams !== undefined) {
      if (
        savedParams.param3 === undefined ||
        savedParams.param3 < 0 ||
        savedParams.param3 >= MONSTATS_113C_ROWS.length ||
        savedParams.param1 === 0 ||
        savedParams.param2 === 0
      ) {
        return false
      }
      cx = savedParams.param1
      cy = savedParams.param2
    } else {
      let corpseUnit: ClientUnit | undefined
      let bestDistSq = 16 // 4 subtiles radius squared
      for (const m of this._monsters.values()) {
        if (!m.dead && m.mode !== 0 && m.mode !== 12 && m.lifePct > 0) continue
        if (hasUdeadState113c(m)) {
          continue
        }
        const cdx = m.x - targetX
        const cdy = m.y - targetY
        const dSq = cdx * cdx + cdy * cdy
        if (dSq <= bestDistSq) {
          bestDistSq = dSq
          corpseUnit = m
        }
      }
      if (corpseUnit) {
        corpseUnit.states.add(118)
      }
      cx = corpseUnit ? corpseUnit.x : targetX
      cy = corpseUnit ? corpseUnit.y : targetY
      if (Math.floor(cx) === 0 || Math.floor(cy) === 0) return false
    }
    setUnitSkSrvDoFuncFlag0x40_113c(this, caster)
    const slvl = Math.max(0, skillLevel)
    const pceM = this.spawnMissileByKey(cltRow.cltMissileA, cx, cy, cx, cy, {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel: slvl,
      missileCreateFlags: 0x2001,
      randomDirection: true,
    })
    pceM.vx = 0
    pceM.vy = 0
    if (cltRow.cltMissileC !== '') {
      // 0x6FB78816: hardcoded skillLevel = 2 for greenlightmissile (#152, Range=10, LevRange=10 -> 30 ticks).
      const greenLight = this.spawnMissileByKey(cltRow.cltMissileC, cx, cy, cx, cy, {
        ownerType,
        ownerId,
        sourceSkillId: skillId,
        skillLevel: 2,
        missileCreateFlags: 0x2001,
        randomDirection: true,
      })
      greenLight.vx = 0
      greenLight.vy = 0
    }
    if (!pceM.aborted) {
      if (cltRow.cltMissileB !== '') {
        const cloudSpeed = ringMissileSpeedSubTilesPerTick113c(POISONEXPLOSIONCLOUD_113C.param1)
        for (const off of poisonExplosionCloudOffsets113c()) {
          const cloud = this.spawnMissileByKey(cltRow.cltMissileB, cx, cy, cx + off.x, cy + off.y, {
            ownerType,
            ownerId,
            sourceSkillId: skillId,
            skillLevel: slvl,
            // Missiles.txt poisonexplosioncloud: CollideKill=0 — unit collisions do not end it.
            pierce: true,
          })
          const len = Math.hypot(off.x, off.y)
          cloud.vx = (off.x / len) * cloudSpeed
          cloud.vy = (off.y / len) * cloudSpeed
        }
      }
      // 0x6FB78852..0x6FB78877: when 0x6FB55F70(caster) is NULL, play tgtsound directly on pceM.
      if (!resolveExplicitTargetUnit0x6FB55F70(this, caster)) {
        const tgtSound = cltRow.tgtSound > 0 ? cltRow.tgtSound : (getSkillSoundEntry113c(skillId)?.tgtsound ?? 0)
        if (tgtSound > 0) {
          this.pushSoundRequest({
            kind: 'skill-keyframe',
            soundId: tgtSound,
            skillId,
            unitId: pceM.id,
            unit: { unitType: 'missile', id: pceM.id, x: cx, y: cy },
            x: cx,
            y: cy,
            local: caster.unitType === 'player' && (caster.id === this.selfId || this.selfId === 0),
          })
        }
      }
    }
    return true
  }

  if (skillId === 96) {
    // #96 Sacrifice: SkillCltDoFunc[34] (D2Client.dll 0x6FADB530).
    // Strictly requires explicit pTarget = 0x6FB55F70(caster) (monster OR player; returns false if NULL).
    // dir8 = moving ? (dir64 >> 3) & 7 : RAND(8); rolls jitter = RAND(3) FIRST, computes
    // octant = (((dir8 + 4) & 7) + jitter - 1) & 7, rolls missileOffset = RAND(3) SECOND,
    // and spawns blood1/blood2/bigblood1 AT THE CASTER spraying opposite caster facing!
    const explicitTarget = resolveExplicitTargetUnit0x6FB55F70(this, caster)
    if (!explicitTarget || isUnitDead0x6FB55440(explicitTarget)) {
      return false
    }
    const isMoving =
      Boolean(caster.moving) ||
      (caster.moveMode !== undefined && caster.moveMode !== 'stop') ||
      (caster.dwVelocity ?? 0) > 0
    const dir8 = isMoving
      ? ((caster.direction ?? 0) >> 3) & 7
      : SEED_RollLimitedRandomNumber(caster.seed, 8)
    // 0x6FADB5E4: jitter RAND(3) rolled FIRST
    const jitter = SEED_RollLimitedRandomNumber(caster.seed, 3)
    const octant = (((dir8 + 4) & 7) + jitter - 1) & 7
    const offsetXTable = [0, -1, -2, -1, 0, 1, 2, 1] as const
    const offsetYTable = [2, 1, 0, -1, -2, -1, 0, 1] as const
    // 0x6FADB646: missile offset RAND(cltcalc1=3) rolled SECOND
    const bloodKeys = ['blood1', 'blood2', 'bigblood1'] as const
    const missileOffset = SEED_RollLimitedRandomNumber(caster.seed, 3)
    const missileClassId = 18 + missileOffset
    const bloodKey = bloodKeys[missileOffset] ?? 'blood1'
    const aimX = caster.x + offsetXTable[octant]!
    const aimY = caster.y + offsetYTable[octant]!
    this.spawnMissileByKey(bloodKey, caster.x, caster.y, aimX, aimY, {
      classId: missileClassId,
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel,
    })
    return true
  }

  if (skillId === 97) {
    // #97 Smite (Skills.txt row 97: SrvDoFunc 73 single-target shield bash; no client columns or overlays in 1.13c.
    // Stun state 21 -> 'stun' overlay comes exclusively from the server via StateSet/StateEnd, Issue #1076).
    return true
  }

  if (skillId === 106) {
    // #106 Zeal (SkillCltDoFunc[21] 0x6FAC4FD0): client multi-swing melee rollback (Param2 = 100%).
    if (!caster.castState || caster.castState.skillId !== 106) {
      const nowMs = this._clockMs ?? Date.now()
      caster.castState = {
        skillId: 106,
        targetX,
        targetY,
        mode: caster.unitType === 'player' ? 7 : 4,
        startedAtMs: nowMs,
        untilMs: nowMs + 480,
        frames: 12,
        stepSpeed256: caster.animStepSpeed256 ?? 256,
        missileSpawned: true,
      }
      initMultiSwingStart113c(this, caster, 106, skillLevel)
    }
    return runMultiSwingDoStep113c(this, caster, 106, skillLevel).ok
  }

  if (skillId === 107) {
    // #107 Charge (Skills.txt row 107: SrvDoFunc 67 / CltDoFunc 37; no tgtoverlay/castoverlay/srvoverlay or cltmissile in 1.13c, Issue #1167).
    return true
  }

  if (skillId === 111) {
    // #111 Vengeance (Skills.txt row 111: SrvDoFunc 71; no client overlay or missile in 1.13c, Issue #1075).
    return true
  }

  if (skillId === 116) {
    // #116 Conversion (Skills.txt row 116: SrvDoFunc 79; state 53 conversion -> 'conversionaura' via STATE_OVERLAYS, Issue #1074).
    return true
  }

  if (skillId === 117) {
    // #117 Holy Shield (Skills.txt row 117: SrvDoFunc 77; state 101 holyshield makes the component resolver 0x6FB1E289 draw sh='hsh', with no Overlay.txt row, Issue #1073 / #1278).
    caster.states.add(101)
    if (caster.unitType === 'player' && (caster.id === this.selfId || this.selfId === 0)) {
      this._self.states.add(101)
    }
    return true
  }

  if (skillId === 121) {
    // #121 Fist of the Heavens (1.13c SkillCltDoFunc[36] 0x6FADBD20):
    // Strictly requires explicit pTarget = 0x6FB55F70(caster) (monster OR player; returns false if NULL),
    // spawns stationary 'fistoftheheavensdelay' (#233) at (pTarget.x, pTarget.y), stores (unitType, id) in
    // (cltCountdown, cltCountdownY) so CltHit[26] excludes primaryTarget, and does NOT attach srvoverlay 'handofgod'.
    const explicitTarget = resolveExplicitTargetUnit0x6FB55F70(this, caster)
    if (!explicitTarget || isUnitDead0x6FB55440(explicitTarget)) {
      return false
    }
    const tx = explicitTarget.x
    const ty = explicitTarget.y
    const foa = this.spawnMissileByKey('fistoftheheavensdelay', tx, ty, tx, ty, {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel,
    })
    foa.vx = 0
    foa.vy = 0
    foa.cltCountdown = unitTypeToId(explicitTarget.unitType)
    foa.cltCountdownY = explicitTarget.id
    return true
  }

  if (skillId === 95) {
    // 1.13c Skills.txt #95 Revive (cltstfunc=24 @ 0x6FB78620, cltdofunc=0, stsuccessonly=1):
    // The revive{small,medium,large} missile is spawned strictly at CAST START (CltSt[24]) in applySkillCastToUnitImpl
    // based on MonStats2.nOverlayHeight (1 -> small, 3 -> large, else medium); Do spawns 0 missiles.
    return true
  }

  if (skillId === 70 || skillId === 80) {
    // Necromancer corpse summons (1.13c SkillCltStFunc[20] 0x6FB78410 & SkillCltDoFunc[31] 0x6FB788A0):
    // Requires active skill (#10511), reads snapshotted (Param1, Param2), spawns ONLY ONE cltmissilea
    // ('corpseexplosion' #115, dwFlags=0x2001) at (Param1, Param2) when non-zero (0x6FB630F0 drops (0,0)),
    // clears Param1/2 to 0 (#10243/#10554), and returns 1. No extra blood missiles, no local state 104, no scan.
    const cltRow = getSkillClientRow113c(skillId)
    if (!cltRow || cltRow.cltMissileA === '') return false
    const hasActiveSkill =
      caster.castState?.skillId === skillId || caster.usedSkillParams?.skillId === skillId
    if (!hasActiveSkill) return false
    const { param1: px, param2: py } = readSkillParams12_113c(caster, skillId)
    if (px !== 0 || py !== 0) {
      const ce = this.spawnMissileByKey(cltRow.cltMissileA, px, py, px, py, {
        ownerType,
        ownerId,
        sourceSkillId: skillId,
        skillLevel: Math.max(0, skillLevel),
        missileCreateFlags: 0x2001,
        randomDirection: true,
      })
      ce.vx = 0
      ce.vy = 0
    }
    writeSkillParams1234_113c(caster, skillId, { param1: 0, param2: 0 })
    return true
  }

  // 7. CltDo30 Curses (#66..#91 Necromancer curses & #212/#309/#310 Monster curses, Issues #1165, #1166):
  // cltmissilec="cursecast" (#147) is spawned at cast start by SKILLS_CltSt18_Curse (applySkillCastToUnit)
  // or here if spawnMissilesForSkill was called directly without applySkillCastToUnit.
  // On the Do frame ONE invisible cursecenter (#191) is created at the target carrying wCltMissileA (#181..#190 or
  // #142 curseeffectred), nVisualRadius = max(aurarangecalc - 3, 2), and an unconditional expanding red light
  // (0x6FB78C49 -> 0x6FB58BE0, r=1 -> min(nVisualRadius, 18), RGB=255,0,0).
  // Local state/overlay prediction on hostile monsters ONLY applies when `caster.unitType === 'player'` (Issue #1165).
  const cltMissileA = CURSE_CLT_MISSILE_A[skillId]
  const curseStateId = CURSE_SKILL_STATES[skillId]
  if (cltMissileA !== undefined || curseStateId !== undefined) {
    if (!(caster.castState?.skillId === skillId && (caster.castState as any).cltSt18Spawned)) {
      spawnCurseCastCltSt18_0x6FB785C0(this, caster, skillId, targetX, targetY, skillLevel)
    }
    setUnitSkSrvDoFuncFlag0x40_113c(this, caster)
    const radiusSubtiles = getCurseRadiusSubtiles113c(skillId, skillLevel)
    if (cltMissileA) {
      const center = this.spawnMissileByKey('cursecenter', targetX, targetY, targetX, targetY, {
        ownerType,
        ownerId,
        sourceSkillId: skillId,
        skillLevel,
        maxTicks: CURSECENTER_RANGE_113C,
        missileCreateFlags: 1,
      })
      if (center.aborted) {
        return false
      }
      const visualRadius = curseVisualRadius113c(radiusSubtiles)
      center.curseSubMissileKey = cltMissileA
      center.curseVisualRadius = visualRadius
      center.missileLight = createCurseCenterLight0x6FB78C49(visualRadius)
    }
    if (caster.unitType !== 'player' || curseStateId === undefined) {
      return
    }
    const curseOverlay = CURSE_TARGET_OVERLAYS[skillId]
    const isAiCurse = skillId === 71 || skillId === 77 || skillId === 81 || skillId === 86
    const candidates: ClientUnit[] = []
    for (const m of this._units.values()) {
      if (m.unitType !== 'monster' || m.dead) continue
      if (this.isFriendlyOrNonHostileMonster(m)) continue
      if (!canMonsterClassBeCursed113c(m.classId)) continue
      if (isAiCurse && (m.isUnique || m.isChampion || m.isSuperUnique)) continue
      if (Math.hypot(m.x - targetX, m.y - targetY) <= radiusSubtiles) {
        candidates.push(m)
      }
    }
    if (curseStateId === 57) {
      // #86 Attract (SkillDo035_Attract, cursetype=2, TargetableOnly=1): single closest hostile target
      candidates.sort(
        (a, b) => Math.hypot(a.x - targetX, a.y - targetY) - Math.hypot(b.x - targetX, b.y - targetY),
      )
      const targetMon = candidates[0]
      if (targetMon && !targetMon.states.has(57)) {
        for (const s of ALL_TYPE1_CURSE_STATES) {
          targetMon.states.remove(s)
        }
        targetMon.overlays = targetMon.overlays.filter(
          (o) => !ALL_CURSE_TARGET_OVERLAY_SET.has(o.token),
        )
        const attractOnSound = stateOnSoundRequest113c(targetMon, 57, false)
        if (attractOnSound) this.pushSoundRequest(attractOnSound)
        targetMon.states.add(57)
        playStateCastOverlay113c(this, targetMon, 57)
        if (curseOverlay) {
          this.attachUnitOverlay(targetMon, curseOverlay, true)
        }
      }
    } else {
      for (const m of candidates) {
        // Standard type-1 curse: cannot overwrite Attract (state 57, cursetype=2)
        if (m.states.has(57)) continue
        const wasAlreadyCursed = m.states.has(curseStateId)
        // D2Client 0x6fb23760: onsound only on the inactive -> active transition (a refresh is silent).
        const curseOnSound = stateOnSoundRequest113c(m, curseStateId, wasAlreadyCursed)
        for (const s of ALL_TYPE1_CURSE_STATES) {
          m.states.remove(s)
        }
        m.overlays = m.overlays.filter((o) => !ALL_CURSE_TARGET_OVERLAY_SET.has(o.token))
        if (curseOnSound) this.pushSoundRequest(curseOnSound)
        m.states.add(curseStateId)
        if (!wasAlreadyCursed) {
          playStateCastOverlay113c(this, m, curseStateId)
        }
        if (curseOverlay) {
          this.attachUnitOverlay(m, curseOverlay, true)
        }
      }
    }
    return
  }

  // 8. Barbarian Warcries: the 64-missile shockwave ring was fired by the CltDoFunc 25 path (section 3); here only
  // the cast overlays / states.
  if (skillId === 130 || skillId === 138 || skillId === 146 || skillId === 149 || skillId === 155) {
    if (skillId === 130) {
      for (const m of this._units.values()) {
        if (
          m.unitType === 'monster' &&
          !m.dead &&
          !this.isFriendlyOrNonHostileMonster(m) &&
          canMonsterClassBeCursed113c(m.classId) &&
          Math.hypot(m.x - caster.x, m.y - caster.y) <= 12
        ) {
          const wasSet = m.states.has(56)
          m.states.add(56)
          if (!wasSet) playStateCastOverlay113c(this, m, 56)
          this.attachUnitOverlay(m, 'curseterror', false)
        }
      }
    } else if (skillId === 138) {
      const wasSet = caster.states.has(26)
      caster.states.add(26)
      if (!wasSet) playStateCastOverlay113c(this, caster, 26)
    } else if (skillId === 149) {
      const wasSet = caster.states.has(32)
      caster.states.add(32)
      if (!wasSet) playStateCastOverlay113c(this, caster, 32)
    } else if (skillId === 155) {
      const wasSet = caster.states.has(51)
      caster.states.add(51)
      if (!wasSet) playStateCastOverlay113c(this, caster, 51)
    } else if (skillId === 146) {
      for (const m of this._monsters.values()) {
        if (
          !m.dead &&
          !this.isFriendlyOrNonHostileMonster(m) &&
          canMonsterClassBeCursed113c(m.classId) &&
          Math.hypot(m.x - caster.x, m.y - caster.y) <= 8
        ) {
          const wasSet = m.states.has(89)
          m.states.add(89)
          if (!wasSet) playStateCastOverlay113c(this, m, 89)
          this.attachUnitOverlay(m, 'battlecry', false)
        }
      }
    }
    return
  }

  if (skillId === 154) {
    // War Cry: the 64 'warcry' ring missiles come from CltDoFunc 25 (section 3); States.txt 'stunned' (id 21; 28 is
    // conviction). Stun length = Skills.txt Param1 + (lvl - 1) * Param2 (SrvDmg07_Warcry_ShockWave). The 'stun'
    // overlay is drawn by States.txt stunned overlay1, not attached by hand.
    for (const m of this._monsters.values()) {
      if (!m.dead && !(m as any).isBoss && Math.hypot(m.x - caster.x, m.y - caster.y) <= 8) {
        addPredictedTimedState113c(m, STUNNED_STATE_ID_113C, this.frameCount + warCryStunFrames113c(skillLevel))
      }
    }
    return
  }

  if (skillId === 131 || skillId === 142) {
    // 1.13c Skills.txt #131 Find Potion (CltDo[38] @ 0x6FB763A0) & #142 Find Item (CltDo[40] @ 0x6FB762E0):
    // - #142 Find Item: resolves target corpse, checks D2Common.#10338 (MonStats2.SOFT bit 12) -> returns false
    //   (0 blood, no flag) if non-soft; else ORs caster.flags |= 0x40 and sprays 5 blood particles via 0x6FAFC500.
    // - #131 Find Potion: resolves target corpse, unconditionally ORs caster.flags |= 0x40 and sprays 5 blood particles
    //   via 0x6FAFC500 (no Do-time SOFT skip because CltSt[26] already enforced D2Common.#10096).
    let bestCorpse = resolveExplicitTargetUnit0x6FB55F70(this, caster)
    if (
      bestCorpse &&
      !(
        bestCorpse.unitType === 'monster' &&
        isUnitDead0x6FB55440(bestCorpse) &&
        !hasUdeadState113c(bestCorpse)
      )
    ) {
      bestCorpse = undefined
    }
    if (!bestCorpse && caster.targetUnit === undefined) {
      let bestDist = 12
      for (const m of this._monsters.values()) {
        if (!isUnitDead0x6FB55440(m) || hasUdeadState113c(m)) continue
        const d = Math.hypot(m.x - targetX, m.y - targetY)
        if (d <= bestDist) {
          bestDist = d
          bestCorpse = m
        }
      }
    }
    if (!bestCorpse) {
      return false
    }
    if (skillId === 142) {
      // 0x6FB76325 -> D2Common.#10338 (MonStats2.SOFT bit 12): non-soft corpses (e.g. skeletons) emit 0 blood!
      if (!hasMonStats2Flag(bestCorpse.classId, MONSTATS2_FLAGINDEX.SOFT)) {
        return false
      }
    }
    setUnitSkSrvDoFuncFlag0x40_113c(this, caster)
    spawnBloodParticles0x6FAFC500(this, bestCorpse, 5, false)
    return true
  }

  if (skillId === 137) {
    // Taunt: single-target hostile non-boss monster
    let bestTarget: ClientUnit | undefined
    let bestDist = 12
    for (const m of this._monsters.values()) {
      if (m.dead || m.id === caster.id || this.isFriendlyOrNonHostileMonster(m) || (m as any).isBoss) continue
      const d = Math.hypot(m.x - targetX, m.y - targetY)
      if (d <= bestDist) {
        bestDist = d
        bestTarget = m
      }
    }
    if (bestTarget) {
      bestTarget.states.add(27)
      this.attachUnitOverlay(bestTarget, 'taunt', false)
    }
    return
  }

  // Barbarian Combat Skills (#126 Bash, #132 Leap, #139 Stun, #143 Leap Attack, #144 Concentrate, #147 Frenzy, #151 Whirlwind, #152 Berserk)
  if (skillId === 126) {
    // 1.13c Skills.txt #126 Bash has no srvoverlay, tgtoverlay, or cltoverlay ('bash' belongs to #143 Leap Attack srvoverlay, Issue #1079)
    return
  }

  if (skillId === 139) {
    if (caster.unitType !== 'player') return
    const bestTarget = findHostileMeleeTargetMonster113c(this, caster, targetX, targetY, 4)
    if (bestTarget) {
      // States.txt #21 stunned (overlay1='stun') renders via STATE_OVERLAYS[21]; do not duplicate in unit.overlays (#1079)
      bestTarget.states.add(21)
    }
    return
  }

  if (skillId === 132) {
    // 1.13c SkillCltDoFunc[43] (0x6FB76ED0, Skills.txt #132 Leap): 3-phase 0x100/0x02/0x80 machine.
    return runCltDo43Leap0x6FB76ED0(this, caster, 132)
  }

  if (skillId === 143) {
    // 1.13c SkillCltDoFunc[44] (0x6FB76D00, Skills.txt #143 Leap Attack): 3-phase machine + landing swing/0x400.
    return runCltDo44LeapAttack0x6FB76D00(this, caster, 143).ok
  }

  if (skillId === 144) {
    // 1.13c Skills.txt #144 Concentrate: aurastate=concentrate (15) on caster, srvoverlay='doubledamage1' on hit target (#1080)
    caster.states.add(15)
    if (caster.unitType === 'player' && (caster.id === this.selfId || this.selfId === 0)) {
      this._self.states.add(15)
    }
    if (caster.unitType !== 'player') return
    const bestTarget = findHostileMeleeTargetMonster113c(this, caster, targetX, targetY, 4)
    if (bestTarget) {
      this.attachUnitOverlay(bestTarget, 'doubledamage1', false)
    }
    return
  }

  if (skillId === 133 || skillId === 147) {
    // 1.13c SkillCltDoFunc[39] (0x6FB76940, Skills.txt #133 Double Swing & #147 Frenzy):
    // - Swing 1 (!isSecondHand, seqFrame < 0x600): plays weapon hit-class swing sound via 0x6FAD2280
    //   with a 4-frame delay (delayTicks: 4) and faces current target; NEVER attaches 'frenzy' overlay or state 94.
    // - Swing 2 (isSecondHand, seqFrame >= 0x600): searches radius 3 via 0x6FB51860 (filter 0xA783, cb 0x6FB509F0,
    //   GUID wrap-around excluding current target) and re-faces caster toward the next target.
    const isSelfCaster =
      caster.unitType === 'player' && (caster.id === this.selfId || this.selfId === 0)
    const curTarget = resolveExplicitTargetUnit0x6FB55F70(this, caster)
    if (!isSecondHand) {
      const swingSnd = resolveWeaponSwingSoundId0x6FAD2280(this, caster)
      if (swingSnd > 0) {
        this.pushSoundRequest({
          kind: 'skill-keyframe',
          soundId: swingSnd,
          skillId,
          unitId: caster.id,
          unit: {
            unitType: caster.unitType,
            id: caster.id,
            x: caster.x,
            y: caster.y,
            ...(isSelfCaster ? { isLocalPlayer: true } : {}),
          },
          x: caster.x,
          y: caster.y,
          local: isSelfCaster,
          delayTicks: 4,
        })
      }
      if (curTarget) {
        caster.faceToward(curTarget.x, curTarget.y, true)
      } else if (targetX !== caster.x || targetY !== caster.y) {
        caster.faceToward(targetX, targetY, true)
      }
    } else {
      const excludedGuid = curTarget ? curTarget.id : -1
      // Filter 0x0503 ORed with 0xA280 by findNextTargetByGuid0x6FB51A50 -> exact 0xA783
      const nextRes = findNextTargetByGuid0x6FB51A50(
        this,
        caster,
        caster.x,
        caster.y,
        3,
        0x0503,
        excludedGuid,
      )
      if (nextRes.target) {
        caster.faceToward(nextRes.target.x, nextRes.target.y, true)
        caster.targetUnit = { unitType: nextRes.target.unitType, id: nextRes.target.id }
      }
    }
    return true
  }

  if (skillId === 151) {
    // 1.13c SkillCltDoFunc[45] (0x6FB764B0, Skills.txt #151 Whirlwind): never attaches 'whirlwind' overlay
    // or mutates state 174 (overlay renders solely from server aurastate 174).
    return runCltDo45Whirlwind0x6FB764B0(this, caster, 151)
  }

  if (skillId === 152) {
    caster.states.add(95)
    if (caster.unitType === 'player' && (caster.id === this.selfId || this.selfId === 0)) {
      this._self.states.add(95)
    }
    this.attachUnitOverlay(caster, 'berserkfront', false)
    this.attachUnitOverlay(caster, 'berserkback', false)
    return
  }

  if (skillId === 150) {
    // 1.13c Skills.txt #150 Grim Ward (SkillCltDoFunc[41] @ 0x6FB77000):
    // 1) Requires a valid dead corpse passing D2Common.#10338 (MonStats2.SOFT bit 12); returns false if absent or non-soft.
    // 2) Finds a free placement cell (D2Common.#10509, size=2, mask=0x1000).
    // 3) Selects grimwardlargestart (LARGE bit 11), grimwardsmallstart (SMALL bit 10), or grimwardmediumstart.
    // 4) Spawns BOTH the start missile AND a second missile 'corpseexplosion' (#115) at the same cell (0x6FB77197..0x6FB771A3).
    let bestCorpse = resolveExplicitTargetUnit0x6FB55F70(this, caster)
    if (
      bestCorpse &&
      !(
        bestCorpse.unitType === 'monster' &&
        isUnitDead0x6FB55440(bestCorpse) &&
        !hasUdeadState113c(bestCorpse)
      )
    ) {
      bestCorpse = undefined
    }
    if (!bestCorpse && caster.targetUnit === undefined) {
      let bestDist = 12
      for (const m of this._monsters.values()) {
        if (!isUnitDead0x6FB55440(m) || hasUdeadState113c(m)) continue
        const d = Math.hypot(m.x - targetX, m.y - targetY)
        if (d <= bestDist) {
          bestDist = d
          bestCorpse = m
        }
      }
    }
    if (!bestCorpse || !hasMonStats2Flag(bestCorpse.classId, MONSTATS2_FLAGINDEX.SOFT)) {
      return false
    }
    setUnitSkSrvDoFuncFlag0x40_113c(this, caster)
    bestCorpse.states.add(104)
    bestCorpse.states.add(118)
    const freePos = findFreePlacementCell113c(this, bestCorpse.x, bestCorpse.y)
    const wardX = freePos.x
    const wardY = freePos.y
    const corpseClassId = bestCorpse.classId
    const isLargeCorpse = hasMonStats2Flag(corpseClassId, MONSTATS2_FLAGINDEX.LARGE)
    const isSmallCorpse =
      !isLargeCorpse && hasMonStats2Flag(corpseClassId, MONSTATS2_FLAGINDEX.SMALL)
    const startKey = isLargeCorpse
      ? 'grimwardlargestart'
      : isSmallCorpse
        ? 'grimwardsmallstart'
        : 'grimwardmediumstart'
    const gwStart = this.spawnMissileByKey(startKey, wardX, wardY, wardX, wardY, {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel,
      loopAnim: false,
    })
    gwStart.vx = 0
    gwStart.vy = 0
    // 0x6FB77197..0x6FB771A3: second missile 0x73 (115 = 'corpseexplosion') at the same placement cell.
    const gore = this.spawnMissileByKey('corpseexplosion', wardX, wardY, wardX, wardY, {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel,
    })
    gore.vx = 0
    gore.vy = 0
    return true
  }

  // 9. Druid Elemental Missiles (1.13c Skills.txt #225-#250)
  // CltDo[67] #225 Firestorm (0x6FB79E30), CltDo[68] #240 Twister (0x6FB79D80), CltDo[69] #245 Tornado (0x6FB79CD0)
  // share helper 0x6FB79A50 (optional straight center via 0x6FB515C0, then PATHTYPE_CHARGEDBOLT via 0x6FB23B60,
  // flags 0x21 or 0x2021 + #10520(path, 0) direction lock, and #10441 anim rate).
  if (skillId === 225 || skillId === 240 || skillId === 245) {
    const sRow = getSkillClientRow113c(skillId)
    const missileKey = sRow?.cltMissileA || ''
    if (!sRow || missileKey === '') return false
    setUnitSkSrvDoFuncFlag0x40_113c(this, caster)
    const slvl = Math.max(1, skillLevel)
    // D2Common.#10786(calc1): #225 ln12 (Param1 + (slvl-1)*Param2 = 3), #240 par1 (Param1 = 3), #245 1.
    const count =
      skillId === 225
        ? (sRow.params[0] ?? 0) + (slvl - 1) * (sRow.params[1] ?? 0)
        : skillId === 240
          ? (sRow.params[0] ?? 0)
          : 1
    if (count <= 0) return false
    const animSpeed256 = skillId === 240 ? 0x100 : 0x200
    const bCenter = skillId === 225
    const bRandomDir = skillId !== 225
    const animSpeed16 = Math.max(0, Math.min(0x7fff, animSpeed256)) / 16
    const aim = resolveSkillTargetCoordinates0x6FB51340(this, caster, pathTargetX, pathTargetY)
    let remaining = count
    if (bCenter) {
      remaining -= 1
      if (aim.x !== 0 && aim.y !== 0) {
        const center = this.spawnMissileByKey(missileKey, startX, startY, aim.x, aim.y, {
          ownerType,
          ownerId,
          sourceSkillId: skillId,
          skillLevel,
          missileCreateFlags: 0x20,
          skipChargedBoltPath: true,
        })
        if (center.aborted !== true) {
          if (bRandomDir) {
            center.fixedDirection = true
          }
          center.animSpeed = animSpeed16
        }
      }
    }
    const createFlags = bRandomDir ? 0x2021 : 0x21
    for (let i = 0; i < remaining; i += 1) {
      const m = this.spawnMissileByKey(missileKey, startX, startY, aim.x, aim.y, {
        ownerType,
        ownerId,
        sourceSkillId: skillId,
        skillLevel,
        missileCreateFlags: createFlags,
        randomDirection: bRandomDir,
        fixedDirection: bRandomDir,
        jitterIndex: i,
      })
      if (m.aborted !== true) {
        m.animSpeed = animSpeed16
      }
    }
    return true
  }

  if (skillId === 229) {
    // #229 Molten Boulder (SrvDoFunc=116 / CltDoFunc=75): spawn moltenboulderemerge (Missiles.txt #514, Range=5, Vel=9),
    // which chains on hit/expiry (pCltHitFunc=53) to CltHitSubMissile1='moltenboulder' (#299, Range=100).
    const destX = dx === 0 && dy === 0 ? caster.x + 10 : targetX
    const destY = dx === 0 && dy === 0 ? caster.y : targetY
    this.spawnMissileByKey('moltenboulderemerge', caster.x, caster.y, destX, destY, {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel,
      loopAnim: false,
    })
    return
  }

  if (skillId === 230) {
    // #230 Arctic Blast (SkillCltDoFunc[24] @ 0x6FB24D50 -> 0x6FB24930):
    // Shares exact CltDo[24] helper with #41 Inferno: Range = floor((35 + (slvl - 1) * 2) / 2),
    // RAND(caster.seed, 2) variant at (caster.x, caster.y), scaled animSpeed.
    if (caster.castState?.skillId !== 230) {
      spawnCltDo24InfernoTick0x6FB24930(this, caster, 230, targetX, targetY, skillLevel)
    }
    return true
  }

  if (skillId === 234) {
    // #234 Fissure / Eruption (SkillCltDoFunc[28] 0x6FB23DF0):
    // Enforces 0x6FB51410 (mask 0x05) & 0x6FB51540 (x!=0 && y!=0 && distSq<=10000).
    const mRow = getMissileTxtData('erruption center')
    if (
      !checkMissileSpawnCollision0x6FB51410(this, targetX, targetY, mRow.size || 1) ||
      !checkStationarySpawnRange0x6FB51540(caster, targetX, targetY)
    ) {
      return false
    }
    const center = this.spawnMissileByKey('erruption center', targetX, targetY, targetX, targetY, {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel,
    })
    center.vx = 0
    center.vy = 0
    return true
  }

  if (skillId === 235) {
    // #235 Cyclone Armor (SrvDoFunc=18, state 151): StateSetFunc[8] 0x6FB23000 draws staged cyclonearmor1front..3front via state 151 (#1081)
    caster.states.add(151)
    if (caster.unitType === 'player' && (caster.id === this.selfId || this.selfId === 0)) {
      this._self.states.add(151)
    }
    return
  }

  if (skillId === 232) {
    // #232 Feral Rage (SrvDoFunc=56, state 120, setfunc=16 @ 0x6FB22E40): calc2 = floor(lvl/2) + 3
    caster.states.add(120)
    if (caster.unitType === 'player' && (caster.id === this.selfId || this.selfId === 0)) {
      this._self.states.add(120)
    }
    const maxCharges = Math.floor(Math.max(1, skillLevel) / 2) + 3
    const prevCharges = (caster as any).feralRageCharges || 0
    const nextCharges = Math.min(maxCharges, prevCharges + 1)
    ;(caster as any).feralRageCharges = nextCharges
    caster.feralRageMaxCharges = maxCharges
    caster.overlays = caster.overlays.filter(o => !o.token.toLowerCase().startsWith('feralrage'))
    return
  }

  if (skillId === 233) {
    // #233 Maul (SrvDoFunc=57, state 117, setfunc=16 @ 0x6FB22E40): calc2 = floor(lvl/2) + 3 + stun on hit
    caster.states.add(117)
    if (caster.unitType === 'player' && (caster.id === this.selfId || this.selfId === 0)) {
      this._self.states.add(117)
    }
    const maxCharges = Math.floor(Math.max(1, skillLevel) / 2) + 3
    const prevCharges = (caster as any).maulCharges || 0
    const nextCharges = Math.min(maxCharges, prevCharges + 1)
    ;(caster as any).maulCharges = nextCharges
    caster.maulMaxCharges = maxCharges
    caster.overlays = caster.overlays.filter(o => !o.token.toLowerCase().startsWith('maul'))
    for (const m of this._monsters.values()) {
      if (!m.dead && Math.hypot(m.x - targetX, m.y - targetY) <= 4 && !(m as any).isBoss && !m.isUnique && !m.isSuperUnique && !m.isChampion) {
        m.states.add(21)
        this.attachUnitOverlay(m, 'stun', false)
      }
    }
    return
  }

  if (skillId === 238) {
    // #238 Rabies (SrvDoFunc=120, state 112): plague overlay on target and nearby contagion targets (7 subtiles)
    for (const m of this._monsters.values()) {
      if (!m.dead && Math.hypot(m.x - targetX, m.y - targetY) <= 7) {
        m.states.add(112)
        this.attachUnitOverlay(m, 'rabiesplague', false)
      }
    }
    return
  }

  if (skillId === 239) {
    // Fire Claws: fire_hit overlay on target
    for (const m of this._monsters.values()) {
      if (!m.dead && Math.hypot(m.x - targetX, m.y - targetY) <= 4) {
        this.attachUnitOverlay(m, 'fire_hit', false)
      }
    }
    return
  }

  if (skillId === 242) {
    // #242 Hunger (SrvDoFunc=122): 1.13c Skills.txt has no overlay columns (#1082)
    return
  }

  if (skillId === 248) {
    // #248 Fury (SkillCltDoFunc[21] 0x6FAC4FD0): client multi-swing melee rollback (Param2 = 100%).
    if (!caster.castState || caster.castState.skillId !== 248) {
      const nowMs = this._clockMs ?? Date.now()
      caster.castState = {
        skillId: 248,
        targetX,
        targetY,
        mode: caster.unitType === 'player' ? 7 : 4,
        startedAtMs: nowMs,
        untilMs: nowMs + 480,
        frames: 12,
        stepSpeed256: caster.animStepSpeed256 ?? 256,
        missileSpawned: true,
      }
      initMultiSwingStart113c(this, caster, 248, skillLevel)
    }
    return runMultiSwingDoStep113c(this, caster, 248, skillLevel).ok
  }

  if (skillId === 244) {
    // #244 Volcano (Skills.txt: cltdofunc=empty, cltprgfunc1=91 via S2C 0xA3 -> 0x6FB794E0):
    // 'volcano overlay fire' then 'volcano' spawn strictly on S2C 0xA3 (carrying [caster+0x28] into TargetX);
    // Do spawns 0 missiles so S2C 0x4D + 0xA3 never double-spawn.
    return true
  }

  if (skillId === 249) {
    // #249 Armageddon (Skills.txt: cltdofunc=empty, cltprgfunc1=92 via S2C 0xA3, aurastate=145):
    // Meteors spawn strictly from S2C 0xA3 -> CltDo[92] (0x6FB795F0); Do spawns 0 missiles.
    caster.states.add(145)
    if (caster.unitType === 'player' && (caster.id === this.selfId || this.selfId === 0)) {
      this._self.states.add(145)
    }
    const syn234 = Math.max(0, caster.stats.get(234) ?? 0)
    caster.armageddonSkillLevel = Math.max(1, skillLevel)
    ;(caster as any).armageddonSkillId = 249
    caster.armageddonUntilTick = this.frameCount + 250 + syn234 * 50
    return true
  }

  if (skillId === 349) {
    // #349 Diablogeddon (Skills.txt: cltdofunc=empty, cltprgfunc1=92 via S2C 0xA3, aurastate=145):
    // Meteors spawn strictly from S2C 0xA3 -> CltDo[92] (0x6FB795F0); Do spawns 0 missiles.
    const slvl = Math.max(1, skillLevel)
    caster.states.add(145)
    if (caster.unitType === 'player' && (caster.id === this.selfId || this.selfId === 0)) {
      this._self.states.add(145)
    }
    caster.armageddonSkillLevel = slvl
    ;(caster as any).armageddonSkillId = 349
    caster.armageddonUntilTick = this.frameCount + 1000 + (slvl - 1) * 50
    return true
  }

  if (skillId === 250) {
    // #250 Hurricane (Skills.txt: cltdofunc=empty, aurastate=144 -> States.txt cltactivefunc=90 @ 0x6FB79BE0):
    // Orbiting swoosh/rock/tree debris spawns strictly per-tick via CltDo[90] in skill-active-states-113c.ts; Do spawns 0 missiles.
    caster.states.add(144)
    if (caster.unitType === 'player' && (caster.id === this.selfId || this.selfId === 0)) {
      this._self.states.add(144)
    }
    const syn235 = Math.max(0, caster.stats.get(235) ?? 0)
    caster.hurricaneSkillLevel = Math.max(1, skillLevel)
    caster.hurricaneUntilTick = this.frameCount + 250 + syn235 * 50
    return true
  }

  // 10. Druid Summons:
  // #222 Poison Creeper ('plaguepoppy' #425), #231 Carrion Vine ('cycleoflife' #426), #241 Solar Creeper ('vinecreature' #427):
  // 1.13c SkillCltDoFunc[89] (0x6FB750F0 / StateCltDoFunc[4] 0x6FACAF00, STATE_VINE_BEAST = 150, Issue #1288):
  // Since token 'k9' has no DCC in data/global/monsters/k9/, vine visuals are driven by Missiles.txt
  // ('vine beast walk 1' #466, 'vine beast walk 2' #467, 'vine beast neutral' #468, 'vines trail' #472).
  if (skillId === 222 || skillId === 231 || skillId === 241) {
    const slvl = Math.max(1, skillLevel)
    const vx = dx === 0 && dy === 0 ? startX : targetX
    const vy = dx === 0 && dy === 0 ? startY : targetY
    const vNeutral = this.spawnMissileByKey('vine beast neutral', vx, vy, vx, vy, {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel: slvl,
    })
    vNeutral.vx = 0
    vNeutral.vy = 0
    vNeutral.alwaysExplode = true
    const vWalk = this.spawnMissileByKey('vine beast walk 1', vx, vy, vx, vy, {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel: slvl,
    })
    vWalk.vx = 0
    vWalk.vy = 0
    vWalk.alwaysExplode = true
    if (skillId === 222) {
      const vTrail = this.spawnMissileByKey('vines trail', vx, vy, vx, vy, {
        ownerType,
        ownerId,
        sourceSkillId: 222,
        skillLevel: slvl,
        maxTicks: 100 + (slvl - 1) * 25,
      })
      vTrail.vx = 0
      vTrail.vy = 0
      vTrail.alwaysExplode = true
    }
    return
  }

  // 11. Assassin Traps, Shadow Clones, and Thrown Blades
  if (skillId === 251) {
    // 1.13c Skills.txt #251 'Fire Trauma' (Fire Blast): srvdofunc=43, cltdofunc=4 -> `0x6FB69A80` (flags=0x521, height=30),
    // srvmissilea=cltmissilea='bomb in air' (#385, Range=50, AlwaysExplode=1, pCltHitFunc=44 -> 'bomb on ground' #386 -> 'bomb explosion' #387).
    const m = this.spawnMissileByKey('bomb in air', caster.x, caster.y, targetX, targetY, {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel,
      lob: true,
      lobClampRange: true,
      lobHeight: 0x1e,
    })
    m.alwaysExplode = true
    return
  }

  if (skillId === 255) {
    // #255 Dragon Talon (SkillCltDoFunc[4] 0x6FAF0670): decrements nParam1 and resets dwFrame=0 while rem>0.
    if (!caster.castState || caster.castState.skillId !== 255) {
      const nowMs = this._clockMs ?? Date.now()
      caster.castState = {
        skillId: 255,
        targetX,
        targetY,
        mode: caster.unitType === 'player' ? 14 : 4,
        startedAtMs: nowMs,
        untilMs: nowMs + 480,
        frames: 12,
        stepSpeed256: caster.animStepSpeed256 ?? 256,
        missileSpawned: true,
      }
      initMultiSwingStart113c(this, caster, 255, skillLevel)
    }
    return runMultiSwingDoStep113c(this, caster, 255, skillLevel).ok
  }

  if (skillId === 270) {
    // #270 Dragon Tail (SkillCltDoFunc[7] 0x6FAF0910):
    // Executes on Do action frame; strictly requires explicit target unit (#10392, returns false if NULL),
    // checks 0x6FB51540 (x!=0 && y!=0 && distSq<=10000), spawns stationary 'dragontail missile' (#533)
    // at live target coords with skillLevel, and sets caster.flags |= 0x40.
    const explicitTarget = resolveExplicitTargetUnit0x6FB55F70(this, caster)
    if (!explicitTarget || isUnitDead0x6FB55440(explicitTarget)) {
      return false
    }
    if (!checkStationarySpawnRange0x6FB51540(caster, explicitTarget.x, explicitTarget.y)) {
      return false
    }
    const m = this.spawnMissileByKey(
      'dragontail missile',
      explicitTarget.x,
      explicitTarget.y,
      explicitTarget.x,
      explicitTarget.y,
      {
        ownerType,
        ownerId,
        sourceSkillId: skillId,
        skillLevel: Math.max(1, skillLevel),
      },
    )
    m.vx = 0
    m.vy = 0
    setUnitSkSrvDoFuncFlag0x40_113c(this, caster)
    return true
  }

  if (skillId === 256) {
    // 1.13c Skills.txt #256 'Shock Field' (SkillCltDoFunc[5] 0x6FAF1890 -> 0x6FB527B0 -> 0x6FB69A80):
    // prgcalc1 = 6 + floor(slvl/4) + floor(skill('Fire Trauma'.blvl)/3) (never reads ItemStatCost stat 251!).
    // Seeds caster.seed from targetX, span = 2*radius ([-r, r-1]), skips distSq(caster, (tx,ty)) < 4,
    // and lobs 'shock field in air' (#388) with flags=0x521.
    const fireBlastBlvl = resolveOwnerBaseSkillLevel113c(this, caster, 251)
    const slvl = Math.max(1, skillLevel)
    const spikeCount = 6 + Math.floor(slvl / 4) + Math.floor(fireBlastBlvl / 3)
    const radius = Math.floor(spikeCount / 4) + 1
    const span = 2 * radius
    SEED_InitLowSeed(caster.seed, Math.floor(targetX) >>> 0)
    const baseTx = Math.floor(targetX)
    const baseTy = Math.floor(targetY)
    const cx = Math.floor(caster.x)
    const cy = Math.floor(caster.y)
    for (let i = 0; i < spikeCount; i++) {
      const offX = SEED_RollLimitedRandomNumber(caster.seed, span) - radius
      const offY = SEED_RollLimitedRandomNumber(caster.seed, span) - radius
      const tx = baseTx + offX
      const ty = baseTy + offY
      const ddx = tx - cx
      const ddy = ty - cy
      if (ddx * ddx + ddy * ddy < 4) continue
      const m = this.spawnMissileByKey('shock field in air', caster.x, caster.y, tx, ty, {
        ownerType,
        ownerId,
        sourceSkillId: skillId,
        skillLevel: slvl,
        lob: true,
        lobClampRange: true,
        lobHeight: 0x1e,
      })
      m.alwaysExplode = true
    }
    return true
  }

  if (skillId === 257) {
    // 1.13c Skills.txt #257 'Blade Sentinel': srvdofunc=44, srvmissilea='blade creeper' (#392), summon='bladecreeper' (hcIdx=413).
    // CltDoFunc and cltmissilea..c are empty — client spawns 0 client-predicted missiles on cast.
    return true
  }

  if (skillId === 266) {
    // 1.13c Skills.txt #266 ('Blade Fury', SkillCltDoFunc[6] 0x6FAF13A0):
    // Clears UNITFLAG_SKILLEND (0x40), checks nParam1 cooldown (<=0 spawns 'bladefragment2' at Z=15 px and
    // resets nParam1=5; else decrements nParam1 without spawning), and rewinds frame to seqinput-1=11
    // (dwFrameRemain=0x800) while STATE_INFERNO (12) is active.
    return stepBladeFuryDo0x6FAF13A0(this, caster, targetX, targetY, skillLevel)
  }

  if (skillId === 277) {
    // 1.13c Skills.txt #277 ('Blade Shield'): cltmissilea is empty (srvmissilea = #553 server-side),
    // aurastate='bladeshield' (#158, overlay1='bladeshield', no setfunc/remfunc).
    caster.states.add(158)
    if (caster.unitType === 'player' && (caster.id === this.selfId || this.selfId === 0)) {
      this._self.states.add(158)
    }
    this.attachUnitOverlay(caster, 'bladeshield', true)
    return true
  }

  if (skillId === 253) {
    // #253 Psychic Hammer (SkillCltDoFunc[3] 0x6FAF0A40):
    // Calls CltSt5 (0x6FAF09B0); returns false on failure (suppressing Do tail 'psychic_hammer_hit' and tgtsound),
    // else sets caster.flags |= 0x40 and returns true. Never spawns missiles or attaches AoE overlays!
    if (!cltStSucceeds113c(this, caster, 253)) {
      return false
    }
    setUnitSkSrvDoFuncFlag0x40_113c(this, caster)
    return true
  }

  if (skillId === 273) {
    // Mind Blast (1.13c SkillCltDoFunc[8] 0x6FAF1290):
    // Spawns stationary 'mindblast center' (#576) with submissile 'mindblast hit' (#551) and radius 4.
    // Never iterates monsters, never attaches AoE overlays, and never sets state 21 (stun) locally!
    const center = this.spawnMissileByKey('mindblast center', targetX, targetY, targetX, targetY, {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel,
      maxTicks: MINDBLAST_CENTER_RANGE_113C,
    })
    center.curseSubMissileKey = 'mindblast hit'
    center.curseVisualRadius = MINDBLAST_VISUAL_RADIUS_113C
    const hasRoomAt =
      this._revealedRooms.size > 0
        ? (rx: number, ry: number) => this.resolveAreaFromRevealedRooms(rx, ry) > 0
        : undefined
    tickCurseCenter113c(this.spawnMissileByKey.bind(this), center, 0, hasRoomAt)
    ;(center as any).curseCenterWave0Spawned = true
    return true
  }

  // Trap Sentries: 261, 262, 271, 272, 276
  // 1.13c Skills.txt: srvdofunc=45, summon -> MonStats.txt hcIdx:
  // 261 Charged Bolt Sentry -> 'chargeboltsentry' (411)
  // 262 Wake of Fire        -> 'wakeofdestruction' (410)
  // 271 Lightning Sentry    -> 'lightningsentry' (412)
  // 272 Wake of Inferno     -> 'infernosentry' (415)
  // 276 Death Sentry        -> 'deathsentry' (416)
  // Placement skills have NO cltdofunc and NO cltmissile — 0 missiles are spawned on the cast frame.
  if (
    skillId === 261 ||
    skillId === 262 ||
    skillId === 271 ||
    skillId === 272 ||
    skillId === 276
  ) {
    let trapClassId = 411
    if (skillId === 261) {
      trapClassId = 411 // chargeboltsentry (MonStats.txt hcIdx = 411)
    } else if (skillId === 262) {
      trapClassId = 410 // wakeofdestruction (MonStats.txt hcIdx = 410)
    } else if (skillId === 271) {
      trapClassId = 412 // lightningsentry (MonStats.txt hcIdx = 412)
    } else if (skillId === 272) {
      trapClassId = 415 // infernosentry (MonStats.txt hcIdx = 415)
    } else if (skillId === 276) {
      trapClassId = 416 // deathsentry (MonStats.txt hcIdx = 416)
    }

    // Maintain max 5 traps per caster
    if (!(this as any)._trapIdsByOwner) (this as any)._trapIdsByOwner = new Map<number, number[]>()
    const trapIds: number[] = (this as any)._trapIdsByOwner.get(ownerId) ?? []
    if (trapIds.length >= 5) {
      const oldestTrapId = trapIds.shift()!
      const oldestTrap = this.getUnit('monster', oldestTrapId)
      if (oldestTrap) {
        this._units.delete(oldestTrap.key)
        this._monsters.delete(oldestTrap.id)
      }
    }

    const trapId = 8600 + skillId * 10 + (trapIds.length % 5)
    trapIds.push(trapId)
    ;(this as any)._trapIdsByOwner.set(ownerId, trapIds)

    const trapUnit = this.ensureUnit('monster', trapId)
    trapUnit.classId = trapClassId
    trapUnit.ownerType = ownerType
    trapUnit.ownerId = ownerId
    trapUnit.x = targetX
    trapUnit.y = targetY
    trapUnit.mode = 1 // NU mode
    trapUnit.dead = false
    trapUnit.lifePct = 128
    for (const synSkillId of [251, 256, 261, 262, 271, 272, 276]) {
      const v = caster.stats.get(synSkillId)
      if (v !== undefined) {
        trapUnit.stats.set(synSkillId, v)
      }
    }
    this._monsters.set(trapId, trapUnit)
    return
  }

  // Assassin Trap Monster Sub-Skills (fired by sentry monsters during their AI attack ticks):
  // #306 BoltSentry is handled by CltDoFunc 23 (section 2a); #313 sentry lightning & #324 death sentry ltng
  // are handled by LINEAR_SKILL_MISSILES (section 1). Here: #281 Wake Of Destruction Sentry, #311 mon inferno sentry, #312 mon death sentry.
  if (skillId === 281) {
    // 1.13c Skills.txt #281 'Wake Of Destruction Sentry' (SrvDoFunc=125 @ 0x6FC2D680, CltDoFunc=70 @ 0x6FB75A80, Issue #1188):
    // Spawns cltmissilea = 'wake of destruction maker' (#517, Range=25, LevRange=2, Vel=10, pCltDoFunc=52 @ 0x6FB672D0)
    // and records perpendicular vector (-dy, dx) (`InitSteps = -dy`, `InitDrift = dx`) for V-wave wing emission.
    const slvl = Math.max(1, skillLevel)
    const tx = dx === 0 && dy === 0 ? startX + Math.cos(baseAngle) * 10 : targetX
    const ty = dx === 0 && dy === 0 ? startY + Math.sin(baseAngle) * 10 : targetY
    const mdx = tx - startX
    const mdy = ty - startY
    const maker = this.spawnMissileByKey('wake of destruction maker', startX, startY, tx, ty, {
      ownerType,
      ownerId,
      sourceSkillId: 281,
      skillLevel: slvl,
      maxTicks: 25 + 2 * (slvl - 1),
    })
    maker.cltCountdown = Math.round(-mdy)
    maker.cltCountdownY = Math.round(mdx)
    ;(maker as any).perpDx = -mdy
    ;(maker as any).perpDy = mdx
    return
  }

  if (skillId === 318) {
    // 1.13c Skills.txt #318 'Baal Cold Missiles' (SrvDoFunc=139 @ 0x6FC2D620, CltDoFunc=81 @ 0x6FB74C10, Issue #1196):
    // Spawns cltmissilea = 'baal cold maker' (#589, Range=50, Vel=20, pCltDoFunc=52 @ 0x6FB672D0)
    // and records perpendicular vector (-dy, dx) in TargetX/TargetY for V-wave wing emission
    // of CltSubMissile1 = 'baal cold trail' (#590, Range=20, Vel=13).
    const slvl = Math.max(1, skillLevel)
    const tx = dx === 0 && dy === 0 ? startX + Math.cos(baseAngle) * 10 : targetX
    const ty = dx === 0 && dy === 0 ? startY + Math.sin(baseAngle) * 10 : targetY
    const mdx = tx - startX
    const mdy = ty - startY
    const maker = this.spawnMissileByKey('baal cold maker', startX, startY, tx, ty, {
      ownerType,
      ownerId,
      sourceSkillId: 318,
      skillLevel: slvl,
      maxTicks: 50,
    })
    maker.cltCountdown = Math.round(-mdy)
    maker.cltCountdownY = Math.round(mdx)
    ;(maker as any).perpDx = -mdy
    ;(maker as any).perpDy = mdx
    return
  }

  if (skillId === 172) {
    // 1.13c Skills.txt #172 'GargoyleTrap' (CltDoFunc=51 @ 0x6FB085C0):
    // 1) Confirmed target unit gate (0x6FB55F70, returns false if NULL).
    // 2) Minor-axis +/-4 subtile clamp on target delta.
    // 3) Spawn origin offset (cx + trunc(dx/6) - 1, cy + trunc(dy/6) - 1).
    // 4) 4-way turret facing snap via 0x6FB85C90 -> {0x31, 0x1f, 0x11, 0x00}.
    const confirmedTarget = resolveExplicitTargetUnit0x6FB55F70(this, caster)
    if (!confirmedTarget) {
      return false
    }
    const slvl = Math.max(1, skillLevel)
    const cx = Math.floor(startX)
    const cy = Math.floor(startY)
    let gdx = Math.floor(confirmedTarget.x) - cx
    let gdy = Math.floor(confirmedTarget.y) - cy
    if (Math.abs(gdx) >= Math.abs(gdy)) {
      gdy = Math.max(-4, Math.min(4, gdy))
    } else {
      gdx = Math.max(-4, Math.min(4, gdx))
    }
    const sx = cx + Math.trunc(gdx / 6) - 1
    const sy = cy + Math.trunc(gdy / 6) - 1
    const rawDir64 = dir64FromPoints(cx, cy, cx + gdx, cy + gdy, caster.direction ?? 0) & 63
    const bucket =
      rawDir64 <= 8 || rawDir64 >= 57
        ? 0
        : rawDir64 <= 24
          ? 1
          : rawDir64 <= 40
            ? 2
            : 3
    const GARGOYLE_DIRS_0x6FB85C8C = [0x31, 0x1f, 0x11, 0x00] as const
    caster.setDirection(GARGOYLE_DIRS_0x6FB85C8C[bucket]!)
    const m = this.spawnMissileByKey('shafire3', sx, sy, sx + gdx, sy + gdy, {
      ownerType,
      ownerId,
      sourceSkillId: 172,
      skillLevel: slvl,
      pierce: true,
    })
    m.explosionMissile = 'shamanexp'
    return true
  }

  if (skillId === 196) {
    // 1.13c Skills.txt #196 'FingerMageSpider' (SrvDoFunc=107, CltDoFunc=57 @ 0x6FB08070, Issue #1193):
    // 1) Sets caster dwFlags |= 0x40 (UNITFLAG_SKSRVDOFUNC, 0x6FB080EB).
    // 2) Evaluates calc1 = 'lvl-1' into [params+0x34] (subLoopCount; unused for range since dwFlags=0x3 lacks 0x8 & SubLoop=0).
    // 3) Checks confirmed target via 0x6FB55F70 (0x6FB08148): when non-NULL turns caster toward it via
    //    D2Common.#10739 (bInstant=0, 0x6FB08169) and aims at target's (x, y); else aims at raw path target
    //    (#10983/#10764, 0x6FB0818D) without turning caster. params.pTarget stays NULL (no synthetic homingTarget on spawn;
    //    MissCltDo[15] 0x6FB68C64 resolves owner's 0x6FB55F70 target at repath ticks).
    // 4) Stores slvl into missile TargetX via D2Common.#10637 (0x6FB081D0 -> m.cltCountdown).
    setUnitSkSrvDoFuncFlag0x40_113c(this, caster)
    const slvl = Math.max(0, Math.trunc(skillLevel))
    const ix = Math.floor(startX)
    const iy = Math.floor(startY)
    const target = resolveExplicitTargetUnit0x6FB55F70(this, caster)
    let rawAimX: number
    let rawAimY: number
    if (target !== undefined) {
      rawAimX = Math.floor(target.x)
      rawAimY = Math.floor(target.y)
      faceUnitToward0x6FD852F0(this, caster, rawAimX, rawAimY)
    } else {
      rawAimX = Math.floor(pathTargetX)
      rawAimY = Math.floor(pathTargetY)
    }
    const aim =
      rawAimX === ix && rawAimY === iy
        ? facingFallbackCoordinates0x6FB50B30(caster)
        : { x: rawAimX, y: rawAimY }
    const m = this.spawnMissileByKey('fingermagespider', ix, iy, aim.x, aim.y, {
      ownerType,
      ownerId,
      sourceSkillId: 196,
      skillLevel: slvl,
      missileCreateFlags: 0x3,
      subLoopCount: slvl - 1,
    })
    if (!m.aborted) {
      ;(m as any).spiderTrailActive = true
      m.cltCountdown = slvl
    }
    return true
  }

  if (skillId === 197) {
    // 1.13c Skills.txt #197 'DiabWall' (SrvDoFunc=108, CltDoFunc=58 @ 0x6FB07F60 + CltInit 0x6FB06D00, Issue #1194):
    // Spawns calc1 = lvl instances of cltmissilea = 'diabwallmaker' (#179, Vel=20, Range=80 clamped to 77,
    // PATHTYPE_CHARGEDBOLT, pCltDoFunc=16 @ 0x6FB68AA0 -> spawns CltSubMissile1 = 'diabwall' #180 on each sub-tile step).
    const slvl = Math.max(1, skillLevel)
    const tx = dx === 0 && dy === 0 ? startX + Math.cos(baseAngle) * 10 : targetX
    const ty = dx === 0 && dy === 0 ? startY + Math.sin(baseAngle) * 10 : targetY
    for (let i = 0; i < slvl; i++) {
      this.spawnMissileByKey('diabwallmaker', startX, startY, tx, ty, {
        ownerType,
        ownerId,
        sourceSkillId: 197,
        skillLevel: slvl,
        jitterIndex: i,
      })
    }
    return
  }

  if (skillId === 282) {
    // 1.13c Skills.txt #282 'Imp Inferno' (SrvStFunc=59 @ 0x6FC2BEE0, SrvDoFunc=126 @ 0x6FC2DE70, CltDoFunc=71 @ 0x6FB757D0, Issue #1186):
    // Spawns dual-layer 'impinfernoflame1' (#398) and 'impinfernoflame2' (#399) with zOffset=8 and rangeFrames=16+slvl-1.
    spawnCltDo71ImpInfernoTick113c(this, caster, targetX, targetY, skillLevel)
    return
  }

  if (skillId === 283) {
    // 1.13c Skills.txt #283 'Imp Fireball' (CltDoFunc=72 @ 0x6FB75D20 -> 0x6FB699D0):
    // 1) Sets caster.flags |= 0x40 (0x6FB75DA0).
    // 2) Spawns 'impfireball' with params.dwFlags = 0x420 (lobClampRange: true -> distance-clamped Range).
    // 3) Reads cltcalc2 (+0x118 = 0) + caster's mounted altitude (0x6FB77EC0), computes integer
    //    velZ = trunc(-posZ / remRange) (fallback -trunc(posZ / 2)), and executes initial 1-tick Z step (0x6FB77FB0).
    setUnitSkSrvDoFuncFlag0x40_113c(this, caster)
    if (pathTargetX === 0 && pathTargetY === 0) {
      return false
    }
    const tx = dx === 0 && dy === 0 ? startX + Math.cos(baseAngle) * 10 : targetX
    const ty = dx === 0 && dy === 0 ? startY + Math.sin(baseAngle) * 10 : targetY
    const posZ = Math.trunc(caster.altitude ?? 0) // cltcalc2 (= 0) + casterZ
    const m = this.spawnMissileByKey('impfireball', startX, startY, tx, ty, {
      ownerType,
      ownerId,
      sourceSkillId: 283,
      skillLevel: Math.max(1, skillLevel),
      altitude: posZ,
      lobClampRange: true,
    })
    const remRange = m.maxTicks
    const velZ = remRange > 0 ? Math.trunc(-posZ / remRange) : -Math.trunc(posZ / 2)
    m.verticalDescentPerTick = velZ === 0 ? 0 : -velZ
    m.altitude = posZ + velZ
    m.alwaysExplode = true
    m.explosionMissile = 'impfireballexplode'
    return true
  }

  const cltDo73 = CLT_DO73_74_TELEPORT_113C[skillId]
  if (cltDo73 !== undefined) {
    // 1.13c SkillCltStFunc[48] (0x6FB74550) spawns cltmissilea at caster origin on cast start (slvl);
    // keep the !cltSt48Spawned guard for standalone spawnMissilesForSkill callers (matching CltSt[32]).
    const slvl = Math.max(0, Math.trunc(skillLevel))
    const ix = Math.floor(startX)
    const iy = Math.floor(startY)
    if (
      cltDo73.cltMissileA !== undefined &&
      !(caster.castState?.skillId === skillId && (caster.castState as any).cltSt48Spawned)
    ) {
      const originM = this.spawnMissileByKey(cltDo73.cltMissileA, ix, iy, ix, iy, {
        ownerType,
        ownerId,
        sourceSkillId: skillId,
        skillLevel: slvl,
      })
      originM.vx = 0
      originM.vy = 0
    }
    if (skillId === 330) {
      // 1.13c SkillCltDoFunc[74] (0x6FB75050, #330 Imp Teleport, cltmissileb='imp teleport' #451):
      // 1) Spawns cltmissileb via 0x6FB51540 (0x6FB51340 + tx!=0 && ty!=0 && distSq<=10000) with skillLevel=1 (0x6FB7508F).
      // 2) If confirmed target unit (0x6FB55F70) exists, initializes 3D trajectory (0x6FB77B00), queries its
      //    component 0x0e (S7) mount offset via 0x6FB1A6B0, and calls 0x6FB77E30(m, offX, 0, -offY).
      const aim = resolveSkillTargetCoordinates0x6FB51340(this, caster, pathTargetX, pathTargetY)
      if (!checkStationarySpawnRange0x6FB51540(caster, aim.x, aim.y)) {
        return false
      }
      const tx = Math.floor(aim.x)
      const ty = Math.floor(aim.y)
      const destM = this.spawnMissileByKey('imp teleport', tx, ty, tx, ty, {
        ownerType,
        ownerId,
        sourceSkillId: 330,
        skillLevel: 1,
      })
      if (destM.aborted) return false
      destM.vx = 0
      destM.vy = 0
      const target = resolveExplicitTargetUnit0x6FB55F70(this, caster)
      if (target !== undefined && target.unitType === 'monster') {
        const npcUnit = this.npcMotion?.getUnit(target.id)
        const targetFrame = npcUnit ? npcUnit.wFrame >> 8 : Math.floor(target.frame ?? 0)
        const mount = getMonsterMountOffsetS70x6FB1A6B0(
          target.classId,
          target.mode ?? 1,
          target.direction ?? 0,
          targetFrame,
        )
        if (mount !== undefined) {
          const offX = mount.x | 0
          const offZ = -(mount.y | 0)
          const traj = createZeroTraj3d113c()
          setTraj3dPosition113c(traj, offX, 0, offZ)
          destM.traj3d = traj
          destM.altitude = offZ
        }
      }
      return true
    }
    // 1.13c SkillCltDoFunc[73] (0x6FB744D0, #292 Teleport 2 / #329 Baal Teleport / #331 Baal Clone Teleport):
    // Spawns cltmissileb ('baalteleport' #613) at CASTER's current (x, y) (0x6FB74516..25) with skillLevel=1 (0x6FB74513).
    if (cltDo73.cltMissileB !== undefined) {
      const destM = this.spawnMissileByKey(cltDo73.cltMissileB, ix, iy, ix, iy, {
        ownerType,
        ownerId,
        sourceSkillId: skillId,
        skillLevel: 1,
      })
      if (destM.aborted) return false
      destM.vx = 0
      destM.vy = 0
      return true
    }
    return true
  }

  if (skillId === 308) {
    // 1.13c Skills.txt #308 DeathMaul (CltDoFunc=76 @ 0x6FB74CE0):
    // - When dist <= spacing (6): spawns 0 trails (no fabricated midpoint trail).
    // - For stepDist = spacing; stepDist < dist; stepDist += spacing: spawns 'death mauler trail' (#503, Range=36)
    //   copying caster direction, with UNITFLAGEX_NODRAW (clientNoDraw=true), maxTicks = origRange + i*4,
    //   and ActivateFrame = origRange - i*4 (cltActivateTicks = 2*i*4).
    // - Terminal 'death mauler' (#502, Range=60) gated by 0x6FB51540 (distSq <= 10000), with calc1=96 -> animSpeed=6,
    //   clientNoDraw=true, maxTicks = origRange + stepCount*4, ActivateFrame = origRange - stepCount*4.
    const rawDist = Math.hypot(dx, dy)
    // 0x6FB74D61: D2Common.#10080 integer octagonal distance governs trail count (stepDist = 6, 12, ... < dist).
    const dist = d2OctagonalDistance0x6FDCF5E0(startX, startY, targetX, targetY)
    const trailRow = CANONICAL_113C_MISSILES['death mauler trail']
    const spacing = Math.max(1, trailRow?.param1 ?? 6)
    const frameStep = Math.max(1, trailRow?.param2 ?? 4)
    const trailOrigRange = getMissileTxtData('death mauler trail').range || 36
    const maulerOrigRange = getMissileTxtData('death mauler').range || 60
    const casterDir = (caster.direction ?? 0) & 63
    let stepCount = 0
    if (dist > spacing && rawDist > 1e-5) {
      for (let stepDist = spacing; stepDist < dist; stepDist += spacing) {
        const delayAcc = stepCount * frameStep
        const frac = stepDist / rawDist
        const sx = startX + dx * frac
        const sy = startY + dy * frac
        const trail = this.spawnMissileByKey('death mauler trail', sx, sy, targetX, targetY, {
          ownerType,
          ownerId,
          sourceSkillId: skillId,
          skillLevel,
          direction: casterDir,
          maxTicks: trailOrigRange + delayAcc,
          activateOverride: 2 * delayAcc,
        })
        trail.vx = 0
        trail.vy = 0
        trail.clientNoDraw = true
        ;(trail as any).activateFrame = Math.max(0, trailOrigRange - delayAcc)
        stepCount++
      }
    }
    if (!checkStationarySpawnRange0x6FB51540(caster, targetX, targetY)) {
      return false
    }
    const maulerDelay = stepCount * frameStep
    const mauler = this.spawnMissileByKey('death mauler', targetX, targetY, targetX, targetY, {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel,
      direction: casterDir,
      maxTicks: maulerOrigRange + maulerDelay,
      activateOverride: 2 * maulerDelay,
    })
    mauler.vx = 0
    mauler.vy = 0
    // 0x6FB74F53..0x6FB74F6C: calc1 = 96 -> D2Common.#10441(pMauler, 96) = TS animSpeed 6 (96 / 16).
    mauler.animSpeed = 6
    mauler.clientNoDraw = true
    ;(mauler as any).activateFrame = Math.max(0, maulerOrigRange - maulerDelay)
    return true
  }

  if (skillId === 311) {
    // 1.13c Skills.txt #311 'mon inferno sentry' (CltSt[52] 0x6FB74370 + CltDo[77] 0x6FB75BA0):
    // Channels 1 random flame/tick with Z=-37, trajFlags=0x20, scaled animSpeed, reading Wake of Fire Sentry (#262) blvl.
    const spawned = spawnCltDo77MonInfernoSentryTick0x6FB75BA0(
      this,
      caster,
      targetX,
      targetY,
      skillLevel,
    )
    return spawned !== undefined
  }

  if (skillId === 312) {
    // 1.13c Skills.txt #312 'mon death sentry' (CltStFunc=50 @ 0x6FB74A20, CltDoFunc=78 @ 0x6FB74B00):
    // Reads locked (Param1, Param2) (#10980/#10649); returns 0 if either is 0 (0x6FB74B63..74).
    // Spawns cltmissilea ('corpseexplosion' #115) via 0x6FB5FF10 (returning 0 if NULL), plays Skills.txt
    // prgsound ([+0x10e] = 2458) bound to the spawned CE missile unit (0x6FB74BA6..BC), then spawns
    // cltmissileb ('deathsentryexplode' #519). Does NOT scan 4 subtiles, locally set STATE_CORPSE_NODRAW (104),
    // or re-attach castoverlay='death_sentry' (attached once at cast start).
    const { param1: cx, param2: cy } = readSkillParams12_113c(caster, 312)
    if (cx === 0 || cy === 0) return false
    const ce = this.spawnMissileByKey('corpseexplosion', cx, cy, cx, cy, {
      ownerType,
      ownerId,
      sourceSkillId: 312,
      skillLevel: Math.max(0, Math.trunc(skillLevel)),
    })
    if (ce.aborted) return false
    // CltDo78 0x6FB74BA6: Skills.txt #312 prgsound (necromancer_corpseexp_1) bound to the spawned cltmissilea unit.
    const sentryPrg = getSkillClientRow113c(312)?.prgSound ?? 0
    if (sentryPrg > 0) {
      this.pushSoundRequest({
        soundId: sentryPrg,
        unit: { unitType: ce.unitType, id: ce.id, x: ce.x, y: ce.y },
        x: ce.x,
        y: ce.y,
      })
    }
    ce.vx = 0
    ce.vy = 0
    const dse = this.spawnMissileByKey('deathsentryexplode', cx, cy, cx, cy, {
      ownerType,
      ownerId,
      sourceSkillId: 312,
      skillLevel: Math.max(0, Math.trunc(skillLevel)),
    })
    dse.vx = 0
    dse.vy = 0
    return true
  }

  if (skillId === 314) {
    // 1.13c Skills.txt #314 'fenris rage' (CltStFunc=51 @ 0x6FB74990, CltDoFunc=79 @ 0x6FB742B0):
    // Reads cached corpse (Param1, Param2) (#10980/#10649); returns 0 if either is 0 (0x6FB74309..11).
    // Updates caster path target via D2Common.#10286(pPath, x, y) (0x6FB74319) and spawns
    // cltmissilea ('corpseexplosion' #115) via 0x6FB5FF10. Does NOT scan 4 subtiles or locally
    // mutate STATE_CORPSE_NODRAW (104) or STATE_FENRIS_RAGE (138) (both are server-driven).
    const { param1: cx, param2: cy } = readSkillParams12_113c(caster, 314)
    if (cx === 0 || cy === 0) return false
    setUnitPathTargetPos0x6FD849D0(this, caster, cx, cy)
    const ce = this.spawnMissileByKey('corpseexplosion', cx, cy, cx, cy, {
      ownerType,
      ownerId,
      sourceSkillId: 314,
      skillLevel: Math.max(0, Math.trunc(skillLevel)),
    })
    ce.vx = 0
    ce.vy = 0
    return true
  }

  if (skillId === 301) {
    // 1.13c Skills.txt #301 'Siege Beast Stomp' (CltDoFunc=75 @ 0x6FB74830, castoverlay='siege_beast_dust' #245,
    // Param1=8 amplitude, Param2=5 rampUp=200ms, Param3=20 sustain=800ms, Param4=15 rampDown=600ms, Issue #1198):
    // Attaches castoverlay='siege_beast_dust' (if not already attached by applySkillCastToUnit) and triggers screen shake; 0 missiles.
    if (!caster.overlays.some((o) => o.token === 'siege_beast_dust')) {
      this.attachUnitOverlay(caster, 'siege_beast_dust', false)
    }
    this.startScreenShake(800, 8, 200, 600)
    return
  }

  const catapultBallKey = CLT_ST47_CATAPULT_BALL_113C[skillId]
  if (catapultBallKey !== undefined) {
    // 1.13c SkillCltStFunc[47] (0x6FB752E0 -> 0x6FB51540 -> D2Common.#10065 0x6FD6A330 -> D2Common.#11087):
    // Aborts if target fails 0x6FB51540 (distSq <= 10000) or D2Common.#10065 returns (0, 0).
    // Spawns stationary AT TARGET (tx, ty) with screen-space 3D trajectory scaled by missile Range and cltcalc1 (16).
    const slvl = Math.max(1, skillLevel)
    const tx = dx === 0 && dy === 0 ? startX + Math.cos(baseAngle) * 10 : targetX
    const ty = dx === 0 && dy === 0 ? startY + Math.sin(baseAngle) * 10 : targetY
    if (!checkStationarySpawnRange0x6FB51540(caster, tx, ty)) {
      return false
    }
    const [catVx, catVy] = getMonsterChainDirection0x6FD6A330(caster.classId)
    if (catVx === 0 && catVy === 0) {
      return false
    }
    const flightTicks = getMissileTxtData(catapultBallKey).range || 25
    const cltCalc1 = 16
    const ball = this.spawnMissileByKey(catapultBallKey, tx, ty, tx, ty, {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel: slvl,
      maxTicks: flightTicks,
    })
    ball.vx = 0
    ball.vy = 0
    ball.traj3d = catapultBallTraj3d(catVx, catVy, flightTicks, cltCalc1)
    ball.altitude = stepTraj3dZ(ball.traj3d)
    ball.alwaysExplode = true
    return true
  }

  if (skillId === 294) {
    // 1.13c Skills.txt #294 'Vine Attack' (CltStFunc=49 @ 0x6FB75C70 -> 0x6FB75730):
    // Spawns 'vine beast attack' (#469) at caster copying direction (0x6FB75CCA pushes bSetDeadFlag=0),
    // and spawns min(12, 2 + slvl) 'vines' (#471) AT TARGET COORDS with PATHTYPE_CHARGEDBOLT (jitterIndex = i)
    // and exact 0x6FB87078/098 offsets [(0,1),(0,-1),(1,0),(-1,0),(1,1),(-1,-1),(-1,1),(1,-1)][i & 7].
    const slvl = Math.max(1, skillLevel)
    const vba = this.spawnMissileByKey('vine beast attack', startX, startY, startX, startY, {
      ownerType,
      ownerId,
      sourceSkillId: 294,
      skillLevel: slvl,
      direction: (caster.direction ?? 0) & 63,
    })
    vba.vx = 0
    vba.vy = 0
    const count = Math.min(12, 2 + slvl)
    const tx = Math.floor(targetX)
    const ty = Math.floor(targetY)
    for (let i = 0; i < count; i++) {
      const [ox, oy] = CLT_ST49_VINE_OCTANT_OFFSETS_113C[i & 7]!
      this.spawnMissileByKey('vines', tx, ty, tx + ox, ty + oy, {
        ownerType,
        ownerId,
        sourceSkillId: 294,
        skillLevel: slvl,
        jitterIndex: i,
      })
    }
    return true
  }

  if (skillId === 307 || skillId === 325) {
    // 1.13c Skills.txt #307 'CorpseCycler' & #325 'VineCycler' (CltStFunc=49 @ 0x6FB75C70, cltcalc1 = 0):
    // Because cltcalc1 = 0, CltSt[49] spawns ONLY 'vine beast attack' (#469) at caster (copying caster
    // direction, bSetDeadFlag=0 per 0x6FB75CCA), spawns ZERO 'recycler delay' (strictly S2C 0xA3 -> CltPrgFunc1[93]),
    // and NEVER mutates STATE_CORPSE_NODRAW (104) locally!
    const slvl = Math.max(1, skillLevel)
    const vba = this.spawnMissileByKey('vine beast attack', startX, startY, startX, startY, {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel: slvl,
      direction: (caster.direction ?? 0) & 63,
    })
    vba.vx = 0
    vba.vy = 0
    return true
  }

  if (skillId === 161) {
    // 1.13c Skills.txt #161 'MagottUp' (CltStFunc=32 @ 0x6FB07200): pile spawns on cast start.
    // Skip when applySkillCastToUnitImpl already spawned it; spawn directly for standalone callers.
    if (!(caster.castState as any)?.cltSt32Spawned) {
      spawnMagottUpPile0x6FB0724C(this, caster, startX, startY, skillLevel)
    }
    return
  }

  if (skillId === 284) {
    // 1.13c Skills.txt #284 'Baal Taunt' (CltStFunc=46 @ 0x6FB74FC0, cltmissilea='baal taunt control' #546, Issue #1201):
    // Spawns stationary 'baal taunt control' (#546, Range=75, pCltDoFunc=56 @ 0x6FB670A0 -> 'baal taunt lightning control' #654 / 'baal taunt poison control' #655) at target.
    const ctrl = this.spawnMissileByKey('baal taunt control', targetX, targetY, targetX, targetY, {
      ownerType,
      ownerId,
      sourceSkillId: 284,
      skillLevel: Math.max(1, skillLevel),
    })
    ctrl.vx = 0
    ctrl.vy = 0
    return
  }

  if (skillId === 285) {
    // 1.13c Skills.txt #285 'Baal Corpse Explode' (CltDoFunc=82 @ 0x6FB745C0, missile 0x24B 'baalcorpseexplodedelay' #587):
    // Radius = slvl <= 0 ? 0 : Param5 + (slvl - 1) * Param6 (0x6FB745F9..0x6FB74614; 40 in vanilla).
    // Iterates dead monsters (D2Common #10591/#10052 flags 0x3002 -> mode === 12, integer dx^2 + dy^2 <= r^2),
    // skips already-suppressed corpses / States.txt udead=1 (13 states via hasUdeadState113c), and sets
    // totalFrames (#10558) and remainingFrames (#10970) to baseRange (#10534, 10) + RAND(20) - 10 = 0..19 (0x6FB747DD..0x6FB747F5).
    const row285 = getSkillClientRow113c(285)
    const slvl = Math.trunc(skillLevel)
    const radius =
      row285 && slvl > 0
        ? (row285.params[4] ?? 0) + (slvl - 1) * (row285.params[5] ?? 0)
        : 0
    if (radius < 0) return true
    const rSq = radius * radius
    const cx = Math.floor(caster.x)
    const cy = Math.floor(caster.y)
    for (const m of this._monsters.values()) {
      if (m.id === caster.id) continue
      if (m.mode !== 12) continue
      // Retained local dedup: throne AI purges prior-wave corpses on the server (sub_6FCC6470);
      // until the server purges them, STATE_CORPSE_NODRAW (104) + corpseSuppressed prevents restarting
      // the 443-frame 'baalcorpseexplodefade' loop on every subsequent wave cast.
      if (m.corpseSuppressed || hasUdeadState113c(m)) continue
      const mdx = Math.floor(m.x) - cx
      const mdy = Math.floor(m.y) - cy
      if (mdx * mdx + mdy * mdy > rSq) continue
      m.states.add(104)
      m.corpseSuppressed = true
      const delayM = this.spawnMissileByKey(
        'baalcorpseexplodedelay',
        m.x,
        m.y,
        m.x,
        m.y,
        {
          ownerType,
          ownerId,
          sourceSkillId: 285,
          skillLevel: slvl,
          missileCreateFlags: 1,
        },
      )
      if (!delayM.aborted) {
        const baseRange = delayM.maxTicks ?? 10
        const roll = SEED_RollLimitedRandomNumber(caster.seed, 20)
        // 0x6FB747E8..0x6FB747F5: write directly so 0-tick immediate detonation is not clamped to 1 by spawnMissileByKey.
        delayM.maxTicks = Math.max(0, baseRange + roll - 10)
      }
      delayM.vx = 0
      delayM.vy = 0
      delayM.alwaysExplode = true
    }
    return true
  }

  if (skillId === 216) {
    // 1.13c Skills.txt #216 'QueenDeath' (CltDoFunc=64 @ 0x6FB07860, cltmissilea=empty):
    // Emits ZERO missiles ('queendeathcenter' #353 belongs strictly to mode-14 death FX 0x6FB026E0).
    // Runs the 3-frame death animation convulsion state machine.
    stepCltDo64QueenDeath0x6FB07860(this, caster)
    return true
  }

  if (skillId === 198) {
    // 1.13c Skills.txt #198 'DiabRun' (CltDoFunc=59 @ 0x6FB06790):
    // Drives Diablo's charge velocity, run-loop (frame 13 -> 6), and arrival exit (frame 14); 0 missiles.
    stepCltDo59DiabRun0x6FB06790(this, caster, targetX, targetY)
    return true
  }

  if (skillId === 159) {
    // 1.13c SkillCltDoFunc[46] (0x6FB06780, #159 MaggotEgg): clears dwSeqSpeed (+0x3c) = 0.
    return runCltDo46MaggotEgg0x6FB06780(this, caster)
  }
  if (skillId === 162 || skillId === 176) {
    // 1.13c SkillCltDoFunc[47] (0x6FB06740, #162 MagottDown) & CltDo[52] (0x6FB06700, #176 Submerge):
    // clears bActionFrame (+0x4e) = 0; zeroes dwSeqSpeed (+0x3c) when curFrame <= 0.
    return runCltDoSubmergeOrMagottDown0x6FB06700(this, caster)
  }
  if (skillId === 166) {
    // 1.13c SkillCltDoFunc[49] (0x6FB06B20, #166 Swarm Move): loops to calc1 (11) or exits to calc2 (19).
    return runCltDo49SwarmMove0x6FB06B20(caster)
  }
  if (skillId === 167 || skillId === 320) {
    // 1.13c SkillCltDoFunc[50] (0x6FB069E0, #167 Nest / #320 EvilHutSpawner):
    // zeroes Param2/Param3 and removes pattern-1 collision mask 0x100 via D2Common.#11073.
    return runCltDo50NestClear0x6FB069E0(this, caster, skillId)
  }
  if (skillId === 206) {
    // 1.13c SkillCltDoFunc[62] (0x6FB06C40, #206 Mosquito): validates target + #11138 melee reach, rewinds to Param1 (12).
    return runCltDo62Mosquito0x6FB06C40(this, caster, skillId)
  }
  if (skillId === 180 || skillId === 293 || skillId === 352) {
    // CltSt-only (#180 Emerge / #293 Self-resurrect: CltSt[38] @ 0x6FB069A0) and #352 SerpentCharge (0 missiles).
    return true
  }

  // Shadow Clones: 268 Shadow Warrior, 279 Shadow Master
  if (skillId === 268 || skillId === 279) {
    const cloneClassId = skillId === 268 ? 417 : 418
    const cloneId = 8800 + ownerId
    // Clones are unique per caster: replace old clone if exists
    const oldClone = this.getUnit('monster', cloneId)
    if (oldClone) {
      this._units.delete(oldClone.key)
      this._monsters.delete(oldClone.id)
    }

    const cloneUnit = this.ensureUnit('monster', cloneId)
    cloneUnit.classId = cloneClassId
    cloneUnit.ownerType = ownerType
    cloneUnit.ownerId = ownerId
    cloneUnit.x = targetX
    cloneUnit.y = targetY
    cloneUnit.mode = 1 // NU mode
    cloneUnit.dead = false
    cloneUnit.lifePct = 128
    cloneUnit.states.add(119) // state 119 = shadowwarrior
    this._monsters.set(cloneId, cloneUnit)
    applyClientMonsterInitOverlays113c(cloneUnit, () => this._nextOverlayId++)
    return
  }
}

/**
 * `D2Client.dll 0x6FAF13A0` (`SkillCltDoFunc[6]` `#266 Blade Fury`):
 * Clears `UNITFLAG_SKILLEND` (`0x40`), fires 1 `'bladefragment2'` at initial height `Z = 15 px` when
 * `nParam1 <= 0` and resets `nParam1 = 5` (prgcalc1 = Param4 = 5 cooldown ticks -> 1 blade every 6 frames),
 * else decrements `nParam1`. Rewinds frame to `seqinput - 1 = 11` (`dwFrameRemain = 0x800`) while
 * `STATE_INFERNO (12)` is active.
 */
export function stepBladeFuryDo0x6FAF13A0(
  world: ClientWorldInternal,
  caster: ClientUnit,
  targetX: number,
  targetY: number,
  skillLevel: number,
): boolean {
  clearUnitSkSrvDoFuncFlag0x40_113c(world, caster)
  const rem = caster.bladeFuryCooldownParam1 ?? caster.castState?.skillParam1 ?? 0
  if (rem <= 0) {
    const startX = caster.x
    const startY = caster.y
    const dx = targetX - startX
    const dy = targetY - startY
    const baseAngle = dx === 0 && dy === 0 ? ((caster.direction & 63) / 64) * Math.PI * 2 : Math.atan2(dy, dx)
    const tx = dx === 0 && dy === 0 ? startX + Math.cos(baseAngle) * 20 : targetX
    const ty = dx === 0 && dy === 0 ? startY + Math.sin(baseAngle) * 20 : targetY
    world.spawnMissileByKey('bladefragment2', startX, startY, tx, ty, {
      ownerType: caster.unitType,
      ownerId: caster.id,
      sourceSkillId: 266,
      skillLevel: Math.max(1, skillLevel),
      altitude: 15,
    })
    caster.bladeFuryCooldownParam1 = 5
    if (caster.castState?.skillId === 266) {
      caster.castState.skillParam1 = 5
    }
  } else {
    caster.bladeFuryCooldownParam1 = rem - 1
    if (caster.castState?.skillId === 266) {
      caster.castState.skillParam1 = rem - 1
    }
  }
  if (caster.states.has(12) && caster.castState?.skillId === 266) {
    caster.castState.dwFrame = 11 << 8
    caster.castState.dwFrameRemain = 0x800
  }
  return true
}

export function applySkillCastToUnitImpl(
  this: ClientWorldInternal,
  unit: ClientUnit,
  skillId: number,
  targetX: number,
  targetY: number,
  skillLevel = 1,
  spawnVisuals = true,
  nowMs?: number,
  itemOrigin = false,
): void {
  const isSelf = unit.unitType === 'player' && (unit.id === this.selfId || this.selfId === 0)
  // 1.13c sCastSkillClient (0x6FB51D2E..0x6FB51D9E): enforce Skills.txt LineOfSight (1..5 -> masks 0x4/0x1C09/0x180/0x804/0x805).
  if (!checkSkillLineOfSight0x6FB51D2E(this, unit, targetX, targetY, skillId)) {
    unit.castState = undefined
    unit.activeSeqMode = undefined
    unit.usedSkillFlags = 0
    if (isSelf) this._self.castState = undefined
    const neutralMode = unit.unitType === 'player' && isTownLevel(this.areaId) ? 5 : 1
    unit.mode = neutralMode
    if (unit.unitType === 'monster') {
      const npcUnit = this.npcMotion.getUnit(unit.id)
      if (npcUnit) this.npcMotion.changeAnimMode0x6FADA6C0(npcUnit, 1, true)
    }
    return
  }
  const prevCastSkillId = unit.castState?.skillId
  const prevUsedSkillFlags = unit.usedSkillFlags ?? 0
  // 1.13c SkillCltStFunc[25] (0x6FADBF40, #107/#352), CltSt[29] (0x6FB776C0, #132),
  // CltSt[30] (0x6FB77550, #143), CltSt[31] (0x6FB77370, #151):
  // Reject local-player re-entry when already executing the same movement skill (usedSkillFlags & 1).
  if (
    (skillId === 107 || skillId === 352 || skillId === 132 || skillId === 143 || skillId === 151) &&
    isSelf &&
    prevCastSkillId === skillId &&
    (prevUsedSkillFlags & 1) !== 0
  ) {
    return
  }
  // 1.13c CltSt[29/30/31]: reject local player start when STATE_UNINTERRUPTABLE (54) is active.
  if ((skillId === 132 || skillId === 143 || skillId === 151) && isSelf && unit.states.has(54)) {
    unit.castState = undefined
    unit.activeSeqMode = undefined
    unit.usedSkillFlags = 0
    this._self.castState = undefined
    unit.mode = isTownLevel(this.areaId) ? 5 : 1
    return
  }
  unit.lastSkillId = skillId
  unit.skillLevel = Math.max(0, skillLevel)
  unit.moveMode = 'stop'
  if (unit.castState?.skillId === 151) {
    this.pushSoundRequest({
      kind: 'unit-sound-stop',
      soundId: 2531,
      skillId: 151,
      unitId: unit.id,
      unit: {
        unitType: unit.unitType,
        id: unit.id,
        x: unit.x,
        y: unit.y,
        ...(isSelf ? { isLocalPlayer: true } : {}),
      },
      x: unit.x,
      y: unit.y,
      local: isSelf,
    })
  }
  const now = this.resolveEventNowMs(nowMs)
  let movementCltStRes:
    | {
        readonly destX: number
        readonly destY: number
        readonly waypoints?: readonly { readonly x: number; readonly y: number }[] | undefined
        readonly params: SkillParams1234_113c
      }
    | undefined
  let preValidatedCltSt = false
  if (skillId === 132 || skillId === 143 || skillId === 151) {
    const cltStFunc: 29 | 30 | 31 = skillId === 132 ? 29 : skillId === 143 ? 30 : 31
    const res = runMovementSkillCltSt113c(
      this,
      unit,
      cltStFunc,
      skillId,
      targetX,
      targetY,
      Math.max(0, skillLevel),
      prevCastSkillId,
      prevUsedSkillFlags,
    )
    if (!res.ok) {
      unit.castState = undefined
      unit.usedSkillFlags = 0
      unit.states.remove(18)
      if (skillId === 151) unit.states.remove(174)
      if (isSelf) {
        this._self.castState = undefined
        this._self.states.delete(18)
        if (skillId === 151) this._self.states.delete(174)
      }
      unit.mode = unit.unitType === 'player' && isTownLevel(this.areaId) ? 5 : 1
      if (unit.unitType === 'monster') {
        const npcUnit = this.npcMotion.getUnit(unit.id)
        if (npcUnit) this.npcMotion.changeAnimMode0x6FADA6C0(npcUnit, 1, true)
      }
      return
    }
    if (res.fallbackAttack) {
      queueMeleeAttackFallback0x6FB53040(this, unit, res.target, now)
      return
    }
    movementCltStRes = {
      destX: res.destX,
      destY: res.destY,
      ...(res.waypoints !== undefined ? { waypoints: res.waypoints } : {}),
      params: res.params,
    }
    targetX = res.destX
    targetY = res.destY
    preValidatedCltSt = true
  }
  const isMovementSkill =
    skillId === 107 || skillId === 352 || skillId === 132 || skillId === 143 || skillId === 151
  // Turn toward the cast/attack target via D2Common.#10425; movement skills (#107 Charge, #132 Leap,
  // #143 Leap Attack, #151 Whirlwind) snap initial facing to the travel vector (`bInstant = 1`).
  unit.faceToward(targetX, targetY, isMovementSkill)
  if (unit.unitType === 'monster') {
    const npcUnit = this.npcMotion.getUnit(unit.id)
    if (npcUnit?.pDynamicPath) {
      D2COMMON_10160_PathUpdateDirection(npcUnit.pDynamicPath, unit.targetDirection)
    }
  }
  const animModes = getSkillAnimModes(skillId)
  let mode =
    unit.unitType === 'monster'
      ? resolveMonsterSkillAnimMode113c(unit.classId, skillId, animModes.monsterMode)
      : animModes.playerMode
  unit.mode = mode
  if (unit.unitType === 'monster') {
    unit.lastSkillId = skillId
    const npcUnit = this.npcMotion.getUnit(unit.id)
    if (npcUnit) {
      npcUnit.lastSkillId = skillId
      D2COMMON_10212_PATH_SetMoveFlags(npcUnit, 0)
      if (!doesNpcModeMove113c(unit.classId, mode) && npcUnit.pDynamicPath) {
        D2Common_10153(npcUnit.pDynamicPath)
        unit.moving = false
        unit.moveMode = 'stop'
      }
      this.npcMotion.changeAnimMode0x6FADA6C0(npcUnit, mode, true)
      npcUnit.dwFlags = (npcUnit.dwFlags & ~0x01) >>> 0
      mode = npcUnit.dwAnimMode
      unit.mode = mode
      unit.animStepSpeed256 = npcUnit.wAnimSpeed
    }
    if (spawnVisuals) {
      this.emitMonsterModeSound(unit, mode, skillId)
    }
  }
  const castOverlayToken = getSkillCastOverlay(skillId)
  let frames = 12
  let baseSpeed = 256
  let effRate = 0
  let stepSpeed256 = 256
  let durationMs = computeOneShotDurationMs(frames, stepSpeed256)

  unit.activeSeqMode = undefined
  if (unit.unitType === 'player') {
    const animParams = this.resolvePlayerAnimSpeed(mode, unit.id, skillId)
    frames = animParams.frames
    baseSpeed = animParams.baseSpeed
    effRate = animParams.effRate
    stepSpeed256 = animParams.stepSpeed256
    durationMs = animParams.durationMs
    if (mode === 18) {
      const wclass = resolvePlayerWeaponClassForUnit113c(this, unit)
      const seq0 = resolveSkillSequenceFrame(skillId, wclass, 0, stepSpeed256)
      if (seq0) {
        frames = seq0.totalSequenceFrames
        durationMs = computeSequenceDurationMs(frames, stepSpeed256)
        unit.activeSeqMode = seq0.mode
      }
    }
  } else if (unit.unitType === 'monster') {
    frames =
      unit.totalFrames && unit.totalFrames > 0
        ? unit.totalFrames
        : getMonsterModeBaseFrameCount113c(unit.classId, mode, skillId)
    baseSpeed =
      unit.animSpeed && unit.animSpeed > 0
        ? Math.round((unit.animSpeed / 16) * 256)
        : getMonsterModeBaseAnimSpeed256(unit.classId, mode)
    const npcUnit = this.npcMotion.getUnit(unit.id)
    if (npcUnit && npcUnit.wAnimSpeed > 0) {
      stepSpeed256 = npcUnit.wAnimSpeed
    } else if (unit.animStepSpeed256 && unit.animStepSpeed256 > 0) {
      stepSpeed256 = unit.animStepSpeed256
    } else {
      stepSpeed256 = baseSpeed
    }
    if (mode === 14) {
      const monSeq0 = resolveMonsterSequenceFrame113c(unit.classId, 0, stepSpeed256, skillId)
      if (monSeq0) {
        const monClipToMode: Record<string, number> = {
          dt: 0, nu: 1, wl: 2, gh: 3, a1: 4, a2: 5, bl: 6, sc: 7,
          s1: 8, s2: 9, s3: 10, s4: 11, dd: 12, kb: 13, sq: 14, rn: 15,
        }
        unit.activeSeqMode = monClipToMode[monSeq0.clipKey.toLowerCase()]
      }
    }
    durationMs =
      mode === 14
        ? computeSequenceDurationMs(frames, stepSpeed256)
        : computeOneShotDurationMs(frames, stepSpeed256)
  }

  if (skillId === 193) {
    // 1.13c Skills.txt #193 DiabLight: Param1=40 (40-frame channel duration).
    frames = Math.max(frames, 40)
    durationMs = Math.max(durationMs, 40 * 40)
  }

  let leapParams: LeapTrajectoryParams113c | undefined
  let chargeParams: { dwVelocity: number; stepSpeed: number } | undefined
  let isChargeInPlace = false
  let chargeTargetType: number | undefined
  let chargeTargetId: number | undefined
  let chargeEffTargetX = targetX
  let chargeEffTargetY = targetY

  let chargeFallbackTarget: ClientUnit | undefined
  if (skillId === 107 || skillId === 352) {
    // 1.13c CltSt25 (0x6FADBF40, #107 Charge & #352 SerpentCharge):
    // - In-melee Attack1 redirect applies to PLAYERS ONLY (`[esi] == 0` at 0x6FADBFC8).
    // - Target `(type, id)` saved ONLY if `!CheckState(target, 54 UNINTERRUPTABLE)`, else `(6, 0)`.
    // - Velocity uses `CharStats.RunVelocity` (9) for players or `MonStats.wRun` for monsters;
    //   Duriel (`hcIdx=211`) uses range 15 vs 7, monster max path clamped to 30 subtiles.
    const targetUnit = resolveExplicitTargetUnit0x6FB55F70(this, unit)
    if (
      unit.unitType === 'player' &&
      targetUnit &&
      !isUnitDead0x6FB55440(targetUnit) &&
      (targetUnit.x !== 0 || targetUnit.y !== 0)
    ) {
      const targetSizeX =
        targetUnit.unitType === 'monster' ? getMonsterSizeXByHcIdx(targetUnit.classId) : 2
      const rangeAdder =
        isSelf && typeof this.getSelfWeaponRangeAdder === 'function' ? this.getSelfWeaponRangeAdder() : 0
      const collisionFn =
        this._collisionChecker !== null || this._blockedSubTiles?.size > 0
          ? (x: number, y: number) => this.isSubTileBlocked(x, y)
          : null
      const inMelee = isInMeleeRange113c(
        unit.x,
        unit.y,
        2,
        targetUnit.x,
        targetUnit.y,
        targetSizeX,
        rangeAdder,
        false,
        collisionFn,
        targetUnit.unitType === 'monster' ? targetUnit.classId : undefined,
      )
      if (inMelee) {
        isChargeInPlace = true
        chargeFallbackTarget = targetUnit
      }
    }
    if (!isChargeInPlace) {
      if (targetUnit && !isUnitDead0x6FB55440(targetUnit) && !targetUnit.states.has(54)) {
        chargeTargetType = unitTypeToId(targetUnit.unitType)
        chargeTargetId = targetUnit.id
      } else {
        // 0x6FADC040: state 54 (UNINTERRUPTABLE) or absent target stores sentinel (6, 0).
        chargeTargetType = 6
        chargeTargetId = 0
      }
      if (unit.unitType === 'monster') {
        const ddx = chargeEffTargetX - unit.x
        const ddy = chargeEffTargetY - unit.y
        const rawDist = Math.hypot(ddx, ddy)
        // 0x6FADC120..0x6FADC150: monster max charge path = 30 subtiles (#10168); Duriel (211) min range 15 vs 7.
        if (rawDist > 30) {
          chargeEffTargetX = unit.x + (ddx / rawDist) * 30
          chargeEffTargetY = unit.y + (ddy / rawDist) * 30
        }
      }
      if (spawnVisuals) {
        if (unit.unitType === 'player') {
          const doSnd = getSkillSoundEntry113c(skillId)?.dosound ?? 0
          if (doSnd > 0) {
            this.pushSoundRequest({
              soundId: doSnd,
              skillId,
              unitId: unit.id,
              unit: { unitType: unit.unitType, id: unit.id, x: unit.x, y: unit.y, ...(isSelf ? { isLocalPlayer: true } : {}) },
              x: unit.x,
              y: unit.y,
              local: isSelf,
            })
          }
        } else {
          const monSoundRow = resolveUnitMonSoundRow113c(unit)
          const skillSnd = monSoundRow?.skill1 ?? 0
          if (skillSnd > 0 && !isUnshippedMonsterSoundId113c(skillSnd)) {
            this.pushSoundRequest({
              soundId: skillSnd,
              skillId,
              unitId: unit.id,
              unit: { unitType: 'monster', id: unit.id, x: unit.x, y: unit.y },
              x: unit.x,
              y: unit.y,
              local: false,
            })
          }
        }
      }
    }
  }

  let wwStepSpeed: number | undefined
  if (skillId === 151) {
    // 0x6FB77480..0x6FB774BE: CharStats.WalkVelocity (6 -> 0.375 sub-tiles/tick base for all players)
    // or MonStats.Velocity (e.g. 10 -> 0.625 for Talic) scaled by stat 67 velocityPercent.
    const stat67 = unit.velocityPercent ?? (isSelf ? this._self.velocityPercent : 0) ?? 0
    const monRow = unit.unitType === 'monster' ? MONSTATS_113C_ROWS[unit.classId] : undefined
    const baseWalk =
      unit.unitType === 'monster'
        ? Math.max(1, monRow?.velocity || 6)
        : 6
    wwStepSpeed = Math.max(0.0625, (baseWalk * Math.max(25, 100 + stat67)) / 100 / 16)
  }

  if (isChargeInPlace) {
    // 1.13c CltSt[25] 0x6FADBFEA -> 0x6FB53040: queue Attack (skillId=0) in-place Attack1.
    queueMeleeAttackFallback0x6FB53040(this, unit, chargeFallbackTarget, now)
    return
  } else if (skillId === 107 || skillId === 352 || skillId === 132 || skillId === 143 || skillId === 151) {
    let dist = Math.hypot(chargeEffTargetX - unit.x, chargeEffTargetY - unit.y)
    if (skillId === 151 && movementCltStRes?.waypoints && movementCltStRes.waypoints.length > 0) {
      let pathLen = 0
      let px = unit.x
      let py = unit.y
      for (const wp of movementCltStRes.waypoints) {
        pathLen += Math.hypot(wp.x - px, wp.y - py)
        px = wp.x
        py = wp.y
      }
      dist = pathLen
    }
    if (skillId === 132 || skillId === 143) {
      const octDist = Math.max(1, d2OctagonalDistance0x6FDCF5E0(unit.x, unit.y, chargeEffTargetX, chargeEffTargetY))
      const runVel = resolveLeapRunVelocity0x6FB75F82(unit) ?? 9
      leapParams = computeLeapTrajectoryParams113c(octDist, runVel > 0 ? runVel : 1)
    } else if (skillId === 107 || skillId === 352) {
      const stat67 = unit.velocityPercent ?? (isSelf ? this._self.velocityPercent : 0) ?? 0
      const monRow = unit.unitType === 'monster' ? MONSTATS_113C_ROWS[unit.classId] : undefined
      const baseRun =
        unit.unitType === 'monster'
          ? Math.max(1, monRow?.run || monRow?.velocity || 9)
          : 9
      chargeParams = computeChargeVelocity113c(stat67, baseRun)
      unit.usedSkillFlags = 0x1001
    }
    const stepSpeed =
      skillId === 151
        ? (wwStepSpeed ?? 0.375)
        : leapParams !== undefined
          ? leapParams.stepSpeed
          : chargeParams !== undefined
            ? chargeParams.stepSpeed
            : 1.125
    durationMs = Math.max(durationMs, Math.ceil(dist / stepSpeed) * 40 + 80)
    frames = Math.max(frames, Math.ceil(durationMs / 40))
    unit.states.add(18)
    if (skillId === 151) {
      unit.states.add(174)
    }
    if (isSelf) {
      this._self.states.add(18)
      if (skillId === 151) {
        this._self.states.add(174)
      }
    }
  }

  const castState: UnitCastState = {
    skillId,
    skillLevel: Math.max(0, skillLevel),
    targetX: chargeEffTargetX,
    targetY: chargeEffTargetY,
    ...(unit.targetUnit !== undefined ? { targetUnit: unit.targetUnit } : {}),
    mode,
    startedAtMs: now,
    untilMs: now + durationMs,
    castOverlayToken,
    durationMs,
    elapsedMs: 0,
    stepSpeed256,
    frames,
    baseSpeed,
    effRate,
    ...(chargeParams !== undefined
      ? {
          chargeStepSpeed: chargeParams.stepSpeed,
          chargeVelocity: chargeParams.dwVelocity,
          chargeDashEndFrame: Math.max(1, Math.min(4, Math.floor(frames / 2))),
          chargeTotalFrames: frames,
          chargeFailsafeUntilTick: this.frameCount + 50,
          chargeTargetType,
          chargeTargetId,
          skillParam3: 0,
          // 0x6FADC066..0x6FADC0B5 -> D2Common.#11031 (SKILLS_SetParam4): 15 for Duriel (hcIdx=211), else 7.
          skillParam4: unit.unitType === 'monster' && unit.classId === 211 ? 15 : 7,
          dwFrame: 0,
          dwFrameRemain: frames << 8,
        }
      : {}),
    ...(movementCltStRes !== undefined
      ? {
          skillParam1: movementCltStRes.params.param1,
          skillParam2: movementCltStRes.params.param2,
          ...(movementCltStRes.params.param3 !== undefined ? { skillParam3: movementCltStRes.params.param3 } : {}),
          ...(movementCltStRes.params.param4 !== undefined ? { skillParam4: movementCltStRes.params.param4 } : {}),
          movementDestLocked: true,
          ...(movementCltStRes.waypoints !== undefined
            ? {
                whirlwindPathPoints: movementCltStRes.waypoints,
                whirlwindPathIdx: 0,
              }
            : {}),
          // 0x6FB53220: 50-tick (0x32) failsafe timer (callback 0x6FB53160).
          chargeFailsafeUntilTick: this.frameCount + 50,
        }
      : {}),
    ...(skillId === 151
      ? {
          whirlwindBaseDir64: unit.direction,
          chargeStepSpeed: wwStepSpeed ?? 0.375,
        }
      : {}),
    ...(leapParams !== undefined
      ? {
          leapStartX: unit.x,
          leapStartY: unit.y,
          leapTotalDist: Math.hypot(targetX - unit.x, targetY - unit.y),
          leapSizeIdx: leapParams.sizeIdx,
          leapVelMag: leapParams.velMag,
          leapPeakZ: leapParams.peakZ,
          leapTotalTicks: leapParams.totalTicks,
          leapTick: 0,
          leapPosZ: 0,
          leapVelZ: leapParams.initialVelZ,
          leapAccelZ: leapParams.accelZ,
          leapPhaseFlags: 0x80,
          ...(unit.targetUnit !== undefined
            ? {
                chargeTargetType: unitTypeToId(unit.targetUnit.unitType),
                chargeTargetId: unit.targetUnit.id,
              }
            : {}),
        }
      : {}),
  }
  if (leapParams !== undefined) {
    unit.altitude = 0
  }
  if (skillId === 230) {
    // 1.13c CltDo[24]: continuous channeling emits 1 missile per tick in stepDiscreteSimulationTick.
    castState.missileSpawned = true
  } else if (skillId === 198) {
    // 1.13c SkillCltStFunc[41] (0x6FB066E0) + CltDo[59] (#198 DiabRun @ 0x6FB06790):
    // frame 5 launch, frame 13 loop -> 6, arrival -> 14; usedSkillFlags cleared to 0 in CltSt[41].
    castState.dwFrame = 0
    castState.dwFrameRemain = Math.max(16, frames) << 8
    castState.diabRunPhase = 0
    castState.durationMs = Math.max(castState.durationMs ?? 0, 2400)
    castState.untilMs = now + castState.durationMs
  } else if (skillId === 216) {
    // 1.13c SkillCltDoFunc[64] (#216 QueenDeath @ 0x6FB07860): MonSeq seq_queendeath death convulsion machine.
    castState.dwSeqFrame = 0
    castState.dwFrame = 0
    castState.dwFrameRemain = SEQ_QUEENDEATH_FRAMES_113C.length << 8
    castState.queenDeathConvulsions = 0
    castState.durationMs = Math.max(castState.durationMs ?? 0, 8000)
    castState.untilMs = now + castState.durationMs
  } else if (skillId === 311) {
    // 1.13c SkillCltStFunc[52] (#311 mon inferno sentry @ 0x6FB74370):
    // calc2 = par1 (15) + skill('Wake of Fire Sentry' #262).blvl (clamped >= 1); saves expiryTick into Param1 & sets STATE_INFERNO (12).
    const wofBlvl = resolveOwnerBaseSkillLevel113c(this, unit, 262)
    const dur = Math.max(1, 15 + wofBlvl)
    const expiryTick = this.frameCount + dur
    castState.skillParam1 = expiryTick
    castState.missileSpawned = true
    castState.durationMs = Math.max(castState.durationMs ?? 0, (dur + 1) * 40)
    castState.untilMs = now + castState.durationMs
    unit.infernoStateUntilTick = expiryTick
    unit.states.add(12)
  }
  unit.castState = castState
  unit.animStartedAtMs = now
  unit.modeStartedAtMs = now
  unit.modeUntilMs = now + durationMs
  unit.modeDurationMs = durationMs
  unit.modeElapsedMs = 0
  unit.animStepSpeed256 = stepSpeed256
  unit.animEffRate = effRate
  if (isSelf) {
    this._self.castState = castState
  }

  // 1.13c SkillCltStFuncs: initialize multi-swing (#30 Fend, #106 Zeal, #248 Fury, #255 Dragon Talon) and #26 Strafe.
  if (skillId === 30 || skillId === 106 || skillId === 248 || skillId === 255) {
    initMultiSwingStart113c(this, unit, skillId, skillLevel)
  } else if (skillId === 26) {
    initStrafeStart0x6FAC5500(this, unit, skillLevel)
  }

  // 1.13c SKILLS_ClientStart 0x6FB52037..0x6FB52071:
  // When CltStFunc returns 0, unconditionally clear usedSkill/castState and revert player/monster mode
  // to NU/TN so the Do action frame NEVER executes; also skip stsound/castoverlay/cast-light when stSuccessOnly=1.
  const preCltStX = unit.x
  const preCltStY = unit.y
  const stOk = preValidatedCltSt
    ? true
    : cltStSucceeds113c(
        this,
        unit,
        skillId,
        targetX,
        targetY,
        prevCastSkillId,
        prevUsedSkillFlags,
        Math.max(0, skillLevel),
      )
  const stRow = getSkillClientRow113c(skillId)
  // 1.13c CltSt[32] (0x6FB0724C..0x6FB072B8, #161 MagottUp): spawns sand/dirt pile at the pre-relocation
  // position before returning (even when #10509 fails to find a free tile).
  if (stRow?.cltStFunc === 32 && spawnVisuals) {
    spawnMagottUpPile0x6FB0724C(this, unit, preCltStX, preCltStY, skillLevel)
    ;(castState as any).cltSt32Spawned = true
  }
  if (!stOk) {
    castState.cltStFailed = true
    unit.castState = undefined
    unit.activeSeqMode = undefined
    unit.usedSkillFlags = 0
    unit.states.remove(18)
    if (skillId === 151) unit.states.remove(174)
    if (isSelf) {
      this._self.castState = undefined
      this._self.states.delete(18)
      if (skillId === 151) this._self.states.delete(174)
    }
    const neutralMode = unit.unitType === 'player' && isTownLevel(this.areaId) ? 5 : 1
    unit.mode = neutralMode
    if (unit.unitType === 'monster') {
      const npcUnit = this.npcMotion.getUnit(unit.id)
      if (npcUnit) this.npcMotion.changeAnimMode0x6FADA6C0(npcUnit, 1, true)
    }
    if (stRow?.stSuccessOnly) {
      return
    }
    // D2Client.dll 0x6FB52061..0x6FB520DB: when stsuccessonly == 0 (e.g. #26 Strafe out of ammo),
    // CltSt failure clears castState & reverts to neutral (skipping CltDo), then falls through to play
    // stsound and attach castoverlay.
    if (spawnVisuals) {
      this.emitSkillCastSound({
        skillId,
        ...(unit.unitType === 'player'
          ? { charclass: (isSelf ? this._self.charClass : unit.classId) ?? unit.classId }
          : {}),
        x: unit.x,
        y: unit.y,
        unitId: unit.id,
        unitType: unit.unitType,
        local: isSelf,
        itemOrigin,
      })
      const castOverlayName =
        itemOrigin && stRow && stRow.itemCastOverlay !== '' ? stRow.itemCastOverlay : castOverlayToken
      if (castOverlayName) {
        const castTok = castOverlayName.trim().toLowerCase()
        if (!unit.overlays.some((o) => o.token === castTok)) {
          this.attachUnitOverlay(unit, castOverlayName, false)
        }
      }
    }
    return
  }
  // 1.13c CltSt[24] (0x6FB78620, #95 Revive): spawn revive{small,medium,large} at CAST START (not Do!).
  if (stRow?.cltStFunc === 24 && spawnVisuals) {
    const corpse = resolveCorpseForCltSt113c(this, unit, targetX, targetY)
    if (corpse && isValidReviveCorpse0x6FB784A0(corpse)) {
      spawnReviveMissile0x6FB78620(this, unit, corpse, skillLevel)
    }
  }
  if (itemOrigin && unit.castState) (unit.castState as any).itemOrigin = true
  // 1.13c CltSt[15] (0x6FB240F0: #41 Inferno, #230 Arctic Blast) & CltSt[8] (0x6FAF0DE0: #266 Blade Fury):
  // Always update STATE_INFERNO (12), dwFrame/dwFrameRemain, and infernoStateUntilTick even on expired
  // self-echo casts (spawnVisuals = false), gating only prgoverlay & prgsound on spawnVisuals.
  if (stRow && (stRow.cltStFunc === 15 || stRow.cltStFunc === 8)) {
    refreshChannelCltSt15Or8_113c(this, unit, castState, skillId, isSelf, spawnVisuals)
  }
  if (spawnVisuals && (stOk || !stRow?.stSuccessOnly)) {
    this.emitSkillCastSound({
      skillId,
      ...(unit.unitType === 'player'
        ? { charclass: (isSelf ? this._self.charClass : unit.classId) ?? unit.classId }
        : {}),
      x: unit.x,
      y: unit.y,
      unitId: unit.id,
      unitType: unit.unitType,
      local: isSelf,
      itemOrigin,
    })
    // 0x6FB521A7: an item cast replaces castoverlay with ItemCastOverlay (+0x124) when that is set.
    const castOverlayName =
      itemOrigin && stRow && stRow.itemCastOverlay !== '' ? stRow.itemCastOverlay : castOverlayToken
    if (castOverlayName) {
      // 1.13c attaches exactly the skill's castoverlay — the extra 'light_cast_3'
      // companion attach was an invented token absent from Overlay.txt (Issue #955).
      // 0x6FB521CE -> 0x6FB19130: when the unit already carries that overlay (still playing) it is not attached again.
      const castTok = castOverlayName.trim().toLowerCase()
      if (!unit.overlays.some(o => o.token === castTok)) {
        this.attachUnitOverlay(unit, castOverlayName, false)
      }
    }
    const cltRow = getSkillClientRow113c(skillId)
    if (cltRow && cltRow.cltStFunc === 46 && cltRow.prgSound > 0) {
      // 1.13c CltSt46 Baal Taunt (0x6FB75008): non-positional prgsound (`PlaySound(prgsound, 0, 0, 0, 0)`).
      this.pushSoundRequest({ soundId: cltRow.prgSound, skillId, local: isSelf })
    }
    if (skillId === 52) {
      // #52 Enchant: Skills.txt TargetAlly=1, TargetPet=1, aurastate=enchant (16);
      // States.txt row 16 castoverlay=enchant (one-shot on target unit).
      const enchantTarget = resolveEnchantTargetUnit113c(this, unit, targetX, targetY)
      applyEnchantStateToTarget113c(this, enchantTarget, true)
    }
    if (CURSE_CLT_MISSILE_A[skillId] !== undefined || CURSE_SKILL_STATES[skillId] !== undefined) {
      // 1.13c SKILLS_CltSt18_Curse (0x6fb785c0): spawns Skills.txt cltmissilec (#147 cursecast) at caster
      // aimed toward (tx, ty) via 0x6FB515C0 -> 0x6FB60450 for all 13 CltSt18 curses.
      spawnCurseCastCltSt18_0x6FB785C0(this, unit, skillId, targetX, targetY, skillLevel)
      if (unit.castState) {
        ;(unit.castState as any).cltSt18Spawned = true
      }
    }
    const cltSt19MissileC = CLT_ST19_MISSILE_C_113C[skillId]
    if (cltSt19MissileC !== undefined) {
      // 1.13c SkillCltStFunc[19] (0x6FB78F50 -> 0x6FB78980): spawns cltmissilec (#218 bonecast) at
      // 2-subtile forward offset facing target on cast start.
      spawnBoneCastOffset0x6FB78980(this, unit, skillId, targetX, targetY, skillLevel)
      if (unit.castState) {
        ;(unit.castState as any).cltSt19Spawned = true
      }
    }
    if (skillId === 213) {
      // 1.13c SkillCltStFunc[44] (0x6FB07540, Skills.txt #213 HellMeteor, Issue #1172):
      // Spawns hellmeteordown + hellmeteorball at target and hellmeteorup + hellmeteorball + hellmeteorlaunch2 + hellmeteorlaunch1 at caster on cast start.
      spawnHellMeteorCltSt44_113c(this, unit, targetX, targetY, skillLevel)
      if (unit.castState) {
        ;(unit.castState as any).cltSt44Spawned = true
      }
    }
    const cltSt48MissileA = CLT_DO73_74_TELEPORT_113C[skillId]?.cltMissileA
    if (cltSt48MissileA !== undefined) {
      // 1.13c SkillCltStFunc[48] (0x6FB74550, #330 Imp Teleport / #331 Baal Clone Teleport, Issues #1190, #1191):
      // Spawns cltmissilea stationary at the caster's origin on cast start.
      const originM = this.spawnMissileByKey(cltSt48MissileA, unit.x, unit.y, unit.x, unit.y, {
        ownerType: unit.unitType,
        ownerId: unit.id,
        sourceSkillId: skillId,
        skillLevel: Math.max(1, skillLevel),
      })
      originM.vx = 0
      originM.vy = 0
      if (unit.castState) {
        ;(unit.castState as any).cltSt48Spawned = true
      }
    }
    if (skillId === 68) {
      // #68 Bone Armor (state 14, nooverlays=1): StateSetFunc[6] 0x6FB23230 owns the bonearmor_cast →
      // bonearmor_front/back chain and the 1..3 phase-offset bone pairs (stats 132/133 via 0xA8).
      unit.states.add(14)
      if (isSelf) this._self.states.add(14)
      syncBoneArmorOverlays113c(unit, () => this._nextOverlayId++)
    }
    if (skillId === 40 || skillId === 50 || skillId === 60) {
      // 1.13c Cold Armors are strictly mutually exclusive: clear existing cold armor states (10, 88, 20)
      unit.states.remove(10)
      unit.states.remove(88)
      unit.states.remove(20)
      unit.overlays = unit.overlays.filter(
        (o) =>
          o.token !== 'frozenarmor' &&
          o.token !== 'shiverarmor' &&
          o.token !== 'chillarmor' &&
          o.token !== 'chillingarmor',
      )
      if (isSelf) {
        this._self.states.delete(10)
        this._self.states.delete(88)
        this._self.states.delete(20)
      }
    }
    if (PALADIN_AURA_SKILL_STATES[skillId] !== undefined) {
      // 1.13c Paladin Auras are strictly mutually exclusive: clear existing 20 aura states & overlays
      this.removePaladinAuraStatesAndOverlays(unit, isSelf)
      if (skillId === 100) this.attachUnitOverlay(unit, 'cast_resistfire', false)
      if (skillId === 105) this.attachUnitOverlay(unit, 'cast_resistcold', false)
      if (skillId === 110) this.attachUnitOverlay(unit, 'cast_resistlight', false)
      if (skillId === 125) this.attachUnitOverlay(unit, 'cast_resistall', false)
    }
    const morphRow = getSkillClientRow113c(skillId)
    if (morphRow?.cltStFunc === 45) {
      // 1.13c SkillCltStFunc[45] 0x6FB79420 (#223 Werewolf, #228 Werebear, #350 Delerium Change): picks Skills.txt
      // cltoverlayb (+0x112) when STATES_CheckState(unit, aurastate) (0x6FABC1FC), else cltoverlaya (+0x110), and
      // attaches it (0x6FB1B300). It returns 0 without an overlay when cltoverlaya is empty (#350) and never writes a
      // state: the morph state comes from the server (S2C 0xA8 / 0xA9).
      if (morphRow.cltOverlayA !== '') {
        const inForm = morphRow.auraState >= 0 && unit.states.has(morphRow.auraState)
        const tok = inForm && morphRow.cltOverlayB !== '' ? morphRow.cltOverlayB : morphRow.cltOverlayA
        this.attachUnitOverlay(unit, tok, false)
      }
    } else if (skillId === 235) {
      // Cyclone Armor (state 151): StateSetFunc[8] 0x6FB23000 draws staged cyclonearmor1front..3front via state 151 (#1081)
      unit.states.add(151)
      if (isSelf) this._self.states.add(151)
    } else if (skillId === 249) {
      // Armageddon (state 145): 250 + Fissure*50 frame meteor storm timer
      unit.states.add(145)
      if (isSelf) this._self.states.add(145)
      const syn234 = Math.max(0, (isSelf ? this._self.skills.get(234) : undefined) ?? unit.stats.get(234) ?? 0)
      unit.armageddonSkillLevel = Math.max(1, skillLevel)
      ;(unit as any).armageddonSkillId = 249
      unit.armageddonUntilTick = this.frameCount + 250 + syn234 * 50
    } else if (skillId === 349) {
      // Diablogeddon (state 145, Issue #1197): auralencalc = ln12 (1000 + (slvl - 1) * 50)
      const slvl = Math.max(1, skillLevel)
      unit.states.add(145)
      if (isSelf) this._self.states.add(145)
      unit.armageddonSkillLevel = slvl
      ;(unit as any).armageddonSkillId = 349
      unit.armageddonUntilTick = this.frameCount + 1000 + (slvl - 1) * 50
    } else if (skillId === 250) {
      // Hurricane (state 144): 250 + CycloneArmor*50 frame cold vortex timer
      unit.states.add(144)
      if (isSelf) this._self.states.add(144)
      const syn235 = Math.max(0, (isSelf ? this._self.skills.get(235) : undefined) ?? unit.stats.get(235) ?? 0)
      unit.hurricaneSkillLevel = Math.max(1, skillLevel)
      unit.hurricaneUntilTick = this.frameCount + 250 + syn235 * 50
    }

    // Assassin Self-Buffs & Shadow Disciplines
    if (skillId === 258) {
      // Burst of Speed (state 157) removes Fade (state 159); one-shot cast overlay 'quickness' (loop: false)
      unit.states.remove(159)
      if (isSelf) this._self.states.delete(159)
      unit.overlays = unit.overlays.filter(o => o.token !== 'fade')
      unit.states.add(157)
      if (isSelf) this._self.states.add(157)
      this.attachUnitOverlay(unit, 'quickness', false)
    } else if (skillId === 267) {
      // Fade (state 159 translucent render) removes Burst of Speed (state 157); state 159 draws 'fade' via STATE_OVERLAYS[159]
      unit.states.remove(157)
      if (isSelf) this._self.states.delete(157)
      unit.overlays = unit.overlays.filter(o => o.token !== 'quickness' && o.token !== 'fade')
      unit.states.add(159)
      if (isSelf) this._self.states.add(159)
    } else if (skillId === 277) {
      // Blade Shield (state 158): Skills.txt cltmissilea is empty; renders strictly via the persistent
      // 'bladeshield' state overlay (States.txt #158 has no setfunc/remfunc).
      unit.states.add(158)
      if (isSelf) this._self.states.add(158)
      this.attachUnitOverlay(unit, 'bladeshield', true)
    } else if (skillId === 278) {
      // Venom (state 31 'venomclaws' only; remove bogus state 178 'antidote')
      unit.states.remove(178)
      unit.states.add(31)
      if (isSelf) {
        this._self.states.delete(178)
        this._self.states.add(31)
      }
      this.attachUnitOverlay(unit, 'venomclaws', false)
    } else if (skillId === 264) {
      // Cloak of Shadows (#264): caster gets aurastate=cloak_of_shadows (153, no overlay, setfunc 2);
      // monsters in 30 sub-tiles get auratargetstate=cloaked (156, overlay1='cloaked' via STATE_OVERLAYS[156], #1084).
      unit.states.add(153)
      if (isSelf) this._self.states.add(153)
      for (const m of this._monsters.values()) {
        if (
          !m.dead &&
          !this.isFriendlyOrNonHostileMonster(m) &&
          canMonsterClassBeCursed113c(m.classId) &&
          Math.hypot(m.x - unit.x, m.y - unit.y) <= 30
        ) {
          m.states.add(156)
        }
      }
    }

    // Martial Arts Charge-Up skills (1.13c States.txt pgsvoverlay -> Overlay.txt progressive_*_1..3)
    // Each sets only its Skills.txt aurastate (States.txt progressive_* 122..127). States 147..152 are the Druid
    // barbs / wolverine / oaksage / vine_beast / cyclonearmor / clawmastery rows and are never touched (#1049).
    const chargeSkillMap: Record<number, { state: number; prefix: string }> = {
      254: { state: 122, prefix: 'progressive_damage_' },
      265: { state: 123, prefix: 'progressive_steal_' },
      280: { state: 124, prefix: 'progressive_other_' },
      259: { state: 125, prefix: 'progressive_fire_' },
      274: { state: 126, prefix: 'progressive_cold_' },
      269: { state: 127, prefix: 'progressive_lightning_' },
    }
    if (chargeSkillMap[skillId]) {
      const { state, prefix } = chargeSkillMap[skillId]
      if (!(unit as any).chargeCounts) (unit as any).chargeCounts = new Map<number, number>()
      // 1.13c Martial Arts Charge-Up skills (SrvDo032..035): charges only increment on a successful melee hit!
      // A missed swing leaves chargeCounts and progressive overlays/states unchanged.
      const explicitHit = (unit as any).lastAttackHit
      const explicitMiss = (unit as any).lastAttackMissed === true || explicitHit === false
      let didHit = false
      if (!explicitMiss) {
        if (explicitHit === true) {
          didHit = true
        } else if (this._monsters.size > 0) {
          for (const m of this._monsters.values()) {
            if (m.dead || m.mode === 0 || m.mode === 12 || m.lifePct <= 0) continue
            if (this.isFriendlyOrNonHostileMonster(m)) continue
            if ((m as any).lastHitResult === 'miss' || (m as any).missed === true) continue
            if (
              Math.hypot(m.x - targetX, m.y - targetY) <= 4 &&
              Math.hypot(m.x - unit.x, m.y - unit.y) <= 12
            ) {
              didHit = true
              break
            }
          }
        } else {
          // Synthetic unit test context with no monster registry populated: require target within melee reach
          didHit = Math.hypot(targetX - unit.x, targetY - unit.y) <= 12
        }
      }
      if (didHit) {
        const currentCharges = (unit as any).chargeCounts.get(skillId) ?? 0
        const nextCharge = Math.min(3, currentCharges + 1)
        ;(unit as any).chargeCounts.set(skillId, nextCharge)
        unit.states.add(state)
        if (isSelf) {
          this._self.states.add(state)
        }
        unit.overlays = unit.overlays.filter((o) => !o.token.startsWith(prefix))
        this.attachUnitOverlay(unit, `${prefix}${nextCharge}`, true)
        if (skillId === 254) {
          unit.overlays = unit.overlays.filter((o) => !o.token.startsWith('tigerstrike'))
          this.attachUnitOverlay(unit, `tigerstrike${nextCharge}`, true)
        }
        if (skillId === 265) {
          unit.overlays = unit.overlays.filter((o) => !o.token.startsWith('cobrastrike'))
          this.attachUnitOverlay(unit, `cobrastrike${nextCharge}`, true)
        }
      }
    }

    // Martial Arts Finishing moves (Normal Attack 0, Dragon Talon 255, Dragon Claw 260, Dragon Tail 270, Dragon Flight 275):
    // Progressive charge releases & state removal happen strictly on server S2C 0xA3 (0x6FB52950) and S2C 0xA9,
    // never speculatively at finisher cast start (which caused phantom releases on miss and duplicate FX on hit).
    // Note: #270 Dragon Tail missile ('dragontail missile') spawns strictly in CltDo[7] (0x6FAF0910) on the Do action frame.
    if (skillId === 275) {
      // Dragon Flight (Skills.txt #275: tgtoverlay = 'dragonflight' attached to kick target; caster position is server-authoritative)
      let bestTarget: ClientUnit | undefined
      let bestDist = 4
      for (const m of this._monsters.values()) {
        if (m.dead || this.isFriendlyOrNonHostileMonster(m)) continue
        const d = Math.hypot(m.x - targetX, m.y - targetY)
        if (d <= bestDist) {
          bestDist = d
          bestTarget = m
        }
      }
      if (bestTarget) {
        this.attachUnitOverlay(bestTarget, 'dragonflight', false)
      }
    }

    const buffStateId = SELF_BUFF_SKILL_STATES[skillId]
    if (
      buffStateId !== undefined &&
      skillId !== 223 &&
      skillId !== 228 &&
      skillId !== 258 &&
      skillId !== 267 &&
      skillId !== 314
    ) {
      const wasBuffStateSet = unit.states.has(buffStateId)
      unit.states.add(buffStateId)
      if (isSelf) {
        this._self.states.add(buffStateId)
      }
      if (!wasBuffStateSet) {
        playStateCastOverlay113c(this, unit, buffStateId)
      }
    }
    const effectiveLevel =
      unit.unitType === 'player' && (unit.id === this.selfId || this.selfId === 0)
        ? Math.max(0, this._self.skills.get(skillId) ?? skillLevel)
        : Math.max(0, skillLevel)
    // 1.13c D2Client spawns cltmissilea on the cast animation's ACTION FRAME
    // (AnimData.d2 frame event), not at cast start — otherwise the projectile
    // visibly leaves while the actor is still winding up (Issue #905 feedback:
    // knife/fireball flying out before the character's motion).
    const actionFrameDelayMs = this.resolveCastActionFrameDelayMs(
      unit,
      mode,
      skillId,
      animModes.seqNum,
      stepSpeed256,
      durationMs,
    )
    if (actionFrameDelayMs > 0) {
      const firstDelayMs =
        skillId === 140 || skillId === 133 || skillId === 147
          ? Math.max(40, Math.round((3 / 12) * durationMs))
          : actionFrameDelayMs
      castState.missileFireDelayMs = firstDelayMs
      castState.missileSkillLevel = effectiveLevel
      castState.missileSpawned = false
      if (skillId === 140 || skillId === 133 || skillId === 147) {
        castState.secondMissileFireDelayMs = Math.max(
          firstDelayMs + 40,
          Math.round((8 / 12) * durationMs),
        )
        castState.secondMissileSpawned = false
      }
    } else {
      // 1.13c SKILLS_ClientDo (0x6FB52E4B..0x6FB52E55): gate Do keyframe sound strictly on Do return value.
      const doOk = this.spawnMissilesForSkill(unit, skillId, targetX, targetY, effectiveLevel)
      castState.missileSpawned = true
      if (doOk !== false) {
        this.emitSkillKeyframeSound({
          skillId,
          flag: 1,
          x: unit.x,
          y: unit.y,
          unitId: unit.id,
          unitType: unit.unitType,
          local: isSelf,
        })
      }
    }
    if (getSkillClientRow113c(skillId)?.cltDoFunc === 16) {
      advanceCltDo16JabSeqEvents0x6FAC4F40(this, unit, 0)
    }
  }
}

/**
 * 1.13c melee target resolution (`Skills.txt` `#14`, `#24`, `#139`, `#144`, Issue #1222):
 * Prefers the caster's explicit `targetUnit` if it is a living hostile monster, and otherwise searches
 * near `(targetX, targetY)` excluding the caster (`m.id === caster.id`) and all friendly/allied monsters
 * (`world.isFriendlyOrNonHostileMonster(m)`). Never measures distance from `caster.x/y` (which would pick
 * the caster itself at `d = 0` or an adjacent ally).
 */
export function findHostileMeleeTargetMonster113c(
  world: ClientWorldInternal,
  caster: ClientUnit,
  targetX: number,
  targetY: number,
  maxDist = 4,
): ClientUnit | undefined {
  if (caster.targetUnit !== undefined) {
    const explicit =
      world.getUnit(caster.targetUnit.unitType as any, caster.targetUnit.id) ??
      (caster.targetUnit.unitType === 'monster' || (caster.targetUnit.unitType as unknown) === 1
        ? world._monsters.get(caster.targetUnit.id)
        : undefined)
    if (
      explicit &&
      explicit.unitType === 'monster' &&
      !explicit.dead &&
      explicit.id !== caster.id &&
      !world.isFriendlyOrNonHostileMonster(explicit) &&
      !isUnitTargetableCleared113c(
        explicit,
        world.npcMotion?.getUnit(explicit.id)?.dwFlags,
      ) &&
      Math.hypot(explicit.x - targetX, explicit.y - targetY) <= Math.max(maxDist, 12)
    ) {
      return explicit
    }
  }
  let bestTarget: ClientUnit | undefined
  let bestDist = maxDist
  for (const m of world._monsters.values()) {
    if (
      m.dead ||
      m.id === caster.id ||
      world.isFriendlyOrNonHostileMonster(m) ||
      isUnitTargetableCleared113c(m, world.npcMotion?.getUnit(m.id)?.dwFlags)
    ) {
      continue
    }
    const d = Math.hypot(m.x - targetX, m.y - targetY)
    if (d <= bestDist) {
      bestDist = d
      bestTarget = m
    }
  }
  return bestTarget
}

export function resolveSkillTargetUnit113c(
  world: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  targetX: number,
  targetY: number,
): ClientUnit | undefined {
  if (caster.targetUnit !== undefined) {
    // D2Client.dll 0x6FB55F70 -> 0x6FADA0B0: strict (unitType, id) lookup; clear stale targetUnit on miss.
    const explicit = world.getUnit(caster.targetUnit.unitType as any, caster.targetUnit.id)
    if (!explicit) {
      caster.targetUnit = undefined
      return undefined
    }
    if (!explicit.dead && explicit.unitType !== 'missile') {
      if (
        skillId === 179 ||
        (explicit !== caster &&
          explicit.id !== caster.id &&
          !(explicit.unitType === 'monster' && world.isFriendlyOrNonHostileMonster(explicit)))
      ) {
        return explicit
      }
    }
    return undefined
  }
  const candidates = new Set<ClientUnit>()
  for (const u of world._units.values()) {
    candidates.add(u)
  }
  for (const m of world._monsters.values()) {
    candidates.add(m)
  }
  if (skillId === 179) {
    // #179 ZakarumHeal (TargetAlly=1): prefer living ally/unit closest to (targetX, targetY)
    let bestTarget: ClientUnit | undefined
    let bestDist = 6.0
    for (const u of candidates) {
      if (u === caster || u.dead || u.unitType === 'missile') continue
      const d = Math.hypot(u.x - targetX, u.y - targetY)
      if (d <= bestDist) {
        bestDist = d
        bestTarget = u
      }
    }
    if (!bestTarget || bestDist > 1e-3) {
      const selfDist = Math.hypot(caster.x - targetX, caster.y - targetY)
      if (!caster.dead && selfDist < bestDist) {
        bestTarget = caster
      }
    }
    return bestTarget
  }
  return findHostileMeleeTargetMonster113c(world, caster, targetX, targetY, 4.0)
}

export function resolveEnchantTargetUnit113c(
  world: ClientWorldInternal,
  caster: ClientUnit,
  targetX: number,
  targetY: number,
): ClientUnit {
  const isAlliedEnchantCandidate = (u: ClientUnit): boolean => {
    if (u.dead) return false
    if (u.unitType === 'player') return true
    if (u.unitType === 'monster' && !u.isNpc) {
      return (
        isAlliedCombatMonster113c(world, u) ||
        (world._merc !== null && u.id === world._merc.mercId) ||
        world._pets.has(u.id) ||
        u.ownerType === 'player'
      )
    }
    return false
  }
  if (caster.targetUnit !== undefined) {
    const explicit = world.getUnit(caster.targetUnit.unitType, caster.targetUnit.id)
    if (explicit && isAlliedEnchantCandidate(explicit)) {
      return explicit
    }
  }
  let bestTarget: ClientUnit = caster
  let bestDist = 6.0
  const distToCaster = Math.hypot(caster.x - targetX, caster.y - targetY)
  for (const u of world._units.values()) {
    if (u === caster || !isAlliedEnchantCandidate(u)) continue
    const d = Math.hypot(u.x - targetX, u.y - targetY)
    if (d <= bestDist && (d < distToCaster || distToCaster > 1e-3)) {
      bestDist = d
      bestTarget = u
    }
  }
  return bestTarget
}

export function applyEnchantStateToTarget113c(
  world: ClientWorldInternal,
  targetUnit: ClientUnit,
  spawnOverlay: boolean,
): void {
  const wasAlreadySet = targetUnit.states.has(ENCHANT_STATE_ID_113C)
  targetUnit.states.add(ENCHANT_STATE_ID_113C)
  const isSelf =
    targetUnit.unitType === 'player' &&
    (targetUnit.id === world.selfId || (world.selfId === 0 && targetUnit.id === 1))
  if (isSelf) {
    world._self.states.add(ENCHANT_STATE_ID_113C)
  }
  if (spawnOverlay && !wasAlreadySet) {
    playStateCastOverlay113c(world, targetUnit, ENCHANT_STATE_ID_113C)
  }
}

export function removePaladinAuraStatesAndOverlaysImpl(this: ClientWorldInternal, unit?: ClientUnit, isSelf = false): void {
  const auraOverlayTokens = new Set<string>()
  for (const s of ALL_PALADIN_AURA_STATES) {
    unit?.states.remove(s)
    if (isSelf) {
      this._self.states.delete(s)
    }
    const ovs = STATE_OVERLAYS[s]
    if (ovs) {
      const arr = Array.isArray(ovs) ? ovs : [ovs]
      for (const t of arr) {
        auraOverlayTokens.add(String(t).toLowerCase())
      }
    }
  }
  if (unit && auraOverlayTokens.size > 0) {
    unit.overlays = unit.overlays.filter(o => !auraOverlayTokens.has(o.token.toLowerCase()))
  }
}

export function syncSelfRightHandAuraStateImpl(this: ClientWorldInternal, skillId: number): void {
  const resolvedSelfId = this.selfId || (this.getUnit('player', 1) ? 1 : 0)
  const selfUnit = resolvedSelfId !== 0 ? this.getUnit('player', resolvedSelfId) : undefined
  const hadPaladinAura = ALL_PALADIN_AURA_STATES.some(
    s => this._self.states.has(s) || Boolean(selfUnit?.states.has(s)),
  )
  const nextAuraState = PALADIN_AURA_SKILL_STATES[skillId]
  if (hadPaladinAura || nextAuraState !== undefined) {
    this.removePaladinAuraStatesAndOverlays(selfUnit, true)
  }
  if ( nextAuraState !== undefined) {
    this._self.states.add(nextAuraState)
    if (selfUnit) {
      selfUnit.states.add(nextAuraState)
      if (skillId === 100) this.attachUnitOverlay(selfUnit, 'cast_resistfire', false)
      if (skillId === 105) this.attachUnitOverlay(selfUnit, 'cast_resistcold', false)
      if (skillId === 110) this.attachUnitOverlay(selfUnit, 'cast_resistlight', false)
      if (skillId === 125) this.attachUnitOverlay(selfUnit, 'cast_resistall', false)
    }
  }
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

export function spawnMartialArtsReleaseTierImpl(
  this: ClientWorldInternal,
  unit: ClientUnit,
  cSkill: number,
  tier: number,
  targetX: number,
  targetY: number,
  explicitTarget?: ClientUnit | null,
  skillLevel = 1,
): boolean {
  const slvl = Math.max(0, skillLevel)
  const target =
    explicitTarget === null
      ? undefined
      : (explicitTarget ?? resolveExplicitTargetUnit0x6FB55F70(this, unit))
  const cx = target ? target.x : targetX
  const cy = target ? target.y : targetY
  const own = { ownerType: unit.unitType, ownerId: unit.id, sourceSkillId: cSkill, skillLevel: slvl }
  const ownStationary = { ...own, missileCreateFlags: 1 }

  if (cSkill === 259) {
    const row = getSkillClientRow113c(259)
    if (tier === 2 && row && row.cltMissileB !== '') {
      for (const pt of computeCltDo09DiskScatter0x6FAF1100(this, cx, cy, row.params[0] ?? 4, unit.x, unit.y)) {
        const m = this.spawnMissileByKey(row.cltMissileB, pt.x, pt.y, pt.x, pt.y, ownStationary)
        m.vx = 0
        m.vy = 0
      }
      return true
    }
    if (tier === 3 && row && row.cltMissileC !== '') {
      for (const pt of computeCltDo09DiskScatter0x6FAF1100(this, cx, cy, row.params[1] ?? 4, unit.x, unit.y)) {
        const m = this.spawnMissileByKey(row.cltMissileC, pt.x, pt.y, pt.x, pt.y, ownStationary)
        m.vx = 0
        m.vy = 0
      }
      return true
    }
    return false
  } else if (cSkill === 269) {
    if (tier === 2) {
      // CltDo10 (0x6FAF07C0): strictly requires explicit target unit (#10392, returns false if NULL).
      if (!target) return false
      const cotNova = getMissileTxtData('clawsofthundernova')
      spawnCltDo25Ring113c(this, cotNova.name, target.x, target.y, missileTxtVelocity113c(cotNova, slvl), own)
      return true
    }
    if (tier === 3) {
      // CltDo11 (0x6FAF1690 -> 0x6FAF1000): strictly requires explicit target unit (#10392, returns false if NULL),
      // seeds from unit.initSeed, loops i=0..60 step 4 on 64-entry radius-30 table, pInitFunc=0x6FAF0130, #10637(1).
      if (!target) return false
      const localSeed: D2SeedStrc = { lo: 0, hi: 666 }
      SEED_InitLowSeed(localSeed, (unit.initSeed ?? unit.seed.lo) >>> 0)
      for (let i = 0; i < 64; i += 4) {
        const tx = target.x + MARTIAL_RING64_DX_113C[i]!
        const ty = target.y + MARTIAL_RING64_DY_113C[i]!
        const boltSeed = SEED_RollRandomNumber(localSeed) >>> 0
        const bolt = this.spawnMissileByKey('clawsofthunderbolt', target.x, target.y, tx, ty, {
          ...own,
          chargedBoltSeed: boltSeed,
        })
        bolt.cltCountdown = 1
      }
      return true
    }
    return false
  } else if (cSkill === 274) {
    const row = getSkillClientRow113c(274)
    if (tier === 2 && row && row.cltMissileB !== '') {
      for (const pt of computeCltDo09DiskScatter0x6FAF1100(this, cx, cy, row.params[0] ?? 6, unit.x, unit.y)) {
        const m = this.spawnMissileByKey(row.cltMissileB, pt.x, pt.y, pt.x, pt.y, ownStationary)
        m.vx = 0
        m.vy = 0
      }
      return true
    }
    if (tier === 3 && row && row.cltMissileC !== '') {
      for (const pt of computeCltDo09DiskScatter0x6FAF1100(this, cx, cy, row.params[1] ?? 3, unit.x, unit.y)) {
        const m = this.spawnMissileByKey(row.cltMissileC, pt.x, pt.y, pt.x, pt.y, ownStationary)
        m.vx = 0
        m.vy = 0
      }
      return true
    }
    return false
  } else if (cSkill === 280) {
    const row = getSkillClientRow113c(280)
    if (tier === 1) {
      // CltDo14 (0x6FAF0880 -> 0x6FB51540): enforces x != 0 && y != 0 && distSq(caster, target) <= 10000
      // before creating stationary (dwFlags = 1) cltmissilea ('royalstrikemeteorcenter' #564) with nSkillLevel = slvl;
      // returns 1 unconditionally even when 0x6FB51540 drops the spawn (0x6FAF08F6).
      if (!row || row.cltMissileA === '') return false
      if (checkStationarySpawnRange0x6FB51540(unit, cx, cy)) {
        const m = this.spawnMissileByKey(row.cltMissileA, cx, cy, cx, cy, ownStationary)
        m.vx = 0
        m.vy = 0
      }
      return true
    } else if (tier === 2) {
      // CltDo83 (0x6FAF15A0 -> 0x6FAF0F00): strictly requires explicit target unit, seeds from unit.initSeed,
      // loops i=0..60 step 10 (7 bolts) on 64-entry radius-30 table, pInitFunc=0x6FAF0200 sinuous path, #10637(7).
      if (!target) return false
      const localSeed: D2SeedStrc = { lo: 0, hi: 666 }
      SEED_InitLowSeed(localSeed, (unit.initSeed ?? unit.seed.lo) >>> 0)
      for (let i = 0; i < 64; i += 10) {
        const tx = target.x + MARTIAL_RING64_DX_113C[i]!
        const ty = target.y + MARTIAL_RING64_DY_113C[i]!
        const sinSeed = SEED_RollRandomNumber(localSeed) >>> 0
        const bolt = this.spawnMissileByKey('royalstrikechainlightning', target.x, target.y, tx, ty, {
          ...own,
          sinuousSeed: sinSeed,
        })
        bolt.cltCountdown = 7
      }
      return true
    } else if (tier === 3) {
      // CltDo15 (0x6FAF14F0 -> 0x6FAF0DF0): seeds localSeed from targetX (#10614), 16 'royalstrikechaosice',
      // dx/dy = RAND(40)-20 (dx=20 if both 0), #10637 = RAND32(localSeed), #10019 = (u16(dy)<<16)|u16(dx).
      const localSeed: D2SeedStrc = { lo: 0, hi: 666 }
      SEED_InitLowSeed(localSeed, Math.floor(cx) >>> 0)
      for (let i = 0; i < 16; i++) {
        let bdx = SEED_RollLimitedRandomNumber(localSeed, 40) - 20
        const bdy = SEED_RollLimitedRandomNumber(localSeed, 40) - 20
        if (bdx === 0 && bdy === 0) bdx = 20
        const bolt = this.spawnMissileByKey('royalstrikechaosice', cx, cy, cx + bdx, cy + bdy, own)
        bolt.cltCountdown = SEED_RollRandomNumber(localSeed) >>> 0
        bolt.cltCountdownY = ((bdy & 0xffff) << 16) | (bdx & 0xffff)
      }
      return true
    }
    return false
  }
  return false
}

function resolveCorpseForCltSt113c(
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

/**
 * Outcome of ALL `SkillCltStFunc` validation gates (`D2Client.dll 0x6FB51CF0`), covering all 13
 * `stsuccessonly=1` `Skills.txt` slots (`5, 17, 20, 21, 23, 24, 25, 26, 28, 29, 30, 31, 53`) plus `13` (Strafe ammo):
 * - `CltSt5`  (`0x6FAF09B0`, #253 Psychic Hammer, #275 Dragon Flight): explicit living target, non-town.
 * - `CltSt13` (`0x6FAC5500`, #26 Strafe): ammo verification via `0x6FB50A30`.
 * - `CltSt17` (`0x6FB23C10`, #62 Hydra): non-town, non-zero target coords, unblocked cell.
 * - `CltSt20` (`0x6FB78410`, #70/#80 Raise Skeleton / Mage): selectable dead monster corpse.
 * - `CltSt21` (`0x6FB78330`, #74/#83/#351 Corpse / Poison Explosion): selectable dead monster corpse.
 * - `CltSt23` (`0x6FB782A0`, #90 Iron Golem): ground metallic item target (`unitType === 'item'`).
 * - `CltSt24` (`0x6FB78620`, #95 Revive): `isValidReviveCorpse0x6FB784A0`.
 * - `CltSt25` (`0x6FADBF40`, #107/#352 Charge): active local-player re-entry guard.
 * - `CltSt26` (`0x6FB76400`, #131 Find Potion): selectable dead SOFT monster corpse (`MonStats2.SOFT`).
 * - `CltSt28` (`0x6FB76350`, #142 Find Item): selectable dead monster corpse (`CORPSESEL`, SOFT checked in Do[40]).
 * - `CltSt29/30/31` (`#132 Leap`, `#143 Leap Attack`, `#151 Whirlwind`): local `STATE_UNINTERRUPTABLE (54)` & active re-entry guard.
 * - `CltSt53` (`0x6FAC51B0`, #106 Zeal): valid skill row / non-town.
 */
export function cltStSucceeds113c(
  world: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  targetX?: number,
  targetY?: number,
  prevCastSkillId: number | undefined = caster.castState?.skillId,
  prevUsedSkillFlags: number = caster.usedSkillFlags ?? 0,
  skillLevel: number = caster.castState?.skillLevel ?? caster.skillLevel ?? 1,
): boolean {
  const row = getSkillClientRow113c(skillId)
  if (!row) return true
  const f = row.cltStFunc
  const isSelf = caster.unitType === 'player' && (caster.id === world.selfId || world.selfId === 0)

  if (f === 1) {
    // D2Client.dll 0x6FB50EA0 (#0 Attack): bow/xbow calls CheckAmmo (0x6FB50A30); melee rejects tpot (0x26).
    return checkPlayerAttackWeapon0x6FB50EA0(world, caster)
  }
  if (f === 2) {
    // D2Client.dll 0x6FB50E70 (#2 Throw & #4 Left Hand Throw): CheckAmmo (0x6FB50A30) + active weapon != NULL.
    return checkPlayerThrowStart0x6FB50E70(world, caster, skillId)
  }
  if (f === 7) {
    // D2Client.dll 0x6FAF01A0 (#264 Cloak of Shadows): rejects recast while Skills.txt aurastate (153) is active.
    const auraState = row.auraState
    if (auraState < 0 || auraState >= 185) return false
    return !caster.states.has(auraState)
  }
  if (f === 11 || f === 13) {
    // D2Client.dll 0x6FAC4F30 (CltSt[11], 19 bow/jav/throw skills) & 0x6FAC5500 (CltSt[13], #26 Strafe).
    return checkPlayerAmmo0x6FB50A30(world, caster, skillId)
  }
  if (f === 17 || f === 22) {
    // D2Client.dll 0x6FB23C10 (CltSt[17] #62 Hydra) & 0x6FB78510 (CltSt[22] #78 Bone Wall / #88 Bone Prison):
    // 1) pRoom = D2Common.#10331(caster); NULL -> 0;
    // 2) (x, y) = 0x6FB51340 (target unit / path target, facing point when either coordinate is 0);
    // 3) pTargetRoom = 0x6FAB1400(pRoom, x, y) — the caster's room or one of its near rooms; NULL -> 0;
    // 4) unless Skills.txt `InTown` (+0x05 bit 0) is set, a town target room (D2Common.#10057) -> 0.
    // A world that has received no S2C 0x07 room reveal carries no room partition at all; it is one room of
    // level `world.areaId` (the convention of CltSt[5] below and of filter bit 0x100 in 0x6FB51620).
    const coords = resolveSkillTargetCoordinates0x6FB51340(world, caster, targetX, targetY)
    let targetArea: number
    if (world._revealedRooms.size > 0) {
      const rooms = world.resolveNearRoom0x6FAB1400(caster.x, caster.y, coords.x, coords.y) as {
        readonly fromArea: number
        readonly targetArea: number
      }
      if (rooms.fromArea <= 0 || rooms.targetArea <= 0) return false
      targetArea = rooms.targetArea
    } else {
      targetArea = world.areaId
    }
    if (!isSkillAllowedInTown(skillId) && isTownLevel(targetArea)) return false
    return true
  }
  if (f === 25) {
    if (isSelf && prevCastSkillId === skillId && (prevUsedSkillFlags & 1) !== 0) {
      return false
    }
    return true
  }
  if (f === 29 || f === 30 || f === 31) {
    const res = runMovementSkillCltSt113c(
      world,
      caster,
      f,
      skillId,
      targetX,
      targetY,
      skillLevel,
      prevCastSkillId,
      prevUsedSkillFlags,
    )
    if (!res.ok) return false
    if (res.fallbackAttack) {
      return queueMeleeAttackFallback0x6FB53040(world, caster, res.target)
    }
    return true
  }
  if (f === 32) {
    // D2Client.dll 0x6FB07200 (CltSt[32], #161 MagottUp):
    // 1) D2Common.#10595 anim init; 2) dwFlags |= 0x0E; 3) pile missile (spawned in applySkillCastToUnitImpl);
    // 4) D2Common.#10589 size + #10509 free-tile search (mask 0x1c09, radius 50); 5) #10075 relocate;
    // 6) #10565(room, x, y, pattern=1, mask=0x1000).
    const npcUnit = caster.unitType === 'monster' ? world.npcMotion?.getUnit(caster.id) : undefined
    if (npcUnit) {
      world.npcMotion.initAnimStartFrame10595(npcUnit)
    }
    setUnitTargetFlags0x0E113c(world, caster, true)
    const ox = Math.floor(caster.x)
    const oy = Math.floor(caster.y)
    if (world._revealedRooms.size > 0 && world.resolveAreaFromRevealedRooms(ox, oy) <= 0) {
      return false
    }
    const unitSize =
      caster.unitType === 'monster'
        ? getMonsterSizeXByHcIdx(caster.classId)
        : caster.unitType === 'player'
          ? 2
          : caster.unitType === 'object'
            ? (caster.objectMeta?.sizeX ?? 1)
            : 1
    const isCellBlocked = (cx: number, cy: number): boolean =>
      world.isSubTileBlockedByMask113c(cx, cy, 0x1c09, ox, oy)
    const free = collisionGetFreeCoordinates(
      (cx, cy) => !isBlockedWithUnitSize(isCellBlocked, cx, cy, unitSize),
      ox,
      oy,
      50,
      1,
    )
    if (!free) return false
    const pathUnit =
      caster.unitType === 'monster'
        ? npcUnit
        : world.resolvePathUnitForNpcMotion?.(unitTypeToId(caster.unitType), caster.id)
    const pPath = pathUnit?.pDynamicPath
    if (!pathUnit || !pPath) return false
    const destRoom = world.npcMotion?.findOrCreateRoomAt(free.x, free.y, pPath.pRoom) ?? null
    if (!destRoom) return false
    if (D2Common_10231(pPath, pathUnit, destRoom, free.x, free.y) === 0) return false
    caster.x = free.x
    caster.y = free.y
    caster.targetX = free.x
    caster.targetY = free.y
    world.setSubTileCollisionPattern113c(free.x, free.y, 1, 0x1000, free.x, free.y)
    return true
  }
  if (f === 33) {
    // D2Client.dll 0x6FB06BB0 (CltSt[33], #162 MagottDown):
    // clears dwFlags &= ~0x0E and removes pattern-5 collision mask 0x1000 at caster position (#11073).
    setUnitTargetFlags0x0E113c(world, caster, false)
    const cx = Math.floor(caster.x)
    const cy = Math.floor(caster.y)
    world.clearSubTileCollisionPattern113c(cx, cy, 5, 0x1000, cx, cy)
    return true
  }
  if (f === 34) {
    // D2Client.dll 0x6FB07120 (CltSt[34], #164 AndrialSpray):
    // requires confirmed target unit (0x6FADA0B0 + #10392); returns 0 without writing params if NULL.
    const target = resolveExplicitTargetUnit0x6FB55F70(world, caster)
    if (!target) return false
    const tx = Math.floor(target.x)
    const ty = Math.floor(target.y)
    caster.usedSkillParams = { skillId, param1: tx, param2: ty }
    const cs = caster.castState
    if (cs && cs.skillId === skillId) {
      cs.skillParam1 = tx
      cs.skillParam2 = ty
      ;(cs as any).andarialSprayTargetX = tx
      ;(cs as any).andarialSprayTargetY = ty
      ;(cs as any).andarialSprayStep = 0
      cs.dwFrame = 0
    }
    return true
  }
  if (f === 35) {
    // D2Client.dll 0x6FB07060 (CltSt[35], #166 Swarm Move):
    // requires confirmed target unit (#10392) and dynamic path; sets dist=5 (#10168), pathType=2 (#10647),
    // computes path (#10334), falls back to pathType=1 when #10800 <= 0, then sets usedSkillFlags=1 (#10137).
    const target = resolveExplicitTargetUnit0x6FB55F70(world, caster)
    if (!target) return false
    const pathUnit =
      caster.unitType === 'monster'
        ? world.npcMotion?.getUnit(caster.id)
        : world.resolvePathUnitForNpcMotion?.(unitTypeToId(caster.unitType), caster.id)
    const pPath = pathUnit?.pDynamicPath
    if (!pathUnit || !pPath) return false
    if (!pPath.pRoom) {
      pPath.pRoom = world.npcMotion?.findOrCreateRoomAt(Math.floor(caster.x), Math.floor(caster.y), null) ?? null
    }
    const targetPathUnit = world.resolvePathUnitForNpcMotion?.(unitTypeToId(target.unitType), target.id) ?? null
    if (!targetPathUnit) return false
    world.npcMotion?.findOrCreateRoomAt(Math.floor(target.x), Math.floor(target.y), pPath.pRoom)
    PATH_SetTargetUnit(pPath, targetPathUnit)
    PATH_SetNewDistance(pPath, 5)
    PATH_SetType(pPath, 2)
    D2Common_10142(pPath, pathUnit, 0)
    if (PATH_GetNumberOfPathPoints(pPath) <= 0) {
      PATH_SetType(pPath, 1)
      D2Common_10142(pPath, pathUnit, 0)
      if (PATH_GetNumberOfPathPoints(pPath) <= 0) return false
    }
    caster.pathType = pPath.dwPathType
    caster.usedSkillFlags = 1
    return true
  }
  if (f === 36) {
    // D2Client.dll 0x6FB06A60 (CltSt[36], #167 Nest / #320 EvilHutSpawner):
    // calls D2Common.#11086(caster, 1, skillId, slvl, &mode, &x, &y) -> MonStats.txt spawn/spawnx/spawny
    // (returns 0 if spawnId < 0; both #167 and #320 have empty Skills.txt summon for non-monsters).
    // Stores (x, y) in Param2/Param3 (#10554/#10748) and stamps pattern-1 collision 0x100 (#10565).
    if (caster.unitType !== 'monster') return false
    const spawnInfo = getMonsterSpawnInfo113c(caster.classId)
    if (!spawnInfo || spawnInfo.spawnId < 0) return false
    const sx = Math.floor(caster.x) + spawnInfo.spawnX
    const sy = Math.floor(caster.y) + spawnInfo.spawnY
    const prevP1 =
      caster.castState?.skillId === skillId && caster.castState.skillParam1 !== undefined
        ? caster.castState.skillParam1
        : caster.usedSkillParams?.skillId === skillId
          ? caster.usedSkillParams.param1
          : 0
    caster.usedSkillParams = { skillId, param1: prevP1, param2: sx, param3: sy }
    if (caster.castState && caster.castState.skillId === skillId) {
      caster.castState.skillParam2 = sx
      caster.castState.skillParam3 = sy
    }
    caster.nestCollisionX = sx
    caster.nestCollisionY = sy
    world.setSubTileCollisionPattern113c(sx, sy, 1, 0x100, caster.x, caster.y)
    return true
  }
  if (f === 37) {
    // D2Client.dll 0x6FB069C0 (CltSt[37], #176 Submerge): clears dwFlags &= ~0x0E and returns 1.
    setUnitTargetFlags0x0E113c(world, caster, false)
    return true
  }
  if (f === 38) {
    // D2Client.dll 0x6FB069A0 (CltSt[38], #180 Emerge / #293 Self-resurrect): sets dwFlags |= 0x0E and returns 1.
    setUnitTargetFlags0x0E113c(world, caster, true)
    return true
  }
  if (f === 39) {
    // D2Client.dll 0x6FB07000 (CltSt[39], #181 Resurrect / #327 Resurrect2):
    // requires confirmed target unit (#10392); clears UNITFLAGEX_NODRAW (0x40000) on caster.
    const target = resolveExplicitTargetUnit0x6FB55F70(world, caster)
    if (!target) return false
    caster.clientNoDraw = false
    if (caster.unitType === 'monster') {
      const npcUnit = world.npcMotion?.getUnit(caster.id)
      if (npcUnit) npcUnit.dwFlagEx = (npcUnit.dwFlagEx & ~0x40000) >>> 0
    }
    return true
  }
  if (f === 40) {
    // D2Client.dll 0x6FB06930 (CltSt[40], #193 DiabLight): initializes Param1 = eval(cltcalc1) (#10243).
    const rawCalc1 = row.cltCalc[0] ?? ''
    const cadence = rawCalc1 !== '' && Number.isFinite(Number(rawCalc1)) ? Math.trunc(Number(rawCalc1)) : 0
    writeSkillParam1_113c(caster, skillId, cadence)
    return true
  }
  if (f === 41) {
    // D2Client.dll 0x6FB066E0 (CltSt[41], #198 DiabRun): clears active skill flags to 0 (#10137) and returns 1.
    caster.usedSkillFlags = 0
    return true
  }
  if (f === 42) {
    // D2Client.dll 0x6FB06EE0 (CltSt[42], #206 Mosquito: calc1=4, calc2=7):
    // requires confirmed target unit (#10392); seeds local RNG with casterGUID + targetGUID (#10936/#10614),
    // rolls count in [calc1, calc2) clamped >= 1, and stores Param1=count, Param2=targetGUID, Param3=targetType.
    const target = resolveExplicitTargetUnit0x6FB55F70(world, caster)
    if (!target) return false
    const localSeed: D2SeedStrc = { lo: 0, hi: 0 }
    SEED_InitSeed(localSeed)
    SEED_InitLowSeed(localSeed, ((caster.id >>> 0) + (target.id >>> 0)) >>> 0)
    const calc1 = 4
    const calc2 = 7
    const count = Math.max(1, calc1 + SEED_RollLimitedRandomNumber(localSeed, calc2 - calc1))
    const targetGuid = target.id >>> 0
    const targetTypeId = unitTypeToId(target.unitType)
    caster.usedSkillParams = { skillId, param1: count, param2: targetGuid, param3: targetTypeId }
    if (caster.castState && caster.castState.skillId === skillId) {
      caster.castState.skillParam1 = count
      caster.castState.skillParam2 = targetGuid
      caster.castState.skillParam3 = targetTypeId
    }
    return true
  }
  if (f === 50) {
    // D2Client.dll 0x6FB74A20 (CltSt[50], #312 mon death sentry):
    // requires confirmed target unit (0x6FADA0B0 + #10392, NO #10096 corpse check); returns 0 if NULL.
    // Locks target (x, y) into Param1/Param2 (#10243/#10554) for CltDo[78].
    const target = resolveExplicitTargetUnit0x6FB55F70(world, caster)
    if (!target) return false
    const tx = Math.floor(target.x)
    const ty = Math.floor(target.y)
    caster.usedSkillParams = { skillId, param1: tx, param2: ty }
    const cs = caster.castState
    if (cs && cs.skillId === skillId) {
      cs.skillParam1 = tx
      cs.skillParam2 = ty
    }
    return true
  }
  if (f === 51) {
    // D2Client.dll 0x6FB74990 (CltSt[51], #314 fenris rage):
    // requires confirmed target unit (0x6FADA0B0 + #10392, no proximity fallback) passing D2Common.#10096
    // (0x6FDA00E0: monster, mode === 12, no udead state, MonStats2 flag 7 corpseSel & flag 12 soft).
    // Caches (corpseX, corpseY, corpseClassId) into Param1..3 (#10243/#10554/#10748) for CltDo[79].
    const target = resolveExplicitTargetUnit0x6FB55F70(world, caster)
    if (!target || target.unitType !== 'monster') return false
    if (target.mode !== 12) return false
    if (hasUdeadState113c(target)) return false
    if (
      !Number.isInteger(target.classId) ||
      target.classId < 0 ||
      target.classId >= MONSTATS_113C_ROWS.length ||
      !hasMonStats2Flag(target.classId, MONSTATS2_FLAGINDEX.CORPSESEL) ||
      !hasMonStats2Flag(target.classId, MONSTATS2_FLAGINDEX.SOFT)
    ) {
      return false
    }
    const tx = Math.floor(target.x)
    const ty = Math.floor(target.y)
    caster.usedSkillParams = { skillId, param1: tx, param2: ty, param3: target.classId }
    const cs = caster.castState
    if (cs && cs.skillId === skillId) {
      cs.skillParam1 = tx
      cs.skillParam2 = ty
      cs.skillParam3 = target.classId
    }
    return true
  }
  if (f === 53) {
    return !isTownLevel(world.areaId)
  }
  if (f === 5) {
    // D2Client.dll 0x6FAF09B0 (CltSt[5], #253 Psychic Hammer / #275 Dragon Flight):
    // 1) target = D2Common.#10392 after the 0x6FADA0B0 sync (which only drops a target unit that no longer
    //    exists); NULL -> 0;
    // 2) caster room in town (#10057(#10331(caster))) -> 0; 3) target room in town -> 0 (a NULL room is not town);
    // 4) target unit type must be player (0) or monster (1) (0x6FAF0A0D..0x6FAF0A16);
    // 5) result = 0x6FB562A0(target, caster) != 0. Nothing here tests the target's life: 0x6FB562A0 only has a
    //    dead-PLAYER branch (0x6FB5644F..0x6FB5646B) and decides monsters by MonStats2 / alignment (#10666).
    const target = resolveExplicitTargetUnit0x6FB55F70(world, caster)
    if (!target) return false
    const roomArea = (u: ClientUnit): number =>
      world._revealedRooms.size > 0 ? world.resolveAreaFromRevealedRooms(u.x, u.y) : world.areaId
    if (isTownLevel(roomArea(caster))) return false
    if ((target as { inTown?: boolean }).inTown === true || isTownLevel(roomArea(target))) return false
    if (target.unitType !== 'player' && target.unitType !== 'monster') return false
    return areClientUnitsHostile0x6FB562A0(world, caster, target)
  }
  if (f === 23) {
    // 0x6FB782A0 (#90 Iron Golem): UNIT_ITEM, strict mode===3, metal (bitfield1 & 2),
    // ITEMFLAG_IDENTIFIED (0x10), valid room, unclaimed (!#11160).
    let target = resolveExplicitTargetUnit0x6FB55F70(world, caster)
    if (!target && caster.targetUnit === undefined && targetX !== undefined && targetY !== undefined) {
      for (const u of world._units.values()) {
        if (u.unitType === 'item' && !u.dead && Math.hypot(u.x - targetX, u.y - targetY) <= 4) {
          target = u
          break
        }
      }
    }
    return isValidIronGolemItem0x6FB782A0(world, target)
  }
  if (f === 24) {
    const corpse = resolveCorpseForCltSt113c(world, caster, targetX, targetY)
    return isValidReviveCorpse0x6FB784A0(corpse)
  }
  if (f === 20 || f === 21 || f === 26 || f === 28) {
    // Snapshot written by CltSt[20] / CltSt[21] into the used skill (D2Common.#10243 / #10554 / #10748 ->
    // Param1 / Param2 / Param3) so the Do function still has the corpse data if the corpse unit is gone.
    const snapshot = (corpse: ClientUnit, withClassId: boolean): void => {
      const param1 = Math.floor(corpse.x)
      const param2 = Math.floor(corpse.y)
      caster.usedSkillParams = withClassId
        ? { skillId, param1, param2, param3: corpse.classId }
        : { skillId, param1, param2 }
      const cs = caster.castState
      if (!cs || cs.skillId !== skillId) return
      cs.skillParam1 = param1
      cs.skillParam2 = param2
      if (withClassId) cs.skillParam3 = corpse.classId
    }
    // 0x6FB78330 (CltSt[21] #74/#83/#351): only the local player (`caster == gpPlayer`, 0x6FB78387) has its
    // target validated by D2Common.#11157; every other caster passes with any non-NULL target unit.
    if (f === 21 && !isSelf) {
      const target = resolveExplicitTargetUnit0x6FB55F70(world, caster)
      if (!target) return false
      snapshot(target, true)
      return true
    }
    const target = resolveCorpseForCltSt113c(world, caster, targetX, targetY)
    // D2Common.#11157 (0x6FD9FFD0) / #10678 (0x6FDA0090) / #10096 (0x6FDA00E0) / #10444(unit, 0) (0x6FDA0150):
    // unit type monster, mode exactly 12 (DEAD), no States.txt `udead` state ([sgptDataTables+0x150] mask),
    // MonStats2 flag 7 (`corpseSel`).
    if (!target || target.unitType !== 'monster') return false
    if (target.mode !== 12) return false
    if (hasUdeadState113c(target)) {
      return false
    }
    if (
      !Number.isInteger(target.classId) ||
      target.classId < 0 ||
      target.classId >= MONSTATS_113C_ROWS.length ||
      !hasMonStats2Flag(target.classId, MONSTATS2_FLAGINDEX.CORPSESEL)
    ) {
      return false
    }
    if (f === 20) {
      // 0x6FDA01A4..0x6FDA01C5: MonStats `Velocity` (+0x32) must be non-zero; 0x6FB7846C..0x6FB78483 then
      // stores the corpse (x, y) in Param1 / Param2.
      if ((MONSTATS_113C_ROWS[target.classId]?.velocity ?? 0) === 0) {
        return false
      }
      snapshot(target, false)
      return true
    }
    if (f === 21) {
      // 0x6FB78399..: corpse (x, y, classId) -> Param1 / Param2 / Param3.
      snapshot(target, true)
      return true
    }
    if (f === 26) {
      // 0x6FB76400 -> D2Common.#10096 (#131 Find Potion / #150 Grim Ward): additionally MonStats2 flag 12 (`soft`).
      return hasMonStats2Flag(target.classId, MONSTATS2_FLAGINDEX.SOFT)
    }
    // 0x6FB76350 -> D2Common.#10678 (#142 Find Item).
    return true
  }
  return true
}
