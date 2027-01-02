/**
 * Diablo II v1.13c Isometric Sprite Automap & Minimap Renderer (`src/ui/minimap.ts`).
 *
 * Ground-truth implementation of `D2Client.dll` `0x6fb0f080..0x6fb12c28`:
 * - `AUTOMAP_LoadSprites` (`0x6fb11cc0`) & `AUTOMAP_DrawCell` (`0x6fb0f240`):
 *   8 DC6 sprite sheets (`MaxiMap`, `MaxiMapS`, `Act2Map`, `Act2MapS`, `Act4Map`, `Act4MapS`,
 *   `ExTnMap`, `ExTnMapS`) indexed by `AutomapAtlasSlot` (`0..3`) and `bMinimap` (`false`/`true`).
 * - Automap cell renderer (`0x6fb0f9f0`, layer draw `0x6fb10489`):
 *   Isometric projection with `nDivisor = bMinimap ? 20 : 10`, DC6 baseline anchor
 *   `drawLeft = screenX + frame.offsetX - (bMinimap ? 4 : 8)`,
 *   `drawTop = screenY - frame.height + frame.offsetY`,
 *   rendered in strict 4-layer order: `floors -> walls -> objects -> extras`.
 * - Dual Viewport Modes (`0x6fb0f9f0..0x6fb104d1`; `AutoMapMode` `0x6FBCC1B0`, divisor `0x6FBA16B0`):
 *   - Corner Minimap (`bMinimap = true`, `nDivisor = 20`, default on start):
 *     Clipped `279×225` viewport at top-right `(screenWidth - 281, 57)`, shifting to
 *     top-left `(0, 75)` when a right-dock panel (Inventory/Skill Tree) is open.
 *   - Full-Screen Automap (`bMinimap = false`, `nDivisor = 10`):
 *     Covers `[0, 0, screenWidth, screenHeight]`, shifts center by `+(screenWidth >> 2)` when left
 *     panel is open or `-(screenWidth >> 2)` when right panel is open, and supports arrow-key panning
 *     (`±8px` per step) + `Home` reset.
 * - `AUTOMAP_UpdateVisibility` (`0x6fb12af0`) & `AUTOMAP_RevealRoom` (`0x6fb12580`):
 *   Octile distance threshold `max(|dx|, |dy|) * 2 + min(|dx|, |dy|) >= 160` sub-units,
 *   revealing the player's current room and adjacent 3×3 rooms into fog-of-war state.
 * - `AUTOMAP_DrawCrosshair` (`0x6fb11490`) & `AUTOMAP_CrosshairColors` (`0x6fabd390`):
 *   12-segment closed directional polygon crosshairs for Player (0x210), Party (0x213),
 *   Pets/Mercenaries (0x214/0x215), Friendly NPCs (0x216), and Player Corpses (0x212),
 *   plus active town portal crosshairs (class `59`/`60`, 0x218 `RGB(244, 244, 0)`), warp destination
 *   `Font6` labels, and top-right right-aligned gold `Font16` Level Name + Difficulty readout.
 */

import {
  AUTOMAP_FADE_TINTS,
  AUTOMAP_NAMES_STORAGE_KEY,
  AUTOMAP_PAN_STEP_PX,
  AUTOMAP_PARTY_STORAGE_KEY,
  automapDistanceFadeAlpha113c,
  automapUniformFadeAlpha113c,
  computeAutomapViewport,
} from './minimap/automap-constants.ts'
import { AUTOMAP_UI_MANIFEST, type AutomapSpriteAtlasMeta, type AutomapSpriteKey } from '../../common/items/baked-ui-meta.ts'
import type { AtlasHandle, SpriteRenderer } from '../render/renderer.ts'
import type { AutomapCell } from '../../common/formats/automap-table.ts'
import type {
  AutomapDisplayMode,
  AutomapHudFootprint,
  AutomapLoadedLayerResult113c,
  AutomapMapIndexHeader113c,
  AutomapOverlayLabel,
  AutomapPersistenceStorage113c,
  AutomapRenderTelemetry,
  AutomapViewportMetrics,
  MinimapDrawOptions,
  MinimapLevel,
  SpatialAutomapCellsIndex,
} from './minimap/minimap-context.ts'
import type { D2FontRenderer } from './font.ts'
import {
  closeSinglePlayerMapSession113c,
  loadLayerFromMapFile113c,
  openSinglePlayerMapSession113c,
  saveCurrentLayerToMapFile113c,
} from './minimap/automap-buffer-loader.ts'
import { drawMinimap, drawMinimapHudOverlay } from './minimap/minimap-renderer.ts'
import {
  exploredFraction,
  isAutomapCellRevealed as isAutomapCellRevealedImpl,
  isCellExplored,
  revealAllCurrentLevel,
  revealMinimap,
} from './minimap/minimap-reveal.ts'
import { loadMinimapAtlases } from './minimap/minimap-atlas.ts'

