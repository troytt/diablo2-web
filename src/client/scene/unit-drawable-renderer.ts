import { AUTHENTIC_113C_OVERLAYS } from '../../common/data/overlays-meta.ts'
import { overlayTransToDrawBlend } from '../../common/gfx/draw-mode.ts'
import { BAKED_UI_MANIFEST, type SpriteRect } from '../../common/items/baked-ui-meta.ts'
import { resolveGroundItemFlippyKey, resolveGroundItemSpriteRect } from '../../common/items/item-sprite-resolver.ts'
import { CANONICAL_113C_OVERLAYS } from '../../common/skills/missiles-data.ts'
import { dir64ToClipDirection } from '../../common/units/direction.ts'
import { CANONICAL_113C_OBJECTS, resolveShrineOverlays113c } from '../../common/world/objects-meta.ts'
import { OBJECTS_TXT_113C } from '../../common/world/objects-txt-113c.ts'
import { reportMissingArt } from '../config/missing-art.ts'
import type { AtlasFrame } from '../render/atlas.ts'
import { celFileArtKey } from '../render/cel-file-key.ts'
import type { AtlasHandle, DrawBlendMode, SpriteRenderer } from '../render/renderer.ts'
import type { SceneUnitDrawable } from '../view/unit-drawables.ts'
import type { LoadedObjectArt } from './entity-art-loader.ts'
import { drawTownPortal } from './missile-overlay-renderer.ts'
import type { SceneSourceRenderContext } from './scene-context.ts'
import {
  computeAnimDataFrameIndex,
  dropStartMsByItemId,
  FEET_HEIGHT,
  OBJECT_MODE_TO_CLIP,
  oneShotStartMsByUnitKey,
  resolveOneShotStartMs,
} from './scene-runtime-state.ts'
import { drawMonsterUnitDrawable } from './unit-drawable-monster.ts'
import { drawPlayerUnitDrawable } from './unit-drawable-player.ts'
import { drawUnitPerspectiveShadow, shouldDrawUnitShadow113c } from './unit-shadows.ts'

const scratchItemFrame = { x: 0, y: 0, width: 0, height: 0 }
const scratchItemDrawOpts: { atlas: AtlasHandle | undefined; width: number; height: number } = {
  atlas: undefined,
  width: 0,
  height: 0,
}
const scratchObjTint: [number, number, number, number] = [0, 0, 0, 1]
const scratchObjDrawOpts: {
  atlas: AtlasHandle | undefined
  blendMode: DrawBlendMode
  elevationY: number
  tint: readonly [number, number, number, number] | undefined
} = { atlas: undefined, blendMode: 'normal', elevationY: 0, tint: undefined }
const scratchObjGlowOpts: { atlas: AtlasHandle | undefined; readonly blendMode: 'additive' } = {
  atlas: undefined,
  blendMode: 'additive',
}
const scratchShrineDrawOpts: { atlas: AtlasHandle | undefined; blendMode: DrawBlendMode } = {
  atlas: undefined,
  blendMode: 'normal',
}

function drawItemUnitDrawable(
  renderer: SpriteRenderer,
  unit: SceneUnitDrawable,
  ctx: SceneSourceRenderContext,
  nowMs: number,
): void {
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
    if (dropStartMsByItemId.size > 0) dropStartMsByItemId.delete(unit.unitId)
    if (oneShotStartMsByUnitKey.size > 0) oneShotStartMsByUnitKey.delete(`item:${unit.unitId}`)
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
    scratchItemFrame.x = sr.x
    scratchItemFrame.y = sr.y
    scratchItemFrame.width = sr.w
    scratchItemFrame.height = sr.h
    // D2Client.dll 0x6FB1BA90 -> 0x6FB1AA30: ground/dropping items cast perspective shadows unless flags & 0x20.
    if (shouldDrawUnitShadow113c(unit)) {
      drawUnitPerspectiveShadow(
        renderer,
        scratchItemFrame as AtlasFrame,
        drawX,
        drawY,
        ctx.itemsAtlasHandle,
        sr.w,
        sr.h,
        unit.worldY,
        unit.altitude ?? 0,
      )
    }
    scratchItemDrawOpts.atlas = ctx.itemsAtlasHandle
    scratchItemDrawOpts.width = sr.w
    scratchItemDrawOpts.height = sr.h
    renderer.draw(scratchItemFrame as AtlasFrame, drawX, drawY, scratchItemDrawOpts)
    return
  }
  reportMissingArt(
    'item-flippy',
    rawCode || unit.token || String(unit.classId),
    `Missing ground item flippy sprite for code=${rawCode || unit.token} classId=${unit.classId}`,
  )
  return
}

function drawObjectUnitDrawable(
  renderer: SpriteRenderer,
  unit: SceneUnitDrawable,
  ctx: SceneSourceRenderContext,
  nowMs: number,
  actId: number,
): void {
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
        const objArtSync = (objArt as LoadedObjectArt & { readonly sync?: number | boolean | undefined }).sync
        const isSync =
          unit.sync !== undefined
            ? Boolean(unit.sync)
            : objArtSync !== undefined
              ? Boolean(objArtSync)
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
      let tint: readonly [number, number, number, number] | undefined
      if (unit.tintColor) {
        scratchObjTint[0] = unit.tintColor[0] / 255
        scratchObjTint[1] = unit.tintColor[1] / 255
        scratchObjTint[2] = unit.tintColor[2] / 255
        scratchObjTint[3] = 1.0
        tint = scratchObjTint
      }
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
      scratchObjDrawOpts.atlas = objArt.handle
      scratchObjDrawOpts.blendMode = objArt.blendMode ?? 'normal'
      scratchObjDrawOpts.elevationY = Math.max(0, frame.height - 16)
      scratchObjDrawOpts.tint = tint
      renderer.draw(frame, drawX, drawY, scratchObjDrawOpts)
      ctx.spriteOutlines?.draw(renderer, unit.unitId, frame, objArt.handle, drawX, drawY)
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
          scratchObjGlowOpts.atlas = objArt.handle
          renderer.draw(glowFrame, drawX, drawY, scratchObjGlowOpts)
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
                scratchShrineDrawOpts.atlas = shrineOvArt.handle
                scratchShrineDrawOpts.blendMode = overlayTransToDrawBlend(shrineOvArt.meta.trans)
                renderer.draw(ovFrame, ovDrawX, ovDrawY, scratchShrineDrawOpts)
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
    drawPlayerUnitDrawable(renderer, unit, ctx, nowMs, actId)
    return
  }
  if (unit.unitKind === 'monster') {
    drawMonsterUnitDrawable(renderer, unit, ctx, nowMs, actId)
    return
  }
  if (unit.unitKind === 'item') {
    drawItemUnitDrawable(renderer, unit, ctx, nowMs)
    return
  }
  if (unit.unitKind === 'warp' || unit.unitKind === 'tile') {
    return
  }
  if (unit.unitKind === 'object') {
    drawObjectUnitDrawable(renderer, unit, ctx, nowMs, actId)
    return
  }
}
