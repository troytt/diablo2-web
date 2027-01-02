import type { AutomapAtlasSlot } from '../../../common/formats/automap-table.ts'
import type { AutomapSpriteKey } from '../../../common/items/baked-ui-meta.ts'
import type { AutomapViewportMetrics, ProjectedAutomapSpriteRect } from './minimap-context.ts'
import { CAMERA_Y_OFFSET, computePanelCameraShift } from '../../view/viewport-profile.ts'

/** Backward-compatible cell radius around the player. */
export const REVEAL_RADIUS = 9

/** DRLG room size in cells (8×8 tiles = 40×40 sub-tiles). */
export const ROOM_SIZE_CELLS = 8

/**
 * Octile distance threshold in sub-units before `AUTOMAP_UpdateVisibility` (`0x6fb12af0`)
 * triggers a room reveal pass (`>= 160` sub-units, where 1 tile = 5 sub-tiles = 80 sub-units).
 */
export const AUTOMAP_REVEAL_DISTANCE_THRESHOLD = 160

/** Arrow-key pan step in screen pixels when Full Automap (`bMinimap = false`) is open. */
export const AUTOMAP_PAN_STEP_PX = 8

/**
 * D2gfx draw-mode opacities used by the automap cell renderer (kb/items/d2client-ethereal-item-rendering.md):
 * `DRAWMODE_TRANS25 = 0` -> 0.25, `TRANS50 = 1` -> 0.5, `TRANS75 = 2` -> 0.75, `NORMAL = 5` -> 1.
 */
const AUTOMAP_DRAWMODE_ALPHA = { 0: 0.25, 1: 0.5, 2: 0.75, 5: 1.0 } as const

/**
 * Uniform (non-distance) opacity of an automap cell for fade state `fade` (`0x6FBCC208`), from the
 * D2Client.dll cell renderer `0x6FB1032E..0x6FB1038C` (drawmode starts at 5 = opaque):
 * - fade 0: opaque;
 * - fade 1: opaque outside the player-centred ring (the ring itself, full automap only, is
 *   {@link automapDistanceFadeAlpha113c});
 * - fade 2: `DRAWMODE_TRANS50` everywhere (`0x6fb10384`);
 * - fade 3: only in Act I / Act III (`[player+0x18]` act byte 0 / 2, `0x6fb10358`) -> `TRANS50` in the
 *   minimap (`AutoMapMode == 1`) or `TRANS75` in the full automap; opaque in Acts II, IV, V.
 */
export function automapUniformFadeAlpha113c(fade: 0 | 1 | 2 | 3, bMinimap: boolean, act0: number): number {
  if (fade === 2) return AUTOMAP_DRAWMODE_ALPHA[1]
  if (fade === 3 && (act0 === 0 || act0 === 2)) return bMinimap ? AUTOMAP_DRAWMODE_ALPHA[1] : AUTOMAP_DRAWMODE_ALPHA[2]
  return AUTOMAP_DRAWMODE_ALPHA[5]
}

/**
 * Fade state 1 player ring (`0x6FB10391..0x6FB10454`, full automap only): cells inside the box
 * `dx in [-0x8C, 0x8C]`, `dy in [-0x96, 0x82]` around the screen centre fade by the octile distance
 * `d = (max * 2 + min) >> 1`: `d < 50 -> TRANS25`, `d < 100 -> TRANS50`, `d < 150 -> TRANS75`, else opaque.
 */
export function automapDistanceFadeAlpha113c(screenX: number, screenY: number, centerX: number, centerY: number): number {
  const dx = Math.abs(screenX - centerX)
  const rawDy = screenY - centerY
  if (dx > 140 || rawDy < -150 || rawDy > 130) return AUTOMAP_DRAWMODE_ALPHA[5]
  const dy = Math.abs(rawDy)
  const maxD = dx >= dy ? dx : dy
  const minD = dx >= dy ? dy : dx
  const dist = ((maxD << 1) + minD) >> 1
  if (dist < 50) return AUTOMAP_DRAWMODE_ALPHA[0]
  if (dist < 100) return AUTOMAP_DRAWMODE_ALPHA[1]
  if (dist < 150) return AUTOMAP_DRAWMODE_ALPHA[2]
  return AUTOMAP_DRAWMODE_ALPHA[5]
}

