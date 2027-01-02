/**
 * Diablo II v1.13c HUD Viewport & Docking Coordinate Math + Skill Damage Formatters
 * (`src/client/ui/hud-viewport-layout.ts`).
 *
 * Extracted from `hud-manager.ts`:
 * - 800x600 / 640x480 / widescreen `ViewportProfile` aspect-ratio scaling (`computeHudLayout`)
 * - Left/right dock panel coordinate transforms (`computeDockingLayout`, `toControlBarLocal`,
 *   `toLeftDockLocal`, `fromLeftDockLocal`, `toRightDockLocal`, `fromRightDockLocal`)
 * - Client CSS <-> logical viewport coordinate conversion (`clientToLogical`, `logicalToClient`)
 * - Idle 25Hz HUD frame throttle gate (`shouldRenderHudFrame`)
 * - Equipped weapon base damage resolution & skill damage string formatting
 *   (`resolveEquippedWeaponBaseDamage`, `computeHudSkillDamageString`)
 */

import {
  isExtendedViewport,
  VIEWPORT_800x600,
  type ViewportProfile,
} from '../view/viewport-profile.ts'
import type {
  DockingLayout,
  GroundItemBeamDescriptor,
  HudContext,
  HudLayout,
  SafeAreaHudBounds,
  SafeAreaInsets,
} from './hud-context.ts'
import { crispRenderDpr, devicePixelRatioOrOne } from '../view/crisp-scale.ts'

export type {
  DockingLayout,
  GroundItemBeamDescriptor,
  HudLayout,
  SafeAreaHudBounds,
  SafeAreaInsets,
}



export function normalizeSafeAreaInsets(
  insets?: Partial<SafeAreaInsets> | null | undefined,
): SafeAreaInsets {
  const clamp = (v: number | undefined): number =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.min(200, v) : 0
  return {
    top: clamp(insets?.top),
    right: clamp(insets?.right),
    bottom: clamp(insets?.bottom),
    left: clamp(insets?.left),
  }
}

/**
 * Computes the logical HUD safe area box inside `0..profile.width` × `0..profile.height`
 * after accounting for pillarbox/letterbox margins (`offsetX`, `offsetY`) and physical
 * screen cutouts (`SafeAreaInsets`).
 *
 * When a pillarbox margin (`offsetX`) already absorbs part or all of a horizontal notch inset,
 * only the remaining unabsorbed portion pushes `safeLeftLogical` / `safeRightLogical` inward.
 */
export function computeSafeAreaHudBounds(
  cssW: number,
  cssH: number,
  dpr: number = 1,
  profile: ViewportProfile = VIEWPORT_800x600,
  insets?: Partial<SafeAreaInsets> | null | undefined,
): SafeAreaHudBounds {
  const layout = computeHudLayout(cssW, cssH, dpr, profile)
  const norm = normalizeSafeAreaInsets(insets)
  const scale = layout.uiScale > 0 ? layout.uiScale : 1

  const rightMarginCss = Math.max(0, cssW - layout.offsetX - profile.width * scale)
  const bottomMarginCss = Math.max(0, cssH - layout.offsetY - profile.height * scale)

  const effectiveLeftCss = Math.max(0, norm.left - layout.offsetX)
  const effectiveRightCss = Math.max(0, norm.right - rightMarginCss)
  const effectiveTopCss = Math.max(0, norm.top - layout.offsetY)
  const effectiveBottomCss = Math.max(0, norm.bottom - bottomMarginCss)

  const insetLeftLogical = Math.min(profile.width * 0.25, effectiveLeftCss / scale)
  const insetRightLogical = Math.min(profile.width * 0.25, effectiveRightCss / scale)
  const insetTopLogical = Math.min(profile.height * 0.25, effectiveTopCss / scale)
  const insetBottomLogical = Math.min(profile.height * 0.25, effectiveBottomCss / scale)

  const safeLeftLogical = insetLeftLogical
  const safeRightLogical = Math.max(safeLeftLogical, profile.width - insetRightLogical)
  const safeTopLogical = insetTopLogical
  const safeBottomLogical = Math.max(safeTopLogical, profile.height - insetBottomLogical)

  return {
    insetsCss: norm,
    insetTopLogical,
    insetRightLogical,
    insetBottomLogical,
    insetLeftLogical,
    safeLeftLogical,
    safeRightLogical,
    safeTopLogical,
    safeBottomLogical,
    safeWidthLogical: safeRightLogical - safeLeftLogical,
    safeHeightLogical: safeBottomLogical - safeTopLogical,
  }
}



