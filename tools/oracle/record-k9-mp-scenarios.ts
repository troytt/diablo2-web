#!/usr/bin/env npx tsx
/**
 * `#2107` (`[K9-13]`) — Deterministic 2-Client Real-DLL Oracle Parity Recording Harness
 * (`group: 'K9-MP'`, `gameType = 2`, `joinFrame = 4 >= 3`, `s2cOutOfFrame: true`):
 *
 * 1. `k9-mp-party-xp-loot-tp`:
 *    `MpSorc` (cid=1, F2) + `MpPal` (cid=2, F4). `C2S 0x5E` invite (`0x06`) -> accept (`0x08`) ->
 *    `S2C 0x8B/0x8D/0x5A` -> walk into Blood Moor together -> kill monsters together (shared
 *    proximity XP on both players + ground loot pickup by Player 2 via `C2S 0x16`) -> Player 1
 *    casts Town Portal (`C2S 0x20` on `tbk` -> `Obj 59`) -> Player 2 enters Player 1's TP
 *    (`C2S 0x13` -> returns to Rogue Encampment) -> Player 2 leaves party (`C2S 0x5E 0x09`).
 *
 * 2. `k9-mp-trade-window`:
 *    `MpSorc` (cid=1, F2, `r01`, 5000g) + `MpPal` (cid=2, F4, `r02`, 3000g). Walk adjacent in Act 1
 *    Town -> Player 1 clicks Player 2 (`C2S 0x13` type 0) -> Player 2 accepts invite (`C2S 0x4F 0x03`
 *    -> `S2C 0x77/0x78`) -> place item (`C2S 0x19/0x18` page 2) + offer gold (`C2S 0x4F 0x08` ->
 *    `S2C 0x79`) -> cancel (`C2S 0x4F 0x02`) and verify full rollback -> wait >5s cooldown ->
 *    re-open -> both place items (`r01`/`r02`) & offer gold -> test uncheck (`0x4F 0x07`) -> both
 *    click green accept (`0x4F 0x04`) -> verify completed atomic item + gold swap.
 *
 * 3. `k9-mp-hostile-pvp-ear`:
 *    `MpSorc` (cid=1, F2) + `MpPal` (cid=2, F4). In Act 1 Town: test mute (`0x5D` btn 2), squelch
 *    (`0x5D` btn 3), and declare hostility (`0x5D` btn 4 -> `S2C 0x8C/0x5A`) -> both exit to Blood
 *    Moor -> PvP Fire Ball combat (`17%` PvP damage scaling) -> Player 1 kills Player 2 -> verify
 *    `ear` item drop + PvP gold drop + `S2C 0x8E` corpse assign + zero XP loss on PK -> Player 2
 *    respawns in town (`C2S 0x41`).
 *
 * 4. `k9-mp-chat-whisper-quest-share`:
 *    `MpHost` (cid=1, F2, A1Q2 done / A1Q1 open) + `MpPal` (cid=2, F4, A1Q1 & A1Q2 open). On join,
 *    verify `S2C 0x5E` A1Q2 quest-already-completed lockout -> `C2S 0x15` public chat + whisper +
 *    unknown-target whisper (`S2C 0x26` types 1/2/6 + `S2C 0x5A` type 4) -> party up -> both enter
 *    Blood Moor -> both enter Den of Evil (`areaId = 8`) -> clear Den together -> verify shared
 *    A1Q1 quest progress & completion (`S2C 0x5D`/`0x28`) on BOTH players.
 *
 * Usage:
 *   ORACLE_BUILD=... npx tsx tools/oracle/record-k9-mp-scenarios.ts \
 *     [--only party|trade|hostile|chat] [--no-oracle] [--allow-diverged]
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createMapServiceAreaLevelSource } from '../../src/client/map/map-service-area-source.ts'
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
import { createAreaBootstrapResolver } from '../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../lib/node-map-loader.ts'
import {
  C2S_INV_PAGE_TRADE,
  C2S_PARTY_ACTION_ACCEPT_INVITE,
  C2S_PARTY_ACTION_INVITE,
  C2S_PARTY_ACTION_LEAVE,
  C2S_RELATION_BUTTON_HOSTILE,
  C2S_RELATION_BUTTON_MUTE,
  C2S_RELATION_BUTTON_SQUELCH,
  C2S_TRADE_BUTTON_ACCEPT_TRADE_INVITE,
  C2S_TRADE_BUTTON_ACCEPT_TRADE_OFFER,
  C2S_TRADE_BUTTON_CANCEL_TRADE,
  C2S_TRADE_BUTTON_OFFER_GOLD,
  C2S_TRADE_BUTTON_UNACCEPT_TRADE_OFFER,
  C2S_UNIT_TYPE_MONSTER,
  C2S_UNIT_TYPE_OBJECT,
  C2S_UNIT_TYPE_PLAYER,
  C2S_UNIT_TYPE_TILE,
  MISSILE_LOS_COLLIDE_MASK_113C,
  chebyshevDist,
  distSq,
  encodeC2sPlaceCursorInBuffer,
  encodeC2sTradeButton,
  encodeC2sTradeButtonGold,
  encodeChatMessage,
  encodeInteractWithEntity,
  encodePartyAction,
  encodePickupGroundItem,
  encodePickupInventoryToCursor,
  encodePlayerRelationship,
  encodeRequestQuestLog,
  encodeResurrectPlayer,
  encodeRightSkillOnLocation,
  encodeRightSkillOnUnit,
  encodeRunToLocation,
  encodeSelectSkill,
  encodeUseInventoryItem,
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
import { importPlayRecording } from './import-play-recording.ts'
import {
  encodeC2s0x68Logon,
  encodeC2s0x6cSaveChunks,
  formatHeadlessClientD2cap,
  type MultiClientScriptClientConfig,
} from './multi-client-replay.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../..')
const TILES_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')
const K9_SAVES_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k9')

const DEFAULT_SEED = 12345
const STAT_EXPERIENCE = 13
const SKILL_FIRE_BOLT = 36
const SKILL_FIRE_BALL = 47

interface ExtraClientRuntime {
  readonly spec: MultiClientScriptClientConfig
  joined: boolean
  getPlayerPtr: () => number
  getPlayerUnitId: () => number
  readonly s2c: Array<{ readonly frame: number; readonly bytes: Uint8Array }>
}

/**
 * Imperative 2+ client bot driver backed by `LocalKernelD2gsAdapter113c` (`gameType = 2`) with
 * exact replay determinism matching `replayMultiClientPlayRecording113c`.
 */
