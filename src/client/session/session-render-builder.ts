/**
 * Session Frame Tick, Scene Snapshot Adapter, & Renderable Entity List Builder
 * (`src/client/session/session-render-builder.ts`).
 *
 * Extracted from `src/client/session/online-session.ts` (Phase 3 — Step 3.5, Refs #985).
 * Strict import boundary: imports only from `src/netproto/index.ts` (never `bncs/mcp/d2gs/crypto`).
 */

import { unitTypeToId, type UnitType } from '../../netproto/index.ts'
import { resolveGroundItemMetadata } from '../../common/items/ground-items.ts'
import {
  DEFAULT_AMAZON_APPEARANCE,
  VALKYRIE_113C_APPEARANCE,
  appearanceKey,
  resolveCharacterAppearance,
  resolveEquipmentSlotsToAppearanceInput,
} from '../../common/units/char-appearance.ts'
import { resolveMeshPaperdollKeyFromSlots } from '../../common/units/mesh-skin-paperdoll.ts'
import { isMonsterSubmergedMode113c } from '../../common/units/monai-113c.ts'
import { resolveLevelAmbient } from '../../common/world/ambient-light.ts'
import { levelDisplayName } from '../../common/world/level-names-zh.ts'
import {
  resolveLevelWarpName,
  resolveLvlWarpBoundsStrict113c,
} from '../../common/world/level-warps-meta.ts'
import { CANONICAL_LEVEL_LIGHTING } from '../../common/world/levels-meta.ts'
import {
  getNpcPlaceholderHcIdx,
  isObjectSelectableInMode,
  resolveObjectDisplayName,
} from '../../common/world/objects-meta.ts'
import { periodOfDayToSoundEnvironTod113c } from '../audio/sound-environ-113c.ts'
import { getActForArea } from '../automap/automap-view.ts'
import type { LevelView } from '../map/level-view.ts'
import type { RemoteEntityMotionState } from '../motion/interpolate.ts'
import type { HudManager } from '../ui/hud-manager.ts'
import type { ClientSceneWorldAdapter } from '../view/scene-source.ts'
import type { RenderableUnitInput } from '../view/unit-drawables.ts'
import { computePanelCameraShift, panelDockWidth } from '../view/viewport-profile.ts'
import type { ClientUnit } from '../world/client-unit.ts'
import { resolveTraj3dRenderOffset113c } from '../world/quest-fx-horadric-113c.ts'
import { easeObjectLight, objectLightRenderInput } from '../world/object-light.ts'
import { DEN_OF_EVIL_LEVEL_ID } from '../world/quest-fx-light.ts'
import type { SelfAppearanceCacheEntry, SessionRenderBuilderHost } from './session-context.ts'

export type { SelfAppearanceCacheEntry, SessionRenderBuilderHost }

const EMPTY_STATES: readonly number[] = Object.freeze([])
const EMPTY_TRAJ_OFFSET = { screenX: 0, screenY: 0 } as const

function snapshotUnitStates(states: { readonly size?: number; list(): Iterable<number> }): readonly number[] {
  if (states.size === 0) return EMPTY_STATES
  const listed = states.list()
  if (Array.isArray(listed)) return listed.length === 0 ? EMPTY_STATES : listed
  const arr = Array.from(listed)
  return arr.length === 0 ? EMPTY_STATES : arr
}

interface RemoteAppearanceCacheEntry {
  recalcSeq: number
  containersRevision: number
  slotsRef: unknown
  classId: number
  hasHolyShield: boolean
  appearance: ReturnType<typeof resolveCharacterAppearance>
  key: string
  meshPaperdoll: string | undefined
}

const remoteAppearanceCaches = new WeakMap<object, Map<number, RemoteAppearanceCacheEntry>>()

interface CachedSceneSnapshotEntry {
  frameCount: number
  eventRevision: number
  unitsRef: unknown
  unitsSize: number
  selfId: number
  areaId: number
  selfX: number
  selfY: number
  selfLife: number
  selfMaxLife: number
  selfMode: number | undefined
  selfDirection: number | undefined
  selfCastState: unknown
  selfWeaponSet: 0 | 1
  selfDead: boolean
  selfStatsRev: number
  selfOverlaysLen: number
  selfOverheadText: string | undefined
  containersRev: number
  remoteEquipSeq: number
  hoveredUnit: unknown
  leftPanelOpen: boolean
  rightPanelOpen: boolean
  panelShiftX: number
  levelView: LevelView | null
  neighbours: readonly LevelView[]
  predX: number
  predY: number
  predMoving: boolean
  predRunning: boolean
  predDir64: number
  shakeX: number
  shakeY: number
  gameExiting: boolean
  hudMaxHp: number
  tileAtlas: unknown
  lightRadiusBonus: number
  lightColor: number
  snapshot: ClientSceneWorldAdapter
}

const sceneSnapshotCaches = new WeakMap<object, CachedSceneSnapshotEntry>()

interface PendingTradeStateLike {
  readonly active?: boolean | undefined
  readonly pendingModal?: string | null | undefined
}

/**
 * `D2Client.dll 0x6FB728D3..0x6FB72CE0` (`SetUIState` camera shift switch):
 * - Pending unaccepted trade modal does NOT shift camera.
 * - UI `0x18` (`msg` message log) -> case 6: NO border/camera shift.
 * - UI `0x0E` (`imbue`/`add_sockets`/`personalize`/`orifice` use-item anvil) -> case 5 (`0x6FB72C5F`):
 *   `borderType = 1` (right-panel shift `-W/4` ONLY, not balanced `0`).
 */
const PANEL_SHIFT_FLAGS = Object.freeze([
  Object.freeze({ leftPanelOpen: false, rightPanelOpen: false }), Object.freeze({ leftPanelOpen: false, rightPanelOpen: true }),
  Object.freeze({ leftPanelOpen: true, rightPanelOpen: false }), Object.freeze({ leftPanelOpen: true, rightPanelOpen: true }),
])
export function resolvePanelCameraShiftFlags113c(hudManager: HudManager | null | undefined): { readonly leftPanelOpen: boolean; readonly rightPanelOpen: boolean } {
  if (!hudManager) return PANEL_SHIFT_FLAGS[0]!
  const tradeState: PendingTradeStateLike | null | undefined = hudManager.trade ?? hudManager.worldPanels?.trade
  const lp = hudManager.leftPanel
  const isPendingTradeOnly = lp === 'trade' && !tradeState?.active && (tradeState?.pendingModal === 'wait' || tradeState?.pendingModal === 'request')
  const isUseItemAnvil = lp === 'imbue' || lp === 'add_sockets' || lp === 'personalize' || lp === 'orifice'
  const leftPanelOpen = lp !== 'none' && !isPendingTradeOnly && lp !== 'msg' && !isUseItemAnvil
  const rightPanelOpen = hudManager.rightPanel !== 'none' || isUseItemAnvil
  return PANEL_SHIFT_FLAGS[(leftPanelOpen ? 2 : 0) | (rightPanelOpen ? 1 : 0)]!
}

