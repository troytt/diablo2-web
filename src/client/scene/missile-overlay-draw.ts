import { AUTHENTIC_113C_OVERLAYS } from '../../common/data/overlays-meta.ts'
import { missileTransToDrawBlend } from '../../common/gfx/draw-mode.ts'
import { CANONICAL_113C_OVERLAYS } from '../../common/skills/missiles-data.ts'
import { reportMissingArt, reportPreloadMiss, resolvePreloadMiss } from '../config/missing-art.ts'
import { celFileArtKey, resolveArtByCelFile } from '../render/cel-file-key.ts'
import type { AtlasHandle, DrawBlendMode, PagedAtlasFrame, SpriteRenderer } from '../render/renderer.ts'
import type {
  SceneEntityDrawable,
  SceneMissileDrawable,
  SceneOverlayDrawable,
} from '../view/unit-drawables.ts'
import { isLazySpriteArtLoading } from './missile-overlay-renderer.ts'
import type { SceneSourceRenderContext } from './scene-context.ts'
import { drawUnitPerspectiveShadow } from './unit-shadows.ts'

const scratchMissileDrawOpts: { atlas: AtlasHandle | undefined; blendMode: DrawBlendMode } = {
  atlas: undefined,
  blendMode: 'normal',
}
const scratchOverlayDrawOpts: { atlas: AtlasHandle | undefined; blendMode: DrawBlendMode } = {
  atlas: undefined,
  blendMode: 'normal',
}

export type HiddenVfxKeySet = ReadonlySet<string> | ReadonlySet<SceneEntityDrawable>

const DRAWABLE_HIDDEN_SETS = new WeakSet<object>()

/** Create an object-identity set of hidden D2R-replaced drawables (avoids per-frame key string allocation). */
export function createHiddenVfxDrawableSet(): Set<SceneEntityDrawable> {
  const set = new Set<SceneEntityDrawable>()
  DRAWABLE_HIDDEN_SETS.add(set)
  return set
}

function isDrawableHiddenSet(set: HiddenVfxKeySet): set is ReadonlySet<SceneEntityDrawable> {
  return DRAWABLE_HIDDEN_SETS.has(set)
}

export function drawSceneMissileDrawable(
  renderer: SpriteRenderer,
  missile: SceneMissileDrawable,
  ctx: SceneSourceRenderContext,
  _nowMs: number,
  hiddenVfxKeys?: HiddenVfxKeySet | null,
): void {
  if (hiddenVfxKeys !== undefined && hiddenVfxKeys !== null) {
    if (isDrawableHiddenSet(hiddenVfxKeys)) {
      if (hiddenVfxKeys.has(missile)) return
    } else if (hiddenVfxKeys.has(`m:${String(missile.unitId)}`)) {
      return
    }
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
      if (typeof renderer.drawSpriteFast === 'function') {
        const page = (frame as PagedAtlasFrame).atlas ?? art.handle
        renderer.drawSpriteFast(
          page,
          frame.x,
          frame.y,
          frame.width,
          frame.height,
          drawX,
          drawY,
          frame.width,
          frame.height,
          1,
          1,
          1,
          1,
          resolvedBlendMode,
          0,
        )
      } else {
        scratchMissileDrawOpts.atlas = art.handle
        scratchMissileDrawOpts.blendMode = resolvedBlendMode
        renderer.draw(frame, drawX, drawY, scratchMissileDrawOpts)
      }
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
  _nowMs: number,
  hiddenVfxKeys?: HiddenVfxKeySet | null,
): void {
  if (hiddenVfxKeys !== undefined && hiddenVfxKeys !== null) {
    if (isDrawableHiddenSet(hiddenVfxKeys)) {
      if (hiddenVfxKeys.has(overlay)) return
    } else if (
      hiddenVfxKeys.has(`o:${String(overlay.ownerUnitId)}:${String(overlay.overlayId)}:${overlay.token}`)
    ) {
      return
    }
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
      if (typeof renderer.drawSpriteFast === 'function') {
        const page = (frame as PagedAtlasFrame).atlas ?? art.handle
        renderer.drawSpriteFast(
          page,
          frame.x,
          frame.y,
          frame.width,
          frame.height,
          drawX,
          drawY,
          frame.width,
          frame.height,
          1,
          1,
          1,
          1,
          overlay.blendMode,
          0,
        )
      } else {
        scratchOverlayDrawOpts.atlas = art.handle
        scratchOverlayDrawOpts.blendMode = overlay.blendMode
        renderer.draw(frame, drawX, drawY, scratchOverlayDrawOpts)
      }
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
