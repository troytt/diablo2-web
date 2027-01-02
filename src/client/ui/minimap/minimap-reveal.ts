import {
  AUTOMAP_REVEAL_DISTANCE_THRESHOLD,
  AUTOMAP_SPATIAL_BUCKET_SHIFT,
  AUTOMAP_TILE_SEEN_FLAG_113C,
  REVEAL_RADIUS,
  ROOM_SIZE_CELLS,
  computeAutomapRevealDistance,
} from './automap-constants.ts'
import type { AutomapCell } from '../../../common/formats/automap-table.ts'
import type { AutomapDrlgRoom113c, MinimapContext, MinimapLevel, SpatialAutomapCellsIndex } from './minimap-context.ts'

export function packWorldCell(worldCellX: number, worldCellY: number): number {
  return (((worldCellY & 0xffff) << 16) | (worldCellX & 0xffff)) >>> 0
}

export function getWorldExploredSet(mm: MinimapContext, layerKey: string): Set<number> {
  let set = mm.exploredWorldTilesByLayer.get(layerKey)
  if (!set) {
    set = new Set<number>()
    mm.exploredWorldTilesByLayer.set(layerKey, set)
  }
  return set
}

/**
 * The explored bytes for a level, created on first use.
 */
export function seenFor(mm: MinimapContext, level: MinimapLevel): Uint8Array {
  let seen = mm.explored.get(level.key)
  if (seen === undefined || seen.length !== level.cellsX * level.cellsY) {
    seen = new Uint8Array(level.cellsX * level.cellsY)
    mm.explored.set(level.key, seen)
    mm.preRevealedTownLevels.delete(level.key)
    mm.lastRevealCellPos.delete(level.key)
  }
  return seen
}

/**
 * Returns whether a specific cell `(cellX, cellY)` in `level` has been revealed.
 */
export function isCellExplored(
  mm: MinimapContext,
  level: MinimapLevel,
  cellX: number,
  cellY: number,
): boolean {
  if (cellX >= 0 && cellY >= 0 && cellX < level.cellsX && cellY < level.cellsY) {
    const seen = seenFor(mm, level)
    if (seen[cellY * level.cellsX + cellX] !== 0) return true
  }
  if (level.layerKey !== undefined) {
    const worldSet = mm.exploredWorldTilesByLayer.get(level.layerKey)
    if (worldSet !== undefined && worldSet.size > 0) {
      const tileOriginX = level.tileOriginX ?? 0
      const tileOriginY = level.tileOriginY ?? 0
      return worldSet.has(packWorldCell(tileOriginX + cellX, tileOriginY + cellY))
    }
  }
  return false
}

/**
 * Marks the player's current room and adjacent 3×3 rooms as explored once the player
 * has moved at least `AUTOMAP_REVEAL_DISTANCE_THRESHOLD` (`160` sub-units) in octile distance
 * (`AUTOMAP_UpdateVisibility` @ `0x6fb12af0` & `AUTOMAP_RevealRoom` @ `0x6fb12580`).
 *
 * @param level - the level being walked.
 * @param cellX - the player's cell X.
 * @param cellY - the player's cell Y.
 * @param playerWorldX - optional exact sub-unit X (defaults to `cellX * 80`).
 * @param playerWorldY - optional exact sub-unit Y (defaults to `cellY * 80`).
 * @param force - if true, bypasses the octile distance threshold check.
 * @returns `true` if a reveal pass was executed, `false` if skipped by the octile threshold.
 */
