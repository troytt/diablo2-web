/**
 * Shared Live `realm-server` Multiplayer Golden E2E Runner (`inline` + `thread`).
 *
 * Exercises all 5 live multiplayer scenarios over the real HTTP + `/ws/game` stack
 * (`startRealmServer`, full 5-Act DRLG, `D2gsKernelBridge113c`, lock/save coordinator):
 *   - E2E-1: 2P party cancel invite (`0x5E 0x07`), re-invite/accept (`0x8D`), `RunToTarget`
 *            (`0x10`), stitched Act 1 BFS walk to Blood Moor, shared Town Portal (`tbk` ->
 *            `Object 59`), Blood Moor kill with shared party XP, clean `C2S 0x69` leave, and
 *            disk `.d2s` checksum + XP growth verification on BOTH players.
 *   - E2E-2: 2P socket `r01` into 2os `qui` (`C2S 0x28`) from `k9-core-socket-cube.d2s`,
 *            unitId-tracked atomic Trade #1 (`qui(r01) + 250g <-> r02 + 100g`), mid-trade
 *            abrupt `ws.terminate()` Trade #2 rollback (`S2C 0x77 0x0c` + `0x5C`), and disk
 *            `.d2s` gold/item conservation + socketed `r01` preservation on P2.
 *   - E2E-3: 2P hostility (`C2S 0x5D` -> `S2C 0x8C`), Blood Moor 17% PvP Fire Ball damage
 *            check & PvP kill, ear drop (`ear`), 0 XP loss live & persisted `.d2s`,
 *            `PLRMODE_DEAD` (`17`) -> `Resurrect` (`0x41`) town respawn with `hp > 0`,
 *            `>= 5,000ms` hostile TP cooldown return to town, unhostile & immediate 60s
 *            re-hostile cooldown rejection (`S2C 0x5A 0x10`).
 *   - E2E-4: Mid-game `C2S 0x69` leave + stat/gold mutation (`C2S 0x3A` + `C2S 0x50`) +
 *            `.d2s` save + lock release + rejoin SAME live room with persisted state.
 *   - E2E-5: 4P simultaneous ground-item loot contention (`C2S 0x16` -> exactly 1 winner,
 *            0 dupes across all 4 `.d2s` saves) + public chat & private whisper isolation.
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { WebSocket, type RawData } from 'ws'
import type { LevelView } from '../../src/client/map/level-view.ts'
import type { MapService } from '../../src/client/map/map-service.ts'
import { ClientWorld } from '../../src/client/world/client-world.ts'
import {
  D2gsS2cFramer,
  RealmGameFrameType,
  createRealmOnlineFlow,
  decodeD2gsItemPacket,
  decodeRealmGameFrame,
  getDefault113cItemDataTables,
  readD2sSave113c,
  verifyD2sChecksum,
  writeD2sChecksum,
  type CharClassId,
  type GameServerAdapter,
  type ItemData,
  type RealmOnlineFlow,
  type RealmWebSocketCtor,
  type RealmWebSocketLike,
  type ServerEvent,
} from '../../src/netproto/index.ts'
import {
  startRealmServer,
  type RealmServerHandle,
  type RealmWorkerMode,
} from '../../realm-server/index.ts'
import { loadMapServiceFromDir } from '../../tools/lib/node-map-loader.ts'
import {
  FAST_SCRYPT_PARAMS,
  makeTempRealmDir,
  removeTempRealmDir,
  seedCharacterAttributes,
  waitUntil,
} from './daemon-test-helpers.ts'

export type MpGoldenScenarioId = 'e2e-1' | 'e2e-2' | 'e2e-3' | 'e2e-4' | 'e2e-5'

export const ALL_MP_GOLDEN_SCENARIO_IDS: readonly MpGoldenScenarioId[] = [
  'e2e-1',
  'e2e-2',
  'e2e-3',
  'e2e-4',
  'e2e-5',
] as const

export interface MpGoldenScenarioSummary {
  readonly scenarioId: MpGoldenScenarioId
  readonly passed: boolean
  readonly durationMs: number
  readonly workerMode: RealmWorkerMode
  readonly roomWorkerIds: readonly number[]
  readonly roomThreadIds: readonly number[]
  readonly details: Readonly<Record<string, unknown>>
}

export interface MpGoldenSuiteResult {
  readonly ok: boolean
  readonly workerMode: RealmWorkerMode
  readonly workerIds: readonly number[]
  readonly threadIds: readonly number[]
  readonly workerCrashCount: number
  readonly storageErrorCount: number
  readonly totalDurationMs: number
  readonly scenarios: readonly MpGoldenScenarioSummary[]
}

const DRLG_DIR = resolve(process.cwd(), 'public', 'act-packs', 'tiles')
const REALM_SAVES_DIR = resolve(process.cwd(), 'tests/fixtures/oracle/realm/saves')
const K9_SAVES_DIR = resolve(process.cwd(), 'tests/fixtures/oracle/saves/k9')
const TABLES = getDefault113cItemDataTables()

const SKILL_FIRE_BALL = 47
const PLRMODE_DEATH = 0
const PLRMODE_DEAD = 17
const HOSTILE_TP_COOLDOWN_MS = 5_100

/** Act 1 town NPCs and ambient non-hostile critters to skip when targeting Blood Moor monsters. */
const NON_HOSTILE_A1_CLASSES = new Set<number>([
  146, 147, 148, 149, 150, 151, 152, 153, 154, 155, 156, 157, 158, 159,
  195, 196, 197, 198, 265, 266, 271, 272, 326, 327, 328, 329, 330, 355,
])

function sleep(ms: number): Promise<void> {
  return new Promise((res) => setTimeout(res, ms))
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) {
    throw new Error(`Assertion failed: ${msg}`)
  }
}

