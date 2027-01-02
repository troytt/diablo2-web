/**
 * Ground item color mapping, loot beams, top-left portrait strip helpers, overhead speech bubbles, and standalone banners.
 */

import type { TblLang } from '../../i18n/lang.ts'
import type { D2ColorCode } from '../font.ts'
import type { HudContext } from '../hud-context.ts'
import type { HudPartyMemberView } from '../world-panels-context.ts'
import {
  CHAT_OVERLAY_LINE_HEIGHT,
  D2_COLOR_INDEX_TO_NAME,
  OVERHEAD_BUBBLE_BASELINE_OFFSET_Y,
  computeOverheadBubbleLayout113c,
  computeStandaloneBannerLayout113c,
  isStandaloneBannerDrawn113c,
  resolveOverheadBubbleOverlap113c,
  resolveOverheadBubbleText113c,
  standaloneBannerLifetimeMs113c,
  type OverheadSpeechRect113c,
} from '../../../common/chat/chat-113c.ts'

export function groundLabelHexToD2Color(hex: string | undefined): D2ColorCode {
  switch ((hex ?? '').toLowerCase()) {
    case '#c4a060':
    case '#d8b864':
    case '#c8a15a':
    case '#c7b377':
      return 'gold'
    case '#00fc00':
    case '#00ff00':
      return 'green'
    case '#008000':
      return 'darkgreen'
    case '#ffff64':
      return 'yellow'
    case '#ff8000':
    case '#ffa500':
    case '#ffa800':
    case '#ff9c18':
      return 'orange'
    case '#4880ff':
    case '#6868ff':
    case '#6969ff':
      return 'blue'
    case '#a0a0a0':
    case '#696969':
      return 'gray'
    default:
      return 'white'
  }
}

/**
 * Returns true when any top-left portrait (mercenary, summon, or allied party member) is visible.
 * Used by `MSG_DrawChatOverlay` (`0x6fb2b730`) to shift `startY` from `20` (`0x14`) to `95` (`0x5F`).
 */
/** Left edge of the first 48x48 portrait frame: the cel is drawn at `nX = 0x0F` (`D2Client.dll` `0x6FB0C817`), frame 1px left. */
export const PORTRAIT_STRIP_FIRST_FRAME_X_113C = 14

/** Per-portrait horizontal stride `nX += 0x38` (`D2Client.dll` `0x6FB0BC3E`, `0x6FB0BA74`). */
export const PORTRAIT_STRIP_STRIDE_113C = 0x38

/**
 * Roster members drawn by `D2Client.dll` `0x6FB0BA90`: local partyId (`roster+0x22`) != `0xFFFF`
 * (`0x6FB0BAEC`), member partyId equal to it (`0x6FB0BB4D`), member is not the local player (`0x6FB0BB64`).
 */
export function getPortraitStripPartyAllies113c(hud: HudContext): HudPartyMemberView[] {
  const localPartyId = Number(hud.worldPanels?.localPartyId ?? 0xffff)
  if (!(localPartyId >= 0) || localPartyId === 0xffff) return []
  return hud.partyMembers.filter((m) => {
    if (!m || m.isSelf === true) return false
    const mp = Number(m.partyId ?? 0xffff)
    return mp !== 0xffff && mp === localPartyId
  })
}

/**
 * `D2Client.dll 0x6FB0B5A0..0x6FB0B6B0`: top-left portrait 46x5 life bar above the 41px cel.
 * - Suppressed completely when `lifePct === 0` (`test eax, eax; je ret` at `0x6FB0B5DB`).
 * - Clamps to `[0, 100]`, computes truncating width `Math.trunc(pct * 46 / 100)` (`0x6FB0B5FD..0x6FB0B614`).
 * - Exact 1.13c palette colors: `#008000` (`>= 50`), `#c0c000` (`25..49`), `#ff0000` (`< 25`),
 *   remaining track `#000000`, at `y = 14..19` (`0x0E..0x13`).
 */
