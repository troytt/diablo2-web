import { SKILLS_BY_ID } from '../../common/data/skills-catalog.ts'
import { SKILL_CLIENT_ROWS_113C } from '../../common/skills/skill-client-113c.ts'
import { CANONICAL_113C_MISSILES, CANONICAL_113C_OVERLAYS } from '../../common/skills/missiles-data.ts'
import {
  isUnitDrawUnder113c,
  setActiveActForStateColorshifts113c,
  setArtlessMissileDrawableFilter,
  setArtlessOverlayDrawableFilter,
} from '../view/unit-drawables.ts'
import { resolveSkillSequenceFrame } from '../../common/skills/skill-anim-modes.ts'
import {
  computeAnimFrameIndex,
  computeLocomotionStepSpeed256,
  computeMoveVelocityPercent113c,
  computeStepSpeed256,
  getCharAnimClip113c,
  resolvePlayerLocomotionBaseSpeed256,
} from '../../common/units/char-anim-speed.ts'
import { getMonsterPathRecord } from '../../common/path/units.ts'
import {
  getMonsterModeBaseFrameCount113c,
  resolveMonsterSequenceFrame113c,
  type ResolvedMonsterSequenceFrame113c,
} from '../../common/path/monster-anim-metrics-113c.ts'
import {
  appearanceKey,
  PLAYER_CLASS_TOKENS,
  SorceressLayerCompositor,
  type CharLayerAssetLoader,
  type PlayerClassToken,
  type SorceressAppearanceSpec,
} from '../../common/units/char-appearance.ts'
import {
  resolveMinionClipKey,
  resolveNecromageElementGlowTint,
  resolvePlayerClassTokenForUnit,
  resolveRgbaPaletteRowTint,
  resolveMeshWeaponClipKey,
  resolveSkinClipKey,
  shouldMinionSkinApply,
  shouldSkinOverrideMorph,
} from '../../common/units/character-skin.ts'
import {
  getGlobalCharacterSkinService,
  type CharacterSkinService,
  type LoadedMeshSkinClip,
  type LoadedMeshSkinUnit,
  type MeshSkinRuntime,
} from '../render/character-skin-cache.ts'
import {
  getGlobalD2rVfxService,
  type D2rVfxService,
} from '../render/d2r-vfx/d2r-vfx-service.ts'
import type {
  D2rVfxRenderer,
  D2rVfxSceneEntity,
} from '../render/d2r-vfx/d2r-vfx-renderer.ts'
import type { MeshSkinPlayMode } from '../render/mesh-skin-animator.ts'
import {
  resolveMeshSkinLook,
  resolveMeshSkinOneShotTimeMs,
  type MeshSkinLook,
  type MeshSkinModel,
} from '../../common/units/mesh-skin-model.ts'
import type { MeshSkinAttachment } from '../render/mesh-skin-renderer.ts'
import {
  applyMeshPaperdollUniqueLooks,
  decodeMeshPaperdollSelection,
  meshPaperdollGlowBySlot,
  meshPaperdollUniqueWeapons,
} from '../../common/units/mesh-skin-paperdoll.ts'
import { getSharedClassLayerCompositor } from '../frontend/avatar-compositor.ts'
import { dir64ToClipDirection } from '../../common/units/direction.ts'
import { PLR_MODES } from '../../common/units/plr-mode.ts'
import type { AtlasFrame } from '../render/atlas.ts'
import { ADDITIVE_MONSTER_TOKENS, type LoadedMonsterArt } from '../render/monster-art.ts'
import { CAMERA_Y_OFFSET, subTileToWorldOrtho } from '../view/viewport-profile.ts'
import { npcDisplayName } from '../../common/units/npc-table.ts'
import type { AtlasHandle, SpriteRenderer } from '../render/renderer.ts'
import {
  resolveAutomapShrineBadge,
  type AutomapEntityMarker,
  type AutomapPortalDescriptor,
  type AutomapShrineDescriptor,
  type AutomapStashDescriptor,
  type Minimap,
  type MinimapLevel,
} from '../ui/minimap.ts'
import type { D2ColorCode } from '../ui/font.ts'
import { OBJECTS_TXT_113C } from '../../common/world/objects-txt-113c.ts'
import { formatPersonalizedItemName113c } from '../../common/items/item-bridge.ts'
import { getLevelNames } from '../../common/world/level-names-zh.ts'
import type { GroundItemBeamDescriptor, HudManager } from '../ui/hud-manager.ts'
import { resolveOverheadBubbleText113c } from '../../common/chat/chat-113c.ts'
import { getTblLang, lookupTbl } from '../i18n/lang.ts'
import { AUTHENTIC_113C_OVERLAYS } from '../render/overlays-meta.ts'
import { missileTransToDrawBlend, overlayTransToDrawBlend } from '../../common/gfx/draw-mode.ts'
import { celFileArtKey, resolveArtByCelFile } from '../render/cel-file-key.ts'
import {
  CANONICAL_113C_OBJECTS,
  isObjectSelectableInMode,
  resolveObjectDisplayName,
  resolveShrineOverlays113c,
} from '../../common/world/objects-meta.ts'
import { isTownLevel } from '../../common/world/scene-population.ts'
import { hasMonStats2Flag, MONSTATS2_FLAGINDEX } from '../../common/units/monstats2-flags.ts'
import { getMonsterCofHitBox113c } from '../../common/units/cof-boxes-113c.ts'
import {
  MONSTER_MODE_TOKENS_113C,
  PLAYER_MODE_TOKENS_113C,
  monsterToPlayerMode113c,
  playerToMonsterMode113c,
  resolveEffectiveUnitGfx113c,
  resolveMorphMonsterClassId113c,
  type UnitStatesLike113c,
} from '../../common/units/unit-transform-mode-113c.ts'
import { MONSTATS_113C_ROWS } from '../../common/units/monstats-113c-data.ts'
import { getMonsterKindByClassId, getSuperUniqueByIndex } from '../../common/units/monsters-data.ts'
import { MONSTER_CLASS_TO_PET_TYPE_IDX } from '../../common/units/pet-type-table.ts'
import {
  normalizeMonsterBlendMode,
  type EntityArtCache,
  type LoadedCharacter,
  type LoadedObjectArt,
} from './entity-art-loader.ts'
import type { LightingPreset } from './lighting-presets.ts'
import { WallFadeTracker113c, wallFadeKey, wallOccludesPlayer113c } from './wall-fade-113c.ts'
import {
  drawTownPortal,
  isLazySpriteArtLoading,
  type LoadedMissileArt,
  type LoadedOverlayArt,
} from './missile-overlay-renderer.ts'

/** Player feet footprint height (scene px), used to anchor sprite baselines. */
const FEET_HEIGHT = 10

import type { AutomapView } from '../automap/automap-view.ts'
import {
  ROOF_WALL_LAYER_COUNT_113C,
  resolveWallLayer113c,
  type SceneFrameSnapshot,
  type SceneSource,
  type SceneTileQuad,
} from '../view/scene-source.ts'
import type {
  SceneEntityDrawable,
  SceneMissileDrawable,
  SceneOverlayDrawable,
  SceneUnitDrawable,
} from '../view/unit-drawables.ts'
import { sceneEntityCellDepth } from '../view/unit-drawables.ts'
import type { SceneWeatherPass } from '../weather/weather-render-pass.ts'
import type { SceneBackdropPass } from './backdrop-pass.ts'
import { MONSTER_ART_MAP } from '../../common/units/monster-mapping.ts'
import {
  getNpcDisplayNameByHcIdx,
  getNpcPixHeight113c,
  getTownNpcDescriptorByHcIdx,
  isTownNpcHcIdx,
} from '../../common/units/npc-table.ts'
import {
  computeAutomapObjectPixelCoords,
  resolveObjectAutomapCellId,
  type AutomapCell,
} from '../../common/formats/automap-table.ts'
import { CANONICAL_OBJECT_AUTOMAP_BY_ID } from '../../common/formats/automap-canonical-data.ts'
import { BAKED_UI_MANIFEST, type SpriteRect } from '../../common/items/baked-ui-meta.ts'
import {
  CANONICAL_QUEST_ITEM_CODES,
  layoutGroundItemLabels,
  resolveGroundItemMetadata,
  resolveItemQualityString,
  type GroundItemLabelBox,
  type GroundItemLabelInput,
} from '../../common/items/ground-items.ts'
import { resolveGroundItemFlippyKey, resolveGroundItemSpriteRect } from '../ui/inventory.ts'
import { spriteOutlines } from '../guide/sprite-outline.ts'
import {
  applyLightingInputs,
  unitFlatLightInto,
  wallColumnTintsInto113c,
  type LightEmitterInput,
  type LightingPassTargets,
  type MutableWallColumnTints,
} from './lighting-presets.ts'
import type { LightGrid } from '../../common/drlg/light-grid.ts'
import { capGroundItemLabels, selectVfxSkipSet } from './vfx-budget.ts'

export function resolveDynamicAutomapObjectCell113c(
  objectClassId: number,
  mode: number,
  levelId: number,
  subX: number,
  subY: number,
  existingObjects?: readonly { readonly cellNo: number; readonly xPixel: number; readonly yPixel: number }[],
): AutomapCell | null {
  if (objectClassId !== 366 || mode !== 2) return null
  const cellNo = resolveObjectAutomapCellId({
    objectClassId,
    autoMapCol: CANONICAL_OBJECT_AUTOMAP_BY_ID[objectClassId] ?? 0,
    levelId,
    mode,
  })
  if (cellNo < 0) return null
  const { xPixel, yPixel } = computeAutomapObjectPixelCoords(subX, subY)
  const alreadyPresent = existingObjects?.some(
    (c) =>
      c.cellNo === cellNo &&
      Math.abs(c.xPixel - xPixel) <= 8 &&
      Math.abs(c.yPixel - yPixel) <= 8,
  )
  if (alreadyPresent) return null
  return {
    cellNo,
    xPixel,
    yPixel,
    cellX: Math.floor(subX / 5),
    cellY: Math.floor(subY / 5),
    fSaved: 0,
    preRevealed: true,
  }
}

/**
 * D2Client.dll 0x6FB11D91..0x6FB11DFB: persistently inserts dynamically revealed object automap
 * cells (Act III Kurast Sewer Stairs 366 -> cell 223 on `mode === 2`) into `objects` using
 * level-local `u.subX`/`u.subY` (already shifted by `cullAndNormalizeUnitsToPaddedView`) so
 * `cellX`/`cellY` and `preRevealed` match `Minimap`.
 */
export function syncDynamicAutomapObjectCells113c(
  units: readonly {
    readonly unitKind: string
    readonly classId: number
    readonly mode: number
    readonly subX?: number
    readonly subY?: number
  }[],
  levelId: number,
  objects: AutomapCell[],
  invalidateSpatialIndex: (cells: readonly AutomapCell[]) => void,
): number {
  let added = 0
  for (const u of units) {
    if (u.unitKind !== 'object' || u.classId !== 366 || u.mode !== 2) continue
    const dynCell = resolveDynamicAutomapObjectCell113c(
      u.classId,
      u.mode,
      levelId,
      u.subX ?? 0,
      u.subY ?? 0,
      objects,
    )
    if (dynCell) {
      objects.push(dynCell)
      invalidateSpatialIndex(objects)
      added += 1
    }
  }
  return added
}

export {
  computeAnimFrameIndex,
  computeStepSpeed256,
  getCharAnimClip113c,
  layoutGroundItemLabels,
}

import {
  reportMissingArt,
  getMissingArtEntries,
  clearMissingArtEntries as clearMissingArtRegistry,
  reportPreloadMiss,
  resolvePreloadMiss,
  getPreloadMissEntries,
  clearPreloadMissEntries,
  type MissingArtEntry,
  type PreloadMissEntry,
} from './missing-art.ts'

export {
  reportMissingArt,
  getMissingArtEntries,
  reportPreloadMiss,
  resolvePreloadMiss,
  getPreloadMissEntries,
  clearPreloadMissEntries,
}
export type { MissingArtEntry, PreloadMissEntry }

interface TrackedOneShotState {
  readonly clipKey: string
  readonly rawStartedAtMs: number | undefined
  readonly effectiveStartMs: number
}

const dropStartMsByItemId = new Map<number, number>()
const oneShotStartMsByUnitKey = new Map<string, TrackedOneShotState>()
/** 1.13c wall occlusion-fade state per scene source, reset when the level changes. */
const wallFadeTrackers = new WeakMap<object, { levelId: number; tracker: WallFadeTracker113c }>()
const scratchWallColumnTints: MutableWallColumnTints = [
  [0, 0, 0],
  [0, 0, 0],
  [0, 0, 0],
  [0, 0, 0],
  [0, 0, 0],
  [0, 0, 0],
]
const scratchUnitLight: [number, number, number] = [0, 0, 0]

function resolveOneShotStartMs(
  unitKey: string,
  clipKey: string,
  rawStartedAtMs: number | undefined,
  nowMs: number,
): number {
  if (rawStartedAtMs !== undefined && Number.isFinite(rawStartedAtMs) && rawStartedAtMs <= nowMs) {
    oneShotStartMsByUnitKey.set(unitKey, {
      clipKey,
      rawStartedAtMs,
      effectiveStartMs: rawStartedAtMs,
    })
    return rawStartedAtMs
  }
  const prev = oneShotStartMsByUnitKey.get(unitKey)
  if (
    prev !== undefined &&
    prev.clipKey === clipKey &&
    prev.rawStartedAtMs === rawStartedAtMs &&
    nowMs >= prev.effectiveStartMs
  ) {
    return prev.effectiveStartMs
  }
  oneShotStartMsByUnitKey.set(unitKey, {
    clipKey,
    rawStartedAtMs,
    effectiveStartMs: nowMs,
  })
  return nowMs
}

export function clearMissingArtEntries(): void {
  clearMissingArtRegistry()
  dropStartMsByItemId.clear()
  oneShotStartMsByUnitKey.clear()
}

export function clearWorldRendererTransientState(): void {
  dropStartMsByItemId.clear()
  oneShotStartMsByUnitKey.clear()
  d2rArtlessFilterOwner = null
  setArtlessMissileDrawableFilter(null)
  setArtlessOverlayDrawableFilter(null)
  d2rTimelineModeByUnit.clear()
}

const FONT16_LABEL_WIDTH_CACHE = new WeakMap<object, Map<string, number>>()
const FONT16_LABEL_WIDTH_MAX = 2048

function measureFont16LabelWidthCached(
  font: { measureText(text: string, fontName: 'font16'): number },
  labelText: string,
): number {
  let byText = FONT16_LABEL_WIDTH_CACHE.get(font)
  if (byText === undefined) {
    byText = new Map<string, number>()
    FONT16_LABEL_WIDTH_CACHE.set(font, byText)
  }
  const hit = byText.get(labelText)
  if (hit !== undefined) return hit
  const width = font.measureText(labelText, 'font16') + 8
  if (byText.size >= FONT16_LABEL_WIDTH_MAX) {
    const oldest = byText.keys().next().value
    if (oldest !== undefined) byText.delete(oldest)
  }
  byText.set(labelText, width)
  return width
}

interface CachedHudLabelLayout {
  readonly vpW: number
  readonly vpH: number
  readonly sig: string
  readonly boxes: readonly GroundItemLabelBox[]
}

const HUD_LABEL_LAYOUT_CACHE = new WeakMap<object, CachedHudLabelLayout>()

/**
 * Compute 0-based animation frame index from elapsed time `nowMs` and 1.13c 8.8 fixed-point
 * animation speed (`speed256`, where `256 = 1.0` frame per 25Hz / 40ms game tick;
 * `D2Common.dll` `0x6FDBE510` / `0x6FDBEFF0`).
 */
export function computeAnimDataFrameIndex(
  nowMs: number,
  speed256: number,
  frameCount: number,
  loop = true,
): number {
  if (frameCount <= 1) return 0
  const safeTicks = Math.max(0, nowMs) / 40
  const rawFrame = Math.floor((safeTicks * speed256) / 256)
  if (!loop) {
    return Math.min(frameCount - 1, Math.max(0, rawFrame))
  }
  return ((rawFrame % frameCount) + frameCount) % frameCount
}

const MONSTER_MODE_TO_CLIP: Readonly<Record<number, string>> = {
  0: 'dt',
  1: 'nu',
  2: 'wl',
  3: 'gh',
  4: 'a1',
  5: 'a2',
  6: 'bl',
  7: 'sc',
  8: 's1',
  9: 's2',
  10: 's3',
  11: 's4',
  12: 'dd',
  13: 'gh',
  14: 'xx',
  15: 'rn',
}

const OBJECT_MODE_TO_CLIP: Readonly<Record<number, string>> = {
  0: 'nu',
  1: 'op',
  2: 'on',
  3: 's1',
  4: 's2',
  5: 's3',
  6: 's4',
  7: 's5',
}

/**
 * Asynchronous GPU cache uploading packed Act 1..5 R8 tile pages and 768-byte ACT palettes
 * to WebGL2 `SpriteRenderer`.
 */
export class TileAtlasGpuCache {
  private readonly renderer: SpriteRenderer
  private readonly pageHandles = new Map<string, AtlasHandle>()
  private readonly inflightPages = new Set<string>()
  private readonly requestedPalettes = new Set<number>()
  private readonly paletteBytesByAct = new Map<number, Uint8Array>()
  private activePaletteAct = 0
  /** Page keys required by the active level plus its connected neighbours. */
  private retainedPageKeys: ReadonlySet<string> | null = null
  private evictTimer: ReturnType<typeof setTimeout> | null = null

  constructor(renderer: SpriteRenderer) {
    this.renderer = renderer
  }

  get loadedPageCount(): number {
    return this.pageHandles.size
  }

  ensureActPalette(actId: number): void {
    const normalizedAct = Math.max(1, Math.min(5, Math.floor(actId || 1)))
    setActiveActForStateColorshifts113c(normalizedAct)
    const existing = this.paletteBytesByAct.get(normalizedAct)
    if (existing) {
      if (this.activePaletteAct !== normalizedAct) {
        this.renderer.setPalette(existing)
        this.activePaletteAct = normalizedAct
      }
      return
    }
    if (this.requestedPalettes.has(normalizedAct) || typeof fetch === 'undefined') {
      return
    }
    this.requestedPalettes.add(normalizedAct)
    const urls = [`/act-packs/tiles/act${normalizedAct}/palette.bin`]
    void (async () => {
      for (const url of urls) {
        try {
          const res = await fetch(url)
          if (!res.ok) continue
          const bytes = new Uint8Array(await res.arrayBuffer())
          if (bytes.byteLength >= 768) {
            this.paletteBytesByAct.set(normalizedAct, bytes)
            if (this.activePaletteAct === 0 || this.activePaletteAct === normalizedAct) {
              this.renderer.setPalette(bytes)
              this.activePaletteAct = normalizedAct
            }
            return
          }
        } catch {
          // try fallback url
        }
      }
      reportMissingArt(
        'tile-palette',
        `act${normalizedAct}`,
        `Failed to load act${normalizedAct} palette.bin from ${urls.join(', ')}`,
      )
    })()
  }

  private pageKey(actId: number, pageIndex: number): string {
    const normalizedAct = Math.max(1, Math.min(5, Math.floor(actId || 1)))
    return `${normalizedAct}:${pageIndex}`
  }

  getPageHandle(actId: number, pageIndex: number): AtlasHandle | undefined {
    const normalizedAct = Math.max(1, Math.min(5, Math.floor(actId || 1)))
    const key = this.pageKey(normalizedAct, pageIndex)
    const cached = this.pageHandles.get(key)
    if (cached !== undefined) {
      return cached
    }
    if (this.inflightPages.has(key) || typeof fetch === 'undefined') {
      return undefined
    }
    this.inflightPages.add(key)
    const urls = [`/act-packs/tiles/act${normalizedAct}/tiles-${pageIndex}.r8`]
    void (async () => {
      try {
        for (const url of urls) {
          try {
            const res = await fetch(url)
            if (!res.ok) continue
            const r8 = new Uint8Array(await res.arrayBuffer())
            if (r8.byteLength === 0) continue
            const width = 2048
            const height = Math.max(1, Math.floor(r8.byteLength / width))
            const handle = this.renderer.addIndexedAtlas(r8, width, height)
            // The area may have changed while this page was streaming. Do not
            // keep a page the latest retain set already dropped.
            if (this.retainedPageKeys !== null && !this.retainedPageKeys.has(key)) {
              this.renderer.deleteAtlas(handle)
              return
            }
            this.pageHandles.set(key, handle)
            return
          } catch {
            // try fallback url
          }
        }
        reportMissingArt(
          'tile-page',
          `act${normalizedAct}:${pageIndex}`,
          `Failed to load act${normalizedAct} tiles-${pageIndex}.r8 from ${urls.join(', ')}`,
        )
      } finally {
        // An evicted page must be streamable again when the player returns.
        this.inflightPages.delete(key)
      }
    })()
    return undefined
  }

  hasPageHandle(actId: number, pageIndex: number): boolean {
    const key = this.pageKey(actId, pageIndex)
    return this.pageHandles.has(key) || this.inflightPages.has(key)
  }

  /**
   * Pre-warm R8 tile atlas pages in the background without changing the active act palette (#1025).
   */
  preloadPages(pages: Iterable<{ readonly act: number; readonly page: number }>): void {
    for (const p of pages) {
      this.getPageHandle(p.act, p.page)
    }
  }

  /**
   * Declare the pages the active level and its connected neighbours need and
   * release every other GPU page after `graceMs` (#1316). The grace period lets
   * transition frames finish drawing the previous level before its textures go.
   */
  retainPages(
    pages: Iterable<{ readonly act: number; readonly page: number }>,
    graceMs = 2_000,
  ): void {
    const keep = new Set<string>()
    for (const p of pages) keep.add(this.pageKey(p.act, p.page))
    this.retainedPageKeys = keep
    if (this.evictTimer !== null) {
      clearTimeout(this.evictTimer)
      this.evictTimer = null
    }
    this.evictTimer = setTimeout(() => {
      this.evictTimer = null
      this.releaseUnretainedPages()
    }, Math.max(0, graceMs))
  }

  private releaseUnretainedPages(): void {
    const keep = this.retainedPageKeys
    if (keep === null) return
    for (const [key, handle] of [...this.pageHandles]) {
      if (keep.has(key)) continue
      this.renderer.deleteAtlas(handle)
      this.pageHandles.delete(key)
    }
  }
}

export class PlayerPaperdollGpuCache {
  private readonly renderer: SpriteRenderer
  private readonly packBaseOrLoader: string | CharLayerAssetLoader
  private readonly compositorsByClass = new Map<string, SorceressLayerCompositor>()
  private readonly loadedByKey = new Map<string, LoadedCharacter>()
  private readonly inflightByKey = new Map<string, Promise<LoadedCharacter | null>>()
  private readonly failedKeys = new Set<string>()
  private readonly lastActiveByUnitId = new Map<number, LoadedCharacter>()
  private readonly lastKeyByUnitId = new Map<number, string>()

  constructor(
    renderer: SpriteRenderer,
    packBaseOrLoader: string | CharLayerAssetLoader = '',
  ) {
    this.renderer = renderer
    this.packBaseOrLoader = packBaseOrLoader
  }

  private getCompositor(classToken: PlayerClassToken): SorceressLayerCompositor {
    const token = classToken.toLowerCase() as PlayerClassToken
    let comp = this.compositorsByClass.get(token)
    if (!comp) {
      comp =
        this.packBaseOrLoader === ''
          ? getSharedClassLayerCompositor(token)
          : new SorceressLayerCompositor(this.packBaseOrLoader, token)
      this.compositorsByClass.set(token, comp)
    }
    return comp
  }

  getLoadedAppearanceKey(unitId: number): string | undefined {
    return this.lastKeyByUnitId.get(unitId)
  }

  hasLoadedAppearance(key: string): boolean {
    return this.loadedByKey.has(key)
  }

  ensureAppearance(
    spec: SorceressAppearanceSpec,
    unitId?: number,
    keyOverride?: string,
  ): Promise<LoadedCharacter | null> {
    const key = keyOverride ?? appearanceKey(spec)
    const existing = this.loadedByKey.get(key)
    if (existing !== undefined) {
      if (unitId !== undefined) {
        this.lastActiveByUnitId.set(unitId, existing)
        this.lastKeyByUnitId.set(unitId, key)
      }
      return Promise.resolve(existing)
    }
    if (this.failedKeys.has(key)) {
      return Promise.resolve(null)
    }
    const inflight = this.inflightByKey.get(key)
    if (inflight !== undefined) {
      return inflight.then(art => {
        if (art !== null && unitId !== undefined) {
          this.lastActiveByUnitId.set(unitId, art)
          this.lastKeyByUnitId.set(unitId, key)
        }
        return art
      })
    }
    const classToken = (spec.classToken ?? 'so').toLowerCase() as PlayerClassToken
    const promise = (async (): Promise<LoadedCharacter | null> => {
      try {
        const compositor = this.getCompositor(classToken)
        const composited = await compositor.composite(spec)
        const handle = this.renderer.addIndexedAtlas(
          composited.r8,
          composited.width,
          composited.height,
        )
        const groups: AtlasFrame[][] = composited.groups.map(group =>
          group.map(([x, y, width, height, anchorX, anchorY]) => ({
            x,
            y,
            width,
            height,
            ...(anchorX !== undefined ? { anchorX } : {}),
            ...(anchorY !== undefined ? { anchorY } : {}),
          })),
        )
        const loaded: LoadedCharacter = {
          handle,
          groups,
          directions: composited.directions,
          walk: composited.walk,
          stand: composited.stand,
          members: composited.members,
          clips: composited.clips,
        }
        this.loadedByKey.set(key, loaded)
        if (unitId !== undefined) {
          this.lastActiveByUnitId.set(unitId, loaded)
          this.lastKeyByUnitId.set(unitId, key)
        }
        return loaded
      } catch (err) {
        this.failedKeys.add(key)
        if (classToken === 'so' || typeof this.packBaseOrLoader !== 'string') {
          reportMissingArt(
            'player-paperdoll',
            key,
            `Failed to composite character (${classToken}) paperdoll (${key}): ${(err as Error).message}`,
          )
        }
        return null
      } finally {
        this.inflightByKey.delete(key)
      }
    })()
    this.inflightByKey.set(key, promise)
    return promise
  }

  getCharacterArt(
    spec: SorceressAppearanceSpec,
    unitId?: number,
    keyOverride?: string,
  ): LoadedCharacter | 'loading' | null {
    const key = keyOverride ?? appearanceKey(spec)
    const cached = this.loadedByKey.get(key)
    if (cached !== undefined) {
      if (unitId !== undefined) {
        this.lastActiveByUnitId.set(unitId, cached)
        this.lastKeyByUnitId.set(unitId, key)
      }
      return cached
    }
    if (this.failedKeys.has(key)) {
      return null
    }
    void this.ensureAppearance(spec, unitId, key)
    if (unitId !== undefined) {
      const prev = this.lastActiveByUnitId.get(unitId)
      if (prev !== undefined) {
        return prev
      }
    }
    return 'loading'
  }
}

const paperdollGpuCacheByRenderer = new WeakMap<SpriteRenderer, PlayerPaperdollGpuCache>()

export function getPlayerPaperdollGpuCache(
  renderer: SpriteRenderer,
  packBaseOrLoader?: string | CharLayerAssetLoader,
): PlayerPaperdollGpuCache {
  let cache = paperdollGpuCacheByRenderer.get(renderer)
  if (!cache || packBaseOrLoader !== undefined) {
    cache = new PlayerPaperdollGpuCache(renderer, packBaseOrLoader)
    paperdollGpuCacheByRenderer.set(renderer, cache)
  }
  return cache
}

export interface SceneSourceRenderContext {
  readonly source: SceneSource
  readonly lightingPreset: LightingPreset
  readonly lightingTargets?: LightingPassTargets | undefined
  readonly renderer?: SpriteRenderer | null | undefined
  readonly tileGpuCache?: TileAtlasGpuCache | null | undefined
  readonly paperdollGpuCache?: PlayerPaperdollGpuCache | null | undefined
  readonly characterSkinService?: CharacterSkinService | null | undefined
  readonly d2rVfxService?: D2rVfxService | null | undefined
  readonly activePlayerUnitId?: number | undefined
  /** `D2Client.dll 0x6FB712D7`: `g_QuestAvail[1] != 0` (`S2C 0x5E` byte 1, Den of Evil availability). */
  readonly denQuestAvailable?: boolean | undefined
  readonly localPlayerClassToken?: PlayerClassToken | null | undefined
  readonly playerClassByUnitId?: ReadonlyMap<number, PlayerClassToken> | undefined
  readonly entityArtCache?: EntityArtCache | null | undefined
  readonly characterArt?: LoadedCharacter | null | undefined
  readonly characterArtByToken?: ReadonlyMap<string, LoadedCharacter> | undefined
  /**
   * On-demand loader for `char-<token>.r8` class packs. Called (fire-and-forget,
   * internally deduped) when a player unit or disguised summon renders without
   * its class pack in `characterArtByToken` yet.
   */
  readonly ensureCharacterArt?: ((token: string) => Promise<void>) | undefined
  /**
   * #954 retention signal: fired whenever a draw resolves a class pack from
   * `characterArtByToken`, so the owner can track live use and evict packs no
   * unit has needed for a while (multiplayer: present players stay MRU).
   */
  readonly noteCharacterArtUse?: ((token: string) => void) | undefined
  readonly monsterArtMap?: ReadonlyMap<string, LoadedMonsterArt> | undefined
  readonly objectArtMap?: ReadonlyMap<string, LoadedObjectArt> | undefined
  readonly missileArtMap?: ReadonlyMap<string, LoadedMissileArt> | undefined
  readonly overlayArtMap?: ReadonlyMap<string, LoadedOverlayArt> | undefined
  readonly itemsAtlasHandle?: AtlasHandle | undefined
  readonly minimap?: Minimap | null | undefined
  readonly automapView?: AutomapView | null | undefined
  readonly hudManager?: HudManager | null | undefined
  /** 1.13c weather: updated after the camera is set, drawn after the floors and after the roofs. */
  readonly weather?: SceneWeatherPass | null | undefined
  /**
   * 1.13c level backdrops (0x6fb3b110: Arcane Sanctuary starfield 0x6fb3ae00, Arreat Summit sky 0x6fb3a6c0), drawn
   * unlit right after the camera is set, before any wall or floor (#1537 / #1538).
   */
  readonly backdrop?: SceneBackdropPass | null | undefined
  /** Graphics quality preset: max decorative VFX drawn per frame (`selectVfxSkipSet`); absent / `Infinity` = no cap. */
  readonly vfxBudget?: number | undefined
  /** Graphics quality preset: max ground item labels per frame (`capGroundItemLabels`); absent / `Infinity` = no cap. */
  readonly groundLabelMax?: number | undefined
  readonly nowMs?: number | undefined
  /** Optional separate real-time clock for HUD rendering while world `nowMs` is frozen (`ctrl_pause`). */
  readonly hudNowMs?: number | undefined
  readonly onFrameSnapshot?: ((snapshot: SceneFrameSnapshot) => void) | undefined
}

