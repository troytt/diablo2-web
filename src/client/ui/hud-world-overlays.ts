/**
 * Diablo II v1.13c Main HUD Frame & World-Space Overlays Renderer (`src/client/ui/hud-world-overlays.ts`).
 *
 * Extracted from `hud-manager.ts`:
 * - Complete HUD frame orchestration (`renderHudFrame`, `hudRepaintUnchanged`, `ensureCanvas2DContext`)
 * - Top-left Mercenary / Summon / Party roster portraits (`hasVisibleTopLeftPortraits`)
 * - Diablo III-style Unique/Set ground item loot beams (`renderGroundItemBeams`)
 * - Ground item label boxes & hovered NPC overhead plaque (`groundLabelHexToD2Color`)
 * - Unit overhead speech bubbles (`renderOverheadSpeechBubbles`)
 * - Top-left real-time chat & event message stream (`renderChatOverlay`)
 * - Dedicated animated cursor canvas layer & cursor renderer (`renderCursorLayer`, `setCursorLayerActive`, `renderCursor`)
 */

import { FONT_BASELINE_OFFSET, type D2ColorCode, type D2FontRenderer } from './font.ts'
import { BAKED_UI_MANIFEST } from '../../common/items/baked-ui-meta.ts'
import {
  resolveMercPortraitIcon,
  resolvePlayerClassPortraitIcon,
} from '../../common/units/pet-type-table.ts'
import {
  type UiInventoryItem,
  EQUIP_SLOTS_KEYS,
  hasAnyOwnKey,
  resolveItemSpriteRect,
  isUiItemEthereal,
} from './inventory.ts'
import { requireTbl, type TblLang } from '../i18n/lang.ts'
import { resolveTblKey } from '../../common/data/canonical-tbl-strings.ts'
import {
  ENDGAME_COUNTDOWN_COLOR_ID_113C,
  ENDGAME_COUNTDOWN_DRAW_Y_113C,
  ENDGAME_COUNTDOWN_TBL_ID_113C,
  formatEndgameCountdownText113c,
} from '../world/quest-log-state.ts'
import { LineGlide } from './line-glide.ts'
import { drawXpBar, drawXpGains } from './xp-bar.ts'
import { drawToasts } from './toasts.ts'
import { isUseItemPanel } from './panels/panel-layout-constants.ts'
import { drawLowLifeWarning, lowLifeIntensity } from './low-life-warning.ts'
import type { AutomapHudFootprint } from './minimap.ts'
import { drawAutoCombatBadge } from './auto-combat-badge.ts'
import { drawPotionShortageBadge } from './potion-shortage-badge.ts'
import { badgesWidth, drawBadges } from './item-badges.ts'
import type { GroundItemEnhancementsConfig } from '../settings/client-settings.ts'
import {
  CHAT_OVERLAY_LINE_HEIGHT,
  CHAT_OVERLAY_MAX_ACTIVE_LINES,
  D2_COLOR_INDEX_TO_NAME,
  OVERHEAD_BUBBLE_BASELINE_OFFSET_Y,
  computeChatOverlayLayout113c,
  computeOverheadBubbleLayout113c,
  computeStandaloneBannerLayout113c,
  isStandaloneBannerDrawn113c,
  standaloneBannerLifetimeMs113c,
  resolveOverheadBubbleOverlap113c,
  resolveOverheadBubbleText113c,
  wrapChatText113c,
  type OverheadSpeechRect113c,
} from '../../common/chat/chat-113c.ts'
import {
  computeDockingLayout,
  crispHudDpr,
  shouldRenderHudFrame,
  type DockingLayout,
} from './hud-viewport-layout.ts'
import type { HudManager } from './hud-manager.ts'
import { renderLevelEntryTitle113c } from './level-entry-title.ts'
import {
  layoutTouchGroundLabels,
  readSafeAreaInsetsLogical,
  toMonsterTargetHudInfo,
} from './touch-controls.ts'
import { resolveTouchHudContext } from './hud-input-router.ts'
import { getGlobalD2rUiAssetsService, type D2rUiAssetsService } from './d2r-ui-service.ts'
import { createResolvedHudImagesMap } from './d2r-ui-image-resolver.ts'
import { getD2rHdSheetMeta, withD2rHdSheetDrawImage } from './d2r-hd-sheet.ts'

export interface LoadingDoorFrameRect113c {
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
}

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

interface HudRenderInternal {
  lastHudFrameTiming: { mouseX: number; mouseY: number; drawMs: number } | null
  lastFullHudRepaintMs: number
  lastIdleRepaintSignature: string | null
  lastCursorLayerSignature: string | null
  lastHudD2rIconRevision?: number | undefined
  readonly cursorCanvas: HTMLCanvasElement | null
  readonly hudCanvas: HTMLCanvasElement
  readonly d2rUiService?: D2rUiAssetsService | null | undefined
  activeRenderDockingLayout: DockingLayout | null
  groundItemEnhancements: GroundItemEnhancementsConfig
  images: Map<string, HTMLImageElement>
  loadingDoorFrames?: {
    readonly loadingDoor?: readonly LoadingDoorFrameRect113c[] | undefined
    readonly loadingDoorLocal?: readonly LoadingDoorFrameRect113c[] | undefined
  }
  itemRects: Record<string, { x: number; y: number; w: number; h: number }>
  portraitRects: Record<string, { x: number; y: number; w: number; h: number }>
  readonly callbacks: {
    onRenderAutomapOverlay?: (
      ctx: CanvasRenderingContext2D,
      font: D2FontRenderer,
      logicalWidth: number,
      logicalHeight: number,
    ) => AutomapHudFootprint | null | void
  }
  syncResolutionMode(): boolean
  resolveLocalizedMercLabel(merc: any, lang?: TblLang): string
  computeActiveSkillDmgString(skillId: number): string
  buildControlBarState(): any
  drawGoldDialog(ctx: CanvasRenderingContext2D): void
  hudRepaintUnchanged(nowMs: number): boolean
  ensureCanvas2DContext(rawCtx: CanvasRenderingContext2D): CanvasRenderingContext2D
  renderCursorLayer(nowMs: number): void
}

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

function resolveHudD2rUiService(internal: HudRenderInternal): D2rUiAssetsService | null {
  return internal.d2rUiService === null
    ? null
    : (internal.d2rUiService ?? getGlobalD2rUiAssetsService())
}

/**
 * #940 R2 conservative repaint-skip test (idle throttle only). Returns true
 * when every input a HUD drawer reads is byte-identical to the last painted
 * frame, no timed overlay (chat fade, speech bubbles, quest alert, open
 * panels, ground labels) is active, and the 250ms safety repaint is not due.
 */
