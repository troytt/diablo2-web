/** Screen/subtile unit hit-testing, hover priority, lock targets, and camera shift sync for `CommandMapper`. */

import {
  COLLISION_RayTrace113c,
  D2Common_10399_AtSubtiles,
  toSubTileInt,
} from '../../../common/path/index.ts'
import { hasMeleeLineOfSight113c } from '../../../common/skills/weapon-combat-meta.ts'
import { MONSTATS2_FLAGS_BY_HCIDX } from '../../../common/units/monstats2-flags-data.ts'
import { hasMonStats2Flag, MONSTATS2_FLAGINDEX } from '../../../common/units/monstats2-flags.ts'
import { isTownNpcHcIdx } from '../../../common/units/npc-table.ts'
import {
  CANONICAL_113C_OBJECTS,
  isObjectInInteractRange113c,
  isObjectSelectableInMode,
  WAYPOINT_CLASS_IDS_113C,
} from '../../../common/world/objects-meta.ts'
import { UNIT_TYPE_TO_ID, type UnitRef } from '../../../netproto/index.ts'
import { getCollisionWorldSubTile } from '../../map/level-view.ts'
import {
  computePanelCameraShift,
  panelDockWidth,
  unitScreenPixelDistSq113c,
  VIEWPORT_800x600,
} from '../../view/viewport-profile.ts'
import { type ClientUnit, isUnitTargetableCleared113c } from '../../world/client-unit.ts'
import type { ClientWorld } from '../../world/client-world.ts'
import {
  clickGate113c,
  isNpcInInteractRange113c,
  isWarpInInteractRange113c,
  monsterHasInteractFlag113c,
  type NpcInteractPhase113c,
  TARGET_CORPSE_SKILL_IDS_113C,
} from '../click-rules-113c.ts'
import { ITEM_PICKUP_REACH_SUBTILES } from '../play-assists.ts'
import type { CommandMapperContext, PointerWorldTarget } from './mapper-context.ts'
import {
  ALLY_OR_PET_TARGET_SKILL_IDS,
  CORPSE_TARGET_SKILL_IDS,
  isClosedDoorSeparatingPlayerAndUnit113c,
  SEARCH_ENEMY_NEAR_LIVING_SKILL_IDS_113C,
} from './mapper-shared.ts'

function isAwaitingInteractionWith(ctx: CommandMapperContext, unit: ClientUnit): boolean {
  const pendingIds: Partial<Record<ClientUnit['unitType'], number | null>> = {
    item: ctx.pendingItemPickupId,
    monster: ctx.pendingNpcInteractId,
    object: ctx.pendingObjectInteractId,
    tile: ctx.pendingWarpInteractId,
  }
  return pendingIds[unit.unitType] === unit.id
}

function isFriendlyInteraction(ctx: CommandMapperContext, unit: ClientUnit | null): boolean {
  return unit !== null && (unit.unitType === 'object' || unit.unitType === 'tile' || (unit.unitType === 'monster' && (ctx.isTownOrInteractiveNpc(unit) || ctx.isFriendlySummonOrPet(unit))))
}

function resolveDragHoldTarget(ctx: CommandMapperContext, screenX: number, screenY: number): ClientUnit | null | 'wait' {
  if (isFriendlyInteraction(ctx, ctx.lockedTargetUnit)) return 'wait'
  const hovered = ctx.resolvePointerTarget(screenX, screenY).hoveredUnit
  if (hovered === null) return null
  if (isAwaitingInteractionWith(ctx, hovered)) return 'wait'
  if (hovered.unitType === 'monster') return ctx.isTownOrInteractiveNpc(hovered) || ctx.isFriendlySummonOrPet(hovered) ? null : hovered
  if (hovered.unitType !== 'item' || ctx.dragPickupAttempts.has(hovered.id) || ctx.distanceFromSelf()(hovered) > ITEM_PICKUP_REACH_SUBTILES) return null
  ctx.dragPickupAttempts.add(hovered.id)
  return hovered
}

export function resolveLeftHoldAction(ctx: CommandMapperContext, screenX: number, screenY: number, vanillaTarget: () => ClientUnit | null): { readonly unit: ClientUnit | null } | null {
  const target = ctx.dragInteractMode ? resolveDragHoldTarget(ctx, screenX, screenY) : vanillaTarget()
  if (target === 'wait') return null
  const passes = (ctx.dragInteractMode && target !== null) || clickGate113c({ phase: 'hold', pressKind: ctx.pressKind, targetType: target?.unitType ?? null, selfMode: ctx.getSelfPlayerMode() }).pass
  return passes ? { unit: target } : null
}

/**
 * Find the nearest valid corpse for a `Skills.txt SearchEnemyNear=1, TargetCorpse=1` skill
 * (`#70, #74, #80, #83, #95, #131, #142, #150`) within `radiusSubtiles` (`9` per `D2Client 0x6FB0179F..0x6FB017C2`),
 * using `D2Common.#10080` (`0x6FDCF5E0`) octagonal distance `trunc((2*max + min) / 2) < radius + 1`.
 * Re-centers search coordinates onto a hovered non-matching unit per `0x6FB016AC..0x6FB0170C`.
 */
export function findNearestValidCorpseForSkill(
  ctx: CommandMapperContext,
  subtileX: number,
  subtileY: number,
  skillId: number,
  world: ClientWorld = ctx.world,
  radiusSubtiles = 9,
  hoveredUnit?: ClientUnit | null,
): ClientUnit | null {
  if (!TARGET_CORPSE_SKILL_IDS_113C.has(skillId)) return null
  const cx = hoveredUnit ? hoveredUnit.x : subtileX
  const cy = hoveredUnit ? hoveredUnit.y : subtileY
  const maxOctDist = radiusSubtiles + 1
  let bestCorpse: ClientUnit | null = null
  let bestOctDist = maxOctDist
  for (const unit of world.getUnitsByType(1)) {
    if (unit.hidden || unit.clientNoDraw || unit.states?.has(0x8f)) continue
    if (!ctx.isValidSkillTargetUnit(unit, skillId, world)) continue
    const ax = Math.abs(unit.x - cx)
    const ay = Math.abs(unit.y - cy)
    const octDist = Math.trunc((2 * Math.max(ax, ay) + Math.min(ax, ay)) / 2)
    if (octDist < bestOctDist) {
      bestOctDist = octDist
      bestCorpse = unit
    }
  }
  return bestCorpse
}