function resolveOnlineMonsterArt(
  unit: SceneUnitDrawable,
  monsterArtMap: ReadonlyMap<string, LoadedMonsterArt> | undefined,
): LoadedMonsterArt | undefined {
  if (!monsterArtMap || monsterArtMap.size === 0) return undefined
  const rawToken = unit.token.trim().toLowerCase()
  const direct =
    monsterArtMap.get(rawToken) ??
    (rawToken ? monsterArtMap.get(`token:${rawToken}`) : undefined)
  if (direct) return direct

  const byHcIdxKey = monsterArtMap.get(`hcidx:${unit.classId}`)
  if (byHcIdxKey) return byHcIdxKey

  const townDesc = getTownNpcDescriptorByHcIdx(unit.classId)
  if (townDesc) {
    const npcKey = townDesc.npcTxtKey.toLowerCase()
    const byNpc = monsterArtMap.get(npcKey) ?? monsterArtMap.get(townDesc.displayName.toLowerCase())
    if (byNpc) return byNpc
    const spec = MONSTER_ART_MAP[npcKey]
    if (spec) {
      const byToken = monsterArtMap.get(`token:${spec.token.toLowerCase()}`)
      if (byToken) return byToken
    }
  }

  return undefined
}

/**
 * D2Client.dll 1.13c @ 0x6fb1aa30 / 0x6fb1ba90 -> D2gfx.#10011 (0x6fa8afd0, vtable +0x90) ->
 * D2Gdi 0x6f876360 -> D2CMP.#10072 (0x6fe22480):
 * Foot-pivoted isometric ground shadow projection:
 * - `offsetY = (drawY + height) - unitWorldY` (DC6/DCC frame bottom offset relative to ground foot)
 * - `halfOffY = Math.trunc(offsetY / 2)` (`cdq; sub eax, edx; sar eax, 1` @ `0x6fe224f8..0x6fe224fb`)
 * - `blX = drawX + halfOffY`, `bottomY = unitWorldY + halfOffY` (`0x6fe224fd..0x6fe2250b`)
 * - `shadowHeight = height >>> 1` (`shr esi, 1` @ `0x6fe2251a`), `shearX = -shadowHeight`.
 * When `unitWorldY` is omitted, defaults to `offsetY = 0` (`bottomY = drawY + height`, `blX = drawX`).
 */
export const SHADOW_TINT: readonly [number, number, number, number] = [0, 0, 0, 0.5]

export function computeUnitShadowQuad(
  drawX: number,
  drawY: number,
  width: number,
  height: number,
  unitWorldY?: number,
): {
  readonly x0: number
  readonly y0: number
  readonly x1: number
  readonly y1: number
  readonly x2: number
  readonly y2: number
  readonly x3: number
  readonly y3: number
  readonly tlX: number
  readonly tlY: number
  readonly trX: number
  readonly trY: number
  readonly blX: number
  readonly blY: number
  readonly brX: number
  readonly brY: number
} {
  const offsetY = unitWorldY !== undefined ? drawY + height - unitWorldY : 0
  const halfOffY = Math.trunc(offsetY / 2)
  const bottomY = unitWorldY !== undefined ? unitWorldY + halfOffY : drawY + height
  const shadowHeight = Math.max(0, Math.floor(height)) >>> 1
  const topY = bottomY - shadowHeight
  const shearX = -shadowHeight
  const blX = drawX + halfOffY
  const brX = blX + width
  const tlX = blX + shearX
  const trX = brX + shearX
  return {
    x0: tlX,
    y0: topY,
    x1: trX,
    y1: topY,
    x2: blX,
    y2: bottomY,
    x3: brX,
    y3: bottomY,
    tlX,
    tlY: topY,
    trX,
    trY: topY,
    blX,
    blY: bottomY,
    brX,
    brY: bottomY,
  }
}

export function drawUnitPerspectiveShadow(
  renderer: SpriteRenderer,
  frame: AtlasFrame,
  drawX: number,
  drawY: number,
  atlas?: AtlasHandle,
  overrideWidth?: number,
  overrideHeight?: number,
  unitWorldY?: number,
  altitude = 0,
  trajOffsetX = 0,
  trajOffsetY = 0,
): void {
  if (typeof renderer.drawQuad !== 'function') return
  const w = overrideWidth ?? frame.width
  const h = overrideHeight ?? frame.height
  if (w <= 0 || h <= 0 || (frame.width <= 1 && frame.height <= 1)) return
  // D2Client.dll 0x6FB1BBE0..0x6FB1BC06: in 2D ortho mode, airborne altitude (`screenZ = -altitude`)
  // shifts BOTH shadow X and Y by `trunc(screenZ / 2)` plus any 3D trajectory isometric offset.
  const safeAltitude = Number.isFinite(altitude) ? altitude : 0
  const safeTrajX = Number.isFinite(trajOffsetX) ? trajOffsetX : 0
  const safeTrajY = Number.isFinite(trajOffsetY) ? trajOffsetY : 0
  const halfScreenZ = safeAltitude !== 0 ? Math.trunc(-safeAltitude / 2) : 0
  const shiftX = halfScreenZ + safeTrajX
  const shiftY = halfScreenZ + safeTrajY
  const q = computeUnitShadowQuad(
    drawX + shiftX,
    drawY + shiftY,
    w,
    h,
    unitWorldY !== undefined ? unitWorldY + shiftY : undefined,
  )
  renderer.drawQuad(frame, q.x0, q.y0, q.x1, q.y1, q.x2, q.y2, q.x3, q.y3, {
    ...(atlas !== undefined ? { atlas } : {}),
    tint: SHADOW_TINT,
    blendMode: 'normal',
    elevationY: 0,
  })
}

const STATE_INVIS_113C = 146

function unitHasState113c(unit: SceneUnitDrawable, stateId: number): boolean {
  if (stateId === STATE_INVIS_113C && unit.hasInvisState === true) return true
  const raw = unit as unknown as {
    readonly states?: ReadonlySet<number> | readonly number[] | Iterable<number> | undefined
    readonly activeStates?: ReadonlySet<number> | readonly number[] | Iterable<number> | undefined
  }
  const iter = unit.states ?? raw.activeStates
  if (!iter) return false
  if (typeof (iter as ReadonlySet<number>).has === 'function') {
    return (iter as ReadonlySet<number>).has(stateId)
  }
  for (const s of iter) {
    if (s === stateId) return true
  }
  return false
}

/**
 * 1.13c `D2Client.dll` unit shadow gating (`0x6FB1AA30` / `0x6FB1BA90`, #1722):
 * - `0x6FB1AA3A..0x6FB1AA5D` / `0x6FB1BAA5..0x6FB1BAC8` return without drawing when
 *   `unit+0xC4 & 0x20` is set or `D2Common.#10494(unit, 0x92)` (`STATE_INVIS = 146`) is non-zero.
 * - `0x6FB1AA89..0x6FB1AAA7` resolves state transforms (`D2Common.#10350`) prior to gating.
 * - `UNIT_MONSTER`: gates on `MonStats2.SHADOW` (bit 14); disguised player-model summons (`356/357/417/418`)
 *   cast player shadows while alive.
 * - `UNIT_OBJECT` (`0x6FB1AAF1..0x6FB1AB08`): requires `Objects.txt Draw (+0x150) != 0` and
 *   per-mode `BlocksLight[mode] (+0x118) != 0`.
 */
export function shouldDrawUnitShadow113c(unit: SceneUnitDrawable): boolean {
  if (unit.isCorpse || Boolean((unit as { dead?: boolean }).dead)) return false
  if (typeof unit.flags === 'number' && (unit.flags & 0x20) !== 0) return false
  if (unitHasState113c(unit, STATE_INVIS_113C)) return false
  const unitStates = unit.states ?? (unit as { readonly activeStates?: UnitStatesLike113c }).activeStates
  if (unit.unitKind === 'player') {
    if (unit.mode === 0 || unit.mode === 17) return false
    const eff = resolveEffectiveUnitGfx113c({
      unitType: 'player',
      classId: unit.classId,
      mode: unit.mode,
      activeSeqMode: unit.mode === 18 ? unit.activeSeqMode : undefined,
      states: unitStates,
    })
    const morphClassId =
      eff.transformed && eff.unitType === 'monster'
        ? eff.classId
        : resolveMorphMonsterClassId113c(unit.token)
    if (morphClassId !== undefined) {
      return hasMonStats2Flag(morphClassId, MONSTATS2_FLAGINDEX.SHADOW)
    }
    return true
  }
  if (unit.unitKind === 'monster') {
    if (unit.mode === 0 || unit.mode === 12) return false
    const eff = resolveEffectiveUnitGfx113c({
      unitType: 'monster',
      classId: unit.classId,
      mode: unit.mode,
      activeSeqMode: unit.mode === 14 ? unit.activeSeqMode : undefined,
      states: unitStates,
    })
    if (eff.transformed && eff.unitType === 'player') return true
    return hasMonStats2Flag(eff.classId, MONSTATS2_FLAGINDEX.SHADOW)
  }
  if (unit.unitKind === 'object') {
    const rec = OBJECTS_TXT_113C[unit.classId]
    if (!rec || rec.draw === 0) return false
    const modeIdx = Math.max(0, Math.min(7, Math.floor(unit.mode || 0)))
    return (rec.blocksLight[modeIdx] ?? 0) !== 0
  }
  if (unit.unitKind === 'item') {
    return unit.mode === 3 || unit.mode === 5
  }
  return false
}

/**
 * Visible temporary silhouette + ground-shadow placeholder for alive, visible monsters (or
 * shapeshifted players) whose `.r8` sprite pack is still `'loading'` (#1775).
 *
 * Sized directly from `MONSTER_COF_BOXES_113C` (`getMonsterCofHitBox113c`) so giant bosses like
 * Lister (`#571`, `monster-43-hth.r8` 16.4 MB) or Diablo (`#243`) are immediately visible,
 * targetable, and reactive to hit/tint feedback until the `.r8` pack finishes decoding on a
 * subsequent frame — while never polluting `window.__d2MissingArt` permanent error checks.
 */
export function drawLoadingMonsterPlaceholder113c(
  renderer: SpriteRenderer,
  unit: SceneUnitDrawable,
  effectiveClassId: number,
  nowMs: number,
): void {
  if (unit.isCorpse || Boolean((unit as { dead?: boolean }).dead)) return
  if (unit.unitKind === 'player') {
    if (unit.mode === 0 || unit.mode === 17) return
  } else if (unit.mode === 0 || unit.mode === 12) {
    return
  }
  if (unitHasState113c(unit, STATE_INVIS_113C)) return

  const monRow = MONSTATS_113C_ROWS[effectiveClassId]
  const rawTok = (
    unit.token && !unit.token.startsWith('MON_') ? unit.token : (monRow?.code ?? '')
  )
    .trim()
    .toLowerCase()
  // Skip 1.13c invisible controller/trap dummy tokens (`K9`, `9A`, `mephistospirit` #401).
  if (rawTok === 'k9' || rawTok === '9a' || effectiveClassId === 401) return
  const mk = getMonsterKindByClassId(effectiveClassId)
  if (mk?.nameKey?.toLowerCase() === 'dummy') return

  reportPreloadMiss(
    'monster',
    String(effectiveClassId),
    `Monster art loading for classId=${effectiveClassId} token=${rawTok || unit.token}`,
  )

  const canSolidQuad = typeof renderer.drawSolidQuad === 'function'
  const canSolid = typeof renderer.drawSolid === 'function'
  if (!canSolidQuad && !canSolid) return

  const hitBox =
    unit.hitBox ??
    getMonsterCofHitBox113c(effectiveClassId, unit.mode, undefined, rawTok || undefined)
  // Strip ±16px 1.13c HitTest padding and clamp wide wing/weapon/tail sweeps to core torso bounds.
  const rawW = Math.max(24, hitBox.width - 32)
  const rawH = Math.max(36, hitBox.height - 32)
  const bodyW = Math.max(28, Math.min(72, Math.round(rawW * 0.44)))
  const bodyH = Math.max(40, Math.min(112, Math.round(rawH * 0.72)))
  const altitude = unit.altitude ?? 0
  const boxCenterOffsetX = hitBox.left + hitBox.width * 0.5
  const centerX = Math.round(unit.worldX + Math.max(-12, Math.min(12, boxCenterOffsetX * 0.25)))
  const feetY = Math.round(unit.worldY + FEET_HEIGHT * 0.5)
  const drawY = feetY - bodyH - altitude

  if (shouldDrawUnitShadow113c(unit)) {
    const shadowHalfW = Math.max(15, Math.round(bodyW * 0.56))
    const shadowHalfH = Math.max(8, Math.round(shadowHalfW * 0.5))
    if (canSolidQuad) {
      renderer.drawSolidQuad(
        unit.worldX,
        unit.worldY - shadowHalfH,
        unit.worldX + shadowHalfW,
        unit.worldY,
        unit.worldX - shadowHalfW,
        unit.worldY,
        unit.worldX,
        unit.worldY + shadowHalfH,
        SHADOW_TINT,
        { blendMode: 'normal' },
      )
    } else if (canSolid) {
      renderer.drawSolid(
        Math.round(unit.worldX - shadowHalfW),
        Math.round(unit.worldY - shadowHalfH),
        shadowHalfW * 2,
        shadowHalfH * 2,
        SHADOW_TINT,
        { blendMode: 'normal' },
      )
    }
  }

  const rawRank = unit as {
    readonly isUnique?: boolean | undefined
    readonly isSuperUnique?: boolean | undefined
    readonly superUniqueId?: number | undefined
    readonly bossMods?: readonly number[] | undefined
  }
  const isBossOrUnique = Boolean(
    rawRank.isUnique ||
      rawRank.isSuperUnique ||
      (rawRank.superUniqueId !== undefined && rawRank.superUniqueId >= 0) ||
      (rawRank.bossMods && rawRank.bossMods.length > 0),
  )
  const isHitRecovery = unit.unitKind === 'monster' && unit.mode === 4
  const [r, g, b]: readonly [number, number, number] = isHitRecovery
    ? [1.0, 0.92, 0.78]
    : unit.tintColor
      ? [unit.tintColor[0] / 255, unit.tintColor[1] / 255, unit.tintColor[2] / 255]
      : isBossOrUnique
        ? [0.88, 0.68, 0.3]
        : [0.46, 0.62, 0.8]

  const pulse = 0.9 + 0.1 * Math.sin(nowMs * 0.008)
  const hoverScale = unit.isHovered ? 1.18 : 1.0
  const shadowCoreAlpha = Math.min(0.82, 0.68 * pulse * hoverScale)
  const rimAlpha = Math.min(0.42, (isHitRecovery ? 0.36 : 0.22) * pulse * hoverScale)
  const innerAlpha = Math.min(0.36, (isHitRecovery ? 0.3 : 0.18) * pulse * hoverScale)
  const coreTint: readonly [number, number, number, number] = isHitRecovery
    ? [0.36, 0.32, 0.26, shadowCoreAlpha]
    : [0.08 + r * 0.08, 0.09 + g * 0.08, 0.12 + b * 0.08, shadowCoreAlpha]

  const neckHalfW = Math.max(5, Math.round(bodyW * 0.15))
  const shoulderHalfW = Math.max(11, Math.round(bodyW * 0.44))
  const waistHalfW = Math.max(8, Math.round(bodyW * 0.28))
  const footHalfW = Math.max(9, Math.round(bodyW * 0.32))
  const headHalfW = Math.max(7, Math.round(bodyW * 0.21))
  const neckY = drawY + Math.round(bodyH * 0.22)
  const chestY = drawY + Math.round(bodyH * 0.36)
  const waistY = drawY + Math.round(bodyH * 0.68)
  const bottomY = feetY - altitude

  if (canSolidQuad) {
    // Subtle outer aura rim behind upper torso
    renderer.drawSolidQuad(
      centerX - neckHalfW - 2,
      neckY - 1,
      centerX + neckHalfW + 2,
      neckY - 1,
      centerX - shoulderHalfW - 2,
      chestY + 2,
      centerX + shoulderHalfW + 2,
      chestY + 2,
      [r, g, b, rimAlpha],
      { blendMode: 'normal' },
    )
    // Upper chest / sloped shoulders (neck -> broad shoulders)
    renderer.drawSolidQuad(
      centerX - neckHalfW,
      neckY,
      centerX + neckHalfW,
      neckY,
      centerX - shoulderHalfW,
      chestY,
      centerX + shoulderHalfW,
      chestY,
      coreTint,
      { blendMode: 'normal' },
    )
    // Mid torso (broad shoulders -> tapered waist)
    renderer.drawSolidQuad(
      centerX - shoulderHalfW,
      chestY,
      centerX + shoulderHalfW,
      chestY,
      centerX - waistHalfW,
      waistY,
      centerX + waistHalfW,
      waistY,
      coreTint,
      { blendMode: 'normal' },
    )
    // Lower stance / legs (waist -> grounded feet)
    renderer.drawSolidQuad(
      centerX - waistHalfW,
      waistY,
      centerX + waistHalfW,
      waistY,
      centerX - footHalfW,
      bottomY,
      centerX + footHalfW,
      bottomY,
      coreTint,
      { blendMode: 'normal' },
    )
    // Dark gothic head / horned crest diamond
    const headMidY = Math.round((drawY + neckY + 3) * 0.5)
    renderer.drawSolidQuad(
      centerX,
      drawY,
      centerX + headHalfW,
      headMidY,
      centerX - headHalfW,
      headMidY,
      centerX,
      neckY + 3,
      coreTint,
      { blendMode: 'normal' },
    )
    // Subtle additive soul-ember diamond in chest center
    const emberHalfW = Math.max(5, Math.round(bodyW * 0.18))
    const emberTopY = neckY + 3
    const emberMidY = chestY + 2
    const emberBotY = waistY - 2
    renderer.drawSolidQuad(
      centerX,
      emberTopY,
      centerX + emberHalfW,
      emberMidY,
      centerX - emberHalfW,
      emberMidY,
      centerX,
      emberBotY,
      [r, g, b, innerAlpha],
      { blendMode: 'additive' },
    )
  } else if (canSolid) {
    renderer.drawSolid(
      centerX - shoulderHalfW,
      drawY,
      shoulderHalfW * 2,
      bodyH,
      coreTint,
      { blendMode: 'normal' },
    )
    const innerHalfW = Math.max(4, Math.round(bodyW * 0.16))
    const innerH = Math.max(12, Math.round(bodyH * 0.42))
    renderer.drawSolid(
      centerX - innerHalfW,
      chestY,
      innerHalfW * 2,
      innerH,
      [r, g, b, innerAlpha],
      { blendMode: 'additive' },
    )
  }
}

const meshSkinLooksByModel = new WeakMap<MeshSkinModel, Map<string, MeshSkinLook | null>>()

const NO_MESH_SKIN_ATTACHMENTS: readonly MeshSkinAttachment[] = Object.freeze([])

/**
 * What a paper-doll model wears for a drawable's selection key: the look (`null`: the model's
 * default) and the weapon pack models attached to its hands. A unique weapon whose pack model is
 * loaded replaces the family model of that hand; until then (or without a pack) the family model
 * and its quality glow are shown.
 */
function resolveMeshSkinUnitDress(
  renderer: SpriteRenderer,
  skinService: CharacterSkinService | null,
  model: MeshSkinModel,
  paperdollKey: string | undefined,
): { readonly look: MeshSkinLook | null; readonly attachments: readonly MeshSkinAttachment[] } {
  const doll = model.paperdoll
  if (doll === null || paperdollKey === undefined) return { look: null, attachments: NO_MESH_SKIN_ATTACHMENTS }
  const decoded = decodeMeshPaperdollSelection(paperdollKey)
  const points = doll.attachments
  let attachments = NO_MESH_SKIN_ATTACHMENTS
  let weaponAttached = false
  let offhandAttached = false
  if (points !== null && skinService !== null) {
    const ids = meshPaperdollUniqueWeapons(decoded)
    const list: MeshSkinAttachment[] = []
    if (ids.weapon !== null) {
      const weapon = skinService.getMeshSkinWeapon(renderer, points.pack, ids.weapon)
      if (weapon !== null && weapon !== 'loading') {
        list.push({ gpu: weapon.gpu, point: points[weapon.hand], mirror: false })
        weaponAttached = true
      }
    }
    if (ids.offhand !== null) {
      const weapon = skinService.getMeshSkinWeapon(renderer, points.pack, ids.offhand)
      if (weapon !== null && weapon !== 'loading') {
        // A second weapon is the mirror image of the right-hand model, held in the left hand.
        list.push({ gpu: weapon.gpu, point: points.left, mirror: true })
        offhandAttached = true
      }
    }
    if (list.length > 0) attachments = list
  }
  let looks = meshSkinLooksByModel.get(model)
  if (!looks) {
    looks = new Map()
    meshSkinLooksByModel.set(model, looks)
  }
  const lookKey = weaponAttached || offhandAttached ? `${paperdollKey}|${weaponAttached ? 'w' : ''}${offhandAttached ? 'o' : ''}` : paperdollKey
  let look = looks.get(lookKey)
  if (look === undefined) {
    const selection = applyMeshPaperdollUniqueLooks(decoded, { weapon: weaponAttached, offhand: offhandAttached })
    look = resolveMeshSkinLook(model, selection, meshPaperdollGlowBySlot(selection))
    looks.set(lookKey, look)
  }
  return { look, attachments }
}

/** How a mesh skin clip should be played this frame. */
interface MeshSkinPlaySpec {
  readonly entry: LoadedMeshSkinClip
  readonly mode: MeshSkinPlayMode
  readonly timeMs?: number | undefined
  readonly rate?: number | undefined
  /** Locomotion loops follow the unit's measured on-screen speed when the clip has a ground speed. */
  readonly locomotion: boolean
}

/**
 * Pose, render and draw one unit with a real-time mesh skin: the model is rendered into an
 * offscreen impostor cell, which is then drawn like any RGBA sprite frame (shadow, tint, glow).
 *
 * @returns `false` when no impostor could be produced this frame (the caller draws vanilla art).
 */
function drawMeshSkinUnit(
  renderer: SpriteRenderer,
  unit: SceneUnitDrawable,
  runtime: MeshSkinRuntime,
  meshUnit: LoadedMeshSkinUnit,
  unitKey: string,
  play: MeshSkinPlaySpec,
  nowMs: number,
  glowTintRgb: readonly [number, number, number] | null,
  skinService: CharacterSkinService | null = null,
): boolean {
  runtime.meshRenderer.beginFrame(nowMs)
  runtime.animator.prune(nowMs)
  const spec = meshUnit.spec
  const moveSpeed = play.entry.meta.moveSpeed ?? 0
  const posed = runtime.animator.play({
    unitKey,
    model: meshUnit.model,
    clip: play.entry.clip,
    mode: play.mode,
    timeMs: play.timeMs,
    rate: play.rate,
    naturalSpeedPx: play.locomotion && moveSpeed > 0 ? moveSpeed * spec.pxPerUnit : 0,
    nowMs,
    dir64: unit.direction,
    worldX: unit.worldX,
    worldY: unit.worldY,
  })
  const dress = resolveMeshSkinUnitDress(renderer, skinService, meshUnit.model, unit.meshPaperdoll)
  const impostor = runtime.meshRenderer.drawImpostor(
    meshUnit.gpu,
    posed.pose,
    posed.dir64,
    spec.pxPerUnit,
    spec.box,
    dress.look,
    dress.attachments,
  )
  if (impostor === null) return false

  const frame = impostor.frame
  const drawW = spec.box.width
  const drawH = spec.box.height
  const altitude = unit.altitude ?? 0
  const drawX = unit.worldX - spec.box.footX
  const groundDrawY = unit.worldY - spec.box.footY
  const drawY = groundDrawY - altitude
  const isFaded =
    Boolean(unit.isFaded) ||
    unit.blendMode === 'trans50' ||
    unit.overlays.some((o) => o.token.toLowerCase() === 'fade')
  const baseAlpha = isFaded ? 0.55 : 1.0

  const rgbaRowTint = resolveRgbaPaletteRowTint(unit.paletteRow)
  let rMul = 1.0
  let gMul = 1.0
  let bMul = 1.0
  let hasRgbTint = false
  if (rgbaRowTint !== null) {
    rMul = rgbaRowTint[0]
    gMul = rgbaRowTint[1]
    bMul = rgbaRowTint[2]
    hasRgbTint = true
  } else if (unit.tintColor) {
    rMul = unit.tintColor[0] / 255
    gMul = unit.tintColor[1] / 255
    bMul = unit.tintColor[2] / 255
    hasRgbTint = true
  }
  const tint = hasRgbTint || isFaded ? ([rMul, gMul, bMul, baseAlpha] as const) : undefined

  if (shouldDrawUnitShadow113c(unit) && meshUnit.shadowScale > 0) {
    // The shadow is cast by the part of the impostor above the ground line; the box extends below
    // the feet (room for sprawled death poses), which must not shift the shadow's ground contact.
    const aboveGround = spec.box.footY / spec.box.height
    const shadowFrame = { ...frame, height: Math.max(1, Math.round(frame.height * aboveGround)) }
    const shW = Math.max(1, Math.round(drawW * meshUnit.shadowScale))
    const shH = Math.max(1, Math.round(spec.box.footY * meshUnit.shadowScale))
    const shX = Math.round(drawX + (drawW - shW) * 0.5)
    const shY = Math.round(unit.worldY + meshUnit.shadowOffsetY - shH)
    drawUnitPerspectiveShadow(renderer, shadowFrame, shX, shY, frame.atlas, shW, shH, unit.worldY + meshUnit.shadowOffsetY)
  }

  renderer.draw(frame, drawX, drawY, {
    width: drawW,
    height: drawH,
    elevationY: Math.max(0, drawH - 16),
    ...(tint ? { tint } : {}),
    ...(isFaded ? { blendMode: 'trans50' } : {}),
  })

  if (impostor.glowFrame !== null) {
    const glowTint: readonly [number, number, number, number] | undefined = glowTintRgb
      ? [glowTintRgb[0], glowTintRgb[1], glowTintRgb[2], baseAlpha]
      : isFaded
        ? [1, 1, 1, baseAlpha]
        : undefined
    renderer.draw(impostor.glowFrame, drawX, drawY, {
      width: drawW,
      height: drawH,
      blendMode: 'additive',
      ...(glowTint ? { tint: glowTint } : {}),
    })
  }
  return true
}

/**
 * Draw a player with the selected real-time mesh skin. Clip choice and action timing mirror the
 * sprite skin path (1.13c mode, step speed and action frame decide; the model only follows).
 */
