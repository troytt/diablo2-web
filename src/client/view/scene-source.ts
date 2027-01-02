import { steadyLightSub } from '../loop/steady-light.ts'
import {
  COLLIDE_MASK_INVALID,
  isLowerWallType,
  type CollisionGrid,
} from '../../common/world/d2map.ts'
import type { AmbientLight } from '../../common/world/ambient-light.ts'
import { CANONICAL_LEVEL_LIGHTING } from '../../common/world/levels-meta.ts'
import type { LightingAmbientInputs, LightingInputs, LightingPreset } from '../../client/scene/lighting-presets.ts'
import {
  isWalkableWorldSubTile,
  type DrlgPopBox,
  type LevelDrawItem,
  type LevelView,
} from '../map/level-view.ts'
import type { PackedTilePlacement, TileAtlas } from '../map/tile-atlas.ts'
import {
  buildSceneDrawables,
  resolveStateLightColor113c,
  type BuildSceneDrawablesResult,
  type RenderableUnitInput,
  type SceneUnitDrawable,
} from './unit-drawables.ts'
import {
  CAMERA_Y_OFFSET,
  computePanelCameraShift,
  panelDockWidth,
  getViewportProfile,
  screenToWorld,
  subTileToWorldOrtho,
  DEFAULT_VIEWPORT_PROFILE,
  type ViewportProfile,
  type ViewportResolution,
} from './viewport-profile.ts'

export type UnitState = RenderableUnitInput

export interface SceneTileQuad {
  readonly cellX: number
  readonly cellY: number
  readonly worldX: number
  readonly worldY: number
  readonly sortY: number
  readonly act: number
  readonly library: number
  readonly tile: number
  readonly type?: number | undefined
  /** DT1/DS1 tile `nStyle` (`[pTile+0x0c]`): matched against `pPopsSubIndex` by `DRLGPRESET_TogglePopsVisibility` (`0x6fd5a180`). */
  readonly style?: number | undefined
  /** DT1 tile header `direction` (`[pTileGfx+0x00]`, 0..9): indexes the 1.13c wall light tables `0x6fb80a70` / `0x6fb8ed18` / `0x6fb8eef8`. */
  readonly lightDirection?: number | undefined
  /** DT1 tile header `roofHeight` (`[pTileGfx+0x04]`, px): vertical roof shift subtracted by `0x6fac3a00`. */
  readonly roofHeight?: number | undefined
  /** 1.13c wall occlusion fade flag (`[tile+0x24] & 1`), selecting `0x6fb8eef8` over `0x6fb8ed18`. */
  readonly faded?: boolean | undefined
  readonly dt1Path: string
  readonly placement: PackedTilePlacement | null
  readonly blockCount?: number | undefined
  readonly animatedPlacements?: readonly (PackedTilePlacement | null)[] | null | undefined
  /** DT1 tile header `materialFlags` (u16 at +0x06); bit 0x02 marks water for the weather floor pass. */
  readonly materialFlags?: number | undefined
  /** `DrawFloors` `bFloorFilter` flag (`Levels.txt FloorFilter != 0 && floorLayer === 1`, `0x6FAC41DC..0x6FAC4233`). */
  readonly floorFilter?: boolean | undefined
  /** 1-based wall/roof layer (`1..4`, `(dwFlags >> 14) & 7`, `D2Client:0x6FAC3A63` & `0x6FB2A4A2`). */
  readonly wallLayer?: number | undefined
  /** Raw `D2DrlgTileDataStrc::dwFlags` when supplied by DRLG (`0x408` skipped by `DrawFloorTile` `0x6FAC3CED` / `DrawRoofs` `0x6FAC3B2F`). */
  readonly tileFlags?: number | undefined
  /**
   * Walls only: `D2DrlgTileDataStrc::unk0x10` coord list (`nIndex`, `pBox[0]` in the active level's local
   * cells) read by the 1.13c occlusion fade `0x6fb29f20`. Absent = NULL = never fades.
   */
  readonly fadeBox?: { readonly index: number; readonly x: number; readonly y: number } | undefined
  /** Walls only: `dwFlags & MAPTILE_TREES`, which makes `0x6fb2a340` skip the occlusion-fade update. */
  readonly noFade?: boolean | undefined
  /** Walls only: `dwFlags & MAPTILE_UNK_0x200 (0x200)` cutaway wall cap revealed when an enclosing POPS box is active (`0x6fd5a180`). */
  readonly revealHidden?: boolean | undefined
  /** Walls only: `dwFlags & MAPTILE_FLOOR_LINKER_PATH (0x100)` POPS linkage flag (`0x6fd5a180` skips `style == subIndex` match). */
  readonly popLinkage?: boolean | undefined
}

/**
 * The local player's inputs to the 1.13c wall occlusion fade, refreshed every frame by D2Client `0x6fb2ab3d..0x6fb2ac51`:
 * `0x6fbc3b18 = pathX / 5`, `0x6fbc3b20 = pathY / 5` (cells) and `0x6fbc3b1c = D2Common.#10916(room, x, y)`.
 */
export interface SceneWallFadePlayer {
  /** Level-local cell X of the player (`floor(subX / 5)`). */
  readonly cellX: number
  /** Level-local cell Y of the player (`floor(subY / 5)`). */
  readonly cellY: number
  /** Logical-room coord-list `nIndex` at the player's cell, `-1` when none. */
  readonly logicalIndex: number
}

export interface SceneFrameSnapshot {
  readonly tick: number
  readonly actId: 1 | 2 | 3 | 4 | 5
  readonly levelId: number
  readonly viewportProfile: ViewportProfile
  /** `true` once a LevelView and a server-assigned player position exist (see `isWorldReady`). */
  readonly worldReady: boolean
  /** Absolute world sub-tile of the local player (D2GS coordinates). */
  readonly playerSubTile: { readonly x: number; readonly y: number }
  /** Level-local sub-tile of the local player (`world - levelView.subOrigin`). */
  readonly playerLocalSubTile: { readonly x: number; readonly y: number }
  readonly playerWorld: { readonly x: number; readonly y: number }
  readonly cameraTopLeft: { readonly x: number; readonly y: number }
  readonly panelShiftX?: number
  readonly shakeOffsetX?: number
  readonly shakeOffsetY?: number
  /** `D2Client.dll [0x6FBCC3A4]`: game exit/disconnect flag; skips Arreat Summit backdrop (`0x6FB3A6CE..0x6FB3A6E5`). */
  readonly gameExiting?: boolean | undefined
  readonly floorQuads: readonly SceneTileQuad[]
  readonly shadowQuads: readonly SceneTileQuad[]
  readonly lowerWallQuads: readonly SceneTileQuad[]
  readonly upperWallQuads: readonly SceneTileQuad[]
  readonly roofQuads: readonly SceneTileQuad[]
  /** Local player's wall occlusion-fade inputs; absent when the level has no logical-room grid. */
  readonly wallFadePlayer?: SceneWallFadePlayer | undefined
  /** Preset POPS boxes (`D2DrlgMapStrc::pPopsLocation` / `pPopsIndex` / `pPopsSubIndex`) in level-local cells. */
  readonly pops?: readonly DrlgPopBox[] | undefined
  readonly entities: BuildSceneDrawablesResult
}

/**
 * Engine-agnostic interface feeding `WorldRenderer`, `lighting-presets`, and `mouse-controller`
 * from either online `ClientWorld` + `LevelView` or single-player state.
 */
export interface SceneSource {
  getViewportProfile(): ViewportProfile
  setViewportProfile(profile: ViewportProfile | ViewportResolution): ViewportProfile
  beginFrame?(): void
  endFrame?(): void
  getActId(): 1 | 2 | 3 | 4 | 5
  getLevelId(): number
  getTick(): number
  getPlayerSubTile(): { readonly x: number; readonly y: number }
  /** LevelView loaded and local player position assigned by the server. */
  isWorldReady(): boolean
  getPlayerLocalSubTile(): { readonly x: number; readonly y: number }
  getPlayerWorldOrtho(): { readonly x: number; readonly y: number }
  getCameraTopLeft(profile?: ViewportProfile): { readonly x: number; readonly y: number }
  getLevelView(): LevelView | null
  getNeighbourLevelViews?(): readonly LevelView[]
  isSubTileWalkable(subX: number, subY: number): boolean
  buildFrameSnapshot(cullPaddingPx?: number): SceneFrameSnapshot
  buildLightingInputs(preset: LightingPreset): LightingInputs
  pickUnitAtScreen(
    screenX: number,
    screenY: number,
    hitRadiusPx?: number,
    profile?: ViewportProfile,
  ): SceneUnitDrawable | null
}

/** One near room's ambient light in absolute world sub-tiles. */
export interface SceneAmbientRoom {
  readonly worldSubX: number
  readonly worldSubY: number
  readonly subW: number
  readonly subH: number
  readonly ambient: AmbientLight
}

/** Ambient light of the local player's room and of its revealed near rooms (D2Client 0x6fb59c90). */
export interface SceneAmbientState {
  readonly playerRoom: AmbientLight
  /** Near rooms of the player's room, in list order, without the player's room itself. */
  readonly nearRooms: readonly SceneAmbientRoom[]
}

export interface ClientSceneWorldAdapter {
  readonly tick?: number | undefined
  readonly actId?: 1 | 2 | 3 | 4 | 5 | undefined
  readonly levelId?: number | undefined
  readonly playerSubX: number
  readonly playerSubY: number
  readonly lightSubX?: number | undefined
  readonly lightSubY?: number | undefined
  /** Local player unit id: the owner of the player light (type 0). The light exists only once it is known. */
  readonly playerUnitId?: number | undefined
  readonly playerLightRadiusBonus?: number | undefined
  /** Stat 90 item_lightcolor of the local player (0xRRGGBB, 0 = white). */
  readonly playerLightColor?: number | undefined
  /** Room ambient light for the lighting pass; `null` while the local player has no room. */
  readonly ambient: SceneAmbientState | null
  readonly panelShiftX?: number | undefined
  readonly leftPanelOpen?: boolean | undefined
  readonly rightPanelOpen?: boolean | undefined
  /** 1.13c UpdateScreenShake (0x6fb3afd0) camera pixel offset (e.g. Diablo Appears CltDoFunc 37). */
  readonly shakeOffsetX?: number | undefined
  readonly shakeOffsetY?: number | undefined
  /** `D2Client.dll [0x6FBCC3A4]`: game exit/disconnect flag; skips Arreat Summit backdrop (`0x6FB3A6CE..0x6FB3A6E5`). */
  readonly gameExiting?: boolean | undefined
  /** Unit keys (`kind:id`) that teleported / received `S2C 0x15 UnitReassign` on this tick and must snap without lerping. */
  readonly snappedUnitKeys?: ReadonlySet<string> | undefined
  readonly units: Iterable<RenderableUnitInput>
  readonly levelView?: LevelView | null | undefined
  readonly neighbourLevelViews?: readonly LevelView[] | undefined
  readonly tileAtlas?: TileAtlas | null | undefined
}

