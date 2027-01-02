/**
 * Client Unit Mirror (`src/client/world/client-unit.ts`).
 *
 * Represents a single authoritative entity (player, monster, object, missile, item, tile)
 * tracked by `ClientWorld`.
 */

import { SEED_InitSeed, type D2SeedStrc } from '../../common/rng/d2-rng.ts'
import {
  getTraj3dScreenX113c,
  getTraj3dScreenY113c,
  getTraj3dScreenZ113c,
  type Traj3dZ,
} from './quest-fx-horadric-113c.ts'
import {
  TURN_STEP_TABLE_113C,
  advanceUnitTurnByDtMs,
  advanceUnitTurnByTicks,
  assertDir64,
  createUnitTurnState,
  setUnitTargetDirection,
  snapUnitTurnDirection,
  targetUnitTurnTowardPoint,
  type UnitTurnState,
} from '../../common/units/direction.ts'
import {
  getMonsterCofHitBox113c,
  getPlayerCofHitBox113c,
} from '../../common/units/cof-boxes-113c.ts'
import { resolveEffectiveUnitGfx113c } from '../../common/units/unit-transform-mode-113c.ts'
import { resolveSkillSequenceFrame } from '../../common/skills/skill-anim-modes.ts'
import { resolveMonsterSequenceFrame113c } from '../../common/path/monster-anim-metrics-113c.ts'
import { resolveMonsterUModIds } from '../../common/units/monster-death-fx.ts'
import {
  getLocalizedNpcName,
  getTownNpcDescriptorByHcIdx,
  isTownNpcHcIdx,
} from '../../common/units/npc-table.ts'
import {
  CANONICAL_113C_OBJECTS,
  getObjectHitBox113c,
  type CanonicalObjectMeta,
  type CanonicalShrineMeta,
} from '../../common/world/objects-meta.ts'
import { resolveLvlWarpBoundsStrict113c } from '../../common/world/level-warps-meta.ts'
import {
  unitTypeFromId,
  type ItemData,
  type Pt,
  type ServerEvent,
  type UnitRef,
  type UnitSnapshot,
  type UnitType,
  type UnitTypeName,
} from '../../netproto/index.ts'
import {
  NO_GFX_HIT_BOXES_113C,
  type NoGfxHitBox113c,
} from '../../common/data/input-tables-113c.ts'
import type { ObjectAnim113c, ObjectLight113c } from './object-light.ts'
import type { MissileCltColsRow113c } from '../../common/skills/missile-clt-cols-113c.ts'
import type { CANONICAL_113C_MISSILES } from '../../common/skills/missiles-data.ts'
import { isMonsterSubmergedMode113c } from '../../common/units/monai-113c.ts'
import { StatList } from './stat-list.ts'
import { UnitStateSet } from './states.ts'

/** Incremental membership hooks maintained by `UnitMap` without creating a circular module edge. */
export interface ClientUnitIndexHooks {
  onCastStateChange(unit: ClientUnit, hasCast: boolean): void
  onModeUntilChange(unit: ClientUnit, hasTimedMode: boolean): void
  onObjectLightChange(unit: ClientUnit, hasLight: boolean): void
  onOverheadTextChange(unit: ClientUnit, hasOverhead: boolean): void
}

const NO_GFX_HIT_BOX_BY_CLASS_ID_113C: ReadonlyMap<number, NoGfxHitBox113c> = new Map(
  NO_GFX_HIT_BOXES_113C,
)

/**
 * Registered client unit event node (`unit+0x90`, `D2Client.dll 0x6FB50840` / `0x6FAD1440`).
 * Created by `RunStateSetFunc` (`0x6FB225B7..0x6FB22603`) when `States.txt` `wCltEvent >= 0`
 * (e.g., row 20 `chillingarmor`: `eventType = 3 hitbymissile`, `eventFunc = 1` -> `0x6FB24210`).
 */
export interface ClientUnitEventNode {
  readonly eventType: number
  readonly eventFunc: number
  readonly ownerType: number
  readonly ownerId: number
  readonly skillId: number
  readonly skillLevel: number
}

export interface ClientUnitOverlay {
  readonly overlayId: number
  readonly token: string
  frame: number
  readonly totalFrames: number
  readonly animRate: number
  readonly loop: boolean
  /** 1.13c overlay `type = 5` static hold on frame 0 (e.g., `ice_cage` #227 at `0x6FAFD9B9`). */
  readonly staticHold?: boolean | undefined
  /** Overlay.txt `Trans` draw level (mapped to a drawable blend by `overlayTransToBlendMode`). */
  readonly blendMode: number
  readonly xOffset?: number | undefined
  readonly yOffset: number
  readonly preDraw?: boolean | undefined
  readonly startedAtMs: number
  ageTicks: number
  readonly maxTicks: number
  readonly lightRadius: number
  readonly lightColor: readonly [number, number, number]
  /**
   * 1.13c Overlay.txt `LoopWaitTime` (+0x78 -> `inst+0x28` at `0x6FB1B57B`, ms pause between loops in
   * `0x6FB1C1FF` / `0x6FB1C321`, hidden while waiting at `0x6FB1B062` / `0x6FB1B1EC`, #1717).
   */
  readonly loopWaitTime?: number | undefined
  loopWaiting?: boolean | undefined
  /**
   * 1.13c overlay completion chain (D2Client overlay update `0x6FB1C1D7` completion switch): when this
   * one-shot overlay finishes, it is removed and these Overlay.txt rows are created in its place (type 4
   * "cast → follow-ups" and type 7 "delay → cast" overlays, e.g. Bone Armor `0x6FB23230`).
   */
  readonly onExpire?: readonly ClientUnitOverlayChainStep[] | undefined
  /**
   * Set on a States.txt `castoverlay` played by the state-on routine (D2Client `0x6FB22C80`): while it lives the
   * state's overlay1/2 loop is held back (LOOPEX/AURAEX hand-over), and StateEnd removes it (Issue #1063).
   */
  readonly castForStateId?: number | undefined
  /**
   * 1.13c D2Client overlay `dwType` (`[ov+0x00]`, `0x6FB196CB..0x6FB196DF` & `0x6FB1C1D7`):
   * `3` = looping, `4` = `LOOPEX` (`bonearmor_cast` / state castoverlay -> follow-ups),
   * `7` = delayed spawn (`bonearmor_null1`/`null2`), `9` = `AURAEX`.
   * Only types `4` and `9` match follow-ups in `removeOverlayById0x6FB19660`.
   */
  readonly overlayType?: number | undefined
}

/** One overlay created when a chained overlay completes (see {@link ClientUnitOverlay.onExpire}). */
export interface ClientUnitOverlayChainStep {
  /** Overlay.txt row index. */
  readonly overlayIndex: number
  readonly loop: boolean
  /** 1.13c overlay `type = 5` static hold on frame 0 (e.g., `ice_cage` #227 at `0x6FAFD9B9`). */
  readonly staticHold?: boolean | undefined
  readonly onExpire?: readonly ClientUnitOverlayChainStep[] | undefined
  /** 1.13c D2Client overlay `dwType` for the spawned follow-up (`4` = `LOOPEX`, `9` = `AURAEX`). */
  readonly overlayType?: number | undefined
}

/** Observable record of the most recent S2C `0x99`/`0x9A` triggered skill (`D2Client.dll 0x6fb79030`). */
export interface TriggeredSkillRecord113c {
  readonly skillId: number
  /** Wire skill level (`0..255`, preserving `0` verbatim). */
  readonly level: number
  /** Wire trailing `u16LE param` (`0x99 @14`, `0x9A @15`), passed into `ClientDo` (`0x6fb52c90`). */
  readonly param: number
  readonly targetUnit?: UnitRef | undefined
  readonly targetX: number
  readonly targetY: number
  /** Whether `ItemCltCheckStart` (`Skills.txt +0x08 & 0x04`, bit 34: #74/#83) triggered `ClientStart` (`0x6fb51cf0`). */
  readonly startRan: boolean
  /** Return value of `ClientStart` when `startRan` is true (always `true` when skipped). */
  readonly startSucceeded: boolean
  /** `Skills.txt ItemCastSound` (`+0x122`) emitted on caster (`0` if none/skipped). */
  readonly itemCastSound: number
  /** `Skills.txt ItemCastOverlay` (`+0x124`) attached to caster (`''` if none/skipped). */
  readonly itemCastOverlay: string
}

