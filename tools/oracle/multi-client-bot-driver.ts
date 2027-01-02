/**
 * Reusable deterministic `2..8`-client bot driver backed by `LocalKernelD2gsAdapter113c`
 * (`gameType = 2`, `joinFrame >= 3`) with exact replay determinism matching
 * `replayMultiClientPlayRecording113c` and `tools/oracle/headless/d2host-113c.c`.
 */

import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  bytesToHex,
  type CharClassId,
  type LocalAreaBootstrapResolver,
} from '../../src/netproto/index.ts'
import {
  LocalKernelD2gsAdapter113c,
  PLAY_RECORDING_FORMAT_113C,
  PlayRecorder113c,
  exportPlayRecording113c,
  playRecordingBytesToBase64,
  type PlayRecordedClientSpec113c,
  type PlayRecordedInput113c,
  type PlayRecordingBundle113c,
} from '../../src/server-host/index.ts'
import {
  C2S_UNIT_TYPE_MONSTER,
  C2S_UNIT_TYPE_OBJECT,
  C2S_UNIT_TYPE_TILE,
  MISSILE_LOS_COLLIDE_MASK_113C,
  chebyshevDist,
  distSq,
  encodeInteractWithEntity,
  encodeRightSkillOnLocation,
  encodeRightSkillOnUnit,
  encodeRunToLocation,
  encodeRunToUnit,
  encodeSelectSkill,
  encodeUseInventoryItem,
  encodeWaypointInteract,
  encodeWalkToUnit,
  findBestFrontierTile,
  findNearestWalkableTile,
  findPath,
  hasClearLine,
  readActLevels,
  readActiveUnits,
  readGeneratedLevelRooms,
  readLoadedCollisionGrid,
  readPlayerInventoryItems,
  readPlayerQuestWord,
  readPlayerState,
  readRoomLevelId,
  readUnitRoomPtr,
  readUnitStat,
  type ObservedGroundItem,
  type ObservedInventoryItem,
  type ObservedMonster,
  type ObservedPoint,
  type ObservedPlayerState,
  type ReadOnlyKernelView,
} from './bot/index.ts'
import {
  encodeC2s0x68Logon,
  encodeC2s0x6cSaveChunks,
  formatHeadlessClientD2cap,
  type MultiClientScriptClientConfig,
} from './multi-client-replay.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
export const ORACLE_REPO_ROOT = resolve(HERE, '../..')
export const ORACLE_TILES_DIR = resolve(ORACLE_REPO_ROOT, 'public/act-packs/tiles')
export const ORACLE_SAVES_ROOT = resolve(ORACLE_REPO_ROOT, 'tests/fixtures/oracle/saves')

export const STAT_HITPOINTS = 6
export const STAT_MAXHP = 7
export const STAT_MANA = 8
export const STAT_MAXMANA = 9
export const STAT_LEVEL = 12
export const STAT_EXPERIENCE = 13
export const STAT_GOLD = 14
export const STAT_GOLDBANK = 15

export const TOWN_WAYPOINT_CLASS_IDS: ReadonlySet<number> = new Set([119, 156, 237, 398, 429])
export const ALL_WAYPOINT_CLASS_IDS: ReadonlySet<number> = new Set([
  119, 145, 156, 157, 237, 238, 288, 323, 324, 398, 402, 429, 494, 496, 511, 539,
])

interface ExtraClientRuntime {
  readonly spec: MultiClientScriptClientConfig
  joined: boolean
  left: boolean
  getPlayerPtr: () => number
  getPlayerUnitId: () => number
  readonly s2c: Array<{ readonly frame: number; readonly bytes: Uint8Array }>
}

export function loadOracleSave(relFromSavesDir: string): Uint8Array {
  return new Uint8Array(readFileSync(join(ORACLE_SAVES_ROOT, relFromSavesDir)))
}

export class MultiClientBotDriver {
  readonly adapter: LocalKernelD2gsAdapter113c
  readonly seed: number
  readonly difficulty: 0 | 1 | 2
  readonly playersX: number
  readonly maxFrames: number
  private readonly c1Spec: MultiClientScriptClientConfig
  private readonly extras: ExtraClientRuntime[]
  private readonly allSpecs: readonly MultiClientScriptClientConfig[]
  private readonly leftClientIds = new Set<number>()
  private readonly inputs: PlayRecordedInput113c[] = []
  private readonly unsubS2c: () => void
  private finished = false

  constructor(cfg: {
    readonly seed: number
    readonly difficulty?: 0 | 1 | 2
    readonly playersX?: number
    readonly maxFrames?: number
    readonly resolveAreaBootstrap: LocalAreaBootstrapResolver
    readonly clients: readonly MultiClientScriptClientConfig[]
  }) {
    const sorted = [...cfg.clients].sort((a, b) => a.clientId - b.clientId)
    const c1 = sorted.find((c) => c.clientId === 1)
    if (c1 === undefined || c1.joinFrame !== 2) {
      throw new Error('MultiClientBotDriver requires clientId=1 with joinFrame=2')
    }
    const extraSpecs = sorted
      .filter((c) => c.clientId > 1)
      .sort((a, b) => a.joinFrame - b.joinFrame || a.clientId - b.clientId)
    if (extraSpecs.length === 0) {
      throw new Error('MultiClientBotDriver requires at least 2 clients')
    }
    if (sorted.length > 8) {
      throw new Error(`MultiClientBotDriver supports at most 8 clients (got ${sorted.length})`)
    }
    for (const cl of extraSpecs) {
      if (cl.joinFrame < 3) {
        throw new Error(`Client ${cl.clientId} must have joinFrame >= 3 (got ${cl.joinFrame})`)
      }
    }

    this.seed = cfg.seed >>> 0
    this.difficulty = cfg.difficulty ?? 0
    this.playersX = cfg.playersX ?? 1
    this.maxFrames = cfg.maxFrames ?? 8000
    this.c1Spec = c1
    this.allSpecs = sorted

    const recorder = new PlayRecorder113c()
    this.adapter = new LocalKernelD2gsAdapter113c({
      charName: c1.charName,
      d2s: c1.d2sBytes,
      difficulty: this.difficulty,
      gameType: 2,
      mapSeed: this.seed,
      playersX: this.playersX,
      playRecorder: recorder,
      resolveAreaBootstrap: cfg.resolveAreaBootstrap,
    })

    this.extras = extraSpecs.map((spec) => ({
      spec,
      joined: false,
      left: false,
      getPlayerPtr: () => 0,
      getPlayerUnitId: () => 0,
      s2c: [],
    }))

    const bucketByCid = new Map<number, ExtraClientRuntime>()
    for (const ex of this.extras) {
      bucketByCid.set(ex.spec.clientId, ex)
    }

    this.unsubS2c = this.adapter.bridge.onUncompressedS2CPacket((pkt) => {
      if (pkt.queue !== 1) return
      const rt = bucketByCid.get(pkt.clientId)
      if (rt !== undefined) {
        rt.s2c.push({ frame: pkt.frame, bytes: pkt.bytes.slice() })
      }
    })
  }

