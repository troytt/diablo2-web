/**
 * Explicit and lazy synthetic `PathRoom` storage for {@link NpcMotion}.
 */
import { COLLIDE_BLANK } from '../../common/path/collision.ts'
import {
  type PathRoom,
  DUNGEON_GetRoomAtPosition,
  buildAdjacentRoomLists,
  toSubTileInt,
} from '../../common/path/index.ts'

const SYNTH_ROOM_SIZE = 40
const SYNTH_ROOM_CELLS = SYNTH_ROOM_SIZE * SYNTH_ROOM_SIZE
const MAX_SYNTH_ROOMS_BEFORE_PRUNE = 100

interface SyntheticGridState {
  isSubTileBlocked: ((x: number, y: number) => boolean) | undefined
  terrainRevision: number
}

function packSynthRoomKey(subX: number, subY: number): number {
  const gx = Math.floor(subX / SYNTH_ROOM_SIZE)
  const gy = Math.floor(subY / SYNTH_ROOM_SIZE)
  return ((gx & 0x7fff) << 15) | (gy & 0x7fff)
}

class SyntheticPathCollisionGrid implements NonNullable<PathRoom['grid']> {
  private readonly rx: number
  private readonly ry: number
  private readonly state: SyntheticGridState
  private mask: Uint16Array | null
  private sampledRev: Int32Array | null

  constructor(
    rx: number,
    ry: number,
    state: SyntheticGridState,
    mask: Uint16Array | null = null,
    sampledRev: Int32Array | null = null,
  ) {
    this.rx = rx
    this.ry = ry
    this.state = state
    this.mask = mask
    this.sampledRev = sampledRev
  }

  get(wx: number, wy: number): number {
    const lx = wx - this.rx
    const ly = wy - this.ry
    if (lx < 0 || lx >= SYNTH_ROOM_SIZE || ly < 0 || ly >= SYNTH_ROOM_SIZE) return 0
    const isBlocked = this.state.isSubTileBlocked
    let mask = this.mask
    let sampledRev = this.sampledRev
    if (mask === null || sampledRev === null) {
      if (!isBlocked) return 0
      mask = new Uint16Array(SYNTH_ROOM_CELLS)
      sampledRev = new Int32Array(SYNTH_ROOM_CELLS)
      this.mask = mask
      this.sampledRev = sampledRev
    }
    const idx = ly * SYNTH_ROOM_SIZE + lx
    const rev = this.state.terrainRevision
    if (isBlocked && sampledRev[idx] !== rev) {
      sampledRev[idx] = rev
      if (isBlocked(wx, wy)) {
        mask[idx] = (mask[idx]! | 0x0001) & 0xffff
      } else {
        mask[idx] = mask[idx]! & ~0x0001 & 0xffff
      }
    }
    return mask[idx]!
  }

  set(wx: number, wy: number, val: number): void {
    const lx = wx - this.rx
    const ly = wy - this.ry
    if (lx < 0 || lx >= SYNTH_ROOM_SIZE || ly < 0 || ly >= SYNTH_ROOM_SIZE) return
    let mask = this.mask
    let sampledRev = this.sampledRev
    if (mask === null || sampledRev === null) {
      mask = new Uint16Array(SYNTH_ROOM_CELLS)
      sampledRev = new Int32Array(SYNTH_ROOM_CELLS)
      this.mask = mask
      this.sampledRev = sampledRev
    }
    const idx = ly * SYNTH_ROOM_SIZE + lx
    sampledRev[idx] = this.state.terrainRevision
    mask[idx] = val & 0xffff
  }
}

/**
 * Manages the 160x160 (or 40x40) `PathRoom` grid used by `NpcMotion`.
 * - When rooms are registered from `LevelView` (`setRoomsFromLevel` / `addRevealedRoom`), uses their
 *   real collision masks.
 * - When a unit spawns or moves without explicit rooms, lazily creates a connected 5x5 neighborhood
 *   of 40x40 `PathRoom`s around `(x, y)` and samples `isSubTileBlocked` lazily per queried sub-tile
 *   keyed by `terrainRevision`, avoiding eager 1,600-cell scans across all historical rooms (#882).
 */
export class NpcRoomStore {
  private readonly roomsByKey = new Map<string, PathRoom>()
  private readonly synthRoomsByKey = new Map<number, PathRoom>()
  private readonly populatedSynthCenters = new Set<number>()
  private hasExplicitRooms = false
  private getCollisionRevision: (() => number) | undefined
  private hasCollisionData: (() => boolean) | undefined
  private readonly getActiveAnchors: (() => Iterable<{ readonly x: number; readonly y: number }>) | undefined
  private readonly gridState: SyntheticGridState
  private lastRefreshedRevision = -1