export function buildSceneSnapshot(host: SessionRenderBuilderHost): ClientSceneWorldAdapter {
  // #539: the scene is anchored only on server-provided state (0x03 LoadAct area + 0x07
  // revealed rooms + server player position). No `|| 1` Rogue Encampment default and no
  // "last LevelView MapService happened to build" (AutomapView builds neighbouring levels
  // such as Blood Moor as a side effect of 0x07). The rendered level is the one whose DRLG
  // canvas contains the player's world sub-tile (1.13c: unit → pRoom → pLevel); until such a
  // level exists the scene reports not-ready.
  // #549: resolving the active levelView also keeps `world.areaId` and `automapView` in lockstep.
  const pred = host.predictor
  let predX: number
  let predY: number
  let predMoving: boolean
  let predRunning: boolean
  let predDir64: number
  if (typeof pred.x === 'number') {
    predX = pred.x
    predY = pred.y
    predMoving = pred.isMoving
    predRunning = pred.isRunning
    predDir64 = pred.dir64
  } else {
    const predSnap = pred.getSnapshot()
    predX = predSnap.x
    predY = predSnap.y
    predMoving = predSnap.moving
    predRunning = predSnap.running
    predDir64 = predSnap.dir64
  }
  const playerSubX = predX !== 0 || predY !== 0 ? predX : host.world.self.x
  const playerSubY = predX !== 0 || predY !== 0 ? predY : host.world.self.y
  const levelView = host.syncActiveAreaFromPlayerPosition({ emitHudSync: true })
  const neighbourLevelViews = host.resolveNeighbourLevelViews(levelView)
  const levelId = levelView?.areaId ?? (host.world.areaId > 0 ? host.world.areaId : 0)
  const actId = levelId > 0 ? getActForArea(levelId) : undefined
  const { leftPanelOpen, rightPanelOpen } = resolvePanelCameraShiftFlags113c(host.hudManager)
  const profile = host.hudManager.viewportProfile ?? host.camera.viewportProfile
  const panelShiftX = computePanelCameraShift(
    leftPanelOpen,
    rightPanelOpen,
    panelDockWidth(profile),
  )
  host.camera.setPanelShiftX?.(panelShiftX)
  host.camera.setShakeOffset?.(host.world.screenShake.offsetX, host.world.screenShake.offsetY)
  const world = host.world
  const snappedUnitKeys = world.getSmoothingSnapsForTick(world.frameCount)
  const hasSnaps = snappedUnitKeys !== undefined && snappedUnitKeys.size > 0
  const eventRevision = (world as { readonly eventRevision?: number }).eventRevision
  const tileAtlas = host.mapService?.getTileAtlas() ?? null
  const gameExiting = Boolean(world.questLog.diabloQuestEventFlag || host.hudManager.disconnecting)
  const lightRadiusBonus = world.resolvePlayerLightRadiusBonus()
  const lightColor = world.resolvePlayerLightColor()
  const hoveredUnit = host.commandMapper.currentHoveredUnit
  const selfUnit = world.selfId !== 0 ? world.getUnit('player', world.selfId) : undefined
  const selfDead = Boolean(world.isSelfDead || world.isDead)
  const shakeX = world.screenShake.offsetX
  const shakeY = world.screenShake.offsetY
  const containersRev = world.containers.revision ?? Number.NaN
  const remoteEquipSeq = world.remoteEquipmentRecalcSeq
  const selfStatsRev = (selfUnit?.stats ?? world.self.stats).revision
  const selfOverlaysLen = selfUnit ? selfUnit.overlays.length : 0
  const selfOverheadText = selfUnit?.overheadText
  const cached = eventRevision !== undefined ? sceneSnapshotCaches.get(world) : undefined
  if (
    !hasSnaps &&
    cached !== undefined &&
    cached.frameCount === world.frameCount &&
    cached.eventRevision === eventRevision &&
    cached.unitsRef === world.units &&
    cached.unitsSize === world.units.size &&
    cached.selfId === world.selfId &&
    cached.areaId === world.areaId &&
    cached.selfX === world.self.x &&
    cached.selfY === world.self.y &&
    cached.selfLife === world.self.life &&
    cached.selfMaxLife === world.self.maxLife &&
    cached.selfMode === selfUnit?.mode &&
    cached.selfDirection === selfUnit?.direction &&
    cached.selfCastState === (selfUnit?.castState ?? world.self.castState) &&
    cached.selfWeaponSet === world.self.weaponSet &&
    cached.selfDead === selfDead &&
    cached.selfStatsRev === selfStatsRev &&
    cached.selfOverlaysLen === selfOverlaysLen &&
    cached.selfOverheadText === selfOverheadText &&
    cached.containersRev === containersRev &&
    cached.remoteEquipSeq === remoteEquipSeq &&
    cached.hoveredUnit === hoveredUnit &&
    cached.leftPanelOpen === leftPanelOpen &&
    cached.rightPanelOpen === rightPanelOpen &&
    cached.panelShiftX === panelShiftX &&
    cached.levelView === levelView &&
    cached.neighbours.length === neighbourLevelViews.length &&
    cached.neighbours.every((nv, idx) => nv === neighbourLevelViews[idx]) &&
    cached.predX === predX &&
    cached.predY === predY &&
    cached.predMoving === predMoving &&
    cached.predRunning === predRunning &&
    cached.predDir64 === predDir64 &&
    cached.shakeX === shakeX &&
    cached.shakeY === shakeY &&
    cached.gameExiting === gameExiting &&
    cached.hudMaxHp === host.hudManager.maxHp &&
    cached.tileAtlas === tileAtlas &&
    cached.lightRadiusBonus === lightRadiusBonus &&
    cached.lightColor === lightColor
  ) {
    return cached.snapshot
  }
  const snapshot: ClientSceneWorldAdapter = {
    tick: world.frameCount,
    ...(hasSnaps ? { snappedUnitKeys: new Set(snappedUnitKeys) } : {}),
    ...(levelId > 0 && actId !== undefined ? { actId, levelId } : {}),
    playerSubX,
    playerSubY,
    ...(world.selfId !== 0 ? { playerUnitId: world.selfId } : {}),
    playerLightRadiusBonus: lightRadiusBonus,
    playerLightColor: lightColor,
    ambient:
      levelView && levelView.areaId > 0
        ? host.resolveSceneAmbient(levelView, playerSubX, playerSubY)
        : null,
    units: host.buildRenderableUnits(),
    levelView,
    neighbourLevelViews,
    tileAtlas,
    // Half-screen panel state drives the 1.13c panel camera shift (player
    // centered in the visible half); without these the scene reports no
    // panels and the camera never pans (user-reported vs vanilla).
    leftPanelOpen,
    rightPanelOpen,
    panelShiftX,
    shakeOffsetX: shakeX,
    shakeOffsetY: shakeY,
    ...(gameExiting ? { gameExiting: true } : {}),
  }
  if (eventRevision !== undefined && !hasSnaps) {
    if (cached !== undefined) {
      cached.frameCount = world.frameCount
      cached.eventRevision = eventRevision
      cached.unitsRef = world.units
      cached.unitsSize = world.units.size
      cached.selfId = world.selfId
      cached.areaId = world.areaId
      cached.selfX = world.self.x
      cached.selfY = world.self.y
      cached.selfLife = world.self.life
      cached.selfMaxLife = world.self.maxLife
      cached.selfMode = selfUnit?.mode
      cached.selfDirection = selfUnit?.direction
      cached.selfCastState = selfUnit?.castState ?? world.self.castState
      cached.selfWeaponSet = world.self.weaponSet
      cached.selfDead = selfDead
      cached.selfStatsRev = selfStatsRev
      cached.selfOverlaysLen = selfOverlaysLen
      cached.selfOverheadText = selfOverheadText
      cached.containersRev = containersRev
      cached.remoteEquipSeq = remoteEquipSeq
      cached.hoveredUnit = hoveredUnit
      cached.leftPanelOpen = leftPanelOpen
      cached.rightPanelOpen = rightPanelOpen
      cached.panelShiftX = panelShiftX
      cached.levelView = levelView
      cached.neighbours = neighbourLevelViews
      cached.predX = predX
      cached.predY = predY
      cached.predMoving = predMoving
      cached.predRunning = predRunning
      cached.predDir64 = predDir64
      cached.shakeX = shakeX
      cached.shakeY = shakeY
      cached.gameExiting = gameExiting
      cached.hudMaxHp = host.hudManager.maxHp
      cached.tileAtlas = tileAtlas
      cached.lightRadiusBonus = lightRadiusBonus
      cached.lightColor = lightColor
      cached.snapshot = snapshot
    } else {
      sceneSnapshotCaches.set(world, {
        frameCount: world.frameCount,
        eventRevision,
        unitsRef: world.units,
        unitsSize: world.units.size,
        selfId: world.selfId,
        areaId: world.areaId,
        selfX: world.self.x,
        selfY: world.self.y,
        selfLife: world.self.life,
        selfMaxLife: world.self.maxLife,
        selfMode: selfUnit?.mode,
        selfDirection: selfUnit?.direction,
        selfCastState: selfUnit?.castState ?? world.self.castState,
        selfWeaponSet: world.self.weaponSet,
        selfDead,
        selfStatsRev,
        selfOverlaysLen,
        selfOverheadText,
        containersRev,
        remoteEquipSeq,
        hoveredUnit,
        leftPanelOpen,
        rightPanelOpen,
        panelShiftX,
        levelView,
        neighbours: neighbourLevelViews,
        predX,
        predY,
        predMoving,
        predRunning,
        predDir64,
        shakeX,
        shakeY,
        gameExiting,
        hudMaxHp: host.hudManager.maxHp,
        tileAtlas,
        lightRadiusBonus,
        lightColor,
        snapshot,
      })
    }
  }
  return snapshot
}

/**
 * Step the session by `dtMs` milliseconds:
 * - Flushes rate-limited movement commands in `CommandMapper`
 * - Steps `LocalMovementPredictor` and `Camera`
 * - Steps `ClientWorld` (including `NpcMotion` at 25 Hz)
 * - Steps `RemoteEntityInterpolator` for non-monster remote entities
 */
