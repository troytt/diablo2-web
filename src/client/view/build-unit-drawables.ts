import { AUTHENTIC_113C_OVERLAYS, OVERLAY_METAS } from '../../common/data/overlays-meta.ts'
import { computeOverlayLoopFrame113c } from '../../common/data/state-light-and-overlay-loop.ts'
import { PLAYER_LIGHT_RADIUS } from '../../common/drlg/light-grid.ts'
import { CANONICAL_113C_OVERLAYS, getOverlayTxtData, getSkillCastOverlay } from '../../common/skills/missiles-data.ts'
import {
  appearanceKey,
  applyStateItemTransToAppearance,
  DEFAULT_AMAZON_APPEARANCE,
  VALKYRIE_113C_APPEARANCE,
  type SorceressAppearanceSpec,
} from '../../common/units/char-appearance.ts'
import { MISSILE_LIGHT_113C } from '../../common/units/light-sources-113c.ts'
import { isMonsterSubmergedMode113c } from '../../common/units/monai-113c.ts'
import {
  computeOverlayYOffset113c,
  hasMonStats2Flag,
  MONSTATS2_FLAGINDEX,
} from '../../common/units/monstats2-flags.ts'
import { resolveMonsterColormap113c } from '../../common/units/monster-colormap-113c.ts'
import { resolveUnitStateTransformFromStates113c } from '../../common/units/unit-transform-mode-113c.ts'
import { ORTHO_SUB_TILE_HEIGHT, ORTHO_SUB_TILE_WIDTH } from '../../common/world/d2map.ts'
import type { UnitSnapshot } from '../../netproto/index.ts'
import { reportMissingArt } from '../config/missing-art.ts'
import { colormapPaletteRow } from '../render/colormap-rows.ts'
import type { LightEmitterInput, PointLightInput } from '../scene/lighting-presets.ts'
import type { ClientUnitOverlay } from '../world/client-unit.ts'
import { INNATE_LOOP_MONSTER_OVERLAY_BY_CLASS_113C } from '../world/monster-overlays-113c.ts'
import { OBJECT_LIGHT_INTENSITY, OBJECT_LIGHT_MAX_RADIUS } from '../world/object-light.ts'
import { isStateCastOverlayPlaying113c, STATE_OVERLAY_ROW_BY_ID_113C } from '../world/state-cast-overlay-113c.ts'
import {
  innateOverlayLightSlot,
  missileLightEmitter,
  monsterLightEmitter,
  overlayLightSlot,
  pushCastLight,
  pushOverlayLight,
  stateOverlayLightSlot,
  unitLightPos8,
} from './drawable-lights.ts'
import type {
  BuildSceneDrawablesResult,
  DrawableBlendMode,
  LegacyRawUnitFields,
  RenderableUnitInput,
  SceneMissileDrawable,
  SceneOverlayDrawable,
  SceneUnitDrawable,
  SceneUnitKind,
  StateColorShift,
} from './drawable-types.ts'
import {
  AURA_CYCLE_STATES_113C,
  computeMissileClipDirection,
  computeMissileDir64,
  CORPSE_HIDE_STATES_113C,
  isArtlessMissileDrawableAllowed,
  isArtlessOverlayDrawableAllowed,
  isUnitDrawUnder113c,
  meteor3dPathSubTile,
  OVERLAY_METADATA,
  OVERLAY_ROW_BY_NAME,
  overlayTransToBlendMode,
  partitionAndSortSceneDrawables,
  resolveMissileMetadata,
  resolveStateColorshiftPaletteRow113c,
  resolveStateOverlayTokens113c,
  resolveUnitStat,
  resolveUnitToken,
  STATE_BONEARMOR_NOOVERLAYS,
  STATE_COLOR_SHIFTS,
  statesIterHasAny,
  transToBlendMode,
  unitFacingDir64,
} from './state-overlay-tokens.ts'

const EMPTY_OVERLAYS: readonly SceneOverlayDrawable[] = Object.freeze([])
const VALKYRIE_TINT: readonly [number, number, number] = Object.freeze([255, 230, 128])
const DECOY_TINT: readonly [number, number, number] = Object.freeze([191, 217, 255])
const scratchRenderableAuraStates: number[] = []
const scratchSeenAuras = new Set<number>()

function hasOverlayTokenLower(overlays: readonly SceneOverlayDrawable[], lowerToken: string): boolean {
  for (let i = 0; i < overlays.length; i += 1) {
    if (overlays[i]!.token.toLowerCase() === lowerToken) return true
  }
  return false
}

function hasOverlayTokenPrefixLower(overlays: readonly SceneOverlayDrawable[], lowerPrefix: string): boolean {
  for (let i = 0; i < overlays.length; i += 1) {
    if (overlays[i]!.token.toLowerCase().startsWith(lowerPrefix)) return true
  }
  return false
}

function hasDuplicateStateOverlay(overlays: readonly SceneOverlayDrawable[], normToken: string): boolean {
  const isChill = normToken === 'chillarmor' || normToken === 'chillingarmor'
  for (let i = 0; i < overlays.length; i += 1) {
    const ot = overlays[i]!.token.toLowerCase()
    if (ot === normToken) return true
    if (isChill && (ot === 'chillarmor' || ot === 'chillingarmor')) return true
  }
  return false
}

/**
 * Convert a collection of `RenderableUnitInput` or `UnitSnapshot` records into depth-sorted
 * scene drawables (`SceneUnitDrawable`, `SceneMissileDrawable`, `SceneOverlayDrawable`) and
 * the 1.13c light emitters of their units for `applyLightingInputs`.
 */
