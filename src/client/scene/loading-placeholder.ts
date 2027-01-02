import { getMonsterCofHitBox113c } from '../../common/units/cof-boxes-113c.ts'
import { MONSTATS_113C_ROWS } from '../../common/units/monstats-113c-data.ts'
import { getMonsterKindByClassId } from '../../common/units/monsters-data.ts'
import { reportPreloadMiss } from '../config/missing-art.ts'
import type { SpriteRenderer } from '../render/renderer.ts'
import type { SceneUnitDrawable } from '../view/unit-drawables.ts'
import { FEET_HEIGHT } from './scene-runtime-state.ts'
import { SHADOW_TINT, shouldDrawUnitShadow113c, STATE_INVIS_113C, unitHasState113c } from './unit-shadows.ts'

/**
 * Visible temporary silhouette + ground-shadow placeholder for alive, visible monsters (or
 * shapeshifted players) whose `.r8` sprite pack is still `'loading'` (#1775).
 *
 * Sized directly from `MONSTER_COF_BOXES_113C` (`getMonsterCofHitBox113c`) so giant bosses like
 * Lister (`#571`, `monster-43-hth.r8` 16.4 MB) or Diablo (`#243`) are immediately visible,
 * targetable, and reactive to hit/tint feedback until the `.r8` pack finishes decoding on a
 * subsequent frame — while never polluting `window.__d2MissingArt` permanent error checks.
 */
