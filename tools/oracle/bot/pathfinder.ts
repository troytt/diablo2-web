/**
 * Deterministic A* & Frontier Pathfinder over Loaded 1.13c `Room1` Collision Grids (`#2055`).
 *
 * Pure read-only computation over `LoadedCollisionWorld` snapshots from `kernel-observer.ts`:
 * - Zero kernel mutation, zero RNG, zero wall-clock calls.
 * - Strict deterministic tie-breaking (`f` asc, `h` asc, `y` asc, `x` asc).
 * - Handles closed doors (`COLLIDE_DOOR = 0x0800`) as traversable-with-penalty and reports
 *   closed door objects along the chosen path so `BotDriver` opens them via `C2S 0x13`.
 * - Supports partial-path / unloaded-frontier navigation so `D2Game.dll` naturally populates
 *   adjacent `Room1`s as the bot walks via genuine `C2S 0x03` packets.
 */

import {
  COLLIDE_DOOR_BIT_113C,
  COLLIDE_OBJECT_BIT_113C,
  MISSILE_LOS_COLLIDE_MASK_113C,
  PLAYER_MOVE_COLLIDE_MASK_113C,
  type LoadedCollisionWorld,
  type ObservedObject,
  type ObservedPoint,
} from './kernel-observer.ts'

const PASSABLE_EXCEPT_DOOR_MASK = (PLAYER_MOVE_COLLIDE_MASK_113C & ~COLLIDE_DOOR_BIT_113C) >>> 0
const PASSABLE_EXCEPT_DOOR_AND_OBJ_MASK =
  (PLAYER_MOVE_COLLIDE_MASK_113C & ~(COLLIDE_DOOR_BIT_113C | COLLIDE_OBJECT_BIT_113C)) >>> 0

/** Fixed deterministic 8-direction offsets (cardinal first, then diagonal). */
const DIRS_8: readonly { readonly dx: number; readonly dy: number; readonly cost: number }[] = [
  { dx: 1, dy: 0, cost: 10 },
  { dx: -1, dy: 0, cost: 10 },
  { dx: 0, dy: 1, cost: 10 },
  { dx: 0, dy: -1, cost: 10 },
  { dx: 1, dy: 1, cost: 14 },
  { dx: 1, dy: -1, cost: 14 },
  { dx: -1, dy: 1, cost: 14 },
  { dx: -1, dy: -1, cost: 14 },
]

const CARDINAL_4: readonly { readonly dx: number; readonly dy: number }[] = [
  { dx: 1, dy: 0 },
  { dx: -1, dy: 0 },
  { dx: 0, dy: 1 },
  { dx: 0, dy: -1 },
]

export function distSq(ax: number, ay: number, bx: number, by: number): number {
  const dx = (ax | 0) - (bx | 0)
  const dy = (ay | 0) - (by | 0)
  return dx * dx + dy * dy
}

export function chebyshevDist(ax: number, ay: number, bx: number, by: number): number {
  const dx = Math.abs((ax | 0) - (bx | 0))
  const dy = Math.abs((ay | 0) - (by | 0))
  return dx > dy ? dx : dy
}

export function octileHeuristic(ax: number, ay: number, bx: number, by: number): number {
  const dx = Math.abs((ax | 0) - (bx | 0))
  const dy = Math.abs((ay | 0) - (by | 0))
  const lo = dx < dy ? dx : dy
  const hi = dx < dy ? dy : dx
  return hi * 10 + lo * 4
}

/** Encode integer `(x, y)` subtile coordinate into a deterministic string key. */
export function coordKey(x: number, y: number): string {
  return `${x | 0},${y | 0}`
}

/** Encode a coarse frontier bucket (size `bucketSize`, default 8 subtiles) into a deterministic key. */
export function bucketKey(x: number, y: number, bucketSize = 8): string {
  const bx = Math.floor((x | 0) / bucketSize)
  const by = Math.floor((y | 0) / bucketSize)
  return `${bx},${by}`
}