export interface UnitCastState {
  readonly skillId: number
  /** Verbatim wire skill level (`0..255`, `0` preserved per `0x6fb5f198`/`0x6fb5f208`). */
  readonly skillLevel?: number | undefined
  targetX: number
  targetY: number
  readonly mode: number
  startedAtMs: number
  untilMs: number
  readonly castOverlayToken?: string | undefined
  durationMs?: number | undefined
  elapsedMs?: number | undefined
  readonly stepSpeed256?: number | undefined
  readonly frames?: number | undefined
  readonly baseSpeed?: number | undefined
  readonly effRate?: number | undefined
  /**
   * Action-frame scheduling (1.13c AnimData frame events): when set, the cast's
   * missiles must not spawn at cast start but once the animation reaches its
   * first event frame. `missileSpawned` latches the one-shot trigger.
   */
  targetUnit?: UnitRef | undefined
  missileFireDelayMs?: number | undefined
  missileSkillLevel?: number | undefined
  missileSpawned?: boolean | undefined
  secondMissileFireDelayMs?: number | undefined
  secondMissileSpawned?: boolean | undefined
  /**
   * 1.13c Strafe (#26, CltSt13 / CltDo20) sequence event-frame volley state:
   * emits 1 arrow/bolt per event frame until `strafeShotsFired === strafeTotalShots`.
   */
  strafeTotalShots?: number | undefined
  strafeShotsFired?: number | undefined
  strafeIntervalTicks?: number | undefined
  strafeNextShotTick?: number | undefined
  strafeTargetX?: number | undefined
  strafeTargetY?: number | undefined
  strafeSkillLevel?: number | undefined
  /**
   * 1.13c Whirlwind (#151, CltDoFunc 45 `0x6FB764B0` / `PLR_SEQUENCE_TABLE_113C[10]` `0x6FDEBE20`):
   * initial facing direction when Whirlwind starts (`whirlwindBaseDir64`), stepped at 25Hz across
   * the spinning sequence frames `3..7`.
   */
  whirlwindBaseDir64?: number | undefined
  /** Computed `D2Common.#10334` (`PATHTYPE_STRAIGHT`) waypoints for Whirlwind (`CltSt[31]` `0x6FB77370`). */
  whirlwindPathPoints?: readonly { readonly x: number; readonly y: number }[] | undefined
  /** Current waypoint cursor in `whirlwindPathPoints`. */
  whirlwindPathIdx?: number | undefined
  /**
   * Set when `CltSt[29/30/31]` validated/truncated the destination locally so S2C `0x4C`/`0x4D`
   * self-echo packets carrying raw click coordinates do not overwrite `targetX`/`targetY`.
   */
  movementDestLocked?: boolean | undefined
  /**
   * 1.13c Leap (#132, CltDoFunc 46 `0x6FB765B0`) & Leap Attack (#143, CltDoFunc 47 `0x6FB76AA0`)
   * 3D parabolic vertical trajectory state (`D2LeapSetupTableStrc` at `0x6FB85F54`,
   * `UNIT_SetTrajectoryTargetZ` `0x6FB77C80`, `UNIT_Step3DTrajectory` `0x6FB77FB0`).
   */
  leapStartX?: number | undefined
  leapStartY?: number | undefined
  leapTotalDist?: number | undefined
  leapSizeIdx?: number | undefined
  leapVelMag?: number | undefined
  leapPeakZ?: number | undefined
  leapTotalTicks?: number | undefined
  leapTick?: number | undefined
  leapPosZ?: number | undefined
  leapVelZ?: number | undefined
  leapAccelZ?: number | undefined
  /**
   * 1.13c Paladin Charge (#107, CltSt25 `0x6FADBF40` / CltDo37 `0x6FADB6E0` & SrvSt31 `0x6FCB9620` / SrvDo67 `0x6FCB9D20`):
   * dwVelocity / 4096 sub-tiles/tick step speed, or in-place melee attack flag when target is already within melee range.
   */
  chargeStepSpeed?: number | undefined
  chargeVelocity?: number | undefined
  chargeInPlaceAttack?: boolean | undefined
  /** `D2Client.dll 0x6FB52E34`: cast light freed once `SKILLS_ClientDo` action frame runs. */
  castLightFreed?: boolean | undefined
  /** Set when `CltSt` (`stsuccessonly=1`) or `LineOfSight` failed so Do/sound/tail are suppressed. */
  cltStFailed?: boolean | undefined
  /** `pUnit->dwSeqFrame` (`+0x38`, 8.8 fixed point sequence cursor for `MonSeq` skills e.g. `#216 QueenDeath`). */
  dwSeqFrame?: number | undefined
  /** `pUnit->dwSeqSpeed` (`+0x3C`, 8.8 fixed point sequence speed; `0` halts progression per `0x6FD82460`). */
  dwSeqSpeed?: number | undefined
  /** `pUnit->dwFrame` (`+0x44`, 8.8 fixed point) for `0x6FB505F0` rollback, Dragon Talon, Charge SQ, Inferno, Blade Fury, DiabRun, QueenDeath. */
  dwFrame?: number | undefined
  /** `pUnit->dwFrameRemain` (`+0x48`, 8.8 fixed point). */
  dwFrameRemain?: number | undefined
  /** `pSkill->nParam1..4` (`D2Common.#10243/#10980`, `#10554/#10649`, `#10748/#10179`, `#11031`). */
  skillParam1?: number | undefined
  skillParam2?: number | undefined
  skillParam3?: number | undefined
  skillParam4?: number | undefined
  /** Multi-swing rollback scheduler (`CltDo[21]` Zeal/Fend/Fury & `CltDo[4]` Dragon Talon). */
  multiSwingNextTick?: number | undefined
  multiSwingTicksPerHit?: number | undefined
  multiSwingRollbackPct?: number | undefined
  /** Charge (`#107` / `#352`) 2-phase SQ & 50-tick failsafe state (`0x6FADBF40` / `0x6FADB6E0`). */
  chargeDashEndFrame?: number | undefined
  chargeTotalFrames?: number | undefined
  chargeFailsafeUntilTick?: number | undefined
  chargeTargetType?: number | undefined
  chargeTargetId?: number | undefined
  chargeStopped?: boolean | undefined
  /** Leap Attack (`#143` `0x6FB76D00`) 3-phase flags (`0x80` takeoff, `0x100` land, `0x02` force-stop). */
  leapPhaseFlags?: number | undefined
  /** DiabRun (`#198` `0x6FB06790`) active phase (`0` windup, `1` charge, `2` recovery). */
  diabRunPhase?: number | undefined
  /** QueenDeath (`#216` `0x6FB07860`) convulsion loop counter (`Param1 < 4`). */
  queenDeathConvulsions?: number | undefined
  /** Highest sequence frame index already scanned for `CltDo[16]` Jab (`0x6FAC4F40`) `event === 3` sounds. */
  lastSeqEventFrame?: number | undefined
  /** Andariel Spray (#164, CltSt[34]/CltDo[48]) locked target coordinates & sweep step index. */
  andarialSprayTargetX?: number | undefined
  andarialSprayTargetY?: number | undefined
  andarialSprayStep?: number | undefined
  /** One-shot start-function spawn latches (CltSt[18/19/32/44/48]). */
  cltSt18Spawned?: boolean | undefined
  cltSt19Spawned?: boolean | undefined
  cltSt32Spawned?: boolean | undefined
  cltSt44Spawned?: boolean | undefined
  cltSt48Spawned?: boolean | undefined
  /** True when the cast originated from an item skill/charge/proc (S2C 0x99/0x9A). */
  itemOrigin?: boolean | undefined
  /** Optional path type override recorded by movement-skill start functions (e.g. DiabRun). */
  pathType?: number | undefined
}

/**
 * `D2Unit.dwFlags` (`+0xC4`) targetability bitmask toggled by `CltSt[32]` (`0x6FB07200`), `CltSt[33]` (`0x6FB06BB0`),
 * `CltSt[37]` (`0x6FB069C0`), and `CltSt[38]` (`0x6FB069A0`):
 * `0x02` (`UNITFLAG_TARGETABLE`) | `0x04` (`UNITFLAG_CANBEATTACKED`) | `0x08` (`UNITFLAG_ISVALIDTARGET`).
 */
export const UNITFLAG_TARGET_MASK_0x0E = 0x0e

export type TargetableUnitLike113c = {
  readonly unitType: UnitTypeName
  readonly classId: number
  readonly mode: number | undefined
  readonly lastSkillId?: number | undefined
  readonly castState?: { readonly skillId: number } | undefined
  readonly unitTargetFlags?: number | undefined
  readonly selectableCleared?: boolean | undefined
}

/**
 * Resolves the effective `D2Unit.dwFlags` (`+0xC4`) `0x0E` targetability bits for `unit`.
 * When an `NpcMotionUnit.dwFlags` word is supplied for a monster, it is authoritative once `unitTargetFlags`
 * has been written (or when the monster is not in an implicit pre-cast submerged `MONMODE_SEQUENCE`).
 */
export function resolveUnitTargetFlags0x0E113c(
  unit: TargetableUnitLike113c,
  npcDwFlags?: number,
): number {
  const implicitSubmerged =
    unit.unitTargetFlags === undefined &&
    unit.unitType === 'monster' &&
    isMonsterSubmergedMode113c(unit.classId, unit.mode, unit.castState?.skillId ?? unit.lastSkillId)
  let bits: number
  if (npcDwFlags !== undefined && unit.unitType === 'monster') {
    bits = implicitSubmerged ? 0 : npcDwFlags & UNITFLAG_TARGET_MASK_0x0E
  } else if (unit.unitTargetFlags !== undefined) {
    bits = unit.unitTargetFlags & UNITFLAG_TARGET_MASK_0x0E
  } else {
    bits = implicitSubmerged ? 0 : UNITFLAG_TARGET_MASK_0x0E
  }
  if (unit.selectableCleared === true) {
    bits &= ~0x02
  }
  return bits
}

/**
 * Returns `true` when all `0x0E` targetability bits (`0x02 | 0x04 | 0x08`) are cleared on `unit`
 * (either explicitly via `CltSt[33]` / `CltSt[37]` or implicitly via submerged `MONMODE_SEQUENCE` before a cast).
 */
export function isUnitTargetableCleared113c(unit: TargetableUnitLike113c, npcDwFlags?: number): boolean {
  return resolveUnitTargetFlags0x0E113c(unit, npcDwFlags) === 0
}

export function makeUnitKey(unitType: UnitType, id: number): string {
  return `${unitTypeFromId(unitType)}:${id}`
}

export type QueuedUnitPacket113c = Extract<
  ServerEvent,
  { readonly type: 'UnitMode' | 'UnitMove' | 'SkillCast' }