function drawPlayerMeshSkin(
  renderer: SpriteRenderer,
  unit: SceneUnitDrawable,
  skinService: CharacterSkinService,
  classToken: PlayerClassToken,
  nowMs: number,
  morphToken: string | null = null,
): boolean {
  // A shape-shifted player is drawn with the skin's model for that morph: one fixed look, so no
  // paper-doll, no weapon clip variants and no skill sequences (every attack is the morph's swing).
  const meshUnit =
    morphToken !== null
      ? skinService.getMeshSkinMorphUnit(renderer, classToken, morphToken)
      : skinService.getMeshSkinUnit(renderer, classToken, null)
  if (meshUnit === null || meshUnit === 'loading') return false
  const isMorph = morphToken !== null

  // Derive modeToken from unit.mode so non-morphed mesh-skin players still execute the
  // multi-frame `modeToken === 'sq'` sequence path (`D2Common.#10175` 0x6FD7F1B0).
  const modeToken = PLR_MODES[unit.mode]?.token.toLowerCase() ?? 'nu'
  // A morph model has its own skeleton, so it animates under its own key.
  const unitKey = isMorph ? `player:${unit.unitId}:${morphToken}` : `player:${unit.unitId}`
  const isHeldCorpse = Boolean(unit.isCorpse) && modeToken !== 'dt'
  let rawKey = isHeldCorpse ? 'dd' : modeToken
  let sequenceProgress: number | null = null
  if (!unit.isCorpse && isMorph) {
    const morphClassId = resolveMorphMonsterClassId113c(morphToken)
    const morphBaseMode = unit.mode === 18 && unit.activeSeqMode !== undefined ? unit.activeSeqMode : unit.mode
    const monMode = playerToMonsterMode113c(morphBaseMode, morphClassId)
    rawKey = MONSTER_MODE_TOKENS_113C[monMode] ?? 'nu'
  } else if (!unit.isCorpse && modeToken === 'sq') {
    const seqSkillId = unit.castState?.skillId ?? (unit.classId === 1 ? 49 : 0)
    const seqWClass = unit.equipmentAppearance?.wclass ?? 'hth'
    const seqStartedAtMs = resolveOneShotStartMs(
      unitKey,
      `sq:${seqSkillId}`,
      unit.animStartedAtMs ?? unit.castState?.startedAtMs,
      nowMs,
    )
    const resolvedSeq = resolveSkillSequenceFrame(
      seqSkillId,
      seqWClass,
      Math.floor(Math.max(0, nowMs - seqStartedAtMs) / 40),
      unit.animStepSpeed256 ?? unit.castState?.stepSpeed256 ?? 256,
    )
    rawKey =
      resolvedSeq?.clipKey ??
      (unit.activeSeqMode !== undefined
        ? (PLAYER_MODE_TOKENS_113C[unit.activeSeqMode] ?? (unit.classId === 1 ? 's1' : 'a1'))
        : (unit.classId === 1 ? 's1' : 'a1'))
    if (resolvedSeq) {
      const seqFrames = Math.max(1, getCharAnimClip113c(unit.classId, resolvedSeq.clipKey).frames)
      sequenceProgress = Math.min(1, resolvedSeq.frameIndex / seqFrames)
    }
  }

  const baseClipKey = resolveSkinClipKey(classToken, rawKey, meshUnit.clips)
  const clipKey =
    baseClipKey !== null && unit.meshPaperdoll !== undefined && !isMorph
      ? resolveMeshWeaponClipKey(baseClipKey, decodeMeshPaperdollSelection(unit.meshPaperdoll).weapon, meshUnit.clips)
      : baseClipKey
  const entry = clipKey ? meshUnit.clips[clipKey] : undefined
  if (!entry) return false
  const durationMs = entry.clip.durationMs

  let play: MeshSkinPlaySpec
  if (isHeldCorpse || rawKey === 'dd') {
    oneShotStartMsByUnitKey.delete(unitKey)
    play = { entry, mode: 'hold-end', locomotion: false }
  } else if (sequenceProgress !== null) {
    play = { entry, mode: 'oneshot', timeMs: sequenceProgress * durationMs, locomotion: false }
  } else {
    const canonicalClip = getCharAnimClip113c(unit.classId, rawKey)
    const isLocomotion = rawKey === 'wl' || rawKey === 'tw' || rawKey === 'rn'
    const loops = !unit.isCorpse && rawKey !== 'dt' && (isLocomotion || rawKey === 'nu' || rawKey === 'tn')
    if (loops) {
      oneShotStartMsByUnitKey.delete(unitKey)
      let rate = 1
      if (isLocomotion) {
        const baseSpeed = resolvePlayerLocomotionBaseSpeed256(rawKey, canonicalClip.speed > 0 ? canonicalClip.speed : 256)
        const stepSpeed256 =
          unit.animStepSpeed256 ??
          unit.castState?.stepSpeed256 ??
          computeLocomotionStepSpeed256(
            baseSpeed > 0 ? baseSpeed : 213,
            computeMoveVelocityPercent113c({ stat67: unit.velocityPercent, running: rawKey === 'rn' }),
          )
        if (baseSpeed > 0 && stepSpeed256 > 0) rate = stepSpeed256 / baseSpeed
      }
      play = { entry, mode: 'loop', rate, locomotion: isLocomotion }
    } else {
      const baseSpeed = canonicalClip.speed > 0 ? canonicalClip.speed : 256
      const stepSpeed256 =
        unit.animStepSpeed256 ??
        unit.castState?.stepSpeed256 ??
        computeStepSpeed256(baseSpeed, unit.animEffRate ?? unit.castState?.effRate ?? 0)
      const startedAtMs = resolveOneShotStartMs(
        unitKey,
        rawKey,
        unit.animStartedAtMs ?? unit.castState?.startedAtMs,
        nowMs,
      )
      // 1.13c advances `stepSpeed256 / 256` animation frames per 40 ms tick over `frames` frames.
      const frames = Math.max(1, canonicalClip.frames)
      const framesElapsed = ((Math.max(0, nowMs - startedAtMs) / 40) * Math.max(32, stepSpeed256)) / 256
      const gameActionAt =
        canonicalClip.actionFrame > 0 && canonicalClip.actionFrame < frames
          ? canonicalClip.actionFrame / frames
          : undefined
      play = {
        entry,
        mode: 'oneshot',
        timeMs: resolveMeshSkinOneShotTimeMs(durationMs, framesElapsed / frames, gameActionAt, entry.meta.actionAt),
        locomotion: false,
      }
    }
  }

  return drawMeshSkinUnit(
    renderer, unit, skinService.getMeshSkinRuntime(renderer), meshUnit, unitKey, play, nowMs, null,
    isMorph ? null : skinService,
  )
}

/** Draw a player-owned summon with its owner's real-time mesh skin (same timing rules as the sprite path). */
function drawMinionMeshSkin(
  renderer: SpriteRenderer,
  unit: SceneUnitDrawable,
  skinService: CharacterSkinService,
  ownerClassToken: PlayerClassToken,
  minionKey: string,
  nowMs: number,
): boolean {
  const meshUnit = skinService.getMeshSkinUnit(renderer, ownerClassToken, minionKey)
  if (meshUnit === null || meshUnit === 'loading') return false

  const unitKey = `monster:${unit.unitId}`
  const isMoving = unit.mode === 2 || unit.mode === 15
  const skillId = unit.castState?.skillId ?? unit.lastSkillId
  let sequenceStep: ResolvedMonsterSequenceFrame113c | undefined
  if (!unit.isCorpse && unit.mode === 14) {
    const seqStartedAtMs = resolveOneShotStartMs(
      unitKey,
      'sq',
      unit.animStartedAtMs ?? unit.castState?.startedAtMs,
      nowMs,
    )
    sequenceStep = resolveMonsterSequenceFrame113c(
      unit.classId,
      Math.max(0, nowMs - seqStartedAtMs),
      unit.animStepSpeed256 ?? unit.castState?.stepSpeed256 ?? 256,
      skillId,
    )
  }
  const rawKey = unit.isCorpse
    ? unit.mode === 0
      ? 'dt'
      : 'dd'
    : (sequenceStep?.clipKey ?? MONSTER_MODE_TO_CLIP[unit.mode] ?? (isMoving ? 'wl' : 'nu'))
  const clipKey = resolveMinionClipKey(rawKey, meshUnit.clips)
  const entry = clipKey ? meshUnit.clips[clipKey] : undefined
  if (!entry || clipKey === null) return false
  const durationMs = entry.clip.durationMs

  let play: MeshSkinPlaySpec
  if ((unit.isCorpse && rawKey !== 'dt') || rawKey === 'dd' || clipKey === 'dd') {
    oneShotStartMsByUnitKey.delete(unitKey)
    play = { entry, mode: 'hold-end', locomotion: false }
  } else if (sequenceStep !== undefined) {
    const baseCount = Math.max(1, getMonsterModeBaseFrameCount113c(unit.classId, 14, skillId))
    play = {
      entry,
      mode: 'oneshot',
      timeMs: Math.min(1, sequenceStep.frameIndex / baseCount) * durationMs,
      locomotion: false,
    }
  } else if (!unit.isCorpse && rawKey !== 'dt' && entry.meta.loop) {
    oneShotStartMsByUnitKey.delete(unitKey)
    play = { entry, mode: 'loop', locomotion: clipKey === 'wl' || clipKey === 'rn' }
  } else {
    const unitStepSpeed256 = unit.animStepSpeed256 ?? unit.castState?.stepSpeed256
    const startedAtMs = resolveOneShotStartMs(
      unitKey,
      clipKey,
      unit.animStartedAtMs ?? unit.castState?.startedAtMs,
      nowMs,
    )
    const elapsedMs = Math.max(0, nowMs - startedAtMs)
    // With a known 1.13c step speed the clip is fitted to the gameplay duration; otherwise it
    // plays at its own natural length.
    const progress =
      unitStepSpeed256 !== undefined
        ? ((elapsedMs / 40) * Math.max(1, unitStepSpeed256)) /
          256 /
          Math.max(1, getMonsterModeBaseFrameCount113c(unit.classId, unit.mode, skillId))
        : elapsedMs / durationMs
    play = {
      entry,
      mode: 'oneshot',
      timeMs: resolveMeshSkinOneShotTimeMs(durationMs, progress),
      locomotion: false,
    }
  }

  return drawMeshSkinUnit(
    renderer,
    unit,
    skinService.getMeshSkinRuntime(renderer),
    meshUnit,
    unitKey,
    play,
    nowMs,
    minionKey === 'necromage' ? resolveNecromageElementGlowTint(unit.compVariants) : null,
  )
}