export function revealMinimap(
  mm: MinimapContext,
  level: MinimapLevel,
  cellX: number,
  cellY: number,
  playerWorldX?: number,
  playerWorldY?: number,
  force = false,
): boolean {
  // D2Client.dll 0x6FB12AF0..0x6FB12B05 (`[0x6FBCC204]`): decrement post-warp delay counter & skip while > 0.
  if (!force && mm.revealDelayCounter > 0) {
    mm.revealDelayCounter -= 1
    return false
  }

  const subX = playerWorldX !== undefined ? Math.trunc(playerWorldX) : Math.trunc(cellX * 80)
  const subY = playerWorldY !== undefined ? Math.trunc(playerWorldY) : Math.trunc(cellY * 80)

  const lastPos = mm.lastRevealSubPos.get(level.key)
  if (!force && lastPos !== undefined && level.preRevealTown !== true) {
    const dist = computeAutomapRevealDistance(subX - lastPos.x, subY - lastPos.y)
    if (dist < AUTOMAP_REVEAL_DISTANCE_THRESHOLD) {
      return false
    }
  }
  if (lastPos !== undefined) {
    lastPos.x = subX
    lastPos.y = subY
  } else {
    mm.lastRevealSubPos.set(level.key, { x: subX, y: subY })
  }

  const seen = seenFor(mm, level)
  let roomSet = mm.revealedRoomsByLevel.get(level.key)
  if (!roomSet) {
    roomSet = new Set<string>()
    mm.revealedRoomsByLevel.set(level.key, roomSet)
  }

  const roomX = Math.floor(cellX / ROOM_SIZE_CELLS)
  const roomY = Math.floor(cellY / ROOM_SIZE_CELLS)
  const maxRoomX = Math.max(0, Math.ceil(level.cellsX / ROOM_SIZE_CELLS) - 1)
  const maxRoomY = Math.max(0, Math.ceil(level.cellsY / ROOM_SIZE_CELLS) - 1)
  const tileOriginX = level.tileOriginX ?? 0
  const tileOriginY = level.tileOriginY ?? 0
  const worldSet =
    level.layerKey !== undefined ? getWorldExploredSet(mm, level.layerKey) : null
  const isTileSeenByRenderer113c = (tx: number, ty: number): boolean => {
    if (force || !level.seenTiles) return true
    const idx = ty * level.cellsX + tx
    if (level.seenTiles instanceof Set) {
      return level.seenTiles.has(idx)
    }
    const val = (level.seenTiles as Uint8Array | Uint32Array)[idx] ?? 0
    return level.seenTiles instanceof Uint32Array
      ? (val & AUTOMAP_TILE_SEEN_FLAG_113C) !== 0
      : val !== 0
  }

  // Per D2Common.dll DRLGPRESET_GenerateLevel (0x6FD886F0 lines 1803-1823),
  // preset town levels (1, 40, 75, 103, 109) invoke pfAutomap across all rooms upon generation.
  // Also triggered when automap-reveal plugin mode is 'level' or 'act' (#789).
  if (level.preRevealTown === true) {
    if (!mm.preRevealedTownLevels.has(level.key)) {
      seen.fill(1)
      for (let ry = 0; ry <= maxRoomY; ry += 1) {
        for (let rx = 0; rx <= maxRoomX; rx += 1) {
          roomSet.add(`${rx},${ry}`)
        }
      }
      if (worldSet !== null) {
        for (let y = 0; y < level.cellsY; y += 1) {
          for (let x = 0; x < level.cellsX; x += 1) {
            worldSet.add(packWorldCell(tileOriginX + x, tileOriginY + y))
          }
        }
      }
      mm.preRevealedTownLevels.add(level.key)
    }
    if (worldSet !== null) {
      const prevCell = mm.lastRevealCellPos.get(level.key)
      if (prevCell === undefined || prevCell.cellX !== cellX || prevCell.cellY !== cellY) {
        if (prevCell !== undefined) {
          prevCell.cellX = cellX
          prevCell.cellY = cellY
        } else {
          mm.lastRevealCellPos.set(level.key, { cellX, cellY })
        }
        // Also reveal the 3x3 room neighborhood in worldSet when the player's cell changes so adjacent
        // outdoor level tiles right outside the town gate are smoothly revealed as the player approaches.
        for (let ry = roomY - 1; ry <= roomY + 1; ry += 1) {
          for (let rx = roomX - 1; rx <= roomX + 1; rx += 1) {
            const startX = rx * ROOM_SIZE_CELLS
            const endX = startX + ROOM_SIZE_CELLS
            const startY = ry * ROOM_SIZE_CELLS
            const endY = startY + ROOM_SIZE_CELLS
            for (let y = startY; y < endY; y += 1) {
              for (let x = startX; x < endX; x += 1) {
                worldSet.add(packWorldCell(tileOriginX + x, tileOriginY + y))
              }
            }
          }
        }
      }
    }
    mm.lastRenderStats.revealedRooms = roomSet.size
    return true
  }

  const prevCell = mm.lastRevealCellPos.get(level.key)
  if (!force && prevCell !== undefined && prevCell.cellX === cellX && prevCell.cellY === cellY && !level.seenTiles) {
    mm.lastRenderStats.revealedRooms = roomSet.size
    return true
  }
  if (prevCell !== undefined) {
    prevCell.cellX = cellX
    prevCell.cellY = cellY
  } else {
    mm.lastRevealCellPos.set(level.key, { cellX, cellY })
  }

  // D2Client.dll 0x6FB12BC2..0x6FB12C14: when real DRLG room adjacency is available,
  // fetch adjacent rooms matching `automapLayerId` (`D2Common.#10383` + `#10749->+0x8`)
  // and reveal only tiles marked seen (`0x20000`) when `!force`.
  if (level.drlgRooms && level.drlgRooms.length > 0) {
    const currentRoom = level.drlgRooms.find(
      (r) => cellX >= r.x && cellX < r.x + r.w && cellY >= r.y && cellY < r.y + r.h,
    )
    if (currentRoom) {
      const targetLayer = level.automapLayerId ?? currentRoom.automapLayerId
      const byId = new Map<number | string, AutomapDrlgRoom113c>()
      for (let i = 0; i < level.drlgRooms.length; i += 1) {
        const r = level.drlgRooms[i]!
        byId.set(r.id, r)
      }
      const roomsToReveal: AutomapDrlgRoom113c[] = []
      if (currentRoom.automapLayerId === targetLayer) {
        roomsToReveal.push(currentRoom)
      }
      for (let i = 0; i < currentRoom.adjacentRoomIds.length; i += 1) {
        const adj = byId.get(currentRoom.adjacentRoomIds[i]!)
        if (adj && adj.automapLayerId === targetLayer) {
          roomsToReveal.push(adj)
        }
      }
      for (let ri = 0; ri < roomsToReveal.length; ri += 1) {
        const r = roomsToReveal[ri]!
        roomSet.add(`drlg:${String(r.id)}`)
        const startX = Math.max(0, Math.trunc(r.x))
        const endX = Math.min(level.cellsX, Math.trunc(r.x + r.w))
        const startY = Math.max(0, Math.trunc(r.y))
        const endY = Math.min(level.cellsY, Math.trunc(r.y + r.h))
        for (let y = startY; y < endY; y += 1) {
          const rowOffset = y * level.cellsX
          for (let x = startX; x < endX; x += 1) {
            if (!isTileSeenByRenderer113c(x, y)) continue
            seen[rowOffset + x] = 1
            if (worldSet !== null) {
              worldSet.add(packWorldCell(tileOriginX + x, tileOriginY + y))
            }
          }
        }
      }
      mm.lastRenderStats.revealedRooms = roomSet.size
      return true
    }
  }

  // Fallback for synthetic levels without `drlgRooms`: reveal 3x3 fixed 8x8 rooms (still honoring `seenTiles` if supplied)
  for (let ry = Math.max(0, roomY - 1); ry <= Math.min(maxRoomY, roomY + 1); ry += 1) {
    for (let rx = Math.max(0, roomX - 1); rx <= Math.min(maxRoomX, roomX + 1); rx += 1) {
      roomSet.add(`${rx},${ry}`)
      const startX = rx * ROOM_SIZE_CELLS
      const endX = Math.min(level.cellsX, startX + ROOM_SIZE_CELLS)
      const startY = ry * ROOM_SIZE_CELLS
      const endY = Math.min(level.cellsY, startY + ROOM_SIZE_CELLS)
      for (let y = startY; y < endY; y += 1) {
        const rowOffset = y * level.cellsX
        for (let x = startX; x < endX; x += 1) {
          if (!isTileSeenByRenderer113c(x, y)) continue
          seen[rowOffset + x] = 1
        }
      }
    }
  }

  if (worldSet !== null) {
    for (let ry = roomY - 1; ry <= roomY + 1; ry += 1) {
      for (let rx = roomX - 1; rx <= roomX + 1; rx += 1) {
        const startX = rx * ROOM_SIZE_CELLS
        const endX = startX + ROOM_SIZE_CELLS
        const startY = ry * ROOM_SIZE_CELLS
        const endY = startY + ROOM_SIZE_CELLS
        for (let y = startY; y < endY; y += 1) {
          for (let x = startX; x < endX; x += 1) {
            if (x >= 0 && x < level.cellsX && y >= 0 && y < level.cellsY && !isTileSeenByRenderer113c(x, y)) continue
            worldSet.add(packWorldCell(tileOriginX + x, tileOriginY + y))
          }
        }
      }
    }
  }

  // Also ensure the circular REVEAL_RADIUS neighborhood is marked for boundary continuity (skipped when `seenTiles` gates exact visibility)
  if (!level.seenTiles) {
    for (let dy = -REVEAL_RADIUS; dy <= REVEAL_RADIUS; dy += 1) {
      const y = cellY + dy
      for (let dx = -REVEAL_RADIUS; dx <= REVEAL_RADIUS; dx += 1) {
        if (dx * dx + dy * dy > REVEAL_RADIUS * REVEAL_RADIUS) continue
        const x = cellX + dx
        if (x >= 0 && x < level.cellsX && y >= 0 && y < level.cellsY) {
          seen[y * level.cellsX + x] = 1
        }
        if (worldSet !== null) {
          worldSet.add(packWorldCell(tileOriginX + x, tileOriginY + y))
        }
      }
    }
  }

  mm.lastRenderStats.revealedRooms = roomSet.size
  return true
}

