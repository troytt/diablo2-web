/**
 * Main HUD frame orchestrator (`renderHudFrame`) and 1.13c loading door source rect helper.
 */

import { getD2rHdSheetMeta, withD2rHdSheetDrawImage } from '../d2r-hd-sheet.ts'
import { createResolvedHudImagesMap } from '../d2r-ui-image-resolver.ts'
import type { HudContext, LoadingDoorFrameRect113c } from '../hud-context.ts'
import { buildCompactHudLayoutOptions, resolveTouchHudContext } from '../hud-input/hud-input-shared.ts'
import {
  PORTRAIT_STRIP_FIRST_FRAME_X_113C,
  PORTRAIT_STRIP_STRIDE_113C,
  drawPortraitLifeBar113c,
  getPortraitStripPartyAllies113c,
  groundLabelHexToD2Color,
  renderStandaloneObjectBanner,
} from './ground-item-labels.ts'
import { isHudTextMoving } from './hud-chat-overlay.ts'
import { renderHudFramePanelsAndChrome } from './hud-frame-panels.ts'
import { resolveHudD2rUiService, syncHudPointerEvents } from './hud-repaint-dirty.ts'
import { computeDockingLayout, crispHudDpr, shouldRenderHudFrame } from '../hud-viewport-layout.ts'
import { badgesWidth, drawBadges } from '../item-badges.ts'
import { drawLowLifeWarning, lowLifeIntensity } from '../low-life-warning.ts'
import { drawMobileSpriteFit, isMobileHudAtlasReady } from '../mobile-hud-sprites.ts'
import { computeCompactD2rHudMetrics, layoutTouchGroundLabels } from '../touch-controls.ts'
import { resolveMercPortraitIcon, resolvePlayerClassPortraitIcon } from '../../../common/units/pet-type-table.ts'

/**
 * Resolves the source crop rect for frame `0..9` of the 1.13c Wanderer loading door strip
 * (`D2Client.dll 0x6FB71580`).
 *
 * `pack-frontend-ui.ts` packs 10 frames of 256×256 with a 1px gutter into a 2-row 2313×513 grid
 * (frames 0..8 on row 0 at `x = i * 257`, frame 9 on row 1 at `(0, 257)`), whereas D2R HD sheets
 * and legacy single-row strips use a 2560×256 horizontal row (`x = i * 256, y = 0`).
 */
export function resolveLoadingDoorSourceRect113c(
  rawFrameIdx: number,
  logicalWidth: number,
  logicalHeight: number,
  manifestFrames?: readonly LoadingDoorFrameRect113c[] | undefined,
  isHdSingleRowSheet = false,
): { readonly sx: number; readonly sy: number; readonly sw: number; readonly sh: number } {
  const frameIdx = Math.max(0, Math.min(9, Math.trunc(rawFrameIdx)))
  if (isHdSingleRowSheet) {
    return { sx: frameIdx * 256, sy: 0, sw: 256, sh: 256 }
  }
  const mf = manifestFrames?.[frameIdx]
  if (
    mf &&
    mf.w > 0 &&
    mf.h > 0 &&
    mf.x >= 0 &&
    mf.y >= 0 &&
    mf.x + mf.w <= logicalWidth &&
    mf.y + mf.h <= logicalHeight
  ) {
    return { sx: mf.x, sy: mf.y, sw: mf.w, sh: mf.h }
  }
  if (logicalWidth < 2560 && logicalHeight >= 512) {
    const cols = Math.max(1, Math.floor((logicalWidth + 1) / 257))
    return {
      sx: (frameIdx % cols) * 257,
      sy: Math.floor(frameIdx / cols) * 257,
      sw: 256,
      sh: 256,
    }
  }
  return { sx: frameIdx * 256, sy: 0, sw: 256, sh: 256 }
}

const LAST_MOBILE_HUD_BITS = new WeakMap<HudContext, number>()

/**
 * Tick stamina drain/recovery and draw the complete Diablo II HUD for the active `ViewportProfile`.
 */
