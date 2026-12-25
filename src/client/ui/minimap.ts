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

import type { AtlasFrame } from '../render/atlas.ts'
import type { AtlasHandle, SpriteRenderer } from '../render/renderer.ts'
import {
  AUTOMAP_UI_MANIFEST,
  type AutomapSpriteAtlasMeta,
  type AutomapSpriteFrameMeta,
  type AutomapSpriteKey,
} from '../../common/items/baked-ui-meta.ts'
import {
  type AutomapAtlasSlot,
  type AutomapCell,
  type AutomapLayerData,
  computeAutomapObjectPixelCoords,
  computeAutomapTilePixelCoords,
  getCrosshairSegments,
} from '../../common/formats/automap-table.ts'

export type { AutomapLayerData }
import { lookupTbl } from '../i18n/lang.ts'
import { DRLG_GetActNoFromLevelId } from '../../common/drlg/drlg-drlg.ts'
import { reportMissingArt } from '../../client/scene/world-renderer.ts'
import type { D2ColorCode, D2FontRenderer } from './font.ts'
import { getGlobalD2rUiAssetsService } from './d2r-ui-service.ts'
import { CAMERA_Y_OFFSET, computePanelCameraShift } from '../view/viewport-profile.ts'

export type AutomapCrosshairSegment = {
  readonly x0: number
  readonly y0: number
  readonly x1: number
  readonly y1: number
}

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

/**
 * Three canonical Automap display modes (`#1320`):
 * - `'off'`: No automap (`visible = false`)
 * - `'top-right'`: Corner Minimap fixed at top-right (`visible = true, bMinimap = true`)
 * - `'center'`: Centered Full-Screen Automap with semi-transparent player neighborhood (`visible = true, bMinimap = false`)
 */
export type AutomapDisplayMode = 'off' | 'top-right' | 'center'

/** Persisted "AutoMap Party" flag (0x6FBA16B8, D2Client.dll 0x6fae9df0 writes it to the "Diablo II" registry key). */
const AUTOMAP_PARTY_STORAGE_KEY = 'd2_automap_party'

/** Persisted "AutoMap Party Names" flag (0x6FBA16BC, D2Client.dll 0x6fae9dc0 writes it to the "Diablo II" registry key). */
const AUTOMAP_NAMES_STORAGE_KEY = 'd2_automap_party_names'

const AUTOMAP_SPATIAL_BUCKET_SHIFT = 7 // 128 xPixel/yPixel units per spatial bucket

interface SpatialAutomapCellsIndex {
  readonly buckets: Map<number, AutomapCell[]>
  readonly minBx: number
  readonly maxBx: number
  readonly minBy: number
  readonly maxBy: number
  readonly waypointCells307Or618: readonly AutomapCell[]
  readonly waypointCells307: readonly AutomapCell[]
}

const AUTOMAP_FADE_TINTS: Readonly<Record<number, readonly [number, number, number, number]>> = {
  1.0: [1, 1, 1, 1.0],
  0.75: [1, 1, 1, 0.75],
  0.5: [1, 1, 1, 0.5],
  0.25: [1, 1, 1, 0.25],
}

function automapFadeTint(alpha: number): readonly [number, number, number, number] {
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
const AUTOMAP_PORTAL_ICON_TINT_BLUE = [1.0, 1.0, 1.0, 1.0] as const
/** Class `60` (red) portals reuse the Town Portal sprite with a red tint. */
const AUTOMAP_PORTAL_ICON_TINT_RED = [1.0, 0.3, 0.25, 1.0] as const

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

export interface AutomapShrineBadgeSpec {
  readonly code: number
  readonly shortEn: string
  readonly shortZh: string
  readonly labelColor: D2ColorCode
  readonly markerColor: readonly [number, number, number, number]
  readonly overlayToken?: string | undefined
  readonly isDanger?: boolean | undefined
}

/**
 * MapHack-style shrine type badge specifications (`Shrines.txt` `Code 0..22`, Issue #881).
 */
export const AUTOMAP_SHRINE_BADGES: Readonly<Record<number, AutomapShrineBadgeSpec>> = Object.freeze({
  0: { code: 0, shortEn: 'Shrine', shortZh: '神殿', labelColor: 'yellow', markerColor: [1.0, 0.9, 0.25, 1.0] },
  1: { code: 1, shortEn: 'Refill', shortZh: '全满', labelColor: 'red', markerColor: [1.0, 0.3, 0.3, 1.0] },
  2: { code: 2, shortEn: 'HP', shortZh: '生命', labelColor: 'red', markerColor: [1.0, 0.25, 0.25, 1.0] },
  3: { code: 3, shortEn: 'MP', shortZh: '法力', labelColor: 'blue', markerColor: [0.35, 0.55, 1.0, 1.0] },
  4: { code: 4, shortEn: 'HPEx', shortZh: '换血', labelColor: 'red', markerColor: [0.95, 0.35, 0.55, 1.0] },
  5: { code: 5, shortEn: 'MPEx', shortZh: '换蓝', labelColor: 'blue', markerColor: [0.45, 0.45, 0.95, 1.0] },
  6: { code: 6, shortEn: 'Armor', shortZh: '防御', labelColor: 'blue', markerColor: [0.4, 0.85, 1.0, 1.0], overlayToken: 'shrine_armor' },
  7: { code: 7, shortEn: 'Combat', shortZh: '战斗', labelColor: 'blue', markerColor: [0.3, 0.95, 0.95, 1.0], overlayToken: 'shrine_combat' },
  8: { code: 8, shortEn: 'ResF', shortZh: '火抗', labelColor: 'red', markerColor: [1.0, 0.3, 0.2, 1.0], overlayToken: 'shrine_resist_fire' },
  9: { code: 9, shortEn: 'ResC', shortZh: '冰抗', labelColor: 'blue', markerColor: [0.35, 0.7, 1.0, 1.0], overlayToken: 'shrine_resist_cold' },
  10: { code: 10, shortEn: 'ResL', shortZh: '电抗', labelColor: 'yellow', markerColor: [1.0, 1.0, 0.3, 1.0], overlayToken: 'shrine_resist_lightning' },
  11: { code: 11, shortEn: 'ResP', shortZh: '毒抗', labelColor: 'green', markerColor: [0.2, 1.0, 0.3, 1.0], overlayToken: 'shrine_resist_poison' },
  12: { code: 12, shortEn: 'Skill', shortZh: '技能', labelColor: 'orange', markerColor: [1.0, 0.66, 0.0, 1.0], overlayToken: 'shrine_skill' },
  13: { code: 13, shortEn: 'ManaR', shortZh: '回蓝', labelColor: 'blue', markerColor: [0.45, 0.75, 1.0, 1.0], overlayToken: 'shrine_mana_regen' },
  14: { code: 14, shortEn: 'Stam', shortZh: '耐力', labelColor: 'white', markerColor: [0.95, 0.95, 0.95, 1.0], overlayToken: 'shrine_stamina' },
  15: { code: 15, shortEn: 'Exp', shortZh: '经验', labelColor: 'gold', markerColor: [1.0, 0.85, 0.25, 1.0], overlayToken: 'shrine_experience' },
  16: { code: 16, shortEn: 'Enirhs', shortZh: '辨视', labelColor: 'blue', markerColor: [0.3, 0.95, 0.95, 1.0] },
  17: { code: 17, shortEn: 'Portal', shortZh: '传送', labelColor: 'blue', markerColor: [0.25, 0.95, 1.0, 1.0] },
  18: { code: 18, shortEn: 'Gem', shortZh: '宝石', labelColor: 'purple', markerColor: [0.85, 0.25, 1.0, 1.0] },
  19: { code: 19, shortEn: 'Fire!', shortZh: '火焰!', labelColor: 'orange', markerColor: [1.0, 0.45, 0.0, 1.0], isDanger: true },
  20: { code: 20, shortEn: 'Mon!', shortZh: '怪物!', labelColor: 'orange', markerColor: [1.0, 0.5, 0.1, 1.0], isDanger: true },
  21: { code: 21, shortEn: 'Expl!', shortZh: '爆裂!', labelColor: 'red', markerColor: [1.0, 0.2, 0.1, 1.0], isDanger: true },
  22: { code: 22, shortEn: 'Psn!', shortZh: '剧毒!', labelColor: 'red', markerColor: [0.95, 0.25, 0.25, 1.0], isDanger: true },
})

export function resolveAutomapShrineBadge(shrineCode: number): AutomapShrineBadgeSpec {
  return AUTOMAP_SHRINE_BADGES[shrineCode] ?? AUTOMAP_SHRINE_BADGES[0]!
}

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

export interface ProjectedAutomapSpriteRect {
  readonly screenX: number
  readonly screenY: number
  readonly drawLeft: number
  readonly drawTop: number
  readonly width: number
  readonly height: number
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
 * Tile seen-flag (`0x20000`, `D2Client.dll 0x6FB12580`) mask used when `force === false`
 * in `UpdateAutomapReveal` (`0x6FB12AF0`).
 */
export const AUTOMAP_TILE_SEEN_FLAG_113C = 0x20000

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

/** `D2Client.dll 0x6FB0F520`: 24-byte `.map` index header magic (`0x0C`) and 4-slot `nInitSeed` ring buffer. */
export const AUTOMAP_MAP_INDEX_MAGIC_113C = 0x0c
export const AUTOMAP_MAP_INDEX_SLOTS_113C = 4
export const AUTOMAP_MAP_INDEX_BYTES_113C = 0x18
/** `D2Client.dll 0x6FB11EBA`: 100-entry (`0x190`-byte) layer offset table at the start of `.ma0..ma3`. */
export const AUTOMAP_LAYER_OFFSET_TABLE_COUNT_113C = 100
export const AUTOMAP_LAYER_OFFSET_TABLE_BYTES_113C = 0x190
/** `D2Client.dll 0x6FB11150..0x6FB111C3`: 32-byte (8 DWORD) `D2AutomapFileEntryStrc` header. */
export const AUTOMAP_FILE_ENTRY_HEADER_BYTES_113C = 0x20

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

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

function encodeBytesBase64(bytes: Uint8Array): string {
  if (typeof btoa === 'function') {
    let bin = ''
    for (let i = 0; i < bytes.length; i += 1) {
      bin += String.fromCharCode(bytes[i]!)
    }
    return btoa(bin)
  }
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]!
    const has1 = i + 1 < bytes.length
    const has2 = i + 2 < bytes.length
    const b1 = has1 ? bytes[i + 1]! : 0
    const b2 = has2 ? bytes[i + 2]! : 0
    const n = (b0 << 16) | (b1 << 8) | b2
    out += BASE64_CHARS[(n >>> 18) & 63]!
    out += BASE64_CHARS[(n >>> 12) & 63]!
    out += has1 ? BASE64_CHARS[(n >>> 6) & 63]! : '='
    out += has2 ? BASE64_CHARS[n & 63]! : '='
  }
  return out
}

function decodeBytesBase64(encoded: string): Uint8Array | null {
  try {
    if (typeof atob === 'function') {
      const bin = atob(encoded)
      const out = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i += 1) {
        out[i] = bin.charCodeAt(i) & 0xff
      }
      return out
    }
    const clean = encoded.replace(/[\r\n\s]+/g, '')
    if (clean.length % 4 !== 0) return null
    const out: number[] = []
    for (let i = 0; i < clean.length; i += 4) {
      const c0 = BASE64_CHARS.indexOf(clean[i]!)
      const c1 = BASE64_CHARS.indexOf(clean[i + 1]!)
      const c2 = clean[i + 2] === '=' ? -1 : BASE64_CHARS.indexOf(clean[i + 2]!)
      const c3 = clean[i + 3] === '=' ? -1 : BASE64_CHARS.indexOf(clean[i + 3]!)
      if (c0 < 0 || c1 < 0 || (clean[i + 2] !== '=' && c2 < 0) || (clean[i + 3] !== '=' && c3 < 0)) {
        return null
      }
      const n = (c0 << 18) | (c1 << 12) | ((c2 < 0 ? 0 : c2) << 6) | (c3 < 0 ? 0 : c3)
      out.push((n >>> 16) & 0xff)
      if (c2 >= 0) out.push((n >>> 8) & 0xff)
      if (c3 >= 0) out.push(n & 0xff)
    }
    return new Uint8Array(out)
  } catch {
    return null
  }
}

