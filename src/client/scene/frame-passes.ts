import type { LightGrid } from '../../common/drlg/light-grid.ts'
import type { PlayerClassToken } from '../../common/units/char-appearance.ts'
import { resolvePlayerClassTokenForUnit } from '../../common/units/character-skin.ts'
import { reportMissingArt } from '../config/missing-art.ts'
import type { AtlasHandle, DrawOptions } from '../render/renderer.ts'
import type { HudManager } from '../ui/hud-manager.ts'
import {
  resolveWallLayer113c,
  ROOF_WALL_LAYER_COUNT_113C,
  type SceneFrameSnapshot,
  type SceneTileQuad,
} from '../view/scene-source.ts'
import { isUnitDrawUnder113c, sceneEntityCellDepth, type SceneEntityDrawable } from '../view/unit-drawables.ts'
import { CAMERA_Y_OFFSET, subTileToWorldOrtho, VIEWPORT_800x600 } from '../view/viewport-profile.ts'
import {
  EMPTY_D2R_VFX_LIGHTS,
  resolveD2rVfxService,
  runD2rVfxFrameSync,
  stableD2rVfxLightUnitId,
  syncD2rArtlessDrawableFilters,
  type D2rVfxFramePassOut,
} from './d2r-vfx-scene-sync.ts'
import { renderSceneAutomapPass } from './frame-passes-automap.ts'
import { renderSceneHudPass } from './frame-passes-hud.ts'
import {
  collectGroundItemBeams,
  renderSceneGroundItemBeams,
  type SceneGroundItemBeam,
} from './ground-item-beam-pass.ts'
import {
  applyLightingInputs,
  unitFlatLightInto,
  wallColumnTintsInto113c,
  type LightEmitterInput,
  type MutableWallColumnTints,
} from './lighting-presets.ts'
import { clearPreRenderedMeshImpostors, preRenderVisibleMeshSkins } from './mesh-skin-draw.ts'
import { drawSceneMissileDrawable, drawSceneOverlayDrawable } from './missile-overlay-draw.ts'
import type { LegacySceneRenderContextFields, SceneSourceRenderContext } from './scene-context.ts'
import { drawSceneUnitDrawable } from './unit-drawable-renderer.ts'
import { selectVfxSkipSet } from './vfx-budget.ts'
import { OPAQUE_WALL_SAMPLE, wallFadeKey, WallFadeTracker113c, wallOccludesPlayer113c } from './wall-fade-113c.ts'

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
const UNLIT_WHITE: readonly [number, number, number] = Object.freeze([1, 1, 1])

const scratchWallTint: [number, number, number, number] = [1, 1, 1, 1]

const scratchRoofTint: [number, number, number, number] = [1, 1, 1, 1]

const scratchPopWallFade: { alpha: number; faded: boolean } = { alpha: 0xff, faded: false }

const SHADOW_TILE_OPTS: { readonly tint: readonly [number, number, number, number] } = Object.freeze({
  tint: Object.freeze([1, 1, 1, 0.5] as const),
})

const FLOOR_FILTER_TRUE_OPTS: { readonly floorFilter: true } = Object.freeze({ floorFilter: true })

const FLOOR_FILTER_FALSE_OPTS: { readonly floorFilter: false } = Object.freeze({ floorFilter: false })

const scratchTileDrawOpts: {
  atlas: AtlasHandle | undefined
  tint: readonly [number, number, number, number] | undefined
  elevationY: number | undefined
  roofHeight: number | undefined
  columnTints: readonly (readonly [number, number, number])[] | undefined
  floorFilter: boolean | undefined
} = {
  atlas: undefined,
  tint: undefined,
  elevationY: undefined,
  roofHeight: undefined,
  columnTints: undefined,
  floorFilter: undefined,
}

const scratchWallDrawOpts: {
  tint: readonly [number, number, number, number] | undefined
  columnTints: readonly (readonly [number, number, number])[] | undefined
} = { tint: undefined, columnTints: undefined }

