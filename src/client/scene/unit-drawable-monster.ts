import {
  getMonsterModeBaseFrameCount113c,
  resolveMonsterSequenceFrame113c,
  type ResolvedMonsterSequenceFrame113c,
} from '../../common/path/monster-anim-metrics-113c.ts'
import { computeAnimFrameIndex, computeStepSpeed256, getCharAnimClip113c } from '../../common/units/char-anim-speed.ts'
import type { PlayerClassToken, SorceressAppearanceSpec } from '../../common/units/char-appearance.ts'
import {
  resolveMinionClipKey,
  resolveNecromageElementGlowTint,
  resolveRgbaPaletteRowTint,
  shouldMinionSkinApply,
} from '../../common/units/character-skin.ts'
import { dir64ToClipDirection } from '../../common/units/direction.ts'
import { isTownNpcHcIdx } from '../../common/units/npc-table.ts'
import {
  monsterToPlayerMode113c,
  PLAYER_MODE_TOKENS_113C,
  resolveUnitStateTransformFromStates113c,
  type UnitStatesLike113c,
} from '../../common/units/unit-transform-mode-113c.ts'
import { reportMissingArt } from '../config/missing-art.ts'
import { resolveArtByCelFile } from '../render/cel-file-key.ts'
import { getGlobalCharacterSkinService } from '../render/character-skin-cache.ts'
import { ADDITIVE_MONSTER_TOKENS, type LoadedMonsterArt } from '../render/monster-art.ts'
import type { AtlasHandle, DrawBlendMode, SpriteRenderer } from '../render/renderer.ts'
import type { SceneUnitDrawable } from '../view/unit-drawables.ts'
import { normalizeMonsterBlendMode, type LoadedCharacter } from './entity-art-loader.ts'
import { drawLoadingMonsterPlaceholder113c } from './loading-placeholder.ts'
import { drawMinionMeshSkin } from './mesh-skin-draw.ts'
import { getPlayerPaperdollGpuCache } from './paperdoll-gpu-cache.ts'
import type { SceneSourceRenderContext } from './scene-context.ts'
import {
  FEET_HEIGHT,
  MONSTER_MODE_TO_CLIP,
  oneShotStartMsByUnitKey,
  resolveOneShotStartMs,
} from './scene-runtime-state.ts'
import { drawUnitPerspectiveShadow, resolveOnlineMonsterArt, shouldDrawUnitShadow113c } from './unit-shadows.ts'

const scratchMonTint: [number, number, number, number] = [0, 0, 0, 1]
const scratchDisguiseOpts: {
  atlas: AtlasHandle | undefined
  elevationY: number
  tint: readonly [number, number, number, number] | undefined
} = { atlas: undefined, elevationY: 0, tint: undefined }
const scratchMinionOpts: {
  atlas: AtlasHandle | undefined
  width: number
  height: number
  elevationY: number
  tint: readonly [number, number, number, number] | undefined
  blendMode: DrawBlendMode | undefined
} = { atlas: undefined, width: 0, height: 0, elevationY: 0, tint: undefined, blendMode: undefined }
const scratchMinionGlowOpts: {
  atlas: AtlasHandle | undefined
  width: number
  height: number
  readonly blendMode: 'additive'
  tint: readonly [number, number, number, number] | undefined
} = { atlas: undefined, width: 0, height: 0, blendMode: 'additive', tint: undefined }
const scratchMonsterOpts: {
  atlas: AtlasHandle | undefined
  blendMode: DrawBlendMode
  elevationY: number
  tint: readonly [number, number, number, number] | undefined
  paletteRow: number | undefined
} = { atlas: undefined, blendMode: 'normal', elevationY: 0, tint: undefined, paletteRow: undefined }
const scratchMonsterGlowOpts: { atlas: AtlasHandle | undefined; readonly blendMode: 'additive' } = {
  atlas: undefined,
  blendMode: 'additive',
}
const scratchVineOpts: { atlas: AtlasHandle | undefined; readonly blendMode: 'normal'; elevationY: number } = {
  atlas: undefined,
  blendMode: 'normal',
  elevationY: 0,
}