/** Pure integer Bresenham line-of-sight check over loaded `Room1` collision grids. */
export function hasClearLine(
  grid: LoadedCollisionWorld,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  blockMask: number = MISSILE_LOS_COLLIDE_MASK_113C,
): boolean {
  let cx = x0 | 0
  let cy = y0 | 0
  const tx = x1 | 0
  const ty = y1 | 0
  const dx = Math.abs(tx - cx)
  const dy = Math.abs(ty - cy)
  const sx = cx < tx ? 1 : -1
  const sy = cy < ty ? 1 : -1
  let err = dx - dy
  let guard = 0

  while (guard++ < 512) {
    if (cx === tx && cy === ty) return true
    if (cx !== (x0 | 0) || cy !== (y0 | 0)) {
      const m = grid.getMask(cx, cy)
      if (m === null || (m & blockMask) !== 0) return false
    }
    const e2 = err * 2
    if (e2 > -dy) {
      err -= dy
      cx += sx
    }
    if (e2 < dx) {
      err += dx
      cy += sy
    }
  }
  return false
}

export interface NearestWalkableOptions {
  readonly maxRadius?: number | undefined
  readonly mask?: number | undefined
  readonly requiredLevelId?: number | undefined
  readonly avoidKeys?: ReadonlySet<string> | undefined
}

/**
 * Deterministic expanding ring search for the nearest loaded walkable subtile around `(tx, ty)`.
 * Tie-breaking: `distSq` asc, then `y` asc, then `x` asc.
 */
export function findNearestWalkableTile(
  grid: LoadedCollisionWorld,
  tx: number,
  ty: number,
  options: NearestWalkableOptions = {},
): ObservedPoint | null {
  const cx = tx | 0
  const cy = ty | 0
  const maxRadius = options.maxRadius !== undefined ? options.maxRadius : 10
  const mask = options.mask !== undefined ? options.mask : PLAYER_MOVE_COLLIDE_MASK_113C
  const reqLevel = options.requiredLevelId
  const avoid = options.avoidKeys

  const isValid = (x: number, y: number): boolean => {
    if (!grid.isWalkable(x, y, mask)) return false
    if (reqLevel !== undefined && grid.getLevelIdAt(x, y) !== reqLevel) return false
    if (avoid !== undefined && avoid.has(coordKey(x, y))) return false
    return true
  }

  if (isValid(cx, cy)) return { x: cx, y: cy }

  for (let r = 1; r <= maxRadius; r++) {
    let best: ObservedPoint | null = null
    let bestD = Number.MAX_SAFE_INTEGER
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue
        const x = cx + dx
        const y = cy + dy
        if (!isValid(x, y)) continue
        const d = dx * dx + dy * dy
        if (
          best === null ||
          d < bestD ||
          (d === bestD && (y < best.y || (y === best.y && x < best.x)))
        ) {
          best = { x, y }
          bestD = d
        }
      }
    }
    if (best !== null) return best
  }
  return null
}

interface HeapNode {
  readonly idx: number
  readonly x: number
  readonly y: number
  readonly f: number
  readonly h: number
}

function compareHeapNodes(a: HeapNode, b: HeapNode): number {
  return a.f - b.f || a.h - b.h || a.y - b.y || a.x - b.x
}

class DeterministicMinHeap {
  private readonly items: HeapNode[] = []

  get size(): number {
    return this.items.length
  }

  push(node: HeapNode): void {
    const arr = this.items
    arr.push(node)
    let i = arr.length - 1
    while (i > 0) {
      const parent = (i - 1) >> 1
      if (compareHeapNodes(arr[i]!, arr[parent]!) >= 0) break
      const tmp = arr[parent]!
      arr[parent] = arr[i]!
      arr[i] = tmp
      i = parent
    }
  }

