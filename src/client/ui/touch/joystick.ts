/**
 * Virtual twin-stick joystick geometry, locomotion math, and canvas renderer.
 */

import type { D2FontRenderer } from '../font.ts'
import {
  drawMobileNineSlice,
  drawMobileSprite,
  drawMobileSpriteFit,
  isMobileHudAtlasReady,
} from '../mobile-hud-sprites.ts'
import { computeCompactD2rHudMetrics } from './compact-hud-layout.ts'
import type { TouchControlsContext } from './touch-context.ts'
import {
  COMPACT_HUD_HEIGHT,
  JOYSTICK_AUTORUN_RATIO,
  JOYSTICK_DEADZONE_RATIO,
  JOYSTICK_KNOB_RADIUS,
  JOYSTICK_LOCK_BTN_ANGLE_RAD,
  JOYSTICK_LOCK_BTN_DIST,
  JOYSTICK_LOCK_BTN_HIT_RADIUS,
  JOYSTICK_LOCK_BTN_RADIUS,
  JOYSTICK_LOCK_PULSE_MS,
  JOYSTICK_OUTER_RADIUS,
  JOYSTICK_WALK_RADIUS,
  readSafeAreaInsetsLogical,
  type DynamicJoystickState,
  type JoystickLockButtonMetrics,
  type JoystickLocomotionMode,
} from './touch-types.ts'

export function clampJoystickAnchor(
  x: number,
  y: number,
  logicalWidth: number = 1068,
  logicalHeight: number = 600,
  compactHudActive: boolean = true,
  safeInsets: { readonly top: number; readonly right: number; readonly bottom: number; readonly left: number } = readSafeAreaInsetsLogical(
    logicalWidth,
    logicalHeight,
  ),
): { readonly x: number; readonly y: number } {
  const minX = JOYSTICK_OUTER_RADIUS + 14 + safeInsets.left
  const maxX = Math.max(minX, Math.round(logicalWidth * 0.3))
  const maxY = Math.max(
    JOYSTICK_OUTER_RADIUS + 20,
    logicalHeight - JOYSTICK_OUTER_RADIUS - 20 - safeInsets.bottom,
  )
  const minY = Math.min(
    maxY,
    Math.max(JOYSTICK_OUTER_RADIUS + 56 + safeInsets.top, Math.round(logicalHeight * 0.42)),
  )
  let cx = Math.max(minX, Math.min(maxX, Math.round(x)))
  let cy = Math.max(minY, Math.min(maxY, Math.round(y)))
  if (compactHudActive) {
    const m = computeCompactD2rHudMetrics(logicalWidth, logicalHeight)
    const clearance = JOYSTICK_OUTER_RADIUS + 8
    const verticalClearance = JOYSTICK_OUTER_RADIUS + 18
    if (cx + clearance > m.barX && cy + verticalClearance > m.barY) {
      if (m.barX - clearance >= minX) {
        cx = Math.round(m.barX - clearance)
      } else {
        cy = Math.max(
          JOYSTICK_OUTER_RADIUS + 56 + safeInsets.top,
          Math.min(cy, Math.round(m.barY - verticalClearance)),
        )
      }
    }
  }
  return { x: cx, y: cy }
}

export function computeDefaultJoystickAnchor(
  logicalWidth: number = 1068,
  logicalHeight: number = 600,
  compactHudActive: boolean = true,
  safeInsets: { readonly top: number; readonly right: number; readonly bottom: number; readonly left: number } = readSafeAreaInsetsLogical(
    logicalWidth,
    logicalHeight,
  ),
): { readonly x: number; readonly y: number } {
  const isNarrow4x3 = logicalWidth < 960
  if (compactHudActive && isNarrow4x3) {
    const barY = logicalHeight - COMPACT_HUD_HEIGHT
    const rawX = Math.round(Math.max(JOYSTICK_OUTER_RADIUS + 18 + safeInsets.left, logicalWidth * 0.155))
    const rawY = Math.max(
      JOYSTICK_OUTER_RADIUS + 56 + safeInsets.top,
      barY - JOYSTICK_OUTER_RADIUS - 12,
    )
    return clampJoystickAnchor(rawX, rawY, logicalWidth, logicalHeight, compactHudActive, safeInsets)
  }
  const rawX =
    Math.round(Math.max(JOYSTICK_OUTER_RADIUS + 20, Math.min(144, logicalWidth * 0.124))) +
    safeInsets.left
  const rawY = logicalHeight - 148 - safeInsets.bottom
  return clampJoystickAnchor(rawX, rawY, logicalWidth, logicalHeight, compactHudActive, safeInsets)
}