export function buildSceneDrawables(
  unitsOrInput:
    | Iterable<RenderableUnitInput | UnitSnapshot>
    | {
        readonly units: Iterable<RenderableUnitInput | UnitSnapshot>
        readonly originX?: number | undefined
        readonly originY?: number | undefined
        readonly shiftX?: number | undefined
        readonly shiftY?: number | undefined
        readonly tick?: number | undefined
        readonly elapsedMs?: number | undefined
        readonly selfUnitId?: number | undefined
        readonly softwarePaletteMode?: boolean | undefined
      },
  optionsOrWidth?:
    | {
        readonly originX?: number | undefined
        readonly originY?: number | undefined
        readonly shiftX?: number | undefined
        readonly shiftY?: number | undefined
        readonly tick?: number | undefined
        readonly selfUnitId?: number | undefined
        readonly softwarePaletteMode?: boolean | undefined
      }
    | number,
  _height?: number,
): BuildSceneDrawablesResult {
  const isWrapper =
    unitsOrInput !== null &&
    typeof unitsOrInput === 'object' &&
    !(Symbol.iterator in unitsOrInput) &&
    'units' in unitsOrInput
  const units: Iterable<RenderableUnitInput | UnitSnapshot> = isWrapper
    ? unitsOrInput.units
    : (unitsOrInput as Iterable<RenderableUnitInput | UnitSnapshot>)
  const options =
    typeof optionsOrWidth === 'object'
      ? optionsOrWidth
      : isWrapper
        ? unitsOrInput
        : undefined
  const originX = options?.originX ?? 0
  const originY = options?.originY ?? 0
  const shiftX = options?.shiftX ?? 0
  const shiftY = options?.shiftY ?? 0
  const selfUnitId = options?.selfUnitId ?? (isWrapper ? unitsOrInput.selfUnitId : undefined)
  const softwarePaletteMode =
    options?.softwarePaletteMode ?? (isWrapper ? unitsOrInput.softwarePaletteMode : undefined) ?? false
  const tick =
    options?.tick ??
    (isWrapper && typeof unitsOrInput.elapsedMs === 'number'
      ? Math.floor(unitsOrInput.elapsedMs / 40)
      : 0)

  const unitDrawables: SceneUnitDrawable[] = []
  const missileDrawables: SceneMissileDrawable[] = []
  const overlayDrawables: SceneOverlayDrawable[] = []
  const pointLights: PointLightInput[] = []
  const lightEmitters: LightEmitterInput[] = []

  const rawUnitsList: readonly (RenderableUnitInput | UnitSnapshot)[] = Array.isArray(units)
    ? (units as readonly (RenderableUnitInput | UnitSnapshot)[])
    : Array.from(units)
  let playerAppearancesById: Map<number, SorceressAppearanceSpec> | null = null
  let fallbackAmazonAppearance: SorceressAppearanceSpec | undefined
  let hasDecoy = false
  for (let i = 0; i < rawUnitsList.length; i += 1) {
    const rawU = rawUnitsList[i]!
    const rAny = rawU as LegacyRawUnitFields
    if (
      rAny.classId === 356 &&
      ((rawU as RenderableUnitInput).kind === 'monster' || rAny.unitType === 1 || rAny.unitType === 'monster')
    ) {
      hasDecoy = true
      break
    }
  }
  if (hasDecoy) {
    playerAppearancesById = new Map()
    for (let i = 0; i < rawUnitsList.length; i += 1) {
      const rawU = rawUnitsList[i]!
      const rAny = rawU as LegacyRawUnitFields
      const isPlr =
        (rawU as RenderableUnitInput).kind === 'player' ||
        rAny.unitType === 0 ||
        rAny.unitType === 'player'
      if (isPlr && rAny.equipmentAppearance) {
        const uid = Number(rAny.id ?? rAny.unitId ?? 0)
        const spec: SorceressAppearanceSpec =
          rAny.equipmentAppearance.classToken === 'am'
            ? rAny.equipmentAppearance
            : { ...rAny.equipmentAppearance, classToken: 'am', classId: 0 }
        if (uid > 0) playerAppearancesById.set(uid, spec)
        if (rAny.isLocalPlayer === true || rAny.classId === 0 || fallbackAmazonAppearance === undefined) {
          fallbackAmazonAppearance = spec
        }
      }
    }
  }

  for (let ui = 0; ui < rawUnitsList.length; ui += 1) {
    const rawUnit = rawUnitsList[ui]!
    const rawAny = rawUnit as LegacyRawUnitFields
    const rawCandidate = rawUnit as RenderableUnitInput
    let unit: RenderableUnitInput
    let hasExplicitSubtileCoords = false
    let resolvedX: number
    let resolvedY: number
    if (
      rawCandidate.kind !== undefined &&
      typeof rawCandidate.id === 'number' &&
      typeof rawCandidate.x === 'number' &&
      typeof rawCandidate.y === 'number'
    ) {
      unit = rawCandidate
      resolvedX = rawCandidate.x
      resolvedY = rawCandidate.y
    } else {
      const resolvedKind: SceneUnitKind =
        rawCandidate.kind ??
        (rawAny.unitType === 0 || rawAny.unitType === 'player'
          ? 'player'
          : rawAny.unitType === 1 || rawAny.unitType === 'monster'
            ? 'monster'
            : rawAny.unitType === 2 || rawAny.unitType === 'object'
              ? 'object'
              : rawAny.unitType === 3 || rawAny.unitType === 'missile'
                ? 'missile'
                : rawAny.unitType === 4 || rawAny.unitType === 'item'
                  ? 'item'
                  : rawAny.unitType === 5 || rawAny.unitType === 'tile'
                    ? 'tile'
                    : 'monster')
      const resolvedId = rawAny.id ?? rawAny.unitId ?? 0
      hasExplicitSubtileCoords = shiftX === 0 && shiftY === 0 && rawAny.x === undefined && typeof rawAny.subtileX === 'number'
      resolvedX = typeof rawAny.x === 'number' ? rawAny.x : typeof rawAny.subtileX === 'number' ? rawAny.subtileX : 0
      resolvedY = typeof rawAny.y === 'number' ? rawAny.y : typeof rawAny.subtileY === 'number' ? rawAny.subtileY : 0
      unit = {
        ...(rawUnit as unknown as RenderableUnitInput),
        // `ClientUnit` stores lazy/indexed collections and hooks as prototype accessors; preserve them across object spread without forcing lazy allocation on missiles/items.
        ...(rawAny.hasStates === true ? { states: rawAny.states } : {}),
        ...(rawAny.hasStats === true ? { stats: rawAny.stats } : {}),
        ...(rawAny.overheadText !== undefined ? { overheadText: rawAny.overheadText } : {}),
        ...(rawAny.castState !== undefined ? { castState: rawAny.castState } : {}),
        ...(rawAny.modeUntilMs !== undefined ? { modeUntilMs: rawAny.modeUntilMs } : {}),
        ...(rawAny.objectLight !== undefined && rawAny.objectLight !== null ? { objectLight: rawAny.objectLight } : {}),
        kind: resolvedKind,
        id: resolvedId,
        x: resolvedX,
        y: resolvedY,
      }
    }

    const ux = resolvedX - shiftX
    const uy = resolvedY - shiftY
    const hasLightSub = unit.lightX !== undefined && unit.lightY !== undefined
    const lightSubX = hasLightSub ? unit.lightX! - shiftX : undefined
    const lightSubY = hasLightSub ? unit.lightY! - shiftY : undefined
    const baseWorldX = hasExplicitSubtileCoords ? resolvedX - originX : originX + (ux - uy) * ORTHO_SUB_TILE_WIDTH
    const baseWorldY = hasExplicitSubtileCoords ? resolvedY - originY : originY + (ux + uy) * ORTHO_SUB_TILE_HEIGHT
    // D2Client.dll 0x6FB22970 / 0x6FB22930: attached state (`flag 0x10`) shifts rendered coordinates by `[gfx+0x30]+0x04..+0x0C`.
    const attachedActive = ((unit.attachedFlags ?? 0) & 0x10) !== 0 && unit.attachedOffset !== undefined
    const worldX = attachedActive ? baseWorldX + unit.attachedOffset!.x : baseWorldX
    const worldY = attachedActive ? baseWorldY + unit.attachedOffset!.y : baseWorldY
    const effectiveAltitude = (unit.altitude ?? 0) + (attachedActive ? unit.attachedOffset!.z : 0)

    if (unit.kind === 'missile') {
      const resolved = resolveMissileMetadata(unit.classId, unit.missileKey ?? unit.token ?? unit.name)
      // The light is the Missiles.txt row of the unit's class (a client alias carries the row it renders for). A
      // missile without art data still has its light; an id outside Missiles.txt has neither.
      const lightId = resolved !== null ? resolved.entry.id : unit.classId
      const knownRow = resolved !== null || (Number.isInteger(lightId) && lightId >= 0 && lightId < MISSILE_LIGHT_113C.length)
      const missileLight = knownRow ? missileLightEmitter(unit, lightId, shiftX, shiftY) : null
      if (missileLight?.emitter) lightEmitters.push(missileLight.emitter)
      // D2Client 0x6FB63535 / 0x6FB6186D: unit+0xC8 & 0x40000 (`UNITFLAGEX_DONOTDRAW`) hides sprite while
      // `elapsed <= InitSteps` (light above is still active).
      if (rawAny.clientInitStepsFlag === true || rawAny.clientNoDraw === true) continue
      if (!resolved || missileLight === null) continue // Unknown Missiles.txt id: not drawn (no substitute art).
      const { key, entry } = resolved
      // No sprite (celFile 'null', e.g. whitelightmissile 154, lightningbolt): the vanilla renderer draws nothing
      // (`drawMissile` returns early on a 'null' celFile) and the light above still exists. The drawable is still
      // emitted with `celFile: 'null'` so replacement VFX bound to the missile key (D2R `lightningbolt` ribbon,
      // whose 1.13c row has no sprite of its own) can follow the unit.
      const hasVanillaArt = Boolean(entry.celFile) && entry.celFile.trim() !== '' && entry.celFile.toLowerCase() !== 'null'
      if (!hasVanillaArt && !isArtlessMissileDrawableAllowed(key)) continue
      const blendMode: DrawableBlendMode = transToBlendMode(entry.trans)
      const dir = computeMissileClipDirection(unit, entry.numDirections || 16)
      const dir64 = computeMissileDir64(unit)
      const totalFrames = Math.max(1, unit.totalFrames ?? entry.animLen ?? 8)
      const loopAnim = unit.loopAnim !== undefined ? unit.loopAnim : entry.loopAnim !== 0
      const rawFrame = unit.frame ?? 0
      const frame = loopAnim
        ? ((Math.floor(rawFrame) % totalFrames) + totalFrames) % totalFrames
        : Math.min(totalFrames - 1, Math.max(0, Math.floor(rawFrame)))
      const altitude = unit.altitude ?? 0
      const trajOffX = unit.trajScreenOffsetX ?? 0
      const trajOffY = unit.trajScreenOffsetY ?? 0
      const isTail = key === 'meteortail' || key === 'royalstrikemeteortail'
      const sortY = altitude > 0 ? worldY + altitude - (isTail ? 0.5 : 0) : worldY
      const pathSub = meteor3dPathSubTile(key, ux, uy, altitude)
      const hasOriginSub = !hasExplicitSubtileCoords && typeof rawAny.originX === 'number' && typeof rawAny.originY === 'number'
      const oSubX = hasOriginSub ? rawAny.originX! - shiftX : 0
      const oSubY = hasOriginSub ? rawAny.originY! - shiftY : 0

      const missileDrawable: SceneMissileDrawable = {
        drawableKind: 'missile',
        unitId: unit.id,
        missileClassId: unit.classId,
        missileKey: key,
        sourceSkillId: typeof rawAny.sourceSkillId === 'number' ? rawAny.sourceSkillId : undefined,
        celFile: hasVanillaArt ? entry.celFile : 'null',
        direction: dir,
        dir64,
        frame,
        totalFrames,
        loopAnim,
        vx: unit.vx,
        vy: unit.vy,
        altitude: unit.altitude,
        subX: ux,
        subY: uy,
        lightSubX,
        lightSubY,
        pathSubX: pathSub !== null ? pathSub.x : undefined,
        pathSubY: pathSub !== null ? pathSub.y : undefined,
        worldX: worldX + trajOffX,
        worldY: worldY + trajOffY,
        originWorldX: hasOriginSub ? originX + (oSubX - oSubY) * ORTHO_SUB_TILE_WIDTH : undefined,
        originWorldY: hasOriginSub ? originY + (oSubX + oSubY) * ORTHO_SUB_TILE_HEIGHT : undefined,
        sortY,
        blendMode,
        trans: entry.trans ?? 0,
        groundLayer: ((rawAny.flags ?? 0) & 0x10000) !== 0 ? true : undefined,
        flags: typeof rawAny.flags === 'number' && rawAny.flags !== 0 ? rawAny.flags : undefined,
        lightRadius: missileLight.radius,
        lightColor: missileLight.color,
      }
      missileDrawables.push(missileDrawable)
      continue
    }

    const unitTrajOffX = attachedActive ? 0 : (unit.trajScreenOffsetX ?? 0)
    const unitTrajOffY = attachedActive ? 0 : (unit.trajScreenOffsetY ?? 0)
    const unitDrawWorldX = worldX + unitTrajOffX
    const unitDrawWorldY = worldY + unitTrajOffY

    const unitStats = rawAny.hasStats === false ? undefined : unit.stats
    if (unit.kind === 'monster') {
      const light = monsterLightEmitter(unit, shiftX, shiftY)
      if (light !== null) lightEmitters.push(light)
    } else if (unit.kind === 'player' && unit.isLocalPlayer === false) {
      // Another player's light (0x6fac92f5): type 1, radius 13, white.
      // Stat 89 SetRadius (0x6fac8bc0): 13 + v, ≤ 0 → unchanged.
      // Stat 90 SetColor (0x6fac89a0): 0 → white, else 0xRRGGBB.
      const { x8, y8 } = unitLightPos8(unit, shiftX, shiftY)
      const radiusBonus = unit.playerLightRadiusBonus ?? resolveUnitStat(unitStats, 89)
      const lightColor = unit.playerLightColor ?? resolveUnitStat(unitStats, 90)
      lightEmitters.push({
        unitType: 0,
        unitId: unit.id,
        slot: 'unit',
        lightType: 1,
        x8,
        y8,
        radius: PLAYER_LIGHT_RADIUS,
        red: 255,
        green: 255,
        blue: 255,
        ...(radiusBonus !== undefined ? { playerLightRadiusBonus: radiusBonus } : {}),
        ...(lightColor !== undefined ? { playerLightColor: lightColor } : {}),
      })
    }

    if (
      (unit.kind === 'player' || unit.kind === 'monster') &&
      !unit.isCorpse &&
      (unit.lifePct === undefined || unit.lifePct > 0)
    ) {
      pushCastLight(lightEmitters, unit, shiftX, shiftY)
    }

    if (unit.kind === 'object' && unit.objectPointLight !== undefined) {
      // Issue #827: an object's light is its unit+0x64 state, created and changed only by SetObjectLight 0x6fad4920
      // (object-light.ts), centred on its sub-tile (1.13c light position = sub-tile * 8 + 4; logical N.0 is the centre
      // of sub-tile N). Intensity 255, colour from Objects.txt, no flicker (not loaded by 1.13c).
      const light = unit.objectPointLight
      const radiusValid =
        Number.isInteger(light.radius) && light.radius >= 1 && light.radius <= OBJECT_LIGHT_MAX_RADIUS
      if (!radiusValid) {
        // Fault containment (Issue #955): one bad server packet must not abort the render
        // loop for every following frame — report once and skip this light.
        reportMissingArt(
          'object-light',
          `${String(unit.id)}/${String(unit.classId)}`,
          `object ${String(unit.id)} (class ${String(unit.classId)}) light radius ${String(light.radius)} is not 1..${String(OBJECT_LIGHT_MAX_RADIUS)}`,
        )
      } else {
      pointLights.push({
        subTileX: ux,
        subTileY: uy,
        radius: light.radius,
        intensity: OBJECT_LIGHT_INTENSITY,
        r: light.r,
        g: light.g,
        b: light.b,
      })
      // The same light as a type-2 grid record (0x6fad496a): occlusion cached until the radius or the map changes.
      const { x8, y8 } = unitLightPos8(unit, shiftX, shiftY)
      lightEmitters.push({
        unitType: 2,
        unitId: unit.id,
        slot: 'unit',
        lightType: 2,
        x8,
        y8,
        radius: light.radius,
        red: light.r,
        green: light.g,
        blue: light.b,
        ...(unit.objectLightAllocation !== undefined ? { allocation: unit.objectLightAllocation } : {}),
      })
      }
    }

    // D2Client unit+0xC8 & 0x40000 (UNITFLAG_DONOTDRAW, set by MissCltHitFunc[34] 0x6FB607E0 on Mephisto or
    // special quest event 17 0x6FB02B51 on Nihlathak): DrawUnit (0x6FADBA00) skips both the unit sprite and
    // all unit overlays (pre-draw and post-draw alike).
    if (rawAny.clientNoDraw === true) {
      continue
    }

    // Collect overlays from explicit `overlays` and active `states` (allocate lazily).
    let unitOverlays: SceneOverlayDrawable[] | null = null
    const hasWantsInteract = Boolean(unit.wantsInteract ?? rawAny.wantsInteract)
    if (hasWantsInteract) {
      const npcAlertRow = OVERLAY_ROW_BY_NAME.get('npcalert')
      if (npcAlertRow !== undefined) {
        const npcAlertFrame = computeOverlayLoopFrame113c(
          tick,
          npcAlertRow.frames,
          npcAlertRow.animRate,
          npcAlertRow.loopWaitTime,
        )
        if (npcAlertFrame !== null) {
          const xOffset = npcAlertRow.xOffset
          const yOffset = computeOverlayYOffset113c(npcAlertRow, unit)
          const questAlertOverlay: SceneOverlayDrawable = {
            drawableKind: 'overlay',
            ownerUnitId: unit.id,
            overlayId: 72,
            token: 'npcalert',
            frame: npcAlertFrame,
            totalFrames: npcAlertRow.frames,
            loop: true,
            preDraw: npcAlertRow.preDraw !== 0 ? true : undefined,
            isAura: undefined,
            ownerDir64: undefined,
            loopWaitMs: undefined,
            attachedDrawUnder: undefined,
            xOffset: xOffset !== 0 ? xOffset : undefined,
            subX: undefined,
            subY: undefined,
            worldX: unitDrawWorldX + xOffset,
            worldY: unitDrawWorldY + yOffset - effectiveAltitude,
            sortY: worldY,
            blendMode: overlayTransToBlendMode(npcAlertRow.trans),
          }
          if (unitOverlays === null) unitOverlays = []
          unitOverlays.push(questAlertOverlay)
          overlayDrawables.push(questAlertOverlay)
          if (npcAlertRow.radius !== 0) pushOverlayLight(lightEmitters, unit, 'npcalert', 'npcalert', shiftX, shiftY, npcAlertRow)
        }
      }
    }
    const monsterHasNoOvly =
      unit.kind === 'monster' && hasMonStats2Flag(unit.classId, MONSTATS2_FLAGINDEX.NOOVLY)

    if (unit.overlays !== undefined) {
      const rawOverlays = unit.overlays
      for (let oi = 0; !monsterHasNoOvly && oi < rawOverlays.length; oi += 1) {
        const ov = rawOverlays[oi]!
        if ((ov as { loopWaiting?: boolean }).loopWaiting === true) {
          continue
        }
        const normOvToken = ov.token?.trim().toLowerCase()
        const ovRow = normOvToken !== undefined ? OVERLAY_ROW_BY_NAME.get(normOvToken) : undefined
        // Overlay.txt rows with Filename=null (e.g. bonearmor_null1/2, type-7 delay overlays, convictionfront)
        // have no 1.13c art unless an active VFX provider binds a replacement effect to the token.
        if (
          ovRow !== undefined &&
          (ovRow.filename === '' || ovRow.filename.toLowerCase() === 'null') &&
          !isArtlessOverlayDrawableAllowed(normOvToken)
        ) {
          continue
        }
        const ovTxt = normOvToken !== undefined ? CANONICAL_113C_OVERLAYS[normOvToken] : undefined
        const authOv = normOvToken !== undefined ? AUTHENTIC_113C_OVERLAYS[normOvToken] : undefined
        const ovMeta = ov.token
          ? (OVERLAY_METAS[normOvToken!] ?? OVERLAY_METAS[ov.token.trim()])
          : undefined
        const meta = OVERLAY_METADATA[ov.overlayId]
        const totalFrames = Math.max(
          1,
          ov.totalFrames ??
            ovRow?.frames ??
            ovTxt?.frames ??
            authOv?.frames ??
            ovMeta?.frames ??
            meta?.totalFrames ??
            16,
        )
        const isOneShot = ov.loop === false || ((ovRow !== undefined || ovTxt !== undefined) && ov.loop !== true)
        const rawFrame = ov.frame ?? 0
        const frame = isOneShot
          ? Math.min(totalFrames - 1, Math.max(0, Math.floor(rawFrame)))
          : ((Math.floor(rawFrame) % totalFrames) + totalFrames) % totalFrames
        const rowComputedYOffset =
          ovRow !== undefined
            ? computeOverlayYOffset113c(ovRow, unit)
            : authOv !== undefined
              ? computeOverlayYOffset113c(authOv, unit)
              : undefined
        const baseRowYOffset = ovRow?.yOffset ?? authOv?.yOffset ?? ovTxt?.yOffset ?? 0
        const customOvYOffset =
          ov.yOffset !== undefined && (rowComputedYOffset === undefined || ov.yOffset !== baseRowYOffset)
            ? ov.yOffset
            : undefined
        const yOffset =
          customOvYOffset ??
          rowComputedYOffset ??
          ovTxt?.yOffset ??
          ovMeta?.yOffset ??
          meta?.yOffset ??
          0
        const xOffset = ov.xOffset ?? ovRow?.xOffset ?? ovTxt?.xOffset ?? authOv?.xOffset ?? 0
        const preDraw = Boolean(
          ov.preDraw ?? (ovRow !== undefined ? ovRow.preDraw !== 0 : undefined) ?? ovTxt?.preDraw ?? authOv?.preDraw ?? false,
        )
        // Overlay.txt Trans is the D2gfx eDrawMode (0x6FB1B11D); with no Overlay.txt row there is no draw mode, so
        // the overlay is reported and skipped instead of guessing one (Issue #955: never throw per frame).
        const metaRow = meta !== undefined ? OVERLAY_ROW_BY_NAME.get(meta.token.toLowerCase()) : undefined
        const rowTrans =
          typeof ov.blendMode === 'number' ? ov.blendMode : (ovRow?.trans ?? ovTxt?.trans ?? metaRow?.trans)
        if (typeof ov.blendMode !== 'string' && rowTrans === undefined) {
          reportMissingArt('overlay', ov.token ?? `OVL_${String(ov.overlayId)}`, 'no Overlay.txt row: unknown Trans/eDrawMode')
          continue
        }
        const blendMode: DrawableBlendMode =
          typeof ov.blendMode === 'string' ? ov.blendMode : overlayTransToBlendMode(rowTrans!)
        const ovDrawable: SceneOverlayDrawable = {
          drawableKind: 'overlay',
          ownerUnitId: unit.id,
          overlayId: ov.overlayId,
          token: ov.token ?? meta?.token ?? `OVL_${ov.overlayId}`,
          frame,
          totalFrames,
          loop: !isOneShot,
          preDraw: preDraw ? true : undefined,
          isAura: undefined,
          ownerDir64: undefined,
          loopWaitMs: undefined,
          attachedDrawUnder: undefined,
          xOffset: xOffset !== 0 ? xOffset : undefined,
          subX: ux,
          subY: uy,
          worldX: unitDrawWorldX + xOffset,
          worldY: unitDrawWorldY + yOffset - effectiveAltitude,
          sortY: worldY,
          blendMode,
        }
        if (unitOverlays === null) unitOverlays = []
        unitOverlays.push(ovDrawable)
        overlayDrawables.push(ovDrawable)
        if (ov.token !== undefined && (ovRow === undefined || ovRow.radius !== 0)) {
          pushOverlayLight(lightEmitters, unit, overlayLightSlot(ov.overlayId), ov.token, shiftX, shiftY, ovRow)
        }
      }
    } else if (unit.kind === 'monster') {
      // Standalone `buildUnitDrawables` callers pass plain RawSceneUnit objects with `unit.overlays === undefined`.
      // Synthesize 1.13c `0x6FB570C0` / `0x6FAFD610` innate looping overlays (e.g. #122 `mephisto` on 242/704,
      // #275 `baal_on_throne` on 543, #227 `ice_cage` on 527) while alive or in MONMODE_DEATH (mode 0 / DT),
      // stopping once MONMODE_DEAD (mode 12 / DD) is reached (`0x6FAFE847` FreeAllUnitOverlays).
      const innateSpec = INNATE_LOOP_MONSTER_OVERLAY_BY_CLASS_113C[unit.classId]
      const isMonsterDyingMode = unit.mode === 0 || unit.animMode === 'DT'
      const isMonsterDeadCorpse =
        unit.mode === 12 ||
        unit.animMode === 'DD' ||
        (Boolean(unit.isCorpse) && !isMonsterDyingMode) ||
        (unit.lifePct !== undefined && unit.lifePct <= 0 && !isMonsterDyingMode)
      if (
        innateSpec !== undefined &&
        !isMonsterDeadCorpse &&
        !hasMonStats2Flag(unit.classId, MONSTATS2_FLAGINDEX.NOOVLY)
      ) {
        const ovRow = OVERLAY_ROW_BY_NAME.get(innateSpec.token)
        if (ovRow !== undefined && ovRow.filename !== '' && ovRow.filename.toLowerCase() !== 'null') {
          const totalFrames = Math.max(1, ovRow.frames)
          const rawFrame = ovRow.animRate > 0 ? Math.floor((tick * ovRow.animRate) / 16) : 0
          const frame = ((rawFrame % totalFrames) + totalFrames) % totalFrames
          const yOffset = computeOverlayYOffset113c(ovRow, unit)
          const xOffset = ovRow.xOffset
          const ovDrawable: SceneOverlayDrawable = {
            drawableKind: 'overlay',
            ownerUnitId: unit.id,
            overlayId: innateSpec.overlayIndex,
            token: innateSpec.token,
            frame,
            totalFrames,
            loop: true,
            preDraw: ovRow.preDraw !== 0 ? true : undefined,
            isAura: undefined,
            ownerDir64: undefined,
            loopWaitMs: undefined,
            attachedDrawUnder: undefined,
            xOffset: xOffset !== 0 ? xOffset : undefined,
            subX: ux,
            subY: uy,
            worldX: unitDrawWorldX + xOffset,
            worldY: unitDrawWorldY + yOffset - effectiveAltitude,
            sortY: worldY,
            blendMode: overlayTransToBlendMode(ovRow.trans),
          }
          if (unitOverlays === null) unitOverlays = []
          unitOverlays.push(ovDrawable)
          overlayDrawables.push(ovDrawable)
          if (ovRow.radius !== 0) {
            pushOverlayLight(lightEmitters, unit, innateOverlayLightSlot(innateSpec.overlayIndex), innateSpec.token, shiftX, shiftY, ovRow)
          }
        }
      }
    }

    const isCorpse =
      Boolean(unit.isCorpse) ||
      (unit.lifePct !== undefined && unit.lifePct <= 0 && unit.kind === 'monster') ||
      (unit.kind === 'player' && (unit.mode === 0 || unit.mode === 17))
    const isDeadAnim =
      isCorpse ||
      unit.animMode === 'DT' ||
      unit.animMode === 'DD' ||
      (unit.kind === 'player' && unit.mode === 17)

    let tintColor: readonly [number, number, number] | null =
      (unit as RenderableUnitInput & { readonly tintColor?: readonly [number, number, number] | null | undefined }).tintColor ?? null
    let activePaletteRow: number | undefined = unit.paletteRow
    let hasFadeState = false
    let hasInvisState = false
    const statesIter =
      (rawAny.hasStates === false ? undefined : unit.states) ??
      unit.activeStates ??
      (rawAny.activeStates as Iterable<number> | undefined)
    const statesNonEmpty =
      statesIter !== undefined &&
      (Array.isArray(statesIter)
        ? statesIter.length > 0
        : statesIter instanceof Set
          ? statesIter.size > 0
          : (statesIter as { readonly size?: number }).size !== 0)
    if (statesNonEmpty) {
      const stateList = Array.isArray(statesIter)
        ? (statesIter as readonly number[])
        : Array.from(statesIter as Iterable<number>)
      // D2Client.dll 0x6FB1C236..0x6FB1C24F (`UpdateUnitOverlays` type-8 AURA cycling):
      // Fixed 50-tick (`0x32` = 2.0s @ 25Hz) dwell per aura state when 2+ aura states carry
      // renderable persistent overlays simultaneously (not dead, not NOOVLY, not cast-overlay holding),
      // cycling deterministically in ascending stateId order.
      let activeAuraStateId: number | undefined
      let activeAuraLocalTick = tick
      if (!isDeadAnim && !monsterHasNoOvly && stateList.length >= 2) {
        if (scratchRenderableAuraStates.length > 0) scratchRenderableAuraStates.length = 0
        if (scratchSeenAuras.size > 0) scratchSeenAuras.clear()
        for (let si = 0; si < stateList.length; si += 1) {
          const sId = stateList[si]!
          if (scratchSeenAuras.has(sId)) continue
          const stRow = STATE_OVERLAY_ROW_BY_ID_113C.get(sId)
          const isAura = stRow?.aura === true || AURA_CYCLE_STATES_113C.has(sId)
          if (!isAura || stRow?.noOverlays) continue
          if (isStateCastOverlayPlaying113c(unit.overlays as readonly ClientUnitOverlay[] | undefined, sId)) continue
          const toks = resolveStateOverlayTokens113c(unit, sId)
          if (toks.length === 0) continue
          let hasArt = false
          for (let ti = 0; ti < toks.length; ti += 1) {
            const normT = toks[ti]!.toLowerCase()
            const r = OVERLAY_ROW_BY_NAME.get(normT)
            if (r && ((r.filename !== '' && r.filename.toLowerCase() !== 'null') || isArtlessOverlayDrawableAllowed(normT))) {
              hasArt = true
              break
            }
          }
          if (hasArt) {
            scratchSeenAuras.add(sId)
            scratchRenderableAuraStates.push(sId)
          }
        }
        if (scratchRenderableAuraStates.length >= 2) {
          scratchRenderableAuraStates.sort((a, b) => a - b)
          const cycleSlot = Math.floor(Math.max(0, tick) / 50) % scratchRenderableAuraStates.length
          activeAuraStateId = scratchRenderableAuraStates[cycleSlot]
          activeAuraLocalTick = ((tick % 50) + 50) % 50
        }
        if (scratchRenderableAuraStates.length > 0) scratchRenderableAuraStates.length = 0
        if (scratchSeenAuras.size > 0) scratchSeenAuras.clear()
      }
      let highestShift: StateColorShift | null = null
      for (let si = 0; si < stateList.length; si += 1) {
        const stateId = stateList[si]!
        if (stateId === 159) {
          hasFadeState = true
        }
        if (stateId === 146) {
          hasInvisState = true
        }
        const shift = STATE_COLOR_SHIFTS[stateId]
        if (shift) {
          if (
            highestShift === null ||
            shift.priority > highestShift.priority ||
            (shift.priority === highestShift.priority && shift.stateId < highestShift.stateId)
          ) {
            highestShift = shift
          }
        }
        if (isDeadAnim || monsterHasNoOvly) {
          continue
        }
        // D2Client.dll 0x6FB18AE0 / 0x6FB22C80: when 2+ aura states coexist, only the active aura state renders on this tick.
        if (
          activeAuraStateId !== undefined &&
          (STATE_OVERLAY_ROW_BY_ID_113C.get(stateId)?.aura === true || AURA_CYCLE_STATES_113C.has(stateId)) &&
          stateId !== activeAuraStateId
        ) {
          continue
        }
        // States.txt bonearmor (14) has nooverlays=1: its overlays are owned by StateSetFunc[6]
        // 0x6FB23230 (unit.overlays, see bone-armor-overlays-113c.ts), not the generic state path.
        if (stateId === STATE_BONEARMOR_NOOVERLAYS) {
          continue
        }
        // States.txt cyclonearmor (151) has nooverlays=1: when StateSetFunc[8] (0x6FB23000) manages
        // stateful paired overlays in unit.overlays, do not re-synthesize stateless layers on top.
        if (stateId === 151 && unitOverlays !== null && hasOverlayTokenPrefixLower(unitOverlays, 'cyclonearmor')) {
          continue
        }
        // D2Client 0x6FB22C80 (LOOPEX=4 / AURAEX=9): while a state's one-shot castoverlay is playing,
        // hold back its persistent overlay1..4 loop (Issue #1063).
        if (isStateCastOverlayPlaying113c(unit.overlays as readonly ClientUnitOverlay[] | undefined, stateId)) {
          continue
        }
        const stateTokens = resolveStateOverlayTokens113c(unit, stateId)
        if (stateTokens.length > 0) {
          const stateTick =
            activeAuraStateId !== undefined && stateId === activeAuraStateId ? activeAuraLocalTick : tick
          for (let ti = 0; ti < stateTokens.length; ti += 1) {
            const token = stateTokens[ti]!
            const normToken = token.toLowerCase()
            if (unitOverlays !== null && hasDuplicateStateOverlay(unitOverlays, normToken)) {
              continue
            }
            const ovRow = OVERLAY_ROW_BY_NAME.get(normToken)
            if (ovRow === undefined) {
              // Fault containment (Issue #955): skip the unknown state overlay instead of
              // aborting the whole drawable build every frame.
              reportMissingArt('overlay-state', token, `overlay '${token}' not found in overlay.bin`)
              continue
            }
            if (ovRow.radius !== 0) {
              pushOverlayLight(lightEmitters, unit, stateOverlayLightSlot(stateId, normToken), normToken, shiftX, shiftY, ovRow)
            }
            if (
              (ovRow.filename === '' || ovRow.filename.toLowerCase() === 'null') &&
              !isArtlessOverlayDrawableAllowed(normToken)
            ) {
              continue
            }
            const totalFrames = Math.max(1, ovRow.frames)
            const animRate = ovRow.animRate
            let frame: number
            if (ovRow.loopWaitTime > 0) {
              // 0x6FB1C1FF..0x6FB1C221 & 0x6FB1B062: LOOPWAIT pauses drawing for loopWaitTime ms after each cycle.
              const activeTicks = Math.max(1, Math.ceil((totalFrames * 16) / Math.max(1, animRate)))
              const waitTicks = Math.max(1, Math.round(ovRow.loopWaitTime / 40))
              const cycleLen = activeTicks + waitTicks
              const cyclePos = ((stateTick % cycleLen) + cycleLen) % cycleLen
              if (cyclePos >= activeTicks) {
                continue
              }
              frame = Math.min(totalFrames - 1, Math.floor((cyclePos * animRate) / 16))
            } else {
              const rawFrame = Math.floor((stateTick * animRate) / 16)
              frame = ((rawFrame % totalFrames) + totalFrames) % totalFrames
            }
            const yOffset = computeOverlayYOffset113c(ovRow, unit)
            const xOffset = ovRow.xOffset
            const blendMode: DrawableBlendMode = overlayTransToBlendMode(ovRow.trans)

            const isAuraState =
              STATE_OVERLAY_ROW_BY_ID_113C.get(stateId)?.aura === true || AURA_CYCLE_STATES_113C.has(stateId)
            const ovDrawable: SceneOverlayDrawable = {
              drawableKind: 'overlay',
              ownerUnitId: unit.id,
              overlayId: stateId,
              token,
              frame,
              totalFrames,
              loop: true,
              preDraw: ovRow.preDraw !== 0 ? true : undefined,
              isAura: isAuraState ? true : undefined,
              ownerDir64: undefined,
              loopWaitMs: ovRow.loopWaitTime > 0 ? ovRow.loopWaitTime : undefined,
              attachedDrawUnder: undefined,
              xOffset: xOffset !== 0 ? xOffset : undefined,
              subX: ux,
              subY: uy,
              worldX: unitDrawWorldX + xOffset,
              worldY: unitDrawWorldY + yOffset - effectiveAltitude,
              sortY: worldY,
              blendMode,
            }
            if (unitOverlays === null) unitOverlays = []
            unitOverlays.push(ovDrawable)
            overlayDrawables.push(ovDrawable)
          }
        }
      }
      if (highestShift) {
        // D2Client 0x6FB1C5F8..0x6FB1C60F: `pal = D2Win#10164(colorshift - 1)` (`hueVariations[colorshift - 1]`).
        // D2Client 0x6FB221B8..0x6FB221D3: when `pUnit == D2Client_GetPlayerUnit()`, `colorshift == 0x68` (104,
        // poison), and `!D2gfx_CheckWindowedOrGlide()` (#10035 == 0, i.e. 3D hardware render mode),
        // `*(BYTE*)(pUnit + 0x6C)` is cleared to 0 so the local player is tinted only by its green light (#1733).
        const isLocalPlayerUnit =
          unit.kind === 'player' &&
          unit.isLocalPlayer !== false &&
          (unit.isLocalPlayer === true || selfUnitId === undefined || unit.id === selfUnitId)
        const suppressLocalPoisonShift =
          isLocalPlayerUnit && highestShift.colorShift === 104 && !softwarePaletteMode
        const resolvedPaletteRow = resolveStateColorshiftPaletteRow113c(highestShift.colorShift)
        if (resolvedPaletteRow > 0 && !suppressLocalPoisonShift) {
          activePaletteRow = resolvedPaletteRow
        }
        tintColor = null
      }
    }
    if (activePaletteRow === undefined && unit.kind === 'monster' && unit.paletteIndex !== undefined) {
      // 0x6fb03a30: the monster's colormap from its create-time palette index (gfx+0x38, #1516 / #1517).
      let colormapClassId = unit.classId
      if (statesNonEmpty) {
        const tx = resolveUnitStateTransformFromStates113c(statesIter)
        if (tx !== undefined && tx.gfxType === 1) colormapClassId = tx.gfxClass
      }
      const colormap = resolveMonsterColormap113c(colormapClassId, unit.paletteIndex)
      if (colormap !== null) {
        activePaletteRow = colormapPaletteRow(colormap)
        tintColor = null
      }
    }
    if (activePaletteRow !== undefined && activePaletteRow > 0) {
      tintColor = null
    }

    const activeCastState = !isCorpse ? unit.castState : undefined
    const effectiveTargetX = unit.targetX !== undefined ? unit.targetX - shiftX : activeCastState?.targetX
    const effectiveTargetY = unit.targetY !== undefined ? unit.targetY - shiftY : activeCastState?.targetY
    const defaultCastMode = unit.kind === 'player' ? 10 : 7
    const effectiveMode = activeCastState
      ? (activeCastState.mode ?? unit.mode ?? defaultCastMode)
      : (unit.mode ?? (unit.kind === 'player' || unit.kind === 'monster' ? (isCorpse ? 12 : 1) : 0))
    let derivedAnimMode: string | undefined = undefined
    if (!isCorpse) {
      if (unit.kind === 'player') {
        if (effectiveMode === 7) derivedAnimMode = 'A1'
        else if (effectiveMode === 8) derivedAnimMode = 'A2'
        else if (effectiveMode === 9) derivedAnimMode = 'BL'
        else if (effectiveMode === 10) derivedAnimMode = 'SC'
        else if (effectiveMode === 11) derivedAnimMode = 'TH'
        else if (effectiveMode === 12) derivedAnimMode = 'KK'
        else if (effectiveMode === 13) derivedAnimMode = 'S1'
        else if (effectiveMode === 14) derivedAnimMode = 'S2'
        else if (effectiveMode === 15) derivedAnimMode = 'S3'
        else if (effectiveMode === 16) derivedAnimMode = 'S4'
        else if (effectiveMode === 18) derivedAnimMode = 'SQ'
      } else if (unit.kind === 'monster') {
        if (effectiveMode === 4) derivedAnimMode = 'A1'
        else if (effectiveMode === 5) derivedAnimMode = 'A2'
        else if (effectiveMode === 7) derivedAnimMode = 'SC'
        else if (effectiveMode === 8) derivedAnimMode = 'S1'
        else if (effectiveMode === 9) derivedAnimMode = 'S2'
        else if (effectiveMode === 10) derivedAnimMode = 'S3'
        else if (effectiveMode === 11) derivedAnimMode = 'S4'
        else if (effectiveMode === 14) derivedAnimMode = 'SQ'
      }
    }
    const animMode = unit.animMode ?? derivedAnimMode
    const animStartedAtMs =
      unit.animStartedAtMs ??
      activeCastState?.startedAtMs ??
      (rawAny.modeStartedAtMs as number | undefined)
    const animStepSpeed256 =
      unit.animStepSpeed256 ??
      activeCastState?.stepSpeed256 ??
      (rawAny.animStepSpeed256 as number | undefined)
    const animEffRate =
      unit.animEffRate ??
      activeCastState?.effRate ??
      (rawAny.animEffRate as number | undefined)
    const velocityPercent =
      unit.velocityPercent ?? (rawAny.velocityPercent as number | undefined)

    if (activeCastState && !monsterHasNoOvly) {
      const castOverlayKey =
        activeCastState.castOverlayToken ?? getSkillCastOverlay(activeCastState.skillId)
      if (
        castOverlayKey &&
        (unitOverlays === null || !hasOverlayTokenLower(unitOverlays, castOverlayKey.toLowerCase()))
      ) {
        const normCastKey = castOverlayKey.trim().toLowerCase()
        const ovRow = OVERLAY_ROW_BY_NAME.get(normCastKey)
        const ovTxt =
          CANONICAL_113C_OVERLAYS[normCastKey] ??
          getOverlayTxtData(castOverlayKey)
        if (ovRow || ovTxt) {
          const totalFrames = Math.max(1, ovRow?.frames ?? ovTxt!.frames)
          const animRate = Math.max(1, (ovRow?.animRate ?? ovTxt!.animRate) || 16)
          const elapsedMs = activeCastState.elapsedMs ?? 0
          const elapsedTicks = elapsedMs / 40
          const frame = Math.min(
            totalFrames - 1,
            Math.max(0, Math.floor((elapsedTicks * animRate) / 16)),
          )
          const preDraw = ovRow !== undefined ? ovRow.preDraw !== 0 : Boolean(ovTxt?.preDraw)
          const xOffset = ovRow?.xOffset ?? ovTxt?.xOffset ?? 0
          const yOffset =
            ovRow !== undefined
              ? computeOverlayYOffset113c(ovRow, unit)
              : (ovTxt?.yOffset ?? 0)
          const rawTrans = ovRow?.trans ?? ovTxt!.trans
          const ovDrawable: SceneOverlayDrawable = {
            drawableKind: 'overlay',
            ownerUnitId: unit.id,
            overlayId: activeCastState.skillId || 1000,
            token: castOverlayKey,
            frame,
            totalFrames,
            loop: false,
            preDraw: preDraw ? true : undefined,
            isAura: undefined,
            ownerDir64: undefined,
            loopWaitMs: undefined,
            attachedDrawUnder: undefined,
            xOffset: xOffset !== 0 ? xOffset : undefined,
            subX: ux,
            subY: uy,
            worldX: unitDrawWorldX + xOffset,
            worldY: unitDrawWorldY + yOffset - effectiveAltitude,
            sortY: worldY,
            blendMode: overlayTransToBlendMode(rawTrans),
          }
          if (unitOverlays === null) unitOverlays = []
          unitOverlays.push(ovDrawable)
          overlayDrawables.push(ovDrawable)
          if (ovRow !== undefined ? ovRow.radius !== 0 : activeCastState.castOverlayToken !== undefined) {
            pushOverlayLight(
              lightEmitters,
              unit,
              `cast:${String(activeCastState.skillId)}:${String(activeCastState.startedAtMs)}`,
              castOverlayKey,
              shiftX,
              shiftY,
              ovRow,
            )
          }
        }
      }
    }

    const dir = unitFacingDir64(unit, effectiveTargetX, effectiveTargetY, ux, uy)
    if (unitOverlays !== null) {
      for (let oi = 0; oi < unitOverlays.length; oi += 1) {
        ;(unitOverlays[oi] as { ownerDir64?: number }).ownerDir64 = dir
      }
    }

    const isWarp = unit.kind === 'warp' || unit.kind === 'tile'
    const warpId = isWarp ? (unit.warpId ?? unit.classId) : unit.warpId
    const radiusX = isWarp ? (unit.radiusX ?? 28) : unit.radiusX
    const radiusY = isWarp ? (unit.radiusY ?? 20) : unit.radiusY
    const resolvedName = unit.name && unit.name.trim() !== '' ? unit.name : undefined
    const isFaded =
      Boolean(unit.isFaded ?? rawAny.isFaded) ||
      hasFadeState ||
      (resolveUnitStat(unitStats, 181) ?? 0) > 0 ||
      (unitOverlays !== null && hasOverlayTokenLower(unitOverlays, 'fade'))

    const isMonSubmerged =
      unit.kind === 'monster' &&
      !isCorpse &&
      isMonsterSubmergedMode113c(
        unit.classId,
        effectiveMode,
        activeCastState?.skillId ?? unit.lastSkillId ?? (rawAny.lastSkillId as number | undefined),
      )

    const baseAppearance: SorceressAppearanceSpec | undefined =
      unit.equipmentAppearance ??
      (unit.kind === 'monster' && !isCorpse
        ? unit.classId === 356
          ? ((unit.ownerId !== undefined ? playerAppearancesById?.get(unit.ownerId) : undefined) ??
            fallbackAmazonAppearance ??
            DEFAULT_AMAZON_APPEARANCE)
          : unit.classId === 357
            ? VALKYRIE_113C_APPEARANCE
            : undefined
        : undefined)
    let resolvedEquipmentAppearance: SorceressAppearanceSpec | undefined
    let resolvedAppearanceKey: string | undefined
    if (baseAppearance !== undefined) {
      const effAppearance = applyStateItemTransToAppearance(baseAppearance, statesIter)
      resolvedEquipmentAppearance = effAppearance
      resolvedAppearanceKey =
        effAppearance !== unit.equipmentAppearance
          ? appearanceKey(effAppearance)
          : (unit.appearanceKey ?? appearanceKey(effAppearance))
    } else {
      resolvedAppearanceKey = unit.appearanceKey
    }

    const unitDrawable: SceneUnitDrawable = {
      drawableKind: 'unit',
      unitKind: unit.kind,
      id: unit.id,
      unitId: unit.id,
      classId: unit.classId,
      token: resolveUnitToken(unit),
      code: unit.code ?? unit.itemCode,
      itemQuality: unit.itemQuality ?? unit.quality,
      goldAmount: unit.goldAmount,
      mode: effectiveMode,
      direction: dir,
      frame: unit.frame ?? (unit.kind === 'item' ? 0 : tick % 8),
      subX: ux,
      subY: uy,
      lightSubX,
      lightSubY,
      worldX: unitDrawWorldX,
      worldY: unitDrawWorldY,
      sortY: worldY,
      altitude: effectiveAltitude !== 0 ? effectiveAltitude : undefined,
      blendMode: isFaded ? 'trans50' : 'normal',
      lifePct: unit.lifePct ?? (unit.hpRatio !== undefined ? Math.round(unit.hpRatio * 128) : 100),
      name: resolvedName,
      nameZh: unit.nameZh,
      itemColor: unit.itemColor,
      isHovered: isMonSubmerged ? false : Boolean(unit.isHovered),
      isCorpse,
      tintColor:
        tintColor ??
        (!isCorpse && unit.kind === 'monster'
          ? unit.classId === 357
            ? VALKYRIE_TINT
            : unit.classId === 356
              ? DECOY_TINT
              : null
          : null),
      equipmentAppearance: resolvedEquipmentAppearance,
      appearanceKey: resolvedAppearanceKey,
      meshPaperdoll: unit.meshPaperdoll,
      overlays: unitOverlays ?? EMPTY_OVERLAYS,
      warpId,
      toLevelId: unit.toLevelId,
      radiusX,
      radiusY,
      ethereal: unit.ethereal,
      sockets: unit.sockets,
      itemCode: unit.itemCode,
      flippyFile: unit.flippyFile,
      invFile: unit.invFile,
      invtransform: unit.invtransform,
      castState: activeCastState,
      activeSeqMode: unit.activeSeqMode,
      lastSkillId: unit.lastSkillId,
      animMode,
      animStartedAtMs,
      animStepSpeed256,
      animEffRate,
      velocityPercent,
      compVariants: unit.kind === 'monster' ? unit.compVariants : undefined,
      isLocalPlayer: unit.isLocalPlayer,
      portalOwnerName: unit.portalOwnerName,
      portalAreaId: unit.portalAreaId,
      isPartyMember: unit.isPartyMember,
      isHostile: unit.isHostile,
      corpseOwnerId: unit.corpseOwnerId,
      hitBox: unit.hitBox,
      isSel: isMonSubmerged ? false : unit.isSel,
      noSel: isMonSubmerged ? true : unit.noSel,
      corpseSel: unit.corpseSel,
      paletteRow: activePaletteRow,
      sync: unit.sync,
      isNpc: unit.isNpc,
      wantsInteract: hasWantsInteract ? true : undefined,
      interactType: unit.interactType,
      shrineType: unit.shrineType,
      flags: unit.flags,
      isChampion: unit.isChampion,
      isUnique: unit.isUnique,
      isSuperUnique: unit.isSuperUnique,
      superUniqueId: unit.superUniqueId,
      ownerType: unit.ownerType,
      ownerId: unit.ownerId,
      overheadText: unit.overheadText,
      overheadColor: unit.overheadColor,
      isFaded: isFaded ? true : undefined,
      hasInvisState: hasInvisState ? true : undefined,
      states: statesIter,
    }
    if (isCorpse && Boolean(unit.corpseSuppressed ?? rawAny.corpseSuppressed)) {
      continue
    }
    // 1.13c States.txt hide=1 corpse states (#1 freeze, #99 redeemed, #104 corpse_nodraw,
    // #107 shatter, #154 recycled, #173 corpseexp, #184 uberminion): consumed/shattered corpses are not drawn.
    if (isCorpse && statesNonEmpty && statesIterHasAny(statesIter, CORPSE_HIDE_STATES_113C)) {
      continue
    }
    if (unitOverlays !== null && isUnitDrawUnder113c(unitDrawable)) {
      for (let oi = 0; oi < unitOverlays.length; oi += 1) {
        ;(unitOverlays[oi] as { attachedDrawUnder?: boolean }).attachedDrawUnder = true
      }
    }
    unitDrawables.push(unitDrawable)
  }

  // D2Client.dll 0x6FB3B27D -> 0x6FB4F270 (Pass 2.5 draw-under [cell+0x10]) BEFORE
  // 0x6FB3B283 -> 0x6FB4EE90 (Pass 3 standing units & walls [cell+0x14]/[cell+0x18]):
  // Partition globally into draw-under vs standing passes; within each pass, sort strictly by
  // `(cellDepth, sortY)` first and break equal-sortY ties by `overlayOrder` (`preDraw=0`, `unit=1`, `postDraw=2`).
  const sortedDrawables = partitionAndSortSceneDrawables(
    unitDrawables,
    missileDrawables,
    overlayDrawables,
  )

  return {
    unitDrawables,
    missileDrawables,
    overlayDrawables,
    sortedDrawables,
    pointLights,
    lightEmitters,
  }
}