>

export class ClientUnit {
  readonly key: string
  readonly unitType: UnitTypeName
  readonly id: number
  classId: number
  isNpc: boolean
  name?: string | undefined
  nameZh?: string | undefined
  itemCode?: string | undefined
  itemQuality?: number | undefined
  itemColor?: string | undefined
  goldAmount?: number | undefined
  flippyFile?: string | undefined
  invFile?: string | undefined
  invtransform?: string | undefined
  x: number
  y: number
  targetX?: number | undefined
  targetY?: number | undefined
  targetUnit?: UnitRef | undefined
  moveMode?: 'walk' | 'run' | 'knockback' | 'stop' | undefined
  velocityPercent?: number | undefined
  pathType?: number | undefined
  mode: number
  private _monsterDead = false
  private readonly _turnState: UnitTurnState

  get direction(): number {
    return this._turnState.dir64
  }

  set direction(v: number) {
    this.setDirection(v)
  }

  get targetDirection(): number {
    return this._turnState.targetDir64
  }

  set targetDirection(v: number) {
    this.setTargetDirection(v)
  }

  get turnState(): Readonly<UnitTurnState> {
    return { ...this._turnState }
  }
  lifePct: number
  hitClass?: number | undefined
  hidden: boolean = false
  flags: number
  warpId?: number | undefined
  objectState?: number | undefined
  interactType?: number | undefined
  /** Bound 1.13c shrine code (`pObjectData+0x04`, `D2Client.dll 0x6fb57602..0x6fb57622`). */
  shrineType?: number | undefined
  /** Bound 1.13c `Shrines.txt` record (`D2Common.#10403` / `#10128` at `0x6fb57616..0x6fb5761d`). */
  shrineRecord?: CanonicalShrineMeta | undefined
  isChampion?: boolean | undefined
  isUnique?: boolean | undefined
  isSuperUnique?: boolean | undefined
  isMinion?: boolean | undefined
  superUniqueId?: number | undefined
  bossMods?: readonly number[] | undefined
  monUMods?: readonly (number | string)[] | undefined
  /** Raw 9-byte `pMonsterData+0x1C..+0x24` MonUMod slot array walked by `D2Client.dll 0x6fad0f20`. */
  monUModSlots?: number[] | undefined
  /** `pMonsterData+0x18` cleared by MonUMod 11 callback (`D2Client.dll 0x6facfc80`). */
  monsterData18?: number | undefined
  /** `pMonsterData+0x3C` read by `S2C 0x8A` for `act5pow` (534, `D2Client.dll 0x6faf79ac`: `!== -1` -> sound `0x11FB`, else `0x11FF`). */
  monsterData3C?: number | undefined
  /** Client-side monster skills granted by MonUMod callbacks (e.g. uMod 26 `0x6facfc40` -> skill `0xB8` MonTeleport lvl 1 mode 4). */
  monsterSkills?: Map<number, { level: number; mode: number }> | undefined
  /** Boss light attached by MonUMod 3 callback (`D2Client.dll 0x6fad0510`, radius 7, RGB). */
  monsterLight?: { readonly radius: number; readonly r: number; readonly g: number; readonly b: number } | undefined
  /** Monotonic counter incremented each time `D2Client.dll 0x6fad0f20` executes modifier callbacks on this monster. */
  modifierEffectsSeq = 0
  aip1?: number | undefined
  corpseSuppressed?: boolean | undefined
  /** D2Client unit+0xc8 flag 0x40000: the unit is not drawn (e.g. Nihlathak after special quest event 17). */
  clientNoDraw?: boolean | undefined
  /** Set when quest callback 0x6fb553a0 -> 0x6facc920 / 0x6facc900 clears UNITFLAG_SELECTABLE (0x02) on server monster. */
  selectableCleared?: boolean | undefined
  /**
   * Explicit `D2Unit.dwFlags` (`+0xC4`) targetability bits `0x02 | 0x04 | 0x08` (`UNITFLAG_TARGET_MASK_0x0E`),
   * kept separate from `ClientUnit.flags` (which holds `pMonsterData->fTypeFlag` on monsters).
   * Written by `CltSt[32]`/`[33]`/`[37]`/`[38]`; `undefined` means default (not yet toggled).
   */
  unitTargetFlags?: number | undefined
  deathFxTriggered?: boolean | undefined
  diedAtMs?: number | undefined
  tempSummonExpireTick?: number | undefined
  nameSeed?: number | undefined
  /**
   * Monsters: palette index D2Client stores at gfx+0x38 when it creates the unit (0x6fb57780), resolved once by
   * `resolveMonsterPaletteIndex113c` (#1516 / #1517); selects the palshift.dat / RandTransforms.dat colormap.
   */
  paletteIndex?: number | undefined
  compVariants?: readonly number[] | undefined
  ownerType?: UnitTypeName | undefined
  /** Raw wire owner unit type (`u8`, e.g. S2C 0x73 @0x19 passed verbatim to `D2Common.#10069`, even when > 5). */
  rawOwnerType?: number | undefined
  ownerId?: number | undefined
  /** S2C 0xAC flags-block 32-bit `nOwnerGUID` (`D2Client.dll 0x6fb5e5ea`). */
  monsterOwnerId?: number | undefined
  /** S2C 0xAC trailing 31-bit player owner (`D2Client.dll 0x6fb5e727` -> `D2Common.#10069`). */
  playerOwnerId?: number | undefined
  /** `pMonsterData+0x17` (`D2Client.dll 0x6facfca0`: bit 0 set/cleared from `0x0C` cmd `0x13` `rawLife & 0x80`). */
  monsterData17?: number | undefined
  /** Last server coordinates written by drift check `D2Client.dll 0x6fada1b0` (`unit+0x8c/+0x8e`). */
  lastServerX?: number | undefined
  lastServerY?: number | undefined
  /** 0-based unit act (`unit+0x18`), refreshed on `S2C 0x15` (`D2Client.dll 0x6fb5f6a1`). */
  act?: number | undefined
  /** Path move-test collision mask (`pPath+0x50`, `D2Common.#11164`: e.g. `0x1c09` player, `0x3c01` monster). */
  collisionMask?: number | undefined
  /** Path collision pattern (`pPath+0x48`, `D2Common.#10671`: e.g. `5` set on local corpse by `S2C 0x74`, `0x6fac95a6`). */
  collisionPattern?: number | undefined
  /** Path footprint collision mask (`pPath+0x4c`, `D2Common.#11056`: e.g. `0x80` player, `0x100` monster). */
  footprintCollisionMask?: number | undefined
  /** Pet base friendly-draw flag (`gfx+0x34`, refreshed by `0x75 -> 0x6fad1cc0` for petType 4 and `0x8C -> 0x6fad1bf0` for skeletons 363/364). */
  petBaseDrawFriendly?: number | undefined
  /** Pet active friendly-draw flag (`gfx+0x38`, `1` = friendly, `0` = hostile). */
  petDrawFriendly?: number | undefined
  /** Resolved hostility flag for roster pets (`0x6fad1b10` / `0x6fad1b90`). */
  petHostile?: boolean | undefined
  /** Active used-skill flags (`pSkill+0x0c`, `D2Common.#10397/#10137`; bit 1 set by `0xA5` Charge/WW when bit 0 is set). */
  usedSkillFlags?: number | undefined
  /** Registered client unit-event nodes (`unit+0x90`, `D2Client.dll 0x6FB50840` / `0x6FAD1440`, e.g. state 20 `chillingarmor`). */
  clientUnitEvents?: ClientUnitEventNode[] | undefined
  /** Monster alignment stat (`UNITSTAT_alignment = 172`, `0x6FB22610 -> 0x6FB559E0`: `2` = friendly/good, `0` = evil). */
  alignment?: number | undefined
  /** Attached state flags (`[gfx+0x30]+0x00`, `0x6FB22970`/`0x6FB22930`: bit `0x10` = `STATE_ATTACHED`). */
  attachedFlags?: number | undefined
  /** Attached state offset triple (`[gfx+0x30]+0x04..+0x0C`, cleared by `0x6FB22930`). */
  attachedOffset?: { x: number; y: number; z: number } | undefined
  /** Remote unit skill levels populated by `StateSetFunc[3]` (`0x6FB22320`, state 13 `blaze` stats 350/351). */
  remoteSkillLevels?: Map<number, number> | undefined
  /** Base + overflow bonus split recorded by `StateSetFunc[3]` (`0x6FB22320` -> `0x6FAB17B0` cap + `D2Common.#11109`). */
  remoteSkillLevelSplit?: Map<number, { base: number; bonus: number }> | undefined
  /** Per-unit hard/base skill points (`D2Common.#10968` `bBonus=0`, used for `blvl` synergy evals). */
  baseSkillLevels?: Map<number, number> | undefined
  /** `STATE_INFERNO (12)` expiry tick (`CltSt[15]` 21/7 ticks, `CltSt[8]` 20/7 ticks, `CltSt[52]` `15 + wofBlvl` ticks). */
  infernoStateUntilTick?: number | undefined
  /** Persisted `nParam1` cooldown ticks for `#266 Blade Fury` (`CltSt[8]` resets to 0 on initial start; `CltDo[6]` uses 5). */
  bladeFuryCooldownParam1?: number | undefined
  /** Persisted `nParam1` tick counter for `CltDo[87]` Shiver Armor (`0x6FB24BE0`, `oldParam1 % 10 === 0`). */
  shiverArmorParam1?: number | undefined
  /** Persisted `cltcalc2` tick counter for `CltDo[89]` Vine Attack (`0x6FB750F0`). */
  vineActiveTickCounter?: number | undefined
  /** Whether `CltDo[90]` Hurricane (`0x6FB79BE0`) looping `prgsound` is currently playing (stopped in town). */
  hurricaneSoundActive?: boolean | undefined
  /** Monotonic counter bumped on `States.txt transform=1` refresh (`0x6FB234D0`). */
  transformRefreshSeq?: number | undefined
  /** Cached Nest (`#167`) collision tile coordinates cleared by `StateRemFunc[7]` (`0x6FB22290`, state 54). */
  nestCollisionX?: number | undefined
  nestCollisionY?: number | undefined
  /** Druid Maul / Feral Rage evaluated `Skills.txt calc2` max charges (`0x6FB22E40`). */
  maulMaxCharges?: number | undefined
  feralRageMaxCharges?: number | undefined
  /** @internal */
  _indexHooks?: ClientUnitIndexHooks | undefined
  private _overheadText?: string | undefined
  get overheadText(): string | undefined {
    return this._overheadText
  }
  set overheadText(value: string | undefined) {
    const had = this._overheadText !== undefined
    this._overheadText = value
    const has = value !== undefined
    if (had !== has && this._indexHooks !== undefined) {
      this._indexHooks.onOverheadTextChange(this, has)
    }
  }
  /** 1.13c `0x6fb2b4f2` (`CMP EDX, 0x2710`): world clock ms when unit overhead speech expires (createdAt + 10000 ms). */
  overheadExpireMs?: number | undefined
  /** Optional 1.13c color index (`0..12`) for unit overhead speech. */
  overheadColor?: number | undefined
  itemData?: ItemData | undefined
  private _castState?: UnitCastState | undefined
  get castState(): UnitCastState | undefined {
    return this._castState
  }
  set castState(value: UnitCastState | undefined) {
    const had = this._castState !== undefined
    this._castState = value
    const has = value !== undefined
    if (had !== has && this._indexHooks !== undefined) {
      this._indexHooks.onCastStateChange(this, has)
    }
  }
  /** Active skill sequence mode (`D2Common.#10175`, `[unit+0x40]` when `[unit+0x30] != NULL`). */
  activeSeqMode?: number | undefined
  /** Owner inventory weapon class (`D2Client 0x6FB1A561..0x6FB1A59D`, `dwFlagsEx & 8` + disguise state `0x25`). */
  ownerWeaponClass?: string | undefined
  lastSkillId?: number | undefined
  overlays: ClientUnitOverlay[] = []
  wantsInteract?: boolean | undefined
  /** Town portal destination area ID (`pObjectData+0x04`, `S2C 0x60`, `D2Client.dll 0x6fad4839`). */
  portalAreaId?: number | undefined
  /** Town portal flags (`pObjectData+0x05`, `S2C 0x60`, `D2Client.dll 0x6fad483c..0x6fad4860`: OR bits `0x01|0x02`). */
  portalFlags?: number | undefined
  /** Town portal owner name (`pObjectData+0x28`, `S2C 0x82`, `D2Client.dll 0x6fb5d196`/`0x6fb5d1f2`, max 15 chars). */
  portalOwnerName?: string | undefined
  /** 1.13c Objects.txt runtime unit flags (`0x6FAD5490`: Selectable 0x02, IsAttackable 0x04, !BlocksLight 0x20, OrderFlag 0x100000), kept separate from S2C 0x51 shrine/portal `interactType` in `unit.flags`. */
  objectUnitFlags?: number | undefined
  // Missile simulation fields (populated when unitType === 'missile')
  missileKey?: string | undefined
  /** Cached key corresponding to `cachedStepMissileRow` / `cachedCltMissileRow` / `cachedMissileCollideType`. */
  cachedMissileRowsKey?: string | undefined
  cachedStepMissileRow?: (typeof CANONICAL_113C_MISSILES)[string] | undefined
  cachedCltMissileRow?: MissileCltColsRow113c | undefined
  cachedMissileCollideType?: number | undefined
  /** 1.13c missile creation flags (`D2Client.dll 0x6fb5ef2a..0x6fb5ef50`: `0x40000021` targeted vs `0x40000001` untargeted). */
  missileCreateFlags?: number | undefined
  vx?: number | undefined
  vy?: number | undefined
  /** Independent unit direction vector (1.13c `tDirectionVector`), preserved when `dwVelocity` reaches 0. */
  missileDirX?: number | undefined
  missileDirY?: number | undefined
  accel?: number | undefined
  /** 1.13c D2Common path+0x7c fixed-point velocity (`(Vel<<8)*75/100`), updated by additive Accel (`0x6FD5CEB0`). */
  dwVelocity?: number | undefined
  /** 1.13c D2Common path+0x84 fixed-point max velocity (`MaxVel << 8`, set by `#10378` at `0x6FB63569`). */
  dwMaxVelocity?: number | undefined
  /** 1.13c D2Common path+0x88 signed acceleration (`Missiles.txt Accel`, set by `#11022` at `0x6FB63556`). */
  dwAccel?: number | undefined
  /** 1.13c D2Common path+0x8c 5-tick acceleration counter (`0..4`, `0x6FD5CEC6..0x6FD5CF04`). */
  dwAccelCounter?: number | undefined
  ageTicks?: number | undefined
  maxTicks?: number | undefined
  frame?: number | undefined
  initialFrame?: number | undefined
  totalFrames?: number | undefined
  animSpeed?: number | undefined
  loopAnim?: boolean | undefined
  subLoop?: number | undefined
  subStart?: number | undefined
  subStop?: number | undefined
  subLoops?: number | undefined
  /** 1.13c D2Client `0x6FB6349F` (`#10837`): `range - activate` remaining-tick threshold when missile collision activates (#1511). */
  cltActivateTicks?: number | undefined
  /** 1.13c D2Client `0x6FB63527` (`Missiles.txt` `InitSteps` `+0x134`): initial sub-tile step delay (#1511). */
  initSteps?: number | undefined
  /** 1.13c D2Client `0x6FB63537`: `pUnit->dwClientFlags |= 0x40000` set when `InitSteps !== 0` (#1511). */
  clientInitStepsFlag?: boolean | undefined
  /** 1.13c `Missiles.txt` `xoffset` / `yoffset` / `zoffset` (`+0xA2..+0xA6`, #1513). */
  xoffset?: number | undefined
  yoffset?: number | undefined
  zoffset?: number | undefined
  numDirections?: number | undefined
  explosionMissile?: string | undefined
  alwaysExplode?: boolean | undefined
  pierce?: boolean | undefined
  canPierce?: boolean | undefined
  pierceRemaining?: number | undefined
  pierceCount?: number | undefined
  hitUnitIds?: Set<number> | undefined
  piercedTargets?: Set<number> | undefined
  /** 1.13c `D2Common #10227/#10900`: single last-collided unit key, only active when `Missiles.txt LastCollide == 1`. */
  lastCollideUnitKey?: string | undefined
  /** Set when `0x6FB630F0` rejected creation (e.g. `|dx| >= 100 || |dy| >= 100`); unit is not registered in `_units`. */
  aborted?: boolean | undefined
  altitude?: number | undefined
  verticalDescentPerTick?: number | undefined
  /**
   * 3D trajectory record (`gfx+0x30`, 21.11 fixed-point `x, y, z` + projected screen offsets `+0x34/+0x38/+0x3c`);
   * stepped by `stepTraj3dZ` (`0x6fb77fb0`) and applied to unit render/shadow/hit-box positions (`0x6fb77f20/f40/f60`).
   */
  traj3d?: Traj3dZ | undefined
  /** 3D trajectory flag bits (`gfx+0x30` `[+0x00]`, e.g. `0x6FB07BB0` ArcaneTower `(f & ~1) | 8; f &= ~0x20`, `0x6FB75BA0` `|= 0x20`). */
  trajectoryFlags?: number | undefined
  /**
   * Missile data `+0x28` ("TargetX", D2Common #10637 set / #11018 get) when a CltDoFunc uses it as a frame
   * countdown (MissCltDoFunc 21 `brdeathcontrol`, 26 `mephistodeathcontrol`, 61 `overseercontrol`), or as a count
   * (MissCltHitFunc 33 `mephistoflyingrocksbig`: number of CltHitSubMissile1 bursts).
   */
  cltCountdown?: number | undefined
  /** Missile data "TargetY" (#10019 set / 0x6fabc4ba get) used as MissCltDoFunc 26's second countdown. */
  cltCountdownY?: number | undefined
  /**
   * The missile's path direction was pinned (PATH_SetDirection #10706 + #10520 rotate flag 0): render with
   * `direction` instead of the velocity / target heading.
   */
  fixedDirection?: boolean | undefined
  cairnPrevStoneId?: number | undefined
  missileSeed?: { lo: number; hi: number } | undefined
  /** `cursecenter` (#191) data set by SKILLS_CltDo30_Curse (0x6fabcc76 / 0x6fabcc7c): wCltMissileA key + nVisualRadius. */
  curseSubMissileKey?: string | undefined
  curseVisualRadius?: number | undefined
  /**
   * Radius of an immediate SetRadius on the missile's light right after its CreateLight (the meteor-centre client hit
   * sets 12 on its light missile, 0x6fb66702); absent → Missiles.txt `Light`.
   */
  missileLightRadius?: number | undefined
  /**
   * Explicit dynamic light allocated onto `pMissile+0x64` after creation (e.g. `SKILLS_CltDo30_Curse` `0x6FB78C49`
   * creates type-1 `radius=1, targetRadius=min(nVisualRadius, 18), RGB=255,0,0` on `cursecenter` #191 whose
   * `Missiles.txt Light=0`). Read by `session-render-builder.ts` and `missileLightEmitter` in `unit-drawables.ts`.
   */
  missileLight?:
    | {
        readonly radius: number
        readonly targetRadius: number
        readonly red: number
        readonly green: number
        readonly blue: number
        readonly requiresHighQuality?: boolean | undefined
      }
    | undefined
  /** Missile created with param flag 0x4000: 0x6FB630F0 skips its CreateLight (0x6FB6365B). */
  missileNoLight?: boolean | undefined
  originX?: number | undefined
  originY?: number | undefined
  jitterIndex?: number | undefined
  /**
   * 1.13c SKILLS_CltDo18 (D2Client 0x6FAC5C40) tracking target: set (mode 1) when the caster had a target
   * unit; MISSMODE_CltDo07 (0x6FB62EB0) re-paths toward it. Absent for a ground cast (mode 2, no client homing).
   */
  homingTarget?: UnitRef | undefined
  pathWaypoints?: readonly { readonly x: number; readonly y: number }[] | undefined
  pathWaypointIndex?: number | undefined
  emitterKind?: 'frozenorb' | 'meteor_controller' | 'blizzard_controller' | undefined
  subMissileIdx?: number | undefined
  startedAtMs?: number | undefined
  startedAtTick?: number | undefined
  sourceSkillId?: number | undefined
  skillLevel?: number | undefined
  lastBlazeX?: number | undefined
  lastBlazeY?: number | undefined
  blazeUntilTick?: number | undefined
  blazeSkillLevel?: number | undefined
  armageddonUntilTick?: number | undefined
  /** S2C 0x98 value stored at pMonsterData+0x40 (D2Client.dll 0x6fafc3c0; evilhut only). */
  monsterData40?: number | undefined
  armageddonSkillLevel?: number | undefined
  hurricaneUntilTick?: number | undefined
  hurricaneSkillLevel?: number | undefined
  /**
   * Client-predicted timed states (stateId -> frameCount at which it ends). Only states the client set itself
   * live here; a server 0xA8 / 0xA9 for the same state drops the entry (server owns the lifetime).
   */
  predictedStateUntilTick?: Map<number, number> | undefined
  /**
   * Subset of currently predicted states whose `States.txt` `onsound` was already emitted optimistically by
   * the predictor (e.g. offline curse prediction), so a confirming `0xA7`/`0xA8` neither double-plays nor
   * suppresses `onsound` for predicted states that stayed silent.
   */
  predictedStateOnSoundPlayed?: Set<number> | undefined
  modeStartedAtMs?: number | undefined
  animStartedAtMs?: number | undefined
  private _modeUntilMs?: number | undefined
  get modeUntilMs(): number | undefined {
    return this._modeUntilMs
  }
  set modeUntilMs(value: number | undefined) {
    const had = this._modeUntilMs !== undefined
    this._modeUntilMs = value
    const has = value !== undefined
    if (had !== has && this._indexHooks !== undefined) {
      this._indexHooks.onModeUntilChange(this, has)
    }
  }
  modeDurationMs?: number | undefined
  modeElapsedMs?: number | undefined
  animStepSpeed256?: number | undefined
  animEffRate?: number | undefined
  lastSoundTick?: number | undefined
  initSoundPlayed?: boolean | undefined
  /** MonsterData+0x16 rank flags (0x02 superunique, 0x04 champion, 0x08 unique, 0x10 minion), separate from dwFlags. */
  monsterDataFlags = 0
  /** D2UnitStrc.dwFlagsEx (e.g. bit 25 = 0x2000000 expansion flag, bit 7 = 0x80 selectable/visible). */
  flagsEx = 0x80
  /** D2Client.dll 0x6FB57B32 gfx+0x34 base palette index (distinct from current gfx+0x38 paletteIndex). */
  basePaletteIndex?: number | undefined
  /** D2Client.dll 0x6FB570C0 / 0x6FB77B00 3D trajectory state (boneprison1..4, izualghost, tyrael3). */
  trajectory3d?: {
    x: number
    y: number
    z: number
    vx: number
    vy: number
    vz: number
    tx: number
    ty: number
    tz: number
    flags: number
  } | undefined
  /** D2Client.dll 0x6FAD3803..0x6FAD3844 `[unit+0x80]`: Cain's Gibbet (classId 26) help sound stamp. */
  cainGibbetSoundPlayed?: boolean | undefined
  /** D2Client.dll 0x6FAD3D04: last tick a footstep sound fired for 2/3*stepTicks debounce. */
  lastFootstepTick?: number | undefined
  /** D2Client.dll 0x6FAD2D81 `[unit+0x7C]`: last tick a mode/block sound played on this unit. */
  lastModeSoundTick?: number | undefined
  /** Objects: unit `+0x70`/`+0x74` of D2Client 0x6fad37e0 — last mode the object sound handler saw. */
  objectSoundMode?: number | undefined
  /** Objects: unit `+0x78` active looping mode-bound sound ID (0x6fad37e0 / 0x6fad3070, #998). */
  objectLoopSoundId?: number | undefined
  /**
   * 1.13c `pUnit->pSeed` (`+0x20`, `{ dwLowSeed, dwHighSeed }`) and `pUnit->dwInitSeed` (`+0x1c`).
   * Allocated at `{ lo: 1, hi: 666 }` via `SEED_InitSeed` (`0x6fd85e10` -> `0x6fd51010`), then
   * re-seeded from the active client room (`pRoom1->pSeed` `[+0x6c, +0x70]`) via `SEED_InitLowSeed`
   * in `0x6fb57400` / `0x6fb57630` / `0x6fb57780`.
   */
  readonly seed: D2SeedStrc = { lo: 1, hi: 666 }
  initSeed = 1
  private _queuedPackets?: QueuedUnitPacket113c[] | undefined
  /**
   * 1.13c `pUnit+0xd8`: per-unit FIFO packet queue (`0x6fb5ce20` -> `0x6fb5bc60` / `0x6fb5bc40` ->
   * `0x6fb5c630` enqueue on the 14 unit-queued S2C opcodes `0x0C..0x10`, `0x4C..0x4D`, `0x67..0x6D`,
   * and `0x6fadb1e0` -> `0x6fadb290` -> `0x6fb5bc20` drain at the end of the unit's 25 Hz tick, #1708).
   */
  get queuedPackets(): QueuedUnitPacket113c[] {
    return this._queuedPackets ?? (this._queuedPackets = [])
  }
  get hasQueuedPackets(): boolean {
    return this._queuedPackets !== undefined && this._queuedPackets.length > 0
  }
  clearQueuedPackets(): void {
    if (this._queuedPackets !== undefined) this._queuedPackets.length = 0
  }
  private _objectLight: ObjectLight113c | null = null
  /**
   * Objects: unit+0x64, the type-2 light owned by the object. Only SetObjectLight 0x6fad4920
   * (`world/object-light.ts`) writes it; a unit removal drops it with the unit. `null` = no light.
   */
  get objectLight(): ObjectLight113c | null {
    return this._objectLight
  }
  set objectLight(value: ObjectLight113c | null) {
    const had = this._objectLight !== null
    this._objectLight = value
    const has = value !== null
    if (had !== has && this._indexHooks !== undefined) {
      this._indexHooks.onObjectLightChange(this, has)
    }
  }
  /** Objects: `[unit+0xD4]` timer of the Objects.txt ClientFn handlers (0 for a new unit, object-client-fn-113c.ts). */
  clientFnTimer = 0
  /** Objects: `[unit+0xC8]` init flag of the ClientFn handlers. */
  clientFnInit = 0
  /** Objects: animation frame (unit+0x44, 8.8) and speed (unit+0x4C) as D2Common #10595 sets them. */
  objectAnim?: ObjectAnim113c | undefined
  private _stats?: StatList | undefined
  private _states?: UnitStateSet | undefined
  private _skills?: Map<number, number> | undefined
  private _skillBonuses?: Map<number, number> | undefined
  private _defaultSkills?: Map<number, number> | undefined
  private _skillQuantities?: Map<number, number> | undefined
  get stats(): StatList {
    return this._stats ?? (this._stats = new StatList())
  }
  get hasStats(): boolean {
    return this._stats !== undefined
  }
  get statCombatRevision(): number {
    return this._stats !== undefined ? this._stats.combatRevision : -1
  }
  get states(): UnitStateSet {
    return this._states ?? (this._states = new UnitStateSet())
  }
  get hasStates(): boolean {
    return this._states !== undefined && this._states.size > 0
  }
  hasState(stateId: number): boolean {
    return this._states !== undefined && this._states.has(stateId)
  }
  get stateRevision(): number {
    return this._states !== undefined ? this._states.revision : 0
  }
  /** Per-unit native skill base levels (`pUnit->pInfo->pFirstSkill`, `D2Client.dll 0x6fb5c910` -> `D2Common.#10302`). */
  get skills(): Map<number, number> {
    return this._skills ?? (this._skills = new Map<number, number>())
  }
  get hasSkills(): boolean {
    return this._skills !== undefined && this._skills.size > 0
  }
  /** Per-unit native skill level bonus (`[pSkill+0x2c]`, adjusted by `S2C 0x93` `0x6fb50c40` -> `D2Common.#10886`, clamped >= 0). */
  get skillBonuses(): Map<number, number> {
    return this._skillBonuses ?? (this._skillBonuses = new Map<number, number>())
  }
  /** Class default skills seeded on player creation (`D2Client.dll 0x6fac91e0` -> `D2Common.#10506`). */
  get defaultSkills(): Map<number, number> {
    return this._defaultSkills ?? (this._defaultSkills = new Map<number, number>())
  }
  /** Per-unit native skill quantities (`[pSkill+0x30]`, `D2Client.dll 0x6fb5c800` -> `D2Common.#10252`, disjoint from item stat 204 charges). */
  get skillQuantities(): Map<number, number> {
    return this._skillQuantities ?? (this._skillQuantities = new Map<number, number>())
  }
  /** Assigned left/right skill & owner item GUID (`D2Client.dll 0x6fb5c780` -> `D2Common.#10546`/`#10978`, undefined = native `-1`). */
  leftSkill?: number | undefined
  leftSkillItemId?: number | undefined
  rightSkill?: number | undefined
  rightSkillItemId?: number | undefined
  /** Monotonic per-unit count of `D2Client.dll 0x6fb32fe0` equipment refreshes (stats 0/2/12, `0x47`/`0x48`, `0x7D`, `0x92`). */
  equipmentRecalcSeq = 0
  /** Monotonic per-unit count of `D2Client.dll 0x6fb19a90`/`0x6fb1a220` visual component unload/reload refreshes (`0x7D`, `0x6fb32fe0`). */
  componentRefreshSeq = 0
  private _deactivatedItemIds?: Set<number> | undefined
  /** Item IDs whose owner statlist/set bonus was deactivated via `D2Common.#11127`/`#10600` (`S2C 0x7D` flag `0x100` adds, `0x200` removes). */
  get deactivatedItemIds(): Set<number> {
    return this._deactivatedItemIds ?? (this._deactivatedItemIds = new Set<number>())
  }
  get hasDeactivatedItemIds(): boolean {
    return this._deactivatedItemIds !== undefined && this._deactivatedItemIds.size > 0
  }
  /** Monotonic per-unit count of `D2Common.#10600` owner item-statlist sync calls (`S2C 0x7D`). */
  itemStatSyncSeq = 0
  /** Monotonic per-unit count of `D2Common.#10819` animation/velocity refreshes (`S2C 0x7C` for unit types `0..3`, skipped for `4..5`). */
  animRefreshSeq = 0
  /** Monotonic per-unit count of `D2Common.#10418` passive-skill refreshes (`S2C 0x93` `0x6fb50d95`). */
  passiveSkillRefreshSeq = 0
  /** Most recent S2C `0x99`/`0x9A` triggered skill executed via `D2Client.dll 0x6fb79030`. */
  lastTriggeredSkill?: TriggeredSkillRecord113c | undefined
  /**
   * Param1..4 of the unit's used skill as snapshotted by `SkillCltStFunc[20]/[21]/[29]/[30]/[31]/[34]/[36]/[40]/[42]/[50]/[51]`
   * through `D2Common.#10243 / #10554 / #10748 / #11031`.
   * Kept on the unit so a Do or force-stop (`0x6FB77290`, item cast `0x6FB79030`) still reads them without a cast state.
   */
  usedSkillParams?:
    | {
        readonly skillId: number
        readonly param1: number
        readonly param2: number
        readonly param3?: number
        readonly param4?: number
      }
    | undefined
  /**
   * Temporary `[pUnit+0x28]` parameter saved, populated, and restored by S2C `0xA3` dispatchers
   * `0x6FB51B10` (non-progressive: `ev.flag & 0xff`, or `ev.x >>> 0` when `x !== 0 && y === 0`) and
   * `0x6FB52950` (progressive: `ev.x >>> 0` when `x !== 0 && y === 0`); consumed by `CltDo[91]` (`0x6FB795CC`).
   */
  skillEventParam28?: number | undefined
  /** @internal */ _cltDo43AnimTick?: number | undefined
  /** @internal */ _cltNewSubtile?: boolean | undefined
  /** @internal */ _frameAcc256?: number | undefined
  /** @internal */ _isMultishotCopy?: boolean | undefined
  /** @internal */ _lastFootstepTick?: number | undefined
  /** @internal */ _lastModeMissileMode?: number | undefined
  /** @internal */ _lastModeSoundTick?: number | undefined
  /** @internal */ _lastNeutralSoundTick?: number | undefined
  /** @internal */ _lastSetFrame?: number | undefined
  /** @internal */ _monUniqueFiredKeys?: Set<string> | undefined
  /** @internal */ _spiderLayLastSubX?: number | undefined
  /** @internal */ _spiderLayLastSubY?: number | undefined
  /** @internal */ _spiderLayNpcTick?: number | undefined
  /** @internal */ _vineSavedX?: number | undefined
  /** @internal */ _vineSavedY?: number | undefined
  /** @internal */ _wasMovingThisTick?: boolean | undefined
  /** @internal */ activateFrame?: number | undefined
  /** @internal */ armageddonSkillId?: number | undefined
  /** @internal */ chargeCounts?: Map<number, number> | undefined
  /** @internal */ cltDo46PerpDx?: number | undefined
  /** @internal */ cltDo46PerpDy?: number | undefined
  /** @internal */ curseCenterWave0Spawned?: boolean | undefined
  /** @internal */ feralRageCharges?: number | undefined
  /** @internal */ lastCollideUnitId?: number | undefined
  /** @internal */ lobPeakAltitude?: number | undefined
  /** @internal */ maulCharges?: number | undefined
  /** @internal */ perpDx?: number | undefined
  /** @internal */ perpDy?: number | undefined
  /** @internal */ redeemed?: boolean | undefined
  /** @internal */ shrineOperateSoundEmittedBy0x15?: boolean | undefined
  /** @internal */ spiderTrailActive?: boolean | undefined

