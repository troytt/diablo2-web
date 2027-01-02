import {
  getMonsterModeBaseFrameCount113c,
  resolveMonsterSequenceFrame113c,
  type ResolvedMonsterSequenceFrame113c,
} from '../../common/path/monster-anim-metrics-113c.ts'
import { resolveSkillSequenceFrame } from '../../common/skills/skill-anim-modes.ts'
import {
  computeLocomotionStepSpeed256,
  computeMoveVelocityPercent113c,
  computeStepSpeed256,
  getCharAnimClip113c,
  resolvePlayerLocomotionBaseSpeed256,
} from '../../common/units/char-anim-speed.ts'
import type { PlayerClassToken } from '../../common/units/char-appearance.ts'
import {
  resolveMeshWeaponClipKey,
  resolveMinionClipKey,
  resolveNecromageElementGlowTint,
  resolvePlayerClassTokenForUnit,
  resolveRgbaPaletteRowTint,
  resolveSkinClipKey,
  shouldMinionSkinApply,
  shouldSkinOverrideMorph,
} from '../../common/units/character-skin.ts'
import {
  resolveMeshSkinLook,
  resolveMeshSkinOneShotTimeMs,
  type MeshSkinLook,
  type MeshSkinModel,
} from '../../common/units/mesh-skin-model.ts'
import {
  applyMeshPaperdollUniqueLooks,
  decodeMeshPaperdollSelection,
  meshPaperdollGlowBySlot,
  meshPaperdollUniqueWeapons,
} from '../../common/units/mesh-skin-paperdoll.ts'
import { PLR_MODES } from '../../common/units/plr-mode.ts'
import {
  MONSTER_MODE_TOKENS_113C,
  PLAYER_MODE_TOKENS_113C,
  playerToMonsterMode113c,
  resolveEffectiveUnitGfx113c,
  resolveMorphMonsterClassId113c,
  type UnitStatesLike113c,
} from '../../common/units/unit-transform-mode-113c.ts'
import {
  getGlobalCharacterSkinService,
  type CharacterSkinService,
  type LoadedMeshSkinClip,
  type LoadedMeshSkinUnit,
  type MeshSkinRuntime,
} from '../render/character-skin-cache.ts'
import type { MeshSkinPlayMode } from '../render/mesh-skin-animator.ts'
import type { MeshSkinAttachment, MeshSkinImpostor, MeshSkinImpostorRequest } from '../render/mesh-skin-renderer.ts'
import type { SpriteRenderer } from '../render/renderer.ts'
import type { SceneEntityDrawable, SceneUnitDrawable } from '../view/unit-drawables.ts'
import type { SceneSourceRenderContext } from './scene-context.ts'
import { MONSTER_MODE_TO_CLIP, oneShotStartMsByUnitKey, resolveOneShotStartMs } from './scene-runtime-state.ts'
import { drawUnitPerspectiveShadow, shouldDrawUnitShadow113c } from './unit-shadows.ts'

const meshGpuIds = new WeakMap<object, number>()

let nextMeshGpuId = 1

const preRenderedMeshImpostors = new Map<string, MeshSkinImpostor | null>()

