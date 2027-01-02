/**
 * Stage pointer, touch, wheel, keyboard, and window focus/blur input bindings.
 */

import type { BnetFlowState } from '../frontend/flow-state.ts'
import type { FrontendRenderer } from '../frontend/frontend-renderer.ts'
import type { BrowserGestureGuardHandle } from '../input/browser-gesture-guard.ts'
import type { OnlineSession } from '../session/online-session.ts'
import type { SettingsStore } from '../settings/settings-store.ts'
import { isModalDomOverlayOpen } from '../ui/dom-overlay.ts'
import { getViewportProfile } from '../view/viewport-profile.ts'
import type { PlayAppState, PointerModifiers, TrackListenerFn } from './app-types.ts'

export interface BindStageInputDeps {
  readonly state: PlayAppState
  readonly stageEl: HTMLElement
  readonly viewCanvas: HTMLCanvasElement
  readonly chatInputEl: HTMLInputElement
  readonly settingsStore: SettingsStore
  readonly session: OnlineSession
  readonly flowState: BnetFlowState
  readonly frontendRenderer: FrontendRenderer
  readonly gestureGuard: BrowserGestureGuardHandle
  readonly pointerModifiersFromEvent: (e: MouseEvent) => PointerModifiers
  readonly closeAllModals: () => void
  readonly reconcileModalOverlays: () => void
  readonly trackListener: TrackListenerFn
}