/** Encode the 24-byte (`0x18`) `.map` index header (`D2Client.dll 0x6FB0F3E0`). */
export function encodeAutomapMapIndex113c(header: AutomapMapIndexHeader113c): Uint8Array {
  const buf = new Uint8Array(AUTOMAP_MAP_INDEX_BYTES_113C)
  const view = new DataView(buf.buffer)
  view.setUint32(0x00, header.magic >>> 0, true)
  view.setUint32(0x04, (header.nextSlot & 3) >>> 0, true)
  for (let i = 0; i < AUTOMAP_MAP_INDEX_SLOTS_113C; i += 1) {
    view.setUint32(0x08 + i * 4, (header.seeds[i] ?? 0) >>> 0, true)
  }
  return buf
}

/** Decode a 24-byte `.map` index header; returns `null` if truncated or magic != `0x0C` (`0x6FB0F51B..0x6FB0F534`). */
export function decodeAutomapMapIndex113c(bytes: Uint8Array | null): AutomapMapIndexHeader113c | null {
  if (!bytes || bytes.byteLength !== AUTOMAP_MAP_INDEX_BYTES_113C) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const magic = view.getUint32(0x00, true)
  if (magic !== AUTOMAP_MAP_INDEX_MAGIC_113C) return null
  const nextSlot = view.getUint32(0x04, true) & 3
  const seeds: [number, number, number, number] = [
    view.getUint32(0x08, true),
    view.getUint32(0x0c, true),
    view.getUint32(0x10, true),
    view.getUint32(0x14, true),
  ]
  return { magic, nextSlot, seeds }
}

/**
 * Open or rotate the 4-slot `.map` seed ring buffer for `(charName, initSeed)` per `D2Client.dll 0x6FB0F3E0`:
 * - Invalid/missing `.map` resets to `{ magic: 0x0C, nextSlot: 1, seeds: [initSeed, 0, 0, 0] }`,
 *   deletes all 4 `.ma0..ma3` cache files (`0x6FB0F560..0x6FB0F58D`), and returns `slot = 0`.
 * - Existing matching seed reuses its slot without deleting `.ma{slot}` (`0x6FB0F5F0..0x6FB0F5FF`).
 * - New seed evicts `slot = nextSlot`, advances `nextSlot = (slot + 1) & 3`, deletes old `.ma{slot}`
 *   (`0x6FB0F601..0x6FB0F643`), persists updated `.map`, and returns `slot`.
 */
export function openAutomapSeedSlot113c(
  storage: AutomapPersistenceStorage113c,
  charName: string,
  initSeed: number,
): { readonly slot: number; readonly header: AutomapMapIndexHeader113c; readonly deletedSlots: readonly number[] } {
  const safeName = charName.trim() || 'default'
  const seedU32 = initSeed >>> 0
  const mapKey = `d2_automap_file:${safeName}.map`
  const slotKey = (s: number): string => `d2_automap_file:${safeName}.ma${s}`
  const raw = storage.getItem(mapKey)
  const existing = raw ? decodeAutomapMapIndex113c(decodeBytesBase64(raw)) : null
  const deletedSlots: number[] = []

  if (!existing) {
    const header: AutomapMapIndexHeader113c = {
      magic: AUTOMAP_MAP_INDEX_MAGIC_113C,
      nextSlot: 1,
      seeds: [seedU32, 0, 0, 0],
    }
    for (let s = 0; s < AUTOMAP_MAP_INDEX_SLOTS_113C; s += 1) {
      storage.removeItem(slotKey(s))
      deletedSlots.push(s)
    }
    storage.setItem(mapKey, encodeBytesBase64(encodeAutomapMapIndex113c(header)))
    return { slot: 0, header, deletedSlots }
  }

  for (let s = 0; s < AUTOMAP_MAP_INDEX_SLOTS_113C; s += 1) {
    if (existing.seeds[s] === seedU32) {
      return { slot: s, header: existing, deletedSlots }
    }
  }

  const slot = existing.nextSlot & 3
  const nextSlot = (slot + 1) & 3
  const nextSeeds: [number, number, number, number] = [
    existing.seeds[0],
    existing.seeds[1],
    existing.seeds[2],
    existing.seeds[3],
  ]
  nextSeeds[slot] = seedU32
  storage.removeItem(slotKey(slot))
  deletedSlots.push(slot)
  const header: AutomapMapIndexHeader113c = {
    magic: AUTOMAP_MAP_INDEX_MAGIC_113C,
    nextSlot,
    seeds: nextSeeds,
  }
  storage.setItem(mapKey, encodeBytesBase64(encodeAutomapMapIndex113c(header)))
  return { slot, header, deletedSlots }
}

/**
 * Exact v1.13c `Levels.txt` `Layer` column (`D2Common.#10749(levelId)->+0x08`, `Id = 0..136`, max Layer = `99`).
 * Eliminates `% 100` collisions across all 136 v1.13c levels (`Level 100 -> 74`, `Level 101 -> 75`, `Level 103 -> 77`,
 * `Level 109 -> 79`, `Level 131 -> 98`, `Level 132 -> 99`, `Level 136 -> 25`).
 */
export const LEVEL_AUTOMAP_LAYER_113C: readonly number[] = [
  0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0, 10, 11,
  12, 13, 14, 15, 16, 17, 0, 0, 0, 18, 19, 20, 0, 0, 21, 22, 23, 24, 25, 26,
  27, 27, 27, 27, 27, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41,
  42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 57, 57, 57, 57,
  57, 57, 57, 57, 58, 59, 60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72, 73,
  74, 75, 76, 77, 77, 77, 77, 78, 78, 79, 79, 79, 79, 80, 81, 82, 83, 84, 85, 86,
  87, 88, 89, 90, 91, 92, 93, 94, 95, 96, 97, 98, 99, 11, 28, 92, 25,
]

/**
 * Resolve v1.13c `Levels.txt` `dwLayer` (`0..99`) for a level ID (`1..136`).
 */
export function resolveAutomapLayerId113c(levelId: number): number {
  const id = Math.trunc(levelId)
  if (id >= 0 && id < LEVEL_AUTOMAP_LAYER_113C.length) {
    return LEVEL_AUTOMAP_LAYER_113C[id]!
  }
  if (id > 0) {
    return id % AUTOMAP_LAYER_OFFSET_TABLE_COUNT_113C
  }
  return 0
}

/**
 * Append one explored automap layer record into a `.ma0..ma3` binary blob (`D2Client.dll 0x6FB11140`),
 * preserving the 100-entry (`0x190`-byte) layer offset table and linked `nextEntryOffset` (`+0x00`) chain.
 *
 * Exact on-disk 32-byte `D2AutomapFileEntryStrc` (`D2Client.dll 0x6FB10629..0x6FB1069C` & `0x6FB11F37..0x6FB11FE5`):
 * - `+0x00`: `nextEntryOffset`
 * - `+0x04`: `layerNo`
 * - `+0x08`: `fSaved`
 * - `+0x0C`: `mapType`
 * - `+0x10`: `floorsBytes`
 * - `+0x14`: `wallsBytes`
 * - `+0x18`: `objectsBytes`
 * - `+0x1C`: `extrasBytes`
 */
export function saveAutomapLayerToBuffer113c(
  existingBuf: Uint8Array | null,
  layer: AutomapPersistedLayerData113c,
): Uint8Array {
  const layerNo = Math.trunc(layer.layerNo)
  const totalRecords =
    layer.floors.length + layer.walls.length + layer.objects.length + layer.extras.length
  const baseBuf =
    existingBuf && existingBuf.byteLength >= AUTOMAP_LAYER_OFFSET_TABLE_BYTES_113C
      ? existingBuf
      : new Uint8Array(AUTOMAP_LAYER_OFFSET_TABLE_BYTES_113C)
  if (layerNo < 0 || layerNo >= AUTOMAP_LAYER_OFFSET_TABLE_COUNT_113C || totalRecords === 0) {
    return baseBuf
  }
  const floorsBytes = layer.floors.length * 6
  const wallsBytes = layer.walls.length * 6
  const objectsBytes = layer.objects.length * 6
  const extrasBytes = layer.extras.length * 6
  const entryBytes =
    AUTOMAP_FILE_ENTRY_HEADER_BYTES_113C + floorsBytes + wallsBytes + objectsBytes + extrasBytes
  const writeOffset = baseBuf.byteLength
  const out = new Uint8Array(writeOffset + entryBytes)
  out.set(baseBuf, 0)
  const view = new DataView(out.buffer)

  // Update 100-entry offset table or link at end of existing chain for `layerNo` (`0x6FB105B3..0x6FB105F8`, `+0x00`).
  const firstOffset = view.getUint32(layerNo * 4, true)
  if (firstOffset === 0) {
    view.setUint32(layerNo * 4, writeOffset >>> 0, true)
  } else {
    const visitedOffsets = new Set<number>()
    let cursor = firstOffset
    let guard = 0
    while (
      cursor >= AUTOMAP_LAYER_OFFSET_TABLE_BYTES_113C &&
      cursor + AUTOMAP_FILE_ENTRY_HEADER_BYTES_113C <= writeOffset &&
      guard < 1024 &&
      !visitedOffsets.has(cursor)
    ) {
      visitedOffsets.add(cursor)
      const next = view.getUint32(cursor + 0x00, true)
      if (next === 0) {
        view.setUint32(cursor + 0x00, writeOffset >>> 0, true)
        break
      }
      if (visitedOffsets.has(next)) {
        break
      }
      cursor = next
      guard += 1
    }
  }

  // Write 32-byte D2AutomapFileEntryStrc header (`D2Client.dll 0x6FB10629..0x6FB1069C`)
  view.setUint32(writeOffset + 0x00, 0, true)
  view.setUint32(writeOffset + 0x04, layerNo >>> 0, true)
  view.setUint32(writeOffset + 0x08, (layer.fSaved & 3) >>> 0, true)
  view.setUint32(writeOffset + 0x0c, layer.mapType >>> 0, true)
  view.setUint32(writeOffset + 0x10, floorsBytes >>> 0, true)
  view.setUint32(writeOffset + 0x14, wallsBytes >>> 0, true)
  view.setUint32(writeOffset + 0x18, objectsBytes >>> 0, true)
  view.setUint32(writeOffset + 0x1c, extrasBytes >>> 0, true)

  let pos = writeOffset + AUTOMAP_FILE_ENTRY_HEADER_BYTES_113C
  const writeSection = (cells: readonly AutomapPersistedCellRecord113c[]): void => {
    for (let i = 0; i < cells.length; i += 1) {
      const c = cells[i]!
      view.setUint16(pos, c.cellNo & 0xffff, true)
      view.setUint16(pos + 2, c.xPixel & 0xffff, true)
      view.setUint16(pos + 4, c.yPixel & 0xffff, true)
      pos += 6
    }
  }
  writeSection(layer.floors)
  writeSection(layer.walls)
  writeSection(layer.objects)
  writeSection(layer.extras)
  return out
}

/**
 * Load and validate explored layer cells from a `.ma0..ma3` binary blob (`D2Client.dll 0x6FB11E70`):
 * - Reads the 100-entry (`0x190`-byte) offset table and walks the linked `D2AutomapFileEntryStrc` chain (`+0x00`) with cycle protection.
 * - Stages all 4 sections per entry atomically so invalid entries leak 0 partial cells.
 * - Validates `floors`/`walls`/`objects` cell indices against `frameCounts[0]` (`MaxiMap` frame count)
 *   and `extras` against `frameCounts[fSaved]` (slot `0..3` frame count), invalidating out-of-range entries.
 * - Validates `entry.mapType === currentMapType` (`0x6FB121BA`) before restoring `objects`.
 */