function getMeshGpuId(gpu: object): number {
  let id = meshGpuIds.get(gpu)
  if (id === undefined) {
    id = nextMeshGpuId++
    meshGpuIds.set(gpu, id)
  }
  return id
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
interface PendingMeshSkinPlan {
  readonly unitKey: string
  readonly unit: SceneUnitDrawable
  readonly runtime: MeshSkinRuntime
  readonly meshUnit: LoadedMeshSkinUnit
  readonly play: MeshSkinPlaySpec
  readonly skinService: CharacterSkinService | null
}

function buildMeshSkinImpostorCacheKey(
  gpu: object,
  clipName: string | undefined,
  timeMs: number,
  dir64: number,
  blending: boolean | undefined,
  paperdoll: string | undefined,
  attachmentCount: number,
): string | null {
  if (blending || clipName === undefined) return null
  return `${getMeshGpuId(gpu)}:${clipName}:${Math.round(timeMs / 20)}:${Math.round(dir64 * 2)}:${paperdoll ?? '-'}:${attachmentCount}`
}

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
  const spec = meshUnit.spec
  let impostor: MeshSkinImpostor | null
  if (preRenderedMeshImpostors.has(unitKey)) {
    impostor = preRenderedMeshImpostors.get(unitKey) ?? null
  } else {
    runtime.meshRenderer.beginFrame(nowMs)
    runtime.animator.prune(nowMs)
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
    const cacheKey = buildMeshSkinImpostorCacheKey(
      meshUnit.gpu,
      posed.clipName,
      posed.timeMs,
      posed.dir64,
      posed.blending,
      unit.meshPaperdoll,
      dress.attachments.length,
    )
    impostor = runtime.meshRenderer.drawImpostor(
      meshUnit.gpu,
      posed.pose,
      posed.dir64,
      spec.pxPerUnit,
      spec.box,
      dress.look,
      dress.attachments,
      cacheKey,
    )
  }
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
export function drawPlayerMeshSkin(
  renderer: SpriteRenderer,
  unit: SceneUnitDrawable,
  skinService: CharacterSkinService,
  classToken: PlayerClassToken,
  nowMs: number,
  morphToken: string | null = null,
  pendingPlans?: PendingMeshSkinPlan[],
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

  const runtime = skinService.getMeshSkinRuntime(renderer)
  if (pendingPlans !== undefined) {
    pendingPlans.push({
      unitKey,
      unit,
      runtime,
      meshUnit,
      play,
      skinService: isMorph ? null : skinService,
    })
    return true
  }
  return drawMeshSkinUnit(
    renderer, unit, runtime, meshUnit, unitKey, play, nowMs, null,
    isMorph ? null : skinService,
  )
}

/** Draw a player-owned summon with its owner's real-time mesh skin (same timing rules as the sprite path). */
export function drawMinionMeshSkin(
  renderer: SpriteRenderer,
  unit: SceneUnitDrawable,
  skinService: CharacterSkinService,
  ownerClassToken: PlayerClassToken,
  minionKey: string,
  nowMs: number,
  pendingPlans?: PendingMeshSkinPlan[],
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

  const runtime = skinService.getMeshSkinRuntime(renderer)
  if (pendingPlans !== undefined) {
    pendingPlans.push({ unitKey, unit, runtime, meshUnit, play, skinService: null })
    return true
  }
  return drawMeshSkinUnit(
    renderer,
    unit,
    runtime,
    meshUnit,
    unitKey,
    play,
    nowMs,
    minionKey === 'necromage' ? resolveNecromageElementGlowTint(unit.compVariants) : null,
  )
}

export function preRenderVisibleMeshSkins(
  renderer: SpriteRenderer,
  entities: readonly SceneEntityDrawable[],
  isVisible: (entity: SceneEntityDrawable) => boolean,
  ctx: SceneSourceRenderContext,
  nowMs: number,
  graphicsQuality: 'high' | 'medium' | 'low',
): void {
  preRenderedMeshImpostors.clear()
  const skinService = ctx.characterSkinService ?? getGlobalCharacterSkinService()
  const skinCfg = skinService.getConfig()
  if (!skinCfg.enabled) return
  const plans: PendingMeshSkinPlan[] = []
  const seenKeys = new Set<string>()
  for (let i = 0; i < entities.length; i += 1) {
    const entity = entities[i]!
    if (entity.drawableKind !== 'unit') continue
    if ((entity as { clientNoDraw?: boolean }).clientNoDraw === true) continue
    if (!isVisible(entity)) continue
    if (entity.unitKind === 'player') {
      const isSelfPlayer =
        entity.isLocalPlayer === true ||
        (entity.isLocalPlayer !== false &&
          (ctx.activePlayerUnitId === undefined || entity.unitId === ctx.activePlayerUnitId))
      if (skinCfg.scope !== 'class' && !isSelfPlayer) continue
      const skinClassToken = resolvePlayerClassTokenForUnit(entity.classId, entity.token)
      if (skinClassToken === null || skinService.getSelectedSkinId(skinClassToken) === null) continue
      const selectedManifest = skinService.peekSelectedManifest(skinClassToken)
      if (selectedManifest === null || selectedManifest === 'loading' || selectedManifest.format !== 'mesh') continue
      const tokenLower = entity.token.toLowerCase()
      const effPlayer = resolveEffectiveUnitGfx113c({
        unitType: 'player',
        classId: entity.classId,
        mode: entity.mode,
        activeSeqMode: entity.mode === 18 ? entity.activeSeqMode : undefined,
        states: entity.states ?? (entity as { readonly activeStates?: UnitStatesLike113c }).activeStates,
      })
      const isTransformedMorph =
        (effPlayer.transformed && effPlayer.unitType === 'monster') ||
        resolveMorphMonsterClassId113c(tokenLower) !== undefined
      const before = plans.length
      if (isTransformedMorph && skinCfg.morphPolicy !== 'vanilla-morph' && selectedManifest.morphs?.[tokenLower] !== undefined) {
        drawPlayerMeshSkin(renderer, entity, skinService, skinClassToken, nowMs, tokenLower, plans)
      } else if (!isTransformedMorph || shouldSkinOverrideMorph(selectedManifest, skinCfg.morphPolicy)) {
        drawPlayerMeshSkin(renderer, entity, skinService, skinClassToken, nowMs, null, plans)
      }
      if (plans.length > before) {
        const key = plans[plans.length - 1]!.unitKey
        if (seenKeys.has(key)) plans.pop()
        else seenKeys.add(key)
      }
    } else if (
      skinCfg.minionsEnabled &&
      entity.unitKind === 'monster' &&
      entity.ownerType === 'player' &&
      typeof entity.ownerId === 'number' &&
      entity.ownerId > 0
    ) {
      const hasReviveState =
        entity.states === undefined
          ? false
          : entity.states instanceof Set
            ? entity.states.has(96)
            : Array.isArray(entity.states)
              ? entity.states.includes(96)
              : [...entity.states].includes(96)
      const ownerClassToken =
        ctx.playerClassByUnitId?.get(entity.ownerId) ??
        (ctx.activePlayerUnitId !== undefined && entity.ownerId === ctx.activePlayerUnitId
          ? (ctx.localPlayerClassToken ?? null)
          : null)
      const minionMatch = shouldMinionSkinApply({
        config: skinCfg,
        monsterClassId: entity.classId,
        ownerType: entity.ownerType,
        ownerId: entity.ownerId,
        localPlayerId: ctx.activePlayerUnitId,
        ownerClassToken,
        isRevive: hasReviveState,
      })
      if (minionMatch === null) continue
      const ownerManifest = skinService.peekSelectedManifest(minionMatch.ownerClassToken)
      if (ownerManifest === null || ownerManifest === 'loading' || ownerManifest.format !== 'mesh') continue
      const before = plans.length
      drawMinionMeshSkin(renderer, entity, skinService, minionMatch.ownerClassToken, minionMatch.minionKey, nowMs, plans)
      if (plans.length > before) {
        const key = plans[plans.length - 1]!.unitKey
        if (seenKeys.has(key)) plans.pop()
        else seenKeys.add(key)
      }
    }
  }
  if (plans.length === 0) return
  const runtime = plans[0]!.runtime
  if (typeof runtime.meshRenderer.renderImpostorBatch !== 'function') return
  runtime.meshRenderer.setRenderHints?.(graphicsQuality, plans.length)
  runtime.meshRenderer.beginFrame(nowMs)
  runtime.animator.prune(nowMs)
  const requests: MeshSkinImpostorRequest[] = new Array(plans.length)
  for (let i = 0; i < plans.length; i += 1) {
    const p = plans[i]!
    const spec = p.meshUnit.spec
    const moveSpeed = p.play.entry.meta.moveSpeed ?? 0
    const posed = runtime.animator.play({
      unitKey: p.unitKey,
      model: p.meshUnit.model,
      clip: p.play.entry.clip,
      mode: p.play.mode,
      timeMs: p.play.timeMs,
      rate: p.play.rate,
      naturalSpeedPx: p.play.locomotion && moveSpeed > 0 ? moveSpeed * spec.pxPerUnit : 0,
      nowMs,
      dir64: p.unit.direction,
      worldX: p.unit.worldX,
      worldY: p.unit.worldY,
    })
    const dress = resolveMeshSkinUnitDress(renderer, p.skinService, p.meshUnit.model, p.unit.meshPaperdoll)
    const cacheKey = buildMeshSkinImpostorCacheKey(
      p.meshUnit.gpu,
      posed.clipName,
      posed.timeMs,
      posed.dir64,
      posed.blending,
      p.unit.meshPaperdoll,
      dress.attachments.length,
    )
    requests[i] = {
      gpu: p.meshUnit.gpu,
      pose: posed.pose,
      dir64: posed.dir64,
      pxPerUnit: spec.pxPerUnit,
      box: spec.box,
      look: dress.look,
      attachments: dress.attachments,
      cacheKey,
    }
  }
  const results = runtime.meshRenderer.renderImpostorBatch(requests)
  for (let i = 0; i < plans.length; i += 1) {
    preRenderedMeshImpostors.set(plans[i]!.unitKey, results[i] ?? null)
  }
}

export function clearPreRenderedMeshImpostors(): void {
  preRenderedMeshImpostors.clear()
}