export type { AutomapLayerData } from '../../common/formats/automap-table.ts'
export {
  AUTOMAP_LAYER_OFFSET_TABLE_COUNT_113C,
  AUTOMAP_SHRINE_BADGES,
  LEVEL_AUTOMAP_LAYER_113C,
  resolveAutomapLayerId113c,
  resolveAutomapShrineBadge,
  type AutomapShrineBadgeSpec,
} from '../../common/world/automap-metadata.ts'
export type {
  AutomapCrosshairSegment,
  AutomapDisplayMode,
  AutomapHudFootprint,
  AutomapViewportMetrics,
  ProjectedAutomapSpriteRect,
  MinimapMarker,
  AutomapEntityMarker,
  AutomapPortalDescriptor,
  AutomapStashDescriptor,
  AutomapShrineDescriptor,
  AutomapDrlgRoom113c,
  AutomapPersistenceStorage113c,
  AutomapMapIndexHeader113c,
  AutomapPersistedCellRecord113c,
  AutomapPersistedLayerData113c,
  AutomapLoadedLayerResult113c,
  MinimapLevel,
  MinimapDrawOptions,
  AutomapOverlayLabel,
  AutomapRenderTelemetry,
} from './minimap/minimap-context.ts'
export {
  REVEAL_RADIUS,
  ROOM_SIZE_CELLS,
  AUTOMAP_REVEAL_DISTANCE_THRESHOLD,
  AUTOMAP_PAN_STEP_PX,
  automapUniformFadeAlpha113c,
  automapDistanceFadeAlpha113c,
  AUTOMAP_PORTAL_ICON_HEIGHT_FULL,
  AUTOMAP_PORTAL_ICON_HEIGHT_MINI,
  AUTOMAP_CROSSHAIR_COLORS,
  AUTOMAP_MONSTER_COLORS,
  AUTOMAP_WAYPOINT_HIGHLIGHT_SCALE,
  AUTOMAP_WAYPOINT_HIGHLIGHT_TINT,
  AUTOMAP_SHEET_NAMES,
  resolveAutomapSheetName,
  computeAutomapRevealDistance,
  computeAutomapViewport,
  projectAutomapCellScreenRect,
  automapPixelToCellCoords,
  AUTOMAP_TILE_SEEN_FLAG_113C,
} from './minimap/automap-constants.ts'
export {
  AUTOMAP_MAP_INDEX_MAGIC_113C,
  AUTOMAP_MAP_INDEX_SLOTS_113C,
  AUTOMAP_MAP_INDEX_BYTES_113C,
  AUTOMAP_LAYER_OFFSET_TABLE_BYTES_113C,
  AUTOMAP_FILE_ENTRY_HEADER_BYTES_113C,
  encodeAutomapMapIndex113c,
  decodeAutomapMapIndex113c,
  openAutomapSeedSlot113c,
  saveAutomapLayerToBuffer113c,
  loadAutomapLayerFromBuffer113c,
} from './minimap/automap-buffer-loader.ts'

/**
 * The Diablo II v1.13c Isometric Sprite Automap & Minimap renderer.
 */
export class Minimap {
  /** Whether the automap/minimap overlay is visible (`Tab` toggles visibility). */
  visible = true

