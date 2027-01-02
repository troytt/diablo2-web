import { getMonsterPathRecord } from '../../common/path/units.ts'
import { resolveSkillSequenceFrame } from '../../common/skills/skill-anim-modes.ts'
import {
  computeAnimFrameIndex,
  computeLocomotionStepSpeed256,
  computeMoveVelocityPercent113c,
  computeStepSpeed256,
  getCharAnimClip113c,
  resolvePlayerLocomotionBaseSpeed256,
} from '../../common/units/char-anim-speed.ts'
import {
  PLAYER_CLASS_TOKENS,
  type PlayerClassToken,
  type SorceressAppearanceSpec,
} from '../../common/units/char-appearance.ts'
import {
  resolvePlayerClassTokenForUnit,
  resolveRgbaPaletteRowTint,
  resolveSkinClipKey,
  shouldSkinOverrideMorph,
} from '../../common/units/character-skin.ts'
import { dir64ToClipDirection } from '../../common/units/direction.ts'
import { PLR_MODES } from '../../common/units/plr-mode.ts'
import {
  MONSTER_MODE_TOKENS_113C,
  playerToMonsterMode113c,
  resolveEffectiveUnitGfx113c,
  resolveMorphMonsterClassId113c,
  type UnitStatesLike113c,
} from '../../common/units/unit-transform-mode-113c.ts'
import { reportMissingArt } from '../config/missing-art.ts'
import { getGlobalCharacterSkinService } from '../render/character-skin-cache.ts'
import type { LoadedMonsterArt } from '../render/monster-art.ts'
import type { SpriteRenderer } from '../render/renderer.ts'
import type { SceneUnitDrawable } from '../view/unit-drawables.ts'
import type { LoadedCharacter } from './entity-art-loader.ts'
import { drawLoadingMonsterPlaceholder113c } from './loading-placeholder.ts'
import { drawPlayerMeshSkin } from './mesh-skin-draw.ts'
import { getPlayerPaperdollGpuCache } from './paperdoll-gpu-cache.ts'
import type { SceneSourceRenderContext } from './scene-context.ts'
import { FEET_HEIGHT, oneShotStartMsByUnitKey, resolveOneShotStartMs } from './scene-runtime-state.ts'
import { drawUnitPerspectiveShadow, resolveOnlineMonsterArt, shouldDrawUnitShadow113c } from './unit-shadows.ts'

export function drawPlayerUnitDrawable(
  renderer: SpriteRenderer,
  unit: SceneUnitDrawable,
  ctx: SceneSourceRenderContext,
  nowMs: number,
  actId: number,
): void {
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
    const paperdollCache =
      ctx.paperdollGpuCache ?? getPlayerPaperdollGpuCache(renderer, undefined, ctx.sharedCompositorResolver)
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