const mergedCollisionGridCache = new WeakMap<
  LevelView,
  { readonly key: string; readonly grid: CollisionGrid }
>()

/**
 * Build a `CollisionGrid` view over a `LevelView`'s sub-tile collision map for the 1.13c light grid (obstacle flags
 * 0x6fb58880 and type-2 occlusion caches 0x6fb59100 read the words with mask 0x22; issue #830),
 * seamlessly patching border void cells (`COLLIDE_MASK_INVALID`) from overlapping `neighbourLevelViews`.
 */
export function buildCollisionGridFromLevelView(
  levelView: LevelView | null | undefined,
  neighbourLevelViews?: readonly LevelView[] | undefined,
): CollisionGrid {
  if (!levelView || levelView.rooms.length === 0) {
    throw new Error('buildCollisionGridFromLevelView: missing room data')
  }
  const neighbours = neighbourLevelViews?.filter(
    nv =>
      nv &&
      nv.areaId !== levelView.areaId &&
      nv.act === levelView.act &&
      nv.subOriginX < levelView.subOriginX + levelView.subWidth &&
      nv.subOriginX + nv.subWidth > levelView.subOriginX &&
      nv.subOriginY < levelView.subOriginY + levelView.subHeight &&
      nv.subOriginY + nv.subHeight > levelView.subOriginY,
  )
  if (!neighbours || neighbours.length === 0) {
    return {
      originX: levelView.isoOriginX,
      originY: levelView.isoOriginY,
      cellsX: levelView.cellsX,
      cellsY: levelView.cellsY,
      blocked: levelView.blocked,
      gridWidth: levelView.gridWidth,
      collisionMasks: levelView.collisionMasks,
    }
  }

  const key = neighbours.map(n => `${n.areaId}:${n.seed}`).join(',')
  const cached = mergedCollisionGridCache.get(levelView)
  if (cached && cached.key === key) {
    return cached.grid
  }

  const blocked = new Uint8Array(levelView.blocked)
  const collisionMasks = new Uint16Array(levelView.collisionMasks)
  const w = levelView.gridWidth
  const h = levelView.subHeight

  for (const nv of neighbours) {
    const startWX = Math.max(levelView.subOriginX, nv.subOriginX)
    const endWX = Math.min(
      levelView.subOriginX + w,
      nv.subOriginX + nv.subWidth,
    )
    const startWY = Math.max(levelView.subOriginY, nv.subOriginY)
    const endWY = Math.min(
      levelView.subOriginY + h,
      nv.subOriginY + nv.subHeight,
    )
    for (let wy = startWY; wy < endWY; wy += 1) {
      const ly = wy - levelView.subOriginY
      const nly = wy - nv.subOriginY
      const rowOffset = ly * w
      const nRowOffset = nly * nv.gridWidth
      for (let wx = startWX; wx < endWX; wx += 1) {
        const lx = wx - levelView.subOriginX
        const idx = rowOffset + lx
        const curMask = collisionMasks[idx] ?? COLLIDE_MASK_INVALID
        if ((curMask & COLLIDE_MASK_INVALID) !== COLLIDE_MASK_INVALID) continue
        const nlx = wx - nv.subOriginX
        const nIdx = nRowOffset + nlx
        const nMask = nv.collisionMasks[nIdx] ?? COLLIDE_MASK_INVALID
        if ((nMask & COLLIDE_MASK_INVALID) === COLLIDE_MASK_INVALID) continue
        collisionMasks[idx] = nMask
        blocked[idx] = nv.blocked[nIdx] ?? 1
      }
    }
  }

  const grid: CollisionGrid = {
    originX: levelView.isoOriginX,
    originY: levelView.isoOriginY,
    cellsX: levelView.cellsX,
    cellsY: levelView.cellsY,
    blocked,
    gridWidth: w,
    collisionMasks,
  }
  mergedCollisionGridCache.set(levelView, { key, grid })
  return grid
}

/**
 * Diablo II 1.13c isometric intra-cell baseline offset (`sortY` delta in ortho pixels)
 * for a wall tile of a given DT1/DS1 orientation `type`.
 *
 * Each DS1 cell spans 5×5 sub-tiles (`ORTHO_CELL_HEIGHT = 40`, `ORTHO_SUB_TILE_HEIGHT = 8`),
 * so a unit at sub-cell offset `(dx, dy) ∈ [0..4]` has `worldY = (cellX + cellY) * 40 + (dx + dy) * 8`.
 * - Left/right/door walls (`type 1, 2, 6, 7, 8, 9`) run across the cell center (`dx + dy = 5` -> `+40`).
 * - North corner walls (`type 3, 4`) sit near the upper-middle baseline (`+24`).
 * - Left/right walls & doors (`type 1, 2, 6, 7, 8, 9`) sit along the north-west (`dx = 0`) or north-east (`dy = 0`)
 *   edge of cell `(cellX, cellY)` (`+8`), so any unit on a walkable foreground subtile inside `(cellX, cellY)`
 *   (`dx >= 1` or `dy >= 1`, `(dx + dy) * 8 >= 8`) sorts in front of its own cell's north wall, while any unit
 *   in a behind-wall cell (`uCellX + uCellY < cellX + cellY`) is occluded by DrawGrid cell-row ordering (`0x6fb4ee90`).
 * - North corner / pillar / tree walls (`type 3, 4, 5, 12, 14`) occupy the north corner (`dx in {0,1}, dy in {0,1}`,
 *   `+16`), so any unit on a walkable foreground subtile inside `(cellX, cellY)` (`dx + dy >= 2 -> +16..+64`) sorts
 *   in front of the cell's pillar/palm tree/corner wall (#1330).
 * - Exit walls (`type 10, 11`), lower walls (`16..19`), floors (`0`), shadows (`13`), roofs (`15`): `+0`.
 */
export function wallSortOffset(wallType: number | undefined): number {
  switch (wallType) {
    case 1:
    case 2:
    case 6:
    case 7:
    case 8:
    case 9:
      return 8
    case 3:
    case 4:
    case 5:
    case 12:
    case 14:
      return 16
    default:
      return 0
  }
}

export function wallSortY(cellX: number, cellY: number, wallType?: number): number {
  return (cellX + cellY) * 40 + wallSortOffset(wallType)
}

/** `DrawFloors` (`0x6FAC42DE`) min-edge proximity threshold in sub-tiles (2D / perspective). */
export const FLOOR_EDGE_MIN_MARGIN_2D_113C = 30
export const FLOOR_EDGE_MIN_MARGIN_PERSP_113C = 33
/** `DrawFloors` (`0x6FAC42E8`) max-edge proximity threshold in sub-tiles (2D / perspective). */
export const FLOOR_EDGE_MAX_MARGIN_2D_113C = 25
export const FLOOR_EDGE_MAX_MARGIN_PERSP_113C = 23
/** `DrawFloors` (`0x6FAC3FD0..0x6FAC4035`) stamps 3 consecutive floor cells per triggered edge. */
export const FLOOR_EDGE_STAMP_COUNT_113C = 3
/** `DrawRoofs` (`0x6FAC3A63..0x6FAC3C5F`) outer wall-layer pass count (`ebx = 1..4`). */
export const ROOF_WALL_LAYER_COUNT_113C = 4

/**
 * Extracts the 1-based wall/roof layer `(dwFlags >> 14) & 7` (`D2Common:0x6FDB8AB6`,
 * `D2Client:0x6FAC3A7C`, `0x6FB2A4A2`). Defaults to `1` when neither `wallLayer` nor
 * `tileFlags` is attached (synthetic or legacy single-layer draws).
 */
export function resolveWallLayer113c(tile: {
  readonly wallLayer?: number | undefined
  readonly tileFlags?: number | undefined
}): number {
  return tile.wallLayer ?? (tile.tileFlags !== undefined ? (tile.tileFlags >>> 14) & 7 : 1)
}

/** `DrawFloors` (`0x6FAC42CA..0x6FAC42EC`) sub-tile proximity thresholds for edge-fill. */
export function floorEdgeMargins113c(perspective: boolean): { readonly min: number; readonly max: number } {
  return perspective
    ? { min: FLOOR_EDGE_MIN_MARGIN_PERSP_113C, max: FLOOR_EDGE_MAX_MARGIN_PERSP_113C }
    : { min: FLOOR_EDGE_MIN_MARGIN_2D_113C, max: FLOOR_EDGE_MAX_MARGIN_2D_113C }
}

/**
 * `D2Common.dll` `0x6FD7E0C0` (`DRLG_InitActDefaultTile`, returned by `#10833` at `0x6FAC3FAE`):
 * selects the Act's default floor tile `(style, sequence)` (type 0). Acts 4 and 5 return early
 * leaving `pTileGfx` null (`0x6FD7E0FF`).
 */
export function actDefaultFloorTileSpec113c(
  act: number,
): { readonly style: number; readonly sequence: number } | null {
  switch (act) {
    case 1:
      return { style: 0, sequence: 0 }
    case 2:
      return { style: 0, sequence: 1 }
    case 3:
      return { style: 29, sequence: 12 }
    default:
      return null
  }
}

/**
 * `D2Client.dll` `0x6FAC41DC..0x6FAC4233`: `bFloorFilter` is enabled strictly on floor layer 1
 * when `Levels.txt FloorFilter (+0x214) != 0` (130 of 136 levels; 0 on Act 5 levels 110..112, 117, 120, 121).
 */
export function shouldApplyFloorFilter113c(levelId: number, floorLayer: number): boolean {
  return CANONICAL_LEVEL_LIGHTING[levelId]?.floorFilter === true && floorLayer === 1
}

/**
 * `D2Client.dll` `0x6FAC40BA..0x6FAC40E2`: edge-fill activates only when `Levels.txt DrawEdges (+0x09) != 0`,
 * no side panel is open (`[0x6FBCC414] == 0`), and the video mode is `800x600` (`D2gfx.#10031 == 2`,
 * extended here to widescreen viewports `>= 800x600`).
 */
export function shouldDrawFloorEdges113c(
  levelId: number,
  panelMode: number,
  viewportWidth: number,
  viewportHeight: number,
): boolean {
  return (
    CANONICAL_LEVEL_LIGHTING[levelId]?.drawEdges === true &&
    panelMode === 0 &&
    viewportWidth >= 800 &&
    viewportHeight >= 600
  )
}