export function drawPortraitLifeBar113c(
  ctx: CanvasRenderingContext2D,
  x: number,
  lifePct: number,
): void {
  const rawPct = Math.trunc(Number.isFinite(lifePct) ? lifePct : 0)
  if (rawPct === 0) return
  const clampedPct = rawPct < 0 ? 0 : rawPct > 100 ? 100 : rawPct
  const fillW = Math.trunc((clampedPct * 46) / 100)
  const fillColor =
    clampedPct >= 50 ? '#008000' : clampedPct >= 25 ? '#c0c000' : '#ff0000'
  if (fillW > 0) {
    ctx.fillStyle = fillColor
    ctx.fillRect(x, 14, fillW, 5)
  }
  const remainW = 46 - fillW
  if (remainW > 0) {
    ctx.fillStyle = '#000000'
    ctx.fillRect(x + fillW, 14, remainW, 5)
  }
}

/** Left edge of the hireling portrait frame: drawn by `0x6FB0B930` right after the party portraits (`0x6FB0C9A7`). */
export function getMercPortraitFrameX113c(hud: HudContext): number {
  const mode = hud.portraitDisplayMode113c ?? (hud.showPartyPortraits === false ? 2 : 0)
  const partyCount = mode === 0 ? getPortraitStripPartyAllies113c(hud).length : 0
  return PORTRAIT_STRIP_FIRST_FRAME_X_113C + PORTRAIT_STRIP_STRIDE_113C * partyCount
}

export function hasVisibleTopLeftPortraits(hud: HudContext): boolean {
  const mode = hud.portraitDisplayMode113c ?? (hud.showPartyPortraits === false ? 2 : 0)
  if (hud.leftPanel !== 'none' || mode === 2) return false
  if (hud.merc && !hud.merc.isDead) return true
  if (hud.summonPortraits && hud.summonPortraits.length > 0) return true
  return mode === 0 && getPortraitStripPartyAllies113c(hud).length > 0
}

interface BakedBeamSprite {
  readonly canvas: HTMLCanvasElement
  readonly width: number
  readonly height: number
  readonly anchorX: number
  readonly anchorY: number
  readonly baseHeight: number
}

const bakedBeamSpriteCache = new Map<string, BakedBeamSprite>()