export function bindStageInput(deps: BindStageInputDeps): void {
  const {
    state,
    stageEl,
    viewCanvas,
    chatInputEl,
    settingsStore,
    session,
    flowState,
    frontendRenderer,
    gestureGuard,
    pointerModifiersFromEvent,
    closeAllModals,
    reconcileModalOverlays,
    trackListener,
  } = deps

  // Bind mouse & keyboard input
  const rawToStageCoords = (e: MouseEvent): { readonly x: number; readonly y: number } => {
    const rect = viewCanvas.getBoundingClientRect()
    const profile = getViewportProfile(settingsStore.get().viewport)
    const scaleX = rect.width > 0 ? profile.width / rect.width : 1
    const scaleY = rect.height > 0 ? profile.height / rect.height : 1
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
    }
  }

  const toStageCoords = (e: MouseEvent): { readonly x: number; readonly y: number } => {
    const profile = getViewportProfile(settingsStore.get().viewport)
    return gestureGuard.resolveStageCoords(e, rawToStageCoords, profile.width, profile.height)
  }

  const toFrontendCoords = (e: MouseEvent): { readonly x: number; readonly y: number } => {
    return gestureGuard.resolveStageCoords(
      e,
      (ev) => frontendRenderer.eventToCanvasCoords(ev),
      800,
      600,
    )
  }

  const isInteractiveDomFormTarget = (target: EventTarget | null): boolean => {
    if (!target || typeof HTMLElement === 'undefined' || !(target instanceof HTMLElement)) {
      return false
    }
    const tag = target.tagName
    return tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'BUTTON'
  }

  trackListener(stageEl, 'mousemove', (e: MouseEvent) => {
    if (!state.inGameView) {
      const pt = toFrontendCoords(e)
      frontendRenderer.handleMouseMove(pt.x, pt.y, performance.now())
      return
    }
    const pt = toStageCoords(e)
    session.commandMapper.handlePointerMove(
      pt.x,
      pt.y,
      performance.now(),
      pointerModifiersFromEvent(e),
    )
  })

  // Issue #1310: When holding LMB/RMB in-game and the cursor slips into the 4:3 pillarbox
  // black bars (`#play-stage-wrapper`) or outside `#play-stage`, keep updating the clamped
  // stage pointer coordinates and ensure releasing the button outside `#play-stage` cleanly
  // ends the hold state.
  trackListener(window, 'mousemove', (e: MouseEvent) => {
    if (!state.instanceFocused) return
    if (!state.inGameView) return
    if (!session.commandMapper.isPointerDown()) return
    const targetNode = e.target as Node | null
    if (targetNode && typeof stageEl.contains === 'function' && stageEl.contains(targetNode)) {
      return
    }
    const profile = getViewportProfile(settingsStore.get().viewport)
    const raw = rawToStageCoords(e)
    const clampedX = Math.max(0, Math.min(profile.width, raw.x))
    const clampedY = Math.max(0, Math.min(profile.height, raw.y))
    session.commandMapper.handlePointerMove(
      clampedX,
      clampedY,
      performance.now(),
      pointerModifiersFromEvent(e),
    )
  })

  // The victory screen's handler table (D2Client 0x6fba4828) maps WM_RBUTTONDOWN/UP like the left button.
  const isFrontendClickButton = (button: number): boolean =>
    button === 0 || (button === 2 && flowState.stage === 'end_game')

  trackListener(stageEl, 'mousedown', (e: MouseEvent) => {
    session.audioRuntime.unlock()
    if (!state.inGameView) {
      ;(e as { _d2HandledByCommandMapper?: boolean })._d2HandledByCommandMapper = true
      if (isFrontendClickButton(e.button)) {
        const pt = toFrontendCoords(e)
        frontendRenderer.handleMouseDown(pt.x, pt.y, performance.now())
      }
      return
    }
    if (e.defaultPrevented) return
    ;(e as { _d2HandledByCommandMapper?: boolean })._d2HandledByCommandMapper = true
    const pt = toStageCoords(e)
    session.commandMapper.handlePointerDown(
      pt.x,
      pt.y,
      e.button,
      performance.now(),
      pointerModifiersFromEvent(e),
    )
    if (
      session.hudManager.isPointInterceptedByHud(pt.x, pt.y) ||
      (e.button === 0 && chatInputEl.hidden && !isInteractiveDomFormTarget(e.target))
    ) {
      e.preventDefault()
    }
  })

  trackListener(stageEl, 'mouseup', (e: MouseEvent) => {
    if (!state.inGameView) {
      if (isFrontendClickButton(e.button)) {
        const pt = toFrontendCoords(e)
        frontendRenderer.handleMouseUp(pt.x, pt.y, performance.now())
      }
      return
    }
    session.commandMapper.handlePointerUp(e.button)
  })

  // Capture-phase window mouseup ensures a child overlay calling stopPropagation(), a target
  // inside `#play-stage`, or a rapid focus/view flip can never leave LMB/RMB stuck down.
  trackListener(
    window,
    'mouseup',
    (e: MouseEvent) => {
      if (!session.commandMapper.isPointerDown()) return
      session.commandMapper.handlePointerUp(e.button)
    },
    true,
  )

  trackListener(stageEl, 'contextmenu', (e: Event) => {
    e.preventDefault()
  })

  // #1966: every finger is routed independently by `Touch.identifier` (left-thumb joystick +
  // right-thumb skill wheel / L2 hold at the same time) instead of collapsing `changedTouches[0]`
  // into the single-pointer mouse handlers.
  const isOrientationGuardVisible = (): boolean => {
    const guard = document.getElementById('d2-orientation-guard')
    return Boolean(guard && !guard.hidden && guard.style.display !== 'none' && guard.offsetParent !== null)
  }
  const touchToMouse = (touch: Touch): MouseEvent =>
    ({ clientX: touch.clientX, clientY: touch.clientY, button: 0 }) as unknown as MouseEvent
  let frontendTouchId: number | null = null

  trackListener(
    stageEl,
    'touchstart',
    (e: TouchEvent) => {
      session.audioRuntime.unlock()
      if (isInteractiveDomFormTarget(e.target)) return
      if (isOrientationGuardVisible()) return
      const touches = Array.from(e.changedTouches ?? [])
      if (touches.length === 0) return
      const nowMs = performance.now()
      if (!state.inGameView) {
        const touch = touches[0]!
        if (frontendTouchId === null) {
          frontendTouchId = touch.identifier
          const pt = toFrontendCoords(touchToMouse(touch))
          frontendRenderer.handleMouseMove(pt.x, pt.y, nowMs)
          frontendRenderer.handleMouseDown(pt.x, pt.y, nowMs)
        }
        e.preventDefault()
        return
      }
      session.hudManager.touchControls.syncFromEnvironment(window)
      for (const touch of touches) {
        const pt = toStageCoords(touchToMouse(touch))
        session.commandMapper.handleTouchStart(touch.identifier, pt.x, pt.y, nowMs)
      }
      e.preventDefault()
    },
    { passive: false },
  )

  trackListener(
    stageEl,
    'touchmove',
    (e: TouchEvent) => {
      const touches = Array.from(e.changedTouches ?? [])
      if (touches.length === 0) return
      const nowMs = performance.now()
      if (!state.inGameView) {
        const touch = touches.find((t) => t.identifier === frontendTouchId)
        if (touch) {
          const pt = toFrontendCoords(touchToMouse(touch))
          frontendRenderer.handleMouseMove(pt.x, pt.y, nowMs)
        }
        e.preventDefault()
        return
      }
      for (const touch of touches) {
        const pt = toStageCoords(touchToMouse(touch))
        session.commandMapper.handleTouchMove(touch.identifier, pt.x, pt.y, nowMs)
      }
      e.preventDefault()
    },
    { passive: false },
  )

  const handleStageTouchEnd = (e: TouchEvent): void => {
    const touches = Array.from(e.changedTouches ?? [])
    const nowMs = performance.now()
    if (!state.inGameView) {
      const touch = touches.find((t) => t.identifier === frontendTouchId)
      if (touch) {
        frontendTouchId = null
        const pt = toFrontendCoords(touchToMouse(touch))
        frontendRenderer.handleMouseUp(pt.x, pt.y, nowMs)
      }
      e.preventDefault()
      return
    }
    const cancelled = e.type === 'touchcancel'
    for (const touch of touches) {
      const pt = toStageCoords(touchToMouse(touch))
      session.commandMapper.handleTouchEnd(touch.identifier, pt.x, pt.y, nowMs, cancelled)
    }
    e.preventDefault()
  }

  trackListener(stageEl, 'touchend', handleStageTouchEnd, { passive: false })
  trackListener(stageEl, 'touchcancel', handleStageTouchEnd, { passive: false })
  trackListener(window, 'blur', () => {
    session.commandMapper.cancelAllTouches(performance.now())
  })

  trackListener(
    stageEl,
    'wheel',
    (e: WheelEvent) => {
      if (
        !state.inGameView &&
        (flowState.stage === 'bnet_terms_of_use' ||
          (flowState.stage === 'bnet_lobby' && flowState.lobbySubPanel === 'join'))
      ) {
        e.preventDefault()
        const pt = frontendRenderer.eventToCanvasCoords(e)
        frontendRenderer.handleWheel(e.deltaY, pt.x, pt.y)
        frontendRenderer.render(performance.now())
      } else if (state.inGameView && session?.hudManager) {
        if ((e as { _d2WheelHandled?: boolean })._d2WheelHandled) {
          return
        }
        if (session.hudManager.handleWheel(e.deltaY)) {
          ;(e as { _d2WheelHandled?: boolean })._d2WheelHandled = true
          e.preventDefault()
        }
      }
    },
    { passive: false },
  )

  // Capture-phase keydown listener so pre-game text inputs and CommandMapper hotkeys
  // do not double-trigger HudManager's bubble-phase listener.
  trackListener(
    window,
    'keydown',
    (e: KeyboardEvent) => {
      if (!state.instanceFocused) return
      // Allow Alt+1..8 / Alt+` multibox hotkeys to be handled first when multiboxEnabled is true
      if (
        e.altKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.shiftKey &&
        settingsStore.get().multiboxEnabled &&
        (e.code === 'Backquote' || /^Digit[1-8]$/.test(e.code))
      ) {
        return
      }
      session.audioRuntime.unlock()
      if (isModalDomOverlayOpen()) {
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopImmediatePropagation()
          closeAllModals()
        }
        return
      }
      const activeEl = document.activeElement
      if (
        activeEl &&
        (activeEl.tagName === 'INPUT' ||
          activeEl.tagName === 'SELECT' ||
          activeEl.tagName === 'TEXTAREA')
      ) {
        return
      }
      if (!state.inGameView) {
        e.stopImmediatePropagation()
        frontendRenderer.handleKeyDown(e)
        return
      }
      const handled = session.commandMapper.handleKeyDown(e, performance.now())
      if (handled) {
        e.stopImmediatePropagation()
      }
    },
    true,
  )

  trackListener(
    window,
    'keyup',
    (e: KeyboardEvent) => {
      if (!state.instanceFocused) return
      // Always deliver keyup to CommandMapper even when a DOM modal overlay (settings, help, etc.)
      // is open so held state latches (custom standStill, run, showItems, Shift, Ctrl) never remain
      // stuck down after closing the modal.
      if (state.inGameView) {
        session.commandMapper.handleKeyUp(e)
      }
    },
    true,
  )

  trackListener(window, 'blur', () => {
    reconcileModalOverlays()
    if (state.inGameView || session.commandMapper.isPointerDown()) {
      session.commandMapper.resetModifiers()
      session.commandMapper.handlePointerUp(0)
      session.commandMapper.handlePointerUp(2)
    }
  })

  trackListener(window, 'focus', () => {
    reconcileModalOverlays()
  })

  trackListener(window, 'pageshow', () => {
    reconcileModalOverlays()
  })
}