/** Mutable mirror of `SceneTileQuad` for the in-place rebuild pool (#941). */
type PooledSceneTileQuad = { -readonly [K in keyof SceneTileQuad]: SceneTileQuad[K] }

function acquirePooledQuad(pool: PooledSceneTileQuad[], cursor: number): PooledSceneTileQuad {
  let quad = pool[cursor]
  if (quad === undefined) {
    // Initialize every property upfront so every pooled quad shares one monomorphic V8 hidden class.
    quad = {
      cellX: 0,
      cellY: 0,
      worldX: 0,
      worldY: 0,
      sortY: 0,
      act: 1,
      library: 0,
      tile: 0,
      type: undefined,
      style: undefined,
      lightDirection: undefined,
      roofHeight: undefined,
      faded: undefined,
      dt1Path: '',
      placement: null,
      blockCount: undefined,
      animatedPlacements: undefined,
      materialFlags: undefined,
      floorFilter: undefined,
      wallLayer: undefined,
      tileFlags: undefined,
      fadeBox: undefined,
      noFade: undefined,
      revealHidden: undefined,
      popLinkage: undefined,
    }
    pool.push(quad)
  }
  return quad
}

const TILE_SPATIAL_BUCKET_SHIFT = 8

interface TileSpatialGrid {
  readonly items: readonly LevelDrawItem[]
  readonly buckets: Map<number, number[]>
  readonly visitStamp: Uint32Array
  stamp: number
}

interface LevelSpatialCache {
  readonly floorsRef: readonly LevelDrawItem[]
  readonly floorsLen: number
  readonly shadowsRef: readonly LevelDrawItem[]
  readonly shadowsLen: number
  readonly wallsRef: readonly LevelDrawItem[]
  readonly wallsLen: number
  readonly roofsRef: readonly LevelDrawItem[]
  readonly roofsLen: number
  readonly floorLayer1: TileSpatialGrid
  readonly floorLayer2: TileSpatialGrid
  readonly shadows: TileSpatialGrid
  readonly walls: TileSpatialGrid
  readonly roofs: TileSpatialGrid
  readonly sampleFloor: LevelDrawItem | null
  readonly actDefaultFloors: Map<number, LevelDrawItem | null>
}

const levelSpatialCaches = new WeakMap<LevelView, LevelSpatialCache>()
const scratchSpatialIndices: number[] = []
const scratchNvCells: number[] = []

function compareNumAsc(a: number, b: number): number {
  return a - b
}

function packBucketKey(bx: number, by: number): number {
  return ((by & 0xffff) << 16) | (bx & 0xffff)
}

function buildTileSpatialGrid(items: readonly LevelDrawItem[]): TileSpatialGrid {
  const buckets = new Map<number, number[]>()
  for (let i = 0; i < items.length; i += 1) {
    const it = items[i]!
    const w = it.placement?.width ?? 0
    const h = it.placement?.height ?? 0
    const minBx = it.x >> TILE_SPATIAL_BUCKET_SHIFT
    const maxBx = (it.x + w) >> TILE_SPATIAL_BUCKET_SHIFT
    const minBy = it.y >> TILE_SPATIAL_BUCKET_SHIFT
    const maxBy = (it.y + h) >> TILE_SPATIAL_BUCKET_SHIFT
    for (let by = minBy; by <= maxBy; by += 1) {
      for (let bx = minBx; bx <= maxBx; bx += 1) {
        const key = packBucketKey(bx, by)
        let list = buckets.get(key)
        if (list === undefined) {
          list = []
          buckets.set(key, list)
        }
        list.push(i)
      }
    }
  }
  return {
    items,
    buckets,
    visitStamp: new Uint32Array(items.length),
    stamp: 0,
  }
}

function queryTileSpatialGrid(
  grid: TileSpatialGrid,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
  outIndices: number[],
): void {
  outIndices.length = 0
  if (grid.items.length === 0) return
  grid.stamp = (grid.stamp + 1) >>> 0
  if (grid.stamp === 0) {
    grid.visitStamp.fill(0)
    grid.stamp = 1
  }
  const stamp = grid.stamp
  const visitStamp = grid.visitStamp
  const items = grid.items
  const minBx = Math.floor(minX) >> TILE_SPATIAL_BUCKET_SHIFT
  const maxBx = Math.floor(maxX) >> TILE_SPATIAL_BUCKET_SHIFT
  const minBy = Math.floor(minY) >> TILE_SPATIAL_BUCKET_SHIFT
  const maxBy = Math.floor(maxY) >> TILE_SPATIAL_BUCKET_SHIFT
  for (let by = minBy; by <= maxBy; by += 1) {
    for (let bx = minBx; bx <= maxBx; bx += 1) {
      const list = grid.buckets.get(packBucketKey(bx, by))
      if (list === undefined) continue
      for (let k = 0; k < list.length; k += 1) {
        const idx = list[k]!
        if (visitStamp[idx] === stamp) continue
        visitStamp[idx] = stamp
        const it = items[idx]!
        const w = it.placement?.width ?? 0
        const h = it.placement?.height ?? 0
        if (it.x + w >= minX && it.x <= maxX && it.y + h >= minY && it.y <= maxY) {
          outIndices.push(idx)
        }
      }
    }
  }
  if (outIndices.length > 1) {
    outIndices.sort(compareNumAsc)
  }
}

function getLevelSpatialCache(view: LevelView): LevelSpatialCache {
  const existing = levelSpatialCaches.get(view)
  if (
    existing !== undefined &&
    existing.floorsRef === view.floors &&
    existing.floorsLen === view.floors.length &&
    existing.shadowsRef === view.shadows &&
    existing.shadowsLen === view.shadows.length &&
    existing.wallsRef === view.walls &&
    existing.wallsLen === view.walls.length &&
    existing.roofsRef === view.roofs &&
    existing.roofsLen === view.roofs.length
  ) {
    return existing
  }
  const floor1: LevelDrawItem[] = []
  const floor2: LevelDrawItem[] = []
  let sampleFloor: LevelDrawItem | null = null
  for (let i = 0; i < view.floors.length; i += 1) {
    const f = view.floors[i]!
    if (!f.placement && f.blockCount === 0) continue
    if (f.tileFlags !== undefined && (f.tileFlags & 0x408) !== 0) continue
    if (sampleFloor === null && f.placement) sampleFloor = f
    const layer = f.floorLayer ?? (f.tileFlags !== undefined ? (f.tileFlags >>> 14) & 7 : 1)
    if (layer === 1) floor1.push(f)
    else if (layer === 2) floor2.push(f)
  }
  const shadows: LevelDrawItem[] = []
  for (let i = 0; i < view.shadows.length; i += 1) {
    const s = view.shadows[i]!
    if (!s.placement && s.blockCount === 0) continue
    shadows.push(s)
  }
  const walls: LevelDrawItem[] = []
  for (let i = 0; i < view.walls.length; i += 1) {
    const w = view.walls[i]!
    if (!w.placement && w.blockCount === 0) continue
    walls.push(w)
  }
  const cache: LevelSpatialCache = {
    floorsRef: view.floors,
    floorsLen: view.floors.length,
    shadowsRef: view.shadows,
    shadowsLen: view.shadows.length,
    wallsRef: view.walls,
    wallsLen: view.walls.length,
    roofsRef: view.roofs,
    roofsLen: view.roofs.length,
    floorLayer1: buildTileSpatialGrid(floor1),
    floorLayer2: buildTileSpatialGrid(floor2),
    shadows: buildTileSpatialGrid(shadows),
    walls: buildTileSpatialGrid(walls),
    roofs: buildTileSpatialGrid(view.roofs),
    sampleFloor,
    actDefaultFloors: new Map(),
  }
  levelSpatialCaches.set(view, cache)
  return cache
}

function getCachedActDefaultFloor(cache: LevelSpatialCache, actId: number): LevelDrawItem | null {
  if (cache.actDefaultFloors.has(actId)) return cache.actDefaultFloors.get(actId)!
  const spec = actDefaultFloorTileSpec113c(actId)
  let found: LevelDrawItem | null = null
  if (spec !== null) {
    const floors = cache.floorsRef
    for (let i = 0; i < floors.length; i += 1) {
      const f = floors[i]!
      if (!f.placement && f.blockCount === 0) continue
      if (f.tileFlags !== undefined && (f.tileFlags & 0x408) !== 0) continue
      if (f.placement && (f.type ?? 0) === 0 && f.style === spec.style && f.sequence === spec.sequence) {
        found = f
        break
      }
    }
  }
  cache.actDefaultFloors.set(actId, found)
  return found
}

function compareWallQuads(a: SceneTileQuad, b: SceneTileQuad): number {
  return (
    a.cellX + a.cellY - (b.cellX + b.cellY) ||
    a.sortY - b.sortY ||
    a.cellY - b.cellY ||
    a.cellX - b.cellX ||
    resolveWallLayer113c(a) - resolveWallLayer113c(b) ||
    a.worldX - b.worldX ||
    a.worldY - b.worldY
  )
}

function compareRoofQuads(a: SceneTileQuad, b: SceneTileQuad): number {
  return (
    resolveWallLayer113c(a) - resolveWallLayer113c(b) ||
    a.cellX + a.cellY - (b.cellX + b.cellY) ||
    a.cellY - b.cellY ||
    a.cellX - b.cellX ||
    a.worldX - b.worldX ||
    a.worldY - b.worldY
  )
}

/**
 * In-place variant of the old `mapLevelDrawToQuad` (#941): writes the same
 * field set into a pooled quad instead of allocating a fresh object per visible
 * tile per frame. Optional fields are assigned `undefined` when absent so the
 * quad keeps a single monomorphic V8 hidden class without carrying stale values.
 */
function fillQuadFromLevelDraw(
  quad: PooledSceneTileQuad,
  item: LevelDrawItem,
  fallbackActId: number,
  dCellX = 0,
  dCellY = 0,
  dIsoX = 0,
  dIsoY = 0,
): void {
  const cellX = item.cellX + dCellX
  const cellY = item.cellY + dCellY
  quad.cellX = cellX
  quad.cellY = cellY
  quad.worldX = item.x + dIsoX
  quad.worldY = item.y + dIsoY
  quad.sortY = wallSortY(cellX, cellY, item.type)
  quad.act = item.placement?.act ?? fallbackActId
  quad.library = item.library
  quad.tile = item.tile
  quad.type = item.type
  quad.style = item.style
  quad.lightDirection = item.lightDirection
  quad.roofHeight = item.roofHeight
  quad.faded = undefined
  quad.dt1Path = item.dt1Path
  quad.placement = item.placement
  quad.blockCount = item.blockCount
  quad.animatedPlacements = item.animatedPlacements
  quad.materialFlags = item.materialFlags
  if (item.fadeBox !== undefined) {
    let fadeBox = quad.fadeBox as { index: number; x: number; y: number } | undefined
    if (fadeBox === undefined) {
      fadeBox = { index: 0, x: 0, y: 0 }
      quad.fadeBox = fadeBox
    }
    fadeBox.index = item.fadeBox.index
    fadeBox.x = item.fadeBox.x + dCellX
    fadeBox.y = item.fadeBox.y + dCellY
  } else {
    quad.fadeBox = undefined
  }
  quad.noFade = item.noFade === true ? true : undefined
  quad.revealHidden = item.revealHidden === true ? true : undefined
  quad.popLinkage = item.popLinkage === true ? true : undefined
  quad.wallLayer = item.wallLayer
  quad.tileFlags = item.tileFlags
  quad.floorFilter = undefined
}

