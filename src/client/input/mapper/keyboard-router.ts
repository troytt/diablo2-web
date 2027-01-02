/** Keyboard command dispatch and skill hotkey cycling for `CommandMapper`. */

import { decideUiOpen113c, UI_113C } from '../../../common/ui/ui-policy-113c.ts'
import type { ClientCommand, Hand } from '../../../netproto/index.ts'
import { matchesKeyBinding } from '../../settings/client-settings.ts'
import { type ControlActionId, SAY_MESSAGE_PHRASE_113C } from '../../settings/key-bindings.ts'
import { SkillHotkeysHud } from '../../ui/hotkeys.ts'
import type { HudManager } from '../../ui/hud-manager.ts'
import { handleEscapeSubmenuKeyDown } from '../../ui/world-panels.ts'
import type { AutomapViewCompat, CommandMapperContext, SkillHotkeyBinding } from './mapper-context.ts'
import { SKILL_HOTKEY_KEY_RE_113C } from './mapper-shared.ts'

export function bindSkillHotkey(ctx: CommandMapperContext, key: string, binding: SkillHotkeyBinding): void {
  const normalized = key.toUpperCase()
  const normItemId = binding.itemId ?? 0xffffffff
  for (const [k, existing] of ctx.skillHotkeys.entries()) {
    if (
      k !== normalized &&
      existing.hand === binding.hand &&
      existing.skillId === binding.skillId &&
      (existing.itemId ?? 0xffffffff) === normItemId
    ) {
      ctx.skillHotkeys.delete(k)
    }
  }
  ctx.skillHotkeys.set(normalized, binding)
}

export function getSkillHotkey(ctx: CommandMapperContext, key: string): SkillHotkeyBinding | undefined {
  const normalized = key.toUpperCase()
  const b = ctx.skillHotkeys.get(normalized)
  if (b && !ctx.isSkillSelectable113c(b.skillId, b.itemId)) {
    ctx.skillHotkeys.delete(normalized)
    return undefined
  }
  return b
}

/**
 * 1.13c `SelectPreviousSkill` (`0x6FAEA8E0`, command 39, `step = -1`) /
 * `SelectNextSkill` (`0x6FAEA8C0`, command 40, `step = 1`) -> `sub_6FAED6D0(step)` (`0x6FAED6D0`).
 */
export function cycleBoundSkills113c(ctx: CommandMapperContext, step: -1 | 1, nowMs = performance.now()): boolean {
  if (ctx.isSelfDeadForCommands113c() || ctx.isModalInputMode113c()) {
    return false
  }
  if (ctx.hudModel && ctx.skillHotkeys.size === 0) {
    return ctx.hudModel.cycleBoundSkills(step)
  }
  const dir = step > 0 ? 1 : -1
  let count = Math.abs(step) || 1
  const currentRightSkill =
    ctx.world.self?.rightSkill || ctx.hudManager.hotkeys?.rightSkillId || 0

  const resolveSlot = (
    slot: number,
  ): { hand: Hand; skillId: number; itemId: number; key: string } | null => {
    const key = slot < 8 ? `F${slot + 1}` : `SKILL${slot + 1}`
    const cb = ctx.skillHotkeys.get(key)
    const wb = ctx.world.skillHotkeys?.get(slot)
    const hb = ctx.hudManager.hotkeys?.bindings?.get(key)
    const hand: Hand | undefined = cb?.hand ?? wb?.hand ?? hb?.side
    const skillId = cb?.skillId ?? wb?.skill ?? hb?.skillId
    const itemId = cb?.itemId ?? wb?.itemId ?? hb?.itemId ?? 0xffffffff
    if (!hand || skillId === undefined || skillId < 0 || skillId === 0xffff || skillId === 0x7fff) {
      return null
    }
    return { hand, skillId, itemId, key }
  }

  let startSlot = ctx.lastSelectedHotkeySlot113c & 0x0f
  const startEntry = resolveSlot(startSlot)
  if (!startEntry || startEntry.hand !== 'right' || startEntry.skillId !== currentRightSkill) {
    for (let s = 0; s < 16; s++) {
      const e = resolveSlot(s)
      if (e && e.hand === 'right' && e.skillId === currentRightSkill) {
        startSlot = s
        break
      }
    }
  }

  let matchedSlot = -1
  let matchedEntry: { hand: Hand; skillId: number; itemId: number; key: string } | null = null
  let edi = startSlot + dir
  for (let ebx = 0; ebx < 16; ebx++) {
    if (edi < 0) edi = 15
    else if (edi >= 16) edi = 0
    const entry = resolveSlot(edi)
    if (entry && entry.hand === 'right') {
      // D2Client.dll 0x6FAED6D0: skip temporarily unavailable slots WITHOUT deleting any binding.
      if (ctx.isSkillSelectable113c(entry.skillId, entry.itemId)) {
        matchedSlot = edi
        matchedEntry = entry
        count -= 1
        if (count === 0) break
      }
    }
    edi += dir
  }

  if (matchedSlot === -1 || !matchedEntry) return false
  ctx.lastSelectedHotkeySlot113c = matchedSlot
  if (ctx.hudManager.hotkeys) {
    ctx.hudManager.hotkeys.lastSelectedSlot = matchedSlot
    ctx.hudManager.hotkeys.rightSkillId = matchedEntry.skillId
  }
  ctx.pendingQuickCastRestoreSkillId = null
  if (ctx.hudModel) {
    ctx.hudModel.selectSkill('right', matchedEntry.skillId, matchedEntry.itemId)
  } else {
    if (ctx.world.self) {
      ;(ctx.world.self as { rightSkill?: number }).rightSkill = matchedEntry.skillId
    }
    ctx.dispatchRateLimited(
      {
        type: 'SelectSkill',
        hand: 'right',
        skill: matchedEntry.skillId,
        itemId: matchedEntry.itemId,
      },
      nowMs,
    )
  }
  return true
}