export function drawSceneUnitDrawable(
  renderer: SpriteRenderer,
  unit: SceneUnitDrawable,
  ctx: SceneSourceRenderContext,
  nowMs: number,
  actId: number,
): void {
  // 1.13c UNITFLAGEX_NODRAW (0x40000, e.g. state 150 vine_beast 0x6FB22280 / state 99 redeemed 0x6FB239C0):
  // suppress unit sprite rendering across all unit kinds when clientNoDraw is active.
  if ((unit as { clientNoDraw?: boolean }).clientNoDraw === true) {
    return
  }
  if (unit.unitKind === 'player') {
    const tokenLower = unit.token.toLowerCase()
    const effPlayer = resolveEffectiveUnitGfx113c({
      unitType: 'player',
      classId: unit.classId,
      mode: unit.mode,
      activeSeqMode: unit.mode === 18 ? unit.activeSeqMode : undefined,
      states: unit.states ?? (unit as { readonly activeStates?: UnitStatesLike113c }).activeStates,
    })
    const resolvedMorphClassId =
      effPlayer.transformed && effPlayer.unitType === 'monster'
        ? effPlayer.classId
        : resolveMorphMonsterClassId113c(tokenLower)
    const isTransformedMorph = resolvedMorphClassId !== undefined

    // Character Skin Override (non-1.13c opt-in capability; zero work when disabled)
    const skinService = ctx.characterSkinService ?? getGlobalCharacterSkinService()
    const skinCfg = skinService.getConfig()
    if (skinCfg.enabled) {
      const isSelfPlayer =
        unit.isLocalPlayer === true ||
        (unit.isLocalPlayer !== false &&
          (ctx.activePlayerUnitId === undefined || unit.unitId === ctx.activePlayerUnitId))
      const skinApplies = skinCfg.scope === 'class' || isSelfPlayer
      const skinClassToken = skinApplies
        ? resolvePlayerClassTokenForUnit(unit.classId, unit.token)
        : null
      if (skinClassToken !== null && skinService.getSelectedSkinId(skinClassToken) !== null) {
        const selectedManifest = skinService.peekSelectedManifest(skinClassToken)
        const isMeshSkin =
          selectedManifest !== null && selectedManifest !== 'loading' && selectedManifest.format === 'mesh'
        // A mesh skin with its own model for this morph shows it, unless the player asked for the
        // vanilla morph sprites.
        if (
          isMeshSkin &&
          isTransformedMorph &&
          skinCfg.morphPolicy !== 'vanilla-morph' &&
          selectedManifest.morphs?.[tokenLower] !== undefined
        ) {
          if (drawPlayerMeshSkin(renderer, unit, skinService, skinClassToken, nowMs, tokenLower)) return
        } else if (
          isMeshSkin &&
          (!isTransformedMorph || shouldSkinOverrideMorph(selectedManifest, skinCfg.morphPolicy)) &&
          drawPlayerMeshSkin(renderer, unit, skinService, skinClassToken, nowMs)
        ) {
          return
        }
        const skinArt =
          isMeshSkin || selectedManifest === 'loading'
            ? null
            : skinService.getCharacterSkinArt(renderer, skinClassToken)
        if (
          skinArt !== null &&
          skinArt !== 'loading' &&
          (!isTransformedMorph || shouldSkinOverrideMorph(skinArt.manifest, skinCfg.morphPolicy))
        ) {
          const modeToken = PLR_MODES[unit.mode]?.token.toLowerCase() ?? 'nu'
          const unitKey = `player:${unit.unitId}`
          let resolvedSeq: ReturnType<typeof resolveSkillSequenceFrame> = null
          let rawRequestedKey = unit.isCorpse && modeToken !== 'dt' ? 'dd' : modeToken
          if (!unit.isCorpse && modeToken === 'sq') {
            const seqSkillId = unit.castState?.skillId ?? (unit.classId === 1 ? 49 : 0)
            const seqWClass = unit.equipmentAppearance?.wclass ?? 'hth'
            const prelimStepSpeed256 =
              unit.animStepSpeed256 ?? unit.castState?.stepSpeed256 ?? 256
            const seqStartedAtMs = resolveOneShotStartMs(
              unitKey,
              `sq:${seqSkillId}`,
              unit.animStartedAtMs ?? unit.castState?.startedAtMs,
              nowMs,
            )
            const elapsedTicks = Math.floor(Math.max(0, nowMs - seqStartedAtMs) / 40)
            resolvedSeq = resolveSkillSequenceFrame(
              seqSkillId,
              seqWClass,
              elapsedTicks,
              prelimStepSpeed256,
            )
            rawRequestedKey = resolvedSeq?.clipKey ?? (unit.classId === 1 ? 's1' : 'a1')
          }

          const resolvedClipKey = resolveSkinClipKey(skinClassToken, rawRequestedKey, skinArt.clips)
          const clip = resolvedClipKey ? skinArt.clips[resolvedClipKey] : undefined
          if (clip) {
            const canonicalClip = getCharAnimClip113c(
              unit.classId,
              resolvedClipKey ?? rawRequestedKey,
            )
            const baseSpeed = resolvePlayerLocomotionBaseSpeed256(
              rawRequestedKey,
              (clip.speed > 0 ? clip.speed : canonicalClip?.speed) ?? 256,
            )
            const dirCount = Math.max(1, clip.directions || skinArt.manifest.directions)
            const direction = dir64ToClipDirection(unit.direction, dirCount)
            const groupIndex = clip.group + direction
            const group = skinArt.groups[groupIndex] ?? skinArt.groups[0]
            const frameCount = Math.max(1, group?.length ?? 1)
            let frameIndex = 0

            if ((unit.isCorpse && modeToken !== 'dt') || rawRequestedKey === 'dd') {
              oneShotStartMsByUnitKey.delete(unitKey)
              frameIndex = frameCount - 1
            } else if (resolvedSeq) {
              frameIndex = Math.max(0, Math.min(frameCount - 1, resolvedSeq.frameIndex))
            } else {
              const shouldLoop =
                !unit.isCorpse &&
                rawRequestedKey !== 'dd' &&
                rawRequestedKey !== 'dt' &&
                (clip.loop !== undefined
                  ? clip.loop
                  : (canonicalClip?.loop ??
                    (rawRequestedKey === 'nu' ||
                      rawRequestedKey === 'tn' ||
                      rawRequestedKey === 'wl' ||
                      rawRequestedKey === 'tw' ||
                      rawRequestedKey === 'rn')))
              const isLocomotionClip =
                rawRequestedKey === 'wl' || rawRequestedKey === 'tw' || rawRequestedKey === 'rn'
              const fallbackStepSpeed256 = isLocomotionClip
                ? computeLocomotionStepSpeed256(
                    baseSpeed > 0 ? baseSpeed : 213,
                    computeMoveVelocityPercent113c({
                      stat67: unit.velocityPercent,
                      running: rawRequestedKey === 'rn',
                    }),
                  )
                : computeStepSpeed256(
                    baseSpeed > 0 ? baseSpeed : 256,
                    unit.animEffRate ?? unit.castState?.effRate ?? 0,
                  )
              const stepSpeed256 =
                unit.animStepSpeed256 ?? unit.castState?.stepSpeed256 ?? fallbackStepSpeed256
              if (shouldLoop) {
                oneShotStartMsByUnitKey.delete(unitKey)
                frameIndex = computeAnimFrameIndex({
                  frameCount,
                  stepSpeed256,
                  loop: true,
                  nowMs,
                  minStepSpeed256: isLocomotionClip ? 0 : 32,
                })
              } else {
                const startedAtMs = resolveOneShotStartMs(
                  unitKey,
                  rawRequestedKey,
                  unit.animStartedAtMs ?? unit.castState?.startedAtMs,
                  nowMs,
                )
                frameIndex = computeAnimFrameIndex({
                  frameCount,
                  stepSpeed256,
                  loop: false,
                  nowMs,
                  startedAtMs,
                  skillId: unit.castState?.skillId,
                  actionFrame: canonicalClip?.actionFrame,
                })
              }
            }

            const frame = group?.[frameIndex] ?? group?.[0]
            if (frame !== undefined) {
              const scale = skinArt.renderScale
              const drawW = Math.max(1, Math.round(frame.width * scale))
              const drawH = Math.max(1, Math.round(frame.height * scale))
              const altitude = unit.altitude ?? 0
              const drawX =
                frame.anchorX !== undefined
                  ? unit.worldX + Math.round(frame.anchorX * scale)
                  : unit.worldX - drawW / 2
              const groundDrawY =
                frame.anchorY !== undefined
                  ? unit.worldY + Math.round(frame.anchorY * scale)
                  : unit.worldY - drawH + FEET_HEIGHT / 2
              const drawY = groundDrawY - altitude
              const isFaded =
                Boolean(unit.isFaded) ||
                unit.blendMode === 'trans50' ||
                unit.overlays.some((o) => o.token.toLowerCase() === 'fade')
              const baseAlpha = isFaded ? 0.55 : 1.0

              const rgbaRowTint = resolveRgbaPaletteRowTint(unit.paletteRow)
              let rMul = 1.0
              let gMul = 1.0
              let bMul = 1.0
              let hasRgbTint = false
              if (rgbaRowTint !== null) {
                rMul *= rgbaRowTint[0]
                gMul *= rgbaRowTint[1]
                bMul *= rgbaRowTint[2]
                hasRgbTint = true
              } else if (unit.tintColor) {
                rMul *= unit.tintColor[0] / 255
                gMul *= unit.tintColor[1] / 255
                bMul *= unit.tintColor[2] / 255
                hasRgbTint = true
              }
              const tint =
                hasRgbTint || isFaded
                  ? ([rMul, gMul, bMul, baseAlpha] as const)
                  : undefined

              if (shouldDrawUnitShadow113c(unit) && skinArt.shadowScale > 0) {
                const shW = Math.max(1, Math.round(drawW * skinArt.shadowScale))
                const shH = Math.max(1, Math.round(drawH * skinArt.shadowScale))
                const shX = Math.round(drawX + (drawW - shW) * 0.5)
                const shY = Math.round(groundDrawY + skinArt.shadowOffsetY + (drawH - shH))
                drawUnitPerspectiveShadow(
                  renderer,
                  frame,
                  shX,
                  shY,
                  frame.atlas ?? skinArt.handle,
                  shW,
                  shH,
                  unit.worldY + skinArt.shadowOffsetY,
                )
              }

              renderer.draw(frame, drawX, drawY, {
                atlas: frame.atlas ?? skinArt.handle,
                width: drawW,
                height: drawH,
                elevationY: Math.max(0, drawH - 16),
                ...(tint ? { tint } : {}),
                ...(isFaded ? { blendMode: 'trans50' } : {}),
              })

              if (skinArt.glowGroups !== undefined) {
                const glowClipKey =
                  skinArt.glowClips && resolvedClipKey
                    ? resolveSkinClipKey(skinClassToken, resolvedClipKey, skinArt.glowClips)
                    : null
                const glowClip =
                  glowClipKey && skinArt.glowClips ? skinArt.glowClips[glowClipKey] : undefined
                const glowGroupIdx = (glowClip ? glowClip.group : clip.group) + direction
                const glowGroup = skinArt.glowGroups[glowGroupIdx] ?? skinArt.glowGroups[groupIndex]
                const glowFrame = glowGroup?.[frameIndex] ?? glowGroup?.[0]
                if (glowFrame !== undefined && (glowFrame.width > 1 || glowFrame.height > 1)) {
                  const gw = Math.max(1, Math.round(glowFrame.width * scale))
                  const gh = Math.max(1, Math.round(glowFrame.height * scale))
                  const gx =
                    glowFrame.anchorX !== undefined
                      ? unit.worldX + Math.round(glowFrame.anchorX * scale)
                      : drawX
                  const gy =
                    (glowFrame.anchorY !== undefined
                      ? unit.worldY + Math.round(glowFrame.anchorY * scale)
                      : groundDrawY) - altitude
                  renderer.draw(glowFrame, gx, gy, {
                    atlas: glowFrame.atlas ?? skinArt.glowPageHandles?.[0] ?? skinArt.handle,
                    width: gw,
                    height: gh,
                    blendMode: 'additive',
                    ...(isFaded ? { tint: [1, 1, 1, baseAlpha] } : {}),
                  })
                }
              }
              return
            }
          }
        }
      }
    }

    if (resolvedMorphClassId !== undefined) {
      const morphClassId = resolvedMorphClassId
      let art: LoadedMonsterArt | undefined
      let morphLoading = false
      if (ctx.entityArtCache) {
        const cacheRes = ctx.entityArtCache.getMonsterArt(morphClassId, actId)
        if (cacheRes === 'loading') {
          morphLoading = true
        } else if (cacheRes !== 'missing') {
          art = cacheRes
        }
      }
      if (art === undefined) {
        art = resolveOnlineMonsterArt({ ...unit, classId: morphClassId }, ctx.monsterArtMap)
      }
      if (art === undefined && morphLoading) {
        drawLoadingMonsterPlaceholder113c(renderer, unit, morphClassId, nowMs)
        return
      }
      if (art !== undefined) {
        const effectiveBaseMode =
          unit.mode === 18 && unit.activeSeqMode !== undefined ? unit.activeSeqMode : unit.mode
        const isMoving = effectiveBaseMode === 2 || effectiveBaseMode === 3 || effectiveBaseMode === 6
        // Per D2Client 0x6FAB1AF0 -> D2Common.#10175 + #10350 (`0x6FD9F780`, table `0x6FDE3088`):
        // canonical PlrMode -> MonMode mapping with exact MonStats2 mode-presence fallback chain.
        const resolvedMonMode = playerToMonsterMode113c(effectiveBaseMode, morphClassId, art.clips)
        const morphClip = MONSTER_MODE_TOKENS_113C[resolvedMonMode] ?? 'nu'
        const requestedClipKey = unit.isCorpse
          ? (art.clips?.dd ? 'dd' : art.clips?.dt ? 'dt' : 'nu')
          : (art.clips?.[morphClip] ? morphClip : (isMoving && art.clips?.wl ? 'wl' : 'nu'))
        const clip = art.clips?.[requestedClipKey] ?? art.clips?.nu ?? art.clips?.wl
        if (clip) {
          const dirCount = Math.max(1, clip.directions || art.directions)
          const direction = dir64ToClipDirection(unit.direction, dirCount)
          const baseGroup = clip.group
          const groupIndex = baseGroup + direction
          const group = art.groups[groupIndex] ?? art.groups[0]
          const frameCount = Math.max(1, group?.length ?? 1)
          const unitKey = `player:${unit.unitId}`
          const shouldLoop = (requestedClipKey as string) === 'nu' || (requestedClipKey as string) === 'wl' || (requestedClipKey as string) === 'rn'
          // Shapeshifted players animate via the MONSTER branch of #10819 (0x6FD83331):
          // base = MonStats Run/WalkAnimSpeed, scaled by the move velocity percent — the
          // engine still posts the +50% run temp stat for shapeshifted RUN
          // (UNITS_SetAnimStartFrame, Units.cpp:751-754). AnimData clip speeds are not used
          // for locomotion (issue #869 Diff 5).
          const morphMoving = unit.mode === 2 || unit.mode === 3 || unit.mode === 6
          const morphPathRec = morphMoving ? getMonsterPathRecord(morphClassId) : null
          const morphStepSpeed256 = morphPathRec
            ? computeLocomotionStepSpeed256(
                unit.mode === 3 ? morphPathRec.runAnimSpeed : morphPathRec.walkAnimSpeed,
                computeMoveVelocityPercent113c({
                  stat67: unit.velocityPercent,
                  running: unit.mode === 3,
                }),
              )
            : computeStepSpeed256(clip.speed || 16, unit.animEffRate ?? unit.castState?.effRate ?? 0)
          // If `unit.animStepSpeed256` was resolved by `ClientWorld` with `morphMonsterClassId`
          // (including local equipment FRW & armor speed penalty), prefer it; if a caller
          // passed an unmorphed human locomotion speed (213 walk / 151 naked run when no FRW)
          // or left `animStepSpeed256` unset, use `morphStepSpeed256`.
          const humanLocomotionStepSpeed = morphMoving
            ? computeLocomotionStepSpeed256(
                unit.mode === 3 ? 101 : 213,
                computeMoveVelocityPercent113c({
                  stat67: unit.velocityPercent,
                  running: unit.mode === 3,
                }),
              )
            : undefined
          const resolvedMorphAnimStepSpeed =
            morphMoving &&
            unit.animStepSpeed256 !== undefined &&
            unit.animStepSpeed256 === humanLocomotionStepSpeed &&
            unit.animStepSpeed256 !== morphStepSpeed256
              ? morphStepSpeed256
              : unit.animStepSpeed256
          const stepSpeed256 = morphMoving
            ? (resolvedMorphAnimStepSpeed ?? morphStepSpeed256)
            : (unit.animStepSpeed256 ?? unit.castState?.stepSpeed256 ?? morphStepSpeed256)
          let frameIndex = 0
          if (shouldLoop) {
            oneShotStartMsByUnitKey.delete(unitKey)
            frameIndex = computeAnimFrameIndex({
              frameCount,
              stepSpeed256,
              loop: true,
              nowMs,
              minStepSpeed256: morphMoving ? 0 : 32,
            })
          } else {
            const startedAtMs = resolveOneShotStartMs(
              unitKey,
              requestedClipKey,
              unit.animStartedAtMs ?? unit.castState?.startedAtMs,
              nowMs,
            )
            const morphCanonicalClip = getCharAnimClip113c(unit.classId, requestedClipKey, {
              morphMonsterClassId: morphClassId,
            })
            frameIndex = computeAnimFrameIndex({
              frameCount,
              stepSpeed256,
              loop: false,
              nowMs,
              startedAtMs,
              skillId: unit.castState?.skillId,
              actionFrame: morphCanonicalClip?.actionFrame,
            })
          }
          const frame = group?.[frameIndex] ?? group?.[0]
          if (frame !== undefined) {
            const altitude = unit.altitude ?? 0
            const drawX =
              frame.anchorX !== undefined
                ? unit.worldX + frame.anchorX
                : unit.worldX - frame.width / 2
            const groundDrawY =
              frame.anchorY !== undefined
                ? unit.worldY + frame.anchorY
                : unit.worldY - frame.height + FEET_HEIGHT / 2
            const drawY = groundDrawY - altitude
            const isFaded =
              Boolean(unit.isFaded) ||
              unit.blendMode === 'trans50' ||
              unit.overlays.some((o) => o.token.toLowerCase() === 'fade')
            const baseAlpha = isFaded ? 0.55 : 1.0
            const tint = unit.tintColor
              ? ([
                  unit.tintColor[0] / 255,
                  unit.tintColor[1] / 255,
                  unit.tintColor[2] / 255,
                  baseAlpha,
                ] as const)
              : isFaded
                ? ([1.0, 1.0, 1.0, baseAlpha] as const)
                : undefined
            if (shouldDrawUnitShadow113c(unit)) {
              drawUnitPerspectiveShadow(renderer, frame, drawX, groundDrawY, art.handle, undefined, undefined, unit.worldY, altitude)
            }
            renderer.draw(frame, drawX, drawY, {
              atlas: art.handle,
              elevationY: Math.max(0, frame.height - 16),
              ...(tint ? { tint } : {}),
              ...(isFaded ? { blendMode: 'trans50' } : {}),
            })
            return
          }
        }
      }
    }

    let charArt: LoadedCharacter | null = null
    const unitTokenLower = unit.token.toLowerCase()
    if (
      (PLAYER_CLASS_TOKENS as readonly string[]).includes(unitTokenLower) &&
      unit.equipmentAppearance !== undefined
    ) {
      const effectiveSpec: SorceressAppearanceSpec =
        unit.equipmentAppearance.classToken !== undefined
          ? unit.equipmentAppearance
          : { ...unit.equipmentAppearance, classToken: unitTokenLower as PlayerClassToken }
      const paperdollCache = ctx.paperdollGpuCache ?? getPlayerPaperdollGpuCache(renderer)
      const dynamicArt = paperdollCache.getCharacterArt(
        effectiveSpec,
        unit.unitId,
        unit.appearanceKey,
      )
      if (dynamicArt !== 'loading' && dynamicArt !== null) {
        charArt = dynamicArt
      }
    }
    if (charArt === null) {
      charArt =
        ctx.characterArtByToken?.get(unit.token.toLowerCase()) ??
        ctx.characterArtByToken?.get(unit.token.toUpperCase()) ??
        ctx.characterArt ??
        null
      if (charArt !== null && ctx.noteCharacterArtUse !== undefined) {
        ctx.noteCharacterArtUse(unitTokenLower)
      }
      if (
        charArt === null &&
        ctx.ensureCharacterArt !== undefined &&
        (PLAYER_CLASS_TOKENS as readonly string[]).includes(unitTokenLower)
      ) {
        // Transient miss: the class pack streams in via ensureCharacterArt,
        // which itself fail-fast reports permanently missing packs (no audit
        // false-positives for the loading window).
        void ctx.ensureCharacterArt(unitTokenLower)
        return
      }
    }
    if (charArt !== null) {
      const isMoving = unit.mode === 2 || unit.mode === 3 || unit.mode === 6
      const modeToken = PLR_MODES[unit.mode]?.token.toLowerCase()
      const unitKey = `player:${unit.unitId}`
      let resolvedSeq: ReturnType<typeof resolveSkillSequenceFrame> = null
      let requestedClipKey = unit.isCorpse && modeToken !== 'dt' ? 'dd' : modeToken
      if (!unit.isCorpse && modeToken === 'sq') {
        const seqSkillId = unit.castState?.skillId ?? (unit.classId === 1 ? 49 : 0)
        const seqWClass = unit.equipmentAppearance?.wclass ?? 'hth'
        const prelimStepSpeed256 =
          unit.animStepSpeed256 ?? unit.castState?.stepSpeed256 ?? 256
        const seqStartedAtMs = resolveOneShotStartMs(
          unitKey,
          `sq:${seqSkillId}`,
          unit.animStartedAtMs ?? unit.castState?.startedAtMs,
          nowMs,
        )
        const elapsedTicks = Math.floor(Math.max(0, nowMs - seqStartedAtMs) / 40)
        resolvedSeq = resolveSkillSequenceFrame(
          seqSkillId,
          seqWClass,
          elapsedTicks,
          prelimStepSpeed256,
        )
        requestedClipKey =
          resolvedSeq?.clipKey ??
          (unit.activeSeqMode !== undefined ? PLR_MODES[unit.activeSeqMode]?.token.toLowerCase() : undefined) ??
          (unit.classId === 1 ? 's1' : 'a1')
        if (!charArt.clips?.[requestedClipKey]) {
          if (unit.classId === 1 && charArt.clips?.sc) {
            requestedClipKey = 'sc'
          } else if (charArt.clips?.a1) {
            requestedClipKey = 'a1'
          }
        }
      }
      if (!requestedClipKey) {
        reportMissingArt(
          'player-mode',
          `${unit.token}:${unit.mode}`,
          `Invalid player mode=${unit.mode} for token=${unit.token}`,
        )
        return
      }
      const clip = charArt.clips?.[requestedClipKey]
      const canonicalClip = getCharAnimClip113c(unit.classId, requestedClipKey)
      // Engine hardcode for player locomotion (D2Common UNITS_GetBaseAnimSpeed,
      // issue #852/#869): wl/tw=213, rn=101 — baked/composited manifest speeds carry
      // the AnimData value (e.g. 256) and must be overridden for walk/run; the run
      // velocity bonus (+50%) is applied via the move velocity percent, not baked in.
      const baseSpeed = resolvePlayerLocomotionBaseSpeed256(
        requestedClipKey,
        (clip?.speed && clip.speed > 0 ? clip.speed : canonicalClip?.speed) ?? 0,
      )
      if (!clip || !(baseSpeed > 0)) {
        reportMissingArt(
          'player-clip',
          `${unit.token}:${requestedClipKey}`,
          `Missing player clip or AnimData.d2 speed for token=${unit.token} clip=${requestedClipKey} mode=${unit.mode}`,
        )
        return
      }
      const dirCount = Math.max(1, clip.directions || charArt.directions)
      const direction = dir64ToClipDirection(unit.direction, dirCount)
      const groupIndex = clip.group + direction
      const group = charArt.groups[groupIndex]
      const frameCount = Math.max(1, group?.length ?? 1)
      let frameIndex = 0
      if ((unit.isCorpse && requestedClipKey !== 'dt') || requestedClipKey === 'dd') {
        oneShotStartMsByUnitKey.delete(unitKey)
        frameIndex = frameCount - 1
      } else if (resolvedSeq) {
        frameIndex = Math.max(0, Math.min(frameCount - 1, resolvedSeq.frameIndex))
      } else {
        const shouldLoop =
          !unit.isCorpse &&
          requestedClipKey !== 'dd' &&
          requestedClipKey !== 'dt' &&
          (clip.loop !== undefined
            ? clip.loop
            : (canonicalClip?.loop ??
              (requestedClipKey === 'nu' ||
                requestedClipKey === 'tn' ||
                requestedClipKey === 'wl' ||
                requestedClipKey === 'tw' ||
                requestedClipKey === 'rn')))
        const isLocomotionClip =
          requestedClipKey === 'wl' || requestedClipKey === 'tw' || requestedClipKey === 'rn'
        // Locomotion fallback when no animStepSpeed256 is cached: the naked-engine cadence
        // (walk 213 / run 151), per UNITS_UpdateRunWalkAnimRateAndVelocity (0x6FD83331).
        const fallbackStepSpeed256 = isLocomotionClip
          ? computeLocomotionStepSpeed256(
              baseSpeed,
              computeMoveVelocityPercent113c({
                stat67: unit.velocityPercent,
                running: requestedClipKey === 'rn',
              }),
            )
          : computeStepSpeed256(baseSpeed, unit.animEffRate ?? unit.castState?.effRate ?? 0)
        const stepSpeed256 =
          unit.animStepSpeed256 ?? unit.castState?.stepSpeed256 ?? fallbackStepSpeed256
        if (shouldLoop) {
          oneShotStartMsByUnitKey.delete(unitKey)
          frameIndex = computeAnimFrameIndex({
            frameCount,
            stepSpeed256,
            loop: true,
            nowMs,
            minStepSpeed256: isLocomotionClip ? 0 : 32,
          })
        } else {
          const startedAtMs = resolveOneShotStartMs(
            unitKey,
            requestedClipKey,
            unit.animStartedAtMs ?? unit.castState?.startedAtMs,
            nowMs,
          )
          frameIndex = computeAnimFrameIndex({
            frameCount,
            stepSpeed256,
            loop: false,
            nowMs,
            startedAtMs,
            skillId: unit.castState?.skillId,
            actionFrame: canonicalClip?.actionFrame,
          })
        }
      }
      const frame = group?.[frameIndex] ?? group?.[0]
      if (frame !== undefined) {
        const altitude = unit.altitude ?? 0
        const drawX =
          frame.anchorX !== undefined
            ? unit.worldX + frame.anchorX
            : unit.worldX - frame.width / 2
        const groundDrawY =
          frame.anchorY !== undefined
            ? unit.worldY + frame.anchorY
            : unit.worldY - frame.height + FEET_HEIGHT / 2
        const drawY = groundDrawY - altitude
        const isFaded =
          Boolean(unit.isFaded) ||
          unit.blendMode === 'trans50' ||
          unit.overlays.some((o) => o.token.toLowerCase() === 'fade')
        const baseAlpha = isFaded ? 0.55 : 1.0
        // Issue #1369: Do not multiply RGB tintColor on top of an active hardware palette row shift (double tinting)
        const isIndexedCharAtlas = charArt.handle.indexed === true
        const hasActivePaletteShift =
          isIndexedCharAtlas && unit.paletteRow !== undefined && unit.paletteRow > 0
        const rgbaFallbackTint = !isIndexedCharAtlas
          ? resolveRgbaPaletteRowTint(unit.paletteRow)
          : null
        const tint = rgbaFallbackTint
          ? ([rgbaFallbackTint[0], rgbaFallbackTint[1], rgbaFallbackTint[2], baseAlpha] as const)
          : unit.tintColor && !hasActivePaletteShift
            ? ([
                unit.tintColor[0] / 255,
                unit.tintColor[1] / 255,
                unit.tintColor[2] / 255,
                baseAlpha,
              ] as const)
            : isFaded
              ? ([1.0, 1.0, 1.0, baseAlpha] as const)
              : undefined
        if (shouldDrawUnitShadow113c(unit)) {
          drawUnitPerspectiveShadow(renderer, frame, drawX, groundDrawY, charArt.handle, undefined, undefined, unit.worldY, altitude)
        }
        renderer.draw(frame, drawX, drawY, {
          atlas: charArt.handle,
          elevationY: Math.max(0, frame.height - 16),
          ...(tint ? { tint } : {}),
          ...(isFaded ? { blendMode: 'trans50' } : {}),
          ...(unit.paletteRow !== undefined ? { paletteRow: unit.paletteRow } : {}),
        })
        return
      }
    }
    reportMissingArt(
      'player',
      unit.token || String(unit.classId),
      `Missing player character art for token=${unit.token} classId=${unit.classId}`,
    )
    return
  }

  if (unit.unitKind === 'monster') {
    // 1.13c D2Client 0x6FAB1A80 / 0x6FAB1B50 -> D2Common.#10350:
    // Switch a monster to player-model rendering strictly when a `States.txt` gfxtype == 2 disguise state
    // (63 dopplezon, 93 valkyrie, 119 shadowwarrior) is active (eUnitFlagsEx bit 3), rather than hardcoding
    // classId 356/357/417/418. Once cleared on death, units fall through to their native monster token (vk/k9).
    const effMonster = resolveEffectiveUnitGfx113c({
      unitType: 'monster',
      classId: unit.classId,
      mode: unit.mode,
      activeSeqMode: unit.mode === 14 ? unit.activeSeqMode : undefined,
      states: unit.states ?? (unit as { readonly activeStates?: UnitStatesLike113c }).activeStates,
    })
    const isSummonAlive = !unit.isCorpse && !(unit as { dead?: boolean }).dead && unit.mode !== 0 && unit.mode !== 12
    const isAmazonDisguiseSummon = effMonster.transformed && effMonster.unitType === 'player' && effMonster.classId === 0
    const isAssassinDisguiseSummon = effMonster.transformed && effMonster.unitType === 'player' && effMonster.classId === 6
    if (effMonster.transformed && effMonster.unitType === 'player' && effMonster.transform !== undefined) {
      const charToken = effMonster.transform.token
      const charClassId = effMonster.classId
      let charArt: LoadedCharacter | null = null
      if (unit.equipmentAppearance !== undefined) {
        const effectiveSpec: SorceressAppearanceSpec =
          unit.equipmentAppearance.classToken !== undefined
            ? unit.equipmentAppearance
            : { ...unit.equipmentAppearance, classToken: charToken as PlayerClassToken }
        const paperdollCache = ctx.paperdollGpuCache ?? getPlayerPaperdollGpuCache(renderer)
        const dynamicArt = paperdollCache.getCharacterArt(
          effectiveSpec,
          unit.unitId,
          unit.appearanceKey,
        )
        if (dynamicArt !== 'loading' && dynamicArt !== null) {
          charArt = dynamicArt
        }
      }
      if (charArt === null) {
        charArt =
          ctx.characterArtByToken?.get(charToken) ??
          ctx.characterArtByToken?.get(charToken.toUpperCase()) ??
          (ctx.characterArtByToken === undefined ? (ctx.characterArt ?? null) : null)
        if (charArt !== null && ctx.noteCharacterArtUse !== undefined) {
          ctx.noteCharacterArtUse(charToken)
        }
        if (charArt === null && ctx.ensureCharacterArt !== undefined) {
          void ctx.ensureCharacterArt(charToken)
          return
        }
      }
      if (charArt !== null) {
        // Per D2Client 0x6FAB1AF0 -> D2Common.#10175 + #10350 (`0x6FDA02CF..0x6FDA031D`, table `0x6FDE30D8`):
        // remaps MonMode -> PlrMode, incl. Assassin (gfxclass=6) MONMODE_ATTACK1(4) -> PLRMODE_KICK(12, 'kk').
        const effectiveMonMode =
          unit.mode === 14 && unit.activeSeqMode !== undefined ? unit.activeSeqMode : unit.mode
        const mappedPlrMode = monsterToPlayerMode113c(effectiveMonMode, charClassId)
        const modeClip = PLAYER_MODE_TOKENS_113C[mappedPlrMode] ?? 'nu'
        const requestedClipKey = charArt.clips?.[modeClip]
          ? modeClip
          : (modeClip === 'a2' || modeClip === 'sc' || modeClip === 'sq') && charArt.clips?.a1
            ? 'a1'
            : 'nu'
        const clip = charArt.clips?.[requestedClipKey]
        const canonicalClip = getCharAnimClip113c(charClassId, requestedClipKey)
        const baseSpeed =
          (clip?.speed && clip.speed > 0 ? clip.speed : canonicalClip?.speed) ?? 16
        if (clip && baseSpeed > 0) {
          const dirCount = Math.max(1, clip.directions || charArt.directions)
          const direction = dir64ToClipDirection(unit.direction, dirCount)
          const baseGroup = clip.group
          const groupIndex = baseGroup + direction
          const group =
            charArt.groups[groupIndex] ??
            charArt.groups[0]
          const frameCount = Math.max(1, group?.length ?? 1)
          const unitKey = `monster:${unit.unitId}`
          const shouldLoop = requestedClipKey === 'nu' || requestedClipKey === 'wl' || requestedClipKey === 'rn'
          const stepSpeed256 =
            unit.animStepSpeed256 ??
            unit.castState?.stepSpeed256 ??
            computeStepSpeed256(baseSpeed, unit.animEffRate ?? unit.castState?.effRate ?? 0)
          let frameIndex = 0
          if (shouldLoop) {
            oneShotStartMsByUnitKey.delete(unitKey)
            frameIndex = computeAnimFrameIndex({
              frameCount,
              stepSpeed256,
              loop: true,
              nowMs,
            })
          } else {
            const startedAtMs = resolveOneShotStartMs(
              unitKey,
              requestedClipKey,
              unit.animStartedAtMs ?? unit.castState?.startedAtMs,
              nowMs,
            )
            frameIndex = computeAnimFrameIndex({
              frameCount,
              stepSpeed256,
              loop: false,
              nowMs,
              startedAtMs,
            })
          }
          const frame = group?.[frameIndex] ?? group?.[0]
          if (frame !== undefined) {
            const altitude = unit.altitude ?? 0
            const drawX =
              frame.anchorX !== undefined
                ? unit.worldX + frame.anchorX
                : unit.worldX - frame.width / 2
            const groundDrawY =
              frame.anchorY !== undefined
                ? unit.worldY + frame.anchorY
                : unit.worldY - frame.height + FEET_HEIGHT / 2
            const drawY = groundDrawY - altitude
            // 1.13c: Decoy (356) blue-white sheen; Valkyrie (357) golden sheen; Shadow Warrior (417) dark shadow sheen; Shadow Master (418) ethereal violet sheen
            const isFaded = unit.overlays.some((o) => o.token === 'fade')
            const baseAlpha = isFaded ? 0.55 : isAmazonDisguiseSummon && unit.classId === 356 ? 0.85 : isAssassinDisguiseSummon ? 0.8 : 1.0
            const hasActivePaletteShift = unit.paletteRow !== undefined && unit.paletteRow > 0
            const tint = (unit.tintColor && !hasActivePaletteShift)
              ? ([
                  unit.tintColor[0] / 255,
                  unit.tintColor[1] / 255,
                  unit.tintColor[2] / 255,
                  baseAlpha,
                ] as const)
              : unit.classId === 357
                ? ([1.0, 0.9, 0.5, baseAlpha] as const)
                : unit.classId === 356
                  ? ([0.75, 0.85, 1.0, baseAlpha] as const)
                  : unit.classId === 417
                    ? ([0.6, 0.6, 0.9, baseAlpha] as const)
                    : unit.classId === 418
                      ? ([0.85, 0.7, 1.0, baseAlpha] as const)
                      : isFaded
                        ? ([1.0, 1.0, 1.0, baseAlpha] as const)
                        : undefined
            if (isSummonAlive && shouldDrawUnitShadow113c(unit)) {
              drawUnitPerspectiveShadow(renderer, frame, drawX, groundDrawY, charArt.handle, undefined, undefined, unit.worldY, altitude)
            }
            renderer.draw(frame, drawX, drawY, {
              atlas: charArt.handle,
              elevationY: Math.max(0, frame.height - 16),
              ...(tint ? { tint } : {}),
            })
            return
          }
        }
      }
    }

    //Bundled Summon Minion Skin Override (opt-in cosmetic, preserves 1.13c AI/hitbox/timing)
    const skinService = ctx.characterSkinService ?? getGlobalCharacterSkinService()
    const skinCfg = skinService.getConfig()
    if (skinCfg.enabled && skinCfg.minionsEnabled && unit.ownerType === 'player' && typeof unit.ownerId === 'number' && unit.ownerId > 0) {
      const hasReviveState =
        unit.states === undefined
          ? false
          : unit.states instanceof Set
            ? unit.states.has(96)
            : Array.isArray(unit.states)
              ? unit.states.includes(96)
              : [...unit.states].includes(96)
      const ownerClassToken =
        ctx.playerClassByUnitId?.get(unit.ownerId) ??
        (ctx.activePlayerUnitId !== undefined && unit.ownerId === ctx.activePlayerUnitId
          ? (ctx.localPlayerClassToken ?? null)
          : null)
      const minionMatch = shouldMinionSkinApply({
        config: skinCfg,
        monsterClassId: unit.classId,
        ownerType: unit.ownerType,
        ownerId: unit.ownerId,
        localPlayerId: ctx.activePlayerUnitId,
        ownerClassToken,
        isRevive: hasReviveState,
      })
      if (minionMatch !== null) {
        const ownerManifest = skinService.peekSelectedManifest(minionMatch.ownerClassToken)
        const minionIsMesh =
          ownerManifest !== null && ownerManifest !== 'loading' && ownerManifest.format === 'mesh'
        if (
          minionIsMesh &&
          drawMinionMeshSkin(renderer, unit, skinService, minionMatch.ownerClassToken, minionMatch.minionKey, nowMs)
        ) {
          return
        }
        const minionArt =
          minionIsMesh || ownerManifest === 'loading'
            ? null
            : skinService.getMinionSkinArt(renderer, minionMatch.ownerClassToken, minionMatch.minionKey)
        if (minionArt !== null && minionArt !== 'loading') {
          const unitKey = `monster:${unit.unitId}`
          const isMoving = unit.mode === 2 || unit.mode === 15
          let sequenceStep: ResolvedMonsterSequenceFrame113c | undefined
          if (!unit.isCorpse && unit.mode === 14) {
            const seqStartedAtMs = resolveOneShotStartMs(
              unitKey,
              'sq',
              unit.animStartedAtMs ?? unit.castState?.startedAtMs,
              nowMs,
            )
            const seqSpeed256 =
              unit.animStepSpeed256 ??
              unit.castState?.stepSpeed256 ??
              minionArt.clips.a1?.speed ??
              minionArt.clips.nu?.speed ??
              256
            sequenceStep = resolveMonsterSequenceFrame113c(
              unit.classId,
              Math.max(0, nowMs - seqStartedAtMs),
              seqSpeed256,
              unit.castState?.skillId ?? unit.lastSkillId,
            )
          }
          const rawRequestedKey = unit.isCorpse
            ? unit.mode === 0
              ? 'dt'
              : 'dd'
            : (sequenceStep?.clipKey ?? MONSTER_MODE_TO_CLIP[unit.mode] ?? (isMoving ? 'wl' : 'nu'))
          const resolvedClipKey = resolveMinionClipKey(rawRequestedKey, minionArt.clips)
          const clip = resolvedClipKey ? minionArt.clips[resolvedClipKey] : undefined
          if (clip && clip.speed > 0) {
            const dirCount = Math.max(1, clip.directions || minionArt.spec.directions)
            const direction = dir64ToClipDirection(unit.direction, dirCount)
            const groupIndex = clip.group + direction
            const group = minionArt.groups[groupIndex] ?? minionArt.groups[0]
            const frameCount = Math.max(1, group?.length ?? 1)
            let frameIndex = 0
            if (
              (unit.isCorpse && rawRequestedKey !== 'dt') ||
              rawRequestedKey === 'dd' ||
              resolvedClipKey === 'dd'
            ) {
              oneShotStartMsByUnitKey.delete(unitKey)
              frameIndex = frameCount - 1
            } else if (sequenceStep !== undefined) {
              const baseCount = Math.max(
                1,
                getMonsterModeBaseFrameCount113c(
                  unit.classId,
                  14,
                  unit.castState?.skillId ?? unit.lastSkillId,
                ),
              )
              frameIndex = Math.max(
                0,
                Math.min(
                  frameCount - 1,
                  Math.floor((sequenceStep.frameIndex * frameCount) / baseCount),
                ),
              )
            } else {
              const shouldLoop =
                !unit.isCorpse &&
                rawRequestedKey !== 'dd' &&
                rawRequestedKey !== 'dt' &&
                (clip.loop !== undefined
                  ? clip.loop
                  : resolvedClipKey === 'nu' || resolvedClipKey === 'wl' || resolvedClipKey === 'rn')
              const rawSpeed256 =
                unit.animStepSpeed256 ?? unit.castState?.stepSpeed256 ?? clip.speed
              if (shouldLoop) {
                oneShotStartMsByUnitKey.delete(unitKey)
                frameIndex = computeAnimFrameIndex({
                  frameCount,
                  stepSpeed256: rawSpeed256,
                  loop: true,
                  nowMs,
                })
              } else {
                const canonicalFrames = Math.max(
                  1,
                  getMonsterModeBaseFrameCount113c(
                    unit.classId,
                    unit.mode,
                    unit.castState?.skillId ?? unit.lastSkillId,
                  ),
                )
                const scaledSpeed256 =
                  unit.animStepSpeed256 !== undefined || unit.castState?.stepSpeed256 !== undefined
                    ? Math.max(1, Math.round((rawSpeed256 * frameCount) / canonicalFrames))
                    : rawSpeed256
                const startedAtMs = resolveOneShotStartMs(
                  unitKey,
                  resolvedClipKey!,
                  unit.animStartedAtMs ?? unit.castState?.startedAtMs,
                  nowMs,
                )
                frameIndex = computeAnimFrameIndex({
                  frameCount,
                  stepSpeed256: scaledSpeed256,
                  loop: false,
                  nowMs,
                  startedAtMs,
                })
              }
            }
            const frame = group?.[frameIndex] ?? group?.[0]
            if (frame !== undefined) {
              const scale = minionArt.renderScale
              const drawW = Math.max(1, Math.round(frame.width * scale))
              const drawH = Math.max(1, Math.round(frame.height * scale))
              const altitude = unit.altitude ?? 0
              const drawX =
                frame.anchorX !== undefined
                  ? unit.worldX + Math.round(frame.anchorX * scale)
                  : unit.worldX - drawW / 2
              const groundDrawY =
                frame.anchorY !== undefined
                  ? unit.worldY + Math.round(frame.anchorY * scale)
                  : unit.worldY - drawH + FEET_HEIGHT / 2
              const drawY = groundDrawY - altitude
              const isFaded =
                Boolean(unit.isFaded) ||
                unit.overlays.some((o) => o.token.toLowerCase() === 'fade')
              const baseAlpha = isFaded ? 0.55 : 1.0

              const rgbaRowTint = resolveRgbaPaletteRowTint(unit.paletteRow)
              let rMul = 1.0
              let gMul = 1.0
              let bMul = 1.0
              let hasRgbTint = false
              if (rgbaRowTint !== null) {
                rMul *= rgbaRowTint[0]
                gMul *= rgbaRowTint[1]
                bMul *= rgbaRowTint[2]
                hasRgbTint = true
              } else if (unit.tintColor) {
                rMul *= unit.tintColor[0] / 255
                gMul *= unit.tintColor[1] / 255
                bMul *= unit.tintColor[2] / 255
                hasRgbTint = true
              }
              const tint =
                hasRgbTint || isFaded ? ([rMul, gMul, bMul, baseAlpha] as const) : undefined

              if (shouldDrawUnitShadow113c(unit) && minionArt.shadowScale > 0) {
                const shW = Math.max(1, Math.round(drawW * minionArt.shadowScale))
                const shH = Math.max(1, Math.round(drawH * minionArt.shadowScale))
                const shX = Math.round(drawX + (drawW - shW) * 0.5)
                const shY = Math.round(groundDrawY + minionArt.shadowOffsetY + (drawH - shH))
                drawUnitPerspectiveShadow(
                  renderer,
                  frame,
                  shX,
                  shY,
                  frame.atlas ?? minionArt.handle,
                  shW,
                  shH,
                  unit.worldY + minionArt.shadowOffsetY,
                )
              }

              renderer.draw(frame, drawX, drawY, {
                atlas: frame.atlas ?? minionArt.handle,
                width: drawW,
                height: drawH,
                elevationY: Math.max(0, drawH - 16),
                ...(tint ? { tint } : {}),
                ...(isFaded ? { blendMode: 'trans50' } : {}),
              })

              if (minionArt.glowGroups !== undefined) {
                const glowClipKey =
                  minionArt.glowClips && resolvedClipKey
                    ? resolveMinionClipKey(resolvedClipKey, minionArt.glowClips)
                    : null
                const glowClip =
                  glowClipKey && minionArt.glowClips ? minionArt.glowClips[glowClipKey] : undefined
                const glowGroupIdx = (glowClip ? glowClip.group : clip.group) + direction
                const glowGroup = minionArt.glowGroups[glowGroupIdx] ?? minionArt.glowGroups[groupIndex]
                const glowFrame = glowGroup?.[frameIndex] ?? glowGroup?.[0]
                if (glowFrame !== undefined && (glowFrame.width > 1 || glowFrame.height > 1)) {
                  const gw = Math.max(1, Math.round(glowFrame.width * scale))
                  const gh = Math.max(1, Math.round(glowFrame.height * scale))
                  const gx =
                    glowFrame.anchorX !== undefined
                      ? unit.worldX + Math.round(glowFrame.anchorX * scale)
                      : drawX
                  const gy =
                    (glowFrame.anchorY !== undefined
                      ? unit.worldY + Math.round(glowFrame.anchorY * scale)
                      : groundDrawY) - altitude
                  const mageElemTint =
                    minionMatch.minionKey === 'necromage'
                      ? resolveNecromageElementGlowTint(unit.compVariants)
                      : null
                  const glowTint: readonly [number, number, number, number] | undefined = mageElemTint
                    ? [mageElemTint[0], mageElemTint[1], mageElemTint[2], baseAlpha]
                    : isFaded
                      ? [1, 1, 1, baseAlpha]
                      : undefined
                  renderer.draw(glowFrame, gx, gy, {
                    atlas: glowFrame.atlas ?? minionArt.glowPageHandles?.[0] ?? minionArt.handle,
                    width: gw,
                    height: gh,
                    blendMode: 'additive',
                    ...(glowTint ? { tint: glowTint } : {}),
                  })
                }
              }
              return
            }
          }
        }
      }
    }

    const renderMonsterClassId =
      effMonster.transformed && effMonster.unitType === 'monster' ? effMonster.classId : unit.classId
    let art: LoadedMonsterArt | undefined
    let monsterLoading = false
    if (ctx.entityArtCache) {
      const cacheRes = ctx.entityArtCache.getMonsterVariantArt(renderMonsterClassId, unit.compVariants, actId)
      if (cacheRes === 'loading') {
        monsterLoading = true
      } else if (cacheRes !== 'missing') {
        art = cacheRes
      }
    }
    if (art === undefined) {
      art = resolveOnlineMonsterArt(
        renderMonsterClassId === unit.classId ? unit : { ...unit, classId: renderMonsterClassId },
        ctx.monsterArtMap,
      )
    }
    if (
      art === undefined &&
      monsterLoading &&
      renderMonsterClassId !== 425 &&
      renderMonsterClassId !== 426 &&
      renderMonsterClassId !== 427
    ) {
      drawLoadingMonsterPlaceholder113c(renderer, unit, renderMonsterClassId, nowMs)
      return
    }
    if (art !== undefined) {
      const unitKey = `monster:${unit.unitId}`
      const isMoving = unit.mode === 2 || unit.mode === 15
      let sequenceStep: ResolvedMonsterSequenceFrame113c | undefined
      if (!unit.isCorpse && unit.mode === 14) {
        const seqStartedAtMs = resolveOneShotStartMs(
          unitKey,
          'sq',
          unit.animStartedAtMs ?? unit.castState?.startedAtMs,
          nowMs,
        )
        const seqSpeed256 =
          unit.animStepSpeed256 ??
          unit.castState?.stepSpeed256 ??
          art.clips?.a1?.speed ??
          art.clips?.nu?.speed ??
          256
        sequenceStep = resolveMonsterSequenceFrame113c(
          unit.classId,
          Math.max(0, nowMs - seqStartedAtMs),
          seqSpeed256,
          unit.castState?.skillId ?? unit.lastSkillId,
        )
      }
      const requestedClipKey = unit.isCorpse
        ? unit.mode === 0 && art.clips?.dt
          ? 'dt'
          : art.clips?.dd
            ? 'dd'
            : art.clips?.dt
              ? 'dt'
              : 'nu'
        : (sequenceStep?.clipKey ??
            (unit.mode === 14 && unit.activeSeqMode !== undefined
              ? MONSTER_MODE_TO_CLIP[unit.activeSeqMode]
              : undefined) ??
            MONSTER_MODE_TO_CLIP[unit.mode] ??
            (isMoving ? 'wl' : 'nu'))
      const clip =
        art.clips?.[requestedClipKey] ??
        (requestedClipKey === 'a2' || requestedClipKey === 'sc' || requestedClipKey === 'xx'
          ? art.clips?.a1
          : undefined) ??
        (isMoving ? art.clips?.wl : undefined) ??
        art.clips?.nu
      if (!clip || !(clip.speed > 0)) {
        reportMissingArt(
          'monster-clip',
          `${unit.classId}:${requestedClipKey}`,
          `Missing monster clip or AnimData.d2 speed for classId=${unit.classId} token=${unit.token} clip=${requestedClipKey}`,
        )
        return
      }
      const dirCount = Math.max(1, clip.directions || art.directions)
      const direction = dir64ToClipDirection(unit.direction, dirCount)
      const baseGroup = clip.group
      const groupIndex = baseGroup + direction
      const group = art.groups[groupIndex] ?? art.groups[art.standOffset + direction] ?? art.groups[0]
      const frameCount = Math.max(1, group?.length ?? 1)
      let frameIndex = 0
      if ((unit.isCorpse && requestedClipKey !== 'dt') || requestedClipKey === 'dd') {
        oneShotStartMsByUnitKey.delete(unitKey)
        frameIndex = frameCount - 1
      } else if (sequenceStep !== undefined) {
        frameIndex = Math.max(0, Math.min(frameCount - 1, sequenceStep.frameIndex))
      } else {
        const shouldLoop =
          !unit.isCorpse &&
          requestedClipKey !== 'dd' &&
          requestedClipKey !== 'dt' &&
          (clip.loop !== undefined
            ? clip.loop
            : requestedClipKey === 'nu' || requestedClipKey === 'wl' || requestedClipKey === 'rn')
        const stepSpeed256 =
          unit.animStepSpeed256 ??
          unit.castState?.stepSpeed256 ??
          clip.speed
        if (shouldLoop) {
          oneShotStartMsByUnitKey.delete(unitKey)
          frameIndex = computeAnimFrameIndex({
            frameCount,
            stepSpeed256,
            loop: true,
            nowMs,
          })
        } else {
          const startedAtMs = resolveOneShotStartMs(
            unitKey,
            requestedClipKey,
            unit.animStartedAtMs ?? unit.castState?.startedAtMs,
            nowMs,
          )
          frameIndex = computeAnimFrameIndex({
            frameCount,
            stepSpeed256,
            loop: false,
            nowMs,
            startedAtMs,
          })
        }
      }
      const frame = group?.[frameIndex] ?? group?.[0]
      if (frame !== undefined) {
        const altitude = unit.altitude ?? 0
        const drawX =
          frame.anchorX !== undefined
            ? unit.worldX + frame.anchorX
            : unit.worldX - frame.width / 2
        const groundDrawY =
          frame.anchorY !== undefined
            ? unit.worldY + frame.anchorY
            : unit.worldY - frame.height + FEET_HEIGHT / 2
        const drawY = groundDrawY - altitude
        const resolvedToken = (art.token || unit.token || '').trim().toUpperCase()
        const isOpaqueTownNpc =
          (unit.isNpc === true || isTownNpcHcIdx(unit.classId)) &&
          !ADDITIVE_MONSTER_TOKENS.has(resolvedToken)
        const baseBlendMode = isOpaqueTownNpc
          ? 'normal'
          : normalizeMonsterBlendMode(resolvedToken, art.blendMode)
        const hasActivePaletteShift = unit.paletteRow !== undefined && unit.paletteRow > 0
        const tint = (unit.tintColor && !hasActivePaletteShift)
          ? ([
              unit.tintColor[0] / 255,
              unit.tintColor[1] / 255,
              unit.tintColor[2] / 255,
              1.0,
            ] as const)
          : undefined
        if (shouldDrawUnitShadow113c(unit)) {
          drawUnitPerspectiveShadow(renderer, frame, drawX, groundDrawY, art.handle, undefined, undefined, unit.worldY, altitude)
        }
        renderer.draw(frame, drawX, drawY, {
          atlas: art.handle,
          blendMode: baseBlendMode,
          elevationY: Math.max(0, frame.height - 16),
          ...(tint ? { tint } : {}),
          ...(unit.paletteRow !== undefined ? { paletteRow: unit.paletteRow } : {}),
        })
        if (art.glowGroups !== undefined) {
          const rawGlowClip = art.glowClips?.[requestedClipKey]
          const glowClip =
            rawGlowClip !== undefined && rawGlowClip.group === clip.group
              ? rawGlowClip
              : undefined
          const glowGroupIndex = glowClip !== undefined ? glowClip.group + direction : groupIndex
          const glowGroup = art.glowGroups[glowGroupIndex] ?? art.glowGroups[groupIndex]
          const glowFrame = glowGroup?.[frameIndex] ?? glowGroup?.[0]
          if (glowFrame !== undefined && (glowFrame.width > 1 || glowFrame.height > 1)) {
            renderer.draw(glowFrame, drawX, drawY, {
              atlas: art.handle,
              blendMode: 'additive',
            })
          }
        }
        return
      }
    }
    // 1.13c SkillCltDoFunc[89] / StateCltDoFunc[4] bridge (Issue #1288):
    // Druid vine summons (plaguepoppy #425, cycleoflife #426, vinecreature #427, token 'k9') have no DCC files
    // under data/global/monsters/k9/; their visuals reside in Missiles.txt ('vine beast walk 1' #466,
    // 'vine beast neutral' #468, 'vine beast attack' #469, 'vine beast death' #470).
    if (
      unit.classId === 425 ||
      unit.classId === 426 ||
      unit.classId === 427 ||
      unit.token.trim().toLowerCase() === 'k9'
    ) {
      const isDeadOrCorpse =
        unit.isCorpse ||
        Boolean((unit as { dead?: boolean }).dead) ||
        unit.mode === 0 ||
        unit.mode === 12
      const isMoving = unit.mode === 2 || unit.mode === 15
      const isAttacking =
        unit.mode === 4 ||
        unit.mode === 5 ||
        unit.mode === 7 ||
        unit.mode === 8 ||
        unit.mode === 9 ||
        unit.mode === 10 ||
        unit.mode === 11
      const vineMissileKey = isDeadOrCorpse
        ? 'vine beast death'
        : isMoving
          ? 'vine beast walk 1'
          : isAttacking
            ? 'vine beast attack'
            : 'vine beast neutral'
      const vineCelFile = isDeadOrCorpse
        ? 'expansion/Pod_death_1'
        : isMoving
          ? 'expansion/Pod_walk_1'
          : isAttacking
            ? 'expansion/Pod_attack_1'
            : 'expansion/Pod_neutral_1'
      const vineArt =
        resolveArtByCelFile(ctx.missileArtMap, vineMissileKey, vineCelFile) ??
        ctx.missileArtMap?.get(vineMissileKey)
      if (vineArt !== undefined) {
        const dirCount = Math.max(1, vineArt.meta.directions)
        const direction = dir64ToClipDirection(unit.direction, dirCount)
        const group = vineArt.frames[direction] ?? vineArt.frames[0]
        const frameCount = Math.max(1, group?.length ?? 1)
        const stepSpeed256 = Math.max(1, (vineArt.meta.animSpeed || 16) * 16)
        const shouldLoop = !isDeadOrCorpse && !isAttacking
        const frameIdx =
          isDeadOrCorpse && unit.mode === 12
            ? frameCount - 1
            : computeAnimFrameIndex({
                frameCount,
                stepSpeed256,
                loop: shouldLoop,
                nowMs,
              })
        const frame = group?.[frameIdx] ?? group?.[0]
        if (frame !== undefined) {
          const drawX =
            frame.anchorX !== undefined
              ? unit.worldX + frame.anchorX
              : unit.worldX - frame.width / 2
          const drawY =
            frame.anchorY !== undefined
              ? unit.worldY + frame.anchorY
              : unit.worldY - frame.height + FEET_HEIGHT / 2
          renderer.draw(frame, drawX, drawY, {
            atlas: vineArt.handle,
            blendMode: 'normal',
            elevationY: Math.max(0, frame.height - 16),
          })
        }
      }
      return
    }
    reportMissingArt(
      'monster',
      String(unit.classId),
      `Missing monster/NPC art for classId=${unit.classId} token=${unit.token}`,
    )
    return
  }

  if (unit.unitKind === 'item') {
    const rawCode =
      unit.code?.trim().toLowerCase() ||
      unit.itemCode?.trim().toLowerCase() ||
      (unit.token && !unit.token.startsWith('ITM_') ? unit.token.trim().toLowerCase() : '') ||
      BAKED_UI_MANIFEST.itemClassIdToCode[unit.classId] ||
      ''
    const isGold = rawCode === 'gld'
    const goldAmt = unit.goldAmount ?? 50
    let sr: SpriteRect | null = null

    const itemResolvable = {
      isGold,
      amount: goldAmt,
      code: rawCode,
      ...(unit.itemQuality !== undefined ? { quality: unit.itemQuality } : {}),
      ...(unit.name ? { name: unit.name } : {}),
      ...(unit.flippyFile ? { flippyFile: unit.flippyFile } : {}),
      ...(unit.invFile ? { invFile: unit.invFile } : {}),
      ...(unit.invtransform ? { invtransform: unit.invtransform } : {}),
    }

    if (unit.mode === 5 && rawCode) {
      const flippyFile = resolveGroundItemFlippyKey(
        itemResolvable,
        BAKED_UI_MANIFEST.flippyFrames,
        BAKED_UI_MANIFEST.codeToFlippyFile,
      )
      const frames = flippyFile ? BAKED_UI_MANIFEST.flippyFrames?.[flippyFile] : undefined
      if (frames && frames.length > 0) {
        let frameIdx = 0
        if (unit.frame > 0) {
          frameIdx = Math.min(frames.length - 1, unit.frame)
        } else {
          dropStartMsByItemId.delete(unit.unitId)
          const startMs = resolveOneShotStartMs(
            `item:${unit.unitId}`,
            flippyFile ?? rawCode,
            unit.animStartedAtMs,
            nowMs,
          )
          frameIdx = Math.min(
            frames.length - 1,
            Math.floor(Math.max(0, nowMs - startMs) / 40),
          )
        }
        sr = frames[frameIdx] ?? frames[frames.length - 1] ?? null
      }
    } else {
      dropStartMsByItemId.delete(unit.unitId)
      oneShotStartMsByUnitKey.delete(`item:${unit.unitId}`)
    }

    if (!sr && rawCode) {
      sr = resolveGroundItemSpriteRect(
        itemResolvable,
        BAKED_UI_MANIFEST.flippyRects,
        BAKED_UI_MANIFEST.codeToFlippyFile,
      )
    }

    if (sr && ctx.itemsAtlasHandle !== undefined) {
      // D2Client.dll DC6 ground item anchor placement:
      // Each tight-cropped flippy frame carries DC6 anchor offsets (offsetX, offsetY) encoding
      // its parabolic airborne arc (e.g. flpgld_0 offsetY: -63 -> -114 -> -24 -> -3) and
      // resting ground alignment.
      const drawX = Math.round(unit.worldX + (sr.offsetX ?? -sr.w / 2))
      const drawY = Math.round(unit.worldY - sr.h + (sr.offsetY ?? 0))
      const itemFrame: AtlasFrame = { x: sr.x, y: sr.y, width: sr.w, height: sr.h }
      // D2Client.dll 0x6FB1BA90 -> 0x6FB1AA30: ground/dropping items cast perspective shadows unless flags & 0x20.
      if (shouldDrawUnitShadow113c(unit)) {
        drawUnitPerspectiveShadow(
          renderer,
          itemFrame,
          drawX,
          drawY,
          ctx.itemsAtlasHandle,
          sr.w,
          sr.h,
          unit.worldY,
          unit.altitude ?? 0,
        )
      }
      renderer.draw(
        itemFrame,
        drawX,
        drawY,
        {
          atlas: ctx.itemsAtlasHandle,
          width: sr.w,
          height: sr.h,
        },
      )
      return
    }
    reportMissingArt(
      'item-flippy',
      rawCode || unit.token || String(unit.classId),
      `Missing ground item flippy sprite for code=${rawCode || unit.token} classId=${unit.classId}`,
    )
    return
  }

  if (unit.unitKind === 'warp' || unit.unitKind === 'tile') {
    return
  }

  if (unit.unitKind === 'object') {
    if (unit.classId === 59) {
      const hasPortalOverlay = Boolean(
        ctx.overlayArtMap &&
          (ctx.overlayArtMap.has('town_portal_on_tr') ||
            ctx.overlayArtMap.has('town_portal_op_tr') ||
            ctx.overlayArtMap.has('town_portal_on_hd') ||
            ctx.overlayArtMap.has('town_portal_op_hd')),
      )
      if (ctx.overlayArtMap && hasPortalOverlay) {
        const portalKey = `portal:${unit.unitId}`
        const prevPortal = oneShotStartMsByUnitKey.get(portalKey)
        const keepOpTimeline =
          unit.mode === 2 &&
          prevPortal !== undefined &&
          prevPortal.clipKey === 'portal-op' &&
          nowMs >= prevPortal.effectiveStartMs
        const portalStartMs = keepOpTimeline
          ? prevPortal.effectiveStartMs
          : resolveOneShotStartMs(
              portalKey,
              unit.mode === 2 ? 'portal-on' : 'portal-op',
              unit.animStartedAtMs,
              nowMs,
            )
        const portalElapsedMs = Math.max(0, nowMs - portalStartMs)
        drawTownPortal(
          renderer,
          unit.worldX,
          unit.worldY,
          portalElapsedMs,
          ctx.overlayArtMap,
          keepOpTimeline ? 1 : unit.mode,
        )
        return
      }
    }

    let objArt: LoadedObjectArt | undefined
    if (ctx.entityArtCache) {
      const cacheRes = ctx.entityArtCache.getObjectArt(unit.classId, actId)
      if (cacheRes === 'loading' || cacheRes === 'non-drawable') {
        return
      }
      if (cacheRes !== 'missing') {
        objArt = cacheRes
      }
    }
    if (objArt === undefined && ctx.objectArtMap) {
      const lowerToken = unit.token.trim().toLowerCase()
      objArt =
        ctx.objectArtMap.get(lowerToken) ??
        ctx.objectArtMap.get(`object-${lowerToken}`) ??
        ctx.objectArtMap.get(`classid:${unit.classId}`) ??
        ctx.objectArtMap.get(String(unit.classId))
    }

    if (objArt !== undefined) {
      const objMeta = CANONICAL_113C_OBJECTS[unit.classId]
      const isTownPortalObj = unit.classId === 59 || unit.classId === 60
      const hasLoopingOnMode =
        Boolean(objMeta?.cycleAnim?.[2]) ||
        Boolean(objArt.cycleAnim?.[2]) ||
        Boolean(objArt.clips?.on?.loop)
      const isAutoOpToOnObj =
        isTownPortalObj ||
        (!objMeta?.cycleAnim?.[1] &&
          !objArt.cycleAnim?.[1] &&
          (hasLoopingOnMode || objArt.clips?.on !== undefined))
      let modeIdx = Math.max(0, Math.min(7, unit.mode))
      let portalOpElapsedMs: number | undefined
      let portalOpenDurationMs = 0
      if (isTownPortalObj) {
        if (modeIdx === 2 || !objArt.clips.op) {
          modeIdx = 2
        } else {
          const portalStartMs = resolveOneShotStartMs(
            `portal:${unit.unitId}`,
            'portal-op',
            unit.animStartedAtMs,
            nowMs,
          )
          const opSpeed256 =
            objArt.frameDelta?.[1] || objMeta?.frameDelta?.[1] || objArt.clips.op?.speed || 200
          const opFrames = Math.max(
            1,
            objArt.frameCnt?.[1] || objMeta?.frameCnt?.[1] || objArt.clips.op?.frames || 15,
          )
          portalOpenDurationMs = (opFrames * 256 * 40) / opSpeed256
          portalOpElapsedMs = Math.max(0, nowMs - portalStartMs)
          modeIdx = portalOpElapsedMs < portalOpenDurationMs ? 1 : 2
        }
      } else if (isAutoOpToOnObj && modeIdx === 1) {
        if (!objArt.clips.op) {
          modeIdx = 2
        } else {
          const opStartMs = resolveOneShotStartMs(
            `object:${unit.unitId}`,
            'op',
            unit.animStartedAtMs,
            nowMs,
          )
          const opSpeed256 =
            objArt.frameDelta?.[1] || objMeta?.frameDelta?.[1] || objArt.clips.op?.speed || 200
          const opFrames = Math.max(
            1,
            objArt.frameCnt?.[1] || objMeta?.frameCnt?.[1] || objArt.clips.op?.frames || 15,
          )
          portalOpenDurationMs = (opFrames * 256 * 40) / opSpeed256
          portalOpElapsedMs = Math.max(0, nowMs - opStartMs)
          modeIdx = portalOpElapsedMs < portalOpenDurationMs ? 1 : 2
        }
      }
      const requestedMode = OBJECT_MODE_TO_CLIP[modeIdx] ?? 'nu'
      const clipKey = objArt.clips[requestedMode]
        ? requestedMode
        : objArt.clips.nu
          ? 'nu'
          : (Object.keys(objArt.clips)[0] ?? 'nu')
      const clip = objArt.clips[clipKey]
      const dirCount = Math.max(1, clip?.directions ?? objArt.directions)
      const direction = dir64ToClipDirection(unit.direction, dirCount)
      const groupIndex = (clip?.group ?? objArt.standOffset) + direction
      const group =
        objArt.groups[groupIndex] ?? objArt.groups[objArt.standOffset] ?? objArt.groups[0]
      const frameCount = Math.max(1, group?.length ?? 1)
      const shouldLoop = isTownPortalObj
        ? modeIdx === 2
        : modeIdx === 2 && hasLoopingOnMode
          ? true
          : (objMeta?.cycleAnim?.[modeIdx] ??
            objArt.cycleAnim?.[modeIdx] ??
            clip?.loop ??
            modeIdx !== 1)
      let frameIndex = 0
      if (frameCount > 1) {
        const startFrame = Math.min(
          frameCount - 1,
          Math.max(0, objArt.start?.[modeIdx] ?? objMeta?.start?.[modeIdx] ?? 0),
        )
        const rawModeFrames = objArt.frameCnt?.[modeIdx] ?? objMeta?.frameCnt?.[modeIdx]
        const modeFrameCount = Math.max(
          1,
          Math.min(
            frameCount - startFrame,
            rawModeFrames && rawModeFrames > 0 ? rawModeFrames : frameCount - startFrame,
          ),
        )
        const endFrame = Math.min(frameCount - 1, startFrame + modeFrameCount - 1)
        if (!shouldLoop) {
          const unitKey = isTownPortalObj ? `portal:${unit.unitId}` : `object:${unit.unitId}`
          const startedAtMs = resolveOneShotStartMs(
            unitKey,
            isTownPortalObj ? 'portal-op' : clipKey,
            unit.animStartedAtMs,
            nowMs,
          )
          const stepSpeed256 =
            objArt.frameDelta?.[modeIdx] || objMeta?.frameDelta?.[modeIdx] || clip?.speed || 256
          const elapsedTicks = Math.max(0, nowMs - startedAtMs) / 40
          const framesProgress = Math.floor((elapsedTicks * stepSpeed256) / 256)
          frameIndex =
            !isTownPortalObj && !isAutoOpToOnObj && unit.animStartedAtMs === undefined && modeIdx !== 0
              ? endFrame
              : Math.min(endFrame, startFrame + framesProgress)
        } else if ((isTownPortalObj || isAutoOpToOnObj) && portalOpElapsedMs !== undefined) {
          const onSpeed256 =
            objArt.frameDelta?.[2] || objMeta?.frameDelta?.[2] || clip?.speed || 200
          const onElapsedTicks = Math.max(0, portalOpElapsedMs - portalOpenDurationMs) / 40
          const progress = Math.floor((onElapsedTicks * onSpeed256) / 256)
          frameIndex = startFrame + (progress % modeFrameCount)
        } else {
          const rawSpeed =
            objArt.frameDelta?.[modeIdx] ||
            objMeta?.frameDelta?.[modeIdx] ||
            clip?.speed ||
            (modeIdx === 2 && hasLoopingOnMode ? 160 : 0)
          if (!(rawSpeed > 0)) {
            reportMissingArt(
              'object-clip',
              `${unit.classId}:${clipKey}`,
              `Missing frameDelta/speed for object classId=${unit.classId} mode=${modeIdx}`,
            )
            return
          }
          // Issue #607: Looping map objects evaluate Sync.
          // For Sync == 0, apply 1.13c speed jitter:
          // speed = FrameDelta - (FrameDelta >> 4) + hash(unit.id, FrameDelta >> 3)
          // so torches/flames do not animate in lockstep.
          const isSync =
            unit.sync !== undefined
              ? Boolean(unit.sync)
              : (objArt as any).sync !== undefined
                ? Boolean((objArt as any).sync)
                : false
          let speed = rawSpeed
          if (!isSync) {
            const range = Math.max(1, rawSpeed >> 3)
            const unitHash = ((Math.imul(unit.unitId, 1664525) + 1013904223) >>> 0) % range
            speed = Math.max(1, rawSpeed - (rawSpeed >> 4) + unitHash)
          }
          const progress = computeAnimDataFrameIndex(nowMs, speed, modeFrameCount, true)
          frameIndex = startFrame + (progress % modeFrameCount)
        }
      }
      const frame = group?.[frameIndex] ?? group?.[0]
      if (frame !== undefined) {
        const objMeta = CANONICAL_113C_OBJECTS[unit.classId]
        const objTxtRec = OBJECTS_TXT_113C[unit.classId]
        const objXOffset = objArt.xOffset ?? objMeta?.xOffset ?? objTxtRec?.xOffset ?? 0
        const objYOffset = objArt.yOffset ?? objMeta?.yOffset ?? objTxtRec?.yOffset ?? 0
        const drawX =
          (frame.anchorX !== undefined
            ? unit.worldX + frame.anchorX
            : unit.worldX - frame.width / 2) + objXOffset
        const drawY =
          (frame.anchorY !== undefined
            ? unit.worldY + frame.anchorY
            : unit.worldY - frame.height + FEET_HEIGHT / 2) + objYOffset
        const tint = unit.tintColor
          ? ([
              unit.tintColor[0] / 255,
              unit.tintColor[1] / 255,
              unit.tintColor[2] / 255,
              1.0,
            ] as const)
          : undefined
        // D2Client.dll 0x6FB1AA30 / 0x6FB1BA90 (`0x6FB1AAF1..0x6FB1AB16`, `0x6FB1BC6F..0x6FB1BC99`):
        // draw ground shadow for world objects with `Objects.txt Draw != 0 && BlocksLight[mode] != 0`,
        // adding `Objects.txt Xoffset/Yoffset` (`+0x148/+0x14C`) to the foot pivot.
        if (shouldDrawUnitShadow113c(unit)) {
          drawUnitPerspectiveShadow(
            renderer,
            frame,
            drawX,
            drawY,
            objArt.handle,
            undefined,
            undefined,
            unit.worldY + objYOffset,
          )
        }
        renderer.draw(frame, drawX, drawY, {
          atlas: objArt.handle,
          blendMode: objArt.blendMode ?? 'normal',
          elevationY: Math.max(0, frame.height - 16),
          ...(tint ? { tint } : {}),
        })
        spriteOutlines.draw(renderer, unit.unitId, frame, objArt.handle, drawX, drawY)
        if (objArt.glowGroups !== undefined) {
          const rawGlowClip = objArt.glowClips?.[clipKey]
          const glowClip =
            rawGlowClip !== undefined && (clip === undefined || rawGlowClip.group === clip.group)
              ? rawGlowClip
              : undefined
          const glowGroupIndex = glowClip !== undefined ? glowClip.group + direction : groupIndex
          const glowGroup = objArt.glowGroups[glowGroupIndex] ?? objArt.glowGroups[groupIndex]
          const glowFrame = glowGroup?.[frameIndex] ?? glowGroup?.[0]
          if (glowFrame !== undefined && (glowFrame.width > 1 || glowFrame.height > 1)) {
            renderer.draw(glowFrame, drawX, drawY, {
              atlas: objArt.handle,
              blendMode: 'additive',
            })
          }
        }
        if (objMeta?.isShrine && modeIdx === 0) {
          const shrineTypeCode = unit.interactType ?? unit.shrineType
          const shrineOverlays = resolveShrineOverlays113c(
            unit.classId,
            shrineTypeCode,
            unit.flags,
          )
          // Skip fallback draw when 0x51 shrine init (0x6FAD46F0 -> 0x6FAD5950) already attached
          // the icon overlay onto unit.overlays (rendered in the depth-interleaved overlay pass).
          const hasAttachedShrineIcon =
            shrineOverlays !== undefined &&
            unit.overlays.some((o) => o.token.toLowerCase() === shrineOverlays.icon.toLowerCase())
          if (shrineOverlays && !hasAttachedShrineIcon) {
            for (const shrineOverlayToken of [shrineOverlays.icon, shrineOverlays.shimmer]) {
              const lowerToken = shrineOverlayToken.toLowerCase()
              const celFile =
                AUTHENTIC_113C_OVERLAYS[lowerToken]?.filename ??
                CANONICAL_113C_OVERLAYS[lowerToken]?.filename
              const celKey = celFile ? celFileArtKey(celFile) : undefined
              const shrineOvArt =
                (celKey ? ctx.overlayArtMap?.get(celKey) : undefined) ??
                ctx.overlayArtMap?.get(shrineOverlayToken) ??
                ctx.overlayArtMap?.get(lowerToken)
              const shrineOvGroup = shrineOvArt?.frames[0]
              if (shrineOvArt && shrineOvGroup && shrineOvGroup.length > 0) {
                // 1.13c Overlay.txt rows 57..68 (shrine_shimmer00..shrine_experience):
                // AnimRate = 8 (stepSpeed256 = 8 * 16 = 128), Trans = 3 ('trans50'), Height4 = -60
                const ovAnimRate = 8
                const ovFrameIdx = computeAnimDataFrameIndex(
                  nowMs,
                  ovAnimRate * 16,
                  shrineOvGroup.length,
                  true,
                )
                const ovFrame = shrineOvGroup[ovFrameIdx] ?? shrineOvGroup[0]
                if (ovFrame !== undefined) {
                  const ovYOffset =
                    ('yOffset' in shrineOvArt.meta ? shrineOvArt.meta.yOffset : undefined) ?? -60
                  const ovDrawX =
                    ovFrame.anchorX !== undefined
                      ? unit.worldX + objXOffset + ovFrame.anchorX
                      : unit.worldX + objXOffset - ovFrame.width / 2
                  const ovDrawY =
                    ovFrame.anchorY !== undefined
                      ? unit.worldY + objYOffset + ovYOffset + ovFrame.anchorY
                      : drawY - ovFrame.height - 8
                  renderer.draw(ovFrame, ovDrawX, ovDrawY, {
                    atlas: shrineOvArt.handle,
                    blendMode: overlayTransToDrawBlend(shrineOvArt.meta.trans),
                  })
                }
              }
            }
          }
        }
        return
      }
    }

    reportMissingArt(
      'object',
      String(unit.classId),
      `Missing object art for classId=${unit.classId} token=${unit.token}`,
    )
  }
}