/** Persisted "AutoMap Party" flag (0x6FBA16B8, D2Client.dll 0x6fae9df0 writes it to the "Diablo II" registry key). */
export const AUTOMAP_PARTY_STORAGE_KEY = 'd2_automap_party'

/** Persisted "AutoMap Party Names" flag (0x6FBA16BC, D2Client.dll 0x6fae9dc0 writes it to the "Diablo II" registry key). */
export const AUTOMAP_NAMES_STORAGE_KEY = 'd2_automap_party_names'

export const AUTOMAP_SPATIAL_BUCKET_SHIFT = 7

export const AUTOMAP_FADE_TINTS: Readonly<Record<number, readonly [number, number, number, number]>> = {
  1.0: [1, 1, 1, 1.0],
  0.75: [1, 1, 1, 0.75],
  0.5: [1, 1, 1, 0.5],
  0.25: [1, 1, 1, 0.25],
}

export function automapFadeTint(alpha: number): readonly [number, number, number, number] {
  const tint = AUTOMAP_FADE_TINTS[alpha]
  if (!tint) throw new Error(`[Minimap] no D2 draw mode for automap alpha ${alpha}`)
  return tint
}

const COLOR_PLAYER = [0.0, 0.0, 1.0, 1.0] as const

const COLOR_RED = [1.0, 0.0, 0.0, 1.0] as const

const COLOR_CORPSE = [1.0, 0.0, 1.0, 1.0] as const

const COLOR_PARTY = [0.0, 1.0, 0.0, 1.0] as const

const COLOR_OWN_PET = [68 / 255, 112 / 255, 116 / 255, 1.0] as const

const COLOR_PARTY_PET = [72 / 255, 160 / 255, 52 / 255, 1.0] as const

const COLOR_NPC = [244 / 255, 244 / 255, 244 / 255, 1.0] as const

const COLOR_NEUTRAL = [128 / 255, 128 / 255, 128 / 255, 1.0] as const

const COLOR_PORTAL = [244 / 255, 244 / 255, 0.0, 1.0] as const

/** Miniature portal marker height in automap pixels (port QoL, full automap / corner minimap). */
export const AUTOMAP_PORTAL_ICON_HEIGHT_FULL = 34

export const AUTOMAP_PORTAL_ICON_HEIGHT_MINI = 22

export const AUTOMAP_PORTAL_ICON_TINT_BLUE = [1.0, 1.0, 1.0, 1.0] as const

/** Class `60` (red) portals reuse the Town Portal sprite with a red tint. */
export const AUTOMAP_PORTAL_ICON_TINT_RED = [1.0, 0.3, 0.25, 1.0] as const

/**
 * Canonical 1.13c crosshair palette colors (`AUTOMAP_DrawCrosshair` @ `0x6fb11490`, `0x6fabd390`).
 */
export const AUTOMAP_CROSSHAIR_COLORS = {
  /** Player crosshair: Palette 0x210 (`RGB(0, 0, 255)`). */
  player: COLOR_PLAYER,
  /** Non-party player crosshair: Palette 0x211 (`RGB(255, 0, 0)`). */
  nonPartyPlayer: COLOR_RED,
  /** Player corpse crosshair: Palette 0x212 (`RGB(255, 0, 255)`). */
  corpse: COLOR_CORPSE,
  /** Party member / Ally crosshair: Palette 0x213 (`RGB(0, 255, 0)`). */
  party: COLOR_PARTY,
  /** Own pet / Mercenary crosshair: Palette 0x214 (`RGB(68, 112, 116)`). */
  ownPet: COLOR_OWN_PET,
  /** Mercenary crosshair alias. */
  mercenary: COLOR_OWN_PET,
  /** Party member pet crosshair: Palette 0x215 (`RGB(72, 160, 52)`). */
  partyPet: COLOR_PARTY_PET,
  /** Friendly Town/Quest NPC crosshair: Palette 0x216 (`RGB(244, 244, 244)`). */
  npc: COLOR_NPC,
  /** Neutral crosshair: Palette 0x217 (`RGB(128, 128, 128)`). */
  neutral: COLOR_NEUTRAL,
  /** Portal crosshair: Palette 0x218 (`RGB(244, 244, 0)`). */
  portal: COLOR_PORTAL,
  /** Valkyrie (357) / Iron Golem (291): same own-pet palette 0x214 (`D2Client.dll 0x6FB1168F..0x6FB116CA`). */
  valkyrieOrIronGolem: COLOR_OWN_PET,
  /** Boss crosshair retained for test backward compatibility: Palette 0x211 (`RGB(255, 0, 0)`). */
  boss: COLOR_RED,
} as const