function assertEqual<T>(actual: T, expected: T, msg: string): void {
  if (actual !== expected) {
    throw new Error(`Assertion failed (${msg}): expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
  }
}

function rawDataToUint8(data: RawData): Uint8Array {
  if (Buffer.isBuffer(data)) {
    const out = new Uint8Array(data.byteLength)
    out.set(data)
    return out
  }
  if (Array.isArray(data)) {
    const merged = Buffer.concat(data)
    const out = new Uint8Array(merged.byteLength)
    out.set(merged)
    return out
  }
  return new Uint8Array(data.slice(0))
}

function patchD2sCharName(
  baseBytes: Uint8Array,
  charName: string,
  statusFlags?: number,
): Uint8Array {
  const out = baseBytes.slice()
  for (let i = 0; i < 16; i++) {
    out[0x14 + i] = i < charName.length ? charName.charCodeAt(i) & 0xff : 0
  }
  if (statusFlags !== undefined) {
    out[0x24] = statusFlags & 0xff
  }
  writeD2sChecksum(out)
  if (!verifyD2sChecksum(out)) {
    throw new Error(`Checksum failed after patching name to ${charName}`)
  }
  return out
}

function listLockFilesOnDisk(dataDir: string): string[] {
  const locksDir = join(dataDir, 'locks')
  if (!existsSync(locksDir)) return []
  return readdirSync(locksDir).filter((name) => name.endsWith('.lock.json'))
}

interface WalkGrid {
  readonly subOriginX: number
  readonly subOriginY: number
  readonly subWidth: number
  readonly subHeight: number
  readonly walkable: Uint8Array
}

function hasWallClearance(view: WalkGrid, x: number, y: number, radius: number): boolean {
  const w = view.subWidth
  const h = view.subHeight
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      const nx = x + dx
      const ny = y + dy
      if (nx < 0 || ny < 0 || nx >= w || ny >= h || view.walkable[ny * w + nx] === 0) {
        return false
      }
    }
  }
  return true
}

function stitchWalkGrids(view1: LevelView, view2: LevelView): WalkGrid {
  const subOriginX = Math.min(view1.subOriginX, view2.subOriginX)
  const subOriginY = Math.min(view1.subOriginY, view2.subOriginY)
  const maxX = Math.max(view1.subOriginX + view1.subWidth, view2.subOriginX + view2.subWidth)
  const maxY = Math.max(view1.subOriginY + view1.subHeight, view2.subOriginY + view2.subHeight)
  const subWidth = maxX - subOriginX
  const subHeight = maxY - subOriginY
  const walkable = new Uint8Array(subWidth * subHeight)
  for (const v of [view1, view2]) {
    const offX = v.subOriginX - subOriginX
    const offY = v.subOriginY - subOriginY
    for (let y = 0; y < v.subHeight; y++) {
      const srcRow = y * v.subWidth
      const dstRow = (offY + y) * subWidth + offX
      for (let x = 0; x < v.subWidth; x++) {
        if (v.walkable[srcRow + x] !== 0) {
          walkable[dstRow + x] = 1
        }
      }
    }
  }
  return { subOriginX, subOriginY, subWidth, subHeight, walkable }
}

function hasLineOfSight(
  view: WalkGrid,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  clearance: number,
): boolean {
  const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))
  if (steps <= 1) return true
  const w = view.subWidth
  const h = view.subHeight
  for (let i = 1; i < steps; i++) {
    const x = Math.round(x0 + ((x1 - x0) * i) / steps)
    const y = Math.round(y0 + ((y1 - y0) * i) / steps)
    if (x < 0 || y < 0 || x >= w || y >= h || view.walkable[y * w + x] === 0) return false
    if (clearance > 0 && !hasWallClearance(view, x, y, clearance)) return false
  }
  return true
}

function hasWorldLineOfSight(
  view: WalkGrid,
  wx0: number,
  wy0: number,
  wx1: number,
  wy1: number,
  clearance = 0,
): boolean {
  return hasLineOfSight(
    view,
    Math.round(wx0 - view.subOriginX),
    Math.round(wy0 - view.subOriginY),
    Math.round(wx1 - view.subOriginX),
    Math.round(wy1 - view.subOriginY),
    clearance,
  )
}

function isInLevelBounds(view: LevelView, x: number, y: number): boolean {
  return (
    x >= view.subOriginX &&
    x < view.subOriginX + view.subWidth &&
    y >= view.subOriginY &&
    y < view.subOriginY + view.subHeight
  )
}

function findBloodMoorEntryGoal(
  stitched: WalkGrid,
  view1: LevelView,
  view2: LevelView,
  startWorldX: number,
  startWorldY: number,
): { readonly x: number; readonly y: number } {
  const w = stitched.subWidth
  const h = stitched.subHeight
  const ox = stitched.subOriginX
  const oy = stitched.subOriginY
  const sx = Math.max(0, Math.min(w - 1, Math.round(startWorldX - ox)))
  const sy = Math.max(0, Math.min(h - 1, Math.round(startWorldY - oy)))
  const v1NomMinX = view1.subOriginX
  const v1NomMinY = view1.subOriginY
  const v1NomMaxX = view1.subOriginX + view1.subWidth - 5
  const v1NomMaxY = view1.subOriginY + view1.subHeight - 5

  const isDeepInBloodMoor = (gx: number, gy: number): boolean => {
    const wx = ox + gx
    const wy = oy + gy
    const distPastTown = Math.max(v1NomMinX - wx, wx - v1NomMaxX, v1NomMinY - wy, wy - v1NomMaxY)
    if (distPastTown < 52) return false
    const lx2 = wx - view2.subOriginX
    const ly2 = wy - view2.subOriginY
    return (
      lx2 >= 12 &&
      ly2 >= 12 &&
      lx2 < view2.subWidth - 12 &&
      ly2 < view2.subHeight - 12 &&
      view2.walkable[ly2 * view2.subWidth + lx2] !== 0
    )
  }

  for (const rad of [3, 2, 1, 0]) {
    const seen = new Uint8Array(w * h)
    const queue = new Int32Array(w * h)
    let head = 0
    let tail = 0
    const sIdx = sy * w + sx
    seen[sIdx] = 1
    queue[tail++] = sIdx
    while (head < tail) {
      const cur = queue[head++]!
      const cx = cur % w
      const cy = (cur / w) | 0
      if (isDeepInBloodMoor(cx, cy)) {
        return { x: ox + cx, y: oy + cy }
      }
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const nx = cx + dx
        const ny = cy + dy
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue
        const ni = ny * w + nx
        if (seen[ni] !== 0 || stitched.walkable[ni] === 0) continue
        if (
          rad > 0 &&
          (Math.abs(nx - sx) > rad + 1 || Math.abs(ny - sy) > rad + 1) &&
          !hasWallClearance(stitched, nx, ny, rad)
        ) {
          continue
        }
        seen[ni] = 1
        queue[tail++] = ni
      }
    }
  }
  throw new Error(
    `No contiguous walkable path from Rogue Encampment (${startWorldX},${startWorldY}) into Blood Moor`,
  )
}

function bfsWalkablePath(
  view: WalkGrid,
  startWorldX: number,
  startWorldY: number,
  goalWorldX: number,
  goalWorldY: number,
  minClearance = 1,
  blockedWorldPts?: ReadonlyArray<{ readonly x: number; readonly y: number }>,
): Array<{ readonly x: number; readonly y: number }> {
  const w = view.subWidth
  const h = view.subHeight
  const ox = view.subOriginX
  const oy = view.subOriginY
  const isRawWalk = (x: number, y: number): boolean =>
    x >= 0 && y >= 0 && x < w && y < h && view.walkable[y * w + x] !== 0

  const snapWalkable = (wx: number, wy: number): { readonly x: number; readonly y: number } | null => {
    const bx = Math.max(0, Math.min(w - 1, Math.round(wx - ox)))
    const by = Math.max(0, Math.min(h - 1, Math.round(wy - oy)))
    if (isRawWalk(bx, by)) return { x: bx, y: by }
    for (let r = 1; r <= 12; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue
          if (isRawWalk(bx + dx, by + dy)) return { x: bx + dx, y: by + dy }
        }
      }
    }
    return null
  }

  const start = snapWalkable(startWorldX, startWorldY)
  const goal = snapWalkable(goalWorldX, goalWorldY)
  if (start === null || goal === null) return [{ x: goalWorldX, y: goalWorldY }]
  if (start.x === goal.x && start.y === goal.y) return [{ x: ox + goal.x, y: oy + goal.y }]

  let dynBlocked: Uint8Array | null = null
  if (blockedWorldPts !== undefined && blockedWorldPts.length > 0) {
    dynBlocked = new Uint8Array(w * h)
    for (const pt of blockedWorldPts) {
      const lx = Math.round(pt.x - ox)
      const ly = Math.round(pt.y - oy)
      if (Math.hypot(lx - start.x, ly - start.y) <= 2 || Math.hypot(lx - goal.x, ly - goal.y) <= 2) continue
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = lx + dx
          const ny = ly + dy
          if (nx >= 0 && ny >= 0 && nx < w && ny < h) dynBlocked[ny * w + nx] = 1
        }
      }
    }
  }

  const dirs: ReadonlyArray<readonly [number, number]> = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
    [1, 1],
    [1, -1],
    [-1, 1],
    [-1, -1],
  ]

  const radii =
    minClearance >= 3
      ? [3, 2, 1, 0]
      : minClearance === 2
        ? [2, 1, 0]
        : minClearance === 1
          ? [1, 0]
          : [0]
  let bestPath: Array<{ readonly x: number; readonly y: number }> | null = null

  for (const rad of radii) {
    const canStep = (x: number, y: number): boolean => {
      if (!isRawWalk(x, y)) return false
      if (rad > 0 && dynBlocked !== null && dynBlocked[y * w + x] !== 0) return false
      if (rad === 0) return true
      if (Math.abs(x - start.x) <= rad + 1 && Math.abs(y - start.y) <= rad + 1) return true
      if (Math.abs(x - goal.x) <= rad + 1 && Math.abs(y - goal.y) <= rad + 1) return true
      return hasWallClearance(view, x, y, rad)
    }

    const total = w * h
    const parent = new Int32Array(total).fill(-1)
    const queue = new Int32Array(total)
    const sIdx = start.y * w + start.x
    const gIdx = goal.y * w + goal.x
    parent[sIdx] = sIdx
    let head = 0
    let tail = 0
    queue[tail++] = sIdx
    let found = false
    let bestIdx = sIdx
    let bestDist2 = (goal.x - start.x) ** 2 + (goal.y - start.y) ** 2

    while (head < tail) {
      const cur = queue[head++]!
      if (cur === gIdx) {
        found = true
        break
      }
      const cx = cur % w
      const cy = (cur / w) | 0
      for (let d = 0; d < dirs.length; d++) {
        const dx = dirs[d]![0]
        const dy = dirs[d]![1]
        const nx = cx + dx
        const ny = cy + dy
        if (!canStep(nx, ny)) continue
        if (dx !== 0 && dy !== 0 && (!canStep(cx + dx, cy) || !canStep(cx, cy + dy))) continue
        const ni = ny * w + nx
        if (parent[ni] !== -1) continue
        parent[ni] = cur
        const d2 = (goal.x - nx) ** 2 + (goal.y - ny) ** 2
        if (d2 < bestDist2) {
          bestDist2 = d2
          bestIdx = ni
        }
        queue[tail++] = ni
      }
    }

    if (found || bestPath === null) {
      const endIdx = found ? gIdx : bestIdx
      const rev: Array<{ readonly x: number; readonly y: number }> = []
      let node = endIdx
      while (node !== sIdx && node >= 0) {
        rev.push({ x: ox + (node % w), y: oy + ((node / w) | 0) })
        node = parent[node]!
      }
      rev.reverse()
      if (rev.length > 0) {
        const sampled: Array<{ readonly x: number; readonly y: number }> = []
        let anchorX = start.x
        let anchorY = start.y
        let i = 0
        const maxSeg = 16
        const losClear = Math.min(rad, 2)
        while (i < rev.length) {
          let far = i
          for (let j = i + 1; j < rev.length; j++) {
            const px = rev[j]!.x - ox
            const py = rev[j]!.y - oy
            if (Math.hypot(px - anchorX, py - anchorY) > maxSeg) break
            if (hasLineOfSight(view, anchorX, anchorY, px, py, losClear)) {
              far = j
            } else {
              break
            }
          }
          const pt = rev[far]!
          sampled.push(pt)
          anchorX = pt.x - ox
          anchorY = pt.y - oy
          i = far + 1
        }
        bestPath = sampled
      }
      if (found) break
    }
  }

  return bestPath ?? [{ x: goalWorldX, y: goalWorldY }]
}

function findNearbyWalkablePoint(
  view: WalkGrid,
  originX: number,
  originY: number,
  minDist: number,
  maxDist: number,
): { readonly x: number; readonly y: number } {
  const ox = view.subOriginX
  const oy = view.subOriginY
  const w = view.subWidth
  const h = view.subHeight
  const sx = Math.max(0, Math.min(w - 1, Math.round(originX - ox)))
  const sy = Math.max(0, Math.min(h - 1, Math.round(originY - oy)))

  // BFS outward from (sx, sy) so the chosen cell is guaranteed connected on the walkable grid
  // AND has unobstructed missile line-of-sight (preferring clearance=1, falling back to clearance=0).
  for (const losClearance of [1, 0]) {
    const visited = new Uint8Array(w * h)
    const queue = new Int32Array(Math.min(w * h, (maxDist * 4 + 16) * (maxDist * 4 + 16)))
    let head = 0
    let tail = 0
    const sIdx = sy * w + sx
    visited[sIdx] = 1
    queue[tail++] = sIdx
    while (head < tail) {
      const cur = queue[head++]!
      const cx = cur % w
      const cy = (cur / w) | 0
      const dist = Math.hypot(cx - sx, cy - sy)
      if (
        dist >= minDist &&
        dist <= maxDist &&
        cx >= 3 &&
        cy >= 3 &&
        cx < w - 3 &&
        cy < h - 3 &&
        hasWallClearance(view, cx, cy, 1) &&
        hasLineOfSight(view, sx, sy, cx, cy, losClearance)
      ) {
        return { x: ox + cx, y: oy + cy }
      }
      if (dist > maxDist + 2) continue
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const nx = cx + dx
        const ny = cy + dy
        if (nx < 1 || ny < 1 || nx >= w - 1 || ny >= h - 1) continue
        const ni = ny * w + nx
        if (visited[ni] !== 0 || view.walkable[ni] === 0) continue
        visited[ni] = 1
        if (tail < queue.length) {
          queue[tail++] = ni
        }
      }
    }
  }
  return { x: Math.round(originX), y: Math.round(originY) }
}

function collectDynamicObstacles(world: ClientWorld): Array<{ readonly x: number; readonly y: number }> {
  const pts: Array<{ readonly x: number; readonly y: number }> = []
  for (const u of world.units.values()) {
    if (u.unitType === 'player' && u.id === world.selfId) continue
    if ((u.unitType === 'monster' && !u.dead) || u.unitType === 'object') {
      if (u.x > 0 && u.y > 0) pts.push({ x: u.x, y: u.y })
    }
  }
  return pts
}

async function runAlongPath(
  adapter: GameServerAdapter,
  world: ClientWorld,
  view: WalkGrid,
  targetX: number,
  targetY: number,
  opts: {
    readonly stopDist: number
    readonly maxMs: number
    readonly stepMs?: number
    readonly minClearance?: number
    readonly stopWhen?: () => boolean
  },
): Promise<boolean> {
  const stepMs = opts.stepMs ?? 45
  const prefClear = opts.minClearance ?? 2
  let waypoints = bfsWalkablePath(view, world.self.x, world.self.y, targetX, targetY, prefClear)
  let wpIdx = 0
  let lastProgressX = world.self.x
  let lastProgressY = world.self.y
  let lastProgressAt = Date.now()
  let lastSendAt = 0
  let nudgeCount = 0
  const deadline = Date.now() + opts.maxMs

  while (Date.now() < deadline && adapter.state === 'ingame') {
    if (opts.stopWhen?.() === true) return true
    const curX = world.self.x
    const curY = world.self.y
    if (Math.hypot(targetX - curX, targetY - curY) <= opts.stopDist) return true

    while (
      wpIdx < waypoints.length - 1 &&
      Math.hypot(waypoints[wpIdx]!.x - curX, waypoints[wpIdx]!.y - curY) <= 4.5
    ) {
      wpIdx++
    }

    const now = Date.now()
    if (now - lastProgressAt >= 1_200) {
      if (Math.hypot(curX - lastProgressX, curY - lastProgressY) < 1.0) {
        const angle = (nudgeCount % 8) * (Math.PI / 4)
        const dist = 4 + (nudgeCount % 3) * 2
        const useRun = nudgeCount % 2 === 0
        nudgeCount++
        adapter.send({
          type: 'Move',
          run: useRun,
          to: {
            x: Math.round(curX + Math.cos(angle) * dist),
            y: Math.round(curY + Math.sin(angle) * dist),
          },
        })
        await sleep(stepMs * 4)
        waypoints = bfsWalkablePath(
          view,
          world.self.x,
          world.self.y,
          targetX,
          targetY,
          nudgeCount % 2 === 0 ? Math.max(1, prefClear - 1) : prefClear,
          nudgeCount % 2 === 1 ? collectDynamicObstacles(world) : undefined,
        )
        wpIdx = 0
        lastSendAt = 0
      }
      lastProgressX = world.self.x
      lastProgressY = world.self.y
      lastProgressAt = now
    }

    if (now - lastSendAt >= 120) {
      const wp = waypoints[wpIdx] ?? { x: targetX, y: targetY }
      adapter.send({
        type: 'Move',
        run: true,
        to: { x: Math.round(wp.x), y: Math.round(wp.y) },
      })
      lastSendAt = now
    }

    await sleep(stepMs)
  }
  return (
    opts.stopWhen?.() === true ||
    Math.hypot(targetX - world.self.x, targetY - world.self.y) <= opts.stopDist + 2
  )
}

function findNearestHostileInView(
  worlds: ReadonlyArray<ClientWorld>,
  refX: number,
  refY: number,
  view: LevelView,
  skipped: ReadonlySet<number>,
) {
  let best: ReturnType<ClientWorld['getUnit']> = undefined
  let bestDist = Number.POSITIVE_INFINITY
  for (const world of worlds) {
    for (const u of world.units.values()) {
      if (u.unitType !== 'monster' || u.isNpc || u.dead) continue
      if (NON_HOSTILE_A1_CLASSES.has(u.classId) || skipped.has(u.id)) continue
      if (!isInLevelBounds(view, u.x, u.y)) continue
      const d = Math.hypot(u.x - refX, u.y - refY)
      if (d < bestDist) {
        bestDist = d
        best = u
      }
    }
  }
  return best
}

interface LiveClient {
  readonly username: string
  readonly charName: string
  readonly classId: CharClassId
  readonly flow: RealmOnlineFlow
  readonly world: ClientWorld
  readonly events: ServerEvent[]
  readonly rawOpcodes: Set<number>
  readonly tradeActions: number[]
  readonly hostileFlagsByPeer: Map<number, number>
  readonly outgoingHostileByPeer: Map<number, number>
  readonly partyRelations: Map<number, number>
  readonly chatReceived: Array<{ readonly text: string; readonly sender?: string }>
  readonly decodedItemsById: Map<number, ItemData>
  readonly groundItemsById: Map<number, ItemData>
  readonly leaveIdsSeen: number[]
  readonly sysMsgTypes: number[]
  selfId: number
  selfX: number
  selfY: number
  selfGold: number | null
  selfStatPts: number | null
  expPacketCount: number
  partyIdsSeen: Map<number, number>
  portalObjectsById: Map<number, { id: number; x: number; y: number; mode: number }>
  activeWs: WebSocket | null
  adapter: GameServerAdapter | null
}

function createLiveClient(
  baseUrl: string,
  username: string,
  charName: string,
  classId: CharClassId,
): LiveClient {
  const client: LiveClient = {
    username,
    charName,
    classId,
    flow: null as unknown as RealmOnlineFlow,
    world: new ClientWorld(),
    events: [],
    rawOpcodes: new Set<number>(),
    tradeActions: [],
    hostileFlagsByPeer: new Map<number, number>(),
    outgoingHostileByPeer: new Map<number, number>(),
    partyRelations: new Map<number, number>(),
    chatReceived: [],
    decodedItemsById: new Map<number, ItemData>(),
    groundItemsById: new Map<number, ItemData>(),
    leaveIdsSeen: [],
    sysMsgTypes: [],
    selfId: 0,
    selfX: 0,
    selfY: 0,
    selfGold: null,
    selfStatPts: null,
    expPacketCount: 0,
    partyIdsSeen: new Map<number, number>(),
    portalObjectsById: new Map<number, { id: number; x: number; y: number; mode: number }>(),
    activeWs: null,
    adapter: null,
  }

  const WebSocketCtor: RealmWebSocketCtor = class SniffingWs implements RealmWebSocketLike {
    binaryType = 'arraybuffer'
    onopen: ((ev: unknown) => void) | null = null
    onmessage: ((ev: { readonly data: unknown }) => void) | null = null
    onerror: ((ev: unknown) => void) | null = null
    onclose: ((ev: { readonly code?: number; readonly reason?: string }) => void) | null = null
    private readonly ws: WebSocket
    private readonly framer: D2gsS2cFramer | null

    constructor(url: string, protocols?: string | string[]) {
      this.framer = url.endsWith('/ws/game') ? new D2gsS2cFramer() : null
      this.ws = protocols !== undefined ? new WebSocket(url, protocols) : new WebSocket(url)
      if (url.endsWith('/ws/game')) {
        client.activeWs = this.ws
      }
      this.ws.on('open', () => this.onopen?.({}))
      this.ws.on('message', (data: RawData, isBinary: boolean) => {
        if (isBinary) {
          const bytes = rawDataToUint8(data)
          if (this.framer !== null) {
            try {
              const frame = decodeRealmGameFrame(bytes)
              if (frame.frameType === RealmGameFrameType.DATA && frame.payload.byteLength > 0) {
                for (const p of this.framer.push(frame.payload)) {
                  if (p.bytes.byteLength > 0) {
                    const op = p.bytes[0]!
                    client.rawOpcodes.add(op)
                    if (op === 0x9c || op === 0x9d) {
                      try {
                        const dec = decodeD2gsItemPacket(p.bytes, TABLES)
                        const uid = dec.id >>> 0
                        const prev = client.decodedItemsById.get(uid)
                        // Preserve totalSockets if a subsequent container-move packet omits or carries it
                        const merged: ItemData =
                          prev !== undefined && (dec.totalSockets ?? 0) === 0 && (prev.totalSockets ?? 0) > 0
                            ? { ...dec, totalSockets: prev.totalSockets }
                            : dec
                        client.decodedItemsById.set(uid, merged)
                        if (dec.container === 'ground') {
                          client.groundItemsById.set(uid, merged)
                        } else {
                          client.groundItemsById.delete(uid)
                        }
                      } catch {
                        // Ignore non-standard/partial item packets
                      }
                    } else if (op === 0x1d && p.bytes.byteLength === 3) {
                      if (p.bytes[1] === 4) client.selfStatPts = p.bytes[2]!
                      if (p.bytes[1] === 14) client.selfGold = p.bytes[2]!
                    } else if (op === 0x1e && p.bytes.byteLength === 4) {
                      const val = p.bytes[2]! | (p.bytes[3]! << 8)
                      if (p.bytes[1] === 4) client.selfStatPts = val
                      if (p.bytes[1] === 14) client.selfGold = val
                    } else if (op === 0x1f && p.bytes.byteLength === 6) {
                      const val =
                        (p.bytes[2]! | (p.bytes[3]! << 8) | (p.bytes[4]! << 16) | (p.bytes[5]! << 24)) >>> 0
                      if (p.bytes[1] === 4) client.selfStatPts = val
                      if (p.bytes[1] === 14) client.selfGold = val
                    }
                  }
                }
              }
            } catch {
              // Ignore closing/malformed frames
            }
          }
          const copy = new Uint8Array(bytes.byteLength)
          copy.set(bytes)
          this.onmessage?.({ data: copy.buffer })
        } else {
          this.onmessage?.({ data: Buffer.from(rawDataToUint8(data)).toString('utf8') })
        }
      })
      this.ws.on('error', (err: Error) => this.onerror?.(err))
      this.ws.on('close', (code: number, reasonBuf: Buffer) => {
        this.onclose?.({ code, reason: reasonBuf.toString('utf8') })
      })
    }

    get readyState(): number {
      return this.ws.readyState
    }
    get bufferedAmount(): number {
      return this.ws.bufferedAmount
    }
    send(data: string | Uint8Array): void {
      this.ws.send(data)
    }
    close(code?: number, reason?: string): void {
      if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
        if (code !== undefined) this.ws.close(code, reason)
        else this.ws.close()
      }
    }
  }

  ;(client as { flow: RealmOnlineFlow }).flow = createRealmOnlineFlow({
    baseUrl,
    itemTables: TABLES,
    WebSocketCtor,
    requestTimeoutMs: 25_000,
    wsConnectTimeoutMs: 25_000,
    gameHandshakeTimeoutMs: 25_000,
  })
  return client
}

function attachEventTracker(
  c: LiveClient,
  adapter: GameServerAdapter,
  mapService?: MapService,
): void {
  c.adapter = adapter
  adapter.onEvent((ev) => {
    c.events.push(ev)
    c.world.apply(ev)
    if (mapService !== undefined) {
      if (ev.type === 'LoadAct') {
        mapService.onLoadActPacket(
          { act: ev.act, mapSeed: ev.mapSeed, areaId: ev.areaId || 1 },
          { difficulty: c.world.difficulty, revealMode: 'all' },
        )
      } else if (ev.type === 'RoomReveal') {
        mapService.onAddRoomDataPacket({
          roomX: ev.tileX,
          roomY: ev.tileY,
          areaId: ev.areaId,
        })
      } else if (ev.type === 'RoomHide') {
        mapService.onRemoveRoomDataPacket({
          roomX: ev.tileX,
          roomY: ev.tileY,
          areaId: ev.areaId,
        })
      }
    }

    if (ev.type === 'GameLogonAck' && ev.playerUnitId > 0) {
      if (c.selfId === 0) {
        c.selfId = ev.playerUnitId
      }
    } else if (ev.type === 'PlayerAssign') {
      const nm = ev.charName ?? ev.name
      if (nm === c.charName) {
        // Never overwrite selfId once assigned — a player corpse also arrives via S2C 0x59 with the same charName!
        if (c.selfId === 0) {
          c.selfId = ev.unitId
        }
        if (ev.unitId === c.selfId && ev.x > 0 && ev.y > 0) {
          c.selfX = ev.x
          c.selfY = ev.y
        }
      }
    } else if (ev.type === 'UnitAssign' && (ev.unit.unitType === 'player' || ev.unit.unitType === 0)) {
      if (ev.unit.name === c.charName) {
        if (c.selfId === 0) {
          c.selfId = ev.unit.id
        }
        if (ev.unit.id === c.selfId && ev.unit.x > 0 && ev.unit.y > 0) {
          c.selfX = ev.unit.x
          c.selfY = ev.unit.y
        }
      }
    } else if (ev.type === 'UnitAssign' && (ev.unit.unitType === 'object' || ev.unit.unitType === 2)) {
      if (ev.unit.classId === 59) {
        c.portalObjectsById.set(ev.unit.id, {
          id: ev.unit.id,
          x: ev.unit.x,
          y: ev.unit.y,
          mode: ev.unit.mode ?? 1,
        })
      }
    } else if (ev.type === 'UnitMode' && (ev.unitType === 'object' || ev.unitType === 2)) {
      const portal = c.portalObjectsById.get(ev.id)
      if (portal !== undefined && typeof ev.mode === 'number') {
        portal.mode = ev.mode
      }
    } else if (ev.type === 'UnitRemove') {
      if (ev.unitType === 'object' || ev.unitType === 2) {
        c.portalObjectsById.delete(ev.id)
      } else if (ev.unitType === 'item' || ev.unitType === 4) {
        c.groundItemsById.delete(ev.id >>> 0)
      }
    } else if (
      ev.type === 'UnitReassign' &&
      (ev.unitType === 'player' || ev.unitType === 0) &&
      c.selfId !== 0 &&
      ev.id === c.selfId
    ) {
      if (ev.at.x > 0 && ev.at.y > 0) {
        c.selfX = ev.at.x
        c.selfY = ev.at.y
      }
    } else if (ev.type === 'StatSet') {
      if (ev.stat === 4) c.selfStatPts = ev.value
      if (ev.stat === 14) c.selfGold = ev.value
    } else if (ev.type === 'Experience') {
      if (ev.value > 0) {
        c.expPacketCount++
      }
    } else if (ev.type === 'Trade' && ev.source === 0x77 && typeof ev.action === 'number') {
      c.tradeActions.push(ev.action)
    } else if (ev.type === 'Party') {
      if (ev.source === 0x5c && typeof ev.unitId === 'number') {
        c.leaveIdsSeen.push(ev.unitId)
      }
      if (ev.source === 0x8b && typeof ev.unitId === 'number' && typeof ev.relation === 'number') {
        c.partyRelations.set(ev.unitId, ev.relation)
      }
      if (ev.source === 0x8d && typeof ev.unitId === 'number' && typeof ev.partyId === 'number') {
        c.partyIdsSeen.set(ev.unitId, ev.partyId)
      }
      if (ev.source === 0x8c) {
        const p1 = typeof ev.unitId === 'number' ? ev.unitId : 0
        const p2 = typeof ev.otherId === 'number' ? ev.otherId : 0
        const flags = typeof ev.relation === 'number' ? ev.relation : 0
        if (p1 === c.selfId && p2 !== 0) {
          c.hostileFlagsByPeer.set(p2, flags)
          c.outgoingHostileByPeer.set(p2, flags)
        }
        if (p2 === c.selfId && p1 !== 0) {
          c.hostileFlagsByPeer.set(p1, flags)
        }
      }
    } else if (ev.type === 'Chat') {
      if (ev.kind === 'event' && typeof ev.eventType === 'number') {
        c.sysMsgTypes.push(ev.eventType)
      } else {
        const sender = ev.from ?? ev.speaker
        c.chatReceived.push({
          text: ev.text,
          ...(sender !== undefined ? { sender } : {}),
        })
      }
    }
  })
}

function findInventoryItemsByCode(c: LiveClient, code: string): ItemData[] {
  const out: ItemData[] = []
  for (const item of c.decodedItemsById.values()) {
    if (item.container === 'inventory' && item.code.trim() === code) {
      out.push(item)
    }
  }
  return out
}

function isClearlyInBloodMoor(
  view1: LevelView,
  view2: LevelView,
  world: ClientWorld,
  minPastTown = 12,
): boolean {
  if (world.areaId !== 2) return false
  const wx = world.self.x
  const wy = world.self.y
  const distPastTown = Math.max(
    view1.subOriginX - wx,
    wx - (view1.subOriginX + view1.subWidth - 5),
    view1.subOriginY - wy,
    wy - (view1.subOriginY + view1.subHeight - 5),
  )
  if (distPastTown < minPastTown) return false
  const lx2 = Math.round(wx - view2.subOriginX)
  const ly2 = Math.round(wy - view2.subOriginY)
  return hasWallClearance(view2, lx2, ly2, 2)
}

async function openTownPortalReliably(
  caster: LiveClient,
  observer: LiveClient,
  casterView: LevelView,
  observerView: LevelView,
  label: string,
  timeoutMs = 10_000,
): Promise<{ readonly id: number; readonly x: number; readonly y: number }> {
  const existingObserverIds = new Set<number>(observer.portalObjectsById.keys())
  const existingCasterIds = new Set<number>(caster.portalObjectsById.keys())
  const deadline = Date.now() + timeoutMs

  for (let attempt = 0; attempt < 4 && Date.now() < deadline; attempt++) {
    const tbk = findInventoryItemsByCode(caster, 'tbk')[0]
    assert(tbk !== undefined, `${label}: caster has tbk in inventory`)
    caster.adapter!.send({
      type: 'ItemUse',
      itemId: tbk.id,
      at: { x: Math.round(caster.world.self.x), y: Math.round(caster.world.self.y) },
    })

    const attemptDeadline = Math.min(deadline, Date.now() + 2_400)
    while (Date.now() < attemptDeadline) {
      // Strictly match the portal inside observerView so when both ends of the linked portal pair
      // are within AOI (e.g. Blood Moor gate adjacent to Rogue Encampment), P2 in town never picks
      // P1's Blood Moor source portal (allocated first) over the Area 1 destination portal!
      for (const portal of observer.portalObjectsById.values()) {
        if (
          !existingObserverIds.has(portal.id) &&
          portal.x > 0 &&
          portal.y > 0 &&
          isInLevelBounds(observerView, portal.x, portal.y)
        ) {
          return { id: portal.id, x: portal.x, y: portal.y }
        }
      }
      await sleep(30)
    }

    const casterSpawned = Array.from(caster.portalObjectsById.values()).some(
      (p) =>
        !existingCasterIds.has(p.id) &&
        p.x > 0 &&
        p.y > 0 &&
        isInLevelBounds(casterView, p.x, p.y),
    )
    if (!casterSpawned && Date.now() + 1_200 < deadline) {
      // Server rejected TP spawn at this cell (e.g. town seam or radius-3 wall/monster collision);
      // step caster onto an open walkable Blood Moor cell and retry.
      const clearPt = findNearbyWalkablePoint(
        casterView,
        caster.world.self.x,
        caster.world.self.y,
        5,
        10,
      )
      await runAlongPath(caster.adapter!, caster.world, casterView, clearPt.x, clearPt.y, {
        stopDist: 2.0,
        maxMs: 2_500,
        minClearance: 2,
      })
      await sleep(150)
    }
  }

  const obsPortals = Array.from(observer.portalObjectsById.values())
    .map((p) => `${p.id}@(${p.x},${p.y})`)
    .join(',')
  throw new Error(
    `Timed out after ${timeoutMs}ms waiting for ${label} (casterArea=${caster.world.areaId}, casterPos=${Math.round(caster.world.self.x)},${Math.round(caster.world.self.y)}, casterPortals=${caster.portalObjectsById.size}, observerArea=${observer.world.areaId}, observerPos=${Math.round(observer.world.self.x)},${Math.round(observer.world.self.y)}, observerPortals=[${obsPortals}])`,
  )
}

async function enterTownPortalReliably(
  client: LiveClient,
  view: LevelView,
  portalId: number,
  portalPos: { readonly x: number; readonly y: number },
  targetAreaId: number,
  label: string,
  timeoutMs = 15_000,
): Promise<void> {
  // UNITS_IsUnitInObjRectRange113c checks |dx|<=3, |dy|<=3 (excluding far corners) AND clear 0x0804 LOS.
  // Walk strictly adjacent (stopDist: 1.8) before sending InteractEntity.
  await runAlongPath(client.adapter!, client.world, view, portalPos.x, portalPos.y, {
    stopDist: 1.8,
    maxMs: Math.min(12_000, timeoutMs),
    minClearance: 1,
    stopWhen: () => client.world.areaId === targetAreaId,
  })

  const cardinalOffsets: ReadonlyArray<readonly [number, number]> = [
    [0, 1],
    [1, 0],
    [0, -1],
    [-1, 0],
  ]
  const deadline = Date.now() + timeoutMs
  let attempt = 0
  while (Date.now() < deadline && client.world.areaId !== targetAreaId) {
    const dist = Math.hypot(client.world.self.x - portalPos.x, client.world.self.y - portalPos.y)
    if (dist > 2.2) {
      await runAlongPath(client.adapter!, client.world, view, portalPos.x, portalPos.y, {
        stopDist: 1.4,
        maxMs: 2_500,
        minClearance: 0,
        stopWhen: () => client.world.areaId === targetAreaId,
      })
      if (client.world.areaId === targetAreaId) break
    } else if (attempt > 0 && attempt % 2 === 0) {
      // Side-step to another cardinal adjacent cell in case a campfire/post/unit blocked 0x0804 LOS.
      const [ox, oy] = cardinalOffsets[(attempt >> 1) % cardinalOffsets.length]!
      const adjX = portalPos.x + ox
      const adjY = portalPos.y + oy
      const lx = Math.round(adjX - view.subOriginX)
      const ly = Math.round(adjY - view.subOriginY)
      if (
        lx >= 0 &&
        ly >= 0 &&
        lx < view.subWidth &&
        ly < view.subHeight &&
        view.walkable[ly * view.subWidth + lx] !== 0
      ) {
        client.adapter!.send({ type: 'Move', run: true, to: { x: adjX, y: adjY } })
        await sleep(350)
      }
    }

    client.adapter!.send({ type: 'InteractEntity', targetType: 'object', targetId: portalId })
    attempt++
    const waitEnd = Math.min(deadline, Date.now() + 600)
    while (Date.now() < waitEnd && client.world.areaId !== targetAreaId) {
      await sleep(30)
    }
  }

  assertEqual(
    client.world.areaId,
    targetAreaId,
    `${label} (portalId=${portalId}, portalPos=${portalPos.x},${portalPos.y}, clientPos=${Math.round(client.world.self.x)},${Math.round(client.world.self.y)}, dist=${Math.hypot(client.world.self.x - portalPos.x, client.world.self.y - portalPos.y).toFixed(1)}, attempts=${attempt})`,
  )
}

function findGroundItemsByCode(c: LiveClient, code: string): ItemData[] {
  const out: ItemData[] = []
  for (const item of c.groundItemsById.values()) {
    if (item.code.trim() === code) {
      out.push(item)
    }
  }
  return out
}

async function registerAndSelect(
  server: RealmServerHandle,
  c: LiveClient,
  importSaveBytes?: Uint8Array,
  opts?: {
    readonly statusFlags?: number
    readonly seedPatch?: { readonly statpts?: number; readonly gold?: number; readonly strength?: number }
  },
): Promise<{
  readonly initialStrength: number
  readonly initialStatPts: number
  readonly initialGold: number
  readonly initialExp: number
}> {
  await c.flow.createAccount(c.username, 'GoldenMpPass1!')
  await c.flow.login(c.username, 'GoldenMpPass1!')
  await c.flow.enterRealm()
  await c.flow.createCharacter({ name: c.charName, classId: c.classId, expansion: true })
  if (importSaveBytes !== undefined) {
    await server.services.characters.importD2s(
      c.charName,
      patchD2sCharName(importSaveBytes, c.charName, opts?.statusFlags),
      { reason: 'admin_import' },
    )
  }
  if (opts?.seedPatch !== undefined) {
    await seedCharacterAttributes(server, c.charName, opts.seedPatch)
  }
  const exported = await server.services.characters.exportD2s(c.charName)
  const parsed = readD2sSave113c(exported.d2sBytes, TABLES)
  await c.flow.selectCharacter(c.charName)
  return {
    initialStrength: parsed.attributes.strength,
    initialStatPts: parsed.attributes.statpts,
    initialGold: parsed.attributes.gold,
    initialExp: parsed.attributes.experience,
  }
}

interface ScenarioEnv {
  readonly server: RealmServerHandle
  readonly dataDir: string
  readonly workerMode: RealmWorkerMode
  readonly heroSave: Uint8Array
  readonly mateSave: Uint8Array
  readonly socketCubeSave: Uint8Array
  readonly mapService: MapService
  readonly runTag: string
}

function captureRoomWorkers(server: RealmServerHandle, roomName: string): {
  readonly workerIds: number[]
  readonly threadIds: number[]
} {
  const room = server.listRooms().find((r) => r.name === roomName)
  if (room === undefined) {
    return { workerIds: [], threadIds: [] }
  }
  return {
    workerIds: [room.workerId],
    threadIds: [room.threadId],
  }
}

// ── E2E-1 ────────────────────────────────────────────────────────────────────
async function runE2e1PartyTpSharedXp(env: ScenarioEnv): Promise<MpGoldenScenarioSummary> {
  const startedAt = Date.now()
  const { server, dataDir, workerMode, heroSave, mapService, runTag } = env
  const roomName = `MpParty${runTag}`
  const p1 = createLiveClient(server.url, `e1a${runTag}`, `MpOneH${runTag}`, 1)
  const p2 = createLiveClient(server.url, `e1b${runTag}`, `MpOneA${runTag}`, 3)
  // P1 is Lv25 Sorceress (tbk + Lv14 Fire Ball); P2 is a fresh Lv1 Paladin so under exact 1.13c
  // 2P party XP math (0x6FCFE8F0, nTotalLevel=26), EVERY Blood Moor Normal monster (fallen1,
  // quillrat1, and zombie1) grants >= +1 XP to BOTH P1 and P2 on the very first kill.
  const init1 = await registerAndSelect(server, p1, heroSave)
  const init2 = await registerAndSelect(server, p2)

  try {
    await p1.flow.createGame({ name: roomName, difficulty: 0, maxPlayers: 8 })
    attachEventTracker(p1, await p1.flow.joinGame(roomName), mapService)
    attachEventTracker(p2, await p2.flow.joinGame(roomName))

    await waitUntil(
      () =>
        !p1.world.loading &&
        !p2.world.loading &&
        p1.selfId > 0 &&
        p1.world.self.x > 0 &&
        p2.selfId > 0 &&
        p2.world.self.x > 0 &&
        p1.world.areaId === 1 &&
        p2.world.areaId === 1 &&
        findInventoryItemsByCode(p1, 'tbk').length > 0,
      12_000,
      25,
      'E2E-1 both assigned in Rogue Encampment with tbk',
    )

    const roomMeta = captureRoomWorkers(server, roomName)
    if (workerMode === 'thread') {
      assert(roomMeta.threadIds.length > 0 && roomMeta.threadIds[0]! > 0, 'E2E-1 threadId > 0')
    }

    assertEqual(p1.world.self.experience, init1.initialExp, 'E2E-1 P1 live initial XP')
    assertEqual(p2.world.self.experience, init2.initialExp, 'E2E-1 P2 live initial XP')

    // 1. Cancel party invite (0x5E 0x06 -> 0x8B state 2 -> 0x5E 0x07 -> invite cleared & not in party)
    p1.adapter!.send({ type: 'PartyAction', action: 0x06, targetPlayerId: p2.selfId })
    await waitUntil(
      () => p2.partyRelations.get(p1.selfId) === 2,
      6_000,
      25,
      `E2E-1 P2 observes 0x8B invite state=2 (got ${String(p2.partyRelations.get(p1.selfId))})`,
    )
    p1.adapter!.send({ type: 'PartyAction', action: 0x07, targetPlayerId: p2.selfId })
    await waitUntil(
      () => p2.partyRelations.get(p1.selfId) === 0,
      6_000,
      25,
      `E2E-1 P2 observes 0x8B cancel state=0 (got ${String(p2.partyRelations.get(p1.selfId))})`,
    )
    const p1PartyAfterCancel = p1.partyIdsSeen.get(p1.selfId) ?? 0xffff
    const p2PartyAfterCancel = p2.partyIdsSeen.get(p2.selfId) ?? 0xffff
    assertEqual(p1PartyAfterCancel, 0xffff, 'E2E-1 P1 not in party after cancel invite')
    assertEqual(p2PartyAfterCancel, 0xffff, 'E2E-1 P2 not in party after cancel invite')

    // 2. Re-invite + Accept (0x8D)
    p1.adapter!.send({ type: 'PartyAction', action: 0x06, targetPlayerId: p2.selfId })
    await waitUntil(() => p2.partyRelations.get(p1.selfId) === 2, 6_000, 25, 'E2E-1 re-invite state=2')
    p2.adapter!.send({ type: 'PartyAction', action: 0x08, targetPlayerId: p1.selfId })
    await waitUntil(
      () => {
        const pid1 = p1.partyIdsSeen.get(p1.selfId)
        const pid2 = p1.partyIdsSeen.get(p2.selfId)
        const pid2Self = p2.partyIdsSeen.get(p2.selfId)
        return pid1 !== undefined && pid1 !== 0xffff && pid1 === pid2 && pid1 === pid2Self
      },
      6_000,
      25,
      'E2E-1 mutual partyId via 0x8D',
    )

    const view1 = mapService.getLevelView(1, 'all', true)
    const view2 = mapService.getLevelView(2, 'all', true)
    const townToMoor = stitchWalkGrids(view1, view2)

    // 3. RunToTarget (0x10): move P2 slightly away on walkable town ground, then P1 -> RunToTarget(P2)
    const offsetPt = findNearbyWalkablePoint(view1, p1.world.self.x, p1.world.self.y, 8, 14)
    p2.adapter!.send({ type: 'Move', run: true, to: offsetPt })
    await sleep(350)
    p1.adapter!.send({ type: 'RunToTarget', unitKind: 'player', unitId: p2.selfId })
    await waitUntil(
      () => p2.rawOpcodes.has(0x10) || p1.rawOpcodes.has(0x10),
      6_000,
      25,
      'E2E-1 S2C 0x10 PlayerMoveToTarget received',
    )

    // 4. Stitched Act 1 BFS walk for P1 out Rogue Encampment (Area 1) -> Blood Moor (Area 2)
    const moorGoal = findBloodMoorEntryGoal(
      townToMoor,
      view1,
      view2,
      p1.world.self.x,
      p1.world.self.y,
    )
    await runAlongPath(p1.adapter!, p1.world, townToMoor, moorGoal.x, moorGoal.y, {
      stopDist: 4.0,
      maxMs: 45_000,
      minClearance: 3,
      stopWhen: () => isClearlyInBloodMoor(view1, view2, p1.world, 12),
    })
    assertEqual(
      p1.world.areaId,
      2,
      `E2E-1 P1 arrived in Blood Moor (pos=${p1.world.self.x},${p1.world.self.y})`,
    )
    await sleep(150)

    // 5. Shared Town Portal (tbk -> Object 59 -> P2 InteractEntity object -> P2 arrives in Area 2)
    const townPortal = await openTownPortalReliably(
      p1,
      p2,
      view2,
      view1,
      'E2E-1 P2 observes Object 59 Town Portal in Area 1',
      12_000,
    )
    const townPortalId = townPortal.id
    const townPortalPos = { x: townPortal.x, y: townPortal.y }
    assert(townPortalId > 0, 'E2E-1 townPortalId > 0')

    await enterTownPortalReliably(
      p2,
      view1,
      townPortalId,
      townPortalPos,
      2,
      'E2E-1 P2 arrived in Area 2 via P1 shared Town Portal',
      15_000,
    )

    // 6. Blood Moor kills with shared party XP (BOTH P1 & P2 gain live XP)
    p1.adapter!.send({ type: 'SelectSkill', hand: 'right', skill: SKILL_FIRE_BALL })
    await sleep(100)

    const skippedMonsters = new Set<number>()
    let kills = 0
    const huntDeadline = Date.now() + 60_000

    const findNearestBloodMoorMonster = () =>
      findNearestHostileInView([p1.world, p2.world], p1.world.self.x, p1.world.self.y, view2, skippedMonsters)

    // Precompute room-stride walkable probe points across Blood Moor in case the nearest pack spawned further out.
    const probes: Array<{ readonly wx: number; readonly wy: number; readonly dist: number }> = []
    for (let py = 18; py < view2.subHeight - 18; py += 36) {
      for (let px = 18; px < view2.subWidth - 18; px += 36) {
        if (view2.walkable[py * view2.subWidth + px] !== 0) {
          const wx = view2.subOriginX + px
          const wy = view2.subOriginY + py
          probes.push({ wx, wy, dist: Math.hypot(wx - p1.world.self.x, wy - p1.world.self.y) })
        }
      }
    }
    probes.sort((a, b) => a.dist - b.dist)
    let probeIdx = 0

    while (
      Date.now() < huntDeadline &&
      (p1.world.self.experience <= init1.initialExp || p2.world.self.experience <= init2.initialExp)
    ) {
      let mon = findNearestBloodMoorMonster()
      if (mon === undefined && probeIdx < probes.length) {
        const probe = probes[probeIdx++]!
        await Promise.all([
          runAlongPath(p1.adapter!, p1.world, view2, probe.wx, probe.wy, {
            stopDist: 8,
            maxMs: 4_500,
            minClearance: 1,
            stopWhen: () => findNearestBloodMoorMonster() !== undefined,
          }),
          runAlongPath(p2.adapter!, p2.world, view2, probe.wx, probe.wy, {
            stopDist: 18,
            maxMs: 4_500,
            minClearance: 1,
            stopWhen: () => findNearestBloodMoorMonster() !== undefined,
          }),
        ])
        mon = findNearestBloodMoorMonster()
      }
      if (mon === undefined) {
        await sleep(100)
        continue
      }

      // Approach target first, keeping Lv1 P2 safely inside the 80-subtile party XP share radius
      // (<= 45 subtiles) without dragging P2 into melee range of the pack.
      const initDist = Math.hypot(mon.x - p1.world.self.x, mon.y - p1.world.self.y)
      if (initDist > 11 || !hasWorldLineOfSight(view2, p1.world.self.x, p1.world.self.y, mon.x, mon.y, 0)) {
        const approachTasks: Array<Promise<unknown>> = [
          runAlongPath(p1.adapter!, p1.world, view2, mon.x, mon.y, {
            stopDist: 7,
            maxMs: 6_000,
            minClearance: 1,
            stopWhen: () => {
              const cur = p1.world.getUnit('monster', mon!.id)
              if (cur === undefined || cur.dead) return true
              return (
                Math.hypot(cur.x - p1.world.self.x, cur.y - p1.world.self.y) <= 10 &&
                hasWorldLineOfSight(view2, p1.world.self.x, p1.world.self.y, cur.x, cur.y, 0)
              )
            },
          }),
        ]
        if (Math.hypot(p2.world.self.x - mon.x, p2.world.self.y - mon.y) > 45) {
          approachTasks.push(
            runAlongPath(p2.adapter!, p2.world, view2, p1.world.self.x, p1.world.self.y, {
              stopDist: 18,
              maxMs: 6_000,
              minClearance: 1,
            }),
          )
        }
        await Promise.all(approachTasks)
      }

      // Ensure P2 is well within the 80-subtile party XP share radius before landing the killing blow.
      if (Math.hypot(p2.world.self.x - mon.x, p2.world.self.y - mon.y) > 45) {
        await runAlongPath(p2.adapter!, p2.world, view2, p1.world.self.x, p1.world.self.y, {
          stopDist: 16,
          maxMs: 3_500,
          minClearance: 1,
        })
      }

      const monId = mon.id
      const fightEnd = Date.now() + 2_600
      let died = false
      while (Date.now() < fightEnd) {
        const live = p1.world.getUnit('monster', monId) ?? p2.world.getUnit('monster', monId)
        if (live === undefined || live.dead) {
          died = true
          kills++
          await sleep(160)
          break
        }
        const dist = Math.hypot(live.x - p1.world.self.x, live.y - p1.world.self.y)
        const clearLos = hasWorldLineOfSight(view2, p1.world.self.x, p1.world.self.y, live.x, live.y, 0)
        if (dist > 11 || !clearLos) {
          await runAlongPath(p1.adapter!, p1.world, view2, live.x, live.y, {
            stopDist: 4,
            maxMs: 1_200,
            minClearance: 1,
            stopWhen: () => {
              const cur = p1.world.getUnit('monster', monId)
              if (cur === undefined || cur.dead) return true
              return (
                Math.hypot(cur.x - p1.world.self.x, cur.y - p1.world.self.y) <= 10 &&
                hasWorldLineOfSight(view2, p1.world.self.x, p1.world.self.y, cur.x, cur.y, 0)
              )
            },
          })
        } else {
          p1.adapter!.send({
            type: 'SkillAt',
            hand: 'right',
            at: { x: Math.round(live.x), y: Math.round(live.y) },
            hold: false,
          })
          await sleep(220)
        }
      }
      if (!died) {
        skippedMonsters.add(monId)
      }
    }

    // Drain briefly for any trailing XP packets before C2S 0x69 leave.
    await sleep(350)

    assert(
      p1.world.self.experience > init1.initialExp,
      `E2E-1 P1 live XP increased (${init1.initialExp} -> ${p1.world.self.experience}, kills=${kills})`,
    )
    assert(
      p2.world.self.experience > init2.initialExp,
      `E2E-1 P2 live shared party XP increased (${init2.initialExp} -> ${p2.world.self.experience}, kills=${kills})`,
    )
    assert(p1.expPacketCount > 0, 'E2E-1 P1 received live XP packet')
    assert(p2.expPacketCount > 0, 'E2E-1 P2 received live XP packet')

    const liveXp1 = p1.world.self.experience
    const liveXp2 = p2.world.self.experience

    // 7. Clean C2S 0x69 leave + disk .d2s checksum & XP growth verification
    await p2.flow.leaveToLobby()
    await waitUntil(() => p1.leaveIdsSeen.includes(p2.selfId), 6_000, 25, 'E2E-1 P1 sees 0x5C')
    await p1.flow.leaveToLobby()
    await waitUntil(
      () => server.listRooms().length === 0 && listLockFilesOnDisk(dataDir).length === 0,
      8_000,
      30,
      'E2E-1 room reclaimed and locks released',
    )

    assertEqual(p1.adapter!.stats.protocolErrors, 0, 'E2E-1 P1 protocolErrors')
    assertEqual(p2.adapter!.stats.protocolErrors, 0, 'E2E-1 P2 protocolErrors')

    const p1Bytes = new Uint8Array(readFileSync(join(dataDir, 'chars', `${p1.charName.toLowerCase()}.d2s`)))
    const p2Bytes = new Uint8Array(readFileSync(join(dataDir, 'chars', `${p2.charName.toLowerCase()}.d2s`)))
    assert(verifyD2sChecksum(p1Bytes), 'E2E-1 P1 persisted .d2s checksum valid')
    assert(verifyD2sChecksum(p2Bytes), 'E2E-1 P2 persisted .d2s checksum valid')
    const savedP1 = readD2sSave113c(p1Bytes, TABLES)
    const savedP2 = readD2sSave113c(p2Bytes, TABLES)
    assert(
      savedP1.attributes.experience > init1.initialExp,
      `E2E-1 savedP1 XP grew (${init1.initialExp} -> ${savedP1.attributes.experience})`,
    )
    assert(
      savedP2.attributes.experience > init2.initialExp,
      `E2E-1 savedP2 XP grew (${init2.initialExp} -> ${savedP2.attributes.experience})`,
    )

    return {
      scenarioId: 'e2e-1',
      passed: true,
      durationMs: Date.now() - startedAt,
      workerMode,
      roomWorkerIds: roomMeta.workerIds,
      roomThreadIds: roomMeta.threadIds,
      details: {
        kills,
        p1XpGain: savedP1.attributes.experience - init1.initialExp,
        p2XpGain: savedP2.attributes.experience - init2.initialExp,
        liveXp1,
        liveXp2,
        townPortalId,
      },
    }
  } finally {
    await Promise.all([p1.flow.close().catch(() => {}), p2.flow.close().catch(() => {})])
  }
}

// ── E2E-2 ────────────────────────────────────────────────────────────────────
async function runE2e2SocketedTradeAndRollback(env: ScenarioEnv): Promise<MpGoldenScenarioSummary> {
  const startedAt = Date.now()
  const { server, dataDir, workerMode, mateSave, socketCubeSave, runTag } = env
  const roomName = `MpTrade${runTag}`
  const p1 = createLiveClient(server.url, `e2a${runTag}`, `MpTrdA${runTag}`, 1)
  const p2 = createLiveClient(server.url, `e2b${runTag}`, `MpTrdB${runTag}`, 3)
  const init1 = await registerAndSelect(server, p1, socketCubeSave, { statusFlags: 0x20 })
  const init2 = await registerAndSelect(server, p2, mateSave)

  const p1InitialSave = readD2sSave113c(
    new Uint8Array(readFileSync(join(dataDir, 'chars', `${p1.charName.toLowerCase()}.d2s`))),
    TABLES,
  )
  const p1InitQuiCount = p1InitialSave.items.filter((i) => i.code.trim() === 'qui').length
  const p1InitR01Count = p1InitialSave.items.filter((i) => i.code.trim() === 'r01').length
  assert(p1InitQuiCount >= 2, `E2E-2 P1 fixture has >=2 qui (got ${p1InitQuiCount})`)
  assert(p1InitR01Count >= 2, `E2E-2 P1 fixture has >=2 r01 (got ${p1InitR01Count})`)

  try {
    await p1.flow.createGame({ name: roomName, difficulty: 0, maxPlayers: 8 })
    attachEventTracker(p1, await p1.flow.joinGame(roomName))
    attachEventTracker(p2, await p2.flow.joinGame(roomName))

    await waitUntil(
      () =>
        p1.selfId > 0 &&
        p2.selfId > 0 &&
        findInventoryItemsByCode(p1, 'qui').some((it) => (it.totalSockets ?? 0) >= 2) &&
        findInventoryItemsByCode(p1, 'r01').length >= 1 &&
        findInventoryItemsByCode(p1, 'r05').length >= 1 &&
        findInventoryItemsByCode(p2, 'r02').length >= 1,
      10_000,
      25,
      'E2E-2 both joined with 2os qui, r01, r05, and r02 tracked by unitId',
    )

    const roomMeta = captureRoomWorkers(server, roomName)
    if (workerMode === 'thread') {
      assert(roomMeta.threadIds.length > 0 && roomMeta.threadIds[0]! > 0, 'E2E-2 threadId > 0')
    }

    // Track items strictly by unitId + totalSockets (never collide duplicate qui/r01 codes!)
    const p1QuiItems = findInventoryItemsByCode(p1, 'qui')
    const qui2os = p1QuiItems.find((it) => (it.totalSockets ?? 0) >= 2)
    const qui0os = p1QuiItems.find((it) => it.id !== qui2os?.id && (it.totalSockets ?? 0) === 0)
    assert(qui2os !== undefined, 'E2E-2 found 2os qui by unitId+totalSockets')
    assert(qui0os !== undefined, 'E2E-2 found distinct 0os qui by unitId')
    const r01ToSocket = findInventoryItemsByCode(p1, 'r01')[0]!
    const r05ForTrade2 = findInventoryItemsByCode(p1, 'r05')[0]!
    const p2Rune = findInventoryItemsByCode(p2, 'r02')[0]!

    // 1. Socket r01 into 2os qui via SocketItem (C2S 0x28) BEFORE trade
    p1.adapter!.send({ type: 'ItemToCursor', itemId: r01ToSocket.id })
    await waitUntil(
      () =>
        p1.world.containers.cursor?.id === r01ToSocket.id ||
        p1.decodedItemsById.get(r01ToSocket.id)?.container === 'cursor',
      6_000,
      25,
      'E2E-2 r01 lifted to cursor',
    )
    p1.adapter!.send({ type: 'SocketItem', itemId: r01ToSocket.id, targetItemId: qui2os.id })
    await waitUntil(
      () => {
        const curQui = p1.decodedItemsById.get(qui2os.id)
        const curRune = p1.decodedItemsById.get(r01ToSocket.id)
        const cursorCleared = p1.world.containers.cursor === null
        const socketedConfirmed =
          (curQui !== undefined && ((curQui.socketedChildCount ?? 0) >= 1 || (curQui.usedSockets ?? 0) >= 1)) ||
          curRune?.inSocket === true ||
          curRune?.container === 'socket'
        return cursorCleared && socketedConfirmed
      },
      6_000,
      25,
      'E2E-2 r01 socketed into 2os qui',
    )

    // 2. Trade #1 (committed): socketed qui2os(r01) + 250g <-> r02 + 100g
    p1.adapter!.send({ type: 'InteractEntity', targetType: 'player', targetId: p2.selfId })
    await waitUntil(() => p2.tradeActions.includes(0x01), 6_000, 25, 'E2E-2 trade #1 invite 0x77 0x01')
    p2.adapter!.send({ type: 'ClickButton', buttonId: 0x03, amount: 0 })
    await waitUntil(
      () => p1.tradeActions.includes(0x06) && p2.tradeActions.includes(0x06),
      6_000,
      25,
      'E2E-2 trade #1 open 0x77 0x06',
    )

    p1.adapter!.send({ type: 'ItemToCursor', itemId: qui2os.id })
    p2.adapter!.send({ type: 'ItemToCursor', itemId: p2Rune.id })
    await waitUntil(
      () =>
        (p1.world.containers.cursor?.id === qui2os.id ||
          p1.decodedItemsById.get(qui2os.id)?.container === 'cursor') &&
        (p2.world.containers.cursor?.id === p2Rune.id ||
          p2.decodedItemsById.get(p2Rune.id)?.container === 'cursor'),
      6_000,
      25,
      'E2E-2 trade #1 items lifted to cursor',
    )

    p1.adapter!.send({ type: 'ItemPlace', itemId: qui2os.id, x: 0, y: 0, buffer: 2 })
    p2.adapter!.send({ type: 'ItemPlace', itemId: p2Rune.id, x: 0, y: 0, buffer: 2 })
    await sleep(200)
    p1.adapter!.send({ type: 'Trade', action: 0x08, gold: 250 })
    p2.adapter!.send({ type: 'Trade', action: 0x08, gold: 100 })
    await sleep(300)

    for (
      let attempt = 0;
      attempt < 12 && !(p1.tradeActions.includes(0x0d) && p2.tradeActions.includes(0x0d));
      attempt++
    ) {
      p1.adapter!.send({ type: 'Trade', action: 0x04, gold: 0 })
      await sleep(140)
      p2.adapter!.send({ type: 'Trade', action: 0x04, gold: 0 })
      await sleep(250)
    }
    await waitUntil(
      () => p1.tradeActions.includes(0x0d) && p2.tradeActions.includes(0x0d),
      6_000,
      25,
      `E2E-2 trade #1 commit 0x77 0x0d (p1=${JSON.stringify(p1.tradeActions)}, p2=${JSON.stringify(p2.tradeActions)})`,
    )

    // 3. Trade #2 (aborted mid-trade via abrupt ws.terminate() -> rollback 0x77 0x0c + 0x5C)
    const openCountBefore = p1.tradeActions.filter((a) => a === 0x06).length
    const inviteCountBefore = p2.tradeActions.filter((a) => a === 0x01).length
    for (
      let attempt = 0;
      attempt < 30 && p2.tradeActions.filter((a) => a === 0x01).length <= inviteCountBefore;
      attempt++
    ) {
      p1.adapter!.send({ type: 'InteractEntity', targetType: 'player', targetId: p2.selfId })
      await sleep(350)
    }
    await waitUntil(
      () => p2.tradeActions.filter((a) => a === 0x01).length > inviteCountBefore,
      4_000,
      25,
      'E2E-2 trade #2 invite after cooldown',
    )
    p2.adapter!.send({ type: 'ClickButton', buttonId: 0x03, amount: 0 })
    await waitUntil(
      () => p1.tradeActions.filter((a) => a === 0x06).length > openCountBefore,
      6_000,
      25,
      'E2E-2 trade #2 open',
    )

    p1.adapter!.send({ type: 'ItemToCursor', itemId: r05ForTrade2.id })
    await waitUntil(
      () =>
        p1.world.containers.cursor?.id === r05ForTrade2.id ||
        p1.decodedItemsById.get(r05ForTrade2.id)?.container === 'cursor',
      6_000,
      25,
      'E2E-2 trade #2 r05 lifted to cursor',
    )
    p1.adapter!.send({ type: 'ItemPlace', itemId: r05ForTrade2.id, x: 0, y: 0, buffer: 2 })
    await waitUntil(
      () =>
        p1.world.containers.cursor === null &&
        p1.world.containers.tradeSelf.has(r05ForTrade2.id) &&
        Array.from(p2.world.containers.tradePartner.values()).some((it) => it.code.trim() === 'r05'),
      6_000,
      25,
      `E2E-2 trade #2 r05 escrowed in trade buffer and mirrored to partner (p1Cursor=${String(p1.world.containers.cursor?.id)}, p1TradeSelf=${JSON.stringify([...p1.world.containers.tradeSelf.keys()])}, p2TradePartner=${JSON.stringify([...p2.world.containers.tradePartner.values()].map((i) => ({ id: i.id, code: i.code })))})`,
    )
    p1.adapter!.send({ type: 'Trade', action: 0x08, gold: 500 })
    p2.adapter!.send({ type: 'Trade', action: 0x08, gold: 200 })
    await waitUntil(
      () =>
        p1.world.trade.selfGold === 500 &&
        p1.world.trade.partnerGold === 200 &&
        p2.world.trade.selfGold === 200 &&
        p2.world.trade.partnerGold === 500,
      6_000,
      25,
      `E2E-2 trade #2 gold escrow synced on both peers (p1=${p1.world.trade.selfGold}/${p1.world.trade.partnerGold}, p2=${p2.world.trade.selfGold}/${p2.world.trade.partnerGold})`,
    )

    // Abrupt WS disconnect on P2 mid-trade!
    p2.activeWs!.terminate()

    await waitUntil(
      () => p1.tradeActions.includes(0x0c) && p1.leaveIdsSeen.includes(p2.selfId),
      8_000,
      25,
      'E2E-2 P1 rollback 0x77 0x0c + 0x5C',
    )

    await p1.flow.leaveToLobby()
    await waitUntil(
      () => server.listRooms().length === 0 && listLockFilesOnDisk(dataDir).length === 0,
      8_000,
      30,
      'E2E-2 locks released',
    )

    // 4. Verify disk .d2s conservation & socketed qui(r01) ownership transfer
    const p1Bytes = new Uint8Array(readFileSync(join(dataDir, 'chars', `${p1.charName.toLowerCase()}.d2s`)))
    const p2Bytes = new Uint8Array(readFileSync(join(dataDir, 'chars', `${p2.charName.toLowerCase()}.d2s`)))
    assert(verifyD2sChecksum(p1Bytes), 'E2E-2 P1 .d2s checksum valid')
    assert(verifyD2sChecksum(p2Bytes), 'E2E-2 P2 .d2s checksum valid')
    const p1Saved = readD2sSave113c(p1Bytes, TABLES)
    const p2Saved = readD2sSave113c(p2Bytes, TABLES)

    const expectedP1Gold = init1.initialGold - 250 + 100
    const expectedP2Gold = init2.initialGold - 100 + 250
    assertEqual(p1Saved.attributes.gold, expectedP1Gold, 'E2E-2 P1 gold conservation')
    assertEqual(p2Saved.attributes.gold, expectedP2Gold, 'E2E-2 P2 gold conservation')
    assertEqual(
      p1Saved.attributes.gold + p2Saved.attributes.gold,
      init1.initialGold + init2.initialGold,
      'E2E-2 total gold conservation',
    )

    // P2 owns the traded 2os qui containing socketed r01, and no longer owns r02
    const p2QuiItems = p2Saved.items.filter((i) => i.code.trim() === 'qui')
    assertEqual(p2QuiItems.length, 1, 'E2E-2 P2 owns exactly 1 traded qui')
    const tradedQui = p2QuiItems[0]!
    const tradedChildren = tradedQui.socketedItems ?? []
    assert(
      tradedChildren.some((child) => child.code.trim() === 'r01'),
      `E2E-2 P2 traded qui contains socketed r01 (got ${JSON.stringify(tradedChildren.map((c) => c.code))})`,
    )
    assertEqual(
      p2Saved.items.filter((i) => i.code.trim() === 'r02').length,
      0,
      'E2E-2 P2 no longer owns r02',
    )

    // P1 owns r02, still owns rolled-back r05, lost 1 qui (only 0os qui remains), lost 1 r01
    assertEqual(p1Saved.items.filter((i) => i.code.trim() === 'r02').length, 1, 'E2E-2 P1 received r02')
    assertEqual(p1Saved.items.filter((i) => i.code.trim() === 'r05').length, 1, 'E2E-2 P1 kept rolled-back r05')
    const p1SavedQui = p1Saved.items.filter((i) => i.code.trim() === 'qui')
    assertEqual(p1SavedQui.length, p1InitQuiCount - 1, 'E2E-2 P1 qui count decreased by 1')
    assert(
      p1SavedQui.every((q) => (q.totalSockets ?? 0) === 0 && (q.socketedItems?.length ?? 0) === 0),
      'E2E-2 P1 retains only unsocketed 0os qui (does NOT own socketed qui)',
    )
    const p1SavedR01TopLevel = p1Saved.items.filter((i) => i.code.trim() === 'r01').length
    assertEqual(p1SavedR01TopLevel, p1InitR01Count - 1, 'E2E-2 P1 r01 count decreased by 1')

    return {
      scenarioId: 'e2e-2',
      passed: true,
      durationMs: Date.now() - startedAt,
      workerMode,
      roomWorkerIds: roomMeta.workerIds,
      roomThreadIds: roomMeta.threadIds,
      details: {
        p1Gold: p1Saved.attributes.gold,
        p2Gold: p2Saved.attributes.gold,
        p2TradedQuiSockets: tradedQui.totalSockets,
        p2SocketedCodes: tradedChildren.map((c) => c.code.trim()),
      },
    }
  } finally {
    await Promise.all([p1.flow.close().catch(() => {}), p2.flow.close().catch(() => {})])
  }
}