/**
 * Computes 1:1 uniform aspect ratio scaling and horizontal centering margins
 * for the active Diablo II HUD viewport (`ViewportProfile` size) onto an arbitrary window/canvas size.
 */
export function computeHudLayout(
  cssW: number,
  cssH: number,
  dpr: number = 1,
  profile: ViewportProfile = VIEWPORT_800x600,
): HudLayout {
  const safeW = Number.isFinite(cssW) && cssW > 0 ? cssW : 1
  const safeH = Number.isFinite(cssH) && cssH > 0 ? cssH : 1
  const safeDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1
  const uiScale = Math.min(safeW / profile.width, safeH / profile.height)
  const offsetX = Math.max(0, (safeW - profile.width * uiScale) / 2)
  const offsetY = Math.max(0, safeH - profile.height * uiScale)

  return {
    uiScale,
    offsetX,
    offsetY,
    dpr: safeDpr,
    physicalScale: uiScale * safeDpr,
    physicalOffsetX: Math.round(offsetX * safeDpr),
    physicalOffsetY: Math.round(offsetY * safeDpr),
  }
}

export const crispHudDpr = (
  cssW: number,
  cssH: number,
  profile: ViewportProfile,
  maxDpr?: number | undefined,
): number => {
  const rawDpr = devicePixelRatioOrOne()
  const cappedRaw = maxDpr !== undefined && maxDpr > 0 ? Math.min(rawDpr, maxDpr) : rawDpr
  const computed = crispRenderDpr(computeDockingLayout(cssW, cssH, 1, profile).uiScale, cappedRaw)
  return maxDpr !== undefined && maxDpr > 0 ? Math.min(computed, maxDpr) : computed
}

/**
 * On-demand HUD repaint decision. The HUD is a 2D canvas covering the viewport
 * that used to repaint on every `requestAnimationFrame` (measured 60.5 clears +
 * ~2965 drawImage/s while standing still) even though its fastest real change
 * is the 25Hz server logic (orbs/belt are event-driven). Redraw immediately
 * while the mouse moves when the software cursor shares this canvas or a panel
 * / tooltip is open; otherwise at most every `minIntervalMs`.
 */
export function shouldRenderHudFrame(
  prev: { mouseX: number; mouseY: number; drawMs: number } | null,
  mouseX: number,
  mouseY: number,
  nowMs: number,
  minIntervalMs = 40,
  ignoreMouse = false,
): boolean {
  if (prev === null) return true
  if (!ignoreMouse && (mouseX !== prev.mouseX || mouseY !== prev.mouseY)) return true
  return nowMs - prev.drawMs >= minIntervalMs
}

/**
 * Computes widescreen panel docking layout metrics, margins, and central vision corridor.
 *
 * Extended profiles (larger than 800×600) pin the 400px dock panels to the logical viewport edges:
 * left dock at `x = 0`, right dock at `x = width - 400`, corridor `400..width - 400`. The 800×600
 * profile docks the panels against the browser window margins instead (`marginW`).
 */
export function computeDockingLayout(
  cssW: number,
  cssH: number,
  dpr: number = 1,
  profile: ViewportProfile = VIEWPORT_800x600,
): DockingLayout {
  if (isExtendedViewport(profile)) {
    const layout = computeHudLayout(cssW, cssH, dpr, profile)
    const marginW = layout.uiScale > 0 ? layout.offsetX / layout.uiScale : 0
    const rightDockX = profile.width - 400
    const channelWidthLogical = rightDockX - 400
    return {
      ...layout,
      marginW,
      leftDockX: 0,
      rightDockX,
      channelLeft: 400,
      channelRight: rightDockX,
      channelWidthLogical,
      channelWidthCss: channelWidthLogical * layout.uiScale,
      isWidescreen: true,
      barOffsetX: profile.barOffsetX,
      barOffsetY: profile.barOffsetY,
      panelOffsetY: profile.panelOffsetY,
    }
  }

  if (profile.id === '640x480') {
    const layout = computeHudLayout(cssW, cssH, dpr, profile)
    const marginW = layout.uiScale > 0 ? layout.offsetX / layout.uiScale : 0
    return {
      ...layout,
      marginW,
      leftDockX: -80,
      rightDockX: 320,
      channelLeft: 320,
      channelRight: 320,
      channelWidthLogical: 0,
      channelWidthCss: 0,
      isWidescreen: false,
      barOffsetX: 0,
      barOffsetY: 0,
      panelOffsetY: -60,
    }
  }

  const layout = computeHudLayout(cssW, cssH, dpr, VIEWPORT_800x600)
  const marginW = layout.uiScale > 0 ? layout.offsetX / layout.uiScale : 0
  const leftDockX = 0
  const rightDockX = 400
  const channelLeft = 400
  const channelRight = 400
  const channelWidthLogical = 0
  const channelWidthCss = 0
  const isWidescreen = false

  return {
    ...layout,
    marginW,
    leftDockX,
    rightDockX,
    channelLeft,
    channelRight,
    channelWidthLogical,
    channelWidthCss,
    isWidescreen,
    barOffsetX: 0,
    barOffsetY: 0,
    panelOffsetY: 0,
  }
}