  get frame(): number {
    return this.adapter.bridge.frame
  }

  hasClientLeft(cid: number): boolean {
    return this.leftClientIds.has(cid)
  }

  private joinDueClientsForNextFrame(nextFrame: number): void {
    for (const ex of this.extras) {
      if (ex.joined || ex.spec.joinFrame !== nextFrame) continue
      const handle = this.adapter.bridge.registerHeadlessClient(ex.spec.clientId, {
        defaultCharName: ex.spec.charName,
        defaultCharClass: ex.spec.charClass as CharClassId,
        wireFormat: 'uncompressed',
        deferJoinTick: true,
        logonComplete: true,
      })
      ex.getPlayerPtr = () => handle.getPlayerPtr()
      ex.getPlayerUnitId = () => handle.getPlayerUnitId()
      if (
        !this.adapter.bridge.feedC2SPacket(
          ex.spec.clientId,
          encodeC2s0x68Logon(ex.spec.charClass, ex.spec.charName, 1, this.seed),
        )
      ) {
        throw new Error(`Failed to enqueue C2S 0x68 for cid=${ex.spec.clientId}`)
      }
      for (const chunk of encodeC2s0x6cSaveChunks(ex.spec.d2sBytes)) {
        if (!this.adapter.bridge.feedC2SPacket(ex.spec.clientId, chunk)) {
          throw new Error(`Failed to enqueue C2S 0x6C for cid=${ex.spec.clientId}`)
        }
      }
      if (!this.adapter.bridge.feedC2SPacket(ex.spec.clientId, new Uint8Array([0x6b]))) {
        throw new Error(`Failed to enqueue C2S 0x6B for cid=${ex.spec.clientId}`)
      }
      ex.joined = true
    }
  }

  stepFrame(): number {
    if (this.frame >= this.maxFrames) {
      throw new Error(`MultiClientBotDriver exceeded maxFrames=${this.maxFrames}`)
    }
    this.joinDueClientsForNextFrame(this.frame + 1)
    return this.adapter.bridge.stepFrame()
  }

  stepFrames(count: number): number {
    for (let i = 0; i < count; i++) {
      this.stepFrame()
    }
    return this.frame
  }

  /** Step until all configured clients have joined (at least `max(joinFrame)`). */
  stepUntilAllJoined(extraSettleFrames = 2): number {
    const maxJoin = Math.max(...this.allSpecs.map((c) => c.joinFrame))
    const target = maxJoin + extraSettleFrames
    if (this.frame < target) {
      this.stepFrames(target - this.frame)
    }
    return this.frame
  }

  getPlayerPtr(cid: number): number {
    if (this.leftClientIds.has(cid)) return 0
    if (cid === 1) return this.adapter.handle.getPlayerPtr() >>> 0
    const ex = this.extras.find((e) => e.spec.clientId === cid)
    return ex !== undefined ? (ex.getPlayerPtr() >>> 0) : 0
  }

  getPlayerUnitId(cid: number): number {
    if (this.leftClientIds.has(cid)) return 0
    if (cid === 1) return this.adapter.handle.getPlayerUnitId() >>> 0
    const ex = this.extras.find((e) => e.spec.clientId === cid)
    return ex !== undefined ? (ex.getPlayerUnitId() >>> 0) : 0
  }

  view(cid: number): ReadOnlyKernelView {
    const m = this.adapter.bridge.m
    const pPlayer = this.getPlayerPtr(cid)
    if (pPlayer === 0) {
      throw new Error(`Client ${cid} has no live player unit yet at F${this.frame}`)
    }
    const pRoom = readUnitRoomPtr(m, pPlayer)
    const areaId = pRoom !== 0 ? readRoomLevelId(m, pRoom) : 1
    const act = (m.u8((pPlayer + 0x18) >>> 0) & 0xff) as 0 | 1 | 2 | 3 | 4
    return {
      m,
      pGame: this.adapter.bridge.pGame,
      pPlayer,
      frame: this.frame,
      act,
      areaId,
      difficulty: this.difficulty,
    }
  }

  observePlayer(cid: number): ObservedPlayerState {
    return readPlayerState(this.view(cid))
  }

  observeStat(cid: number, statId: number, layer = 0): number {
    return readUnitStat(this.adapter.bridge.m, this.getPlayerPtr(cid), statId, layer)
  }

  observeExp(cid: number): number {
    return this.observeStat(cid, STAT_EXPERIENCE, 0) >>> 0
  }

  observeGold(cid: number): number {
    return this.observeStat(cid, STAT_GOLD, 0) >>> 0
  }

  observeInventory(cid: number): readonly ObservedInventoryItem[] {
    return readPlayerInventoryItems(this.view(cid))
  }

  observeActiveUnits(cid: number) {
    return readActiveUnits(this.view(cid))
  }

  observeQuestWord(cid: number, questId: number): number {
    return readPlayerQuestWord(this.view(cid), questId)
  }

  sendC2s(cid: number, bytes: Uint8Array, queue?: 0 | 1): void {
    const op = bytes[0]!
    const resolvedQueue: 0 | 1 = queue ?? (op >= 0x67 && op <= 0x70 ? 0 : 1)
    if (!this.adapter.bridge.feedC2SPacket(cid, bytes)) {
      throw new Error(
        `MultiClientBotDriver: D2Net rejected C2S 0x${op.toString(16)} for cid=${cid} at F${this.frame}`,
      )
    }
    this.inputs.push({
      frame: this.frame,
      queue: resolvedQueue,
      clientId: cid,
      c2s: bytesToHex(bytes),
    })
  }

  /** Enqueue multiple clients' C2S packets on the exact same server frame before stepping. */
  sendSameFrameBatch(
    ops: ReadonlyArray<{ readonly cid: number; readonly bytes: Uint8Array; readonly queue?: 0 | 1 }>,
  ): void {
    for (const op of ops) {
      this.sendC2s(op.cid, op.bytes, op.queue)
    }
  }

  /**
   * Disconnect `cid` (`cid >= 2`) mid-game via Queue-0 `C2S 0x69 LeaveGame` (`D2Game:0x6FC4DC70`),
   * stepping `settleFrames` so `S2C 0x5C`, `S2C 0x0A`, and `S2C 0x5A` settle on remaining peers.
   */
  leaveClient(cid: number, settleFrames = 4): void {
    if (cid <= 1) {
      throw new Error('MultiClientBotDriver.leaveClient only supports mid-game peer exits (cid >= 2)')
    }
    if (this.leftClientIds.has(cid)) {
      throw new Error(`Client ${cid} already left`)
    }
    this.sendC2s(cid, new Uint8Array([0x69]), 0)
    this.leftClientIds.add(cid)
    const ex = this.extras.find((e) => e.spec.clientId === cid)
    if (ex !== undefined) ex.left = true
    this.stepFrames(settleFrames)
  }