  pop(): HeapNode | undefined {
    const arr = this.items
    if (arr.length === 0) return undefined
    const top = arr[0]!
    const last = arr.pop()!
    if (arr.length > 0) {
      arr[0] = last
      let i = 0
      const n = arr.length
      while (true) {
        const left = i * 2 + 1
        const right = left + 1
        let smallest = i
        if (left < n && compareHeapNodes(arr[left]!, arr[smallest]!) < 0) {
          smallest = left
        }
        if (right < n && compareHeapNodes(arr[right]!, arr[smallest]!) < 0) {
          smallest = right
        }
        if (smallest === i) break
        const tmp = arr[smallest]!
        arr[smallest] = arr[i]!
        arr[i] = tmp
        i = smallest
      }
    }
    return top
  }
}

export interface FindPathOptions {
  readonly arrivalRadius?: number | undefined
  readonly maxNodes?: number | undefined
  readonly closedDoors?: readonly ObservedObject[] | undefined
  readonly allowClosedDoors?: boolean | undefined
  readonly waypointMaxStep?: number | undefined
  readonly avoidFrontierBuckets?: ReadonlySet<string> | undefined
  readonly frontierBucketSize?: number | undefined
  readonly preferFrontierWhenUnloaded?: boolean | undefined
  readonly allowedLevelIds?: ReadonlySet<number> | undefined
}

export interface PathResult {
  readonly reachedGoal: boolean
  readonly goalTile: ObservedPoint
  readonly path: readonly ObservedPoint[]
  readonly waypoints: readonly ObservedPoint[]
  readonly doorsAlongPath: readonly ObservedObject[]
  readonly exploredCount: number
}

function isGoalInStartRoomComponent(
  grid: LoadedCollisionWorld,
  sx: number,
  sy: number,
  gx: number,
  gy: number,
): boolean {
  const rooms = grid.rooms
  let startIdx = -1
  let goalIdx = -1
  for (let i = 0; i < rooms.length; i++) {
    const r = rooms[i]!
    if (
      startIdx < 0 &&
      sx >= r.collSubX &&
      sy >= r.collSubY &&
      sx < r.collSubX + r.collSubW &&
      sy < r.collSubY + r.collSubH
    ) {
      startIdx = i
    }
    if (
      goalIdx < 0 &&
      gx >= r.collSubX &&
      gy >= r.collSubY &&
      gx < r.collSubX + r.collSubW &&
      gy < r.collSubY + r.collSubH
    ) {
      goalIdx = i
    }
  }
  if (startIdx < 0 || goalIdx < 0) return false
  if (startIdx === goalIdx) return true

  const visited = new Uint8Array(rooms.length)
  const queue: number[] = [startIdx]
  visited[startIdx] = 1
  let head = 0
  while (head < queue.length) {
    const idx = queue[head++]!
    const a = rooms[idx]!
    const ax0 = a.collSubX
    const ay0 = a.collSubY
    const ax1 = ax0 + a.collSubW
    const ay1 = ay0 + a.collSubH
    for (let j = 0; j < rooms.length; j++) {
      if (visited[j] !== 0) continue
      const b = rooms[j]!
      const bx0 = b.collSubX
      const by0 = b.collSubY
      const bx1 = bx0 + b.collSubW
      const by1 = by0 + b.collSubH
      // Two rooms share a walkable border if their rectangles touch along an edge (overlap by >=1 subtile on the other axis).
      const touchX = (ax1 === bx0 || bx1 === ax0) && ay0 < by1 && by0 < ay1
      const touchY = (ay1 === by0 || by1 === ay0) && ax0 < bx1 && bx0 < ax1
      const overlap = ax0 < bx1 && bx0 < ax1 && ay0 < by1 && by0 < ay1
      if (touchX || touchY || overlap) {
        if (j === goalIdx) return true
        visited[j] = 1
        queue.push(j)
      }
    }
  }
  return false
}

