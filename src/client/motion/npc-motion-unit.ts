/**
 * Per-monster motion state (`NpcMotionUnit`) and host callback contract
 * for {@link NpcMotion}.
 */
import {
  type DynamicPath,
  type PathUnit,
  MONMODE_DEAD,
  MONMODE_DEATH,
  MONMODE_RUN,
  MONMODE_WALK,
  PATH_GetDirection,
  PATH_GetNewDirection,
  PATH_GetXPosition,
  PATH_GetYPosition,
  UNITFLAG_ISASYNC,
  UNITFLAG_ISDEAD,
  UNIT_MONSTER,
} from '../../common/path/index.ts'
import type { NpcCommandPayload113c } from '../../netproto/index.ts'
import { doesNpcModeMove113c } from './npc-motion-tables.ts'

type QueuedNpcItem =
  | {
      readonly kind: 'command'
      readonly npc: NpcCommandPayload113c
    }
  | {
      readonly kind: 'getHit'
      readonly mode: number
      readonly lifePct: number
      readonly hitClass?: number | undefined
    }

export class NpcMotionUnit implements PathUnit {
  readonly dwUnitType = UNIT_MONSTER
  dwClassId: number
  readonly dwUnitId: number
  dwAnimMode: number
  dwFlags: number
  dwFlagEx = 0
  pDynamicPath: DynamicPath | null = null
  pStaticPath = null
  readonly objectTxt = null

  /** Client copy of `STAT_VELOCITYPERCENT` (stat 67); initialized to 75 on `0xAC` (`0x6FAFD1FF`). */
  stat67 = 75
  /** Client copy of `STAT_ATTACKRATE` (stat 68); initialized to 100 on `0xAC`. */
  stat68 = 100
  /** Client copy of `STAT_OTHER_ANIMRATE` (stat 69); initialized to 100 on `0xAC`. */
  stat69 = 100
  /** `STAT_ITEM_FASTERATTACKRATE` (stat 93). */
  stat93 = 0
  /** `STAT_ITEM_FASTERMOVEVELOCITY` (stat 96). */
  stat96 = 0
  /** `STAT_ITEM_FASTERGETHITRATE` (stat 99). */
  stat99 = 0
  /** `STAT_ITEM_FASTERBLOCKRATE` (stat 102). */
  stat102 = 0
  /** `STAT_ITEM_FASTERCASTRATE` (stat 105). */
  stat105 = 0
  /** Cumulative `S2C 0xAC` Send-Other stat deltas preserved across `StateSet`/`StateEnd` recomputations. */
  assignDelta67 = 0
  assignDelta68 = 0
  assignDelta69 = 0
  assignDelta93 = 0
  assignDelta96 = 0
  assignDelta99 = 0
  assignDelta102 = 0
  assignDelta105 = 0
  /** `STAT_PIERCE_IDX` (stat `0x148` = 328): seeded to `(x + y) & 0xffff` on `0xAC`, incremented on `0x6D` (`0x6FB5F309..0x6FB5F320`). */
  stat148 = 0

  /** `unit+0x3C`: sequence speed in 8-bit fixed-point (`0x100` init per `0x6FD8285A`; `0` halts `MONMODE_SEQUENCE`). */
  wSeqSpeed = 0x100
  /** `unit+0x44`: animation frame in 8-bit fixed-point (`frame << 8`). */
  wFrame = 0
  /** `unit+0x48`: animation frame count in 8-bit fixed-point (`dwFrames << 8`). */
  wFrameCount = 8 << 8
  /** `unit+0x4C`: animation speed per tick (`int16`, 256 = 1 frame/tick). */
  wAnimSpeed = 256
  /** `unit+0x54`: action frame index. */
  wActionFrame = 0
  /** True when `#10595` (`initAnimStartFrame10595`) restarted the animation at frame 0 since the last update. */
  lastAnimRestarted = false

  /** `MonsterData+0x28`: bit 0 = local player is interacting with this town NPC (`0x6FACB0D6`). */
  npcInteractFlags = 0

  /** `unit+0x8C` / `unit+0x8E`: last authoritative server coordinates seen by `0x6FADA1B0`. */
  lastServerX = 0
  lastServerY = 0

  /** `unit+0xB0`: last hit class byte (`s[6]`). */
  hitClass = 0

  /** Last monster skill ID cast on this unit (used to distinguish `#162 MagottDown` vs `#161 MagottUp` in `MONMODE_SEQUENCE`). */
  lastSkillId = 0

  /** Latest life byte / percentage (`0..128`) from server packets. */
  lifeByte = 128

  /** `pMonsterData+0x17` flags (`D2Client.dll 0x6facfca0`: bit 0 set/cleared from `0x0C` cmd `0x06`/`0x13`). */
  monsterData17 = 0
  monsterData17Updated = false

  /** Granted client monster skills from MonUMod init (e.g. `0x6FACFC40` umod 26 -> `0xB8 MonTeleport`, mode 4). */
  monsterSkills?: Map<number, { readonly level: number; readonly mode: number }> | undefined

  /** Target unit reference stored by `0x6FB56040` (`unit` target fields). */
  targetUnitType = 0
  targetUnitId = 0

  /** Monster alignment (`UNITSTAT_alignment = 172`, `D2Client.dll 0x6FB559E0`: `2` = good/friendly). */
  alignment = 0

  /** Active states (e.g. `1` = `STATE_FREEZE`, `143` = `STATE_ATTACHED`). */
  readonly states = new Set<number>()

  /** Per-unit S2C packet FIFO (`unit+0xD8`, `0x6FB5C630` / `0x6FB5BC20`). */
  readonly queue: QueuedNpcItem[] = []