function getOrBakeBeamSprite(quality: 'unique' | 'set', isHovered: boolean): BakedBeamSprite | null {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    return null
  }
  const key = `${quality}:${isHovered ? '1' : '0'}`
  const existing = bakedBeamSpriteCache.get(key)
  if (existing) return existing

  const baseHeight = isHovered ? 172 : 152
  const width = 64
  const height = baseHeight + 24
  const anchorX = 32
  const anchorY = baseHeight + 4
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const bctx = canvas.getContext('2d')
  if (!bctx) return null

  const isUnique = quality === 'unique'
  const outerRgb = isUnique ? '255, 138, 24' : '0, 216, 64'
  const midRgb = isUnique ? '255, 196, 84' : '96, 255, 136'
  const coreRgb = isUnique ? '255, 246, 210' : '220, 255, 232'
  const hoverBoost = isHovered ? 1.18 : 1.0

  bctx.save()
  try {
    bctx.globalCompositeOperation = 'lighter'
  } catch {
    // ignore
  }

  // 1. Pre-bake 2:1 Isometric Hollow Ground Halo at nominal radius 28
  bctx.save()
  bctx.translate(anchorX, anchorY - 3)
  bctx.scale(1, 0.5)
  const radGrad = bctx.createRadialGradient(0, 0, 1, 0, 0, 28)
  radGrad.addColorStop(0, `rgba(${coreRgb}, 0)`)
  radGrad.addColorStop(0.42, `rgba(${midRgb}, 0.04)`)
  radGrad.addColorStop(0.68, `rgba(${midRgb}, ${(0.28 * hoverBoost).toFixed(3)})`)
  radGrad.addColorStop(1, `rgba(${outerRgb}, 0)`)
  bctx.fillStyle = radGrad
  bctx.beginPath()
  bctx.arc(0, 0, 28, 0, Math.PI * 2)
  bctx.fill()
  bctx.restore()

  // 2. Pre-bake Vertical Skyward Multi-Layered Light Pillar
  const topY = anchorY - baseHeight
  const outerW = 22
  const gOuter = bctx.createLinearGradient(anchorX, anchorY, anchorX, topY)
  gOuter.addColorStop(0, `rgba(${outerRgb}, 0.04)`)
  gOuter.addColorStop(0.12, `rgba(${outerRgb}, ${(0.24 * hoverBoost).toFixed(3)})`)
  gOuter.addColorStop(0.5, `rgba(${outerRgb}, ${(0.12 * hoverBoost).toFixed(3)})`)
  gOuter.addColorStop(1, `rgba(${outerRgb}, 0)`)
  bctx.fillStyle = gOuter
  bctx.fillRect(anchorX - outerW / 2, topY, outerW, baseHeight)

  const midW = 8
  const gMid = bctx.createLinearGradient(anchorX, anchorY, anchorX, topY)
  gMid.addColorStop(0, `rgba(${midRgb}, 0.03)`)
  gMid.addColorStop(0.12, `rgba(${midRgb}, ${(0.34 * hoverBoost).toFixed(3)})`)
  gMid.addColorStop(0.55, `rgba(${midRgb}, ${(0.18 * hoverBoost).toFixed(3)})`)
  gMid.addColorStop(1, `rgba(${midRgb}, 0)`)
  bctx.fillStyle = gMid
  bctx.fillRect(anchorX - midW / 2, topY, midW, baseHeight)

  const coreW = 2
  const coreBaseY = anchorY - 12
  const coreHeight = Math.max(16, Math.round(baseHeight * 0.88) - 12)
  const coreTopY = coreBaseY - coreHeight
  const gCore = bctx.createLinearGradient(anchorX, coreBaseY, anchorX, coreTopY)
  gCore.addColorStop(0, `rgba(${coreRgb}, 0)`)
  gCore.addColorStop(0.08, `rgba(${coreRgb}, ${(0.48 * hoverBoost).toFixed(3)})`)
  gCore.addColorStop(0.65, `rgba(${coreRgb}, ${(0.24 * hoverBoost).toFixed(3)})`)
  gCore.addColorStop(1, `rgba(${coreRgb}, 0)`)
  bctx.fillStyle = gCore
  bctx.fillRect(anchorX - 1, coreTopY, coreW, coreHeight)
  bctx.restore()

  const baked: BakedBeamSprite = {
    canvas,
    width,
    height,
    anchorX,
    anchorY,
    baseHeight,
  }
  bakedBeamSpriteCache.set(key, baked)
  return baked
}

/**
 * NOT 1.13c: Renders Diablo III-style vertical loot beams and 2:1 isometric base rings
 * (`rx : ry = 2 : 1` per isometric ground perspective law) for Unique and Set ground items
 * when claimed by a plugin (Issue #957).
 */