export function hudRepaintUnchanged(hud: HudManager, nowMs: number): boolean {
  if (hud.tradeHallMode) return false
  const internal = hud as unknown as HudRenderInternal
  if (hud.leftPanel !== 'none' && hud.leftPanel !== 'char') return false
  if (hud.rightPanel !== 'none' && hud.rightPanel !== 'inv' && hud.rightPanel !== 'skill') return false
  if (hud.worldPanels.npcMenu !== null || hud.worldPanels.npcSpeech !== null || hud.goldDialog !== null) return false
  if (hud.inventory.isIdentifyMode() || hud.pendingIdentifyScrollId !== null) return false
  if (hud.worldPanels.escapeMenuOpen) return false
  if (hud.chatInputOpen || hud.chatOverlayMessages.length > 0 || hud.overheadSpeechBubbles.length > 0) return false
  // Unique/Set loot beams pulse continuously via `Math.sin(nowMs * 0.0042 + b.id * 1.37)`;
  // static ground-item label plaques are fully captured by `signature` below.
  if (internal.groundItemEnhancements.showUniqueSetBeams && hud.groundItemBeams.length > 0) return false
  // Level entry title (0x6fb6f0d0) is time-animated: repaint while it is up or the level has just changed.
  if (hud.levelEntryTitle.active) return false
  const entryLevelId = hud.resolveLevelEntryLevelId()
  if (entryLevelId !== null && entryLevelId > 0 && entryLevelId !== hud.levelEntryTitle.lastLevel) return false
  const cursorInfo = hud.cursor.getCurrentFrame(nowMs)
  const needsMouseCoordsInSignature =
    internal.cursorCanvas === null ||
    (hud.showXpBar && hud.leftPanel === 'none' && hud.rightPanel === 'none' && hud.mouseY <= 36)
  const signature = [
    internal.hudCanvas.width,
    internal.hudCanvas.height,
    needsMouseCoordsInSignature ? `${hud.mouseX},${hud.mouseY}` : '',
    hud.leftPanel,
    hud.rightPanel,
    hud.lang,
    hud.isRunning ? 1 : 0,
    hud.leftPanel === 'char'
      ? `${hud.charSheet.attrs.level}:${hud.charSheet.attrs.statPoints}:${hud.charSheet.attrs.str}:${hud.charSheet.attrs.dex}:${hud.charSheet.attrs.vit}:${hud.charSheet.attrs.ene}:${hud.charSheet.hoveredStat ?? ''}:${hud.charSheet.hoveredDamageHand ?? ''}:${hud.charSheet.hoveredElement ?? ''}:${hud.charSheet.closeButton.frame()}:${hud.charSheet.pressedStatKey ?? ''}:${hud.charSheet.advancedStatsOpen ? 1 : 0}`
      : '',
    hud.rightPanel === 'inv'
      ? `${hud.inventory.weaponSwapSet}:${Math.floor(hud.inventory.gold)}:${hud.inventory.closeButton.frame()}:${hud.inventory.hoveredButton ?? ''}:${hud.inventory.hoveredItem ? `${hud.inventory.hoveredItem.item.id}@${hud.inventory.hoveredItem.x},${hud.inventory.hoveredItem.y}` : ''}:${hud.inventory.cursorItem?.id ?? ''}:${hud.inventory.playerContextSeq}:${hud.inventory.gridItems.length}:${EQUIP_SLOTS_KEYS.map((k) => hud.inventory.equipped[k]?.id ?? '').join(',')}`
      : '',
    hud.rightPanel === 'skill'
      ? `${hud.skillTree.activeTab}:${hud.skillTree.unspentSkillPoints}:${hud.skillTree.hoveredSkill?.skillId ?? -1}:${hud.skillTree.closeButton.frame()}`
      : '',
    hud.controlBar.hoveredElement ?? '',
    hud.controlBar.miniPanelOpen ? 1 : 0,
    hud.controlBar.pressedRun ? 1 : 0,
    hud.controlBar.pressedMenuToggle ? 1 : 0,
    hud.controlBar.pressedAction ?? '',
    hud.controlBar.pressedPlus ?? '',
    hud.globes.lifeHovered ? 1 : 0,
    hud.globes.manaHovered ? 1 : 0,
    hud.globes.lifeTextPinned ? 1 : 0,
    hud.globes.manaTextPinned ? 1 : 0,
    hud.belt.isExpanded ? 1 : 0,
    hud.belt.hoveredSlot ? `${hud.belt.hoveredSlot.row},${hud.belt.hoveredSlot.col}` : '',
    hud.belt.countTotalPotions(),
    hud.hotkeys.leftSkillId,
    hud.hotkeys.rightSkillId,
    hud.hotkeys.openPopup ?? '',
    hud.hotkeys.hoveredSlot ?? '',
    hud.hotkeys.hoverSkillId ?? -1,
    hud.hotkeys.hoverSpeedbarSkillId ?? -1,
    hud.hotkeys.hoveredPopupSkill ? `${hud.hotkeys.hoveredPopupSkill.side}:${hud.hotkeys.hoveredPopupSkill.skillId}` : '',
    hud.hotkeys.hoveredGrantedSkill ? `${hud.hotkeys.hoveredGrantedSkill.kind}:${hud.hotkeys.hoveredGrantedSkill.skillId}` : '',
    hud.hotkeys.getGrantedSkillsKey?.() ?? '',
    hud.hoveredNpcLabel
      ? `${hud.hoveredNpcLabel.text}@${Math.round(hud.hoveredNpcLabel.screenX)},${Math.round(hud.hoveredNpcLabel.screenY)}`
      : '',
    hud.targetMonster
      ? `${hud.targetMonster.unitId ?? ''}:${hud.targetMonster.name}:${hud.targetMonster.customDisplayName?.zh ?? ''}:${hud.targetMonster.hp}:${hud.targetMonster.maxHp}:${hud.targetMonster.rank ?? ''}`
      : '',
    hud.showGroundLabels ? 1 : 0,
    internal.groundItemEnhancements.alwaysShowUniqueSetLabels ? 1 : 0,
    hud.groundItemLabelBoxes.length > 0
      ? hud.groundItemLabelBoxes
          .map((b) => `${b.id}:${b.x},${b.y},${b.width}:${b.color}:${b.text}:${b.isHovered ? 1 : 0}`)
          .join(',')
      : '',
    hud.questAlert?.alertPressed === true && hud.hitTestQuestAlert(hud.mouseX, hud.mouseY) ? 1 : 0,
    hud.autoCombatBadge?.on ?? -1,
    hud.potionShortage ?? '',
    // On the dedicated cursor layer the animation cell no longer touches the
    // HUD canvas, so it stops participating in the skip signature there.
    ...(internal.cursorCanvas !== null ? [] : [cursorInfo.frame?.x ?? -1, cursorInfo.frame?.y ?? -1]),
    hud.hp,
    hud.maxHp,
    hud.mana,
    hud.maxMana,
    hud.stamina,
    hud.maxStamina,
    hud.isStaminaBlue,
    hud.poisoned,
    hud.isDead,
    hud.healthPotActive,
    hud.manaPotActive,
    // Quest alert (`0x6face5f0`) is press-state driven, not time-animated:
    // visibility + pressed flag capture every pixel it can change.
    hud.questAlert === null ? -1 : hud.questAlert.alertVisible ? 1 : 0,
    hud.questAlert?.alertPressed === true ? 1 : 0,
    // `pingMs` is deliberately excluded: it jitters on nearly every sync and
    // the 4Hz safety repaint bounds its display staleness.
    hud.showFps ? hud.currentFps : -1,
    hud.showFps ? hud.skippedFps : -1,
    hud.showFps ? (hud.fpsMode ?? 'compact') : '',
    hud.showFps ? hud.videoMode : '',
    hud.touchControls.enabled ? 1 : 0,
    hud.touchControls.compactHudActive ? 1 : 0,
    hud.touchControls.hudLayoutMode,
    hud.touchControls.joystickMode,
    hud.touchControls.activeSkillBank,
    hud.touchControls.joystick.active ? 1 : 0,
    Math.round(hud.touchControls.joystick.originX),
    Math.round(hud.touchControls.joystick.originY),
    Math.round(hud.touchControls.joystick.knobX),
    Math.round(hud.touchControls.joystick.knobY),
    hud.touchControls.isLockFeedbackActive(nowMs)
      ? Math.max(1, Math.ceil((hud.touchControls.lockFeedbackUntilMs - nowMs) / 80))
      : 0,
    hud.touchControls.lockedMonster?.candidate.unitId ?? -1,
    hud.touchControls.utilityMenuExpanded ? 1 : 0,
    hud.touchControls.wheelPickerSlotIndex ?? -1,
    hud.touchControls.selectedPanelItem?.item.id ?? '',
    hud.touchControls.lockedInteractable?.id ?? -1,
    hud.touchControls.vectorAim
      ? `${hud.touchControls.vectorAim.targetScreenX},${hud.touchControls.vectorAim.targetScreenY}`
      : '',
    hud.merc && !hud.merc.isDead ? `${hud.merc.hp}/${hud.merc.maxHp}/${hud.merc.lifePct}` : 'nomerc',
    hud.summonPortraits && hud.summonPortraits.length > 0
      ? hud.summonPortraits
          .map((s) => `${s.petType}:${s.count}:${s.lifePct}:${s.label ?? ''}:${s.customSkinKey ?? ''}`)
          .join(',')
      : '',
    hud.partyMembers && hud.partyMembers.length > 0
      ? hud.partyMembers.map((p) => `${p.unitId}:${p.lifePct}:${p.partyState}`).join(',')
      : '',
    hud.actLoadingOverlay113c.active ? `load:${hud.actLoadingOverlay113c.frame}` : '',
    hud.hirelingTutorialPopupVisible113c ? 'htip' : '',
    hud.mercPortraitIconOpen113c ? 'micon' : '',
    hud.hudRevision,
    resolveHudD2rUiService(internal)?.getUiRevision() ?? 0,
  ].join('|')
  const prevSignature = internal.lastIdleRepaintSignature
  internal.lastIdleRepaintSignature = signature
  // Safety net: force a full repaint whenever the last one is older than
  // 250ms, so any signal the signature failed to enumerate still updates
  // at 4Hz instead of freezing.
  if (nowMs - internal.lastFullHudRepaintMs >= 250) return false
  return signature === prevSignature
}

export function ensureCanvas2DContext(rawCtx: CanvasRenderingContext2D): CanvasRenderingContext2D {
  const noop = () => {}
  const methods = [
    'save',
    'restore',
    'clearRect',
    'fillRect',
    'strokeRect',
    'fillText',
    'strokeText',
    'scale',
    'translate',
    'rotate',
    'transform',
    'setTransform',
    'resetTransform',
    'beginPath',
    'closePath',
    'moveTo',
    'lineTo',
    'rect',
    'arc',
    'fill',
    'stroke',
    'clip',
    'drawImage',
    'setLineDash',
  ] as const
  const target = rawCtx as unknown as Record<string, unknown>
  for (const m of methods) {
    if (typeof target[m] !== 'function') {
      target[m] = noop
    }
  }
  if (typeof target.measureText !== 'function') {
    target.measureText = (text: string) => ({ width: String(text ?? '').length * 8 })
  }
  if (typeof target.createLinearGradient !== 'function') {
    target.createLinearGradient = () => ({ addColorStop: noop })
  }
  if (typeof target.createRadialGradient !== 'function') {
    target.createRadialGradient = () => ({ addColorStop: noop })
  }
  return rawCtx
}

/**
 * Tick stamina drain/recovery and draw the complete Diablo II HUD for the active `ViewportProfile`.
 */