  constructor(
    isSubTileBlocked?: (x: number, y: number) => boolean,
    getCollisionRevision?: () => number,
    getActiveAnchors?: () => Iterable<{ readonly x: number; readonly y: number }>,
    hasCollisionData?: () => boolean,
  ) {
    this.getCollisionRevision = getCollisionRevision
    this.getActiveAnchors = getActiveAnchors
    this.hasCollisionData = hasCollisionData
    this.gridState = { isSubTileBlocked, terrainRevision: 1 }
  }

  setHasCollisionData(fn: (() => boolean) | undefined): void {
    this.hasCollisionData = fn
  }

  get size(): number {
    return this.hasExplicitRooms ? this.roomsByKey.size : this.synthRoomsByKey.size
  }

  get isExplicit(): boolean {
    return this.hasExplicitRooms
  }

  getRoomByOrigin(subX: number, subY: number): PathRoom | undefined {
    if (!this.hasExplicitRooms) {
      if (subX < 0 || subY < 0 || subX % SYNTH_ROOM_SIZE !== 0 || subY % SYNTH_ROOM_SIZE !== 0) {
        return undefined
      }
      const r = this.synthRoomsByKey.get(packSynthRoomKey(subX, subY))
      return r !== undefined && r.subX === subX && r.subY === subY ? r : undefined
    }
    return this.roomsByKey.get(this.roomKey(subX, subY))
  }

  private lastExplicitRoom: PathRoom | null = null

  findExistingExplicitRoomAt(x: number, y: number): PathRoom | null {
    if (!this.hasExplicitRooms) return null
    const sx = toSubTileInt(x)
    const sy = toSubTileInt(y)
    const cached = this.lastExplicitRoom
    if (
      cached !== null &&
      sx >= cached.subX &&
      sx < cached.subX + cached.subW &&
      sy >= cached.subY &&
      sy < cached.subY + cached.subH &&
      (!cached.grid || (cached.grid.get(sx, sy) & COLLIDE_BLANK) === 0)
    ) {
      return cached
    }
    let blankFallback: PathRoom | null = null
    for (const r of this.roomsByKey.values()) {
      if (sx >= r.subX && sx < r.subX + r.subW && sy >= r.subY && sy < r.subY + r.subH) {
        if (!r.grid || (r.grid.get(sx, sy) & COLLIDE_BLANK) === 0) {
          this.lastExplicitRoom = r
          return r
        }
        if (blankFallback === null) blankFallback = r
      }
    }
    return blankFallback
  }

  setCollisionFallback(
    fn: ((x: number, y: number) => boolean) | undefined,
    getCollisionRevision?: (() => number) | undefined,
  ): void {
    this.gridState.isSubTileBlocked = fn
    this.getCollisionRevision = getCollisionRevision
    this.lastRefreshedRevision = -1
    this.gridState.terrainRevision++
  }

  clear(): void {
    this.roomsByKey.clear()
    this.synthRoomsByKey.clear()
    this.populatedSynthCenters.clear()
    this.hasExplicitRooms = false
    this.lastExplicitRoom = null
    this.lastRefreshedRevision = -1
    this.gridState.terrainRevision++
  }

  /** Replace all rooms with a list of explicit rooms (and wire `adjacentRooms`). */
  setExplicitRooms(rooms: readonly PathRoom[]): void {
    this.roomsByKey.clear()
    this.synthRoomsByKey.clear()
    this.populatedSynthCenters.clear()
    this.hasExplicitRooms = rooms.length > 0
    this.lastExplicitRoom = null
    this.lastRefreshedRevision = -1
    this.gridState.terrainRevision++
    for (const r of rooms) {
      this.roomsByKey.set(this.roomKey(r.subX, r.subY), r)
    }
    this.relinkAdjacentRooms()
  }

  /** Add or update a revealed room (`0x07`) and re-link `adjacentRooms`. */
  upsertRoom(room: PathRoom): void {
    if (!this.hasExplicitRooms && this.synthRoomsByKey.size > 0) {
      for (const r of this.synthRoomsByKey.values()) {
        this.roomsByKey.set(this.roomKey(r.subX, r.subY), r)
      }
      this.synthRoomsByKey.clear()
      this.populatedSynthCenters.clear()
    }
    this.hasExplicitRooms = true
    this.lastExplicitRoom = null
    this.roomsByKey.set(this.roomKey(room.subX, room.subY), room)
    this.relinkAdjacentRooms()
  }

  /** Remove a hidden room (`0x08`) and re-link `adjacentRooms`. */
  removeRoomAt(subX: number, subY: number): void {
    if (this.roomsByKey.delete(this.roomKey(subX, subY))) {
      this.lastExplicitRoom = null
      this.relinkAdjacentRooms()
    }
  }

  private relinkAdjacentRooms(): void {
    const adj = buildAdjacentRoomLists([...this.roomsByKey.values()])
    for (const [room, list] of adj) {
      ;(room as { adjacentRooms: readonly PathRoom[] }).adjacentRooms = list
    }
  }