// ── E2E-3 ────────────────────────────────────────────────────────────────────
async function runE2e3HostilePvpEarRespawnCooldown(
  env: ScenarioEnv,
): Promise<MpGoldenScenarioSummary> {
  const startedAt = Date.now()
  const { server, dataDir, workerMode, heroSave, mateSave, mapService, runTag } = env
  const roomName = `MpPvp${runTag}`
  const p1 = createLiveClient(server.url, `e3a${runTag}`, `MpPvpA${runTag}`, 1)
  const p2 = createLiveClient(server.url, `e3b${runTag}`, `MpPvpB${runTag}`, 3)
  await registerAndSelect(server, p1, heroSave)
  const init2 = await registerAndSelect(server, p2, mateSave)
  const p2InitXp = init2.initialExp

  try {
    await p1.flow.createGame({ name: roomName, difficulty: 0, maxPlayers: 8 })
    attachEventTracker(p1, await p1.flow.joinGame(roomName), mapService)
    attachEventTracker(p2, await p2.flow.joinGame(roomName))

    await waitUntil(
      () =>
        !p1.world.loading &&
        !p2.world.loading &&
        p1.selfId > 0 &&
        p2.selfId > 0 &&
        p1.world.self.x > 0 &&
        p2.world.self.x > 0 &&
        p2.world.self.maxLife > 0 &&
        findInventoryItemsByCode(p1, 'tbk').length > 0,
      12_000,
      25,
      'E2E-3 both joined in town with maxLife & tbk',
    )

    const roomMeta = captureRoomWorkers(server, roomName)
    if (workerMode === 'thread') {
      assert(roomMeta.threadIds.length > 0 && roomMeta.threadIds[0]! > 0, 'E2E-3 threadId > 0')
    }

    assertEqual(p2.world.self.experience, p2InitXp, 'E2E-3 P2 initial live XP')
    const p2MaxLife = p2.world.self.maxLife

    const view1 = mapService.getLevelView(1, 'all', true)
    const view2 = mapService.getLevelView(2, 'all', true)
    const townToMoor = stitchWalkGrids(view1, view2)

    // 0. Pre-hostile arena clear: keep P2 safely in Rogue Encampment (Area 1) while non-hostile P1
    //    walks out into Blood Moor (Area 2), clears all monsters within >= 30 subtiles of the
    //    duel arena, and TPs back to town BEFORE declaring hostility. This guarantees:
    //    (a) P1 never casts hostile AoE Fire Ball near P2 during setup, and
    //    (b) the 60s virtual-clock hostile cooldown starts cleanly right before the parallel walk out!
    const arenaAnchor = findBloodMoorEntryGoal(
      townToMoor,
      view1,
      view2,
      p1.world.self.x,
      p1.world.self.y,
    )
    await runAlongPath(p1.adapter!, p1.world, townToMoor, arenaAnchor.x, arenaAnchor.y, {
      stopDist: 4.0,
      maxMs: 45_000,
      minClearance: 3,
      stopWhen: () => isClearlyInBloodMoor(view1, view2, p1.world, 12),
    })
    assertEqual(p1.world.areaId, 2, 'E2E-3 P1 arrived in Blood Moor for pre-hostile clear')
    assertEqual(p2.world.areaId, 1, 'E2E-3 P2 remains safely in Rogue Encampment while P1 clears')

    p1.adapter!.send({ type: 'SelectSkill', hand: 'right', skill: SKILL_FIRE_BALL })
    await sleep(100)
    const clearedSpot = { x: Math.round(p1.world.self.x), y: Math.round(p1.world.self.y) }
    const duelPt = findNearbyWalkablePoint(view2, clearedSpot.x, clearedSpot.y, 5, 8)

    const clearDeadline = Date.now() + 6_000
    while (Date.now() < clearDeadline) {
      const nearbyMon = Array.from(p1.world.units.values())
        .filter(
          (u) =>
            u.unitType === 'monster' &&
            !u.isNpc &&
            !u.dead &&
            !NON_HOSTILE_A1_CLASSES.has(u.classId) &&
            (Math.hypot(u.x - clearedSpot.x, u.y - clearedSpot.y) <= 42 ||
              Math.hypot(u.x - duelPt.x, u.y - duelPt.y) <= 42),
        )
        .sort(
          (a, b) =>
            Math.hypot(a.x - p1.world.self.x, a.y - p1.world.self.y) -
            Math.hypot(b.x - p1.world.self.x, b.y - p1.world.self.y),
        )[0]
      if (nearbyMon === undefined) break
      const monDist = Math.hypot(nearbyMon.x - p1.world.self.x, nearbyMon.y - p1.world.self.y)
      if (
        monDist > 16 ||
        !hasWorldLineOfSight(view2, p1.world.self.x, p1.world.self.y, nearbyMon.x, nearbyMon.y, 0)
      ) {
        await runAlongPath(p1.adapter!, p1.world, view2, nearbyMon.x, nearbyMon.y, {
          stopDist: 10,
          maxMs: 1_500,
          minClearance: 1,
          stopWhen: () => {
            const cur = p1.world.getUnit('monster', nearbyMon.id)
            return (
              cur === undefined ||
              cur.dead ||
              (Math.hypot(cur.x - p1.world.self.x, cur.y - p1.world.self.y) <= 14 &&
                hasWorldLineOfSight(view2, p1.world.self.x, p1.world.self.y, cur.x, cur.y, 0))
            )
          },
        })
      } else {
        p1.adapter!.send({
          type: 'SkillAt',
          hand: 'right',
          at: { x: Math.round(nearbyMon.x), y: Math.round(nearbyMon.y) },
          hold: false,
        })
        await sleep(220)
      }
    }

    // P1 takes a pre-hostile Town Portal back to Rogue Encampment (Area 1) to declare hostility
    const prePortal = await openTownPortalReliably(
      p1,
      p1,
      view2,
      view2,
      'E2E-3 P1 pre-hostile TP spawned in Blood Moor',
      10_000,
    )
    await enterTownPortalReliably(
      p1,
      view2,
      prePortal.id,
      { x: prePortal.x, y: prePortal.y },
      1,
      'E2E-3 P1 returned to Rogue Encampment to declare hostility',
      10_000,
    )

    // 1. P1 declares hostility on P2 in town -> verify S2C 0x8C (& 0x08) & S2C 0x5A hostile event
    const hostileDeclaredAtMs = Date.now()
    p1.adapter!.send({ type: 'Hostile', targetPlayerId: p2.selfId, hostile: true })
    await waitUntil(
      () =>
        ((p1.outgoingHostileByPeer.get(p2.selfId) ?? 0) & 0x08) !== 0 &&
        ((p2.hostileFlagsByPeer.get(p1.selfId) ?? 0) & 0x08) !== 0 &&
        p1.rawOpcodes.has(0x5a) &&
        p2.rawOpcodes.has(0x5a),
      6_000,
      25,
      'E2E-3 S2C 0x8C hostile flag + S2C 0x5A hostile event',
    )

    // 2. Both P1 and P2 walk in parallel out the town gate into the pre-cleared Blood Moor duel arena
    const p1Goal = findBloodMoorEntryGoal(townToMoor, view1, view2, p1.world.self.x, p1.world.self.y)
    const p2Goal = findBloodMoorEntryGoal(townToMoor, view1, view2, p2.world.self.x, p2.world.self.y)
    await Promise.all([
      runAlongPath(p1.adapter!, p1.world, townToMoor, p1Goal.x, p1Goal.y, {
        stopDist: 4.0,
        maxMs: 45_000,
        minClearance: 3,
        stopWhen: () => isClearlyInBloodMoor(view1, view2, p1.world, 10),
      }),
      runAlongPath(p2.adapter!, p2.world, townToMoor, p2Goal.x, p2Goal.y, {
        stopDist: 4.0,
        maxMs: 45_000,
        minClearance: 3,
        stopWhen: () => isClearlyInBloodMoor(view1, view2, p2.world, 10),
      }),
    ])
    assertEqual(p1.world.areaId, 2, 'E2E-3 P1 arrived in Blood Moor')
    assertEqual(p2.world.areaId, 2, 'E2E-3 P2 arrived in Blood Moor')

    // Move P2 to a guaranteed reachable clear-LOS point 5..8 subtiles from P1 (never firing AoE during setup!)
    const liveDuelPt = findNearbyWalkablePoint(view2, p1.world.self.x, p1.world.self.y, 5, 8)
    await runAlongPath(p2.adapter!, p2.world, view2, liveDuelPt.x, liveDuelPt.y, {
      stopDist: 2.5,
      maxMs: 12_000,
      minClearance: 1,
    })

    // Ensure clear missile LOS (clearance=1) and close range (<= 9 subtiles) between P1 and P2,
    // and let both players finish coasting to a stop before firing Hit 1!
    if (
      !hasWorldLineOfSight(view2, p1.world.self.x, p1.world.self.y, p2.world.self.x, p2.world.self.y, 1) ||
      Math.hypot(p1.world.self.x - p2.world.self.x, p1.world.self.y - p2.world.self.y) > 9
    ) {
      await runAlongPath(p1.adapter!, p1.world, view2, p2.world.self.x, p2.world.self.y, {
        stopDist: 4.5,
        maxMs: 8_000,
        minClearance: 1,
        stopWhen: () =>
          Math.hypot(p1.world.self.x - p2.world.self.x, p1.world.self.y - p2.world.self.y) <= 8 &&
          hasWorldLineOfSight(view2, p1.world.self.x, p1.world.self.y, p2.world.self.x, p2.world.self.y, 1),
      })
    }
    await sleep(250)

    // If a Blood Moor monster happened to graze P2 on the walk out, top off P2 to full/settled life
    // (>= 70 and no active healing potion ticks) before measuring Fire Ball 17% PvP single-hit damage!
    if (p2.world.self.life < 70) {
      for (let potTry = 0; potTry < 3 && p2.world.self.life < p2MaxLife; potTry++) {
        const hpPot = Array.from(p2.world.containers.belt.values()).find((i) =>
          i.code.trim().startsWith('hp'),
        )
        if (hpPot === undefined) break
        p2.adapter!.send({ type: 'BeltUse', itemId: hpPot.id })
        const healDeadline = Date.now() + 4_200
        let lastLife = p2.world.self.life
        let stableSince = Date.now()
        while (Date.now() < healDeadline) {
          await sleep(100)
          if (p2.world.self.life >= p2MaxLife) break
          if (p2.world.self.life !== lastLife) {
            lastLife = p2.world.self.life
            stableSince = Date.now()
          } else if (p2.world.self.life >= 70 && Date.now() - stableSince >= 600) {
            break
          }
        }
      }
      // Wait for any active hp1 potion heal ticks to settle completely so Hit 1 delta is exact
      const settleDeadline = Date.now() + 4_200
      let prevLife = p2.world.self.life
      let stableSince = Date.now()
      while (Date.now() < settleDeadline) {
        if (p2.world.self.life >= p2MaxLife) {
          await sleep(200)
          break
        }
        await sleep(100)
        if (p2.world.self.life !== prevLife) {
          prevLife = p2.world.self.life
          stableSince = Date.now()
        } else if (Date.now() - stableSince >= 600) {
          break
        }
      }
    }

    // 3. 17% PvP Fire Ball single-hit damage check & PvP kill
    let hpBeforeFirstShot = p2.world.self.life
    let firstHitPvpDamage = 0
    let p2LifeAfterFirstHit = p2.world.self.life
    let pvpCasts = 0
    for (let shotTry = 0; shotTry < 4; shotTry++) {
      hpBeforeFirstShot = p2.world.self.life
      assert(
        hpBeforeFirstShot >= 70,
        `E2E-3 P2 at settled near-full life before PvP shot (hp=${hpBeforeFirstShot}, maxLife=${p2MaxLife})`,
      )
      p1.adapter!.send({
        type: 'SkillAt',
        hand: 'right',
        at: { x: Math.round(p2.world.self.x), y: Math.round(p2.world.self.y) },
        hold: false,
      })
      pvpCasts++
      // Wait for the in-flight Fire Ball impact, measuring the atomic single-update HP drop so a
      // stray 2-damage monster chip occurring before missile arrival cannot masquerade as Hit 1.
      const impactDeadline = Date.now() + 1_100
      let prevLife = hpBeforeFirstShot
      let bestSingleDrop = 0
      let lifeAfterBestDrop = hpBeforeFirstShot
      while (Date.now() < impactDeadline) {
        const curLife = p2.world.self.life
        if (curLife < prevLife) {
          const drop = prevLife - curLife
          if (drop > bestSingleDrop) {
            bestSingleDrop = drop
            lifeAfterBestDrop = curLife
          }
          prevLife = curLife
          if (bestSingleDrop >= 20 || curLife <= 0) break
        } else if (curLife > prevLife) {
          prevLife = curLife
        }
        await sleep(20)
      }
      if (bestSingleDrop >= 20 || lifeAfterBestDrop <= 0) {
        firstHitPvpDamage = bestSingleDrop
        p2LifeAfterFirstHit = lifeAfterBestDrop
        break
      }
      if (bestSingleDrop > firstHitPvpDamage) {
        firstHitPvpDamage = bestSingleDrop
        p2LifeAfterFirstHit = lifeAfterBestDrop
      }
      // Re-step slightly closer if a micro-obstacle or stray monster intercepted the missile
      await runAlongPath(p1.adapter!, p1.world, view2, p2.world.self.x, p2.world.self.y, {
        stopDist: 3.5,
        maxMs: 2_000,
        minClearance: 0,
      })
      await sleep(150)
    }
    assert(
      firstHitPvpDamage > 0,
      `E2E-3 P2 took Fire Ball PvP hit (hp stayed ${p2LifeAfterFirstHit}, p1=(${p1.world.self.x},${p1.world.self.y}), p2=(${p2.world.self.x},${p2.world.self.y}), dist=${Math.hypot(p1.world.self.x - p2.world.self.x, p1.world.self.y - p2.world.self.y).toFixed(1)}, casts=${pvpCasts})`,
    )
    // RealmHero Lv14 Fire Ball (#47) + 10 hard pts Fire Bolt synergy deals 289.2..339.6 raw PvE fire damage.
    // Exact 17% PvP scaling (SUNITDMG_GetPvpOrPetDamageMultiplier113c = 170/1000) yields 49..58 HP per hit
    // against 0%-fire-res RealmMate (77 max HP): strictly inside [40, 65] and non-lethal on Hit 1!
    assert(
      firstHitPvpDamage >= 40 && firstHitPvpDamage <= 65 && p2LifeAfterFirstHit > 0,
      `E2E-3 17% PvP Fire Ball penalty verified in [40, 65] (firstHit=${firstHitPvpDamage}, before=${hpBeforeFirstShot}, remaining=${p2LifeAfterFirstHit}, maxLife=${p2MaxLife})`,
    )

    // Finish PvP kill
    const killDeadline = Date.now() + 10_000
    while (
      Date.now() < killDeadline &&
      p2.world.self.life > 0 &&
      p2.world.self.mode !== PLRMODE_DEATH &&
      p2.world.self.mode !== PLRMODE_DEAD
    ) {
      p1.adapter!.send({
        type: 'SkillAt',
        hand: 'right',
        at: { x: Math.round(p2.world.self.x), y: Math.round(p2.world.self.y) },
        hold: false,
      })
      pvpCasts++
      await sleep(280)
    }
    await waitUntil(
      () =>
        p2.world.self.life === 0 ||
        p2.world.self.mode === PLRMODE_DEATH ||
        p2.world.self.mode === PLRMODE_DEAD,
      4_000,
      25,
      `E2E-3 P2 killed in PvP (life=${p2.world.self.life}, mode=${p2.world.self.mode}, casts=${pvpCasts})`,
    )

    // 4. Verify Ear drop on ground (`code.trim() === 'ear'`)
    let earItem: ItemData | undefined
    await waitUntil(
      () => {
        earItem = findGroundItemsByCode(p1, 'ear')[0] ?? findGroundItemsByCode(p2, 'ear')[0]
        return earItem !== undefined
      },
      6_000,
      25,
      'E2E-3 ear drop observed on ground after PvP kill',
    )
    assert(earItem !== undefined, 'E2E-3 ear dropped on ground')
    assertEqual(earItem.code.trim(), 'ear', 'E2E-3 ground ear code')
    assert(
      typeof earItem.earName === 'string' && earItem.earName.length > 0,
      `E2E-3 ear carries non-empty earName (got ${JSON.stringify(earItem.earName)})`,
    )
    assertEqual(earItem.earName, p2.charName, 'E2E-3 ear belongs to killed P2')

    // 5. Verify 0 XP loss on PvP death (live)
    assertEqual(p2.world.self.experience, p2InitXp, 'E2E-3 0 live XP loss on PvP death')

    // 6. Wait for animMode === 17 (PLRMODE_DEAD) -> Resurrect (0x41) -> town respawn in Area 1 with hp > 0
    await waitUntil(
      () => p2.world.self.mode === PLRMODE_DEAD,
      8_000,
      25,
      `E2E-3 P2 reached PLRMODE_DEAD (17) (current mode=${p2.world.self.mode})`,
    )
    p2.adapter!.send({ type: 'Resurrect' })
    await waitUntil(
      () => p2.world.areaId === 1 && p2.world.self.life > 0,
      8_000,
      25,
      `E2E-3 P2 respawned in Area 1 with hp > 0 (area=${p2.world.areaId}, life=${p2.world.self.life})`,
    )
    assertEqual(p2.world.self.experience, p2InitXp, 'E2E-3 0 live XP loss after Resurrect')

    // 7. Respect >= 5,000ms hostile TP cooldown, then P1 casts & takes TP back to Rogue Encampment (Area 1)
    const elapsedSinceHostile = Date.now() - hostileDeclaredAtMs
    if (elapsedSinceHostile < HOSTILE_TP_COOLDOWN_MS) {
      await sleep(HOSTILE_TP_COOLDOWN_MS - elapsedSinceHostile)
    }
    const p1Portal = await openTownPortalReliably(
      p1,
      p1,
      view2,
      view2,
      'E2E-3 P1 TP spawned in Blood Moor',
      10_000,
    )
    await enterTownPortalReliably(
      p1,
      view2,
      p1Portal.id,
      { x: p1Portal.x, y: p1Portal.y },
      1,
      'E2E-3 P1 returned to Area 1 via TP after 5s hostile cooldown',
      12_000,
    )

    // 8. Unhostile P1 -> P2 -> verify outgoing hostile bit clears -> immediate re-hostile rejected (0x5A 0x10)
    assert(
      p1.outgoingHostileByPeer.has(p2.selfId),
      `E2E-3 P1 tracks outgoing hostility against live P2 unitId=${p2.selfId}`,
    )
    p1.adapter!.send({ type: 'Hostile', targetPlayerId: p2.selfId, hostile: false })
    await waitUntil(
      () => {
        const flags = p1.outgoingHostileByPeer.get(p2.selfId)
        return flags !== undefined && (flags & 0x08) === 0
      },
      6_000,
      25,
      'E2E-3 P1 outgoing hostile bit cleared after unhostile',
    )

    const cooldownCountBefore = p1.sysMsgTypes.filter((t) => t === 0x10).length
    p1.adapter!.send({ type: 'Hostile', targetPlayerId: p2.selfId, hostile: true })
    await waitUntil(
      () => p1.sysMsgTypes.filter((t) => t === 0x10).length > cooldownCountBefore,
      6_000,
      25,
      `E2E-3 60s re-hostile cooldown rejection S2C 0x5A 0x10 (seen=${JSON.stringify(p1.sysMsgTypes)})`,
    )
    assertEqual(
      (p1.outgoingHostileByPeer.get(p2.selfId) ?? 0) & 0x08,
      0,
      'E2E-3 hostile bit remains 0 during 60s cooldown',
    )

    // 9. Clean leave + verify P2 persisted .d2s XP === p2InitXp
    await p2.flow.leaveToLobby()
    await p1.flow.leaveToLobby()
    await waitUntil(
      () => server.listRooms().length === 0 && listLockFilesOnDisk(dataDir).length === 0,
      8_000,
      30,
      'E2E-3 room reclaimed & locks released',
    )

    const p2Bytes = new Uint8Array(readFileSync(join(dataDir, 'chars', `${p2.charName.toLowerCase()}.d2s`)))
    assert(verifyD2sChecksum(p2Bytes), 'E2E-3 P2 persisted .d2s checksum valid')
    const savedP2 = readD2sSave113c(p2Bytes, TABLES)
    assertEqual(
      savedP2.attributes.experience,
      p2InitXp,
      'E2E-3 persisted P2 .d2s XP exact 0 XP loss',
    )

    return {
      scenarioId: 'e2e-3',
      passed: true,
      durationMs: Date.now() - startedAt,
      workerMode,
      roomWorkerIds: roomMeta.workerIds,
      roomThreadIds: roomMeta.threadIds,
      details: {
        firstHitPvpDamage,
        p2LifeAfterFirstHit,
        p2MaxLife,
        pvpCasts,
        earItemId: earItem.id,
        earName: earItem.earName,
        p2XpPreserved: savedP2.attributes.experience,
      },
    }
  } finally {
    await Promise.all([p1.flow.close().catch(() => {}), p2.flow.close().catch(() => {})])
  }
}