  /** Send `C2S 0x02 WalkToUnit` or `C2S 0x04 RunToUnit` (`S2C 0x10 PlayerMoveToTarget` to peers). */
  moveClientToUnit(cid: number, unitType: number, unitId: number, run = true): void {
    this.sendC2s(cid, run ? encodeRunToUnit(unitType, unitId) : encodeWalkToUnit(unitType, unitId))
  }

  selectSkill(cid: number, hand: 'left' | 'right', skillId: number): void {
    const p = this.observePlayer(cid)
    const cur = hand === 'left' ? p.leftSkillId : p.rightSkillId
    if (cur === skillId) return
    this.sendC2s(cid, encodeSelectSkill(hand, skillId))
    this.stepFrame()
  }

  /** Walk `cid` to `(targetX, targetY)` via deterministic A* over currently loaded rooms. */
  walkClientTo(
    cid: number,
    targetX: number,
    targetY: number,
    opts?: {
      readonly arrivalRadius?: number
      readonly maxFrames?: number
      readonly stopWhen?: () => boolean
      readonly avoidBuckets?: Set<string>
    },
  ): boolean {
    const arrivalRadius = opts?.arrivalRadius ?? 3
    const maxFrames = opts?.maxFrames ?? 300
    const startFrame = this.frame
    const avoidBuckets = opts?.avoidBuckets ?? new Set<string>()
    let activeFrontierGoal: ObservedPoint | null = null
    let lastX = -1
    let lastY = -1
    let stuckTicks = 0
    const bucketKey = (x: number, y: number): string => `${Math.floor(x / 12)},${Math.floor(y / 12)}`

    while (this.frame - startFrame < maxFrames) {
      if (opts?.stopWhen?.() === true) return true
      const plr = this.observePlayer(cid)
      if (chebyshevDist(plr.x, plr.y, targetX, targetY) <= arrivalRadius) {
        return true
      }

      const v = this.view(cid)
      const grid = readLoadedCollisionGrid(v)
      const units = readActiveUnits(v)
      const closedDoors = units.objects.filter((o) => o.isClosedDoor)

      const goalLoaded = grid.getMask(targetX, targetY) !== null
      let effectiveGoal: ObservedPoint = { x: targetX, y: targetY }
      if (goalLoaded && !grid.isWalkable(targetX, targetY)) {
        const nearWalk = findNearestWalkableTile(grid, targetX, targetY, { maxRadius: 6 })
        if (nearWalk !== null) {
          effectiveGoal = nearWalk
        }
      }

      if (
        activeFrontierGoal !== null &&
        chebyshevDist(plr.x, plr.y, activeFrontierGoal.x, activeFrontierGoal.y) <= 3
      ) {
        avoidBuckets.add(bucketKey(activeFrontierGoal.x, activeFrontierGoal.y))
        activeFrontierGoal = null
      }

      const currentGoal = activeFrontierGoal ?? effectiveGoal
      let pathRes = findPath(
        grid,
        { x: plr.x, y: plr.y },
        currentGoal,
        {
          arrivalRadius: activeFrontierGoal !== null ? 2 : arrivalRadius,
          closedDoors,
          avoidFrontierBuckets: avoidBuckets,
          frontierBucketSize: 12,
          waypointMaxStep: 6,
        },
      )
      if (
        !pathRes.reachedGoal &&
        activeFrontierGoal === null &&
        (pathRes.waypoints.length <= 1 ||
          chebyshevDist(plr.x, plr.y, pathRes.goalTile.x, pathRes.goalTile.y) <= 4)
      ) {
        avoidBuckets.add(bucketKey(plr.x, plr.y))
        avoidBuckets.add(bucketKey(pathRes.goalTile.x, pathRes.goalTile.y))
        const frontier = findBestFrontierTile(grid, { x: plr.x, y: plr.y }, {
          biasTarget: effectiveGoal,
          visitedBuckets: avoidBuckets,
          bucketSize: 12,
          closedDoors,
        })
        if (frontier !== null) {
          activeFrontierGoal = frontier
          pathRes = findPath(
            grid,
            { x: plr.x, y: plr.y },
            frontier,
            {
              arrivalRadius: 2,
              closedDoors,
              avoidFrontierBuckets: avoidBuckets,
              frontierBucketSize: 12,
              waypointMaxStep: 6,
            },
          )
        }
      }

      let nextPt: ObservedPoint | null = null
      if (stuckTicks >= 2) {
        const offsets: readonly [number, number][] = [
          [4, 0], [-4, 0], [0, 4], [0, -4], [4, 4], [-4, 4], [4, -4], [-4, -4],
          [7, 0], [-7, 0], [0, 7], [0, -7],
        ]
        for (let k = 0; k < offsets.length; k++) {
          const off = offsets[((this.frame >> 2) + k) % offsets.length]!
          const cand = findNearestWalkableTile(grid, plr.x + off[0], plr.y + off[1], { maxRadius: 2 })
          if (cand !== null && chebyshevDist(plr.x, plr.y, cand.x, cand.y) >= 2) {
            nextPt = cand
            break
          }
        }
      } else if (stuckTicks === 1 && pathRes.path.length > 1) {
        nextPt = pathRes.path[Math.min(3, pathRes.path.length - 1)]!
      } else {
        for (const wp of pathRes.waypoints) {
          if (chebyshevDist(plr.x, plr.y, wp.x, wp.y) >= 2) {
            nextPt = wp
            break
          }
        }
        if (nextPt === null && pathRes.path.length > 1) {
          nextPt = pathRes.path[Math.min(4, pathRes.path.length - 1)]!
        }
      }
      if (nextPt === null) {
        if (activeFrontierGoal !== null) {
          avoidBuckets.add(bucketKey(activeFrontierGoal.x, activeFrontierGoal.y))
          activeFrontierGoal = null
        }
        const offsets: readonly [number, number][] = [
          [6, 0], [-6, 0], [0, 6], [0, -6], [5, 5], [-5, 5], [5, -5], [-5, -5],
        ]
        const off = offsets[(this.frame >> 3) % offsets.length]!
        const nudged = findNearestWalkableTile(grid, plr.x + off[0], plr.y + off[1], { maxRadius: 4 })
        nextPt = nudged ?? {
          x: plr.x + Math.sign(targetX - plr.x) * 4,
          y: plr.y + Math.sign(targetY - plr.y) * 4,
        }
      }

      const blockingDoor = pathRes.doorsAlongPath.find(
        (d) => chebyshevDist(plr.x, plr.y, d.x, d.y) <= 5,
      )
      if (blockingDoor !== undefined) {
        this.sendC2s(cid, encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, blockingDoor.unitId))
        this.stepFrames(5)
        continue
      }

      this.sendC2s(cid, encodeRunToLocation(nextPt.x, nextPt.y))
      const stepBudget = Math.min(8, maxFrames - (this.frame - startFrame))
      for (let s = 0; s < stepBudget; s++) {
        this.stepFrame()
        if (opts?.stopWhen?.() === true) return true
        const cur = this.observePlayer(cid)
        if (chebyshevDist(cur.x, cur.y, targetX, targetY) <= arrivalRadius) {
          return true
        }
        if (chebyshevDist(cur.x, cur.y, nextPt.x, nextPt.y) <= 2) {
          break
        }
      }

      const after = this.observePlayer(cid)
      if (after.x === lastX && after.y === lastY) {
        stuckTicks++
        if (stuckTicks >= 3) {
          avoidBuckets.add(bucketKey(plr.x, plr.y))
          avoidBuckets.add(bucketKey(nextPt.x, nextPt.y))
          if (activeFrontierGoal !== null) {
            avoidBuckets.add(bucketKey(activeFrontierGoal.x, activeFrontierGoal.y))
            activeFrontierGoal = null
          }
          stuckTicks = 0
        }
      } else {
        stuckTicks = 0
      }
      lastX = after.x
      lastY = after.y
    }