/**
 * `D2Client.dll 0x6FB01741..0x6FB01766` (Iron Golem `#90`, `SearchEnemyNear=1`, `TargetItem=1`):
 * Searches nearby metallic ground `UNIT_ITEM`s (`D2Common.#11064` / `isMetalItemCode113c`) within octagonal
 * radius `9` subtiles (`D2Common.#10080`, re-centered on any hovered non-matching unit per `0x6FB016AC..0x6FB0170C`).
 */
export function findNearestValidMetalItemForIronGolem(
  ctx: CommandMapperContext,
  subtileX: number,
  subtileY: number,
  world: ClientWorld = ctx.world,
  radiusSubtiles = 9,
  hoveredUnit?: ClientUnit | null,
): ClientUnit | null {
  if (typeof world.getUnitsByType !== 'function') return null
  const cx = hoveredUnit ? hoveredUnit.x : subtileX
  const cy = hoveredUnit ? hoveredUnit.y : subtileY
  const maxOctDist = radiusSubtiles + 1
  let bestItem: ClientUnit | null = null
  let bestOctDist = maxOctDist
  for (const unit of world.getUnitsByType(4)) {
    if (unit.hidden || unit.clientNoDraw) continue
    if (!ctx.isValidSkillTargetUnit(unit, 90, world)) continue
    const ax = Math.abs(unit.x - cx)
    const ay = Math.abs(unit.y - cy)
    const octDist = Math.trunc((2 * Math.max(ax, ay) + Math.min(ax, ay)) / 2)
    if (octDist < bestOctDist) {
      bestOctDist = octDist
      bestItem = unit
    }
  }
  return bestItem
}

/**
 * Find the nearest valid living monster target for a melee skill within `radiusSubtiles`
 * of `(subtileX, subtileY)`.
 * Allows right-click melee skills (without Shift) to acquire and chase a nearby monster
 * when clicking slightly outside its bounding box (Issue #1298).
 */
export function findNearestValidMeleeTarget(
  ctx: CommandMapperContext,
  subtileX: number,
  subtileY: number,
  skillId: number,
  world: ClientWorld = ctx.world,
  radiusSubtiles = 2.5,
): ClientUnit | null {
  if (typeof world.getUnitsByType !== 'function') return null
  const maxDistSq = radiusSubtiles * radiusSubtiles
  let bestTarget: ClientUnit | null = null
  let bestDistSq = maxDistSq
  for (const unit of world.getUnitsByType(1)) {
    if (unit.hidden || unit.clientNoDraw || unit.states?.has(0x8f)) continue
    if (unit.x === 0 && unit.y === 0) continue
    if (ctx.isMonsterDead(unit, world)) continue
    if (!ctx.isValidSkillTargetUnit(unit, skillId, world)) continue
    const dx = unit.x - subtileX
    const dy = unit.y - subtileY
    const dSq = dx * dx + dy * dy
    if (dSq <= bestDistSq && (bestTarget === null || dSq < bestDistSq)) {
      bestDistSq = dSq
      bestTarget = unit
    }
  }
  return bestTarget
}

/**
 * `D2Client.dll 0x6FB01650` (`SearchEnemyNear=1` living-target branch, `nFindFlags=0x2003`, radius `9`):
 * Finds the nearest valid living hostile monster for ALL `SearchEnemyNear=1` living-target skills
 * (`#86 Attract`, `#88 Bone Prison`, `#121 Fist of the Heavens`, `#137 Taunt`, `#253 Psychic Hammer`,
 * `#275 Dragon Flight`) within `radiusSubtiles` (`9`), re-centering onto a hovered non-matching unit.
 */
export function findNearestMonsterForTargetableOnlySkill(
  ctx: CommandMapperContext,
  subtileX: number,
  subtileY: number,
  skillId: number,
  world: ClientWorld = ctx.world,
  radiusSubtiles = 9,
  hoveredUnit?: ClientUnit | null,
): ClientUnit | null {
  if (!SEARCH_ENEMY_NEAR_LIVING_SKILL_IDS_113C.has(skillId)) return null
  if (typeof world.getUnitsByType !== 'function') return null
  const cx = hoveredUnit ? hoveredUnit.x : subtileX
  const cy = hoveredUnit ? hoveredUnit.y : subtileY
  const maxOctDist = radiusSubtiles + 1
  let bestMon: ClientUnit | null = null
  let bestOctDist = maxOctDist
  for (const unit of world.getUnitsByType(1)) {
    if (unit.hidden || unit.clientNoDraw || unit.states?.has(0x8f)) continue
    if (!ctx.isValidSkillTargetUnit(unit, skillId, world)) continue
    const ax = Math.abs(unit.x - cx)
    const ay = Math.abs(unit.y - cy)
    const octDist = Math.trunc((2 * Math.max(ax, ay) + Math.min(ax, ay)) / 2)
    if (octDist < bestOctDist) {
      bestOctDist = octDist
      bestMon = unit
    }
  }
  return bestMon
}

// ─── Coordinate & Hit-Testing Helpers ────────────────────────

/**
 * 1.13c D2Client `0x6fb01e80` HoverUpdate priority score (`0x6fba2190`):
 * - `player`: `0` (`+1` when dead `0x6fb55440`)
 * - `monster`: `0` (`-8` when dead corpse `#10648` / mode DT/DD)
 * - `tile` (warp): `0`
 * - `item`: `-4` (`+10` when Alt is held so ground items take precedence)
 * - `object`: `-6`
 */