class MultiClientBotDriver {
  readonly adapter: LocalKernelD2gsAdapter113c
  readonly seed: number
  readonly difficulty: 0 | 1 | 2
  readonly playersX: number
  readonly maxFrames: number
  private readonly c1Spec: MultiClientScriptClientConfig
  private readonly extras: ExtraClientRuntime[]
  private readonly allSpecs: readonly MultiClientScriptClientConfig[]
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
    for (const cl of extraSpecs) {
      if (cl.joinFrame < 3) {
        throw new Error(`Client ${cl.clientId} must have joinFrame >= 3 (got ${cl.joinFrame})`)
      }
    }

    this.seed = cfg.seed >>> 0
    this.difficulty = cfg.difficulty ?? 0
    this.playersX = cfg.playersX ?? 1
    this.maxFrames = cfg.maxFrames ?? 5000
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
      getPlayerPtr: () => 0,
      getPlayerUnitId: () => 0,
      s2c: [],
    }))

    const bucketByCid = new Map<number, ExtraClientRuntime>()
    for (const ex of this.extras) {
      bucketByCid.set(ex.spec.clientId, ex)
    }

    this.unsubS2c = this.adapter.bridge.onUncompressedS2CPacket((pkt) => {
      const rt = bucketByCid.get(pkt.clientId)
      if (rt !== undefined) {
        rt.s2c.push({ frame: pkt.frame, bytes: pkt.bytes.slice() })
      }
    })
  }

  get frame(): number {
    return this.adapter.bridge.frame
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

  getPlayerPtr(cid: number): number {
    if (cid === 1) return this.adapter.handle.getPlayerPtr() >>> 0
    const ex = this.extras.find((e) => e.spec.clientId === cid)
    return ex !== undefined ? (ex.getPlayerPtr() >>> 0) : 0
  }

  getPlayerUnitId(cid: number): number {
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

  observeExp(cid: number): number {
    return readUnitStat(this.adapter.bridge.m, this.getPlayerPtr(cid), STAT_EXPERIENCE, 0) >>> 0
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
    },
  ): boolean {
    const arrivalRadius = opts?.arrivalRadius ?? 3
    const maxFrames = opts?.maxFrames ?? 300
    const startFrame = this.frame
    const avoidBuckets = new Set<string>()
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

      // Only snap to a nearby walkable tile when the target itself is ALREADY loaded and blocked;
      // snapping an unloaded room center would pin it onto the wrong side of a cave wall.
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
        // Unstick from cave rock corners by nudging onto an adjacent walkable tile.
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
        // Step closely along the A* cell chain instead of cutting across a corner waypoint.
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

      // Open any closed door right next to us along the path.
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

  /** Navigate `cid` across the outdoor border from current level into `destLevelId` (e.g. Town 1 -> Blood Moor 2). */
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

    // Build border patrol points just inside srcBox along the shared edge with destBox, plus
    // penetration points inside destBox once rooms across the bridge/gate load.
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
    if (overlapY1 > overlapY0 && (Math.abs(sx1 - dx0) <= 8 || Math.abs(dx1 - sx0) <= 8)) {
      const goingEast = Math.abs(sx1 - dx0) <= 8
      const penX = goingEast ? dx0 + 18 : dx1 - 18
      const edgeX = goingEast ? sx1 - 10 : sx0 + 10
      for (let y = overlapY0 + 16; y < overlapY1 - 8; y += 24) {
        targets.push({ x: penX, y })
        targets.push({ x: edgeX, y })
      }
    } else if (overlapX1 > overlapX0 && (Math.abs(sy1 - dy0) <= 8 || Math.abs(dy1 - sy0) <= 8)) {
      const goingSouth = Math.abs(sy1 - dy0) <= 8
      const penY = goingSouth ? dy0 + 18 : dy1 - 18
      const edgeY = goingSouth ? sy1 - 10 : sy0 + 10
      for (let x = overlapX0 + 16; x < overlapX1 - 8; x += 24) {
        targets.push({ x, y: penY })
        targets.push({ x, y: edgeY })
      }
    } else {
      targets.push({ x: destBox.subX + (destBox.subW >> 1), y: destBox.subY + (destBox.subH >> 1) })
    }

    // First try walking straight toward any already-loaded destination room!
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
      for (const r of sortedRooms.slice(0, 3)) {
        const cx = r.subX + (r.subW >> 1)
        const cy = r.subY + (r.subH >> 1)
        const rem = maxFrames - (this.frame - startFrame)
        if (rem <= 10) break
        const reached = this.walkClientTo(cid, cx, cy, {
          arrivalRadius: 6,
          maxFrames: Math.min(180, rem),
          stopWhen: () => this.observePlayer(cid).areaId === destLevelId,
        })
        if (reached && this.observePlayer(cid).areaId === destLevelId) {
          // Step slightly deeper into destLevelId so we're firmly inside.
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

    for (const pt of targets) {
      const rem = maxFrames - (this.frame - startFrame)
      if (rem <= 10) break
      this.walkClientTo(cid, pt.x, pt.y, {
        arrivalRadius: 6,
        maxFrames: Math.min(140, rem),
        stopWhen: () => this.observePlayer(cid).areaId === destLevelId,
      })
      if (this.observePlayer(cid).areaId === destLevelId) return true
    }

    return this.observePlayer(cid).areaId === destLevelId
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
          maxFrames: Math.min(180, maxFrames - (this.frame - startFrame)),
          stopWhen: () => this.observePlayer(cid).areaId === destLevelId,
        })
        for (let attempt = 0; attempt < 5; attempt++) {
          if (this.observePlayer(cid).areaId === destLevelId) return true
          this.sendC2s(cid, encodeInteractWithEntity(C2S_UNIT_TYPE_TILE, warp.unitId))
          this.stepFrames(8)
        }
        if (this.observePlayer(cid).areaId === destLevelId) return true
      }

      // Check room2 warps in current level to head straight to the warp room!
      const rooms = readGeneratedLevelRooms(v, plr.areaId)
      const warpRoom = rooms.find((r) => r.warps.some((w) => w.destLevelId === destLevelId))
      if (warpRoom !== undefined) {
        const cx = warpRoom.subX + (warpRoom.subW >> 1)
        const cy = warpRoom.subY + (warpRoom.subH >> 1)
        this.walkClientTo(cid, cx, cy, {
          arrivalRadius: 6,
          maxFrames: Math.min(200, maxFrames - (this.frame - startFrame)),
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
          maxFrames: Math.min(140, maxFrames - (this.frame - startFrame)),
          stopWhen: () =>
            readActiveUnits(this.view(cid)).warps.some((w) => w.destLevelId === destLevelId),
        },
      )
    }
    return this.observePlayer(cid).areaId === destLevelId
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

function loadSave(filename: string): Uint8Array {
  return new Uint8Array(readFileSync(join(K9_SAVES_DIR, filename)))
}

function listHostileMonstersInArea(driver: MultiClientBotDriver, cid: number, areaId: number): ObservedMonster[] {
  const plr = driver.observePlayer(cid)
  return driver
    .observeActiveUnits(cid)
    .monsters.filter((m) => m.isHostile && !m.isDead && m.hp > 0 && m.levelId === areaId)
    .sort((a, b) => distSq(plr.x, plr.y, a.x, a.y) - distSq(plr.x, plr.y, b.x, b.y) || a.unitId - b.unitId)
}

function killMonstersWithPartyFollower(
  driver: MultiClientBotDriver,
  opts: {
    readonly areaId: number
    readonly casterCid: number
    readonly followerCid: number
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

  driver.selectSkill(opts.casterCid, 'right', SKILL_FIRE_BALL)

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

    // Keep follower within proximity XP radius (<= 22 subtiles) of caster when requested!
    const pCaster = driver.observePlayer(opts.casterCid)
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

    // Prefer nearby Fallen Shamans (within 16 subtiles), otherwise nearest live eligible monster.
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
      // Scan inside populated Room2 for an actual walkable tile (skipping pure solid-rock
      // cave border rooms that waste 200 frames each bumping walls). For unpopulated rooms, keep
      // the raw center so frontier routing walks into the connecting corridor.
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
      // Also step any newly spawned follower/quest alerts on room reveal and allow deferred
      // retry of still-unpopulated rooms once neighboring corridors open up.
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
      // Quick reachability check: if the target sits behind an unrevealed cave corridor, skip it
      // briefly so we explore the unpopulated rooms first instead of hammering the separating wall.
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
      driver.walkClientTo(opts.casterCid, target.x, target.y, {
        arrivalRadius: 6,
        maxFrames: Math.min(140, opts.maxFrames - (driver.frame - startFrame)),
        stopWhen: () => {
          const cur = driver.observePlayer(opts.casterCid)
          const g = readLoadedCollisionGrid(driver.view(opts.casterCid))
          return (
            chebyshevDist(cur.x, cur.y, target.x, target.y) <= 11 &&
            hasClearLine(g, cur.x, cur.y, target.x, target.y, MISSILE_LOS_COLLIDE_MASK_113C)
          )
        },
      })
    }

    // Verify clear line-of-sight before spending mana!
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

    // Bring follower close before killing so proximity XP triggers!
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
      // Drink a mana potion if low, or fall back to low-cost Fire Bolt (#36, 2.5 mana).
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
      const afterMana = driver.observePlayer(opts.casterCid).mana
      const desiredSkill = afterMana >= 18 ? SKILL_FIRE_BALL : SKILL_FIRE_BOLT
      driver.selectSkill(opts.casterCid, 'right', desiredSkill)
      driver.sendC2s(opts.casterCid, encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, fresh.unitId))
      driver.stepFrames(10)
    }
  }

  return { kills: killedIds.size, groundItem: foundLoot }
}