export function computeJoystickLockButtonMetrics(
  originX: number,
  originY: number,
  logicalWidth: number = 1068,
  logicalHeight: number = 600,
  hitRadius: number = JOYSTICK_LOCK_BTN_HIT_RADIUS,
): JoystickLockButtonMetrics {
  const dx = Math.cos(JOYSTICK_LOCK_BTN_ANGLE_RAD) * JOYSTICK_LOCK_BTN_DIST
  const dy = Math.sin(JOYSTICK_LOCK_BTN_ANGLE_RAD) * JOYSTICK_LOCK_BTN_DIST
  let rawCx = Math.round(originX + dx)
  const rawCy = Math.round(originY + dy)
  if (rawCx - JOYSTICK_LOCK_BTN_RADIUS < 8) {
    rawCx = Math.round(originX - dx)
  }
  const margin = JOYSTICK_LOCK_BTN_RADIUS + 6
  const cx = Math.max(margin, Math.min(Math.max(margin, logicalWidth - margin), rawCx))
  const cy = Math.max(margin, Math.min(Math.max(margin, logicalHeight - margin), rawCy))
  return {
    cx,
    cy,
    r: JOYSTICK_LOCK_BTN_RADIUS,
    hitR: hitRadius,
  }
}

export function hitTestJoystickLockButton(
  x: number,
  y: number,
  originX: number,
  originY: number,
  logicalWidth: number = 1068,
  logicalHeight: number = 600,
  hitRadius: number = JOYSTICK_LOCK_BTN_HIT_RADIUS,
): boolean {
  const m = computeJoystickLockButtonMetrics(originX, originY, logicalWidth, logicalHeight, hitRadius)
  return Math.hypot(x - m.cx, y - m.cy) <= m.hitR
}

function drawJoystickPadlockIcon(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  locked: boolean,
): void {
  // Shackle
  ctx.beginPath()
  if (locked) {
    ctx.arc(cx, cy - 3.5, 4.2, Math.PI, 0, false)
    ctx.lineTo(cx + 4.2, cy - 0.5)
    ctx.moveTo(cx - 4.2, cy - 3.5)
    ctx.lineTo(cx - 4.2, cy - 0.5)
  } else {
    ctx.arc(cx + 2.4, cy - 5.2, 4.2, Math.PI * 1.05, -0.15, false)
    ctx.moveTo(cx - 1.8, cy - 5.2)
    ctx.lineTo(cx - 1.8, cy - 0.5)
  }
  ctx.strokeStyle = locked ? '#ffe082' : 'rgba(196, 168, 118, 0.85)'
  ctx.lineWidth = 1.9
  ctx.stroke()

  // Lock body
  const bodyW = 12
  const bodyH = 9
  const bx = Math.round(cx - bodyW / 2)
  const by = Math.round(cy - 1)
  ctx.fillStyle = locked ? '#e8b949' : 'rgba(156, 132, 88, 0.78)'
  ctx.fillRect(bx, by, bodyW, bodyH)
  ctx.strokeStyle = locked ? '#fff3c4' : 'rgba(210, 184, 134, 0.75)'
  ctx.lineWidth = 1
  ctx.strokeRect(bx + 0.5, by + 0.5, bodyW - 1, bodyH - 1)

  // Keyhole
  ctx.beginPath()
  ctx.arc(cx, by + 3.6, 1.4, 0, Math.PI * 2)
  ctx.fillStyle = locked ? '#221506' : '#18130d'
  ctx.fill()
  ctx.fillRect(cx - 0.7, by + 4.4, 1.4, 2.8)
}

export function createIdleJoystickState(defaultX = 148, defaultY = 456): DynamicJoystickState {
  return {
    active: false,
    pointerId: null,
    originX: defaultX,
    originY: defaultY,
    currentX: defaultX,
    currentY: defaultY,
    knobX: defaultX,
    knobY: defaultY,
    dx: 0,
    dy: 0,
    angleRad: -Math.PI / 4,
    magnitude: 0,
    locomotionMode: 'idle',
  }
}