// ─── Keyboard Input Handlers ─────────────────────────────────

/**
 * Handle keydown events for D2 hotkeys.
 * Returns true if the key was handled by the command mapper.
 */
export function handleKeyDown(
  ctx: CommandMapperContext,
  event: {
    key: string
    code?: string | undefined
    shiftKey?: boolean | undefined
    altKey?: boolean | undefined
    ctrlKey?: boolean | undefined
    metaKey?: boolean | undefined
    repeat?: boolean | undefined
    preventDefault?: (() => void) | undefined
  },
  nowMs = performance.now(),
): boolean {
  if (event && typeof event === 'object') {
    const ev = event as { _d2KeyHandled?: boolean; _d2HandledByCommandMapper?: boolean }
    if (ev._d2KeyHandled || ev._d2HandledByCommandMapper) {
      return false
    }
  }
  const handled = handleKeyDownInternal(ctx, event, nowMs)
  ctx.syncHoverAfterPanelChange()
  if (handled && event && typeof event === 'object') {
    const ev = event as { _d2KeyHandled?: boolean; _d2HandledByCommandMapper?: boolean }
    ev._d2HandledByCommandMapper = true
    ev._d2KeyHandled = true
  }
  return handled
}

function handleKeyDownInternal(
  ctx: CommandMapperContext,
  event: {
    key: string
    code?: string | undefined
    shiftKey?: boolean | undefined
    altKey?: boolean | undefined
    ctrlKey?: boolean | undefined
    metaKey?: boolean | undefined
    repeat?: boolean | undefined
    preventDefault?: (() => void) | undefined
  },
  nowMs = performance.now(),
): boolean {
  if (ctx.hudManager.escapeMenuOpen && ctx.hudManager.escapeMenuScreen !== 'main') {
    handleEscapeSubmenuKeyDown(ctx.hudManager.worldPanels, event)
    ctx.hudManager.onPlayUiSound?.(2)
    ctx.hudManager.syncPublishedState?.()
    return true
  }

  if (ctx.assists.handleKey(event)) return true

  // D2Client.dll 0x6FAE8C12..0x6FAE8C26: exempt Alt+F4 (`vk == 0x73 && GetKeyState(0x12) < 0`)
  if ((event.key === 'F4' || event.code === 'F4') && event.altKey) {
    return false
  }

  const kb = ctx.hudManager.getActiveKeyBindings?.()

  // Track physical Shift/Control modifier state for HUD mouse chords (e.g. Ctrl+click vendor sell
  // at 0x6fb46cb7) WITHOUT early-returning so commands bound to Control (like Run cmd 34) still dispatch.
  const isPhysicalShiftKey =
    event.key === 'Shift' || event.code === 'ShiftLeft' || event.code === 'ShiftRight'
  const isPhysicalCtrlKey =
    event.key === 'Control' || event.code === 'ControlLeft' || event.code === 'ControlRight'
  if (isPhysicalCtrlKey) {
    ctx.ctrlHeld = true
  }

  // The 1.13c dispatcher (0x6fae8bb0) does not look at Ctrl/Shift; only browser/OS (Meta) chords are
  // left to the host page.
  if (event.metaKey) {
    return false
  }

  // Defer digit/Enter/Escape keys to HudManager when the gold drop/transfer dialog is open
  if (ctx.hudManager.goldDialog) {
    return false
  }

  // D2Client.dll 0x6fae8bb5 (keydown command dispatcher): `test [msg.lParam], 0x40000000; jne skip`
  // -- an auto-repeated WM_KEYDOWN (previous-key-state bit set) never re-runs a command's fnDown.
  // Do NOT call preventDefault() unconditionally on unbound browser keys/shortcuts.
  if (event.repeat && !(ctx.hudManager.escapeMenuOpen || ctx.hudModel?.getSnapshot().panels.escapeMenu)) {
    return false
  }

  // Escape: when dead (strictly mode == 0x11 per 0x6FB71B08..0x6FB71B66) -> Resurrect (0x41),
  // plus C2S 0x69 Save & Exit if Hardcore; otherwise close open HUD panels first, then escape menu.
  if (event.key === 'Escape') {
    // 0x6FB71AEB..0x6FB71AF7: 100 ms reopen debounce (`0x6FBAAD50`) runs before `mode == 0x11` resurrect.
    // 0x6FB71B08..0x6FB71B11: unit type 0 AND mode == 0x11; any other mode (including the dying
    // mode 0) takes the regular UI-open path at 0x6FB71B6B.
    if (ctx.world.self?.mode === 17) {
      if (ctx.hudManager.isChatOrMenuOpenBlocked113c?.(nowMs)) {
        event.preventDefault?.()
        return true
      }
      const cmd: ClientCommand = { type: 'Resurrect' }
      ctx.sendCommand(cmd)
      ctx.world.noteOutgoingCommand(cmd)
      if (ctx.world.hardcore) {
        const leaveCmd: ClientCommand = { type: 'LeaveGame' }
        ctx.sendCommand(leaveCmd)
        ctx.world.noteOutgoingCommand(leaveCmd)
      }
      event.preventDefault?.()
      return true
    }
    const wp = ctx.hudManager.worldPanels
    const worldPanelOpen = wp?.activePanel && wp.activePanel !== 'none'
    const isNpcMenuOrSpeechOpen = Boolean(
      wp?.npcMenu ||
      wp?.npcSpeech ||
      (ctx.world?.npcInteraction?.npcId !== null && ctx.world?.npcInteraction?.npcId !== undefined)
    )
    // D2Client.dll 0x6FB4FD70..0x6FB4FD82: swallow Escape while item-accept is in state 3 (waiting confirm).
    if (ctx.world.itemAcceptState === 3 || Boolean(wp?.itemAcceptWaiting)) {
      event.preventDefault?.()
      return true
    }
    // D2Client.dll 0x6FAEC880 -> 0x6FB6E350(0, 1): close every open UI whose table entry at
    // 0x6FB809D8[0..0x25] is 1 — including UI[0x03] skill speedbar, UI[0x1F] belt popup,
    // UI[0x21] help overlay, and modal/confirm/cursor-identify states — and open GameMenu ONLY if zero UIs were closed.
    const hasModalOrIdentifyOpen =
      wp?.npcConfirmDialog != null ||
      wp?.npcTransactionErrorModal != null ||
      Boolean(wp?.replaceMercConfirmOpen) ||
      Boolean(ctx.hudManager.inventory?.isIdentifyMode?.()) ||
      ctx.hudManager?.pendingIdentifyScrollId != null ||
      ctx.hudManager?.cursorTargetMode === 6 ||
      Boolean(ctx.hudManager.hirelingTutorialPopupVisible113c)
    if (
      ctx.hudManager.leftPanel !== 'none' ||
      ctx.hudManager.rightPanel !== 'none' ||
      ctx.hudManager.hotkeys.openPopup !== null ||
      ctx.hudManager.belt.lockedOpen ||
      ctx.hudManager.helpOverlayOpen ||
      worldPanelOpen ||
      isNpcMenuOrSpeechOpen ||
      hasModalOrIdentifyOpen
    ) {
      if (ctx.hudManager.hirelingTutorialPopupVisible113c) {
        ctx.hudManager.dismissHirelingTutorialPopup113c?.()
      }
      const npcId =
        wp?.npcMenu?.npcUnitId ??
        wp?.npcMenu?.npcId ??
        wp?.npcSpeech?.npcUnitId ??
        wp?.npcSpeech?.npcId ??
        wp?.activeNpcId ??
        ctx.world?.npcInteraction?.npcId ??
        null

      if (ctx.hudModel) {
        ctx.hudModel.closeActiveNpcPanel()
      } else {
        ctx.hudManager.closeAllPanels()
        if (npcId !== null && npcId > 0) {
          const cancelCmd: ClientCommand = {
            type: 'NpcCancel',
            target: { unitType: 1, id: npcId },
            npcId,
          }
          ctx.sendCommand(cancelCmd)
          ctx.world.noteOutgoingCommand(cancelCmd)
        }
      }
      event.preventDefault?.()
      return true
    }

    // 0x6faec892 -> 0x6fb156b0: closing an already-open game menu never consults 0x6FBAAD50;
    // 0x6fb71aeb / 0x6fb1599c: opening the game menu via Escape is blocked within 100 ms of a panel close.
    const escapeMenuCurrentlyOpen = Boolean(
      ctx.hudManager.escapeMenuOpen || ctx.hudModel?.getSnapshot().panels.escapeMenu,
    )
    if (!escapeMenuCurrentlyOpen && ctx.hudManager.isChatOrMenuOpenBlocked113c?.(nowMs)) {
      event.preventDefault?.()
      return true
    }
    if (ctx.onEscapeMenu) {
      ctx.onEscapeMenu()
      event.preventDefault?.()
      return true
    }
    if (ctx.hudModel) {
      ctx.hudModel.togglePanel('escapeMenu')
      event.preventDefault?.()
      return true
    }
    ctx.hudManager.toggleEscapeMenu({ nowMs })
    event.preventDefault?.()
    return true
  }

  // While Escape menu is open, route Up/Down/Enter to the Escape menu and block gameplay hotkeys
  if (ctx.hudManager.escapeMenuOpen || ctx.hudModel?.getSnapshot().panels.escapeMenu) {
    if (event.key === 'ArrowUp') {
      event.preventDefault?.()
      ctx.hudManager.moveEscapeMenuSelection(-1)
      return true
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault?.()
      ctx.hudManager.moveEscapeMenuSelection(1)
      return true
    }
    if (event.key === 'Enter') {
      event.preventDefault?.()
      ctx.hudManager.activateEscapeMenuIndex()
      return true
    }
    return true
  }

  // Enter: confirm active NPC menu/speech (`0x6faed300` action 0x4C) before toggling chat input
  if (event.key === 'Enter' || matchesKeyBinding(kb, 'say', event)) {
    // The NPC dialog consumes Enter itself (its own message handler, 0x6faed300 action 0x4C).
    if (
      (ctx.hudManager.worldPanels?.npcMenu || ctx.hudManager.worldPanels?.npcSpeech) &&
      typeof ctx.hudManager.worldPanels.handleNpcSpeechKeyDown === 'function' &&
      ctx.hudManager.worldPanels.handleNpcSpeechKeyDown('Enter')
    ) {
      event.preventDefault?.()
      ctx.hudManager.syncPublishedState()
      return true
    }
    if (matchesKeyBinding(kb, 'say', event)) {
      // D2Client.dll 0x6FAEBC10 (0x6FAEBC53..0x6FAEBC8B): check UI[0x05] (`chatInputOpen`) FIRST;
      // closing already-open chat never consults the 100ms reopen guard (`[0x6FBAAD50]`), whereas
      // opening chat delegates to `requestOpenChatInput113c(nowMs)` which enforces both `[0x6FBAAD50]`
      // and UI policy column 0x05 (`0x6FB8D538`).
      if (
        !ctx.hudManager.chatInputOpen &&
        typeof ctx.hudManager.requestOpenChatInput113c === 'function' &&
        !ctx.hudManager.requestOpenChatInput113c(nowMs)
      ) {
        event.preventDefault?.()
        return true
      }
      if (ctx.onToggleChatInput) {
        ctx.shiftKeyHeld = false
        ctx.customStandStillHeld = false
        ctx.onToggleChatInput()
        event.preventDefault?.()
        return true
      }
      return false
    }
    // Enter rebound away from Chat: continue with the binding table below.
  }

  // D2Client.dll 0x6fae8c28: while the input mode 0x6FBCC434 == 2 (set when the NPC shop 0x0C,
  // stash 0x19 or cube 0x1A opens -- 0x6fb71e06 / 0x6fb71fb8 / 0x6fb72037 -- and by the NPC interaction
  // 0x6fafad26 / 0x6fafb07d) only commands whose `dwAllowInModal` (0x6FBA4F18) is 1 are dispatched:
  // chat, show belt, the eight say commands (handled above), clear messages, screenshot, swap weapons
  // and toggle minimap.
  if (ctx.isModalInputMode113c() && !ctx.isCommandAllowedInModal113c(kb, event)) {
    event.preventDefault?.()
    return true
  }

  // Say commands 27..33 / 55 (0x6fae9d60..0x6fae9ca0, 0x6fae9c80, allowModal=1): dispatched AFTER
  // Escape-menu & modal check so they never fire inside Escape Menu.
  for (const [actionId, phraseId] of Object.entries(SAY_MESSAGE_PHRASE_113C) as [ControlActionId, number][]) {
    if (matchesKeyBinding(kb, actionId, event)) {
      event.preventDefault?.()
      const cmd: ClientCommand = { type: 'Say', phraseId }
      ctx.world.noteOutgoingCommand?.(cmd, nowMs)
      ctx.sendCommand(cmd, nowMs)
      return true
    }
  }

  // Stand Still (cmd 36, allowModal=0): gated behind Escape menu and modal input mode (`0x6FAE8C28`).
  const shiftBoundToStandStill = ctx.isShiftBoundToStandStill()
  if ((isPhysicalShiftKey || event.shiftKey) && shiftBoundToStandStill) {
    ctx.shiftKeyHeld = true
  }
  if (!isPhysicalShiftKey && matchesKeyBinding(kb, 'standStill', event)) {
    ctx.customStandStillHeld = true
  }
  if ((isPhysicalShiftKey && shiftBoundToStandStill) || matchesKeyBinding(kb, 'standStill', event)) {
    if (isPhysicalShiftKey) return false
    return true
  }

  // ShowItems (cmd 37, UI[0x0D], allowModal=0, `0x6FAEB230`):
  // Enforces UI policy column 0x0D, active NPC speech, dead player, and modal gates, and respects rebound keys.
  if (matchesKeyBinding(kb, 'showItems', event)) {
    event.preventDefault?.()
    if (
      !ctx.isSelfDeadForCommands113c() &&
      !ctx.hudManager.worldPanels?.npcSpeech
    ) {
      const openUiIds =
        typeof ctx.hudManager.getOpenUiIds113c === 'function'
          ? ctx.hudManager.getOpenUiIds113c()
          : []
      const decision = decideUiOpen113c(
        openUiIds,
        UI_113C.showItems,
        ctx.hudManager.getUiOpenContext113c?.(nowMs),
      )
      if (decision.allowed) {
        ctx.altHeld = true
        ctx.hudManager.showGroundLabels = true
        ctx.hudManager.syncPublishedState()
      }
    }
    return true
  }

  // Hold Run (cmd 34, allowModal=0, `0x6FAEAE40`):
  // Sets runKeyHeld = true; switches walk -> run + sends C2S 0x53 ONLY when player is alive,
  // walking (mode 2), AND STAT_STAMINA (0x0A) > 0 (`0x6FAEAE73..0x6FAEAE7F`).
  if (matchesKeyBinding(kb, 'run', event)) {
    event.preventDefault?.()
    if (!ctx.runKeyHeld) {
      ctx.runKeyHeld = true
      const selfUnit = ctx.world.getUnit?.('player', ctx.world.selfId || 1)
      const curStamina = ctx.world.self?.stamina ?? 0
      if (selfUnit && !ctx.world.isSelfDead && selfUnit.moveMode === 'walk' && curStamina > 0) {
        const cmd: ClientCommand = { type: 'RunToggle', run: true }
        ctx.world.noteOutgoingCommand?.(cmd, nowMs)
        ctx.sendCommand(cmd, nowMs)
      }
    }
    return true
  }

  if (isPhysicalCtrlKey) {
    return true
  }

  // ClearScreen (`D2Client.dll 0x6FAF3870`, command 38 = Space):
  // Phase 1: CloseCancelableUI(bCloseAutomap=0, bSetUiArg=1); if any panel closed, return immediately
  // WITHOUT touching automap pan or visibility (`0x6faf3888: jne 0x6faf3910`).
  // Phase 2 (only when no other panel was open): re-center automap if AutoMapCenter (`0x6fba16b4`) != 0,
  // then CloseCancelableUI(bCloseAutomap=1, bSetUiArg=0) closing Automap (`UI 0x0A`).
  if (matchesKeyBinding(kb, 'clearScreen', event)) {
    event.preventDefault?.()
    // D2Client.dll 0x6FB4FD70..0x6FB4FD82: swallow ClearScreen while item-accept is in state 3.
    if ((ctx.hudManager.worldPanels as { itemAcceptWaiting?: boolean } | undefined)?.itemAcceptWaiting) {
      return true
    }
    const closed = ctx.hudModel
      ? ctx.hudModel.closeAllPanels({ closeAutomap: false, setUiArg: true })
      : Boolean(ctx.hudManager.closeAllPanels?.({ closeAutomap: false, setUiArg: true }))
    if (closed) {
      return true
    }
    const hudCbs = ctx.hudManager?.callbacks
    if (typeof hudCbs?.onClearScreenAutomapCenter === 'function') {
      hudCbs.onClearScreenAutomapCenter()
    } else {
      const autoCenterEnabled =
        ctx.hudManager.worldPanels?.getEscapeMenuSettings?.().automapCenter ??
        ctx.hudManager.worldPanels?.escapeMenuFallbackSettings?.automapCenter ??
        true
      if (autoCenterEnabled) {
        if (ctx.onAutomapCenter) {
          ctx.onAutomapCenter()
        } else if (
          ctx.automapView &&
          typeof (ctx.automapView as AutomapViewCompat).resetManualPan === 'function'
        ) {
          ;(ctx.automapView as AutomapViewCompat).resetManualPan!()
        }
      }
    }
    if (ctx.hudModel) {
      ctx.hudModel.closeAutomap()
    } else {
      ctx.automapView?.requestClose?.()
      ctx.hudManager.closeAllPanels?.({ closeAutomap: true, setUiArg: false })
    }
    return true
  }

  // Tab: toggle automap overlay
  if (matchesKeyBinding(kb, 'automap', event)) {
    event.preventDefault?.()
    if (ctx.hudModel) {
      ctx.hudModel.toggleAutomap()
    } else if (ctx.automapView) {
      ctx.automapView.requestVisibilityToggle()
    }
    return true
  }

  // Belt slots 1..4 -> BeltUse (0x26) (match key '1'..'4', '!'..'$', code 'Digit1'..'Digit4', and custom bindings)
  const beltSlotMatch =
    matchesKeyBinding(kb, 'useBeltSlot1', event) || event.key === '!'
      ? 0
      : matchesKeyBinding(kb, 'useBeltSlot2', event) || event.key === '@'
        ? 1
        : matchesKeyBinding(kb, 'useBeltSlot3', event) || event.key === '#'
          ? 2
          : matchesKeyBinding(kb, 'useBeltSlot4', event) || event.key === '$'
            ? 3
            : -1
  if (beltSlotMatch >= 0) {
    // 0x6faec9a0..0x6faec8e0: belt commands do nothing while the player is dead ([player+0x10] == 0x11).
    if (ctx.isSelfDeadForCommands113c()) {
      event.preventDefault?.()
      return true
    }
    const slotIndex = beltSlotMatch
    const shiftToMerc =
      Boolean(event.shiftKey) ||
      event.key === '!' ||
      event.key === '@' ||
      event.key === '#' ||
      event.key === '$'
    event.preventDefault?.()
    // BeltUse needs the real server item id of the potion, which only HudModel (ClientWorld) knows.
    if (!ctx.hudModel) return false
    // Route through HudManager.drinkBeltSlot when it is bound to this HudModel: it sends the
    // same `0x26 BeltUse` via `commandSink.onUseBeltSlot` and also plays the potion's
    // Misc.txt `usesound` (D2Client.dll 0x6fb31d70), which a bare `useBeltSlot` skips.
    if (ctx.hudManager.commandSink === ctx.hudModel) {
      ctx.hudManager.drinkBeltSlot(slotIndex, shiftToMerc)
    } else {
      ctx.hudModel.useBeltSlot(slotIndex, shiftToMerc)
    }
    return true
  }

  // ─── Skill hotkeys ────────────────────────────────────────────────────────
  // `SKILL_HOTKEY_KEY_RE_113C` is the single source of truth for which keys may be
  // *bound* from the skill popup (vanilla 1.13c = F1..F8 / SKILL9..SKILL16). Execution
  // follows the binding maps instead of the regex, so any key that ever gets bound is
  // executed — and Quick Cast (Issue #952) reinterprets it as cast-at-cursor.
  const customSkillKey = matchesKeyBinding(kb, 'selectSkill1', event)
    ? 'F1'
    : matchesKeyBinding(kb, 'selectSkill2', event)
      ? 'F2'
      : matchesKeyBinding(kb, 'selectSkill3', event)
        ? 'F3'
        : matchesKeyBinding(kb, 'selectSkill4', event)
          ? 'F4'
          : matchesKeyBinding(kb, 'selectSkill5', event)
            ? 'F5'
            : matchesKeyBinding(kb, 'selectSkill6', event)
              ? 'F6'
              : matchesKeyBinding(kb, 'selectSkill7', event)
                ? 'F7'
                : matchesKeyBinding(kb, 'selectSkill8', event)
                  ? 'F8'
                  : matchSkill9To16Binding(ctx, kb, event)
  // Slot names F1..F8 / SKILL9..16 are reached only through their bindings (0x6FBCA2E0); a non-slot key
  // that carries its own skill binding (binding-map extension) still executes.
  const rawKey = event.key.toUpperCase()
  const effectiveSkillKey = customSkillKey ?? (SKILL_HOTKEY_KEY_RE_113C.test(rawKey) ? '' : rawKey)
  const slotIdx = SkillHotkeysHud.slotIndexFromKey(effectiveSkillKey)
  const worldSkillHotkeyBinding = slotIdx !== null ? ctx.world.skillHotkeys?.get(slotIdx) : undefined
  const skillHotkeyBinding = ctx.skillHotkeys.get(effectiveSkillKey)
  const hudSkillHotkeyBinding = ctx.hudManager.hotkeys.bindings.get(effectiveSkillKey)
  if (
    SKILL_HOTKEY_KEY_RE_113C.test(effectiveSkillKey) ||
    skillHotkeyBinding !== undefined ||
    hudSkillHotkeyBinding !== undefined ||
    worldSkillHotkeyBinding !== undefined
  ) {
    event.preventDefault?.()
    // 0x6faeadb0..0x6faea9f0 (skills 1..16): no bind/select while dead (mode 0x11).
    // Slots 9..15 (`SelectSkill10..16`, 0x6FAEAB70..0x6FAEA9F0) additionally check bExpansion
    // (`[0x6FBC9854] != 0`); slots 0..8 (`SelectSkill1..9`, 0x6FAEADB0..0x6FAEABB0) do not.
    if (ctx.isSelfDeadForCommands113c()) {
      return true
    }
    if (slotIdx !== null && slotIdx >= 9 && ctx.world.expansion === false) {
      return true
    }
    // D2Client.dll 0x6FAEADB0..0x6FAEA9F0: when speedbar UI[0x03] (`[0x6FBAAD8C]`) is open,
    // invoke ONLY `0x6FAED180(slot)` (bind if hovering an icon, else no-op) and return without
    // falling through to activate the previously bound skill (`0x6FAED5B0`).
    if (ctx.hudManager.hotkeys.openPopup !== null) {
      // Enhancement row: equipment-granted auras / passives are display-only and can never take an F-key.
      if (ctx.hudManager.hotkeys.hoveredGrantedSkill != null) {
        return true
      }
      if (
        SKILL_HOTKEY_KEY_RE_113C.test(effectiveSkillKey) &&
        ctx.hudManager.hotkeys.hoveredPopupSkill !== null
      ) {
        const hovered = ctx.hudManager.hotkeys.hoveredPopupSkill
        const hoveredItemId = hovered.itemId ?? 0xffffffff
        ctx.hudManager.hotkeys.bindHotkey(
          effectiveSkillKey,
          hovered.side,
          hovered.skillId,
          hoveredItemId,
        )
        ctx.bindSkillHotkey(effectiveSkillKey, {
          skillId: hovered.skillId,
          hand: hovered.side,
          itemId: hoveredItemId,
        })
        if (slotIdx !== null) {
          if (ctx.hudManager.hotkeys.onAssignHotkey) {
            ctx.hudManager.hotkeys.onAssignHotkey(
              slotIdx,
              hovered.side,
              hovered.skillId,
              hoveredItemId,
            )
          } else if (ctx.hudModel) {
            ctx.hudModel.assignSkillHotkey(slotIdx, hovered.side, hovered.skillId, hoveredItemId)
          }
        }
      }
      return true
    }
    const hand =
      skillHotkeyBinding?.hand ??
      hudSkillHotkeyBinding?.side ??
      worldSkillHotkeyBinding?.hand ??
      'right'
    const skillId =
      skillHotkeyBinding?.skillId ??
      hudSkillHotkeyBinding?.skillId ??
      worldSkillHotkeyBinding?.skill
    const itemId =
      skillHotkeyBinding?.itemId ??
      hudSkillHotkeyBinding?.itemId ??
      worldSkillHotkeyBinding?.itemId ??
      0xffffffff
    if (skillId !== undefined) {
      // D2Client.dll 0x6FAED5B0: return immediately WITHOUT deleting binding when temporarily unavailable.
      if (!ctx.isSkillSelectable113c(skillId, itemId)) {
        return true
      }
      if (slotIdx !== null) {
        ctx.lastSelectedHotkeySlot113c = slotIdx
        if (ctx.hudManager.hotkeys) {
          ctx.hudManager.hotkeys.lastSelectedSlot = slotIdx
        }
      }
      if (ctx.quickCastMode) {
        // The 1.13c cast packets carry no skill id, so the cast executes the PD2 sequence
        // SelectSkill -> SkillAt/SkillOn -> SelectSkill restore regardless of which hand
        // the binding was made on.
        ctx.quickCastSkillAtCursor(skillId, { itemId }, nowMs)
      } else {
        if (hand === 'right') {
          ctx.pendingQuickCastRestoreSkillId = null
        }
        if (ctx.hudModel) {
          ctx.hudModel.selectSkill(hand, skillId, itemId)
        } else {
          ctx.dispatchRateLimited(
            {
              type: 'SelectSkill',
              hand,
              skill: skillId,
              itemId,
            },
            nowMs,
          )
        }
      }
    }
    return true
  }

  // Custom keybinding checks before default switch
  if (matchesKeyBinding(kb, 'characterScreen', event)) {
    ctx.hudManager.toggleLeftPanel('char')
    return true
  }
  if (matchesKeyBinding(kb, 'inventoryScreen', event)) {
    ctx.hudManager.toggleRightPanel('inv')
    return true
  }
  if (matchesKeyBinding(kb, 'skillTree', event)) {
    ctx.hudManager.toggleRightPanel('skill')
    return true
  }
  if (matchesKeyBinding(kb, 'skillSpeedBar', event)) {
    ctx.hudManager.toggleSkillSpeedBar113c()
    return true
  }
  if (matchesKeyBinding(kb, 'questLog', event)) {
    // 0x6faec8c0: the quest log command is ignored while the player is dead.
    if (ctx.isSelfDeadForCommands113c()) return true
    ctx.hudManager.toggleLeftPanel('quest')
    return true
  }
  if (matchesKeyBinding(kb, 'partyScreen', event)) {
    if (ctx.hudModel) {
      ctx.hudModel.togglePanel('party')
    } else {
      ctx.hudManager.toggleLeftPanel('party')
    }
    return true
  }
  if (matchesKeyBinding(kb, 'messageLog', event)) {
    if (ctx.hudModel) {
      ctx.hudModel.togglePanel('msg')
    } else {
      ctx.hudManager.toggleLeftPanel('msg')
    }
    return true
  }
  if (matchesKeyBinding(kb, 'hirelingScreen', event)) {
    // D2Client.dll 0x6FAEAEE0: requires bExpansion ([0x6FBC9854] != 0) and an alive petType-7 merc.
    if (ctx.world.expansion !== false && ctx.world.merc && !ctx.world.merc.isDead) {
      if (ctx.hudModel) {
        const prevLeft = ctx.hudManager.leftPanel as string
        const res = ctx.hudModel.togglePanel('merc')
        if (!res && prevLeft !== 'merc' && (ctx.hudManager.leftPanel as string) !== 'merc') {
          ctx.hudManager.toggleLeftPanel('merc')
        }
      } else {
        ctx.hudManager.toggleLeftPanel('merc')
      }
    }
    return true
  }
  if (matchesKeyBinding(kb, 'helpScreen', event)) {
    if (typeof ctx.hudManager.toggleHelpOverlay === 'function') {
      ctx.hudManager.toggleHelpOverlay()
    } else {
      ctx.hudManager.helpOverlayOpen = !Boolean(ctx.hudManager.helpOverlayOpen)
      ctx.hudManager.syncPublishedState?.()
    }
    return true
  }
  if (matchesKeyBinding(kb, 'showBelt', event)) {
    ctx.hudManager.toggleBeltPopup113c()
    ctx.hudManager.syncPublishedState?.()
    return true
  }
  if (matchesKeyBinding(kb, 'swapWeapons', event)) {
    // D2Client.dll 0x6FAEA9C0 -> 0x6FB40F60:
    // Blocked when UI[0x0C] NPC shop, UI[0x17] trade, or UI[0x19] stash is open, or Classic
    // (`!Fog.#10227` clientExpansion at 0x6FB40F61 or `![0x6FBC9854]` expansion).
    const leftP = ctx.hudManager.leftPanel
    if (leftP === 'vendor' || leftP === 'trade' || leftP === 'stash') {
      return true
    }
    if (ctx.world.expansion === false || ctx.world.clientExpansion === false) {
      return true
    }
    if (ctx.hudModel) {
      ctx.hudModel.swapWeapons()
    } else {
      if (ctx.hudManager.worldPanels) {
        ;(ctx.hudManager.worldPanels as { hoveredItem?: unknown }).hoveredItem = null
      }
      // 0x6FB40F7D..0x6FB40F91: sound 1 (`mov ebx,1; call 0x6FB38A70`), then C2S 0x60.
      ctx.hudManager.onPlayUiSound?.(1)
      ctx.dispatchRateLimited({ type: 'SwapWeapons' }, nowMs)
    }
    return true
  }
  if (matchesKeyBinding(kb, 'toggleRunWalk', event)) {
    if (ctx.hudModel) {
      ctx.hudModel.toggleRunWalk()
    } else {
      ctx.hudManager.isRunning = !ctx.hudManager.isRunning
      ctx.hudManager.syncPublishedState()
    }
    return true
  }
  if (matchesKeyBinding(kb, 'toggleMiniMap', event)) {
    const hudCbs = ctx.hudManager?.callbacks
    const automap = ctx.automapView as AutomapViewCompat | null
    if (ctx.onToggleAutomapMode) {
      ctx.onToggleAutomapMode()
    } else if (typeof hudCbs?.onToggleAutomapMode === 'function') {
      hudCbs.onToggleAutomapMode()
    } else if (automap && typeof automap.toggleMiniMap === 'function') {
      automap.toggleMiniMap()
    }
    ctx.hudManager.syncPublishedState?.()
    return true
  }

  // Automap hotkeys -- 1.13c default.key: F9 Center (cmd 8, 0x6faea690), F10 Fade (cmd 9, 0x6fae9e20),
  // F11 Party (cmd 10, 0x6fae9df0), F12 Names (cmd 11, 0x6fae9dc0). Dispatched only through the binding table.
  if (matchesKeyBinding(kb, 'centerAutomap', event)) {
    event.preventDefault?.()
    const hudCbs = ctx.hudManager?.callbacks
    const automap = ctx.automapView as AutomapViewCompat | null
    if (ctx.onAutomapCenter) {
      ctx.onAutomapCenter()
    } else if (typeof hudCbs?.onResetAutomapPan === 'function') {
      hudCbs.onResetAutomapPan()
    } else if (automap && typeof automap.resetManualPan === 'function') {
      automap.resetManualPan()
    }
    return true
  }
  if (matchesKeyBinding(kb, 'fadeAutomap', event)) {
    event.preventDefault?.()
    const hudCbs = ctx.hudManager?.callbacks
    const automap = ctx.automapView as AutomapViewCompat | null
    if (ctx.onAutomapFade) {
      ctx.onAutomapFade()
    } else if (typeof hudCbs?.onCycleAutomapFade === 'function') {
      hudCbs.onCycleAutomapFade()
    } else if (automap && typeof automap.cycleFadeMode === 'function') {
      automap.cycleFadeMode()
    }
    return true
  }
  if (matchesKeyBinding(kb, 'partyOnAutomap', event)) {
    event.preventDefault?.()
    const hudCbs = ctx.hudManager?.callbacks
    const automap = ctx.automapView as AutomapViewCompat | null
    if (ctx.onAutomapParty) {
      ctx.onAutomapParty()
    } else if (typeof hudCbs?.onToggleAutomapParty === 'function') {
      hudCbs.onToggleAutomapParty()
    } else if (automap && typeof automap.toggleShowParty === 'function') {
      automap.toggleShowParty()
    }
    return true
  }
  if (matchesKeyBinding(kb, 'namesOnAutomap', event)) {
    event.preventDefault?.()
    const hudCbs = ctx.hudManager?.callbacks
    const automap = ctx.automapView as AutomapViewCompat | null
    if (ctx.onAutomapNames) {
      ctx.onAutomapNames()
    } else if (typeof hudCbs?.onToggleAutomapNames === 'function') {
      hudCbs.onToggleAutomapNames()
    } else if (automap && typeof automap.toggleShowPartyNames === 'function') {
      automap.toggleShowPartyNames()
    }
    return true
  }

  // Select Previous Skill (command 39, 0x6faea8e0) / Select Next Skill (command 40, 0x6faea8c0) -> 0x6faed6d0.
  if (matchesKeyBinding(kb, 'selectPreviousSkill', event)) {
    event.preventDefault?.()
    ctx.cycleBoundSkills113c(-1, nowMs)
    return true
  }
  if (matchesKeyBinding(kb, 'selectNextSkill', event)) {
    event.preventDefault?.()
    ctx.cycleBoundSkills113c(1, nowMs)
    return true
  }

  // Clear Messages (command 41, 0x6fae9c30) and Show Portraits (command 43, 0x6fb0c3d0) via the binding table.
  if (matchesKeyBinding(kb, 'clearMessages', event)) {
    ctx.world.clearActiveChatOverlay?.()
    ctx.hudManager.chatOverlayMessages = []
    ctx.hudManager.syncPublishedState?.()
    return true
  }
  if (matchesKeyBinding(kb, 'showPortraits', event)) {
    if (typeof ctx.hudManager.togglePartyPortraits === 'function') {
      const isMp =
        ctx.world.gameType !== undefined ? ctx.world.gameType !== 0 : undefined
      ctx.hudManager.togglePartyPortraits(isMp)
    } else {
      ctx.hudManager.showPartyPortraits = !(ctx.hudManager.showPartyPortraits ?? true)
      ctx.hudManager.syncPublishedState?.()
    }
    return true
  }

  // D2Client.dll dispatches commands only through the binding table 0x6FBCA2E0 (0x6fae8bd0..0x6fae8c05):
  // a key that matched no binding above does nothing.
  return false
}

