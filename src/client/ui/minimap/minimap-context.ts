import type { AtlasFrame } from '../../render/atlas.ts'
import type { AtlasHandle, SpriteRenderer } from '../../render/renderer.ts'
import type { AutomapCell, AutomapLayerData } from '../../../common/formats/automap-table.ts'
import type { AutomapSpriteKey } from '../../../common/items/baked-ui-meta.ts'
import type { D2ColorCode } from '../font.ts'

export type AutomapCrosshairSegment = {
  readonly x0: number
  readonly y0: number
  readonly x1: number
  readonly y1: number
}

/**
 * Three canonical Automap display modes (`#1320`):
 * - `'off'`: No automap (`visible = false`)
 * - `'top-right'`: Corner Minimap fixed at top-right (`visible = true, bMinimap = true`)
 * - `'center'`: Centered Full-Screen Automap with semi-transparent player neighborhood (`visible = true, bMinimap = false`)
 */
export type AutomapDisplayMode = 'off' | 'top-right' | 'center'

// 128 xPixel/yPixel units per spatial bucket

export interface SpatialAutomapCellsIndex {
  readonly buckets: Map<number, AutomapCell[]>
  readonly minBx: number
  readonly maxBx: number
  readonly minBy: number
  readonly maxBy: number
  readonly waypointCells307Or618: readonly AutomapCell[]
  readonly waypointCells307: readonly AutomapCell[]
}

export interface AutomapHudFootprint {
  readonly titleLeft?: number
  readonly bottom: number
}

export interface AutomapViewportMetrics {
  readonly bMinimap: boolean
  readonly divisor: 10 | 20
  readonly screenWidth: number
  readonly screenHeight: number
  readonly vpX: number
  readonly vpY: number
  readonly vpW: number
  readonly vpH: number
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly centerX: number
  readonly centerY: number
  readonly centerShiftX: number
  readonly effectivePanX: number
  readonly effectivePanY: number
  readonly panX: number
  readonly panY: number
  /** `D2Client.dll 0x6FB0FA9E..0x6FB0FAF2`: clip rect (`[x-8, y, x+w, y+h]` mini; `[-16, -16, W, H]` full). */
  readonly clipLeft: number
  readonly clipTop: number
  readonly clipRight: number
  readonly clipBottom: number
}

export interface ProjectedAutomapSpriteRect {
  readonly screenX: number
  readonly screenY: number
  readonly drawLeft: number
  readonly drawTop: number
  readonly width: number
  readonly height: number
}

/** Something worth showing on the map even before or after the player reaches it. */
export interface MinimapMarker {
  /** Position in cells. */
  readonly cellX: number
  readonly cellY: number
  /** Which landmark kind. */
  readonly kind: 'exit' | 'waypoint'
  /** Optional destination area name for entrance/warp labels (`Font6`). */
  readonly targetName?: string
  /** Optional alias for `targetName`. */
  readonly label?: string
  /** Optional destination level ID (`1..136`). */
  readonly targetLevelId?: number
  /** Optional alias for `targetLevelId`. */
  readonly toLevelId?: number
  /** Optional source level ID for reciprocal boundary filtering (Issue #1368). */
  readonly fromLevelId?: number
  /** Optional explicit reveal override for stitched multi-level markers. */
  readonly preRevealed?: boolean | undefined
  /** True when this exit marker points to the True Tomb of Tal Rasha (`BH.dll` `0x101a7f06`). */
  readonly isTrueTalRashaTomb?: boolean | undefined
  /** Optional `Font6` label color override (e.g. `'green'` for the True Tomb of Tal Rasha). */
  readonly labelColor?: D2ColorCode | undefined
}

/** Dynamic entity marker drawn on the automap (`0x6fb11490` & `0x6fabd390`). */
export interface AutomapEntityMarker {
  /** World X coordinate (or relative to grid origin if `isRelativeToOrigin` is true). */
  readonly x: number
  /** World Y coordinate. */
  readonly y: number
  /** Entity classification for crosshair color and name label rules. */
  readonly kind:
    | 'party'
    | 'npc'
    | 'mercenary'
    | 'summon'
    | 'boss'
    | 'superunique'
    | 'unique'
    | 'player'
    | 'corpse'
    | 'ownPet'
    | 'partyPet'
    | 'nonPartyPlayer'
    | 'monsterNormal'
    | 'monsterMinion'
    | 'monsterChampion'
    | 'monsterUnique'
    | 'monsterSuperUnique'
  /** Optional display name (drawn in `Font6` when `showNames` is true for allies/NPCs/SuperUniques). */
  readonly name?: string
  /** Optional monster class ID (e.g. `357` Valkyrie, `291` Iron Golem -> white `0x216`). */
  readonly classId?: number
  /** Whether the entity is alive (dead monsters are omitted from crosshair rendering). */
  readonly alive?: boolean
}