/**
 * Level-local sub-tile shift for the active `LevelView`.
 *
 * Contract: every unit / player coordinate fed into a `ClientWorldSceneSource` is an absolute
 * world sub-tile coordinate as sent by D2GS (`0x15`, `0x59`, `0x95`, `0xAC`, ...). The level-local
 * sub-tile is always `world - levelView.subOrigin` (`subOrigin = DRLG coord * 5`). There is no
 * heuristic "already local?" guess any more (the old `player < origin * 0.5` probe silently accepted
 * two coordinate contracts). Without a `LevelView` there is no level to anchor to: shift is zero and
 * `isWorldReady()` reports not-ready so the renderer does not draw units at arbitrary positions.
 */
function resolveLevelSubTileShift(
  levelView: LevelView | null | undefined,
): { readonly shiftX: number; readonly shiftY: number } {
  if (!levelView) {
    return { shiftX: 0, shiftY: 0 }
  }
  return { shiftX: levelView.subOriginX, shiftY: levelView.subOriginY }
}

/** Move the adapter's world-space near-room rectangles into the lighting pass's level-local sub-tiles. */
function toLocalAmbient(
  ambient: SceneAmbientState | null,
  shiftX: number,
  shiftY: number,
): LightingAmbientInputs | null {
  if (ambient === null) return null
  return {
    playerRoom: ambient.playerRoom,
    nearRooms: ambient.nearRooms.map(room => ({
      subX: room.worldSubX - shiftX,
      subY: room.worldSubY - shiftY,
      subW: room.subW,
      subH: room.subH,
      ambient: room.ambient,
    })),
  }
}

function normalizeUnitsToLocalSubTiles(
  units: Iterable<RenderableUnitInput>,
  shiftX: number,
  shiftY: number,
): RenderableUnitInput[] {
  if (shiftX === 0 && shiftY === 0) {
    return Array.from(units)
  }
  const result: RenderableUnitInput[] = []
  for (const u of units) {
    result.push({
      ...u,
      x: u.x - shiftX,
      y: u.y - shiftY,
      ...(u.targetX !== undefined ? { targetX: u.targetX - shiftX } : {}),
      ...(u.targetY !== undefined ? { targetY: u.targetY - shiftY } : {}),
      ...(u.originX !== undefined ? { originX: u.originX - shiftX } : {}),
      ...(u.originY !== undefined ? { originY: u.originY - shiftY } : {}),
      ...(u.lightX !== undefined ? { lightX: u.lightX - shiftX } : {}),
      ...(u.lightY !== undefined ? { lightY: u.lightY - shiftY } : {}),
    })
  }
  return result
}

function getIterableUnitCount(units: Iterable<RenderableUnitInput>): number | null {
  if (Array.isArray(units)) {
    return units.length
  }
  if (
    typeof units === 'object' &&
    units !== null &&
    'size' in units &&
    typeof (units as { readonly size?: unknown }).size === 'number'
  ) {
    return (units as { readonly size: number }).size
  }
  return null
}

/** Default padded-view cull margin shared by the static tile pass and the entity pass. */
export const SCENE_CULL_PADDING_PX = 240

/**
 * Extra cull margin for the entity pass on top of `SCENE_CULL_PADDING_PX`: art anchored at a
 * unit's feet can reach well past the anchor (tall sprites, auras) and a culled unit's light
 * emitter is dropped with it, so the bound must also cover light falloff that still touches
 * the viewport. 256px ≈ the largest sprites/auras; light falloff beyond it is imperceptible.
 */
const UNIT_CULL_EXTRA_PX = 256

/**
 * Single-pass level-local sub-tile normalization + padded viewport cull for the per-frame
 * entity pass (#1031): tests the projected isometric position against the camera rect padded
 * by `cullPaddingPx + UNIT_CULL_EXTRA_PX` BEFORE allocating the shifted unit clone, avoiding
 * intermediate array allocations and off-screen object clones.
 */
function cullAndNormalizeUnitsToPaddedView(
  units: Iterable<RenderableUnitInput>,
  shiftX: number,
  shiftY: number,
  cameraTopLeft: { readonly x: number; readonly y: number },
  profile: ViewportProfile,
  cullPaddingPx: number,
  isoOriginX: number,
  isoOriginY: number,
  kept: RenderableUnitInput[] = [],
): RenderableUnitInput[] {
  const pad = cullPaddingPx + UNIT_CULL_EXTRA_PX
  const minX = cameraTopLeft.x - pad
  const maxX = cameraTopLeft.x + profile.width + pad
  const minY = cameraTopLeft.y - pad
  const maxY = cameraTopLeft.y + profile.height + pad
  kept.length = 0
  if (Array.isArray(units)) {
    for (let i = 0; i < units.length; i += 1) {
      const u = units[i] as RenderableUnitInput
      const x = (typeof u.x === 'number' ? u.x : typeof u.subtileX === 'number' ? u.subtileX : 0) - shiftX
      const y = (typeof u.y === 'number' ? u.y : typeof u.subtileY === 'number' ? u.subtileY : 0) - shiftY
      const isoX = (x - y) * 16 + isoOriginX
      const isoY = (x + y) * 8 + isoOriginY
      if (isoX >= minX && isoX <= maxX && isoY >= minY && isoY <= maxY) kept.push(u)
    }
    return kept
  }
  for (const u of units) {
    const x = (typeof u.x === 'number' ? u.x : typeof u.subtileX === 'number' ? u.subtileX : 0) - shiftX
    const y = (typeof u.y === 'number' ? u.y : typeof u.subtileY === 'number' ? u.subtileY : 0) - shiftY
    const isoX = (x - y) * 16 + isoOriginX
    const isoY = (x + y) * 8 + isoOriginY
    if (isoX >= minX && isoX <= maxX && isoY >= minY && isoY <= maxY) kept.push(u)
  }
  return kept
}

/**
 * Returns the canonical 1.13c / SGD2FreeRes player-anchored viewport top-left coordinates
 * (`D2Client.dll` `0x6fb3b142..0x6fb3b1a7` & `0x6fb010f0..0x6fb0116c`, Issue #1401).
 *
 * Diablo II never shifts or clamps the camera center away from the local player at map boundaries;
 * shifting the render camera decouples world rendering from `ViewportCamera` / `CommandMapper`
 * mouse hit-testing, pathfinding, and Teleport targeting, and causes violent camera swings across
 * dungeon rooms. Widescreen outdoor margin corners are filled via border skirt floor quads instead.
 */
export function computeConvergedCameraTopLeft(
  baseCamX: number,
  baseCamY: number,
  _profile?: ViewportProfile,
  _levelView?: LevelView | null | undefined,
  _neighbours?: readonly LevelView[] | null | undefined,
): { readonly x: number; readonly y: number } {
  return { x: baseCamX, y: baseCamY }
}

/**
 * Concrete `SceneSource` implementation backed by `ClientWorld` unit state, `LevelView`, and `TileAtlas`.
 */
export class ClientWorldSceneSource implements SceneSource {
  private viewportProfile: ViewportProfile
  private stateProvider: () => ClientSceneWorldAdapter
  /**
   * Render-time transform of the provider's state (PD2 `d2fps` motion smoothing,
   * `loop/scene-motion-smoothing.ts`). Applied on every provider read, so the world, camera, lighting
   * and hit-testing all see the same smoothed positions.
   */
  private stateFilter: ((st: ClientSceneWorldAdapter) => ClientSceneWorldAdapter) | null = null
  private inFrame = false
  private activeFrameState: ClientSceneWorldAdapter | null = null
  private cachedSceneDrawables: readonly SceneUnitDrawable[] | null = null
  /**
   * Static tile-quad pass cache (#941). The five quad arrays depend only on the
   * level view identity, viewport, camera top-left (already includes panel shift
   * and shake), act fallback, and cull padding — never on `tick`. When that
   * signature is unchanged the previous arrays are returned as-is (identical
   * content, zero rebuild cost); on a miss the arrays are refilled in place from
   * the quad/fadeBox pools so a moving camera allocates nothing per frame.
   * Consumers treat quads as read-only and only read them synchronously within
   * the frame that produced the snapshot (`renderSceneSourceFrame` copies
   * before sorting; `lastRenderSnapshot` retains only scalars across frames).
   */
  private staticPassCache: {
    levelView: LevelView | null | undefined
    neighbours: readonly LevelView[] | null | undefined
    actId: number
    levelId: number
    panelMode: number
    edgePlayerCellKey: number
    viewportWidth: number
    viewportHeight: number
    lastCamX: number
    lastCamY: number
    cullPaddingPx: number
    floorQuads: PooledSceneTileQuad[]
    shadowQuads: PooledSceneTileQuad[]
    lowerWallQuads: PooledSceneTileQuad[]
    upperWallQuads: PooledSceneTileQuad[]
    roofQuads: PooledSceneTileQuad[]
    quadPool: PooledSceneTileQuad[]
    drawnFloorCells: Set<number>
    drawnShadowCells: Set<number>
    drawnWallCells: Set<number>
    drawnRoofCells: Set<number>
  } | null = null
  private readonly pooledLocalUnits: RenderableUnitInput[] = []
  private readonly scratchPlayerStates = new Set<number>()
  private cachedEntitiesPass: {
    st: ClientSceneWorldAdapter
    unitsRef: Iterable<RenderableUnitInput>
    tick: number
    levelId: number
    shiftX: number
    shiftY: number
    isoOriginX: number
    isoOriginY: number
    cullPaddingPx: number
    camX: number
    camY: number
    entities: BuildSceneDrawablesResult
  } | null = null
  private cachedSnapshotContext: {
    readonly st: ClientSceneWorldAdapter
    readonly entities: BuildSceneDrawablesResult
    readonly localPlayerSub: { readonly x: number; readonly y: number }
    readonly playerWorld: { readonly x: number; readonly y: number }
    readonly panelShiftX: number
    readonly shiftX: number
    readonly shiftY: number
    readonly isoOriginX: number
    readonly isoOriginY: number
    readonly tick: number
    readonly levelId: number
    readonly unitCount: number
  } | null = null

