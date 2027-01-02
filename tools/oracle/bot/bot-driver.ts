/**
 * Deterministic Headless Gameplay Bot Driver (`#2055`) for `LocalKernelD2gsAdapter113c`.
 *
 * Strict Engineering Invariants:
 * 1. **Read-Only Observation**: Inspects world state exclusively through `kernel-observer.ts`
 *    (pure memory reads, zero kernel writes, zero RNG consumption, zero lazy room allocation).
 * 2. **C2S-Only Actions**: Every player action is emitted exclusively as genuine 1.13c C2S
 *    packets via `adapter.bridge.feedC2SPacket(clientId, bytes)` (automatically captured by
 *    `PlayRecorder113c`).
 * 3. **Fast Deterministic `stepFrame()` Loop**: Runs 25Hz game ticks at full CPU speed with
 *    zero `setTimeout`, zero `Math.random()`, zero `Date.now()`, zero `performance.now()`, and
 *    a strict `maxFrames` watchdog.
 * 4. **Mandatory Byte-Identical Replay Self-Check**: `finishAndExport()` replays the exported
 *    `PlayRecordingBundle113c` via `replayPlayRecording113c` and throws loudly if
 *    `firstMismatch !== null`.
 */

import type { ItemDataTables, LocalAreaBootstrapResolver } from '../../../src/netproto/index.ts'
import {
  LocalKernelD2gsAdapter113c,
  PlayRecorder113c,
  TOWN_AREA_IDS_113C,
  exportPlayRecording113c,
  replayPlayRecording113c,
  type PlayRecordingBundle113c,
  type PlayRecordingReplayResult113c,
} from '../../../src/server-host/index.ts'
import {
  C2S_UNIT_TYPE_MONSTER,
  C2S_UNIT_TYPE_OBJECT,
  C2S_UNIT_TYPE_TILE,
  encodeCainIdentifyAll,
  encodeInteractWithEntity,
  encodeLeftSkillOnLocation,
  encodeLeftSkillOnUnit,
  encodeNpcCancel,
  encodeNpcInit,
  encodeNpcMenuRequest,
  encodeNpcQuestMessage,
  encodePickupGroundItem,
  encodePickupInventoryToCursor,
  encodeRequestQuestLog,
  encodeRightSkillOnLocation,
  encodeRightSkillOnUnit,
  encodeRunToLocation,
  encodeSelectSkill,
  encodeUseBeltItem,
  encodeUseInventoryItem,
  encodeWaypointInteract,
  type SkillHand,
} from './c2s-encoders.ts'
import {
  MISSILE_LOS_COLLIDE_MASK_113C,
  isPlayerWaypointUnlocked,
  readActLevels,
  readActiveRooms,
  readActiveUnits,
  readGeneratedLevelRooms,
  readLoadedCollisionGrid,
  readPlayerInventoryItems,
  readPlayerState,
  type ObservedGroundItem,
  type ObservedMonster,
  type ObservedObject,
  type ObservedPlayerState,
  type ObservedRoom2,
  type ObservedPoint,
  type ObservedWarpTile,
} from './kernel-observer.ts'
import {
  bucketKey,
  chebyshevDist,
  distSq,
  findBestFrontierTile,
  findNearestWalkableTile,
  findPath,
  hasClearLine,
} from './pathfinder.ts'

/** Preferred combat skills in deterministic priority order when no explicit skill is specified. */
const PREFERRED_COMBAT_SKILLS: readonly {
  readonly skillId: number
  readonly hand: SkillHand
  readonly targetMode: 'location' | 'unit'
  readonly castRange: number
}[] = [
  // Sorceress AoE & ranged projectiles
  { skillId: 64, hand: 'right', targetMode: 'location', castRange: 14 }, // Frozen Orb
  { skillId: 47, hand: 'right', targetMode: 'location', castRange: 14 }, // Fire Ball
  { skillId: 59, hand: 'right', targetMode: 'location', castRange: 14 }, // Blizzard
  { skillId: 53, hand: 'right', targetMode: 'location', castRange: 14 }, // Chain Lightning
  { skillId: 49, hand: 'right', targetMode: 'location', castRange: 14 }, // Lightning
  { skillId: 55, hand: 'right', targetMode: 'location', castRange: 14 }, // Glacial Spike
  { skillId: 45, hand: 'right', targetMode: 'location', castRange: 14 }, // Ice Blast
  { skillId: 48, hand: 'right', targetMode: 'location', castRange: 8 }, // Nova
  { skillId: 44, hand: 'right', targetMode: 'location', castRange: 8 }, // Frost Nova
  { skillId: 38, hand: 'right', targetMode: 'location', castRange: 12 }, // Charged Bolt
  { skillId: 36, hand: 'right', targetMode: 'location', castRange: 14 }, // Fire Bolt
  { skillId: 39, hand: 'right', targetMode: 'location', castRange: 14 }, // Ice Bolt
  // Amazon
  { skillId: 35, hand: 'right', targetMode: 'location', castRange: 14 }, // Lightning Fury
  { skillId: 31, hand: 'right', targetMode: 'location', castRange: 14 }, // Freezing Arrow
  { skillId: 12, hand: 'right', targetMode: 'location', castRange: 14 }, // Multiple Shot
  { skillId: 22, hand: 'right', targetMode: 'location', castRange: 14 }, // Guided Arrow
  { skillId: 6, hand: 'right', targetMode: 'location', castRange: 14 }, // Magic Arrow
  // Necromancer
  { skillId: 84, hand: 'right', targetMode: 'location', castRange: 14 }, // Bone Spear
  { skillId: 93, hand: 'right', targetMode: 'location', castRange: 14 }, // Bone Spirit
  { skillId: 92, hand: 'right', targetMode: 'location', castRange: 8 }, // Poison Nova
  { skillId: 67, hand: 'right', targetMode: 'location', castRange: 12 }, // Teeth
  // Paladin
  { skillId: 112, hand: 'left', targetMode: 'location', castRange: 4 }, // Blessed Hammer
  { skillId: 106, hand: 'left', targetMode: 'unit', castRange: 3 }, // Zeal
  { skillId: 111, hand: 'left', targetMode: 'unit', castRange: 3 }, // Vengeance
  // Barbarian
  { skillId: 151, hand: 'right', targetMode: 'location', castRange: 6 }, // Whirlwind
  { skillId: 147, hand: 'right', targetMode: 'unit', castRange: 3 }, // Frenzy
  { skillId: 144, hand: 'left', targetMode: 'unit', castRange: 3 }, // Concentrate
  { skillId: 152, hand: 'left', targetMode: 'unit', castRange: 3 }, // Berserk
  // Basic Attack fallback
  { skillId: 0, hand: 'left', targetMode: 'unit', castRange: 3 },
]

const HEALTH_POTION_CODES: ReadonlySet<string> = new Set([
  'hp1',
  'hp2',
  'hp3',
  'hp4',
  'hp5',
  'rvs',
  'rvl',
])

const MANA_POTION_CODES: ReadonlySet<string> = new Set([
  'mp1',
  'mp2',
  'mp3',
  'mp4',
  'mp5',
  'rvs',
  'rvl',
])

const STUCK_NUDGE_OFFSETS: readonly { readonly dx: number; readonly dy: number }[] = [
  { dx: 4, dy: 0 },
  { dx: -4, dy: 0 },
  { dx: 0, dy: 4 },
  { dx: 0, dy: -4 },
  { dx: 4, dy: 4 },
  { dx: -4, dy: 4 },
  { dx: 4, dy: -4 },
  { dx: -4, dy: -4 },
]

export interface BotDriverOptions {
  /** Global maximum kernel frame ceiling before throwing a watchdog error (`default 6000`). */
  readonly maxFrames?: number | undefined
  /** Optional default combat skill ID. If omitted, auto-selected deterministically from learned skills. */
  readonly defaultSkillId?: number | undefined
  readonly defaultSkillHand?: SkillHand | undefined
  readonly defaultSkillTargetMode?: 'location' | 'unit' | undefined
  readonly defaultCastRange?: number | undefined
}

export interface CreateBotDriverOptions extends BotDriverOptions {
  readonly d2s: Uint8Array
  readonly mapSeed: number
  readonly difficulty?: 0 | 1 | 2 | undefined
  readonly playersX?: number | undefined
  readonly areaId?: number | undefined
  readonly charName?: string | undefined
  readonly resolveAreaBootstrap: LocalAreaBootstrapResolver
  readonly tables?: ItemDataTables | undefined
}

export interface WalkToOptions {
  readonly arrivalRadius?: number | undefined
  readonly maxFrames?: number | undefined
  readonly allowOpenDoors?: boolean | undefined
  readonly repathEveryFrames?: number | undefined
  readonly engageBlockingMonsters?: boolean | undefined
  readonly primarySkillId?: number | undefined
  readonly allowedLevelIds?: ReadonlySet<number> | undefined
  readonly stopWhen?: (() => boolean) | undefined
}

export interface WalkResult {
  readonly reached: boolean
  readonly framesUsed: number
  readonly finalPos: ObservedPoint
  readonly finalAreaId: number
}

export interface NavigateOutdoorOptions {
  readonly maxFrames?: number | undefined
  readonly penetrateSubtiles?: number | undefined
  readonly engageBlockingMonsters?: boolean | undefined
  readonly primarySkillId?: number | undefined
}

export interface EngageMonstersOptions {
  readonly skillId?: number | undefined
  readonly hand?: SkillHand | undefined
  readonly targetMode?: 'location' | 'unit' | undefined
  readonly castRange?: number | undefined
  readonly searchRadius?: number | undefined
  readonly levelId?: number | undefined
  readonly roomPtr?: number | undefined
  readonly targetClassIds?: readonly number[] | undefined
  readonly priorityClassIds?: readonly number[] | undefined
  readonly maxKills?: number | undefined
  readonly maxFrames?: number | undefined
  readonly castIntervalFrames?: number | undefined
  readonly stopWhen?: (() => boolean) | undefined
}

export interface EngageResult {
  readonly killedCount: number
  readonly killedUnitIds: readonly number[]
  readonly remainingCount: number
  readonly framesUsed: number
}

export interface ClearRoomOptions extends EngageMonstersOptions {
  /** If current room has no monsters, explore rooms in current area to find one (`default true`). */
  readonly findPopulatedRoomIfEmpty?: boolean | undefined
}

export interface TalkToNpcOptions {
  readonly scrollIds?: readonly number[] | undefined
  readonly cainIdentify?: boolean | undefined
  readonly menuOption?: number | undefined
  readonly itemGuid?: number | undefined
  readonly closeAfter?: boolean | undefined
  readonly maxFrames?: number | undefined
}

export interface OperateObjectOptions {
  readonly maxFrames?: number | undefined
  readonly waitForMode?: number | undefined
}

export interface PickupItemOptions {
  readonly toCursor?: boolean | undefined
  readonly maxFrames?: number | undefined
}

export interface ExploreLevelOptions {
  readonly maxFrames?: number | undefined
  readonly engageMonsters?: boolean | undefined
  readonly engageBlockingMonsters?: boolean | undefined
  readonly primarySkillId?: number | undefined
  readonly skillRotation?: readonly number[] | undefined
  readonly visitedRoomExPtrs?: Set<number> | undefined
  readonly preferUnpopulated?: boolean | undefined
  readonly engageSearchRadius?: number | undefined
  readonly engageMaxFrames?: number | undefined
  readonly walkMaxFramesPerRoom?: number | undefined
  readonly priorityClassIds?: readonly number[] | undefined
  readonly stopWhen?: (() => boolean) | undefined
}

export interface ExploreResult {
  readonly roomsVisited: number
  readonly monstersKilled: number
  readonly stoppedByCondition: boolean
  readonly framesUsed: number
}

export interface FinishAndExportOptions {
  readonly description?: string | undefined
}

export interface BotRecordingExportResult {
  readonly bundle: PlayRecordingBundle113c
  readonly replay: PlayRecordingReplayResult113c
}