export function renderHudFrame(
  hud: HudContext,
  nowMs: number = performance.now(),
  playerMoving: boolean = false,
): void {
  // Environment sync (`touchControls.syncFromEnvironment`) runs on resize / MediaQueryList events
  // and mode changes rather than every frame; detect resulting state changes via a 4-bit mask.
  const mobileBits =
    (hud.touchControls.enabled ? 1 : 0) |
    (hud.touchControls.compactHudActive ? 2 : 0) |
    (hud.touchControls.utilityBarCollapsed ? 4 : 0) |
    (hud.touchControls.utilityMenuExpanded ? 8 : 0)
  if (LAST_MOBILE_HUD_BITS.get(hud) !== mobileBits) {
    hud.lastHudFrameTiming = null
  }
  const d2rSvcForRev = resolveHudD2rUiService(hud)
  const d2rIconRevision = d2rSvcForRev === null ? 0 : d2rSvcForRev.getUiRevision()
  if (
    hud.lastHudD2rIconRevision !== undefined &&
    hud.lastHudD2rIconRevision !== d2rIconRevision
  ) {
    hud.lastHudFrameTiming = null
  }
  hud.lastHudD2rIconRevision = d2rIconRevision
  // #940 R3: the cursor lives on its own layer and repaints every call, ahead
  // of both idle gates — cursor animation must never be throttled away.
  if (hud.cursorCanvas !== null) {
    hud.renderCursorLayer(nowMs)
  }
  const ignoreMouse =
    hud.cursorCanvas !== null &&
    hud.leftPanel === 'none' &&
    hud.rightPanel === 'none' &&
    !hud.worldPanels.escapeMenuOpen &&
    hud.worldPanels.npcMenu === null &&
    hud.worldPanels.npcSpeech === null &&
    hud.goldDialog === null &&
    hud.inventory.cursorItem === null &&
    hud.hoveredNpcLabel === null &&
    !hud.hotkeys.openPopup &&
    hud.controlBar.hoveredElement == null &&
    !hud.globes.lifeHovered &&
    !hud.globes.manaHovered &&
    hud.belt.hoveredSlot == null &&
    hud.hotkeys.hoveredSlot == null &&
    hud.hotkeys.hoverSkillId == null
  if (
    hud.enableIdleThrottle &&
    !hud.touchControls.utilityMoving &&
    !isHudTextMoving(hud, nowMs) &&
    !shouldRenderHudFrame(hud.lastHudFrameTiming, hud.mouseX, hud.mouseY, nowMs, 40, ignoreMouse)
  ) {
    // Keep pointer-events hit testing responsive on mouse motion even when the 2D HUD canvas is throttled.
    const prevTiming = hud.lastHudFrameTiming
    if (prevTiming === null || prevTiming.mouseX !== hud.mouseX || prevTiming.mouseY !== hud.mouseY) {
      syncHudPointerEvents(hud, hud.hudCanvas)
    }
    return
  }
  LAST_MOBILE_HUD_BITS.set(hud, mobileBits)
  if (hud.lastHudFrameTiming === null) {
    hud.lastHudFrameTiming = { mouseX: hud.mouseX, mouseY: hud.mouseY, drawMs: nowMs }
  } else {
    hud.lastHudFrameTiming.mouseX = hud.mouseX
    hud.lastHudFrameTiming.mouseY = hud.mouseY
    hud.lastHudFrameTiming.drawMs = nowMs
  }
  if (hud.tradeHallMode) {
    hud.rightPanel = 'inv'
    hud.inventory.visible = true
  }
  hud.syncPlayerContext()
  // Stamina is server state (stat 10 / 0x95); no client-side drain/regen simulation.
  void playerMoving

  const is640 = hud.syncResolutionMode()
  const profile = hud.viewportProfile
  const hasWindow = typeof window !== 'undefined'
  const winW = hasWindow && window.innerWidth ? window.innerWidth : profile.width
  const winH = hasWindow && window.innerHeight ? window.innerHeight : profile.height
  const cssW = Math.max(320, hud.hudCanvas.clientWidth || winW)
  const cssH = Math.max(240, hud.hudCanvas.clientHeight || winH)
  const dpr = crispHudDpr(cssW, cssH, profile, hud.maxRenderDpr)
  const targetW = Math.round(cssW * dpr)
  const targetH = Math.round(cssH * dpr)
  if (hud.hudCanvas.width !== targetW || hud.hudCanvas.height !== targetH) {
    hud.hudCanvas.width = targetW
    hud.hudCanvas.height = targetH
  }

  // Enable pointer events on HUD canvas only when hovering HUD/Panels, holding cursorItem, or in active trade/identify cursor mode.
  // Evaluated before `hudRepaintUnchanged` so pointerEvents stays responsive when cursor moves over/off HUD while pixels are unchanged.
  syncHudPointerEvents(hud, hud.hudCanvas)

  // #940 R2 conservative repaint skip: when nothing any drawer reads has
  // changed since the last full paint (mouse, values, container revision,
  // cursor animation cell) and no timed overlay is active, the canvas
  // already shows exactly what a repaint would produce — skip the whole
  // rasterization.
  if (hud.enableIdleThrottle && !isHudTextMoving(hud, nowMs) && hud.hudRepaintUnchanged(nowMs)) {
    return
  }
  hud.lastFullHudRepaintMs = nowMs

  const docking = computeDockingLayout(cssW, cssH, dpr, profile)
  hud.activeRenderDockingLayout = docking
  const { uiScale, offsetX, offsetY } = docking
  // Panels are authored in native 800x600 coordinates (left at x = 0, right at x = 400); shift them onto their docks.
  const deltaLeft = docking.leftDockX
  const deltaRight = docking.rightDockX - 400
  const panelOffsetY = docking.panelOffsetY ?? profile.panelOffsetY
  const barOffsetX = docking.barOffsetX ?? profile.barOffsetX
  const barOffsetY = docking.barOffsetY ?? profile.barOffsetY

  const rawCtx = hud.ctx ?? hud.hudCanvas.getContext('2d')
  if (!rawCtx) {
    hud.activeRenderDockingLayout = null
    return
  }
  const ctx = hud.ensureCanvas2DContext(rawCtx)
  ctx.imageSmoothingEnabled = false
  ctx.save()
  ctx.imageSmoothingEnabled = false
  ctx.clearRect(0, 0, targetW, targetH)

  // 0. Automap 2D Text Overlay (Warp/Stash Font6 labels, NPC names, Top-Right Gold Font16 Level Name + Difficulty)
  ctx.translate(Math.round(offsetX * dpr), Math.round(offsetY * dpr))
  ctx.scale(uiScale * dpr, uiScale * dpr)

  const origImages = hud.images
  const useHdUi = d2rSvcForRev !== null && d2rSvcForRev.isActive()
  if (useHdUi) {
    hud.images = createResolvedHudImagesMap(origImages, d2rSvcForRev) as Map<string, HTMLImageElement>
  }
  try {
  withD2rHdSheetDrawImage(ctx, useHdUi, () => {

  // D2Client.dll 0x6FB71580 (`LoadingsScreen`): full-screen Wanderer-door act transition overlay
  // covers the entire viewport with zero in-game HUD chrome (bottom bar, globes, belt, icons) drawn on top.
  const actLoad = hud.actLoadingOverlay113c
  if (actLoad.active) {
    ctx.save()
    ctx.fillStyle = '#000000'
    ctx.fillRect(0, 0, profile.width, profile.height)
    const localDoorImg = hud.lang !== 'ENG' ? hud.images.get('loadingDoorLocal') : null
    const doorKey = localDoorImg ? 'loadingDoorLocal' : 'loadingDoor'
    const doorImg = localDoorImg ?? hud.images.get('loadingDoor') ?? null
    const doorX = Math.trunc(profile.width / 2) - 0x80
    const doorY = Math.trunc(profile.height / 2) - 0x80
    if (doorImg && (doorImg.naturalWidth || doorImg.width || 0) >= 256) {
      const hdMeta = getD2rHdSheetMeta(doorImg)
      const logicalW = hdMeta ? hdMeta.logicalW : (doorImg.naturalWidth || doorImg.width || 0)
      const logicalH = hdMeta ? hdMeta.logicalH : (doorImg.naturalHeight || doorImg.height || 0)
      const isHdSingleRow = hdMeta !== undefined && hdMeta.logicalW >= 2560 && hdMeta.logicalH <= 256
      const rect = resolveLoadingDoorSourceRect113c(
        actLoad.frame,
        logicalW,
        logicalH,
        hud.loadingDoorFrames?.[doorKey],
        isHdSingleRow,
      )
      ctx.drawImage(
        doorImg,
        rect.sx,
        rect.sy,
        rect.sw,
        rect.sh,
        doorX,
        doorY,
        rect.sw,
        rect.sh,
      )
    }
    ctx.restore()
    ctx.restore()
    hud.syncPublishedState()
    hud.lastHudFrameTiming = { mouseX: hud.mouseX, mouseY: hud.mouseY, drawMs: nowMs }
    hud.activeRenderDockingLayout = null
    return
  }

  if (hud.lowLifeWarning) drawLowLifeWarning(ctx, profile.width, profile.height, lowLifeIntensity(hud.hp, hud.maxHp), nowMs)
  const compactOpts = hud.touchControls.compactHudActive ? buildCompactHudLayoutOptions(hud) : null
  const compactMetrics = compactOpts
    ? computeCompactD2rHudMetrics(profile.width, profile.height, compactOpts)
    : null
  const reservedTopCss =
    compactMetrics && resolveTouchHudContext(hud) === 'world'
      ? Math.max(
          compactMetrics.utilityGrip.y + compactMetrics.utilityGrip.height,
          hud.touchControls.utilityBarCollapsed && !hud.touchControls.utilityMoving
            ? 0
            : compactMetrics.topUtilityBar.y + compactMetrics.topUtilityBar.height,
        ) + 4
      : 0
  const automapFootprint =
    hud.callbacks.onRenderAutomapOverlay?.(ctx, hud.font, profile.width, profile.height, reservedTopCss) ??
    null

  // 0b. Top-Left Mercenary Portrait & Life Bar (R3.3) + Summoned Minions + Party Mini-Portraits (R5.1)
  // D2Client.dll 0x6FB0C7F0 / 0x6FB0BA90 / 0x6FB0C3D0:
  // portraitDisplayMode113c (`[0x6FBCC284]`): 0 = all, 1 = merc/summons only (party hidden), 2 = all hidden.
  const portraitMode =
    hud.portraitDisplayMode113c ?? (hud.showPartyPortraits === false ? 2 : 0)
  const mobilePortraitAtlas = hud.images.get('mobileHudAtlas')
  const useMobilePortraitFrames =
    hud.touchControls.compactHudActive && isMobileHudAtlasReady(mobilePortraitAtlas)
  const drawMobilePortraitFrame = (
    x: number,
    y: number,
    lifePct: number | null,
    drawContent: () => void,
    highlightBorder = false,
    hostileBorder = false,
  ): void => {
    if (!mobilePortraitAtlas) return
    const fw = 50
    const fh = 50
    const fx = x - 1
    const fy = y - 1
    drawMobileSpriteFit(ctx, mobilePortraitAtlas, 'portrait', fx, fy, fw, fh)
    drawContent()
    drawMobileSpriteFit(ctx, mobilePortraitAtlas, 'portraitRim', fx, fy, fw, fh)
    if (highlightBorder || hostileBorder) {
      ctx.strokeStyle = hostileBorder ? '#c43b3b' : '#e6ce9c'
      ctx.lineWidth = 1.4
      ctx.strokeRect(fx + 1, fy + 1, fw - 2, fh - 2)
    }
    if (lifePct !== null) {
      const barX = x + 3
      const barY = y + 42
      const barW = 42
      const barH = 4
      ctx.fillStyle = '#090908'
      ctx.fillRect(barX, barY, barW, barH)
      const pct = Math.max(0, Math.min(100, lifePct))
      const fillW = Math.round(((barW - 2) * pct) / 100)
      if (fillW > 0) {
        ctx.fillStyle = pct <= 25 ? '#9e2626' : '#345f2a'
        ctx.fillRect(barX + 1, barY + 1, fillW, barH - 2)
        ctx.fillStyle = pct <= 25 ? '#e06464' : '#99b75c'
        ctx.fillRect(barX + 1, barY + 1, fillW, 1)
      }
    }
  }
  if (!hud.tradeHallMode && hud.leftPanel === 'none' && portraitMode !== 2) {
    const atlasImg = hud.images.get('portraitsAtlas')
    // D2Client.dll 0x6FB0C7F0 (portrait strip dispatcher): `nX = 0x0F` (0x6FB0C817), label `nY = 0x48`
    // (0x6FB0C80B), stagger 0 (0x6FB0C813); calls 0x6FB0BA90 (party) FIRST (0x6FB0C991), then 0x6FB0B930
    // (hireling, 0x6FB0C9A7), then the PetType loop. The DC6 cel is drawn at `x = nX` (bottom y = 0x3C = 60,
    // height 41 => y = 19..60), while the 46x5 life bar (`0x6FB0B5A0`) sits ABOVE the cel at y = 14..19.
    let slotX = PORTRAIT_STRIP_FIRST_FRAME_X_113C

    // 1. Allied party members (`0x6FB0BA90`): skipped when portraitMode !== 0 (`0x6FB0BAF5`).
    const samePartyAllies = portraitMode === 0 ? getPortraitStripPartyAllies113c(hud) : []
    let labelStagger = 0
    for (let idx = 0; idx < samePartyAllies.length; idx++) {
      const member = samePartyAllies[idx]!
      const lifePct = Number(member.lifePct ?? 100)
      const classIcon = member.portraitIcon || resolvePlayerClassPortraitIcon(member.charClass)
      const mRect =
        hud.portraitRects[classIcon] || hud.portraitRects[String(classIcon).toLowerCase()]
      const memberName = String(member.name || `P${member.unitId ?? idx + 1}`)
      if (useMobilePortraitFrames) {
        hud.font.drawText(ctx, memberName, slotX + 24, 10, {
          font: 'font6',
          color: 'white',
          hexColor: '#ebe1cc',
          weight: 'normal',
          align: 'center',
          shadow: true,
        })
        drawMobilePortraitFrame(
          slotX,
          13,
          lifePct,
          () => {
            if (mRect && atlasImg) {
              ctx.save()
              ctx.globalAlpha = 0.65
              ctx.drawImage(atlasImg, mRect.x, mRect.y, mRect.w, mRect.h, slotX + 4, 16, 40, 38)
              ctx.restore()
            }
          },
          false,
          Boolean(member.hostile),
        )
      } else {
        ctx.fillStyle = 'rgba(16, 16, 20, 0.82)'
        ctx.fillRect(slotX, 13, 48, 48)
        ctx.strokeStyle = member.hostile ? '#c02020' : '#7a6840'
        ctx.strokeRect(slotX + 0.5, 13.5, 47, 47)

        drawPortraitLifeBar113c(ctx, slotX + 1, lifePct)

        if (mRect && atlasImg) {
          ctx.save()
          ctx.globalAlpha = 0.5
          ctx.drawImage(atlasImg, mRect.x, mRect.y, mRect.w, mRect.h, slotX + 1, 19, 46, 41)
          ctx.restore()
        }

        // 0x6FB0AC70 centres the label on nX + 0x16; nX is the cel X (slotX + 1)
        hud.font.drawText(ctx, memberName, slotX + 1 + 0x16, 0x48 + labelStagger, {
          font: 'font6',
          color: 'white',
          align: 'center',
        })
      }
      labelStagger = labelStagger === 0 ? 0x0a : 0
      slotX += PORTRAIT_STRIP_STRIDE_113C
    }

    // 2. Mercenary (`0x6FB0B930` -> `0x6FB0B5A0`: only living mercenary in `g_pRosterPetList`)
    if (hud.merc && !hud.merc.isDead) {
      const mercLabel = hud.resolveLocalizedMercLabel(hud.merc, hud.lang)
      const hpPct =
        (Number(hud.merc.hp ?? 0) * 100) / Math.max(1, Number(hud.merc.maxHp ?? 1))
      const iconKey = String(hud.merc.iconKey || resolveMercPortraitIcon(hud.merc.classId))
      const pRect = hud.portraitRects[iconKey] || hud.portraitRects[iconKey.toLowerCase()]
      const mercHighlight = Boolean(hud.mercPortraitIconOpen113c && hud.worldPanels.gameExpansion !== false)
      hud.font.drawText(ctx, mercLabel, slotX + 24, useMobilePortraitFrames ? 10 : 9, {
        font: 'font6',
        color: 'gold',
        hexColor: useMobilePortraitFrames ? '#e6ce9c' : undefined,
        weight: useMobilePortraitFrames ? 'normal' : undefined,
        align: 'center',
        shadow: true,
      })

      if (useMobilePortraitFrames) {
        drawMobilePortraitFrame(
          slotX,
          13,
          hpPct,
          () => {
            if (pRect && atlasImg) {
              ctx.drawImage(atlasImg, pRect.x, pRect.y, pRect.w, pRect.h, slotX + 4, 16, 40, 38)
            }
          },
          mercHighlight,
        )
      } else {
        ctx.fillStyle = 'rgba(16, 16, 20, 0.85)'
        ctx.fillRect(slotX, 13, 48, 48)
        // D2Client.dll 0x6FAF5E69 (UI 0x23 `mercPortraitIconOpen113c`): highlight expansion merc portrait icon when active.
        ctx.strokeStyle = mercHighlight ? '#e8c860' : '#8b7344'
        ctx.strokeRect(slotX + 0.5, 13.5, 47, 47)

        drawPortraitLifeBar113c(ctx, slotX + 1, hpPct)

        if (pRect && atlasImg) {
          ctx.drawImage(atlasImg, pRect.x, pRect.y, pRect.w, pRect.h, slotX + 1, 19, 46, 41)
        }
      }
      slotX += 56
    }

    // 3. Summoned Minions (PetType.txt & `0x6FB0B890` -> `0x6FB0B5A0`)
    if (hud.summonPortraits && hud.summonPortraits.length > 0) {
      for (let sIdx = 0; sIdx < hud.summonPortraits.length; sIdx++) {
        const summon = hud.summonPortraits[sIdx]
        if (!summon) continue
        const sLabel = String(summon.label || '')
        hud.font.drawText(ctx, sLabel, slotX + 24, useMobilePortraitFrames ? 10 : 9, {
          font: 'font6',
          color: 'white',
          hexColor: useMobilePortraitFrames ? '#ebe1cc' : undefined,
          weight: useMobilePortraitFrames ? 'normal' : undefined,
          align: 'center',
          shadow: useMobilePortraitFrames,
        })

        if (useMobilePortraitFrames) {
          drawMobilePortraitFrame(
            slotX,
            13,
            summon.drawHp ? Number(summon.lifePct ?? 100) : null,
            () => {
              if (summon.customPortrait) {
                ctx.drawImage(
                  summon.customPortrait,
                  0,
                  0,
                  summon.customPortrait.width,
                  summon.customPortrait.height,
                  slotX + 4,
                  16,
                  40,
                  38,
                )
              } else {
  if (summon.iconKey) {
                  const sRect =
                    hud.portraitRects[summon.iconKey] ||
                    hud.portraitRects[summon.iconKey.toLowerCase()]
                  if (sRect && atlasImg) {
                    ctx.drawImage(atlasImg, sRect.x, sRect.y, sRect.w, sRect.h, slotX + 4, 16, 40, 38)
                  }
                }
              }
            },
          )
          if (summon.iconType === 2 || (summon.count ?? 0) > 1) {
            hud.font.drawText(ctx, String(summon.count ?? 0), slotX + 44, 52, {
              font: 'font6',
              color: 'white',
              hexColor: '#f3ebda',
              weight: 'normal',
              align: 'right',
              shadow: true,
            })
          }
        } else {
          const sFrameY = summon.drawHp ? 13 : 18
          const sFrameH = summon.drawHp ? 48 : 43
          ctx.fillStyle = 'rgba(16, 16, 20, 0.85)'
          ctx.fillRect(slotX, sFrameY, 48, sFrameH)
          ctx.strokeStyle = '#6c5838'
          ctx.strokeRect(slotX + 0.5, sFrameY + 0.5, 47, sFrameH - 1)

          if (summon.drawHp) {
            drawPortraitLifeBar113c(ctx, slotX + 1, Number(summon.lifePct ?? 100))
          }

          if (summon.customPortrait) {
            ctx.drawImage(
              summon.customPortrait,
              0,
              0,
              summon.customPortrait.width,
              summon.customPortrait.height,
              slotX + 1,
              19,
              46,
              41,
            )
          } else if (summon.iconKey) {
            const sRect =
              hud.portraitRects[summon.iconKey] ||
              hud.portraitRects[summon.iconKey.toLowerCase()]
            if (sRect && atlasImg) {
              ctx.drawImage(atlasImg, sRect.x, sRect.y, sRect.w, sRect.h, slotX + 1, 19, 46, 41)
            }
          }

          if (summon.iconType === 2 || (summon.count ?? 0) > 1) {
            hud.font.drawText(ctx, String(summon.count ?? 0), slotX + 4, 30, {
              font: 'font6',
              color: 'white',
              align: 'left',
            })
          }
        }
        slotX += 56
      }
    }
  }

  // 0c-pre. Ground Item Loot Beams (Diablo III-style vertical light pillar + 2:1 isometric base ring, Issue #957)
  if (
    !hud.groundItemBeamsRenderedExternally &&
    hud.groundItemEnhancements.showUniqueSetBeams &&
    hud.groundItemBeams.length > 0
  ) {
    hud.renderGroundItemBeams(ctx, nowMs)
  }

  // 0c-touch. D2R Forward Targeting Cone & Locked Monster Ground Halo (Mobile Phase 2, Issue #1382)
  if (hud.touchControls.enabled && hud.leftPanel === 'none' && hud.rightPanel === 'none') {
    hud.touchControls.drawWorldConeAndTargetOverlay(
      ctx,
      hud.font,
      Math.round(profile.width / 2),
      Math.round(profile.height / 2 - 20),
    )
  }

  // 0c-touch. Touch-sized, spring-separated ground labels with leader lines (#1385 / #1970):
  // finger-sized 28px plaques that never stack, each tappable via `activeGroundLabelBoxes`.
  const useTouchGroundLabels =
    hud.touchControls.enabled && hud.showGroundLabels && hud.groundItemLabelBoxes.length > 0
  if (useTouchGroundLabels) {
    const touchBoxes = layoutTouchGroundLabels(
      hud.groundItemLabelBoxes.map((b) => ({
        id: Number(b.id),
        label: b.text,
        quality: b.color,
        screenX: Math.round(b.x + b.width / 2),
        screenY: Math.round(b.y + b.height),
        textWidthPx: hud.font.renderedWidth(ctx, b.text, 'font16'),
      })),
      profile.width,
      profile.height,
    )
    hud.touchControls.activeGroundLabelBoxes = touchBoxes
    ctx.save()
    for (const tb of touchBoxes) {
      if (tb.displaced) {
        ctx.beginPath()
        ctx.moveTo(Math.round(tb.boxX + tb.boxWidth / 2), tb.boxY + tb.boxHeight)
        ctx.lineTo(Math.round(tb.anchorX), Math.round(tb.anchorY))
        ctx.strokeStyle = 'rgba(199, 161, 88, 0.55)'
        ctx.lineWidth = 1
        ctx.stroke()
      }
      ctx.fillStyle = 'rgba(0, 0, 0, 0.72)'
      ctx.fillRect(tb.boxX, tb.boxY, tb.boxWidth, tb.boxHeight)
      hud.font.drawText(ctx, tb.label, Math.round(tb.boxX + tb.boxWidth / 2), Math.round(tb.boxY + tb.boxHeight - 8), {
        font: 'font16',
        color: groundLabelHexToD2Color(tb.quality),
        align: 'center',
      })
    }
    ctx.restore()
  } else if (hud.touchControls.activeGroundLabelBoxes.length > 0) {
    hud.touchControls.activeGroundLabelBoxes = []
  }

  // 0c. Ground Item Labels (`D2Client.dll` `0x6fb08fb0` Alt labels & `0x6fb6fec0` / `D2Win_10085` single hover plaque)
  if (!useTouchGroundLabels && hud.groundItemLabelBoxes.length > 0) {
    ctx.save()
    const usePersistentLabelStyle =
      hud.showGroundLabels || hud.groundItemEnhancements.alwaysShowUniqueSetLabels
    for (const box of hud.groundItemLabelBoxes) {
      ctx.fillStyle = usePersistentLabelStyle
        ? box.isHovered
          ? 'rgba(16, 36, 104, 0.85)'
          : 'rgba(0, 0, 0, 0.5)'
        : 'rgba(0, 0, 0, 0.75)'
      // D2Win.dll #10013 (0x6F8F2E90 DrawFramedTextBg):
      // clamp x in [0, W - boxW], yBottom in [boxH, H - 31] (0x6F8F2EEE: add edi, 0xffffffe1),
      // and baseline at yBottom - trunc(baselineMult * tbl[10] / 10) (-3px ENG / -2px CHI for Font16).
      const clampedX = Math.max(0, Math.min(Math.max(0, profile.width - box.width), box.x))
      const maxYBottom = Math.max(box.height, profile.height - 31)
      const clampedYBottom = Math.max(box.height, Math.min(maxYBottom, box.y + box.height))
      const clampedY = clampedYBottom - box.height
      ctx.fillRect(clampedX, clampedY, box.width, box.height)
      const d2Color = groundLabelHexToD2Color(box.color)
      const badges = hud.groundLabelBadges(box.id)
      const textWidth = hud.font.renderedWidth(ctx, box.text, 'font16')
      const textLeft = Math.round(clampedX + (box.width - textWidth - badgesWidth(badges, hud.font)) / 2)
      const textCenterX = textLeft + textWidth / 2
      // D2Win.dll #10013 (0x6F8F2E90 DrawFramedTextBg -> 0x6F8F2F2E `lea ecx, [eax+eax*2]`):
      // baseline inset is unconditionally `trunc(3 * tbl[10] / 10)` (`3` px for Font16 across all locales).
      const font16Height =
        typeof hud.font.getFontHeight113c === 'function' ? hud.font.getFontHeight113c('font16') : 10
      const baselineInset = Math.trunc((3 * font16Height) / 10)
      const textBaselineY = Math.round(clampedYBottom - baselineInset)
      hud.font.drawText(ctx, box.text, textCenterX, textBaselineY, {
        font: 'font16',
        color: d2Color,
        align: 'center',
      })
      drawBadges(ctx, hud.font, badges, textLeft + textWidth, clampedY + box.height / 2)
    }
    ctx.restore()
  }

  // 0d. Hovered NPC / Object Overhead Name Label (`D2Client.dll` `0x6FB70C70` / `0x6FB70D30`, `D2Win.dll` `#10110`)
  //     Per-category gating: `[0x6FBC3A68]` (`npcSpeech`) suppresses town NPCs (`0x6FB70C82`) and
  //     objects (`0x6FB7102C`) only; `[0x6FBC9721]` (`npcMenu`) suppresses NPCs, objects, and
  //     merc/shadow (`0x6FB707C3`). Remote players, Decoy, and warps stay visible.
  if (hud.hoveredNpcLabel) {
    const { text, screenX, screenY, color, hpRatio128, category } = hud.hoveredNpcLabel
    const isNpcOrObj = category === undefined || category === 'npc' || category === 'object'
    const suppressedBySpeech = Boolean(hud.worldPanels.npcSpeech) && isNpcOrObj
    const suppressedByMenu = Boolean(hud.worldPanels.npcMenu) && (isNpcOrObj || category === 'merc')
    if (text && !suppressedBySpeech && !suppressedByMenu) {
      ctx.save()
      const canvasW = profile.width
      const canvasH = profile.height
      const lines = text.split('\n')
      const lineH = hud.lang === 'ENG' ? 16 : 14
      let maxLineW = 0
      for (const line of lines) {
        const w = hud.font.measureText(line, 'font16')
        if (w > maxLineW) maxLineW = w
      }
      const boxW = maxLineW + 8
      const boxH = lineH * lines.length
      const boxX = Math.max(0, Math.min(Math.max(0, canvasW - boxW), Math.round(screenX - boxW / 2)))
      const rawBoxY = Math.round(screenY - boxH + 4)
      const boxY = Math.max(0, Math.min(Math.max(0, canvasH - boxH - 5), rawBoxY))
      // D2Win.dll 0x6F8F34A3..0x6F8F3508 (`DrawPopupText` / `#10070`): non-overlapping health fill
      // `nearest(0x50, 0, 0)` = RGB(92, 0, 0) mode 1 (50%) on left, black mode 2 (75%) on remainder.
      const clamped =
        hpRatio128 !== undefined && hpRatio128 > 0
          ? Math.max(0, Math.min(128, Math.trunc(hpRatio128)))
          : 0
      const fillW = clamped > 0 ? Math.max(0, Math.min(boxW, (boxW * clamped) >> 7)) : 0
      if (fillW > 0) {
        ctx.fillStyle = 'rgba(92, 0, 0, 0.5)'
        ctx.fillRect(boxX, boxY, fillW, boxH)
      }
      if (boxW - fillW > 0) {
        ctx.fillStyle = 'rgba(0, 0, 0, 0.75)'
        ctx.fillRect(boxX + fillW, boxY, boxW - fillW, boxH)
      }
      for (let li = 0; li < lines.length; li++) {
        hud.font.drawText(
          ctx,
          lines[li]!,
          boxX + Math.round(boxW / 2),
          boxY + li * lineH + Math.round(lineH * 0.75),
          {
            font: 'font16',
            color: color ?? 'white',
            align: 'center',
          },
        )
      }
      ctx.restore()
    }
  }

  // 0e. Unit Overhead Speech Bubbles (`D2Client.dll` `0x6fb2ca40` `MSG_DrawOverheadSpeech` & `0x6fb2af20` `MSG_ResolveOverheadOverlap`)
  hud.renderOverheadSpeechBubbles(ctx, nowMs)
  renderStandaloneObjectBanner(hud, ctx, nowMs)

  if (hud.messageLogEntries.length > 0 && hud.worldPanels.messageLogEntries.length === 0) {
    hud.worldPanels.messageLogEntries = hud.messageLogEntries
  }

  renderHudFramePanelsAndChrome(hud, {
    ctx,
    nowMs,
    is640,
    profile,
    deltaLeft,
    deltaRight,
    panelOffsetY,
    barOffsetX,
    barOffsetY,
    panelScale: uiScale * dpr,
    useHdUi,
    d2rUiRevision: d2rIconRevision,
    compactOpts,
    compactMetrics,
    automapFootprint,
  })

  ctx.restore()
  hud.syncPublishedState()
  hud.lastHudFrameTiming = { mouseX: hud.mouseX, mouseY: hud.mouseY, drawMs: nowMs }
  hud.activeRenderDockingLayout = null
  })
  } finally {
    if (useHdUi) hud.images = origImages
  }
}