  get objectMeta(): CanonicalObjectMeta | undefined {
    return this.unitType === 'object' ? CANONICAL_113C_OBJECTS[this.classId] : undefined
  }

  constructor(snapshot: UnitSnapshot) {
    SEED_InitSeed(this.seed)
    this.unitType = unitTypeFromId(snapshot.unitType)
    this.id = snapshot.id
    this.key = `${this.unitType}:${this.id}`
    this.classId = snapshot.classId >= 0 ? snapshot.classId : 0
    this.isNpc = this.unitType === 'monster' && isTownNpcHcIdx(this.classId)
    const npcDesc = this.isNpc ? getTownNpcDescriptorByHcIdx(this.classId) : undefined
    this.name =
      snapshot.name && snapshot.name.length > 0
        ? snapshot.name
        : (npcDesc?.displayName ?? snapshot.name)
    if (npcDesc && !this.nameZh) {
      this.nameZh = getLocalizedNpcName(npcDesc, 'CHI')
    }
    this.x = snapshot.x
    this.y = snapshot.y
    this.lifePct = snapshot.lifePct ?? 128
    const defaultMode =
      this.unitType === 'monster'
        ? this.lifePct <= 0
          ? 12
          : 1
        : this.unitType === 'player'
          ? 5
          : this.unitType === 'item'
            ? 3
            : 0
    this.mode = snapshot.mode ?? defaultMode
    // D2Client.dll 0x6FB55440 (UNIT_IsDead): dead state is determined ONLY by UNITFLAG_ISDEAD (0x10000)
    // or death/dead anim modes (monster 0/12, player 0/17) — never by lifePct <= 0 in living modes.
    if (
      this.unitType === 'monster' &&
      (this.mode === 0 || this.mode === 12 || ((snapshot.flags ?? 0) & 0x10000) !== 0)
    ) {
      this._monsterDead = true
    }
    const initialDir = snapshot.direction ?? 0
    this._turnState = createUnitTurnState(initialDir)
    this.flags = snapshot.flags ?? 0
    this.hidden = Boolean(snapshot.hidden)
    this.warpId = snapshot.warpId ?? (this.unitType === 'tile' ? this.classId : undefined)
    this.objectState = snapshot.objectState
    this.interactType = snapshot.interactType
    const isMonster = this.unitType === 'monster'
    const monRankFlags =
      isMonster && (this.flags & 0x200) === 0 && (this.flags & 0x10000) === 0 ? this.flags : 0
    this.monsterDataFlags = monRankFlags
    this.isChampion = snapshot.isChampion ?? (isMonster && (monRankFlags & 0x04) !== 0 ? true : undefined)
    this.isUnique = snapshot.isUnique ?? (isMonster && (monRankFlags & 0x08) !== 0 ? true : undefined)
    this.isSuperUnique = snapshot.isSuperUnique ?? (isMonster && (monRankFlags & 0x02) !== 0 ? true : undefined)
    this.isMinion = snapshot.isMinion ?? (isMonster && (monRankFlags & 0x10) !== 0 ? true : undefined)
    this.superUniqueId = snapshot.superUniqueId
    this.bossMods = snapshot.bossMods
    if (snapshot.monUMods !== undefined) {
      this.monUMods = snapshot.monUMods
      if (!this.bossMods) {
        this.bossMods = Array.from(resolveMonsterUModIds(snapshot.monUMods))
      }
    }
    const snapAip1 = (snapshot as { aip1?: unknown }).aip1
    if (typeof snapAip1 === 'number') {
      this.aip1 = snapAip1
    }
    this.tempSummonExpireTick = snapshot.tempSummonExpireTick
    this.nameSeed = snapshot.nameSeed
    this.compVariants = snapshot.compVariants
    this.ownerType = snapshot.ownerType !== undefined ? unitTypeFromId(snapshot.ownerType) : undefined
    this.ownerId = snapshot.ownerId
    this.monsterOwnerId = snapshot.monsterOwnerId
    this.playerOwnerId = snapshot.playerOwnerId
    if (snapshot.states && snapshot.states.length > 0) {
      this.states.replaceAll(snapshot.states)
    }
  }