function resolveD2rVfxService(ctx: SceneSourceRenderContext): D2rVfxService | null {
  return ctx.d2rVfxService === null ? null : (ctx.d2rVfxService ?? getGlobalD2rVfxService())
}

/** D2R VFX service that currently owns the artless missile/overlay drawable filters. */
let d2rArtlessFilterOwner: object | null = null

/** Per-unit mode-entry sequence tracker for D2R monster & player timeline VFX (pruned each frame). */
const d2rTimelineModeByUnit = new Map<string, { mode: number; seq: number }>()

/** Full 1.13c Skills.txt client skill name table (`id -> lower-cased skill name`) for D2R `sourceSkill` filters. */
const D2R_SKILL_NAME_LOWER_BY_ID: ReadonlyMap<number, string> = (() => {
  const m = new Map<number, string>()
  for (let i = 0; i < SKILL_CLIENT_ROWS_113C.length; i += 1) {
    const row = SKILL_CLIENT_ROWS_113C[i]!
    if (row.skill.length > 0) {
      m.set(row.id, row.skill.toLowerCase())
    }
  }
  return m
})()

export function resolveD2rSourceSkillName(sourceSkillId: number | undefined): string | undefined {
  if (sourceSkillId === undefined) return undefined
  const fromClient = D2R_SKILL_NAME_LOWER_BY_ID.get(sourceSkillId)
  if (fromClient !== undefined) return fromClient
  const fromCatalog = SKILLS_BY_ID[sourceSkillId]
  return fromCatalog !== undefined && fromCatalog.name.length > 0
    ? fromCatalog.name.toLowerCase()
    : undefined
}

const D2R_NECROMAGE_PART_VARIANTS = ['pos', 'cld', 'fir', 'lht'] as const
const D2R_DOOMKNIGHT_PART_VARIANTS = ['pos', 'fir', 'col', 'unh'] as const
const D2R_DOOMKNIGHT_PART_HC_IDS = new Set([311, 312, 701, 702, 713])

/**
 * Resolve D2R `UnitPartComponent` active part variants (`special3`/`special4`/`special5`) from S2C 0xAC
 * `COMPOSITS` slot indices (`S3=10`, `S4=11`, `S5=12`) for monsters with per-part elemental VFX.
 */
export function resolveD2rMonsterActiveParts(
  classId: number,
  compVariants: readonly number[] | undefined,
): Readonly<Record<string, string>> | undefined {
  if (compVariants === undefined) return undefined
  if (classId === 364) {
    const s4 = compVariants[11]
    const s5 = compVariants[12] ?? s4
    if (typeof s4 !== 'number' && typeof s5 !== 'number') return undefined
    const out: Record<string, string> = {}
    if (typeof s4 === 'number') out.special4 = D2R_NECROMAGE_PART_VARIANTS[s4 & 3]!
    if (typeof s5 === 'number') out.special5 = D2R_NECROMAGE_PART_VARIANTS[s5 & 3]!
    return out
  }
  if (D2R_DOOMKNIGHT_PART_HC_IDS.has(classId)) {
    const s3 = compVariants[10]
    const s4 = compVariants[11] ?? s3
    if (typeof s3 !== 'number' && typeof s4 !== 'number') return undefined
    const out: Record<string, string> = {}
    if (typeof s3 === 'number') out.special3 = D2R_DOOMKNIGHT_PART_VARIANTS[s3 & 3]!
    if (typeof s4 === 'number') out.special4 = D2R_DOOMKNIGHT_PART_VARIANTS[s4 & 3]!
    return out
  }
  return undefined
}