const scratchRoofDrawOpts: {
  tint: readonly [number, number, number, number] | undefined
  roofHeight: number | undefined
} = { tint: undefined, roofHeight: undefined }

const scratchFramePlayerClasses = new Map<number, PlayerClassToken>()

const scratchStandingEntities: SceneEntityDrawable[] = []

const scratchD2rLitMissileKeys = new Set<string>()

const scratchD2rLightOwnerCounts = new Map<string, number>()

const scratchMergedLightEmitters: LightEmitterInput[] = []

const scratchGroundItemBeams: SceneGroundItemBeam[] = []

const scratchD2rVfxPassOut: D2rVfxFramePassOut = {
  renderer: null,
  hiddenVfxKeys: null,
  lights: EMPTY_D2R_VFX_LIGHTS,
  lightsEnabled: false,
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
    const legacyCtx = ctx as SceneSourceRenderContext & LegacySceneRenderContextFields
    const hudManager: HudManager | null = ctx.hudManager ?? legacyCtx.hud ?? null
    const snapshot: SceneFrameSnapshot = ctx.source
      ? ctx.source.buildFrameSnapshot()
      : {
          tick: 0,
          worldReady: true,
          actId: 1,
          levelId: 1,
          viewportProfile: legacyCtx.viewportProfile ?? VIEWPORT_800x600,
          playerWorld: { x: legacyCtx.cameraX ?? 0, y: (legacyCtx.cameraY ?? 0) - CAMERA_Y_OFFSET },
          playerSubTile: { x: 0, y: 0 },
          playerLocalSubTile: { x: 0, y: 0 },
          cameraTopLeft: legacyCtx.cameraTopLeft ?? {
            x: (legacyCtx.cameraX ?? 0) - (legacyCtx.viewportProfile?.width ?? 800) / 2,
            y: (legacyCtx.cameraY ?? 0) - (legacyCtx.viewportProfile?.height ?? 600) / 2,
          },
          floorQuads: [],
          shadowQuads: [],
          lowerWallQuads: [],
          upperWallQuads: [],
          roofQuads: [],
          entities: {
            unitDrawables: legacyCtx.unitDrawables ?? [],
            missileDrawables: legacyCtx.missileDrawables ?? [],
            overlayDrawables: legacyCtx.overlayDrawables ?? [],
            sortedDrawables:
              legacyCtx.sortedDrawables ?? [
                ...(legacyCtx.unitDrawables ?? []),
                ...(legacyCtx.missileDrawables ?? []),
                ...(legacyCtx.overlayDrawables ?? []),
              ],
            pointLights: legacyCtx.pointLights ?? [],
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
        hudManager.groundItemBeamsRenderedExternally = false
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
    let precollectedBeams: readonly SceneGroundItemBeam[] | undefined
    let drewBeamsExternally = false

    if (renderer !== null) {
      ctx.tileGpuCache?.ensureActPalette(snapshot.actId)
      hudManager?.font?.setAct?.(snapshot.actId)
      renderer.setSceneNeedsStencil?.(d2rVfxActive)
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
      const vfxQualityPreset = d2rSvcForVfx !== null && d2rVfxActive ? d2rSvcForVfx.getConfig().qualityPreset : 'auto'
      runD2rVfxFrameSync(
        ctx,
        d2rSvcForVfx,
        d2rVfxActive,
        levelView,
        nowMs,
        renderer,
        renderCamX,
        renderCamY,
        sortedEntities,
        minEntityX,
        maxEntityX,
        minEntityY,
        maxEntityY,
        vfxSkip,
        scratchD2rVfxPassOut,
      )
      const d2rVfxRenderer = scratchD2rVfxPassOut.renderer
      const hiddenVfxKeys = scratchD2rVfxPassOut.hiddenVfxKeys
      const d2rVfxLights = scratchD2rVfxPassOut.lights
      const d2rVfxLightsEnabled = scratchD2rVfxPassOut.lightsEnabled

      // The 1.13c light grid of this frame, when the scene is lit (unit sprites take one flat grid light).
      let litGrid: LightGrid | null = null
      if (ctx.lightingTargets && ctx.source) {
        let lightingInputs = ctx.source.buildLightingInputs(ctx.lightingPreset)
        if (d2rVfxLightsEnabled && d2rVfxLights.length > 0) {
          // Only suppress vanilla missile lights for missiles that actually emitted a live D2R light,
          // so light-budget truncation or lightless D2R effects never leave missiles unlit.
          scratchD2rLitMissileKeys.clear()
          for (let li = 0; li < d2rVfxLights.length; li += 1) {
            const ownerKey = d2rVfxLights[li]!.ownerEntityKey
            if (ownerKey !== undefined && ownerKey.startsWith('m:')) {
              scratchD2rLitMissileKeys.add(ownerKey)
            }
          }
          scratchMergedLightEmitters.length = 0
          for (const e of lightingInputs.lightEmitters) {
            if (e.unitType === 3 && scratchD2rLitMissileKeys.has(`m:${String(e.unitId)}`)) {
              continue
            }
            scratchMergedLightEmitters.push(e)
          }
          scratchD2rLightOwnerCounts.clear()
          for (let li = 0; li < d2rVfxLights.length; li += 1) {
            const dl = d2rVfxLights[li]!
            scratchMergedLightEmitters.push({
              unitType: 3,
              unitId: stableD2rVfxLightUnitId(dl.ownerEntityKey, li, scratchD2rLightOwnerCounts),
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
          lightingInputs = { ...lightingInputs, lightEmitters: scratchMergedLightEmitters }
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

      const animStep =
        ctx.nowMs !== undefined
          ? Math.floor((ctx.nowMs * 80) / (40 * 200))
          : Math.floor(snapshot.tick / 2.5)
      const tileGpuCache = ctx.tileGpuCache
      const hasFastDraw = typeof renderer.drawSpriteFast === 'function'
      const drawTileQuad = (
        q: SceneTileQuad,
        options?: {
          readonly tint?: readonly [number, number, number, number] | undefined
          readonly elevationY?: number | undefined
          readonly roofHeight?: number | undefined
          readonly columnTints?: readonly (readonly [number, number, number])[] | undefined
          readonly floorFilter?: boolean | undefined
        },
      ): void => {
        const p =
          q.animatedPlacements && q.animatedPlacements.length > 1
            ? (q.animatedPlacements[Math.abs(animStep) % q.animatedPlacements.length] ?? q.placement)
            : q.placement
        if (!p || !tileGpuCache) return
        const pageHandle = tileGpuCache.getPageHandle(q.act || snapshot.actId, p.page)
        if (pageHandle === undefined) return
        if (
          hasFastDraw &&
          (options === undefined ||
            (options.columnTints === undefined &&
              options.roofHeight === undefined &&
              options.elevationY === undefined &&
              (options.floorFilter !== true || pageHandle.indexed === true)))
        ) {
          const tint = options?.tint
          renderer.drawSpriteFast(
            pageHandle,
            p.x,
            p.y,
            p.width,
            p.height,
            q.worldX,
            q.worldY,
            p.width,
            p.height,
            tint === undefined ? 1 : tint[0],
            tint === undefined ? 1 : tint[1],
            tint === undefined ? 1 : tint[2],
            tint === undefined ? 1 : tint[3],
            'normal',
            0,
          )
          return
        }
        scratchTileDrawOpts.atlas = pageHandle
        scratchTileDrawOpts.tint = options?.tint
        scratchTileDrawOpts.elevationY = options?.elevationY
        scratchTileDrawOpts.roofHeight = options?.roofHeight
        scratchTileDrawOpts.columnTints = options?.columnTints
        scratchTileDrawOpts.floorFilter = options?.floorFilter
        renderer.draw(p, q.worldX, q.worldY, scratchTileDrawOpts as DrawOptions)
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
        let tint: readonly [number, number, number, number] | undefined
        if (fade !== undefined && fade.alpha !== 0xff) {
          scratchWallTint[3] = fade.alpha / 255
          tint = scratchWallTint
        }
        const faded = fade !== undefined ? fade.faded : Boolean(w.faded)
        if (litGrid !== null && (w.type ?? 1) !== 15 && w.lightDirection !== 5) {
          scratchWallDrawOpts.columnTints =
            wallColumnTintsInto113c(
              litGrid,
              w.cellX,
              w.cellY,
              w.type ?? 1,
              faded,
              w.lightDirection,
              scratchWallColumnTints,
            ) ?? undefined
          scratchWallDrawOpts.tint = tint
          drawTileQuad(w, scratchWallDrawOpts)
        } else if (tint !== undefined) {
          scratchWallDrawOpts.columnTints = undefined
          scratchWallDrawOpts.tint = tint
          drawTileQuad(w, scratchWallDrawOpts)
        } else {
          drawTileQuad(w)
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
      const playerFadeMoved =
        fadePlayer !== undefined &&
        wallFade.beginWallPass(fadePlayer.cellX, fadePlayer.cellY, fadePlayer.logicalIndex)
      const shouldUpdateWallFade = fadePlayer !== undefined && (playerFadeMoved || wallFade.hasActiveRamps)
      const upperWallFade = (w: SceneTileQuad): { readonly alpha: number; readonly faded: boolean } => {
        if (w.fadeBox === undefined && wallFade.size === 0) return OPAQUE_WALL_SAMPLE
        if (!shouldUpdateWallFade && wallFade.size === 0) return OPAQUE_WALL_SAMPLE
        const key = wallFadeKey(w)
        // 0x6fb2a3a7: walls flagged MAPTILE_TREES skip the test; their state is left untouched.
        if (shouldUpdateWallFade && w.noFade !== true) {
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
          if (popSample.alpha === 0xff) {
            drawWallTileQuad(w, OPAQUE_WALL_SAMPLE)
          } else {
            scratchPopWallFade.alpha = popSample.alpha
            drawWallTileQuad(w, scratchPopWallFade)
          }
        } else {
          drawWallTileQuad(w)
        }
      }

      // 1. Floors (0x6fac4050)
      for (const q of snapshot.floorQuads) {
        drawTileQuad(
          q,
          q.floorFilter === undefined
            ? undefined
            : q.floorFilter
              ? FLOOR_FILTER_TRUE_OPTS
              : FLOOR_FILTER_FALSE_OPTS,
        )
      }

      // 1.5. Weather splashes and bubbles (DrawCels 0x6fb2fc70, right after the floor pass)
      ctx.weather?.drawGround(renderer)

      const sortedWalls = snapshot.upperWallQuads
      const levelIsoOriginY = levelView?.isoOriginY ?? 0

      // D2R HD Skill VFX Pass 1a (ground decals like blood pools & cracks after floors, before shadows/corpses)
      if (d2rVfxRenderer !== null && d2rSvcForVfx !== null && typeof d2rVfxRenderer.drawDecalPass === 'function') {
        d2rVfxRenderer.drawDecalPass(renderCamX, renderCamY, nowMs, vfxQualityPreset)
      }

      // 2. Shadows
      for (const q of snapshot.shadowQuads) {
        drawTileQuad(q, SHADOW_TILE_OPTS)
      }

      // 3. Depth-interleaved upper walls and entities (units, missiles, overlays; 0x6fb4ee90).
      // 1.13c DrawGrid_DrawAllCells (`0x6fb2a5d0` / `0x6fb4ee90`) interleaves upper walls and units
      // by DrawGrid cell row (`cellX + cellY` vs `floor(subX / 5) + floor(subY / 5)`), breaking ties
      // within the same cell row by intra-cell isometric depth (`w.sortY <= entity.sortY`, #1330).
      let detectedLocalPlayerId = ctx.activePlayerUnitId
      let detectedLocalPlayerClass = ctx.localPlayerClassToken ?? null
      scratchFramePlayerClasses.clear()
      if (ctx.playerClassByUnitId) {
        for (const [uid, tok] of ctx.playerClassByUnitId.entries()) {
          scratchFramePlayerClasses.set(uid, tok)
        }
      }
      for (const ent of sortedEntities) {
        if (ent.drawableKind === 'unit' && ent.unitKind === 'player') {
          const tok = resolvePlayerClassTokenForUnit(ent.classId, ent.token)
          if (tok) scratchFramePlayerClasses.set(ent.unitId, tok)
          if (ent.isLocalPlayer === true) {
            if (detectedLocalPlayerId === undefined) detectedLocalPlayerId = ent.unitId
            if (detectedLocalPlayerClass === null && tok) detectedLocalPlayerClass = tok
          }
        }
      }
      const entityRenderCtx: SceneSourceRenderContext =
        detectedLocalPlayerId !== ctx.activePlayerUnitId ||
        detectedLocalPlayerClass !== (ctx.localPlayerClassToken ?? null) ||
        scratchFramePlayerClasses.size > 0
          ? {
              ...ctx,
              ...(detectedLocalPlayerId !== undefined ? { activePlayerUnitId: detectedLocalPlayerId } : {}),
              ...(detectedLocalPlayerClass !== null ? { localPlayerClassToken: detectedLocalPlayerClass } : {}),
              playerClassByUnitId: scratchFramePlayerClasses,
            }
          : ctx

      const frameTotalAir = d2rVfxRenderer?.totalAirCount ?? d2rVfxRenderer?.pendingAirCount ?? 0
      const airStride = frameTotalAir > 300 ? 12 : frameTotalAir > 150 ? 6 : frameTotalAir > 64 ? 3 : 1
      let wallIdx = 0
      let lastAirVfxCellDepth = Number.NEGATIVE_INFINITY
      const interleaveAirVfx = (cellDepth: number, sortY: number, isWall: boolean): void => {
        if (d2rVfxRenderer === null || d2rSvcForVfx === null) return
        if (d2rVfxRenderer.pendingAirCount === 0) return
        if (cellDepth < lastAirVfxCellDepth + airStride) return
        if (!isWall && frameTotalAir > 64) {
          if (d2rVfxRenderer.drawAirPassUpTo(renderCamX, renderCamY, sortY, vfxQualityPreset, cellDepth, 48) === false) {
            return
          }
        } else if (d2rVfxRenderer.drawAirPassUpTo(renderCamX, renderCamY, sortY, vfxQualityPreset, cellDepth) === false) {
          return
        }
        lastAirVfxCellDepth = cellDepth
      }
      const drawWallsBeforeEntity = (maxCellDepth: number, maxSortY: number): void => {
        while (wallIdx < sortedWalls.length) {
          const w = sortedWalls[wallIdx]!
          const wCellDepth = w.cellX + w.cellY
          if (wCellDepth > maxCellDepth || (wCellDepth === maxCellDepth && w.sortY > maxSortY)) {
            break
          }
          // Interleave pending air VFX strictly behind this wall BEFORE drawing the wall (coarse cellDepth rows).
          interleaveAirVfx(wCellDepth, w.sortY + levelIsoOriginY, true)
          wallIdx += 1
          const popSample = wallFade.samplePopTile(w, activePops, nowMs)
          if (popSample !== null) {
            if (!popSample.visible) continue
            if (popSample.alpha === 0xff) {
              drawWallTileQuad(w, OPAQUE_WALL_SAMPLE)
            } else {
              scratchPopWallFade.alpha = popSample.alpha
              drawWallTileQuad(w, scratchPopWallFade)
            }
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
      scratchStandingEntities.length = 0
      for (const entity of sortedEntities) {
        if (isUnitDrawUnder113c(entity)) {
          if (isEntityVisible(entity)) {
            drawEntity(entity)
          }
        } else {
          scratchStandingEntities.push(entity)
        }
      }

      // 2.8. D2R HD Skill VFX Pass 1b (flat ground auras, floor rings & PreDraw floor spells):
      // drawn AFTER floor shadows and draw-under corpses/items, strictly BELOW all standing walls & units.
      if (d2rVfxRenderer !== null && d2rSvcForVfx !== null) {
        d2rVfxRenderer.drawGroundPass(renderCamX, renderCamY, nowMs, vfxQualityPreset)
      }

      // 2.9. Batch all visible mesh-skin impostor renders into a single external pass before Pass 3.
      preRenderVisibleMeshSkins(
        renderer,
        scratchStandingEntities,
        isEntityVisible,
        entityRenderCtx,
        nowMs,
        ctx.graphicsQuality ?? 'high',
      )

      // 3. Depth-interleaved upper walls, standing entities, and air VFX (D2Client 0x6FB3B283 -> 0x6FB4EE90).
      // Standing entities remain strictly monotonic in (cellDepth, sortY) so `wallIdx` never inverts.
      try {
        for (const entity of scratchStandingEntities) {
          if (!isEntityVisible(entity)) continue
          const entityCellDepth = sceneEntityCellDepth(entity)
          drawWallsBeforeEntity(entityCellDepth, entity.sortY - levelIsoOriginY)
          interleaveAirVfx(entityCellDepth, entity.sortY, false)
          drawEntity(entity)
        }
      } finally {
        clearPreRenderedMeshImpostors()
        scratchStandingEntities.length = 0
      }
      drawWallsBeforeEntity(Infinity, Infinity)

      // D2R HD Skill VFX Pass 2 & 3 (remaining air pass + HDR Bloom composite)
      if (d2rVfxRenderer !== null && d2rSvcForVfx !== null) {
        const vfxCfg = d2rSvcForVfx.getConfig()
        d2rVfxRenderer.drawAirPass(renderCamX, renderCamY, nowMs, vfxCfg.qualityPreset)
        d2rVfxRenderer.compositeBloom(vfxCfg.qualityPreset, vfxCfg.bloomEnabled)
      }

      // 4. Roofs (0x6fac3a00 -> D2gfx.#10023: shifted up by wRoofHeight, lit by ground-cell 6x6 grid).
      // `scene-source.ts` sorts `roofQuads` ascending by `resolveWallLayer113c`, so the common path
      // iterates `roofQuads` once (falling back to the 4-pass filter only for unsorted inputs).
      const roofs = snapshot.roofQuads
      if (roofs.length > 0) {
        const drawRoofQuad = (q: SceneTileQuad): void => {
          const popSample = wallFade.samplePopTile(q, activePops, nowMs)
          if (popSample !== null) {
            // D2Client.dll 0x6fac3b17..0x6fac3b36: visible pop clears only 0x400 (`and ebp, 0xfffffbff`),
            // then still tests `dwFlags & 0x408`, so bit 0x008 remains skipped.
            if (!popSample.visible) return
            if (q.tileFlags !== undefined && (q.tileFlags & 0x008) !== 0) return
          } else if (q.tileFlags !== undefined && (q.tileFlags & 0x408) !== 0) {
            return
          }
          const roofHeight = q.roofHeight !== undefined && q.roofHeight > 0 ? q.roofHeight : undefined
          let tint: readonly [number, number, number, number] | undefined
          if (popSample !== null && popSample.alpha !== 0xff) {
            scratchRoofTint[3] = popSample.alpha / 255
            tint = scratchRoofTint
          }
          if (roofHeight !== undefined || tint !== undefined) {
            scratchRoofDrawOpts.roofHeight = roofHeight
            scratchRoofDrawOpts.tint = tint
            drawTileQuad(q, scratchRoofDrawOpts)
          } else {
            drawTileQuad(q)
          }
        }
        let roofsSorted = true
        let prevLayer = resolveWallLayer113c(roofs[0]!)
        for (let i = 1; i < roofs.length; i += 1) {
          const layer = resolveWallLayer113c(roofs[i]!)
          if (layer < prevLayer) {
            roofsSorted = false
            break
          }
          prevLayer = layer
        }
        if (roofsSorted) {
          for (let i = 0; i < roofs.length; i += 1) {
            const q = roofs[i]!
            const layer = resolveWallLayer113c(q)
            if (layer < 1) continue
            if (layer > ROOF_WALL_LAYER_COUNT_113C) break
            drawRoofQuad(q)
          }
        } else {
          for (let wallLayerPass = 1; wallLayerPass <= ROOF_WALL_LAYER_COUNT_113C; wallLayerPass += 1) {
            for (let i = 0; i < roofs.length; i += 1) {
              const q = roofs[i]!
              if (resolveWallLayer113c(q) !== wallLayerPass) continue
              drawRoofQuad(q)
            }
          }
        }
      }

      // Draw post-roof rain/automap unlit without flushing the lit batch (when lighting is active).
      if (litGrid !== null && typeof renderer.setUnitLight === 'function') {
        renderer.setUnitLight(UNLIT_WHITE)
      } else {
        renderer.setLighting(null)
      }

      // 4.5. Weather rain / snow lines (DrawParticles 0x6fb2fe80: after the roofs, raw palette
      // indices, so unlit)
      ctx.weather?.drawLines(renderer)

      // 4.6. Unique/Set ground-item loot beams (additive PMA in blend group 0, behind automap & HUD)
      const showBeams =
        hudManager !== null &&
        typeof hudManager.getGroundItemEnhancements === 'function' &&
        hudManager.getGroundItemEnhancements().showUniqueSetBeams
      if (showBeams && hudManager !== null) {
        const bothSidePanelsOpen = hudManager.leftPanel !== 'none' && hudManager.rightPanel !== 'none'
        precollectedBeams = collectGroundItemBeams(
          snapshot.entities.unitDrawables,
          camX,
          camY,
          vpW,
          vpH,
          bothSidePanelsOpen,
          legacyCtx.hoveredUnit?.id,
          scratchGroundItemBeams,
        )
        if (precollectedBeams.length > 0) {
          drewBeamsExternally = renderSceneGroundItemBeams(renderer, precollectedBeams, hudNowMs)
        }
      }

      // 5. Automap / Minimap via WebGL2 SpriteRenderer
      if (ctx.minimap && ctx.automapView) {
        renderSceneAutomapPass(ctx, hudManager, snapshot, levelView, renderer, effectivePlayerWorld, camX, camY)
      }

      if (litGrid !== null && typeof renderer.setUnitLight === 'function') {
        renderer.setUnitLight(null)
      }
      renderer.flush()
      if (typeof (renderer as { end?: () => void }).end === 'function') {
        renderer.end()
      }
    } else if (ctx.lightingTargets && ctx.source) {
      applyLightingInputs(ctx.source.buildLightingInputs(ctx.lightingPreset), ctx.lightingTargets)
    }

    if (hudManager) {
      hudManager.groundItemBeamsRenderedExternally = drewBeamsExternally
      renderSceneHudPass(ctx, hudManager, snapshot, hudNowMs, camX, camY, precollectedBeams)
    }
    ctx.onFrameSnapshot?.(snapshot)
    return snapshot
  } finally {
    scratchD2rVfxPassOut.renderer = null
    scratchD2rVfxPassOut.hiddenVfxKeys = null
    scratchD2rVfxPassOut.lights = EMPTY_D2R_VFX_LIGHTS
    scratchD2rVfxPassOut.lightsEnabled = false
    ctx.source?.endFrame?.()
  }
}