  get kind(): UnitTypeName {
    return this.unitType
  }

  get dir(): number {
    return this.direction
  }

  set dir(v: number) {
    this.setDirection(v)
  }

  get turnStepDir(): number {
    return this._turnState.stepDir
  }

  get quality(): number | undefined {
    return this.itemQuality
  }

  set quality(v: number | undefined) {
    this.itemQuality = v
  }

  /**
   * Snap both `direction` and `targetDirection` immediately (`bInstant = 1`).
   */
  setDirection(dir64: number): void {
    snapUnitTurnDirection(this._turnState, dir64)
  }

  /**
   * Set `targetDirection` (`bInstant = 0` by default, or `bInstant = 1` when `instant = true`).
   */
  setTargetDirection(targetDir64: number, instant = false): void {
    setUnitTargetDirection(this._turnState, targetDir64, instant)
  }

  /**
   * Turn toward `(targetX, targetY)` (`bInstant = 0` by default).
   */
  faceToward(targetX: number, targetY: number, instant = false): number {
    targetUnitTurnTowardPoint(this._turnState, this.x, this.y, targetX, targetY, instant)
    return this._turnState.targetDir64
  }

  /**
   * Advance the 25Hz (`40ms`) turn accumulator by `dtMs` milliseconds (`D2Common.#10603`).
   */
  advanceTurn(dtMs: number): number {
    advanceUnitTurnByDtMs(this._turnState, dtMs)
    return this._turnState.dir64
  }