function computeHoverPriority113c(ctx: CommandMapperContext, unit: ClientUnit): number {
  switch (unit.unitType) {
    case 'player':
      return unit.dead ? 1 : 0
    case 'monster':
      return ctx.isMonsterDead(unit) ? -8 : 0
    case 'tile':
      return 0
    case 'item':
      // D2Client.dll 0x6FB56BA3: Alt disables world-sprite hit-tests on ground items so only
      // Alt label plaques capture clicks (no +10 sprite boost).
      return -4
    case 'object':
      return -6
    default:
      return -10
  }
}

/**
 * Compute the active 1.13c horizontal camera shift (`computePanelCameraShift`) from open HUD
 * side panels (`leftPanel` / `rightPanel`) and the active viewport profile's dock width.
 */
function resolvePanelShiftX(ctx: CommandMapperContext): number {
  const hud = ctx.hudManager ?? ctx.hudModel?.hudManager
  const profile = hud?.viewportProfile ?? ctx.camera.viewportProfile ?? VIEWPORT_800x600
  const tradeState = hud?.trade ?? hud?.worldPanels?.trade
  const isPendingTradeOnly =
    hud?.leftPanel === 'trade' &&
    !tradeState?.active &&
    (tradeState?.pendingModal === 'wait' || tradeState?.pendingModal === 'request')
  const leftOpen = Boolean(hud?.leftPanel && hud.leftPanel !== 'none' && !isPendingTradeOnly)
  const rightOpen = Boolean(hud?.rightPanel && hud.rightPanel !== 'none')
  return computePanelCameraShift(leftOpen, rightOpen, panelDockWidth(profile))
}

/**
 * Sync the camera sub-tile anchor from the local movement predictor / server position and
 * update its `panelShiftX` from open HUD side panels. Returns the active `panelShiftX`.
 */
export function syncCameraState(ctx: CommandMapperContext): number {
  if (ctx.predictor) {
    const snap = ctx.predictor.getSnapshot()
    if (snap.x !== 0 || snap.y !== 0) {
      ctx.camera.update(snap.x, snap.y)
    }
  } else if (ctx.world.self.x !== 0 || ctx.world.self.y !== 0) {
    ctx.camera.update(ctx.world.self.x, ctx.world.self.y)
  }
  const panelShiftX = resolvePanelShiftX(ctx)
  if (typeof ctx.camera.setPanelShiftX === 'function') {
    ctx.camera.setPanelShiftX(panelShiftX)
  }
  // D2Client.dll 0x6FB010F0..0x6FB01169 + 0x6FB3B158..0x6FB3B1A7: `gWorldOffsetX/Y` include
  // active `UpdateScreenShake` pixel offsets so pointer unprojection matches rendered sprites.
  const shake = ctx.world.screenShake
  if (typeof ctx.camera.setShakeOffset === 'function') {
    ctx.camera.setShakeOffset(shake?.offsetX ?? 0, shake?.offsetY ?? 0)
  }
  return panelShiftX
}

function cameraScreenToSubtile(
  ctx: CommandMapperContext,
  screenX: number,
  screenY: number,
  panelShiftX = resolvePanelShiftX(ctx),
): { readonly x: number; readonly y: number } {
  ctx.camera.setPanelShiftX?.(panelShiftX)
  return ctx.camera.screenToSubtile(screenX, screenY, panelShiftX)
}

export function cameraSubtileToScreen(
  ctx: CommandMapperContext,
  subX: number,
  subY: number,
  panelShiftX = resolvePanelShiftX(ctx),
): { readonly x: number; readonly y: number } {
  ctx.camera.setPanelShiftX?.(panelShiftX)
  return ctx.camera.subtileToScreen(subX, subY, panelShiftX)
}

/**
 * When a side panel opens or closes while the pointer is on screen, re-evaluate HUD
 * interception and world hover against the newly panned camera (`panelShiftX`).
 */
export function syncHoverAfterPanelChange(ctx: CommandMapperContext): void {
  const hud = (ctx.hudManager ?? ctx.hudModel?.hudManager) as
    | {
        readonly leftPanel?: string | undefined
        readonly rightPanel?: string | undefined
      }
    | undefined
  const leftPanel = String(hud?.leftPanel ?? 'none')
  const rightPanel = String(hud?.rightPanel ?? 'none')
  const panelShiftX = syncCameraState(ctx)
  const changed =
    leftPanel !== ctx.lastSyncedLeftPanel ||
    rightPanel !== ctx.lastSyncedRightPanel ||
    panelShiftX !== ctx.lastSyncedPanelShiftX
  ctx.lastSyncedLeftPanel = leftPanel
  ctx.lastSyncedRightPanel = rightPanel
  ctx.lastSyncedPanelShiftX = panelShiftX
  if (!changed || !ctx.hasPointerMoved || ctx.selectionLocked) {
    return
  }
  if (ctx.isPointIntercepted(ctx.lastPointerX, ctx.lastPointerY)) {
    ctx.setHoveredUnit(null)
    return
  }
  const target = ctx.resolvePointerTarget(ctx.lastPointerX, ctx.lastPointerY)
  ctx.setHoveredUnit(target.hoveredUnit)
}

/** Arm the 500ms (`0x1F4`) warp-tile hover debounce after a room/area transition (`D2Client 0x6FB01F1B -> 0x6FB01470`). */
export function notifyRoomChanged(ctx: CommandMapperContext, nowMs = Date.now()): void {
  ctx.warpHoverDebounceArmed = true
  ctx.warpHoverDebounceUntilMs = nowMs + 500
}

/**
 * Test if unit's screen-space bounding box contains `(screenX, screenY)`.
 * Follows 1.13c `D2Client.dll` `0x6fb01e80` (`HoverUpdate`):
 * - Sticky selection (`0x6fb01ec0..0x6fb01eef`) keeps ANY previously hovered unit still passing hit-test
 *   (dropping `UNIT_ITEM` when `/nopickup` or Alt is active).
 * - 500ms (`0x1F4`) warp-tile hover debounce after room/area change (`0x6fb01f13..0x6fb01f28` -> `0x6fb01470`).
 * - Closed-door occlusion priority (`0x6fb020c4..0x6fb0210b` -> `0x6fb01230`/`0x6fb012e0`): a closed door
 *   strictly separating player and a non-object target beats units behind it.
 * - Base priority (`0x6fba2190`), breaking ties by smallest squared distance to the **local player** (`0x6fb010b0`).
 */