export function clientToLogical(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
  dpr: number = 1,
  profile: ViewportProfile = VIEWPORT_800x600,
): { x: number; y: number } {
  const safeClientX = Number.isFinite(clientX) ? clientX : 0
  const safeClientY = Number.isFinite(clientY) ? clientY : 0
  const { uiScale, offsetX, offsetY } = computeHudLayout(rect.width, rect.height, dpr, profile)
  const left = Number.isFinite(rect.left) ? rect.left : 0
  const top = Number.isFinite(rect.top) ? rect.top : 0
  return {
    x: (safeClientX - left - offsetX) / uiScale,
    y: (safeClientY - top - offsetY) / uiScale,
  }
}

export function logicalToClient(
  logicalX: number,
  logicalY: number,
  rect: { left: number; top: number; width: number; height: number },
  dpr: number = 1,
  profile: ViewportProfile = VIEWPORT_800x600,
): { x: number; y: number } {
  const safeLogicalX = Number.isFinite(logicalX) ? logicalX : 0
  const safeLogicalY = Number.isFinite(logicalY) ? logicalY : 0
  const { uiScale, offsetX, offsetY } = computeHudLayout(rect.width, rect.height, dpr, profile)
  const left = Number.isFinite(rect.left) ? rect.left : 0
  const top = Number.isFinite(rect.top) ? rect.top : 0
  return {
    x: safeLogicalX * uiScale + left + offsetX,
    y: safeLogicalY * uiScale + top + offsetY,
  }
}

/**
 * Converts a logical viewport coordinate `(x, y)` into the 800×600-local coordinate space
 * of the bottom control bar region (`controlBar`, `globes`, `belt`, `hotkeys`).
 */
export function toControlBarLocal(
  x: number,
  y: number,
  docking: Pick<DockingLayout, 'barOffsetX' | 'barOffsetY'>,
): { x: number; y: number } {
  return {
    x: x - (docking.barOffsetX ?? 0),
    y: y - (docking.barOffsetY ?? 0),
  }
}

/**
 * Converts a logical viewport coordinate `(x, y)` into the 800×600-local coordinate space
 * of the left dock panel region (`charSheet`, `worldPanels`).
 */
export function toLeftDockLocal(
  x: number,
  y: number,
  docking: Pick<DockingLayout, 'leftDockX' | 'panelOffsetY'>,
): { x: number; y: number } {
  return {
    x: x - docking.leftDockX,
    y: y - (docking.panelOffsetY ?? 0),
  }
}

/**
 * Reverse-translates a left-dock-local coordinate `(localX, localY)` back into
 * logical viewport coordinates (used for hovered item tooltip anchoring).
 */
export function fromLeftDockLocal(
  localX: number,
  localY: number,
  docking: Pick<DockingLayout, 'leftDockX' | 'panelOffsetY'>,
): { x: number; y: number } {
  return {
    x: localX + docking.leftDockX,
    y: localY + (docking.panelOffsetY ?? 0),
  }
}

/**
 * Converts a logical viewport coordinate `(x, y)` into the 800×600-local coordinate space
 * of the right dock panel region (`inventory`, `skillTree`), where the right panel is
 * authored at `x = 400..800, y = 0..553`.
 */
export function toRightDockLocal(
  x: number,
  y: number,
  docking: Pick<DockingLayout, 'rightDockX' | 'panelOffsetY'>,
): { x: number; y: number } {
  const deltaRight = docking.rightDockX - 400
  return {
    x: x - deltaRight,
    y: y - (docking.panelOffsetY ?? 0),
  }
}

