/**
 * Forward cone auto-target scoring and ground target/vector-aim reticle overlay.
 */

import type { D2FontRenderer } from '../font.ts'
import type { TouchControlsContext } from './touch-context.ts'
import {
  DEFAULT_CONE_HALF_ANGLE_RAD,
  DEFAULT_CONE_MAX_SCREEN_RANGE,
  DEFAULT_INTERACT_MAX_SCREEN_RANGE,
  type ConeInteractableCandidate,
  type ConeMonsterCandidate,
  type ConeTargetSelectionResult,
  type ScoredMonsterTarget,
} from './touch-types.ts'
import type { MonsterTargetHudInfo } from '../world-panels-context.ts'

function angularDistanceRad(a: number, b: number): number {
  let diff = (a - b) % (Math.PI * 2)
  if (diff > Math.PI) diff -= Math.PI * 2
  if (diff < -Math.PI) diff += Math.PI * 2
  return Math.abs(diff)
}

export function scoreConeMonsterCandidate(
  playerScreenX: number,
  playerScreenY: number,
  coneAngleRad: number,
  candidate: ConeMonsterCandidate,
  coneHalfAngleRad: number = DEFAULT_CONE_HALF_ANGLE_RAD,
  maxRangePx: number = DEFAULT_CONE_MAX_SCREEN_RANGE,
): ScoredMonsterTarget | null {
  if (candidate.isDead || candidate.hp <= 0) return null
  const dx = candidate.screenX - playerScreenX
  const dy = candidate.screenY - playerScreenY
  const distancePx = Math.hypot(dx, dy)
  if (!Number.isFinite(distancePx) || distancePx > maxRangePx) return null

  const targetAngle = distancePx > 1e-3 ? Math.atan2(dy, dx) : coneAngleRad
  const angleDiffRad = distancePx > 1e-3 ? angularDistanceRad(targetAngle, coneAngleRad) : 0

  const effectiveHalfAngle =
    distancePx <= 48 ? Math.max(coneHalfAngleRad, (75 * Math.PI) / 180) : coneHalfAngleRad
  if (angleDiffRad > effectiveHalfAngle) {
    return null
  }

  const distRatio = Math.max(0, 1 - distancePx / Math.max(1, maxRangePx))
  const alignRatio = Math.max(
    0,
    Math.cos((angleDiffRad / Math.max(1e-4, effectiveHalfAngle)) * (Math.PI / 2)),
  )

  let tierBonus = 0
  if (candidate.isBoss || candidate.isSuperUnique || candidate.isUnique) {
    tierBonus = 0.35
  } else if (candidate.isChampion) {
    tierBonus = 0.2
  }

  const score = distRatio * 0.85 + alignRatio * 0.15 + tierBonus
  return {
    candidate,
    score,
    distancePx,
    angleDiffRad,
  }
}

const DIRECTIONAL_AIM_SKILL_IDS = new Set<number>([
  28, 32, 51, 54, 56, 59, 62, 64, 78, 88, 143, 144, 229, 234, 244, 247, 261, 262, 271, 272, 276,
  277, 278,
])

export function isDirectionalAimSkill(skillId: number): boolean {
  return DIRECTIONAL_AIM_SKILL_IDS.has(skillId)
}

export function selectBestConeTargets(
  playerScreenX: number,
  playerScreenY: number,
  coneAngleRad: number,
  monsters: readonly ConeMonsterCandidate[],
  interactables: readonly ConeInteractableCandidate[] = [],
  coneHalfAngleRad: number = DEFAULT_CONE_HALF_ANGLE_RAD,
  maxMonsterRangePx: number = DEFAULT_CONE_MAX_SCREEN_RANGE,
  maxInteractRangePx: number = DEFAULT_INTERACT_MAX_SCREEN_RANGE,
  previousLockedUnitId: number | null = null,
): ConeTargetSelectionResult {
  let bestMonster: ScoredMonsterTarget | null = null
  for (let i = 0; i < monsters.length; i++) {
    const m = monsters[i]
    if (!m) continue
    const scored = scoreConeMonsterCandidate(
      playerScreenX,
      playerScreenY,
      coneAngleRad,
      m,
      coneHalfAngleRad,
      maxMonsterRangePx,
    )
    if (!scored) continue
    const effectiveScore =
      previousLockedUnitId !== null && m.unitId === previousLockedUnitId
        ? scored.score + 0.15
        : scored.score
    const candidateWithSticky: ScoredMonsterTarget =
      effectiveScore === scored.score ? scored : { ...scored, score: effectiveScore }
    if (bestMonster === null || candidateWithSticky.score > bestMonster.score) {
      bestMonster = candidateWithSticky
    }
  }

  let bestInteractable: ConeInteractableCandidate | null = null
  let bestInteractScore = -Infinity
  for (let i = 0; i < interactables.length; i++) {
    const item = interactables[i]
    if (!item) continue
    const dx = item.screenX - playerScreenX
    const dy = item.screenY - playerScreenY
    const dist = Math.hypot(dx, dy)
    if (!Number.isFinite(dist) || dist > maxInteractRangePx) continue
    const angleDiff = dist > 1e-3 ? angularDistanceRad(Math.atan2(dy, dx), coneAngleRad) : 0
    const inForwardCone = angleDiff <= coneHalfAngleRad * 1.25
    const distScore = 1 - dist / Math.max(1, maxInteractRangePx)
    const qualityScore = (item.qualityRank ?? 1) * 0.12
    const coneBonus = inForwardCone ? 0.2 : 0
    const totalScore = distScore + qualityScore + coneBonus
    if (totalScore > bestInteractScore) {
      bestInteractScore = totalScore
      bestInteractable = item
    }
  }

  return {
    lockedMonster: bestMonster,
    lockedInteractable: bestInteractable,
    coneAngleRad,
    coneHalfAngleRad,
  }
}