  advanceTurnByDtMs(dtMs: number): number {
    return this.advanceTurn(dtMs)
  }

  /**
   * Advance the unit turn state by one 25Hz tick (`D2Common.#10603`).
   */
  stepTurnTick(): number {
    return this.stepTurnTicks(1)
  }

  /**
   * Advance the unit turn state by `ticks` 25Hz ticks (`D2Common.#10603`).
   */
  stepTurnTicks(ticks = 1): number {
    advanceUnitTurnByTicks(this._turnState, ticks)
    return this._turnState.dir64
  }

  /**
   * Synchronize `direction` and `targetDirection` from external motion state (`RemoteEntityInterpolator` / `LocalMovementPredictor`).
   */
  syncTurnState(dir64: number, targetDir64: number, stepDir?: number): void {
    assertDir64(dir64, 'dir64')
    assertDir64(targetDir64, 'targetDir64')
    if (
      stepDir !== undefined &&
      (!Number.isInteger(stepDir) ||
        (stepDir !== 0 &&
          stepDir !== 1 &&
          stepDir !== -1 &&
          stepDir !== 4 &&
          stepDir !== -4 &&
          stepDir !== 8 &&
          stepDir !== -8))
    ) {
      throw new RangeError(
        `stepDir must be a valid 1.13c turn step (0, ±1, ±4, ±8), got ${String(stepDir)}`,
      )
    }
    if (dir64 === targetDir64) {
      this._turnState.stepDir = 0
      this._turnState.turnTickRemainderMs = 0
    } else if (stepDir !== undefined && stepDir !== 0) {
      this._turnState.stepDir = stepDir
    } else if (this._turnState.targetDir64 !== targetDir64 || this._turnState.stepDir === 0) {
      this._turnState.stepDir = TURN_STEP_TABLE_113C[(targetDir64 - dir64) & 0x3f]!
    }
    this._turnState.dir64 = dir64
    this._turnState.targetDir64 = targetDir64
  }

