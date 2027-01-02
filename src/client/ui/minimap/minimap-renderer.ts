import {
  AUTOMAP_CROSSHAIR_COLORS,
  AUTOMAP_MONSTER_COLORS,
  AUTOMAP_PORTAL_ICON_HEIGHT_FULL,
  AUTOMAP_PORTAL_ICON_HEIGHT_MINI,
  AUTOMAP_PORTAL_ICON_TINT_BLUE,
  AUTOMAP_PORTAL_ICON_TINT_RED,
  AUTOMAP_SPATIAL_BUCKET_SHIFT,
  AUTOMAP_WAYPOINT_HIGHLIGHT_SCALE,
  AUTOMAP_WAYPOINT_HIGHLIGHT_TINT,
  automapFadeTint,
  computeAutomapViewport,
  resolveAutomapSheetName,
} from './automap-constants.ts'
import { AUTOMAP_UI_MANIFEST, type AutomapSpriteAtlasMeta, type AutomapSpriteKey } from '../../../common/items/baked-ui-meta.ts'
import { getGlobalD2rUiAssetsService } from '../d2r-ui-service.ts'
import type { AtlasHandle, SpriteRenderer } from '../../render/renderer.ts'
import { computeAutomapObjectPixelCoords, getCrosshairSegments, type AutomapCell } from '../../../common/formats/automap-table.ts'
import type {
  AutomapCrosshairSegment,
  AutomapHudFootprint,
  MinimapContext,
  MinimapDrawOptions,
  MinimapLevel,
} from './minimap-context.ts'
import type { D2FontRenderer } from '../font.ts'
import { DRLG_GetActNoFromLevelId } from '../../../common/drlg/drlg-drlg.ts'
import { getOrBuildSpatialIndex, isAutomapCellRevealed, seenFor } from './minimap-reveal.ts'
import { resolveAtlasHandle } from './minimap-atlas.ts'
import { resolveAutomapShrineBadge } from '../../../common/world/automap-metadata.ts'
import { resolveLayerNo113c } from './automap-buffer-loader.ts'

interface MinimapSlotCache {
  initialized: boolean
  bMinimap: boolean
  expansion: boolean
  renderer: SpriteRenderer | null
  atlasesSize: number
  d2rActive: boolean
  d2rAtlasesSize: number
  d2rUiRevision: number
  sheetNames: [AutomapSpriteKey, AutomapSpriteKey, AutomapSpriteKey, AutomapSpriteKey]
  sheetMetas: [
    AutomapSpriteAtlasMeta | undefined,
    AutomapSpriteAtlasMeta | undefined,
    AutomapSpriteAtlasMeta | undefined,
    AutomapSpriteAtlasMeta | undefined,
  ]
  atlasHandles: [AtlasHandle | null, AtlasHandle | null, AtlasHandle | null, AtlasHandle | null]
  vanillaHandles: [
    AtlasHandle | undefined,
    AtlasHandle | undefined,
    AtlasHandle | undefined,
    AtlasHandle | undefined,
  ]
}

const minimapSlotCacheByCtx = new WeakMap<MinimapContext, MinimapSlotCache>()