/** Active Town Portal descriptor for dynamic portal crosshair rendering (`0x6fb11490` / `0x6fb119e0`). */
export interface AutomapPortalDescriptor {
  readonly x: number
  readonly y: number
  readonly active?: boolean
  readonly kind?: 'blue' | 'red'
  readonly label?: string
  /**
   * Port QoL marker: atlas + frame of the portal's own world sprite (`town_portal_on_hd` frame 0), drawn
   * scaled down as a miniature portal. Without it the 1.13c portal crosshair (`0x6fb11b2a`) is drawn.
   */
  readonly iconAtlas?: AtlasHandle | undefined
  readonly iconFrame?: AtlasFrame | undefined
}

/** Stash position descriptor for `"Stash"` label and icon rendering. */
export interface AutomapStashDescriptor {
  readonly x: number
  readonly y: number
  readonly name?: string
  readonly label?: string
}

/** Dynamic shrine marker descriptor for MapHack-style shrine radar (`Shrines.txt` `Code 0..22`, Issue #881). */
export interface AutomapShrineDescriptor {
  readonly x: number
  readonly y: number
  readonly shrineCode: number
  /** `0` = active/available, `1`/`2` = operating/recharging (depleted). */
  readonly mode: number
  readonly shortLabel?: string | undefined
  readonly labelColor?: D2ColorCode | undefined
  readonly markerColor?: readonly [number, number, number, number] | undefined
  readonly overlayAtlas?: AtlasHandle | undefined
  readonly overlayFrame?: AtlasFrame | undefined
  readonly isWell?: boolean | undefined
}

/** What the minimap needs to know about the level under it. */
/**
 * Single DRLG room descriptor for `D2Client.dll 0x6FB12AF0` (`UpdateAutomapReveal`):
 * adjacent rooms from `D2Common.#10383` are filtered to rooms matching the player's
 * `automapLayerId` (`D2Common.#10749(levelId)->+0x8`) before calling `0x6FB12580`.
 */
export interface AutomapDrlgRoom113c {
  readonly id: number | string
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
  readonly automapLayerId: number
  readonly adjacentRoomIds: readonly (number | string)[]
}

/**
 * Single-player automap persistence storage interface (`localStorage`-compatible)
 * backing `D2Client.dll 0x6FB0F3E0` (`.map` 4-slot seed index), `0x6FB11140` (`.ma0..ma3` save),
 * and `0x6FB11E70` (`.ma0..ma3` load with frame-bounds & `nMapType` validation).
 */