export function tickSessionFrame(
  host: SessionRenderBuilderHost,
  dtMs = 40,
  nowMs = performance.now(),
): void {
  if (!Number.isFinite(dtMs)) {
    throw new RangeError(`dtMs must be a finite number, got ${String(dtMs)}`)
  }
  if (!Number.isFinite(nowMs)) {
    throw new RangeError(`nowMs must be a finite number, got ${String(nowMs)}`)
  }
  const safeDt = Math.max(0, dtMs)
  const clampedDt = Math.min(200, safeDt)
  if (host.worldPaused === true) {
    // Authoritative room pause (`ctrl_pause`): keep HUD, chat, and side-panel camera alignment
    // responsive while freezing world frameCount, entity animation ticks, movement prediction,
    // remote entity interpolation, missiles, overlays, and weather stepping.
    host.hudModel?.tick?.(nowMs)
    host.world.expireChatAndOverhead(nowMs)
    const tickProfile = host.hudManager?.viewportProfile ?? host.camera?.viewportProfile
    if (tickProfile) {
      const shiftFlags = resolvePanelCameraShiftFlags113c(host.hudManager)
      host.camera.setPanelShiftX?.(
        computePanelCameraShift(
          shiftFlags.leftPanelOpen,
          shiftFlags.rightPanelOpen,
          panelDockWidth(tickProfile),
        ),
      )
    }
    return
  }
  host.tickCounter++
  host.hudModel?.tick?.(nowMs)
  host.commandMapper.tick(nowMs)
  host.commandMapper.assists.tick(nowMs)

  const selfUnit = host.world.getUnit('player', host.world.selfId || 1)
  if (selfUnit) {
    const pred = host.predictor
    const curMoving = typeof pred.x === 'number' ? pred.isMoving : pred.getSnapshot().moving
    const curTargetDir64 = typeof pred.x === 'number' ? pred.targetDir64 : pred.getSnapshot().targetDir64
    if (selfUnit.castState && curMoving) {
      host.predictor.stop()
    }
    if (
      (!curMoving || selfUnit.castState) &&
      selfUnit.targetDirection !== curTargetDir64
    ) {
      host.predictor.setTargetDirection(
        selfUnit.targetDirection,
        selfUnit.castState?.skillId === 151,
      )
    }
  }

  const activeCastSkillId = selfUnit?.castState?.skillId
  const isMovementSkillCast =
    (activeCastSkillId === 107 && !selfUnit?.castState?.chargeInPlaceAttack) ||
    activeCastSkillId === 132 ||
    activeCastSkillId === 143 ||
    activeCastSkillId === 151

  const selfState = host.world.self
  if (
    selfState.maxStamina > 0 ||
    selfState.stats?.has(10) ||
    selfState.stats?.has(11)
  ) {
    host.predictor.setStaminaExhausted(selfState.stamina <= 0)
  }
  // #1336: FRW / skill velocity / armor penalty / slow, mirrored from the authoritative
  // stats and equipment before the predictor advances, so both sides use one velocity.
  host.predictor.setVelocityModifiers(host.world.getSelfMoveVelocityModifiers())

  const predSnap = host.predictor.update(clampedDt)
  const tickProfile = host.hudManager?.viewportProfile ?? host.camera?.viewportProfile
  if (tickProfile) {
    host.world.viewportWidth = tickProfile.width
    host.world.viewportHeight = tickProfile.height
    const shiftFlags = resolvePanelCameraShiftFlags113c(host.hudManager)
    host.camera.setPanelShiftX?.(
      computePanelCameraShift(
        shiftFlags.leftPanelOpen,
        shiftFlags.rightPanelOpen,
        panelDockWidth(tickProfile),
      ),
    )
  }
  if (!isMovementSkillCast && (predSnap.x !== 0 || predSnap.y !== 0)) {
    host.camera.update(predSnap.x, predSnap.y)
    if (selfUnit) {
      selfUnit.x = predSnap.x
      selfUnit.y = predSnap.y
    }
    host.world.self.x = predSnap.x
    host.world.self.y = predSnap.y
  }
  if (selfUnit) {
    if (activeCastSkillId !== 151) {
      selfUnit.syncTurnState(predSnap.dir64, predSnap.targetDir64, predSnap.stepDir)
    }
    if (!selfUnit.dead && !selfUnit.castState) {
      const selfInTown = host.isSubTileInTown(predSnap.x, predSnap.y)
      if (predSnap.moving) {
        selfUnit.moveMode = predSnap.running && !selfInTown ? 'run' : 'walk'
        selfUnit.mode = predSnap.running && !selfInTown ? 3 : selfInTown ? 6 : 2
        host.world.self.moving = true
        host.world.self.mode = selfUnit.mode
      } else if (host.world.self.moving || selfUnit.mode === 2 || selfUnit.mode === 3 || selfUnit.mode === 6) {
        const neutralMode = selfInTown ? 5 : 1
        selfUnit.mode = neutralMode
        host.world.self.moving = false
        host.world.self.mode = neutralMode
      }
    }
  }

  const stepRemoteUnit = (unit: ClientUnit): void => {
    if (unit.dead) return
    if (
      unit.unitType === 'player' &&
      (host.world.selfId === 0 || unit.id === (host.world.selfId || 1))
    ) {
      return
    }
    const uTypeId = unitTypeToId(unit.unitType)
    const state = host.interpolator.getEntityState(uTypeId, unit.id)

    if (unit.targetUnit && unit.moveMode !== 'stop' && !unit.dead && !unit.castState) {
      const targetPos = host.resolveTargetUnitWorldPos(
        unit.targetUnit.unitType,
        unit.targetUnit.id,
      )
      if (targetPos) {
        const goalX = targetPos.x
        const goalY = targetPos.y
        if (
          !state ||
          !state.moving ||
          Math.hypot(goalX - state.targetX, goalY - state.targetY) > 0.05
        ) {
          const resolvedVelPct =
            unit.velocityPercent ??
            (uTypeId === 0
              ? host.world.resolvePlayerAnimSpeed(unit.mode, unit.id).velocityPercent
              : undefined)
          host.interpolator.startMove({
            unitType: uTypeId,
            unitId: unit.id,
            classId: unit.classId,
            targetX: goalX,
            targetY: goalY,
            running: unit.moveMode === 'run',
            ...(resolvedVelPct !== undefined
              ? { velocityPercent: resolvedVelPct }
              : {}),
            ...(unit.pathType !== undefined ? { pathType: unit.pathType } : {}),
          })
          unit.targetX = goalX
          unit.targetY = goalY
          unit.moving = true
        }
      }
    }

    if (state) {
      if (!state.moving && unit.targetDirection !== state.targetDir64) {
        host.interpolator.setEntityTargetDirection(uTypeId, unit.id, unit.targetDirection, false)
      }
    } else {
      unit.advanceTurn(clampedDt)
    }
  }
  const playersForStep = host.world.units.playerUnits()
  for (let i = 0; i < playersForStep.length; i += 1) stepRemoteUnit(playersForStep[i]!)
  const objectsForStep = host.world.units.objectUnits()
  for (let i = 0; i < objectsForStep.length; i += 1) stepRemoteUnit(objectsForStep[i]!)

  host.world.tick(clampedDt, nowMs)
  if (isMovementSkillCast && selfUnit) {
    if (typeof (host.predictor as { resetTo?: (x: number, y: number) => void }).resetTo === 'function') {
      ;(host.predictor as { resetTo: (x: number, y: number) => void }).resetTo(selfUnit.x, selfUnit.y)
    } else if (typeof host.predictor.setPosition === 'function') {
      host.predictor.setPosition(selfUnit.x, selfUnit.y)
    }
    host.predictor.setTargetDirection(selfUnit.direction, true)
    host.camera.update(selfUnit.x, selfUnit.y)
  }
  host.drainWorldSoundRequests()

  if (host.interpolator.size > 0) {
    const hasCollisionConstraint =
      host.levelView !== undefined ||
      host.world.getRevealedAreaIds().length > 0 ||
      Boolean(host.mapService) ||
      Boolean(host.automapView.getLevelView()) ||
      host.world.hasExplicitBlockedSubTiles()
    host.interpolator.update(
      clampedDt,
      hasCollisionConstraint ? (x, y) => host.world.isSubTileBlocked(x, y) : () => false,
    )
    const syncInterpolatedState = (state: RemoteEntityMotionState): void => {
      if (state.dead || state.unitType === 1) return
      const unit = host.world.getUnit(state.unitType as UnitType, state.unitId)
      if (unit && !unit.dead) {
        unit.x = state.x
        unit.y = state.y
        unit.moving = state.moving
        if (unit.castState?.skillId !== 151) {
          unit.syncTurnState(state.dir64, state.targetDir64, state.stepDir)
        }
        if (unit.unitType === 'player' && unit.id !== host.world.selfId) {
          const unitInTown = host.isSubTileInTown(state.x, state.y)
          if (state.moving && unit.moveMode !== 'stop') {
            if (unit.moveMode === 'knockback') {
              unit.mode = 19
            } else if (state.running || unit.mode === 3) {
              unit.mode = 3
            } else if (unit.mode === 2 || unit.mode === 6 || unit.mode === 1 || unit.mode === 5) {
              unit.mode = unitInTown ? 6 : 2
            }
          } else if (
            unit.mode === 2 ||
            unit.mode === 3 ||
            unit.mode === 6 ||
            unit.mode === 19 ||
            unit.mode === 1 ||
            unit.mode === 5
          ) {
            unit.mode = unitInTown ? 5 : 1
            unit.moveMode = 'stop'
          }
        }
      }
    }
    if (typeof host.interpolator.forEachState === 'function') {
      host.interpolator.forEachState(syncInterpolatedState)
    } else {
      for (const state of host.interpolator.getAllStates()) {
        syncInterpolatedState(state)
      }
    }
  }
  if (host.world.pendingMeleeAttack !== null) {
    host.commandMapper.checkPendingMeleeChaseArrival(nowMs)
  }
  const activeView = host.syncActiveAreaFromPlayerPosition({ emitHudSync: true })
  if (host.clientActLoaded) {
    // 25 Hz frame 0x6faf4a80: the unit update (0x6faf4a93 → 0x6fb58110) runs the ClientFn 14
    // polls, then #10135 UpdatePeriodOfDay(gpAct, GetRoom(player)) (0x6faf4afe) and, when the
    // period changed, the EnvEffect refresh 0x6fb56680.
    const env = host.environmentValue
    const objects = host.world.units.objectUnits()
    host.envEffects.poll(objects, env.period, nowMs)
    // Quest-FX tick 0x6fb03720 (@0x6faf4ab1), between the unit update and #10135: the fade samples the
    // player room's base light before this frame's period update.
    host.questFx.tick(
      activeView && activeView.areaId > 0
        ? { levelId: activeView.areaId, base: resolveLevelAmbient(activeView.areaId, env) }
        : null,
      () => {
        // 0x6fb0374c -> 0x6fb036f0: walk all loaded Den of Evil rooms and spawn denofevillight (287).
        const denView =
          host.mapService?.getLoadedLevelView?.(DEN_OF_EVIL_LEVEL_ID) ??
          host.mapService?.peekLevelView?.(DEN_OF_EVIL_LEVEL_ID, 'all') ??
          null
        if (!denView) return
        const hasServerReveals = host.world.revealedRooms.size > 0
        for (const room of denView.rooms) {
          const isRevealed = hasServerReveals
            ? host.world.revealedRooms.has(
                `${DEN_OF_EVIL_LEVEL_ID}:${room.tileX}:${room.tileY}`,
              )
            : room.revealed
          if (!isRevealed) continue
          host.questFx.markDenRoom(room.tileX, room.tileY)
          host.world.spawnDenOfEvilLightsInRoom(
            room.worldSubX,
            room.worldSubY,
            room.subW,
            room.subH,
          )
        }
      },
    )
    if (env.updatePeriodOfDay(activeView?.areaId ?? 0)) {
      host.envEffects.refresh(objects, env.period, nowMs)
    }
    if (!host.hudManager?.tradeHallMode) {
      host.audioRuntime.setTimeOfDay(periodOfDayToSoundEnvironTod113c(env.cycleIndex))
      // D2Client.dll 0x6FB30450 (`Weather_IsRainingForAudio`) + 0x6FAFF770 (`GetRainIntensity`):
      // if gbSnow (`host.weather.sim.snow`) is non-zero, rain audio is silenced (volume 0, rainId = 0).
      const isSnowing = Boolean(host.weather.sim.snow)
      host.audioRuntime.setSnowing?.(isSnowing)
      const rainTargetVol = isSnowing
        ? 0
        : Math.max(0, Math.min(255, Math.trunc(host.weather.sim.intensity * 255)))
      host.audioRuntime.setRaining(rainTargetVol > 0, rainTargetVol)
    }
  }
  host.enforceActiveInteractionRange113c()
  if (host.world.npcInteraction.npcId !== null) {
    host.hudModel.syncFromWorld()
  }
}