export function toMonsterTargetHudInfo(candidate: ConeMonsterCandidate): MonsterTargetHudInfo {
  const rank: MonsterTargetHudInfo['rank'] = candidate.isBoss
    ? 'boss'
    : candidate.isSuperUnique
      ? 'superunique'
      : candidate.isUnique
        ? 'unique'
        : candidate.isChampion
          ? 'champion'
          : 'normal'
  return {
    unitId: candidate.unitId,
    name: candidate.name,
    hp: Math.max(0, candidate.hp),
    maxHp: Math.max(1, candidate.maxHp),
    rank,
    isBoss: candidate.isBoss,
    isUndead: candidate.isUndead,
    isDemon: candidate.isDemon,
    modifiers: candidate.descriptors ? [...candidate.descriptors] : undefined,
    resists: candidate.resists,
  }
}

export function drawTouchWorldConeAndTargetOverlay(
  touch: TouchControlsContext,
  ctx: CanvasRenderingContext2D,
  font: D2FontRenderer,
  playerScreenX: number,
  playerScreenY: number,
): void {
  if (!touch.enabled) return
  const angle =
    touch.joystick.active && touch.joystick.magnitude > 0
      ? touch.joystick.angleRad
      : touch.lastFacingAngleRad

  ctx.save()
  if (touch.joystick.active || touch.lockedMonster !== null) {
    const coneLen = 210
    const startA = angle - touch.coneHalfAngleRad
    const endA = angle + touch.coneHalfAngleRad
    ctx.beginPath()
    ctx.moveTo(playerScreenX, playerScreenY)
    ctx.arc(playerScreenX, playerScreenY, coneLen, startA, endA)
    ctx.closePath()
    ctx.fillStyle = 'rgba(216, 184, 100, 0.08)'
    ctx.fill()

    ctx.strokeStyle = 'rgba(232, 200, 120, 0.35)'
    ctx.lineWidth = 1.2
    if (typeof ctx.setLineDash === 'function') {
      ctx.setLineDash([5, 5])
    }
    ctx.stroke()
    if (typeof ctx.setLineDash === 'function') {
      ctx.setLineDash([])
    }
  }

  if (touch.lockedMonster !== null) {
    const { screenX, screenY } = touch.lockedMonster.candidate
    ctx.save()
    ctx.translate(screenX, screenY)
    ctx.scale(1, 0.5)
    ctx.beginPath()
    ctx.arc(0, 0, 32, 0, Math.PI * 2)
    ctx.strokeStyle = 'rgba(229, 57, 53, 0.92)'
    ctx.lineWidth = 2.4
    ctx.stroke()

    ctx.beginPath()
    ctx.arc(0, 0, 23, 0, Math.PI * 2)
    ctx.strokeStyle = 'rgba(255, 213, 79, 0.85)'
    ctx.lineWidth = 1.5
    ctx.stroke()
    ctx.restore()

    font.drawText(ctx, '▼', Math.round(screenX), Math.round(screenY - 36), {
      font: 'font16',
      color: 'red',
      align: 'center',
    })
  }

  // Vector Aiming Ground Reticle when holding & dragging a directional skill
  if (touch.vectorAim && touch.vectorAim.active) {
    const { targetScreenX, targetScreenY } = touch.vectorAim
    ctx.save()
    ctx.beginPath()
    ctx.moveTo(playerScreenX, playerScreenY)
    ctx.lineTo(targetScreenX, targetScreenY)
    ctx.strokeStyle = 'rgba(79, 195, 247, 0.48)'
    ctx.lineWidth = 1.5
    if (typeof ctx.setLineDash === 'function') {
      ctx.setLineDash([4, 4])
    }
    ctx.stroke()
    if (typeof ctx.setLineDash === 'function') {
      ctx.setLineDash([])
    }
    ctx.translate(targetScreenX, targetScreenY)
    ctx.scale(1, 0.5)
    ctx.beginPath()
    ctx.arc(0, 0, 36, 0, Math.PI * 2)
    ctx.strokeStyle = 'rgba(79, 195, 247, 0.92)'
    ctx.lineWidth = 2.2
    ctx.stroke()
    ctx.restore()
  }
  ctx.restore()
}