  updateFromSnapshot(snapshot: UnitSnapshot): void {
    if (snapshot.classId >= 0) {
      this.classId = snapshot.classId
      this.isNpc = this.unitType === 'monster' && isTownNpcHcIdx(this.classId)
      if (this.isNpc && (!this.name || !this.nameZh)) {
        const npcDesc = getTownNpcDescriptorByHcIdx(this.classId)
        if (npcDesc) {
          if (!this.name) this.name = npcDesc.displayName
          if (!this.nameZh) this.nameZh = getLocalizedNpcName(npcDesc, 'CHI')
        }
      }
    }
    if (snapshot.name !== undefined && (this.unitType === 'player' || snapshot.name.length > 0)) {
      this.name = snapshot.name
    }
    if (snapshot.x !== 0 || snapshot.y !== 0) {
      this.x = snapshot.x
      this.y = snapshot.y
    }
    if (snapshot.mode !== undefined) {
      this.mode = snapshot.mode
    }
    if (snapshot.direction !== undefined) {
      this.setDirection(snapshot.direction)
    }
    if (snapshot.lifePct !== undefined) {
      this.lifePct = snapshot.lifePct
      if (snapshot.mode === undefined && this.unitType === 'monster') {
        if (this.lifePct <= 0) {
          this.mode = 12
        } else if (this.mode === 0 || this.mode === 12) {
          this.mode = 1
        }
      }
    }
    if (snapshot.flags !== undefined) {
      this.flags = snapshot.flags
      if (this.unitType === 'monster') {
        // Keep D2UnitStrc.dwFlags (0x200 hireling, 0x10000 dead, etc.) separate from MonsterData+0x16 rank flags.
        const monRankFlags =
          (snapshot.flags & 0x200) === 0 && (snapshot.flags & 0x10000) === 0 ? snapshot.flags : 0
        this.monsterDataFlags = monRankFlags
        if (snapshot.isChampion !== undefined) this.isChampion = snapshot.isChampion
        else if (monRankFlags !== 0) this.isChampion = (monRankFlags & 0x04) !== 0
        if (snapshot.isUnique !== undefined) this.isUnique = snapshot.isUnique
        else if (monRankFlags !== 0) this.isUnique = (monRankFlags & 0x08) !== 0
        if (snapshot.isSuperUnique !== undefined) this.isSuperUnique = snapshot.isSuperUnique
        else if (monRankFlags !== 0) this.isSuperUnique = (monRankFlags & 0x02) !== 0
        if (snapshot.isMinion !== undefined) this.isMinion = snapshot.isMinion
        else if (monRankFlags !== 0) this.isMinion = (monRankFlags & 0x10) !== 0
        if (!this.isSuperUnique && snapshot.superUniqueId === undefined) {
          this.superUniqueId = undefined
        }
        if (
          !this.isChampion &&
          !this.isUnique &&
          !this.isSuperUnique &&
          snapshot.bossMods === undefined &&
          snapshot.monUMods === undefined
        ) {
          this.bossMods = undefined
          this.monUMods = undefined
          if (snapshot.nameSeed === undefined) {
            this.nameSeed = undefined
          }
        }
      }
    }
    if (snapshot.isMinion !== undefined) {
      this.isMinion = snapshot.isMinion
    }
    if (snapshot.warpId !== undefined) {
      this.warpId = snapshot.warpId
    } else if (this.unitType === 'tile' && this.warpId === undefined && this.classId >= 0) {
      this.warpId = this.classId
    }
    if (snapshot.objectState !== undefined) {
      this.objectState = snapshot.objectState
    }
    if (snapshot.interactType !== undefined) {
      this.interactType = snapshot.interactType
    }
    if (snapshot.hidden !== undefined) {
      this.hidden = snapshot.hidden
    }
    if (snapshot.isChampion !== undefined) {
      this.isChampion = snapshot.isChampion
    }
    if (snapshot.isUnique !== undefined) {
      this.isUnique = snapshot.isUnique
    }
    if (snapshot.isSuperUnique !== undefined) {
      this.isSuperUnique = snapshot.isSuperUnique
    }
    if (snapshot.superUniqueId !== undefined) {
      this.superUniqueId = snapshot.superUniqueId
    }
    if (snapshot.bossMods !== undefined) {
      this.bossMods = snapshot.bossMods
    }
    if (snapshot.monUMods !== undefined) {
      this.monUMods = snapshot.monUMods
      if (snapshot.bossMods === undefined) {
        this.bossMods = Array.from(resolveMonsterUModIds(snapshot.monUMods))
      }
    }
    const snapAip1 = (snapshot as { aip1?: unknown }).aip1
    if (typeof snapAip1 === 'number') {
      this.aip1 = snapAip1
    }
    if (snapshot.tempSummonExpireTick !== undefined) {
      this.tempSummonExpireTick = snapshot.tempSummonExpireTick
    }
    if (snapshot.nameSeed !== undefined) {
      this.nameSeed = snapshot.nameSeed
    }
    if (snapshot.compVariants !== undefined) {
      this.compVariants = snapshot.compVariants
    }
    if (snapshot.ownerType !== undefined) {
      this.ownerType = unitTypeFromId(snapshot.ownerType)
    }
    if (snapshot.ownerId !== undefined) {
      this.ownerId = snapshot.ownerId
    }
    if (snapshot.monsterOwnerId !== undefined) {
      this.monsterOwnerId = snapshot.monsterOwnerId
    }
    if (snapshot.playerOwnerId !== undefined) {
      this.playerOwnerId = snapshot.playerOwnerId
    }
    if (snapshot.states !== undefined) {
      this.states.replaceAll(snapshot.states)
    }
    if (this.dead) {
      this.moveMode = 'stop'
      this.targetX = this.x
      this.targetY = this.y
      this.setDirection(this.direction)
    }
  }