export function findUnitAtScreenPoint(ctx: CommandMapperContext, screenX: number, screenY: number, nowMs = Date.now()): ClientUnit | null {
  const panelShiftX = syncCameraState(ctx)
  const localPlayerId = ctx.world.selfId
  const predSnap = ctx.predictor?.getSnapshot()
  const selfX =
    predSnap && (predSnap.x !== 0 || predSnap.y !== 0) ? predSnap.x : ctx.world.self.x
  const selfY =
    predSnap && (predSnap.x !== 0 || predSnap.y !== 0) ? predSnap.y : ctx.world.self.y

  // 1.13c D2Client 0x6FB01F13..0x6FB01F28: detect room/area change and arm 500ms warp-tile hover debounce.
  const revealedRoomKey =
    typeof ctx.world.resolveRoomKeyAt === 'function'
      ? ctx.world.resolveRoomKeyAt(selfX, selfY)
      : null
  const activeRoomTag = revealedRoomKey
    ? `area:${ctx.world.areaId}:r:${revealedRoomKey}`
    : `area:${ctx.world.areaId}`
  if (ctx.lastHoverRoomKey !== '' && activeRoomTag !== ctx.lastHoverRoomKey) {
    ctx.warpHoverDebounceArmed = true
    ctx.warpHoverDebounceUntilMs = nowMs + 500
  }
  ctx.lastHoverRoomKey = activeRoomTag
  if (ctx.warpHoverDebounceArmed && nowMs >= ctx.warpHoverDebounceUntilMs) {
    ctx.warpHoverDebounceArmed = false
  }
  const leftSkill = ctx.hudModel ? ctx.hudModel.leftSkillId : ctx.hudManager.hotkeys.leftSkillId
  const rightSkill = ctx.hudModel ? ctx.hudModel.rightSkillId : ctx.hudManager.hotkeys.rightSkillId
  const equippedSkills = [
    ctx.world.self.leftSkill,
    ctx.world.self.rightSkill,
    leftSkill,
    rightSkill,
  ]
  const canTargetCorpse = equippedSkills.some((s) => CORPSE_TARGET_SKILL_IDS.has(s))

  const isSelectableCandidate = (unit: ClientUnit): boolean => {
    if (unit.hidden || unit.clientNoDraw) {
      return false
    }
    // 1.13c D2Client 0x6FB5693B: reject client-only units (dwFlags bit 21 = 0x200000).
    if ((unit.flags & 0x200000) !== 0) {
      return false
    }
    // 1.13c D2Client 0x6FB568E0: require flagsEx bit 7 (0x80) when explicitly cleared.
    if (typeof unit.flagsEx === 'number' && (unit.flagsEx & 0x80) === 0) {
      return false
    }
    const skillTargetsPetOrAlly = (u: ClientUnit): boolean =>
      equippedSkills.some(
        (s) =>
          ctx.isSkillTargetOwnedPet113c(u, s, ctx.world) ||
          ctx.isSkillTargetAlliedUnit113c(u, s, ctx.world),
      )
    if (unit.unitType === 'player') {
      if (localPlayerId !== 0 && unit.id === localPlayerId) {
        return false
      }
      // 1.13c D2Client 0x6FB56321 / 0x6FB4DC30: dead player corpse requires own corpse OR loot-permit bit 0x01.
      if (ctx.isPlayerCorpse(unit)) {
        return ctx.isPlayerCorpseSelectable113c(unit, ctx.world)
      }
      // 1.13c D2Client 0x6FB562A0: in town, living remote players are selectable (trade/interact);
      // outside town, living remote players require hostility (bit 0x08) OR same-party TargetAlly skill.
      if (
        !ctx.isTownArea() &&
        !ctx.isPlayerHostile(unit) &&
        !equippedSkills.some((s) => ctx.isSkillTargetAlliedUnit113c(unit, s, ctx.world))
      ) {
        return false
      }
    } else if (unit.unitType === 'item') {
      // /nopickup (0x6FBCC2F0): HoverUpdate 0x6fb01e80 never selects ground items while it is set.
      if (ctx.world.noPickup) {
        return false
      }
      // D2Client.dll 0x6FB56B99..0x6FB56BA3: UNIT_ITEM sprite hit-test requires mode === 3 AND !UI_HOLDALT.
      if (unit.mode !== 3 || ctx.altHeld) {
        return false
      }
    } else if (unit.unitType === 'object') {
      if (!isObjectSelectableInMode(unit.classId, unit.mode)) {
        return false
      }
    } else if (unit.unitType === 'monster') {
      if (unit.selectableCleared === true || unit.states?.has(0x8f)) {
        return false
      }
      // 1.13c Submerge (#176 CltSt[37] `0x6FB069C0`: `dwFlags &= ~0x0E`) & MagottDown (#162 CltSt[33] `0x6FB06BB0`):
      // units whose 0x0E targetability bits are cleared (or spawned submerged in MONMODE_SEQUENCE) are non-targetable.
      if (!ctx.isMonsterDead(unit) && isUnitTargetableCleared113c(unit)) {
        return false
      }
      // 1.13c SelectProc 0x6FB56250 (sandleaper baseId 0x4E = 78..82): non-selectable in mode 14/leap-hide.
      if (
        unit.classId >= 78 &&
        unit.classId <= 82 &&
        unit.mode === 14
      ) {
        return false
      }
      // 1.13c D2Client 0x6FB56491..0x6FB564B0: check MonStats2.alSel (bit 4) BEFORE noSel (bit 5)!
      const hasAlSel = hasMonStats2Flag(unit.classId, MONSTATS2_FLAGINDEX.ALSEL)
      if (!hasAlSel && !unit.isNpc && !isTownNpcHcIdx(unit.classId)) {
        if (hasMonStats2Flag(unit.classId, MONSTATS2_FLAGINDEX.NOSEL)) {
          return false
        }
        if (
          !ctx.isMonsterDead(unit) &&
          unit.classId >= 0 &&
          unit.classId < MONSTATS2_FLAGS_BY_HCIDX.length &&
          MONSTATS2_FLAGS_BY_HCIDX[unit.classId] != null &&
          !hasMonStats2Flag(unit.classId, MONSTATS2_FLAGINDEX.ISSEL)
        ) {
          return false
        }
      }
      if (ctx.isFriendlySummonOrPet(unit)) {
        if (ctx.isTownArea()) {
          // 1.13c D2Client 0x6FB56363: in town, monster pets require SkillIsTargetOwnedPet (0x6FB551F0).
          if (!equippedSkills.some((s) => ctx.isSkillTargetOwnedPet113c(unit, s, ctx.world))) {
            return false
          }
        } else if (!ctx.isPlayerHostile(unit) && !skillTargetsPetOrAlly(unit)) {
          return false
        }
      }
      if (ctx.isDeadOutOfReach(unit, canTargetCorpse)) {
        return false
      }
    }
    return true
  }

  const testUnit = (unit: ClientUnit): boolean => {
    // 1.13c D2Client 0x6FB56C80..0x6FB56C86: Barbarian (type==0, classId==4) in mode 18 (Whirlwind/Seq) auto-hits.
    if (unit.unitType === 'player' && unit.classId === 4 && unit.mode === 18) {
      return true
    }
    const hb = typeof unit.getHitBox === 'function'
      ? unit.getHitBox()
      : (unit.hitBox ?? { left: -24, top: -48, width: 48, height: 48 })
    if (hb.width <= 0 || hb.height <= 0) {
      return false
    }
    const pos = cameraSubtileToScreen(ctx, unit.x, unit.y, panelShiftX)
    // 1.13c D2Client 0x6FB557E0 (WarpIsPointInClickArea): inclusive [SelectX, SelectX+SelectDX] x [SelectY, SelectY+SelectDY].
    if (unit.unitType === 'tile') {
      return (
        screenX >= pos.x + hb.left &&
        screenX <= pos.x + hb.left + hb.width &&
        screenY >= pos.y + hb.top &&
        screenY <= pos.y + hb.top + hb.height
      )
    }
    // 1.13c D2Client 0x6FB1A677 / 0x6FB56CC1: half-open [left, left+width) == inclusive [left, left+width-1].
    return (
      screenX >= pos.x + hb.left &&
      screenX < pos.x + hb.left + hb.width &&
      screenY >= pos.y + hb.top &&
      screenY < pos.y + hb.top + hb.height
    )
  }

  // 1. Sticky current selection (`0x6fb01ec0..0x6fb01eef`): retain ANY previously hovered unit that still
  // passes HitTest(u, x, y, 1) and selectable checks (incl. objects -6, items -4, corpses -8), dropping
  // UNIT_ITEM when /nopickup (`0x6fbcc2f0`) or Alt-label mode is active and skipping debounced warps.
  if (
    ctx.hoveredUnit &&
    !(ctx.hoveredUnit.unitType === 'tile' && ctx.warpHoverDebounceArmed && nowMs < ctx.warpHoverDebounceUntilMs) &&
    (!ctx.altHeld || ctx.hoveredUnit.unitType === 'item') &&
    ctx.world.getUnit(ctx.hoveredUnit.unitType, ctx.hoveredUnit.id) === ctx.hoveredUnit &&
    isSelectableCandidate(ctx.hoveredUnit) &&
    testUnit(ctx.hoveredUnit)
  ) {
    return ctx.hoveredUnit
  }

  let bestUnit: ClientUnit | null = null
  let bestScore = -Infinity
  let bestPlayerDistSq = Infinity

  for (const unitType of [1, 0, 5, 4, 2] as const) {
    for (const unit of ctx.world.getUnitsByType(unitType)) {
      if (unitType === 5 && ctx.warpHoverDebounceArmed && nowMs < ctx.warpHoverDebounceUntilMs) {
        continue
      }
      if (!isSelectableCandidate(unit)) continue
      if (!testUnit(unit)) continue
      const score = computeHoverPriority113c(ctx, unit)
      // D2Client.dll 0x6FB010B0..0x6FB010E2 (`D2Common.#10651` X, `#11142` Y): squared isometric screen-pixel distance.
      const playerDistSq = unitScreenPixelDistSq113c(unit.x, unit.y, selfX, selfY)
      if (bestUnit === null) {
        bestUnit = unit
        bestScore = score
        bestPlayerDistSq = playerDistSq
        continue
      }
      // D2Client.dll 0x6FB020C4..0x6FB0210B (`0x6FB01230`/`0x6FB012E0`): a closed door (`IsDoor != 0`,
      // `mode === 0`) strictly separating the local player and a non-object unit takes hover precedence
      // over that occluded unit behind the door.
      if (unit.unitType !== 'object' && bestUnit.unitType === 'object') {
        if (isClosedDoorSeparatingPlayerAndUnit113c(bestUnit, unit, selfX, selfY)) {
          continue
        }
      } else if (unit.unitType === 'object' && bestUnit.unitType !== 'object') {
        if (isClosedDoorSeparatingPlayerAndUnit113c(unit, bestUnit, selfX, selfY)) {
          bestUnit = unit
          bestScore = score
          bestPlayerDistSq = playerDistSq
          continue
        }
      }
      if (
        score > bestScore ||
        (score === bestScore && playerDistSq < bestPlayerDistSq)
      ) {
        bestUnit = unit
        bestScore = score
        bestPlayerDistSq = playerDistSq
      }
    }
  }

  return bestUnit
}