  /**
   * `true` = Corner Minimap (`nDivisor = 20`, `*S.dc6` half-scale sheets, `279×225` clipped viewport).
   * `false` = Full-Screen Automap (`nDivisor = 10`, full-scale sheets, `[0, 0, screenW, screenH]`).
   */
  bMinimap = true

  /**
   * Fade state (`0x6FBCC208`, registry "AutoMapFade"), cycled by the Fade Automap command (F10):
   * 0 opaque, 1 player-ring fade (full automap), 2 uniform 50%, 3 Act I/III only (see
   * {@link automapUniformFadeAlpha113c}).
   */
  fadeState: 0 | 1 | 2 | 3 = 0

  /** 0-based act of the level drawn last (`[player+0x18]` act byte used by fade state 3). */
  /** @internal */ fadeAct0 = 0
  /** @internal */ readonly d2rAtlases = new Map<string, { readonly raw: AtlasHandle; readonly logical: AtlasHandle; readonly source: CanvasImageSource }>()
  /** @internal */ readonly d2rAtlasPending = new Set<string>()
  /** @internal */ d2rAtlasRenderer: SpriteRenderer | null = null

  /** Whether party member & party pet crosshairs/labels are displayed (`0x6FBA16B8`, command 10 / default `F11` toggles). */
  showParty = true

  /** Whether ally/NPC names and labels are displayed (`0x6FBA16BC`, command 11 / default `F12` toggles). */
  showNames = true

  /** `D2Client.dll 0x6FBA16B4` (`AutoMap Centers`): whether reopening/toggling automap re-centers pan. */
  autoMapCenter = true

  /** `D2Client.dll 0x6FB0FB50` (`Fog.#10227`): Expansion flag gating `ExTnMap`/`ExTnMapS` (slot 3). */
  expansion = true

  /** `D2Client.dll 0x6FBCC204`: post-warp reveal delay tick counter decremented by `UpdateAutomapReveal` (`0x6FB12AF0`). */
  revealDelayCounter = 0

  /** Active single-player `.map` / `.ma0..ma3` persistence session (`0x6FB0F3E0` / `0x6FB11140` / `0x6FB11E70`). */
  /** @internal */ spMapSession: {
    readonly charName: string
    readonly initSeed: number
    readonly mapType: number
    readonly slot: number
    readonly header: AutomapMapIndexHeader113c
    readonly storage: AutomapPersistenceStorage113c
    readonly loadedLayers: Set<number>
    /** Per-layer set of persisted cell keys (`fSaved == 1` in `0x6FB0F36F` / `0x6FB12086`), ensuring delta-only appends. */
    readonly savedCellKeysByLayer: Map<number, Set<string>>
  } | null = null

  /** Last level drawn so single-player automap persistence auto-saves on layer change. */
  /** @internal */ lastDrawnLevel: MinimapLevel | null = null

  /** Manual pan offset X in screen pixels (active only when `!bMinimap`). */
  panX = 0

  /** Manual pan offset Y in screen pixels (active only when `!bMinimap`). */
  panY = 0

  /** `D2Client.dll 0x6FBCC240`: `0` = top-right, `1` = top-left in mini mode. */
  autoMapPos = 0

  /** `D2Client.dll 0x6FBD3470` / `0x6FBD3474`: cached mini-mode pos & portrait state for `ResetAutomapCenter(1)`. */
  /** @internal */ lastAutoMapPos = 0
  /** @internal */ lastPortraitNonTwo = 1

  /** Loaded WebGL atlas handles keyed by sheet name (`MaxiMap`, `MaxiMapS`, etc.). */
  /** @internal */ readonly atlases = new Map<AutomapSpriteKey, AtlasHandle>()

  /**
   * Per-layer spatial bucket index (`128x128` `(xPixel, yPixel)` cells) keyed by
   * the `readonly AutomapCell[]` array reference so `drawLayerCells` visits only
   * the ~150-400 cells intersecting the active viewport in O(1) without 2D canvas
   * software rasterization or `createImageBitmap` main-thread stalls (`#1319`).
   */
  /** @internal */ readonly spatialIndexByLayerArray = new WeakMap<
    readonly AutomapCell[],
    SpatialAutomapCellsIndex
  >()