  private relinkSingleSyntheticRoom(room: PathRoom): void {
    const near: PathRoom[] = []
    const gx = Math.floor(room.subX / SYNTH_ROOM_SIZE)
    const gy = Math.floor(room.subY / SYNTH_ROOM_SIZE)
    for (let dy = -1; dy <= 1; dy++) {
      const ngy = gy + dy
      if (ngy < 0) continue
      const yBits = ngy & 0x7fff
      for (let dx = -1; dx <= 1; dx++) {
        const ngx = gx + dx
        if (ngx < 0) continue
        const neighbor = this.synthRoomsByKey.get(((ngx & 0x7fff) << 15) | yBits)
        if (neighbor !== undefined) near.push(neighbor)
      }
    }
    ;(room as { adjacentRooms: readonly PathRoom[] }).adjacentRooms = near
  }

  /**
   * Mark synthetic rooms' base terrain masks (`0x0001`) for lazy re-sampling from `isSubTileBlocked`
   * when unit tests or area updates toggle sub-tile walls dynamically (#882).
   */
  refreshSyntheticObstacles(force = false): void {
    if (this.hasExplicitRooms || !this.gridState.isSubTileBlocked) return
    if (force) {
      if (this.getCollisionRevision) {
        this.lastRefreshedRevision = this.getCollisionRevision()
      }
      this.gridState.terrainRevision++
      return
    }
    if (this.getCollisionRevision) {
      const rev = this.getCollisionRevision()
      if (rev === this.lastRefreshedRevision) return
      const hadPreviousRevision = this.lastRefreshedRevision !== -1
      this.lastRefreshedRevision = rev
      this.gridState.terrainRevision++
      if (hadPreviousRevision && this.getActiveAnchors) {
        for (const pos of this.getActiveAnchors()) {
          const sx = Math.floor(pos.x)
          const sy = Math.floor(pos.y)
          if (sx < 0 || sy < 0) continue
          const room = this.synthRoomsByKey.get(packSynthRoomKey(sx, sy))
          room?.grid?.get(sx, sy)
        }
      }
      return
    }
    this.gridState.terrainRevision++
  }

  /**
   * Find the `PathRoom` containing `(x, y)` (`0x6FAB1400` + `#11010`).
   * If no explicit rooms are loaded, lazily creates a 5x5 neighborhood of synthetic `PathRoom`s.
   */
  findOrCreateRoomAt(x: number, y: number, hintRoom: PathRoom | null = null): PathRoom | null {
    const sx = Math.floor(x)
    const sy = Math.floor(y)
    if (!this.hasExplicitRooms) {
      this.refreshSyntheticObstacles()
      if (sx >= 0 && sy >= 0) {
        const centerKey = packSynthRoomKey(sx, sy)
        if (this.populatedSynthCenters.has(centerKey)) {
          const existing = this.synthRoomsByKey.get(centerKey)
          if (existing !== undefined) {
            return existing
          }
        }
        return this.ensureSyntheticNeighborhood(sx, sy)
      }
    }
    let blankFallback: PathRoom | null = null
    if (hintRoom) {
      const found = DUNGEON_GetRoomAtPosition(hintRoom, sx, sy)
      if (found) {
        if (!this.hasExplicitRooms || !found.grid || (found.grid.get(sx, sy) & COLLIDE_BLANK) === 0) {
          return found
        }
        blankFallback = found
      }
    }
    const scanMap = this.hasExplicitRooms ? this.roomsByKey : this.synthRoomsByKey
    for (const r of scanMap.values()) {
      if (sx >= r.subX && sx < r.subX + r.subW && sy >= r.subY && sy < r.subY + r.subH) {
        if (!this.hasExplicitRooms || !r.grid || (r.grid.get(sx, sy) & COLLIDE_BLANK) === 0) {
          return r
        }
        if (blankFallback === null) blankFallback = r
      }
    }
    if (blankFallback !== null) return blankFallback
    if (this.hasExplicitRooms) {
      return null
    }
    return this.ensureSyntheticNeighborhood(sx, sy)
  }