const D2R_MONSTER_MODE_TOKEN: Readonly<Record<number, string>> = {
  0: 'DT',
  1: 'NU',
  2: 'WL',
  3: 'GH',
  4: 'A1',
  5: 'A2',
  6: 'BL',
  7: 'SC',
  8: 'S1',
  9: 'S2',
  10: 'S3',
  11: 'S4',
  12: 'DD',
  13: 'GH',
  14: 'SQ',
  15: 'RN',
}

const PALADIN_CHARGE_SKILL_ID = 107

export type D2rVfxPlayerClassToken = 'ama' | 'ass' | 'bar' | 'dru' | 'nec' | 'pal' | 'sor'

/**
 * Resolves the D2R `playerTimelines` mode token for a player drawable.
 * - `mode === 0` (`DT`) resolves to `'DT'` for all 7 classes (blood pools).
 * - `mode === 14` (`S2`) resolves to `'S2'` (legacy/direct Charge mode).
 * - `mode === 18` (`SQ`) resolves to `'S2'` for Paladin (`'pal'`) ONLY when actively casting
 *   Charge (`skillId === 107`, matching 1.13c `Skills.txt` `anim=SQ, seqnum=4` and D2R
 *   `paladin_state_machine.json` `modeId: 18, skillIndex: 107`).
 */
export function resolveD2rPlayerTimelineModeToken(
  d2rClass: D2rVfxPlayerClassToken | null,
  mode: number,
  castSkillId?: number,
  lastSkillId?: number,
): string | undefined {
  if (mode === 0) return 'DT'
  if (mode === 14) return 'S2'
  if (mode === 18 && d2rClass === 'pal') {
    const activeSkillId =
      castSkillId !== undefined && castSkillId > 0 ? castSkillId : lastSkillId
    if (activeSkillId === PALADIN_CHARGE_SKILL_ID) {
      return 'S2'
    }
  }
  return undefined
}

const D2R_PLAYER_CLASS_BY_ID: readonly D2rVfxPlayerClassToken[] = [
  'ama',
  'sor',
  'nec',
  'pal',
  'bar',
  'dru',
  'ass',
]

const D2R_PLAYER_CLASS_BY_TOKEN: Readonly<Record<string, D2rVfxPlayerClassToken>> = {
  am: 'ama',
  ama: 'ama',
  so: 'sor',
  sor: 'sor',
  ne: 'nec',
  nec: 'nec',
  pa: 'pal',
  pal: 'pal',
  ba: 'bar',
  bar: 'bar',
  dz: 'dru',
  dr: 'dru',
  dru: 'dru',
  ai: 'ass',
  as: 'ass',
  ass: 'ass',
}

export function resolveD2rPlayerClassToken(
  classId: number,
  token: string,
): D2rVfxPlayerClassToken | null {
  if (Number.isInteger(classId) && classId >= 0 && classId < D2R_PLAYER_CLASS_BY_ID.length) {
    return D2R_PLAYER_CLASS_BY_ID[classId]!
  }
  const lower = token.trim().toLowerCase()
  return D2R_PLAYER_CLASS_BY_TOKEN[lower] ?? null
}

function trackD2rTimelineModeEntry(
  trackerKey: string,
  mode: number,
  seenKeys: Set<string>,
): number {
  seenKeys.add(trackerKey)
  const prev = d2rTimelineModeByUnit.get(trackerKey)
  if (prev === undefined) {
    d2rTimelineModeByUnit.set(trackerKey, { mode, seq: 1 })
    return 1
  }
  if (prev.mode !== mode) {
    prev.mode = mode
    prev.seq += 1
  }
  return prev.seq
}

function syncD2rArtlessDrawableFilters(activeSvc: D2rVfxService | null): void {
  if (activeSvc !== null) {
    if (d2rArtlessFilterOwner !== activeSvc) {
      const svc = activeSvc
      d2rArtlessFilterOwner = svc
      setArtlessMissileDrawableFilter((missileKey) => {
        const entry = svc.resolveCatalogEntry('missile', missileKey)
        return entry !== null && entry.hideVanillaOnly !== true
      })
      setArtlessOverlayDrawableFilter((overlayToken) => {
        const entry = svc.resolveCatalogEntry('overlay', overlayToken)
        return entry !== null && entry.hideVanillaOnly !== true
      })
    }
  } else if (d2rArtlessFilterOwner !== null) {
    d2rArtlessFilterOwner = null
    setArtlessMissileDrawableFilter(null)
    setArtlessOverlayDrawableFilter(null)
    d2rTimelineModeByUnit.clear()
  }
}

export function drawSceneMissileDrawable(
  renderer: SpriteRenderer,
  missile: SceneMissileDrawable,
  ctx: SceneSourceRenderContext,
  nowMs: number,
  hiddenVfxKeys?: ReadonlySet<string> | null,
): void {
  if (hiddenVfxKeys !== undefined && hiddenVfxKeys !== null && hiddenVfxKeys.has(`m:${String(missile.unitId)}`)) {
    return
  }
  if (
    !missile.celFile ||
    missile.celFile.trim() === '' ||
    missile.celFile.toLowerCase() === 'sqr' ||
    missile.celFile.toLowerCase() === 'null'
  ) {
    return
  }
  const reportId = missile.missileKey || missile.celFile || String(missile.missileClassId)
  // 1.13c draws the DCC named by the row's CelFile; resolve strictly by the normalised CelFile key (Issue #1043).
  const art = resolveArtByCelFile(ctx.missileArtMap, missile.missileKey, missile.celFile)
  if (art !== undefined) {
    resolvePreloadMiss('missile', reportId)
    const animSpeed = art.meta.animSpeed
    if (!(animSpeed > 0)) {
      reportMissingArt(
        'missile-speed',
        reportId,
        `Missing animSpeed for missile key=${missile.missileKey}`,
      )
      return
    }
    const dirCount = Math.max(1, art.meta.directions)
    const dir = ((missile.direction % dirCount) + dirCount) % dirCount
    const group = art.frames[dir] ?? art.frames[0]
    const frameCount = Math.max(1, group?.length ?? 1)
    const discreteFrame =
      missile.missileKey === 'volcano' ? Math.round(missile.frame) : Math.floor(missile.frame)
    const frameIdx =
      missile.loopAnim === false || missile.missileKey === 'volcano'
        ? Math.min(frameCount - 1, Math.max(0, discreteFrame))
        : ((discreteFrame % frameCount) + frameCount) % frameCount
    const frame = group?.[frameIdx] ?? group?.[0]
    if (frame !== undefined) {
      const altitude = missile.altitude ?? 0
      const drawX =
        frame.anchorX !== undefined
          ? missile.worldX + frame.anchorX
          : missile.worldX - frame.width / 2
      const groundDrawY =
        frame.anchorY !== undefined
          ? missile.worldY + frame.anchorY
          : missile.worldY - frame.height / 2
      const drawY = groundDrawY - altitude
      const isTranslucentBlend =
        art.meta.blendMode === 'trans25' ||
        art.meta.blendMode === 'trans50' ||
        art.meta.blendMode === 'trans75'
      const resolvedBlendMode =
        missile.blendMode && missile.blendMode !== 'normal'
          ? missile.blendMode
          : isTranslucentBlend
            ? art.meta.blendMode
            : missile.trans !== undefined && missile.trans !== 0
              ? missileTransToDrawBlend(missile.trans)
              : art.meta.trans !== undefined && art.meta.trans !== 0
                ? missileTransToDrawBlend(art.meta.trans)
                : art.meta.blendMode === 'lighter' || art.meta.blendMode === 'additive'
                  ? 'additive'
                  : art.meta.blendMode === 'burn' || art.meta.blendMode === 'multiply'
                    ? 'burn'
                    : (missile.blendMode ?? 'normal')
      // D2Client.dll 0x6FB1BA90 -> 0x6FB1AA30: opaque physical missiles (not ground-layer, not additive/translucent,
      // and without UNITFLAG_NOSHADOW `0x20`) cast perspective ground shadows offset by `trunc(-altitude / 2)`.
      if (resolvedBlendMode === 'normal' && !missile.groundLayer && ((missile.flags ?? 0) & 0x20) === 0) {
        drawUnitPerspectiveShadow(
          renderer,
          frame,
          drawX,
          groundDrawY,
          art.handle,
          undefined,
          undefined,
          missile.worldY,
          altitude,
        )
      }
      renderer.draw(frame, drawX, drawY, {
        atlas: art.handle,
        blendMode: resolvedBlendMode,
      })
      return
    }
  }
  if (
    isLazySpriteArtLoading(ctx.missileArtMap, [
      celFileArtKey(missile.celFile),
      missile.missileKey,
      missile.missileKey.toLowerCase(),
    ])
  ) {
    reportPreloadMiss(
      'missile',
      reportId,
      `Missile art loading for key=${missile.missileKey} celFile=${missile.celFile} classId=${missile.missileClassId}`,
    )
    return
  }
  reportMissingArt(
    'missile',
    reportId,
    `Missing missile art for key=${missile.missileKey} celFile=${missile.celFile} classId=${missile.missileClassId}`,
  )
}

export function drawSceneOverlayDrawable(
  renderer: SpriteRenderer,
  overlay: SceneOverlayDrawable,
  ctx: SceneSourceRenderContext,
  nowMs: number,
  hiddenVfxKeys?: ReadonlySet<string> | null,
): void {
  if (
    hiddenVfxKeys !== undefined &&
    hiddenVfxKeys !== null &&
    hiddenVfxKeys.has(`o:${String(overlay.ownerUnitId)}:${String(overlay.overlayId)}:${overlay.token}`)
  ) {
    return
  }
  const lowerToken = overlay.token.toLowerCase()
  if (lowerToken === 'null' || lowerToken === '') {
    return
  }
  const authEntry = AUTHENTIC_113C_OVERLAYS[lowerToken]
  const celFile = authEntry?.filename ?? CANONICAL_113C_OVERLAYS[lowerToken]?.filename
  if (celFile !== undefined && (celFile === '' || celFile.toLowerCase() === 'null')) {
    return
  }
  const reportId = overlay.token || String(overlay.overlayId)
  const celKey = celFile ? celFileArtKey(celFile) : undefined
  const art =
    (celKey ? ctx.overlayArtMap?.get(celKey) : undefined) ??
    ctx.overlayArtMap?.get(overlay.token) ??
    ctx.overlayArtMap?.get(lowerToken)
  if (art !== undefined) {
    resolvePreloadMiss('overlay', reportId)
    const animRate = authEntry?.animRate ?? art.meta.animRate
    if (!(animRate > 0)) {
      reportMissingArt(
        'overlay-speed',
        reportId,
        `Missing animRate for overlay token=${overlay.token}`,
      )
      return
    }
    const group = art.frames[0]
    const frameCount = Math.max(1, group?.length ?? 1)
    const frameIdx =
      overlay.loop === false
        ? Math.min(frameCount - 1, Math.max(0, Math.floor(overlay.frame)))
        : ((Math.floor(overlay.frame) % frameCount) + frameCount) % frameCount
    const frame = group?.[frameIdx] ?? group?.[0]
    if (frame !== undefined) {
      const drawX =
        frame.anchorX !== undefined
          ? overlay.worldX + frame.anchorX
          : overlay.worldX - frame.width / 2
      const drawY =
        frame.anchorY !== undefined
          ? overlay.worldY + frame.anchorY
          : overlay.worldY - frame.height / 2
      renderer.draw(frame, drawX, drawY, {
        atlas: art.handle,
        blendMode: overlay.blendMode,
      })
      return
    }
  }
  if (isLazySpriteArtLoading(ctx.overlayArtMap, [celKey, overlay.token, lowerToken])) {
    reportPreloadMiss(
      'overlay',
      reportId,
      `Overlay art loading for token=${overlay.token} overlayId=${overlay.overlayId}`,
    )
    return
  }
  reportMissingArt(
    'overlay',
    reportId,
    `Missing overlay art for token=${overlay.token} overlayId=${overlay.overlayId}`,
  )
}

const HIRELING_CLASS_IDS: ReadonlySet<number> = new Set([271, 338, 359, 560, 561])

/**
 * Classifies a dynamic monster drawable into its 1.13c / MapHack automap marker (`AutomapEntityMarker`),
 * or `null` if it should not be drawn on the automap (Issue #881).
 */
export function classifyAutomapMonsterMarker(
  u: Pick<
    SceneUnitDrawable,
    | 'classId'
    | 'worldX'
    | 'worldY'
    | 'mode'
    | 'lifePct'
    | 'isCorpse'
    | 'isNpc'
    | 'flags'
    | 'isChampion'
    | 'isUnique'
    | 'isSuperUnique'
    | 'superUniqueId'
    | 'ownerType'
    | 'ownerId'
    | 'name'
    | 'nameZh'
    | 'states'
  >,
  showMonsters: boolean,
  isEn: boolean,
  localPlayerId?: number,
  partyMemberIds?: ReadonlySet<number>,
  playerNamesById?: ReadonlyMap<number, string>,
): AutomapEntityMarker | null {
  if (u.isCorpse || u.mode === 0 || u.mode === 12 || u.lifePct <= 0) {
    return null
  }
  // D2Client.dll 0x6FB1155B..0x6FB11574: UNITFLAG_21 (0x200000) suppresses automap marker.
  if (((u.flags ?? 0) & 0x200000) !== 0) {
    return null
  }
  // Unactivated Arreat Ancients statues (hcIdx 537..539) never appear on automap
  if (u.classId >= 537 && u.classId <= 539) {
    return null
  }
  // MonStats2.txt noMap === 1 (0x6fab1510(classId, 1)) suppresses automap crosshair
  if (hasMonStats2Flag(u.classId, MONSTATS2_FLAGINDEX.NOMAP)) {
    return null
  }

  // 1. Town & Friendly NPCs (1.13c white 0x216 crosshair)
  const npcDesc = getTownNpcDescriptorByHcIdx(u.classId)
  if (npcDesc) {
    return {
      x: u.worldX,
      y: u.worldY,
      kind: 'npc',
      classId: u.classId,
      alive: true,
      name: isEn ? npcDesc.displayName : npcDisplayName(npcDesc.displayName),
    }
  }
  const mk = getMonsterKindByClassId(u.classId)
  const tblLang = isEn ? 'ENG' : 'CHI'
  const isDummyName =
    mk?.nameKey?.toLowerCase() === 'dummy' ||
    u.name === 'Dummy' ||
    u.name === 'An Evil Force' ||
    u.name === '一股邪恶力量' ||
    u.name === '一股邪惡力量' ||
    u.nameZh === '一股邪恶力量' ||
    u.nameZh === '一股邪惡力量'
  if (isDummyName) {
    return null
  }
  // 1.13c D2Client 0x6fb11582 & 0x6fb11b6c -> 0x6fab1760(classId, 9):
  // Non-TownNpc monsters only draw an automap NPC crosshair/label when MonStats.txt `interact` (bit 9) is set.
  if (u.isNpc || mk?.interact) {
    const resolvedName = mk?.nameKey ? lookupTbl(mk.nameKey, tblLang) ?? mk.nameKey : undefined
    const fallbackName = isEn ? (u.name ?? resolvedName) : (u.nameZh ?? resolvedName ?? u.name)
    if (
      fallbackName === 'Dummy' ||
      fallbackName === 'An Evil Force' ||
      fallbackName === '一股邪恶力量' ||
      fallbackName === '一股邪惡力量'
    ) {
      return null
    }
    return {
      x: u.worldX,
      y: u.worldY,
      kind: 'npc',
      classId: u.classId,
      alive: true,
      ...(fallbackName ? { name: fallbackName } : {}),
    }
  }

  // 2. Friendly Player Mercenaries & Summons/Pets (1.13c 0x214/0x215/0x216 crosshairs)
  const isHirelingClass = HIRELING_CLASS_IDS.has(u.classId)
  const isPetTypeClass = u.classId in MONSTER_CLASS_TO_PET_TYPE_IDX || u.classId === 356
  if (u.ownerType === 'player' || isHirelingClass || isPetTypeClass) {
    const isForeignPlayerPet =
      u.ownerType === 'player' &&
      localPlayerId !== undefined &&
      u.ownerId !== undefined &&
      u.ownerId !== localPlayerId
    if (isForeignPlayerPet) {
      // D2Client.dll 0x6FB11640..0x6FB11653: fail closed when party membership is unknown.
      const inParty = partyMemberIds ? partyMemberIds.has(u.ownerId!) : false
      // D2Client.dll 0x6FB1161D..0x6FB11653: transformed summon (Decoy/Shadow) requires state 0x25 (37).
      // Non-party renders red (`0x6FBCC211`) with owner name; same-party renders `ownPet` (`0x6FBCC214`).
      const hasTransformState =
        u.states instanceof Set
          ? u.states.has(0x25)
          : Array.isArray(u.states)
            ? u.states.includes(0x25)
            : false
      if (!inParty) {
        if (hasTransformState) {
          const ownerName = playerNamesById?.get(u.ownerId!)
          return {
            x: u.worldX,
            y: u.worldY,
            kind: 'nonPartyPlayer',
            classId: u.classId,
            alive: true,
            ...(ownerName ? { name: ownerName } : {}),
          }
        }
        return null
      }
      return {
        x: u.worldX,
        y: u.worldY,
        kind: hasTransformState ? 'ownPet' : 'partyPet',
        classId: u.classId,
        alive: true,
      }
    }
    return {
      x: u.worldX,
      y: u.worldY,
      kind: isHirelingClass ? 'mercenary' : 'ownPet',
      classId: u.classId,
      alive: true,
    }
  }

  // 3. Hostile Monsters (only when automapShowMonsters is enabled)
  if (!showMonsters) {
    return null
  }
  if (
    (mk && mk.killable === false) ||
    !hasMonStats2Flag(u.classId, MONSTATS2_FLAGINDEX.ISATT) ||
    (u.classId >= 340 && u.classId <= 344) ||
    (u.classId >= 351 && u.classId <= 353) ||
    (u.classId >= 410 && u.classId <= 416)
  ) {
    return null
  }

  const flags = u.flags ?? 0
  let kind: AutomapEntityMarker['kind'] = 'monsterNormal'
  if (
    u.isSuperUnique === true ||
    (flags & 0x02) !== 0 ||
    u.superUniqueId !== undefined ||
    Boolean(mk?.boss && !u.isUnique && !u.isChampion && (flags & 0x0c) === 0)
  ) {
    kind = 'monsterSuperUnique'
  } else if (u.isUnique === true || (flags & 0x08) !== 0) {
    kind = 'monsterUnique'
  } else if (u.isChampion === true || (flags & 0x04) !== 0) {
    kind = 'monsterChampion'
  } else if ((flags & 0x10) !== 0) {
    kind = 'monsterMinion'
  }

  let displayName: string | undefined
  if (kind === 'monsterSuperUnique') {
    const suSpec = u.superUniqueId !== undefined ? getSuperUniqueByIndex(u.superUniqueId) : undefined
    const suName = suSpec?.nameKey ? lookupTbl(suSpec.nameKey, tblLang) ?? suSpec.nameKey : undefined
    const mkName = mk?.nameKey ? lookupTbl(mk.nameKey, tblLang) ?? mk.nameKey : undefined
    displayName = isEn ? (u.name ?? suName ?? mkName) : (u.nameZh ?? suName ?? u.name ?? mkName)
  }

  return {
    x: u.worldX,
    y: u.worldY,
    kind,
    classId: u.classId,
    alive: true,
    ...(displayName ? { name: displayName } : {}),
  }
}

/**
 * Builds a dynamic shrine radar descriptor (`AutomapShrineDescriptor`) for a shrine object
 * (`CANONICAL_113C_OBJECTS[u.classId]?.isShrine === true`), or `null` if not a shrine (Issue #881).
 */
export function buildAutomapShrineDescriptor(
  u: Pick<
    SceneUnitDrawable,
    'classId' | 'worldX' | 'worldY' | 'mode' | 'interactType' | 'shrineType' | 'flags'
  >,
  isEn: boolean,
  overlayArtMap?: ReadonlyMap<string, LoadedOverlayArt> | null,
): AutomapShrineDescriptor | null {
  const objMeta = CANONICAL_113C_OBJECTS[u.classId]
  // Issue #1371: Require selectableMask !== 0, exclude inactive desert shrine (625) and dummy evil force objects
  if (
    !objMeta?.isShrine ||
    objMeta.selectableMask === 0 ||
    u.classId === 625 ||
    (objMeta.nameEn && objMeta.nameEn.toLowerCase() === 'an evil force')
  ) {
    return null
  }
  const shrineCode =
    u.interactType !== undefined && u.interactType > 0
      ? u.interactType
      : u.shrineType !== undefined && u.shrineType > 0
        ? u.shrineType
        : u.flags !== undefined && u.flags >= 1 && u.flags <= 22
          ? u.flags
          : objMeta.parm0 === 1
            ? 2
            : objMeta.parm0 === 2
              ? 3
              : 0
  const badge = resolveAutomapShrineBadge(shrineCode)

  let overlayAtlas: AtlasHandle | undefined
  let overlayFrame: AtlasFrame | undefined
  if (badge.overlayToken && overlayArtMap) {
    const lowerToken = badge.overlayToken.toLowerCase()
    const celFile =
      AUTHENTIC_113C_OVERLAYS[lowerToken]?.filename ??
      CANONICAL_113C_OVERLAYS[lowerToken]?.filename
    const celKey = celFile ? celFileArtKey(celFile) : undefined
    const shrineOvArt =
      (celKey ? overlayArtMap.get(celKey) : undefined) ??
      overlayArtMap.get(badge.overlayToken) ??
      overlayArtMap.get(lowerToken)
    const shrineOvGroup = shrineOvArt?.frames[0]
    if (shrineOvArt && shrineOvGroup && shrineOvGroup.length > 0) {
      overlayAtlas = shrineOvArt.handle
      overlayFrame = shrineOvGroup[0]
    }
  }

  return {
    x: u.worldX,
    y: u.worldY,
    shrineCode,
    mode: u.mode,
    shortLabel: isEn ? badge.shortEn : badge.shortZh,
    labelColor: badge.labelColor,
    markerColor: badge.markerColor,
    ...(overlayAtlas && overlayFrame ? { overlayAtlas, overlayFrame } : {}),
  }
}

/**
 * Classify whether a ground item drawable qualifies for Unique (quality=7) or Set (quality=5)
 * loot beam and permanent ground label enhancements.
 *
 * Excludes gold (`gld`) and quest items (`CANONICAL_QUEST_ITEM_CODES`, which share gold text color
 * `#c4a060` in 1.13c) so only genuine Unique/Set equipment items receive beams/permanent labels.
 */
export function resolveGroundItemLootBeamQuality(
  u: SceneUnitDrawable,
  rawCode: string,
): 'unique' | 'set' | null {
  if (rawCode === 'gld' || (rawCode.length > 0 && CANONICAL_QUEST_ITEM_CODES.has(rawCode))) {
    return null
  }
  if (u.itemQuality !== undefined) {
    if (u.itemQuality === 7) return 'unique'
    if (u.itemQuality === 5) return 'set'
    return null
  }
  const resolvedQuality = resolveItemQualityString(undefined, rawCode, u)
  if (resolvedQuality === 'unique' || resolvedQuality === 'set') {
    return resolvedQuality
  }
  const normalizedColor = u.itemColor?.trim().toLowerCase()
  if (normalizedColor === '#c4a060') return 'unique'
  if (normalizedColor === '#00fc00' || normalizedColor === '#00ff00') return 'set'
  return null
}

/**
 * Render one frame driven by an engine-decoupled `SceneSource` (e.g. online `ClientWorld` + `LevelView`).
 *
 * Coordinate contract (#539): `SceneSource` already converts absolute D2GS world sub-tiles to
 * level-local sub-tiles (`world - levelView.subOrigin`) for drawables, lighting and the player;
 * this function must not re-normalise them with value-range heuristics. Until the source reports
 * `isWorldReady()` (LevelView loaded + server-assigned player position) only a cleared frame and
 * the HUD are drawn — the camera is never anchored on a guessed position.
 */
