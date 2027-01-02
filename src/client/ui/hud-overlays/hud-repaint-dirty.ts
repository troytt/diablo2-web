/**
 * HUD repaint dirty detection, canvas 2D context safety wrapper, pointer-events sync, and published state sync.
 */

import { getGlobalD2rUiAssetsService, type D2rUiAssetsService } from '../d2r-ui-service.ts'
import type { HudContext } from '../hud-context.ts'
import { EQUIP_SLOTS_KEYS } from '../inventory.ts'

export function resolveHudD2rUiService(hud: HudContext): D2rUiAssetsService | null {
  return hud.d2rUiService === null
    ? null
    : (hud.d2rUiService ?? getGlobalD2rUiAssetsService())
}

/**
 * #940 R2 conservative repaint-skip test (idle throttle only). Returns true
 * when every input a HUD drawer reads is byte-identical to the last painted
 * frame, no timed overlay (chat fade, speech bubbles, quest alert, open
 * panels, ground labels) is active, and the 250ms safety repaint is not due.
 */
export function hudRepaintUnchanged(hud: HudContext, nowMs: number): boolean {
  if (hud.tradeHallMode) return false
  if (hud.leftPanel !== 'none' && hud.leftPanel !== 'char') return false
  if (hud.rightPanel !== 'none' && hud.rightPanel !== 'inv' && hud.rightPanel !== 'skill') return false
  if (hud.worldPanels.npcMenu !== null || hud.worldPanels.npcSpeech !== null || hud.goldDialog !== null) return false
  if (hud.touchControls.utilityMoving) {
    hud.lastIdleRepaintSignature = null
    return false
  }
  if (hud.inventory.isIdentifyMode() || hud.pendingIdentifyScrollId !== null) return false
  if (hud.worldPanels.escapeMenuOpen) return false
  if (hud.chatInputOpen || hud.chatOverlayMessages.length > 0 || hud.overheadSpeechBubbles.length > 0) return false
  // Unique/Set loot beams pulse continuously via `Math.sin(...)` when drawn inline on the 2D HUD canvas;
  // clear the cached idle signature so removing the last inline beam never leaves a stale ghost frame.
  // When drawn externally by the WebGL2 pass, the 2D HUD canvas stays idle across beam animation frames.
  if (
    !hud.groundItemBeamsRenderedExternally &&
    hud.groundItemEnhancements.showUniqueSetBeams &&
    hud.groundItemBeams.length > 0
  ) {
    hud.lastIdleRepaintSignature = null
    return false
  }
  // Level entry title (0x6fb6f0d0) is time-animated: repaint while it is up or the level has just changed.
  if (hud.levelEntryTitle.active) return false
  const entryLevelId = hud.resolveLevelEntryLevelId()
  if (entryLevelId !== null && entryLevelId > 0 && entryLevelId !== hud.levelEntryTitle.lastLevel) return false
  const cursorInfo = hud.cursor.getCurrentFrame(nowMs)
  const needsMouseCoordsInSignature =
    hud.cursorCanvas === null ||
    (hud.showXpBar && hud.leftPanel === 'none' && hud.rightPanel === 'none' && hud.mouseY <= 36)
  const signature = [
    hud.hudCanvas.width,
    hud.hudCanvas.height,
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
    hud.groundItemEnhancements.alwaysShowUniqueSetLabels ? 1 : 0,
    hud.groundItemBeamsRenderedExternally ? 1 : 0,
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
    ...(hud.cursorCanvas !== null ? [] : [cursorInfo.frame?.x ?? -1, cursorInfo.frame?.y ?? -1]),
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
    hud.touchControls.utilityBarCollapsed ? 1 : 0,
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
    resolveHudD2rUiService(hud)?.getUiRevision() ?? 0,
  ].join('|')
  const prevSignature = hud.lastIdleRepaintSignature
  hud.lastIdleRepaintSignature = signature
  // Safety net: force a full repaint whenever the last one is older than
  // 250ms, so any signal the signature failed to enumerate still updates
  // at 4Hz instead of freezing.
  if (nowMs - hud.lastFullHudRepaintMs >= 250) return false
  return signature === prevSignature
}

const CANVAS_NOOP = (): void => {}