  constructor(
    stateProvider: () => ClientSceneWorldAdapter,
    initialViewport: ViewportProfile | ViewportResolution = DEFAULT_VIEWPORT_PROFILE,
  ) {
    this.stateProvider = stateProvider
    this.viewportProfile = getViewportProfile(initialViewport)
  }

  beginFrame(): void {
    this.inFrame = true
    this.activeFrameState = null
  }

  endFrame(): void {
    this.inFrame = false
    this.activeFrameState = null
  }

  /** Install (or clear with `null`) the render-time state transform; see {@link stateFilter}. */
  setStateFilter(filter: ((st: ClientSceneWorldAdapter) => ClientSceneWorldAdapter) | null): void {
    this.stateFilter = filter
    this.activeFrameState = null
  }

  private readState(): ClientSceneWorldAdapter {
    const st = this.stateProvider()
    return this.stateFilter ? this.stateFilter(st) : st
  }

  private getState(): ClientSceneWorldAdapter {
    if (this.inFrame) {
      if (!this.activeFrameState) {
        this.activeFrameState = this.readState()
      }
      return this.activeFrameState
    }
    return this.readState()
  }

  private resolveActId(st: ClientSceneWorldAdapter): 1 | 2 | 3 | 4 | 5 {
    if (st.actId !== undefined) return st.actId
    if (st.levelView) {
      return Math.max(1, Math.min(5, (st.levelView.act ?? 0) + 1)) as 1 | 2 | 3 | 4 | 5
    }
    return 1
  }

  private resolveLevelId(st: ClientSceneWorldAdapter): number {
    return st.levelId ?? st.levelView?.areaId ?? 1
  }

  private resolveWorldReady(st: ClientSceneWorldAdapter): boolean {
    return Boolean(st.levelView) && (st.playerSubX !== 0 || st.playerSubY !== 0)
  }

  getViewportProfile(): ViewportProfile {
    return this.viewportProfile
  }

  setViewportProfile(profile: ViewportProfile | ViewportResolution): ViewportProfile {
    this.viewportProfile = getViewportProfile(profile)
    return this.viewportProfile
  }

  getActId(): 1 | 2 | 3 | 4 | 5 {
    return this.resolveActId(this.getState())
  }

  getLevelId(): number {
    return this.resolveLevelId(this.getState())
  }

  getTick(): number {
    return this.getState().tick ?? 0
  }

  getLevelView(): LevelView | null {
    return this.getState().levelView ?? null
  }

  getNeighbourLevelViews(): readonly LevelView[] {
    return this.getState().neighbourLevelViews ?? []
  }

  getPlayerSubTile(): { readonly x: number; readonly y: number } {
    const st = this.getState()
    return { x: st.playerSubX, y: st.playerSubY }
  }

  /**
   * The world can only be drawn once D2GS has (a) loaded the act/level (`0x03 LoadAct` →
   * `LevelView`) and (b) assigned the local player a world position (`0x15` / `0x95` / ...).
   * D2 world sub-tile coordinates are always far from `(0, 0)` (DRLG act origins), so `(0, 0)`
   * means "not yet assigned". Until then nothing world-relative may be drawn (#539: never guess a
   * spawn / camera anchor).
   */
  isWorldReady(): boolean {
    return this.resolveWorldReady(this.getState())
  }

  getPlayerLocalSubTile(): { readonly x: number; readonly y: number } {
    const st = this.getState()
    const { shiftX, shiftY } = resolveLevelSubTileShift(st.levelView)
    return {
      x: st.playerSubX - shiftX,
      y: st.playerSubY - shiftY,
    }
  }

  getPlayerWorldOrtho(): { readonly x: number; readonly y: number } {
    const st = this.getState()
    const { shiftX, shiftY } = resolveLevelSubTileShift(st.levelView)
    const isoOriginX = st.levelView?.isoOriginX ?? 0
    const isoOriginY = st.levelView?.isoOriginY ?? 0
    return subTileToWorldOrtho(
      st.playerSubX - shiftX,
      st.playerSubY - shiftY,
      isoOriginX,
      isoOriginY,
    )
  }

  getCameraTopLeft(profile: ViewportProfile = this.viewportProfile): {
    readonly x: number
    readonly y: number
  } {
    const st = this.getState()
    const { shiftX, shiftY } = resolveLevelSubTileShift(st.levelView)
    const isoOriginX = st.levelView?.isoOriginX ?? 0
    const isoOriginY = st.levelView?.isoOriginY ?? 0
    const playerWorld = subTileToWorldOrtho(
      st.playerSubX - shiftX,
      st.playerSubY - shiftY,
      isoOriginX,
      isoOriginY,
    )
    const panelShiftX =
      st.panelShiftX ?? computePanelCameraShift(st.leftPanelOpen, st.rightPanelOpen, panelDockWidth(profile))
    const shakeX = st.shakeOffsetX ?? 0
    const shakeY = st.shakeOffsetY ?? 0
    const baseCamX = playerWorld.x + panelShiftX + shakeX - profile.width / 2
    const baseCamY = playerWorld.y + CAMERA_Y_OFFSET + shakeY - profile.height / 2
    return computeConvergedCameraTopLeft(
      baseCamX,
      baseCamY,
      profile,
      st.levelView,
      st.neighbourLevelViews,
    )
  }

  isSubTileWalkable(subX: number, subY: number): boolean {
    const st = this.getState()
    // No LevelView → no collision data → nothing is walkable (never a permissive `return true`).
    if (!st.levelView) return false
    const sx = Math.floor(subX)
    const sy = Math.floor(subY)
    if (isWalkableWorldSubTile(st.levelView, sx, sy)) return true
    if (st.neighbourLevelViews) {
      for (const nv of st.neighbourLevelViews) {
        if (nv && isWalkableWorldSubTile(nv, sx, sy)) return true
      }
    }
    return false
  }