export function drawMonsterUnitDrawable(
  renderer: SpriteRenderer,
  unit: SceneUnitDrawable,
  ctx: SceneSourceRenderContext,
  nowMs: number,
  actId: number,
): void {
  // 1.13c D2Client 0x6FAB1A80 / 0x6FAB1B50 -> D2Common.#10350:
  // Switch a monster to player-model rendering strictly when a `States.txt` gfxtype == 2 disguise state
  // (63 dopplezon, 93 valkyrie, 119 shadowwarrior) is active (eUnitFlagsEx bit 3), rather than hardcoding
  // classId 356/357/417/418. Once cleared on death, units fall through to their native monster token (vk/k9).
  const unitTx = resolveUnitStateTransformFromStates113c(
    unit.states ?? (unit as { readonly activeStates?: UnitStatesLike113c }).activeStates,
  )
  const isSummonAlive = !unit.isCorpse && !(unit as { dead?: boolean }).dead && unit.mode !== 0 && unit.mode !== 12
  const isAmazonDisguiseSummon = unitTx !== undefined && unitTx.gfxType === 2 && unitTx.gfxClass === 0
  const isAssassinDisguiseSummon = unitTx !== undefined && unitTx.gfxType === 2 && unitTx.gfxClass === 6
  if (unitTx !== undefined && unitTx.gfxType === 2) {
    const charToken = unitTx.token
    const charClassId = unitTx.gfxClass
    let charArt: LoadedCharacter | null = null
    if (unit.equipmentAppearance !== undefined) {
      const effectiveSpec: SorceressAppearanceSpec =
        unit.equipmentAppearance.classToken !== undefined
          ? unit.equipmentAppearance
          : { ...unit.equipmentAppearance, classToken: charToken as PlayerClassToken }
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
        const shouldLoop = requestedClipKey === 'nu' || requestedClipKey === 'wl' || requestedClipKey === 'rn'
        const stepSpeed256 =
          unit.animStepSpeed256 ??
          unit.castState?.stepSpeed256 ??
          computeStepSpeed256(baseSpeed, unit.animEffRate ?? unit.castState?.effRate ?? 0)
        let frameIndex = 0
        if (shouldLoop) {
          if (oneShotStartMsByUnitKey.size > 0) oneShotStartMsByUnitKey.delete(`monster:${unit.unitId}`)
          frameIndex = computeAnimFrameIndex({
            frameCount,
            stepSpeed256,
            loop: true,
            nowMs,
          })
        } else {
          const startedAtMs = resolveOneShotStartMs(
            `monster:${unit.unitId}`,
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
          scratchDisguiseOpts.atlas = charArt.handle
          scratchDisguiseOpts.elevationY = Math.max(0, frame.height - 16)
          scratchDisguiseOpts.tint = tint
          renderer.draw(frame, drawX, drawY, scratchDisguiseOpts)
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
            if (oneShotStartMsByUnitKey.size > 0) oneShotStartMsByUnitKey.delete(unitKey)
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
              if (oneShotStartMsByUnitKey.size > 0) oneShotStartMsByUnitKey.delete(unitKey)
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

            scratchMinionOpts.atlas = frame.atlas ?? minionArt.handle
            scratchMinionOpts.width = drawW
            scratchMinionOpts.height = drawH
            scratchMinionOpts.elevationY = Math.max(0, drawH - 16)
            scratchMinionOpts.tint = tint
            scratchMinionOpts.blendMode = isFaded ? 'trans50' : undefined
            renderer.draw(frame, drawX, drawY, scratchMinionOpts)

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
                scratchMinionGlowOpts.atlas = glowFrame.atlas ?? minionArt.glowPageHandles?.[0] ?? minionArt.handle
                scratchMinionGlowOpts.width = gw
                scratchMinionGlowOpts.height = gh
                scratchMinionGlowOpts.tint = glowTint
                renderer.draw(glowFrame, gx, gy, scratchMinionGlowOpts)
              }
            }
            return
          }
        }
      }
    }
  }

  const renderMonsterClassId =
    unitTx !== undefined && unitTx.gfxType === 1 ? unitTx.gfxClass : unit.classId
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
    const isMoving = unit.mode === 2 || unit.mode === 15
    let sequenceStep: ResolvedMonsterSequenceFrame113c | undefined
    if (!unit.isCorpse && unit.mode === 14) {
      const seqStartedAtMs = resolveOneShotStartMs(
        `monster:${unit.unitId}`,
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
      if (oneShotStartMsByUnitKey.size > 0) oneShotStartMsByUnitKey.delete(`monster:${unit.unitId}`)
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
        if (oneShotStartMsByUnitKey.size > 0) oneShotStartMsByUnitKey.delete(`monster:${unit.unitId}`)
        frameIndex = computeAnimFrameIndex({
          frameCount,
          stepSpeed256,
          loop: true,
          nowMs,
        })
      } else {
        const startedAtMs = resolveOneShotStartMs(
          `monster:${unit.unitId}`,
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
      let tint: readonly [number, number, number, number] | undefined
      if (unit.tintColor && !hasActivePaletteShift) {
        scratchMonTint[0] = unit.tintColor[0] / 255
        scratchMonTint[1] = unit.tintColor[1] / 255
        scratchMonTint[2] = unit.tintColor[2] / 255
        scratchMonTint[3] = 1.0
        tint = scratchMonTint
      }
      if (shouldDrawUnitShadow113c(unit)) {
        drawUnitPerspectiveShadow(renderer, frame, drawX, groundDrawY, art.handle, undefined, undefined, unit.worldY, altitude)
      }
      scratchMonsterOpts.atlas = art.handle
      scratchMonsterOpts.blendMode = baseBlendMode
      scratchMonsterOpts.elevationY = Math.max(0, frame.height - 16)
      scratchMonsterOpts.tint = tint
      scratchMonsterOpts.paletteRow = unit.paletteRow
      renderer.draw(frame, drawX, drawY, scratchMonsterOpts)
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
          scratchMonsterGlowOpts.atlas = art.handle
          renderer.draw(glowFrame, drawX, drawY, scratchMonsterGlowOpts)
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
        scratchVineOpts.atlas = vineArt.handle
        scratchVineOpts.elevationY = Math.max(0, frame.height - 16)
        renderer.draw(frame, drawX, drawY, scratchVineOpts)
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