export function renderGroundItemBeams(
  hud: HudContext,
  ctx: CanvasRenderingContext2D,
  nowMs: number,
): void {
  if (!hud.groundItemEnhancements.showUniqueSetBeams || hud.groundItemBeams.length === 0) {
    return
  }
  ctx.save()
  const prevComp = ctx.globalCompositeOperation
  try {
    ctx.globalCompositeOperation = 'lighter'
  } catch {
    // Fallback for minimal mock 2D contexts
  }

  const canLinearGrad = typeof ctx.createLinearGradient === 'function'
  const canRadialGrad = typeof ctx.createRadialGradient === 'function'
  const canArc = typeof ctx.beginPath === 'function' && typeof ctx.arc === 'function'
  const canScale = typeof ctx.translate === 'function' && typeof ctx.scale === 'function'
  const canBlitBaked = typeof ctx.drawImage === 'function' && typeof document !== 'undefined'

  for (const beam of hud.groundItemBeams) {
    const bx = Math.round(beam.screenX)
    const by = Math.round(beam.screenY)
    const isUnique = beam.quality === 'unique'

    // Unique = warm Diablo III Legendary amber-gold; Set = vibrant Diablo III emerald green
    const outerRgb = isUnique ? '255, 138, 24' : '0, 216, 64'
    const midRgb = isUnique ? '255, 196, 84' : '96, 255, 136'
    const coreRgb = isUnique ? '255, 246, 210' : '220, 255, 232'
    const ringRgb = isUnique ? '255, 184, 64' : '64, 255, 112'

    const phase = ((beam.id * 2654435761) >>> 0) % 1000
    const t = (Math.max(0, nowMs) + phase) * 0.0035
    const pulse = 0.88 + 0.12 * Math.sin(t)
    const hoverBoost = beam.isHovered ? 1.18 : 1.0
    const heightScale = 0.96 + 0.04 * Math.sin(t * 0.8)
    const beamHeight = Math.round((beam.isHovered ? 172 : 152) * heightScale)
    const topY = by - beamHeight

    const baked = canBlitBaked ? getOrBakeBeamSprite(beam.quality, Boolean(beam.isHovered)) : null
    if (baked) {
      const prevAlpha = ctx.globalAlpha
      ctx.globalAlpha = prevAlpha * pulse
      const dstH = Math.round(baked.height * heightScale)
      const dstAnchorY = Math.round(baked.anchorY * heightScale)
      ctx.drawImage(
        baked.canvas,
        0,
        0,
        baked.width,
        baked.height,
        bx - baked.anchorX,
        by - dstAnchorY,
        baked.width,
        dstH,
      )
      ctx.globalAlpha = prevAlpha

      if (canArc && canScale && typeof ctx.stroke === 'function') {
        ctx.save()
        ctx.translate(bx, by - 3)
        ctx.scale(1, 0.5)
        const ringProgress = ((Math.max(0, nowMs) + phase) % 1800) / 1800
        const ringRadiusX = 12 + ringProgress * 18
        const ringAlpha = Math.min(1, (1 - ringProgress) * 0.42 * hoverBoost)
        ctx.strokeStyle = `rgba(${ringRgb}, ${ringAlpha.toFixed(3)})`
        ctx.lineWidth = 1.4
        ctx.beginPath()
        ctx.arc(0, 0, ringRadiusX, 0, Math.PI * 2)
        ctx.stroke()
        ctx.restore()
      }
    } else {
      // 1. 2:1 Isometric Hollow Ground Halo & Expanding Ripple Ring (rx : ry = 2 : 1 via scale(1, 0.5))
      if (canArc && canScale) {
        ctx.save()
        ctx.translate(bx, by - 3)
        ctx.scale(1, 0.5)

        const baseRadiusX = 28 * pulse
        if (canRadialGrad) {
          const radGrad = ctx.createRadialGradient(0, 0, 1, 0, 0, baseRadiusX)
          radGrad.addColorStop(0, `rgba(${coreRgb}, 0)`)
          radGrad.addColorStop(0.42, `rgba(${midRgb}, 0.04)`)
          radGrad.addColorStop(0.68, `rgba(${midRgb}, ${(0.28 * pulse * hoverBoost).toFixed(3)})`)
          radGrad.addColorStop(1, `rgba(${outerRgb}, 0)`)
          ctx.fillStyle = radGrad
        } else {
          ctx.fillStyle = `rgba(${midRgb}, ${(0.14 * pulse * hoverBoost).toFixed(3)})`
        }
        ctx.beginPath()
        ctx.arc(0, 0, baseRadiusX, 0, Math.PI * 2)
        ctx.fill()

        const ringProgress = ((Math.max(0, nowMs) + phase) % 1800) / 1800
        const ringRadiusX = 12 + ringProgress * 18
        const ringAlpha = Math.min(1, (1 - ringProgress) * 0.42 * hoverBoost)
        if (typeof ctx.stroke === 'function') {
          ctx.strokeStyle = `rgba(${ringRgb}, ${ringAlpha.toFixed(3)})`
          ctx.lineWidth = 1.4
          ctx.beginPath()
          ctx.arc(0, 0, ringRadiusX, 0, Math.PI * 2)
          ctx.stroke()
        }

        ctx.restore()
      }

      // 2. Vertical Skyward Multi-Layered Light Pillar
      // 2a. Wide outer colored aura (width = 22px)
      const outerW = 22
      if (canLinearGrad) {
        const gOuter = ctx.createLinearGradient(bx, by, bx, topY)
        gOuter.addColorStop(0, `rgba(${outerRgb}, 0.04)`)
        gOuter.addColorStop(0.12, `rgba(${outerRgb}, ${(0.24 * pulse * hoverBoost).toFixed(3)})`)
        gOuter.addColorStop(0.5, `rgba(${outerRgb}, ${(0.12 * pulse * hoverBoost).toFixed(3)})`)
        gOuter.addColorStop(1, `rgba(${outerRgb}, 0)`)
        ctx.fillStyle = gOuter
      } else {
        ctx.fillStyle = `rgba(${outerRgb}, ${(0.14 * pulse * hoverBoost).toFixed(3)})`
      }
      ctx.fillRect(bx - outerW / 2, topY, outerW, beamHeight)

      // 2b. Mid beam body (width = 8px)
      const midW = 8
      if (canLinearGrad) {
        const gMid = ctx.createLinearGradient(bx, by, bx, topY)
        gMid.addColorStop(0, `rgba(${midRgb}, 0.03)`)
        gMid.addColorStop(0.12, `rgba(${midRgb}, ${(0.34 * pulse * hoverBoost).toFixed(3)})`)
        gMid.addColorStop(0.55, `rgba(${midRgb}, ${(0.18 * pulse * hoverBoost).toFixed(3)})`)
        gMid.addColorStop(1, `rgba(${midRgb}, 0)`)
        ctx.fillStyle = gMid
      } else {
        ctx.fillStyle = `rgba(${midRgb}, ${(0.22 * pulse * hoverBoost).toFixed(3)})`
      }
      ctx.fillRect(bx - midW / 2, topY, midW, beamHeight)

      // 2c. Inner core filament (width = 2px, starting 12px above `by` so it never crosses the item sprite)
      const coreW = 2
      const coreBaseY = by - 12
      const coreHeight = Math.max(16, Math.round(beamHeight * 0.88) - 12)
      const coreTopY = coreBaseY - coreHeight
      if (canLinearGrad) {
        const gCore = ctx.createLinearGradient(bx, coreBaseY, bx, coreTopY)
        gCore.addColorStop(0, `rgba(${coreRgb}, 0)`)
        gCore.addColorStop(0.08, `rgba(${coreRgb}, ${(0.48 * pulse * hoverBoost).toFixed(3)})`)
        gCore.addColorStop(0.65, `rgba(${coreRgb}, ${(0.24 * pulse * hoverBoost).toFixed(3)})`)
        gCore.addColorStop(1, `rgba(${coreRgb}, 0)`)
        ctx.fillStyle = gCore
      } else {
        ctx.fillStyle = `rgba(${coreRgb}, ${(0.35 * pulse * hoverBoost).toFixed(3)})`
      }
      ctx.fillRect(bx - 1, coreTopY, coreW, coreHeight)
    }

    // 3. Rising Light Motes (starting above the ground item sprite)
    for (let m = 0; m < 4; m++) {
      const motePeriod = 1500 + m * 230
      const motePhase = ((Math.max(0, nowMs) + phase + m * 410) % motePeriod) / motePeriod
      const moteY = Math.round(by - 16 - motePhase * (beamHeight * 0.76))
      const moteDriftX = Math.round(Math.sin(t * 1.4 + m * 1.9) * 3.5)
      const moteAlpha = Math.sin(motePhase * Math.PI) * 0.55 * hoverBoost
      ctx.fillStyle = `rgba(${coreRgb}, ${moteAlpha.toFixed(3)})`
      ctx.fillRect(bx + moteDriftX - 1, moteY - 1, 2, 3)
    }
  }

  try {
    ctx.globalCompositeOperation = prevComp
  } catch {
    // ignore
  }
  ctx.restore()
}