/**
 * Immediately reveals all cells and rooms for `level` without requiring movement or level change (#789).
 */
export function revealAllCurrentLevel(mm: MinimapContext, level: MinimapLevel): void {
  const seen = seenFor(mm, level)
  let roomSet = mm.revealedRoomsByLevel.get(level.key)
  if (!roomSet) {
    roomSet = new Set<string>()
    mm.revealedRoomsByLevel.set(level.key, roomSet)
  }
  if (!mm.preRevealedTownLevels.has(level.key)) {
    seen.fill(1)
    const maxRoomX = Math.max(0, Math.ceil(level.cellsX / ROOM_SIZE_CELLS) - 1)
    const maxRoomY = Math.max(0, Math.ceil(level.cellsY / ROOM_SIZE_CELLS) - 1)
    for (let ry = 0; ry <= maxRoomY; ry += 1) {
      for (let rx = 0; rx <= maxRoomX; rx += 1) {
        roomSet.add(`${rx},${ry}`)
      }
    }
    if (level.layerKey !== undefined) {
      const worldSet = getWorldExploredSet(mm, level.layerKey)
      const tileOriginX = level.tileOriginX ?? 0
      const tileOriginY = level.tileOriginY ?? 0
      for (let y = 0; y < level.cellsY; y += 1) {
        for (let x = 0; x < level.cellsX; x += 1) {
          worldSet.add(packWorldCell(tileOriginX + x, tileOriginY + y))
        }
      }
    }
    mm.preRevealedTownLevels.add(level.key)
  }
  mm.lastRenderStats.revealedRooms = roomSet.size
}