// ── E2E-4 ────────────────────────────────────────────────────────────────────
async function runE2e4LeaveSaveLockReleaseRejoin(
  env: ScenarioEnv,
): Promise<MpGoldenScenarioSummary> {
  const startedAt = Date.now()
  const { server, dataDir, workerMode, heroSave, runTag } = env
  const roomName = `MpRej${runTag}`
  const p1 = createLiveClient(server.url, `e4a${runTag}`, `MpRejH${runTag}`, 1)
  const p2 = createLiveClient(server.url, `e4b${runTag}`, `MpRejM${runTag}`, 3)
  await registerAndSelect(server, p1, heroSave)
  const seeded = await registerAndSelect(server, p2, undefined, {
    seedPatch: { statpts: 5, gold: 2500 },
  })

  let p2Rejoin: LiveClient | null = null
  try {
    await p1.flow.createGame({ name: roomName, difficulty: 0, maxPlayers: 8 })
    attachEventTracker(p1, await p1.flow.joinGame(roomName))
    attachEventTracker(p2, await p2.flow.joinGame(roomName))
    await waitUntil(
      async () => {
        const lock = await server.storage.locks.getCharLock(p2.charName)
        return p1.selfId > 0 && p1.selfX > 0 && p2.selfId > 0 && p2.selfX > 0 && lock?.state === 'ingame'
      },
      8_000,
      25,
      'E2E-4 initial join',
    )
    await sleep(200)

    const roomMeta = captureRoomWorkers(server, roomName)
    if (workerMode === 'thread') {
      assert(roomMeta.threadIds.length > 0 && roomMeta.threadIds[0]! > 0, 'E2E-4 threadId > 0')
    }

    const firstP2UnitId = p2.selfId
    p2.adapter!.send({ type: 'AddStatPoint', statId: 0, count: 1 })
    await waitUntil(
      () => p2.selfStatPts === 4,
      6_000,
      25,
      `E2E-4 P2 statPt ack (got selfStatPts=${String(p2.selfStatPts)})`,
    )
    p2.adapter!.send({ type: 'DropGold', unitId: p2.selfId, amount: 10 })
    await waitUntil(() => p2.selfGold === 2490, 6_000, 25, 'E2E-4 P2 gold=2490 ack')

    await p2.flow.leaveToLobby()
    await waitUntil(() => p1.leaveIdsSeen.includes(firstP2UnitId), 6_000, 25, 'E2E-4 P1 sees 0x5C')
    await waitUntil(
      async () => (await server.storage.locks.getCharLock(p2.charName)) === null,
      6_000,
      25,
      'E2E-4 P2 lock released while P1 still in room',
    )

    const savedMidBytes = new Uint8Array(
      readFileSync(join(dataDir, 'chars', `${p2.charName.toLowerCase()}.d2s`)),
    )
    assert(verifyD2sChecksum(savedMidBytes), 'E2E-4 mid-game .d2s checksum valid')
    const savedMid = readD2sSave113c(savedMidBytes, TABLES)
    assertEqual(savedMid.attributes.strength, seeded.initialStrength + 1, 'E2E-4 persisted str+1')
    assertEqual(savedMid.attributes.gold, 2490, 'E2E-4 persisted gold=2490')

    // Rejoin EXACT SAME live room!
    p2Rejoin = createLiveClient(server.url, `e4b${runTag}`, p2.charName, 3)
    await p2Rejoin.flow.login(`e4b${runTag}`, 'GoldenMpPass1!')
    await p2Rejoin.flow.enterRealm()
    await p2Rejoin.flow.selectCharacter(p2.charName)
    attachEventTracker(p2Rejoin, await p2Rejoin.flow.joinGame(roomName))
    await waitUntil(
      () => p2Rejoin!.selfId > 0 && p2Rejoin!.selfGold !== null,
      8_000,
      25,
      'E2E-4 P2 rejoined same room',
    )
    assertEqual(p2Rejoin.selfGold, 2490, 'E2E-4 P2 rejoined live gold=2490')
    await waitUntil(
      () => server.listRooms().find((r) => r.name === roomName)?.playerCount === 2,
      6_000,
      25,
      'E2E-4 room playerCount back to 2',
    )

    await p2Rejoin.flow.leaveToLobby()
    await p1.flow.leaveToLobby()
    await waitUntil(
      () => server.listRooms().length === 0 && listLockFilesOnDisk(dataDir).length === 0,
      8_000,
      25,
      'E2E-4 all locks released',
    )

    return {
      scenarioId: 'e2e-4',
      passed: true,
      durationMs: Date.now() - startedAt,
      workerMode,
      roomWorkerIds: roomMeta.workerIds,
      roomThreadIds: roomMeta.threadIds,
      details: {
        persistedStrength: savedMid.attributes.strength,
        persistedGold: savedMid.attributes.gold,
        rejoinedGold: p2Rejoin.selfGold,
      },
    }
  } finally {
    await Promise.all([
      p1.flow.close().catch(() => {}),
      p2.flow.close().catch(() => {}),
      p2Rejoin !== null ? p2Rejoin.flow.close().catch(() => {}) : Promise.resolve(),
    ])
  }
}