function clampWaypointToward(from: ObservedPoint, to: ObservedPoint, maxDelta = 28): ObservedPoint {
  const dx = (to.x | 0) - (from.x | 0)
  const dy = (to.y | 0) - (from.y | 0)
  const adx = Math.abs(dx)
  const ady = Math.abs(dy)
  if (adx <= maxDelta && ady <= maxDelta) {
    return { x: to.x | 0, y: to.y | 0 }
  }
  const scale = maxDelta / Math.max(adx, ady)
  return {
    x: (from.x + Math.round(dx * scale)) | 0,
    y: (from.y + Math.round(dy * scale)) | 0,
  }
}

function clampInt(value: number, lo: number, hi: number): number {
  if (value < lo) return lo
  if (value > hi) return hi
  return value | 0
}

/**
 * Deterministic headless gameplay bot driving `LocalKernelD2gsAdapter113c` purely through C2S
 * packets and read-only kernel memory observation.
 */
export class BotDriver {
  readonly adapter: LocalKernelD2gsAdapter113c
  readonly clientId: number
  readonly maxFrames: number

  private readonly defaultSkillId: number | undefined
  private readonly defaultSkillHand: SkillHand | undefined
  private readonly defaultSkillTargetMode: 'location' | 'unit' | undefined
  private readonly defaultCastRange: number | undefined

  private totalPacketsSent = 0
  private lastC2sFrame = -1
  private nudgeCounter = 0

  constructor(adapter: LocalKernelD2gsAdapter113c, options: BotDriverOptions = {}) {
    this.adapter = adapter
    this.clientId = adapter.handle.clientId
    this.maxFrames = options.maxFrames !== undefined ? options.maxFrames : 6000
    this.defaultSkillId = options.defaultSkillId
    this.defaultSkillHand = options.defaultSkillHand
    this.defaultSkillTargetMode = options.defaultSkillTargetMode
    this.defaultCastRange = options.defaultCastRange
  }

  /**
   * Boot a fresh recorded `LocalKernelD2gsAdapter113c` with `PlayRecorder113c` attached and return
   * a ready `BotDriver`.
   */
  static create(options: CreateBotDriverOptions): BotDriver {
    if (
      options.difficulty !== undefined &&
      options.difficulty !== 0 &&
      options.difficulty !== 1 &&
      options.difficulty !== 2
    ) {
      throw new RangeError(
        `BotDriver.create: invalid difficulty=${String(options.difficulty)} (expected 0, 1, or 2)`,
      )
    }
    if (
      options.playersX !== undefined &&
      (!Number.isInteger(options.playersX) || options.playersX < 1 || options.playersX > 8)
    ) {
      throw new RangeError(
        `BotDriver.create: invalid playersX=${String(options.playersX)} (expected integer 1..8)`,
      )
    }
    const recorder = new PlayRecorder113c()
    const adapter = new LocalKernelD2gsAdapter113c({
      d2s: options.d2s,
      mapSeed: options.mapSeed,
      difficulty: options.difficulty ?? 0,
      playersX: options.playersX ?? 1,
      ...(options.areaId !== undefined ? { areaId: options.areaId } : {}),
      ...(options.charName !== undefined ? { charName: options.charName } : {}),
      resolveAreaBootstrap: options.resolveAreaBootstrap,
      ...(options.tables !== undefined ? { tables: options.tables } : {}),
      playRecorder: recorder,
    })
    return new BotDriver(adapter, {
      maxFrames: options.maxFrames,
      defaultSkillId: options.defaultSkillId,
      defaultSkillHand: options.defaultSkillHand,
      defaultSkillTargetMode: options.defaultSkillTargetMode,
      defaultCastRange: options.defaultCastRange,
    })
  }

  /** Current deterministic 25fps kernel frame (`pGame->dwGameFrame`). */
  get frame(): number {
    return this.adapter.bridge.frame >>> 0
  }

  /** Current player area ID (`Levels.txt` ID `1..136`). */
  get currentAreaId(): number {
    return this.adapter.bridge.currentAreaId | 0
  }

  /** Total post-handshake C2S packets sent by this driver. */
  get packetsSent(): number {
    return this.totalPacketsSent
  }

  /** Read-only snapshot of the current player state. */
  observePlayer(): ObservedPlayerState {
    return readPlayerState(this.adapter)
  }

  /** Emit a single raw 1.13c C2S packet via the bridge (`D2Net` queue 1 + `PlayRecorder113c`). */
  sendC2S(packetBytes: Uint8Array): void {
    const ok = this.adapter.bridge.feedC2SPacket(this.clientId, packetBytes)
    if (!ok) {
      throw new Error(
        `BotDriver: C2S opcode 0x${packetBytes[0]!.toString(16).padStart(2, '0')} rejected at F${this.frame}`,
      )
    }
    this.totalPacketsSent++
    this.lastC2sFrame = this.frame
  }

  /**
   * Advance the 25fps simulation directly via `stepFrame()` (zero wall-clock sleep) until `count`
   * frames have elapsed or `stopWhen()` returns `true`. Enforces the `maxFrames` watchdog.
   */
  stepFrames(count: number, stopWhen?: () => boolean): number {
    const target = Math.max(0, count | 0)
    let stepped = 0
    for (let i = 0; i < target; i++) {
      if (stopWhen !== undefined && stopWhen()) break
      if (this.frame >= this.maxFrames) {
        throw new Error(
          `BotDriver: maxFrames watchdog exceeded (${this.frame} >= ${this.maxFrames}) in area ${this.currentAreaId}`,
        )
      }
      this.adapter.bridge.stepFrame()
      stepped++
    }
    return stepped
  }

  /** Remaining frame budget inside `[this.frame, endFrame)`, clamped at `0`. */
  private remainingFrames(endFrame: number): number {
    return Math.max(0, endFrame - this.frame)
  }

  /** Sub-budget for walking inside a bounded action while reserving `reserve` frames when available. */
  private walkBudgetWithReserve(endFrame: number, reserve: number): number {
    const rem = this.remainingFrames(endFrame)
    return rem > reserve ? rem - reserve : rem
  }

  /** Select a skill on `'left'` or `'right'` hand via `C2S 0x3C` (no-op if already active). */
  selectSkill(hand: SkillHand, skillId: number, itemGuid = 0xffffffff): void {
    const plr = this.observePlayer()
    const current = hand === 'left' ? plr.leftSkillId : plr.rightSkillId
    if (current === (skillId | 0)) return
    this.sendC2S(encodeSelectSkill(hand, skillId, itemGuid))
    this.stepFrames(1)
  }

  /**
   * Send legitimate `C2S 0x40` (`RequestQuestLog`) so real `D2Game.dll` emits authoritative
   * `S2C 0x28` + `S2C 0x52` quest snapshots into the S2C stream (zero state/RNG side effects).
   */
  checkpointQuestLog(): void {
    this.sendC2S(encodeRequestQuestLog())
    this.stepFrames(2)
  }

  /**
   * Monitor player HP/Mana and drink a matching belt potion via `C2S 0x26` if below thresholds.
   * Returns `true` if a potion packet was sent. Respects `maxEndFrame` / `this.maxFrames`.
   */
  drinkPotionIfNeeded(
    opts: {
      readonly hpPct?: number
      readonly manaPct?: number
      readonly maxEndFrame?: number
    } = {},
  ): boolean {
    const cap = opts.maxEndFrame !== undefined ? Math.min(this.maxFrames, opts.maxEndFrame) : this.maxFrames
    if (this.frame >= cap) return false
    const hpThreshold = opts.hpPct !== undefined ? opts.hpPct : 45
    const manaThreshold = opts.manaPct !== undefined ? opts.manaPct : 25
    const plr = this.observePlayer()
    const needHp = plr.maxHp > 0 && plr.hp * 100 < plr.maxHp * hpThreshold
    const needMana = plr.maxMana > 0 && plr.mana * 100 < plr.maxMana * manaThreshold
    if (!needHp && !needMana) return false

    const items = readPlayerInventoryItems(this.adapter)
    const beltItems = items.filter((it) => it.isBelt)
    if (needHp) {
      const pot = beltItems.find((it) => HEALTH_POTION_CODES.has(it.code))
      if (pot !== undefined) {
        this.sendC2S(encodeUseBeltItem(pot.unitId, false))
        this.stepFrames(1)
        return true
      }
    }
    if (needMana) {
      const pot = beltItems.find((it) => MANA_POTION_CODES.has(it.code))
      if (pot !== undefined) {
        this.sendC2S(encodeUseBeltItem(pot.unitId, false))
        this.stepFrames(1)
        return true
      }
    }
    return false
  }

  private resolveCombatSkill(opts: {
    readonly skillId?: number | undefined
    readonly hand?: SkillHand | undefined
    readonly targetMode?: 'location' | 'unit' | undefined
    readonly castRange?: number | undefined
  }): {
    readonly skillId: number
    readonly hand: SkillHand
    readonly targetMode: 'location' | 'unit'
    readonly castRange: number
  } {
    const explicitId = opts.skillId !== undefined ? opts.skillId : this.defaultSkillId
    if (explicitId !== undefined) {
      const preset = PREFERRED_COMBAT_SKILLS.find((s) => s.skillId === explicitId)
      return {
        skillId: explicitId,
        hand:
          opts.hand !== undefined
            ? opts.hand
            : this.defaultSkillHand !== undefined
              ? this.defaultSkillHand
              : preset !== undefined
                ? preset.hand
                : explicitId === 0
                  ? 'left'
                  : 'right',
        targetMode:
          opts.targetMode !== undefined
            ? opts.targetMode
            : this.defaultSkillTargetMode !== undefined
              ? this.defaultSkillTargetMode
              : preset !== undefined
                ? preset.targetMode
                : explicitId === 0
                  ? 'unit'
                  : 'location',
        castRange:
          opts.castRange !== undefined
            ? opts.castRange
            : this.defaultCastRange !== undefined
              ? this.defaultCastRange
              : preset !== undefined
                ? preset.castRange
                : explicitId === 0
                  ? 3
                  : 12,
      }
    }

    const plr = this.observePlayer()
    const learnedIds = new Set<number>()
    for (let i = 0; i < plr.learnedSkills.length; i++) {
      const sk = plr.learnedSkills[i]!
      if (sk.level > 0 && sk.itemGuid === 0xffffffff) {
        learnedIds.add(sk.skillId)
      }
    }

    for (let i = 0; i < PREFERRED_COMBAT_SKILLS.length; i++) {
      const cand = PREFERRED_COMBAT_SKILLS[i]!
      if (cand.skillId === 0 || learnedIds.has(cand.skillId)) {
        return {
          skillId: cand.skillId,
          hand: opts.hand !== undefined ? opts.hand : cand.hand,
          targetMode: opts.targetMode !== undefined ? opts.targetMode : cand.targetMode,
          castRange: opts.castRange !== undefined ? opts.castRange : cand.castRange,
        }
      }
    }
    return { skillId: 0, hand: 'left', targetMode: 'unit', castRange: 3 }
  }