/**
 * How much of a level has been seen (`0..1`).
 */
export function exploredFraction(mm: MinimapContext, level: MinimapLevel): number {
  const seen = seenFor(mm, level)
  let count = 0
  for (const value of seen) count += value
  return seen.length === 0 ? 0 : count / seen.length
}

/**
 * Checks whether an `AutomapCell` lies in an explored tile of `level`.
 */
export function isAutomapCellRevealed(
  mm: MinimapContext,
  level: MinimapLevel,
  seen: Uint8Array,
  cell: AutomapCell,
  worldSetOverride?: Set<number>,
): boolean {
  if (level.cellsX <= 0 || level.cellsY <= 0) return false
  if (cell.preRevealed === true) return true
  if (cell.preRevealed === undefined && level.preRevealTown === true) return true
  let cellX = cell.cellX
  let cellY = cell.cellY
  if (typeof cellX !== 'number' || !Number.isFinite(cellX) || typeof cellY !== 'number' || !Number.isFinite(cellY)) {
    const isoX = (cell.xPixel * 10) / 16
    const isoY = (cell.yPixel * 10) / 8
    cellX = Math.floor(Math.round((isoX + isoY) / 2) / 5)
    cellY = Math.floor(Math.round((isoY - isoX) / 2) / 5)
    ;(cell as { cellX?: number; cellY?: number }).cellX = cellX
    ;(cell as { cellY?: number }).cellY = cellY
  }
  if (cellX >= 0 && cellX < level.cellsX && cellY >= 0 && cellY < level.cellsY) {
    if (seen[cellY * level.cellsX + cellX] !== 0) return true
  }
  const worldSet =
    worldSetOverride !== undefined
      ? worldSetOverride
      : level.layerKey !== undefined
        ? mm.exploredWorldTilesByLayer.get(level.layerKey)
        : undefined
  if (worldSet !== undefined && worldSet.size > 0) {
    const tileOriginX = level.tileOriginX ?? 0
    const tileOriginY = level.tileOriginY ?? 0
    return worldSet.has(packWorldCell(tileOriginX + cellX, tileOriginY + cellY))
  }
  return false
}