  /** level key -> one byte per cell, non-zero meaning explored. */
  /** @internal */ readonly explored = new Map<string, Uint8Array>()

  /** layer key -> set of packed world tile coordinates `((worldTileY & 0xffff) << 16) | (worldTileX & 0xffff)`. */
  /** @internal */ readonly exploredWorldTilesByLayer = new Map<string, Set<number>>()

  /** level key -> set of revealed room keys (`"${roomX},${roomY}"`). */
  /** @internal */ readonly revealedRoomsByLevel = new Map<string, Set<string>>()

  /** level key -> last player sub-unit coordinates where `AUTOMAP_UpdateVisibility` triggered. */
  /** @internal */ readonly lastRevealSubPos = new Map<string, { x: number; y: number }>()

  /** level key -> last player cell coordinates where room/radius reveal ran. */
  /** @internal */ readonly lastRevealCellPos = new Map<string, { cellX: number; cellY: number }>()

  /** level keys whose preset town / full-reveal rooms have already been marked in `explored` and `revealedRoomsByLevel`. */
  /** @internal */ readonly preRevealedTownLevels = new Set<string>()

  /** Pre-allocated scratch draw options object reused across `drawLayerCells` and portal draws (`#813`). */
  /** @internal */ readonly scratchDrawOptions: {
    atlas: AtlasHandle
    width: number
    height: number
    tint: readonly [number, number, number, number]
    blendMode: 'normal' | 'additive'
  } = {
    atlas: null as unknown as AtlasHandle,
    width: 0,
    height: 0,
    tint: AUTOMAP_FADE_TINTS[1.0]!,
    blendMode: 'normal',
  }

  /** Last drawn level/layer key so manual pan resets when switching automap layers (#549). */
  /** @internal */ lastLevelKey: string | null = null

  /** Diagnostic telemetry from the most recent `draw()` invocation. */
  readonly lastRenderStats: AutomapRenderTelemetry = {
    mode: 'minimap',
    bMinimap: true,
    divisor: 20,
    fadeState: 0,
    fadeAlpha: 1.0,
    showParty: true,
    showNames: true,
    panX: 0,
    panY: 0,
    viewport: computeAutomapViewport(800, 600, true),
    cellCounts: { floors: 0, walls: 0, objects: 0, extras: 0, total: 0 },
    spritesDrawn: { floors: 0, walls: 0, objects: 0, extras: 0, portals: 0, shrines: 0, waypoints: 0, total: 0 },
    crosshairsDrawn: { player: 0, party: 0, npcs: 0, mercenaries: 0, bosses: 0, monsters: 0, portals: 0, total: 0 },
    revealedRooms: 0,
    warpLabels: [],
    entityLabels: [],
    hudText: null,
  }

  constructor() {
    try {
      if (typeof localStorage !== 'undefined') {
        const saved = localStorage.getItem('d2_automap_fade')
        if (saved !== null) {
          const val = parseInt(saved, 10)
          if (val >= 0 && val <= 3) {
            this.fadeState = val as 0 | 1 | 2 | 3
          }
        }
        // Registry "AutoMap Party" (0x6FBA16B8), written by the Party on Automap command 0x6fae9df0.
        const savedParty = localStorage.getItem(AUTOMAP_PARTY_STORAGE_KEY)
        if (savedParty === '0' || savedParty === '1') {
          this.showParty = savedParty === '1'
        }
        // Registry "AutoMap Party Names" (0x6FBA16BC), written by the Names on Automap command 0x6fae9dc0.
        const savedNames = localStorage.getItem(AUTOMAP_NAMES_STORAGE_KEY)
        if (savedNames === '0' || savedNames === '1') {
          this.showNames = savedNames === '1'
        }
        // Registry "AutoMap Centers" (0x6FBA16B4), checked by ResetAutomapCenter (0x6FB108D0).
        const savedCenter = localStorage.getItem('d2_automap_center')
        if (savedCenter === '0' || savedCenter === '1') {
          this.autoMapCenter = savedCenter === '1'
        }
      }
    } catch {
      // ignore
    }
  }