/**
 * Convert screen coordinates `(screenX, screenY)` (in canvas pixels, supporting
 * any registered `ViewportProfile`) to world subtile coordinates and hit-test units.
 */
export function resolvePointerTarget(ctx: CommandMapperContext, screenX: number, screenY: number, _hitRadiusSubtiles = 2.5): PointerWorldTarget {
  const panelShiftX = syncCameraState(ctx)
  const subtile = cameraScreenToSubtile(ctx, screenX, screenY, panelShiftX)

  // 1. Hit-test visible ground item label plaques (`Alt` or hovered item label boxes)
  const labelBoxes = ctx.hudManager.groundItemLabelBoxes
  if (labelBoxes && labelBoxes.length > 0) {
    for (let i = labelBoxes.length - 1; i >= 0; i--) {
      const box = labelBoxes[i]!
      if (
        screenX >= box.x &&
        screenX <= box.x + box.width &&
        screenY >= box.y &&
        screenY <= box.y + box.height
      ) {
        const itemUnit = ctx.world.getUnit('item', box.id)
        if (itemUnit && itemUnit.mode !== 5) {
          return {
            subtileX: subtile.x,
            subtileY: subtile.y,
            hoveredUnit: itemUnit,
          }
        }
      }
    }
  }

  // 2. Hit-test world units using screen-space bounding box (1.13c HoverUpdate 0x6fb01e80 -> HitTest 0x6fb568e0)
  const screenUnit = ctx.findUnitAtScreenPoint(screenX, screenY)
  return {
    subtileX: subtile.x,
    subtileY: subtile.y,
    hoveredUnit: screenUnit,
  }
}

