/**
 * Session Level Navigation, Cross-Area Neighbour Prefetching, Sub-Tile Collision,
 * Active Area Synchronization, Quest Object Proximity Triggers, and Town Detection
 * (`src/client/session/session-level-navigation.ts`).
 *
 * Extracted from `src/client/session/online-session.ts` (Phase 3 — Step 3.5, Refs #985).
 * Strict import boundary: imports only from `src/netproto/index.ts` (never `bncs/mcp/d2gs/crypto`).
 */

import {
  unitTypeToId,
  type ServerEvent,
  type StateSetEntry,
  type UnitType,
} from '../../netproto/index.ts'
import {
  COLLIDE_BLANK,
  COLLIDE_MASK_INVALID,
  COLLIDE_MASK_PLAYER_PATH,
  COLLIDE_WALL,
} from '../../common/world/d2map.ts'
import {
  getMissileTerrainCollisionMask113c,
  toSubTileInt,
  type PathCollisionGrid,
  type PathRoom,
} from '../../common/path/index.ts'
import { isObjectInInteractRange113c } from '../../common/world/objects-meta.ts'
import { isTownLevel } from '../../common/world/scene-population.ts'
import { isWithinNpcInteractTether113c } from '../input/click-rules-113c.ts'
import { periodOfDayToSoundEnvironTod113c } from '../audio/sound-environ-113c.ts'
import type { LevelRoomView, LevelView } from '../map/level-view.ts'
import type { ServerPositionSource } from '../../common/path/movement-predictor.ts'
import { resolveAutomapLayerId113c } from '../ui/minimap.ts'
import type { SceneAmbientState } from '../view/scene-source.ts'
import type { ClientUnit } from '../world/client-unit.ts'
import { SETFUNC_FADE_STATES } from '../world/quest-fx-data-113c.ts'
import { HORADRIC_ORIFICE_OBJECT_CLASS } from '../world/quest-fx-horadric-113c.ts'
import { HELLFORGE_OBJECT_CLASS } from '../world/quest-fx-hellforge-113c.ts'
import {
  FROZEN_ANYA_INTERACT_OBJECT_CLASS,
  FROZEN_ANYA_OBJECT_CLASS,
  TAINTED_SUN_ALTAR_OBJECT_CLASS,
} from '../world/quest-fx-tainted-anya-baal-113c.ts'
import { NIHLATHAK_MONSTER_CLASS } from '../world/boss-death-cltdo-113c.ts'
import {
  resolveRoomAmbient,
  STONE_ALPHA_OBJECT_CLASS,
} from '../world/quest-fx-light.ts'
import type { SessionLevelNavigationHost } from './session-context.ts'

export type { SessionLevelNavigationHost }

interface LevelViewCollisionCompat {
  readonly collision?: Uint16Array | undefined
  readonly collisionMask?: Uint16Array | undefined
  readonly collisionMasks?: Uint16Array | undefined
  readonly isWalkableWorldSubTile?: ((subX: number, subY: number) => boolean) | undefined
}

function readLevelViewCollisionMask(view: LevelView): Uint16Array | undefined {
  const compat: LevelViewCollisionCompat = view
  return compat.collision ?? compat.collisionMask ?? compat.collisionMasks
}

function callLevelViewIsWalkable(
  view: LevelView,
  subX: number,
  subY: number,
): boolean | undefined {
  const compat: LevelViewCollisionCompat = view
  return typeof compat.isWalkableWorldSubTile === 'function'
    ? compat.isWalkableWorldSubTile(subX, subY)
    : undefined
}

const COLLISION_VIEW_BORDER_MARGIN_SUBTILES = 40

interface TickCollisionViewCacheEntry {
  tick: number
  areaId: number
  subX: number
  subY: number
  revealedAreas: readonly number[]
  view: LevelView | null | undefined
}

const tickCollisionViewCache = new WeakMap<object, TickCollisionViewCacheEntry>()