function isNearUnloaded(grid: LoadedCollisionWorld, x: number, y: number): boolean {
  for (let i = 0; i < CARDINAL_4.length; i++) {
    const d = CARDINAL_4[i]!
    if (grid.getMask(x + d.dx, y + d.dy) === null) return true
    if (grid.getMask(x + d.dx * 2, y + d.dy * 2) === null) return true
  }
  return false
}

/**
 * Verify a diagonal sub-tile step `(cx, cy) -> (cx + dx, cy + dy)` does not clip corners in
 * narrow 1-tile corridors (Maggot Lair `L62..64`, Arcane Sanctuary `L74`, Jungle bridges `L76..78`).
 *
 * Requires both orthogonal neighbor sub-tiles `(cx + dx, cy)` and `(cx, cy + dy)` to be genuinely
 * walkable (`PLAYER_MOVE_COLLIDE_MASK_113C`, excluding walls, objects, and closed doors) and inside
 * `allowedLevelIds` when constrained.
 */
export function isDiagonalStepSafe(
  grid: LoadedCollisionWorld,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
  allowedLevelIds?: ReadonlySet<number>,
): boolean {
  if (dx === 0 || dy === 0) return true
  const ox = (cx | 0) + (dx | 0)
  const oy = (cy | 0) + (dy | 0)
  if (!grid.isWalkable(ox, cy | 0, PLAYER_MOVE_COLLIDE_MASK_113C)) return false
  if (!grid.isWalkable(cx | 0, oy, PLAYER_MOVE_COLLIDE_MASK_113C)) return false
  if (allowedLevelIds !== undefined) {
    const l1 = grid.getLevelIdAt(ox, cy | 0)
    const l2 = grid.getLevelIdAt(cx | 0, oy)
    if (l1 === null || !allowedLevelIds.has(l1)) return false
    if (l2 === null || !allowedLevelIds.has(l2)) return false
  }
  return true
}

function hasWalkableSegmentNoCornerClip(
  grid: LoadedCollisionWorld,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): boolean {
  let cx = x0 | 0
  let cy = y0 | 0
  const tx = x1 | 0
  const ty = y1 | 0
  const dx = Math.abs(tx - cx)
  const dy = Math.abs(ty - cy)
  const sx = cx < tx ? 1 : -1
  const sy = cy < ty ? 1 : -1
  let err = dx - dy
  let guard = 0

  while (guard++ < 512) {
    if (cx === tx && cy === ty) return true
    const prevX = cx
    const prevY = cy
    const e2 = err * 2
    let stepX = 0
    let stepY = 0
    if (e2 > -dy) {
      err -= dy
      cx += sx
      stepX = sx
    }
    if (e2 < dx) {
      err += dx
      cy += sy
      stepY = sy
    }
    if (stepX !== 0 && stepY !== 0) {
      if (!isDiagonalStepSafe(grid, prevX, prevY, stepX, stepY)) {
        return false
      }
    }
    if (!grid.isWalkable(cx, cy, PLAYER_MOVE_COLLIDE_MASK_113C)) {
      return false
    }
  }
  return false
}

/**
 * Compress a dense subtile path into movement waypoints spaced at most `maxStep` subtiles apart
 * (always keeping corners and the final destination, safely under `C2S 0x03`'s 50-subtile limit).
 *
 * When `grid` is provided, every emitted segment (previous waypoint, or `path[0]`, to the next
 * waypoint) is guaranteed to be a straight line over walkable subtiles with no diagonal corner
 * clip: as soon as the straight line from the current anchor to the next path cell would cross a
 * blocked subtile, the preceding path cell is emitted as a waypoint. The check runs on every path
 * cell, so it also covers long runs and `maxStep` splits, not only short corridor turns. A single
 * dense path step is always clear because `findPath` only produces walkable, corner-safe steps.
 */