export function renderSceneSourceFrame(ctx: SceneSourceRenderContext): SceneFrameSnapshot {
  const d2rSvcForVfx = resolveD2rVfxService(ctx)
  const d2rVfxActive =
    d2rSvcForVfx !== null && typeof d2rSvcForVfx.isActive === 'function' && d2rSvcForVfx.isActive()
  // Sync artless missile/overlay filters BEFORE `buildFrameSnapshot()` so `lightningbolt` & `convictionfront`
  // immediately reflect live D2R VFX enable/disable transitions on the same frame.
  syncD2rArtlessDrawableFilters(d2rVfxActive ? d2rSvcForVfx : null)

  ctx.source?.beginFrame?.()
  try {
    const anyCtx = ctx as any
    const hudManager: HudManager | null = ctx.hudManager ?? anyCtx.hud ?? null
    const snapshot: SceneFrameSnapshot = ctx.source
      ? ctx.source.buildFrameSnapshot()
      : {
          tick: 0,
          worldReady: true,
          actId: 1,
          levelId: 1,
          viewportProfile: anyCtx.viewportProfile ?? { width: 800, height: 600 },
          playerWorld: { x: anyCtx.cameraX ?? 0, y: (anyCtx.cameraY ?? 0) - CAMERA_Y_OFFSET },
          playerSubTile: { x: 0, y: 0 },
          playerLocalSubTile: { x: 0, y: 0 },
          cameraTopLeft: anyCtx.cameraTopLeft ?? {
            x: (anyCtx.cameraX ?? 0) - (anyCtx.viewportProfile?.width ?? 800) / 2,
            y: (anyCtx.cameraY ?? 0) - (anyCtx.viewportProfile?.height ?? 600) / 2,
          },
          floorQuads: [],
          shadowQuads: [],
          lowerWallQuads: [],
          upperWallQuads: [],
          roofQuads: [],
          entities: {
            unitDrawables: anyCtx.unitDrawables ?? [],
            missileDrawables: anyCtx.missileDrawables ?? [],
            overlayDrawables: anyCtx.overlayDrawables ?? [],
            sortedDrawables:
              anyCtx.sortedDrawables ?? [
                ...(anyCtx.unitDrawables ?? []),
                ...(anyCtx.missileDrawables ?? []),
                ...(anyCtx.overlayDrawables ?? []),
              ],
            pointLights: anyCtx.pointLights ?? [],
            lightEmitters: [],
          },
        }
    const levelView = ctx.source ? ctx.source.getLevelView() : null
    const nowMs = ctx.nowMs ?? performance.now()
    const hudNowMs = ctx.hudNowMs ?? nowMs
    const renderer = ctx.renderer ?? null

    if (!snapshot.worldReady) {
      if (renderer !== null) {
        renderer.begin({ x: 0, y: 0, zoom: 1 }, [0, 0, 0])
        renderer.setLighting(null)
        renderer.flush()
        if (typeof (renderer as { end?: () => void }).end === 'function') {
          renderer.end()
        }
      }
      if (hudManager) {
        hudManager.groundItemLabelBoxes = []
        hudManager.groundItemBeams = []
        hudManager.hoveredNpcLabel = null
        hudManager.render(hudNowMs)
      }
      ctx.onFrameSnapshot?.(snapshot)
      return snapshot
    }

    const panelShiftX = snapshot.panelShiftX ?? 0
    const effectivePlayerWorld =
      snapshot.playerWorld.x === 0 &&
      snapshot.playerWorld.y === 0 &&
      (snapshot.playerLocalSubTile.x !== 0 || snapshot.playerLocalSubTile.y !== 0)
        ? subTileToWorldOrtho(snapshot.playerLocalSubTile.x, snapshot.playerLocalSubTile.y)
        : snapshot.playerWorld
    const rawCamX = effectivePlayerWorld.x + panelShiftX
    const rawCamY = effectivePlayerWorld.y + CAMERA_Y_OFFSET
    const pixelScale = renderer?.pixelScale ?? 1
    const snapToPixel = (v: number) => Math.round(v * pixelScale) / pixelScale
    const renderCamX = snapToPixel(
      ctx.source && snapshot.cameraTopLeft !== undefined
        ? snapshot.cameraTopLeft.x + snapshot.viewportProfile.width / 2
        : rawCamX + (snapshot.shakeOffsetX ?? 0),
    )
    const renderCamY = snapToPixel(
      ctx.source && snapshot.cameraTopLeft !== undefined
        ? snapshot.cameraTopLeft.y + snapshot.viewportProfile.height / 2
        : rawCamY + (snapshot.shakeOffsetY ?? 0),
    )
    const camX = renderCamX - (snapshot.shakeOffsetX ?? 0)
    const camY = renderCamY - (snapshot.shakeOffsetY ?? 0)

    if (renderer !== null) {
      ctx.tileGpuCache?.ensureActPalette(snapshot.actId)
      hudManager?.font?.setAct?.(snapshot.actId)
      renderer.begin({ x: renderCamX, y: renderCamY, zoom: 1 }, [0.02, 0.02, 0.03])

      if (ctx.backdrop) {
        renderer.setLighting(null)
        ctx.backdrop.draw(renderer, {
          levelId: snapshot.levelId,
          actId: snapshot.actId,
          tick: snapshot.tick,
          nowMs: ctx.nowMs ?? performance.now(),
          originX: renderCamX - snapshot.viewportProfile.width / 2,
          originY: renderCamY - snapshot.viewportProfile.height / 2,
          width: snapshot.viewportProfile.width,
          height: snapshot.viewportProfile.height,
          playerX: snapshot.playerSubTile.x,
          playerY: snapshot.playerSubTile.y,
          ...(snapshot.gameExiting === true ? { gameExiting: true } : {}),
        })
      }

      const sortedEntities = snapshot.entities.sortedDrawables
      const vpW = snapshot.viewportProfile.width
      const vpH = snapshot.viewportProfile.height
      const minEntityX = camX - vpW / 2 - 320
      const maxEntityX = camX + vpW / 2 + 320
      const minEntityY = camY - vpH / 2 - 360
      const maxEntityY = camY + vpH / 2 + 360

      // Graphics quality preset: decorative VFX over the budget are not drawn (presentation only).
      const vfxSkip =
        ctx.vfxBudget !== undefined ? selectVfxSkipSet(sortedEntities, ctx.vfxBudget, camX, camY) : null

      // D2R HD Skill VFX Pass 0 (PopcornFX v2 simulation + Diablo_Light collection before LightGrid build)
      let d2rVfxRenderer: D2rVfxRenderer | null = null
      let hiddenVfxKeys: Set<string> | null = null
      let d2rVfxLights: ReturnType<D2rVfxRenderer['stepAndCollectLights']> = []
      let d2rVfxLightsEnabled = false
      if (d2rSvcForVfx !== null && d2rVfxActive) {
        const vfxEntities: D2rVfxSceneEntity[] = []
        const seenTimelineUnitKeys = new Set<string>()
        for (const ent of sortedEntities) {
          if (vfxSkip !== null && vfxSkip.has(ent)) continue
          if (ent.drawableKind === 'missile') {
            const sy = ent.worldY - (ent.altitude ?? 0)
            if (
              ent.worldX < minEntityX ||
              ent.worldX > maxEntityX ||
              (ent.worldY < minEntityY && sy < minEntityY) ||
              (ent.worldY > maxEntityY && sy > maxEntityY)
            ) {
              continue
            }
            const entry = d2rSvcForVfx.resolveCatalogEntry('missile', ent.missileKey)
            if (entry !== null) {
              const entityKey = `m:${String(ent.unitId)}`
              if (entry.keepVanillaSprite !== true) {
                if (hiddenVfxKeys === null) hiddenVfxKeys = new Set<string>()
                hiddenVfxKeys.add(entityKey)
              }
              if (!entry.hideVanillaOnly) {
                const sourceSkill = resolveD2rSourceSkillName(ent.sourceSkillId)
                const missileTxt = CANONICAL_113C_MISSILES[ent.missileKey]
                const missileRangeFt =
                  missileTxt !== undefined && missileTxt.distancePx > 0
                    ? missileTxt.distancePx / 8
                    : undefined
                const missileRadiusFt =
                  missileTxt !== undefined && missileTxt.size !== undefined && missileTxt.size > 0
                    ? missileTxt.size * 2
                    : missileTxt !== undefined &&
                        ent.missileKey.startsWith('curse') &&
                        missileTxt.cltParam1 !== undefined &&
                        missileTxt.cltParam1 > 0
                      ? missileTxt.cltParam1 * 2
                      : undefined
                vfxEntities.push({
                  entityKey,
                  kind: 'missile',
                  key: ent.missileKey,
                  unitId: ent.unitId,
                  subX: ent.subX ?? 0,
                  subY: ent.subY ?? 0,
                  worldX: ent.worldX,
                  worldY: ent.worldY,
                  ...(ent.originWorldX !== undefined && ent.originWorldY !== undefined
                    ? { originWorldX: ent.originWorldX, originWorldY: ent.originWorldY }
                    : {}),
                  altitude: ent.altitude ?? 0,
                  direction: ent.direction,
                  vx: ent.vx ?? 0,
                  vy: ent.vy ?? 0,
                  frame: ent.frame,
                  totalFrames: ent.totalFrames ?? 0,
                  ...(sourceSkill !== undefined ? { sourceSkill } : {}),
                  ...(missileRangeFt !== undefined ? { missileRangeFt } : {}),
                  ...(missileRadiusFt !== undefined ? { missileRadiusFt } : {}),
                  entry,
                })
              }
            }
          } else if (ent.drawableKind === 'overlay') {
            if (
              ent.worldX < minEntityX ||
              ent.worldX > maxEntityX ||
              ent.worldY < minEntityY ||
              ent.worldY > maxEntityY
            ) {
              continue
            }
            const entry = d2rSvcForVfx.resolveCatalogEntry('overlay', ent.token)
            if (entry !== null) {
              const entityKey = `o:${String(ent.ownerUnitId)}:${String(ent.overlayId)}:${ent.token}`
              if (entry.keepVanillaSprite !== true) {
                if (hiddenVfxKeys === null) hiddenVfxKeys = new Set<string>()
                hiddenVfxKeys.add(entityKey)
              }
              if (!entry.hideVanillaOnly) {
                const alignedWorldX = ent.worldX - (ent.xOffset ?? 0)
                const isTeleport = ent.token.toLowerCase() === 'teleport'
                vfxEntities.push({
                  entityKey,
                  kind: 'overlay',
                  key: ent.token,
                  unitId: (ent.ownerUnitId * 31) ^ ent.overlayId,
                  subX: ent.subX ?? 0,
                  subY: ent.subY ?? 0,
                  worldX: alignedWorldX,
                  worldY: ent.sortY,
                  ...(ent.originWorldX !== undefined && ent.originWorldY !== undefined
                    ? { originWorldX: ent.originWorldX, originWorldY: ent.originWorldY }
                    : {}),
                  altitude: 0,
                  direction: 0,
                  vx: 0,
                  vy: 0,
                  frame: ent.frame,
                  totalFrames: ent.totalFrames,
                  hasOverlay: true,
                  ...(isTeleport
                    ? {
                        teleported: true,
                        teleportTargetWorldX: alignedWorldX,
                        teleportTargetWorldY: ent.sortY,
                      }
                    : {}),
                  entry,
                })
              }
            }
          } else if (ent.drawableKind === 'unit' && ent.unitKind === 'monster') {
            if (
              ent.worldX < minEntityX ||
              ent.worldX > maxEntityX ||
              ent.worldY < minEntityY ||
              ent.worldY > maxEntityY
            ) {
              continue
            }
            const monKey = String(ent.classId)
            const activeParts = resolveD2rMonsterActiveParts(ent.classId, ent.compVariants)
            const isAliveMonster =
              !ent.isCorpse &&
              !Boolean((ent as { dead?: boolean }).dead) &&
              ent.mode !== 0 &&
              ent.mode !== 12
            if (isAliveMonster) {
              const entry = d2rSvcForVfx.resolveCatalogEntry('monster', monKey)
              if (entry !== null && !entry.hideVanillaOnly) {
                vfxEntities.push({
                  entityKey: `u:${String(ent.unitId)}:${monKey}`,
                  kind: 'monster',
                  key: monKey,
                  unitId: ent.unitId,
                  subX: ent.subX,
                  subY: ent.subY,
                  worldX: ent.worldX,
                  worldY: ent.sortY,
                  altitude: ent.altitude ?? 0,
                  direction: ent.direction,
                  vx: 0,
                  vy: 0,
                  frame: ent.frame,
                  totalFrames: 25,
                  monsterMode: ent.mode,
                  ...(activeParts !== undefined ? { activeParts } : {}),
                  entry,
                })
              }
            }
            // Monster timelines evaluate regardless of `isCorpse`/`dead` so `DT` (mode 0) death timelines fire reliably.
            const modeSeq = trackD2rTimelineModeEntry(
              `m:${String(ent.unitId)}`,
              ent.mode,
              seenTimelineUnitKeys,
            )
            const modeToken = D2R_MONSTER_MODE_TOKEN[ent.mode]
            if (modeToken !== undefined) {
              const tlEntry = d2rSvcForVfx.resolveTimelineEntry('monster', monKey, modeToken)
              if (tlEntry !== null && !tlEntry.hideVanillaOnly) {
                vfxEntities.push({
                  entityKey: `tl:m:${String(ent.unitId)}:${modeToken}:${String(modeSeq)}`,
                  kind: 'monster',
                  key: monKey,
                  unitId: ent.unitId,
                  subX: ent.subX,
                  subY: ent.subY,
                  worldX: ent.worldX,
                  worldY: ent.sortY,
                  altitude: ent.altitude ?? 0,
                  direction: ent.direction,
                  vx: 0,
                  vy: 0,
                  frame: ent.frame,
                  totalFrames: 25,
                  monsterMode: ent.mode,
                  ...(activeParts !== undefined ? { activeParts } : {}),
                  ...(modeToken === 'DT' ? { detachedOnVanish: true } : {}),
                  entry: tlEntry,
                })
              }
            }
          } else if (ent.drawableKind === 'unit' && ent.unitKind === 'player') {
            if (
              ent.isLocalPlayer !== true &&
              (ent.worldX < minEntityX ||
                ent.worldX > maxEntityX ||
                ent.worldY < minEntityY ||
                ent.worldY > maxEntityY)
            ) {
              continue
            }
            const isAlivePlayer =
              !ent.isCorpse &&
              !Boolean((ent as { dead?: boolean }).dead) &&
              ent.mode !== 0 &&
              ent.mode !== 17
            if (isAlivePlayer && unitHasState113c(ent, 101)) {
              const psEntry = d2rSvcForVfx.resolveCatalogEntry('playerState', '101')
              if (psEntry !== null && !psEntry.hideVanillaOnly) {
                vfxEntities.push({
                  entityKey: `ps:${String(ent.unitId)}:101`,
                  kind: 'player',
                  key: '101',
                  unitId: ent.unitId,
                  subX: ent.subX,
                  subY: ent.subY,
                  worldX: ent.worldX,
                  worldY: ent.sortY,
                  altitude: ent.altitude ?? 0,
                  direction: ent.direction,
                  vx: 0,
                  vy: 0,
                  frame: ent.frame,
                  totalFrames: 25,
                  entry: psEntry,
                })
              }
            }
            // Player timelines evaluate regardless of `isCorpse`/`dead` so 7-class `DT` (mode 0) blood pools fire cleanly.
            const modeSeq = trackD2rTimelineModeEntry(
              `p:${String(ent.unitId)}`,
              ent.mode,
              seenTimelineUnitKeys,
            )
            const d2rClass = resolveD2rPlayerClassToken(ent.classId, ent.token)
            const modeToken = resolveD2rPlayerTimelineModeToken(
              d2rClass,
              ent.mode,
              ent.castState?.skillId,
              ent.lastSkillId,
            )
            if (modeToken !== undefined && d2rClass !== null) {
              const ptlEntry = d2rSvcForVfx.resolveTimelineEntry('player', d2rClass, modeToken)
              if (ptlEntry !== null && !ptlEntry.hideVanillaOnly) {
                vfxEntities.push({
                  entityKey: `tl:p:${String(ent.unitId)}:${modeToken}:${String(modeSeq)}`,
                  kind: 'player',
                  key: d2rClass,
                  unitId: ent.unitId,
                  subX: ent.subX,
                  subY: ent.subY,
                  worldX: ent.worldX,
                  worldY: ent.sortY,
                  altitude: ent.altitude ?? 0,
                  direction: ent.direction,
                  vx: 0,
                  vy: 0,
                  frame: ent.frame,
                  totalFrames: 25,
                  ...(modeToken === 'DT' ? { detachedOnVanish: true } : {}),
                  entry: ptlEntry,
                })
              }
            }
          }
        }
        // Prune departed units from the per-unit mode tracker to prevent unbounded growth.
        for (const k of d2rTimelineModeByUnit.keys()) {
          if (!seenTimelineUnitKeys.has(k)) {
            d2rTimelineModeByUnit.delete(k)
          }
        }
        d2rVfxRenderer = d2rSvcForVfx.getVfxRenderer(renderer)
        if (d2rVfxRenderer !== null) {
          const vfxCfg = d2rSvcForVfx.getConfig()
          d2rVfxLightsEnabled = vfxCfg.lightsEnabled
          d2rVfxRenderer.beginFrame()
          d2rVfxLights = d2rVfxRenderer.stepAndCollectLights(
            vfxEntities,
            nowMs,
            vfxCfg,
            renderCamX,
            renderCamY,
            levelView?.isoOriginX ?? 0,
            levelView?.isoOriginY ?? 0,
          )
        }
      }

      // The 1.13c light grid of this frame, when the scene is lit (unit sprites take one flat grid light).
      let litGrid: LightGrid | null = null
      if (ctx.lightingTargets && ctx.source) {
        let lightingInputs = ctx.source.buildLightingInputs(ctx.lightingPreset)
        if (d2rVfxLightsEnabled && (d2rVfxLights.length > 0 || hiddenVfxKeys !== null)) {
          const merged: LightEmitterInput[] = []
          for (const e of lightingInputs.lightEmitters) {
            if (
              e.unitType === 3 &&
              hiddenVfxKeys !== null &&
              hiddenVfxKeys.has(`m:${String(e.unitId)}`)
            ) {
              continue
            }
            merged.push(e)
          }
          for (let li = 0; li < d2rVfxLights.length; li += 1) {
            const dl = d2rVfxLights[li]!
            merged.push({
              unitType: 3,
              unitId: -(100000 + li),
              slot: 'd2r-vfx',
              lightType: 1,
              x8: Math.round(dl.subX * 8),
              y8: Math.round(dl.subY * 8),
              radius: dl.radiusSubTiles,
              red: dl.color[0],
              green: dl.color[1],
              blue: dl.color[2],
              fadeOnRemove: false,
            })
          }
          lightingInputs = { ...lightingInputs, lightEmitters: merged }
        }
        if (applyLightingInputs(lightingInputs, ctx.lightingTargets)) {
          litGrid = ctx.lightingTargets.lightGrid
        }
      }

      // 1.13c render callback: LoadWeather (when an act load is pending), update, floor pass.
      ctx.weather?.beginFrame({
        levelId: snapshot.levelId,
        tick: snapshot.tick,
        camX: renderCamX,
        camY: renderCamY,
        width: snapshot.viewportProfile.width,
        height: snapshot.viewportProfile.height,
        floorTiles: snapshot.floorQuads,
      })

      const drawTileQuad = (
        q: SceneTileQuad,
        options?: {
          readonly tint?: readonly [number, number, number, number]
          readonly elevationY?: number
          readonly roofHeight?: number
          readonly columnTints?: readonly (readonly [number, number, number])[]
          readonly floorFilter?: boolean
        },
      ): void => {
        const animStep =
          ctx.nowMs !== undefined
            ? Math.floor((ctx.nowMs * 80) / (40 * 200))
            : Math.floor(snapshot.tick / 2.5)
        const p =
          q.animatedPlacements && q.animatedPlacements.length > 1
            ? (q.animatedPlacements[Math.abs(animStep) % q.animatedPlacements.length] ?? q.placement)
            : q.placement
        if (!p || !ctx.tileGpuCache) return
        const pageHandle = ctx.tileGpuCache.getPageHandle(q.act || snapshot.actId, p.page)
        if (pageHandle === undefined) return
        renderer.draw(
          { x: p.x, y: p.y, width: p.width, height: p.height },
          q.worldX,
          q.worldY,
          {
            atlas: pageHandle,
            ...(options?.tint ? { tint: options.tint } : {}),
            ...(options?.elevationY !== undefined ? { elevationY: options.elevationY } : {}),
            ...(options?.roofHeight !== undefined ? { roofHeight: options.roofHeight } : {}),
            ...(options?.columnTints !== undefined ? { columnTints: options.columnTints } : {}),
            ...(options?.floorFilter !== undefined ? { floorFilter: options.floorFilter } : {}),
          },
        )
      }

      const drawWallTileQuad = (w: SceneTileQuad, fade?: { readonly alpha: number; readonly faded: boolean }): void => {
        if (!w.placement && w.blockCount !== 0) {
          reportMissingArt(
            'tile',
            `wall:${w.cellX},${w.cellY}`,
            `Missing wall tile placement at cell (${w.cellX}, ${w.cellY})`,
          )
        }
        // 0x6fb4f07c: the wall is drawn with its fade alpha `[tile+0x28]`.
        const tint: readonly [number, number, number, number] | undefined =
          fade !== undefined && fade.alpha !== 0xff ? [1, 1, 1, fade.alpha / 255] : undefined
        const faded = fade !== undefined ? fade.faded : Boolean(w.faded)
        if (litGrid !== null && (w.type ?? 1) !== 15 && w.lightDirection !== 5) {
          const columnTints = wallColumnTintsInto113c(
            litGrid,
            w.cellX,
            w.cellY,
            w.type ?? 1,
            faded,
            w.lightDirection,
            scratchWallColumnTints,
          )
          drawTileQuad(w, {
            ...(columnTints ? { columnTints } : {}),
            ...(tint !== undefined ? { tint } : {}),
          })
        } else {
          drawTileQuad(w, tint !== undefined ? { tint } : undefined)
        }
      }

      // 1.13c wall occlusion fade (0x6fb29f20 / 0x6fb2a340 / 0x6fb4ee90) and preset POPS
      // (D2Common.#10562 -> DRLGPRESET_UpdatePops 0x6fd5a6a0 / DRLGPRESET_TogglePopsVisibility 0x6fd5a180).
      const fadeOwner: object = ctx.source ?? ctx
      let fadeSlot = wallFadeTrackers.get(fadeOwner)
      if (fadeSlot === undefined || fadeSlot.levelId !== snapshot.levelId) {
        fadeSlot = { levelId: snapshot.levelId, tracker: new WallFadeTracker113c() }
        wallFadeTrackers.set(fadeOwner, fadeSlot)
      }
      const wallFade = fadeSlot.tracker
      const activePops = snapshot.pops ?? levelView?.pops
      wallFade.updatePops(
        activePops,
        Math.floor(snapshot.playerLocalSubTile.x + 0.5),
        Math.floor(snapshot.playerLocalSubTile.y + 0.5),
        nowMs,
      )
      const fadePlayer = snapshot.wallFadePlayer
      const upperWallFade = (w: SceneTileQuad): { readonly alpha: number; readonly faded: boolean } => {
        const key = wallFadeKey(w)
        // 0x6fb2a3a7: walls flagged MAPTILE_TREES skip the test; their state is left untouched.
        if (fadePlayer !== undefined && w.noFade !== true) {
          wallFade.update(key, wallOccludesPlayer113c(w.fadeBox, fadePlayer), nowMs)
        }
        return wallFade.sample(key, nowMs)
      }

      // 0. Lower ("down") walls, nTileType 16..19 — painted before the floor pass (0x6fb3b21f -> 0x6fb4ec10),
      // so the floor covers them and they only show through chasms / void.
      const sortedLowerWalls = snapshot.lowerWallQuads
      for (const w of sortedLowerWalls) {
        const popSample = wallFade.samplePopTile(w, activePops, nowMs)
        if (popSample !== null) {
          if (!popSample.visible) continue
          drawWallTileQuad(w, { alpha: popSample.alpha, faded: false })
        } else {
          drawWallTileQuad(w)
        }
      }

      // 1. Floors (0x6fac4050)
      for (const q of snapshot.floorQuads) {
        drawTileQuad(q, q.floorFilter !== undefined ? { floorFilter: q.floorFilter } : undefined)
      }

      // 1.5. Weather splashes and bubbles (DrawCels 0x6fb2fc70, right after the floor pass)
      ctx.weather?.drawGround(renderer)

      const sortedWalls = snapshot.upperWallQuads

      // D2R HD Skill VFX Pass 1 (ground decals & floor-hugging particles after floor, before shadows/entities)
      if (d2rVfxRenderer !== null && d2rSvcForVfx !== null) {
        d2rVfxRenderer.drawGroundPass(renderCamX, renderCamY, nowMs, d2rSvcForVfx.getConfig().qualityPreset)
      }

      // 2. Shadows
      for (const q of snapshot.shadowQuads) {
        drawTileQuad(q, { tint: [1, 1, 1, 0.5] })
      }

      // 3. Depth-interleaved upper walls and entities (units, missiles, overlays; 0x6fb4ee90).
      // 1.13c DrawGrid_DrawAllCells (`0x6fb2a5d0` / `0x6fb4ee90`) interleaves upper walls and units
      // by DrawGrid cell row (`cellX + cellY` vs `floor(subX / 5) + floor(subY / 5)`), breaking ties
      // within the same cell row by intra-cell isometric depth (`w.sortY <= entity.sortY`, #1330).
      let detectedLocalPlayerId = ctx.activePlayerUnitId
      let detectedLocalPlayerClass = ctx.localPlayerClassToken ?? null
      const framePlayerClasses = new Map<number, PlayerClassToken>()
      if (ctx.playerClassByUnitId) {
        for (const [uid, tok] of ctx.playerClassByUnitId.entries()) {
          framePlayerClasses.set(uid, tok)
        }
      }
      for (const ent of sortedEntities) {
        if (ent.drawableKind === 'unit' && ent.unitKind === 'player') {
          const tok = resolvePlayerClassTokenForUnit(ent.classId, ent.token)
          if (tok) framePlayerClasses.set(ent.unitId, tok)
          if (ent.isLocalPlayer === true) {
            if (detectedLocalPlayerId === undefined) detectedLocalPlayerId = ent.unitId
            if (detectedLocalPlayerClass === null && tok) detectedLocalPlayerClass = tok
          }
        }
      }
      const entityRenderCtx: SceneSourceRenderContext =
        detectedLocalPlayerId !== ctx.activePlayerUnitId ||
        detectedLocalPlayerClass !== (ctx.localPlayerClassToken ?? null) ||
        framePlayerClasses.size > 0
          ? {
              ...ctx,
              ...(detectedLocalPlayerId !== undefined ? { activePlayerUnitId: detectedLocalPlayerId } : {}),
              ...(detectedLocalPlayerClass !== null ? { localPlayerClassToken: detectedLocalPlayerClass } : {}),
              playerClassByUnitId: framePlayerClasses,
            }
          : ctx

      let wallIdx = 0
      const drawWallsBeforeEntity = (maxCellDepth: number, maxSortY: number): void => {
        while (wallIdx < sortedWalls.length) {
          const w = sortedWalls[wallIdx]!
          const wCellDepth = w.cellX + w.cellY
          if (wCellDepth > maxCellDepth || (wCellDepth === maxCellDepth && w.sortY > maxSortY)) {
            break
          }
          wallIdx += 1
          const popSample = wallFade.samplePopTile(w, activePops, nowMs)
          if (popSample !== null) {
            if (!popSample.visible) continue
            drawWallTileQuad(w, { alpha: popSample.alpha, faded: false })
          } else {
            drawWallTileQuad(w, upperWallFade(w))
          }
        }
      }

      const drawEntity = (entity: SceneEntityDrawable): void => {
        if (entity.drawableKind === 'unit') {
          if (litGrid !== null) {
            const dynamic = entity.unitKind === 'player' || entity.unitKind === 'monster'
            renderer.setUnitLight(unitFlatLightInto(litGrid, entity.lightSubX ?? entity.subX, entity.lightSubY ?? entity.subY, dynamic, scratchUnitLight))
          }
          drawSceneUnitDrawable(renderer, entity, entityRenderCtx, nowMs, snapshot.actId)
          if (litGrid !== null) renderer.setUnitLight(null)
        } else if (entity.drawableKind === 'missile') {
          if (litGrid !== null) {
            renderer.setUnitLight(unitFlatLightInto(litGrid, entity.lightSubX ?? entity.subX, entity.lightSubY ?? entity.subY, true, scratchUnitLight))
          }
          drawSceneMissileDrawable(renderer, entity, entityRenderCtx, nowMs, hiddenVfxKeys)
          if (litGrid !== null) renderer.setUnitLight(null)
        } else if (entity.drawableKind === 'overlay') {
          drawSceneOverlayDrawable(renderer, entity, entityRenderCtx, nowMs, hiddenVfxKeys)
        }
      }

      const isEntityVisible = (entity: SceneEntityDrawable): boolean => {
        if (vfxSkip !== null && vfxSkip.has(entity)) return false
        const isLocalPlayerUnit = entity.drawableKind === 'unit' && entity.isLocalPlayer === true
        const screenEntityY =
          entity.drawableKind === 'missile' || entity.drawableKind === 'unit'
            ? entity.worldY - (entity.altitude ?? 0)
            : entity.worldY
        if (
          !isLocalPlayerUnit &&
          (entity.worldX < minEntityX ||
            entity.worldX > maxEntityX ||
            (entity.worldY < minEntityY && screenEntityY < minEntityY) ||
            (entity.worldY > maxEntityY && screenEntityY > maxEntityY))
        ) {
          return false
        }
        return true
      }

      // 2.5. Dedicated draw-under pass (D2Client 0x6FB3B27D -> 0x6FB4F270: [cell+0x10] items, corpses,
      // ground missiles, DrawUnder objects, flags&0x100000) rendered globally BEFORE upper walls & standing units.
      const standingEntities: SceneEntityDrawable[] = []
      for (const entity of sortedEntities) {
        if (isUnitDrawUnder113c(entity)) {
          if (isEntityVisible(entity)) {
            drawEntity(entity)
          }
        } else {
          standingEntities.push(entity)
        }
      }

      // 3. Depth-interleaved upper walls and standing entities (D2Client 0x6FB3B283 -> 0x6FB4EE90).
      // Standing entities remain strictly monotonic in (cellDepth, sortY) so `wallIdx` never inverts.
      for (const entity of standingEntities) {
        if (!isEntityVisible(entity)) continue
        const entityCellDepth = sceneEntityCellDepth(entity)
        drawWallsBeforeEntity(entityCellDepth, entity.sortY - (levelView?.isoOriginY ?? 0))
        if (d2rVfxRenderer !== null && d2rSvcForVfx !== null) {
          d2rVfxRenderer.drawAirPassUpTo(renderCamX, renderCamY, entity.sortY, d2rSvcForVfx.getConfig().qualityPreset)
        }
        drawEntity(entity)
      }
      drawWallsBeforeEntity(Infinity, Infinity)

      // D2R HD Skill VFX Pass 2 & 3 (remaining air pass + HDR Bloom composite)
      if (d2rVfxRenderer !== null && d2rSvcForVfx !== null) {
        const vfxCfg = d2rSvcForVfx.getConfig()
        d2rVfxRenderer.drawAirPass(renderCamX, renderCamY, nowMs, vfxCfg.qualityPreset)
        d2rVfxRenderer.compositeBloom(vfxCfg.qualityPreset, vfxCfg.bloomEnabled)
      }

      // 4. Roofs (0x6fac3a00 -> D2gfx.#10023: shifted up by wRoofHeight, lit by ground-cell 6x6 grid).
      // Outer 4-pass wall-layer loop (`ebx = 1..4`, `0x6fac3a63..0x6fac3c5f`) so layer 1 completes before
      // layers 2..4 (matching final stacking order of 1.13c `(dwFlags & (ebx << 14)) == (ebx << 14)` without
      // triple-blending fading layer-3 roofs). Advances `[tile+0x28]` when `unk0x24 & 2` is set by
      // `DRLGPRESET_TogglePopsVisibility` (`0x6fd5a180`), and skips `dwFlags & 0x408` (`0x6fac3b2f`).
      for (let wallLayerPass = 1; wallLayerPass <= ROOF_WALL_LAYER_COUNT_113C; wallLayerPass += 1) {
        for (const q of snapshot.roofQuads) {
          if (resolveWallLayer113c(q) !== wallLayerPass) continue
          const popSample = wallFade.samplePopTile(q, activePops, nowMs)
          if (popSample !== null) {
            // D2Client.dll 0x6fac3b17..0x6fac3b36: visible pop clears only 0x400 (`and ebp, 0xfffffbff`),
            // then still tests `dwFlags & 0x408`, so bit 0x008 remains skipped.
            if (!popSample.visible) continue
            if (q.tileFlags !== undefined && (q.tileFlags & 0x008) !== 0) continue
          } else if (q.tileFlags !== undefined && (q.tileFlags & 0x408) !== 0) {
            continue
          }
          const roofHeight = q.roofHeight !== undefined && q.roofHeight > 0 ? q.roofHeight : undefined
          const tint: readonly [number, number, number, number] | undefined =
            popSample !== null && popSample.alpha !== 0xff ? [1, 1, 1, popSample.alpha / 255] : undefined
          drawTileQuad(
            q,
            roofHeight !== undefined || tint !== undefined
              ? {
                  ...(roofHeight !== undefined ? { roofHeight } : {}),
                  ...(tint !== undefined ? { tint } : {}),
                }
              : undefined,
          )
        }
      }

      // Disable world lighting before automap/UI sprites
      renderer.setLighting(null)

      // 4.5. Weather rain / snow lines (DrawParticles 0x6fb2fe80: after the roofs, raw palette
      // indices, so unlit)
      ctx.weather?.drawLines(renderer)

      // 5. Automap / Minimap via WebGL2 SpriteRenderer
      if (ctx.minimap && ctx.automapView) {
        const mode = ctx.automapView.getMode()
        const minimapWithLastMode = ctx.minimap as Minimap & {
          __lastAutomapRevealMode?: string
        }
        const automapWithToggle = ctx.automapView as AutomapView & {
          consumeVisibilityToggleRequest?: () => boolean
          consumeCloseRequest?: () => boolean
        }
        if (typeof automapWithToggle.consumeCloseRequest === 'function') {
          if (automapWithToggle.consumeCloseRequest()) {
            ctx.minimap.visible = false
          }
        }
        if (typeof automapWithToggle.consumeVisibilityToggleRequest === 'function') {
          if (automapWithToggle.consumeVisibilityToggleRequest()) {
            ctx.minimap.cycleDisplayMode()
          }
        }
        const prevRevealMode = minimapWithLastMode.__lastAutomapRevealMode
        if (prevRevealMode !== mode) {
          minimapWithLastMode.__lastAutomapRevealMode = mode
          if ((mode === 'level' || mode === 'act') && prevRevealMode !== undefined) {
            ctx.minimap.visible = true
          }
        }

        if (ctx.minimap.visible) {
          if (levelView && levelView.areaId > 0) {
            ctx.automapView.syncActiveLevel(levelView.areaId, levelView)
          } else if (snapshot.levelId > 0 && ctx.automapView.getCurrentAreaId() !== snapshot.levelId) {
            ctx.automapView.syncActiveLevel(snapshot.levelId)
          }
          const baseMinimapLevel = ctx.automapView.buildMinimapLevel(
            undefined,
            levelView?.areaId ?? snapshot.levelId,
          )
          const effectiveOriginX = levelView?.isoOriginX ?? baseMinimapLevel.originX ?? 0
          const effectiveOriginY = levelView?.isoOriginY ?? baseMinimapLevel.originY ?? 0
          const effectivePreRevealTown =
            Boolean(baseMinimapLevel.preRevealTown) ||
            isTownLevel(snapshot.levelId) ||
            mode === 'level' ||
            mode === 'act'
          const effectiveAutomap = baseMinimapLevel.automap
          // `u.subX`/`u.subY` on `snapshot.entities.unitDrawables` are already normalized to
          // level-local sub-tiles by `cullAndNormalizeUnitsToPaddedView` (do not re-subtract subOrigin).
          syncDynamicAutomapObjectCells113c(
            snapshot.entities.unitDrawables,
            snapshot.levelId,
            effectiveAutomap.objects as AutomapCell[],
            (cells) => ctx.minimap?.invalidateSpatialIndex(cells),
          )
          const effectiveMinimapLevel: MinimapLevel =
            (baseMinimapLevel.originX ?? 0) === effectiveOriginX &&
            (baseMinimapLevel.originY ?? 0) === effectiveOriginY &&
            Boolean(baseMinimapLevel.preRevealTown) === effectivePreRevealTown &&
            effectiveAutomap === baseMinimapLevel.automap
              ? baseMinimapLevel
              : {
                  ...baseMinimapLevel,
                  originX: effectiveOriginX,
                  originY: effectiveOriginY,
                  preRevealTown: effectivePreRevealTown,
                  automap: effectiveAutomap,
                }
          const localSub = snapshot.playerLocalSubTile
          const playerCellX = Math.floor(localSub.x / 5)
          const playerCellY = Math.floor(localSub.y / 5)
          ctx.minimap.reveal(
            effectiveMinimapLevel,
            playerCellX,
            playerCellY,
            effectivePlayerWorld.x,
            effectivePlayerWorld.y,
            false,
          )

          const isEn = getTblLang() === 'ENG'
          const radar =
            typeof ctx.automapView.getRadarConfig === 'function'
              ? ctx.automapView.getRadarConfig()
              : { automapShowMonsters: false, automapShowShrines: false }
          const highlightWaypoints =
            typeof ctx.automapView.getShowWaypoints === 'function'
              ? ctx.automapView.getShowWaypoints()
              : Boolean(radar.automapShowWaypoints)
          let localPlayerId: number | undefined
          let localPlayerDead = Boolean(hudManager?.isDead)
          let localPlayerHasBodyState = false
          const partyMemberIds = new Set<number>()
          const playerNamesById = new Map<number, string>()
          for (const u of snapshot.entities.unitDrawables) {
            if (u.unitKind === 'player') {
              if (u.name) playerNamesById.set(u.unitId, u.name)
              if (u.isPartyMember) partyMemberIds.add(u.unitId)
              if (u.isLocalPlayer) {
                localPlayerId = u.unitId
                if (u.mode === 0 || u.mode === 17 || ((u.flags ?? 0) & 0x10000) !== 0) {
                  localPlayerDead = true
                }
                if (u.states instanceof Set ? u.states.has(7) : Array.isArray(u.states) ? u.states.includes(7) : false) {
                  localPlayerHasBodyState = true
                }
              }
            }
          }
          const automapEntities: AutomapEntityMarker[] = []
          const automapShrines: AutomapShrineDescriptor[] = []
          const automapPortals: AutomapPortalDescriptor[] = []
          const automapStashes: AutomapStashDescriptor[] = []
          // Miniature portal marker art: frame 0 of the looping Town Portal sprite (`town_portal_on_hd`).
          const portalIconArt = ctx.overlayArtMap?.get('town_portal_on_hd')
          const portalIconFrame = portalIconArt?.frames[0]?.[0]
          for (const u of snapshot.entities.unitDrawables) {
            if (u.unitKind === 'monster') {
              const marker = classifyAutomapMonsterMarker(
                u,
                radar.automapShowMonsters,
                isEn,
                localPlayerId,
                partyMemberIds,
                playerNamesById,
              )
              if (marker) {
                automapEntities.push(marker)
              }
            } else if (u.unitKind === 'object') {
              if (u.classId === 59 || u.classId === 60) {
                // Label follows the active string-table language (`ENG` -> `name`, `CHI` -> `nameZh`),
                // matching the hovered world label of the same portal.
                const portalLabel = isEn ? u.name || u.nameZh : u.nameZh || u.name
                automapPortals.push({
                  x: u.worldX,
                  y: u.worldY,
                  active: true,
                  kind: u.classId === 60 ? 'red' : 'blue',
                  ...(portalLabel ? { label: portalLabel } : {}),
                  ...(portalIconArt && portalIconFrame
                    ? { iconAtlas: portalIconArt.handle, iconFrame: portalIconFrame }
                    : {}),
                })
              } else if (u.classId === 267) {
                // D2Client.dll 0x6FB11ACA..0x6FB11B29: Stash (0x10B) passes TBL 0xCF3 ("Stash").
                const stashLabel = lookupTbl('string#3315', isEn ? 'ENG' : 'CHI') ?? (isEn ? 'Stash' : '儲藏箱')
                automapStashes.push({
                  x: u.worldX,
                  y: u.worldY,
                  label: stashLabel,
                })
              } else if (radar.automapShowShrines) {
                const shrineDesc = buildAutomapShrineDescriptor(u, isEn, ctx.overlayArtMap)
                if (shrineDesc) {
                  automapShrines.push(shrineDesc)
                }
              }
            } else if (u.unitKind === 'player' && !u.isLocalPlayer) {
              const isDeadPlr = u.isCorpse || u.mode === 0 || u.mode === 17 || ((u.flags ?? 0) & 0x10000) !== 0
              if (isDeadPlr) {
                // D2Client.dll 0x6FB116EA..0x6FB11714 & 0x6FB11A25: only local player's own corpse (or matching owner GUID) is shown.
                if (
                  u.mode === 17 &&
                  localPlayerId !== undefined &&
                  u.corpseOwnerId !== undefined &&
                  u.corpseOwnerId === localPlayerId
                ) {
                  automapEntities.push({
                    x: u.worldX,
                    y: u.worldY,
                    kind: 'corpse',
                    ...(u.name !== undefined ? { name: u.name } : {}),
                  })
                }
              } else {
                automapEntities.push({
                  x: u.worldX,
                  y: u.worldY,
                  kind: u.isPartyMember && !u.isHostile ? 'party' : 'nonPartyPlayer',
                  ...(u.name !== undefined ? { name: u.name } : {}),
                })
              }
            }
          }
          ctx.minimap.draw(
            renderer,
            effectiveMinimapLevel,
            playerCellX,
            playerCellY,
            { x: camX, y: camY, zoom: 1 },
            {
              width: snapshot.viewportProfile.width,
              height: snapshot.viewportProfile.height,
            },
            {
              playerWorldX: effectivePlayerWorld.x,
              playerWorldY: effectivePlayerWorld.y,
              playerScreenX: effectivePlayerWorld.x - camX + snapshot.viewportProfile.width / 2,
              playerScreenY: effectivePlayerWorld.y - camY + snapshot.viewportProfile.height / 2,
              leftPanelOpen: Boolean(hudManager && hudManager.leftPanel !== 'none'),
              rightPanelOpen: Boolean(hudManager && hudManager.rightPanel !== 'none'),
              entities: automapEntities,
              portals: automapPortals,
              ...(automapStashes.length > 0 ? { stashes: automapStashes } : {}),
              ...(automapShrines.length > 0 ? { shrines: automapShrines } : {}),
              ...(highlightWaypoints ? { highlightWaypoints: true } : {}),
              autoMapPos: hudManager?.autoMapPos ?? ctx.minimap.autoMapPos,
              portraitState: hudManager ? (hudManager.portraitDisplayMode113c ?? (hudManager.showPartyPortraits ? 0 : 2)) : 0,
              playerDead: localPlayerDead,
              playerHasBodyState: localPlayerHasBodyState,
              levelId: snapshot.levelId,
            },
          )
        } else {
          if (ctx.minimap.lastRenderStats.warpLabels.length > 0) {
            ctx.minimap.lastRenderStats.warpLabels = []
          }
          if (ctx.minimap.lastRenderStats.entityLabels.length > 0) {
            ctx.minimap.lastRenderStats.entityLabels = []
          }
          ctx.minimap.lastRenderStats.hudText = null
        }
      }

      renderer.flush()
      if (typeof (renderer as { end?: () => void }).end === 'function') {
        renderer.end()
      }
    } else if (ctx.lightingTargets && ctx.source) {
      applyLightingInputs(ctx.source.buildLightingInputs(ctx.lightingPreset), ctx.lightingTargets)
    }

    if (hudManager) {
      const vpW = snapshot.viewportProfile.width
      const vpH = snapshot.viewportProfile.height
      const showAll = hudManager.showGroundLabels
      const groundEnhancements =
        typeof hudManager.getGroundItemEnhancements === 'function'
          ? hudManager.getGroundItemEnhancements()
          : { showUniqueSetBeams: false, alwaysShowUniqueSetLabels: false }
      const showBeams = groundEnhancements.showUniqueSetBeams
      const alwaysShowUniqueSetLabels = groundEnhancements.alwaysShowUniqueSetLabels
      const isEn = getTblLang() === 'ENG'
      const labelInputs: GroundItemLabelInput[] = []
      const groundItemBeams: GroundItemBeamDescriptor[] = []
      const overheadBubbles: Array<{
        readonly unitType: string
        readonly unitId: number
        readonly text: string
        readonly color: number
        readonly screenX: number
        readonly screenY: number
      }> = []
      let hoveredNpcLabel: {
        readonly text: string
        readonly screenX: number
        readonly screenY: number
        readonly color?: D2ColorCode
        readonly hpRatio128?: number
        readonly category?: 'npc' | 'object' | 'player' | 'merc' | 'decoy' | 'warp'
      } | null = null
      const externalHoveredId = anyCtx.hoveredUnit?.id
      // D2Client.dll 0x6FB70D30..0x6FB70D46: suppress unit-under-mouse drawing when borderType == 3 (both side panels open).
      const bothSidePanelsOpen = Boolean(
        hudManager.leftPanel !== 'none' && hudManager.rightPanel !== 'none',
      )

      for (const u of snapshot.entities.unitDrawables) {
        if (u.overheadText && !u.isCorpse) {
          const resolvedOverhead = resolveOverheadBubbleText113c(
            u.overheadText,
            u.unitKind,
            isEn ? 'ENG' : 'CHI',
          )
          const bothPanelsOpenForOverhead =
            hudManager.leftPanel !== 'none' && hudManager.rightPanel !== 'none'
          if (resolvedOverhead && !bothPanelsOpenForOverhead) {
            const screenX = Math.round(u.worldX - camX + vpW / 2)
            // D2Client.dll 0x6FB2DC4C (-30 = -0x1E for players) & 0x6FB2DAEC (-10 = -0x0A for monsters/objects).
            const yOffset = u.unitKind === 'player' ? -30 : -10
            const screenY = Math.round(u.worldY - camY + vpH / 2) + yOffset
            overheadBubbles.push({
              unitType: u.unitKind,
              unitId: u.unitId,
              text: resolvedOverhead,
              color: u.overheadColor ?? 0,
              screenX,
              screenY,
            })
          }
        }
        const isUnitHovered =
          !bothSidePanelsOpen &&
          (u.isHovered || (externalHoveredId !== undefined && u.unitId === externalHoveredId))
        if (isUnitHovered) {
          const mk = u.unitKind === 'monster' ? getMonsterKindByClassId(u.classId) : undefined
          const isDummyMonster =
            u.unitKind === 'monster' &&
            !isTownNpcHcIdx(u.classId) &&
            (mk?.nameKey?.toLowerCase() === 'dummy' ||
              u.name === 'Dummy' ||
              u.name === 'An Evil Force' ||
              u.name === '一股邪恶力量' ||
              u.name === '一股邪惡力量' ||
              u.nameZh === '一股邪恶力量' ||
              u.nameZh === '一股邪惡力量')
          const isMercUnit = u.unitKind === 'monster' && ((((u.flags ?? 0) & 0x200) !== 0) || HIRELING_CLASS_IDS.has(u.classId))
          const isShadowUnit = u.unitKind === 'monster' && (u.classId === 0x1a1 || u.classId === 0x1a2)
          const isDecoyUnit = u.unitKind === 'monster' && u.classId === 0x164
          if (u.unitKind === 'player' && !u.isLocalPlayer) {
            // D2Client.dll 0x6FB70E38..0x6FB70E88 -> 0x6FB70450: remote player (or corpse) overhead name + HP bar at y - 72.
            const tblLang = isEn ? 'ENG' : 'CHI'
            const baseName = u.name ?? ''
            if (baseName) {
              const screenX = Math.round(u.worldX - camX + vpW / 2)
              const screenY = Math.round(u.worldY - 72 - camY + vpH / 2)
              if (u.isCorpse || u.mode === 17) {
                const corpseWord = lookupTbl('string#2315', tblLang) ?? (isEn ? 'Corpse' : '屍體')
                const label = formatPersonalizedItemName113c(baseName, corpseWord, tblLang)
                hoveredNpcLabel = { text: label, screenX, screenY, color: 'red', hpRatio128: 0, category: 'player' }
              } else {
                const hpPct = Math.max(0, Math.min(100, Math.trunc((u.lifePct * 100) / 128)))
                hoveredNpcLabel = {
                  text: baseName,
                  screenX,
                  screenY,
                  color: u.isHostile ? 'red' : 'white',
                  hpRatio128: Math.trunc((hpPct * 128) / 100),
                  category: 'player',
                }
              }
            }
          } else if (isShadowUnit || (isMercUnit && !u.isCorpse)) {
            // D2Client.dll 0x6FB70EBF..0x6FB70FBE -> 0x6FB707C0: Shadow Warrior/Master (417/418) & merc (UNITFLAG_ISMERC 0x200) overhead bar at y - 72.
            const tblLang = isEn ? 'ENG' : 'CHI'
            const resolvedMkName = mk?.nameKey ? lookupTbl(mk.nameKey, tblLang) : undefined
            const label =
              (isEn ? (u.name || resolvedMkName || u.nameZh) : (u.nameZh || resolvedMkName || u.name)) ?? ''
            if (label) {
              const screenX = Math.round(u.worldX - camX + vpW / 2)
              const screenY = Math.round(u.worldY - 72 - camY + vpH / 2)
              hoveredNpcLabel = {
                text: label,
                screenX,
                screenY,
                color: 'white',
                hpRatio128: Math.max(0, Math.min(128, Math.trunc(u.lifePct))),
                category: 'merc',
              }
            }
          } else if (isDecoyUnit && !u.isCorpse && u.mode !== 0 && u.mode !== 12 && u.ownerId) {
            // D2Client.dll 0x6FB70EEB..0x6FB70F3B -> 0x6FB70390: Amazon Decoy (356) disguised as owner player overhead bar.
            const ownerEnt = snapshot.entities.unitDrawables.find(
              (p) => p.unitKind === 'player' && p.unitId === u.ownerId,
            )
            if (ownerEnt?.name) {
              const screenX = Math.round(u.worldX - camX + vpW / 2)
              const screenY = Math.round(u.worldY - 72 - camY + vpH / 2)
              hoveredNpcLabel = {
                text: ownerEnt.name,
                screenX,
                screenY,
                color: ownerEnt.isHostile ? 'red' : 'white',
                hpRatio128: Math.max(0, Math.min(128, Math.trunc(ownerEnt.lifePct))),
                category: 'decoy',
              }
            }
          } else if (
            u.unitKind === 'monster' &&
            !u.isCorpse &&
            !isDummyMonster &&
            (u.isNpc || isTownNpcHcIdx(u.classId) || mk?.interact)
          ) {
            const tblLang = isEn ? 'ENG' : 'CHI'
            const resolvedMkName = mk?.nameKey ? lookupTbl(mk.nameKey, tblLang) : undefined
            const npcText =
              getNpcDisplayNameByHcIdx(u.classId, tblLang) ??
              (isEn
                ? (u.name || resolvedMkName || u.nameZh)
                : (u.nameZh || resolvedMkName || u.name)) ??
              ''
            if (
              npcText &&
              npcText !== 'Dummy' &&
              npcText !== 'An Evil Force' &&
              npcText !== '一股邪恶力量' &&
              npcText !== '一股邪惡力量'
            ) {
              // D2Client.dll 0x6FB70E16 baseline (`worldY + 8`) minus unsigned byte `MonStats2.bin +0x0D` (`pixHeight`, `0x6FB70CA0..0x6FB70CA4`).
              const screenX = Math.round(u.worldX - camX + vpW / 2)
              const screenY = Math.round(u.worldY + 8 - getNpcPixHeight113c(u.classId) - camY + vpH / 2)
              hoveredNpcLabel = { text: npcText, screenX, screenY, category: 'npc' }
            }
          } else if (
            u.unitKind === 'monster' &&
            !u.isCorpse &&
            u.ownerType === 'player' &&
            typeof u.ownerId === 'number' &&
            u.ownerId > 0
          ) {
            const skinService = ctx.characterSkinService ?? getGlobalCharacterSkinService()
            const skinCfg = skinService.getConfig()
            const hasRevive =
              u.states === undefined
                ? false
                : u.states instanceof Set
                  ? u.states.has(96)
                  : Array.isArray(u.states)
                    ? u.states.includes(96)
                    : [...u.states].includes(96)
            const localPlayerEnt = snapshot.entities.unitDrawables.find(
              (p) => p.unitKind === 'player' && p.isLocalPlayer === true,
            )
            const resolvedLocalPlayerId = ctx.activePlayerUnitId ?? localPlayerEnt?.unitId
            const ownerPlayerEnt = snapshot.entities.unitDrawables.find(
              (p) => p.unitKind === 'player' && p.unitId === u.ownerId,
            )
            const ownerCls =
              (ownerPlayerEnt
                ? resolvePlayerClassTokenForUnit(ownerPlayerEnt.classId, ownerPlayerEnt.token)
                : null) ??
              ctx.playerClassByUnitId?.get(u.ownerId) ??
              (resolvedLocalPlayerId !== undefined && u.ownerId === resolvedLocalPlayerId
                ? (ctx.localPlayerClassToken ?? null)
                : null)
            const mMatch = shouldMinionSkinApply({
              config: skinCfg,
              monsterClassId: u.classId,
              ownerType: u.ownerType,
              ownerId: u.ownerId,
              localPlayerId: resolvedLocalPlayerId,
              ownerClassToken: ownerCls,
              isRevive: hasRevive,
            })
            if (mMatch) {
              const mSpec = skinService.getSelectedMinionSpec(mMatch.ownerClassToken, mMatch.minionKey)
              if (mSpec) {
                const screenX = Math.round(u.worldX - camX + vpW / 2)
                const screenY = Math.round(u.worldY - 72 - camY + vpH / 2)
                hoveredNpcLabel = { text: isEn ? mSpec.name.en : mSpec.name.zh, screenX, screenY, category: 'merc' }
              }
            }
          } else if (
            u.unitKind === 'object' &&
            u.isSel !== false &&
            u.noSel !== true &&
            isObjectSelectableInMode(u.classId, u.mode)
          ) {
            const objRec = OBJECTS_TXT_113C[u.classId]
            const subClass = objRec?.subClass ?? 0
            // D2Client.dll 0x6FB71148 (`test al, al; js`): SubClass & 0x80 suppresses object hover label.
            if ((subClass & 0x80) === 0) {
              const fallbackObjNames =
                (!isEn && !u.nameZh) || (isEn && !u.name)
                  ? resolveObjectDisplayName(u.classId, u.mode, undefined, undefined, snapshot.levelId)
                  : undefined
              let objText =
                (isEn
                  ? (u.name || fallbackObjNames?.name || u.nameZh || fallbackObjNames?.nameZh)
                  : (u.nameZh || fallbackObjNames?.nameZh || u.name || fallbackObjNames?.name)) ?? ''
              // D2Client.dll 0x6FB71150..0x6FB711FC: SubClass & 0x40 (Waypoint) concatenates
              // `TBL 0xF9B` (" ", #3995) + `TBL 0xF9E` ("\n", #3998) + `<CurrentLevelName>`.
              if ((subClass & 0x40) !== 0 && objText && snapshot.levelId > 0) {
                const lvlNames = getLevelNames(snapshot.levelId)
                const curLvlName = isEn ? lvlNames.nameEn : lvlNames.nameZh
                if (curLvlName && curLvlName !== 'Unknown Area' && !objText.includes(curLvlName)) {
                  objText = `${objText} \n${curLvlName}`
                }
              }
              if (objText) {
                // D2Client.dll 0x6FB71045 -> D2Common.#11059 (`Objects.txt NameOffset`, +0x168).
                const nameOffset = objRec ? objRec.nameOffset : -56
                const screenX = Math.round(u.worldX - camX + vpW / 2)
                const screenY = Math.round(u.worldY + 8 + nameOffset - camY + vpH / 2)
                hoveredNpcLabel = { text: objText, screenX, screenY, color: 'white', category: 'object' }
              }
            }
          } else if (u.unitKind === 'warp' || u.unitKind === 'tile') {
            // D2Client.dll 0x6FB70D5A..0x6FB70D6E: cull UNIT_WARP when distance > 100 (0x64) sub-tiles.
            // Compare level-local `playerLocalSubTile` against level-local `u.subX`/`u.subY`.
            const pSubX = snapshot.playerLocalSubTile.x
            const pSubY = snapshot.playerLocalSubTile.y
            const wSubX = u.subX ?? pSubX
            const wSubY = u.subY ?? pSubY
            const warpDist = Math.hypot(wSubX - pSubX, wSubY - pSubY)
            if (warpDist <= 100) {
              const tblLang = isEn ? 'ENG' : 'CHI'
              let warpText = (isEn ? (u.name || u.nameZh) : (u.nameZh || u.name)) ?? ''
              // D2Client.dll 0x6FB712AD..0x6FB712EC: destLevel == 8 (Den of Evil) switches 0x13DE (5086) vs 0x13DD (5085) by g_QuestAvail[1].
              if (u.toLevelId === 8) {
                const denAvail = anyCtx.denQuestAvailable ?? true
                warpText = lookupTbl(denAvail ? 'string#5086' : 'string#5085', tblLang) ?? warpText
              }
              if (warpText) {
                // D2Client.dll 0x6FB7125B..0x6FB71284: center at SelectX + (SelectDX >>> 1), SelectY + (SelectDY >>> 1).
                const offsetX = u.hitBox ? u.hitBox.left + (u.hitBox.width >>> 1) : 0
                const offsetY = u.hitBox ? u.hitBox.top + (u.hitBox.height >>> 1) : -40
                const screenX = Math.round(u.worldX + offsetX - camX + vpW / 2)
                const screenY = Math.round(u.worldY + 8 + offsetY - camY + vpH / 2)
                hoveredNpcLabel = { text: warpText, screenX, screenY, color: 'white', category: 'warp' }
              }
            }
          }
        }
        if (u.unitKind !== 'item') continue
        // D2Client.dll 0x6fb328a5 / 0x6fb327c0: airborne items (ITEMMODE_DROPPING === 5)
        // suppress hover and Alt ground labels until they land in mode 3 (ITEMMODE_ON_GROUND).
        if (u.mode === 5) continue
        const itemScreenX = Math.round(u.worldX - camX + vpW / 2)
        const itemScreenY = Math.round(u.worldY - camY + vpH / 2)
        if (
          itemScreenX < -60 ||
          itemScreenX > vpW + 60 ||
          itemScreenY < -20 ||
          itemScreenY > vpH + 160
        ) {
          continue
        }
        if (!isUnitHovered && !showAll && !showBeams && !alwaysShowUniqueSetLabels) {
          continue
        }
        const rawCode =
          u.code?.trim().toLowerCase() ||
          u.itemCode?.trim().toLowerCase() ||
          (u.token && !u.token.startsWith('ITM_') ? u.token.trim().toLowerCase() : '') ||
          BAKED_UI_MANIFEST.itemClassIdToCode[u.unitKind === 'item' ? u.classId : -1] ||
          ''
        const lootBeamQuality =
          showBeams || alwaysShowUniqueSetLabels
            ? resolveGroundItemLootBeamQuality(u, rawCode)
            : null
        if (showBeams && lootBeamQuality !== null) {
          groundItemBeams.push({
            id: u.unitId,
            quality: lootBeamQuality,
            screenX: itemScreenX,
            screenY: itemScreenY,
            isHovered: isUnitHovered,
          })
        }
        const forceUniqueSetLabel = alwaysShowUniqueSetLabels && lootBeamQuality !== null
        if (!isUnitHovered && ((!showAll && !forceUniqueSetLabel) || hudManager.hidesGroundItem(u.unitId))) continue
        const screenX = itemScreenX
        // D2Client.dll 0x6FB6FECF (`sub ecx, 0x10`): ground item labels lift 16px above item worldY.
        const screenY = Math.round(u.worldY - 16 - camY + vpH / 2)
        if (screenX < -60 || screenX > vpW + 60 || screenY < -10 || screenY > vpH + 20) {
          continue
        }
        const meta =
          !u.itemColor || (!u.name && !u.nameZh)
            ? resolveGroundItemMetadata(
                {
                  code: rawCode,
                  ...(u.itemQuality !== undefined ? { quality: u.itemQuality } : {}),
                  ...(u.goldAmount !== undefined ? { goldAmount: u.goldAmount } : {}),
                  ...(u.name !== undefined ? { name: u.name } : {}),
                  ...(u.ethereal !== undefined ? { ethereal: u.ethereal } : {}),
                  ...(u.sockets !== undefined ? { sockets: u.sockets } : {}),
                },
                u.goldAmount,
              )
            : undefined
        const labelText = isEn
          ? (u.name || meta?.labelEn || rawCode || `Item #${u.unitId}`)
          : (u.nameZh || meta?.labelZh || u.name || meta?.labelEn || rawCode || `Item #${u.unitId}`)
        const color =
          u.itemColor ||
          meta?.color ||
          (lootBeamQuality === 'unique'
            ? '#c4a060'
            : lootBeamQuality === 'set'
              ? '#00fc00'
              : '#ffffff')
        const measuredW =
          measureFont16LabelWidthCached(hudManager.font, labelText) +
          hudManager.groundLabelBadgesWidth(u.unitId)
        const labelHeight =
          typeof hudManager.font.getBlockHeight113c === 'function'
            ? hudManager.font.getBlockHeight113c(1, 'font16', isEn ? 'ENG' : 'CHI')
            : isEn
              ? 16
              : 14
        labelInputs.push({
          id: u.unitId,
          text: labelText,
          label: labelText,
          color,
          screenX,
          screenY,
          width: measuredW,
          height: labelHeight,
          isHovered: isUnitHovered,
        })
      }
      // D2Client.dll 0x6FB09087: hard 32-label cap (`cmp ebp, 0x20`), further bounded by graphics quality preset.
      const effectiveLabelCap = Math.min(32, ctx.groundLabelMax ?? 32)
      const cappedLabelInputs = capGroundItemLabels(
        labelInputs,
        effectiveLabelCap,
        vpW / 2,
        vpH / 2,
      )
      hudManager.overheadSpeechBubbles = overheadBubbles
      hudManager.hoveredNpcLabel = hoveredNpcLabel
      hudManager.groundItemBeams = groundItemBeams
      if (cappedLabelInputs.length === 0) {
        hudManager.groundItemLabelBoxes = []
      } else {
        const leftPanelOpen = hudManager.leftPanel !== 'none'
        const rightPanelOpen = hudManager.rightPanel !== 'none'
        const sigParts: string[] = new Array(cappedLabelInputs.length + 1)
        sigParts[0] = `${leftPanelOpen ? 1 : 0}:${rightPanelOpen ? 1 : 0}`
        for (let i = 0; i < cappedLabelInputs.length; i += 1) {
          const li = cappedLabelInputs[i]!
          sigParts[i + 1] = `${li.id}:${li.screenX},${li.screenY},${li.width}:${li.color}:${li.text}:${li.isHovered ? 1 : 0}`
        }
        const layoutSig = sigParts.join(';')
        const cachedLayout = HUD_LABEL_LAYOUT_CACHE.get(hudManager)
        if (
          cachedLayout !== undefined &&
          cachedLayout.vpW === vpW &&
          cachedLayout.vpH === vpH &&
          cachedLayout.sig === layoutSig
        ) {
          hudManager.groundItemLabelBoxes = cachedLayout.boxes
        } else {
          const boxes = layoutGroundItemLabels(cappedLabelInputs, vpW, vpH, {
            leftPanelOpen,
            rightPanelOpen,
            maxLabels: effectiveLabelCap,
          })
          HUD_LABEL_LAYOUT_CACHE.set(hudManager, { vpW, vpH, sig: layoutSig, boxes })
          hudManager.groundItemLabelBoxes = boxes
        }
      }
      hudManager.render(hudNowMs)
    }
    ctx.onFrameSnapshot?.(snapshot)
    return snapshot
  } finally {
    ctx.source?.endFrame?.()
  }
}