function getCachedMinimapSlots(mm: MinimapContext, renderer: SpriteRenderer): MinimapSlotCache {
  let cache = minimapSlotCacheByCtx.get(mm)
  const d2rUi = getGlobalD2rUiAssetsService()
  const d2rActive = d2rUi.isAutomapActive()
  const d2rUiRevision = d2rActive ? d2rUi.getUiRevision() : 0
  if (cache === undefined) {
    cache = {
      initialized: false,
      bMinimap: mm.bMinimap,
      expansion: mm.expansion,
      renderer: null,
      atlasesSize: -1,
      d2rActive: false,
      d2rAtlasesSize: -1,
      d2rUiRevision: -1,
      sheetNames: ['MaxiMap', 'MaxiMap', 'MaxiMap', 'MaxiMap'],
      sheetMetas: [undefined, undefined, undefined, undefined],
      atlasHandles: [null, null, null, null],
      vanillaHandles: [undefined, undefined, undefined, undefined],
    }
    minimapSlotCacheByCtx.set(mm, cache)
  }
  const namesStale =
    !cache.initialized || cache.bMinimap !== mm.bMinimap || cache.expansion !== mm.expansion
  if (namesStale) {
    const names = cache.sheetNames
    names[0] = resolveAutomapSheetName(0, mm.bMinimap, undefined, mm.expansion)
    names[1] = resolveAutomapSheetName(1, mm.bMinimap, undefined, mm.expansion)
    names[2] = resolveAutomapSheetName(2, mm.bMinimap, undefined, mm.expansion)
    names[3] = mm.expansion ? resolveAutomapSheetName(3, mm.bMinimap, undefined, true) : names[0]
    const metas = cache.sheetMetas
    metas[0] = AUTOMAP_UI_MANIFEST.atlases[names[0]]
    metas[1] = AUTOMAP_UI_MANIFEST.atlases[names[1]]
    metas[2] = AUTOMAP_UI_MANIFEST.atlases[names[2]]
    metas[3] = mm.expansion ? AUTOMAP_UI_MANIFEST.atlases[names[3]] : undefined
    cache.bMinimap = mm.bMinimap
    cache.expansion = mm.expansion
  }
  const names = cache.sheetNames
  const vh = cache.vanillaHandles
  const v0 = mm.atlases.get(names[0])
  const v1 = mm.atlases.get(names[1])
  const v2 = mm.atlases.get(names[2])
  const v3 = mm.expansion ? mm.atlases.get(names[3]) : undefined
  const handlesStale =
    namesStale ||
    cache.renderer !== renderer ||
    cache.atlasesSize !== mm.atlases.size ||
    cache.d2rActive !== d2rActive ||
    cache.d2rAtlasesSize !== mm.d2rAtlases.size ||
    cache.d2rUiRevision !== d2rUiRevision ||
    (!d2rActive && mm.d2rAtlases.size > 0) ||
    (d2rActive && mm.d2rAtlasRenderer !== renderer) ||
    vh[0] !== v0 ||
    vh[1] !== v1 ||
    vh[2] !== v2 ||
    vh[3] !== v3
  if (handlesStale) {
    const metas = cache.sheetMetas
    const handles = cache.atlasHandles
    handles[0] = resolveAtlasHandle(mm, renderer, names[0], metas[0])
    handles[1] = resolveAtlasHandle(mm, renderer, names[1], metas[1])
    handles[2] = resolveAtlasHandle(mm, renderer, names[2], metas[2])
    handles[3] = mm.expansion ? resolveAtlasHandle(mm, renderer, names[3], metas[3]) : null
    vh[0] = v0
    vh[1] = v1
    vh[2] = v2
    vh[3] = v3
    cache.renderer = renderer
    cache.atlasesSize = mm.atlases.size
    cache.d2rActive = d2rActive
    cache.d2rAtlasesSize = mm.d2rAtlases.size
    cache.d2rUiRevision = d2rUiRevision
    cache.initialized = true
  }
  return cache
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
export function drawMinimap(
  mm: MinimapContext,
  renderer: SpriteRenderer,
  level: MinimapLevel,
  playerCellX: number,
  playerCellY: number,
  view: { readonly x: number; readonly y: number; readonly zoom: number },
  viewport: { readonly width: number; readonly height: number },
  options?: MinimapDrawOptions,
): void {
  const panKey = level.layerKey ?? level.key
  if (mm.lastLevelKey !== null && mm.lastLevelKey !== panKey) {
    if (mm.spMapSession && mm.lastDrawnLevel) {
      mm.saveCurrentLayerToMapFile113c(mm.lastDrawnLevel)
    }
    mm.resetPan()
  }
  if (mm.spMapSession) {
    const layerNo = resolveLayerNo113c(level)
    if (!mm.spMapSession.loadedLayers.has(layerNo)) {
      mm.loadLayerFromMapFile113c(level, layerNo)
    }
  }
  mm.lastLevelKey = panKey
  mm.lastDrawnLevel = level

  const screenW = Math.max(1, Math.trunc(viewport.width))
  const screenH = Math.max(1, Math.trunc(viewport.height))
  const effAutoMapPos = options?.autoMapPos ?? mm.autoMapPos
  const effPortraitState = options?.portraitState ?? 0
  const portraitNonTwo = effPortraitState !== 2 ? 1 : 0
  // D2Client.dll 0x6FB0F9F0..0x6FB0FA3B: changing AutoMapPos or portrait state in mini mode resets automap center.
  if (mm.bMinimap && (portraitNonTwo !== mm.lastPortraitNonTwo || effAutoMapPos !== mm.lastAutoMapPos)) {
    mm.lastPortraitNonTwo = portraitNonTwo
    mm.lastAutoMapPos = effAutoMapPos
    mm.resetPan()
  }
  const vp = computeAutomapViewport(
    screenW,
    screenH,
    mm.bMinimap,
    options?.leftPanelOpen ?? false,
    options?.rightPanelOpen ?? false,
    mm.panX,
    mm.panY,
    effAutoMapPos,
    effPortraitState,
  )

  const automapLayer = level.automap
  if (!automapLayer) {
    throw new Error(
      `[Minimap] Missing authentic automap layer data for level ${String(level.levelId ?? level.key)}`,
    )
  }
  mm.lastRenderStats.mode = mm.mode
  mm.lastRenderStats.bMinimap = mm.bMinimap
  mm.lastRenderStats.divisor = vp.divisor
  mm.lastRenderStats.fadeState = mm.fadeState
  mm.lastRenderStats.fadeAlpha = mm.fadeAlpha
  mm.lastRenderStats.showParty = mm.showParty
  mm.lastRenderStats.showNames = mm.showNames
  mm.lastRenderStats.panX = mm.panX
  mm.lastRenderStats.panY = mm.panY
  mm.lastRenderStats.viewport = vp
  mm.lastRenderStats.cellCounts.floors = automapLayer.floors.length
  mm.lastRenderStats.cellCounts.walls = automapLayer.walls.length
  mm.lastRenderStats.cellCounts.objects = automapLayer.objects.length
  mm.lastRenderStats.cellCounts.extras = automapLayer.extras.length
  mm.lastRenderStats.cellCounts.total =
    automapLayer.floors.length +
    automapLayer.walls.length +
    automapLayer.objects.length +
    automapLayer.extras.length
  mm.lastRenderStats.spritesDrawn.floors = 0
  mm.lastRenderStats.spritesDrawn.walls = 0
  mm.lastRenderStats.spritesDrawn.objects = 0
  mm.lastRenderStats.spritesDrawn.extras = 0
  mm.lastRenderStats.spritesDrawn.portals = 0
  mm.lastRenderStats.spritesDrawn.shrines = 0
  mm.lastRenderStats.spritesDrawn.waypoints = 0
  mm.lastRenderStats.spritesDrawn.total = 0
  mm.lastRenderStats.crosshairsDrawn.player = 0
  mm.lastRenderStats.crosshairsDrawn.party = 0
  mm.lastRenderStats.crosshairsDrawn.npcs = 0
  mm.lastRenderStats.crosshairsDrawn.mercenaries = 0
  mm.lastRenderStats.crosshairsDrawn.bosses = 0
  mm.lastRenderStats.crosshairsDrawn.monsters = 0
  mm.lastRenderStats.crosshairsDrawn.portals = 0
  mm.lastRenderStats.crosshairsDrawn.total = 0
  mm.lastRenderStats.revealedRooms = mm.revealedRoomCount(level.key)
  mm.lastRenderStats.warpLabels = []
  mm.lastRenderStats.entityLabels = []
  mm.lastRenderStats.hudText = null

  if (!mm.visible) return

  const seen = seenFor(mm, level)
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
    mm.lastRenderStats.viewport = { ...vp, centerX: anchorX, centerY: anchorY }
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
  // Skip scissor state changes and double batch flushes when the fullscreen automap covers the entire viewport.
  const gl = (renderer as unknown as { gl?: WebGL2RenderingContext | null }).gl
  const scissorRenderer = renderer as unknown as { setScissorEnabled?: (enabled: boolean) => void }
  const needsScissor = !(vp.vpX <= 0 && vp.vpY <= 0 && vp.vpW >= screenW && vp.vpH >= screenH)
  let scissorApplied = false
  if (needsScissor && gl && typeof gl.enable === 'function' && typeof gl.scissor === 'function') {
    renderer.flush()
    gl.enable(gl.SCISSOR_TEST)
    scissorRenderer.setScissorEnabled?.(true)
    const pixelScale = renderer.pixelScale ?? 1
    const scissorX = Math.max(0, Math.round(vp.vpX * pixelScale))
    const scissorY = Math.max(0, Math.round((screenH - (vp.vpY + vp.vpH)) * pixelScale))
    const scissorW = Math.max(1, Math.round(vp.vpW * pixelScale))
    const scissorH = Math.max(1, Math.round(vp.vpH * pixelScale))
    gl.scissor(scissorX, scissorY, scissorW, scissorH)
    scissorApplied = true
  }

  mm.fadeAct0 = DRLG_GetActNoFromLevelId(options?.levelId ?? level.levelId ?? 0)
  const isDistanceFade = !mm.bMinimap && mm.fadeState === 1
  const uniformTint = automapFadeTint(mm.fadeAlpha)
  const divisor = mm.bMinimap ? 20 : 10
  const halfAnchorX = mm.bMinimap ? 4 : 8
  const vpRight = vp.vpX + vp.vpW
  const vpBottom = vp.vpY + vp.vpH
  const drawOptions = mm.scratchDrawOptions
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
    level.layerKey !== undefined ? mm.exploredWorldTilesByLayer.get(level.layerKey) : undefined
  const slotCache = getCachedMinimapSlots(mm, renderer)
  const sheetMetasBySlot = slotCache.sheetMetas
  const atlasHandlesBySlot = slotCache.atlasHandles
  const viewX = view.x
  const viewY = view.y
  const vpX = vp.vpX
  const vpY = vp.vpY
  const levelHasCells = level.cellsX > 0 && level.cellsY > 0
  const levelPreRevealTown = level.preRevealTown === true && levelHasCells
  const hasFastDraw = typeof renderer.drawSpriteFast === 'function'

  const drawSingleCell = (
    cell: AutomapCell,
    layerKey: 'floors' | 'walls' | 'objects' | 'extras',
    ignoreFogOfWar: boolean,
  ): void => {
    const rawSaved = cell.fSaved ?? 0
    const slot = rawSaved < 0 ? 0 : rawSaved > 3 ? 3 : rawSaved | 0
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
      drawLeft + frame.width < vpX ||
      drawLeft > vpRight ||
      drawTop + frame.height < vpY ||
      drawTop > vpBottom
    ) {
      return
    }
    if (
      (!ignoreFogOfWar || cell.preRevealed === false) &&
      !(levelHasCells && cell.preRevealed === true) &&
      !isAutomapCellRevealed(mm, level, seen, cell, worldSet)
    ) {
      return
    }

    let tint = uniformTint
    if (isDistanceFade) {
      const alpha = mm.getCellFadeAlpha(
        screenX,
        screenY,
        anchorX,
        anchorY,
        mm.bMinimap,
      )
      tint = automapFadeTint(alpha)
    }

    if (hasFastDraw) {
      renderer.drawSpriteFast(
        atlasHandle,
        frame.x,
        frame.y,
        frame.width,
        frame.height,
        viewX + (drawLeft - halfScreenW) * invZoom,
        viewY + (drawTop - halfScreenH) * invZoom,
        frame.width * invZoom,
        frame.height * invZoom,
        tint[0],
        tint[1],
        tint[2],
        tint[3],
        drawOptions.blendMode,
        0,
      )
    } else {
      drawOptions.atlas = atlasHandle
      drawOptions.width = frame.width * invZoom
      drawOptions.height = frame.height * invZoom
      drawOptions.tint = tint
      renderer.draw(
        frame,
        viewX + (drawLeft - halfScreenW) * invZoom,
        viewY + (drawTop - halfScreenH) * invZoom,
        drawOptions,
      )
    }
    mm.lastRenderStats.spritesDrawn[layerKey] += 1
    mm.lastRenderStats.spritesDrawn.total += 1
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
    const spatialIndex = getOrBuildSpatialIndex(mm, cells)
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
    drawLayerCells(automapLayer.floors, 'floors', levelPreRevealTown)
    // 2. Layer 1 (`walls`)
    drawLayerCells(automapLayer.walls, 'walls', levelPreRevealTown)
    // 3. Layer 2 (`objects`)
    drawLayerCells(automapLayer.objects, 'objects', levelPreRevealTown)
    // 4. Layer 3 (`extras` — pre-revealed town entrances/crosses + revealed warps/waypoints/shrines)
    drawLayerCells(automapLayer.extras, 'extras', true)
  }

  // 5. Dynamic active Town Portals (`D2Client.dll` `0x6fb11490` object branch `0x6fb114b9..0x6fb1154c`
  //    + `0x6fb119e0` object branch `0x6fb11aca..0x6fb11b33`): in 1.13c class `59` / `60` objects are NOT drawn
  //    with a `MaxiMap` cell; they get the same 12-segment crosshair as units (`0x6fb0f1c0`) in the
  //    portal palette colour `0x6FBCC218` = `RGB(244, 244, 0)`. Class `60` is skipped in levels
  //    `111`, `112`, `117`, `125..127` (`0x6fb114f2..0x6fb11522`).
  const maxiMeta = sheetMetasBySlot[0]
  const maxiAtlas = atlasHandlesBySlot[0]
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
        const iconH = mm.bMinimap ? AUTOMAP_PORTAL_ICON_HEIGHT_MINI : AUTOMAP_PORTAL_ICON_HEIGHT_FULL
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
        mm.lastRenderStats.spritesDrawn.portals += 1
        mm.lastRenderStats.spritesDrawn.total += 1
        labelY = iconTop - 4
      } else {
        drawCrosshairPolygon(
          renderer,
          px,
          py,
          mm.bMinimap,
          AUTOMAP_CROSSHAIR_COLORS.portal,
          toWorldX,
          toWorldY,
          zoom,
        )
        mm.lastRenderStats.crosshairsDrawn.portals += 1
        mm.lastRenderStats.crosshairsDrawn.total += 1
      }
      if (portal.label) {
        mm.lastRenderStats.warpLabels.push({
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
          ? mm.getCellFadeAlpha(screenX, screenY, anchorX, anchorY, mm.bMinimap)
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
        mm.lastRenderStats.spritesDrawn.waypoints += 1
        mm.lastRenderStats.spritesDrawn.total += 1
      }

      const floorsWaypointCells = getOrBuildSpatialIndex(mm, automapLayer.floors).waypointCells307Or618
      for (let i = 0; i < floorsWaypointCells.length; i += 1) {
        const cell = floorsWaypointCells[i]!
        if (!isAutomapCellRevealed(mm, level, seen, cell, worldSet)) continue
        drawHighlightedWaypointAt(cell.xPixel, cell.yPixel)
      }
      const objectsWaypointCells = getOrBuildSpatialIndex(mm, automapLayer.objects).waypointCells307
      for (let i = 0; i < objectsWaypointCells.length; i += 1) {
        const cell = objectsWaypointCells[i]!
        if (!isAutomapCellRevealed(mm, level, seen, cell, worldSet)) continue
        drawHighlightedWaypointAt(cell.xPixel, cell.yPixel)
      }
      for (const marker of level.markers) {
        if (marker.kind !== 'waypoint') continue
        const isRevealed =
          marker.preRevealed === true ||
          (marker.preRevealed === undefined && level.preRevealTown === true) ||
          mm.isCellExplored(level, marker.cellX, marker.cellY)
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
      drawCrosshairPolygon(
        renderer,
        sx,
        sy,
        mm.bMinimap,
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
        const iconScale = mm.bMinimap ? 0.35 : 0.55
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
      mm.lastRenderStats.spritesDrawn.shrines += 1
      mm.lastRenderStats.spritesDrawn.total += 1
      if (isActive) {
        const labelText = shrine.shortLabel ?? badge.shortEn
        const labelColor = shrine.labelColor ?? badge.labelColor
        mm.lastRenderStats.warpLabels.push({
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
      if (!mm.showParty && (entity.kind === 'party' || entity.kind === 'partyPet')) continue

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
        mm.lastRenderStats.crosshairsDrawn.player += 1
      } else if (entity.kind === 'party') {
        color = AUTOMAP_CROSSHAIR_COLORS.party
        mm.lastRenderStats.crosshairsDrawn.party += 1
      } else if (entity.kind === 'nonPartyPlayer') {
        color = AUTOMAP_CROSSHAIR_COLORS.nonPartyPlayer
      } else if (entity.kind === 'corpse') {
        color = AUTOMAP_CROSSHAIR_COLORS.corpse
      } else if (entity.kind === 'npc') {
        color = AUTOMAP_CROSSHAIR_COLORS.npc
        mm.lastRenderStats.crosshairsDrawn.npcs += 1
      } else if (entity.kind === 'ownPet' || entity.kind === 'mercenary') {
        color = AUTOMAP_CROSSHAIR_COLORS.ownPet
        mm.lastRenderStats.crosshairsDrawn.mercenaries += 1
      } else if (entity.kind === 'partyPet') {
        color = AUTOMAP_CROSSHAIR_COLORS.partyPet
        mm.lastRenderStats.crosshairsDrawn.mercenaries += 1
      } else if (entity.kind === 'summon') {
        // D2Client.dll 0x6FB1168F..0x6FB116CA: all own pets and mercenaries use 0x6FBCC214 regardless of classId.
        color = AUTOMAP_CROSSHAIR_COLORS.ownPet
        mm.lastRenderStats.crosshairsDrawn.mercenaries += 1
      } else if (entity.kind === 'monsterNormal') {
        color = AUTOMAP_MONSTER_COLORS.monsterNormal
        mm.lastRenderStats.crosshairsDrawn.monsters += 1
      } else if (entity.kind === 'monsterMinion') {
        color = AUTOMAP_MONSTER_COLORS.monsterMinion
        mm.lastRenderStats.crosshairsDrawn.monsters += 1
      } else if (entity.kind === 'monsterChampion') {
        color = AUTOMAP_MONSTER_COLORS.monsterChampion
        mm.lastRenderStats.crosshairsDrawn.monsters += 1
      } else if (entity.kind === 'monsterUnique' || entity.kind === 'unique') {
        color = AUTOMAP_MONSTER_COLORS.monsterUnique
        isBold = true
        mm.lastRenderStats.crosshairsDrawn.monsters += 1
        mm.lastRenderStats.crosshairsDrawn.bosses += 1
      } else if (entity.kind === 'monsterSuperUnique' || entity.kind === 'superunique') {
        color = AUTOMAP_MONSTER_COLORS.monsterSuperUnique
        isBold = true
        mm.lastRenderStats.crosshairsDrawn.monsters += 1
        mm.lastRenderStats.crosshairsDrawn.bosses += 1
      } else {
        color = AUTOMAP_CROSSHAIR_COLORS.boss
        mm.lastRenderStats.crosshairsDrawn.bosses += 1
      }

      drawCrosshairPolygon(
        renderer,
        ex,
        ey,
        mm.bMinimap,
        color,
        toWorldX,
        toWorldY,
        zoom,
        isBold,
      )
      mm.lastRenderStats.crosshairsDrawn.total += 1

      // D2Client.dll 0x6FB11B4E..0x6FB11CE5: AutoMapPartyNames ([0x6FBA16BC]) gates NPC gold labels,
      // and AutoMapParty ([0x6FBA16B8]) + AutoMapPartyNames gate party green / non-party & hostile red labels.
      if (mm.showNames && entity.name) {
        if (entity.kind === 'npc') {
          mm.lastRenderStats.entityLabels.push({
            text: entity.name,
            x: ex,
            y: ey - 10,
            color: 'gold',
            kind: 'entity',
          })
        } else if (
          mm.showParty &&
          (entity.kind === 'party' || entity.kind === 'nonPartyPlayer')
        ) {
          mm.lastRenderStats.entityLabels.push({
            text: entity.name,
            x: ex,
            y: ey - 10,
            color: entity.kind === 'party' ? 'green' : 'red',
            kind: 'entity',
          })
        } else if (entity.kind === 'monsterSuperUnique' || entity.kind === 'superunique') {
          mm.lastRenderStats.entityLabels.push({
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
    drawCrosshairPolygon(
      renderer,
      playerScreenX,
      playerScreenY,
      mm.bMinimap,
      AUTOMAP_CROSSHAIR_COLORS.player,
      toWorldX,
      toWorldY,
      zoom,
    )
    mm.lastRenderStats.crosshairsDrawn.player += 1
    mm.lastRenderStats.crosshairsDrawn.total += 1
  }

  // 7b. True Tomb of Tal Rasha entrance marker crosshair (`BH.dll` `Maphack::OnAutomapDraw` @ `0x101a7f06`, green `ÿc2`)
  for (const marker of level.markers) {
    if (marker.kind !== 'exit' || marker.isTrueTalRashaTomb !== true) continue
    const markerRevealed =
      marker.preRevealed === true ||
      (marker.preRevealed === undefined && level.preRevealTown === true) ||
      mm.isCellExplored(level, marker.cellX, marker.cellY)
    if (!markerRevealed) continue
    const subTileX = marker.cellX * 5 + 2
    const subTileY = marker.cellY * 5 + 2
    const coords = computeAutomapObjectPixelCoords(subTileX, subTileY)
    const mx = Math.trunc((coords.xPixel * 10) / vp.divisor) - offsetX
    const my = Math.trunc((coords.yPixel * 10) / vp.divisor) - offsetY
    if (mx >= vp.vpX && mx <= vp.vpX + vp.vpW && my >= vp.vpY && my <= vp.vpY + vp.vpH) {
      drawCrosshairPolygon(
        renderer,
        mx,
        my,
        mm.bMinimap,
        [0.0, 1.0, 0.25, 1.0],
        toWorldX,
        toWorldY,
        zoom,
        true,
      )
      mm.lastRenderStats.crosshairsDrawn.total += 1
    }
  }

  // Disable WebGL scissor test after flushing the automap batch
  if (scissorApplied && gl && typeof gl.disable === 'function') {
    renderer.flush()
    gl.disable(gl.SCISSOR_TEST)
    scissorRenderer.setScissorEnabled?.(false)
  }

  // 8. Collect revealed Warp destination labels & Stash labels (`Font6`)
  for (const marker of level.markers) {
    if (marker.kind !== 'exit' || !marker.targetName) continue
    const markerRevealed =
      marker.preRevealed === true ||
      (marker.preRevealed === undefined && level.preRevealTown === true) ||
      mm.isCellExplored(level, marker.cellX, marker.cellY)
    if (!markerRevealed) continue
    const subTileX = marker.cellX * 5 + 2
    const subTileY = marker.cellY * 5 + 2
    const coords = computeAutomapObjectPixelCoords(subTileX, subTileY)
    const lx = Math.trunc((coords.xPixel * 10) / vp.divisor) - offsetX
    const ly = Math.trunc((coords.yPixel * 10) / vp.divisor) - offsetY - 8
    if (lx >= vp.vpX && lx <= vp.vpX + vp.vpW && ly >= vp.vpY && ly <= vp.vpY + vp.vpH) {
      mm.lastRenderStats.warpLabels.push({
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
        if (mm.showNames) {
          mm.lastRenderStats.warpLabels.push({
            text: stash.label || stash.name || 'Stash',
            x: sx,
            y: sy - 10,
            color: 'white',
            kind: 'stash',
          })
        } else {
          drawCrosshairPolygon(
            renderer,
            sx,
            sy,
            mm.bMinimap,
            [1.0, 1.0, 1.0, 1.0],
            toWorldX,
            toWorldY,
            zoom,
            false,
          )
          mm.lastRenderStats.crosshairsDrawn.total += 1
        }
      }
    }
  }

  // 9. Top-Right right-aligned gold `Font16` HUD text (Line 1: Level Name, Line 2: Difficulty)
  const levelName = options?.levelName ?? level.levelName ?? ''
  const difficulty = options?.difficulty ?? level.difficulty ?? 'Normal'
  if (levelName) {
    mm.lastRenderStats.hudText = {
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
export function drawMinimapHudOverlay(
  mm: MinimapContext,
  ctx: CanvasRenderingContext2D,
  font: D2FontRenderer,
  logicalWidth = 800,
  logicalHeight = 600,
  reservedTopCss = 0,
): AutomapHudFootprint | null {
  if (!mm.visible) return null

  const vp = mm.lastRenderStats.viewport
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
  for (const label of mm.lastRenderStats.warpLabels) {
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
  if (mm.showNames) {
    for (const label of mm.lastRenderStats.entityLabels) {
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
  const hudText = mm.lastRenderStats.hudText
  const infoFont = reservedTopCss > 0 ? 'font6' : 'font16'
  const lineStep = reservedTopCss > 0 ? 15 : 18
  const y1 = reservedTopCss > 0 ? reservedTopCss + (hudText?.y1 ?? 16) : (hudText?.y1 ?? 16)
  const y2 = reservedTopCss > 0 ? y1 + lineStep : hudText?.y2 ?? 34
  if (hudText && hudText.levelName) {
    const rightX = logicalWidth - 16
    font.drawText(ctx, hudText.levelName, rightX, y1, {
      font: infoFont,
      color: 'gold',
      align: 'right',
      shadow: true,
    })
    if (hudText.difficulty) {
      font.drawText(ctx, hudText.difficulty, rightX, y2, {
        font: infoFont,
        color: 'gold',
        align: 'right',
        shadow: true,
      })
    }
  }
  const titleBottom = hudText?.levelName ? (hudText.difficulty ? y2 : y1) + 4 : 0
  const bottom = vp.bMinimap ? Math.round((vp.vpY + vp.vpH) * scaleY) : titleBottom
  return hudText?.levelName ? { titleLeft: logicalWidth - 16 - font.measureText(hudText.levelName, infoFont), bottom } : { bottom }
}

/**
 * Draws the 12-segment closed directional polygon crosshair (`AUTOMAP_DrawCrosshair` @ `0x6fb11490`).
 */
function drawCrosshairPolygon(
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