export interface AutomapPersistenceStorage113c {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export interface AutomapMapIndexHeader113c {
  readonly magic: number
  readonly nextSlot: number
  readonly seeds: readonly [number, number, number, number]
}

export interface AutomapPersistedCellRecord113c {
  readonly cellNo: number
  readonly xPixel: number
  readonly yPixel: number
}

export interface AutomapPersistedLayerData113c {
  readonly layerNo: number
  readonly fSaved: number
  readonly mapType: number
  readonly floors: readonly AutomapPersistedCellRecord113c[]
  readonly walls: readonly AutomapPersistedCellRecord113c[]
  readonly objects: readonly AutomapPersistedCellRecord113c[]
  readonly extras: readonly AutomapPersistedCellRecord113c[]
}

export interface AutomapLoadedLayerResult113c {
  readonly layerNo: number
  readonly floors: AutomapPersistedCellRecord113c[]
  readonly walls: AutomapPersistedCellRecord113c[]
  readonly objects: AutomapPersistedCellRecord113c[]
  readonly extras: AutomapPersistedCellRecord113c[]
  readonly invalidatedEntries: number
  readonly skippedObjectEntries: number
}

/** What the minimap needs from a level to draw it. */
export interface MinimapLevel {
  /** A key that changes when the level does; exploration is kept per key. */
  readonly key: string
  readonly cellsX: number
  readonly cellsY: number
  /** One byte per sub-tile, non-zero meaning impassable. */
  readonly blocked: Uint8Array
  /** Sub-tiles across. */
  readonly gridWidth: number
  /** Landmarks to draw once their cell is explored. */
  readonly markers: readonly MinimapMarker[]
  /** Optional world origin X of tile `(0, 0)` (defaults to `0`). */
  readonly originX?: number
  /** Optional world origin Y of tile `(0, 0)` (defaults to `0`). */
  readonly originY?: number
  /** Optional world tile X of local cell `(0, 0)` (`LevelView.tileOriginX`). */
  readonly tileOriginX?: number
  /** Optional world tile Y of local cell `(0, 0)` (`LevelView.tileOriginY`). */
  readonly tileOriginY?: number
  /** Optional layer key shared by all stitched levels in the same Act & `Levels.txt` `dwLayer`. */
  readonly layerKey?: string
  /** Pre-built 4-layer isometric automap data (`floors`, `walls`, `objects`, `extras`). */
  readonly automap: AutomapLayerData
  /** Optional level ID (`1..136`) for the class `60` portal crosshair level gate (`0x6fb114f2..0x6fb11522`). */
  readonly levelId?: number
  /** Optional `Levels.txt` `dwLayer` index (`0..99`) for `.ma0..ma3` persistence & DRLG layer filtering. */
  readonly automapLayerId?: number
  /** Optional real DRLG rooms & adjacency graph (`D2Client.dll 0x6FB12AF0` / `D2Common.#10383`). */
  readonly drlgRooms?: readonly AutomapDrlgRoom113c[]
  /**
   * Optional tile rendered-seen flags (`D2Client.dll 0x6FB12580` bit `0x20000`).
   * When present and `force === false`, only tiles marked non-zero (or with bit `0x20000`) are revealed.
   */
  readonly seenTiles?: Uint8Array | Uint32Array | ReadonlySet<number>
  /** Optional localized or English level name for top-right `Font16` HUD display. */
  readonly levelName?: string
  /** Optional difficulty label (`Normal` / `Nightmare` / `Hell`) for top-right `Font16` HUD display. */
  readonly difficulty?: string
  /** Optional flag for preset town levels (`DRLGPRESET_GenerateLevel` @ `0x6FD886F0`) where all rooms are revealed upon generation. */
  readonly preRevealTown?: boolean
}

/** Optional extended draw parameters for full 1.13c entity, portal, panel, and HUD integration. */
export interface MinimapDrawOptions {
  /** Exact player world X coordinate (for smooth sub-tile centering). */
  readonly playerWorldX?: number
  /** Exact player world Y coordinate (for smooth sub-tile centering). */
  readonly playerWorldY?: number
  /** Optional rendered screen X coordinate of the local player's feet (Full Automap mode). */
  readonly playerScreenX?: number
  /** Optional rendered screen Y coordinate of the local player's feet (Full Automap mode). */
  readonly playerScreenY?: number
  /** Whether a left-dock panel (`char`, `quest`, `waypoint`, `stash`, `cube`, `vendor`) is open. */
  readonly leftPanelOpen?: boolean
  /** Whether a right-dock panel (`inv`, `skill`) is open. */
  readonly rightPanelOpen?: boolean
  /** Dynamic entities (NPCs, party members, mercenaries, summons, bosses/SuperUniques, or radar monsters). */
  readonly entities?: readonly AutomapEntityMarker[]
  /** Active town portals in the current level. */
  readonly portals?: readonly AutomapPortalDescriptor[]
  /** Stash entities in the current level. */
  readonly stashes?: readonly AutomapStashDescriptor[]
  /** Dynamic shrine entities with type icons/badges (when shrine radar is enabled). */
  readonly shrines?: readonly AutomapShrineDescriptor[]
  /** Whether to draw an enlarged (2x), bright-tinted top-layer waypoint sprite (`MaxiMap` / `MaxiMapS` `307`). */
  readonly highlightWaypoints?: boolean
  /** Override level ID (`1..136`). */
  readonly levelId?: number
  /** Override level display name for top-right `Font16` HUD readout. */
  readonly levelName?: string
  /** Override difficulty string (`Normal` / `Nightmare` / `Hell`) for top-right `Font16` HUD readout. */
  readonly difficulty?: string
  /** `D2Client.dll 0x6FBCC240`: `0` = top-right (default), non-zero = top-left. */
  readonly autoMapPos?: number
  /** `D2Client.dll 0x6FBCC284`: `2` suppresses the 96px top-left portrait offset. */
  readonly portraitState?: number
  /** `D2Client.dll 0x6FB119FB..0x6FB11A2F`: local player is dead/dying (`flags & 0x10000` or mode `0`/`17`). */
  readonly playerDead?: boolean
  /** `D2Client.dll 0x6FB11A25`: `STATE_playerbody` (7) allows drawing the dead player marker. */
  readonly playerHasBodyState?: boolean
}

export interface AutomapOverlayLabel {
  readonly text: string
  readonly x: number
  readonly y: number
  readonly color: D2ColorCode
  readonly kind: 'warp' | 'stash' | 'entity' | 'portal' | 'shrine'
}

export interface AutomapRenderTelemetry {
  mode: 'minimap' | 'full'
  bMinimap: boolean
  divisor: 10 | 20
  fadeState: 0 | 1 | 2 | 3
  fadeAlpha: number
  showParty: boolean
  showNames: boolean
  panX: number
  panY: number
  viewport: AutomapViewportMetrics
  cellCounts: {
    floors: number
    walls: number
    objects: number
    extras: number
    total: number
  }
  spritesDrawn: {
    floors: number
    walls: number
    objects: number
    extras: number
    /** Miniature portal sprites (port QoL marker for class `59` / `60`). */
    portals: number
    shrines: number
    waypoints: number
    total: number
  }
  crosshairsDrawn: {
    player: number
    party: number
    npcs: number
    mercenaries: number
    bosses: number
    monsters: number
    /** Town Portal (`59`) / Permanent Portal (`60`) crosshairs (`0x6fb114b9`), drawn when no portal sprite is available. */
    portals: number
    total: number
  }
  revealedRooms: number
  warpLabels: AutomapOverlayLabel[]
  entityLabels: AutomapOverlayLabel[]
  hudText: {
    levelName: string
    difficulty: string
    x: number
    y1: number
    y2: number
  } | null
}

/** Cached D2R automap atlas entry for a single sprite sheet. */
interface AutomapD2rAtlasEntry {
  readonly raw: AtlasHandle
  readonly logical: AtlasHandle
  readonly source: CanvasImageSource
}

/** Active single-player `.map` / `.ma0..ma3` persistence session state. */
interface AutomapSpMapSession113c {
  readonly charName: string
  readonly initSeed: number
  readonly mapType: number
  readonly slot: number
  readonly header: AutomapMapIndexHeader113c
  readonly storage: AutomapPersistenceStorage113c
  readonly loadedLayers: Set<number>
  /** Per-layer set of persisted cell keys (`fSaved == 1` in `0x6FB0F36F` / `0x6FB12086`), ensuring delta-only appends. */
  readonly savedCellKeysByLayer: Map<number, Set<string>>
}

/** Pre-allocated scratch draw options object reused across `drawLayerCells` and portal draws. */
interface AutomapScratchDrawOptions {
  atlas: AtlasHandle
  width: number
  height: number
  tint: readonly [number, number, number, number]
  blendMode: 'normal' | 'additive'
}

/**
 * Typed leaf context implemented directly by `Minimap` (via `@internal` fields)
 * so extracted reveal, persistence, atlas, and renderer helpers receive `this` with zero allocation.
 */
export interface MinimapContext {
  visible: boolean
  bMinimap: boolean
  fadeState: 0 | 1 | 2 | 3
  fadeAct0: number
  readonly d2rAtlases: Map<string, AutomapD2rAtlasEntry>
  readonly d2rAtlasPending: Set<string>
  d2rAtlasRenderer: SpriteRenderer | null
  showParty: boolean
  showNames: boolean
  autoMapCenter: boolean
  expansion: boolean
  revealDelayCounter: number
  spMapSession: AutomapSpMapSession113c | null
  lastDrawnLevel: MinimapLevel | null
  panX: number
  panY: number
  autoMapPos: number
  lastAutoMapPos: number
  lastPortraitNonTwo: number
  readonly atlases: Map<AutomapSpriteKey, AtlasHandle>
  readonly spatialIndexByLayerArray: WeakMap<readonly AutomapCell[], SpatialAutomapCellsIndex>
  readonly explored: Map<string, Uint8Array>
  readonly exploredWorldTilesByLayer: Map<string, Set<number>>
  readonly revealedRoomsByLevel: Map<string, Set<string>>
  readonly lastRevealSubPos: Map<string, { x: number; y: number }>
  readonly lastRevealCellPos: Map<string, { cellX: number; cellY: number }>
  readonly preRevealedTownLevels: Set<string>
  readonly scratchDrawOptions: AutomapScratchDrawOptions
  lastLevelKey: string | null
  readonly lastRenderStats: AutomapRenderTelemetry
  readonly mode: 'minimap' | 'full'
  readonly fadeAlpha: number
  getCellFadeAlpha(screenX: number, screenY: number, centerX: number, centerY: number, bMinimap: boolean): number
  isCellExplored(level: MinimapLevel, cellX: number, cellY: number): boolean
  revealedRoomCount(levelKey: string): number
  resetPan(): void
  closeSinglePlayerMapSession113c(): void
  saveCurrentLayerToMapFile113c(level: MinimapLevel, explicitLayerNo?: number): boolean
  loadLayerFromMapFile113c(
    level: MinimapLevel,
    explicitLayerNo?: number,
    frameCounts?: readonly [number, number, number, number],
  ): AutomapLoadedLayerResult113c | null
}