// ============================================================================
// Scenario 1: `k9-mp-party-xp-loot-tp`
// ============================================================================
function recordPartyXpLootTp(resolveAreaBootstrap: LocalAreaBootstrapResolver): PlayRecordingBundle113c {
  const sorcBytes = loadSave('k9-mp-sorc-host.d2s')
  const palBytes = loadSave('k9-mp-pal-guest.d2s')

  const driver = new MultiClientBotDriver({
    seed: DEFAULT_SEED,
    difficulty: 0,
    playersX: 1,
    maxFrames: 4500,
    resolveAreaBootstrap,
    clients: [
      {
        clientId: 1,
        joinFrame: 2,
        charName: 'MpSorc',
        charClass: 1,
        areaId: 1,
        saveName: 'k9-mp-sorc-host.d2s',
        d2sBytes: sorcBytes,
      },
      {
        clientId: 2,
        joinFrame: 4,
        charName: 'MpPal',
        charClass: 3,
        areaId: 1,
        saveName: 'k9-mp-pal-guest.d2s',
        d2sBytes: palBytes,
      },
    ],
  })

  driver.stepFrames(4) // F6: both joined cleanly in Rogue Encampment
  const p1Id = driver.getPlayerUnitId(1)
  const p2Id = driver.getPlayerUnitId(2)

  // 1. Party Invite -> Accept (`C2S 0x5E` 0x06 -> 0x08 -> `S2C 0x8B/0x8D/0x5A`)
  driver.sendC2s(1, encodePartyAction(C2S_PARTY_ACTION_INVITE, p2Id))
  driver.stepFrames(4)
  driver.sendC2s(2, encodePartyAction(C2S_PARTY_ACTION_ACCEPT_INVITE, p1Id))
  driver.stepFrames(4)

  // 2. Both walk out to Blood Moor (Area 2)
  if (!driver.walkClientToOutdoorLevel(1, 2, 700)) {
    throw new Error('party-xp-loot-tp: Player 1 failed to enter Blood Moor')
  }
  if (!driver.walkClientToOutdoorLevel(2, 2, 700)) {
    throw new Error('party-xp-loot-tp: Player 2 failed to enter Blood Moor')
  }
  const p1Blood = driver.observePlayer(1)
  driver.walkClientTo(2, p1Blood.x, p1Blood.y, { arrivalRadius: 6, maxFrames: 200 })

  // 3. Kill monsters together (shared proximity XP + ground loot pickup!)
  const p1XpBefore = driver.observeExp(1)
  const p2XpBefore = driver.observeExp(2)
  const { kills, groundItem } = killMonstersWithPartyFollower(driver, {
    areaId: 2,
    casterCid: 1,
    followerCid: 2,
    targetKills: 4,
    requireGroundLoot: true,
    maxFrames: 1200,
  })
  const p1XpAfter = driver.observeExp(1)
  const p2XpAfter = driver.observeExp(2)
  if (p1XpAfter <= p1XpBefore || p2XpAfter <= p2XpBefore) {
    throw new Error(
      `party-xp-loot-tp: shared XP failed (p1 ${p1XpBefore}->${p1XpAfter}, p2 ${p2XpBefore}->${p2XpAfter})`,
    )
  }

  let pickedLoot = false
  const loot =
    groundItem ??
    driver.observeActiveUnits(2).groundItems.find((it) => it.levelId === 2) ??
    null
  if (loot !== null) {
    driver.walkClientTo(2, loot.x, loot.y, { arrivalRadius: 3, maxFrames: 150 })
    const beforeCount = driver.observeInventory(2).length
    const beforeGold = driver.observePlayer(2).gold
    driver.sendC2s(2, encodePickupGroundItem(loot.unitId, false))
    driver.stepFrames(10)
    pickedLoot =
      driver.observeInventory(2).length > beforeCount ||
      driver.observePlayer(2).gold > beforeGold ||
      !driver.observeActiveUnits(2).groundItems.some((it) => it.unitId === loot.unitId)
  }
  if (!pickedLoot) {
    throw new Error('party-xp-loot-tp: Player 2 failed to pick up ground loot in Blood Moor')
  }

  // 4. Player 1 casts Town Portal (`tbk` -> Obj 59) -> Player 2 enters Player 1's TP!
  const tbk = driver.observeInventory(1).find((it) => it.isInventory && it.code === 'tbk')
  if (tbk === undefined) {
    throw new Error('party-xp-loot-tp: Player 1 missing Tome of Town Portal (tbk)')
  }
  const p1Pos = driver.observePlayer(1)
  driver.sendC2s(1, encodeUseInventoryItem(tbk.unitId, p1Pos.x, p1Pos.y))
  driver.stepFrames(15)
  const portal = driver
    .observeActiveUnits(2)
    .objects.find((o) => o.classId === 59 && o.levelId === 2)
  if (portal === undefined) {
    throw new Error('party-xp-loot-tp: Player 1 Town Portal (Obj 59) did not spawn in Blood Moor')
  }
  driver.walkClientTo(2, portal.x, portal.y, { arrivalRadius: 4, maxFrames: 160 })
  for (let attempt = 0; attempt < 5; attempt++) {
    if (driver.observePlayer(2).areaId === 1) break
    driver.sendC2s(2, encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, portal.unitId))
    driver.stepFrames(10)
  }
  if (driver.observePlayer(2).areaId !== 1) {
    throw new Error(
      `party-xp-loot-tp: Player 2 failed to enter Player 1's Town Portal (area=${driver.observePlayer(2).areaId})`,
    )
  }

  // 5. Player 2 leaves party (`C2S 0x5E` 0x09 -> disbands party `S2C 0x8D 0xFFFF`)
  driver.sendC2s(2, encodePartyAction(C2S_PARTY_ACTION_LEAVE, p2Id))
  driver.stepFrames(12)

  console.log(
    `[k9-mp-party-xp-loot-tp] kills=${kills} p1Xp=+${p1XpAfter - p1XpBefore} p2Xp=+${p2XpAfter - p2XpBefore} loot=${loot?.code ?? 'none'} p2Area=${driver.observePlayer(2).areaId} frames=${driver.frame}`,
  )
  return driver.finishAndExport(
    'k9-mp-party-xp-loot-tp',
    'K9-13 2-client party invite/accept/leave, shared proximity XP, ground loot pickup, and cross-player Town Portal entry (#2107)',
  )
}