/**
 * MapHack (`d2hackmap.cfg`) monster tier crosshair colors (Issue #881).
 * Used only when `automapShowMonsters` is enabled via the `automap-reveal` plugin.
 */
export const AUTOMAP_MONSTER_COLORS = {
  /** Normal Monster (`Normal Monster Color` = red): `RGB(255, 0, 0)`. */
  monsterNormal: [1.0, 0.0, 0.0, 1.0] as const,
  /** Minion Monster (`Minion Monster Color` = orange-red): `RGB(255, 80, 0)`. */
  monsterMinion: [1.0, 80 / 255, 0.0, 1.0] as const,
  /** Champion (`Champion Monster Color` = royal blue): `RGB(80, 140, 255)`. */
  monsterChampion: [80 / 255, 140 / 255, 1.0, 1.0] as const,
  /** Unique / Boss (`Boss Monster Color` = unique gold): `RGB(216, 184, 100)`. */
  monsterUnique: [216 / 255, 184 / 255, 100 / 255, 1.0] as const,
  /** SuperUnique / Act Boss (`SuperUnique Color` = magenta/purple): `RGB(255, 64, 255)`. */
  monsterSuperUnique: [1.0, 64 / 255, 1.0, 1.0] as const,
} as const

/**
 * Scale factor (`2x`) applied to the native waypoint sprite (`MaxiMap` / `MaxiMapS` frame `307`)
 * when the `automap-reveal` waypoint highlight enhancement (`showWaypoints`) is active.
 */
export const AUTOMAP_WAYPOINT_HIGHLIGHT_SCALE = 2

/**
 * Bright cyan-blue HDR tint (`[1.8, 2.5, 3.2, 1.0]`) applied to the top-layer `2x` waypoint sprite
 * when `showWaypoints` is active, boosting the dark cyan border pixels of frame `307` (`#0084d8`)
 * to vivid luminous cyan-white while preserving the black outline.
 */
export const AUTOMAP_WAYPOINT_HIGHLIGHT_TINT = [1.8, 2.5, 3.2, 1.0] as const

/** Full-scale (`bMinimap = false`) and half-scale (`bMinimap = true`) sheet names per slot `0..3`. */
export const AUTOMAP_SHEET_NAMES: Readonly<
  Record<AutomapAtlasSlot, { readonly full: AutomapSpriteKey; readonly half: AutomapSpriteKey }>
> = {
  0: { full: 'MaxiMap', half: 'MaxiMapS' },
  1: { full: 'Act2Map', half: 'Act2MapS' },
  2: { full: 'Act4Map', half: 'Act4MapS' },
  3: { full: 'ExTnMap', half: 'ExTnMapS' },
}

/**
 * Resolves the exact automap sprite sheet name (`MaxiMap`, `MaxiMapS`, etc.)
 * per `D2Client.dll 0x6FB0FB50` (`LoadDC6Sprites`):
 * - Slot 0: `MaxiMap` / `MaxiMapS` (standard default for all non-town & dungeon levels)
 * - Slot 1: `Act2Map` / `Act2MapS` (Act 2 town — level `40` ONLY; NOT Sewers `47..49` or Palace `52`)
 * - Slot 2: `Act4Map` / `Act4MapS` (Act 4 town — level `103`)
 * - Slot 3: `ExTnMap` / `ExTnMapS` (Act 5 town — level `109`, gated on `expansion !== false` per `Fog.#10227`)
 */