export function loadAutomapLayerFromBuffer113c(
  buf: Uint8Array | null,
  layerNo: number,
  currentMapType: number,
  frameCounts: readonly [number, number, number, number] = [
    AUTOMAP_UI_MANIFEST.atlases.MaxiMap.frameCount,
    AUTOMAP_UI_MANIFEST.atlases.Act2Map.frameCount,
    AUTOMAP_UI_MANIFEST.atlases.Act4Map.frameCount,
    AUTOMAP_UI_MANIFEST.atlases.ExTnMap.frameCount,
  ],
): AutomapLoadedLayerResult113c {
  const result: AutomapLoadedLayerResult113c = {
    layerNo: Math.trunc(layerNo),
    floors: [],
    walls: [],
    objects: [],
    extras: [],
    invalidatedEntries: 0,
    skippedObjectEntries: 0,
  }
  const targetLayer = Math.trunc(layerNo)
  if (
    !buf ||
    buf.byteLength < AUTOMAP_LAYER_OFFSET_TABLE_BYTES_113C ||
    targetLayer < 0 ||
    targetLayer >= AUTOMAP_LAYER_OFFSET_TABLE_COUNT_113C
  ) {
    return result
  }
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  let offset = view.getUint32(targetLayer * 4, true)
  const visitedOffsets = new Set<number>()
  let guard = 0
  const expectedMapType = currentMapType >>> 0
  const maxBaseFrames = frameCounts[0]
  let invalidatedEntries = 0
  let skippedObjectEntries = 0

  while (
    offset >= AUTOMAP_LAYER_OFFSET_TABLE_BYTES_113C &&
    offset + AUTOMAP_FILE_ENTRY_HEADER_BYTES_113C <= buf.byteLength &&
    guard < 1024
  ) {
    if (visitedOffsets.has(offset)) break
    visitedOffsets.add(offset)
    guard += 1
    // Exact D2Client.dll 0x6FB11F37..0x6FB11FE5 32-byte header layout
    const nextOffset = view.getUint32(offset + 0x00, true)
    const entryLayer = view.getUint32(offset + 0x04, true)
    const fSaved = view.getUint32(offset + 0x08, true)
    const entryMapType = view.getUint32(offset + 0x0c, true)
    const floorsBytes = view.getUint32(offset + 0x10, true)
    const wallsBytes = view.getUint32(offset + 0x14, true)
    const objectsBytes = view.getUint32(offset + 0x18, true)
    const extrasBytes = view.getUint32(offset + 0x1c, true)
    if (entryLayer !== targetLayer) {
      invalidatedEntries += 1
      break
    }
    const payloadStart = offset + AUTOMAP_FILE_ENTRY_HEADER_BYTES_113C
    const totalPayload = floorsBytes + wallsBytes + objectsBytes + extrasBytes
    if (
      floorsBytes % 6 !== 0 ||
      wallsBytes % 6 !== 0 ||
      objectsBytes % 6 !== 0 ||
      extrasBytes % 6 !== 0 ||
      payloadStart + totalPayload > buf.byteLength
    ) {
      invalidatedEntries += 1
      break
    }

    const readValidatedSection = (
      start: number,
      byteLen: number,
      maxFrames: number,
    ): AutomapPersistedCellRecord113c[] | null => {
      const count = byteLen / 6
      const staging: AutomapPersistedCellRecord113c[] = []
      for (let i = 0; i < count; i += 1) {
        const base = start + i * 6
        const cellNo = view.getInt16(base, true)
        if (cellNo < 0 || cellNo >= maxFrames) {
          return null
        }
        const xPixel = view.getInt16(base + 2, true)
        const yPixel = view.getInt16(base + 4, true)
        staging.push({ cellNo, xPixel, yPixel })
      }
      return staging
    }

    let cursor = payloadStart
    let entryFloors: AutomapPersistedCellRecord113c[] = []
    let entryWalls: AutomapPersistedCellRecord113c[] = []
    let entryObjects: AutomapPersistedCellRecord113c[] = []
    let entryExtras: AutomapPersistedCellRecord113c[] = []
    let entrySkippedObjects = false
    let entryInvalid = false

    if (floorsBytes > 0) {
      const parsed = readValidatedSection(cursor, floorsBytes, maxBaseFrames)
      if (!parsed) {
        entryInvalid = true
      } else {
        entryFloors = parsed
      }
      cursor += floorsBytes
    }
    if (!entryInvalid && wallsBytes > 0) {
      const parsed = readValidatedSection(cursor, wallsBytes, maxBaseFrames)
      if (!parsed) {
        entryInvalid = true
      } else {
        entryWalls = parsed
      }
      cursor += wallsBytes
    }
    if (!entryInvalid && objectsBytes > 0) {
      if (entryMapType !== expectedMapType) {
        entrySkippedObjects = true
      } else {
        const parsed = readValidatedSection(cursor, objectsBytes, maxBaseFrames)
        if (!parsed) {
          entryInvalid = true
        } else {
          entryObjects = parsed
        }
      }
      cursor += objectsBytes
    }
    if (!entryInvalid && extrasBytes > 0) {
      const extraLimit = fSaved >= 0 && fSaved <= 3 ? frameCounts[fSaved]! : 0
      const parsed = readValidatedSection(cursor, extrasBytes, extraLimit)
      if (!parsed) {
        entryInvalid = true
      } else {
        entryExtras = parsed
      }
    }

    if (entryInvalid) {
      invalidatedEntries += 1
      offset = nextOffset
      continue
    }
    if (entrySkippedObjects) {
      skippedObjectEntries += 1
    }
    for (let i = 0; i < entryFloors.length; i += 1) result.floors.push(entryFloors[i]!)
    for (let i = 0; i < entryWalls.length; i += 1) result.walls.push(entryWalls[i]!)
    for (let i = 0; i < entryObjects.length; i += 1) result.objects.push(entryObjects[i]!)
    for (let i = 0; i < entryExtras.length; i += 1) result.extras.push(entryExtras[i]!)
    offset = nextOffset
  }

  return {
    layerNo: result.layerNo,
    floors: result.floors,
    walls: result.walls,
    objects: result.objects,
    extras: result.extras,
    invalidatedEntries,
    skippedObjectEntries,
  }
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
  private fadeAct0 = 0
  private readonly d2rAtlases = new Map<string, { readonly raw: AtlasHandle; readonly logical: AtlasHandle; readonly source: CanvasImageSource }>()
  private readonly d2rAtlasPending = new Set<string>()
  private d2rAtlasRenderer: SpriteRenderer | null = null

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
  private spMapSession: {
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
  private lastDrawnLevel: MinimapLevel | null = null

  /** Manual pan offset X in screen pixels (active only when `!bMinimap`). */
  panX = 0

  /** Manual pan offset Y in screen pixels (active only when `!bMinimap`). */
  panY = 0

  /** `D2Client.dll 0x6FBCC240`: `0` = top-right, `1` = top-left in mini mode. */
  autoMapPos = 0

  /** `D2Client.dll 0x6FBD3470` / `0x6FBD3474`: cached mini-mode pos & portrait state for `ResetAutomapCenter(1)`. */
  private lastAutoMapPos = 0
  private lastPortraitNonTwo = 1

  /** Loaded WebGL atlas handles keyed by sheet name (`MaxiMap`, `MaxiMapS`, etc.). */
  private readonly atlases = new Map<AutomapSpriteKey, AtlasHandle>()

  /**
   * Per-layer spatial bucket index (`128x128` `(xPixel, yPixel)` cells) keyed by
   * the `readonly AutomapCell[]` array reference so `drawLayerCells` visits only
   * the ~150-400 cells intersecting the active viewport in O(1) without 2D canvas
   * software rasterization or `createImageBitmap` main-thread stalls (`#1319`).
   */
  private readonly spatialIndexByLayerArray = new WeakMap<
    readonly AutomapCell[],
    SpatialAutomapCellsIndex
  >()

  /** level key -> one byte per cell, non-zero meaning explored. */
  private readonly explored = new Map<string, Uint8Array>()

  /** layer key -> set of packed world tile coordinates `((worldTileY & 0xffff) << 16) | (worldTileX & 0xffff)`. */
  private readonly exploredWorldTilesByLayer = new Map<string, Set<number>>()

  /** level key -> set of revealed room keys (`"${roomX},${roomY}"`). */
  private readonly revealedRoomsByLevel = new Map<string, Set<string>>()

  /** level key -> last player sub-unit coordinates where `AUTOMAP_UpdateVisibility` triggered. */
  private readonly lastRevealSubPos = new Map<string, { x: number; y: number }>()

  /** level key -> last player cell coordinates where room/radius reveal ran. */
  private readonly lastRevealCellPos = new Map<string, { cellX: number; cellY: number }>()

  /** level keys whose preset town / full-reveal rooms have already been marked in `explored` and `revealedRoomsByLevel`. */
  private readonly preRevealedTownLevels = new Set<string>()

  /** Pre-allocated scratch draw options object reused across `drawLayerCells` and portal draws (`#813`). */
  private readonly scratchDrawOptions: {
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
  private lastLevelKey: string | null = null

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

  /**
   * Open a single-player `.map` / `.ma0..ma3` explored-automap persistence session (`D2Client.dll 0x6FB0F3E0`).
   */
  openSinglePlayerMapSession113c(
    charName: string,
    initSeed: number,
    mapType = 0,
    storage?: AutomapPersistenceStorage113c,
  ): { readonly slot: number; readonly header: AutomapMapIndexHeader113c; readonly deletedSlots: readonly number[] } | null {
    const backend =
      storage ??
      (typeof localStorage !== 'undefined' ? (localStorage as AutomapPersistenceStorage113c) : null)
    if (!backend) return null
    const safeName = charName.trim() || 'default'
    const seedU32 = initSeed >>> 0
    const mapTypeU32 = mapType >>> 0
    // Same-session act transition (`LoadAct` with identical character/seed/mapType/storage):
    // preserve `savedCellKeysByLayer` and `loadedLayers` so returning to a visited act never
    // duplicates `.maN` cells.
    if (
      this.spMapSession &&
      this.spMapSession.charName === safeName &&
      this.spMapSession.initSeed === seedU32 &&
      this.spMapSession.mapType === mapTypeU32 &&
      this.spMapSession.storage === backend
    ) {
      return {
        slot: this.spMapSession.slot,
        header: this.spMapSession.header,
        deletedSlots: [],
      }
    }
    if (this.spMapSession) {
      this.closeSinglePlayerMapSession113c()
    } else {
      this.lastDrawnLevel = null
      this.lastLevelKey = null
    }
    const opened = openAutomapSeedSlot113c(backend, safeName, seedU32)
    this.spMapSession = {
      charName: safeName,
      initSeed: seedU32,
      mapType: mapTypeU32,
      slot: opened.slot,
      header: opened.header,
      storage: backend,
      loadedLayers: new Set<number>(),
      savedCellKeysByLayer: new Map<number, Set<string>>(),
    }
    return opened
  }

  /** Close the active single-player automap persistence session, flushing the last drawn layer first. */
  closeSinglePlayerMapSession113c(): void {
    if (this.spMapSession && this.lastDrawnLevel) {
      this.saveCurrentLayerToMapFile113c(this.lastDrawnLevel)
    }
    this.spMapSession = null
    this.lastDrawnLevel = null
    this.lastLevelKey = null
  }

  private resolveLayerNo113c(level: MinimapLevel, explicitLayerNo?: number): number {
    if (explicitLayerNo !== undefined) return Math.trunc(explicitLayerNo)
    if (level.automapLayerId !== undefined) return Math.trunc(level.automapLayerId)
    if (level.levelId !== undefined && level.levelId > 0) {
      return resolveAutomapLayerId113c(level.levelId)
    }
    return 0
  }

  private getSavedCellKeysForLayer(layerNo: number): Set<string> | null {
    const sess = this.spMapSession
    if (!sess) return null
    let set = sess.savedCellKeysByLayer.get(layerNo)
    if (!set) {
      set = new Set<string>()
      sess.savedCellKeysByLayer.set(layerNo, set)
    }
    return set
  }

  private static makeSavedCellKey(
    section: 0 | 1 | 2 | 3,
    cellNo: number,
    xPixel: number,
    yPixel: number,
  ): string {
    return `${section}:${cellNo & 0xffff}:${xPixel & 0xffff}:${yPixel & 0xffff}`
  }

  /**
   * Serialize newly explored (`fSaved == 0`) cells of `level` into the active character's `.ma0..ma3`
   * cache (`D2Client.dll 0x6FB11140` / `0x6FB0F36F`), marking written cells saved so repeated saves
   * write only newly explored deltas with zero duplicate growth.
   */
  saveCurrentLayerToMapFile113c(level: MinimapLevel, explicitLayerNo?: number): boolean {
    const sess = this.spMapSession
    if (!sess) return false
    const layerNo = this.resolveLayerNo113c(level, explicitLayerNo)
    if (layerNo < 0 || layerNo >= AUTOMAP_LAYER_OFFSET_TABLE_COUNT_113C) return false
    const savedSet = this.getSavedCellKeysForLayer(layerNo)!
    const seen = this.seenFor(level)
    const worldSet =
      level.layerKey !== undefined ? this.exploredWorldTilesByLayer.get(level.layerKey) : undefined
    const pendingSavedKeys: string[] = []
    const collect = (section: 0 | 1 | 2 | 3, cells: readonly AutomapCell[]): AutomapPersistedCellRecord113c[] => {
      const out: AutomapPersistedCellRecord113c[] = []
      for (let i = 0; i < cells.length; i += 1) {
        const c = cells[i]!
        if (this.isAutomapCellRevealed(level, seen, c, worldSet)) {
          const key = Minimap.makeSavedCellKey(section, c.cellNo, c.xPixel, c.yPixel)
          if (savedSet.has(key)) continue
          savedSet.add(key)
          pendingSavedKeys.push(key)
          out.push({ cellNo: c.cellNo, xPixel: c.xPixel, yPixel: c.yPixel })
        }
      }
      return out
    }
    const floors = collect(0, level.automap.floors)
    const walls = collect(1, level.automap.walls)
    const objects = collect(2, level.automap.objects)
    const extras = collect(3, level.automap.extras)
    if (floors.length + walls.length + objects.length + extras.length === 0) return false
    const fSaved = level.automap.extras[0]?.fSaved ?? (level.levelId === 40 ? 1 : level.levelId === 103 ? 2 : level.levelId === 109 ? 3 : 0)
    const slotKey = `d2_automap_file:${sess.charName}.ma${sess.slot}`
    const prevRaw = sess.storage.getItem(slotKey)
    const prevBytes = prevRaw ? decodeBytesBase64(prevRaw) : null
    const nextBytes = saveAutomapLayerToBuffer113c(prevBytes, {
      layerNo,
      fSaved,
      mapType: sess.mapType,
      floors,
      walls,
      objects,
      extras,
    })
    try {
      sess.storage.setItem(slotKey, encodeBytesBase64(nextBytes))
    } catch {
      // Storage failure: roll back newly marked keys so a later save can retry.
      for (let i = 0; i < pendingSavedKeys.length; i += 1) {
        savedSet.delete(pendingSavedKeys[i]!)
      }
      return false
    }
    return true
  }

  /**
   * Reload and validate explored cells for `level` from `.ma0..ma3` (`D2Client.dll 0x6FB11E70`),
   * marking restored tile coordinates in `explored` / `exploredWorldTilesByLayer` and flagging
   * loaded cells as saved (`fSaved = 1`, `0x6FB12086`).
   */
  loadLayerFromMapFile113c(
    level: MinimapLevel,
    explicitLayerNo?: number,
    frameCounts?: readonly [number, number, number, number],
  ): AutomapLoadedLayerResult113c | null {
    const sess = this.spMapSession
    if (!sess) return null
    const layerNo = this.resolveLayerNo113c(level, explicitLayerNo)
    const savedSet = this.getSavedCellKeysForLayer(layerNo)
    const slotKey = `d2_automap_file:${sess.charName}.ma${sess.slot}`
    const raw = sess.storage.getItem(slotKey)
    const bytes = raw ? decodeBytesBase64(raw) : null
    const loaded = loadAutomapLayerFromBuffer113c(bytes, layerNo, sess.mapType, frameCounts)
    const seen = this.seenFor(level)
    const tileOriginX = level.tileOriginX ?? 0
    const tileOriginY = level.tileOriginY ?? 0
    const worldSet =
      level.layerKey !== undefined ? this.getWorldExploredSet(level.layerKey) : null
    const markSection = (section: 0 | 1 | 2 | 3, cells: readonly AutomapPersistedCellRecord113c[]): void => {
      for (let i = 0; i < cells.length; i += 1) {
        const c = cells[i]!
        savedSet?.add(Minimap.makeSavedCellKey(section, c.cellNo, c.xPixel, c.yPixel))
        const { cellX, cellY } = automapPixelToCellCoords(c.xPixel, c.yPixel)
        const localX = cellX - tileOriginX
        const localY = cellY - tileOriginY
        if (localX >= 0 && localX < level.cellsX && localY >= 0 && localY < level.cellsY) {
          seen[localY * level.cellsX + localX] = 1
        }
        if (worldSet !== null) {
          worldSet.add(this.packWorldCell(cellX, cellY))
        }
      }
    }
    markSection(0, loaded.floors)
    markSection(1, loaded.walls)
    markSection(2, loaded.objects)
    markSection(3, loaded.extras)
    sess.loadedLayers.add(layerNo)
    return loaded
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

  /**
   * Loads baked automap PNG sprite sheets (`AUTOMAP_UI_MANIFEST`) into the `SpriteRenderer`.
   * Per `D2Client.dll 0x6FB0FB50` (`LoadDC6Sprites`), slot 3 (`ExTnMap`/`ExTnMapS`) is gated on `expansion`.
   */
  async loadAtlases(
    renderer: SpriteRenderer,
    baseUrl = '',
    expansion: boolean = this.expansion,
  ): Promise<number> {
    this.expansion = expansion
    const entries = (
      Object.entries(AUTOMAP_UI_MANIFEST.atlases) as [
        AutomapSpriteKey,
        AutomapSpriteAtlasMeta,
      ][]
    ).filter(([sheetName]) => expansion || (sheetName !== 'ExTnMap' && sheetName !== 'ExTnMapS'))
    let loadedCount = 0

    await Promise.all(
      entries.map(async ([sheetName, meta]) => {
        const url =
          baseUrl && (!meta.image.startsWith('/') || baseUrl.startsWith('http') || baseUrl.startsWith('/'))
            ? `${baseUrl.replace(/\/+$/, '')}/${meta.image.replace(/^\/+/, '')}`
            : meta.image
        try {
          const res = await fetch(url)
          if (!res.ok) {
            const err = new Error(
              `Failed to load automap atlas ${sheetName} from ${url}: status ${res.status}`,
            )
            reportMissingArt('automap', sheetName, err.message)
            throw err
          }
          const blob = await res.blob()
          const bitmap = await createImageBitmap(blob, {
            premultiplyAlpha: 'none',
            colorSpaceConversion: 'none',
          })
          const handle = renderer.addAtlas(bitmap, meta.atlasWidth, meta.atlasHeight)
          bitmap.close()
          this.atlases.set(sheetName, handle)
          loadedCount += 1
        } catch (err) {
          reportMissingArt('automap', sheetName, String(err))
          throw err
        }
      }),
    )

    return loadedCount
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

  private packWorldCell(worldCellX: number, worldCellY: number): number {
    return (((worldCellY & 0xffff) << 16) | (worldCellX & 0xffff)) >>> 0
  }

  private getWorldExploredSet(layerKey: string): Set<number> {
    let set = this.exploredWorldTilesByLayer.get(layerKey)
    if (!set) {
      set = new Set<number>()
      this.exploredWorldTilesByLayer.set(layerKey, set)
    }
    return set
  }

  /**
   * Returns whether a specific cell `(cellX, cellY)` in `level` has been revealed.
   */
  isCellExplored(level: MinimapLevel, cellX: number, cellY: number): boolean {
    if (cellX >= 0 && cellY >= 0 && cellX < level.cellsX && cellY < level.cellsY) {
      const seen = this.seenFor(level)
      if (seen[cellY * level.cellsX + cellX] !== 0) return true
    }
    if (level.layerKey !== undefined) {
      const worldSet = this.exploredWorldTilesByLayer.get(level.layerKey)
      if (worldSet !== undefined && worldSet.size > 0) {
        const tileOriginX = level.tileOriginX ?? 0
        const tileOriginY = level.tileOriginY ?? 0
        return worldSet.has(this.packWorldCell(tileOriginX + cellX, tileOriginY + cellY))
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
  reveal(
    level: MinimapLevel,
    cellX: number,
    cellY: number,
    playerWorldX?: number,
    playerWorldY?: number,
    force = false,
  ): boolean {
    // D2Client.dll 0x6FB12AF0..0x6FB12B05 (`[0x6FBCC204]`): decrement post-warp delay counter & skip while > 0.
    if (!force && this.revealDelayCounter > 0) {
      this.revealDelayCounter -= 1
      return false
    }

    const subX = playerWorldX !== undefined ? Math.trunc(playerWorldX) : Math.trunc(cellX * 80)
    const subY = playerWorldY !== undefined ? Math.trunc(playerWorldY) : Math.trunc(cellY * 80)

    const lastPos = this.lastRevealSubPos.get(level.key)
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
      this.lastRevealSubPos.set(level.key, { x: subX, y: subY })
    }

    const seen = this.seenFor(level)
    let roomSet = this.revealedRoomsByLevel.get(level.key)
    if (!roomSet) {
      roomSet = new Set<string>()
      this.revealedRoomsByLevel.set(level.key, roomSet)
    }

    const roomX = Math.floor(cellX / ROOM_SIZE_CELLS)
    const roomY = Math.floor(cellY / ROOM_SIZE_CELLS)
    const maxRoomX = Math.max(0, Math.ceil(level.cellsX / ROOM_SIZE_CELLS) - 1)
    const maxRoomY = Math.max(0, Math.ceil(level.cellsY / ROOM_SIZE_CELLS) - 1)
    const tileOriginX = level.tileOriginX ?? 0
    const tileOriginY = level.tileOriginY ?? 0
    const worldSet =
      level.layerKey !== undefined ? this.getWorldExploredSet(level.layerKey) : null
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
      if (!this.preRevealedTownLevels.has(level.key)) {
        seen.fill(1)
        for (let ry = 0; ry <= maxRoomY; ry += 1) {
          for (let rx = 0; rx <= maxRoomX; rx += 1) {
            roomSet.add(`${rx},${ry}`)
          }
        }
        if (worldSet !== null) {
          for (let y = 0; y < level.cellsY; y += 1) {
            for (let x = 0; x < level.cellsX; x += 1) {
              worldSet.add(this.packWorldCell(tileOriginX + x, tileOriginY + y))
            }
          }
        }
        this.preRevealedTownLevels.add(level.key)
      }
      if (worldSet !== null) {
        const prevCell = this.lastRevealCellPos.get(level.key)
        if (prevCell === undefined || prevCell.cellX !== cellX || prevCell.cellY !== cellY) {
          if (prevCell !== undefined) {
            prevCell.cellX = cellX
            prevCell.cellY = cellY
          } else {
            this.lastRevealCellPos.set(level.key, { cellX, cellY })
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
                  worldSet.add(this.packWorldCell(tileOriginX + x, tileOriginY + y))
                }
              }
            }
          }
        }
      }
      this.lastRenderStats.revealedRooms = roomSet.size
      return true
    }

    const prevCell = this.lastRevealCellPos.get(level.key)
    if (!force && prevCell !== undefined && prevCell.cellX === cellX && prevCell.cellY === cellY && !level.seenTiles) {
      this.lastRenderStats.revealedRooms = roomSet.size
      return true
    }
    if (prevCell !== undefined) {
      prevCell.cellX = cellX
      prevCell.cellY = cellY
    } else {
      this.lastRevealCellPos.set(level.key, { cellX, cellY })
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
                worldSet.add(this.packWorldCell(tileOriginX + x, tileOriginY + y))
              }
            }
          }
        }
        this.lastRenderStats.revealedRooms = roomSet.size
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
              worldSet.add(this.packWorldCell(tileOriginX + x, tileOriginY + y))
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
            worldSet.add(this.packWorldCell(tileOriginX + x, tileOriginY + y))
          }
        }
      }
    }

    this.lastRenderStats.revealedRooms = roomSet.size
    return true
  }

  /**
   * Immediately reveals all cells and rooms for `level` without requiring movement or level change (#789).
   */
  revealAllCurrentLevel(level: MinimapLevel): void {
    const seen = this.seenFor(level)
    let roomSet = this.revealedRoomsByLevel.get(level.key)
    if (!roomSet) {
      roomSet = new Set<string>()
      this.revealedRoomsByLevel.set(level.key, roomSet)
    }
    if (!this.preRevealedTownLevels.has(level.key)) {
      seen.fill(1)
      const maxRoomX = Math.max(0, Math.ceil(level.cellsX / ROOM_SIZE_CELLS) - 1)
      const maxRoomY = Math.max(0, Math.ceil(level.cellsY / ROOM_SIZE_CELLS) - 1)
      for (let ry = 0; ry <= maxRoomY; ry += 1) {
        for (let rx = 0; rx <= maxRoomX; rx += 1) {
          roomSet.add(`${rx},${ry}`)
        }
      }
      if (level.layerKey !== undefined) {
        const worldSet = this.getWorldExploredSet(level.layerKey)
        const tileOriginX = level.tileOriginX ?? 0
        const tileOriginY = level.tileOriginY ?? 0
        for (let y = 0; y < level.cellsY; y += 1) {
          for (let x = 0; x < level.cellsX; x += 1) {
            worldSet.add(this.packWorldCell(tileOriginX + x, tileOriginY + y))
          }
        }
      }
      this.preRevealedTownLevels.add(level.key)
    }
    this.lastRenderStats.revealedRooms = roomSet.size
  }

  /**
   * How much of a level has been seen (`0..1`).
   */
  exploredFraction(level: MinimapLevel): number {
    const seen = this.seenFor(level)
    let count = 0
    for (const value of seen) count += value
    return seen.length === 0 ? 0 : count / seen.length
  }

  /**
   * Draws the authentic 1.13c Isometric Sprite Automap or Corner Minimap.
   *
   * Call between `renderer.begin` and `renderer.flush`.
   * Applies hardware WebGL scissor clipping (`gl.SCISSOR_TEST`) for the active viewport,
   * renders the 4 isometric sprite layers in strict order (`floors -> walls -> objects -> extras`),
   * renders dynamic town portals (0x218 crosshairs, `0x6fb114b9` / `0x6fb11b2a`), and draws the
   * 12-segment closed directional crosshair polygons (`0x6fb107f0`).
   */
  draw(
    renderer: SpriteRenderer,
    level: MinimapLevel,
    playerCellX: number,
    playerCellY: number,
    view: { readonly x: number; readonly y: number; readonly zoom: number },
    viewport: { readonly width: number; readonly height: number },
    options?: MinimapDrawOptions,
  ): void {
    const panKey = level.layerKey ?? level.key
    if (this.lastLevelKey !== null && this.lastLevelKey !== panKey) {
      if (this.spMapSession && this.lastDrawnLevel) {
        this.saveCurrentLayerToMapFile113c(this.lastDrawnLevel)
      }
      this.resetPan()
    }
    if (this.spMapSession) {
      const layerNo = this.resolveLayerNo113c(level)
      if (!this.spMapSession.loadedLayers.has(layerNo)) {
        this.loadLayerFromMapFile113c(level, layerNo)
      }
    }
    this.lastLevelKey = panKey
    this.lastDrawnLevel = level

    const screenW = Math.max(1, Math.trunc(viewport.width))
    const screenH = Math.max(1, Math.trunc(viewport.height))
    const effAutoMapPos = options?.autoMapPos ?? this.autoMapPos
    const effPortraitState = options?.portraitState ?? 0
    const portraitNonTwo = effPortraitState !== 2 ? 1 : 0
    // D2Client.dll 0x6FB0F9F0..0x6FB0FA3B: changing AutoMapPos or portrait state in mini mode resets automap center.
    if (this.bMinimap && (portraitNonTwo !== this.lastPortraitNonTwo || effAutoMapPos !== this.lastAutoMapPos)) {
      this.lastPortraitNonTwo = portraitNonTwo
      this.lastAutoMapPos = effAutoMapPos
      this.resetPan()
    }
    const vp = computeAutomapViewport(
      screenW,
      screenH,
      this.bMinimap,
      options?.leftPanelOpen ?? false,
      options?.rightPanelOpen ?? false,
      this.panX,
      this.panY,
      effAutoMapPos,
      effPortraitState,
    )

    const automapLayer = level.automap
    if (!automapLayer) {
      throw new Error(
        `[Minimap] Missing authentic automap layer data for level ${String(level.levelId ?? level.key)}`,
      )
    }
    this.lastRenderStats.mode = this.mode
    this.lastRenderStats.bMinimap = this.bMinimap
    this.lastRenderStats.divisor = vp.divisor
    this.lastRenderStats.fadeState = this.fadeState
    this.lastRenderStats.fadeAlpha = this.fadeAlpha
    this.lastRenderStats.showParty = this.showParty
    this.lastRenderStats.showNames = this.showNames
    this.lastRenderStats.panX = this.panX
    this.lastRenderStats.panY = this.panY
    this.lastRenderStats.viewport = vp
    this.lastRenderStats.cellCounts.floors = automapLayer.floors.length
    this.lastRenderStats.cellCounts.walls = automapLayer.walls.length
    this.lastRenderStats.cellCounts.objects = automapLayer.objects.length
    this.lastRenderStats.cellCounts.extras = automapLayer.extras.length
    this.lastRenderStats.cellCounts.total =
      automapLayer.floors.length +
      automapLayer.walls.length +
      automapLayer.objects.length +
      automapLayer.extras.length
    this.lastRenderStats.spritesDrawn.floors = 0
    this.lastRenderStats.spritesDrawn.walls = 0
    this.lastRenderStats.spritesDrawn.objects = 0
    this.lastRenderStats.spritesDrawn.extras = 0
    this.lastRenderStats.spritesDrawn.portals = 0
    this.lastRenderStats.spritesDrawn.shrines = 0
    this.lastRenderStats.spritesDrawn.waypoints = 0
    this.lastRenderStats.spritesDrawn.total = 0
    this.lastRenderStats.crosshairsDrawn.player = 0
    this.lastRenderStats.crosshairsDrawn.party = 0
    this.lastRenderStats.crosshairsDrawn.npcs = 0
    this.lastRenderStats.crosshairsDrawn.mercenaries = 0
    this.lastRenderStats.crosshairsDrawn.bosses = 0
    this.lastRenderStats.crosshairsDrawn.monsters = 0
    this.lastRenderStats.crosshairsDrawn.portals = 0
    this.lastRenderStats.crosshairsDrawn.total = 0
    this.lastRenderStats.revealedRooms = this.revealedRoomCount(level.key)
    this.lastRenderStats.warpLabels = []
    this.lastRenderStats.entityLabels = []
    this.lastRenderStats.hudText = null

    if (!this.visible) return

    const seen = this.seenFor(level)
    const originX = level.originX ?? 0
    const originY = level.originY ?? 0
    const playerClientX =
      options?.playerWorldX !== undefined
        ? Math.round(options.playerWorldX - originX)
        : Math.round((playerCellX - playerCellY) * 80)
    const playerClientY =
      options?.playerWorldY !== undefined
        ? Math.round(options.playerWorldY - originY)
        : Math.round((playerCellX + playerCellY) * 40)

    const anchorX =
      !vp.bMinimap && options?.playerScreenX !== undefined && Number.isFinite(options.playerScreenX)
        ? Math.round(options.playerScreenX)
        : vp.centerX
    const anchorY =
      !vp.bMinimap && options?.playerScreenY !== undefined && Number.isFinite(options.playerScreenY)
        ? Math.round(options.playerScreenY)
        : vp.centerY
    if (anchorX !== vp.centerX || anchorY !== vp.centerY) {
      this.lastRenderStats.viewport = { ...vp, centerX: anchorX, centerY: anchorY }
    }
    // Floor tile diamonds sit at screenY - 4 in MaxiMap (16x32, divisor=10) and screenY - 2 in MaxiMapS
    // (8x16, divisor=20), whereas player/entity markers subtract 8 (with +5 visual offset in corner minimap).
    // Bias offsetY so both the feet tile diamond and player crosshair align with (anchorX, anchorY).
    const crosshairTileBiasY = vp.bMinimap ? 4 : 8
    const offsetX = Math.trunc(playerClientX / vp.divisor) - anchorX + vp.effectivePanX
    const offsetY = Math.trunc(playerClientY / vp.divisor) - (anchorY + crosshairTileBiasY) + vp.effectivePanY

    const zoom = view.zoom > 0 ? view.zoom : 1
    const invZoom = 1 / zoom
    const halfScreenW = screenW / 2
    const halfScreenH = screenH / 2
    const toWorldX = (sx: number): number => view.x + (sx - halfScreenW) * invZoom
    const toWorldY = (sy: number): number => view.y + (sy - halfScreenH) * invZoom

    // Enable hardware WebGL scissor clipping for the automap viewport (`0x6fb102a0`)
    const gl = (renderer as unknown as { gl?: WebGL2RenderingContext | null }).gl
    if (gl && typeof gl.enable === 'function' && typeof gl.scissor === 'function') {
      renderer.flush()
      gl.enable(gl.SCISSOR_TEST)
      const pixelScale = renderer.pixelScale ?? 1
      const scissorX = Math.max(0, Math.round(vp.vpX * pixelScale))
      const scissorY = Math.max(0, Math.round((screenH - (vp.vpY + vp.vpH)) * pixelScale))
      const scissorW = Math.max(1, Math.round(vp.vpW * pixelScale))
      const scissorH = Math.max(1, Math.round(vp.vpH * pixelScale))
      gl.scissor(scissorX, scissorY, scissorW, scissorH)
    }

    this.fadeAct0 = DRLG_GetActNoFromLevelId(options?.levelId ?? level.levelId ?? 0)
    const isDistanceFade = !this.bMinimap && this.fadeState === 1
    const uniformTint = automapFadeTint(this.fadeAlpha)
    const divisor = this.bMinimap ? 20 : 10
    const halfAnchorX = this.bMinimap ? 4 : 8
    const vpRight = vp.vpX + vp.vpW
    const vpBottom = vp.vpY + vp.vpH
    const drawOptions = this.scratchDrawOptions
    // Precompute active viewport bounds in `(xPixel, yPixel)` space (with 96px sprite margin)
    // so spatial buckets outside the viewport are culled in O(1) (`#1319`).
    const minVisXPixel = Math.floor(((vp.vpX + offsetX - 96) * divisor) / 10)
    const maxVisXPixel = Math.ceil(((vpRight + offsetX + 96) * divisor) / 10)
    const minVisYPixel = Math.floor(((vp.vpY + offsetY - 96) * divisor) / 10)
    const maxVisYPixel = Math.ceil(((vpBottom + offsetY + 96) * divisor) / 10)
    const minVisBx = minVisXPixel >> AUTOMAP_SPATIAL_BUCKET_SHIFT
    const maxVisBx = maxVisXPixel >> AUTOMAP_SPATIAL_BUCKET_SHIFT
    const minVisBy = minVisYPixel >> AUTOMAP_SPATIAL_BUCKET_SHIFT
    const maxVisBy = maxVisYPixel >> AUTOMAP_SPATIAL_BUCKET_SHIFT
    const worldSet =
      level.layerKey !== undefined ? this.exploredWorldTilesByLayer.get(level.layerKey) : undefined
    const sheetMetasBySlot: readonly (AutomapSpriteAtlasMeta | undefined)[] = [
      AUTOMAP_UI_MANIFEST.atlases[resolveAutomapSheetName(0, this.bMinimap, undefined, this.expansion)],
      AUTOMAP_UI_MANIFEST.atlases[resolveAutomapSheetName(1, this.bMinimap, undefined, this.expansion)],
      AUTOMAP_UI_MANIFEST.atlases[resolveAutomapSheetName(2, this.bMinimap, undefined, this.expansion)],
      this.expansion
        ? AUTOMAP_UI_MANIFEST.atlases[resolveAutomapSheetName(3, this.bMinimap, undefined, true)]
        : undefined,
    ]
    const atlasHandlesBySlot: readonly (AtlasHandle | null)[] = [
      this.resolveAtlasHandle(renderer, resolveAutomapSheetName(0, this.bMinimap, undefined, this.expansion), sheetMetasBySlot[0]),
      this.resolveAtlasHandle(renderer, resolveAutomapSheetName(1, this.bMinimap, undefined, this.expansion), sheetMetasBySlot[1]),
      this.resolveAtlasHandle(renderer, resolveAutomapSheetName(2, this.bMinimap, undefined, this.expansion), sheetMetasBySlot[2]),
      this.expansion
        ? this.resolveAtlasHandle(renderer, resolveAutomapSheetName(3, this.bMinimap, undefined, true), sheetMetasBySlot[3])
        : null,
    ]

    const drawSingleCell = (
      cell: AutomapCell,
      layerKey: 'floors' | 'walls' | 'objects' | 'extras',
      ignoreFogOfWar: boolean,
    ): void => {
      const slot = Math.max(0, Math.min(3, Math.trunc(cell.fSaved ?? 0)))
      const sheetMeta = sheetMetasBySlot[slot]
      const atlasHandle = atlasHandlesBySlot[slot]
      if (!sheetMeta || !atlasHandle) return
      if (cell.cellNo < 0 || cell.cellNo >= sheetMeta.frames.length) return
      const frame = sheetMeta.frames[cell.cellNo]
      if (!frame || frame.width <= 0 || frame.height <= 0) return

      const screenX = Math.trunc((cell.xPixel * 10) / divisor) - offsetX
      const screenY = Math.trunc((cell.yPixel * 10) / divisor) - offsetY
      const drawLeft = screenX + frame.offsetX - halfAnchorX
      const drawTop = screenY - frame.height + frame.offsetY
      // Frustum cull against active viewport `[vpX, vpY, vpX + vpW, vpY + vpH]` before reveal lookup
      if (
        drawLeft + frame.width < vp.vpX ||
        drawLeft > vpRight ||
        drawTop + frame.height < vp.vpY ||
        drawTop > vpBottom
      ) {
        return
      }
      if ((!ignoreFogOfWar || cell.preRevealed === false) && !this.isAutomapCellRevealed(level, seen, cell, worldSet)) {
        return
      }

      let tint = uniformTint
      if (isDistanceFade) {
        const alpha = this.getCellFadeAlpha(
          screenX,
          screenY,
          anchorX,
          anchorY,
          this.bMinimap,
        )
        tint = automapFadeTint(alpha)
      }

      drawOptions.atlas = atlasHandle
      drawOptions.width = frame.width * invZoom
      drawOptions.height = frame.height * invZoom
      drawOptions.tint = tint
      renderer.draw(
        frame,
        toWorldX(drawLeft),
        toWorldY(drawTop),
        drawOptions,
      )
      this.lastRenderStats.spritesDrawn[layerKey] += 1
      this.lastRenderStats.spritesDrawn.total += 1
    }

    const drawLayerCells = (
      cells: readonly AutomapCell[],
      layerKey: 'floors' | 'walls' | 'objects' | 'extras',
      ignoreFogOfWar: boolean,
    ): void => {
      if (cells.length === 0) return
      if (cells.length <= 256) {
        for (let i = 0; i < cells.length; i += 1) {
          drawSingleCell(cells[i]!, layerKey, ignoreFogOfWar)
        }
        return
      }
      const spatialIndex = this.getOrBuildSpatialIndex(cells)
      const startBy = Math.max(spatialIndex.minBy, minVisBy)
      const endBy = Math.min(spatialIndex.maxBy, maxVisBy)
      const startBx = Math.max(spatialIndex.minBx, minVisBx)
      const endBx = Math.min(spatialIndex.maxBx, maxVisBx)
      for (let by = startBy; by <= endBy; by += 1) {
        const byPrefix = (by & 0xffff) << 16
        for (let bx = startBx; bx <= endBx; bx += 1) {
          const bucketKey = (byPrefix | (bx & 0xffff)) >>> 0
          const bucket = spatialIndex.buckets.get(bucketKey)
          if (bucket === undefined) continue
          for (let i = 0; i < bucket.length; i += 1) {
            drawSingleCell(bucket[i]!, layerKey, ignoreFogOfWar)
          }
        }
      }
    }

    // Strict 1.13c 4-layer draw order (`0x6fb10489`):
    if (automapLayer) {
      // 1. Layer 0 (`floors`)
      drawLayerCells(automapLayer.floors, 'floors', false)
      // 2. Layer 1 (`walls`)
      drawLayerCells(automapLayer.walls, 'walls', false)
      // 3. Layer 2 (`objects`)
      drawLayerCells(automapLayer.objects, 'objects', false)
      // 4. Layer 3 (`extras` — pre-revealed town entrances/crosses + revealed warps/waypoints/shrines)
      drawLayerCells(automapLayer.extras, 'extras', true)
    }

    // 5. Dynamic active Town Portals (`D2Client.dll` `0x6fb11490` object branch `0x6fb114b9..0x6fb1154c`
    //    + `0x6fb119e0` object branch `0x6fb11aca..0x6fb11b33`): in 1.13c class `59` / `60` objects are NOT drawn
    //    with a `MaxiMap` cell; they get the same 12-segment crosshair as units (`0x6fb0f1c0`) in the
    //    portal palette colour `0x6FBCC218` = `RGB(244, 244, 0)`. Class `60` is skipped in levels
    //    `111`, `112`, `117`, `125..127` (`0x6fb114f2..0x6fb11522`).
    const maxiSheetName = resolveAutomapSheetName(0, this.bMinimap)
    const maxiMeta = AUTOMAP_UI_MANIFEST.atlases[maxiSheetName]
    const maxiAtlas = this.resolveAtlasHandle(renderer, maxiSheetName, maxiMeta)
    const effectiveLevelId = options?.levelId ?? level.levelId ?? 0
    if (options?.portals) {
      for (const portal of options.portals) {
        if (portal.active === false) continue
        if (
          portal.kind === 'red' &&
          (effectiveLevelId === 111 ||
            effectiveLevelId === 112 ||
            effectiveLevelId === 117 ||
            (effectiveLevelId >= 125 && effectiveLevelId <= 127))
        ) {
          continue
        }
        const pClientX = Math.round(portal.x - originX)
        const pClientY = Math.round(portal.y - originY)
        const px = Math.trunc(pClientX / vp.divisor) - offsetX
        const py = Math.trunc(pClientY / vp.divisor) - offsetY - 8
        if (px < vp.vpX || px > vpRight || py < vp.vpY || py > vpBottom) {
          continue
        }
        // Port QoL marker: a miniature of the portal's own sprite, standing on the unit point. The original
        // (`0x6fb11b2a`) draws the 0x218 crosshair here; that is kept for portals whose sprite is not loaded.
        let labelY = py - 10
        const iconFrame = portal.iconFrame
        if (portal.iconAtlas && iconFrame && iconFrame.width > 0 && iconFrame.height > 0) {
          const iconH = this.bMinimap ? AUTOMAP_PORTAL_ICON_HEIGHT_MINI : AUTOMAP_PORTAL_ICON_HEIGHT_FULL
          const iconW = Math.max(4, Math.round((iconFrame.width * iconH) / iconFrame.height))
          const iconLeft = px - Math.round(iconW / 2)
          const iconTop = py + 4 - iconH
          drawOptions.atlas = portal.iconAtlas
          drawOptions.width = iconW * invZoom
          drawOptions.height = iconH * invZoom
          drawOptions.tint = portal.kind === 'red' ? AUTOMAP_PORTAL_ICON_TINT_RED : AUTOMAP_PORTAL_ICON_TINT_BLUE
          drawOptions.blendMode = 'additive'
          renderer.draw(iconFrame, toWorldX(iconLeft), toWorldY(iconTop), drawOptions)
          drawOptions.blendMode = 'normal'
          this.lastRenderStats.spritesDrawn.portals += 1
          this.lastRenderStats.spritesDrawn.total += 1
          labelY = iconTop - 4
        } else {
          this.drawCrosshairPolygon(
            renderer,
            px,
            py,
            this.bMinimap,
            AUTOMAP_CROSSHAIR_COLORS.portal,
            toWorldX,
            toWorldY,
            zoom,
          )
          this.lastRenderStats.crosshairsDrawn.portals += 1
          this.lastRenderStats.crosshairsDrawn.total += 1
        }
        if (portal.label) {
          this.lastRenderStats.warpLabels.push({
            text: portal.label,
            x: px,
            y: labelY,
            color: 'blue',
            kind: 'portal',
          })
        }
      }
    }

    // 5a. Top-layer enlarged (2x) & highlighted Waypoint icon (`MaxiMap` / `MaxiMapS` frame 307)
    if (options?.highlightWaypoints && maxiMeta && maxiAtlas) {
      const wpFrame = maxiMeta.frames[307]
      if (wpFrame && wpFrame.width > 0 && wpFrame.height > 0) {
        const scaledW = wpFrame.width * AUTOMAP_WAYPOINT_HIGHLIGHT_SCALE
        const scaledH = wpFrame.height * AUTOMAP_WAYPOINT_HIGHLIGHT_SCALE
        const shiftLeft = wpFrame.width * (AUTOMAP_WAYPOINT_HIGHLIGHT_SCALE - 1) * 0.5
        const shiftTop = wpFrame.height * (AUTOMAP_WAYPOINT_HIGHLIGHT_SCALE - 1) * 0.75

        const drawHighlightedWaypointAt = (xPixel: number, yPixel: number): void => {
          const screenX = Math.trunc((xPixel * 10) / divisor) - offsetX
          const screenY = Math.trunc((yPixel * 10) / divisor) - offsetY
          const drawLeft = screenX + wpFrame.offsetX - halfAnchorX
          const drawTop = screenY - wpFrame.height + wpFrame.offsetY
          const scaledLeft = drawLeft - shiftLeft
          const scaledTop = drawTop - shiftTop
          if (
            scaledLeft + scaledW < vp.vpX ||
            scaledLeft > vpRight ||
            scaledTop + scaledH < vp.vpY ||
            scaledTop > vpBottom
          ) {
            return
          }
          const alpha = isDistanceFade
            ? this.getCellFadeAlpha(screenX, screenY, anchorX, anchorY, this.bMinimap)
            : uniformTint[3]
          drawOptions.atlas = maxiAtlas
          drawOptions.width = scaledW * invZoom
          drawOptions.height = scaledH * invZoom
          drawOptions.tint = [
            AUTOMAP_WAYPOINT_HIGHLIGHT_TINT[0],
            AUTOMAP_WAYPOINT_HIGHLIGHT_TINT[1],
            AUTOMAP_WAYPOINT_HIGHLIGHT_TINT[2],
            alpha,
          ]
          renderer.draw(
            wpFrame,
            toWorldX(scaledLeft),
            toWorldY(scaledTop),
            drawOptions,
          )
          this.lastRenderStats.spritesDrawn.waypoints += 1
          this.lastRenderStats.spritesDrawn.total += 1
        }

        const floorsWaypointCells = this.getOrBuildSpatialIndex(automapLayer.floors).waypointCells307Or618
        for (let i = 0; i < floorsWaypointCells.length; i += 1) {
          const cell = floorsWaypointCells[i]!
          if (!this.isAutomapCellRevealed(level, seen, cell, worldSet)) continue
          drawHighlightedWaypointAt(cell.xPixel, cell.yPixel)
        }
        const objectsWaypointCells = this.getOrBuildSpatialIndex(automapLayer.objects).waypointCells307
        for (let i = 0; i < objectsWaypointCells.length; i += 1) {
          const cell = objectsWaypointCells[i]!
          if (!this.isAutomapCellRevealed(level, seen, cell, worldSet)) continue
          drawHighlightedWaypointAt(cell.xPixel, cell.yPixel)
        }
        for (const marker of level.markers) {
          if (marker.kind !== 'waypoint') continue
          const isRevealed =
            marker.preRevealed === true ||
            (marker.preRevealed === undefined && level.preRevealTown === true) ||
            this.isCellExplored(level, marker.cellX, marker.cellY)
          if (!isRevealed) continue
          const coords = computeAutomapObjectPixelCoords(
            marker.cellX * 5 + 2,
            marker.cellY * 5 + 2,
          )
          drawHighlightedWaypointAt(coords.xPixel, coords.yPixel)
        }
      }
    }

    // 5b. Dynamic Shrine Radar Icons & Badges (Issue #881)
    if (options?.shrines) {
      for (const shrine of options.shrines) {
        const sClientX = Math.round(shrine.x - originX)
        const sClientY = Math.round(shrine.y - originY)
        const sx = Math.trunc(sClientX / vp.divisor) - offsetX
        const sy = Math.trunc(sClientY / vp.divisor) - offsetY - 8
        if (sx < vp.vpX || sx > vpRight || sy < vp.vpY || sy > vpBottom) {
          continue
        }
        const badge = resolveAutomapShrineBadge(shrine.shrineCode)
        const isActive = shrine.mode === 0
        const alpha = isActive ? 1.0 : 0.35
        const baseMarkerColor = shrine.markerColor ?? badge.markerColor
        const tintedMarkerColor: readonly [number, number, number, number] = [
          baseMarkerColor[0],
          baseMarkerColor[1],
          baseMarkerColor[2],
          baseMarkerColor[3] * alpha,
        ]
        this.drawCrosshairPolygon(
          renderer,
          sx,
          sy,
          this.bMinimap,
          tintedMarkerColor,
          toWorldX,
          toWorldY,
          zoom,
          isActive,
        )
        if (
          shrine.overlayAtlas &&
          shrine.overlayFrame &&
          shrine.overlayFrame.width > 0 &&
          shrine.overlayFrame.height > 0
        ) {
          const iconScale = this.bMinimap ? 0.35 : 0.55
          const iconW = Math.max(4, Math.round(shrine.overlayFrame.width * iconScale))
          const iconH = Math.max(4, Math.round(shrine.overlayFrame.height * iconScale))
          const iconLeft = sx - Math.round(iconW / 2)
          const iconTop = sy - iconH - 2
          drawOptions.atlas = shrine.overlayAtlas
          drawOptions.width = iconW * invZoom
          drawOptions.height = iconH * invZoom
          drawOptions.tint = [1.0, 1.0, 1.0, alpha]
          drawOptions.blendMode = 'additive'
          renderer.draw(
            shrine.overlayFrame,
            toWorldX(iconLeft),
            toWorldY(iconTop),
            drawOptions,
          )
          drawOptions.blendMode = 'normal'
        }
        this.lastRenderStats.spritesDrawn.shrines += 1
        this.lastRenderStats.spritesDrawn.total += 1
        if (isActive) {
          const labelText = shrine.shortLabel ?? badge.shortEn
          const labelColor = shrine.labelColor ?? badge.labelColor
          this.lastRenderStats.warpLabels.push({
            text: labelText,
            x: sx,
            y: sy - 10,
            color: labelColor,
            kind: 'shrine',
          })
        }
      }
    }

    // 6. Dynamic Entity Crosshairs (`AUTOMAP_DrawCrosshair` @ `0x6fb11490` & `0x6fabd390`)
    if (options?.entities) {
      for (const entity of options.entities) {
        if (entity.kind !== 'corpse' && entity.alive === false) continue
        if (entity.classId === 537 || entity.classId === 538 || entity.classId === 539) continue
        // 0x6FBA16B8 ("AutoMap Party", toggled by command 10 / 0x6fae9df0):
        // - 0x6fb116cb: party pet crosshair returns 0 when 0x6FBA16B8 == 0; 0x6fb11bc1 skips its owner name.
        // - 0x6fb11c8d / 0x6fb11cb9 / 0x6fb124bb: party member crosshair & name are skipped when 0x6FBA16B8 == 0.
        if (!this.showParty && (entity.kind === 'party' || entity.kind === 'partyPet')) continue

        const eClientX = Math.round(entity.x - originX)
        const eClientY = Math.round(entity.y - originY)
        const ex = Math.trunc(eClientX / vp.divisor) - offsetX
        const ey = Math.trunc(eClientY / vp.divisor) - offsetY - 8
        if (ex < vp.clipLeft || ex > vp.clipRight || ey < vp.clipTop || ey > vp.clipBottom) {
          continue
        }

        let color: readonly [number, number, number, number] = AUTOMAP_CROSSHAIR_COLORS.npc
        let isBold = false
        if (entity.kind === 'player') {
          color = AUTOMAP_CROSSHAIR_COLORS.player
          this.lastRenderStats.crosshairsDrawn.player += 1
        } else if (entity.kind === 'party') {
          color = AUTOMAP_CROSSHAIR_COLORS.party
          this.lastRenderStats.crosshairsDrawn.party += 1
        } else if (entity.kind === 'nonPartyPlayer') {
          color = AUTOMAP_CROSSHAIR_COLORS.nonPartyPlayer
        } else if (entity.kind === 'corpse') {
          color = AUTOMAP_CROSSHAIR_COLORS.corpse
        } else if (entity.kind === 'npc') {
          color = AUTOMAP_CROSSHAIR_COLORS.npc
          this.lastRenderStats.crosshairsDrawn.npcs += 1
        } else if (entity.kind === 'ownPet' || entity.kind === 'mercenary') {
          color = AUTOMAP_CROSSHAIR_COLORS.ownPet
          this.lastRenderStats.crosshairsDrawn.mercenaries += 1
        } else if (entity.kind === 'partyPet') {
          color = AUTOMAP_CROSSHAIR_COLORS.partyPet
          this.lastRenderStats.crosshairsDrawn.mercenaries += 1
        } else if (entity.kind === 'summon') {
          // D2Client.dll 0x6FB1168F..0x6FB116CA: all own pets and mercenaries use 0x6FBCC214 regardless of classId.
          color = AUTOMAP_CROSSHAIR_COLORS.ownPet
          this.lastRenderStats.crosshairsDrawn.mercenaries += 1
        } else if (entity.kind === 'monsterNormal') {
          color = AUTOMAP_MONSTER_COLORS.monsterNormal
          this.lastRenderStats.crosshairsDrawn.monsters += 1
        } else if (entity.kind === 'monsterMinion') {
          color = AUTOMAP_MONSTER_COLORS.monsterMinion
          this.lastRenderStats.crosshairsDrawn.monsters += 1
        } else if (entity.kind === 'monsterChampion') {
          color = AUTOMAP_MONSTER_COLORS.monsterChampion
          this.lastRenderStats.crosshairsDrawn.monsters += 1
        } else if (entity.kind === 'monsterUnique' || entity.kind === 'unique') {
          color = AUTOMAP_MONSTER_COLORS.monsterUnique
          isBold = true
          this.lastRenderStats.crosshairsDrawn.monsters += 1
          this.lastRenderStats.crosshairsDrawn.bosses += 1
        } else if (entity.kind === 'monsterSuperUnique' || entity.kind === 'superunique') {
          color = AUTOMAP_MONSTER_COLORS.monsterSuperUnique
          isBold = true
          this.lastRenderStats.crosshairsDrawn.monsters += 1
          this.lastRenderStats.crosshairsDrawn.bosses += 1
        } else {
          color = AUTOMAP_CROSSHAIR_COLORS.boss
          this.lastRenderStats.crosshairsDrawn.bosses += 1
        }

        this.drawCrosshairPolygon(
          renderer,
          ex,
          ey,
          this.bMinimap,
          color,
          toWorldX,
          toWorldY,
          zoom,
          isBold,
        )
        this.lastRenderStats.crosshairsDrawn.total += 1

        // D2Client.dll 0x6FB11B4E..0x6FB11CE5: AutoMapPartyNames ([0x6FBA16BC]) gates NPC gold labels,
        // and AutoMapParty ([0x6FBA16B8]) + AutoMapPartyNames gate party green / non-party & hostile red labels.
        if (this.showNames && entity.name) {
          if (entity.kind === 'npc') {
            this.lastRenderStats.entityLabels.push({
              text: entity.name,
              x: ex,
              y: ey - 10,
              color: 'gold',
              kind: 'entity',
            })
          } else if (
            this.showParty &&
            (entity.kind === 'party' || entity.kind === 'nonPartyPlayer')
          ) {
            this.lastRenderStats.entityLabels.push({
              text: entity.name,
              x: ex,
              y: ey - 10,
              color: entity.kind === 'party' ? 'green' : 'red',
              kind: 'entity',
            })
          } else if (entity.kind === 'monsterSuperUnique' || entity.kind === 'superunique') {
            this.lastRenderStats.entityLabels.push({
              text: entity.name,
              x: ex,
              y: ey - 10,
              color: 'purple',
              kind: 'entity',
            })
          }
        }
      }
    }

    // 7. Player 12-segment closed directional polygon crosshair (`AUTOMAP_DrawDynamicUnit` @ `0x6fb119e0` -> `0x6fb0f1c0`)
    // D2Client.dll 0x6FB119FB..0x6FB11A2F: skip dead/dying local player unless STATE_playerbody (7) is set.
    const skipDeadPlayer = Boolean(options?.playerDead) && !options?.playerHasBodyState
    const playerScreenX = Math.trunc(playerClientX / vp.divisor) - offsetX
    const playerScreenY = Math.trunc(playerClientY / vp.divisor) - offsetY - 8
    if (
      !skipDeadPlayer &&
      playerScreenX >= vp.clipLeft &&
      playerScreenX <= vp.clipRight &&
      playerScreenY >= vp.clipTop &&
      playerScreenY <= vp.clipBottom
    ) {
      this.drawCrosshairPolygon(
        renderer,
        playerScreenX,
        playerScreenY,
        this.bMinimap,
        AUTOMAP_CROSSHAIR_COLORS.player,
        toWorldX,
        toWorldY,
        zoom,
      )
      this.lastRenderStats.crosshairsDrawn.player += 1
      this.lastRenderStats.crosshairsDrawn.total += 1
    }

    // 7b. True Tomb of Tal Rasha entrance marker crosshair (`BH.dll` `Maphack::OnAutomapDraw` @ `0x101a7f06`, green `ÿc2`)
    for (const marker of level.markers) {
      if (marker.kind !== 'exit' || marker.isTrueTalRashaTomb !== true) continue
      const markerRevealed =
        marker.preRevealed === true ||
        (marker.preRevealed === undefined && level.preRevealTown === true) ||
        this.isCellExplored(level, marker.cellX, marker.cellY)
      if (!markerRevealed) continue
      const subTileX = marker.cellX * 5 + 2
      const subTileY = marker.cellY * 5 + 2
      const coords = computeAutomapObjectPixelCoords(subTileX, subTileY)
      const mx = Math.trunc((coords.xPixel * 10) / vp.divisor) - offsetX
      const my = Math.trunc((coords.yPixel * 10) / vp.divisor) - offsetY
      if (mx >= vp.vpX && mx <= vp.vpX + vp.vpW && my >= vp.vpY && my <= vp.vpY + vp.vpH) {
        this.drawCrosshairPolygon(
          renderer,
          mx,
          my,
          this.bMinimap,
          [0.0, 1.0, 0.25, 1.0],
          toWorldX,
          toWorldY,
          zoom,
          true,
        )
        this.lastRenderStats.crosshairsDrawn.total += 1
      }
    }

    // Disable WebGL scissor test after flushing the automap batch
    if (gl && typeof gl.disable === 'function') {
      renderer.flush()
      gl.disable(gl.SCISSOR_TEST)
    }

    // 8. Collect revealed Warp destination labels & Stash labels (`Font6`)
    for (const marker of level.markers) {
      if (marker.kind !== 'exit' || !marker.targetName) continue
      const markerRevealed =
        marker.preRevealed === true ||
        (marker.preRevealed === undefined && level.preRevealTown === true) ||
        this.isCellExplored(level, marker.cellX, marker.cellY)
      if (!markerRevealed) continue
      const subTileX = marker.cellX * 5 + 2
      const subTileY = marker.cellY * 5 + 2
      const coords = computeAutomapObjectPixelCoords(subTileX, subTileY)
      const lx = Math.trunc((coords.xPixel * 10) / vp.divisor) - offsetX
      const ly = Math.trunc((coords.yPixel * 10) / vp.divisor) - offsetY - 8
      if (lx >= vp.vpX && lx <= vp.vpX + vp.vpW && ly >= vp.vpY && ly <= vp.vpY + vp.vpH) {
        this.lastRenderStats.warpLabels.push({
          text: marker.targetName,
          x: lx,
          y: ly,
          color: marker.labelColor ?? (marker.isTrueTalRashaTomb ? 'green' : 'white'),
          kind: 'warp',
        })
      }
    }

    if (options?.stashes) {
      for (const stash of options.stashes) {
        const sClientX = Math.round(stash.x - originX)
        const sClientY = Math.round(stash.y - originY)
        const sx = Math.trunc(sClientX / vp.divisor) - offsetX
        const sy = Math.trunc(sClientY / vp.divisor) - offsetY - 8
        if (sx >= vp.clipLeft && sx <= vp.clipRight && sy >= vp.clipTop && sy <= vp.clipBottom) {
          // D2Client.dll 0x6FB11ACA..0x6FB11B3F & 0x6FB114D9: Stash (0x10B) color 0 (white);
          // when AutoMapPartyNames != 0 draw TBL 0xCF3 ("Stash") centered at (x, y - 10), else X-marker.
          if (this.showNames) {
            this.lastRenderStats.warpLabels.push({
              text: stash.label || stash.name || 'Stash',
              x: sx,
              y: sy - 10,
              color: 'white',
              kind: 'stash',
            })
          } else {
            this.drawCrosshairPolygon(
              renderer,
              sx,
              sy,
              this.bMinimap,
              [1.0, 1.0, 1.0, 1.0],
              toWorldX,
              toWorldY,
              zoom,
              false,
            )
            this.lastRenderStats.crosshairsDrawn.total += 1
          }
        }
      }
    }

    // 9. Top-Right right-aligned gold `Font16` HUD text (Line 1: Level Name, Line 2: Difficulty)
    const levelName = options?.levelName ?? level.levelName ?? ''
    const difficulty = options?.difficulty ?? level.difficulty ?? 'Normal'
    if (levelName) {
      this.lastRenderStats.hudText = {
        levelName,
        difficulty,
        x: 800 - 16,
        y1: 16,
        y2: 34,
      }
    }
  }

  /**
   * Renders the automap 2D text overlays onto the HUD canvas:
   * - Revealed warp destination area names and `"Stash"` labels (`Font6`, centered)
   * - Friendly NPC / party member names when `showNames` is true (`Font6`, centered at `(x, y - 6)`)
   * - Top-right right-aligned gold `Font16` Level Name (Line 1) and Difficulty (Line 2)
   */
  drawHudOverlay(
    ctx: CanvasRenderingContext2D,
    font: D2FontRenderer,
    logicalWidth = 800,
    logicalHeight = 600,
  ): AutomapHudFootprint | null {
    if (!this.visible) return null

    const vp = this.lastRenderStats.viewport
    const scaleX = vp.screenWidth > 0 && logicalWidth > 0 ? logicalWidth / vp.screenWidth : 1
    const scaleY = vp.screenHeight > 0 && logicalHeight > 0 ? logicalHeight / vp.screenHeight : 1

    const placedLabelRects: { left: number; right: number; top: number; bottom: number }[] = []
    const placeNonOverlappingY = (lx: number, baseLy: number, text: string): number => {
      const measuredW =
        typeof (font as { measureText?: unknown }).measureText === 'function'
          ? font.measureText(text, 'font6')
          : text.length * 6
      const halfW = Math.max(16, Math.ceil(measuredW / 2) + 2)
      const lineH = 11
      let ly = baseLy
      for (let attempt = 0; attempt < 6; attempt++) {
        const left = lx - halfW
        const right = lx + halfW
        const top = ly - lineH
        const bottom = ly
        const hit = placedLabelRects.find(
          (r) => left < r.right && right > r.left && top < r.bottom && bottom > r.top,
        )
        if (!hit) {
          placedLabelRects.push({ left, right, top, bottom })
          return ly
        }
        ly = hit.top - 1
      }
      placedLabelRects.push({ left: lx - halfW, right: lx + halfW, top: ly - lineH, bottom: ly })
      return ly
    }

    // 1. Warp & Stash labels (`Font6`)
    for (const label of this.lastRenderStats.warpLabels) {
      const lx = Math.round(label.x * scaleX)
      const ly = placeNonOverlappingY(lx, Math.round(label.y * scaleY), label.text)
      font.drawText(ctx, label.text, lx, ly, {
        font: 'font6',
        color: label.color,
        align: 'center',
        shadow: true,
      })
    }

    // 2. Friendly NPC / Party member name labels (`Font6`) when `showNames` is enabled
    if (this.showNames) {
      for (const label of this.lastRenderStats.entityLabels) {
        const lx = Math.round(label.x * scaleX)
        const ly = placeNonOverlappingY(lx, Math.round(label.y * scaleY), label.text)
        font.drawText(ctx, label.text, lx, ly, {
          font: 'font6',
          color: label.color,
          align: 'center',
          shadow: true,
        })
      }
    }

    // 3. Top-right right-aligned gold `Font16` Level Name (Line 1) & Difficulty (Line 2)
    const hudText = this.lastRenderStats.hudText
    if (hudText && hudText.levelName) {
      const rightX = logicalWidth - 16
      font.drawText(ctx, hudText.levelName, rightX, hudText.y1, {
        font: 'font16',
        color: 'gold',
        align: 'right',
        shadow: true,
      })
      if (hudText.difficulty) {
        font.drawText(ctx, hudText.difficulty, rightX, hudText.y2, {
          font: 'font16',
          color: 'gold',
          align: 'right',
          shadow: true,
        })
      }
    }
    const titleBottom = hudText?.levelName ? (hudText.difficulty ? hudText.y2 : hudText.y1) + 4 : 0
    const bottom = vp.bMinimap ? Math.round((vp.vpY + vp.vpH) * scaleY) : titleBottom
    return hudText?.levelName ? { titleLeft: logicalWidth - 16 - font.measureText(hudText.levelName, 'font16'), bottom } : { bottom }
  }

  /**
   * Draws the 12-segment closed directional polygon crosshair (`AUTOMAP_DrawCrosshair` @ `0x6fb11490`).
   */
  private drawCrosshairPolygon(
    renderer: SpriteRenderer,
    cx: number,
    cy: number,
    bMinimap: boolean,
    color: readonly [number, number, number, number],
    toWorldX: (sx: number) => number,
    toWorldY: (sy: number) => number,
    zoom: number,
    bold = false,
  ): readonly AutomapCrosshairSegment[] {
    const segments = getCrosshairSegments(cx, cy, bMinimap)
    const hasQuad = typeof (renderer as { drawSolidQuad?: unknown }).drawSolidQuad === 'function'
    const halfThickness = (bold ? 1.35 : 0.75) / zoom
    const minStroke = (bold ? 2 : 1) / zoom

    for (const seg of segments) {
      const x1 = toWorldX(seg.x0)
      const y1 = toWorldY(seg.y0)
      const x2 = toWorldX(seg.x1)
      const y2 = toWorldY(seg.y1)
      if (hasQuad) {
        const dx = x2 - x1
        const dy = y2 - y1
        const len = Math.hypot(dx, dy) || 1
        const nx = (-dy / len) * halfThickness
        const ny = (dx / len) * halfThickness
        renderer.drawSolidQuad(
          x1 + nx,
          y1 + ny,
          x2 + nx,
          y2 + ny,
          x2 - nx,
          y2 - ny,
          x1 - nx,
          y1 - ny,
          color,
        )
      } else {
        const left = Math.min(x1, x2)
        const top = Math.min(y1, y2)
        const w = Math.max(minStroke, Math.abs(x2 - x1))
        const h = Math.max(minStroke, Math.abs(y2 - y1))
        renderer.drawSolid(left, top, w, h, color)
      }
    }
    return segments
  }

  /**
   * Checks whether an `AutomapCell` lies in an explored tile of `level`.
   */
  private isAutomapCellRevealed(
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
          ? this.exploredWorldTilesByLayer.get(level.layerKey)
          : undefined
    if (worldSet !== undefined && worldSet.size > 0) {
      const tileOriginX = level.tileOriginX ?? 0
      const tileOriginY = level.tileOriginY ?? 0
      return worldSet.has(this.packWorldCell(tileOriginX + cellX, tileOriginY + cellY))
    }
    return false
  }

  /**
   * Invalidates the cached spatial index for a mutated `AutomapCell[]` layer array.
   */
  invalidateSpatialIndex(cells: readonly AutomapCell[]): void {
    this.spatialIndexByLayerArray.delete(cells)
  }

  /**
   * Builds or retrieves a cached `128x128` `(xPixel, yPixel)` spatial bucket index
   * for `cells` so `drawLayerCells` only visits cells near the active viewport (`#1319`).
   */
  private getOrBuildSpatialIndex(cells: readonly AutomapCell[]): SpatialAutomapCellsIndex {
    const cached = this.spatialIndexByLayerArray.get(cells)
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
    this.spatialIndexByLayerArray.set(cells, index)
    return index
  }

  private releaseD2rAtlases(): void {
    if (this.d2rAtlases.size === 0) return
    const r = this.d2rAtlasRenderer
    for (const entry of this.d2rAtlases.values()) {
      try {
        r?.deleteAtlas(entry.raw)
      } catch {
        // Ignore renderer already disposed during teardown.
      }
    }
    this.d2rAtlases.clear()
    this.d2rAtlasPending.clear()
    this.d2rAtlasRenderer = null
  }

  private resolveAtlasHandle(
    renderer: SpriteRenderer,
    sheetName: AutomapSpriteKey,
    meta: AutomapSpriteAtlasMeta | undefined,
  ): AtlasHandle | null {
    const d2rUi = getGlobalD2rUiAssetsService()
    if (!d2rUi.isAutomapActive()) {
      this.releaseD2rAtlases()
      return this.atlases.get(sheetName) ?? null
    }
    if (this.d2rAtlasRenderer !== null && this.d2rAtlasRenderer !== renderer) {
      this.releaseD2rAtlases()
    }
    const resolved = d2rUi.resolveAutomapAtlas(sheetName)
    if (resolved !== null && meta !== undefined) {
      const cached = this.d2rAtlases.get(sheetName)
      if (cached && cached.source === resolved.source) {
        return cached.logical
      }
      const src = resolved.source
      if (!this.d2rAtlasPending.has(sheetName) && typeof renderer.addAtlas === 'function') {
        this.d2rAtlasPending.add(sheetName)
        this.d2rAtlasRenderer = renderer
        const entry = resolved.entry
        const upload = async (): Promise<void> => {
          let bmp: ImageBitmap | null = null
          try {
            if (typeof ImageBitmap !== 'undefined' && src instanceof ImageBitmap) {
              bmp = src
            } else if (typeof createImageBitmap === 'function') {
              bmp = await createImageBitmap(src as ImageBitmapSource, {
                premultiplyAlpha: 'none',
                colorSpaceConversion: 'none',
              })
            }
            if (!bmp || !d2rUi.isAutomapActive() || this.d2rAtlasRenderer !== renderer) return
            const raw = renderer.addAtlas(bmp, entry.physW, entry.physH)
            const prev = this.d2rAtlases.get(sheetName)
            if (prev) renderer.deleteAtlas(prev.raw)
            this.d2rAtlases.set(sheetName, {
              raw,
              logical: { texture: raw.texture, width: meta.atlasWidth, height: meta.atlasHeight },
              source: src,
            })
          } catch {
            // Fall back cleanly to vanilla 1.13c automap atlas on decode/upload failure.
          } finally {
            if (bmp && bmp !== src) bmp.close()
            this.d2rAtlasPending.delete(sheetName)
          }
        }
        void upload()
      }
    }
    return this.atlases.get(sheetName) ?? null
  }

  /**
   * The explored bytes for a level, created on first use.
   */
  private seenFor(level: MinimapLevel): Uint8Array {
    let seen = this.explored.get(level.key)
    if (seen === undefined || seen.length !== level.cellsX * level.cellsY) {
      seen = new Uint8Array(level.cellsX * level.cellsY)
      this.explored.set(level.key, seen)
      this.preRevealedTownLevels.delete(level.key)
      this.lastRevealCellPos.delete(level.key)
    }
    return seen
  }
}