// ============================================================================
// Scenario 2: `k9-mp-trade-window`
// ============================================================================
function recordTradeWindow(resolveAreaBootstrap: LocalAreaBootstrapResolver): PlayRecordingBundle113c {
  const sorcBytes = loadSave('k9-mp-sorc-host.d2s')
  const palBytes = loadSave('k9-mp-pal-guest.d2s')

  const driver = new MultiClientBotDriver({
    seed: DEFAULT_SEED,
    difficulty: 0,
    playersX: 1,
    maxFrames: 2000,
    resolveAreaBootstrap,
    clients: [
      {
        clientId: 1,
        joinFrame: 2,
        charName: 'MpSorc',
        charClass: 1,
        areaId: 1,
        saveName: 'k9-mp-sorc-host.d2s',
        d2sBytes: sorcBytes,
      },
      {
        clientId: 2,
        joinFrame: 4,
        charName: 'MpPal',
        charClass: 3,
        areaId: 1,
        saveName: 'k9-mp-pal-guest.d2s',
        d2sBytes: palBytes,
      },
    ],
  })

  driver.stepFrames(4) // F6
  const p1Id = driver.getPlayerUnitId(1)
  const p2Id = driver.getPlayerUnitId(2)

  // Walk Player 1 adjacent to Player 2 in Rogue Encampment
  const p2Init = driver.observePlayer(2)
  driver.walkClientTo(1, p2Init.x, p2Init.y, { arrivalRadius: 3, maxFrames: 120 })
  driver.stepFrames(4)

  const p1GoldStart = driver.observePlayer(1).gold
  const p2GoldStart = driver.observePlayer(2).gold
  const p1Rune = driver.observeInventory(1).find((it) => it.isInventory && it.code === 'r01')
  const p2Rune = driver.observeInventory(2).find((it) => it.isInventory && it.code === 'r02')
  if (p1Rune === undefined || p2Rune === undefined) {
    throw new Error(
      `trade-window: missing starting runes (p1 r01=${String(p1Rune?.unitId)}, p2 r02=${String(p2Rune?.unitId)})`,
    )
  }

  // Round 1: Open -> Place r01 + Offer 500g -> Cancel (verify full rollback!)
  driver.sendC2s(1, encodeInteractWithEntity(C2S_UNIT_TYPE_PLAYER, p2Id))
  driver.stepFrames(12)
  driver.sendC2s(2, encodeC2sTradeButton(C2S_TRADE_BUTTON_ACCEPT_TRADE_INVITE))
  driver.stepFrames(6)

  driver.sendC2s(1, encodePickupInventoryToCursor(p1Rune.unitId))
  driver.stepFrames(4)
  driver.sendC2s(1, encodeC2sPlaceCursorInBuffer(p1Rune.unitId, 0, 0, C2S_INV_PAGE_TRADE))
  driver.stepFrames(4)
  driver.sendC2s(1, encodeC2sTradeButtonGold(C2S_TRADE_BUTTON_OFFER_GOLD, 500))
  driver.stepFrames(4)

  // Cancel trade -> rollback
  driver.sendC2s(2, encodeC2sTradeButton(C2S_TRADE_BUTTON_CANCEL_TRADE))
  driver.stepFrames(10)

  const p1AfterCancel = driver.observePlayer(1)
  const p1RuneAfterCancel = driver.observeInventory(1).find((it) => it.isInventory && it.code === 'r01')
  if (p1AfterCancel.gold !== p1GoldStart || p1RuneAfterCancel === undefined) {
    throw new Error(
      `trade-window: cancel rollback failed (gold=${p1AfterCancel.gold} vs ${p1GoldStart}, r01=${String(p1RuneAfterCancel?.unitId)})`,
    )
  }

  // Wait > 5000ms (135 frames @ 40ms = 5400ms) for `0x6FC90D90` 0x1388ms trade cooldown!
  driver.stepFrames(135)

  // Round 2: Re-open -> Both place runes + offer gold -> Uncheck test -> Both accept -> Atomic swap!
  driver.sendC2s(1, encodeInteractWithEntity(C2S_UNIT_TYPE_PLAYER, p2Id))
  driver.stepFrames(12)
  driver.sendC2s(2, encodeC2sTradeButton(C2S_TRADE_BUTTON_ACCEPT_TRADE_INVITE))
  driver.stepFrames(6)

  driver.sendC2s(1, encodePickupInventoryToCursor(p1RuneAfterCancel.unitId))
  driver.stepFrames(4)
  driver.sendC2s(1, encodeC2sPlaceCursorInBuffer(p1RuneAfterCancel.unitId, 0, 0, C2S_INV_PAGE_TRADE))
  driver.stepFrames(4)
  driver.sendC2s(1, encodeC2sTradeButtonGold(C2S_TRADE_BUTTON_OFFER_GOLD, 500))
  driver.stepFrames(4)

  const p2RuneNow = driver.observeInventory(2).find((it) => it.isInventory && it.code === 'r02')!
  driver.sendC2s(2, encodePickupInventoryToCursor(p2RuneNow.unitId))
  driver.stepFrames(4)
  driver.sendC2s(2, encodeC2sPlaceCursorInBuffer(p2RuneNow.unitId, 0, 0, C2S_INV_PAGE_TRADE))
  driver.stepFrames(4)
  driver.sendC2s(2, encodeC2sTradeButtonGold(C2S_TRADE_BUTTON_OFFER_GOLD, 200))
  driver.stepFrames(4)

  // P1 clicks green accept (0x04) -> P1 unchecks (0x07) -> P1 re-accepts (0x04) -> P2 accepts (0x04)
  driver.sendC2s(1, encodeC2sTradeButton(C2S_TRADE_BUTTON_ACCEPT_TRADE_OFFER))
  driver.stepFrames(4)
  driver.sendC2s(1, encodeC2sTradeButton(C2S_TRADE_BUTTON_UNACCEPT_TRADE_OFFER))
  driver.stepFrames(4)
  driver.sendC2s(1, encodeC2sTradeButton(C2S_TRADE_BUTTON_ACCEPT_TRADE_OFFER))
  driver.stepFrames(4)
  driver.sendC2s(2, encodeC2sTradeButton(C2S_TRADE_BUTTON_ACCEPT_TRADE_OFFER))
  driver.stepFrames(12)

  const p1GoldEnd = driver.observePlayer(1).gold
  const p2GoldEnd = driver.observePlayer(2).gold
  const p1HasR02 = driver.observeInventory(1).some((it) => it.isInventory && it.code === 'r02')
  const p2HasR01 = driver.observeInventory(2).some((it) => it.isInventory && it.code === 'r01')
  if (
    !p1HasR02 ||
    !p2HasR01 ||
    p1GoldEnd !== p1GoldStart - 500 + 200 ||
    p2GoldEnd !== p2GoldStart - 200 + 500
  ) {
    throw new Error(
      `trade-window: atomic swap failed (p1HasR02=${p1HasR02}, p2HasR01=${p2HasR01}, p1Gold=${p1GoldEnd}, p2Gold=${p2GoldEnd}, p1Id=${p1Id}, p2Id=${p2Id})`,
    )
  }

  console.log(
    `[k9-mp-trade-window] swapped r01<->r02 p1Gold=${p1GoldStart}->${p1GoldEnd} p2Gold=${p2GoldStart}->${p2GoldEnd} frames=${driver.frame}`,
  )
  return driver.finishAndExport(
    'k9-mp-trade-window',
    'K9-13 2-client trade handshake, item/gold offer, cancel rollback, uncheck, and completed atomic swap (#2107)',
  )
}