/**
 * Reverse-translates a right-dock-local coordinate `(localX, localY)` back into
 * logical viewport coordinates (used for hovered item tooltip anchoring).
 */
export function fromRightDockLocal(
  localX: number,
  localY: number,
  docking: Pick<DockingLayout, 'rightDockX' | 'panelOffsetY'>,
): { x: number; y: number } {
  const deltaRight = docking.rightDockX - 400
  return {
    x: localX + deltaRight,
    y: localY + (docking.panelOffsetY ?? 0),
  }
}

export { computeHudSkillDamageString, resolveEquippedWeaponBaseDamage, type SkillDamageHudLike } from '../ui-model/hud-skill-damage.ts'

export function getHudCanvasRect(hud: HudContext): DOMRect {
  const hasWindow = typeof window !== 'undefined'
  const dpr = hasWindow && window.devicePixelRatio ? window.devicePixelRatio : 1
  const winW = hasWindow && window.innerWidth ? window.innerWidth : hud.viewportProfile.width
  const winH = hasWindow && window.innerHeight ? window.innerHeight : hud.viewportProfile.height
  const cw = hud.hudCanvas?.clientWidth ?? 0
  const ch = hud.hudCanvas?.clientHeight ?? 0
  const w = hud.hudCanvas?.width ?? 0
  const h = hud.hudCanvas?.height ?? 0
  const key = `${cw}:${ch}:${w}:${h}:${winW}:${winH}:${dpr}:${hud.viewportProfile.id}`
  if (hud.cachedCanvasRect && hud.cachedCanvasRectKey === key) {
    return hud.cachedCanvasRect
  }
  const fallbackW = cw || w || hud.viewportProfile.width
  const fallbackH = ch || h || hud.viewportProfile.height
  const rect =
    hud.hudCanvas?.getBoundingClientRect?.() ??
    ({
      left: 0,
      top: 0,
      width: fallbackW,
      height: fallbackH,
      right: fallbackW,
      bottom: fallbackH,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect)
  hud.cachedCanvasRect = rect
  hud.cachedCanvasRectKey = key
  return rect
}

interface CachedDockingLayoutEntry {
  cssW: number
  cssH: number
  dpr: number
  profile: HudContext['viewportProfile']
  profileId: string
  profileWidth: number
  profileHeight: number
  layout: DockingLayout
}

const activeDockingLayoutCache = new WeakMap<HudContext, CachedDockingLayoutEntry>()

export function getActiveHudDockingLayout(hud: HudContext): DockingLayout {
  if (hud.activeRenderDockingLayout) {
    return hud.activeRenderDockingLayout
  }
  const hasWindow = typeof window !== 'undefined'
  const dpr = Math.min(hasWindow && window.devicePixelRatio ? window.devicePixelRatio : 1, 2)
  const cw = hud.hudCanvas?.clientWidth ?? 0
  const ch = hud.hudCanvas?.clientHeight ?? 0
  const rect = cw > 0 && ch > 0 ? null : hud.getCanvasRect()
  const canvasW = cw || rect?.width || (hud.hudCanvas?.width ?? 0)
  const canvasH = ch || rect?.height || (hud.hudCanvas?.height ?? 0)
  const profile = hud.viewportProfile
  const winW = hasWindow && window.innerWidth ? window.innerWidth : profile.width
  const winH = hasWindow && window.innerHeight ? window.innerHeight : profile.height
  const cssW = Math.max(320, canvasW || winW)
  const cssH = Math.max(240, canvasH || winH)
  const cached = activeDockingLayoutCache.get(hud)
  if (
    cached !== undefined &&
    cached.cssW === cssW &&
    cached.cssH === cssH &&
    cached.dpr === dpr &&
    cached.profile === profile &&
    cached.profileId === profile.id &&
    cached.profileWidth === profile.width &&
    cached.profileHeight === profile.height
  ) {
    return cached.layout
  }
  const layout = computeDockingLayout(cssW, cssH, dpr, profile)
  if (cached !== undefined) {
    cached.cssW = cssW
    cached.cssH = cssH
    cached.dpr = dpr
    cached.profile = profile
    cached.profileId = profile.id
    cached.profileWidth = profile.width
    cached.profileHeight = profile.height
    cached.layout = layout
  } else {
    activeDockingLayoutCache.set(hud, {
      cssW,
      cssH,
      dpr,
      profile,
      profileId: profile.id,
      profileWidth: profile.width,
      profileHeight: profile.height,
      layout,
    })
  }
  return layout
}
