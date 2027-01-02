/**
 * HUD keyboard shortcut dispatch and window/canvas DOM event binding & teardown.
 */

import { matchesKeyBinding } from '../../settings/client-settings.ts'
import { SAY_MESSAGE_PHRASE_113C, type ControlActionId } from '../../settings/key-bindings.ts'
import { isModalDomOverlayOpen } from '../dom-overlay.ts'
import type { HudContext, HudKeyDownInput } from '../hud-context.ts'
import type { D2KeyboardEvent } from './hud-input-shared.ts'
import { handleEscapeSubmenuKeyDown } from '../world-panels.ts'
import { UI_113C, decideUiOpen113c } from '../../../common/ui/ui-policy-113c.ts'

export function handleHudKeyDown(
  hud: HudContext,
  rawEvent: HudKeyDownInput,
): void {
  const e: D2KeyboardEvent =
    typeof rawEvent === 'string'
      ? ({ key: rawEvent } as D2KeyboardEvent)
      : (rawEvent as D2KeyboardEvent)
  if (e?._d2HandledByCommandMapper || e?._d2KeyHandled) {
    return
  }
  if (isModalDomOverlayOpen()) {
    return
  }
  if (
    typeof HTMLInputElement !== 'undefined' &&
    (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement)
  ) {
    return
  }
  // D2Client.dll 0x6FAE8C12: exempt Alt+F4
  if ((e.key === 'F4' || e.code === 'F4') && e.altKey) {
    return
  }
  if ((hud.isDead || Boolean(hud.worldPanels.isDead)) && e.key === 'Escape') {
    // D2Client.dll 0x6FB71AEB..0x6FB71B66: 100 ms reopen guard runs before the dead-resurrect check,
    // which fires ONLY when player mode is strictly 0x11 (17, PLRMODE_DEAD — NOT 0 PLRMODE_DEATH or
    // undefined). Any other mode falls through to the regular UI path (`0x6FB71B11: jne 0x6fb71b6b`).
    if (hud.selfMode === 17) {
      if (hud.isChatOrMenuOpenBlocked113c?.()) {
        e.preventDefault?.()
        e._d2KeyHandled = true
        return
      }
      e.preventDefault?.()
      e._d2KeyHandled = true
      hud.triggerResurrect()
      if (hud.isHardcore) {
        hud.onEscapeMenuAction?.('saveAndExit')
      }
      return
    }
  }
  if (hud.goldDialog) {
    e.preventDefault?.()
    e._d2KeyHandled = true
    if (e.key === 'Enter') hud.confirmGoldDialog()
    else if (e.key === 'Escape') hud.cancelGoldDialog()
    else hud.typeGoldDialogKey(e.key)
    hud.syncPublishedState()
    return
  }
  if (
    hud.worldPanels.npcMenu?.talking ||
    (!hud.worldPanels.npcMenu && hud.worldPanels.npcSpeech !== null)
  ) {
    if (
      e.key === 'ArrowUp' ||
      e.key === 'ArrowDown' ||
      e.key === 'Escape' ||
      e.key === ' ' ||
      e.key === 'Space' ||
      e.key === 'Spacebar' ||
      e.key === 'Enter'
    ) {
      if (hud.worldPanels.handleNpcSpeechKeyDown(e.key)) {
        e.preventDefault?.()
        e._d2KeyHandled = true
        hud.syncPublishedState()
        return
      }
    }
  }
  if (hud.worldPanels.escapeMenuOpen) {
    e._d2KeyHandled = true
    if (hud.worldPanels.escapeMenuScreen !== 'main') {
      handleEscapeSubmenuKeyDown(hud.worldPanels, e)
      hud.onPlayUiSound?.(2)
      hud.syncPublishedState()
      return
    }
    if (e.key === 'Escape') {
      e.preventDefault?.()
      hud.toggleEscapeMenu()
    } else if (e.key === 'ArrowUp') {
      e.preventDefault?.()
      hud.moveEscapeMenuSelection(-1)
    } else if (e.key === 'ArrowDown') {
      e.preventDefault?.()
      hud.moveEscapeMenuSelection(1)
    } else if (e.key === 'Enter') {
      e.preventDefault?.()
      hud.activateEscapeMenuIndex()
    }
    return
  }
  // D2Client.dll 0x6FAE8BB5: ignore auto-repeated WM_KEYDOWN outside Escape menu without
  // unconditionally calling preventDefault() on unbound browser keys/shortcuts.
  if (e.repeat) {
    return
  }
  const key = e.key.toUpperCase()
  const callbacks = hud.callbacks
  const kb = hud.getActiveKeyBindings()

  // D2Client.dll 0x6FAE8C28: modal input mode (shop/stash/cube/npcMenu/npcSpeech) only permits allowModal=1 commands
  const inModal113c =
    hud.leftPanel === 'vendor' ||
    hud.leftPanel === 'stash' ||
    hud.leftPanel === 'cube' ||
    Boolean(hud.worldPanels.npcMenu || hud.worldPanels.npcSpeech)
  const isSayPhrase = (Object.keys(SAY_MESSAGE_PHRASE_113C) as ControlActionId[]).some((actionId) =>
    matchesKeyBinding(kb, actionId, e),
  )
  const allowedInModal113c =
    !inModal113c ||
    e.key === 'Escape' ||
    e.key === 'Control' ||
    e.key === 'PrintScreen' ||
    e.code === 'PrintScreen' ||
    matchesKeyBinding(kb, 'say', e) ||
    isSayPhrase ||
    matchesKeyBinding(kb, 'showBelt', e) ||
    matchesKeyBinding(kb, 'swapWeapons', e) ||
    matchesKeyBinding(kb, 'toggleMiniMap', e) ||
    matchesKeyBinding(kb, 'clearMessages', e)
  if (!allowedInModal113c) {
    e.preventDefault?.()
    e._d2KeyHandled = true
    return
  }

  if (matchesKeyBinding(kb, 'inventoryScreen', e)) {
    e.preventDefault?.()
    e._d2KeyHandled = true
    hud.toggleRightPanel('inv')
  } else if (matchesKeyBinding(kb, 'characterScreen', e)) {
    e.preventDefault?.()
    e._d2KeyHandled = true
    hud.toggleLeftPanel('char')
  } else if (matchesKeyBinding(kb, 'hirelingScreen', e)) {
    e.preventDefault?.()
    e._d2KeyHandled = true
    // D2Client.dll 0x6FAEAEE0: requires bExpansion ([0x6FBC9854] != 0) and an alive petType-7 merc.
    if (hud.worldPanels.gameExpansion !== false && hud.merc && !hud.merc.isDead) {
      hud.toggleLeftPanel('merc')
    }
  } else if (matchesKeyBinding(kb, 'partyScreen', e)) {
    e.preventDefault?.()
    e._d2KeyHandled = true
    hud.toggleLeftPanel('party')
  } else if (matchesKeyBinding(kb, 'messageLog', e)) {
    e.preventDefault?.()
    e._d2KeyHandled = true
    hud.toggleLeftPanel('msg')
  } else if (matchesKeyBinding(kb, 'skillTree', e)) {
    e.preventDefault?.()
    e._d2KeyHandled = true
    hud.toggleRightPanel('skill')
  } else if (matchesKeyBinding(kb, 'skillSpeedBar', e)) {
    e.preventDefault?.()
    e._d2KeyHandled = true
    hud.toggleSkillSpeedBar113c()
    hud.syncPublishedState()
  } else if (matchesKeyBinding(kb, 'questLog', e)) {
    e.preventDefault?.()
    e._d2KeyHandled = true
    hud.toggleLeftPanel('quest')
  } else if (matchesKeyBinding(kb, 'showPortraits', e)) {
    e.preventDefault?.()
    e._d2KeyHandled = true
    hud.togglePartyPortraits()
  } else if (matchesKeyBinding(kb, 'helpScreen', e)) {
    e.preventDefault?.()
    e._d2KeyHandled = true
    hud.toggleHelpOverlay()
  } else if (matchesKeyBinding(kb, 'clearMessages', e)) {
    e.preventDefault?.()
    e._d2KeyHandled = true
    hud.chatOverlayMessages = []
    hud.syncPublishedState()
  } else if (matchesKeyBinding(kb, 'toggleMiniMap', e)) {
    e.preventDefault?.()
    e._d2KeyHandled = true
    if (typeof hud.onToggleAutomapMode === 'function') {
      hud.onToggleAutomapMode()
    } else if (callbacks.onToggleAutomapMode) {
      callbacks.onToggleAutomapMode()
    } else if (!hud.commandSink) {
      hud.toggleLeftPanel('waypoint')
    }
  } else if (matchesKeyBinding(kb, 'centerAutomap', e)) {
    e.preventDefault?.()
    e._d2KeyHandled = true
    hud.onAutomapCenter?.() ??
      hud.onResetAutomapPan?.() ??
      callbacks.onResetAutomapPan?.()
  } else if (matchesKeyBinding(kb, 'fadeAutomap', e)) {
    e.preventDefault?.()
    e._d2KeyHandled = true
    hud.onCycleAutomapFade?.() ?? callbacks.onCycleAutomapFade?.()
  } else if (matchesKeyBinding(kb, 'partyOnAutomap', e)) {
    e.preventDefault?.()
    e._d2KeyHandled = true
    hud.onToggleAutomapParty?.() ?? callbacks.onToggleAutomapParty?.()
  } else if (matchesKeyBinding(kb, 'namesOnAutomap', e)) {
    e.preventDefault?.()
    e._d2KeyHandled = true
    hud.onToggleAutomapNames?.() ?? callbacks.onToggleAutomapNames?.()
  } else if (
    e.key === 'ArrowUp' ||
    e.key === 'ArrowDown' ||
    e.key === 'ArrowLeft' ||
    e.key === 'ArrowRight'
  ) {
    const dx = e.key === 'ArrowLeft' ? -8 : e.key === 'ArrowRight' ? 8 : 0
    const dy = e.key === 'ArrowUp' ? -8 : e.key === 'ArrowDown' ? 8 : 0
    if (callbacks.onPanAutomap?.(dx, dy)) {
      e.preventDefault?.()
      e._d2KeyHandled = true
    }
  } else if (matchesKeyBinding(kb, 'swapWeapons', e)) {
    e.preventDefault?.()
    e._d2KeyHandled = true
    // D2Client.dll 0x6FAEA9C0: block swapWeapons when vendor/trade/stash is open or Classic
    if (hud.leftPanel === 'vendor' || hud.leftPanel === 'trade' || hud.leftPanel === 'stash') {
      return
    }
    // 0x6FB40F6A..0x6FB40F71: nothing happens unless the game expansion flag [0x6FBC9854] is set.
    if (!hud.worldPanels.gameExpansion) {
      return
    }
    if (hud.commandSink) {
      hud.commandSink.swapWeapons()
    } else if (hud.onWeaponSwitch) {
      hud.onWeaponSwitch()
    } else {
      hud.inventory.toggleWeaponSwap()
    }
    hud.syncPublishedState()
  } else if (matchesKeyBinding(kb, 'toggleRunWalk', e)) {
    e.preventDefault?.()
    e._d2KeyHandled = true
    hud.isRunning = !hud.isRunning
    hud.syncPublishedState()
  } else if (matchesKeyBinding(kb, 'showBelt', e) || e.key === '`' || e.key === '~') {
    e.preventDefault?.()
    e._d2KeyHandled = true
    hud.toggleBeltPopup113c()
    hud.syncPublishedState()
  } else if (
    matchesKeyBinding(kb, 'useBeltSlot1', e) ||
    matchesKeyBinding(kb, 'useBeltSlot2', e) ||
    matchesKeyBinding(kb, 'useBeltSlot3', e) ||
    matchesKeyBinding(kb, 'useBeltSlot4', e) ||
    e.key === '!' ||
    e.key === '@' ||
    e.key === '#' ||
    e.key === '$'
  ) {
    e.preventDefault?.()
    e._d2KeyHandled = true
    const slotIndex =
      matchesKeyBinding(kb, 'useBeltSlot1', e) || e.key === '!'
        ? 0
        : matchesKeyBinding(kb, 'useBeltSlot2', e) || e.key === '@'
          ? 1
          : matchesKeyBinding(kb, 'useBeltSlot3', e) || e.key === '#'
            ? 2
            : 3
    const isShiftedKey =
      Boolean(e.shiftKey) || e.key === '!' || e.key === '@' || e.key === '#' || e.key === '$'
    hud.drinkBeltSlot(slotIndex, isShiftedKey)
  } else if (
    matchesKeyBinding(kb, 'selectSkill1', e) ||
    matchesKeyBinding(kb, 'selectSkill2', e) ||
    matchesKeyBinding(kb, 'selectSkill3', e) ||
    matchesKeyBinding(kb, 'selectSkill4', e) ||
    matchesKeyBinding(kb, 'selectSkill5', e) ||
    matchesKeyBinding(kb, 'selectSkill6', e) ||
    matchesKeyBinding(kb, 'selectSkill7', e) ||
    matchesKeyBinding(kb, 'selectSkill8', e) ||
    matchesKeyBinding(kb, 'selectSkill9', e) ||
    matchesKeyBinding(kb, 'selectSkill10', e) ||
    matchesKeyBinding(kb, 'selectSkill11', e) ||
    matchesKeyBinding(kb, 'selectSkill12', e) ||
    matchesKeyBinding(kb, 'selectSkill13', e) ||
    matchesKeyBinding(kb, 'selectSkill14', e) ||
    matchesKeyBinding(kb, 'selectSkill15', e) ||
    matchesKeyBinding(kb, 'selectSkill16', e) ||
    /^(?:F[1-8]|SKILL(?:9|1[0-6]))$/.test(key)
  ) {
    e.preventDefault?.()
    e._d2KeyHandled = true
    const skillActions = [
      ['selectSkill1', 'F1'],
      ['selectSkill2', 'F2'],
      ['selectSkill3', 'F3'],
      ['selectSkill4', 'F4'],
      ['selectSkill5', 'F5'],
      ['selectSkill6', 'F6'],
      ['selectSkill7', 'F7'],
      ['selectSkill8', 'F8'],
      ['selectSkill9', 'SKILL9'],
      ['selectSkill10', 'SKILL10'],
      ['selectSkill11', 'SKILL11'],
      ['selectSkill12', 'SKILL12'],
      ['selectSkill13', 'SKILL13'],
      ['selectSkill14', 'SKILL14'],
      ['selectSkill15', 'SKILL15'],
      ['selectSkill16', 'SKILL16'],
    ] as const
    const matchedAction = skillActions.find(([act]) => matchesKeyBinding(kb, act, e))
    const fnKey = matchedAction ? matchedAction[1] : key
    if (!hud.isDead) {
      hud.hotkeys.gameExpansion = hud.worldPanels.gameExpansion !== false
      hud.hotkeys.triggerFunctionKey(fnKey)
    }
    hud.syncPublishedState()
  } else if (matchesKeyBinding(kb, 'selectPreviousSkill', e) || matchesKeyBinding(kb, 'selectNextSkill', e)) {
    const step: -1 | 1 = matchesKeyBinding(kb, 'selectPreviousSkill', e) ? -1 : 1
    e.preventDefault?.()
    e._d2KeyHandled = true
    if (hud.commandSink?.cycleBoundSkills) {
      hud.commandSink.cycleBoundSkills(step)
    } else {
      hud.hotkeys.cycleBoundSkills(step)
    }
    hud.syncPublishedState()
  } else if (matchesKeyBinding(kb, 'showItems', e)) {
    // D2Client.dll 0x6FAEB230..0x6FAEB2B0: gate ShowItems on configured binding (no hardcoded Alt),
    // alive player, inactive speech [0x6FBC3A68], and UI policy column 0x0D.
    if (
      !hud.isDead &&
      !hud.worldPanels.npcSpeech &&
      decideUiOpen113c(hud.getOpenUiIds113c(), UI_113C.showItems, hud.getUiOpenContext113c()).allowed
    ) {
      e.preventDefault?.()
      e._d2KeyHandled = true
      hud.showGroundLabels = true
      hud.syncPublishedState()
    }
  } else if (e.key === 'Escape' || matchesKeyBinding(kb, 'clearScreen', e)) {
    // D2Client.dll 0x6FB4FD70..0x6FB4FD82: swallow Escape/ClearScreen while item-accept is in state 3.
    if (hud.worldPanels.itemAcceptWaiting) {
      e.preventDefault?.()
      e._d2KeyHandled = true
      return
    }
    const isClearScreen = matchesKeyBinding(kb, 'clearScreen', e)
    // D2Client.dll 0x6FAF3870 (`ClearScreen`) / 0x6FAEC899 (`Escape`):
    // Phase 1: CloseCancelableUI(bCloseAutomap=0, bSetUiArg=1).
    const closed = hud.closeAllPanels({ closeAutomap: false })
    if (isClearScreen) {
      // Phase 1 early return (`0x6faf3886..0x6faf3888: test eax, eax; jne ret`):
      // if any panel closed, return immediately WITHOUT touching automap pan or visibility.
      if (!closed) {
        // Phase 2 (`0x6faf388e..0x6faf390b`): re-center automap ONLY when AutoMapCenter (`0x6fba16b4`) != 0,
        // then call CloseCancelableUI(bCloseAutomap=1, bSetUiArg=0) to close Automap (`UI 0x0A`).
        if (typeof callbacks?.onClearScreenAutomapCenter === 'function') {
          callbacks.onClearScreenAutomapCenter()
        } else if (typeof hud.onClearScreenAutomapCenter === 'function') {
          hud.onClearScreenAutomapCenter()
        } else {
          const autoCenterEnabled =
            hud.worldPanels.getEscapeMenuSettings?.().automapCenter ??
            hud.worldPanels.escapeMenuFallbackSettings.automapCenter ??
            true
          if (autoCenterEnabled) {
            if (typeof hud.onAutomapCenter === 'function') {
              hud.onAutomapCenter()
            } else if (typeof callbacks?.onAutomapCenter === 'function') {
              callbacks.onAutomapCenter()
            } else if (typeof hud.onResetAutomapPan === 'function') {
              hud.onResetAutomapPan()
            } else {
              callbacks?.onResetAutomapPan?.()
            }
          }
        }
        hud.closeAllPanels({ closeAutomap: true, setUiArg: false })
      }
      e.preventDefault?.()
      e._d2KeyHandled = true
    } else if (closed) {
      e.preventDefault?.()
      e._d2KeyHandled = true
    }
  }
}