export function resolveAutomapSheetName(
  slotOrSheet: AutomapAtlasSlot | AutomapSpriteKey | undefined,
  bMinimap: boolean,
  levelId?: number,
  expansion = true,
): AutomapSpriteKey {
  if (typeof slotOrSheet === 'number' && slotOrSheet in AUTOMAP_SHEET_NAMES) {
    if (slotOrSheet === 3 && !expansion) {
      return bMinimap ? 'MaxiMapS' : 'MaxiMap'
    }
    if (slotOrSheet !== 0) {
      const entry = AUTOMAP_SHEET_NAMES[slotOrSheet]
      return bMinimap ? entry.half : entry.full
    }
  } else if (typeof slotOrSheet === 'string') {
    if (slotOrSheet === 'Act2Map' || slotOrSheet === 'Act2MapS') {
      return bMinimap ? 'Act2MapS' : 'Act2Map'
    }
    if (slotOrSheet === 'Act4Map' || slotOrSheet === 'Act4MapS') {
      return bMinimap ? 'Act4MapS' : 'Act4Map'
    }
    if (slotOrSheet === 'ExTnMap' || slotOrSheet === 'ExTnMapS') {
      if (!expansion) return bMinimap ? 'MaxiMapS' : 'MaxiMap'
      return bMinimap ? 'ExTnMapS' : 'ExTnMap'
    }
  }
  if (levelId === 40) {
    return bMinimap ? 'Act2MapS' : 'Act2Map'
  }
  if (levelId === 103) {
    return bMinimap ? 'Act4MapS' : 'Act4Map'
  }
  if (levelId === 109 && expansion) {
    return bMinimap ? 'ExTnMapS' : 'ExTnMap'
  }
  const entry = AUTOMAP_SHEET_NAMES[0]
  return bMinimap ? entry.half : entry.full
}

/**
 * Computes the octile movement distance `max(|dx|, |dy|) * 2 + min(|dx|, |dy|)`
 * used by `AUTOMAP_UpdateVisibility` (`0x6fb12af0`).
 */
export function computeAutomapRevealDistance(dx: number, dy: number): number {
  const adx = Math.abs(Math.trunc(dx))
  const ady = Math.abs(Math.trunc(dy))
  return Math.max(adx, ady) * 2 + Math.min(adx, ady)
}

/**
 * Computes viewport bounds, divisor, panel shift, and center anchor per
 * the automap cell renderer (`0x6fb0f9f0..0x6fb104d1`). (`0x6fae9e20` is the Fade Automap command.)
 */