  applyMove(
    mode: 'walk' | 'run' | 'knockback' | 'stop',
    to: Pt,
    from?: Pt,
    target?: UnitRef,
  ): void {
    if (this.dead) return
    if (from && (from.x !== 0 || from.y !== 0)) {
      this.x = from.x
      this.y = from.y
    }
    if (to.x !== 0 || to.y !== 0) {
      if (mode !== 'stop' || Math.hypot(to.x - this.x, to.y - this.y) > 0.15) {
        this.faceToward(to.x, to.y, false)
      }
    }
    this.moveMode = mode
    if (!this.dead && (this.unitType === 'monster' || this.unitType === 'player')) {
      if (mode === 'stop') {
        this.mode = 1
      } else if (mode === 'run') {
        this.mode = this.unitType === 'monster' ? 15 : 3
      } else if (mode === 'knockback') {
        this.mode = this.unitType === 'monster' ? 13 : 19
      } else {
        this.mode = 2
      }
    }
    this.targetX = to.x
    this.targetY = to.y
    this.targetUnit = target
    if (to.x !== 0 || to.y !== 0) {
      this.x = to.x
      this.y = to.y
    }
  }

  hitBox?: { left: number; top: number; width: number; height: number } | undefined

  getHitBox(): { left: number; top: number; width: number; height: number } {
    const base = this.computeBaseHitBox113c()
    // D2Client.dll 0x6FB5687B..0x6FB568B5: offset screen bounding rect by GetScreenX (+0x34)
    // and GetScreenY (+0x38) + GetScreenZ (+0x3c, = -(z >> 11)).
    if (this.traj3d === undefined) return base
    const sx = getTraj3dScreenX113c(this.traj3d)
    const sy = getTraj3dScreenY113c(this.traj3d) + getTraj3dScreenZ113c(this.traj3d)
    if (sx === 0 && sy === 0) return base
    return {
      left: base.left + sx,
      top: base.top + sy,
      width: base.width,
      height: base.height,
    }
  }

  private computeBaseHitBox113c(): { left: number; top: number; width: number; height: number } {
    if (this.hitBox) return this.hitBox
    switch (this.unitType) {
      case 'monster': {
        // 1.13c D2Client 0x6fb56a77..0x6fb56b00 -> 0x6fab1a80 / 0x6fab1af0 / 0x6fab1b50 (D2Common.#10175 + #10350):
        const eff = resolveEffectiveUnitGfx113c({
          unitType: 'monster',
          classId: this.classId,
          mode: this.mode,
          states: this.states,
        })
        if (eff.unitType === 'monster') {
          // MonStats2.txt BoxLeft/BoxTop/BoxWidth/BoxHeight when noGfxHitTest == 1 (`D2Common.#10628`).
          const noGfxBox = NO_GFX_HIT_BOX_BY_CLASS_ID_113C.get(eff.classId)
          if (noGfxBox !== undefined) {
            return {
              left: noGfxBox.left,
              top: noGfxBox.top,
              width: noGfxBox.width,
              height: noGfxBox.height,
            }
          }
        }
        const isDisguiseClone = eff.transformed && eff.unitType === 'player'
        const explicitToken = (this as { token?: string }).token
        const wclass =
          (isDisguiseClone && this.ownerWeaponClass ? this.ownerWeaponClass : undefined) ??
          (this as { weaponClass?: string }).weaponClass ??
          (this as { wclass?: string }).wclass
        let resolvedSeqMode = this.mode === 14 ? this.activeSeqMode : undefined
        if (resolvedSeqMode === undefined && this.mode === 14 && this.castState !== undefined) {
          const monSeq = resolveMonsterSequenceFrame113c(
            this.classId,
            this.castState.elapsedMs ?? 0,
            this.castState.stepSpeed256 ?? 256,
            this.castState.skillId,
          )
          if (monSeq) {
            const monClipToMode: Record<string, number> = {
              dt: 0, nu: 1, wl: 2, gh: 3, a1: 4, a2: 5, bl: 6, sc: 7,
              s1: 8, s2: 9, s3: 10, s4: 11, dd: 12, kb: 13, sq: 14, rn: 15,
            }
            resolvedSeqMode = monClipToMode[monSeq.clipKey.toLowerCase()]
          }
        }
        return getMonsterCofHitBox113c(
          this.classId,
          this.mode,
          wclass,
          explicitToken,
          resolvedSeqMode,
          this.states,
        )
      }
      case 'player': {
        // 1.13c D2Client 0x6fb56b00 -> 0x6fb1a550 -> 0x6fab1af0 (D2Common.#10175 + #10350): COF box ±16 px.
        const wclass =
          (this as { weaponClass?: string }).weaponClass ??
          (this as { wclass?: string }).wclass ??
          'hth'
        let resolvedSeqMode = this.mode === 18 ? this.activeSeqMode : undefined
        if (resolvedSeqMode === undefined && this.mode === 18 && this.castState !== undefined) {
          const seqFrame = resolveSkillSequenceFrame(
            this.castState.skillId,
            wclass,
            Math.floor((this.castState.elapsedMs ?? 0) / 40),
            this.castState.stepSpeed256 ?? 256,
          )
          resolvedSeqMode = seqFrame?.mode
        }
        return getPlayerCofHitBox113c(this.classId, this.mode, wclass, undefined, resolvedSeqMode, this.states)
      }
      case 'object': {
        return getObjectHitBox113c(this.classId, this.mode)
      }
      case 'tile': {
        // 1.13c D2Client 0x6fb56bbb -> 0x6fb557e0 (D2Common.#10864):
        // UNIT_TILE (5) hit-testing uses LvlWarp.txt SelectX/SelectY/SelectDX/SelectDY strictly;
        // missing LvlWarp records or non-positive SelectDX/SelectDY are unclickable (width=0, height=0).
        const warpId = this.warpId ?? this.classId
        if (typeof warpId === 'number' && warpId >= 0) {
          const bounds = resolveLvlWarpBoundsStrict113c(warpId)
          if (bounds !== null) {
            return {
              left: bounds.selectX,
              top: bounds.selectY,
              width: bounds.selectDX,
              height: bounds.selectDY,
            }
          }
        }
        return { left: 0, top: 0, width: 0, height: 0 }
      }
      case 'item':
        return { left: -16, top: -16, width: 32, height: 24 }
      default:
        return { left: -24, top: -48, width: 48, height: 48 }
    }
  }

  get dead(): boolean {
    // D2Client.dll 0x6FB55440 (UNIT_IsDead): returns true iff (dwFlags & 0x10000) != 0 for ANY
    // unit type, OR (type == 0 && (mode == 0 || mode == 17)), OR (type == 1 && (mode == 0 || mode == 12)).
    // Never checks lifePct <= 0 on living modes.
    if ((this.flags & 0x10000) !== 0) {
      return true
    }
    if (this.unitType === 'monster') {
      return this._monsterDead || this.mode === 0 || this.mode === 12
    }
    if (this.unitType === 'player') {
      return this.mode === 0 || this.mode === 17
    }
    return false
  }

  set dead(v: boolean) {
    if (v) {
      this.flags = (this.flags | 0x10000) >>> 0
      if (this.unitType === 'monster') {
        this._monsterDead = true
      }
      this.lifePct = 0
      if (this.unitType === 'monster' && this.mode !== 0 && this.mode !== 12) {
        this.mode = 12
      } else if (this.unitType === 'player' && this.mode !== 0 && this.mode !== 17) {
        this.mode = 17
      }
      this.moveMode = 'stop'
      this.targetX = this.x
      this.targetY = this.y
      this.setDirection(this.direction)
    } else {
      // D2Client.dll 0x6fb56210: clearing dead state clears UNITFLAG_ISDEAD (0x10000).
      this.flags = (this.flags & ~0x10000) >>> 0
      if (this.unitType === 'monster') {
        this._monsterDead = false
      }
      if (this.lifePct <= 0) {
        this.lifePct = 128
      }
      if (this.unitType === 'monster' && (this.mode === 0 || this.mode === 12)) {
        this.mode = 1
      } else if (this.unitType === 'player' && (this.mode === 0 || this.mode === 17)) {
        this.mode = 1
      }
    }
  }

  /**
   * Explicitly revive a dead monster (only called on authoritative resurrection signals:
   * `STATE_REVIVE = 96` or `SKILLS_SrvDo097_Resurrect` / self-resurrect on a corpse).
   */
  reviveMonster(lifePct = 128, mode = 1): void {
    this.flags = (this.flags & ~0x10000) >>> 0
    this._monsterDead = false
    this.lifePct = Math.max(1, Math.min(128, Math.round(lifePct)))
    this.mode = mode === 0 || mode === 12 ? 1 : mode
    this.deathFxTriggered = false
  }

  get moving(): boolean {
    if (this.dead) return false
    if (this.moveMode && this.moveMode !== 'stop') return true
    if (this.targetX !== undefined && this.targetY !== undefined) {
      return Math.hypot(this.targetX - this.x, this.targetY - this.y) > 1e-4
    }
    return false
  }

  set moving(v: boolean) {
    if (!v) {
      this.moveMode = 'stop'
      // D2Common.dll 0x6FD86030 (PATH_AllocDynamicPath) leaves tTargetCoord (+0x10/+0x12) at (0, 0)
      // on freshly created units; only clamp an existing target coordinate when stopping movement
      // so `0x6FB51340` still falls back to `0x6FB50B30` facing on idle units with no path target.
      if (this.targetX !== undefined || this.targetY !== undefined) {
        this.targetX = this.x
        this.targetY = this.y
      }
    } else if (!this.moveMode || this.moveMode === 'stop') {
      this.moveMode = 'walk'
    }
  }

  get lifePercent(): number {
    return Math.max(0, Math.min(100, Math.round((this.lifePct / 128) * 100)))
  }
}