// ============================================================================
// Scenario 3: `k9-mp-hostile-pvp-ear`
// ============================================================================
function recordHostilePvpEar(resolveAreaBootstrap: LocalAreaBootstrapResolver): PlayRecordingBundle113c {
  const sorcBytes = loadSave('k9-mp-sorc-host.d2s')
  const palBytes = loadSave('k9-mp-pal-guest.d2s')

  const driver = new MultiClientBotDriver({
    seed: DEFAULT_SEED,
    difficulty: 0,
    playersX: 1,
    maxFrames: 4000,
    resolveAreaBootstrap,
    clients: [
      {
        clientId: 1,
        joinFrame: 2,
        charName: 'MpSorc',
        charClass: 1,
        areaId: 1,
        saveName: 'k9-mp-sorc-host.d2s',
        d2sBytes: sorcBytes,
      },
      {
        clientId: 2,
        joinFrame: 4,
        charName: 'MpPal',
        charClass: 3,
        areaId: 1,
        saveName: 'k9-mp-pal-guest.d2s',
        d2sBytes: palBytes,
      },
    ],
  })

  driver.stepFrames(4) // F6
  const p2Id = driver.getPlayerUnitId(2)

  // 1. Test Mute (btn 2), Squelch (btn 3), then declare Hostility (btn 4) in Act 1 Town!
  driver.sendC2s(1, encodePlayerRelationship(C2S_RELATION_BUTTON_MUTE, 1, p2Id))
  driver.stepFrames(4)
  driver.sendC2s(1, encodePlayerRelationship(C2S_RELATION_BUTTON_MUTE, 0, p2Id))
  driver.stepFrames(4)
  driver.sendC2s(1, encodePlayerRelationship(C2S_RELATION_BUTTON_SQUELCH, 1, p2Id))
  driver.stepFrames(4)
  driver.sendC2s(1, encodePlayerRelationship(C2S_RELATION_BUTTON_SQUELCH, 0, p2Id))
  driver.stepFrames(4)
  driver.sendC2s(1, encodePlayerRelationship(C2S_RELATION_BUTTON_HOSTILE, 1, p2Id))
  driver.stepFrames(6)

  // 2. Both walk out to Blood Moor (Area 2)
  if (!driver.walkClientToOutdoorLevel(1, 2, 700)) {
    throw new Error('hostile-pvp-ear: Player 1 failed to enter Blood Moor')
  }
  if (!driver.walkClientToOutdoorLevel(2, 2, 700)) {
    throw new Error('hostile-pvp-ear: Player 2 failed to enter Blood Moor')
  }

  // Bring Player 2 within clear Fire Ball line-of-sight (~6 subtiles) of Player 1
  const p1Out = driver.observePlayer(1)
  driver.walkClientTo(2, p1Out.x, p1Out.y, {
    arrivalRadius: 6,
    maxFrames: 200,
    stopWhen: () => {
      const p1 = driver.observePlayer(1)
      const p2 = driver.observePlayer(2)
      const g = readLoadedCollisionGrid(driver.view(1))
      return (
        chebyshevDist(p1.x, p1.y, p2.x, p2.y) <= 7 &&
        chebyshevDist(p1.x, p1.y, p2.x, p2.y) >= 2 &&
        hasClearLine(g, p1.x, p1.y, p2.x, p2.y, MISSILE_LOS_COLLIDE_MASK_113C)
      )
    },
  })

  // Record Player 2 HP, gold, XP before PvP
  const p2HpStart = driver.observePlayer(2).hp
  const p2GoldStart = driver.observePlayer(2).gold
  const p2XpStart = driver.observeExp(2)

  // 3. Player 1 casts Fire Ball (#47) at Player 2 until Player 2 dies!
  driver.selectSkill(1, 'right', SKILL_FIRE_BALL)
  let casts = 0
  let sawIntermediateHit = false
  for (let i = 0; i < 20; i++) {
    const p2Now = driver.observePlayer(2)
    if (p2Now.hp <= 0 || p2Now.animMode === 0 || p2Now.animMode === 17) break
    if (p2Now.hp < p2HpStart && p2Now.hp > 0) sawIntermediateHit = true
    driver.sendC2s(1, encodeRightSkillOnLocation(p2Now.x, p2Now.y))
    casts++
    driver.stepFrames(14)
  }
  driver.stepFrames(15)

  const p2Dead = driver.observePlayer(2)
  const p2XpAfterPk = driver.observeExp(2)
  const p2GoldAfterPk = driver.observePlayer(2).gold
  const groundAfterPk = driver.observeActiveUnits(1).groundItems.filter((it) => it.levelId === 2)
  const earItem = groundAfterPk.find((it) => it.code === 'ear')
  const goldPile = groundAfterPk.find((it) => it.code === 'gld')

  if (p2Dead.hp > 0 && p2Dead.animMode !== 0 && p2Dead.animMode !== 17) {
    throw new Error(
      `hostile-pvp-ear: Player 2 did not die after ${casts} Fire Balls (hp=${p2Dead.hp}, mode=${p2Dead.animMode})`,
    )
  }
  if (earItem === undefined) {
    throw new Error(
      `hostile-pvp-ear: missing ear drop after PvP kill (ground=[${groundAfterPk.map((g) => g.code).join(',')}])`,
    )
  }
  if (p2XpAfterPk !== p2XpStart) {
    throw new Error(
      `hostile-pvp-ear: Player 2 lost XP on PK (${p2XpStart} -> ${p2XpAfterPk}); expected 0 XP loss`,
    )
  }
  if (p2GoldAfterPk >= p2GoldStart || goldPile === undefined) {
    throw new Error(
      `hostile-pvp-ear: missing PvP gold drop (gold ${p2GoldStart}->${p2GoldAfterPk}, goldPile=${String(goldPile?.unitId)})`,
    )
  }

  // Wait for death animation (`PLRMODE_DEATH = 0`) to finish transitioning to `PLRMODE_DEAD = 0x11`
  // before sending `C2S 0x41` (`0x6FCF14B0` requires `dwAnimMode === 0x11`).
  for (let w = 0; w < 60 && driver.observePlayer(2).animMode !== 0x11; w++) {
    driver.stepFrame()
  }

  // 4. Player 2 respawns in town (`C2S 0x41`)
  driver.sendC2s(2, encodeResurrectPlayer())
  driver.stepFrames(16)

  const p2Respawned = driver.observePlayer(2)
  if (p2Respawned.areaId !== 1 || p2Respawned.hp <= 0) {
    throw new Error(
      `hostile-pvp-ear: Player 2 respawn failed (area=${p2Respawned.areaId}, hp=${p2Respawned.hp})`,
    )
  }

  console.log(
    `[k9-mp-hostile-pvp-ear] casts=${casts} intermediateHit=${sawIntermediateHit} earId=${earItem.unitId} gold=${p2GoldStart}->${p2GoldAfterPk} xpDelta=${p2XpAfterPk - p2XpStart} respawnArea=${p2Respawned.areaId} frames=${driver.frame}`,
  )
  return driver.finishAndExport(
    'k9-mp-hostile-pvp-ear',
    'K9-13 2-client mute/squelch/hostility declaration, 17% PvP combat, ear + PvP gold drop, zero XP loss on PK, and C2S 0x41 respawn (#2107)',
  )
}