/**
 * Pick the closest interactive unit within `radiusSubtiles` of `(subtileX, subtileY)`.
 * Excludes the local player unit, friendly summons/pets/traps, monsters with state `0x8F`,
 * and dead/corpse monsters unless corpse skill is active.
 */
export function pickUnitAtSubtile(
  ctx: CommandMapperContext,
  subtileX: number,
  subtileY: number,
  radiusSubtiles = 2.5,
  altSubtileX?: number,
  altSubtileY?: number,
): ClientUnit | null {
  const localPlayerId = ctx.world.selfId
  const radiusSq = radiusSubtiles * radiusSubtiles
  let bestUnit: ClientUnit | null = null
  let bestScore = -Infinity
  let bestDistSq = radiusSq
  const hasAlt = altSubtileX !== undefined && altSubtileY !== undefined
  const leftSkill = ctx.hudModel ? ctx.hudModel.leftSkillId : ctx.hudManager.hotkeys.leftSkillId
  const rightSkill = ctx.hudModel ? ctx.hudModel.rightSkillId : ctx.hudManager.hotkeys.rightSkillId
  const canTargetCorpse =
    CORPSE_TARGET_SKILL_IDS.has(ctx.world.self.leftSkill) ||
    CORPSE_TARGET_SKILL_IDS.has(ctx.world.self.rightSkill) ||
    CORPSE_TARGET_SKILL_IDS.has(leftSkill) ||
    CORPSE_TARGET_SKILL_IDS.has(rightSkill)
  const canTargetAllyOrPet =
    ALLY_OR_PET_TARGET_SKILL_IDS.has(ctx.world.self.leftSkill) ||
    ALLY_OR_PET_TARGET_SKILL_IDS.has(ctx.world.self.rightSkill) ||
    ALLY_OR_PET_TARGET_SKILL_IDS.has(leftSkill) ||
    ALLY_OR_PET_TARGET_SKILL_IDS.has(rightSkill)

  const candidateTypes = [1, 0, 5, 4, 2] as const
  for (const unitType of candidateTypes) {
    for (const unit of ctx.world.getUnitsByType(unitType)) {
      if (unit.hidden || unit.clientNoDraw) {
        continue
      }
      if (unitType === 0) {
        if (localPlayerId !== 0 && unit.id === localPlayerId) {
          continue
        }
        if (
          !ctx.isPlayerCorpse(unit) &&
          !ctx.isTownArea() &&
          !ctx.isPlayerHostile(unit) &&
          !canTargetAllyOrPet &&
          (ctx.world.party?.get(unit.id)?.hostile === false ||
            (unit as { hostile?: boolean }).hostile === false)
        ) {
          continue
        }
      }
      if (unitType === 4 && unit.mode === 5) {
        continue
      }
      if (unitType === 2 && !isObjectSelectableInMode(unit.classId, unit.mode)) {
        continue
      }
      if (unitType === 1) {
        if (unit.states?.has(0x8f)) {
          continue
        }
        if (!unit.isNpc && !isTownNpcHcIdx(unit.classId)) {
          if (hasMonStats2Flag(unit.classId, MONSTATS2_FLAGINDEX.NOSEL)) {
            continue
          }
          if (
            !ctx.isMonsterDead(unit) &&
            unit.classId >= 0 &&
            unit.classId < MONSTATS2_FLAGS_BY_HCIDX.length &&
            MONSTATS2_FLAGS_BY_HCIDX[unit.classId] != null &&
            !hasMonStats2Flag(unit.classId, MONSTATS2_FLAGINDEX.ISSEL)
          ) {
            continue
          }
        }
        if (ctx.isFriendlySummonOrPet(unit) && !canTargetAllyOrPet) {
          continue
        }
        if (ctx.isDeadOutOfReach(unit, canTargetCorpse)) {
          continue
        }
      }
      let unitSubX = unit.x
      let unitSubY = unit.y
      if (unitType === 5) {
        const hb =
          typeof (unit as { getHitBox?: () => { left: number; top: number; width: number; height: number } })
            .getHitBox === 'function'
            ? unit.getHitBox()
            : unit.hitBox
        if (hb) {
          const ox = hb.left + hb.width / 2
          const oy = hb.top + hb.height / 2
          unitSubX += (ox / 16 + oy / 8) / 2
          unitSubY += (oy / 8 - ox / 16) / 2
        }
      }
      const dx = unitSubX - subtileX
      const dy = unitSubY - subtileY
      const d2Primary = dx * dx + dy * dy
      const d2 = hasAlt
        ? Math.min(d2Primary, (unitSubX - altSubtileX!) ** 2 + (unitSubY - altSubtileY!) ** 2)
        : d2Primary
      const objMeta = unitType === 2 ? CANONICAL_113C_OBJECTS[unit.classId] : undefined
      const objMaxSpan = objMeta ? Math.max(objMeta.sizeX ?? 0, objMeta.sizeY ?? 0) : 0
      const isLargeInteractiveObj =
        unitType === 2 &&
        (objMaxSpan > 2 ||
          unit.classId === 59 ||
          unit.classId === 60 ||
          unit.classId === 342 ||
          unit.classId === 563 ||
          unit.classId === 565 ||
          unit.classId === 566 ||
          unit.classId === 569 ||
          WAYPOINT_CLASS_IDS_113C.has(unit.classId) ||
          Boolean(objMeta?.isDoor))
      const minObjRadius = Math.max(4, objMaxSpan / 2 + 1.5)
      const effRadiusSq = isLargeInteractiveObj
        ? Math.max(radiusSq, minObjRadius * minObjRadius)
        : radiusSq
      if (d2 <= effRadiusSq) {
        const score = computeHoverPriority113c(ctx, unit)
        if (bestUnit === null || score > bestScore || (score === bestScore && d2 < bestDistSq)) {
          bestScore = score
          bestDistSq = d2
          bestUnit = unit
        }
      }
    }
  }

  return bestUnit
}