// ── E2E-5 ────────────────────────────────────────────────────────────────────
async function runE2e5LootContentionAndChat(env: ScenarioEnv): Promise<MpGoldenScenarioSummary> {
  const startedAt = Date.now()
  const { server, dataDir, workerMode, heroSave, runTag } = env
  const roomName = `MpLoot${runTag}`
  const specs: ReadonlyArray<readonly [string, string, CharClassId]> = [
    [`e5a${runTag}`, `MpLtD${runTag}`, 1],
    [`e5b${runTag}`, `MpLtA${runTag}`, 3],
    [`e5c${runTag}`, `MpLtB${runTag}`, 4],
    [`e5d${runTag}`, `MpLtC${runTag}`, 2],
  ]
  const clients = specs.map(([u, n, cls]) => createLiveClient(server.url, u, n, cls))
  await registerAndSelect(server, clients[0]!, heroSave)
  for (let i = 1; i < clients.length; i++) {
    await registerAndSelect(server, clients[i]!)
  }

  try {
    await clients[0]!.flow.createGame({ name: roomName, difficulty: 0, maxPlayers: 8 })
    for (const c of clients) {
      attachEventTracker(c, await c.flow.joinGame(roomName))
    }
    await waitUntil(
      () => clients.every((c) => c.selfId > 0) && findInventoryItemsByCode(clients[0]!, 'r01').length > 0,
      10_000,
      25,
      'E2E-5 all 4 joined',
    )

    const roomMeta = captureRoomWorkers(server, roomName)
    if (workerMode === 'thread') {
      assert(roomMeta.threadIds.length > 0 && roomMeta.threadIds[0]! > 0, 'E2E-5 threadId > 0')
    }

    const runeItem = findInventoryItemsByCode(clients[0]!, 'r01')[0]!
    clients[0]!.adapter!.send({ type: 'ItemToCursor', itemId: runeItem.id })
    await sleep(120)
    clients[0]!.adapter!.send({ type: 'ItemDrop', itemId: runeItem.id })
    await waitUntil(
      () =>
        findGroundItemsByCode(clients[1]!, 'r01').length > 0 &&
        findGroundItemsByCode(clients[2]!, 'r01').length > 0,
      6_000,
      25,
      'E2E-5 ground r01 visible to peers',
    )
    const groundRuneId = findGroundItemsByCode(clients[1]!, 'r01')[0]!.id
    for (const racer of clients.slice(1)) {
      racer.adapter!.send({ type: 'ItemPickup', itemId: groundRuneId, toCursor: false })
    }
    await sleep(450)

    // Public chat reaches all 3 peers; whisper reaches ONLY target!
    const whisperTarget = clients[1]!.charName
    clients[0]!.adapter!.send({ type: 'Chat', text: 'MP_PUBLIC_HELLO' })
    clients[0]!.adapter!.send({ type: 'Chat', text: 'MP_SECRET_WHISPER', whisperTo: whisperTarget })
    await waitUntil(
      () =>
        clients.slice(1).every((c) => c.chatReceived.some((m) => m.text === 'MP_PUBLIC_HELLO')) &&
        clients[1]!.chatReceived.some((m) => m.text === 'MP_SECRET_WHISPER'),
      6_000,
      25,
      'E2E-5 public chat + whisper delivered',
    )
    assert(
      !clients[2]!.chatReceived.some((m) => m.text === 'MP_SECRET_WHISPER'),
      'E2E-5 RaceB must NOT receive private whisper',
    )
    assert(
      !clients[3]!.chatReceived.some((m) => m.text === 'MP_SECRET_WHISPER'),
      'E2E-5 RaceC must NOT receive private whisper',
    )

    for (const c of clients) {
      await c.flow.leaveToLobby()
    }
    await waitUntil(
      () => server.listRooms().length === 0 && listLockFilesOnDisk(dataDir).length === 0,
      8_000,
      30,
      'E2E-5 locks released',
    )

    let totalR01Owned = 0
    let winnerName = ''
    for (const c of clients) {
      const b = new Uint8Array(readFileSync(join(dataDir, 'chars', `${c.charName.toLowerCase()}.d2s`)))
      assert(verifyD2sChecksum(b), `E2E-5 ${c.charName} .d2s checksum valid`)
      const parsed = readD2sSave113c(b, TABLES)
      const count = parsed.items.filter((i) => i.code.trim() === 'r01').length
      if (count > 0) winnerName = c.charName
      totalR01Owned += count
    }
    assertEqual(totalR01Owned, 1, 'E2E-5 exactly 1 winner owns r01 (0 dupes)')

    return {
      scenarioId: 'e2e-5',
      passed: true,
      durationMs: Date.now() - startedAt,
      workerMode,
      roomWorkerIds: roomMeta.workerIds,
      roomThreadIds: roomMeta.threadIds,
      details: {
        totalR01Owned,
        winnerName,
      },
    }
  } finally {
    await Promise.all(clients.map((c) => c.flow.close().catch(() => {})))
  }
}