  buildFrameSnapshot(cullPaddingPx = SCENE_CULL_PADDING_PX): SceneFrameSnapshot {
    const st = this.getState()
    const profile = this.viewportProfile
    const { shiftX, shiftY } = resolveLevelSubTileShift(st.levelView)
    const isoOriginX = st.levelView?.isoOriginX ?? 0
    const isoOriginY = st.levelView?.isoOriginY ?? 0
    const playerSubTile = { x: st.playerSubX, y: st.playerSubY }
    const playerLocalSubTile = { x: st.playerSubX - shiftX, y: st.playerSubY - shiftY }
    const playerWorld = subTileToWorldOrtho(
      st.playerSubX - shiftX,
      st.playerSubY - shiftY,
      isoOriginX,
      isoOriginY,
    )
    const panelShiftX =
      st.panelShiftX ?? computePanelCameraShift(st.leftPanelOpen, st.rightPanelOpen, panelDockWidth(profile))
    const shakeX = st.shakeOffsetX ?? 0
    const shakeY = st.shakeOffsetY ?? 0
    const rawCamX = playerWorld.x + panelShiftX + shakeX - profile.width / 2
    const rawCamY = playerWorld.y + CAMERA_Y_OFFSET + shakeY - profile.height / 2
    const cameraTopLeft = computeConvergedCameraTopLeft(
      rawCamX,
      rawCamY,
      profile,
      st.levelView,
      st.neighbourLevelViews,
    )

    const actId = this.resolveActId(st)
    const levelId = this.resolveLevelId(st)
    const worldReady = this.resolveWorldReady(st)

    // #941: the five quad arrays are a pure function of the inputs below (never of
    // `tick`), so an unchanged signature reuses the previous arrays verbatim and a
    // changed one rebuilds them in place from the pooled quads — idle frames skip
    // the tile walk entirely, moving frames allocate nothing.
    // The camera is keyed by 64px buckets, not exact pixels: a walking camera only
    // rebuilds when it crosses a bucket boundary (~every 13 frames at run speed),
    // and the cached set stays a valid superset because the cull padding (240px by
    // default) dwarfs the ≤64px in-bucket drift. Small paddings fall back to exact
    // camera matching so the superset guarantee never depends on the caller.
    // Use hysteresis around the last rebuild center (120px at default 240px padding) instead of
    // fixed modulo-64 buckets so screenShake oscillating across a 64px boundary cannot thrash the
    // tile cache. Small paddings (< 64px) fall back to exact camera matching.
    const CAMERA_HYSTERESIS_MIN_PAD = 64
    const cameraHysteresisPx =
      cullPaddingPx >= CAMERA_HYSTERESIS_MIN_PAD ? Math.min(120, Math.floor(cullPaddingPx * 0.5)) : 0
    const passCache = this.staticPassCache
    const prevNeighbours = passCache?.neighbours
    const nextNeighbours = st.neighbourLevelViews
    const neighboursMatch =
      passCache !== null &&
      (prevNeighbours === nextNeighbours ||
        (prevNeighbours != null &&
          nextNeighbours != null &&
          prevNeighbours.length === nextNeighbours.length &&
          prevNeighbours.every((nv, idx) => nv === nextNeighbours[idx])))
    const panelMode = (st.leftPanelOpen ? 2 : 0) | (st.rightPanelOpen ? 1 : 0)
    const isStandard800x600Edge =
      profile.width === 800 &&
      profile.height === 600 &&
      shouldDrawFloorEdges113c(levelId, panelMode, profile.width, profile.height)
    const edgePlayerCellKey = isStandard800x600Edge
      ? ((Math.trunc(playerLocalSubTile.y) & 0xffff) << 16) | (Math.trunc(playerLocalSubTile.x) & 0xffff)
      : 0
    const cameraWithinHysteresis =
      passCache !== null &&
      (cameraHysteresisPx > 0
        ? Math.abs(cameraTopLeft.x - passCache.lastCamX) <= cameraHysteresisPx &&
          Math.abs(cameraTopLeft.y - passCache.lastCamY) <= cameraHysteresisPx
        : cameraTopLeft.x === passCache.lastCamX && cameraTopLeft.y === passCache.lastCamY)
    const signatureHit =
      passCache !== null &&
      passCache.levelView === st.levelView &&
      neighboursMatch &&
      passCache.actId === actId &&
      passCache.levelId === levelId &&
      passCache.panelMode === panelMode &&
      passCache.edgePlayerCellKey === edgePlayerCellKey &&
      passCache.viewportWidth === profile.width &&
      passCache.viewportHeight === profile.height &&
      cameraWithinHysteresis &&
      passCache.cullPaddingPx === cullPaddingPx

    let floorQuads: readonly SceneTileQuad[]
    let shadowQuads: readonly SceneTileQuad[]
    let lowerWallQuads: readonly SceneTileQuad[]
    let upperWallQuads: readonly SceneTileQuad[]
    let roofQuads: readonly SceneTileQuad[]

    if (signatureHit && passCache !== null) {
      floorQuads = passCache.floorQuads
      shadowQuads = passCache.shadowQuads
      lowerWallQuads = passCache.lowerWallQuads
      upperWallQuads = passCache.upperWallQuads
      roofQuads = passCache.roofQuads
    } else {
      const c =
        passCache ?? {
          levelView: null as LevelView | null | undefined,
          neighbours: null as readonly LevelView[] | null | undefined,
          actId: 0,
          levelId: 0,
          panelMode: 0,
          edgePlayerCellKey: 0,
          viewportWidth: 0,
          viewportHeight: 0,
          lastCamX: Number.NaN,
          lastCamY: Number.NaN,
          cullPaddingPx: 0,
          floorQuads: [] as PooledSceneTileQuad[],
          shadowQuads: [] as PooledSceneTileQuad[],
          lowerWallQuads: [] as PooledSceneTileQuad[],
          upperWallQuads: [] as PooledSceneTileQuad[],
          roofQuads: [] as PooledSceneTileQuad[],
          quadPool: [] as PooledSceneTileQuad[],
          drawnFloorCells: new Set<number>(),
          drawnShadowCells: new Set<number>(),
          drawnWallCells: new Set<number>(),
          drawnRoofCells: new Set<number>(),
        }
      this.staticPassCache = c
      c.levelView = st.levelView
      c.neighbours = st.neighbourLevelViews
      c.actId = actId
      c.levelId = levelId
      c.panelMode = panelMode
      c.edgePlayerCellKey = edgePlayerCellKey
      c.viewportWidth = profile.width
      c.viewportHeight = profile.height
      c.lastCamX = cameraTopLeft.x
      c.lastCamY = cameraTopLeft.y
      c.cullPaddingPx = cullPaddingPx
      c.floorQuads.length = 0
      c.shadowQuads.length = 0
      c.lowerWallQuads.length = 0
      c.upperWallQuads.length = 0
      c.roofQuads.length = 0

      let quadCursor = 0
      const nextQuad = (): PooledSceneTileQuad => acquirePooledQuad(c.quadPool, quadCursor++)

      if (st.levelView) {
        const minX = cameraTopLeft.x - cullPaddingPx
        const maxX = cameraTopLeft.x + profile.width + cullPaddingPx
        const minY = cameraTopLeft.y - cullPaddingPx
        const maxY = cameraTopLeft.y + profile.height + cullPaddingPx
        const hasNeighbours = Boolean(
          st.neighbourLevelViews && st.neighbourLevelViews.length > 0,
        )
        c.drawnFloorCells.clear()
        if (hasNeighbours) {
          c.drawnShadowCells.clear()
          c.drawnWallCells.clear()
          c.drawnRoofCells.clear()
        }
        const drawnFloorCells = c.drawnFloorCells
        const drawnShadowCells = hasNeighbours ? c.drawnShadowCells : null
        const drawnWallCells = hasNeighbours ? c.drawnWallCells : null
        const drawnRoofCells = hasNeighbours ? c.drawnRoofCells : null
        const packCellKey = (cx: number, cy: number): number =>
          ((cy & 0xffff) << 16) | (cx & 0xffff)
        // A tile is kept when its bitmap rectangle overlaps the padded view (a wall's or lower wall's art can
        // reach hundreds of pixels past its top-left corner).
        const inView = (x: number, y: number, placement: PackedTilePlacement | null): boolean => {
          const w = placement?.width ?? 0
          const h = placement?.height ?? 0
          return x + w >= minX && x <= maxX && y + h >= minY && y <= maxY
        }

        // D2Client.dll 0x6FAC4200..0x6FAC42A4: two explicit floor-layer passes (1 then 2),
        // skipping `dwFlags & 0x408` (0x6FAC3CED) and tracking drawn floor bounds (0x6FAC3560).
        const primarySpatial = getLevelSpatialCache(st.levelView)
        const defaultFloorSpec = actDefaultFloorTileSpec113c(actId)
        const sampleFloor = primarySpatial.sampleFloor
        const actDefaultFloor = getCachedActDefaultFloor(primarySpatial, actId)
        let minFloorSubX = 0x7fffffff
        let maxFloorSubX = -0x80000000
        let minFloorSubY = 0x7fffffff
        let maxFloorSubY = -0x80000000
        for (let floorPass = 1; floorPass <= 2; floorPass += 1) {
          const floorFilter = shouldApplyFloorFilter113c(levelId, floorPass)
          const grid = floorPass === 1 ? primarySpatial.floorLayer1 : primarySpatial.floorLayer2
          queryTileSpatialGrid(grid, minX, maxX, minY, maxY, scratchSpatialIndices)
          for (let i = 0; i < scratchSpatialIndices.length; i += 1) {
            const f = grid.items[scratchSpatialIndices[i]!]!
            const quad = nextQuad()
            fillQuadFromLevelDraw(quad, f, actId)
            quad.floorFilter = floorFilter
            c.floorQuads.push(quad)
            drawnFloorCells.add(packCellKey(f.cellX, f.cellY))
            const subX = f.cellX * 5
            const subY = f.cellY * 5
            if (subX < minFloorSubX) minFloorSubX = subX
            if (subX > maxFloorSubX) maxFloorSubX = subX
            if (subY < minFloorSubY) minFloorSubY = subY
            if (subY > maxFloorSubY) maxFloorSubY = subY
          }
        }
        queryTileSpatialGrid(primarySpatial.shadows, minX, maxX, minY, maxY, scratchSpatialIndices)
        for (let i = 0; i < scratchSpatialIndices.length; i += 1) {
          const s = primarySpatial.shadows.items[scratchSpatialIndices[i]!]!
          const quad = nextQuad()
          fillQuadFromLevelDraw(quad, s, actId)
          c.shadowQuads.push(quad)
          drawnShadowCells?.add(packCellKey(s.cellX, s.cellY))
        }
        queryTileSpatialGrid(primarySpatial.walls, minX, maxX, minY, maxY, scratchSpatialIndices)
        for (let i = 0; i < scratchSpatialIndices.length; i += 1) {
          const w = primarySpatial.walls.items[scratchSpatialIndices[i]!]!
          const quad = nextQuad()
          fillQuadFromLevelDraw(quad, w, actId)
          if (isLowerWallType(w.type) || w.isLowerWall === true) {
            c.lowerWallQuads.push(quad)
          } else {
            c.upperWallQuads.push(quad)
          }
          drawnWallCells?.add(packCellKey(w.cellX, w.cellY))
        }
        queryTileSpatialGrid(primarySpatial.roofs, minX, maxX, minY, maxY, scratchSpatialIndices)
        for (let i = 0; i < scratchSpatialIndices.length; i += 1) {
          const r = primarySpatial.roofs.items[scratchSpatialIndices[i]!]!
          const quad = nextQuad()
          fillQuadFromLevelDraw(quad, r, actId)
          c.roofQuads.push(quad)
          drawnRoofCells?.add(packCellKey(r.cellX, r.cellY))
        }

        if (hasNeighbours && st.neighbourLevelViews) {
          for (const nv of st.neighbourLevelViews) {
            if (!nv || nv.areaId === st.levelView.areaId || nv.act !== st.levelView.act) {
              continue
            }
            const dSubX = (nv.subOriginX ?? 0) - shiftX
            const dSubY = (nv.subOriginY ?? 0) - shiftY
            const dCellX = Math.round(dSubX / 5)
            const dCellY = Math.round(dSubY / 5)
            const dIsoX = (dSubX - dSubY) * 16 + (isoOriginX - (nv.isoOriginX ?? 0))
            const dIsoY = (dSubX + dSubY) * 8 + (isoOriginY - (nv.isoOriginY ?? 0))

            // Coarse frustum check against the neighbour level's isometric canvas box
            if (nv.widthPx > 0 && nv.heightPx > 0) {
              const nvMinX = dIsoX - 160
              const nvMaxX = dIsoX + nv.widthPx + 160
              const nvMinY = dIsoY - 320
              const nvMaxY = dIsoY + nv.heightPx + 320
              if (nvMaxX < minX || nvMinX > maxX || nvMaxY < minY || nvMinY > maxY) {
                continue
              }
            }

            const nvSpatial = getLevelSpatialCache(nv)
            const qMinX = minX - dIsoX
            const qMaxX = maxX - dIsoX
            const qMinY = minY - dIsoY
            const qMaxY = maxY - dIsoY

            scratchNvCells.length = 0
            for (let floorPass = 1; floorPass <= 2; floorPass += 1) {
              const nvFloorFilter = shouldApplyFloorFilter113c(nv.areaId, floorPass)
              const grid = floorPass === 1 ? nvSpatial.floorLayer1 : nvSpatial.floorLayer2
              queryTileSpatialGrid(grid, qMinX, qMaxX, qMinY, qMaxY, scratchSpatialIndices)
              for (let i = 0; i < scratchSpatialIndices.length; i += 1) {
                const f = grid.items[scratchSpatialIndices[i]!]!
                const cx = f.cellX + dCellX
                const cy = f.cellY + dCellY
                const cellKey = packCellKey(cx, cy)
                if (drawnFloorCells.has(cellKey)) continue
                const quad = nextQuad()
                fillQuadFromLevelDraw(quad, f, actId, dCellX, dCellY, dIsoX, dIsoY)
                quad.floorFilter = nvFloorFilter
                c.floorQuads.push(quad)
                scratchNvCells.push(cellKey)
              }
            }
            for (let i = 0; i < scratchNvCells.length; i += 1) drawnFloorCells.add(scratchNvCells[i]!)

            scratchNvCells.length = 0
            queryTileSpatialGrid(nvSpatial.shadows, qMinX, qMaxX, qMinY, qMaxY, scratchSpatialIndices)
            for (let i = 0; i < scratchSpatialIndices.length; i += 1) {
              const s = nvSpatial.shadows.items[scratchSpatialIndices[i]!]!
              const cx = s.cellX + dCellX
              const cy = s.cellY + dCellY
              const cellKey = packCellKey(cx, cy)
              if (drawnShadowCells?.has(cellKey)) continue
              const quad = nextQuad()
              fillQuadFromLevelDraw(quad, s, actId, dCellX, dCellY, dIsoX, dIsoY)
              c.shadowQuads.push(quad)
              scratchNvCells.push(cellKey)
            }
            for (let i = 0; i < scratchNvCells.length; i += 1) drawnShadowCells?.add(scratchNvCells[i]!)

            scratchNvCells.length = 0
            queryTileSpatialGrid(nvSpatial.walls, qMinX, qMaxX, qMinY, qMaxY, scratchSpatialIndices)
            for (let i = 0; i < scratchSpatialIndices.length; i += 1) {
              const w = nvSpatial.walls.items[scratchSpatialIndices[i]!]!
              const cx = w.cellX + dCellX
              const cy = w.cellY + dCellY
              const cellKey = packCellKey(cx, cy)
              if (drawnWallCells?.has(cellKey)) continue
              const quad = nextQuad()
              fillQuadFromLevelDraw(quad, w, actId, dCellX, dCellY, dIsoX, dIsoY)
              if (isLowerWallType(w.type) || w.isLowerWall === true) {
                c.lowerWallQuads.push(quad)
              } else {
                c.upperWallQuads.push(quad)
              }
              scratchNvCells.push(cellKey)
            }
            for (let i = 0; i < scratchNvCells.length; i += 1) drawnWallCells?.add(scratchNvCells[i]!)

            scratchNvCells.length = 0
            queryTileSpatialGrid(nvSpatial.roofs, qMinX, qMaxX, qMinY, qMaxY, scratchSpatialIndices)
            for (let i = 0; i < scratchSpatialIndices.length; i += 1) {
              const r = nvSpatial.roofs.items[scratchSpatialIndices[i]!]!
              const cx = r.cellX + dCellX
              const cy = r.cellY + dCellY
              const cellKey = packCellKey(cx, cy)
              if (drawnRoofCells?.has(cellKey)) continue
              const quad = nextQuad()
              fillQuadFromLevelDraw(quad, r, actId, dCellX, dCellY, dIsoX, dIsoY)
              c.roofQuads.push(quad)
              scratchNvCells.push(cellKey)
            }
            for (let i = 0; i < scratchNvCells.length; i += 1) drawnRoofCells?.add(scratchNvCells[i]!)
          }
        }

        // D2Client.dll 0x6FAC40BA..0x6FAC40E2 & 0x6FAC42C1..0x6FAC43BA (`DrawFloors` edge-fill):
        // enabled when `Levels.txt DrawEdges (+0x09) != 0`, no side panel is open (`panelMode == 0`),
        // and viewport is `>= 800x600` (stitched outdoor levels rely on `neighbourLevelViews`).
        // Stamps the Act default floor tile (`D2Common:0x6FD7E0C0`; null for Acts 4/5). At exact
        // 800x600 (`resMode == 2`), only stamps up to 3 cells past any drawn-floor edge within the
        // 30/25 sub-tile proximity threshold; widescreen viewports (`> 800x600`) fill the visible
        // frustum outside the map diamond (Issues #1370, #1401).
        const hasStitchedNeighbours =
          st.neighbourLevelViews !== undefined &&
          st.neighbourLevelViews !== null &&
          st.neighbourLevelViews.length > 0
        const edgeFloor = defaultFloorSpec === null ? null : (actDefaultFloor ?? sampleFloor)
        if (
          !hasStitchedNeighbours &&
          shouldDrawFloorEdges113c(levelId, panelMode, profile.width, profile.height) &&
          edgeFloor !== null &&
          edgeFloor.placement &&
          minFloorSubX <= maxFloorSubX
        ) {
          const cellsX = st.levelView.cellsX
          const cellsY = st.levelView.cellsY
          const cellMinX = Math.floor((minY - isoOriginY) / 80 + (minX - isoOriginX) / 160) - 1
          const cellMaxX = Math.ceil((maxY - isoOriginY) / 80 + (maxX - isoOriginX) / 160) + 1
          const cellMinY = Math.floor((minY - isoOriginY) / 80 - (maxX - isoOriginX) / 160) - 1
          const cellMaxY = Math.ceil((maxY - isoOriginY) / 80 - (minX - isoOriginX) / 160) + 1
          const margins = floorEdgeMargins113c(false)
          const pxSub = Math.trunc(playerLocalSubTile.x)
          const pySub = Math.trunc(playerLocalSubTile.y)
          const minDrawnCellX = Math.floor(minFloorSubX / 5)
          const maxDrawnCellX = Math.floor(maxFloorSubX / 5)
          const minDrawnCellY = Math.floor(minFloorSubY / 5)
          const maxDrawnCellY = Math.floor(maxFloorSubY / 5)
          const fillNegX = pxSub - minFloorSubX < margins.min
          const fillPosX = maxFloorSubX - pxSub < margins.max
          const fillNegY = pySub - minFloorSubY < margins.min
          const fillPosY = maxFloorSubY - pySub < margins.max
          const isWidescreen = profile.width > 800 || profile.height > 600
          const emitEdgeCell = (cx: number, cy: number): void => {
            if (cx >= 0 && cx < cellsX && cy >= 0 && cy < cellsY) return
            const cellKey = packCellKey(cx, cy)
            if (drawnFloorCells.has(cellKey)) return
            const isoX = (cx - cy) * 80 + isoOriginX
            const isoY = (cx + cy) * 40 + isoOriginY
            if (inView(isoX, isoY, edgeFloor.placement)) {
              const quad = nextQuad()
              fillQuadFromLevelDraw(
                quad,
                edgeFloor,
                actId,
                cx - edgeFloor.cellX,
                cy - edgeFloor.cellY,
                isoX - edgeFloor.x,
                isoY - edgeFloor.y,
              )
              // 0x6FAC3FC3: edge-fill helper passes bFloorFilter = 1 directly to DrawFloorTile.
              quad.floorFilter = true
              c.floorQuads.push(quad)
              drawnFloorCells.add(cellKey)
            }
          }
          if (isWidescreen) {
            for (let cy = cellMinY; cy <= cellMaxY; cy++) {
              for (let cx = cellMinX; cx <= cellMaxX; cx++) {
                emitEdgeCell(cx, cy)
              }
            }
          } else {
            // D2Client.dll 0x6FAC434A..0x6FAC43BA -> 0x6FAC3FD0..0x6FAC403E:
            // stamp 3 consecutive cells along the edge's tangent axis, 1 cell outside the border.
            const pCellX = Math.trunc(pxSub / 5)
            const pCellY = Math.trunc(pySub / 5)
            for (let step = 0; step < FLOOR_EDGE_STAMP_COUNT_113C; step++) {
              if (fillNegX) emitEdgeCell(minDrawnCellX - 1, pCellY - step)
              if (fillPosX) emitEdgeCell(maxDrawnCellX + 1, pCellY + step)
              if (fillNegY) emitEdgeCell(pCellX - step, minDrawnCellY - 1)
              if (fillPosY) emitEdgeCell(pCellX + step, maxDrawnCellY + 1)
            }
          }
        }
      }

      // D2Client.dll 0x6FB2A4A2..0x6FB2A4EA: preserve `(cellX + cellY, sortY)` monotonicity for entity
      // interleaving (`0x6FB4EE90`) while sorting same-cell stacked wall layers ascending by `(dwFlags >> 14) & 7`.
      c.lowerWallQuads.sort(compareWallQuads)
      c.upperWallQuads.sort(compareWallQuads)
      // D2Client.dll 0x6FAC3A63..0x6FAC3C5F (`DrawRoofs`): outer wall-layer order (`1..4`) before cell order.
      c.roofQuads.sort(compareRoofQuads)
      floorQuads = c.floorQuads
      shadowQuads = c.shadowQuads
      lowerWallQuads = c.lowerWallQuads
      upperWallQuads = c.upperWallQuads
      roofQuads = c.roofQuads
    }

    // D2Client 0x6fb2ab9c..0x6fb2ac51: player cell = path position / 5, logical index = D2Common.#10916 there.
    let wallFadePlayer: SceneWallFadePlayer | undefined
    const logicalGrid = st.levelView?.logicalIndex
    if (logicalGrid !== undefined) {
      const cellX = Math.floor(Math.floor(playerLocalSubTile.x + 0.5) / 5)
      const cellY = Math.floor(Math.floor(playerLocalSubTile.y + 0.5) / 5)
      const inside = cellX >= 0 && cellY >= 0 && cellX < logicalGrid.width && cellY < logicalGrid.height
      wallFadePlayer = {
        cellX,
        cellY,
        logicalIndex: inside ? (logicalGrid.cells[cellY * logicalGrid.width + cellX] ?? -1) : -1,
      }
    }

    const tick = st.tick ?? 0
    const prevEnt = this.cachedEntitiesPass
    let entities: BuildSceneDrawablesResult
    let localUnitCount: number
    const entHyst = cameraHysteresisPx
    if (
      prevEnt !== null &&
      prevEnt.st === st &&
      prevEnt.unitsRef === st.units &&
      prevEnt.tick === tick &&
      prevEnt.levelId === levelId &&
      prevEnt.shiftX === shiftX &&
      prevEnt.shiftY === shiftY &&
      prevEnt.isoOriginX === isoOriginX &&
      prevEnt.isoOriginY === isoOriginY &&
      prevEnt.cullPaddingPx === cullPaddingPx &&
      Math.abs(cameraTopLeft.x - prevEnt.camX) <= entHyst &&
      Math.abs(cameraTopLeft.y - prevEnt.camY) <= entHyst
    ) {
      entities = prevEnt.entities
      localUnitCount = entities.unitDrawables.length
    } else {
      const localUnits = cullAndNormalizeUnitsToPaddedView(
        st.units,
        shiftX,
        shiftY,
        cameraTopLeft,
        profile,
        cullPaddingPx,
        isoOriginX,
        isoOriginY,
        this.pooledLocalUnits,
      )
      entities = buildSceneDrawables(localUnits, {
        originX: isoOriginX,
        originY: isoOriginY,
        shiftX,
        shiftY,
        tick,
      })
      localUnitCount = localUnits.length
      if (prevEnt === null) {
        this.cachedEntitiesPass = {
          st,
          unitsRef: st.units,
          tick,
          levelId,
          shiftX,
          shiftY,
          isoOriginX,
          isoOriginY,
          cullPaddingPx,
          camX: cameraTopLeft.x,
          camY: cameraTopLeft.y,
          entities,
        }
      } else {
        prevEnt.st = st
        prevEnt.unitsRef = st.units
        prevEnt.tick = tick
        prevEnt.levelId = levelId
        prevEnt.shiftX = shiftX
        prevEnt.shiftY = shiftY
        prevEnt.isoOriginX = isoOriginX
        prevEnt.isoOriginY = isoOriginY
        prevEnt.cullPaddingPx = cullPaddingPx
        prevEnt.camX = cameraTopLeft.x
        prevEnt.camY = cameraTopLeft.y
        prevEnt.entities = entities
      }
    }
    this.cachedSceneDrawables = entities.unitDrawables
    this.cachedSnapshotContext = {
      st,
      entities,
      localPlayerSub: playerLocalSubTile,
      playerWorld,
      panelShiftX,
      shiftX,
      shiftY,
      isoOriginX,
      isoOriginY,
      tick,
      levelId,
      unitCount: getIterableUnitCount(st.units) ?? localUnitCount,
    }

    return {
      tick,
      actId,
      levelId,
      viewportProfile: profile,
      worldReady,
      playerSubTile,
      playerLocalSubTile,
      playerWorld,
      cameraTopLeft,
      panelShiftX,
      shakeOffsetX: shakeX,
      shakeOffsetY: shakeY,
      ...(st.gameExiting === true ? { gameExiting: true } : {}),
      floorQuads,
      shadowQuads,
      lowerWallQuads,
      upperWallQuads,
      roofQuads,
      ...(wallFadePlayer !== undefined ? { wallFadePlayer } : {}),
      ...(st.levelView?.pops !== undefined ? { pops: st.levelView.pops } : {}),
      entities,
    }
  }