function areasEqual(a: readonly number[] | null | undefined, b: readonly number[]): boolean {
  if (a === b) return true
  if (a === null || a === undefined || a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function isInteriorSolidViewCell(view: LevelView, subX: number, subY: number): boolean {
  const localX = Math.floor(subX - (view.subOriginX ?? 0))
  const localY = Math.floor(subY - (view.subOriginY ?? 0))
  if (
    localX < COLLISION_VIEW_BORDER_MARGIN_SUBTILES ||
    localY < COLLISION_VIEW_BORDER_MARGIN_SUBTILES ||
    localX >= view.subWidth - COLLISION_VIEW_BORDER_MARGIN_SUBTILES ||
    localY >= view.subHeight - COLLISION_VIEW_BORDER_MARGIN_SUBTILES
  ) {
    return false
  }
  const word = getSubTileCollisionWordInView(view, subX, subY)
  return (word & COLLIDE_BLANK) === 0 && (word & COLLIDE_MASK_INVALID) !== COLLIDE_MASK_INVALID
}

export function isWorldSubTileBlocked(
  host: SessionLevelNavigationHost,
  subX: number,
  subY: number,
): boolean {
  const activeView = host.resolveCollisionLevelView()
  // 1.13c Parity: Missing LevelView or out-of-bounds sub-tiles must fail closed (blocked = true).
  if (!activeView) {
    return (
      host.levelView !== undefined ||
      host.world.areaId > 0 ||
      host.world.getRevealedAreaIds().length > 0 ||
      Boolean(host.mapService) ||
      Boolean(host.automapView.getLevelView())
    )
  }
  if (!host.isSubTileBlockedInView(activeView, subX, subY)) {
    return false
  }
  if (isInteriorSolidViewCell(activeView, subX, subY)) {
    return true
  }
  if (host.levelView === undefined && host.mapService) {
    const candidates = host.getCandidateAreaIds()
    if (typeof host.mapService.findAllLevelViewsAtWorldSubTile === 'function') {
      const matchingViews = host.mapService.findAllLevelViewsAtWorldSubTile(
        subX,
        subY,
        candidates,
      )
      for (const v of matchingViews) {
        if (v !== activeView && !host.isSubTileBlockedInView(v, subX, subY)) {
          return false
        }
      }
    } else if (typeof host.mapService.findLevelViewAtWorldSubTile === 'function') {
      const v = host.mapService.findLevelViewAtWorldSubTile(subX, subY, candidates)
      if (v && v !== activeView && !host.isSubTileBlockedInView(v, subX, subY)) {
        return false
      }
    }
  }
  return true
}

export function isWorldSubTileMissileBlocked(
  host: SessionLevelNavigationHost,
  subX: number,
  subY: number,
  collideType: number,
): boolean {
  if (getMissileTerrainCollisionMask113c(collideType) === 0) return false
  const activeView = host.resolveCollisionLevelView()
  if (!activeView) {
    return (
      host.levelView !== undefined ||
      host.world.areaId > 0 ||
      host.world.getRevealedAreaIds().length > 0 ||
      Boolean(host.mapService) ||
      Boolean(host.automapView.getLevelView())
    )
  }
  if (!host.isSubTileMissileBlockedInView(activeView, subX, subY, collideType)) {
    return false
  }
  if (isInteriorSolidViewCell(activeView, subX, subY)) {
    return true
  }
  if (host.levelView === undefined && host.mapService) {
    const candidates = host.getCandidateAreaIds()
    if (typeof host.mapService.findAllLevelViewsAtWorldSubTile === 'function') {
      const matchingViews = host.mapService.findAllLevelViewsAtWorldSubTile(
        subX,
        subY,
        candidates,
      )
      for (const v of matchingViews) {
        if (
          v !== activeView &&
          !host.isSubTileMissileBlockedInView(v, subX, subY, collideType)
        ) {
          return false
        }
      }
    } else if (typeof host.mapService.findLevelViewAtWorldSubTile === 'function') {
      const v = host.mapService.findLevelViewAtWorldSubTile(subX, subY, candidates)
      if (
        v &&
        v !== activeView &&
        !host.isSubTileMissileBlockedInView(v, subX, subY, collideType)
      ) {
        return false
      }
    }
  }
  return true
}

function isSubTileWithinLevelViewBounds(view: LevelView, subX: number, subY: number): boolean {
  const localX = Math.floor(subX - (view.subOriginX ?? 0))
  const localY = Math.floor(subY - (view.subOriginY ?? 0))
  return localX >= 0 && localY >= 0 && localX < view.subWidth && localY < view.subHeight
}

export function isWorldSubTileCollisionMaskBlocked(
  host: SessionLevelNavigationHost,
  subX: number,
  subY: number,
  maskBits: number,
): boolean {
  if (maskBits === 0) return false
  const activeView = host.resolveCollisionLevelView()
  if (!activeView) {
    return false
  }
  const checkInView = (v: LevelView): boolean =>
    host.isSubTileCollisionMaskBlockedInView
      ? host.isSubTileCollisionMaskBlockedInView(v, subX, subY, maskBits)
      : isSubTileCollisionMaskBlockedInView(v, subX, subY, maskBits)
  if (isSubTileWithinLevelViewBounds(activeView, subX, subY)) {
    return checkInView(activeView)
  }
  if (host.levelView === undefined && host.mapService) {
    const candidates = host.getCandidateAreaIds()
    if (typeof host.mapService.findAllLevelViewsAtWorldSubTile === 'function') {
      const matchingViews = host.mapService.findAllLevelViewsAtWorldSubTile(
        subX,
        subY,
        candidates,
      )
      for (const v of matchingViews) {
        if (v !== activeView && checkInView(v)) {
          return true
        }
      }
    } else if (typeof host.mapService.findLevelViewAtWorldSubTile === 'function') {
      const v = host.mapService.findLevelViewAtWorldSubTile(subX, subY, candidates)
      if (v && v !== activeView && checkInView(v)) {
        return true
      }
    }
  }
  return false
}

/**
 * Reads the raw 16-bit 1.13c collision mask word at `(subX, subY)` across the active `LevelView`
 * and its connected outdoor neighbour views (`D2Common.COLLISION_CheckCollisionMask` `0x6FD9B510`).
 *
 * - Returns `undefined` when no level map is configured or expected (e.g. mapless unit tests).
 * - Returns `COLLIDE_MASK_INVALID` (`0x0027`) fail-closed when a map is expected but missing,
 *   or when `(subX, subY)` falls outside every loaded view / into void.
 * - Across overlapping gate boundaries, prefers a non-void / non-wall cell from a neighbour view,
 *   matching `isWorldSubTileBlocked`.
 */
export function getWorldSubTileCollisionWord(
  host: SessionLevelNavigationHost,
  subX: number,
  subY: number,
): number | undefined {
  const activeView = host.resolveCollisionLevelView()
  if (!activeView) {
    const mapExpected =
      host.levelView !== undefined ||
      host.world.areaId > 0 ||
      host.world.getRevealedAreaIds().length > 0 ||
      Boolean(host.mapService) ||
      Boolean(host.automapView.getLevelView())
    return mapExpected ? COLLIDE_MASK_INVALID : undefined
  }
  let bestWord = COLLIDE_MASK_INVALID
  let matchedAny = false
  if (isSubTileWithinLevelViewBounds(activeView, subX, subY)) {
    bestWord = getSubTileCollisionWordInView(activeView, subX, subY)
    matchedAny = true
    if ((bestWord & (COLLIDE_BLANK | COLLIDE_WALL)) === 0) {
      return bestWord
    }
    if (isInteriorSolidViewCell(activeView, subX, subY)) {
      return bestWord
    }
  }
  if (host.levelView === undefined && host.mapService) {
    const candidates = host.getCandidateAreaIds()
    if (typeof host.mapService.findAllLevelViewsAtWorldSubTile === 'function') {
      const matchingViews = host.mapService.findAllLevelViewsAtWorldSubTile(
        subX,
        subY,
        candidates,
      )
      for (const v of matchingViews) {
        if (v === activeView || !isSubTileWithinLevelViewBounds(v, subX, subY)) continue
        const w = getSubTileCollisionWordInView(v, subX, subY)
        if (!matchedAny || (w & (COLLIDE_BLANK | COLLIDE_WALL)) === 0) {
          bestWord = w
          matchedAny = true
          if ((w & (COLLIDE_BLANK | COLLIDE_WALL)) === 0) {
            return w
          }
        }
      }
    } else if (typeof host.mapService.findLevelViewAtWorldSubTile === 'function') {
      const v = host.mapService.findLevelViewAtWorldSubTile(subX, subY, candidates)
      if (v && v !== activeView && isSubTileWithinLevelViewBounds(v, subX, subY)) {
        const w = getSubTileCollisionWordInView(v, subX, subY)
        if (!matchedAny || (w & (COLLIDE_BLANK | COLLIDE_WALL)) === 0) {
          bestWord = w
        }
      }
    }
  }
  return bestWord
}

/**
 * Check an authoritative local-player position with the 1.13c tolerance gate (D2Client
 * 0x6FADA1B0, `LocalMovementPredictor.verifyServerPosition`). The player is never moved toward
 * it: out of tolerance the client sends C2S `0x5F` with its own sub-tile, and the server
 * answers with `0x15` if it disagrees.
 *
 * `.d2cap` replay is not part of the game: it feeds no local input to the predictor and has no
 * server to answer `0x5F`, so there the local player takes the captured position directly.
 */
export function verifyLocalPlayerPosition(
  host: SessionLevelNavigationHost,
  x: number,
  y: number,
  source: ServerPositionSource,
): void {
  if (host.phaseValue === 'replay') {
    if (x !== 0 && y !== 0) host.predictor.setPosition(x, y)
    return
  }
  const inTown = host.isLocalPlayerInTown()
  // No loaded level contains the player, i.e. it has no room yet. The gate's hard branch
  // skips a unit without a room when the server position has none either
  // (0x6FAB1400 / 0x6FABC2E0), so there is nothing to verify against.
  if (inTown === null) return
  const selfUnit =
    host.world.selfId !== 0 ? host.world.getUnit('player', host.world.selfId) : undefined
  const plrMode = selfUnit?.mode
  const verdict = host.predictor.verifyServerPosition({
    x,
    y,
    source,
    rttMs: host.pingMs,
    inTown,
    ...(plrMode !== undefined ? { plrMode } : {}),
  })
  if (verdict.action === 'request-resync') {
    host.forwardCommandToAdapter({
      type: 'UpdatePlayerPos',
      x: verdict.clientX,
      y: verdict.clientY,
    })
  }
}

export function isSubTileBlockedInView(
  activeView: LevelView,
  subX: number,
  subY: number,
): boolean {
  const walkableOverride = callLevelViewIsWalkable(activeView, subX, subY)
  if (walkableOverride !== undefined) {
    return !walkableOverride
  }
  const localX = toSubTileInt(subX) - (activeView.subOriginX ?? 0)
  const localY = toSubTileInt(subY) - (activeView.subOriginY ?? 0)
  if (
    localX < 0 ||
    localY < 0 ||
    localX >= activeView.subWidth ||
    localY >= activeView.subHeight
  ) {
    return true
  }
  const idx = localY * activeView.subWidth + localX
  const collisionMask = readLevelViewCollisionMask(activeView)
  if (collisionMask) {
    const mask = collisionMask[idx] ?? 0xffff
    // 1.13c player walk mask is strictly COLLIDE_MASK_PLAYER_PATH (0x1c09); 0x0004 is missile-only.
    return (mask & 0x1c09) !== 0
  }
  if (activeView.blocked && activeView.blocked[idx] === 1) return true
  if (activeView.walkable) return activeView.walkable[idx] === 0
  return false
}

export function isSubTileMissileBlockedInView(
  activeView: LevelView,
  subX: number,
  subY: number,
  collideType = 3,
): boolean {
  const missileMask = getMissileTerrainCollisionMask113c(collideType)
  if (missileMask === 0) return false
  const localX = toSubTileInt(subX) - (activeView.subOriginX ?? 0)
  const localY = toSubTileInt(subY) - (activeView.subOriginY ?? 0)
  if (
    localX < 0 ||
    localY < 0 ||
    localX >= activeView.subWidth ||
    localY >= activeView.subHeight
  ) {
    return true
  }
  const idx = localY * activeView.subWidth + localX
  const collisionMask = readLevelViewCollisionMask(activeView)
  if (collisionMask) {
    const mask = collisionMask[idx] ?? 0xffff
    return (mask & missileMask) !== 0
  }
  const walkableOverride = callLevelViewIsWalkable(activeView, subX, subY)
  if (walkableOverride !== undefined) {
    return !walkableOverride
  }
  if (activeView.blocked && activeView.blocked[idx] === 1) return true
  if (activeView.walkable) return activeView.walkable[idx] === 0
  return false
}

/**
 * Builds a `PathRoom` backed by an independent 16-bit collision copy of `view`'s slice for `room`,
 * so `NpcMotion` simulates on real DRLG room rectangles, `isTown` flags, and full 16-bit masks
 * without mutating `LevelView.collision`.
 */
function sampleFallbackNonBlankWord(
  wx: number,
  wy: number,
  primaryView: LevelView,
  fallbackViews: readonly LevelView[] | undefined,
): number | undefined {
  if (!fallbackViews || fallbackViews.length === 0) return undefined
  for (let i = 0; i < fallbackViews.length; i += 1) {
    const fv = fallbackViews[i]!
    if (fv === primaryView || !isSubTileWithinLevelViewBounds(fv, wx, wy)) continue
    const fw = getSubTileCollisionWordInView(fv, wx, wy) & 0xffff
    if ((fw & COLLIDE_BLANK) === 0) return fw
  }
  return undefined
}

function backfillBlankExplicitRoomCells(
  room: PathRoom,
  primaryView: LevelView,
  views: readonly LevelView[],
): void {
  const grid = room.grid
  if (!grid || views.length <= 1) return
  const rx0 = room.subX
  const ry0 = room.subY
  const rx1 = rx0 + room.subW
  const ry1 = ry0 + room.subH
  let overlapping: LevelView[] | null = null
  for (let i = 0; i < views.length; i += 1) {
    const fv = views[i]!
    if (fv === primaryView) continue
    const fx0 = fv.subOriginX ?? 0
    const fy0 = fv.subOriginY ?? 0
    if (fx0 < rx1 && fy0 < ry1 && fx0 + fv.subWidth > rx0 && fy0 + fv.subHeight > ry0) {
      if (overlapping === null) overlapping = []
      overlapping.push(fv)
    }
  }
  if (overlapping === null) return
  for (let ly = 0; ly < room.subH; ly += 1) {
    const wy = ry0 + ly
    for (let lx = 0; lx < room.subW; lx += 1) {
      const wx = rx0 + lx
      const cur = grid.get(wx, wy) & 0xffff
      if ((cur & COLLIDE_BLANK) === 0) continue
      const fw = sampleFallbackNonBlankWord(wx, wy, primaryView, overlapping)
      if (fw !== undefined) {
        grid.set(wx, wy, (fw | (cur & ~COLLIDE_MASK_INVALID)) & 0xffff)
      }
    }
  }
}

export function buildPathRoomFromLevelView(
  view: LevelView,
  room: LevelRoomView,
  fallbackViews?: readonly LevelView[],
): PathRoom {
  const subX = room.worldSubX
  const subY = room.worldSubY
  const subW = Math.max(0, room.subW)
  const subH = Math.max(0, room.subH)
  const viewOx = view.subOriginX ?? 0
  const viewOy = view.subOriginY ?? 0
  const vw = view.subWidth
  const vh = view.subHeight
  const collisionMask = readLevelViewCollisionMask(view)
  const data = new Uint16Array(subW * subH)
  for (let ly = 0; ly < subH; ly += 1) {
    const vy = subY + ly - viewOy
    const dstRow = ly * subW
    if (vy < 0 || vy >= vh) {
      if (fallbackViews && fallbackViews.length > 0) {
        for (let lx = 0; lx < subW; lx += 1) {
          data[dstRow + lx] = sampleFallbackNonBlankWord(subX + lx, subY + ly, view, fallbackViews) ?? COLLIDE_MASK_INVALID
        }
      } else {
        data.fill(COLLIDE_MASK_INVALID, dstRow, dstRow + subW)
      }
      continue
    }
    const srcRow = vy * vw
    for (let lx = 0; lx < subW; lx += 1) {
      const vx = subX + lx - viewOx
      let word = 0
      if (vx < 0 || vx >= vw) {
        word = COLLIDE_MASK_INVALID
      } else if (collisionMask) {
        word = (collisionMask[srcRow + vx] ?? COLLIDE_MASK_INVALID) & 0xffff
      } else if (view.blocked && view.blocked[srcRow + vx] === 1) {
        word = (COLLIDE_MASK_INVALID | COLLIDE_MASK_PLAYER_PATH) & 0xffff
      } else if (view.walkable && view.walkable[srcRow + vx] === 0) {
        word = (COLLIDE_MASK_INVALID | COLLIDE_MASK_PLAYER_PATH) & 0xffff
      }
      if ((word & COLLIDE_BLANK) !== 0 && fallbackViews && fallbackViews.length > 0) {
        const fw = sampleFallbackNonBlankWord(subX + lx, subY + ly, view, fallbackViews)
        if (fw !== undefined) word = fw
      }
      data[dstRow + lx] = word
    }
  }
  const grid: PathCollisionGrid = {
    get(wx: number, wy: number): number {
      const lx = wx - subX
      const ly = wy - subY
      if (lx < 0 || ly < 0 || lx >= subW || ly >= subH) return COLLIDE_MASK_INVALID
      return data[ly * subW + lx]!
    },
    set(wx: number, wy: number, value: number): void {
      const lx = wx - subX
      const ly = wy - subY
      if (lx < 0 || ly < 0 || lx >= subW || ly >= subH) return
      data[ly * subW + lx] = value & 0xffff
    },
  }
  const areaId = room.areaId > 0 ? room.areaId : view.areaId
  return {
    subX,
    subY,
    subW,
    subH,
    isTown: isTownLevel(areaId),
    adjacentRooms: [],
    grid,
  }
}

/**
 * Synchronizes real `LevelRoomView` rectangles and 16-bit collision grids for `primaryView` and
 * its connected neighbours into `host.world.npcMotion`, preserving existing matching `PathRoom`
 * instances so dynamic monster footprints remain intact across seamless outdoor transitions.
 */
export function syncNpcMotionRoomsFromLevelView(
  host: SessionLevelNavigationHost,
  primaryView: LevelView,
): void {
  const views: LevelView[] = [primaryView]
  if (host.levelView === undefined && host.mapService && primaryView.areaId > 0) {
    if (typeof host.mapService.getConnectedLevelViews === 'function') {
      try {
        for (const nv of host.mapService.getConnectedLevelViews(
          primaryView.areaId,
          host.getCandidateAreaIds(),
        )) {
          if (nv && !views.includes(nv)) views.push(nv)
        }
      } catch {
        // Ignore in partial mocks
      }
    }
  }
  const rooms: PathRoom[] = []
  const seen = new Set<string>()
  const npcMotion = host.world.npcMotion
  const reuseExisting = npcMotion.hasExplicitRooms()
  for (const v of views) {
    if (!Array.isArray(v.rooms) || v.rooms.length === 0) continue
    for (const r of v.rooms) {
      if (r.subW <= 0 || r.subH <= 0) continue
      const key = `${r.worldSubX},${r.worldSubY}`
      if (seen.has(key)) continue
      seen.add(key)
      const isTown = isTownLevel(r.areaId > 0 ? r.areaId : v.areaId)
      const existing = reuseExisting ? npcMotion.getRoomByOrigin(r.worldSubX, r.worldSubY) : undefined
      if (
        existing &&
        existing.subW === r.subW &&
        existing.subH === r.subH &&
        existing.isTown === isTown
      ) {
        backfillBlankExplicitRoomCells(existing, v, views)
        rooms.push(existing)
      } else {
        rooms.push(buildPathRoomFromLevelView(v, r, views))
      }
    }
  }
  if (rooms.length === 0) return
  npcMotion.setExplicitRooms(rooms)
  host.world.reapplyObjectCollisionFootprintsToExplicitRooms()
}

export function getSubTileCollisionWordInView(
  activeView: LevelView,
  subX: number,
  subY: number,
): number {
  const localX = Math.floor(subX - (activeView.subOriginX ?? 0))
  const localY = Math.floor(subY - (activeView.subOriginY ?? 0))
  if (
    localX < 0 ||
    localY < 0 ||
    localX >= activeView.subWidth ||
    localY >= activeView.subHeight
  ) {
    return COLLIDE_MASK_INVALID
  }
  const idx = localY * activeView.subWidth + localX
  const collisionMask = readLevelViewCollisionMask(activeView)
  if (collisionMask) {
    return (collisionMask[idx] ?? COLLIDE_MASK_INVALID) & 0xffff
  }
  const walkableOverride = callLevelViewIsWalkable(activeView, subX, subY)
  if (walkableOverride !== undefined) {
    return walkableOverride ? 0 : COLLIDE_MASK_INVALID | COLLIDE_MASK_PLAYER_PATH
  }
  if (activeView.blocked && activeView.blocked[idx] === 1) {
    return COLLIDE_MASK_INVALID | COLLIDE_MASK_PLAYER_PATH
  }
  if (activeView.walkable) {
    return activeView.walkable[idx] === 0 ? COLLIDE_MASK_INVALID | COLLIDE_MASK_PLAYER_PATH : 0
  }
  return 0
}

export function isSubTileCollisionMaskBlockedInView(
  activeView: LevelView,
  subX: number,
  subY: number,
  maskBits: number,
): boolean {
  if (maskBits === 0) return false
  const localX = Math.floor(subX - (activeView.subOriginX ?? 0))
  const localY = Math.floor(subY - (activeView.subOriginY ?? 0))
  if (
    localX < 0 ||
    localY < 0 ||
    localX >= activeView.subWidth ||
    localY >= activeView.subHeight
  ) {
    return false
  }
  const idx = localY * activeView.subWidth + localX
  const collisionMask = readLevelViewCollisionMask(activeView)
  if (collisionMask) {
    const mask = collisionMask[idx] ?? 0
    return (mask & maskBits) !== 0
  }
  const walkableOverride = callLevelViewIsWalkable(activeView, subX, subY)
  if (walkableOverride !== undefined) {
    return !walkableOverride
  }
  if (activeView.blocked && activeView.blocked[idx] === 1) return true
  if (activeView.walkable) return activeView.walkable[idx] === 0
  return false
}

export function prefetchGateNeighbourLevels(
  host: SessionLevelNavigationHost,
  view: LevelView,
): void {
  if (!host.mapService || !Array.isArray(view.entrances)) return
  for (const ent of view.entrances) {
    if (ent.kind === 'gate' && ent.targetLevelId > 0 && ent.targetLevelId !== view.areaId) {
      host.knownAreaIds.add(ent.targetLevelId)
      if (typeof host.mapService.peekLevelView === 'function') {
        try {
          host.mapService.peekLevelView(ent.targetLevelId)
        } catch {
          // Ignore if target area is not available in a partial mock MapService
        }
      }
    }
  }
}

export function resolveNeighbourLevelViews(
  host: SessionLevelNavigationHost,
  primaryView: LevelView | null | undefined,
): readonly LevelView[] {
  if (!primaryView || primaryView.areaId <= 0 || host.levelView !== undefined) {
    return []
  }
  const candidateIds = host.getCandidateAreaIds()
  if (host.mapService && typeof host.mapService.getConnectedLevelViews === 'function') {
    try {
      const neighbours = host.mapService.getConnectedLevelViews(primaryView.areaId, candidateIds)
      host.applyViewRetention(primaryView, neighbours)
      return neighbours
    } catch {
      return []
    }
  }
  return []
}

/**
 * #954 view retention: keep only the active level plus its connected
 * neighbours in `MapService.loadedViewsByArea` and `AutomapView.levelViews`.
 * Without this, every area ever visited in a session stays resident (a full
 * Act 1→5 run accumulated 4+ heavyweight `LevelView`s per act — measured
 * 75.6MB for 4 areas in River of Flame). The 1.5s dwell on a stable primary
 * area prevents evict/rebuild churn while the player oscillates across a
 * level boundary; the worker engine retains DRLG room state and `0x07`
 * reveal flags, so an evicted area rebuilds identically on return.
 */
const retainedAreasByHost = new WeakMap<object, number[]>()

export function applyViewRetention(host: SessionLevelNavigationHost, primaryView: LevelView, neighbours: readonly LevelView[]): void {
  const nowMs = performance.now()
  if (host.viewRetentionPrimaryAreaId !== primaryView.areaId) {
    host.viewRetentionPrimaryAreaId = primaryView.areaId; host.viewRetentionStableSinceMs = nowMs; host.viewRetentionSignature = null
  }
  if (nowMs - host.viewRetentionStableSinceMs < 1500) return
  const expectedLen = 1 + neighbours.length
  let cached = retainedAreasByHost.get(host)
  let sameSet = host.viewRetentionSignature !== null && cached !== undefined && cached.length === expectedLen
  for (let i = 0; sameSet && i < expectedLen; i += 1) {
    if (!cached!.includes(i === 0 ? primaryView.areaId : neighbours[i - 1]!.areaId)) sameSet = false
  }
  if (sameSet) {
    // Re-run eviction if a late `0x07` reveal rebuilt an evicted view (peek lifts the eviction mark).
    const loaded = host.mapService?.getLoadedAreaIds?.()
    let hasStray = false
    for (let i = 0; loaded !== undefined && i < loaded.length; i += 1) if (!cached!.includes(loaded[i]!)) { hasStray = true; break }
    if (!hasStray) return
  }
  if (cached === undefined) { cached = []; retainedAreasByHost.set(host, cached) }
  cached.length = expectedLen; cached[0] = primaryView.areaId
  for (let i = 0; i < neighbours.length; i += 1) cached[i + 1] = neighbours[i]!.areaId
  host.viewRetentionSignature = cached.join(',')
  const keepAreaIds = cached.slice()
  if (typeof host.mapService?.retainLevelViews === 'function') {
    try { host.mapService.retainLevelViews(keepAreaIds) } catch { /* Best-effort hygiene. */ }
  }
  if (typeof host.automapView.dropLevelViewsExcept === 'function') {
    try { host.automapView.dropLevelViewsExcept(keepAreaIds) } catch { /* Best-effort hygiene. */ }
  }
}

export function resolveCollisionLevelView(
  host: SessionLevelNavigationHost,
): LevelView | null | undefined {
  if (host.levelView !== undefined && host.levelView !== null) {
    return host.levelView
  }
  const pred = host.predictor
  let rawPx: number
  let rawPy: number
  if (typeof pred.x === 'number') {
    rawPx = pred.x
    rawPy = pred.y
  } else {
    const predSnap = pred.getSnapshot()
    rawPx = predSnap.x
    rawPy = predSnap.y
  }
  const px = rawPx !== 0 || rawPy !== 0 ? rawPx : host.world.self.x
  const py = rawPx !== 0 || rawPy !== 0 ? rawPy : host.world.self.y
  const tick = host.tickCounter
  if (host.mapService && host.world.areaId > 0 && (px !== 0 || py !== 0)) {
    const ix = Math.floor(px)
    const iy = Math.floor(py)
    const revealedAreas = host.world.getRevealedAreaIds()
    if (tick !== undefined) {
      const tickEntry = tickCollisionViewCache.get(host)
      if (
        tickEntry !== undefined &&
        tickEntry.tick === tick &&
        tickEntry.areaId === host.world.areaId &&
        tickEntry.subX === ix &&
        tickEntry.subY === iy &&
        tickEntry.revealedAreas === revealedAreas &&
        host.cachedCollisionView !== null &&
        host.cachedCollisionView === tickEntry.view
      ) {
        return tickEntry.view
      }
    }
    const areasMatch = areasEqual(host.cachedCollisionRevealedAreas, revealedAreas)
    const loadedInService =
      host.cachedCollisionView !== null && typeof host.mapService.getLoadedLevelView === 'function'
        ? host.mapService.getLoadedLevelView(host.cachedCollisionView.areaId)
        : undefined
    if (
      host.cachedCollisionView !== null &&
      host.cachedCollisionViewAreaId === host.world.areaId &&
      host.cachedCollisionViewSubX === ix &&
      host.cachedCollisionViewSubY === iy &&
      (loadedInService === undefined || loadedInService === host.cachedCollisionView) &&
      areasMatch
    ) {
      host.cachedCollisionRevealedAreas = revealedAreas
      if (tick !== undefined) {
        const tickEntry = tickCollisionViewCache.get(host)
        if (tickEntry !== undefined) {
          tickEntry.tick = tick
          tickEntry.areaId = host.world.areaId
          tickEntry.subX = ix
          tickEntry.subY = iy
          tickEntry.revealedAreas = revealedAreas
          tickEntry.view = host.cachedCollisionView
        } else {
          tickCollisionViewCache.set(host, {
            tick,
            areaId: host.world.areaId,
            subX: ix,
            subY: iy,
            revealedAreas,
            view: host.cachedCollisionView,
          })
        }
      }
      return host.cachedCollisionView
    }
    const found = host.mapService.findLevelViewAtWorldSubTile(px, py, [
      host.world.areaId,
      ...revealedAreas,
    ])
    if (found) {
      host.cachedCollisionViewAreaId = host.world.areaId
      host.cachedCollisionViewSubX = ix
      host.cachedCollisionViewSubY = iy
      host.cachedCollisionRevealedAreas = revealedAreas
      host.cachedCollisionView = found
      if (tick !== undefined) {
        const tickEntry = tickCollisionViewCache.get(host)
        if (tickEntry !== undefined) {
          tickEntry.tick = tick
          tickEntry.areaId = host.world.areaId
          tickEntry.subX = ix
          tickEntry.subY = iy
          tickEntry.revealedAreas = revealedAreas
          tickEntry.view = found
        } else {
          tickCollisionViewCache.set(host, {
            tick,
            areaId: host.world.areaId,
            subX: ix,
            subY: iy,
            revealedAreas,
            view: found,
          })
        }
      }
      return found
    }
  }
  return host.mapService?.getActiveLevelView() ?? host.automapView.getLevelView()
}

export function getCandidateAreaIds(host: SessionLevelNavigationHost): number[] {
  const out: number[] = []
  if (host.world.areaId > 0) {
    out.push(host.world.areaId)
  }
  for (const id of host.world.getRevealedAreaIds()) {
    if (id > 0 && !out.includes(id)) {
      out.push(id)
    }
  }
  for (const id of host.knownAreaIds) {
    if (id > 0 && !out.includes(id)) {
      out.push(id)
    }
  }
  return out
}

export function pruneMissingInterpolatorEntities(host: SessionLevelNavigationHost): void {
  if (typeof host.interpolator.forEachState === 'function') {
    host.interpolator.forEachState((state) => {
      if (!host.world.getUnit(state.unitType as UnitType, state.unitId)) {
        host.interpolator.removeEntity(state.unitType, state.unitId)
      }
    })
    return
  }
  for (const state of host.interpolator.getAllStates()) {
    if (!host.world.getUnit(state.unitType as UnitType, state.unitId)) {
      host.interpolator.removeEntity(state.unitType, state.unitId)
    }
  }
}

/**
 * Resolve the `LevelView` containing the local player's current world sub-tile and synchronize
 * `world.areaId` and `automapView` whenever the player crosses into a different area (#549).
 */
export function syncActiveAreaFromPlayerPosition(
  host: SessionLevelNavigationHost,
  options?: { readonly emitHudSync?: boolean },
): LevelView | null {
  const pred = host.predictor
  let rawPx: number
  let rawPy: number
  if (typeof pred.x === 'number') {
    rawPx = pred.x
    rawPy = pred.y
  } else {
    const predSnap = pred.getSnapshot()
    rawPx = predSnap.x
    rawPy = predSnap.y
  }
  const playerSubX = rawPx !== 0 || rawPy !== 0 ? rawPx : host.world.self.x
  const playerSubY = rawPx !== 0 || rawPy !== 0 ? rawPy : host.world.self.y
  const ix = Math.floor(playerSubX)
  const iy = Math.floor(playerSubY)
  const revealedAreas = host.world.getRevealedAreaIds()
  if (
    host.levelView === undefined &&
    host.mapService &&
    (playerSubX !== 0 || playerSubY !== 0) &&
    host.cachedCollisionView !== null &&
    host.cachedCollisionView.areaId > 0 &&
    host.cachedCollisionViewAreaId === host.world.areaId &&
    host.cachedCollisionViewSubX === ix &&
    host.cachedCollisionViewSubY === iy &&
    host.lastSyncedAreaId === host.cachedCollisionView.areaId &&
    host.prefetchedGateForAreaId === host.cachedCollisionView.areaId &&
    host.automapView.getCurrentAreaId() === host.cachedCollisionView.areaId &&
    host.automapView.getLevelView(host.cachedCollisionView.areaId) !== undefined
  ) {
    const cachedAreas = host.cachedCollisionRevealedAreas
    const areasMatch =
      cachedAreas === revealedAreas ||
      (cachedAreas !== null &&
        cachedAreas.length === revealedAreas.length &&
        cachedAreas.every((v, idx) => v === revealedAreas[idx]))
    const loadedInService =
      typeof host.mapService.getLoadedLevelView === 'function'
        ? host.mapService.getLoadedLevelView(host.cachedCollisionView.areaId)
        : undefined
    if (
      areasMatch &&
      (loadedInService === undefined || loadedInService === host.cachedCollisionView)
    ) {
      host.cachedCollisionRevealedAreas = revealedAreas
      return host.cachedCollisionView
    }
  }
  const candidateIds = host.getCandidateAreaIds()
  const levelView =
    host.levelView ??
    (host.mapService && candidateIds.length > 0 && (playerSubX !== 0 || playerSubY !== 0)
      ? host.mapService.findLevelViewAtWorldSubTile(playerSubX, playerSubY, candidateIds)
      : null)

  if (levelView && levelView.areaId > 0) {
    const prevAreaId = host.lastSyncedAreaId > 0 ? host.lastSyncedAreaId : host.world.areaId
    const areaChanged = prevAreaId !== levelView.areaId
    const automapOutOfSync =
      host.automapView.getCurrentAreaId() !== levelView.areaId ||
      host.automapView.getLevelView(levelView.areaId) === undefined
    if (areaChanged) {
      if (
        prevAreaId > 0 &&
        resolveAutomapLayerId113c(prevAreaId) !== resolveAutomapLayerId113c(levelView.areaId)
      ) {
        // D2Client.dll 0x6FB12AF0 (`[0x6FBCC204]`): arm post-warp automap reveal delay on layer warp.
        host.minimap?.setPostWarpRevealDelay113c?.(1)
      }
      host.world.areaId = levelView.areaId
      host.lastSyncedAreaId = levelView.areaId
      host.world.bumpCollisionRevision()
      if (prevAreaId > 0 && (playerSubX !== 0 || playerSubY !== 0)) {
        host.world.pruneStaleUnitsOutsideArea(playerSubX, playerSubY)
        host.pruneMissingInterpolatorEntities()
        host.commandMapper?.assists?.cancelPending?.()
      }
      // Keep knownAreaIds bounded to active + revealed areas (+ immediate previous area + gate neighbours)
      host.knownAreaIds.clear()
      host.knownAreaIds.add(levelView.areaId)
      for (const revId of host.world.getRevealedAreaIds()) {
        if (revId > 0) host.knownAreaIds.add(revId)
      }
      if (prevAreaId > 0) {
        host.knownAreaIds.add(prevAreaId)
      }
      host.prefetchGateNeighbourLevels(levelView)
      host.prefetchedGateForAreaId = levelView.areaId
    } else {
      if (host.lastSyncedAreaId === 0) {
        host.lastSyncedAreaId = levelView.areaId
      }
      host.knownAreaIds.add(levelView.areaId)
      if (host.prefetchedGateForAreaId !== levelView.areaId) {
        host.prefetchGateNeighbourLevels(levelView)
        host.prefetchedGateForAreaId = levelView.areaId
      }
    }
    if (areaChanged || automapOutOfSync) {
      host.automapView.syncActiveLevel(levelView.areaId, levelView)
      if (Array.isArray(levelView.rooms) && levelView.rooms.length > 0) {
        syncNpcMotionRoomsFromLevelView(host, levelView)
      }
    }
    if (host.levelView === undefined && (playerSubX !== 0 || playerSubY !== 0)) {
      host.cachedCollisionView = levelView
      host.cachedCollisionViewSubX = ix
      host.cachedCollisionViewSubY = iy
      host.cachedCollisionViewAreaId = host.world.areaId
      host.cachedCollisionRevealedAreas = revealedAreas
    }
    if (areaChanged) {
      host.audioRuntime.enterLevel(
        levelView.areaId,
        periodOfDayToSoundEnvironTod113c(host.environmentValue.cycleIndex),
      )
      host.audioRuntime.playLevelMusic(levelView.areaId)
      if (options?.emitHudSync) {
        host.hudModel.syncFromWorld()
      }
    }
  } else if (host.world.areaId > 0 && host.world.areaId !== host.lastSyncedAreaId) {
    if (host.lastSyncedAreaId > 0) {
      host.commandMapper?.assists?.cancelPending?.()
    }
    host.lastSyncedAreaId = host.world.areaId
    host.knownAreaIds.add(host.world.areaId)
    host.audioRuntime.enterLevel(
      host.world.areaId,
      periodOfDayToSoundEnvironTod113c(host.environmentValue.cycleIndex),
    )
    host.audioRuntime.playLevelMusic(host.world.areaId)
    if (options?.emitHudSync) {
      host.hudModel.syncFromWorld()
    }
  }
  return levelView
}

/**
 * Ambient light of the local player's room and of its revealed near rooms: the inputs of the
 * D2Client light-grid prefill 0x6fb59c90, which asks `CLIENT_GetAmbientLight` with the quest special
 * lights enabled (steps 1–3 from `questFx`, then Levels.txt / act clock). The near rooms come from
 * the in-process DRLG session; a test-injected `levelView` has no rooms, so only the player's room
 * light is used then.
 */
function revealedNearRooms(mapService: NonNullable<SessionLevelNavigationHost['mapService']>, areaId: number, subX: number, subY: number): ReturnType<NonNullable<SessionLevelNavigationHost['mapService']>['getRevealedNearRooms']> {
  try {
    return mapService.getRevealedNearRooms(areaId, subX, subY)
  } catch {
    return []
  }
}

export function resolveSceneAmbient(
  host: SessionLevelNavigationHost,
  levelView: LevelView,
  playerSubX: number,
  playerSubY: number,
): SceneAmbientState {
  const env = host.environmentValue
  const nearRooms =
    host.levelView == null && host.mapService
      ? revealedNearRooms(host.mapService, levelView.areaId, playerSubX, playerSubY).map((room) => ({
          worldSubX: room.worldSubX,
          worldSubY: room.worldSubY,
          subW: room.subW,
          subH: room.subH,
          ambient: resolveRoomAmbient(room.areaId, env, host.questFx),
        }))
      : []
  return { playerRoom: resolveRoomAmbient(levelView.areaId, env, host.questFx), nearRooms }
}

/**
 * The state set-function dispatch `0x6fb22530` for the states of an S2C `0xA7` / `0xA8` / `0xAA`
 * applied to a known unit:
 * - `0xA7` (`0x6fb5dee2`): unconditionally calls `0x6fb22530` right after `SetState` (`0x6fb23760`).
 *   (For `noclear=0` states such as #153 Cloak of Shadows, `0x6fb237f5` cleared any prior statlist, so
 *   `onStateSetFunc` is still invoked and receives `undefined` stats.)
 * - `0xA8` (`0x6fb5dea3`): reaches `0x6fb22530` only after the `0x1ff` stat terminator (`complete`).
 * - `0xAA` (`0x6fb5dcfa`): reaches `0x6fb22530` after each complete state in the bitstream.
 * - `0xA5` does not invoke `0x6fb22530`.
 */
export function runStateSetFunctions(
  host: SessionLevelNavigationHost,
  ev: Extract<ServerEvent, { type: 'StateSet' }>,
): void {
  const unit = host.world.getUnit(ev.unit.unitType, ev.unit.id)
  if (!unit) return
  let entries: readonly StateSetEntry[]
  if (ev.origin === 0xa7) {
    entries = [{ state: ev.state, stats: unit.stats.getStateStats(ev.state), complete: true }]
  } else if (ev.origin === 0xa8) {
    entries = [
      {
        state: ev.state,
        stats: unit.stats.getStateStats(ev.state) ?? ev.stats,
        complete: ev.complete === true,
      },
    ]
  } else if (ev.origin === 0xaa) {
    if (ev.states === undefined) return
    entries = ev.states
  } else {
    return
  }
  for (const entry of entries) {
    if (!entry.complete) {
      if (ev.origin === 0xaa) break
      continue
    }
    if (entry.state < 0 || entry.state >= 185 || !SETFUNC_FADE_STATES.includes(entry.state)) continue
    host.questFx.onStateSetFunc(entry.state, entry.stats, host.resolveUnitRoomLevelId(ev.unit))
  }
}

/**
 * Level of the room a unit stands in (D2Common #10331 GetRoom → #10826), `null` while no loaded level
 * contains its sub-tile. The local player's position is the predictor's, like `isLocalPlayerInTown`
 * (sub-tile = `Math.round` of the logical position).
 */
export function resolveUnitRoomLevelId(
  host: SessionLevelNavigationHost,
  ref: { readonly unitType: UnitType; readonly id: number },
): number | null {
  if (!host.mapService) return null
  const unit = host.world.getUnit(ref.unitType, ref.id)
  if (unit === undefined) return null
  let x = unit.x
  let y = unit.y
  if (unitTypeToId(ref.unitType) === 0 && ref.id === host.world.selfId) {
    const snap = host.predictor.getSnapshot()
    x = snap.logicalX
    y = snap.logicalY
  }
  if (x === 0 && y === 0) return null
  const levelView = host.mapService.findLevelViewAtWorldSubTile(
    Math.round(x),
    Math.round(y),
    host.getCandidateAreaIds(),
  )
  return levelView === null ? null : levelView.areaId
}

/**
 * Special quest event 1 (0x6fb02d00): D2Common #10754(GetRoom(gpPlayer), UNIT_OBJECT, 17) walks the
 * player's room and its near rooms (room list +0x00, count +0x24; 0x6fd622b0) for an object of class
 * 17 `StoneAlpha`, returning its sub-tile coordinates (or `null` without a local player / room).
 */
export function findStoneAlphaNearLocalPlayer(
  host: SessionLevelNavigationHost,
): { readonly x: number; readonly y: number } | null {
  const stone = host.findObjectNearLocalPlayer(STONE_ALPHA_OBJECT_CLASS)
  return stone ? { x: stone.x, y: stone.y } : null
}

/**
 * D2Common #10754(GetRoom(gpPlayer), UNIT_OBJECT, classId) (0x6fd622b0): the first object of `classId` in the local
 * player's room or one of its near rooms, `null` without a local player / room or when there is none.
 */
export function findObjectNearLocalPlayer(
  host: SessionLevelNavigationHost,
  classId: number,
): ClientUnit | null {
  if (!host.mapService || host.world.selfId === 0) return null
  const snap = host.predictor.getSnapshot()
  return host.findObjectNearSubTile(Math.round(snap.logicalX), Math.round(snap.logicalY), classId)
}

/**
 * D2Common #10754(room, UNIT_OBJECT, classId) (0x6fd622b0) for the room containing sub-tile (`px`, `py`): the first
 * object of `classId` in that room or one of its near rooms, `null` without a map / room or when there is none.
 */
export function findObjectNearSubTile(
  host: SessionLevelNavigationHost,
  px: number,
  py: number,
  classId: number,
): ClientUnit | null {
  return findUnitNearSubTile(host, px, py, 'object', classId)
}

/** D2Common #10754(room, unitType, classId) (0x6fd622b0) for the room containing sub-tile (`px`, `py`). */
export function findUnitNearSubTile(
  host: SessionLevelNavigationHost,
  px: number,
  py: number,
  unitType: 'object' | 'monster',
  classId: number,
): ClientUnit | null {
  if (!host.mapService) return null
  const levelView =
    host.mapService.findLevelViewAtWorldSubTile?.(px, py, host.getCandidateAreaIds()) ?? null
  if (levelView === null) return null
  const contains = (room: LevelRoomView, x: number, y: number): boolean =>
    x >= room.worldSubX &&
    x < room.worldSubX + room.subW &&
    y >= room.worldSubY &&
    y < room.worldSubY + room.subH
  const unitRoom = levelView.rooms.find((room) => contains(room, px, py))
  if (unitRoom === undefined) return null
  const nearRooms = host.mapService.getRevealedNearRooms?.(levelView.areaId, px, py) ?? []
  const rooms = [unitRoom, ...nearRooms]
  return (
    host.world
      .getUnitsByType(unitType)
      .find(
        (obj) =>
          obj.classId === classId &&
          rooms.some((room) => contains(room, Math.round(obj.x), Math.round(obj.y))),
      ) ?? null
  )
}

/**
 * Special quest event 17 (0x6fb02af0): #10754(GetRoom(gpPlayer), UNIT_MONSTER, 0x20e) finds Nihlathak (MonStats 526)
 * in the local player's room or a near room; then the Nihlathak show starts at it.
 */
export function startNihlathakShowIfNear(host: SessionLevelNavigationHost): void {
  if (!host.mapService || host.world.selfId === 0) return
  const snap = host.predictor.getSnapshot()
  const mon = findUnitNearSubTile(host, Math.round(snap.logicalX), Math.round(snap.logicalY), 'monster', NIHLATHAK_MONSTER_CLASS)
  if (mon !== null) host.world.startNihlathakShowAt(mon)
}

/** Special quest event 3 (0x6fb03450): the A2Q6 staff show at the orifice when #10754 finds it. */
export function spawnHoradricStaffIfOrificeNear(host: SessionLevelNavigationHost): void {
  const orifice = host.findObjectNearLocalPlayer(HORADRIC_ORIFICE_OBJECT_CLASS)
  if (orifice !== null) {
    // D2Client.dll 0x6FB03487: spawnHoradricStaffAtOrifice already pushes stinger 4690 (0x2d5 ticks, ebx=1);
    // do not double-trigger playQuestStinger(4690) here.
    host.world.spawnHoradricStaffAtOrifice(orifice)
  }
}

/** Special quest event 14 (0x6fb03220): the Hell Forge show at the forge when #10754 finds Objects.txt 376. */
export function spawnHellforgeShowIfForgeNear(host: SessionLevelNavigationHost): void {
  const forge = host.findObjectNearLocalPlayer(HELLFORGE_OBJECT_CLASS)
  if (forge !== null) host.world.spawnHellforgeShowAtForge(forge)
}

/** Special quest event 6 (0x6fb02c50): the Tainted Sun show at the altar when #10754 finds Objects.txt 149. */
export function spawnTaintedSunShowIfAltarNear(host: SessionLevelNavigationHost): void {
  const altar = host.findObjectNearLocalPlayer(TAINTED_SUN_ALTAR_OBJECT_CLASS)
  if (altar !== null) host.world.spawnTaintedSunShowAtAltar(altar)
}

/** Special quest event 16 (0x6fb02b70): the Anya rescue show at Frozen Anya when #10754 finds Objects.txt 460 or dynamic 558 (#2020). */
export function spawnAnyaRescueShowIfAnyaNear(host: SessionLevelNavigationHost): void {
  const anya =
    host.findObjectNearLocalPlayer(FROZEN_ANYA_OBJECT_CLASS) ??
    host.findObjectNearLocalPlayer(FROZEN_ANYA_INTERACT_OBJECT_CLASS)
  if (anya !== null) host.world.spawnAnyaRescueShowAtAnya(anya)
}

/**
 * Special quest event 12 (0x6fb033f0): when `GetLevelId(GetRoom(gpPlayer)) == 108` (`0x6c`, Chaos Sanctuary),
 * spawns client missile 372 (`diablo appears`) at the local player's sub-tile position (`0x6fb033fe-38`).
 */
export function spawnDiabloAppearsIfInChaosSanctuary(host: SessionLevelNavigationHost): void {
  if (host.world.selfId === 0) return
  const snap = host.predictor.getSnapshot()
  const px =
    snap.logicalX !== 0 || snap.logicalY !== 0
      ? Math.round(snap.logicalX)
      : Math.round(host.world.self.x)
  const py =
    snap.logicalX !== 0 || snap.logicalY !== 0
      ? Math.round(snap.logicalY)
      : Math.round(host.world.self.y)
  if (px === 0 && py === 0) return
  const levelId = host.mapService
    ? (host.mapService.findLevelViewAtWorldSubTile(px, py, host.getCandidateAreaIds())?.areaId ?? 0)
    : host.world.areaId
  if (levelId === 108) {
    host.world.spawnDiabloAppearsController(px, py)
  }
}

/**
 * `DUNGEON_IsRoomInTown` for the local player: whether the level containing its sub-tile is a
 * town level, or `null` while no loaded level contains it. The sub-tile is the one the gate
 * compares, `Math.round` of the logical position (logical N.0 is the centre of sub-tile N).
 */
export function isLocalPlayerInTown(host: SessionLevelNavigationHost): boolean | null {
  if (!host.mapService || host.world.areaId <= 0) return null
  const pred = host.predictor
  let px: number
  let py: number
  if (typeof pred.x === 'number') {
    px = pred.x
    py = pred.y
  } else {
    const snap = pred.getSnapshot()
    px = snap.logicalX
    py = snap.logicalY
  }
  const levelView = host.mapService.findLevelViewAtWorldSubTile(
    Math.round(px),
    Math.round(py),
    host.getCandidateAreaIds(),
  )
  return levelView === null ? null : isTownLevel(levelView.areaId)
}

/**
 * Resolve whether `(subX, subY)` is in a town level (`DUNGEON_IsRoomInTown` equivalent):
 * prefers the exact `LevelView` containing `(subX, subY)` when `mapService` is loaded,
 * and falls back to the active `world.areaId` / `levelView.areaId`.
 */
export function isSubTileInTown(
  host: SessionLevelNavigationHost,
  subX: number,
  subY: number,
): boolean {
  if (host.mapService && host.world.areaId > 0 && (subX !== 0 || subY !== 0)) {
    const levelView = host.mapService.findLevelViewAtWorldSubTile(
      Math.round(subX),
      Math.round(subY),
      [host.world.areaId, ...host.world.getRevealedAreaIds()],
    )
    if (levelView !== null) {
      return isTownLevel(levelView.areaId)
    }
  }
  const activeAreaId =
    host.world.areaId > 0
      ? host.world.areaId
      : (host.levelView?.areaId ??
         host.mapService?.getActiveLevelView()?.areaId ??
         host.automapView.getLevelView()?.areaId ??
         0)
  return isTownLevel(activeAreaId)
}

/**
 * Per-tick validation of open NPC sessions, quest-object interactions, and Stash.
 *
 * NPC (`npcMenu`, `npcSpeech`, `vendor`, `hire`, `imbue`, `add_sockets`, `personalize`):
 * - 1.13c `D2Client.dll` `0x6faf83b0` cancels when `gpPlayerUnit` (`0x6fbcbbfc`) is NULL or in mode 17
 *   (`PLRMODE_DEAD`), or when the NPC hash lookup (`0x6faf6150`, id `0x6fbc971d`) fails or is in mode 12 (`MONMODE_DEAD`).
 * - 1.13c `D2Game.dll` `0x6fceccf0 -> 0x6fceb690` (`ebx = 0x0A`) bounds NPC interaction to Chebyshev
 *   sub-tile distance `<= 10` (`isWithinNpcInteractTether113c`). Because D2GS / local `GameInstance`
 *   keeps town NPCs loaded across town and `computeNpcDialogLayout` clamps dialog coordinates to the
 *   viewport edge, moving outside `<= 10` subtiles auto-closes the NPC dialog/panel and sends
 *   `C2S 0x30 NpcCancel` (#1979).
 *
 * Quest object (`unitType === 2` standalone scroll speech & Horadric Orifice `orifice`):
 * - Bounded by `D2Game.dll` `0x6fced45b -> 0x6fcecfe0(..., 0x0A)` (`isWithinNpcInteractTether113c`).
 *
 * Stash: closed with `C2S 0x4F 0x12 CloseStash` when the player is dead or outside
 * `D2Common.#10594` `isObjectInInteractRange113c` of every Stash object (`classId == 0x10B`) (#866).
 */
export function enforceActiveInteractionRange113c(host: SessionLevelNavigationHost): void {
  const wallNowMs = Date.now()
  // D2Client.dll 0x6FB09830: poll 30-second (`0x7530` ms) trade-cancel timeout while tradeState === 7.
  if (host.world.pollTradeCancelTimeout113c?.(wallNowMs)) {
    host.forwardCommandToAdapter({ type: 'LeaveGame' })
  }
  // D2Client.dll 0x6FAF84C4..0x6FAF850D: poll NPC transaction wait dialog retry & 60s hard timeouts
  // using ClientWorld's own monotonic event clock (omitting nowMs uses resolveEventNowMs(), matching arm).
  const npcTxnOutcome = host.world.pollNpcTransactionTimeout113c?.()
  if (npcTxnOutcome === 'leave_game') {
    host.forwardCommandToAdapter({ type: 'LeaveGame' })
  }
  const npcInt = host.world.npcInteraction
  const wp = host.hudManager.worldPanels
  // D2Client.dll 0x6FAF8511..0x6FAF8567: auto-dismiss open transaction confirm dialog when player holds cursor item.
  if (
    (wp?.replaceMercConfirmOpen || wp?.npcConfirmDialog) &&
    (host.hudManager.inventory?.cursorItem != null || host.world.containers.cursor !== null)
  ) {
    wp.dismissNpcConfirmDialogs?.()
    host.world.noteNpcShopTxAbort?.()
  }
  const leftPanel = host.hudManager.leftPanel
  const isNpcServiceLeftPanel =
    leftPanel === 'hire' ||
    leftPanel === 'imbue' ||
    leftPanel === 'add_sockets' ||
    leftPanel === 'personalize'
  const rawActiveNpcId =
    (npcInt.unitType !== 2 ? npcInt.npcId : null) ??
    wp?.npcMenu?.npcUnitId ??
    wp?.npcMenu?.npcId ??
    (typeof wp?.npcSpeech?.npcId === 'number' && wp.npcSpeech.npcId > 0
      ? wp.npcSpeech.npcId
      : null) ??
    (leftPanel === 'vendor' ? wp?.vendorNpcId : null) ??
    (isNpcServiceLeftPanel ? wp?.activeNpcId : null) ??
    null
  const activeNpcId =
    typeof rawActiveNpcId === 'number' && rawActiveNpcId > 0 ? rawActiveNpcId : null

  const isOrificeOpen = Boolean(
    npcInt.window === 'orifice' ||
      npcInt.activeWindow === 'orifice' ||
      leftPanel === 'orifice' ||
      wp?.activePanel === 'orifice',
  )
  const rawActiveObjId =
    (npcInt.unitType === 2 ? npcInt.npcId : null) ??
    (isOrificeOpen ? wp?.activeNpcId : null) ??
    null
  const activeObjId =
    typeof rawActiveObjId === 'number' && rawActiveObjId > 0 ? rawActiveObjId : null

  const hasOrphanDialogUi = Boolean(wp?.npcMenu || wp?.npcSpeech)
  const isStashOpen = Boolean(npcInt.stashOpen || leftPanel === 'stash')
  if (activeNpcId === null && activeObjId === null && !isOrificeOpen && !isStashOpen && !hasOrphanDialogUi) {
    return
  }

  const selfUnit =
    host.world.selfId !== 0 ? host.world.getUnit('player', host.world.selfId) : undefined
  // 1.13c D2Client.dll 0x6faf83b0 (NPC_PerTickUpdate): `cmp DWORD PTR [eax+0x10], 0x11` (PLRMODE_DEAD = 17).
  // Only cancel when the player is genuinely dead (authoritative isSelfDead/isDead or PLRMODE_DEAD = 17),
  // never on single-frame transient animation jitter or 0x0D roster lifePct (#899).
  const isPlayerDead =
    Boolean(host.world.isSelfDead || host.world.isDead) || selfUnit?.mode === 17
  const pred = host.predictor
  const rawSelfX = typeof pred.x === 'number' ? pred.x : pred.getSnapshot().x
  const rawSelfY = typeof pred.y === 'number' ? pred.y : pred.getSnapshot().y
  const selfX = rawSelfX !== 0 || rawSelfY !== 0 ? rawSelfX : host.world.self.x
  const selfY = rawSelfX !== 0 || rawSelfY !== 0 ? rawSelfY : host.world.self.y
  const hasSelfPos = selfX !== 0 || selfY !== 0

  if (activeNpcId !== null) {
    const npcUnit = host.world.getUnit('monster', activeNpcId)
    const isNpcAlive =
      npcUnit !== undefined && !npcUnit.dead && npcUnit.mode !== 0 && npcUnit.mode !== 12
    const inNpcTether =
      npcUnit !== undefined &&
      (!hasSelfPos || isWithinNpcInteractTether113c(selfX, selfY, npcUnit.x, npcUnit.y))
    if (isPlayerDead || !isNpcAlive || !inNpcTether) {
      host.hudModel.cancelNpcSession(activeNpcId)
      if (host.hudManager.leftPanel === 'vendor') {
        wp?.clearVendorShop?.()
        host.hudManager.hideLeftPanelFromWorld('vendor')
      }
    } else if (npcUnit?.classId === 0x202) {
      // D2Client.dll 0x6FAF8457..0x6FAF84C3: Nihlathak (0x202) idle timer 120+rand(30)s -> sound 0x11D0 (4560).
      const hurrySound = host.world.pollNihlathakIdleSound113c?.(wallNowMs, npcUnit.classId)
      if (hurrySound) {
        host.hudManager.onPlayUiSound?.(hurrySound)
      }
    }
  } else if (isPlayerDead && hasOrphanDialogUi) {
    if (typeof wp?.closeNpcSpeech === 'function') {
      wp.closeNpcSpeech()
    } else if (wp) {
      wp.npcSpeech = null
      wp.onCloseNpcSpeech?.()
    }
    if (wp) {
      wp.npcMenu = null
    }
  }

  if (activeObjId !== null || isOrificeOpen) {
    const objUnit =
      activeObjId !== null ? host.world.getUnit('object', activeObjId) : undefined
    const inObjTether =
      objUnit !== undefined &&
      (!hasSelfPos || isWithinNpcInteractTether113c(selfX, selfY, objUnit.x, objUnit.y))
    if (isPlayerDead || (activeObjId !== null && !inObjTether)) {
      if (isOrificeOpen) {
        host.hudModel.closeHoradricOrifice?.(activeObjId ?? undefined)
        if (host.hudManager.leftPanel === 'orifice') {
          host.hudManager.hideLeftPanelFromWorld('orifice')
        }
      } else {
        if (typeof wp?.closeNpcSpeech === 'function') {
          wp.closeNpcSpeech()
        } else if (wp) {
          wp.npcSpeech = null
          wp.onCloseNpcSpeech?.()
        }
        if (activeObjId !== null) {
          host.world.clearObjectNpcInteraction?.(activeObjId)
        }
      }
    }
  }

  if (host.world.npcInteraction.stashOpen || host.hudManager.leftPanel === 'stash') {
    let validStash = !isPlayerDead
    if (validStash && hasSelfPos) {
      const stashObjects = host.world
        .getUnitsByType('object')
        .filter((obj) => obj.classId === 267 && (obj.x !== 0 || obj.y !== 0))
      if (stashObjects.length > 0) {
        validStash = stashObjects.some((obj) =>
          isObjectInInteractRange113c(
            Math.trunc(selfX),
            Math.trunc(selfY),
            2,
            Math.trunc(obj.x),
            Math.trunc(obj.y),
            267,
          ),
        )
      }
    }
    if (!validStash) {
      host.hudModel.closeStash()
      if (host.hudManager.leftPanel === 'stash') {
        host.hudManager.hideLeftPanelFromWorld('stash')
      }
    }
  }
}