  private tryOpenClosedDoor(door: ObservedObject, endFrame: number): boolean {
    if (this.frame >= endFrame) return false
    const plr = this.observePlayer()
    if (chebyshevDist(plr.x, plr.y, door.x, door.y) > 4) {
      return false
    }
    this.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, door.unitId))
    this.stepFrames(Math.min(5, this.remainingFrames(endFrame)), () => {
      const units = readActiveUnits(this.adapter)
      const fresh = units.objects.find((o) => o.unitId === door.unitId)
      return fresh === undefined || !fresh.isClosedDoor
    })
    return true
  }

  /**
   * Deterministically walk/run toward `(targetX, targetY)` over loaded `Room1` collision grids
   * using A*, opening closed doors via `C2S 0x13` and advancing via `C2S 0x03`.
   */
  walkTo(targetX: number, targetY: number, options: WalkToOptions = {}): WalkResult {
    const tx = targetX | 0
    const ty = targetY | 0
    const arrivalRadius = options.arrivalRadius !== undefined ? options.arrivalRadius : 3
    const localBudget = options.maxFrames !== undefined ? options.maxFrames : 300
    const allowOpenDoors = options.allowOpenDoors !== false
    const repathEvery = options.repathEveryFrames !== undefined ? options.repathEveryFrames : 5
    const engageBlocking = options.engageBlockingMonsters !== false
    const startFrame = this.frame
    const endFrame = Math.min(this.maxFrames, startFrame + Math.max(0, localBudget | 0))
    const MAX_DOOR_OPEN_ATTEMPTS = 3

    let lastX = -1
    let lastY = -1
    let stuckCycles = 0
    let consecutiveNudges = 0
    const visitedFrontierBuckets = new Set<string>()
    const doorOpenAttempts = new Map<number, number>()
    let activeFrontierGoal: ObservedPoint | null = null

    while (this.frame < endFrame) {
      if (options.stopWhen !== undefined && options.stopWhen()) {
        const p = this.observePlayer()
        return {
          reached: true,
          framesUsed: this.frame - startFrame,
          finalPos: { x: p.x, y: p.y },
          finalAreaId: p.areaId,
        }
      }

      const plr = this.observePlayer()
      if (chebyshevDist(plr.x, plr.y, tx, ty) <= arrivalRadius) {
        return {
          reached: true,
          framesUsed: this.frame - startFrame,
          finalPos: { x: plr.x, y: plr.y },
          finalAreaId: plr.areaId,
        }
      }

      const grid = readLoadedCollisionGrid(this.adapter)
      const units = readActiveUnits(this.adapter)
      const closedDoors = allowOpenDoors
        ? units.objects.filter(
            (o) => o.isClosedDoor && (doorOpenAttempts.get(o.unitId) ?? 0) < MAX_DOOR_OPEN_ATTEMPTS,
          )
        : []

      // Snap goal to nearest walkable tile if goal is loaded and itself blocked (e.g. an object tile).
      const goalLoaded = grid.getMask(tx, ty) !== null
      let resolvedGoal: ObservedPoint = { x: tx, y: ty }
      if (goalLoaded && !grid.isWalkable(tx, ty)) {
        const snapped = findNearestWalkableTile(grid, tx, ty, { maxRadius: 6 })
        if (snapped !== null) {
          resolvedGoal = snapped
        }
      }

      // If we had an intermediate frontier goal and arrived near it, clear it and replan to the main goal.
      if (
        activeFrontierGoal !== null &&
        chebyshevDist(plr.x, plr.y, activeFrontierGoal.x, activeFrontierGoal.y) <= 3
      ) {
        visitedFrontierBuckets.add(bucketKey(activeFrontierGoal.x, activeFrontierGoal.y, 12))
        activeFrontierGoal = null
      }

      const currentGoal = activeFrontierGoal !== null ? activeFrontierGoal : resolvedGoal
      let pathRes = findPath(grid, { x: plr.x, y: plr.y }, currentGoal, {
        arrivalRadius: activeFrontierGoal !== null ? 2 : Math.max(1, arrivalRadius - 1),
        closedDoors,
        allowClosedDoors: allowOpenDoors,
        waypointMaxStep: 14,
        avoidFrontierBuckets: visitedFrontierBuckets,
        frontierBucketSize: 12,
        allowedLevelIds: options.allowedLevelIds,
      })

      // When the real destination is not yet reachable within loaded rooms (either unloaded or inside
      // a pre-allocated disconnected Room1 island) and direct A* hits a local dead-end, route around
      // via unvisited BFS frontiers!
      if (
        !pathRes.reachedGoal &&
        activeFrontierGoal === null &&
        chebyshevDist(plr.x, plr.y, pathRes.goalTile.x, pathRes.goalTile.y) <= 4
      ) {
        visitedFrontierBuckets.add(bucketKey(plr.x, plr.y, 12))
        visitedFrontierBuckets.add(bucketKey(pathRes.goalTile.x, pathRes.goalTile.y, 12))
        const altFrontier = findBestFrontierTile(grid, { x: plr.x, y: plr.y }, {
          biasTarget: resolvedGoal,
          visitedBuckets: visitedFrontierBuckets,
          bucketSize: 12,
          closedDoors,
        })
        if (altFrontier !== null) {
          activeFrontierGoal = altFrontier
          pathRes = findPath(grid, { x: plr.x, y: plr.y }, altFrontier, {
            arrivalRadius: 2,
            closedDoors,
            allowClosedDoors: allowOpenDoors,
            waypointMaxStep: 14,
            frontierBucketSize: 12,
            allowedLevelIds: options.allowedLevelIds,
          })
        }
      }

      // Open any closed door blocking the immediate path once within reach (capped per door).
      if (allowOpenDoors && pathRes.doorsAlongPath.length > 0 && this.frame < endFrame) {
        const nextDoor = pathRes.doorsAlongPath[0]!
        const attempts = doorOpenAttempts.get(nextDoor.unitId) ?? 0
        if (attempts < MAX_DOOR_OPEN_ATTEMPTS && chebyshevDist(plr.x, plr.y, nextDoor.x, nextDoor.y) <= 4) {
          doorOpenAttempts.set(nextDoor.unitId, attempts + 1)
          this.tryOpenClosedDoor(nextDoor, endFrame)
          continue
        }
      }

      if (plr.x === lastX && plr.y === lastY) {
        stuckCycles++
      } else {
        stuckCycles = 0
        consecutiveNudges = 0
        lastX = plr.x
        lastY = plr.y
      }

      // Deterministic anti-stuck handling: open nearby door, clear body-blocking monster, switch frontier, or nudge.
      if (stuckCycles >= 2) {
        let unstuck = false
        if (allowOpenDoors && this.frame < endFrame) {
          const nearbyDoor = closedDoors.find((d) => chebyshevDist(plr.x, plr.y, d.x, d.y) <= 5)
          if (nearbyDoor !== undefined) {
            const attempts = doorOpenAttempts.get(nearbyDoor.unitId) ?? 0
            doorOpenAttempts.set(nearbyDoor.unitId, attempts + 1)
            this.tryOpenClosedDoor(nearbyDoor, endFrame)
            stuckCycles = 0
            unstuck = true
          }
        }
        if (!unstuck && engageBlocking && !TOWN_AREA_IDS_113C.has(plr.areaId) && this.frame < endFrame) {
          const blocker = units.monsters.find(
            (mon) => mon.isHostile && chebyshevDist(plr.x, plr.y, mon.x, mon.y) <= 5,
          )
          if (blocker !== undefined) {
            this.engageMonsters({
              skillId: options.primarySkillId,
              searchRadius: 8,
              maxKills: 1,
              maxFrames: Math.min(45, this.remainingFrames(endFrame)),
            })
            stuckCycles = 0
            unstuck = true
            if (this.frame >= endFrame) break
          }
        }
        if (!unstuck && !pathRes.reachedGoal) {
          visitedFrontierBuckets.add(bucketKey(plr.x, plr.y, 12))
          if (activeFrontierGoal !== null) {
            visitedFrontierBuckets.add(bucketKey(activeFrontierGoal.x, activeFrontierGoal.y, 12))
          }
          activeFrontierGoal = findBestFrontierTile(grid, { x: plr.x, y: plr.y }, {
            biasTarget: resolvedGoal,
            visitedBuckets: visitedFrontierBuckets,
            bucketSize: 12,
            closedDoors,
          })
          if (activeFrontierGoal !== null) {
            stuckCycles = 0
            continue
          }
        }
        if (!unstuck) {
          if (consecutiveNudges >= 12 || this.frame >= endFrame) {
            break
          }
          let chosenNudge: ObservedPoint | null = null
          for (let attempt = 0; attempt < STUCK_NUDGE_OFFSETS.length; attempt++) {
            const off =
              STUCK_NUDGE_OFFSETS[(this.nudgeCounter + attempt) % STUCK_NUDGE_OFFSETS.length]!
            const cand = findNearestWalkableTile(grid, plr.x + off.dx, plr.y + off.dy, {
              maxRadius: 3,
            })
            if (cand !== null && (cand.x !== plr.x || cand.y !== plr.y)) {
              chosenNudge = cand
              this.nudgeCounter += attempt + 1
              break
            }
          }
          if (chosenNudge !== null) {
            consecutiveNudges++
            stuckCycles = 0
            const clamped = clampWaypointToward(plr, chosenNudge, 24)
            this.sendC2S(encodeRunToLocation(clamped.x, clamped.y))
            this.stepFrames(Math.min(repathEvery, this.remainingFrames(endFrame)), options.stopWhen)
            continue
          }
          break
        }
      }

      if (this.frame >= endFrame) break

      // Choose the next waypoint along the path (preferring the first waypoint distinct from player pos).
      let wp: ObservedPoint | null = null
      for (let i = 0; i < pathRes.waypoints.length; i++) {
        const cand = pathRes.waypoints[i]!
        if (cand.x !== plr.x || cand.y !== plr.y) {
          wp = cand
          break
        }
      }
      if (wp === null) {
        if (activeFrontierGoal !== null) {
          visitedFrontierBuckets.add(bucketKey(activeFrontierGoal.x, activeFrontierGoal.y, 12))
          activeFrontierGoal = null
          continue
        }
        if (pathRes.reachedGoal) {
          return {
            reached: true,
            framesUsed: this.frame - startFrame,
            finalPos: { x: plr.x, y: plr.y },
            finalAreaId: plr.areaId,
          }
        }
        break
      }

      // If a closed door sits before `wp`, stop adjacent to the door so we open it cleanly.
      if (allowOpenDoors && pathRes.doorsAlongPath.length > 0) {
        const door = pathRes.doorsAlongPath[0]!
        if (distSq(plr.x, plr.y, door.x, door.y) < distSq(plr.x, plr.y, wp.x, wp.y)) {
          const nearDoor = findNearestWalkableTile(grid, door.x, door.y, { maxRadius: 3 })
          if (nearDoor !== null) {
            wp = nearDoor
          }
        }
      }

      const clamped = clampWaypointToward(plr, wp, 28)
      this.sendC2S(encodeRunToLocation(clamped.x, clamped.y))
      this.stepFrames(Math.min(repathEvery, this.remainingFrames(endFrame)), () => {
        if (options.stopWhen !== undefined && options.stopWhen()) return true
        const pNow = this.observePlayer()
        return chebyshevDist(pNow.x, pNow.y, tx, ty) <= arrivalRadius
      })
    }

    const pEnd = this.observePlayer()
    return {
      reached: chebyshevDist(pEnd.x, pEnd.y, tx, ty) <= arrivalRadius,
      framesUsed: this.frame - startFrame,
      finalPos: { x: pEnd.x, y: pEnd.y },
      finalAreaId: pEnd.areaId,
    }
  }

  /**
   * Cross on foot between adjacent outdoor levels (e.g., Rogue Encampment L1 <-> Blood Moor L2,
   * Blood Moor L2 <-> Cold Plains L3, Cold Plains L3 <-> Burial Grounds L17 / Stony Field L4, etc.).
   *
   * Reads the adjacent level's bounding box purely from `pDrlg->pLevel` (`readActLevels`), walks
   * along loaded frontiers toward the shared border until `D2Game.dll` reveals the crossing (e.g.,
   * the Rogue Encampment bridge), and walks into `destLevelId`.
   */
  navigateToAdjacentOutdoorLevel(
    destLevelId: number,
    options: NavigateOutdoorOptions = {},
  ): boolean {
    const targetLvl = destLevelId | 0
    if (this.currentAreaId === targetLvl) return true

    const budget = options.maxFrames !== undefined ? options.maxFrames : 900
    const penetrate = options.penetrateSubtiles !== undefined ? options.penetrateSubtiles : 10
    const startFrame = this.frame
    const endFrame = Math.min(this.maxFrames, startFrame + budget)

    const actLevels = readActLevels(this.adapter)
    const destBox = actLevels.find((l) => l.levelId === targetLvl)
    if (destBox === undefined || destBox.subW <= 0 || destBox.subH <= 0) {
      throw new Error(
        `BotDriver.navigateToAdjacentOutdoorLevel: level ${targetLvl} not found in current act DRLG`,
      )
    }

    // Build deterministic patrol waypoints along the shared axis-aligned border between the
    // starting level and `destBox` (just inside `srcBox`), sweeping nearest-first so we scan
    // the entire cliff/fence line until the real gate/bridge opening loads.
    const startPlr = this.observePlayer()
    const srcBox = actLevels.find((l) => l.levelId === startPlr.areaId)
    const borderWaypoints: ObservedPoint[] = []
    if (srcBox !== undefined && srcBox.subW > 0 && srcBox.subH > 0) {
      const sx0 = srcBox.subX
      const sy0 = srcBox.subY
      const sx1 = sx0 + srcBox.subW
      const sy1 = sy0 + srcBox.subH
      const dx0 = destBox.subX
      const dy0 = destBox.subY
      const dx1 = dx0 + destBox.subW
      const dy1 = dy0 + destBox.subH
      const overlapX0 = Math.max(sx0, dx0)
      const overlapX1 = Math.min(sx1, dx1)
      const overlapY0 = Math.max(sy0, dy0)
      const overlapY1 = Math.min(sy1, dy1)
      const STEP = 32

      const buildSweep = (pts: readonly ObservedPoint[]): void => {
        if (pts.length === 0) return
        let nearestIdx = 0
        let bestD = Number.MAX_SAFE_INTEGER
        for (let i = 0; i < pts.length; i++) {
          const d = distSq(startPlr.x, startPlr.y, pts[i]!.x, pts[i]!.y)
          if (d < bestD) {
            bestD = d
            nearestIdx = i
          }
        }
        // Sweep from nearest toward the closer end first, then the remaining half.
        const distLow = nearestIdx
        const distHigh = pts.length - 1 - nearestIdx
        if (distLow <= distHigh) {
          for (let i = nearestIdx; i >= 0; i--) borderWaypoints.push(pts[i]!)
          for (let i = nearestIdx + 1; i < pts.length; i++) borderWaypoints.push(pts[i]!)
        } else {
          for (let i = nearestIdx; i < pts.length; i++) borderWaypoints.push(pts[i]!)
          for (let i = nearestIdx - 1; i >= 0; i--) borderWaypoints.push(pts[i]!)
        }
      }

      if (overlapX1 - overlapX0 >= 20 && (Math.abs(sy0 - dy1) <= 20 || Math.abs(sy1 - dy0) <= 20)) {
        // Horizontal shared border (North or South).
        const borderY = Math.abs(sy0 - dy1) <= 20 ? sy0 + 14 : sy1 - 14
        const raw: ObservedPoint[] = []
        for (let x = overlapX0 + 16; x <= overlapX1 - 16; x += STEP) {
          raw.push({ x, y: borderY })
        }
        if (raw.length === 0) {
          raw.push({ x: (overlapX0 + overlapX1) >> 1, y: borderY })
        }
        buildSweep(raw)
      } else if (
        overlapY1 - overlapY0 >= 20 &&
        (Math.abs(sx0 - dx1) <= 20 || Math.abs(sx1 - dx0) <= 20)
      ) {
        // Vertical shared border (West or East).
        const borderX = Math.abs(sx0 - dx1) <= 20 ? sx0 + 14 : sx1 - 14
        const raw: ObservedPoint[] = []
        for (let y = overlapY0 + 16; y <= overlapY1 - 16; y += STEP) {
          raw.push({ x: borderX, y })
        }
        if (raw.length === 0) {
          raw.push({ x: borderX, y: (overlapY0 + overlapY1) >> 1 })
        }
        buildSweep(raw)
      }
    }

    const visitedBuckets = new Set<string>()
    let borderCursor = 0
    let prevX = -1
    let prevY = -1
    let stallRounds = 0

    while (this.frame < endFrame) {
      const plr = this.observePlayer()
      if (plr.areaId === targetLvl) {
        // Step a few subtiles further inside `targetLvl` so the player is cleanly past the border.
        if (penetrate > 0 && this.frame < endFrame) {
          const grid = readLoadedCollisionGrid(this.adapter)
          const destCenterX = destBox.subX + (destBox.subW >> 1)
          const destCenterY = destBox.subY + (destBox.subH >> 1)
          const stepTarget = clampWaypointToward(plr, { x: destCenterX, y: destCenterY }, penetrate)
          const walkTile = findNearestWalkableTile(grid, stepTarget.x, stepTarget.y, {
            maxRadius: 8,
            requiredLevelId: targetLvl,
          })
          if (walkTile !== null && (walkTile.x !== plr.x || walkTile.y !== plr.y)) {
            this.walkTo(walkTile.x, walkTile.y, {
              arrivalRadius: 3,
              maxFrames: Math.min(60, this.remainingFrames(endFrame)),
              engageBlockingMonsters: options.engageBlockingMonsters,
              primarySkillId: options.primarySkillId,
            })
          }
        }
        return this.currentAreaId === targetLvl
      }

      const grid = readLoadedCollisionGrid(this.adapter)
      const units = readActiveUnits(this.adapter)
      const closedDoors = units.objects.filter((o) => o.isClosedDoor)

      // Compute a bias point inside `destBox` closest to the player (pushed 16 subtiles inward).
      const clampedX = clampInt(plr.x, destBox.subX + 16, destBox.subX + Math.max(16, destBox.subW - 16))
      const clampedY = clampInt(plr.y, destBox.subY + 16, destBox.subY + Math.max(16, destBox.subH - 16))
      const biasTarget: ObservedPoint = { x: clampedX, y: clampedY }

      // 1. Check whether ANY loaded walkable tile inside `targetLvl` is directly reachable right now!
      let stepGoal: ObservedPoint | null = null
      const hasLoadedTargetRoom = grid.rooms.some((r) => r.levelId === targetLvl)
      if (hasLoadedTargetRoom) {
        const bfsHit = findBestFrontierTile(grid, { x: plr.x, y: plr.y }, {
          biasTarget,
          closedDoors,
          preferLevelId: targetLvl,
          maxNodes: 20000,
        })
        if (bfsHit !== null && grid.getLevelIdAt(bfsHit.x, bfsHit.y) === targetLvl) {
          stepGoal = bfsHit
        }
      }

      // 2. Otherwise sweep along the shared border segment to locate the outdoor gate/bridge!
      let walkingBorderWaypoint = false
      if (stepGoal === null && borderCursor < borderWaypoints.length) {
        while (
          borderCursor < borderWaypoints.length &&
          chebyshevDist(plr.x, plr.y, borderWaypoints[borderCursor]!.x, borderWaypoints[borderCursor]!.y) <= 10
        ) {
          borderCursor++
        }
        if (borderCursor < borderWaypoints.length) {
          stepGoal = borderWaypoints[borderCursor]!
          walkingBorderWaypoint = true
        }
      }

      // 3. Fallback: walk to the best unvisited loaded frontier biased toward `destBox`.
      if (stepGoal === null) {
        visitedBuckets.add(bucketKey(plr.x, plr.y, 10))
        stepGoal = findBestFrontierTile(grid, { x: plr.x, y: plr.y }, {
          biasTarget,
          visitedBuckets,
          bucketSize: 10,
          closedDoors,
          preferLevelId: targetLvl,
        })
      }

      // 4. If all local frontiers were visited, clear visitedBuckets once and probe directly toward `biasTarget`.
      if (stepGoal === null) {
        if (visitedBuckets.size > 1) {
          visitedBuckets.clear()
          visitedBuckets.add(bucketKey(plr.x, plr.y, 10))
          stepGoal = biasTarget
        } else {
          break
        }
      }

      const res = this.walkTo(stepGoal.x, stepGoal.y, {
        arrivalRadius: walkingBorderWaypoint ? 8 : 3,
        maxFrames: Math.min(walkingBorderWaypoint ? 120 : 80, this.remainingFrames(endFrame)),
        engageBlockingMonsters: options.engageBlockingMonsters,
        primarySkillId: options.primarySkillId,
        stopWhen: () => this.currentAreaId === targetLvl,
      })

      if (walkingBorderWaypoint) {
        const pAfter = this.observePlayer()
        if (
          res.reached ||
          chebyshevDist(pAfter.x, pAfter.y, stepGoal.x, stepGoal.y) <= 12 ||
          (pAfter.x === prevX && pAfter.y === prevY)
        ) {
          borderCursor++
        }
      }

      if (res.finalPos.x === prevX && res.finalPos.y === prevY) {
        stallRounds++
        visitedBuckets.add(bucketKey(stepGoal.x, stepGoal.y, 10))
        if (stallRounds >= 6 && borderCursor >= borderWaypoints.length) break
      } else {
        stallRounds = 0
        prevX = res.finalPos.x
        prevY = res.finalPos.y
      }
    }

    return this.currentAreaId === targetLvl
  }

  /**
   * Enter a level-transition warp tile (`UNIT_TILE`, `unitType = 5`) by exact `tileUnitId` or by
   * destination level ID (`{ destLevelId }`). If the warp's `Room1` is not yet loaded, locates its
   * `Room2` via `readGeneratedLevelRooms` and walks there first so `D2Game.dll` loads the `UNIT_TILE`.
   */
  enterWarp(
    target: number | { readonly destLevelId: number },
    options: { readonly maxFrames?: number | undefined } = {},
  ): boolean {
    const budget = options.maxFrames !== undefined ? options.maxFrames : 600
    const startFrame = this.frame
    const endFrame = Math.min(this.maxFrames, startFrame + budget)
    const startArea = this.currentAreaId
    const wantDestLevel = typeof target === 'number' ? undefined : target.destLevelId | 0
    const wantUnitId = typeof target === 'number' ? target >>> 0 : undefined
    if (wantDestLevel !== undefined && startArea === wantDestLevel) return true

    const findLoadedWarp = (): ObservedWarpTile | undefined => {
      const units = readActiveUnits(this.adapter)
      if (wantUnitId !== undefined) {
        return units.warps.find((w) => w.unitId === wantUnitId)
      }
      return units.warps.find((w) => w.levelId === startArea && w.destLevelId === wantDestLevel)
    }

    // If looking up by destination level and the warp tile isn't loaded yet, walk to its Room2.
    if (findLoadedWarp() === undefined && wantDestLevel !== undefined && this.frame < endFrame) {
      const room2s = readGeneratedLevelRooms(this.adapter, startArea)
      const warpRoom = room2s.find((r) => r.warps.some((w) => w.destLevelId === wantDestLevel))
      if (warpRoom !== undefined) {
        const warpEntry = warpRoom.warps.find((w) => w.destLevelId === wantDestLevel)
        const warpPreset =
          warpEntry !== undefined
            ? warpRoom.presets.find((p) => p.unitType === 5 && p.classId === warpEntry.warpId)
            : warpRoom.presets.find((p) => p.unitType === 5)
        const targetX = warpPreset !== undefined ? warpPreset.x : warpRoom.subX + (warpRoom.subW >> 1)
        const targetY = warpPreset !== undefined ? warpPreset.y : warpRoom.subY + (warpRoom.subH >> 1)
        this.walkTo(targetX, targetY, {
          arrivalRadius: 5,
          maxFrames: this.walkBudgetWithReserve(endFrame, 80),
          stopWhen: () => {
            const loaded = findLoadedWarp()
            if (loaded === undefined) return false
            const pNow = this.observePlayer()
            return chebyshevDist(pNow.x, pNow.y, loaded.x, loaded.y) <= 12
          },
        })
      }
    }

    let warp = findLoadedWarp()
    if (warp === undefined || this.frame >= endFrame) {
      return wantDestLevel !== undefined
        ? this.currentAreaId === wantDestLevel
        : this.currentAreaId !== startArea
    }

    // If a closed trapdoor/stair object (`0x6FC8BCB0`) sits in the warp's room, open it first!
    const preUnits = readActiveUnits(this.adapter)
    const stairObj = preUnits.objects.find(
      (o) => o.isStairWarpObject && o.roomPtr === warp!.roomPtr && o.animMode === 0,
    )
    if (stairObj !== undefined && this.frame < endFrame) {
      this.operateObject(
        { unitId: stairObj.unitId },
        { maxFrames: Math.min(120, this.remainingFrames(endFrame)), waitForMode: 2 },
      )
    }

    // Walk within interact range (`<= 4` subtiles) of the `UNIT_TILE`, using full remaining budget.
    if (this.frame < endFrame) {
      this.walkTo(warp.x, warp.y, {
        arrivalRadius: 3,
        maxFrames: this.walkBudgetWithReserve(endFrame, 80),
      })
    }

    for (let attempt = 0; attempt < 3 && this.frame < endFrame; attempt++) {
      warp = findLoadedWarp() ?? warp
      const pBeforeInteract = this.observePlayer()
      if (chebyshevDist(pBeforeInteract.x, pBeforeInteract.y, warp.x, warp.y) > 8) {
        this.walkTo(warp.x, warp.y, {
          arrivalRadius: 3,
          maxFrames: Math.min(40, this.remainingFrames(endFrame)),
        })
        if (this.frame >= endFrame) break
      }
      this.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_TILE, warp.unitId))
      this.stepFrames(Math.min(25, this.remainingFrames(endFrame)), () => {
        if (wantDestLevel !== undefined) return this.currentAreaId === wantDestLevel
        return this.currentAreaId !== startArea
      })
      if (wantDestLevel !== undefined ? this.currentAreaId === wantDestLevel : this.currentAreaId !== startArea) {
        return true
      }
      // Step closer if needed before retry.
      if (this.frame < endFrame) {
        this.walkTo(warp.x, warp.y, {
          arrivalRadius: 2,
          maxFrames: Math.min(40, this.remainingFrames(endFrame)),
        })
      }
    }

    return wantDestLevel !== undefined
      ? this.currentAreaId === wantDestLevel
      : this.currentAreaId !== startArea
  }

  /**
   * Enter a Town Portal (`classId=59`) or Permanent Portal (`classId=60`, e.g., Tristram red portal)
   * via `C2S 0x13 [unitType=2, portalUnitId]`, respecting the 5,000ms server portal cooldown.
   */
  enterPortal(
    target: number | { readonly destLevelId?: number | undefined; readonly classId?: number | undefined },
    options: { readonly maxFrames?: number | undefined } = {},
  ): boolean {
    const budget = options.maxFrames !== undefined ? options.maxFrames : 450
    const startFrame = this.frame
    const endFrame = Math.min(this.maxFrames, startFrame + Math.max(0, budget | 0))
    const startArea = this.currentAreaId
    if (this.frame >= endFrame) return false

    const units = readActiveUnits(this.adapter)
    const portal =
      typeof target === 'number'
        ? units.objects.find((o) => o.unitId === (target >>> 0))
        : units.objects.find((o) => {
            if (!o.isPortal) return false
            if (o.levelId !== startArea) return false
            if (target.destLevelId !== undefined && o.portalDestLevelId !== target.destLevelId) {
              return false
            }
            if (target.classId !== undefined && o.classId !== target.classId) return false
            return true
          })
    if (portal === undefined) return false

    // Wait out any remaining 5,000ms portal cooldown (`pPlayerData+0x160` vs `0x6FD18D10`).
    const plrBefore = this.observePlayer()
    if (plrBefore.portalCooldownRemainingMs > 0) {
      const waitFrames = Math.ceil(plrBefore.portalCooldownRemainingMs / 40) + 2
      this.stepFrames(Math.min(waitFrames, this.remainingFrames(endFrame)))
    }
    if (this.frame >= endFrame || this.observePlayer().portalCooldownRemainingMs > 0) {
      return false
    }

    const walkRes = this.walkTo(portal.x, portal.y, {
      arrivalRadius: 2,
      maxFrames: this.walkBudgetWithReserve(endFrame, 60),
    })
    const pAfterWalk = this.observePlayer()
    if (
      this.frame >= endFrame ||
      (!walkRes.reached && chebyshevDist(pAfterWalk.x, pAfterWalk.y, portal.x, portal.y) > 6)
    ) {
      return this.currentAreaId !== startArea
    }

    for (let attempt = 0; attempt < 3 && this.frame < endFrame; attempt++) {
      this.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, portal.unitId))
      this.stepFrames(
        Math.min(20, this.remainingFrames(endFrame)),
        () => this.currentAreaId !== startArea,
      )
      if (this.currentAreaId !== startArea) return true
    }
    return this.currentAreaId !== startArea
  }

  /**
   * Jump to an unlocked waypoint area via `C2S 0x13 [2, wpUid]` -> `C2S 0x49 [wpUid, destAreaId]`.
   * Respects the 10,000ms (250-frame) `D2Game.dll` cooldown checked against `pPlayerData+0x160`
   * and handles unlit wilderness waypoints (`animMode === 0 -> 1` ignition before opening `S2C 0x63`).
   */
  useWaypoint(
    destAreaId: number,
    options: { readonly maxFrames?: number | undefined } = {},
  ): boolean {
    const dest = destAreaId | 0
    if (this.currentAreaId === dest) return true
    if (!isPlayerWaypointUnlocked(this.adapter, dest)) {
      throw new Error(`BotDriver.useWaypoint: destination area ${dest} waypoint is not unlocked`)
    }

    const budget = options.maxFrames !== undefined ? options.maxFrames : 650
    const startFrame = this.frame
    const endFrame = Math.min(this.maxFrames, startFrame + Math.max(0, budget | 0))
    const startArea = this.currentAreaId
    if (this.frame >= endFrame) return false

    const findLoadedWp = (): ObservedObject | undefined => {
      const units = readActiveUnits(this.adapter)
      return units.objects.find((o) => o.isWaypoint && o.levelId === startArea)
    }

    // If waypoint object isn't loaded yet, check `Room2` presets in current level and walk to it.
    if (findLoadedWp() === undefined && this.frame < endFrame) {
      const room2s = readGeneratedLevelRooms(this.adapter, startArea)
      for (let i = 0; i < room2s.length; i++) {
        const r = room2s[i]!
        // Canonical waypoint object class IDs in 1.13c Objects.txt: 119, 145, 156, 157, 237, 238, 288, 323, 324, 398, 402, 429, 494, 496, 511, 539
        const wpPre = r.presets.find(
          (p) =>
            p.unitType === 2 &&
            (p.classId === 119 ||
              p.classId === 145 ||
              p.classId === 156 ||
              p.classId === 157 ||
              p.classId === 237 ||
              p.classId === 238 ||
              p.classId === 288 ||
              p.classId === 323 ||
              p.classId === 324 ||
              p.classId === 398 ||
              p.classId === 402 ||
              p.classId === 429 ||
              p.classId === 494 ||
              p.classId === 496 ||
              p.classId === 511 ||
              p.classId === 539),
        )
        if (wpPre !== undefined) {
          this.walkTo(wpPre.x, wpPre.y, {
            arrivalRadius: 5,
            maxFrames: this.walkBudgetWithReserve(endFrame, 40),
            stopWhen: () => {
              const loaded = findLoadedWp()
              if (loaded === undefined) return false
              const pNow = this.observePlayer()
              return chebyshevDist(pNow.x, pNow.y, loaded.x, loaded.y) <= 12
            },
          })
          break
        }
      }
    }

    let wp = findLoadedWp()
    if (wp === undefined || this.frame >= endFrame) return false

    const walkRes = this.walkTo(wp.x, wp.y, {
      arrivalRadius: 3,
      maxFrames: this.walkBudgetWithReserve(endFrame, 40),
    })
    if (this.frame >= endFrame) return false
    const plrAfterWalk = this.observePlayer()
    if (!walkRes.reached && chebyshevDist(plrAfterWalk.x, plrAfterWalk.y, wp.x, wp.y) > 8) {
      return false
    }

    // Wait out any remaining 10,000ms (250-frame) waypoint cooldown before opening menu & jumping.
    if (plrAfterWalk.waypointCooldownRemainingMs > 0) {
      const waitFrames = Math.ceil(plrAfterWalk.waypointCooldownRemainingMs / 40) + 2
      this.stepFrames(Math.min(waitFrames, this.remainingFrames(endFrame)))
    }
    if (this.frame >= endFrame) return false
    if (this.observePlayer().waypointCooldownRemainingMs > 0) return false

    wp = findLoadedWp()
    if (wp === undefined) return false

    // Wilderness waypoints spawn in `animMode === 0`: the first `C2S 0x13` activates the waypoint
    // bit and transitions `0 -> 1` without sending `S2C 0x63` (`k2-w3b7-113c.ts:2210-2227`), so a
    // second `C2S 0x13` is required once `animMode !== 0` to open the menu and set `bInteract = 1`.
    if (wp.animMode === 0) {
      const targetWpId = wp.unitId
      this.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, targetWpId))
      this.stepFrames(Math.min(12, this.remainingFrames(endFrame)), () => {
        const cur = findLoadedWp()
        return cur !== undefined && cur.unitId === targetWpId && cur.animMode !== 0
      })
      if (this.frame >= endFrame) return false
      wp = findLoadedWp()
      if (wp === undefined || wp.animMode === 0) return false
    }

    // Open `S2C 0x63` menu and wait until `bInteract` binds to this waypoint object.
    const wpId = wp.unitId
    const pBeforeOpen = this.observePlayer()
    const alreadyOpen =
      pBeforeOpen.isInteracting &&
      pBeforeOpen.interactType === C2S_UNIT_TYPE_OBJECT &&
      pBeforeOpen.interactUnitId === wpId
    if (!alreadyOpen) {
      this.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, wpId))
      this.stepFrames(Math.min(12, this.remainingFrames(endFrame)), () => {
        const p = this.observePlayer()
        return p.isInteracting && p.interactType === C2S_UNIT_TYPE_OBJECT && p.interactUnitId === wpId
      })
    }
    if (this.frame >= endFrame) return false

    const pReady = this.observePlayer()
    if (
      pReady.waypointCooldownRemainingMs > 0 ||
      !pReady.isInteracting ||
      pReady.interactType !== C2S_UNIT_TYPE_OBJECT ||
      pReady.interactUnitId !== wpId
    ) {
      return false
    }

    this.sendC2S(encodeWaypointInteract(wpId, dest))
    this.stepFrames(
      Math.min(20, this.remainingFrames(endFrame)),
      () => this.currentAreaId === dest,
    )
    return this.currentAreaId === dest
  }

  /**
   * Engage and kill alive hostile non-NPC monsters strictly through C2S skill & movement packets.
   * Filters out town NPCs, friendly mercs/summons, non-killable props, and dead/dying monsters.
   */
  engageMonsters(options: EngageMonstersOptions = {}): EngageResult {
    const startFrame = this.frame
    const localBudget = options.maxFrames !== undefined ? options.maxFrames : 400
    const endFrame = Math.min(this.maxFrames, startFrame + Math.max(0, localBudget | 0))
    const searchRadius = options.searchRadius !== undefined ? options.searchRadius : 40
    const searchRadiusSq = searchRadius * searchRadius
    const castInterval = options.castIntervalFrames !== undefined ? options.castIntervalFrames : 8
    const targetClassSet =
      options.targetClassIds !== undefined ? new Set<number>(options.targetClassIds) : undefined
    const priorityClassSet =
      options.priorityClassIds !== undefined ? new Set<number>(options.priorityClassIds) : undefined

    const skillCfg = this.resolveCombatSkill({
      skillId: options.skillId,
      hand: options.hand,
      targetMode: options.targetMode,
      castRange: options.castRange,
    })

    const initialPlr = this.observePlayer()
    if (TOWN_AREA_IDS_113C.has(initialPlr.areaId)) {
      return { killedCount: 0, killedUnitIds: [], remainingCount: 0, framesUsed: 0 }
    }

    const targetLevel = options.levelId !== undefined ? options.levelId : initialPlr.areaId

    const trackedAlive = new Set<number>()
    const killedIds: number[] = []
    const killedSet = new Set<number>()
    const failedLosAttempts = new Map<number, number>()
    const noDamageHits = new Map<number, number>()

    const getMatchingTargets = (plr: ObservedPlayerState): ObservedMonster[] => {
      const units = readActiveUnits(this.adapter)
      const list: ObservedMonster[] = []
      for (let i = 0; i < units.monsters.length; i++) {
        const mon = units.monsters[i]!
        if (!mon.isHostile) continue
        if (mon.levelId !== targetLevel) continue
        if (options.roomPtr !== undefined && mon.roomPtr !== options.roomPtr) continue
        if (targetClassSet !== undefined && !targetClassSet.has(mon.classId)) continue
        if (distSq(plr.x, plr.y, mon.x, mon.y) > searchRadiusSq) continue
        list.push(mon)
      }
      list.sort((a, b) => {
        const aBlocked = (failedLosAttempts.get(a.unitId) ?? 0) >= 2 ? 1 : 0
        const bBlocked = (failedLosAttempts.get(b.unitId) ?? 0) >= 2 ? 1 : 0
        if (aBlocked !== bBlocked) return aBlocked - bBlocked
        if (priorityClassSet !== undefined) {
          const aPri = priorityClassSet.has(a.classId) ? 0 : 1
          const bPri = priorityClassSet.has(b.classId) ? 0 : 1
          if (aPri !== bPri) return aPri - bPri
        }
        return (
          distSq(plr.x, plr.y, a.x, a.y) - distSq(plr.x, plr.y, b.x, b.y) ||
          a.unitId - b.unitId ||
          a.y - b.y ||
          a.x - b.x
        )
      })
      return list
    }

    if (this.frame >= endFrame) {
      return {
        killedCount: 0,
        killedUnitIds: [],
        remainingCount: getMatchingTargets(initialPlr).length,
        framesUsed: 0,
      }
    }

    this.selectSkill(skillCfg.hand, skillCfg.skillId)

    const updateKills = (): void => {
      if (trackedAlive.size === 0) return
      const units = readActiveUnits(this.adapter)
      const aliveNow = new Set<number>()
      for (let i = 0; i < units.monsters.length; i++) {
        const mon = units.monsters[i]!
        if (!mon.isDead && mon.hp > 0) aliveNow.add(mon.unitId)
      }
      for (const uid of trackedAlive) {
        if (!aliveNow.has(uid) && !killedSet.has(uid)) {
          killedSet.add(uid)
          killedIds.push(uid)
        }
      }
    }

    let loopIter = 0
    const maxLoopIters = Math.max(64, (endFrame - startFrame) * 2 + 32)
    while (this.frame < endFrame && loopIter++ < maxLoopIters) {
      if (options.stopWhen !== undefined && options.stopWhen()) break
      if (options.maxKills !== undefined && killedIds.length >= options.maxKills) break

      this.drinkPotionIfNeeded({ maxEndFrame: endFrame })
      if (this.frame >= endFrame) break
      const plr = this.observePlayer()
      if (TOWN_AREA_IDS_113C.has(plr.areaId)) break

      const targets = getMatchingTargets(plr)
      for (let i = 0; i < targets.length; i++) {
        trackedAlive.add(targets[i]!.unitId)
      }
      updateKills()
      if (options.maxKills !== undefined && killedIds.length >= options.maxKills) break
      if (targets.length === 0) break

      const target = targets[0]!
      const grid = readLoadedCollisionGrid(this.adapter)
      const d = chebyshevDist(plr.x, plr.y, target.x, target.y)
      const needLos = skillCfg.castRange > 3
      const clearLos =
        !needLos || hasClearLine(grid, plr.x, plr.y, target.x, target.y, MISSILE_LOS_COLLIDE_MASK_113C)

      if (d > skillCfg.castRange || !clearLos) {
        if ((failedLosAttempts.get(target.unitId) ?? 0) >= 2) {
          break
        }
        const beforeX = plr.x
        const beforeY = plr.y
        const desiredRadius = !clearLos
          ? 2
          : Math.max(2, Math.min(skillCfg.castRange - 2, 8))
        const walkRes = this.walkTo(target.x, target.y, {
          arrivalRadius: desiredRadius,
          maxFrames: Math.min(45, this.remainingFrames(endFrame)),
          engageBlockingMonsters: false,
          stopWhen: () => {
            const pNow = this.observePlayer()
            const curUnits = readActiveUnits(this.adapter)
            const fresh = curUnits.monsters.find((m) => m.unitId === target.unitId)
            if (fresh === undefined || !fresh.isHostile) return true
            const curDist = chebyshevDist(pNow.x, pNow.y, fresh.x, fresh.y)
            if (curDist > skillCfg.castRange) return false
            if (!needLos) return true
            const gNow = readLoadedCollisionGrid(this.adapter)
            return hasClearLine(gNow, pNow.x, pNow.y, fresh.x, fresh.y, MISSILE_LOS_COLLIDE_MASK_113C)
          },
        })
        const afterPlr = this.observePlayer()
        const afterUnits = readActiveUnits(this.adapter)
        const afterMon = afterUnits.monsters.find((m) => m.unitId === target.unitId)
        if (afterMon !== undefined && afterMon.isHostile) {
          const afterDist = chebyshevDist(afterPlr.x, afterPlr.y, afterMon.x, afterMon.y)
          const afterGrid = readLoadedCollisionGrid(this.adapter)
          const afterLos =
            !needLos ||
            hasClearLine(afterGrid, afterPlr.x, afterPlr.y, afterMon.x, afterMon.y, MISSILE_LOS_COLLIDE_MASK_113C)
          if (afterDist > skillCfg.castRange || !afterLos) {
            if (
              walkRes.framesUsed === 0 ||
              (!walkRes.reached &&
                (afterDist >= d - 3 || chebyshevDist(beforeX, beforeY, afterPlr.x, afterPlr.y) <= 3))
            ) {
              failedLosAttempts.set(target.unitId, (failedLosAttempts.get(target.unitId) ?? 0) + 1)
            }
          } else {
            failedLosAttempts.delete(target.unitId)
          }
        }
        updateKills()
        continue
      }

      // Target is in range and line-of-sight: if consecutive ranged casts dealt zero damage
      // (e.g., missile radius clipped a cave pillar), step closer around the corner first.
      const priorNoDmg = noDamageHits.get(target.unitId) ?? 0
      if (needLos && priorNoDmg >= 2 && d > 5) {
        if ((failedLosAttempts.get(target.unitId) ?? 0) >= 2) {
          break
        }
        const walkRes = this.walkTo(target.x, target.y, {
          arrivalRadius: 3,
          maxFrames: Math.min(40, this.remainingFrames(endFrame)),
          engageBlockingMonsters: false,
          stopWhen: () => {
            const pNow = this.observePlayer()
            const curUnits = readActiveUnits(this.adapter)
            const fresh = curUnits.monsters.find((m) => m.unitId === target.unitId)
            return fresh === undefined || !fresh.isHostile || chebyshevDist(pNow.x, pNow.y, fresh.x, fresh.y) <= 3
          },
        })
        const afterPlr = this.observePlayer()
        const afterUnits = readActiveUnits(this.adapter)
        const afterMon = afterUnits.monsters.find((m) => m.unitId === target.unitId)
        const afterDist = afterMon !== undefined ? chebyshevDist(afterPlr.x, afterPlr.y, afterMon.x, afterMon.y) : 0
        if (walkRes.framesUsed === 0 || (!walkRes.reached && afterDist >= d - 3)) {
          failedLosAttempts.set(target.unitId, (failedLosAttempts.get(target.unitId) ?? 0) + 1)
        }
        noDamageHits.delete(target.unitId)
        updateKills()
        continue
      }

      // Mana-aware fallback: if casting an expensive spell with critically low mana, fall back
      // to a cheaper learned offensive spell (Fireball 47 / Fire Bolt 36 / Charged Bolt 38 / Attack 0)
      // so the bot never deadlocks on zero mana.
      let activeSkillCfg = skillCfg
      if (plr.mana < 30 && (skillCfg.skillId === 64 || skillCfg.skillId === 53 || skillCfg.skillId === 59 || skillCfg.skillId === 49)) {
        const learned = new Set<number>()
        for (let i = 0; i < plr.learnedSkills.length; i++) {
          const sk = plr.learnedSkills[i]!
          if (sk.level > 0 && sk.itemGuid === 0xffffffff) learned.add(sk.skillId)
        }
        const fallbackId =
          plr.mana >= 12 && learned.has(47)
            ? 47
            : plr.mana >= 5 && learned.has(36)
              ? 36
              : plr.mana >= 5 && learned.has(38)
                ? 38
                : 0
        activeSkillCfg = this.resolveCombatSkill({ skillId: fallbackId })
        this.selectSkill(activeSkillCfg.hand, activeSkillCfg.skillId)
      } else if (
        (activeSkillCfg.hand === 'right' && plr.rightSkillId !== activeSkillCfg.skillId) ||
        (activeSkillCfg.hand === 'left' && plr.leftSkillId !== activeSkillCfg.skillId)
      ) {
        this.selectSkill(activeSkillCfg.hand, activeSkillCfg.skillId)
      }

      if (this.frame >= endFrame) break

      // Target is in range and line-of-sight: emit genuine C2S skill packet.
      const hpBeforeCast = target.hp
      const clampedTarget = clampWaypointToward(plr, { x: target.x, y: target.y }, 40)
      if (activeSkillCfg.hand === 'right') {
        if (activeSkillCfg.targetMode === 'unit') {
          this.sendC2S(encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, target.unitId))
        } else {
          this.sendC2S(encodeRightSkillOnLocation(clampedTarget.x, clampedTarget.y))
        }
      } else {
        if (activeSkillCfg.targetMode === 'unit') {
          this.sendC2S(encodeLeftSkillOnUnit(C2S_UNIT_TYPE_MONSTER, target.unitId))
        } else {
          this.sendC2S(encodeLeftSkillOnLocation(clampedTarget.x, clampedTarget.y))
        }
      }

      this.stepFrames(Math.min(castInterval, this.remainingFrames(endFrame)), () => {
        if (options.stopWhen !== undefined && options.stopWhen()) return true
        const curUnits = readActiveUnits(this.adapter)
        const fresh = curUnits.monsters.find((m) => m.unitId === target.unitId)
        return fresh === undefined || !fresh.isHostile
      })
      const postUnits = readActiveUnits(this.adapter)
      const postMon = postUnits.monsters.find((m) => m.unitId === target.unitId)
      if (postMon !== undefined && postMon.isHostile) {
        if (postMon.hp >= hpBeforeCast) {
          noDamageHits.set(target.unitId, (noDamageHits.get(target.unitId) ?? 0) + 1)
        } else {
          noDamageHits.delete(target.unitId)
        }
      } else {
        noDamageHits.delete(target.unitId)
      }
      updateKills()
    }

    updateKills()
    const remaining = getMatchingTargets(this.observePlayer()).length
    return {
      killedCount: killedIds.length,
      killedUnitIds: killedIds,
      remainingCount: remaining,
      framesUsed: this.frame - startFrame,
    }
  }

  /**
   * Clear all hostile monsters in the player's current room — or, if empty and
   * `findPopulatedRoomIfEmpty !== false`, walk to the nearest populated room in the current area
   * and clear it.
   */
  clearRoom(options: ClearRoomOptions = {}): EngageResult {
    const startFrame = this.frame
    const localBudget = options.maxFrames !== undefined ? options.maxFrames : 600
    const endFrame = Math.min(this.maxFrames, startFrame + localBudget)
    const findIfEmpty = options.findPopulatedRoomIfEmpty !== false
    const plr = this.observePlayer()
    const levelId = options.levelId !== undefined ? options.levelId : plr.areaId
    if (TOWN_AREA_IDS_113C.has(levelId)) {
      return { killedCount: 0, killedUnitIds: [], remainingCount: 0, framesUsed: 0 }
    }

    const pickTargetRoomPtr = (): number => {
      const p = this.observePlayer()
      const units = readActiveUnits(this.adapter)
      const hostilesInLevel = units.monsters.filter((m) => m.isHostile && m.levelId === levelId)
      if (hostilesInLevel.some((m) => m.roomPtr === p.pRoom)) {
        return p.pRoom
      }
      if (!findIfEmpty || hostilesInLevel.length === 0) {
        return hostilesInLevel.length > 0 ? hostilesInLevel[0]!.roomPtr : 0
      }
      hostilesInLevel.sort(
        (a, b) =>
          distSq(p.x, p.y, a.x, a.y) - distSq(p.x, p.y, b.x, b.y) ||
          a.unitId - b.unitId,
      )
      return hostilesInLevel[0]!.roomPtr
    }

    let targetRoomPtr = options.roomPtr !== undefined ? options.roomPtr : pickTargetRoomPtr()

    // If no active room in the current level has monsters yet, walk across generated Room2s to wake one up.
    if (targetRoomPtr === 0 && findIfEmpty) {
      const room2s = readGeneratedLevelRooms(this.adapter, levelId)
      const sortedRooms = room2s.slice().sort((a, b) => {
        const acx = a.subX + (a.subW >> 1)
        const acy = a.subY + (a.subH >> 1)
        const bcx = b.subX + (b.subW >> 1)
        const bcy = b.subY + (b.subH >> 1)
        return (
          distSq(plr.x, plr.y, acx, acy) - distSq(plr.x, plr.y, bcx, bcy) ||
          a.subY - b.subY ||
          a.subX - b.subX
        )
      })
      for (let i = 0; i < sortedRooms.length && this.frame < endFrame; i++) {
        const r2 = sortedRooms[i]!
        const cx = r2.subX + (r2.subW >> 1)
        const cy = r2.subY + (r2.subH >> 1)
        this.walkTo(cx, cy, {
          arrivalRadius: 8,
          maxFrames: Math.min(120, this.remainingFrames(endFrame)),
          engageBlockingMonsters: false,
          stopWhen: () => pickTargetRoomPtr() !== 0,
        })
        targetRoomPtr = pickTargetRoomPtr()
        if (targetRoomPtr !== 0) break
      }
    }

    if (targetRoomPtr === 0 || this.frame >= endFrame) {
      const remainingInRoom =
        targetRoomPtr === 0
          ? 0
          : readActiveUnits(this.adapter).monsters.filter(
              (m) => m.isHostile && m.levelId === levelId && m.roomPtr === targetRoomPtr,
            ).length
      return {
        killedCount: 0,
        killedUnitIds: [],
        remainingCount: remainingInRoom,
        framesUsed: this.frame - startFrame,
      }
    }

    // Walk closer to the target room if far away.
    const rooms = readActiveRooms(this.adapter)
    const targetRoom = rooms.find((r) => r.ptr === targetRoomPtr)
    if (targetRoom !== undefined && this.frame < endFrame) {
      const pNow = this.observePlayer()
      const rcx = targetRoom.subX + (targetRoom.subW >> 1)
      const rcy = targetRoom.subY + (targetRoom.subH >> 1)
      if (chebyshevDist(pNow.x, pNow.y, rcx, rcy) > 20) {
        this.walkTo(rcx, rcy, {
          arrivalRadius: 12,
          maxFrames: Math.min(120, this.remainingFrames(endFrame)),
          engageBlockingMonsters: false,
        })
      }
    }

    if (this.frame >= endFrame) {
      const remainingInRoom = readActiveUnits(this.adapter).monsters.filter(
        (m) => m.isHostile && m.levelId === levelId && m.roomPtr === targetRoomPtr,
      ).length
      return {
        killedCount: 0,
        killedUnitIds: [],
        remainingCount: remainingInRoom,
        framesUsed: this.frame - startFrame,
      }
    }

    const res = this.engageMonsters({
      ...options,
      levelId,
      roomPtr: targetRoomPtr,
      searchRadius: options.searchRadius !== undefined ? options.searchRadius : 45,
      maxFrames: this.remainingFrames(endFrame),
    })

    return {
      killedCount: res.killedCount,
      killedUnitIds: res.killedUnitIds,
      remainingCount: res.remainingCount,
      framesUsed: this.frame - startFrame,
    }
  }

  /**
   * Interact with a town/field NPC following the exact 1.13c 3-way handshake
   * (`C2S 0x13` -> wait `bInteract` -> `C2S 0x2F` -> optional `0x31`/`0x34`/`0x38` -> `C2S 0x30`).
   */
  talkToNpc(npcClassId: number, options: TalkToNpcOptions = {}): boolean {
    const cid = npcClassId | 0
    const budget = options.maxFrames !== undefined ? options.maxFrames : 300
    const startFrame = this.frame
    const endFrame = Math.min(this.maxFrames, startFrame + Math.max(0, budget | 0))
    const startArea = this.currentAreaId
    if (this.frame >= endFrame) return false

    const findNpc = (): ObservedMonster | undefined => {
      const units = readActiveUnits(this.adapter)
      return units.npcs.find((n) => n.classId === cid && n.levelId === this.currentAreaId)
    }

    // If NPC is not yet in an active Room1, walk toward its Room2 preset (or explore current level
    // rooms when returning via waypoint after the NPC's room was unloaded and `pPresetUnits` cleared).
    if (findNpc() === undefined && this.frame < endFrame) {
      let foundPreset = false
      const room2s = readGeneratedLevelRooms(this.adapter, startArea)
      for (let i = 0; i < room2s.length; i++) {
        const pre = room2s[i]!.presets.find((p) => p.unitType === 1 && p.classId === cid)
        if (pre !== undefined) {
          foundPreset = true
          this.walkTo(pre.x, pre.y, {
            arrivalRadius: 6,
            maxFrames: this.walkBudgetWithReserve(endFrame, 40),
            stopWhen: () => {
              const loaded = findNpc()
              if (loaded === undefined) return false
              const pNow = this.observePlayer()
              return chebyshevDist(pNow.x, pNow.y, loaded.x, loaded.y) <= 12
            },
          })
          break
        }
      }
      if (!foundPreset && findNpc() === undefined && this.frame < endFrame) {
        this.exploreCurrentLevel({
          maxFrames: this.walkBudgetWithReserve(endFrame, 50),
          engageMonsters: false,
          walkMaxFramesPerRoom: 55,
          stopWhen: () => findNpc() !== undefined,
        })
      }
    }

    let npc = findNpc()
    if (npc === undefined || this.frame >= endFrame) return false

    // Step 1: Walk within `dist <= 4` and establish `C2S 0x13` interaction.
    let engaged = false
    for (let attempt = 0; attempt < 4 && this.frame < endFrame; attempt++) {
      npc = findNpc()
      if (npc === undefined) return false
      this.walkTo(npc.x, npc.y, {
        arrivalRadius: 3,
        maxFrames: this.walkBudgetWithReserve(endFrame, 30),
      })
      if (this.frame >= endFrame) return false
      npc = findNpc()
      if (npc === undefined) return false
      const targetUid = npc.unitId
      this.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_MONSTER, targetUid))
      this.stepFrames(Math.min(16, this.remainingFrames(endFrame)), () => {
        const p = this.observePlayer()
        return p.isInteracting && p.interactUnitId === targetUid
      })
      const pAfter = this.observePlayer()
      if (pAfter.isInteracting && pAfter.interactUnitId === targetUid) {
        engaged = true
        break
      }
    }
    if (!engaged || npc === undefined || this.frame >= endFrame) return false

    // Step 2: Send `C2S 0x2F` (`NpcInit`) to trigger healer restore & quest callbacks.
    this.sendC2S(encodeNpcInit(npc.unitId, C2S_UNIT_TYPE_MONSTER))
    this.stepFrames(Math.min(2, this.remainingFrames(endFrame)))

    // Step 3: Optional quest scroll acknowledgements (`C2S 0x31`).
    if (options.scrollIds !== undefined) {
      for (let i = 0; i < options.scrollIds.length && this.frame < endFrame; i++) {
        this.sendC2S(encodeNpcQuestMessage(npc.unitId, options.scrollIds[i]!))
        this.stepFrames(Math.min(2, this.remainingFrames(endFrame)))
      }
    }

    // Step 4: Optional Cain Identify All (`C2S 0x34`).
    if (options.cainIdentify === true && this.frame < endFrame) {
      this.sendC2S(encodeCainIdentifyAll(npc.unitId))
      this.stepFrames(Math.min(2, this.remainingFrames(endFrame)))
    }

    // Step 5: Optional NPC Menu Request (`C2S 0x38`: Imbue, Warriv Act 2 travel, Trade, etc.).
    if (options.menuOption !== undefined && this.frame < endFrame) {
      this.sendC2S(
        encodeNpcMenuRequest(
          options.menuOption,
          npc.unitId,
          options.itemGuid !== undefined ? options.itemGuid : 0,
        ),
      )
      this.stepFrames(Math.min(4, this.remainingFrames(endFrame)))
    }

    // Step 6: Cleanly cancel NPC interaction (`C2S 0x30`) if still interacting in the same area.
    if (options.closeAfter !== false && this.frame < endFrame) {
      const pNow = this.observePlayer()
      if (pNow.isInteracting && pNow.areaId === startArea) {
        this.sendC2S(encodeNpcCancel(npc.unitId, C2S_UNIT_TYPE_MONSTER))
        this.stepFrames(Math.min(2, this.remainingFrames(endFrame)))
      }
    }

    return true
  }

  /**
   * Walk to a world object (`UNIT_OBJECT`, `unitType = 2`) by `unitId` or `classId` and operate
   * it via `C2S 0x13 [2, objUid]`.
   */
  operateObject(
    target: number | { readonly unitId?: number | undefined; readonly classId?: number | undefined },
    options: OperateObjectOptions = {},
  ): boolean {
    const budget = options.maxFrames !== undefined ? options.maxFrames : 300
    const startFrame = this.frame
    const endFrame = Math.min(this.maxFrames, startFrame + Math.max(0, budget | 0))
    const startArea = this.currentAreaId
    if (this.frame >= endFrame) return false

    const findObj = (): ObservedObject | undefined => {
      const units = readActiveUnits(this.adapter)
      const plr = this.observePlayer()
      const matches = units.objects.filter((o) => {
        if (typeof target === 'number') return o.unitId === (target >>> 0)
        if (target.unitId !== undefined && o.unitId !== (target.unitId >>> 0)) return false
        if (target.classId !== undefined && o.classId !== (target.classId | 0)) return false
        return o.levelId === startArea
      })
      if (matches.length === 0) return undefined
      matches.sort(
        (a, b) =>
          distSq(plr.x, plr.y, a.x, a.y) - distSq(plr.x, plr.y, b.x, b.y) ||
          a.unitId - b.unitId,
      )
      return matches[0]
    }

    // If specified by classId and not yet loaded in active Room1s, walk toward its Room2 preset.
    if (
      findObj() === undefined &&
      typeof target !== 'number' &&
      target.classId !== undefined &&
      this.frame < endFrame
    ) {
      const room2s = readGeneratedLevelRooms(this.adapter, startArea)
      for (let i = 0; i < room2s.length; i++) {
        const pre = room2s[i]!.presets.find(
          (p) => p.unitType === 2 && p.classId === target.classId,
        )
        if (pre !== undefined) {
          this.walkTo(pre.x, pre.y, {
            arrivalRadius: 5,
            maxFrames: this.walkBudgetWithReserve(endFrame, 30),
            stopWhen: () => {
              const loaded = findObj()
              if (loaded === undefined) return false
              const pNow = this.observePlayer()
              return chebyshevDist(pNow.x, pNow.y, loaded.x, loaded.y) <= 12
            },
          })
          break
        }
      }
    }

    const obj = findObj()
    if (obj === undefined) return false
    if (options.waitForMode !== undefined && obj.animMode === options.waitForMode) {
      return true
    }
    if (this.frame >= endFrame) return false

    const walkRes = this.walkTo(obj.x, obj.y, {
      arrivalRadius: 2,
      maxFrames: this.walkBudgetWithReserve(endFrame, 20),
    })
    if (this.frame >= endFrame) return false
    const pAfterWalk = this.observePlayer()
    if (!walkRes.reached && chebyshevDist(pAfterWalk.x, pAfterWalk.y, obj.x, obj.y) > 5) {
      return false
    }

    this.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, obj.unitId))
    this.stepFrames(Math.min(15, this.remainingFrames(endFrame)), () => {
      if (options.waitForMode === undefined) return false
      const cur = readActiveUnits(this.adapter).objects.find((o) => o.unitId === obj.unitId)
      return cur !== undefined && cur.animMode === options.waitForMode
    })

    if (options.waitForMode !== undefined) {
      const cur = readActiveUnits(this.adapter).objects.find((o) => o.unitId === obj.unitId)
      return cur !== undefined && cur.animMode === options.waitForMode
    }
    return true
  }

  /**
   * Walk to a ground item matching an item code string, `unitId`, or predicate, and pick it up
   * via `C2S 0x16 [4, itemUid, toCursor]`.
   */
  pickupGroundItem(
    matcher: string | number | ((item: ObservedGroundItem) => boolean),
    options: PickupItemOptions = {},
  ): ObservedGroundItem | null {
    const budget = options.maxFrames !== undefined ? options.maxFrames : 200
    const startFrame = this.frame
    const endFrame = Math.min(this.maxFrames, startFrame + Math.max(0, budget | 0))
    const toCursor = options.toCursor === true
    if (this.frame >= endFrame) return null
    const plr = this.observePlayer()

    const matchesPredicate = (it: ObservedGroundItem): boolean => {
      if (typeof matcher === 'number') return it.unitId === (matcher >>> 0)
      if (typeof matcher === 'string') return it.code === matcher.trim()
      return matcher(it)
    }

    const units = readActiveUnits(this.adapter)
    const candidates = units.groundItems.filter((it) => matchesPredicate(it))
    if (candidates.length === 0) return null

    candidates.sort(
      (a, b) =>
        distSq(plr.x, plr.y, a.x, a.y) - distSq(plr.x, plr.y, b.x, b.y) ||
        a.unitId - b.unitId,
    )
    const chosen = candidates[0]!

    const walkRes = this.walkTo(chosen.x, chosen.y, {
      arrivalRadius: 2,
      maxFrames: this.walkBudgetWithReserve(endFrame, 20),
    })
    if (this.frame >= endFrame) return null
    const pAfterWalk = this.observePlayer()
    if (!walkRes.reached && chebyshevDist(pAfterWalk.x, pAfterWalk.y, chosen.x, chosen.y) > 5) {
      return null
    }

    this.sendC2S(encodePickupGroundItem(chosen.unitId, toCursor))
    this.stepFrames(Math.min(15, this.remainingFrames(endFrame)), () => {
      const curItems = readActiveUnits(this.adapter).groundItems
      return !curItems.some((it) => it.unitId === chosen.unitId)
    })

    const stillOnGround = readActiveUnits(this.adapter).groundItems.some(
      (it) => it.unitId === chosen.unitId,
    )
    return stillOnGround ? null : chosen
  }

  /**
   * Pick a stored inventory item onto the player cursor via `C2S 0x19` (used e.g. for Charsi Imbue).
   * Returns the picked item's `unitId`, or `null` if not found / unsuccessful.
   */
  pickupInventoryToCursor(itemUidOrCode: number | string): number | null {
    if (this.frame >= this.maxFrames) return null
    const items = readPlayerInventoryItems(this.adapter)
    const target = items.find((it) => {
      if (!it.isInventory) return false
      if (typeof itemUidOrCode === 'number') return it.unitId === (itemUidOrCode >>> 0)
      return it.code === itemUidOrCode.trim()
    })
    if (target === undefined) return null

    this.sendC2S(encodePickupInventoryToCursor(target.unitId))
    this.stepFrames(Math.min(2, this.remainingFrames(this.maxFrames)))
    const plr = this.observePlayer()
    return plr.cursorItemUnitId === target.unitId ? target.unitId : null
  }

  /**
   * Use a stored inventory item via `C2S 0x20` (e.g. Scroll of Inifuss `bks`, Town Portal `tsc`/`tbk`).
   */
  useInventoryItem(itemUidOrCode: number | string, x?: number, y?: number): boolean {
    if (this.frame >= this.maxFrames) return false
    const items = readPlayerInventoryItems(this.adapter)
    const target = items.find((it) => {
      if (!it.isInventory) return false
      if (typeof itemUidOrCode === 'number') return it.unitId === (itemUidOrCode >>> 0)
      return it.code === itemUidOrCode.trim()
    })
    if (target === undefined) return false

    const plr = this.observePlayer()
    const ux = x !== undefined ? x | 0 : plr.x
    const uy = y !== undefined ? y | 0 : plr.y
    this.sendC2S(encodeUseInventoryItem(target.unitId, ux, uy))
    this.stepFrames(Math.min(3, this.remainingFrames(this.maxFrames)))
    return true
  }

  /**
   * Deterministically sweep generated `Room2`s of the current level in nearest-neighbor order,
   * optionally engaging hostile monsters along the way, until `stopWhen()` returns `true` or all
   * rooms are visited.
   */
  exploreCurrentLevel(options: ExploreLevelOptions = {}): ExploreResult {
    const startFrame = this.frame
    const localBudget = options.maxFrames !== undefined ? options.maxFrames : 1200
    const endFrame = Math.min(this.maxFrames, startFrame + localBudget)
    const levelId = this.currentAreaId
    const shouldFight = options.engageMonsters === true && !TOWN_AREA_IDS_113C.has(levelId)
    const shouldFightBlockers =
      (options.engageBlockingMonsters !== undefined ? options.engageBlockingMonsters : shouldFight) &&
      !TOWN_AREA_IDS_113C.has(levelId)
    const preferUnpopulated = options.preferUnpopulated === true
    const searchRadius = options.engageSearchRadius !== undefined ? options.engageSearchRadius : 24
    const engageMaxFrames = options.engageMaxFrames !== undefined ? options.engageMaxFrames : 120
    const walkBudget = options.walkMaxFramesPerRoom !== undefined ? options.walkMaxFramesPerRoom : 140
    const rotation =
      options.skillRotation !== undefined && options.skillRotation.length > 0
        ? options.skillRotation
        : undefined

    const initialRoom2s = readGeneratedLevelRooms(this.adapter, levelId)
    const visited = options.visitedRoomExPtrs ?? new Set<number>()
    const deferredUnpopulated = new Set<number>()
    let populatedAnyThisPass = false
    let roomsVisited = 0
    let monstersKilled = 0
    let stoppedByCondition = false

    while (this.frame < endFrame && visited.size < initialRoom2s.length) {
      if (options.stopWhen !== undefined && options.stopWhen()) {
        stoppedByCondition = true
        break
      }

      if (shouldFight && preferUnpopulated && this.frame < endFrame) {
        const preSkillId =
          rotation !== undefined ? rotation[roomsVisited % rotation.length] : options.primarySkillId
        const preFight = this.engageMonsters({
          skillId: preSkillId,
          levelId,
          searchRadius,
          priorityClassIds: options.priorityClassIds,
          maxFrames: Math.min(engageMaxFrames, this.remainingFrames(endFrame)),
          stopWhen: options.stopWhen,
        })
        monstersKilled += preFight.killedCount
        if (options.stopWhen !== undefined && options.stopWhen()) {
          stoppedByCondition = true
          break
        }
      }

      const room2s = preferUnpopulated ? readGeneratedLevelRooms(this.adapter, levelId) : initialRoom2s
      const plr = this.observePlayer()
      const pickNextRoom = (): ObservedRoom2 | undefined => {
        let candidate = room2s[0]
        let bestPriority = 2
        let bestD = Number.MAX_SAFE_INTEGER
        let found = false
        for (let i = 0; i < room2s.length; i++) {
          const r = room2s[i]!
          if (visited.has(r.roomExPtr) || deferredUnpopulated.has(r.roomExPtr)) continue
          const pri = preferUnpopulated && !r.isPopulated ? 0 : 1
          const cx = r.subX + (r.subW >> 1)
          const cy = r.subY + (r.subH >> 1)
          const d = distSq(plr.x, plr.y, cx, cy)
          if (
            !found ||
            pri < bestPriority ||
            (pri === bestPriority &&
              (d < bestD ||
                (d === bestD &&
                  (r.subY < candidate!.subY ||
                    (r.subY === candidate!.subY && r.subX < candidate!.subX)))))
          ) {
            candidate = r
            bestPriority = pri
            bestD = d
            found = true
          }
        }
        return found ? candidate : undefined
      }

      let nextRoom = pickNextRoom()
      if (
        (nextRoom === undefined || (preferUnpopulated && nextRoom.isPopulated)) &&
        preferUnpopulated &&
        deferredUnpopulated.size > 0 &&
        populatedAnyThisPass
      ) {
        // Retry previously unreachable unpopulated rooms now that new corridors around U-bends
        // have been revealed; only retry if at least one room was populated during the last pass.
        deferredUnpopulated.clear()
        populatedAnyThisPass = false
        nextRoom = pickNextRoom()
      }
      if (nextRoom === undefined) break

      const targetRoomExPtr = nextRoom.roomExPtr
      const wasUnpopulated = !nextRoom.isPopulated
      roomsVisited++
      let tx = nextRoom.subX + (nextRoom.subW >> 1)
      let ty = nextRoom.subY + (nextRoom.subH >> 1)
      let skipWalk = false
      if (preferUnpopulated) {
        const grid = readLoadedCollisionGrid(this.adapter)
        const centerLoaded = grid.getMask(tx, ty) !== null
        if (centerLoaded && !grid.isWalkable(tx, ty)) {
          let bestTileD = Number.MAX_SAFE_INTEGER
          for (let y = nextRoom.subY + 2; y < nextRoom.subY + nextRoom.subH - 2; y += 2) {
            for (let x = nextRoom.subX + 2; x < nextRoom.subX + nextRoom.subW - 2; x += 2) {
              if (grid.isWalkable(x, y)) {
                const td = distSq(x, y, tx, ty)
                if (td < bestTileD) {
                  bestTileD = td
                  tx = x
                  ty = y
                }
              }
            }
          }
          // If the entire loaded Room2 is solid rock and already populated, no need to bump its wall.
          if (bestTileD === Number.MAX_SAFE_INTEGER && !wasUnpopulated) {
            skipWalk = true
          }
        }
      }
      const roomSkillId =
        rotation !== undefined ? rotation[(roomsVisited - 1) % rotation.length] : options.primarySkillId

      const popCountBefore = preferUnpopulated
        ? room2s.filter((rr) => rr.isPopulated).length
        : 0

      if (!skipWalk) {
        this.walkTo(tx, ty, {
          arrivalRadius: 8,
          maxFrames: Math.min(walkBudget, this.remainingFrames(endFrame)),
          engageBlockingMonsters: shouldFightBlockers,
          primarySkillId: roomSkillId,
          stopWhen: () => {
            if (options.stopWhen !== undefined && options.stopWhen()) return true
            if (preferUnpopulated && wasUnpopulated) {
              const refreshed = readGeneratedLevelRooms(this.adapter, levelId)
              const curR = refreshed.find((rr) => rr.roomExPtr === targetRoomExPtr)
              if (curR !== undefined && curR.isPopulated) return true
            }
            return false
          },
        })
      }

      if (preferUnpopulated && wasUnpopulated) {
        const refreshed = readGeneratedLevelRooms(this.adapter, levelId)
        const popCountAfter = refreshed.filter((rr) => rr.isPopulated).length
        if (popCountAfter > popCountBefore) {
          populatedAnyThisPass = true
        }
        const curR = refreshed.find((rr) => rr.roomExPtr === targetRoomExPtr)
        if (curR !== undefined && !curR.isPopulated) {
          deferredUnpopulated.add(targetRoomExPtr)
        } else {
          visited.add(targetRoomExPtr)
        }
      } else {
        visited.add(targetRoomExPtr)
      }

      if (options.stopWhen !== undefined && options.stopWhen()) {
        stoppedByCondition = true
        break
      }

      if (shouldFight && this.frame < endFrame) {
        const fight = this.engageMonsters({
          skillId: roomSkillId,
          levelId,
          searchRadius,
          priorityClassIds: options.priorityClassIds,
          maxFrames: Math.min(engageMaxFrames, this.remainingFrames(endFrame)),
          stopWhen: options.stopWhen,
        })
        monstersKilled += fight.killedCount
      }
    }

    return {
      roomsVisited,
      monstersKilled,
      stoppedByCondition,
      framesUsed: this.frame - startFrame,
    }
  }

  /**
   * Export `PlayRecordingBundle113c` and immediately execute the mandatory byte-identical replay
   * self-check (`replayPlayRecording113c`). Throws loudly if `firstMismatch !== null`.
   */
  finishAndExport(
    name: string,
    options: FinishAndExportOptions = {},
  ): BotRecordingExportResult {
    // Ensure every C2S packet queued at the current frame has been stepped into the simulation.
    if (this.lastC2sFrame === this.frame) {
      this.stepFrames(1)
    }

    const bundle = exportPlayRecording113c(this.adapter, {
      name,
      description:
        options.description !== undefined
          ? options.description
          : `Deterministic headless bot recording (${name})`,
    })

    const replay = replayPlayRecording113c(bundle, {
      resolveAreaBootstrap: this.adapter.areaBootstrapResolver,
      tables: this.adapter.bridge.tables,
    })

    if (replay.firstMismatch !== null) {
      const mm = replay.firstMismatch
      throw new Error(
        `BotDriver.finishAndExport("${name}") failed mandatory byte-identical replay self-check: ` +
          `kind=${mm.kind} index=${mm.index} expected=${mm.expected} actual=${mm.actual}`,
      )
    }

    return { bundle, replay }
  }
}