// ============================================================================
// Scenario 4: `k9-mp-chat-whisper-quest-share`
// ============================================================================
function recordChatWhisperQuestShare(
  resolveAreaBootstrap: LocalAreaBootstrapResolver,
): PlayRecordingBundle113c {
  const hostBytes = loadSave('k9-mp-sorc-a1q2done.d2s')
  const palBytes = loadSave('k9-mp-pal-guest.d2s')

  const driver = new MultiClientBotDriver({
    seed: DEFAULT_SEED,
    difficulty: 0,
    playersX: 1,
    maxFrames: 8000,
    resolveAreaBootstrap,
    clients: [
      {
        clientId: 1,
        joinFrame: 2,
        charName: 'MpHost',
        charClass: 1,
        areaId: 1,
        saveName: 'k9-mp-sorc-a1q2done.d2s',
        d2sBytes: hostBytes,
      },
      {
        clientId: 2,
        joinFrame: 4,
        charName: 'MpPal',
        charClass: 3,
        areaId: 1,
        saveName: 'k9-mp-pal-guest.d2s',
        d2sBytes: palBytes,
      },
    ],
  })

  driver.stepFrames(4) // F6
  const p1Id = driver.getPlayerUnitId(1)
  const p2Id = driver.getPlayerUnitId(2)

  // 1. Public chat + Whisper + Unknown-target whisper (`C2S 0x15` -> `S2C 0x26` / `0x5A`)
  driver.sendC2s(1, encodeChatMessage('den run'))
  driver.stepFrames(4)
  driver.sendC2s(2, encodeChatMessage('omw', 'MpHost'))
  driver.stepFrames(4)
  driver.sendC2s(1, encodeChatMessage('ping', 'GhostPlayer'))
  driver.stepFrames(4)

  // 2. Party up (`C2S 0x5E` 0x06 -> 0x08)
  driver.sendC2s(1, encodePartyAction(C2S_PARTY_ACTION_INVITE, p2Id))
  driver.stepFrames(4)
  driver.sendC2s(2, encodePartyAction(C2S_PARTY_ACTION_ACCEPT_INVITE, p1Id))
  driver.stepFrames(4)

  // 3. Both enter Blood Moor (2) -> Both enter Den of Evil (8)
  if (!driver.walkClientToOutdoorLevel(1, 2, 700)) {
    throw new Error('chat-whisper-quest-share: Player 1 failed to enter Blood Moor')
  }
  if (!driver.walkClientThroughWarp(1, 8, 900)) {
    throw new Error('chat-whisper-quest-share: Player 1 failed to enter Den of Evil (area 8)')
  }
  if (!driver.walkClientToOutdoorLevel(2, 2, 700)) {
    throw new Error('chat-whisper-quest-share: Player 2 failed to enter Blood Moor')
  }
  if (!driver.walkClientThroughWarp(2, 8, 900)) {
    throw new Error('chat-whisper-quest-share: Player 2 failed to enter Den of Evil (area 8)')
  }

  const p1Q1Before = driver.observeQuestWord(1, 1)
  const p2Q1Before = driver.observeQuestWord(2, 1)

  // 4. Clear Den of Evil together!
  const { kills } = killMonstersWithPartyFollower(driver, {
    areaId: 8,
    casterCid: 1,
    followerCid: 2,
    targetKills: 999,
    clearAll: true,
    keepFollowerClose: false,
    stopWhen: () =>
      (driver.observeQuestWord(1, 1) & 0x0002) !== 0 &&
      (driver.observeQuestWord(2, 1) & 0x0002) !== 0,
    maxFrames: 4500,
  })
  driver.stepFrames(20)

  // Request quest logs on both players so S2C 0x28 explicitly records final shared quest state!
  driver.sendC2s(1, encodeRequestQuestLog())
  driver.sendC2s(2, encodeRequestQuestLog())
  driver.stepFrames(10)

  const p1Q1After = driver.observeQuestWord(1, 1)
  const p2Q1After = driver.observeQuestWord(2, 1)
  if ((p1Q1After & 0x0002) === 0 || (p2Q1After & 0x0002) === 0) {
    throw new Error(
      `chat-whisper-quest-share: Den of Evil shared completion did not set bit 0x0002 on both players ` +
        `(kills=${kills}, p1Q1=0x${p1Q1Before.toString(16)}->0x${p1Q1After.toString(16)}, ` +
        `p2Q1=0x${p2Q1Before.toString(16)}->0x${p2Q1After.toString(16)})`,
    )
  }

  console.log(
    `[k9-mp-chat-whisper-quest-share] kills=${kills} p1Q1=0x${p1Q1Before.toString(16)}->0x${p1Q1After.toString(16)} p2Q1=0x${p2Q1Before.toString(16)}->0x${p2Q1After.toString(16)} frames=${driver.frame}`,
  )
  return driver.finishAndExport(
    'k9-mp-chat-whisper-quest-share',
    'K9-13 2-client public chat/whisper, A1Q2 creator-completed lockout (S2C 0x5E), and shared A1Q1 Den of Evil quest completion (#2107)',
  )
}