/**
 * Returns true if `(screenX, screenY)` is intercepted by the HUD (any `ViewportProfile`)
 * or an external UI overlay.
 */
export function isPointIntercepted(ctx: CommandMapperContext, screenX: number, screenY: number): boolean {
  if (ctx.isExternalUiIntercepted?.(screenX, screenY)) {
    return true
  }
  return ctx.hudManager.isPointInterceptedByHud(screenX, screenY)
}

// ─── Mouse / Pointer Input Handlers ──────────────────────────

/**
 * Explicitly set or clear the currently hovered world unit and sync HUD monster target.
 */
export function setHoveredUnit(ctx: CommandMapperContext, unit: ClientUnit | null): void {
  ctx.hoveredUnit = unit
  if (
    unit &&
    unit.unitType === 'monster' &&
    !ctx.isTownOrInteractiveNpc(unit) &&
    !ctx.isFriendlySummonOrPet(unit) &&
    !ctx.isMonsterDead(unit)
  ) {
    ctx.hudModel?.setHoveredMonster(unit.id)
  } else {
    ctx.hudModel?.setHoveredMonster(null)
  }
}

/**
 * 1.13c D2Client `0x6FACABAD` / `0x6FACACBF` / `0x6FACADD3` (`D2Common.#10324(player, target, 0x804)`):
 * Checks whether a solid wall / missile-barrier (`0x804`) blocks direct line-of-sight between
 * `(fromX, fromY)` and `(toX, toY)` before immediate interaction.
 */
export function getPendingMoveTargetRef(ctx: CommandMapperContext): UnitRef | undefined {
  if (ctx.pendingNpcInteractId !== null) {
    return { unitType: UNIT_TYPE_TO_ID.monster, id: ctx.pendingNpcInteractId }
  }
  if (ctx.pendingObjectInteractId !== null) {
    return { unitType: UNIT_TYPE_TO_ID.object, id: ctx.pendingObjectInteractId }
  }
  if (ctx.pendingPlayerInteractId !== null) {
    return { unitType: UNIT_TYPE_TO_ID.player, id: ctx.pendingPlayerInteractId }
  }
  if (ctx.pendingItemPickupId !== null) {
    return { unitType: UNIT_TYPE_TO_ID.item, id: ctx.pendingItemPickupId }
  }
  if (ctx.pendingWarpInteractId !== null) {
    return { unitType: UNIT_TYPE_TO_ID.tile, id: ctx.pendingWarpInteractId }
  }
  return undefined
}

/**
 * 1.13c D2Client `0x6FACABAD` / `0x6FACACBF` / `0x6FACADD3` (`D2Common.#10324(player, target, 0x804)`):
 * Checks whether a solid wall / missile-barrier (`0x804`) blocks direct line-of-sight between
 * `(fromX, fromY)` and `(toX, toY)` across multi-level collision words (including dynamic doors)
 * using exact `COLLISION_RayTrace113c` (`0x6FD9AD20`) stepping.
 */
export function isInteractionLosBlocked0x804(
  ctx: CommandMapperContext,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  fromSize = 0,
  toSize = 0,
): boolean {
  const x0 = toSubTileInt(fromX)
  const y0 = toSubTileInt(fromY)
  const x1 = toSubTileInt(toX)
  const y1 = toSubTileInt(toY)
  if (x0 === x1 && y0 === y1) return false
  const hasWorldCollision =
    typeof ctx.world.hasCollisionData === 'function' && ctx.world.hasCollisionData()
  const baseLv = hasWorldCollision ? null : ctx.levelViewAt(fromX, fromY)
  if (!hasWorldCollision && (!baseLv || !baseLv.collision || baseLv.collision.length === 0)) {
    return false
  }
  const isBlocked = (cx: number, cy: number): boolean => {
    if (hasWorldCollision) {
      return (ctx.world.getSubTileCollisionWord113c(cx, cy) & 0x0804) !== 0
    }
    const v = ctx.levelViewAt(cx, cy) ?? baseLv!
    if (!v.collision || v.collision.length === 0) return false
    return (getCollisionWorldSubTile(v, cx, cy) & 0x0804) !== 0
  }
  if (fromSize > 0 || toSize > 0) {
    return !hasMeleeLineOfSight113c(x0, y0, fromSize, x1, y1, toSize, isBlocked)
  }
  return COLLISION_RayTrace113c(x0, y0, x1, y1, isBlocked)
}