    const fin = this.observePlayer(cid)
    return (
      opts?.stopWhen?.() === true ||
      chebyshevDist(fin.x, fin.y, targetX, targetY) <= arrivalRadius
    )
  }

  /** Navigate `cid` across the outdoor border from current level into `destLevelId`. */
  walkClientToOutdoorLevel(cid: number, destLevelId: number, maxFrames = 700): boolean {
    const startFrame = this.frame
    if (this.observePlayer(cid).areaId === destLevelId) return true

    const v0 = this.view(cid)
    const levels = readActLevels(v0)
    const destBox = levels.find((l) => l.levelId === destLevelId)
    const srcPlr = this.observePlayer(cid)
    const srcBox = levels.find((l) => l.levelId === srcPlr.areaId)
    if (destBox === undefined || srcBox === undefined) {
      throw new Error(`Cannot find DRLG boxes for ${srcPlr.areaId} -> ${destLevelId}`)
    }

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

    const targets: ObservedPoint[] = []
    const buildNearestFirstSweep = (pts: readonly ObservedPoint[]): void => {
      if (pts.length === 0) return
      let nearestIdx = 0
      let bestD = Number.MAX_SAFE_INTEGER
      for (let i = 0; i < pts.length; i++) {
        const d = distSq(srcPlr.x, srcPlr.y, pts[i]!.x, pts[i]!.y)
        if (d < bestD) {
          bestD = d
          nearestIdx = i
        }
      }
      if (nearestIdx <= pts.length - 1 - nearestIdx) {
        for (let i = nearestIdx; i >= 0; i--) targets.push(pts[i]!)
        for (let i = nearestIdx + 1; i < pts.length; i++) targets.push(pts[i]!)
      } else {
        for (let i = nearestIdx; i < pts.length; i++) targets.push(pts[i]!)
        for (let i = nearestIdx - 1; i >= 0; i--) targets.push(pts[i]!)
      }
    }

    if (overlapY1 - overlapY0 >= 16 && (Math.abs(sx1 - dx0) <= 24 || Math.abs(dx1 - sx0) <= 24)) {
      const goingEast = Math.abs(sx1 - dx0) <= 24
      const edgeX = goingEast ? sx1 - 12 : sx0 + 12
      const penX = goingEast ? dx0 + 16 : dx1 - 16
      const raw: ObservedPoint[] = []
      for (let y = overlapY0 + 16; y <= overlapY1 - 16; y += 28) {
        raw.push({ x: edgeX, y })
      }
      if (raw.length === 0) raw.push({ x: edgeX, y: (overlapY0 + overlapY1) >> 1 })
      buildNearestFirstSweep(raw)
      targets.push({ x: penX, y: (overlapY0 + overlapY1) >> 1 })
    } else if (overlapX1 - overlapX0 >= 16 && (Math.abs(sy1 - dy0) <= 24 || Math.abs(dy1 - sy0) <= 24)) {
      const goingSouth = Math.abs(sy1 - dy0) <= 24
      const edgeY = goingSouth ? sy1 - 12 : sy0 + 12
      const penY = goingSouth ? dy0 + 16 : dy1 - 16
      const raw: ObservedPoint[] = []
      for (let x = overlapX0 + 16; x <= overlapX1 - 16; x += 28) {
        raw.push({ x, y: edgeY })
      }
      if (raw.length === 0) raw.push({ x: (overlapX0 + overlapX1) >> 1, y: edgeY })
      buildNearestFirstSweep(raw)
      targets.push({ x: (overlapX0 + overlapX1) >> 1, y: penY })
    } else {
      targets.push({ x: destBox.subX + (destBox.subW >> 1), y: destBox.subY + (destBox.subH >> 1) })
    }

    const tryLoadedDestRoom = (): boolean => {
      const v = this.view(cid)
      const destRooms = readGeneratedLevelRooms(v, destLevelId)
      const p = this.observePlayer(cid)
      const sortedRooms = [...destRooms].sort((a, b) => {
        const ax = a.subX + (a.subW >> 1)
        const ay = a.subY + (a.subH >> 1)
        const bx = b.subX + (b.subW >> 1)
        const by = b.subY + (b.subH >> 1)
        return distSq(p.x, p.y, ax, ay) - distSq(p.x, p.y, bx, by)
      })
      for (const r of sortedRooms.slice(0, 4)) {
        const cx = r.subX + (r.subW >> 1)
        const cy = r.subY + (r.subH >> 1)
        const rem = maxFrames - (this.frame - startFrame)
        if (rem <= 10) break
        const reached = this.walkClientTo(cid, cx, cy, {
          arrivalRadius: 6,
          maxFrames: Math.min(350, rem),
          stopWhen: () => this.observePlayer(cid).areaId === destLevelId,
        })
        if (reached && this.observePlayer(cid).areaId === destLevelId) {
          const cur = this.observePlayer(cid)
          const deeperX = cur.x + Math.sign(cx - cur.x) * 6
          const deeperY = cur.y + Math.sign(cy - cur.y) * 6
          this.walkClientTo(cid, deeperX, deeperY, { arrivalRadius: 3, maxFrames: 30 })
          return true
        }
      }
      return this.observePlayer(cid).areaId === destLevelId
    }

    if (tryLoadedDestRoom()) return true

    const findLoadedDestTile = (): ObservedPoint | null => {
      const grid = readLoadedCollisionGrid(this.view(cid))
      const cur = this.observePlayer(cid)
      return findNearestWalkableTile(grid, cur.x, cur.y, {
        maxRadius: 32,
        requiredLevelId: destLevelId,
      })
    }

    // Sweep the shared border so cliff/fence lines load the actual crossing/bridge room,
    // stopping immediately as soon as any walkable tile in `destLevelId` becomes loaded!
    for (const pt of targets) {
      const rem = maxFrames - (this.frame - startFrame)
      if (rem <= 10) break
      this.walkClientTo(cid, pt.x, pt.y, {
        arrivalRadius: 8,
        maxFrames: Math.min(420, rem),
        stopWhen: () =>
          this.observePlayer(cid).areaId === destLevelId || findLoadedDestTile() !== null,
      })
      if (this.observePlayer(cid).areaId === destLevelId) return true
      const crossTile = findLoadedDestTile()
      if (crossTile !== null) {
        this.walkClientTo(cid, crossTile.x, crossTile.y, {
          arrivalRadius: 2,
          maxFrames: Math.min(220, Math.max(20, maxFrames - (this.frame - startFrame))),
          stopWhen: () => this.observePlayer(cid).areaId === destLevelId,
        })
        if (this.observePlayer(cid).areaId === destLevelId) return true
      }
    }

    const remCenter = maxFrames - (this.frame - startFrame)
    if (remCenter > 20) {
      this.walkClientTo(
        cid,
        destBox.subX + (destBox.subW >> 1),
        destBox.subY + (destBox.subH >> 1),
        {
          arrivalRadius: 8,
          maxFrames: Math.min(350, remCenter),
          stopWhen: () => this.observePlayer(cid).areaId === destLevelId,
        },
      )
      if (this.observePlayer(cid).areaId === destLevelId) return true
    }

    return tryLoadedDestRoom()
  }

  /** Walk `cid` to a `UNIT_TILE` warp leading to `destLevelId` and enter it (`C2S 0x13` type 5). */
  walkClientThroughWarp(cid: number, destLevelId: number, maxFrames = 800): boolean {
    const startFrame = this.frame
    if (this.observePlayer(cid).areaId === destLevelId) return true

    const visitedRooms = new Set<number>()
    while (this.frame - startFrame < maxFrames) {
      const plr = this.observePlayer(cid)
      if (plr.areaId === destLevelId) return true

      const v = this.view(cid)
      const units = readActiveUnits(v)
      const warp = units.warps.find((w) => w.destLevelId === destLevelId)
      if (warp !== undefined) {
        this.walkClientTo(cid, warp.x, warp.y, {
          arrivalRadius: 4,
          maxFrames: Math.min(240, maxFrames - (this.frame - startFrame)),
          stopWhen: () => this.observePlayer(cid).areaId === destLevelId,
        })
        for (let attempt = 0; attempt < 5; attempt++) {
          if (this.observePlayer(cid).areaId === destLevelId) return true
          this.sendC2s(cid, encodeInteractWithEntity(C2S_UNIT_TYPE_TILE, warp.unitId))
          this.stepFrames(8)
        }
        if (this.observePlayer(cid).areaId === destLevelId) return true
      }

      const rooms = readGeneratedLevelRooms(v, plr.areaId)
      const warpRoom = rooms.find((r) => r.warps.some((w) => w.destLevelId === destLevelId))
      if (warpRoom !== undefined && !visitedRooms.has(warpRoom.roomExPtr)) {
        visitedRooms.add(warpRoom.roomExPtr)
        const cx = warpRoom.subX + (warpRoom.subW >> 1)
        const cy = warpRoom.subY + (warpRoom.subH >> 1)
        this.walkClientTo(cid, cx, cy, {
          arrivalRadius: 6,
          maxFrames: maxFrames - (this.frame - startFrame),
          stopWhen: () =>
            readActiveUnits(this.view(cid)).warps.some((w) => w.destLevelId === destLevelId),
        })
        continue
      }

      const nextRoom = rooms
        .filter((r) => !visitedRooms.has(r.roomExPtr))
        .sort((a, b) => {
          const ax = a.subX + (a.subW >> 1)
          const ay = a.subY + (a.subH >> 1)
          const bx = b.subX + (b.subW >> 1)
          const by = b.subY + (b.subH >> 1)
          return distSq(plr.x, plr.y, ax, ay) - distSq(plr.x, plr.y, bx, by)
        })[0]
      if (nextRoom === undefined) break
      visitedRooms.add(nextRoom.roomExPtr)
      this.walkClientTo(
        cid,
        nextRoom.subX + (nextRoom.subW >> 1),
        nextRoom.subY + (nextRoom.subH >> 1),
        {
          arrivalRadius: 8,
          maxFrames: Math.min(240, maxFrames - (this.frame - startFrame)),
          stopWhen: () =>
            readActiveUnits(this.view(cid)).warps.some((w) => w.destLevelId === destLevelId),
        },
      )
    }
    return this.observePlayer(cid).areaId === destLevelId
  }

  /** Walk `cid` to any waypoint object in its current area and travel via `C2S 0x49`. */
  useWaypoint(cid: number, destAreaId: number, maxFrames = 450): boolean {
    if (this.observePlayer(cid).areaId === destAreaId) return true
    const startFrame = this.frame
    const findWp = () =>
      this.observeActiveUnits(cid).objects.find((o) => ALL_WAYPOINT_CLASS_IDS.has(o.classId))

    let wp = findWp()
    const curPlr = this.observePlayer(cid)
    if (wp === undefined && curPlr.areaId === 75) {
      // Kurast Docks (L75) requires stepping via central dock hub (Ormus -> North Bridge -> WP).
      if (curPlr.y > 5110) {
        this.walkClientTo(cid, 5120, 5086, {
          arrivalRadius: 8,
          maxFrames: 200,
          stopWhen: () => findWp() !== undefined,
        })
      }
      if (findWp() === undefined) {
        this.walkClientTo(cid, 5143, 5045, {
          arrivalRadius: 8,
          maxFrames: 180,
          stopWhen: () => findWp() !== undefined,
        })
      }
      if (findWp() === undefined) {
        this.walkClientTo(cid, 5159, 5049, {
          arrivalRadius: 4,
          maxFrames: 180,
          stopWhen: () => findWp() !== undefined,
        })
      }
      wp = findWp()
    } else if (wp === undefined && curPlr.areaId === 40) {
      const l40 = readActLevels(this.view(cid)).find((l) => l.levelId === 40)
      const wpX = l40 !== undefined ? l40.subX + 69 : 5068
      const wpY = l40 !== undefined ? l40.subY + 84 : 5053
      this.walkClientTo(cid, wpX, wpY, {
        arrivalRadius: 4,
        maxFrames: 300,
        stopWhen: () => findWp() !== undefined,
      })
      wp = findWp()
    } else if (wp === undefined && curPlr.areaId === 103) {
      this.walkClientTo(cid, 5044, 5019, {
        arrivalRadius: 4,
        maxFrames: 200,
        stopWhen: () => findWp() !== undefined,
      })
      wp = findWp()
    } else if (wp === undefined && curPlr.areaId === 109) {
      this.walkClientTo(cid, 5115, 5070, {
        arrivalRadius: 6,
        maxFrames: 200,
        stopWhen: () => findWp() !== undefined,
      })
      wp = findWp()
    }
    if (wp === undefined) {
      const rooms = readGeneratedLevelRooms(this.view(cid), this.observePlayer(cid).areaId)
      for (const r of rooms) {
        if (this.frame - startFrame >= maxFrames) break
        this.walkClientTo(cid, r.subX + (r.subW >> 1), r.subY + (r.subH >> 1), {
          arrivalRadius: 8,
          maxFrames: 120,
          stopWhen: () => findWp() !== undefined,
        })
        wp = findWp()
        if (wp !== undefined) break
      }
    }
    if (wp === undefined) return false
    this.walkClientTo(cid, wp.x, wp.y, { arrivalRadius: 3, maxFrames: 300 })
    this.sendC2s(cid, encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, wp.unitId))
    this.stepFrames(5)
    this.sendC2s(cid, encodeWaypointInteract(wp.unitId, destAreaId))
    this.stepFrames(12)
    return this.observePlayer(cid).areaId === destAreaId
  }

  /** Cast a Town Portal from `casterCid`'s `tbk` or `tsc` and return the spawned `Obj 59` unit ID. */
  castTownPortal(casterCid: number): number {
    const inv = this.observeInventory(casterCid)
    const tpItem = inv.find((it) => it.code === 'tbk' || it.code === 'tsc')
    if (tpItem === undefined) {
      throw new Error(`castTownPortal: cid=${casterCid} has no tbk/tsc in inventory`)
    }
    const beforeIds = new Set(
      this.observeActiveUnits(casterCid)
        .objects.filter((o) => o.classId === 59)
        .map((o) => o.unitId),
    )
    const offsets: ReadonlyArray<readonly [number, number]> = [
      [6, 0],
      [-6, 0],
      [0, 6],
      [0, -6],
      [6, 6],
      [-6, -6],
    ]
    for (let attempt = 0; attempt <= offsets.length; attempt++) {
      const p = this.observePlayer(casterCid)
      this.sendC2s(casterCid, encodeUseInventoryItem(tpItem.unitId, p.x, p.y))
      this.stepFrames(16)
      const afterPortals = this.observeActiveUnits(casterCid).objects.filter(
        (o) => o.classId === 59 && o.levelId === p.areaId,
      )
      const spawned = afterPortals.find((o) => !beforeIds.has(o.unitId))
      if (spawned !== undefined) return spawned.unitId
      const off = offsets[attempt]
      if (off !== undefined) {
        this.walkClientTo(casterCid, p.x + off[0], p.y + off[1], {
          arrivalRadius: 2,
          maxFrames: 36,
        })
      }
    }
    const pFinal = this.observePlayer(casterCid)
    const anyNearby = this.observeActiveUnits(casterCid).objects.find(
      (o) => o.classId === 59 && o.levelId === pFinal.areaId,
    )
    if (anyNearby !== undefined) return anyNearby.unitId
    throw new Error(`castTownPortal: cid=${casterCid} failed to spawn Obj 59`)
  }

  finishAndExport(name: string, description: string): PlayRecordingBundle113c {
    if (this.finished) {
      throw new Error('MultiClientBotDriver.finishAndExport already called')
    }
    this.finished = true
    this.unsubS2c()

    const c1Bundle = exportPlayRecording113c(this.adapter, { name, description })
    const d2capByClient: Record<string, string> = { '1': c1Bundle.d2cap }
    for (const ex of this.extras) {
      d2capByClient[String(ex.spec.clientId)] = formatHeadlessClientD2cap(name, ex.spec.charName, ex.s2c)
    }

    const clientSpecs: PlayRecordedClientSpec113c[] = this.allSpecs.map((cl) => ({
      clientId: cl.clientId,
      charName: cl.charName,
      charClass: cl.charClass,
      areaId: cl.areaId ?? 1,
      joinFrame: cl.joinFrame,
      save: cl.saveName,
      d2sBase64: playRecordingBytesToBase64(cl.d2sBytes),
    }))

    return {
      format: PLAY_RECORDING_FORMAT_113C,
      name,
      scenario: {
        name,
        description,
        seed: this.seed,
        save: this.c1Spec.saveName,
        difficulty: this.difficulty,
        playersX: this.playersX,
        areaId: this.c1Spec.areaId ?? 1,
        charClass: this.c1Spec.charClass,
        charName: this.c1Spec.charName,
        gameType: 2,
        clients: clientSpecs,
        frames: this.frame,
        inputs: this.inputs,
        handshakeInputs: c1Bundle.scenario.handshakeInputs,
      },
      d2sBase64: c1Bundle.d2sBase64,
      d2cap: c1Bundle.d2cap,
      d2capByClient,
    }
  }
}