export function compressPathToWaypoints(
  path: readonly ObservedPoint[],
  maxStep = 14,
  grid?: LoadedCollisionWorld,
): readonly ObservedPoint[] {
  if (path.length <= 1) return path.slice()
  const out: ObservedPoint[] = []
  let anchor = path[0]!
  let prevDx = path[1]!.x - anchor.x
  let prevDy = path[1]!.y - anchor.y
  let runLen = 1

  for (let i = 1; i < path.length; i++) {
    const prev = path[i - 1]!
    const cur = path[i]!
    const dx = cur.x - prev.x
    const dy = cur.y - prev.y
    const distFromAnchor = chebyshevDist(anchor.x, anchor.y, cur.x, cur.y)
    const turned = dx !== prevDx || dy !== prevDy
    // Invariant with a grid: at the end of each iteration the segment anchor -> cur is clear.
    const segmentBlocked =
      grid !== undefined &&
      prev !== anchor &&
      !hasWalkableSegmentNoCornerClip(grid, anchor.x, anchor.y, cur.x, cur.y)
    if ((turned && runLen >= 2) || segmentBlocked) {
      out.push(prev)
      anchor = prev
      prevDx = dx
      prevDy = dy
      runLen = 1
    } else if (distFromAnchor >= maxStep) {
      out.push(cur)
      anchor = cur
      prevDx = dx
      prevDy = dy
      runLen = 0
    } else {
      prevDx = dx
      prevDy = dy
      runLen++
    }
  }

  const last = path[path.length - 1]!
  const tail = out.length > 0 ? out[out.length - 1]! : null
  if (tail === null || tail.x !== last.x || tail.y !== last.y) {
    out.push(last)
  }
  return out
}

/**
 * Deterministic 8-directional A* over `LoadedCollisionWorld`, with closed-door awareness and
 * unloaded-frontier fallback.
 */