/**
 * D2Client.dll `0x6fb2ca40` (`MSG_DrawOverheadSpeech`) & `0x6fb2af20` (`MSG_ResolveOverheadOverlap`):
 * Renders speech bubbles above units with `overheadText`, wrapped at `180px` (`0xB4`) in `fontingamechat` (`SetFont(13)` at `0x6FB2CA76`, `0x6FB2B2AA`),
 * anchored at `(unitScreenX - boxW/2, unitScreenY - 50 - lineCount * 15 - 6)`, with overlap avoidance.
 */
export function renderOverheadSpeechBubbles(
  hud: HudContext,
  ctx: CanvasRenderingContext2D,
  nowMs: number,
): void {
  if (!hud.overheadSpeechBubbles || hud.overheadSpeechBubbles.length === 0) return
  // D2Client.dll 0x6FB2DB0F..0x6FB2DB10 & 0x6FB2DC6F..0x6FB2DC70: skip all overhead bubbles when both panels are open (side == 3).
  if (hud.leftPanel !== 'none' && hud.rightPanel !== 'none') return
  const screenW = hud.viewportProfile?.width ?? ctx.canvas?.width ?? 800
  const screenH = hud.viewportProfile?.height ?? ctx.canvas?.height ?? 600
  ctx.save()
  const placedRects: OverheadSpeechRect113c[] = []
  const measureFn = (s: string) => hud.font.measureText(s, 'fontingamechat')
  const lang: TblLang = hud.lang === 'ENG' ? 'ENG' : 'CHI'

  for (const bubble of hud.overheadSpeechBubbles) {
    if (!bubble.text) continue
    if (bubble.expireAtMs !== undefined && bubble.expireAtMs <= nowMs) continue
    // D2Client.dll 0x6FB2DB38..0x6FB2DB5A & 0x6FB2DC98..0x6FB2DCBA: cull screen anchor outside x in (-100, sw+100), y in (0, sh).
    if (bubble.screenY <= 0 || bubble.screenY >= screenH || bubble.screenX <= -100 || bubble.screenX >= screenW + 100) {
      continue
    }
    const resolvedText = resolveOverheadBubbleText113c(
      bubble.text,
      bubble.unitType ?? bubble.unitKey,
      lang,
    )
    if (!resolvedText) continue
    const layout = computeOverheadBubbleLayout113c(
      resolvedText,
      bubble.screenX,
      bubble.screenY,
      measureFn,
      bubble.color ?? 0,
    )
    if (layout.lines.length === 0) continue
    // D2Client.dll 0x6FB2AF20..0x6FB2B11D: cap placed bubbles at 16 (`0x10`) and run bounded 2D offset
    // search inside `[0, screenW] x [0, screenH]`; if overlap resolution fails, drop without drawing.
    const resolved = resolveOverheadBubbleOverlap113c(
      {
        x: layout.boxX,
        y: layout.boxY,
        width: layout.boxW,
        height: layout.boxH,
      },
      placedRects,
      screenW,
      screenH,
    )
    if (!resolved) continue
    // D2Client.dll 0x6FB2B26B..0x6FB2B283: skip drawing if y < 0 || y + h >= screenH.
    if (resolved.y < 0 || resolved.y + layout.boxH >= screenH) continue

    // D2Client.dll 0x6FB2B28B..0x6FB2B29E: translucent black rect (x, y+4)..(x+w, y+h-1), drawMode 1.
    ctx.fillStyle = 'rgba(0, 0, 0, 0.72)'
    ctx.fillRect(resolved.x, resolved.y + 4, layout.boxW, Math.max(1, layout.boxH - 5))

    // D2Client.dll 0x6FB2B2C8..0x6FB2B2DD: font 13 left-aligned at x + 10, baseline y + 18 + i * 15.
    const textX = resolved.x + 10
    for (let i = 0; i < layout.lines.length; i++) {
      const line = layout.lines[i]!
      const colorName = (D2_COLOR_INDEX_TO_NAME[line.color] ?? 'white') as D2ColorCode
      const lineY = resolved.y + OVERHEAD_BUBBLE_BASELINE_OFFSET_Y + i * CHAT_OVERLAY_LINE_HEIGHT
      hud.font.drawText(ctx, line.text, textX, lineY, {
        font: 'fontingamechat',
        color: colorName,
        align: 'left',
        lang,
      })
    }
  }
  ctx.restore()
}