  constructor(params: {
    readonly unitId: number
    readonly classId: number
    readonly mode: number
    readonly isDead?: boolean | undefined
    readonly isAsync?: boolean | undefined
  }) {
    this.dwUnitId = params.unitId >>> 0
    this.dwClassId = params.classId | 0
    this.dwAnimMode = params.mode | 0
    let flags = 0
    if (params.isDead || params.mode === MONMODE_DEATH || params.mode === MONMODE_DEAD) {
      flags |= UNITFLAG_ISDEAD
    } else {
      // D2Client.dll 0x6FAFD396..0x6FAFD3FA: living monsters carry targetability bits 0x0E
      // (UNITFLAG_TARGETABLE 0x02 | UNITFLAG_CANBEATTACKED 0x04 | UNITFLAG_ISVALIDTARGET 0x08)
      // until cleared by CltSt[33] (0x6FB06BB0) / CltSt[37] (0x6FB069C0).
      flags |= 0x0e
    }
    if (params.isAsync) {
      flags |= UNITFLAG_ISASYNC
    }
    this.dwFlags = flags
  }

  /** Sub-tile X position in floating-point (`(dwPrecisionX - 0x8000) / 65536`). */
  get preciseX(): number {
    return this.pDynamicPath ? (this.pDynamicPath.dwPrecisionX - 0x8000) / 65536 : 0
  }

  /** Sub-tile Y position in floating-point (`(dwPrecisionY - 0x8000) / 65536`). */
  get preciseY(): number {
    return this.pDynamicPath ? (this.pDynamicPath.dwPrecisionY - 0x8000) / 65536 : 0
  }

  /** Integer sub-tile X (`PATH_GetXPosition`, `wPosX`). */
  get subtileX(): number {
    return PATH_GetXPosition(this.pDynamicPath)
  }

  /** Integer sub-tile Y (`PATH_GetYPosition`, `wPosY`). */
  get subtileY(): number {
    return PATH_GetYPosition(this.pDynamicPath)
  }

  /** Current 64-direction facing (`pDynamicPath->nDirection`). */
  get direction(): number {
    return this.pDynamicPath ? PATH_GetDirection(this.pDynamicPath) : 0
  }

  /** Target 64-direction facing (`pDynamicPath->nNewDirection`). */
  get targetDirection(): number {
    return this.pDynamicPath ? PATH_GetNewDirection(this.pDynamicPath) : 0
  }

  /** Current turn step (`pDynamicPath->nDiffDirection`, signed `int8`). */
  get turnStepDir(): number {
    return this.pDynamicPath ? (this.pDynamicPath.nDiffDirection << 24) >> 24 : 0
  }

  /** True when the monster is in `WL(2)` or `RN(15)` or has active path points in a moving mode. */
  get moving(): boolean {
    if ((this.dwFlags & UNITFLAG_ISDEAD) !== 0 || this.dwAnimMode === MONMODE_DEATH || this.dwAnimMode === MONMODE_DEAD) {
      return false
    }
    if (this.dwAnimMode === MONMODE_WALK || this.dwAnimMode === MONMODE_RUN) {
      return true
    }
    if (this.pDynamicPath && (this.pDynamicPath.dwFlags & 0x20) !== 0 && this.pDynamicPath.dwPathPoints > 0) {
      return doesNpcModeMove113c(this.dwClassId, this.dwAnimMode)
    }
    return false
  }
}

export interface NpcMotionHostCallbacks {
  /** Resolve a target unit (`unitType: 0` player or `1` monster) as a `PathUnit` for `0x6FADA070` / `0x6FADA0B0`. */
  resolveTargetUnit?(unitType: number, unitId: number): PathUnit | null
  /** Query whether sub-tile `(x, y)` is blocked when creating a synthetic room in unit tests without a LevelView. */
  isSubTileBlocked?(x: number, y: number): boolean
  /** Monotonically increasing revision counter for static/synthetic collision changes; avoids rescanning unchanged rooms every tick. */
  getCollisionRevision?(): number
  /** Query default frame count and AnimData speed for `(classId, mode)` when available. */
  getAnimMetrics?(
    classId: number,
    mode: number,
    unitId?: number,
  ): { readonly frameCount: number; readonly animSpeed: number } | undefined
  /** Called whenever a monster's position, mode, direction, target, or life changes. */
  onUnitUpdated?(unit: NpcMotionUnit, prevMode: number, animRestarted?: boolean): void
  /** Local player world sub-tile position for offscreen-both snap (0x6FB1E860) and idle town-NPC facing (0x6FAFF565). */
  getLocalPlayerPos?(): { readonly x: number; readonly y: number } | null
  /** MonUMod event dispatcher callback (`0x6FAD12F0`: ev0 exit, ev1 enter, ev2 tick, ev3 hit). */
  onMonUniqueEvent?(unit: NpcMotionUnit, evIdx: 0 | 1 | 2 | 3): void
  /** Attach server overlay on monster (e.g. `baseId === 304` cmd `0x0A` overlay `0xA9`). */
  onMonsterAttachOverlay?(unit: NpcMotionUnit, overlayId: number): void
  /** `evilhut` (528) mode-0 death hook spawning client object 478 in mode 2 (`0x6FAFF675`). */
  onEvilHutDeathObject?(unit: NpcMotionUnit): void
  /** `catapult1` (baseId 497) mode 4 end hook (`0x6FAFDB94`). */
  onCatapultMode4End?(unit: NpcMotionUnit): void
  /** `splEndDeath === 1` Fetish Shaman split hook (`0x6FAFE3D6`). */
  onSplEndDeathSplit?(unit: NpcMotionUnit): void
  /** `STATE_SPIDERLAY (22)` web-trail hook (`0x6FADA700 -> 0x6FB078F0`) on entering a new sub-tile. */
  onSpiderLayStep?(unit: NpcMotionUnit): void
}