export function bindHudWindowEvents(hud: HudContext): void {
  if (hud.eventsBound || typeof window === 'undefined') return
  hud.eventsBound = true

  // #954: every handler is registered through `boundWindowEvents` so
  // `dispose()` can remove them all.
  const on = (
    target: Window | HTMLCanvasElement,
    type: string,
    fn: (e: Event) => void,
    options?: boolean | AddEventListenerOptions,
  ): void => {
    target.addEventListener(type, fn as EventListener, options)
    hud.boundWindowEvents.push([target, type, fn as EventListener, options])
  }

  on(window, 'resize', () => {
    hud.invalidateCanvasRectCache()
    hud.touchControls.syncFromEnvironment()
  })

  on(
    window,
    'scroll',
    () => {
      hud.invalidateCanvasRectCache()
    },
    { passive: true },
  )

  on(window, 'keydown', (e) => {
    if (!hud.isInputFocused()) return
    hud.handleKeyDown(e as KeyboardEvent)
  })

  on(window, 'keyup', (e) => {
    if (!hud.isInputFocused()) return
    if (isModalDomOverlayOpen()) return
    const ke = e as KeyboardEvent
    if (matchesKeyBinding(hud.getActiveKeyBindings(), 'showItems', ke)) {
      if (hud.showGroundLabels) {
        e.preventDefault()
        hud.showGroundLabels = false
        hud.syncPublishedState()
      }
    }
  })

  on(window, 'blur', () => {
    hud.cursor?.handleMouseUp?.()
    hud.handleHudMouseUp(-1, -1, 0)
    hud.worldPanels.releaseMomentaryVendorButton()
    if (hud.showGroundLabels) {
      hud.showGroundLabels = false
      hud.syncPublishedState()
    }
  })

  on(window, 'mousemove', (e) => {
    if (!hud.isInputFocused()) return
    const me = e as MouseEvent
    if (
      typeof me.buttons === 'number' &&
      (me.buttons & 1) === 0 &&
      (me.buttons & 2) === 0 &&
      hud.cursor.state === 'CLICK_DOWN'
    ) {
      hud.cursor.handleMouseUp()
    }
    const pt = hud.clientToLogical(me.clientX, me.clientY)
    hud.handleMouseMove(pt.x, pt.y)

    const intercept =
      hud.isPointInterceptedByHud(hud.mouseX, hud.mouseY) ||
      hud.inventory.cursorItem !== null ||
      hud.worldPanels.vendorTradeState !== 'idle' ||
      hud.inventory.isIdentifyMode() ||
      hud.pendingIdentifyScrollId !== null
    const nextPointerEvents = intercept ? 'auto' : 'none'
    if (hud.hudCanvas.style.pointerEvents !== nextPointerEvents) {
      hud.hudCanvas.style.pointerEvents = nextPointerEvents
    }
  })

  on(window, 'mousedown', (e) => {
    if (!hud.isInputFocused()) return
    hud.cursor.handleMouseDown()
    if (e.defaultPrevented) return
    if ((e as { _d2HandledByCommandMapper?: boolean })._d2HandledByCommandMapper) return
    if (
      e.target !== hud.hudCanvas &&
      typeof HTMLCanvasElement !== 'undefined' &&
      e.target instanceof HTMLCanvasElement
    ) {
      hud.handleHudMouseDown(e as MouseEvent)
    }
  })

  on(
    window,
    'mouseup',
    (e) => {
      if (!hud.isInputFocused()) return
      hud.cursor.handleMouseUp()
      const pt = hud.clientToLogical((e as MouseEvent).clientX, (e as MouseEvent).clientY)
      // `handleHudMouseUp` first: a latched panel close `X` must fire on this release
      // before `releaseMomentaryVendorButton` pops the vendor/cube pressed cells.
      hud.handleHudMouseUp(pt.x, pt.y, (e as MouseEvent).button, Boolean((e as MouseEvent).shiftKey))
      hud.worldPanels.releaseMomentaryVendorButton()
    },
    true,
  )

  on(
    window,
    'wheel',
    (e) => {
      if (!hud.isInputFocused()) return
      if ((e as { _d2WheelHandled?: boolean })._d2WheelHandled) return
      const we = e as WheelEvent
      if (hud.leftPanel === 'msg') {
        const pt = hud.clientToLogical(we.clientX, we.clientY)
        if (
          pt.x >= 5 &&
          pt.x <= hud.viewportProfile.width - 15 &&
          pt.y >= 30 &&
          pt.y <= hud.viewportProfile.height - 100
        ) {
          hud.worldPanels.scrollMessageLog(we.deltaY < 0 ? 2 : -2)
          ;(e as { _d2WheelHandled?: boolean })._d2WheelHandled = true
          we.preventDefault()
          return
        }
      }
      if (hud.handleWheel(we.deltaY)) {
        ;(e as { _d2WheelHandled?: boolean })._d2WheelHandled = true
        we.preventDefault()
      }
    },
    { passive: false },
  )

  on(hud.hudCanvas, 'contextmenu', (e) => {
    e.preventDefault()
  })

  on(hud.hudCanvas, 'mousedown', (e) => {
    if (!hud.isInputFocused()) return
    hud.handleHudMouseDown(e as MouseEvent)
  })
}

export function disposeHudWindowEvents(hud: HudContext): void {
  for (const [target, type, fn, options] of hud.boundWindowEvents) {
    target.removeEventListener(type, fn, options)
  }
  hud.boundWindowEvents.length = 0
  hud.eventsBound = false
  hud.setCursorLayerActive(false)
}