/** Skill 9..16 commands (46..53, 0x6faeabb0..0x6faea9f0) map to the speed-bar slots `SKILL9..SKILL16`. */
function matchSkill9To16Binding(
  _ctx: CommandMapperContext,
  kb: ReturnType<HudManager['getActiveKeyBindings']> | undefined,
  event: { key: string; code?: string | undefined },
): string | null {
  for (let n = 9; n <= 16; n++) {
    if (matchesKeyBinding(kb, `selectSkill${n}` as ControlActionId, event)) return `SKILL${n}`
  }
  return null
}

/**
 * Handle keyup events (releases Shift stand-still, Control momentary run, and Alt item-labels).
 */
export function handleKeyUp(
  ctx: CommandMapperContext,
  event: {
    key: string
    code?: string | undefined
    shiftKey?: boolean | undefined
    altKey?: boolean | undefined
    ctrlKey?: boolean | undefined
  },
  nowMs = performance.now(),
): void {
  const kb = ctx.hudManager.getActiveKeyBindings?.()
  const isPhysicalShiftKey =
    event.key === 'Shift' || event.code === 'ShiftLeft' || event.code === 'ShiftRight'
  if (isPhysicalShiftKey || event.shiftKey === false) {
    ctx.shiftKeyHeld = false
  }
  if (!isPhysicalShiftKey && matchesKeyBinding(kb, 'standStill', event)) {
    ctx.customStandStillHeld = false
  }
  if (
    event.key === 'Control' ||
    event.code === 'ControlLeft' ||
    event.code === 'ControlRight' ||
    event.ctrlKey === false
  ) {
    ctx.ctrlHeld = false
  }
  // Run released (0x6faeadf0): clear 0x6FBCC3E8; only when Always Run (0x6FBCC3EC) is off and the
  // player is running (mode 3) switch back to walking with C2S 0x54.
  if (ctx.runKeyHeld && matchesKeyBinding(kb, 'run', event)) {
    ctx.runKeyHeld = false
    const alwaysRun = ctx.hudModel ? ctx.hudModel.isRunMode : Boolean(ctx.hudManager.isRunning)
    const self = ctx.world.getUnit?.('player', ctx.world.selfId || 1)
    if (!alwaysRun && self && self.moveMode === 'run') {
      const cmd: ClientCommand = { type: 'RunToggle', run: false }
      ctx.world.noteOutgoingCommand?.(cmd, nowMs)
      ctx.sendCommand(cmd, nowMs)
    }
  }
  // ShowItems keyup (`0x6FAEB230` companion): clear ground labels ONLY when the actual bound
  // showItems key is released (never on unrelated keyup with `event.altKey === false` when rebound).
  if (matchesKeyBinding(kb, 'showItems', event)) {
    ctx.altHeld = false
    ctx.hudManager.showGroundLabels = false
    ctx.hudManager.syncPublishedState()
  }
}