export function findPath(
  grid: LoadedCollisionWorld,
  start: ObservedPoint,
  goal: ObservedPoint,
  options: FindPathOptions = {},
): PathResult {
  const sx = start.x | 0
  const sy = start.y | 0
  const gx = goal.x | 0
  const gy = goal.y | 0
  const arrivalRadius = options.arrivalRadius !== undefined ? options.arrivalRadius : 2
  const maxNodes = options.maxNodes !== undefined ? options.maxNodes : 20000
  const allowClosedDoors = options.allowClosedDoors !== false
  const closedDoors = options.closedDoors !== undefined ? options.closedDoors : []
  const waypointMaxStep = options.waypointMaxStep !== undefined ? options.waypointMaxStep : 14
  const avoidBuckets = options.avoidFrontierBuckets
  const frontierBucketSize =
    options.frontierBucketSize !== undefined ? options.frontierBucketSize : 12
  const preferFrontier = options.preferFrontierWhenUnloaded !== false
  const allowedLevels = options.allowedLevelIds

  if (chebyshevDist(sx, sy, gx, gy) <= arrivalRadius) {
    return {
      reachedGoal: true,
      goalTile: { x: sx, y: sy },
      path: [{ x: sx, y: sy }],
      waypoints: [{ x: sx, y: sy }],
      doorsAlongPath: [],
      exploredCount: 1,
    }
  }

  // Index closed door cells (+/- 1 subtile around each closed door object).
  const doorByCell = new Map<string, ObservedObject>()
  if (allowClosedDoors && closedDoors.length > 0) {
    for (let i = 0; i < closedDoors.length; i++) {
      const d = closedDoors[i]!
      if (!d.isClosedDoor) continue
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const k = coordKey(d.x + dx, d.y + dy)
          if (!doorByCell.has(k)) {
            doorByCell.set(k, d)
          }
        }
      }
    }
  }

  const canEnterCell = (x: number, y: number): { readonly ok: boolean; readonly extraCost: number } => {
    if (x === sx && y === sy) return { ok: true, extraCost: 0 }
    const m = grid.getMask(x, y)
    if (m === null) return { ok: false, extraCost: 0 }
    if (allowedLevels !== undefined) {
      const lvl = grid.getLevelIdAt(x, y)
      if (lvl === null || !allowedLevels.has(lvl)) return { ok: false, extraCost: 0 }
    }
    if ((m & PLAYER_MOVE_COLLIDE_MASK_113C) === 0) {
      // Gentle soft clearance preference: players occupy a 2x2 subtile footprint in D2Common,
      // so biasing slightly away from immediate wall edges avoids snagging on tight corners while
      // still allowing passage through narrow 1-tile doorways/bridges when needed.
      let nearWall = false
      for (let ci = 0; ci < CARDINAL_4.length; ci++) {
        const cd = CARDINAL_4[ci]!
        const nm = grid.getMask(x + cd.dx, y + cd.dy)
        if (nm !== null && (nm & PLAYER_MOVE_COLLIDE_MASK_113C) !== 0) {
          nearWall = true
          break
        }
      }
      return { ok: true, extraCost: nearWall ? 6 : 0 }
    }
    if (allowClosedDoors) {
      if ((m & PASSABLE_EXCEPT_DOOR_MASK) === 0 && (m & COLLIDE_DOOR_BIT_113C) !== 0) {
        return { ok: true, extraCost: 40 }
      }
      if ((m & PASSABLE_EXCEPT_DOOR_AND_OBJ_MASK) === 0 && doorByCell.has(coordKey(x, y))) {
        return { ok: true, extraCost: 40 }
      }
    }
    return { ok: false, extraCost: 0 }
  }

  const nodeX: number[] = [sx]
  const nodeY: number[] = [sy]
  const nodeG: number[] = [0]
  const nodeParent: number[] = [-1]
  const closed = new Uint8Array(maxNodes + 8)
  const indexByCoord = new Map<string, number>()
  indexByCoord.set(coordKey(sx, sy), 0)

  const heap = new DeterministicMinHeap()
  const startH = octileHeuristic(sx, sy, gx, gy)
  const startWeightedH = startH + (startH >> 1)
  heap.push({ idx: 0, x: sx, y: sy, f: startWeightedH, h: startH })

  const goalConnectedInLoadedRooms = isGoalInStartRoomComponent(grid, sx, sy, gx, gy)
  let reachedGoalIdx = -1
  let bestFallbackIdx = 0
  let bestFallbackD = distSq(sx, sy, gx, gy)
  let bestFrontierIdx = -1
  let bestFrontierD = Number.MAX_SAFE_INTEGER
  let firstFrontierExpandedAt = -1
  let expanded = 0

  while (heap.size > 0 && expanded < maxNodes) {
    const cur = heap.pop()!
    if (closed[cur.idx] !== 0) continue
    closed[cur.idx] = 1
    expanded++

    const cx = cur.x
    const cy = cur.y
    const cd = distSq(cx, cy, gx, gy)

    if (chebyshevDist(cx, cy, gx, gy) <= arrivalRadius) {
      reachedGoalIdx = cur.idx
      break
    }

    if (cur.idx !== 0) {
      const curBetterFallback =
        bestFallbackIdx === 0 ||
        cd < bestFallbackD ||
        (cd === bestFallbackD &&
          (cy < nodeY[bestFallbackIdx]! ||
            (cy === nodeY[bestFallbackIdx]! && cx < nodeX[bestFallbackIdx]!)))
      if (curBetterFallback) {
        bestFallbackIdx = cur.idx
        bestFallbackD = cd
      }

      // Always track unloaded frontiers even when `goal` itself is inside a pre-allocated
      // disconnected Room1 island (e.g. a distant dungeon entrance room separated by unloaded rooms).
      if (preferFrontier && isNearUnloaded(grid, cx, cy)) {
        const bKey = bucketKey(cx, cy, frontierBucketSize)
        if (avoidBuckets === undefined || !avoidBuckets.has(bKey)) {
          if (firstFrontierExpandedAt < 0) {
            firstFrontierExpandedAt = expanded
          }
          const curBetterFrontier =
            bestFrontierIdx < 0 ||
            cd < bestFrontierD ||
            (cd === bestFrontierD &&
              (cy < nodeY[bestFrontierIdx]! ||
                (cy === nodeY[bestFrontierIdx]! && cx < nodeX[bestFrontierIdx]!)))
          if (curBetterFrontier) {
            bestFrontierIdx = cur.idx
            bestFrontierD = cd
          }
        }
      }
    }

    // When `goal` is outside the start's connected loaded Room1 component, stop shortly after
    // reaching the closest frontier edge instead of exhaustively flooding all ~15k loaded tiles.
    if (
      !goalConnectedInLoadedRooms &&
      bestFrontierIdx >= 0 &&
      firstFrontierExpandedAt >= 0 &&
      expanded - firstFrontierExpandedAt >= 250
    ) {
      break
    }

    const cg = nodeG[cur.idx]!
    for (let d = 0; d < DIRS_8.length; d++) {
      const dir = DIRS_8[d]!
      const nx = cx + dir.dx
      const ny = cy + dir.dy
      const step = canEnterCell(nx, ny)
      if (!step.ok) continue

      // Disallow diagonal corner-cutting in narrow 1-tile corridors (Maggot Lair L62..64,
      // Arcane Sanctuary L74, Jungle bridges L76..78) and across closed door frames:
      // both orthogonal neighbor sub-tiles must be genuinely walkable.
      if (dir.dx !== 0 && dir.dy !== 0) {
        if (!isDiagonalStepSafe(grid, cx, cy, dir.dx, dir.dy, allowedLevels)) {
          continue
        }
      }

      const key = coordKey(nx, ny)
      let nIdx = indexByCoord.get(key)
      const ng = cg + dir.cost + step.extraCost
      if (nIdx === undefined) {
        if (nodeX.length >= maxNodes) continue
        nIdx = nodeX.length
        nodeX.push(nx)
        nodeY.push(ny)
        nodeG.push(ng)
        nodeParent.push(cur.idx)
        indexByCoord.set(key, nIdx)
        const nh = octileHeuristic(nx, ny, gx, gy)
        heap.push({ idx: nIdx, x: nx, y: ny, f: ng + nh + (nh >> 1), h: nh })
      } else if (closed[nIdx] === 0 && ng < nodeG[nIdx]!) {
        nodeG[nIdx] = ng
        nodeParent[nIdx] = cur.idx
        const nh = octileHeuristic(nx, ny, gx, gy)
        heap.push({ idx: nIdx, x: nx, y: ny, f: ng + nh + (nh >> 1), h: nh })
      }
    }
  }

  let endIdx: number
  let reachedGoal: boolean
  if (reachedGoalIdx >= 0) {
    endIdx = reachedGoalIdx
    reachedGoal = true
  } else if (bestFrontierIdx >= 0) {
    endIdx = bestFrontierIdx
    reachedGoal = false
  } else {
    endIdx = bestFallbackIdx
    reachedGoal = false
  }

  const revPath: ObservedPoint[] = []
  let walk = endIdx
  while (walk >= 0) {
    revPath.push({ x: nodeX[walk]!, y: nodeY[walk]! })
    walk = nodeParent[walk]!
  }
  revPath.reverse()

  const doorsAlongPath: ObservedObject[] = []
  const seenDoorIds = new Set<number>()
  if (allowClosedDoors && closedDoors.length > 0) {
    for (let i = 0; i < revPath.length; i++) {
      const pt = revPath[i]!
      const d = doorByCell.get(coordKey(pt.x, pt.y))
      if (d !== undefined && !seenDoorIds.has(d.unitId)) {
        seenDoorIds.add(d.unitId)
        doorsAlongPath.push(d)
      }
    }
  }

  return {
    reachedGoal,
    goalTile: revPath[revPath.length - 1]!,
    path: revPath,
    waypoints: compressPathToWaypoints(revPath, waypointMaxStep, grid),
    doorsAlongPath,
    exploredCount: expanded,
  }
}