const CANVAS_2D_METHODS = [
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

const ENSURED_CANVAS_2D_CONTEXTS = new WeakSet<object>()

const FALLBACK_MEASURE_TEXT = (text: string) => ({ width: String(text ?? '').length * 8 })

const FALLBACK_GRADIENT = () => ({ addColorStop: CANVAS_NOOP })

export function ensureCanvas2DContext(rawCtx: CanvasRenderingContext2D): CanvasRenderingContext2D {
  if (rawCtx && typeof rawCtx === 'object' && ENSURED_CANVAS_2D_CONTEXTS.has(rawCtx)) {
    return rawCtx
  }
  const target = rawCtx as unknown as Record<string, unknown>
  for (let i = 0; i < CANVAS_2D_METHODS.length; i += 1) {
    const m = CANVAS_2D_METHODS[i]!
    if (typeof target[m] !== 'function') {
      target[m] = CANVAS_NOOP
    }
  }
  if (typeof target.measureText !== 'function') {
    target.measureText = FALLBACK_MEASURE_TEXT
  }
  if (typeof target.createLinearGradient !== 'function') {
    target.createLinearGradient = FALLBACK_GRADIENT
  }
  if (typeof target.createRadialGradient !== 'function') {
    target.createRadialGradient = FALLBACK_GRADIENT
  }
  if (rawCtx && typeof rawCtx === 'object') {
    ENSURED_CANVAS_2D_CONTEXTS.add(rawCtx)
  }
  return rawCtx
}

const LAST_HUD_POINTER_EVENTS = new WeakMap<HTMLCanvasElement, boolean>()

export function syncHudPointerEvents(hud: HudContext, hudCanvas: HTMLCanvasElement): void {
  if (!hudCanvas.style) return
  const intercept =
    hud.isPointInterceptedByHud(hud.mouseX, hud.mouseY) ||
    hud.inventory.cursorItem !== null ||
    hud.worldPanels.vendorTradeState !== 'idle' ||
    hud.inventory.isIdentifyMode() ||
    hud.pendingIdentifyScrollId !== null
  const next = intercept ? 'auto' : 'none'
  if (LAST_HUD_POINTER_EVENTS.get(hudCanvas) !== intercept || hudCanvas.style.pointerEvents !== next) {
    LAST_HUD_POINTER_EVENTS.set(hudCanvas, intercept)
    hudCanvas.style.pointerEvents = next
  }
}

export function syncHudPublishedState(hud: HudContext): void {
  hud.syncPlayerContext()
  hud.syncCursorMode(hud.cursor.lastNowMs)
  const cursorInfo = hud.cursor.getCurrentFrame(hud.cursor.lastNowMs)
  hud.state.dc6DecodeFailures = hud.dc6DecodeFailures
  hud.state.decodedDc6Count = hud.decodedDc6Count
  const assetsLoaded = hud.state.assetsLoaded
  const nextCtrlPnl = hud.images.has('ctrlPnl')
  const nextGlobes = hud.images.has('globeLife') && hud.images.has('globeMana')
  const nextBorders = hud.images.has('borderLeft') && hud.images.has('borderRight')
  const nextInvSheet = hud.images.has('invSheet')
  const nextCharSheet = hud.images.has('charSheet')
  const nextFont = hud.font.loaded
  const nextItemsAtlas = hud.images.has('itemsAtlas')
  const nextQuestsAtlas = hud.images.has('questsAtlas')
  const nextEscapeMenu =
    hud.images.has('escOptions') &&
    hud.images.has('escExit') &&
    hud.images.has('escReturn') &&
    hud.images.has('pentSpin')
  if (assetsLoaded) {
    if (assetsLoaded.ctrlPnl !== nextCtrlPnl) assetsLoaded.ctrlPnl = nextCtrlPnl
    if (assetsLoaded.globes !== nextGlobes) assetsLoaded.globes = nextGlobes
    if (assetsLoaded.borders !== nextBorders) assetsLoaded.borders = nextBorders
    if (assetsLoaded.invSheet !== nextInvSheet) assetsLoaded.invSheet = nextInvSheet
    if (assetsLoaded.charSheet !== nextCharSheet) assetsLoaded.charSheet = nextCharSheet
    if (assetsLoaded.skillTree !== true) assetsLoaded.skillTree = true
    if (assetsLoaded.font !== nextFont) assetsLoaded.font = nextFont
    if (assetsLoaded.itemsAtlas !== nextItemsAtlas) assetsLoaded.itemsAtlas = nextItemsAtlas
    if (assetsLoaded.questsAtlas !== nextQuestsAtlas) assetsLoaded.questsAtlas = nextQuestsAtlas
    if (assetsLoaded.escapeMenu !== nextEscapeMenu) assetsLoaded.escapeMenu = nextEscapeMenu
  } else {
    hud.state.assetsLoaded = {
      ctrlPnl: nextCtrlPnl,
      globes: nextGlobes,
      borders: nextBorders,
      invSheet: nextInvSheet,
      charSheet: nextCharSheet,
      skillTree: true,
      font: nextFont,
      itemsAtlas: nextItemsAtlas,
      questsAtlas: nextQuestsAtlas,
      escapeMenu: nextEscapeMenu,
    }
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
  hud.lastHudFrameTiming = null
  if (hud.hudCanvas) {
    syncHudPointerEvents(hud, hud.hudCanvas)
  }
}