export function drawLoadingMonsterPlaceholder113c(
  renderer: SpriteRenderer,
  unit: SceneUnitDrawable,
  effectiveClassId: number,
  nowMs: number,
): void {
  if (unit.isCorpse || Boolean((unit as { dead?: boolean }).dead)) return
  if (unit.unitKind === 'player') {
    if (unit.mode === 0 || unit.mode === 17) return
  } else if (unit.mode === 0 || unit.mode === 12) {
    return
  }
  if (unitHasState113c(unit, STATE_INVIS_113C)) return

  const monRow = MONSTATS_113C_ROWS[effectiveClassId]
  const rawTok = (
    unit.token && !unit.token.startsWith('MON_') ? unit.token : (monRow?.code ?? '')
  )
    .trim()
    .toLowerCase()
  // Skip 1.13c invisible controller/trap dummy tokens (`K9`, `9A`, `mephistospirit` #401).
  if (rawTok === 'k9' || rawTok === '9a' || effectiveClassId === 401) return
  const mk = getMonsterKindByClassId(effectiveClassId)
  if (mk?.nameKey?.toLowerCase() === 'dummy') return

  reportPreloadMiss(
    'monster',
    String(effectiveClassId),
    `Monster art loading for classId=${effectiveClassId} token=${rawTok || unit.token}`,
  )

  const canSolidQuad = typeof renderer.drawSolidQuad === 'function'
  const canSolid = typeof renderer.drawSolid === 'function'
  if (!canSolidQuad && !canSolid) return

  const hitBox =
    unit.hitBox ??
    getMonsterCofHitBox113c(effectiveClassId, unit.mode, undefined, rawTok || undefined)
  // Strip ±16px 1.13c HitTest padding and clamp wide wing/weapon/tail sweeps to core torso bounds.
  const rawW = Math.max(24, hitBox.width - 32)
  const rawH = Math.max(36, hitBox.height - 32)
  const bodyW = Math.max(28, Math.min(72, Math.round(rawW * 0.44)))
  const bodyH = Math.max(40, Math.min(112, Math.round(rawH * 0.72)))
  const altitude = unit.altitude ?? 0
  const boxCenterOffsetX = hitBox.left + hitBox.width * 0.5
  const centerX = Math.round(unit.worldX + Math.max(-12, Math.min(12, boxCenterOffsetX * 0.25)))
  const feetY = Math.round(unit.worldY + FEET_HEIGHT * 0.5)
  const drawY = feetY - bodyH - altitude

  if (shouldDrawUnitShadow113c(unit)) {
    const shadowHalfW = Math.max(15, Math.round(bodyW * 0.56))
    const shadowHalfH = Math.max(8, Math.round(shadowHalfW * 0.5))
    if (canSolidQuad) {
      renderer.drawSolidQuad(
        unit.worldX,
        unit.worldY - shadowHalfH,
        unit.worldX + shadowHalfW,
        unit.worldY,
        unit.worldX - shadowHalfW,
        unit.worldY,
        unit.worldX,
        unit.worldY + shadowHalfH,
        SHADOW_TINT,
        { blendMode: 'normal' },
      )
    } else if (canSolid) {
      renderer.drawSolid(
        Math.round(unit.worldX - shadowHalfW),
        Math.round(unit.worldY - shadowHalfH),
        shadowHalfW * 2,
        shadowHalfH * 2,
        SHADOW_TINT,
        { blendMode: 'normal' },
      )
    }
  }

  const rawRank = unit as {
    readonly isUnique?: boolean | undefined
    readonly isSuperUnique?: boolean | undefined
    readonly superUniqueId?: number | undefined
    readonly bossMods?: readonly number[] | undefined
  }
  const isBossOrUnique = Boolean(
    rawRank.isUnique ||
      rawRank.isSuperUnique ||
      (rawRank.superUniqueId !== undefined && rawRank.superUniqueId >= 0) ||
      (rawRank.bossMods && rawRank.bossMods.length > 0),
  )
  const isHitRecovery = unit.unitKind === 'monster' && unit.mode === 4
  const [r, g, b]: readonly [number, number, number] = isHitRecovery
    ? [1.0, 0.92, 0.78]
    : unit.tintColor
      ? [unit.tintColor[0] / 255, unit.tintColor[1] / 255, unit.tintColor[2] / 255]
      : isBossOrUnique
        ? [0.88, 0.68, 0.3]
        : [0.46, 0.62, 0.8]

  const pulse = 0.9 + 0.1 * Math.sin(nowMs * 0.008)
  const hoverScale = unit.isHovered ? 1.18 : 1.0
  const shadowCoreAlpha = Math.min(0.82, 0.68 * pulse * hoverScale)
  const rimAlpha = Math.min(0.42, (isHitRecovery ? 0.36 : 0.22) * pulse * hoverScale)
  const innerAlpha = Math.min(0.36, (isHitRecovery ? 0.3 : 0.18) * pulse * hoverScale)
  const coreTint: readonly [number, number, number, number] = isHitRecovery
    ? [0.36, 0.32, 0.26, shadowCoreAlpha]
    : [0.08 + r * 0.08, 0.09 + g * 0.08, 0.12 + b * 0.08, shadowCoreAlpha]

  const neckHalfW = Math.max(5, Math.round(bodyW * 0.15))
  const shoulderHalfW = Math.max(11, Math.round(bodyW * 0.44))
  const waistHalfW = Math.max(8, Math.round(bodyW * 0.28))
  const footHalfW = Math.max(9, Math.round(bodyW * 0.32))
  const headHalfW = Math.max(7, Math.round(bodyW * 0.21))
  const neckY = drawY + Math.round(bodyH * 0.22)
  const chestY = drawY + Math.round(bodyH * 0.36)
  const waistY = drawY + Math.round(bodyH * 0.68)
  const bottomY = feetY - altitude

  if (canSolidQuad) {
    // Subtle outer aura rim behind upper torso
    renderer.drawSolidQuad(
      centerX - neckHalfW - 2,
      neckY - 1,
      centerX + neckHalfW + 2,
      neckY - 1,
      centerX - shoulderHalfW - 2,
      chestY + 2,
      centerX + shoulderHalfW + 2,
      chestY + 2,
      [r, g, b, rimAlpha],
      { blendMode: 'normal' },
    )
    // Upper chest / sloped shoulders (neck -> broad shoulders)
    renderer.drawSolidQuad(
      centerX - neckHalfW,
      neckY,
      centerX + neckHalfW,
      neckY,
      centerX - shoulderHalfW,
      chestY,
      centerX + shoulderHalfW,
      chestY,
      coreTint,
      { blendMode: 'normal' },
    )
    // Mid torso (broad shoulders -> tapered waist)
    renderer.drawSolidQuad(
      centerX - shoulderHalfW,
      chestY,
      centerX + shoulderHalfW,
      chestY,
      centerX - waistHalfW,
      waistY,
      centerX + waistHalfW,
      waistY,
      coreTint,
      { blendMode: 'normal' },
    )
    // Lower stance / legs (waist -> grounded feet)
    renderer.drawSolidQuad(
      centerX - waistHalfW,
      waistY,
      centerX + waistHalfW,
      waistY,
      centerX - footHalfW,
      bottomY,
      centerX + footHalfW,
      bottomY,
      coreTint,
      { blendMode: 'normal' },
    )
    // Dark gothic head / horned crest diamond
    const headMidY = Math.round((drawY + neckY + 3) * 0.5)
    renderer.drawSolidQuad(
      centerX,
      drawY,
      centerX + headHalfW,
      headMidY,
      centerX - headHalfW,
      headMidY,
      centerX,
      neckY + 3,
      coreTint,
      { blendMode: 'normal' },
    )
    // Subtle additive soul-ember diamond in chest center
    const emberHalfW = Math.max(5, Math.round(bodyW * 0.18))
    const emberTopY = neckY + 3
    const emberMidY = chestY + 2
    const emberBotY = waistY - 2
    renderer.drawSolidQuad(
      centerX,
      emberTopY,
      centerX + emberHalfW,
      emberMidY,
      centerX - emberHalfW,
      emberMidY,
      centerX,
      emberBotY,
      [r, g, b, innerAlpha],
      { blendMode: 'additive' },
    )
  } else if (canSolid) {
    renderer.drawSolid(
      centerX - shoulderHalfW,
      drawY,
      shoulderHalfW * 2,
      bodyH,
      coreTint,
      { blendMode: 'normal' },
    )
    const innerHalfW = Math.max(4, Math.round(bodyW * 0.16))
    const innerH = Math.max(12, Math.round(bodyH * 0.42))
    renderer.drawSolid(
      centerX - innerHalfW,
      chestY,
      innerHalfW * 2,
      innerH,
      [r, g, b, innerAlpha],
      { blendMode: 'additive' },
    )
  }
}