async function dispatchScenario(
  scenarioId: MpGoldenScenarioId,
  env: ScenarioEnv,
): Promise<MpGoldenScenarioSummary> {
  switch (scenarioId) {
    case 'e2e-1':
      return runE2e1PartyTpSharedXp(env)
    case 'e2e-2':
      return runE2e2SocketedTradeAndRollback(env)
    case 'e2e-3':
      return runE2e3HostilePvpEarRespawnCooldown(env)
    case 'e2e-4':
      return runE2e4LeaveSaveLockReleaseRejoin(env)
    case 'e2e-5':
      return runE2e5LootContentionAndChat(env)
  }
}

export interface MpGoldenHarness {
  readonly workerMode: RealmWorkerMode
  readonly server: RealmServerHandle
  readonly dataDir: string
  runScenario(scenarioId: MpGoldenScenarioId): Promise<MpGoldenScenarioSummary>
  verifyTelemetry(summaries: readonly MpGoldenScenarioSummary[]): Promise<{
    readonly workerIds: readonly number[]
    readonly threadIds: readonly number[]
    readonly workerCrashCount: number
    readonly storageErrorCount: number
  }>
  close(): Promise<void>
}

export async function createMpGoldenHarness(workerMode: RealmWorkerMode): Promise<MpGoldenHarness> {
  const dataDir = makeTempRealmDir(`d2realm-mp-golden-${workerMode}-`)
  let server: RealmServerHandle | null = null
  let runSeq = 0

  try {
    const heroSave = new Uint8Array(readFileSync(join(REALM_SAVES_DIR, 'RealmHero.d2s')))
    const mateSave = new Uint8Array(readFileSync(join(REALM_SAVES_DIR, 'RealmMate.d2s')))
    const socketCubeSave = new Uint8Array(
      readFileSync(join(K9_SAVES_DIR, 'k9-core-socket-cube.d2s')),
    )
    const mapService = await loadMapServiceFromDir(DRLG_DIR)

    server = await startRealmServer({
      host: '127.0.0.1',
      port: 0,
      tls: false,
      dataDir,
      drlgBundleDir: DRLG_DIR,
      workerMode,
      maxWorkers: 2,
      maxGamesPerWorker: 4,
      tickIntervalMs: 25,
      emptyGameCheckIntervalMs: 60,
      emptyGameTimeoutMs: 250,
      emptyGameInitialTimeoutMs: 15_000,
      logLevel: 'warn',
      scryptParams: FAST_SCRYPT_PARAMS,
      limits: {
        maxConnectionsPerIp: 64,
        sessionResumeGraceMs: 0,
        rateLimit: {
          register: { maxRequests: 400, windowMs: 60_000, burst: 400 },
          login: { maxRequests: 400, windowMs: 60_000, burst: 400 },
          api: { maxRequests: 4_000, windowMs: 60_000, burst: 4_000 },
        },
      },
    })

    const liveServer = server
    let closed = false

    return {
      workerMode,
      server: liveServer,
      dataDir,
      async runScenario(scenarioId: MpGoldenScenarioId): Promise<MpGoldenScenarioSummary> {
        runSeq++
        const suffix = String.fromCharCode(64 + ((runSeq - 1) % 26) + 1)
        const runTag = `${workerMode === 'thread' ? 'T' : 'I'}${suffix}`
        return dispatchScenario(scenarioId, {
          server: liveServer,
          dataDir,
          workerMode,
          heroSave,
          mateSave,
          socketCubeSave,
          mapService,
          runTag,
        })
      },
      async verifyTelemetry(summaries: readonly MpGoldenScenarioSummary[]) {
        const status = await liveServer.refreshStatus()
        assertEqual(status.workerMode, workerMode, 'server workerMode matches requested mode')
        assertEqual(status.workerCrashCount, 0, 'server workerCrashCount === 0')
        assertEqual(status.storageErrorCount, 0, 'server storageErrorCount === 0')

        const workerIds = status.workers.map((w) => w.workerId)
        const threadIds = Array.from(
          new Set([
            ...status.workers.map((w) => w.threadId),
            ...summaries.flatMap((s) => s.roomThreadIds),
          ]),
        ).sort((a, b) => a - b)

        if (workerMode === 'thread') {
          assert(status.workers.length >= 1, 'thread mode spawned >= 1 worker')
          for (const w of status.workers) {
            assertEqual(w.mode, 'thread', `worker ${w.workerId} mode === thread`)
            assert(w.threadId > 0, `worker ${w.workerId} real OS threadId > 0 (got ${w.threadId})`)
          }
          assert(
            threadIds.some((tid) => tid > 0),
            `thread mode observed positive OS threadId (got ${JSON.stringify(threadIds)})`,
          )
        }

        return {
          workerIds,
          threadIds,
          workerCrashCount: status.workerCrashCount,
          storageErrorCount: status.storageErrorCount,
        }
      },
      async close(): Promise<void> {
        if (closed) return
        closed = true
        try {
          await liveServer.close()
        } finally {
          removeTempRealmDir(dataDir)
        }
      },
    }
  } catch (err) {
    if (server !== null) {
      await server.close().catch(() => {})
    }
    removeTempRealmDir(dataDir)
    throw err
  }
}