export interface FindFrontierOptions {
  readonly biasTarget?: ObservedPoint | undefined
  readonly visitedBuckets?: ReadonlySet<string> | undefined
  readonly bucketSize?: number | undefined
  readonly maxNodes?: number | undefined
  readonly closedDoors?: readonly ObservedObject[] | undefined
  readonly preferLevelId?: number | undefined
}

/**
 * Deterministic BFS flood-fill over loaded walkable tiles from `start` to find the best reachable
 * frontier tile (adjacent to an unloaded room edge, or inside `preferLevelId`).
 * Used when navigating across outdoor area walls/fences (e.g., Rogue Encampment exit bridge).
 */
export function findBestFrontierTile(
  grid: LoadedCollisionWorld,
  start: ObservedPoint,
  options: FindFrontierOptions = {},
): ObservedPoint | null {
  const sx = start.x | 0
  const sy = start.y | 0
  const maxNodes = options.maxNodes !== undefined ? options.maxNodes : 12000
  const bucketSz = options.bucketSize !== undefined ? options.bucketSize : 8
  const visitedBuckets = options.visitedBuckets
  const bias = options.biasTarget
  const preferLevelId = options.preferLevelId
  const closedDoors = options.closedDoors !== undefined ? options.closedDoors : []

  const doorCells = new Set<string>()
  for (let i = 0; i < closedDoors.length; i++) {
    const d = closedDoors[i]!
    if (!d.isClosedDoor) continue
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        doorCells.add(coordKey(d.x + dx, d.y + dy))
      }
    }
  }

  const canStep = (x: number, y: number): boolean => {
    const m = grid.getMask(x, y)
    if (m === null) return false
    if ((m & PLAYER_MOVE_COLLIDE_MASK_113C) === 0) return true
    if ((m & PASSABLE_EXCEPT_DOOR_MASK) === 0 && (m & COLLIDE_DOOR_BIT_113C) !== 0) return true
    if ((m & PASSABLE_EXCEPT_DOOR_AND_OBJ_MASK) === 0 && doorCells.has(coordKey(x, y))) return true
    return false
  }

  const qx: number[] = [sx]
  const qy: number[] = [sy]
  const seen = new Set<string>()
  seen.add(coordKey(sx, sy))

  let best: ObservedPoint | null = null
  let bestScore = Number.MAX_SAFE_INTEGER
  let head = 0

  while (head < qx.length && head < maxNodes) {
    const cx = qx[head]!
    const cy = qy[head]!
    head++

    const inPreferredLevel =
      preferLevelId !== undefined && grid.getLevelIdAt(cx, cy) === preferLevelId
    const isFrontier = isNearUnloaded(grid, cx, cy)
    if ((inPreferredLevel || isFrontier) && (cx !== sx || cy !== sy)) {
      const bk = bucketKey(cx, cy, bucketSz)
      if (inPreferredLevel || visitedBuckets === undefined || !visitedBuckets.has(bk)) {
        const baseScore =
          bias !== undefined ? distSq(cx, cy, bias.x, bias.y) : distSq(cx, cy, sx, sy)
        const score = inPreferredLevel ? baseScore - 1_000_000_000 : baseScore
        if (
          best === null ||
          score < bestScore ||
          (score === bestScore && (cy < best.y || (cy === best.y && cx < best.x)))
        ) {
          best = { x: cx, y: cy }
          bestScore = score
        }
      }
    }

    for (let i = 0; i < CARDINAL_4.length; i++) {
      const dir = CARDINAL_4[i]!
      const nx = cx + dir.dx
      const ny = cy + dir.dy
      const k = coordKey(nx, ny)
      if (seen.has(k)) continue
      if (!canStep(nx, ny)) continue
      seen.add(k)
      if (qx.length < maxNodes) {
        qx.push(nx)
        qy.push(ny)
      }
    }
  }

  return best
}