export function computeJoystickVector(
  originX: number,
  originY: number,
  currentX: number,
  currentY: number,
  pointerId: number | null = 1,
  outerRadius: number = JOYSTICK_OUTER_RADIUS,
  fallbackAngleRad: number = -Math.PI / 4,
): DynamicJoystickState {
  const safeR = outerRadius > 0 ? outerRadius : JOYSTICK_OUTER_RADIUS
  const rawDx = currentX - originX
  const rawDy = currentY - originY
  const dist = Math.hypot(rawDx, rawDy)
  const clampedDist = Math.min(safeR, dist)
  const magnitude = clampedDist / safeR

  if (dist < 1e-4 || magnitude < JOYSTICK_DEADZONE_RATIO) {
    return {
      active: pointerId !== null,
      pointerId,
      originX,
      originY,
      currentX,
      currentY,
      knobX: originX + (dist > 1e-4 ? (rawDx / dist) * clampedDist : 0),
      knobY: originY + (dist > 1e-4 ? (rawDy / dist) * clampedDist : 0),
      dx: 0,
      dy: 0,
      angleRad: dist > 1e-4 ? Math.atan2(rawDy, rawDx) : fallbackAngleRad,
      magnitude: 0,
      locomotionMode: 'idle',
    }
  }

  const ux = rawDx / dist
  const uy = rawDy / dist
  const angleRad = Math.atan2(uy, ux)
  const locomotionMode: JoystickLocomotionMode =
    magnitude >= JOYSTICK_AUTORUN_RATIO ? 'run' : 'walk'

  return {
    active: pointerId !== null,
    pointerId,
    originX,
    originY,
    currentX,
    currentY,
    knobX: originX + ux * clampedDist,
    knobY: originY + uy * clampedDist,
    dx: ux * magnitude,
    dy: uy * magnitude,
    angleRad,
    magnitude,
    locomotionMode,
  }
}

export function computeJoystickWorldSubTileTarget(
  playerSubTileX: number,
  playerSubTileY: number,
  screenDx: number,
  screenDy: number,
  stepDistanceSubTiles: number = 6,
): { readonly x: number; readonly y: number } {
  const len = Math.hypot(screenDx, screenDy)
  if (len < 1e-4 || !Number.isFinite(stepDistanceSubTiles) || stepDistanceSubTiles <= 0) {
    return {
      x: Math.round(playerSubTileX),
      y: Math.round(playerSubTileY),
    }
  }
  const nx = screenDx / len
  const ny = screenDy / len
  const rawSubDx = nx + 2 * ny
  const rawSubDy = 2 * ny - nx
  const subLen = Math.hypot(rawSubDx, rawSubDy)
  const scale = subLen > 1e-4 ? stepDistanceSubTiles / subLen : 0

  return {
    x: Math.round(playerSubTileX + rawSubDx * scale),
    y: Math.round(playerSubTileY + rawSubDy * scale),
  }
}