export function renderHudFrame(
  hud: HudManager,
  nowMs: number = performance.now(),
  playerMoving: boolean = false,
): void {
  const internal = hud as unknown as HudRenderInternal
  // Auto-detect mobile / Chrome DevTools responsive touch mode on each frame so toggling
  // mobile emulation in the browser immediately activates D2R compact HUD & virtual controls.
  const prevTouchEnabled = hud.touchControls.enabled
  const prevCompactActive = hud.touchControls.compactHudActive
  hud.touchControls.syncFromEnvironment()
  if (
    prevTouchEnabled !== hud.touchControls.enabled ||
    prevCompactActive !== hud.touchControls.compactHudActive
  ) {
    internal.lastHudFrameTiming = null
  }
  const d2rSvcForRev = resolveHudD2rUiService(internal)
  const d2rIconRevision = d2rSvcForRev === null ? 0 : d2rSvcForRev.getUiRevision()
  if (
    internal.lastHudD2rIconRevision !== undefined &&
    internal.lastHudD2rIconRevision !== d2rIconRevision
  ) {
    internal.lastHudFrameTiming = null
  }
  internal.lastHudD2rIconRevision = d2rIconRevision
  // #940 R3: the cursor lives on its own layer and repaints every call, ahead
  // of both idle gates — cursor animation must never be throttled away.
  if (internal.cursorCanvas !== null) {
    internal.renderCursorLayer(nowMs)
  }
  if (
    hud.enableIdleThrottle &&
    !isHudTextMoving(hud, nowMs) &&
    !shouldRenderHudFrame(internal.lastHudFrameTiming, hud.mouseX, hud.mouseY, nowMs)
  ) {
    return
  }
  internal.lastHudFrameTiming = { mouseX: hud.mouseX, mouseY: hud.mouseY, drawMs: nowMs }
  if (hud.tradeHallMode) {
    hud.rightPanel = 'inv'
    hud.inventory.visible = true
  }
  hud.syncPlayerContext()
  // Stamina is server state (stat 10 / 0x95); no client-side drain/regen simulation.
  void playerMoving

  const is640 = internal.syncResolutionMode()
  const profile = hud.viewportProfile
  const hasWindow = typeof window !== 'undefined'
  const winW = hasWindow && window.innerWidth ? window.innerWidth : profile.width
  const winH = hasWindow && window.innerHeight ? window.innerHeight : profile.height
  const cssW = Math.max(320, internal.hudCanvas.clientWidth || winW)
  const cssH = Math.max(240, internal.hudCanvas.clientHeight || winH)
  const dpr = crispHudDpr(cssW, cssH, profile)
  const targetW = Math.round(cssW * dpr)
  const targetH = Math.round(cssH * dpr)
  if (internal.hudCanvas.width !== targetW || internal.hudCanvas.height !== targetH) {
    internal.hudCanvas.width = targetW
    internal.hudCanvas.height = targetH
  }

  // Enable pointer events on HUD canvas only when hovering HUD/Panels, holding cursorItem, or in active trade/identify cursor mode.
  // Evaluated before `hudRepaintUnchanged` so pointerEvents stays responsive when cursor moves over/off HUD while pixels are unchanged.
  const intercept =
    hud.isPointInterceptedByHud(hud.mouseX, hud.mouseY) ||
    hud.inventory.cursorItem !== null ||
    hud.worldPanels.vendorTradeState !== 'idle' ||
    hud.inventory.isIdentifyMode() ||
    hud.pendingIdentifyScrollId !== null
  if (internal.hudCanvas.style) {
    internal.hudCanvas.style.pointerEvents = intercept ? 'auto' : 'none'
  }

  // #940 R2 conservative repaint skip: when nothing any drawer reads has
  // changed since the last full paint (mouse, values, container revision,
  // cursor animation cell) and no timed overlay is active, the canvas
  // already shows exactly what a repaint would produce — skip the whole
  // rasterization.
  if (hud.enableIdleThrottle && !isHudTextMoving(hud, nowMs) && internal.hudRepaintUnchanged(nowMs)) {
    return
  }
  internal.lastFullHudRepaintMs = nowMs

  const docking = computeDockingLayout(cssW, cssH, dpr, profile)
  internal.activeRenderDockingLayout = docking
  const { uiScale, offsetX, offsetY } = docking
  // Panels are authored in native 800x600 coordinates (left at x = 0, right at x = 400); shift them onto their docks.
  const deltaLeft = docking.leftDockX
  const deltaRight = docking.rightDockX - 400
  const panelOffsetY = docking.panelOffsetY ?? profile.panelOffsetY
  const barOffsetX = docking.barOffsetX ?? profile.barOffsetX
  const barOffsetY = docking.barOffsetY ?? profile.barOffsetY

  const rawCtx = hud.ctx ?? internal.hudCanvas.getContext('2d')
  if (!rawCtx) {
    internal.activeRenderDockingLayout = null
    return
  }
  const ctx = internal.ensureCanvas2DContext(rawCtx)
  ctx.imageSmoothingEnabled = false
  ctx.save()
  ctx.imageSmoothingEnabled = false
  ctx.clearRect(0, 0, targetW, targetH)

  // 0. Automap 2D Text Overlay (Warp/Stash Font6 labels, NPC names, Top-Right Gold Font16 Level Name + Difficulty)
  ctx.translate(Math.round(offsetX * dpr), Math.round(offsetY * dpr))
  ctx.scale(uiScale * dpr, uiScale * dpr)

  const origImages = internal.images
  const useHdUi = d2rSvcForRev !== null && d2rSvcForRev.isActive()
  if (useHdUi) {
    internal.images = createResolvedHudImagesMap(origImages, d2rSvcForRev) as Map<string, HTMLImageElement>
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
    const localDoorImg = hud.lang !== 'ENG' ? internal.images.get('loadingDoorLocal') : null
    const doorKey = localDoorImg ? 'loadingDoorLocal' : 'loadingDoor'
    const doorImg = localDoorImg ?? internal.images.get('loadingDoor') ?? null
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
        internal.loadingDoorFrames?.[doorKey],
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
    internal.lastHudFrameTiming = { mouseX: hud.mouseX, mouseY: hud.mouseY, drawMs: nowMs }
    internal.activeRenderDockingLayout = null
    return
  }

  if (hud.lowLifeWarning) drawLowLifeWarning(ctx, profile.width, profile.height, lowLifeIntensity(hud.hp, hud.maxHp), nowMs)
  const automapFootprint = internal.callbacks.onRenderAutomapOverlay?.(ctx, hud.font, profile.width, profile.height) ?? null

  // 0b. Top-Left Mercenary Portrait & Life Bar (R3.3) + Summoned Minions + Party Mini-Portraits (R5.1)
  // D2Client.dll 0x6FB0C7F0 / 0x6FB0BA90 / 0x6FB0C3D0:
  // portraitDisplayMode113c (`[0x6FBCC284]`): 0 = all, 1 = merc/summons only (party hidden), 2 = all hidden.
  const portraitMode =
    hud.portraitDisplayMode113c ?? (hud.showPartyPortraits === false ? 2 : 0)
  if (!hud.tradeHallMode && hud.leftPanel === 'none' && portraitMode !== 2) {
    const atlasImg = internal.images.get('portraitsAtlas')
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
      ctx.fillStyle = 'rgba(16, 16, 20, 0.82)'
      ctx.fillRect(slotX, 13, 48, 48)
      ctx.strokeStyle = member.hostile ? '#c02020' : '#7a6840'
      ctx.strokeRect(slotX + 0.5, 13.5, 47, 47)

      drawPortraitLifeBar113c(ctx, slotX + 1, lifePct)

      const classIcon = member.portraitIcon || resolvePlayerClassPortraitIcon(member.charClass)
      const mRect =
        internal.portraitRects[classIcon] || internal.portraitRects[String(classIcon).toLowerCase()]
      if (mRect && atlasImg) {
        ctx.save()
        ctx.globalAlpha = 0.5
        ctx.drawImage(atlasImg, mRect.x, mRect.y, mRect.w, mRect.h, slotX + 1, 19, 46, 41)
        ctx.restore()
      }

      const memberName = String(member.name || `P${member.unitId ?? idx + 1}`)
      // 0x6FB0AC70 centres the label on nX + 0x16; nX is the cel X (slotX + 1)
      hud.font.drawText(ctx, memberName, slotX + 1 + 0x16, 0x48 + labelStagger, {
        font: 'font6',
        color: 'white',
        align: 'center',
      })
      labelStagger = labelStagger === 0 ? 0x0a : 0
      slotX += PORTRAIT_STRIP_STRIDE_113C
    }

    // 2. Mercenary (`0x6FB0B930` -> `0x6FB0B5A0`: only living mercenary in `g_pRosterPetList`)
    if (hud.merc && !hud.merc.isDead) {
      const mercLabel = internal.resolveLocalizedMercLabel(hud.merc, hud.lang)
      hud.font.drawText(ctx, mercLabel, slotX + 24, 9, {
        font: 'font6',
        color: 'gold',
        align: 'center',
        shadow: true,
      })

      const hpPct =
        (Number(hud.merc.hp ?? 0) * 100) / Math.max(1, Number(hud.merc.maxHp ?? 1))
      ctx.fillStyle = 'rgba(16, 16, 20, 0.85)'
      ctx.fillRect(slotX, 13, 48, 48)
      // D2Client.dll 0x6FAF5E69 (UI 0x23 `mercPortraitIconOpen113c`): highlight expansion merc portrait icon when active.
      ctx.strokeStyle =
        hud.mercPortraitIconOpen113c && hud.worldPanels.gameExpansion !== false
          ? '#e8c860'
          : '#8b7344'
      ctx.strokeRect(slotX + 0.5, 13.5, 47, 47)

      drawPortraitLifeBar113c(ctx, slotX + 1, hpPct)

      const iconKey = String(hud.merc.iconKey || resolveMercPortraitIcon(hud.merc.classId))
      const pRect = internal.portraitRects[iconKey] || internal.portraitRects[iconKey.toLowerCase()]
      if (pRect && atlasImg) {
        ctx.drawImage(atlasImg, pRect.x, pRect.y, pRect.w, pRect.h, slotX + 1, 19, 46, 41)
      }
      slotX += 56
    }

    // 3. Summoned Minions (PetType.txt & `0x6FB0B890` -> `0x6FB0B5A0`)
    if (hud.summonPortraits && hud.summonPortraits.length > 0) {
      for (let sIdx = 0; sIdx < hud.summonPortraits.length; sIdx++) {
        const summon = hud.summonPortraits[sIdx]
        if (!summon) continue
        const sLabel = String(summon.label || '')
        hud.font.drawText(ctx, sLabel, slotX + 24, 9, {
          font: 'font6',
          color: 'white',
          align: 'center',
        })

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
        } else {
          const sRect =
            internal.portraitRects[summon.iconKey] ||
            internal.portraitRects[String(summon.iconKey).toLowerCase()]
          if (sRect && atlasImg) {
            ctx.drawImage(atlasImg, sRect.x, sRect.y, sRect.w, sRect.h, slotX + 1, 19, 46, 41)
          }
        }

        if (summon.iconType === 2 || summon.count > 1) {
          hud.font.drawText(ctx, String(summon.count), slotX + 4, 30, {
            font: 'font6',
            color: 'white',
            align: 'left',
          })
        }
        slotX += 56
      }
    }
  }

  // 0c-pre. Ground Item Loot Beams (Diablo III-style vertical light pillar + 2:1 isometric base ring, Issue #957)
  if (internal.groundItemEnhancements.showUniqueSetBeams && hud.groundItemBeams.length > 0) {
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
      hud.showGroundLabels || internal.groundItemEnhancements.alwaysShowUniqueSetLabels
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

  // 1. Left-Half Dock Panel (`0..400, panelOffsetY..panelOffsetY+553`, or `0..320, 0..432` in 640x480)
  const borderLeftImg = is640 ? null : (internal.images.get('borderLeft') ?? null)
  const borderRightImg = is640 ? null : (internal.images.get('borderRight') ?? null)
  hud.charSheet.touchBatchAllocEnabled = hud.touchControls.enabled
  if (hud.leftPanel === 'char') {
    ctx.save()
    ctx.translate(deltaLeft, panelOffsetY)
    hud.charSheet.draw(
      ctx,
      {
        hp: hud.hp,
        maxHp: hud.maxHp,
        mana: hud.mana,
        maxMana: hud.maxMana,
        stamina: hud.stamina,
        maxStamina: hud.maxStamina,
        leftSkillDmg:
          hud.charSheet.attrs.leftSkillDmg ||
          internal.computeActiveSkillDmgString(hud.hotkeys.leftSkillId),
        rightSkillDmg:
          hud.charSheet.attrs.rightSkillDmg ||
          internal.computeActiveSkillDmgString(hud.hotkeys.rightSkillId),
      },
      {
        borderLeftImg,
        charSheetImg:
          (!hud.worldPanels.gameExpansion ? internal.images.get('charSheetClassic') : null) ??
          internal.images.get('charSheet') ??
          null,
        buySellBtnImg: internal.images.get('buySellBtn') ?? null,
        levelBtnImg: internal.images.get('levelBtn') ?? null,
        questLastImg: internal.images.get('questLast') ?? null,
      },
      hud.font,
      true,
    )
    ctx.restore()
  } else if (hud.leftPanel !== 'none') {
    ctx.save()
    const isPendingTradeOnly =
      hud.leftPanel === 'trade' &&
      !hud.trade?.active &&
      (hud.trade?.pendingModal === 'wait' || hud.trade?.pendingModal === 'request')
    if (
      hud.leftPanel !== 'hire' &&
      hud.leftPanel !== 'msg' &&
      !isPendingTradeOnly &&
      !isUseItemPanel(hud.leftPanel)
    ) {
      ctx.translate(deltaLeft, panelOffsetY)
    }
    if (hud.partyMembers.length > 0 && hud.worldPanels.partyMembers.length === 0) {
      hud.worldPanels.partyMembers = hud.partyMembers
    }
    if (!hud.worldPanels.localPlayerName && hud.charSheet.attrs.name) {
      hud.worldPanels.localPlayerName = hud.charSheet.attrs.name
    }
    if (hud.worldPanels.localPlayerClass === null && hud.currentClass !== null) {
      hud.worldPanels.localPlayerClass = hud.currentClass
    }
    if (hud.worldPanels.localPlayerLevel <= 1 && hud.charSheet.attrs.level > 1) {
      hud.worldPanels.localPlayerLevel = hud.charSheet.attrs.level
    }
    if (
      hud.leftPanel === 'quest' ||
      hud.leftPanel === 'waypoint' ||
      hud.leftPanel === 'stash' ||
      hud.leftPanel === 'cube' ||
      hud.leftPanel === 'vendor' ||
      hud.leftPanel === 'merc' ||
      hud.leftPanel === 'party' ||
      hud.leftPanel === 'barkscroll' ||
      hud.leftPanel === 'recipescroll'
    ) {
      hud.worldPanels.drawLeftDockPanel(
        ctx,
        hud.leftPanel,
        {
          borderLeftImg,
          questBgImg: internal.images.get('questBg') ?? null,
          waypointBgImg: internal.images.get('waypointBg') ?? null,
          stashBgImg: internal.images.get('stashBg') ?? null,
          cubeBgImg: internal.images.get('cubeBg') ?? null,
          vendorBgImg: internal.images.get('vendorBg') ?? null,
          vendorTabsImg: internal.images.get('vendorTabs') ?? null,
          buySellBtnImg: internal.images.get('buySellBtn') ?? null,
          goldCoinBtnImg: internal.images.get('goldCoinBtn') ?? null,
          miniConvertImg: internal.images.get('miniConvert') ?? null,
          questsAtlasImg: internal.images.get('questsAtlas') ?? null,
          itemsAtlasImg: internal.images.get('itemsAtlas') ?? null,
          waypointTabsImg: internal.images.get('waypointTabs') ?? null,
          waypointTabsClassicImg: internal.images.get('waypointTabsClassic') ?? null,
          waypointIconsImg: internal.images.get('waypointIcons') ?? null,
          questTabsImg: internal.images.get('questTabs') ?? null,
          questTabsClassicImg: internal.images.get('questTabsClassic') ?? null,
          questSocketsImg: internal.images.get('questSockets') ?? null,
          questLastImg: internal.images.get('questLast') ?? null,
          scroinBgImg: internal.images.get('scroinBg') ?? null,
          scroinRunesImg: internal.images.get('scroinRunes') ?? null,
          scroinGlowImg: internal.images.get('scroinGlow') ?? null,
          horadricBgImg: internal.images.get('horadricBg') ?? null,
          invpsImg: internal.images.get('invps') ?? null,
          recipeScrollBgImg: internal.images.get('recipeScrollBg') ?? null,
          mercBgImg: internal.images.get('mercBg') ?? null,
          invArmorImg: internal.images.get('invArmor') ?? null,
          invHelmGloveImg: internal.images.get('invHelmGlove') ?? null,
          invWeaponsImg: internal.images.get('invWeapons') ?? null,
          partyBgImg: internal.images.get('partyBg') ?? null,
          partyButtonsImg: internal.images.get('partyButtons') ?? null,
          partyBoxesImg: internal.images.get('partyBoxes') ?? null,
          partyBarImg: internal.images.get('partyBar') ?? null,
          nowMs,
          inventory: hud.inventory,
        },
        hud.font,
      )
    } else if (typeof (hud.worldPanels as any).renderActiveLeftPanel === 'function') {
      ;(hud.worldPanels as any).renderActiveLeftPanel(
        ctx,
        hud.leftPanel,
        hud.font,
        {
          borderLeftImg,
          boxPiecesImg: internal.images.get('boxPieces'),
          focus16Img: internal.images.get('focus16'),
          textSlidImg: internal.images.get('textSlid') ?? internal.images.get('textslid'),
          horadricBgImg: internal.images.get('horadricBg') ?? null,
          upgradeBgImg: internal.images.get('upgradeBg') ?? null,
          buySellBtnImg: internal.images.get('buySellBtn') ?? null,
          tradeBgImg: internal.images.get('tradeBg') ?? null,
          tradeBtnImg: internal.images.get('tradeBtn') ?? null,
          goldCoinBtnImg: internal.images.get('goldCoinBtn') ?? null,
          itemsAtlasImg: internal.images.get('itemsAtlas') ?? null,
          partyBgImg: internal.images.get('partyBg') ?? null,
          partyButtonsImg: internal.images.get('partyButtons') ?? null,
          partyBoxesImg: internal.images.get('partyBoxes') ?? null,
          partyBarImg: internal.images.get('partyBar') ?? null,
          inventory: hud.inventory,
        },
        profile.width,
        profile.height,
      )
    } else {
      hud.worldPanels.drawLeftDockPanel(
        ctx,
        hud.leftPanel as any,
        {
          borderLeftImg,
          questBgImg: internal.images.get('questBg') ?? null,
          waypointBgImg: internal.images.get('waypointBg') ?? null,
          stashBgImg: internal.images.get('stashBg') ?? null,
          cubeBgImg: internal.images.get('cubeBg') ?? null,
          vendorBgImg: internal.images.get('vendorBg') ?? null,
          vendorTabsImg: internal.images.get('vendorTabs') ?? null,
          buySellBtnImg: internal.images.get('buySellBtn') ?? null,
          goldCoinBtnImg: internal.images.get('goldCoinBtn') ?? null,
          miniConvertImg: internal.images.get('miniConvert') ?? null,
          questsAtlasImg: internal.images.get('questsAtlas') ?? null,
          itemsAtlasImg: internal.images.get('itemsAtlas') ?? null,
          waypointTabsImg: internal.images.get('waypointTabs') ?? null,
          waypointTabsClassicImg: internal.images.get('waypointTabsClassic') ?? null,
          waypointIconsImg: internal.images.get('waypointIcons') ?? null,
          questTabsImg: internal.images.get('questTabs') ?? null,
          questTabsClassicImg: internal.images.get('questTabsClassic') ?? null,
          questSocketsImg: internal.images.get('questSockets') ?? null,
          questLastImg: internal.images.get('questLast') ?? null,
          scroinBgImg: internal.images.get('scroinBg') ?? null,
          scroinRunesImg: internal.images.get('scroinRunes') ?? null,
          scroinGlowImg: internal.images.get('scroinGlow') ?? null,
          mercBgImg: internal.images.get('mercBg') ?? null,
          invArmorImg: internal.images.get('invArmor') ?? null,
          invHelmGloveImg: internal.images.get('invHelmGlove') ?? null,
          invWeaponsImg: internal.images.get('invWeapons') ?? null,
          partyBgImg: internal.images.get('partyBg') ?? null,
          partyButtonsImg: internal.images.get('partyButtons') ?? null,
          partyBoxesImg: internal.images.get('partyBoxes') ?? null,
          partyBarImg: internal.images.get('partyBar') ?? null,
          nowMs,
          inventory: hud.inventory,
        },
        hud.font,
      )
    }
    ctx.restore()
  } else if (hud.tradeHallMode) {
    ctx.save()
    ctx.translate(deltaLeft, panelOffsetY)
    ctx.fillStyle = '#0c0a08'
    ctx.fillRect(0, 0, 400, 553)
    if (borderLeftImg) {
      ctx.drawImage(borderLeftImg, 0, 0)
    }
    ctx.fillStyle = 'rgba(14, 12, 10, 0.94)'
    ctx.fillRect(80, 60, 320, 432)
    ctx.strokeStyle = '#5a482c'
    ctx.lineWidth = 1
    ctx.strokeRect(80.5, 60.5, 319, 431)
    const hintTitle =
      hud.tradeHallIdleHint?.title ||
      (hud.lang === 'ENG' ? 'Trade Hall Workspace' : '暗黑破坏神 II · 交易工作台')
    const hintSub =
      hud.tradeHallIdleHint?.subtitle ||
      (hud.lang === 'ENG'
        ? 'Open A1 Stash or select a player to start trading'
        : '点击上方「打开 A1 储藏箱」整理装备，或在左侧选择玩家发起交易')
    hud.font.drawText(ctx, hintTitle, 240, 256, {
      font: 'font16',
      color: 'gold',
      align: 'center',
    })
    hud.font.drawText(ctx, hintSub, 240, 286, {
      font: 'font16',
      color: 'white',
      align: 'center',
    })
    ctx.restore()
  }

  // 2. Right-Half Dock Panel (`400+deltaRight..800+deltaRight, panelOffsetY..panelOffsetY+553`, or `320..640, 0..432` in 640x480)
  if (hud.rightPanel === 'inv') {
    hud.inventory.stashOpen = hud.leftPanel === 'stash'
    hud.inventory.lang = hud.lang
    ctx.save()
    ctx.translate(deltaRight, panelOffsetY)
    hud.inventory.draw(
      ctx,
      {
        borderRightImg,
        invSheetImg:
          (!hud.worldPanels.gameExpansion ? internal.images.get('invSheetClassic') : null) ??
          internal.images.get('invSheet') ??
          null,
        invTab0Img: internal.images.get('invTab0') ?? null,
        invTab1Img: internal.images.get('invTab1') ?? null,
        buySellBtnImg: internal.images.get('buySellBtn') ?? null,
        goldCoinBtnImg: internal.images.get('goldCoinBtn') ?? null,
        gemSocketImg: internal.images.get('gemSocket') ?? null,
        itemsAtlasImg: internal.images.get('itemsAtlas') ?? null,
        itemRects: internal.itemRects,
      },
      hud.font,
    )
    ctx.restore()
  } else if (hud.rightPanel === 'skill') {
    if (internal.d2rUiService !== undefined) {
      hud.skillTree.d2rUiService = internal.d2rUiService
    }
    ctx.save()
    ctx.translate(deltaRight, panelOffsetY)
    hud.skillTree.draw(
      ctx,
      {
        borderRightImg,
        skillPointsImg: internal.images.get('skillPoints') ?? null,
        skillTabsImg: internal.images.get('skillTabs') ?? null,
        buySellBtnImg: internal.images.get('buySellBtn') ?? null,
      },
      hud.font,
      true,
    )
    ctx.restore()
  }

  // 2b. Top-Left Real-Time Chat & Event Message Stream Overlay (`D2Client.dll` `0x6fb2b730` `MSG_DrawChatOverlay`)
  hud.renderChatOverlay(ctx, profile.width, nowMs)
  const overlayLang = hud.lang === 'ENG' ? 'ENG' : 'CHI'
  if (hud.autoCombatBadge !== null) drawAutoCombatBadge(ctx, hud.font, hud.autoCombatBadge, barOffsetX, barOffsetY, overlayLang)
  if (hud.potionShortage !== null) drawPotionShortageBadge(ctx, hud.font, hud.potionShortage, barOffsetX, barOffsetY, overlayLang)
  if (hud.showXpBar) {
    const xpState = internal.buildControlBarState()
    hud.xpRate.record(xpState.xp, nowMs)
    hud.xpGains.record(xpState.xp, nowMs)
    if (hud.leftPanel === 'none' && hud.rightPanel === 'none' && !hud.worldPanels.escapeMenuOpen) {
      const gainAnchor = drawXpBar(ctx, hud.font, xpState, profile.width, overlayLang, { perHour: hud.xpRate.perHour(nowMs), mouseX: hud.mouseX, mouseY: hud.mouseY, rightLimit: automapFootprint?.titleLeft ?? profile.width })
      if (gainAnchor) drawXpGains(ctx, hud.font, hud.xpGains, nowMs, gainAnchor)
    }
  }
  drawToasts(ctx, hud.font, hud.toasts, nowMs, profile.width / 2, hud.showXpBar ? 36 : 8)
  // D2Client.dll 0x6FB02D90..0x6FB02EA4 (0x6FB021A0 / 0x6FB02420 / 0x6FB02600):
  // Draw `.tbl` 0x13E9 (5097, "%d Seconds Until Game Ends") in font 0x0D (`fontingamechat`),
  // color 0x09 (`yellow`), centered horizontally at y = 0x177 (375), deferred while Diablo is dying (rem > 70).
  const endgameRemainingSec = hud.getEndgameCountdownRemainingSec113c(Date.now() / 1000)
  if (endgameRemainingSec > 0) {
    const template = resolveTblKey(`string#${ENDGAME_COUNTDOWN_TBL_ID_113C}`, overlayLang)
    const label = formatEndgameCountdownText113c(endgameRemainingSec, overlayLang, template)
    const colorName = (D2_COLOR_INDEX_TO_NAME[ENDGAME_COUNTDOWN_COLOR_ID_113C] ?? 'yellow') as D2ColorCode
    hud.font.drawText(ctx, label, Math.trunc(profile.width / 2), ENDGAME_COUNTDOWN_DRAW_Y_113C, {
      font: 'fontingamechat',
      color: colorName,
      align: 'center',
      lang: overlayLang,
    })
  }
  if (hud.hirelingTutorialPopupVisible113c) {
    const tip =
      overlayLang === 'ENG'
        ? 'Press O to open Hireling Inventory'
        : '按 O 键打开佣兵装备栏'
    hud.font.drawText(ctx, tip, Math.trunc(profile.width / 2), 92, {
      font: 'font16',
      color: 'white',
      align: 'center',
    })
  }
  // D2Client.dll 0x6FAD7D60 (`Panel\DuroIcon.dc6`): low-durability equipment warning icon (<= 25% dura)
  const duroIconImg = internal.images.get('duroIcon') ?? null
  if (duroIconImg && hud.leftPanel === 'none' && hud.rightPanel === 'none') {
    const hasLowDurability = Object.values(hud.inventory.equipped).some(
      (it) =>
        typeof it === 'object' &&
        it !== null &&
        it.durability !== undefined &&
        it.durability.max > 0 &&
        it.durability.current / it.durability.max <= 0.25,
    )
    if (hasLowDurability) {
      const iconW = 48
      const iconH = 64
      const iconX = profile.width - iconW - 12
      const iconY = 84
      ctx.drawImage(duroIconImg, 0, 0, iconW, iconH, iconX, iconY, iconW, iconH)
    }
  }

  // 3..6. Bottom Control Panel, Globes, Belt, and Skill Hotkeys
  // When Mobile Phase 3 (#1383) D2R Compact HUD mode is active, render the 524px Demon/Angel Compact Center Bar,
  // Top-Right 6-in-1 Utility Bar, and Bottom-Right 6x2 Skill Wheel (`F1–F6` / `F7–F12`).
  if (hud.tradeHallMode) {
    // Trade Hall mode intentionally omits the bottom control bar, globes, belt, and skill speedbar.
  } else if (hud.touchControls.compactHudActive) {
    const cbState = internal.buildControlBarState()
    const safeInsets = readSafeAreaInsetsLogical(profile.width, profile.height)
    hud.touchControls.drawCompactD2rHudAndWheel(ctx, hud.font, {
      logicalWidth: profile.width,
      logicalHeight: profile.height,
      hp: Math.round(hud.hp),
      maxHp: Math.round(hud.maxHp),
      mana: Math.round(hud.mana),
      maxMana: Math.round(hud.maxMana),
      stamina: Math.round(hud.stamina),
      maxStamina: Math.round(hud.maxStamina),
      xpRatio: cbState.experienceRatio,
      isRunning: hud.isRunning,
      beltExpanded: hud.belt.isExpanded,
      showGroundLabels: hud.showGroundLabels,
      unspentStatPoints: hud.charSheet.attrs.statPoints,
      unspentSkillPoints: hud.skillTree.unspentSkillPoints,
      weaponSwapSet: hud.inventory.weaponSwapSet,
      leftPanel: hud.leftPanel,
      rightPanel: hud.rightPanel,
      images: internal.images,
      hotkeys: hud.hotkeys,
      belt: hud.belt,
      context: resolveTouchHudContext(hud),
      panelOffsetY,
      lang: hud.lang,
      nowMs,
      poisoned: hud.poisoned,
      healthPotActive: hud.healthPotActive,
      potionLifePercent: hud.potionLifePercent,
      manaPotActive: hud.manaPotActive,
      potionManaPercent: hud.potionManaPercent,
      showLifeText: hud.globes.lifeTextPinned,
      showManaText: hud.globes.manaTextPinned,
      beltMaxRows: hud.belt.maxRows,
      marginRightPx: safeInsets.right,
      itemRects: internal.itemRects,
    })
  } else {
    const activeCtrlPnlImg = is640
      ? (internal.images.get('ctrlPnl640') ?? internal.images.get('ctrlPnl') ?? null)
      : (internal.images.get('ctrlPnl') ?? null)
    const activeMiniPanelImg =
      !hud.controlBar.isMultiplayer && internal.images.get('miniPanelSingle')
        ? internal.images.get('miniPanelSingle')!
        : (internal.images.get('miniPanel') ?? null)

    ctx.save()
    ctx.translate(barOffsetX, barOffsetY)
    const effectiveSimFrame =
      hud.simFrame !== undefined ? hud.simFrame : Math.max(0, Math.floor(nowMs / 40))
    hud.syncControlBarPanels()
    hud.controlBar.draw(
      ctx,
      { ...internal.buildControlBarState(), frame: effectiveSimFrame },
      {
        ctrlPnlImg: activeCtrlPnlImg,
        runBtnImg: internal.images.get('runBtn') ?? null,
        menuBtnImg: internal.images.get('menuBtn') ?? null,
        miniPanelImg: activeMiniPanelImg,
        miniPanelBtnsImg: internal.images.get('miniPanelBtns') ?? null,
        levelBtnImg: internal.images.get('levelBtn') ?? null,
        levelSocketImg: internal.images.get('levelSocket') ?? null,
      },
      hud.font,
    )

    // 4. Life & Mana Globes (`Hlthmana.dc6` + `overlap.dc6`)
    hud.globes.draw(
      ctx,
      {
        hp: hud.hp,
        maxHp: hud.maxHp,
        mana: hud.mana,
        maxMana: hud.maxMana,
        poisoned: hud.poisoned,
        healthPotActive: hud.healthPotActive,
        potionLifePercent: hud.potionLifePercent,
        manaPotActive: hud.manaPotActive,
        potionManaPercent: hud.potionManaPercent,
        frame: effectiveSimFrame,
        isDead: hud.isDead,
      },
      {
        lifeImg: internal.images.get('globeLife') ?? null,
        manaImg: internal.images.get('globeMana') ?? null,
        poisonImg: internal.images.get('globePoison') ?? null,
        overlapLeftImg: internal.images.get('overlapLeft') ?? null,
        overlapRightImg: internal.images.get('overlapRight') ?? null,
      },
      hud.font,
    )

    // 5. 4x4 Belt & Pop-up Belt (`ctrlpnl_popbelt.dc6`, D2Client.dll 0x6FAD8DC0)
    hud.belt.draw(
      ctx,
      {
        popbeltImg: internal.images.get('popbelt') ?? null,
        itemsAtlasImg: internal.images.get('itemsAtlas') ?? null,
        itemRects: internal.itemRects,
      },
      hud.font,
      {
        escapeMenuOpen: Boolean(hud.escapeMenuOpen),
        uninterruptableState: Boolean(hud.uninterruptableState),
        cursorItem: hud.inventory.cursorItem,
        hotkeyLabels: hud.beltHotkeyLabels,
      },
    )

    // 6. Left & Right Active Skill Slots & Speedbar Popup (`spellsel.cpp`) — drawn above belt so speedbar popup & tooltips are never occluded
    if (hud.maxMana > 0 || hud.mana > 0) {
      hud.hotkeys.currentMana = hud.mana
    }
    hud.hotkeys.draw(
      ctx,
      internal.images.get('genericSkills') ?? null,
      hud.font,
      Boolean(hud.inventory.equipped.weapon1),
    )

    // 6b. 1.13c Quest Alert button (`UI 0x11`, `D2Client.dll` `0x6face5f0`)
    const alertRect = hud.getQuestAlertBarLocalRect()
    if (alertRect && hud.questAlert) {
      const label = requireTbl('CfgQuestLog', hud.lang)
      const textW = hud.font.measureText(label, 'font16')
      const labelX = alertRect.x1 + 1 + 17 - Math.trunc(textW / 2)
      hud.font.drawText(ctx, label, labelX, alertRect.yText, {
        font: 'font16',
        color: 'white',
        align: 'left',
      })
      const socketImg = internal.images.get('levelSocket') ?? null
      if (socketImg) {
        ctx.drawImage(socketImg, alertRect.x1, alertRect.y2 - 36)
      }
      const btnImg = internal.images.get('levelBtn') ?? null
      if (btnImg) {
        const frame =
          hud.questAlert.alertPressed && hud.hitTestQuestAlert(hud.mouseX, hud.mouseY) ? 1 : 0
        ctx.drawImage(btnImg, frame * 30, 0, 30, 30, alertRect.x1 + 3, alertRect.y2 - 34, 30, 30)
      }
    }
    ctx.restore()
  }

  // 6c. In-Game Chat Input Box (`D2Client.dll` `0x6fb20140` `CHAT_DrawChatInputBox` + `0x6fb1ef20` `CHAT_DrawCursor`)
  hud.renderChatInputBox(ctx, profile.width, profile.height, nowMs)

  // 7. Top-Center Monster Target Health Bar & Plaque (`D2Client.dll` `0x6FB70850` + Mobile Phase 2 Cone Target Fallback)
  const effectiveTargetMonster =
    hud.targetMonster ??
    (hud.touchControls.enabled && hud.touchControls.lockedMonster !== null
      ? toMonsterTargetHudInfo(hud.touchControls.lockedMonster.candidate)
      : null)
  hud.worldPanels.drawMonsterTargetBar(ctx, effectiveTargetMonster, hud.font, {
    leftPanelOpen: hud.leftPanel !== 'none',
    rightPanelOpen: hud.rightPanel !== 'none',
    canvasWidth: profile.width,
  })

  // 7b. Mobile Left-Thumb Dynamic / Fixed Joystick Overlay (Mobile Phase 2, Issue #1382)
  if (hud.touchControls.enabled && resolveTouchHudContext(hud) === 'world') {
    hud.touchControls.drawJoystick(ctx, hud.font, hud.lang, profile.width, profile.height, nowMs)
  }

  // 8. Town NPC Stone Interaction Menu (`npcmenu.cpp` + `dialog.cpp` + `boxpieces.dc6`)
  if (
    (hud.worldPanels.npcMenu || hud.worldPanels.npcSpeech !== null) &&
    hud.leftPanel !== 'hire' &&
    (hud.worldPanels as any).activePanel !== 'hire'
  ) {
    hud.worldPanels.drawNpcMenu(
      ctx,
      hud.font,
      {
        boxPiecesImg: internal.images.get('boxPieces') ?? null,
        focus16Img: internal.images.get('focus16') ?? null,
      },
      profile.width,
      profile.height,
    )
  }

  // 8b. Cursor-anchored NPC transaction confirmation modal (`D2Client.dll 0x6FAF7500`)
  if (hud.worldPanels.npcConfirmDialog) {
    hud.worldPanels.drawNpcConfirmDialog(
      ctx,
      hud.font,
      internal.images.get('boxPieces') ?? null,
      profile.width,
      profile.height,
    )
  }

  // 8c. Red S2C 0x2A NPCTransaction error popup (`D2Client.dll 0x6FAFB420`/`0x6FAFB5D0`, TBL `0x0D4B` Continue)
  if (hud.worldPanels.npcTransactionErrorModal) {
    hud.worldPanels.drawNpcTransactionErrorModal(
      ctx,
      hud.font,
      internal.images.get('boxPieces') ?? null,
      profile.width,
      profile.height,
    )
  }

  // 10. Hover Tooltips (Inventory / Equipment / Stash / Cube / Vendor / Merc / Trade / Quest Reward / Skill Tree)
  // Suppress PC hover item tooltip while mobile Tap-to-Inspect comparison card overlay (#1384 / #1969) is open.
  if (
    (hud.rightPanel === 'inv' ||
      hud.leftPanel === 'stash' ||
      hud.leftPanel === 'cube' ||
      hud.leftPanel === 'vendor' ||
      hud.leftPanel === 'merc' ||
      hud.leftPanel === 'trade' ||
      hud.leftPanel === 'imbue' ||
      hud.leftPanel === 'add_sockets' ||
      hud.leftPanel === 'personalize' ||
      hud.leftPanel === 'orifice') &&
    hud.inventory.hoveredItem &&
    !hud.inventory.cursorItem &&
    !(hud.touchControls.enabled && hud.touchControls.selectedPanelItem !== null)
  ) {
    hud.worldPanels.drawItemTooltip(
      ctx,
      hud.inventory.hoveredItem,
      hud.font,
      hud.leftPanel === 'vendor',
      profile.width,
      profile.height,
    )
  }
  if (hud.leftPanel === 'char' && hud.charSheet.showStatGainTooltips && hud.charSheet.hoveredStat) {
    ctx.save()
    ctx.translate(deltaLeft, panelOffsetY)
    hud.charSheet.drawStatTooltip(ctx, hud.font, profile.width - deltaLeft - 8)
    ctx.restore()
  }
  if (hud.leftPanel === 'char' && hud.charSheet.showDamageFormulaTooltips && hud.charSheet.hoveredDamageHand) {
    ctx.save()
    ctx.translate(deltaLeft, panelOffsetY)
    hud.charSheet.drawDamageTooltip(ctx, hud.font, profile.width - deltaLeft - 8)
    ctx.restore()
  }
  if (hud.rightPanel === 'skill' && hud.skillTree.hoveredSkill) {
    ctx.save()
    ctx.translate(deltaRight, panelOffsetY)
    hud.skillTree.drawSkillTooltip(ctx, hud.font, 8 - deltaRight)
    ctx.restore()
  }

  // 10a-mobile. Mobile Phase 4 (#1384): Tap-locked Item Inspection, Equipped-vs-Selected Comparison Card & Context Action Bar
  if (hud.touchControls.enabled && hud.touchControls.selectedPanelItem !== null) {
    hud.touchControls.drawSelectedItemContextOverlay(ctx, hud.font, {
      logicalWidth: profile.width,
      logicalHeight: profile.height,
      leftPanel: hud.leftPanel,
      rightPanel: hud.rightPanel,
      vendorMode: hud.worldPanels.vendorMode,
      equipped: hud.inventory.equipped,
      images: internal.images,
      lang: hud.lang,
    })
  }

  // 10b. Gold dialog (drop / deposit / withdraw)
  internal.drawGoldDialog(ctx)

  // 10c. Authentic In-Game Escape Menu (`D2Client.dll` `gmenu.cpp` `0x6fb15230`)
  if (hud.worldPanels.escapeMenuOpen) {
    hud.worldPanels.drawEscapeMenu(ctx, profile.width, profile.height, nowMs, {
      escOptionsImg: internal.images.get('escOptions') ?? null,
      escExitImg: internal.images.get('escExit') ?? null,
      escReturnImg: internal.images.get('escReturn') ?? null,
      pentSpinImg: internal.images.get('pentSpin') ?? null,
      boxPiecesImg: internal.images.get('boxPieces') ?? null,
      textSlidImg: internal.images.get('textSlid') ?? null,
      focus16Img: internal.images.get('focus16') ?? null,
      btnMediumImg: internal.images.get('btnMedium') ?? null,
      font: hud.font,
    })
  }

  // 10c-2. Level entry title (`D2Client.dll` `0x6fb6f0d0`, called from the UI draw at `0x6fb73aa1` after the
  // escape menu `0x6fb15230`): "Entering The Blood Moor", 120 frames, centred at (W/2, H/2 - 0x8c).
  if (!hud.tradeHallMode) {
    renderLevelEntryTitle113c(
      ctx,
      hud.levelEntryTitle,
      hud.resolveLevelEntryLevelId(),
      hud.levelEntryQuestSource,
      internal.images.get('levelEntryTitles') ?? null,
      hud.state.ready,
      nowMs,
      profile.width,
      profile.height,
    )
  }

  // 10d. Authentic Death Presentation (`D2Client.dll 0x6FB6EE60..0x6FB6F0B2`):
  // No full-screen red scrim; D2Win.#10138 takes BOTTOM Y (W/2 - img.width/2 - 1, bottomY - img.height).
  if (hud.isDead || Boolean((hud.worldPanels as any).isDead)) {
    const centerX = Math.trunc(profile.width / 2)
    let curY = Math.trunc(profile.height / 2) - 0x5e
    ctx.save()
    const hardcoreImg = internal.images.get('deathHardcore')
    const instImg = internal.images.get('deathInst')

    if (hardcoreImg) {
      ctx.drawImage(
        hardcoreImg,
        centerX - Math.trunc(hardcoreImg.width / 2) - 1,
        curY - hardcoreImg.height,
      )
    } else {
      hud.font.drawText(
        ctx,
        hud.lang === 'CHI' ? '你已經死了' : 'YOU HAVE DIED',
        centerX,
        curY,
        {
          font: 'fontexocet10',
          color: 'red',
          align: 'center',
          lang: hud.lang,
        },
      )
    }

    curY += 0x30
    if (instImg) {
      ctx.drawImage(
        instImg,
        centerX - Math.trunc(instImg.width / 2) - 1,
        curY - instImg.height,
      )
    } else {
      hud.font.drawText(
        ctx,
        hud.lang === 'CHI' ? '請按 ESC 繼續' : 'PRESS ESC TO CONTINUE.',
        centerX,
        curY,
        {
          font: 'font16',
          color: 'red',
          align: 'center',
          lang: hud.lang,
        },
      )
    }

    const isHardcore = Boolean(hud.isHardcore || (hud.worldPanels as any).gameHardcore)
    const goldLost = Math.trunc(hud.goldLost ?? 0)
    const difficulty = Math.trunc(hud.difficulty ?? 0)
    // Line 3 (`0x6FB6EF9E..0x6FB6F049`): Hardcore TBL 0x13E8, else if STAT_GOLDLOST (0xAF) != 0 -> TBL 0x13E6.
    let line3: string | null = null
    if (isHardcore) {
      line3 = requireTbl('string#5096', hud.lang)
    } else if (goldLost !== 0) {
      line3 = requireTbl('string#5094', hud.lang).replace('%d', String(goldLost))
    }
    if (line3) {
      curY += 0x30
      hud.font.drawText(ctx, line3, centerX, curY, {
        font: 'font30',
        color: 'red',
        align: 'center',
        lang: hud.lang,
      })
    }
    // Line 4 (`0x6FB6F04E..0x6FB6F0B2`): difficulty > 0 (NM/Hell) && !Hardcore -> TBL 0x13E7.
    if (difficulty > 0 && !isHardcore) {
      curY += 0x30
      hud.font.drawText(ctx, requireTbl('string#5095', hud.lang), centerX, curY, {
        font: 'font30',
        color: 'red',
        align: 'center',
        lang: hud.lang,
      })
    }
    ctx.restore()
  }

  // 11. Authentic Hand / Trade Cursor & Held Item at Hotspot
  // (on the dedicated cursor layer when present — see renderCursorLayer)
  if (internal.cursorCanvas === null) {
    hud.renderCursor(ctx, nowMs)
  }

  ctx.restore()
  hud.syncPublishedState()
  internal.lastHudFrameTiming = { mouseX: hud.mouseX, mouseY: hud.mouseY, drawMs: nowMs }
  internal.activeRenderDockingLayout = null
  })
  } finally {
    if (useHdUi) internal.images = origImages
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
export function getPortraitStripPartyAllies113c(hud: HudManager): any[] {
  const localPartyId = Number((hud.worldPanels as any)?.localPartyId ?? 0xffff)
  if (!(localPartyId >= 0) || localPartyId === 0xffff) return []
  return hud.partyMembers.filter((m: any) => {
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
export function getMercPortraitFrameX113c(hud: HudManager): number {
  const mode = hud.portraitDisplayMode113c ?? (hud.showPartyPortraits === false ? 2 : 0)
  const partyCount = mode === 0 ? getPortraitStripPartyAllies113c(hud).length : 0
  return PORTRAIT_STRIP_FIRST_FRAME_X_113C + PORTRAIT_STRIP_STRIDE_113C * partyCount
}

export function hasVisibleTopLeftPortraits(hud: HudManager): boolean {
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
  hud: HudManager,
  ctx: CanvasRenderingContext2D,
  nowMs: number,
): void {
  const internal = hud as unknown as HudRenderInternal
  if (!internal.groundItemEnhancements.showUniqueSetBeams || hud.groundItemBeams.length === 0) {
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
  hud: HudManager,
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
  hud: HudManager,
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

/**
 * D2Client.dll `0x6fb2b730` (`MSG_DrawChatOverlay`):
 * Renders the top-left active chat & event message stream (`10,000 ms` TTL, max 6 wrapped lines per message,
 * max 18 active lines total, portrait & left-panel avoidance, `15px` line height with translucent black rect).
 */
const chatOverlayGlides = new WeakMap<HudManager, LineGlide>()

const chatOverlayGlide = (hud: HudManager): LineGlide =>
  chatOverlayGlides.get(hud) ?? chatOverlayGlides.set(hud, new LineGlide()).get(hud)!

const isSpeechAutoScrolling = (speech: HudManager['worldPanels']['npcSpeech']): boolean =>
  speech?.autoScroll === true && (speech.scrollY ?? 0) < (speech.maxScrollY ?? 0)

const isHudTextMoving = (hud: HudManager, nowMs: number): boolean =>
  isSpeechAutoScrolling(hud.worldPanels.npcSpeech) ||
  chatOverlayGlides.get(hud)?.isMoving(nowMs) === true ||
  hud.xpGains.isActive(nowMs)

/**
 * `D2Client.dll 0x6FB0AA21..0x6FB0ABD8` (`D2gfx.#10050` top-left pixel coordinates):
 * - `(10, 2)`: `"%d FPS  %d Skip"` (`0x6FB85844`)
 * - `(160, 2)`: `"Ping: %d"` (`0x6FB85838`)
 * - `(500, 2)`: `"Video: %s"` (`0x6FB857D0`)
 * - `(10, 0x78 + i * 0x0c)` when `[0x6FBCC2C8] == 0` (`/framerate`): extended cache/memory counters.
 * Win32 `GlobalMemoryStatus` `Phys`/`Page` rows (`y = 0x10`) are omitted because browsers do not expose them.
 */
export const FPS_OVERLAY_LAYOUT_113C = {
  fpsX: 10,
  fpsY: 2,
  pingX: 160,
  pingY: 2,
  videoX: 500,
  videoY: 2,
  extendedX: 10,
  extendedBaseY: 0x78,
  extendedStepY: 0x0c,
} as const

export function renderChatOverlay(
  hud: HudManager,
  ctx: CanvasRenderingContext2D,
  screenWidth: number,
  nowMs: number,
): void {
  if (hud.showFps && !hud.worldPanels.escapeMenuOpen) {
    // D2Client.dll 0x6FB0AA21..0x6FB0ABD8: BOTH `/fps` (`[0x6FBCC2C8] = 1`) and `/framerate`
    // (`[0x6FBCC2C8] = 0`) draw `(10, 2)`, `(160, 2)`, and `(500, 2)` left-aligned; `[0x6FBCC2C8]`
    // is checked at `0x6FB0AB3B` solely to gate the extended diagnostics block at `y = 0x78..0xA8`.
    const baselineShift = FONT_BASELINE_OFFSET.font16
    const topBaselineY = FPS_OVERLAY_LAYOUT_113C.fpsY + baselineShift
    const opts = { font: 'font16', color: 'gold', align: 'left' } as const
    hud.font.drawText(ctx, `${hud.currentFps} FPS  ${hud.skippedFps} Skip`, FPS_OVERLAY_LAYOUT_113C.fpsX, topBaselineY, opts)
    hud.font.drawText(ctx, `Ping: ${hud.pingMs}`, FPS_OVERLAY_LAYOUT_113C.pingX, FPS_OVERLAY_LAYOUT_113C.pingY + baselineShift, opts)
    hud.font.drawText(ctx, `Video: ${hud.videoMode}`, FPS_OVERLAY_LAYOUT_113C.videoX, FPS_OVERLAY_LAYOUT_113C.videoY + baselineShift, opts)
    if (hud.fpsMode === 'full') {
      const s = hud.fpsExtendedStats
      const extLines = [
        `GFX Memory->${s?.gfxMemory ?? 0}`,
        `COF Memory->${s?.cofMemory ?? 0} of ${s?.cofMemoryMax ?? 0}`,
        `Sprite Cache Memory->${s?.spriteCacheMemory ?? 0} of ${s?.spriteCacheMemoryMax ?? 0}`,
        `Async Files->${s?.asyncFiles ?? 0}`,
        `CelData Cache Memory->${s?.celDataCacheMemory ?? 0} of ${s?.celDataCacheMemoryMax ?? 0}`,
      ]
      for (let i = 0; i < extLines.length; i += 1) {
        const y = FPS_OVERLAY_LAYOUT_113C.extendedBaseY + i * FPS_OVERLAY_LAYOUT_113C.extendedStepY + baselineShift
        hud.font.drawText(ctx, extLines[i]!, FPS_OVERLAY_LAYOUT_113C.extendedX, y, opts)
      }
    }
  }
  if (!hud.chatOverlayMessages || hud.chatOverlayMessages.length === 0) return
  if (hud.worldPanels.escapeMenuOpen) return
  // D2Client.dll 0x6FB2ECCC..0x6FB2ECDA: caller ONLY hides chat overlay when Message Log UI 0x18 is open
  // (NOT when both left and right panels are open during shop/stash/trade).
  if (hud.leftPanel === 'msg') return

  const activeMsgs = hud.chatOverlayMessages.filter(
    (m) => m.text && (m.expireAtMs === undefined || m.expireAtMs > nowMs),
  )
  if (activeMsgs.length === 0) return

  const layout = computeChatOverlayLayout113c({
    screenWidth,
    leftPanelOpen: hud.leftPanel !== 'none',
    rightPanelOpen: hud.rightPanel !== 'none',
    hasTopLeftPortraits: hud.hasVisibleTopLeftPortraits(),
  })

  const measureFn = (s: string) => hud.font.measureText(s, 'fontingamechat')
  const allLines = activeMsgs.flatMap((msg) =>
    wrapChatText113c(msg.text, measureFn, layout.maxWrapWidth, msg.color ?? 0).map((line, wrapIndex) => ({ ...line, key: `${msg.createdAtMs ?? ''}|${msg.text}|${wrapIndex}` })),
  )
  if (allLines.length === 0) return

  const visibleStart = Math.max(0, allLines.length - CHAT_OVERLAY_MAX_ACTIVE_LINES)
  const glide = chatOverlayGlide(hud).update(allLines.map((l) => l.key), visibleStart, allLines.length - visibleStart, CHAT_OVERLAY_LINE_HEIGHT, nowMs)
  const firstDrawn = Math.max(0, visibleStart - Math.ceil(Math.max(0, glide) / CHAT_OVERLAY_LINE_HEIGHT))

  const lang: TblLang = hud.lang === 'ENG' ? 'ENG' : 'CHI'
  ctx.save()
  if (glide !== 0) {
    ctx.beginPath()
    ctx.rect(0, layout.startY - 14, screenWidth, CHAT_OVERLAY_MAX_ACTIVE_LINES * CHAT_OVERLAY_LINE_HEIGHT + 2)
    ctx.clip()
  }
  for (let i = firstDrawn; i < allLines.length; i++) {
    const line = allLines[i]!
    const lineY = layout.startY + (i - visibleStart) * CHAT_OVERLAY_LINE_HEIGHT + glide
    const bgX = layout.startX - 5
    const bgY = lineY - 14
    const bgW = Math.max(20, line.width) + 10
    const bgH = 16
    ctx.fillStyle = 'rgba(0, 0, 0, 0.65)'
    ctx.fillRect(bgX, bgY, bgW, bgH)

    const colorName = (D2_COLOR_INDEX_TO_NAME[line.color] ?? 'white') as D2ColorCode
    hud.font.drawText(ctx, line.text, layout.startX, lineY, {
      font: 'fontingamechat',
      color: colorName,
      align: 'left',
      lang,
    })
  }
  ctx.restore()
}

/**
 * D2Client.dll `0x6fb20140` (`CHAT_DrawChatInputBox`) & `0x6fb1ef20` (`CHAT_DrawCursor`):
 * - Box rect: `left = 127` (`0x7f`), `top = screenHeight - 103` (`-0x67`),
 *   `right = screenWidth - 128` (`-0x80`, so `width = screenWidth - 255`),
 *   `bottom = top + 47` (`screenHeight - 56`, so `height = 47`).
 * - Drawn via `D2GFX_DrawFilledRect(127, screenHeight - 103, screenWidth - 128, screenHeight - 56, 0, 1)`
 *   (translucent black fill, no border stroke, no "Say:" prefix).
 * - Typed buffer word-wrapped in `fontingamechat` (`SetFont(13)` at `0x6FB2014E`, `0x6FB20CC6`, `color = 'white'`) to `maxWrapW = screenWidth - 265` (`-0x109`)
 *   across up to 3 lines (`lineIdx = 0..2`), drawn at `x = 131` (`0x83`), `y = screenHeight - 88 + lineIdx * 15`.
 * - Blinking underscore cursor `0x0D4C` (`"_"`, `500ms` ON / `100ms` OFF) drawn at
 *   `x = 131 + lastLineWidth`, `y = screenHeight - 88 + lastLineIdx * 15` in `fontingamechat` white.
 */
export function renderChatInputBox(
  hud: HudManager,
  ctx: CanvasRenderingContext2D,
  screenWidth: number,
  screenHeight: number,
  nowMs: number,
): void {
  if (typeof document !== 'undefined') {
    const domInput = document.getElementById('d2-ingame-chat-input') as HTMLInputElement | null
    if (domInput && domInput.dataset.d2Synced === '1') {
      hud.chatInputOpen = !domInput.hidden
      hud.chatInputText = domInput.value
    }
  }
  // D2Client.dll 0x6FB20267..0x6FB20379: auto-close chat input UI & clear DOM edit box when disconnecting ([0x6FBCC3A4] != 0).
  if (hud.disconnecting) {
    const wasOpen = hud.chatInputOpen
    hud.chatInputOpen = false
    hud.chatInputText = ''
    if (wasOpen) {
      hud.onCloseChatInput?.()
    }
    return
  }
  if (!hud.chatInputOpen || hud.worldPanels.escapeMenuOpen) return

  const barOffsetX = screenWidth > 800 ? Math.floor((screenWidth - 800) / 2) : 0
  const boxLeft = barOffsetX + 127
  const boxTop = screenHeight - 103
  const boxRight = screenWidth - barOffsetX - 128
  const boxWidth = Math.max(120, boxRight - boxLeft)
  const boxHeight = 47

  ctx.save()
  // 0x6fb2025b: D2GFX_DrawFilledRect(127, screenHeight - 103, screenWidth - 128, screenHeight - 56, 0, 1)
  ctx.fillStyle = 'rgba(0, 0, 0, 0.72)'
  ctx.fillRect(boxLeft, boxTop, boxWidth, boxHeight)
  if (typeof ctx.beginPath === 'function' && typeof ctx.rect === 'function' && typeof ctx.clip === 'function') {
    ctx.beginPath()
    ctx.rect(boxLeft, boxTop, boxWidth, boxHeight)
    ctx.clip()
  }

  const maxWrapW = Math.max(100, boxWidth - 10)
  const lang: TblLang = hud.lang === 'ENG' ? 'ENG' : 'CHI'
  const measureFn = (s: string) => hud.font.measureText(s, 'fontingamechat')

  // D2Client.dll 0x6FB203D5..0x6FB20415: wrap EVERY line (including line 2) to boxWidth - 10,
  // and clip at edi >= 0x2D (3 lines max) so long input never overflows past the right edge of the box.
  const rawText = hud.chatInputText ?? ''
  const lines: string[] = []
  let rem = rawText
  for (let lineIdx = 0; lineIdx < 3; lineIdx++) {
    if (measureFn(rem) <= maxWrapW) {
      lines.push(rem)
      rem = ''
      break
    }
    let fitLen = 1
    while (fitLen < rem.length && measureFn(rem.slice(0, fitLen + 1)) <= maxWrapW) {
      fitLen++
    }
    const lastSpaceIdx = rem.lastIndexOf(' ', fitLen)
    if (lastSpaceIdx > 0) {
      lines.push(rem.slice(0, lastSpaceIdx))
      rem = rem.slice(lastSpaceIdx + 1)
    } else {
      lines.push(rem.slice(0, fitLen))
      rem = rem.slice(fitLen)
    }
  }
  if (lines.length === 0) {
    lines.push('')
  }

  const textX = boxLeft + 4
  const baseLine0Y = screenHeight - 88
  for (let i = 0; i < lines.length; i++) {
    const lineStr = lines[i]!
    if (lineStr.length > 0) {
      hud.font.drawText(ctx, lineStr, textX, baseLine0Y + i * 15, {
        font: 'fontingamechat',
        color: 'white',
        align: 'left',
        lang,
      })
    }
  }

  // 0x6fb1ef20 (`CHAT_DrawCursor`): 500ms ON (`0x1f4`) / 100ms OFF (`0x64`), `.tbl` `0x0D4C` ("_")
  const lastLineIdx = lines.length - 1
  const lastLineText = lines[lastLineIdx] ?? ''
  const lastLineWidth = lastLineText.length > 0 ? measureFn(lastLineText) : 0
  const cursorVisible = Math.floor(Math.max(0, nowMs)) % 600 < 500
  if (cursorVisible) {
    hud.font.drawText(ctx, '_', textX + lastLineWidth, baseLine0Y + lastLineIdx * 15, {
      font: 'fontingamechat',
      color: 'white',
      align: 'left',
      lang,
    })
  }
  ctx.restore()
}

/**
 * #940 R3: repaints the dedicated cursor layer (`#d2-cursor-canvas`) — sizing,
 * clear and docking transform mirror the HUD canvas paint in `render()`, then
 * the cursor sprite is drawn alone.
 */
export function renderCursorLayer(hud: HudManager, nowMs: number): void {
  const internal = hud as unknown as HudRenderInternal
  const canvas = internal.cursorCanvas
  if (canvas === null) return
  // `syncCursorMode` first so a trade/identify flip enters the signature below.
  hud.syncCursorMode(nowMs)
  const cursorInfo = hud.cursor.getCurrentFrame(nowMs)
  const heldItem = hud.inventory.cursorItem
  const d2rSvcForRev = resolveHudD2rUiService(internal)
  const d2rIconRevision = d2rSvcForRev === null ? 0 : d2rSvcForRev.getUiRevision()
  const signature = [
    hud.mouseX,
    hud.mouseY,
    cursorInfo.frame?.x ?? -1,
    cursorInfo.frame?.y ?? -1,
    hud.cursor.tradeCursorMode ?? '',
    heldItem === null ? '' : heldItem.id,
    d2rIconRevision,
    canvas.clientWidth,
    canvas.clientHeight,
  ].join('|')
  if (signature === internal.lastCursorLayerSignature) return
  internal.lastCursorLayerSignature = signature
  const rawCtx = canvas.getContext('2d')
  if (!rawCtx) return
  const ctx = internal.ensureCanvas2DContext(rawCtx)
  const profile = hud.viewportProfile
  const hasWindow = typeof window !== 'undefined'
  const winW = hasWindow && window.innerWidth ? window.innerWidth : profile.width
  const winH = hasWindow && window.innerHeight ? window.innerHeight : profile.height
  const cssW = Math.max(320, canvas.clientWidth || winW)
  const cssH = Math.max(240, canvas.clientHeight || winH)
  const dpr = crispHudDpr(cssW, cssH, profile)
  const targetW = Math.round(cssW * dpr)
  const targetH = Math.round(cssH * dpr)
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW
    canvas.height = targetH
  } else {
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, targetW, targetH)
  }
  if (canvas.style) {
    canvas.style.display = 'block'
  }
  const { uiScale, offsetX, offsetY } = computeDockingLayout(cssW, cssH, dpr, profile)
  ctx.imageSmoothingEnabled = false
  ctx.save()
  ctx.translate(Math.round(offsetX * dpr), Math.round(offsetY * dpr))
  ctx.scale(uiScale * dpr, uiScale * dpr)
  const origCursorImages = internal.images
  const useHdCursorUi = d2rSvcForRev !== null && d2rSvcForRev.isActive()
  if (useHdCursorUi) {
    internal.images = createResolvedHudImagesMap(origCursorImages, d2rSvcForRev) as Map<string, HTMLImageElement>
  }
  try {
    withD2rHdSheetDrawImage(ctx, useHdCursorUi, () => {
      hud.renderCursor(ctx, nowMs)
    })
  } finally {
    if (useHdCursorUi) internal.images = origCursorImages
  }
  ctx.restore()
}

/**
 * #940 R3: shows/clears the dedicated cursor layer.
 */
export function setCursorLayerActive(hud: HudManager, active: boolean): void {
  const internal = hud as unknown as HudRenderInternal
  const canvas = internal.cursorCanvas
  if (canvas === null) return
  if (active) return
  internal.lastCursorLayerSignature = null
  const rawCtx = canvas.getContext('2d')
  if (rawCtx) {
    rawCtx.setTransform(1, 0, 0, 1, 0, 0)
    rawCtx.clearRect(0, 0, canvas.width, canvas.height)
  }
  if (canvas.style) {
    canvas.style.display = 'none'
  }
}

/**
 * #1970: on touch there is no hovering pointer, so the gauntlet cursor is hidden unless it
 * carries meaning (held item, identify / trade / repair cursor modes).
 */
export function isTouchCursorHidden(hud: HudManager): boolean {
  return (
    hud.touchControls.enabled &&
    !hud.inventory.cursorItem &&
    !hud.inventory.isIdentifyMode() &&
    hud.pendingIdentifyScrollId === null &&
    hud.worldPanels.vendorTradeState === 'idle'
  )
}

/**
 * Renders the authentic animated hand cursor, `buysell.dc6` trade/repair/identify cursor, or held cursorItem at cursor hotspot.
 */
export function renderCursor(
  hud: HudManager,
  ctx: CanvasRenderingContext2D,
  nowMs: number = performance.now(),
): void {
  const internal = hud as unknown as HudRenderInternal
  hud.syncCursorMode(nowMs)
  if (isTouchCursorHidden(hud)) return
  const cursorAtlas = internal.images.get('cursorAtlas') ?? internal.images.get('cursorHand') ?? null
  const heldItem = hud.inventory.cursorItem
    ? {
        atlas: internal.images.get('itemsAtlas') ?? null,
        rect:
          resolveItemSpriteRect(
            hud.inventory.cursorItem,
            hasAnyOwnKey(internal.itemRects) ? internal.itemRects : BAKED_UI_MANIFEST.itemRects,
          ) ?? null,
        ethereal: isUiItemEthereal(hud.inventory.cursorItem),
        item: hud.inventory.cursorItem,
      }
    : null

  hud.cursor.render(
    ctx,
    cursorAtlas,
    nowMs,
    heldItem && heldItem.atlas && heldItem.rect
      ? {
          atlas: heldItem.atlas,
          rect: heldItem.rect,
          ethereal: heldItem.ethereal,
          item: heldItem.item,
        }
      : null,
  )
}

export function syncHudPublishedState(hud: HudManager): void {
  const internal = hud as unknown as HudRenderInternal & {
    decodedDc6Count: number
    dc6DecodeFailures: number
  }
  hud.syncPlayerContext()
  hud.syncCursorMode(hud.cursor.lastNowMs)
  const cursorInfo = hud.cursor.getCurrentFrame(hud.cursor.lastNowMs)
  hud.state.dc6DecodeFailures = internal.dc6DecodeFailures
  hud.state.decodedDc6Count = internal.decodedDc6Count
  hud.state.assetsLoaded = {
    ctrlPnl: internal.images.has('ctrlPnl'),
    globes: internal.images.has('globeLife') && internal.images.has('globeMana'),
    borders: internal.images.has('borderLeft') && internal.images.has('borderRight'),
    invSheet: internal.images.has('invSheet'),
    charSheet: internal.images.has('charSheet'),
    skillTree: true,
    font: hud.font.loaded,
    itemsAtlas: internal.images.has('itemsAtlas'),
    questsAtlas: internal.images.has('questsAtlas'),
    escapeMenu:
      internal.images.has('escOptions') &&
      internal.images.has('escExit') &&
      internal.images.has('escReturn') &&
      internal.images.has('pentSpin'),
  }
  hud.state.leftPanel = hud.leftPanel
  hud.state.rightPanel = hud.rightPanel
  hud.state.beltExpanded = hud.belt.isExpanded
  hud.state.beltPotionsCount = hud.belt.countTotalPotions()
  hud.state.miniPanelOpen = hud.controlBar.miniPanelOpen
  hud.state.isRunning = hud.isRunning
  hud.state.showGroundLabels = hud.showGroundLabels
  hud.state.cursorState = hud.cursor.state
  hud.state.cursorTradeMode = hud.cursor.tradeCursorMode
  hud.state.cursorAnimation = cursorInfo.animation
  hud.state.cursorFrameIndex = cursorInfo.frameIndex
  hud.state.cursorItem = hud.inventory.cursorItem?.id ?? null
  hud.state.equippedSlots = Object.keys(hud.inventory.equipped)
  hud.state.bagItemsCount = hud.inventory.gridItems.length
  hud.state.weaponSwapSet = hud.inventory.weaponSwapSet
  hud.state.leftSkillId = hud.hotkeys.leftSkillId
  hud.state.rightSkillId = hud.hotkeys.rightSkillId
  hud.state.characterLevel = hud.charSheet.attrs.level
  hud.state.statPoints = hud.charSheet.attrs.statPoints
  hud.state.skillPoints = hud.skillTree.unspentSkillPoints
  hud.state.hp = Math.round(hud.hp)
  hud.state.maxHp = Math.round(hud.maxHp)
  hud.state.mana = Math.round(hud.mana)
  hud.state.maxMana = Math.round(hud.maxMana)
  hud.state.stamina = Math.round(hud.stamina)
  hud.state.maxStamina = Math.round(hud.maxStamina)
  hud.state.docking = hud.getDockingLayout()
  hud.state.viewportProfile = hud.viewportProfile
  hud.state.activeVendor = hud.worldPanels.activeVendorDescriptor?.displayName ?? null
  hud.state.vendorMode = hud.worldPanels.vendorMode
  hud.state.vendorTradeState = hud.worldPanels.vendorTradeState
  hud.state.vendorTab = hud.worldPanels.activeVendorTab
  hud.state.vendorItemsCount = hud.worldPanels.getActiveVendorPlacements().length
  hud.state.npcMenuOpen = hud.worldPanels.npcMenu !== null
  hud.state.escapeMenuOpen = hud.worldPanels.escapeMenuOpen
  hud.state.escapeMenuSelectedIndex = hud.worldPanels.escapeMenuSelectedIndex
  hud.state.escapeMenuScreen = hud.worldPanels.escapeMenuScreen
  internal.lastHudFrameTiming = null
  if (internal.hudCanvas?.style) {
    const intercept =
      hud.isPointInterceptedByHud(hud.mouseX, hud.mouseY) ||
      hud.inventory.cursorItem !== null ||
      hud.worldPanels.vendorTradeState !== 'idle' ||
      hud.inventory.isIdentifyMode() ||
      hud.pendingIdentifyScrollId !== null
    internal.hudCanvas.style.pointerEvents = intercept ? 'auto' : 'none'
  }
}