export function isWithinInteractionMeleeRange(
  ctx: CommandMapperContext,
  selfX: number,
  selfY: number,
  targetUnit: ClientUnit,
  phase: NpcInteractPhase113c = 'click',
  world: ClientWorld = ctx.world,
): boolean {
  if (!Number.isFinite(selfX) || !Number.isFinite(selfY) || !Number.isFinite(targetUnit.x) || !Number.isFinite(targetUnit.y)) {
    return false
  }
  // 1.13c D2Common.#10594 (0x6fd81051) / #10162: integer part of 16.16 fixed-point coordinates.
  const sx = Math.trunc(selfX)
  const sy = Math.trunc(selfY)
  const tx = Math.trunc(targetUnit.x)
  const ty = Math.trunc(targetUnit.y)
  if (targetUnit.unitType === 'tile' || (targetUnit as { kind?: unknown }).kind === 'warp') {
    return isWarpInInteractRange113c(sx, sy, tx, ty)
  }
  if (targetUnit.unitType === 'object') {
    return isObjectInInteractRange113c(sx, sy, 2, tx, ty, targetUnit.classId)
  }
  if (targetUnit.unitType === 'player' || targetUnit.unitType === 'item') {
    // 1.13c D2Client 0x6FACACBF / 0x6FACADD3: D2Common #10407(target, player) <= 2 (never throws RangeError).
    const targetSizeX = targetUnit.unitType === 'player' ? 2 : 0
    return D2Common_10399_AtSubtiles(tx, ty, targetSizeX, sx, sy, 2) <= 2
  }
  if (targetUnit.unitType !== 'monster') {
    return false
  }
  const validMonClass =
    Number.isInteger(targetUnit.classId) &&
    targetUnit.classId >= 0 &&
    targetUnit.classId < 734
  return isNpcInInteractRange113c({
    phase,
    interact: validMonClass && monsterHasInteractFlag113c(targetUnit.classId),
    playerX: sx,
    playerY: sy,
    npcX: tx,
    npcY: ty,
    npcSizeX: validMonClass ? world.getUnitSizeX(targetUnit) : 0,
  })
}

/**
 * 1.13c D2Client `GetSelectedUnit` (`0x6fb01a80` -> `HitTest(unit, 0, 0, 0)` `0x6fb568e0`):
 * When `gHasSelectedUnit` (`this.lockedTargetUnit`) is empty, returns `null` without modifying
 * `this.selectionLocked` (`0x6fb01a80..0x6fb01a87`, preserving empty-ground hold lock `0x6facb8f0`).
 * Otherwise re-validates the locked unit without testing cursor point-in-box (`bCursor = 0`). If
 * lookup returns null or `HitTest` fails (hidden, `clientNoDraw`, submerged/non-targetable, dead
 * without a `TargetCorpse` skill, airborne item `mode !== 3`, or non-selectable object mode),
 * clears BOTH `this.selectionLocked = false` (`0x6fbcc2f8`) and `this.lockedTargetUnit = null`
 * (`0x6fbcc2f4`) before returning `null` (`0x6fb01ac4..0x6fb01ad8`).
 * (Note: `/nopickup` `[0x6fbcc2f0]` is checked only in `0x6fb01e80` hover-pick at `0x6fb01edb` /
 * `0x6fb02011`, not inside `HitTest` `0x6fb568e0`.)
 */
export function resolveLockedHoldTarget113c(ctx: CommandMapperContext, skillId: number): ClientUnit | null {
  const locked = ctx.lockedTargetUnit
  if (!locked) return null
  const clearLock = (): null => {
    ctx.lockedTargetUnit = null
    ctx.selectionLocked = false
    if (ctx.hoveredUnit?.unitType === locked.unitType && ctx.hoveredUnit?.id === locked.id) {
      ctx.hoveredUnit = null
    }
    return null
  }
  const liveUnit = ctx.world.getUnit(locked.unitType, locked.id)
  if (!liveUnit || liveUnit.hidden || liveUnit.clientNoDraw || liveUnit.selectableCleared || (liveUnit.flags & 0x200000) !== 0) {
    return clearLock()
  }
  if (liveUnit.unitType === 'item') {
    if (liveUnit.mode !== 3 || ctx.altHeld || (liveUnit.flags !== 0 && (liveUnit.flags & 0x02) === 0)) {
      return clearLock()
    }
  } else if (liveUnit.unitType === 'monster') {
    if (liveUnit.states?.has(0x8f)) {
      return clearLock()
    }
    if (!ctx.isMonsterDead(liveUnit) && isUnitTargetableCleared113c(liveUnit)) {
      return clearLock()
    }
    if (liveUnit.classId >= 78 && liveUnit.classId <= 82 && liveUnit.mode === 14) {
      return clearLock()
    }
    if (TARGET_CORPSE_SKILL_IDS_113C.has(skillId)) {
      if (!ctx.isValidSkillTargetUnit(liveUnit, skillId)) {
        return clearLock()
      }
    } else if (
      ctx.isDeadOutOfReach(liveUnit, CORPSE_TARGET_SKILL_IDS.has(skillId))
    ) {
      return clearLock()
    }
  } else if (liveUnit.unitType === 'player') {
    if (liveUnit.dead || liveUnit.mode === 0 || liveUnit.mode === 17) {
      if (!TARGET_CORPSE_SKILL_IDS_113C.has(skillId) && !ctx.isPlayerCorpseSelectable113c(liveUnit)) {
        return clearLock()
      }
    }
  } else if (liveUnit.unitType === 'object') {
    if (!isObjectSelectableInMode(liveUnit.classId, liveUnit.mode)) {
      return clearLock()
    }
  }
  ctx.lockedTargetUnit = liveUnit
  return liveUnit
}

/**
 * Returns the live world sub-tile coordinates under `(screenX, screenY)`.
 */
export function resolveLiveCursorSubtile(ctx: CommandMapperContext, screenX: number, screenY: number): { readonly x: number; readonly y: number } {
  const panelShiftX = syncCameraState(ctx)
  return cameraScreenToSubtile(ctx, screenX, screenY, panelShiftX)
}