export function computeAutomapViewport(
  screenWidth: number,
  screenHeight: number,
  bMinimap: boolean,
  leftPanelOpen = false,
  rightPanelOpen = false,
  panX = 0,
  panY = 0,
  autoMapPos = 0,
  portraitState = 0,
): AutomapViewportMetrics {
  const safeW = Math.max(1, Math.trunc(screenWidth))
  const safeH = Math.max(1, Math.trunc(screenHeight))

  if (bMinimap) {
    // D2Client.dll 0x6FB0FA40..0x6FB0FAF8:
    // - AutoMapPos ([0x6FBCC240]) != 0 (top-left): x = 0, y = ([0x6FBCC284] == 2 ? 0 : 0x60).
    // - AutoMapPos == 0 (top-right): x = trunc(2*W/3), y = 0x4E (78).
    // - Size: trunc(W/3) x trunc(H/3), clip left = x - 8.
    const vpW = Math.trunc(safeW / 3)
    const vpH = Math.trunc(safeH / 3)
    const vpX = autoMapPos !== 0 ? 0 : Math.trunc((2 * safeW) / 3)
    const vpY = autoMapPos !== 0 ? (portraitState === 2 ? 0 : 0x60) : 0x4e
    const centerX = vpX + (vpW >> 1)
    const centerY = vpY + (vpH >> 1)
    return {
      bMinimap: true,
      divisor: 20,
      screenWidth: safeW,
      screenHeight: safeH,
      vpX,
      vpY,
      vpW,
      vpH,
      x: vpX,
      y: vpY,
      width: vpW,
      height: vpH,
      centerX,
      centerY,
      centerShiftX: 0,
      effectivePanX: 0,
      effectivePanY: 0,
      panX: 0,
      panY: 0,
      clipLeft: vpX - 8,
      clipTop: vpY,
      clipRight: vpX + vpW,
      clipBottom: vpY + vpH,
    }
  }

  const vpX = 0
  const vpY = 0
  const vpW = safeW
  const vpH = safeH
  const dockWidth = safeW === 640 && safeH === 480 ? 320 : 400
  const rawPanelShift = computePanelCameraShift(leftPanelOpen, rightPanelOpen, dockWidth)
  const centerShiftX = rawPanelShift === 0 ? 0 : -rawPanelShift
  const centerX = Math.trunc(safeW / 2) + centerShiftX
  const centerY = Math.trunc(safeH / 2) - CAMERA_Y_OFFSET
  const effPanX = Math.trunc(panX)
  const effPanY = Math.trunc(panY)

  return {
    bMinimap: false,
    divisor: 10,
    screenWidth: safeW,
    screenHeight: safeH,
    vpX,
    vpY,
    vpW,
    vpH,
    x: vpX,
    y: vpY,
    width: vpW,
    height: vpH,
    centerX,
    centerY,
    centerShiftX,
    effectivePanX: effPanX,
    effectivePanY: effPanY,
    panX: effPanX,
    panY: effPanY,
    clipLeft: -16,
    clipTop: -16,
    clipRight: safeW,
    clipBottom: safeH,
  }
}

/**
 * Projects a pre-divided `(xPixel, yPixel)` automap cell and its DC6 frame metadata
 * into screen coordinates per `AUTOMAP_RenderLayer` (`0x6fb10480`) and `AUTOMAP_DrawCell` (`0x6fb0f240`).
 */
export function projectAutomapCellScreenRect(
  cell: { readonly xPixel: number; readonly yPixel: number },
  frame: {
    readonly width: number
    readonly height: number
    readonly offsetX: number
    readonly offsetY: number
  },
  offsetX: number,
  offsetY: number,
  bMinimap: boolean,
): ProjectedAutomapSpriteRect {
  const divisor = bMinimap ? 20 : 10
  const screenX = Math.trunc((cell.xPixel * 10) / divisor) - offsetX
  const screenY = Math.trunc((cell.yPixel * 10) / divisor) - offsetY
  const drawLeft = screenX + frame.offsetX - (bMinimap ? 4 : 8)
  const drawTop = screenY - frame.height + frame.offsetY
  return {
    screenX,
    screenY,
    drawLeft,
    drawTop,
    width: frame.width,
    height: frame.height,
  }
}

/**
 * Recovers the tile coordinate `(cellX, cellY)` from an `AutomapCell`'s pre-divided `(xPixel, yPixel)`.
 */
export function automapPixelToCellCoords(
  xPixel: number,
  yPixel: number,
): { readonly cellX: number; readonly cellY: number } {
  const isoX = (xPixel * 10) / 16
  const isoY = (yPixel * 10) / 8
  const subTileX = Math.round((isoX + isoY) / 2)
  const subTileY = Math.round((isoY - isoX) / 2)
  return {
    cellX: Math.floor(subTileX / 5),
    cellY: Math.floor(subTileY / 5),
  }
}

/**
 * Tile seen-flag (`0x20000`, `D2Client.dll 0x6FB12580`) mask used when `force === false`
 * in `UpdateAutomapReveal` (`0x6FB12AF0`).
 */
export const AUTOMAP_TILE_SEEN_FLAG_113C = 0x20000