/**
 * D2Client.dll `0x6FB2C8F0` (raise) / `0x6FB2EC45..0x6FB2ED09` (per-frame expiry + draw) /
 * `0x6FB2B240` (box + lines): the standalone object banner of S2C 0x27 `unitType == 2`, `menu == 3`.
 *
 * Not ported: the other paths that free the banner (`0x6FB2D437`, `0x6FB2E707`), which were not
 * disassembled in full.
 */
export function renderStandaloneObjectBanner(
  hud: HudContext,
  ctx: CanvasRenderingContext2D,
  nowMs: number,
): void {
  const banner = hud.standaloneObjectBanner
  if (!banner || !banner.text) return
  if (banner.seq !== hud.standaloneObjectBannerShownSeq) {
    hud.standaloneObjectBannerShownSeq = banner.seq
    hud.standaloneObjectBannerExpireAtMs = nowMs + standaloneBannerLifetimeMs113c(banner.text)
  }
  // 0x6FB2EC5F..0x6FB2EC65: `cmp [expiry], GetTickCount(); jae draw` - gone once now > expiry.
  if (nowMs > hud.standaloneObjectBannerExpireAtMs) return
  const layout = computeStandaloneBannerLayout113c(banner.text, (s) =>
    hud.font.measureText(s, 'fontingamechat'),
  )
  if (!layout) return
  const profile = hud.viewportProfile
  const panelMode = (hud.leftPanel !== 'none' ? 2 : 0) | (hud.rightPanel !== 'none' ? 1 : 0)
  if (!isStandaloneBannerDrawn113c(layout, panelMode, profile.width, profile.height)) return
  const lang: TblLang = hud.lang === 'ENG' ? 'ENG' : 'CHI'
  ctx.save()
  // 0x6FB2B28B..0x6FB2B29E: D2gfx #10014 rect (x, y + 4) .. (x + w, y + h - 1), colour 0, mode 1.
  // The fill opacity is the one this file already uses for the same routine's overhead bubbles; it
  // is not a value read from the binary.
  ctx.fillStyle = 'rgba(0, 0, 0, 0.72)'
  ctx.fillRect(layout.x, layout.y + 4, layout.width, layout.height - 5)
  for (let i = 0; i < layout.lines.length; i++) {
    const line = layout.lines[i]!
    const colorName = (D2_COLOR_INDEX_TO_NAME[line.color] ?? 'white') as D2ColorCode
    // 0x6FB2B2C8..0x6FB2B2DD: D2Win #10150 at (x + 10, y + 0x12 + i * 0xF). The y is passed
    // through unchanged; how D2Win's y relates to this renderer's baseline was not derived here.
    hud.font.drawText(ctx, line.text, layout.x + 10, layout.y + 0x12 + i * 0xf, {
      font: 'fontingamechat',
      color: colorName,
      lang,
    })
  }
  ctx.restore()
}