interface ScenarioEntry {
  readonly key: 'party' | 'trade' | 'hostile' | 'chat'
  readonly name: string
  readonly record: (resolver: LocalAreaBootstrapResolver) => PlayRecordingBundle113c
}

const SCENARIOS: readonly ScenarioEntry[] = [
  { key: 'party', name: 'k9-mp-party-xp-loot-tp', record: recordPartyXpLootTp },
  { key: 'trade', name: 'k9-mp-trade-window', record: recordTradeWindow },
  { key: 'hostile', name: 'k9-mp-hostile-pvp-ear', record: recordHostilePvpEar },
  { key: 'chat', name: 'k9-mp-chat-whisper-quest-share', record: recordChatWhisperQuestShare },
]

async function main(): Promise<void> {
  const argv = process.argv.slice(2)
  let only: string | null = null
  let runOracle = true
  let allowDiverged = false
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!
    if (a === '--only' && i + 1 < argv.length) {
      only = argv[++i]!
    } else if (a === '--no-oracle') {
      runOracle = false
    } else if (a === '--allow-diverged') {
      allowDiverged = true
    } else {
      throw new Error(`Unknown argument: ${a}`)
    }
  }

  const selected = only === null ? SCENARIOS : SCENARIOS.filter((s) => s.key === only)
  if (selected.length === 0) {
    throw new Error(`Unknown --only=${String(only)} (expected party|trade|hostile|chat)`)
  }

  const mapService = await loadMapServiceFromDir(TILES_DIR)
  const resolveAreaBootstrap = createAreaBootstrapResolver(
    createMapServiceAreaLevelSource(mapService),
  )

  const work = mkdtempSync(join(tmpdir(), 'record-k9-mp-'))
  try {
    for (const sc of selected) {
      console.log(`\n=== Recording ${sc.name} ===`)
      const bundle = sc.record(resolveAreaBootstrap)
      const tmpBundle = join(work, `${sc.name}.d2play.json`)
      const outDir = join(work, `out-${sc.name}`)
      writeFileSync(tmpBundle, `${JSON.stringify(bundle, null, 2)}\n`, 'utf8')
      const imported = await importPlayRecording({
        bundlePath: tmpBundle,
        outDir,
        name: sc.name,
        tilesDir: TILES_DIR,
        verifyTs: true,
        oracle: runOracle,
        ...(runOracle
          ? {
              bot: true,
              issue: 2107,
              cellId: sc.name,
              group: 'K9-MP',
              frozenAt: 'k9-issue-2107',
              allowDiverged,
            }
          : {}),
      })
      console.log(
        `[imported] ${sc.name}: oracle=${JSON.stringify({
          matchingFrames: imported.manifestEntry?.dllMatchingFrames,
          framesCompared: imported.manifestEntry?.dllFramesCompared,
          firstDivergence: imported.manifestEntry?.dllFirstDivergence,
          unitStateDivergence: imported.manifestEntry?.dllFirstStateDivergence,
        })}`,
      )
    }
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