/**
 * Build `RenderableUnitInput[]` from `ClientWorld` + `LocalMovementPredictor` + `RemoteEntityInterpolator`.
 */
export function buildRenderableUnits(
  host: SessionRenderBuilderHost,
  nowMs?: number,
): RenderableUnitInput[] {
  if (nowMs !== undefined) {
    host.world.expireCastStates(nowMs)
    host.world.expireChatAndOverhead(nowMs)
    host.drainWorldSoundRequests()
  }
  // 0x6fb3b1ac..0x6fb3b1be: the world draw builds the light grid, whose LightUpdate 0x6fb59b50 eases every light, only
  // when at least one new 25 Hz game frame elapsed; the scene builds its units once per rendered frame.
  if (host.world.frameCount > host.lastObjectLightBuildFrame) {
    host.lastObjectLightBuildFrame = host.world.frameCount
    const lightedObjects = host.world.units.lightedObjectUnits()
    if (lightedObjects.size > 0) {
      for (const unit of lightedObjects) {
        if (unit.objectLight !== null) easeObjectLight(unit.objectLight)
      }
    }
  }
  const out: RenderableUnitInput[] = []
  const pred = host.predictor
  let predX: number
  let predY: number
  let predMoving: boolean
  let predRunning: boolean
  let predDir64: number
  if (typeof pred.x === 'number') {
    predX = pred.x
    predY = pred.y
    predMoving = pred.isMoving
    predRunning = pred.isRunning
    predDir64 = pred.dir64
  } else {
    const predSnap = pred.getSnapshot()
    predX = predSnap.x
    predY = predSnap.y
    predMoving = predSnap.moving
    predRunning = predSnap.running
    predDir64 = predSnap.dir64
  }
  const selfX = predX !== 0 || predY !== 0 ? predX : host.world.self.x
  const selfY = predX !== 0 || predY !== 0 ? predY : host.world.self.y

  // Self is not renderable until the server has assigned both its unit id (0x59) and class.
  const selfClass = host.world.self.charClass
  let selfEquipmentAppearance: ReturnType<typeof resolveCharacterAppearance> | undefined
  if (host.world.selfId !== 0 && selfClass !== null) {
    const selfUnit = host.world.getUnit('player', host.world.selfId)
    const isSelfDead = host.world.isSelfDead || host.world.isDead
    const selfCastState = !isSelfDead ? (selfUnit?.castState ?? host.world.self.castState) : undefined
    const selfInTown = host.isSubTileInTown(selfX, selfY)
    const neutralMode = selfInTown ? 5 : 1
    const walkMode = selfInTown ? 6 : 2
    const unitExplicitMode =
      selfUnit?.mode !== undefined &&
      selfUnit.mode !== 0 &&
      selfUnit.mode !== 1 &&
      selfUnit.mode !== 2 &&
      selfUnit.mode !== 3 &&
      selfUnit.mode !== 5 &&
      selfUnit.mode !== 6 &&
      selfUnit.mode !== 17
        ? selfUnit.mode
        : undefined
    const selfMode = isSelfDead
      ? (selfUnit?.mode === 0 ? 0 : 17)
      : selfCastState
        ? selfCastState.mode || 10
        : predMoving
          ? predRunning
            ? 3
            : walkMode
          : (unitExplicitMode ?? neutralMode)
    if (selfUnit !== undefined && !selfCastState) {
      selfUnit.mode = selfMode
    }
    const selfDirection =
      selfCastState && selfUnit !== undefined ? selfUnit.direction : predDir64
    const selfAnimStartedAtMs = selfCastState?.startedAtMs ?? selfUnit?.modeStartedAtMs
    const selfAnimStepSpeed256 = selfCastState?.stepSpeed256 ?? selfUnit?.animStepSpeed256
    const selfAnimEffRate = selfCastState?.effRate ?? selfUnit?.animEffRate
    const selfVelocityPercent = selfUnit?.velocityPercent
    const selfWeaponSet = host.world.self.weaponSet
    const selfHelm = host.world.containers.equipmentBySlot.get(1)
    const selfArmor = host.world.containers.equipmentBySlot.get(3)
    const slot4 = host.world.containers.equipmentBySlot.get(4)
    const slot5 = host.world.containers.equipmentBySlot.get(5)
    const slot11 = host.world.containers.equipmentBySlot.get(11)
    const slot12 = host.world.containers.equipmentBySlot.get(12)
    const useSwapSlots =
      selfWeaponSet === 1 &&
      slot4 === undefined &&
      slot5 === undefined &&
      (slot11 !== undefined || slot12 !== undefined)
    const selfWeapon1 = useSwapSlots ? slot11 : slot4
    const selfWeapon2 = useSwapSlots ? slot12 : slot5
    const worldSelfStates = host.world.self.states
    const selfStates = !selfUnit
      ? (worldSelfStates.size > 0 ? Array.from(worldSelfStates) : undefined)
      : (selfUnit.hasStates === false ? 0 : selfUnit.states.size) === 0
        ? (worldSelfStates.size === 0 ? EMPTY_STATES : Array.from(worldSelfStates))
        : worldSelfStates.size === 0 ? snapshotUnitStates(selfUnit.states) : Array.from(new Set([...selfUnit.states.list(), ...worldSelfStates]))
    const hasHolyShield = Boolean(selfStates?.includes(101))
    const containersRevision = host.world.containers.revision ?? Number.NaN
    const cachedAppearance = host.selfAppearanceCache
    const appearanceCacheHit =
      cachedAppearance !== null &&
      cachedAppearance.revision === containersRevision &&
      cachedAppearance.weaponSet === selfWeaponSet &&
      cachedAppearance.helm === selfHelm &&
      cachedAppearance.armor === selfArmor &&
      cachedAppearance.weapon1 === selfWeapon1 &&
      cachedAppearance.weapon2 === selfWeapon2 &&
      cachedAppearance.hasHolyShield === hasHolyShield
    selfEquipmentAppearance = appearanceCacheHit ? cachedAppearance!.appearance : undefined
    let selfAppearanceKey = appearanceCacheHit ? cachedAppearance!.key : undefined
    let selfMeshPaperdoll = appearanceCacheHit ? cachedAppearance!.meshPaperdoll : undefined
    if (selfEquipmentAppearance === undefined || selfAppearanceKey === undefined || selfMeshPaperdoll === undefined) {
      selfEquipmentAppearance = resolveCharacterAppearance(
        selfClass,
        resolveEquipmentSlotsToAppearanceInput(
          host.world.containers.equipmentBySlot,
          selfWeaponSet,
          host.world.containers.sockets,
          undefined,
          hasHolyShield,
        ),
      )
      selfAppearanceKey = appearanceKey(selfEquipmentAppearance)
      selfMeshPaperdoll = resolveMeshPaperdollKeyFromSlots(
        (bodyLoc) => host.world.containers.equipmentBySlot.get(bodyLoc)?.code,
        selfWeaponSet,
        (bodyLoc) => host.world.containers.equipmentBySlot.get(bodyLoc)?.quality,
        (bodyLoc) => host.world.containers.equipmentBySlot.get(bodyLoc)?.uniqueItemId,
      )
      host.selfAppearanceCache = {
        revision: containersRevision,
        weaponSet: selfWeaponSet,
        helm: selfHelm,
        armor: selfArmor,
        weapon1: selfWeapon1,
        weapon2: selfWeapon2,
        hasHolyShield,
        appearance: selfEquipmentAppearance,
        key: selfAppearanceKey,
        meshPaperdoll: selfMeshPaperdoll,
      }
    }
    const selfTrajOff = resolveTraj3dRenderOffset113c(selfUnit?.traj3d) ?? EMPTY_TRAJ_OFFSET
    const selfEffMaxLife =
      host.hudManager.maxHp > 0 ? host.hudManager.maxHp : host.world.self.maxLife
    const selfShowOverhead =
      selfUnit?.overheadText !== undefined &&
      (nowMs === undefined ||
        selfUnit.overheadExpireMs === undefined ||
        selfUnit.overheadExpireMs > nowMs)
    const selfUnitAny = selfUnit as {
      chargeCounts?: RenderableUnitInput['chargeCounts']
      maulCharges?: number | undefined
      feralRageCharges?: number | undefined
    } | undefined
    out.push({
      id: host.world.selfId,
      kind: 'player',
      classId: selfClass,
      name:
        (host.world.selfId !== 0 || host.world.controlledUnit !== null
          ? host.world.getPlayerDisplayName(host.world.selfId)
          : undefined) || host.world.self.name,
      x: selfX,
      y: selfY,
      targetX: selfCastState?.targetX,
      targetY: selfCastState?.targetY,
      mode: selfMode,
      direction: selfDirection,
      altitude: selfUnit?.altitude !== undefined && selfUnit.altitude !== 0 ? selfUnit.altitude : undefined,
      trajScreenOffsetX: selfTrajOff.screenX !== 0 ? selfTrajOff.screenX : undefined,
      trajScreenOffsetY: selfTrajOff.screenY !== 0 ? selfTrajOff.screenY : undefined,
      hpRatio: selfEffMaxLife > 0 ? Math.max(0, Math.min(1, host.world.self.life / selfEffMaxLife)) : 1,
      isLocalPlayer: true,
      isCorpse: isSelfDead,
      equipmentAppearance: selfEquipmentAppearance,
      appearanceKey: selfAppearanceKey,
      meshPaperdoll: selfMeshPaperdoll,
      states: selfStates,
      stats: selfUnit?.stats ?? host.world.self.stats,
      chargeCounts: selfUnitAny?.chargeCounts,
      maulCharges: selfUnitAny?.maulCharges,
      maulMaxCharges: selfUnit?.maulMaxCharges,
      feralRageCharges: selfUnitAny?.feralRageCharges,
      feralRageMaxCharges: selfUnit?.feralRageMaxCharges,
      clientNoDraw: selfUnit?.clientNoDraw ? true : undefined,
      attachedFlags: selfUnit?.attachedFlags,
      attachedOffset: selfUnit?.attachedOffset,
      castState: selfCastState,
      activeSeqMode: selfMode === 18 ? selfUnit?.activeSeqMode : undefined,
      overlays: selfUnit && selfUnit.overlays.length > 0 ? selfUnit.overlays : undefined,
      animStartedAtMs: selfAnimStartedAtMs,
      animStepSpeed256: selfAnimStepSpeed256,
      animEffRate: selfAnimEffRate,
      velocityPercent: selfVelocityPercent,
      overheadText: selfShowOverhead ? selfUnit.overheadText : undefined,
      overheadColor: selfShowOverhead ? selfUnit.overheadColor : undefined,
      isFaded: host.world.isPlayerFaded() ? true : undefined,
    })
  }

  const cachedCollisionView = host.cachedCollisionView
  const activeLevelView =
    host.levelView ??
    (host.mapService && host.world.areaId > 0 && (selfX !== 0 || selfY !== 0)
      ? (cachedCollisionView &&
        host.cachedCollisionViewAreaId === host.world.areaId &&
        host.cachedCollisionViewSubX === Math.floor(selfX) &&
        host.cachedCollisionViewSubY === Math.floor(selfY) &&
        (typeof host.mapService.getLoadedLevelView !== 'function' ||
          host.mapService.getLoadedLevelView(cachedCollisionView.areaId) === undefined ||
          host.mapService.getLoadedLevelView(cachedCollisionView.areaId) ===
            cachedCollisionView)
          ? cachedCollisionView
          : host.mapService.findLevelViewAtWorldSubTile(selfX, selfY, host.getCandidateAreaIds()))
      : null) ??
    host.mapService?.getActiveLevelView() ??
    host.automapView.getLevelView()

  const hoveredUnit = host.commandMapper.currentHoveredUnit
  const selfParty = host.world.party.get(host.world.selfId)

  for (const u of host.world.units.values()) {
    if (u.unitType === 'player' && host.world.selfId !== 0 && u.id === host.world.selfId) {
      continue
    }
    if (u.hidden || u.clientNoDraw === true) {
      continue
    }
    if (u.unitType === 'object') {
      const placeholderHcIdx = getNpcPlaceholderHcIdx(u.classId)
      if (placeholderHcIdx !== undefined && host.world.hasActiveMonsterNpc(placeholderHcIdx)) {
        continue
      }
    }
    if (u.unitType === 'missile') {
      if (
        (selfX !== 0 || selfY !== 0) &&
        (u.x !== 0 || u.y !== 0) &&
        (Math.abs((u.x - selfX - (u.y - selfY)) * 16) > 1300 ||
          Math.abs((u.x - selfX + (u.y - selfY)) * 8) > 860)
      ) {
        continue
      }
      const isMeteor3dKey =
        u.missileKey === 'meteor' ||
        u.missileKey === 'meteortail' ||
        u.missileKey === 'vampiremeteor' ||
        u.missileKey === 'royalstrikemeteor' ||
        u.missileKey === 'royalstrikemeteortail'
      const trajOff = !isMeteor3dKey ? resolveTraj3dRenderOffset113c(u.traj3d) : undefined
      out.push({
        id: u.id,
        kind: 'missile',
        classId: u.classId,
        name: u.name,
        missileKey: u.missileKey,
        x: u.x,
        y: u.y,
        targetX: u.targetX,
        targetY: u.targetY,
        originX: u.originX,
        originY: u.originY,
        vx: u.vx,
        vy: u.vy,
        frame: u.frame ?? 0,
        totalFrames: u.totalFrames,
        loopAnim: u.loopAnim,
        altitude: u.altitude,
        trajScreenOffsetX: trajOff !== undefined && trajOff.screenX !== 0 ? trajOff.screenX : undefined,
        trajScreenOffsetY: trajOff !== undefined && trajOff.screenY !== 0 ? trajOff.screenY : undefined,
        fixedDirection: u.fixedDirection === true ? true : undefined,
        ageTicks: u.ageTicks,
        maxTicks: u.maxTicks,
        missileLightRadius: u.missileLightRadius,
        missileLight: u.missileLight,
        missileNoLight: u.missileNoLight === true ? true : undefined,
        clientInitStepsFlag: u.clientInitStepsFlag === true ? true : undefined,
        sourceSkillId: u.sourceSkillId,
        flags: u.flags !== 0 ? u.flags : undefined,
        seed: u.seed,
        mode: u.mode,
        direction: u.direction,
        hpRatio: 1,
        isCorpse: false,
      })
      continue
    }
    // Coarse cull before calling `interpolator.getEntityState` (adds generous 260px margin for interpolation drift).
    if (
      u.unitType !== 'player' &&
      (selfX !== 0 || selfY !== 0) &&
      (u.x !== 0 || u.y !== 0)
    ) {
      const rdx = u.x - selfX
      const rdy = u.y - selfY
      const isStaticKind = u.unitType === 'item' || u.unitType === 'tile'
      const limX = isStaticKind ? 1300 : 1560
      const limY = isStaticKind ? 860 : 1020
      if (Math.abs((rdx - rdy) * 16) > limX || Math.abs((rdx + rdy) * 8) > limY) {
        continue
      }
    }
    const isHovered = Boolean(
      hoveredUnit && hoveredUnit.unitType === u.unitType && hoveredUnit.id === u.id,
    )
    const isCorpse =
      u.dead ||
      (u.unitType === 'monster' && (u.mode === 0 || u.mode === 12 || u.lifePct <= 0)) ||
      (u.unitType === 'player' && (u.mode === 0 || u.mode === 17))
    const interp =
      u.unitType === 'item' || u.unitType === 'tile' || isCorpse
        ? undefined
        : host.interpolator.getEntityState(
            u.unitType === 'player'
              ? 0
              : u.unitType === 'monster'
                ? 1
                : 2,
            u.id,
          )
    const groundItem = u.unitType === 'item' ? host.world.containers.ground.get(u.id) : undefined
    const ux = !isCorpse && interp ? interp.x : u.x
    const uy = !isCorpse && interp ? interp.y : u.y
    const dx = ux - selfX
    const dy = uy - selfY
    if (
      u.unitType !== 'player' &&
      (selfX !== 0 || selfY !== 0) &&
      (ux !== 0 || uy !== 0) &&
      (Math.abs((dx - dy) * 16) > 1300 || Math.abs((dx + dy) * 8) > 860)
    ) {
      continue
    }

    if (u.unitType === 'tile') {
      const warpId = u.warpId ?? u.classId
      const pickWarpToLevelId = (
        view: NonNullable<typeof activeLevelView>,
      ): number | undefined => {
        let bestSameIdToLevel: number | undefined
        let bestSameIdDist = Number.POSITIVE_INFINITY
        let bestNearToLevel: number | undefined
        let bestNearDist = 8
        const originX = view.originX ?? 0
        const originY = view.originY ?? 0
        for (const e of view.entrances ?? []) {
          if (!e.warp) continue
          const wx = originX + e.warp.subX
          const wy = originY + e.warp.subY
          const d = Math.hypot(wx - ux, wy - uy)
          if (e.warp.lvlWarpId === warpId && d < bestSameIdDist) {
            bestSameIdDist = d
            bestSameIdToLevel = e.toLevelId
          }
          if (d <= bestNearDist) {
            bestNearDist = d
            bestNearToLevel = e.toLevelId
          }
        }
        if (bestSameIdToLevel !== undefined && bestSameIdDist <= 16) return bestSameIdToLevel
        if (bestNearToLevel !== undefined) return bestNearToLevel
        for (const w of view.warps ?? []) {
          const rawW = w as { readonly subX?: number; readonly subY?: number }
          if (typeof rawW.subX === 'number' && typeof rawW.subY === 'number') {
            const d = Math.hypot(rawW.subX - ux, rawW.subY - uy)
            if (w.lvlWarpId === warpId && d < bestSameIdDist) {
              bestSameIdDist = d
              bestSameIdToLevel = w.toLevelId
            }
          } else if (w.lvlWarpId === warpId && Array.isArray(view.rooms)) {
            const room = view.rooms.find((r) => r.index === w.room)
            if (
              room &&
              ux >= room.worldSubX &&
              ux < room.worldSubX + room.subW &&
              uy >= room.worldSubY &&
              uy < room.worldSubY + room.subH
            ) {
              return w.toLevelId
            }
          }
        }
        if (bestSameIdToLevel !== undefined) return bestSameIdToLevel
        return view.warps?.find((w) => w.lvlWarpId === warpId)?.toLevelId
      }
      let toLevelId = activeLevelView ? pickWarpToLevelId(activeLevelView) : undefined
      if (toLevelId === undefined && activeLevelView) {
        for (const nv of host.resolveNeighbourLevelViews(activeLevelView)) {
          toLevelId = pickWarpToLevelId(nv)
          if (toLevelId !== undefined) break
        }
      }
      const warpNames = toLevelId !== undefined ? resolveLevelWarpName(toLevelId) : undefined
      const bounds = resolveLvlWarpBoundsStrict113c(warpId)
      const warpName =
        u.name && u.name.trim() !== ''
          ? u.name
          : warpNames
            ? warpNames.name
            : `Entrance (${warpId})`
      const warpNameZh = warpNames?.nameZh
      out.push({
        id: u.id,
        kind: 'warp',
        classId: u.classId,
        warpId,
        ...(toLevelId !== undefined ? { toLevelId } : {}),
        name: warpName,
        ...(warpNameZh !== undefined ? { nameZh: warpNameZh } : {}),
        x: ux,
        y: uy,
        mode: u.mode,
        direction: interp ? interp.dir64 : u.direction,
        radiusX: bounds ? bounds.radiusX : 0,
        radiusY: bounds ? bounds.radiusY : 0,
        ...(bounds !== null
          ? {
              hitBox: {
                left: bounds.selectX,
                top: bounds.selectY,
                width: bounds.selectDX,
                height: bounds.selectDY,
              },
            }
          : {
              isSel: false,
              noSel: true,
            }),
        isHovered: bounds !== null && isHovered,
      })
      continue
    }

    if (interp?.moving && u.castState) {
      host.world.clearUnitCastState(u)
    }
    const castState = !isCorpse ? u.castState : undefined
    let mode = castState ? castState.mode || u.mode : u.mode
    if (u.unitType === 'player' && !isCorpse && !castState) {
      const unitInTown = host.isSubTileInTown(ux, uy)
      if (interp?.moving && u.moveMode !== 'stop') {
        mode =
          u.moveMode === 'knockback'
            ? 19
            : interp.running || u.mode === 3
              ? 3
              : unitInTown
                ? 6
                : 2
      } else if (
        u.mode === 1 ||
        u.mode === 5 ||
        (interp !== null &&
          interp !== undefined &&
          !interp.moving &&
          (u.mode === 2 || u.mode === 3 || u.mode === 6 || u.mode === 19))
      ) {
        mode = unitInTown ? 5 : 1
      } else if (u.mode === 2 || u.mode === 6) {
        mode = unitInTown ? 6 : 2
      }
      u.mode = mode
    } else if (u.unitType === 'monster') {
      const isActionMode = (u.mode >= 3 && u.mode <= 11) || u.mode === 14
      if (isCorpse) {
        mode = u.mode === 0 ? 0 : 12
      } else if (castState) {
        mode = castState.mode || u.mode || 1
      } else if (isActionMode) {
        mode = u.mode
      } else if (interp?.moving && u.moveMode !== 'stop') {
        mode = u.moveMode === 'knockback' ? 13 : interp.running ? 15 : 2
      } else {
        mode = u.mode || 1
      }
    }
    const targetX = castState?.targetX ?? u.targetX
    const targetY = castState?.targetY ?? u.targetY
    const unitAnimStartedAtMs = castState?.startedAtMs ?? u.animStartedAtMs ?? u.modeStartedAtMs
    // Issue #827: the object's own light (SetObjectLight 0x6fad4920 lifecycle, object-light.ts).
    const objectPointLight =
      u.unitType === 'object' ? objectLightRenderInput(u.objectLight) : undefined

    if (u.unitType === 'object' && (u.classId === 59 || u.classId === 60)) {
      const portal =
        host.world.portals.get(u.id) ??
        Array.from(host.world.portals.values()).find(
          (p) => p.localId === u.id || p.remoteId === u.id,
        )
      const destAreaName = portal?.areaId
        ? CANONICAL_LEVEL_LIGHTING[portal.areaId]?.levelName
        : undefined
      const destAreaNameZh = portal?.areaId
        ? levelDisplayName(portal.areaId, 'CHI')
        : undefined
      // D2Client.dll 0x6FB7107E..0x6FB7111C: portal hover label is `<dest>` plus ` (%s) ` when multiplayer (`gameType` not 0 or 1).
      const gameType = (host.world as { gameType?: number }).gameType ?? 0
      const isMultiplayerPortal = gameType !== 0 && gameType !== 1
      const ownerSuffix = isMultiplayerPortal && portal?.ownerName ? ` (${portal.ownerName}) ` : ''
      const baseDestEn =
        destAreaName ??
        (u.name && u.name.trim() !== '' ? u.name : 'Town Portal')
      const portalName = `${baseDestEn}${ownerSuffix}`
      const baseDestZh =
        destAreaNameZh ??
        (u.nameZh && u.nameZh.trim() !== '' ? u.nameZh : '傳送門')
      const portalNameZh = `${baseDestZh}${ownerSuffix}`
      out.push({
        id: u.id,
        kind: 'object',
        classId: u.classId,
        name: portalName,
        nameZh: portalNameZh,
        x: ux,
        y: uy,
        mode,
        direction: interp ? interp.dir64 : u.direction,
        hpRatio: Math.max(0, Math.min(1, u.lifePct / 128)),
        isCorpse: false,
        isHovered,
        states: u.hasStates ? snapshotUnitStates(u.states) : EMPTY_STATES,
        animStartedAtMs: unitAnimStartedAtMs,
        portalOwnerName: portal?.ownerName,
        portalAreaId: portal?.areaId ?? u.portalAreaId,
        objectPointLight,
        objectLightAllocation: objectPointLight !== undefined ? (u.objectLight ?? undefined) : undefined,
      })
      continue
    }

    if (u.unitType === 'item') {
      const itemCode =
        u.itemCode ??
        groundItem?.code ??
        u.itemData?.code ??
        (u.name && /^[a-z0-9]{3,4}$/i.test(u.name.trim()) ? u.name.trim() : undefined)
      const itemQuality = u.itemQuality ?? u.quality ?? groundItem?.quality ?? u.itemData?.quality
      const rawGoldAmount = u.goldAmount ?? groundItem?.goldAmount
      const meta = u.itemData
        ? resolveGroundItemMetadata(
            u.itemData,
            rawGoldAmount !== undefined && rawGoldAmount !== u.itemData.goldAmount
              ? rawGoldAmount
              : undefined,
          )
        : itemCode
          ? resolveGroundItemMetadata(
              {
                code: itemCode,
                ...(itemQuality !== undefined ? { quality: itemQuality } : {}),
                ...(rawGoldAmount !== undefined ? { goldAmount: rawGoldAmount } : {}),
                ...(u.name !== undefined ? { name: u.name } : {}),
              },
              rawGoldAmount,
            )
          : undefined
      const goldAmount =
        u.goldAmount ?? groundItem?.goldAmount ?? (meta?.isGold ? meta.amount : undefined)
      const itemName =
        meta?.isGold && goldAmount !== undefined
          ? `${goldAmount} Gold`
          : u.name && u.name.trim() !== ''
            ? u.name
            : meta?.name
      const itemNameZh =
        meta?.isGold && goldAmount !== undefined
          ? `${goldAmount} 金币`
          : u.nameZh && u.nameZh.trim() !== ''
            ? u.nameZh
            : meta?.nameZh
      const itemColor = u.itemColor ?? meta?.color
      out.push({
        id: u.id,
        kind: 'item',
        classId: u.classId,
        ...(itemName !== undefined ? { name: itemName } : {}),
        ...(itemNameZh !== undefined ? { nameZh: itemNameZh } : {}),
        ...(itemColor !== undefined ? { itemColor } : {}),
        ...(itemCode !== undefined ? { code: itemCode, itemCode } : {}),
        ...(u.flippyFile !== undefined ? { flippyFile: u.flippyFile } : {}),
        ...(u.invFile !== undefined ? { invFile: u.invFile } : {}),
        ...(u.invtransform !== undefined ? { invtransform: u.invtransform } : {}),
        ...(u.animStartedAtMs !== undefined ? { animStartedAtMs: u.animStartedAtMs } : {}),
        x: ux,
        y: uy,
        mode,
        direction: interp ? interp.dir64 : u.direction,
        hpRatio: 1,
        isCorpse: false,
        isHovered,
        ...(goldAmount !== undefined ? { goldAmount } : {}),
        ...(itemQuality !== undefined ? { itemQuality, quality: itemQuality } : {}),
        ...(meta?.ethereal ? { ethereal: true } : {}),
        ...(meta?.sockets !== undefined ? { sockets: meta.sockets } : {}),
      })
      continue
    }

    const partyMember = u.unitType === 'player' ? host.world.party.get(u.id) : undefined
    // D2Client.dll 0x6FB11731..0x6FB11763 / 0x6FAD1A70..0x6FAD1A8F: party membership is strictly
    // `selfPartyId !== 0xFFFF && selfPartyId === otherPartyId` (never `partyState === 1`, which
    // also matches players in other parties or entries reset to `partyId = 0xFFFF` on hostile leave).
    const isPartyMember = Boolean(
      partyMember &&
        selfParty !== undefined &&
        selfParty.partyId !== 0xffff &&
        partyMember.partyId === selfParty.partyId,
    )
    const isHostilePlayer =
      u.unitType === 'player' &&
      host.world.selfId !== 0 &&
      u.id !== host.world.selfId &&
      ((host.world.getPlayerRelationFlags(host.world.selfId, u.id) & 0x08) !== 0 ||
        (host.world.getPlayerRelationFlags(u.id, host.world.selfId) & 0x08) !== 0)
    const corpseOwnerId = u.unitType === 'player' ? host.world.corpses?.get(u.id) : undefined
    const remoteEquipSlots =
      u.unitType === 'player'
        ? host.world.containers.remoteEquipmentByPlayerId.get(u.id)
        : undefined
    const remoteHasHolyShield = u.unitType === 'player' && u.hasState(101)
    let remoteEquipmentAppearance: ReturnType<typeof resolveCharacterAppearance> | undefined
    let remoteAppearanceKey: string | undefined
    let remoteMeshPaperdoll: string | undefined
    if (u.unitType === 'player') {
      let worldCache = remoteAppearanceCaches.get(host.world)
      if (worldCache === undefined) {
        worldCache = new Map()
        remoteAppearanceCaches.set(host.world, worldCache)
      }
      const recalcSeq = host.world.remoteEquipmentRecalcSeq
      const contRev = host.world.containers.revision ?? Number.NaN
      const cachedRemote = worldCache.get(u.id)
      if (
        cachedRemote !== undefined &&
        cachedRemote.recalcSeq === recalcSeq &&
        cachedRemote.containersRevision === contRev &&
        cachedRemote.slotsRef === remoteEquipSlots &&
        cachedRemote.classId === u.classId &&
        cachedRemote.hasHolyShield === remoteHasHolyShield
      ) {
        remoteEquipmentAppearance = cachedRemote.appearance
        remoteAppearanceKey = cachedRemote.key
        remoteMeshPaperdoll = cachedRemote.meshPaperdoll
      } else {
        remoteEquipmentAppearance = resolveCharacterAppearance(
          u.classId,
          remoteEquipSlots
            ? resolveEquipmentSlotsToAppearanceInput(
                remoteEquipSlots,
                0,
                host.world.containers.sockets,
                undefined,
                remoteHasHolyShield,
              )
            : { hasHolyShield: remoteHasHolyShield },
        )
        remoteAppearanceKey = appearanceKey(remoteEquipmentAppearance)
        remoteMeshPaperdoll = remoteEquipSlots
          ? resolveMeshPaperdollKeyFromSlots(
              (bodyLoc) => remoteEquipSlots.get(bodyLoc)?.code,
              0,
              (bodyLoc) => remoteEquipSlots.get(bodyLoc)?.quality,
              (bodyLoc) => remoteEquipSlots.get(bodyLoc)?.uniqueItemId,
            )
          : undefined
        worldCache.set(u.id, {
          recalcSeq,
          containersRevision: contRev,
          slotsRef: remoteEquipSlots,
          classId: u.classId,
          hasHolyShield: remoteHasHolyShield,
          appearance: remoteEquipmentAppearance,
          key: remoteAppearanceKey,
          meshPaperdoll: remoteMeshPaperdoll,
        })
      }
    }
    const unitAnimStepSpeed256 = castState?.stepSpeed256 ?? u.animStepSpeed256
    const unitAnimEffRate = castState?.effRate ?? u.animEffRate
    const unitVelocityPercent = u.velocityPercent
    const isObjSelectable =
      u.unitType === 'object' ? isObjectSelectableInMode(u.classId, mode) : undefined
    const isMonSubmerged =
      u.unitType === 'monster' &&
      !isCorpse &&
      isMonsterSubmergedMode113c(u.classId, mode, castState?.skillId ?? u.lastSkillId)
    const objNames =
      u.unitType === 'object'
        ? resolveObjectDisplayName(u.classId, mode, u.flags, u.interactType, host.world.areaId)
        : undefined
    const hellGateDestName =
      u.unitType === 'object' && u.classId === 342
        ? (CANONICAL_LEVEL_LIGHTING[103]?.levelName ?? 'The Pandemonium Fortress')
        : undefined
    const playerDisplayName =
      u.unitType === 'player' ? host.world.getPlayerDisplayName(u.id) : undefined
    const resolvedName =
      playerDisplayName && playerDisplayName.trim() !== ''
        ? playerDisplayName
        : u.name && u.name.trim() !== ''
          ? u.name
          : hellGateDestName
            ? `Portal to ${hellGateDestName}`
            : objNames?.name
    const resolvedNameZh =
      u.nameZh && u.nameZh.trim() !== ''
        ? u.nameZh
        : hellGateDestName
          ? '傳送到 群魔堡壘'
          : objNames?.nameZh

    const isOwnMerc = Boolean(
      u.unitType === 'monster' && host.world.merc && u.id === host.world.merc.mercId,
    )
    const petState = u.unitType === 'monster' ? host.world.pets.get(u.id) : undefined
    const resolvedOwnerType =
      u.ownerType ?? (isOwnMerc || petState !== undefined ? 'player' : undefined)
    const resolvedOwnerId =
      u.ownerId ??
      (isOwnMerc ? (host.world.merc?.ownerId || host.world.selfId) : petState?.ownerId)

    const unitTrajOff = resolveTraj3dRenderOffset113c(u.traj3d) ?? EMPTY_TRAJ_OFFSET
    const showOverhead =
      u.overheadText !== undefined &&
      (nowMs === undefined || u.overheadExpireMs === undefined || u.overheadExpireMs > nowMs)
    const isPlayerUnit = u.unitType === 'player'
    const isMonsterUnit = u.unitType === 'monster'
    const uAny = u as {
      chargeCounts?: RenderableUnitInput['chargeCounts']
      maulCharges?: number | undefined
      feralRageCharges?: number | undefined
    }
    let resolvedEquipApp: ReturnType<typeof resolveCharacterAppearance> | undefined = isPlayerUnit
      ? remoteEquipmentAppearance
      : undefined
    let resolvedAppKey: string | undefined = isPlayerUnit ? remoteAppearanceKey : undefined
    if (isMonsterUnit && u.classId === 356) {
      const decoyAppearance =
        selfEquipmentAppearance !== undefined
          ? selfEquipmentAppearance.classToken === 'am'
            ? selfEquipmentAppearance
            : { ...selfEquipmentAppearance, classToken: 'am' as const, classId: 0 }
          : DEFAULT_AMAZON_APPEARANCE
      resolvedEquipApp = decoyAppearance
      resolvedAppKey = appearanceKey(decoyAppearance)
    } else if (isMonsterUnit && u.classId === 357) {
      resolvedEquipApp = VALKYRIE_113C_APPEARANCE
      resolvedAppKey = appearanceKey(VALKYRIE_113C_APPEARANCE)
    }

    out.push({
      id: u.id,
      kind: u.unitType,
      classId: u.classId,
      name: resolvedName,
      nameZh: resolvedNameZh,
      x: ux,
      y: uy,
      targetX,
      targetY,
      mode,
      direction:
        !isCorpse && interp && castState?.skillId !== 151 ? interp.dir64 : u.direction,
      altitude: u.altitude !== undefined && u.altitude !== 0 ? u.altitude : undefined,
      trajScreenOffsetX: unitTrajOff.screenX !== 0 ? unitTrajOff.screenX : undefined,
      trajScreenOffsetY: unitTrajOff.screenY !== 0 ? unitTrajOff.screenY : undefined,
      lifePct: u.lifePct,
      hpRatio: Math.max(0, Math.min(1, u.lifePct / 128)),
      isCorpse,
      corpseSuppressed: u.corpseSuppressed ? true : undefined,
      clientNoDraw: u.clientNoDraw ? true : undefined,
      attachedFlags: u.attachedFlags,
      attachedOffset: u.attachedOffset,
      isHovered: isObjSelectable === false || isMonSubmerged ? false : isHovered,
      isSel: isObjSelectable !== undefined ? isObjSelectable : isMonSubmerged ? false : undefined,
      noSel: isObjSelectable !== undefined ? !isObjSelectable : isMonSubmerged ? true : undefined,
      activeSeqMode:
        (isPlayerUnit && mode === 18) || (isMonsterUnit && mode === 14)
          ? u.activeSeqMode
          : undefined,
      lastSkillId: u.lastSkillId,
      portalAreaId: hellGateDestName !== undefined ? 103 : undefined,
      isChampion: u.isChampion,
      isUnique: u.isUnique,
      isSuperUnique: u.isSuperUnique,
      superUniqueId: u.superUniqueId,
      bossMods: isMonsterUnit ? u.bossMods : undefined,
      compVariants: isMonsterUnit ? u.compVariants : undefined,
      paletteIndex: isMonsterUnit ? u.paletteIndex : undefined,
      isNpc: u.isNpc ? true : undefined,
      wantsInteract: u.wantsInteract ? true : undefined,
      flags: u.flags,
      interactType: u.interactType,
      ownerType: resolvedOwnerType,
      ownerId: resolvedOwnerId,
      states: snapshotUnitStates(u.states),
      stats: u.stats,
      chargeCounts: uAny.chargeCounts,
      maulCharges: uAny.maulCharges,
      maulMaxCharges: u.maulMaxCharges,
      feralRageCharges: uAny.feralRageCharges,
      feralRageMaxCharges: u.feralRageMaxCharges,
      castState,
      overlays: u.overlays.length > 0 ? u.overlays : undefined,
      animStartedAtMs: unitAnimStartedAtMs,
      animStepSpeed256: unitAnimStepSpeed256,
      animEffRate: unitAnimEffRate,
      velocityPercent: unitVelocityPercent,
      objectPointLight,
      objectLightAllocation: objectPointLight !== undefined ? (u.objectLight ?? undefined) : undefined,
      monsterLight: isMonsterUnit ? u.monsterLight : undefined,
      seed: isMonsterUnit ? u.seed : undefined,
      playerLightRadiusBonus: isPlayerUnit
        ? host.world.resolvePlayerLightRadiusBonus(u.id)
        : isMonsterUnit && u.stats.has(89)
          ? u.stats.get(89)
          : undefined,
      playerLightColor: isPlayerUnit
        ? host.world.resolvePlayerLightColor(u.id)
        : isMonsterUnit && u.stats.has(90)
          ? u.stats.get(90)
          : undefined,
      overheadText: showOverhead ? u.overheadText : undefined,
      overheadColor: showOverhead ? u.overheadColor : undefined,
      isPartyMember: isPlayerUnit ? isPartyMember : undefined,
      isHostile: isPlayerUnit ? isHostilePlayer : undefined,
      corpseOwnerId: isPlayerUnit ? corpseOwnerId : undefined,
      isLocalPlayer: isPlayerUnit ? false : undefined,
      isFaded: isPlayerUnit && host.world.isPlayerFaded(u.id) ? true : undefined,
      equipmentAppearance: resolvedEquipApp,
      appearanceKey: resolvedAppKey,
      meshPaperdoll: isPlayerUnit ? remoteMeshPaperdoll : undefined,
    })
  }

  return out
}