  private pruneDistantSyntheticRooms(focusRx: number, focusRy: number): boolean {
    if (this.hasExplicitRooms || this.synthRoomsByKey.size < MAX_SYNTH_ROOMS_BEFORE_PRUNE) {
      return false
    }
    const anchorRooms: Array<{ readonly rx: number; readonly ry: number }> = [
      { rx: focusRx, ry: focusRy },
    ]
    if (this.getActiveAnchors) {
      for (const pos of this.getActiveAnchors()) {
        const ax = Math.floor(pos.x / SYNTH_ROOM_SIZE) * SYNTH_ROOM_SIZE
        const ay = Math.floor(pos.y / SYNTH_ROOM_SIZE) * SYNTH_ROOM_SIZE
        anchorRooms.push({ rx: ax, ry: ay })
      }
    }
    const maxDist = SYNTH_ROOM_SIZE * 2
    let removed = false
    for (const [key, room] of this.synthRoomsByKey) {
      let keep = false
      for (let i = 0; i < anchorRooms.length; i++) {
        const a = anchorRooms[i]!
        if (
          Math.abs(room.subX - a.rx) <= maxDist &&
          Math.abs(room.subY - a.ry) <= maxDist
        ) {
          keep = true
          break
        }
      }
      if (!keep) {
        this.synthRoomsByKey.delete(key)
        removed = true
      }
    }
    if (removed) {
      this.populatedSynthCenters.clear()
    }
    return removed
  }

  private ensureSyntheticNeighborhood(sx: number, sy: number): PathRoom {
    this.refreshSyntheticObstacles()
    const baseGx = Math.floor(sx / SYNTH_ROOM_SIZE)
    const baseGy = Math.floor(sy / SYNTH_ROOM_SIZE)
    const baseRx = baseGx * SYNTH_ROOM_SIZE
    const baseRy = baseGy * SYNTH_ROOM_SIZE
    const pruned = this.pruneDistantSyntheticRooms(baseRx, baseRy)
    const addedRooms: PathRoom[] = []
    const isBlocked = this.gridState.isSubTileBlocked
    const canPresampleFocal =
      isBlocked !== undefined &&
      this.getCollisionRevision !== undefined &&
      (this.hasCollisionData === undefined || this.hasCollisionData())
    for (let dy = -2; dy <= 2; dy++) {
      const gy = baseGy + dy
      if (gy < 0) continue
      const ry = gy * SYNTH_ROOM_SIZE
      const yBits = gy & 0x7fff
      for (let dx = -2; dx <= 2; dx++) {
        const gx = baseGx + dx
        if (gx < 0) continue
        const key = ((gx & 0x7fff) << 15) | yBits
        if (!this.synthRoomsByKey.has(key)) {
          const rx = gx * SYNTH_ROOM_SIZE
          let mask: Uint16Array | null = null
          let sampledRev: Int32Array | null = null
          if (dx === 0 && dy === 0 && canPresampleFocal && isBlocked !== undefined) {
            mask = new Uint16Array(SYNTH_ROOM_CELLS)
            sampledRev = new Int32Array(SYNTH_ROOM_CELLS)
            const rev = this.gridState.terrainRevision
            for (let ly = 0; ly < SYNTH_ROOM_SIZE; ly++) {
              const wy = ry + ly
              const rowOffset = ly * SYNTH_ROOM_SIZE
              for (let lx = 0; lx < SYNTH_ROOM_SIZE; lx++) {
                const idx = rowOffset + lx
                sampledRev[idx] = rev
                if (isBlocked(rx + lx, wy)) {
                  mask[idx] = 0x0001
                }
              }
            }
          }
          const grid = new SyntheticPathCollisionGrid(rx, ry, this.gridState, mask, sampledRev)
          const room: PathRoom = {
            subX: rx,
            subY: ry,
            subW: SYNTH_ROOM_SIZE,
            subH: SYNTH_ROOM_SIZE,
            isTown: false,
            grid,
            adjacentRooms: [],
          }
          this.synthRoomsByKey.set(key, room)
          addedRooms.push(room)
        }
      }
    }
    const centerKey = ((baseGx & 0x7fff) << 15) | (baseGy & 0x7fff)
    this.populatedSynthCenters.add(centerKey)
    if (pruned) {
      for (const room of this.synthRoomsByKey.values()) {
        this.relinkSingleSyntheticRoom(room)
      }
    } else if (addedRooms.length > 0) {
      const toRelink = new Set<PathRoom>()
      for (let i = 0; i < addedRooms.length; i++) {
        const added = addedRooms[i]!
        const agx = Math.floor(added.subX / SYNTH_ROOM_SIZE)
        const agy = Math.floor(added.subY / SYNTH_ROOM_SIZE)
        for (let dy = -1; dy <= 1; dy++) {
          const ngy = agy + dy
          if (ngy < 0) continue
          const yBits = ngy & 0x7fff
          for (let dx = -1; dx <= 1; dx++) {
            const ngx = agx + dx
            if (ngx < 0) continue
            const neighbor = this.synthRoomsByKey.get(((ngx & 0x7fff) << 15) | yBits)
            if (neighbor !== undefined) toRelink.add(neighbor)
          }
        }
      }
      for (const room of toRelink) {
        this.relinkSingleSyntheticRoom(room)
      }
    }
    return this.synthRoomsByKey.get(centerKey)!
  }

  private roomKey(subX: number, subY: number): string {
    return `${subX},${subY}`
  }
}