/**
 * Starts a dedicated `realm-server` in `workerMode` (`inline` or `thread`), runs either all
 * 5 MP Golden E2E scenarios or a single selected scenario, asserts worker-mode & error-free
 * telemetry (`workerCrashCount === 0`, `storageErrorCount === 0`, and `threadId > 0` in
 * `thread` mode), and cleans up all temporary state on disk.
 */
export async function runAllMpGoldenE2eScenarios(
  workerMode: RealmWorkerMode,
  onlyScenario?: MpGoldenScenarioId,
): Promise<MpGoldenSuiteResult> {
  const suiteStartedAt = Date.now()
  const harness = await createMpGoldenHarness(workerMode)
  try {
    const targets: readonly MpGoldenScenarioId[] =
      onlyScenario !== undefined ? [onlyScenario] : ALL_MP_GOLDEN_SCENARIO_IDS
    const summaries: MpGoldenScenarioSummary[] = []
    for (const scenarioId of targets) {
      summaries.push(await harness.runScenario(scenarioId))
    }
    const telemetry = await harness.verifyTelemetry(summaries)
    return {
      ok: true,
      workerMode,
      workerIds: telemetry.workerIds,
      threadIds: telemetry.threadIds,
      workerCrashCount: telemetry.workerCrashCount,
      storageErrorCount: telemetry.storageErrorCount,
      totalDurationMs: Date.now() - suiteStartedAt,
      scenarios: summaries,
    }
  } finally {
    await harness.close()
  }
}

export async function runMpGoldenE2eScenario(
  workerMode: RealmWorkerMode,
  scenarioId: MpGoldenScenarioId,
): Promise<MpGoldenSuiteResult> {
  return runAllMpGoldenE2eScenarios(workerMode, scenarioId)
}