  /** Set `AutoMap Centers` (`[0x6FBA16B4]`, `D2Client.dll 0x6FB108D0`) and persist to localStorage. */
  setAutoMapCenter(enabled: boolean): boolean {
    this.autoMapCenter = Boolean(enabled)
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('d2_automap_center', this.autoMapCenter ? '1' : '0')
      }
    } catch {
      // ignore
    }
    if (this.autoMapCenter) {
      this.resetAutomapCenter113c(false)
    }
    return this.autoMapCenter
  }

  /**
   * `D2Client.dll 0x6FB108D0` (`ResetAutomapCenter(force)`):
   * - Immediately returns `false` when `autoMapCenter === false` (`[0x6FBA16B4] == 0`) AND `!force`,
   *   preserving user arrow-key pan across automap reopens.
   * - In full mode (`!bMinimap`), resets pan to `(0, 0)`.
   * - In mini mode (`bMinimap`), sets `panX = trunc(W/3) - originX - 16`, `panY = trunc(H/3) - originY - 16`
   *   when viewport dimensions are provided (`0x6FB108FF..0x6FB10944`), or `(0, 0)` otherwise.
   */
  resetAutomapCenter113c(
    force = false,
    viewportW?: number,
    viewportH?: number,
    originX = 0,
    originY = 0,
  ): boolean {
    if (!this.autoMapCenter && !force) {
      return false
    }
    if (this.bMinimap && viewportW !== undefined && viewportH !== undefined) {
      this.panX = Math.trunc(viewportW / 3) - Math.trunc(originX) - 16
      this.panY = Math.trunc(viewportH / 3) - Math.trunc(originY) - 16
    } else {
      this.panX = 0
      this.panY = 0
    }
    return true
  }

  /** `D2Client.dll 0x6FBCC204`: arm post-warp reveal delay ticks (`UpdateAutomapReveal` skips while > 0). */
  setPostWarpRevealDelay113c(ticks: number): void {
    this.revealDelayCounter = Math.max(0, Math.trunc(ticks))
  }

  /** Open a single-player `.map` / `.ma0..ma3` explored-automap persistence session (`D2Client.dll 0x6FB0F3E0`). */
  openSinglePlayerMapSession113c(
    charName: string,
    initSeed: number,
    mapType = 0,
    storage?: AutomapPersistenceStorage113c,
  ): { readonly slot: number; readonly header: AutomapMapIndexHeader113c; readonly deletedSlots: readonly number[] } | null {
    return openSinglePlayerMapSession113c(this, charName, initSeed, mapType, storage)
  }

  /** Close the active single-player automap persistence session, flushing the last drawn layer first. */
  closeSinglePlayerMapSession113c(): void {
    closeSinglePlayerMapSession113c(this)
  }

  saveCurrentLayerToMapFile113c(level: MinimapLevel, explicitLayerNo?: number): boolean {
    return saveCurrentLayerToMapFile113c(this, level, explicitLayerNo)
  }

  loadLayerFromMapFile113c(
    level: MinimapLevel,
    explicitLayerNo?: number,
    frameCounts?: readonly [number, number, number, number],
  ): AutomapLoadedLayerResult113c | null {
    return loadLayerFromMapFile113c(this, level, explicitLayerNo, frameCounts)
  }

  private persistFadeState(): void {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('d2_automap_fade', String(this.fadeState))
      }
    } catch {
      // ignore
    }
  }

  /** Current mode (`'minimap'` when `bMinimap === true`, `'full'` when `bMinimap === false`). */
  get mode(): 'minimap' | 'full' {
    return this.bMinimap ? 'minimap' : 'full'
  }

  set mode(value: 'minimap' | 'full') {
    this.bMinimap = value === 'minimap'
    if (this.bMinimap) {
      this.resetAutomapCenter113c(false)
    }
  }

  /** Current projection divisor (`20` for Corner Minimap, `10` for Full Automap). */
  get divisor(): 10 | 20 {
    return this.bMinimap ? 20 : 10
  }

  /** Number of loaded automap sprite sheet atlases (`0..8`). */
  get atlasesLoadedCount(): number {
    return this.atlases.size
  }

  /** Uniform (non-ring) cell opacity for the current fade state, mode and act. */
  get fadeAlpha(): number {
    return automapUniformFadeAlpha113c(this.fadeState, this.bMinimap, this.fadeAct0)
  }

  /** Alias for `fadeState`. */
  get fadeMode(): 0 | 1 | 2 | 3 {
    return this.fadeState
  }

  /** Revealed DRLG room count for the most recently revealed or drawn level. */
  get revealedRoomsCount(): number {
    return this.lastRenderStats.revealedRooms
  }

  /** Sprites drawn per layer on the most recent frame. */
  get spritesDrawnLastFrame(): AutomapRenderTelemetry['spritesDrawn'] {
    return this.lastRenderStats.spritesDrawn
  }

  /** 12-segment crosshairs drawn on the most recent frame. */
  get crosshairsDrawnLastFrame(): AutomapRenderTelemetry['crosshairsDrawn'] {
    return this.lastRenderStats.crosshairsDrawn
  }

  /** Revealed warp/stash labels on the most recent frame. */
  get warpLabelsLastFrame(): AutomapOverlayLabel[] {
    return this.lastRenderStats.warpLabels
  }

  /** Top-right gold Font16 HUD text on the most recent frame. */
  get hudTextLastFrame(): AutomapRenderTelemetry['hudText'] {
    return this.lastRenderStats.hudText
  }

  /** Active automap viewport metrics on the most recent frame. */
  get viewportLastFrame(): AutomapViewportMetrics {
    return this.lastRenderStats.viewport
  }

  /**
   * Current 3-state Automap display mode (`#1320`):
   * `'off'` (`visible = false`), `'top-right'` (`visible = true, bMinimap = true`),
   * or `'center'` (`visible = true, bMinimap = false`).
   */
  get displayMode(): AutomapDisplayMode {
    if (!this.visible) return 'off'
    return this.bMinimap ? 'top-right' : 'center'
  }

  set displayMode(mode: AutomapDisplayMode) {
    this.setDisplayMode(mode)
  }

  /**
   * Explicitly switches to one of the three canonical Automap display modes (`#1320`).
   */
  setDisplayMode(mode: AutomapDisplayMode): AutomapDisplayMode {
    if (mode === 'off') {
      this.visible = false
      this.resetAutomapCenter113c(false)
    } else if (mode === 'top-right') {
      this.visible = true
      this.bMinimap = true
      this.resetAutomapCenter113c(false)
    } else {
      this.visible = true
      this.bMinimap = false
    }
    return this.displayMode
  }

  /**
   * Cycles through the three canonical Automap display modes (`#1320`):
   * `'top-right' -> 'center' -> 'off' -> 'top-right'`.
   */
  cycleDisplayMode(): AutomapDisplayMode {
    const current = this.displayMode
    if (current === 'top-right') {
      return this.setDisplayMode('center')
    }
    if (current === 'center') {
      return this.setDisplayMode('off')
    }
    return this.setDisplayMode('top-right')
  }

  /**
   * Opacity of one automap cell at screen `(screenX, screenY)` (`0x6FB1032E..0x6FB10454`): the fade
   * state 1 player ring applies only in the full automap; everything else is the uniform fade alpha.
   */
  getCellFadeAlpha(
    screenX: number,
    screenY: number,
    centerX: number,
    centerY: number,
    bMinimap: boolean,
  ): number {
    if (this.fadeState === 1 && !bMinimap) {
      return automapDistanceFadeAlpha113c(screenX, screenY, centerX, centerY)
    }
    return automapUniformFadeAlpha113c(this.fadeState, bMinimap, this.fadeAct0)
  }

  /**
   * Toggles automap visibility (`Tab` key).
   * Per `D2Client.dll 0x6FB108D0`, only re-centers pan when `autoMapCenter` (`[0x6FBA16B4]`) is enabled.
   */
  toggleVisibility(): boolean {
    this.visible = !this.visible
    if (!this.visible) {
      this.resetAutomapCenter113c(false)
    }
    return this.visible
  }

  /**
   * Alias for `toggleVisibility()` (`Tab` key).
   */
  toggle(): boolean {
    return this.toggleVisibility()
  }

  /**
   * Toggles between Corner Minimap (`bMinimap = true`, `nDivisor = 20`) and
   * Full-Screen Automap (`bMinimap = false`, `nDivisor = 10`) (`V` key or MiniPanel Automap button).
   */
  toggleMode(): 'minimap' | 'full' {
    if (!this.visible) {
      this.visible = true
      return this.mode
    }
    this.bMinimap = !this.bMinimap
    if (this.bMinimap) {
      this.resetAutomapCenter113c(false)
    }
    return this.mode
  }

  /**
   * Alias for `toggleMode()` returning the updated `bMinimap` boolean.
   */
  toggleMinimapMode(): boolean {
    this.toggleMode()
    return this.bMinimap
  }

  /**
   * Fade Automap command (cmd 9, default F10, D2Client.dll `0x6FAE9E20` -> `0x6FB0F970`):
   * `fade = (fade + 1) & 3`, except that the minimap (`AutoMapMode == 1`) has no state 1 -- a state 1
   * is replaced by `prev ? 0 : 2` (prev = last stored value `0x6FBCC20C`) both before and after the
   * increment. Full automap: 0 -> 1 -> 2 -> 3 -> 0; minimap: 0 -> 2 -> 3 -> 0.
   */
  cycleFade(): 0 | 1 | 2 | 3 {
    const prev = this.fadeState
    let fade: number = this.fadeState
    if (this.bMinimap && fade === 1) fade = prev !== 0 ? 0 : 2
    fade = (fade + 1) & 3
    if (this.bMinimap && fade === 1) fade = prev !== 0 ? 0 : 2
    this.fadeState = fade as 0 | 1 | 2 | 3
    this.persistFadeState()
    return this.fadeState
  }

  /**
   * Toggles party member and party pet markers on the automap
   * (command 10 `Party on Automap`, default `F11`, D2Client.dll `0x6FAE9DF0` -> `0x6FBA16B8`).
   */
  toggleShowParty(): boolean {
    this.showParty = !this.showParty
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(AUTOMAP_PARTY_STORAGE_KEY, this.showParty ? '1' : '0')
      }
    } catch {
      // ignore
    }
    return this.showParty
  }

  /**
   * Alias for `toggleShowParty()`.
   */
  toggleParty(): boolean {
    return this.toggleShowParty()
  }

  /**
   * Toggles party/ally/NPC name display on the automap
   * (command 11 `Names on Automap`, default `F12`, D2Client.dll `0x6FAE9DC0` -> `0x6FBA16BC`).
   */
  toggleShowNames(): boolean {
    this.showNames = !this.showNames
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(AUTOMAP_NAMES_STORAGE_KEY, this.showNames ? '1' : '0')
      }
    } catch {
      // ignore
    }
    return this.showNames
  }

  /**
   * Alias for `toggleShowNames()`.
   */
  toggleNames(): boolean {
    return this.toggleShowNames()
  }

  /**
   * Alias for `toggleShowNames()` (`CommandMapper` compatibility).
   */
  toggleShowPartyNames(): boolean {
    return this.toggleShowNames()
  }

  /**
   * Pans the Full-Screen Automap by `(dx, dy)` pixels (`ArrowUp`/`ArrowDown`/`ArrowLeft`/`ArrowRight`).
   * Returns `true` if the pan was applied (`visible && !bMinimap`), `false` otherwise.
   */
  pan(dx: number, dy: number): boolean {
    if (!this.visible || this.bMinimap) return false
    this.panX += Math.trunc(dx)
    this.panY += Math.trunc(dy)
    return true
  }

  /**
   * Pans the Full-Screen Automap by `(stepX * AUTOMAP_PAN_STEP_PX, stepY * AUTOMAP_PAN_STEP_PX)`.
   */
  panBySteps(stepX: number, stepY: number): boolean {
    return this.pan(stepX * AUTOMAP_PAN_STEP_PX, stepY * AUTOMAP_PAN_STEP_PX)
  }

  /**
   * Resets the manual pan offset to `(0, 0)` (`Home` key).
   */
  resetPan(): void {
    this.panX = 0
    this.panY = 0
  }

  /**
   * Registers an `AtlasHandle` for a specific automap sheet name (`MaxiMap`, `MaxiMapS`, etc.).
   */
  setAtlasHandle(sheetName: AutomapSpriteKey, handle: AtlasHandle): void {
    this.atlases.set(sheetName, handle)
  }

  /**
   * Returns the metadata for a specific automap sprite sheet (`MaxiMap`, `MaxiMapS`, etc.).
   */
  getSheetMeta(sheetName: AutomapSpriteKey): AutomapSpriteAtlasMeta {
    return AUTOMAP_UI_MANIFEST.atlases[sheetName]
  }

  async loadAtlases(
    renderer: SpriteRenderer,
    baseUrl = '',
    expansion: boolean = this.expansion,
  ): Promise<number> {
    return loadMinimapAtlases(this, renderer, baseUrl, expansion)
  }

  /**
   * Returns the number of revealed DRLG rooms for the given level key.
   */
  revealedRoomCount(levelKey: string): number {
    return this.revealedRoomsByLevel.get(levelKey)?.size ?? 0
  }

  /**
   * Returns whether a specific DRLG room `(roomX, roomY)` in `levelKey` has been revealed.
   */
  isRoomRevealed(levelKey: string, roomX: number, roomY: number): boolean {
    return this.revealedRoomsByLevel.get(levelKey)?.has(`${roomX},${roomY}`) ?? false
  }

  isCellExplored(level: MinimapLevel, cellX: number, cellY: number): boolean {
    return isCellExplored(this, level, cellX, cellY)
  }

  reveal(
    level: MinimapLevel,
    cellX: number,
    cellY: number,
    playerWorldX?: number,
    playerWorldY?: number,
    force = false,
  ): boolean {
    return revealMinimap(this, level, cellX, cellY, playerWorldX, playerWorldY, force)
  }

  revealAllCurrentLevel(level: MinimapLevel): void {
    revealAllCurrentLevel(this, level)
  }

  exploredFraction(level: MinimapLevel): number {
    return exploredFraction(this, level)
  }

  draw(
    renderer: SpriteRenderer,
    level: MinimapLevel,
    playerCellX: number,
    playerCellY: number,
    view: { readonly x: number; readonly y: number; readonly zoom: number },
    viewport: { readonly width: number; readonly height: number },
    options?: MinimapDrawOptions,
  ): void {
    drawMinimap(this, renderer, level, playerCellX, playerCellY, view, viewport, options)
  }

  drawHudOverlay(
    ctx: CanvasRenderingContext2D,
    font: D2FontRenderer,
    logicalWidth = 800,
    logicalHeight = 600,
    reservedTopCss = 0,
  ): AutomapHudFootprint | null {
    return drawMinimapHudOverlay(this, ctx, font, logicalWidth, logicalHeight, reservedTopCss)
  }

  /**
   * Invalidates the cached spatial index for a mutated `AutomapCell[]` layer array.
   */
  invalidateSpatialIndex(cells: readonly AutomapCell[]): void {
    this.spatialIndexByLayerArray.delete(cells)
  }

  /** @internal Delegates to `minimap/minimap-reveal.ts` for explored-cell checks. */
  isAutomapCellRevealed(
    level: MinimapLevel,
    seen: Uint8Array,
    cell: AutomapCell,
    worldSetOverride?: Set<number>,
  ): boolean {
    return isAutomapCellRevealedImpl(this, level, seen, cell, worldSetOverride)
  }
}