  private resolveLocalPlayerLightColor(st: ClientSceneWorldAdapter): number {
    for (const u of st.units) {
      if (u.kind !== 'player' || u.isLocalPlayer === false) continue
      if (u.isLocalPlayer === true || (st.playerUnitId !== undefined && u.id === st.playerUnitId)) {
        const states = u.states ?? u.activeStates
        if (states !== undefined) {
          let stateLight: number | undefined
          if (states instanceof Set) {
            stateLight = resolveStateLightColor113c((id) => states.has(id))
          } else if (Array.isArray(states)) {
            stateLight = resolveStateLightColor113c((id) => states.includes(id))
          } else {
            const scratch = this.scratchPlayerStates
            scratch.clear()
            for (const s of states) scratch.add(s)
            stateLight = resolveStateLightColor113c((id) => scratch.has(id))
          }
          if (stateLight !== undefined) return stateLight
        }
        break
      }
    }
    return st.playerLightColor ?? 0
  }

  buildLightingInputs(preset: LightingPreset): LightingInputs {
    if (
      this.inFrame &&
      this.cachedSnapshotContext &&
      this.activeFrameState !== null &&
      this.cachedSnapshotContext.st === this.activeFrameState
    ) {
      const { st, entities, localPlayerSub } = this.cachedSnapshotContext
      const { shiftX, shiftY } = resolveLevelSubTileShift(st.levelView)
      const collisionGrid = buildCollisionGridFromLevelView(
        st.levelView,
        st.neighbourLevelViews,
      )
      return {
        preset,
        levelId: this.resolveLevelId(st),
        collisionGrid,
        playerSubTile: steadyLightSub(st, localPlayerSub),
        playerUnitId: st.playerUnitId,
        lightEmitters: entities.lightEmitters,
        tick: st.tick ?? 0,
        playerLightRadiusBonus: st.playerLightRadiusBonus ?? 0,
        playerLightColor: this.resolveLocalPlayerLightColor(st),
        ambient: toLocalAmbient(st.ambient, shiftX, shiftY),
      }
    }
    const st = this.getState()
    const { shiftX, shiftY } = resolveLevelSubTileShift(st.levelView)
    const isoOriginX = st.levelView?.isoOriginX ?? 0
    const isoOriginY = st.levelView?.isoOriginY ?? 0
    const localPlayerSub = {
      x: st.playerSubX - shiftX,
      y: st.playerSubY - shiftY,
    }
    const localUnits = normalizeUnitsToLocalSubTiles(st.units, shiftX, shiftY)
    const entities = buildSceneDrawables(localUnits, {
      originX: isoOriginX,
      originY: isoOriginY,
      tick: st.tick ?? 0,
    })
    const collisionGrid = buildCollisionGridFromLevelView(
      st.levelView,
      st.neighbourLevelViews,
    )
    return {
      preset,
      levelId: this.resolveLevelId(st),
      collisionGrid,
      playerSubTile: steadyLightSub(st, localPlayerSub),
      playerUnitId: st.playerUnitId,
      lightEmitters: entities.lightEmitters,
      tick: st.tick ?? 0,
      playerLightRadiusBonus: st.playerLightRadiusBonus ?? 0,
      playerLightColor: this.resolveLocalPlayerLightColor(st),
      ambient: toLocalAmbient(st.ambient, shiftX, shiftY),
    }
  }