export function drawTouchJoystick(
  touch: TouchControlsContext,
  ctx: CanvasRenderingContext2D,
  font: D2FontRenderer,
  lang: string = 'CHI',
  logicalWidth: number = touch._lastViewportWidth,
  logicalHeight: number = touch._lastViewportHeight,
  nowMs: number = performance.now(),
  mobileHudAtlas?: HTMLImageElement | undefined,
): void {
  if (!touch.enabled) return
  const { active, originX, originY, knobX, knobY, angleRad, locomotionMode } = touch.joystick
  const outerR = JOYSTICK_OUTER_RADIUS
  const walkR = JOYSTICK_WALK_RADIUS
  const knobR = JOYSTICK_KNOB_RADIUS
  const isZh = lang !== 'ENG'
  const isFixed = touch._joystickMode === 'fixed'
  const hasMobileAtlas = isMobileHudAtlasReady(mobileHudAtlas)

  ctx.save()
  if (!active) {
    ctx.globalAlpha = hasMobileAtlas ? (isFixed ? 0.86 : 0.78) : isFixed ? 0.48 : 0.28
  }

  if (hasMobileAtlas) {
    const ringDiam = outerR * 2 + 22
    drawMobileSpriteFit(
      ctx,
      mobileHudAtlas,
      'compass',
      originX - ringDiam / 2,
      originY - ringDiam / 2,
      ringDiam,
      ringDiam,
    )
    if (isFixed) {
      ctx.beginPath()
      ctx.arc(originX, originY, outerR + 1, 0, Math.PI * 2)
      ctx.strokeStyle = active ? 'rgba(232, 206, 156, 0.72)' : 'rgba(214, 188, 138, 0.46)'
      ctx.lineWidth = 1.4
      ctx.stroke()
    }
  } else {
    // Fixed-mode outer anchor flange + 4 cardinal rivet brackets
    if (isFixed) {
      ctx.beginPath()
      ctx.arc(originX, originY, outerR + 4, 0, Math.PI * 2)
      ctx.strokeStyle = active ? 'rgba(255, 213, 79, 0.72)' : 'rgba(216, 178, 92, 0.62)'
      ctx.lineWidth = 1.5
      ctx.stroke()

      for (let i = 0; i < 4; i += 1) {
        const a = (i * Math.PI) / 2
        const cos = Math.cos(a)
        const sin = Math.sin(a)
        ctx.beginPath()
        ctx.moveTo(originX + cos * (outerR - 3), originY + sin * (outerR - 3))
        ctx.lineTo(originX + cos * (outerR + 8), originY + sin * (outerR + 8))
        ctx.strokeStyle = '#ffd54f'
        ctx.lineWidth = 2.2
        ctx.stroke()

        ctx.beginPath()
        ctx.arc(originX + cos * (outerR + 4), originY + sin * (outerR + 4), 2.6, 0, Math.PI * 2)
        ctx.fillStyle = '#ffe082'
        ctx.fill()
      }
    }

    ctx.beginPath()
    ctx.arc(originX, originY, outerR, 0, Math.PI * 2)
    ctx.fillStyle = isFixed ? 'rgba(14, 11, 7, 0.56)' : 'rgba(10, 8, 6, 0.45)'
    ctx.fill()
    ctx.strokeStyle =
      locomotionMode === 'run'
        ? 'rgba(255, 213, 79, 0.88)'
        : isFixed
          ? 'rgba(232, 196, 108, 0.86)'
          : 'rgba(199, 161, 88, 0.58)'
    ctx.lineWidth = isFixed ? 2.2 : 2
    ctx.stroke()

    ctx.beginPath()
    ctx.arc(originX, originY, walkR, 0, Math.PI * 2)
    if (typeof ctx.setLineDash === 'function') {
      ctx.setLineDash([4, 4])
    }
    ctx.strokeStyle = isFixed ? 'rgba(224, 186, 102, 0.44)' : 'rgba(199, 161, 88, 0.32)'
    ctx.lineWidth = 1
    ctx.stroke()
    if (typeof ctx.setLineDash === 'function') {
      ctx.setLineDash([])
    }
  }

  // Fixed-mode center anchor pin crosshair (stays visible while knob is deflected)
  if (isFixed) {
    ctx.beginPath()
    ctx.moveTo(originX - 5, originY)
    ctx.lineTo(originX + 5, originY)
    ctx.moveTo(originX, originY - 5)
    ctx.lineTo(originX, originY + 5)
    ctx.strokeStyle = 'rgba(255, 224, 130, 0.65)'
    ctx.lineWidth = 1.2
    ctx.stroke()
  }

  if (active && locomotionMode === 'run') {
    ctx.beginPath()
    ctx.arc(originX, originY, outerR + 3, angleRad - 0.5, angleRad + 0.5)
    ctx.strokeStyle = hasMobileAtlas ? '#dabc84' : '#ffd54f'
    ctx.lineWidth = 3
    ctx.stroke()
  }

  if (active) {
    ctx.beginPath()
    ctx.moveTo(originX, originY)
    ctx.lineTo(knobX, knobY)
    ctx.strokeStyle = 'rgba(232, 200, 120, 0.65)'
    ctx.lineWidth = 2.5
    ctx.stroke()
  }

  if (hasMobileAtlas) {
    const knobDiam = (knobR + 2) * 2
    drawMobileSpriteFit(
      ctx,
      mobileHudAtlas,
      'knob',
      knobX - knobDiam / 2,
      knobY - knobDiam / 2,
      knobDiam,
      knobDiam,
    )
  } else {
    ctx.beginPath()
    ctx.arc(knobX, knobY, knobR, 0, Math.PI * 2)
    ctx.fillStyle = 'rgba(184, 146, 70, 0.92)'
    ctx.fill()
    ctx.strokeStyle = '#ffe082'
    ctx.lineWidth = 1.8
    ctx.stroke()
  }

  if (active && locomotionMode === 'run') {
    font.drawText(
      ctx,
      isZh ? '奔跑' : 'RUN',
      Math.round(originX),
      Math.round(originY + outerR + 14),
      {
        font: 'font6',
        color: 'gold',
        hexColor: hasMobileAtlas ? '#e4ca98' : undefined,
        weight: hasMobileAtlas ? 'normal' : undefined,
        align: 'center',
      },
    )
  } else if (isFixed) {
    font.drawText(
      ctx,
      isZh ? '已固定' : 'LOCKED',
      Math.round(originX),
      Math.round(originY + outerR + 15),
      {
        font: 'font6',
        color: 'gold',
        hexColor: hasMobileAtlas ? '#e4ca98' : undefined,
        weight: hasMobileAtlas ? 'normal' : undefined,
        align: 'center',
      },
    )
  }

  // Converging gold lock pulse ring right after locking
  const pulseElapsed = nowMs - touch.lockChangedAtMs
  if (isFixed && pulseElapsed >= 0 && pulseElapsed < JOYSTICK_LOCK_PULSE_MS) {
    const t = pulseElapsed / JOYSTICK_LOCK_PULSE_MS
    const pulseR = outerR + 14 - t * 10
    ctx.save()
    ctx.globalAlpha = (1 - t) * 0.85
    ctx.beginPath()
    ctx.arc(originX, originY, pulseR, 0, Math.PI * 2)
    ctx.strokeStyle = hasMobileAtlas ? '#dabc84' : '#ffd54f'
    ctx.lineWidth = 2.4
    ctx.stroke()
    ctx.restore()
  }

  // On-canvas interactive padlock medallion button
  const lockBtn = computeJoystickLockButtonMetrics(originX, originY, logicalWidth, logicalHeight)
  ctx.save()
  ctx.globalAlpha = active ? 0.35 : hasMobileAtlas ? (isFixed ? 0.98 : 0.92) : isFixed ? 0.94 : 0.62
  if (hasMobileAtlas) {
    ctx.beginPath()
    ctx.arc(lockBtn.cx, lockBtn.cy, lockBtn.r - 1, 0, Math.PI * 2)
    ctx.fillStyle = isFixed ? 'rgba(28, 22, 14, 0.76)' : 'rgba(10, 9, 8, 0.48)'
    ctx.fill()
    if (isFixed) {
      ctx.strokeStyle = 'rgba(218, 188, 132, 0.78)'
      ctx.lineWidth = 1.2
      ctx.stroke()
    }
    drawMobileSprite(
      ctx,
      mobileHudAtlas,
      isFixed ? 'lock' : 'unlock',
      lockBtn.cx,
      lockBtn.cy,
      20,
      23,
    )
  } else {
    ctx.beginPath()
    ctx.arc(lockBtn.cx, lockBtn.cy, lockBtn.r, 0, Math.PI * 2)
    ctx.fillStyle = isFixed ? 'rgba(42, 30, 12, 0.92)' : 'rgba(14, 12, 10, 0.72)'
    ctx.fill()
    ctx.strokeStyle = isFixed ? '#ffd54f' : 'rgba(176, 148, 96, 0.58)'
    ctx.lineWidth = isFixed ? 1.8 : 1.2
    ctx.stroke()
    drawJoystickPadlockIcon(ctx, lockBtn.cx, lockBtn.cy + 1, isFixed)
  }
  ctx.restore()

  // Transient mode-switch toast pill above the joystick ring
  if (touch.isLockFeedbackActive(nowMs)) {
    const remaining = touch.lockFeedbackUntilMs - nowMs
    const toastAlpha = Math.max(0, Math.min(1, remaining / 320))
    const toastText = isFixed
      ? isZh
        ? '摇杆已固定'
        : 'JOYSTICK LOCKED'
      : isZh
        ? '浮动摇杆'
        : 'FLOATING STICK'
    const pillW = isZh ? 84 : 114
    const pillH = hasMobileAtlas ? 22 : 20
    const pillX = Math.max(
      6,
      Math.min(Math.max(6, logicalWidth - pillW - 6), Math.round(originX - pillW / 2)),
    )
    const pillY = Math.max(
      58,
      Math.min(
        Math.round(originY - outerR - 34),
        Math.round(lockBtn.cy - lockBtn.r - pillH - 6),
      ),
    )
    ctx.save()
    ctx.globalAlpha = toastAlpha * 0.96
    if (hasMobileAtlas) {
      drawMobileNineSlice(
        ctx,
        mobileHudAtlas,
        isFixed ? 'pressed' : 'key',
        { x: pillX, y: pillY, width: pillW, height: pillH },
        1,
        0.38,
      )
    } else {
      ctx.fillStyle = isFixed ? 'rgba(28, 20, 8, 0.9)' : 'rgba(14, 12, 10, 0.86)'
      ctx.fillRect(pillX, pillY, pillW, pillH)
      ctx.strokeStyle = isFixed ? '#ffd54f' : 'rgba(196, 174, 128, 0.72)'
      ctx.lineWidth = 1.2
      ctx.strokeRect(pillX + 0.5, pillY + 0.5, pillW - 1, pillH - 1)
    }
    font.drawText(ctx, toastText, Math.round(pillX + pillW / 2), Math.round(pillY + (hasMobileAtlas ? 14 : 13)), {
      font: 'font6',
      color: isFixed ? 'gold' : 'white',
      hexColor: hasMobileAtlas ? (isFixed ? '#e4ca98' : '#ebe1cc') : undefined,
      weight: hasMobileAtlas ? 'normal' : undefined,
      align: 'center',
    })
    ctx.restore()
  }

  ctx.restore()
}