export function listHostileMonstersInArea(
  driver: MultiClientBotDriver,
  cid: number,
  areaId: number,
): ObservedMonster[] {
  const plr = driver.observePlayer(cid)
  return driver
    .observeActiveUnits(cid)
    .monsters.filter((m) => m.isHostile && !m.isDead && m.hp > 0 && m.levelId === areaId)
    .sort((a, b) => distSq(plr.x, plr.y, a.x, a.y) - distSq(plr.x, plr.y, b.x, b.y) || a.unitId - b.unitId)
}

export function killMonstersWithPartyFollower(
  driver: MultiClientBotDriver,
  opts: {
    readonly areaId: number
    readonly casterCid: number
    readonly followerCid?: number | undefined
    readonly skillId?: number | undefined
    readonly fallbackSkillId?: number | undefined
    readonly autoManaPotion?: boolean
    readonly approachArrivalRadius?: number
    readonly approachMaxFrames?: number
    readonly verifyLosBeforeCast?: boolean
    readonly targetKills: number
    readonly requireGroundLoot?: boolean
    readonly clearAll?: boolean
    readonly keepFollowerClose?: boolean
    readonly stopWhen?: () => boolean
    readonly maxFrames: number
  },
): { readonly kills: number; readonly groundItem: ObservedGroundItem | null } {
  const startFrame = driver.frame
  const visitedRooms = new Set<number>()
  const killedIds = new Set<number>()
  const skipUntilFrame = new Map<number, number>()
  let foundLoot: ObservedGroundItem | null = null
  let sweeps = 0
  const primarySkillId = opts.skillId ?? 47
  const approachArrivalRadius = opts.approachArrivalRadius ?? 7
  const approachMaxFrames = opts.approachMaxFrames ?? 90
  const verifyLosBeforeCast = opts.verifyLosBeforeCast === true
  const autoManaPotion = opts.autoManaPotion === true
  const fallbackSkillId = opts.fallbackSkillId

  driver.selectSkill(opts.casterCid, 'right', primarySkillId)

  while (driver.frame - startFrame < opts.maxFrames) {
    if (opts.stopWhen?.() === true) break
    const allUnits = driver.observeActiveUnits(opts.casterCid)
    for (const m of allUnits.monsters) {
      if (m.levelId === opts.areaId && m.isHostile && (m.isDead || m.hp <= 0)) {
        killedIds.add(m.unitId)
      }
    }
    if (opts.requireGroundLoot === true && foundLoot === null) {
      const loot = allUnits.groundItems.find((it) => it.levelId === opts.areaId)
      if (loot !== undefined) foundLoot = loot
    }

    const enoughKills =
      opts.clearAll !== true &&
      killedIds.size >= opts.targetKills &&
      (opts.requireGroundLoot !== true || foundLoot !== null)
    if (enoughKills) break

    const pCaster = driver.observePlayer(opts.casterCid)
    if (opts.followerCid !== undefined && !driver.hasClientLeft(opts.followerCid)) {
      const pFollower = driver.observePlayer(opts.followerCid)
      if (
        opts.keepFollowerClose !== false &&
        pFollower.areaId === opts.areaId &&
        chebyshevDist(pCaster.x, pCaster.y, pFollower.x, pFollower.y) > 20
      ) {
        driver.walkClientTo(opts.followerCid, pCaster.x, pCaster.y, {
          arrivalRadius: 8,
          maxFrames: 120,
        })
      }
    }

    const allHostiles = listHostileMonstersInArea(driver, opts.casterCid, opts.areaId)
    const eligible = allHostiles.filter((m) => (skipUntilFrame.get(m.unitId) ?? 0) <= driver.frame)
    const hostiles = [...eligible].sort((a, b) => {
      const aDist = chebyshevDist(pCaster.x, pCaster.y, a.x, a.y)
      const bDist = chebyshevDist(pCaster.x, pCaster.y, b.x, b.y)
      const aNearShaman = a.classId >= 58 && a.classId <= 62 && aDist <= 16 ? 0 : 1
      const bNearShaman = b.classId >= 58 && b.classId <= 62 && bDist <= 16 ? 0 : 1
      if (aNearShaman !== bNearShaman) return aNearShaman - bNearShaman
      return distSq(pCaster.x, pCaster.y, a.x, a.y) - distSq(pCaster.x, pCaster.y, b.x, b.y) || a.unitId - b.unitId
    })
    if (hostiles.length === 0) {
      const rooms = readGeneratedLevelRooms(driver.view(opts.casterCid), opts.areaId)
      const unpopFirst = rooms
        .filter((r) => !visitedRooms.has(r.roomExPtr))
        .sort((a, b) => {
          const ap = a.isPopulated ? 1 : 0
          const bp = b.isPopulated ? 1 : 0
          if (ap !== bp) return ap - bp
          const ax = a.subX + (a.subW >> 1)
          const ay = a.subY + (a.subH >> 1)
          const bx = b.subX + (b.subW >> 1)
          const by = b.subY + (b.subH >> 1)
          return distSq(pCaster.x, pCaster.y, ax, ay) - distSq(pCaster.x, pCaster.y, bx, by)
        })
      const nextRoom = unpopFirst[0]
      if (nextRoom === undefined) {
        sweeps++
        if (opts.clearAll === true && sweeps >= 5 && allHostiles.length === 0) break
        visitedRooms.clear()
        skipUntilFrame.clear()
        driver.stepFrames(10)
        continue
      }
      visitedRooms.add(nextRoom.roomExPtr)
      const roomGrid = readLoadedCollisionGrid(driver.view(opts.casterCid))
      const rawCx = nextRoom.subX + (nextRoom.subW >> 1)
      const rawCy = nextRoom.subY + (nextRoom.subH >> 1)
      let walkTarget: ObservedPoint = { x: rawCx, y: rawCy }
      if (roomGrid.getMask(rawCx, rawCy) !== null && !roomGrid.isWalkable(rawCx, rawCy)) {
        let bestTileD = Number.MAX_SAFE_INTEGER
        let foundWalk: ObservedPoint | null = null
        for (let y = nextRoom.subY + 2; y < nextRoom.subY + nextRoom.subH - 2; y += 2) {
          for (let x = nextRoom.subX + 2; x < nextRoom.subX + nextRoom.subW - 2; x += 2) {
            if (roomGrid.isWalkable(x, y)) {
              const td = distSq(x, y, rawCx, rawCy)
              if (td < bestTileD) {
                bestTileD = td
                foundWalk = { x, y }
              }
            }
          }
        }
        if (foundWalk !== null) {
          walkTarget = foundWalk
        } else if (nextRoom.isPopulated) {
          continue
        }
      }
      const targetRoomPtr = nextRoom.roomExPtr
      const wasUnpop = !nextRoom.isPopulated
      const knownHostileIds = new Set(allHostiles.map((m) => m.unitId))
      driver.walkClientTo(
        opts.casterCid,
        walkTarget.x,
        walkTarget.y,
        {
          arrivalRadius: 7,
          maxFrames: Math.min(95, opts.maxFrames - (driver.frame - startFrame)),
          stopWhen: () => {
            if (opts.stopWhen?.() === true) return true
            if (wasUnpop) {
              const refreshed = readGeneratedLevelRooms(driver.view(opts.casterCid), opts.areaId)
              const curR = refreshed.find((rr) => rr.roomExPtr === targetRoomPtr)
              if (curR !== undefined && curR.isPopulated) return true
            }
            const curHostiles = listHostileMonstersInArea(driver, opts.casterCid, opts.areaId)
            return curHostiles.some(
              (m) =>
                !knownHostileIds.has(m.unitId) ||
                (skipUntilFrame.get(m.unitId) ?? 0) <= driver.frame,
            )
          },
        },
      )
      if (wasUnpop) {
        const refreshed = readGeneratedLevelRooms(driver.view(opts.casterCid), opts.areaId)
        const curR = refreshed.find((rr) => rr.roomExPtr === targetRoomPtr)
        if (curR !== undefined && !curR.isPopulated && sweeps === 0) {
          visitedRooms.add(targetRoomPtr)
        }
      }
      continue
    }

    const target = hostiles[0]!
    const grid = readLoadedCollisionGrid(driver.view(opts.casterCid))
    if (
      chebyshevDist(pCaster.x, pCaster.y, target.x, target.y) > 12 ||
      !hasClearLine(grid, pCaster.x, pCaster.y, target.x, target.y, MISSILE_LOS_COLLIDE_MASK_113C)
    ) {
      const quickPath = findPath(
        grid,
        { x: pCaster.x, y: pCaster.y },
        { x: target.x, y: target.y },
        { arrivalRadius: 8, waypointMaxStep: 12 },
      )
      if (!quickPath.reachedGoal) {
        const roomsNow = readGeneratedLevelRooms(driver.view(opts.casterCid), opts.areaId)
        if (roomsNow.some((r) => !r.isPopulated && !visitedRooms.has(r.roomExPtr))) {
          skipUntilFrame.set(target.unitId, driver.frame + 500)
          continue
        }
      }
      const reached = driver.walkClientTo(opts.casterCid, target.x, target.y, {
        arrivalRadius: approachArrivalRadius,
        maxFrames: Math.min(approachMaxFrames, opts.maxFrames - (driver.frame - startFrame)),
        stopWhen: () => {
          const curP = driver.observePlayer(opts.casterCid)
          const curM = driver
            .observeActiveUnits(opts.casterCid)
            .monsters.find((m) => m.unitId === target.unitId)
          if (curM === undefined || curM.isDead || curM.hp <= 0) return true
          return (
            chebyshevDist(curP.x, curP.y, curM.x, curM.y) <= (verifyLosBeforeCast ? 11 : 10) &&
            hasClearLine(
              readLoadedCollisionGrid(driver.view(opts.casterCid)),
              curP.x,
              curP.y,
              curM.x,
              curM.y,
              MISSILE_LOS_COLLIDE_MASK_113C,
            )
          )
        },
      })
      if (!verifyLosBeforeCast && !reached) {
        skipUntilFrame.set(target.unitId, driver.frame + 180)
        continue
      }
    }

    if (verifyLosBeforeCast) {
      const pCasterNow = driver.observePlayer(opts.casterCid)
      const freshCheck = driver
        .observeActiveUnits(opts.casterCid)
        .monsters.find((m) => m.unitId === target.unitId)
      if (freshCheck === undefined || freshCheck.isDead || freshCheck.hp <= 0) {
        killedIds.add(target.unitId)
        continue
      }
      const gridNow = readLoadedCollisionGrid(driver.view(opts.casterCid))
      if (
        chebyshevDist(pCasterNow.x, pCasterNow.y, freshCheck.x, freshCheck.y) > 14 ||
        !hasClearLine(
          gridNow,
          pCasterNow.x,
          pCasterNow.y,
          freshCheck.x,
          freshCheck.y,
          MISSILE_LOS_COLLIDE_MASK_113C,
        )
      ) {
        skipUntilFrame.set(target.unitId, driver.frame + 500)
        continue
      }

      if (opts.followerCid !== undefined && !driver.hasClientLeft(opts.followerCid)) {
        const pFollowerNow = driver.observePlayer(opts.followerCid)
        if (
          opts.keepFollowerClose !== false &&
          pFollowerNow.areaId === opts.areaId &&
          chebyshevDist(pCasterNow.x, pCasterNow.y, pFollowerNow.x, pFollowerNow.y) > 22
        ) {
          driver.walkClientTo(opts.followerCid, pCasterNow.x, pCasterNow.y, {
            arrivalRadius: 9,
            maxFrames: 100,
          })
        }
      }

      for (let v = 0; v < 6 && driver.frame - startFrame < opts.maxFrames; v++) {
        if (opts.stopWhen?.() === true) break
        const fresh = driver
          .observeActiveUnits(opts.casterCid)
          .monsters.find((m) => m.unitId === target.unitId)
        if (fresh === undefined || fresh.isDead || fresh.hp <= 0) {
          killedIds.add(target.unitId)
          break
        }
        const casterState = driver.observePlayer(opts.casterCid)
        const gCast = readLoadedCollisionGrid(driver.view(opts.casterCid))
        if (
          chebyshevDist(casterState.x, casterState.y, fresh.x, fresh.y) > 15 ||
          !hasClearLine(
            gCast,
            casterState.x,
            casterState.y,
            fresh.x,
            fresh.y,
            MISSILE_LOS_COLLIDE_MASK_113C,
          )
        ) {
          break
        }
        if (autoManaPotion && casterState.mana < 25) {
          const mpPot = driver
            .observeInventory(opts.casterCid)
            .find((it) => it.isInventory && it.code.startsWith('mp'))
          if (mpPot !== undefined) {
            driver.sendC2s(
              opts.casterCid,
              encodeUseInventoryItem(mpPot.unitId, casterState.x, casterState.y),
            )
            driver.stepFrames(4)
          } else if (casterState.mana < 6) {
            driver.stepFrames(30)
          }
        }
        if (fallbackSkillId !== undefined) {
          const afterMana = driver.observePlayer(opts.casterCid).mana
          const desiredSkill = afterMana >= 18 ? primarySkillId : fallbackSkillId
          driver.selectSkill(opts.casterCid, 'right', desiredSkill)
        }
        driver.sendC2s(opts.casterCid, encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, fresh.unitId))
        driver.stepFrames(10)
      }
      continue
    }

    const curTarget = driver
      .observeActiveUnits(opts.casterCid)
      .monsters.find((m) => m.unitId === target.unitId)
    if (curTarget === undefined || curTarget.isDead || curTarget.hp <= 0) {
      killedIds.add(target.unitId)
      continue
    }
    if (autoManaPotion) {
      const casterState = driver.observePlayer(opts.casterCid)
      if (casterState.mana < 25) {
        const mpPot = driver
          .observeInventory(opts.casterCid)
          .find((it) => it.isInventory && it.code.startsWith('mp'))
        if (mpPot !== undefined) {
          driver.sendC2s(
            opts.casterCid,
            encodeUseInventoryItem(mpPot.unitId, casterState.x, casterState.y),
          )
          driver.stepFrames(4)
        } else if (casterState.mana < 6) {
          driver.stepFrames(30)
        }
      }
    }
    if (fallbackSkillId !== undefined) {
      const afterMana = driver.observePlayer(opts.casterCid).mana
      const desiredSkill = afterMana >= 18 ? primarySkillId : fallbackSkillId
      driver.selectSkill(opts.casterCid, 'right', desiredSkill)
    }
    const preHp = curTarget.hp
    driver.sendC2s(opts.casterCid, encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, curTarget.unitId))
    driver.stepFrames(14)
    const afterTarget = driver
      .observeActiveUnits(opts.casterCid)
      .monsters.find((m) => m.unitId === target.unitId)
    if (afterTarget === undefined || afterTarget.isDead || afterTarget.hp <= 0) {
      killedIds.add(target.unitId)
    } else if (afterTarget.hp >= preHp) {
      driver.sendC2s(opts.casterCid, encodeRightSkillOnLocation(afterTarget.x, afterTarget.y))
      driver.stepFrames(14)
      const afterLoc = driver
        .observeActiveUnits(opts.casterCid)
        .monsters.find((m) => m.unitId === target.unitId)
      if (afterLoc !== undefined && !afterLoc.isDead && afterLoc.hp >= preHp) {
        skipUntilFrame.set(target.unitId, driver.frame + 120)
      }
    }
  }

  return { kills: killedIds.size, groundItem: foundLoot }
}