  pickUnitAtScreen(
    screenX: number,
    screenY: number,
    hitRadiusPx = 36,
    profile: ViewportProfile = this.viewportProfile,
  ): SceneUnitDrawable | null {
    const cached = this.cachedSnapshotContext
    const st =
      this.inFrame && cached !== null && this.activeFrameState !== null
        ? this.activeFrameState
        : this.getState()
    const { shiftX, shiftY } = resolveLevelSubTileShift(st.levelView)
    const isoOriginX = st.levelView?.isoOriginX ?? 0
    const isoOriginY = st.levelView?.isoOriginY ?? 0
    const tick = st.tick ?? 0
    const levelId = this.resolveLevelId(st)
    const inputUnitCount = getIterableUnitCount(st.units)
    const localPlayerX = st.playerSubX - shiftX
    const localPlayerY = st.playerSubY - shiftY

    let unitDrawables: readonly SceneUnitDrawable[]
    let playerWorld: { readonly x: number; readonly y: number }
    let panelShiftX: number

    if (
      cached !== null &&
      this.cachedSceneDrawables !== null &&
      cached.tick === tick &&
      cached.levelId === levelId &&
      cached.shiftX === shiftX &&
      cached.shiftY === shiftY &&
      cached.isoOriginX === isoOriginX &&
      cached.isoOriginY === isoOriginY &&
      (inputUnitCount !== null ? cached.unitCount === inputUnitCount : cached.st.units === st.units)
    ) {
      unitDrawables = this.cachedSceneDrawables
      if (
        cached.localPlayerSub.x === localPlayerX &&
        cached.localPlayerSub.y === localPlayerY &&
        cached.st.panelShiftX === st.panelShiftX &&
        cached.st.leftPanelOpen === st.leftPanelOpen &&
        cached.st.rightPanelOpen === st.rightPanelOpen
      ) {
        playerWorld = cached.playerWorld
        panelShiftX = cached.panelShiftX
      } else {
        playerWorld = subTileToWorldOrtho(localPlayerX, localPlayerY, isoOriginX, isoOriginY)
        panelShiftX =
          st.panelShiftX ?? computePanelCameraShift(st.leftPanelOpen, st.rightPanelOpen, panelDockWidth(profile))
      }
    } else {
      playerWorld = subTileToWorldOrtho(localPlayerX, localPlayerY, isoOriginX, isoOriginY)
      panelShiftX =
        st.panelShiftX ?? computePanelCameraShift(st.leftPanelOpen, st.rightPanelOpen, panelDockWidth(profile))
      const cullCameraTopLeft = {
        x: playerWorld.x + panelShiftX + (st.shakeOffsetX ?? 0) - profile.width / 2,
        y: playerWorld.y + CAMERA_Y_OFFSET + (st.shakeOffsetY ?? 0) - profile.height / 2,
      }
      const localUnits = cullAndNormalizeUnitsToPaddedView(
        st.units,
        shiftX,
        shiftY,
        cullCameraTopLeft,
        profile,
        SCENE_CULL_PADDING_PX,
        isoOriginX,
        isoOriginY,
        this.pooledLocalUnits,
      )
      const entities = buildSceneDrawables(localUnits, {
        originX: isoOriginX,
        originY: isoOriginY,
        shiftX,
        shiftY,
        tick,
      })
      unitDrawables = entities.unitDrawables
      this.cachedSceneDrawables = unitDrawables
      this.cachedSnapshotContext = {
        st,
        entities,
        localPlayerSub: { x: localPlayerX, y: localPlayerY },
        playerWorld,
        panelShiftX,
        shiftX,
        shiftY,
        isoOriginX,
        isoOriginY,
        tick,
        levelId,
        unitCount: inputUnitCount ?? localUnits.length,
      }
    }

    const clickWorld = screenToWorld(
      screenX,
      screenY,
      playerWorld.x + panelShiftX,
      playerWorld.y + CAMERA_Y_OFFSET,
      profile,
    )

    let best: SceneUnitDrawable | null = null
    let bestDistSq = hitRadiusPx * hitRadiusPx
    let bestFromHitBox = false

    for (const u of unitDrawables) {
      if (u.noSel === true) continue
      if (u.isSel === false) continue
      if (u.isCorpse) {
        if (!u.corpseSel) continue
      }
      if (
        u.unitKind === 'player' &&
        unitDrawables.length > 1 &&
        Math.abs(u.subX - localPlayerX) < 1e-3 &&
        Math.abs(u.subY - localPlayerY) < 1e-3
      ) {
        continue
      }
      // If an explicit hitbox is present, test rectangle bounds strictly (a non-positive box
      // marks an unselectable unit such as a zero-sized LvlWarp.txt entry and never falls back).
      if (u.hitBox) {
        if (u.hitBox.width > 0 && u.hitBox.height > 0) {
          const boxLeft = u.worldX + u.hitBox.left
          const boxTop = u.worldY + u.hitBox.top
          const boxRight = boxLeft + u.hitBox.width
          const boxBottom = boxTop + u.hitBox.height
          if (
            clickWorld.x >= boxLeft &&
            clickWorld.x <= boxRight &&
            clickWorld.y >= boxTop &&
            clickWorld.y <= boxBottom
          ) {
            const centerX = (boxLeft + boxRight) / 2
            const centerY = (boxTop + boxBottom) / 2
            const distSq = (clickWorld.x - centerX) ** 2 + (clickWorld.y - centerY) ** 2
            if (!bestFromHitBox || distSq < bestDistSq) {
              bestDistSq = distSq
              best = u
              bestFromHitBox = true
            }
          }
        }
        continue
      }
      // Prioritize units whose bounding boxes contain the click over units evaluated via radial distance fallback
      if (bestFromHitBox) {
        continue
      }
      // Sprite visual center is roughly 24px above foot anchor; warp/tile/item also test foot anchor directly
      const dx = clickWorld.x - u.worldX
      const dyBody = clickWorld.y - (u.worldY - 24)
      const distSqBody = dx * dx + dyBody * dyBody
      const isGroundAnchored =
        u.unitKind === 'warp' || u.unitKind === 'tile' || u.unitKind === 'item'
      const dyFoot = clickWorld.y - u.worldY
      const distSqFoot = dx * dx + dyFoot * dyFoot
      const distSq = isGroundAnchored ? Math.min(distSqBody, distSqFoot) : distSqBody
      if (distSq <= hitRadiusPx * hitRadiusPx && (best === null || distSq < bestDistSq)) {
        bestDistSq = distSq
        best = u
      }
    }
    return best
  }
}