/**
 * Builds or retrieves a cached `128x128` `(xPixel, yPixel)` spatial bucket index
 * for `cells` so `drawLayerCells` only visits cells near the active viewport (`#1319`).
 */
export function getOrBuildSpatialIndex(mm: MinimapContext, cells: readonly AutomapCell[]): SpatialAutomapCellsIndex {
  const cached = mm.spatialIndexByLayerArray.get(cells)
  if (cached !== undefined) {
    return cached
  }
  const buckets = new Map<number, AutomapCell[]>()
  const waypointCells307Or618: AutomapCell[] = []
  const waypointCells307: AutomapCell[] = []
  let minBx = 0x7fffffff
  let maxBx = -0x80000000
  let minBy = 0x7fffffff
  let maxBy = -0x80000000
  for (let i = 0; i < cells.length; i += 1) {
    const cell = cells[i]!
    if (typeof cell.cellX !== 'number' || !Number.isFinite(cell.cellX) || typeof cell.cellY !== 'number' || !Number.isFinite(cell.cellY)) {
      const isoX = (cell.xPixel * 10) / 16
      const isoY = (cell.yPixel * 10) / 8
      ;(cell as { cellX?: number; cellY?: number }).cellX = Math.floor(Math.round((isoX + isoY) / 2) / 5)
      ;(cell as { cellY?: number }).cellY = Math.floor(Math.round((isoY - isoX) / 2) / 5)
    }
    if ((cell.fSaved ?? 0) === 0) {
      if (cell.cellNo === 307) {
        waypointCells307.push(cell)
        waypointCells307Or618.push(cell)
      } else if (cell.cellNo === 618) {
        waypointCells307Or618.push(cell)
      }
    }
    const bx = cell.xPixel >> AUTOMAP_SPATIAL_BUCKET_SHIFT
    const by = cell.yPixel >> AUTOMAP_SPATIAL_BUCKET_SHIFT
    if (bx < minBx) minBx = bx
    if (bx > maxBx) maxBx = bx
    if (by < minBy) minBy = by
    if (by > maxBy) maxBy = by
    const key = (((by & 0xffff) << 16) | (bx & 0xffff)) >>> 0
    let bucket = buckets.get(key)
    if (bucket === undefined) {
      bucket = [cell]
      buckets.set(key, bucket)
    } else {
      bucket.push(cell)
    }
  }
  if (cells.length === 0) {
    minBx = 0
    maxBx = -1
    minBy = 0
    maxBy = -1
  }
  const index: SpatialAutomapCellsIndex = {
    buckets,
    minBx,
    maxBx,
    minBy,
    maxBy,
    waypointCells307Or618,
    waypointCells307,
  }
  mm.spatialIndexByLayerArray.set(cells, index)
  return index
}
