/**
 * Shared HUD input helpers, 1.13c UI sound triggers, belt drinking, and touch HUD layout context.
 */

import type { HudContext } from '../hud-context.ts'
import { isUiItemUnidentified, type UiInventoryItem } from '../inventory.ts'
import {
  buildTouchContextActions,
  computeTouchActionBarLayout,
  readSafeAreaInsetsLogical,
  resolveEquippedComparisonCounterpart,
  type CompactHudLayoutOptions,
  type TouchActionBarLayout,
  type TouchHudContext,
} from '../touch-controls.ts'
import {
  resolveItemDropSoundId113c,
  resolveItemUseSoundId113c,
  type ItemDropSoundSource113c,
} from '../../../common/audio/item-drop-sound-113c.ts'
import { getEmbeddedDropTables } from '../../../common/items/embedded-drop-tables.ts'
import { checkItemCanEquipToHireling113c } from '../../../common/items/hireling-equip-preview-113c.ts'
import { itemTypeIsA } from '../../../common/items/item-types.ts'

export type D2KeyboardEvent = KeyboardEvent & {
  _d2KeyHandled?: boolean | undefined
  _d2HandledByCommandMapper?: boolean | undefined
}

/** 1.13c class cantuseyet sound IDs (D2Client.dll 0x6fb46110 -> 0x6fad3200 code 20). */
const CLASS_CODE_TO_CANTUSE_SOUND_ID: Readonly<Record<string, number>> = Object.freeze({
  ama: 2936,
  sor: 3248,
  nec: 3092,
  pal: 3170,
  bar: 3014,
  dru: 3404,
  ass: 3326,
})

/** 1.13c class cantcarry_1 sound IDs (D2Client.dll 0x6fb47141 -> 0x6fad3200 code 19). */
const CLASS_CODE_TO_CANTCARRY_SOUND_ID: Readonly<Record<string, number>> = Object.freeze({
  ama: 2934,
  sor: 3246,
  nec: 3090,
  pal: 3168,
  bar: 3012,
  dru: 3402,
  ass: 3324,
})

export function playHudCantUseSound(hud: HudContext): void {
  const classCode = hud.inventory.playerContext.classCode ?? hud.currentClass ?? 'sor'
  const soundId = CLASS_CODE_TO_CANTUSE_SOUND_ID[classCode] ?? 3248
  hud.onPlayUiSound?.(soundId)
}

export function playHudCantCarrySound(hud: HudContext): void {
  const classCode = hud.inventory.playerContext.classCode ?? hud.currentClass ?? 'sor'
  const soundId = CLASS_CODE_TO_CANTCARRY_SOUND_ID[classCode] ?? 3246
  hud.onPlayUiSound?.(soundId)
}

/** D2Client.dll 0x6fb31e40: play item dropsound when placing/equipping an item in a container/slot. */
export function playHudItemDropUiSound(hud: HudContext, item: UiInventoryItem | null | undefined): void {
  if (!item || !hud.onPlayUiSound) return
  const id = resolveItemDropSoundId113c(item as unknown as ItemDropSoundSource113c)
  if (id > 0) hud.onPlayUiSound(id)
}

/** D2Client.dll 0x6fb31d70: play item usesound when using an item (potion drink / scroll / tome). */
export function playHudItemUseUiSound(
  hud: HudContext,
  itemOrCode: UiInventoryItem | string | null | undefined,
): void {
  if (!itemOrCode || !hud.onPlayUiSound) return
  const id = resolveItemUseSoundId113c(itemOrCode as unknown as ItemDropSoundSource113c | string)
  if (id > 0) hud.onPlayUiSound(id)
}

/**
 * Resolve which touch HUD context is active (#1968): a full-screen `menu` (Esc menu / death),
 * a modal `dialog` (gold dialog, NPC menu/speech, hire, waypoint), a docked `panel`
 * (any left/right dock panel), or the free-roaming `world`.
 */
export function resolveTouchHudContext(hud: HudContext): TouchHudContext {
  if (hud.worldPanels.escapeMenuOpen || hud.isDead || Boolean(hud.worldPanels.isDead)) {
    return 'menu'
  }
  if (
    hud.goldDialog !== null ||
    hud.worldPanels.npcMenu !== null ||
    hud.worldPanels.npcSpeech !== null ||
    hud.leftPanel === 'hire' ||
    hud.leftPanel === 'waypoint'
  ) {
    return 'dialog'
  }
  if (hud.leftPanel !== 'none' || hud.rightPanel !== 'none') {
    return 'panel'
  }
  return 'world'
}

/** Layout options shared by compact HUD draw and hit-test so both always agree (#1968). */
export function buildCompactHudLayoutOptions(hud: HudContext): CompactHudLayoutOptions {
  const docking = hud.getDockingLayout()
  const portraits =
    hud.showPartyPortraits === false || hud.leftPanel !== 'none'
      ? 0
      : Number(Boolean(hud.merc && !hud.merc.isDead)) +
        hud.summonPortraits.length +
        hud.partyMembers.filter(
          (member) =>
            member &&
            !member.isSelf &&
            !(member.partyId === 0xffff && (member.partyState === 'none' || member.partyState === 0)),
        ).length
  const safeInsets = readSafeAreaInsetsLogical(hud.viewportProfile.width, hud.viewportProfile.height)
  return {
    context: resolveTouchHudContext(hud),
    panelOffsetY: docking.panelOffsetY ?? hud.viewportProfile.panelOffsetY,
    leftPanel: hud.leftPanel,
    rightPanel: hud.rightPanel,
    utilityMenuExpanded: hud.touchControls.utilityMenuExpanded,
    portraitRight: portraits > 0 ? 16 + portraits * 56 : 0,
    utilityBarCollapsed: hud.touchControls.utilityBarCollapsed,
    utilitySlide: hud.touchControls.utilitySlide,
    utilityMoving: hud.touchControls.utilityMoving,
    beltMaxRows: hud.belt.maxRows,
    marginRightPx: safeInsets.right,
    wheelPickerSlotIndex: hud.touchControls.wheelPickerSlotIndex,
    availableSkills: hud.hotkeys.availableSkills,
    weaponEquipState: hud.hotkeys.weaponEquipState,
  }
}

/** Action bar layout for the currently tap-selected panel item (`null` when nothing is selected). */
export function computeSelectedItemActionBar(hud: HudContext): TouchActionBarLayout | null {
  const selected = hud.touchControls.selectedPanelItem
  if (!hud.touchControls.enabled || !selected) return null
  const actions = buildTouchContextActions(selected, {
    leftPanel: hud.leftPanel,
    rightPanel: hud.rightPanel,
    vendorMode: hud.worldPanels.vendorMode,
  })
  const counterpart = resolveEquippedComparisonCounterpart(selected.item, hud.inventory.equipped)
  return computeTouchActionBarLayout(
    selected,
    actions,
    counterpart,
    hud.viewportProfile.width,
    hud.viewportProfile.height,
  )
}

export function drinkHudBeltSlot(hud: HudContext, col: number, shiftToMerc = false): boolean {
  // D2Client.dll 0x6FAEC8E0..0x6FAEC9DD & 0x6FAD9990:
  // reject while dead (`mode == 0x11`), holding a cursor item (`D2Common.#11017` @ 0x6FAD99A8),
  // or while Escape GameMenu (`UI[9]` @ 0x6FAD99B5) is open; clear `shift` in Classic (`0x6FAD9997`).
  if (hud.isDead || hud.inventory.cursorItem !== null || hud.escapeMenuOpen) {
    return false
  }
  const effectiveShift = hud.worldPanels.gameExpansion === false ? false : Boolean(shiftToMerc)
  const slotCol = col >= 0 && col < 16 ? col % 4 : col
  const slotRow = col >= 0 && col < 16 ? Math.floor(col / 4) : 0
  // D2Client.dll 0x6FAD99E8 (`D2Common.#10455`): fetch ONLY exact slot (row 0 for hotkeys 1..4),
  // never scanning upper rows 1..3 when row 0 is empty.
  const potion = hud.belt.getSlot(slotCol, slotRow)
  const code = (potion?.code ?? '').trim().toLowerCase()
  const isMercConsumable = code.length > 0 && /^(hp[1-5]|hpo|hpf|rvs|rvl)$/.test(code)
  const mercClassId = hud.merc?.classId ?? hud.merc?.hcIdx ?? 0
  // Server authority: request `0x26 BeltUse`; healing and belt contents come back from the server.
  if (hud.commandSink) {
    if (effectiveShift && potion && !isMercConsumable && hud.commandSink.world === undefined) {
      const cantUseSoundId = mercClassId === 271 ? 4612 : 4616
      hud.onPlayUiSound?.(cantUseSoundId)
      return false
    }
    const ok = hud.commandSink.onUseBeltSlot
      ? hud.commandSink.onUseBeltSlot(col, effectiveShift) !== false
      : hud.commandSink.useBeltSlot(col, effectiveShift)
    if (ok && potion) {
      hud.playItemUseUiSound(potion.code ?? 'hp1')
    }
    return ok
  }
  if (!potion) return false
  if (effectiveShift) {
    if (!isMercConsumable) {
      const cantUseSoundId = mercClassId === 271 ? 4612 : 4616
      hud.onPlayUiSound?.(cantUseSoundId)
      return false
    }
    if (!hud.merc || hud.merc.isDead) {
      return false
    }
    hud.belt.useSlot(slotCol, slotRow)
    hud.playItemUseUiSound(potion.code ?? 'hp1')
    const thanksSoundId = mercClassId === 271 ? 4615 : 4625
    hud.onPlayUiSound?.(thanksSoundId)
    hud.syncPublishedState()
    return true
  }
  hud.belt.useSlot(slotCol, slotRow)
  hud.playItemUseUiSound(potion.code ?? 'hp1')
  hud.syncPublishedState()
  return true
}

type MercPortraitCursorCheck113c =
  | { readonly allowed: true; readonly action: 'potion'; readonly speechId: 0x54 }
  | { readonly allowed: true; readonly action: 'equip' }
  | { readonly allowed: false; readonly reason: 'unidentified_or_broken'; readonly speechId: 0x56 }
  | { readonly allowed: false; readonly reason: 'cannot_equip'; readonly speechId: 0x55 }
  | { readonly allowed: false; readonly reason: 'unmet_requirements'; readonly speechId?: undefined }

/**
 * `D2Client.dll 0x6FB0BCD0..0x6FB0BF15`: validates left-clicking a mercenary portrait with a
 * cursor item before sending `C2S 0x61 MercItem(0)`:
 * 1. `D2Common.#10202`: must be identified (`0x10`) and not broken (`0x100`), else speech `0x56`.
 * 2. `D2Common.#10744`: potion types `0x4C` (`hpot`, incl. `rpot`), `0x50` (`apot`), `0x51` (`wpot`)
 *    feed the mercenary (speech `0x54`).
 * 3. Otherwise `tors`/`helm` or per-hireling weapon/shield + requirements (`0x6FB0BDA7..0x6FB0BED4`),
 *    else speech `0x55`.
 */
export function canFeedOrEquipCursorItemOnMerc113c(
  cursorItem: UiInventoryItem,
  mercClassId: number,
  options?: {
    readonly expansion?: boolean | undefined
    readonly meetsRequirements?: boolean | undefined
  },
): MercPortraitCursorCheck113c {
  const itemRec = cursorItem as { rawFlags?: unknown; flags?: unknown }
  const rawFlags =
    typeof itemRec.rawFlags === 'number'
      ? itemRec.rawFlags
      : typeof itemRec.flags === 'number'
        ? itemRec.flags
        : typeof cursorItem.rawItem?.rawFlags === 'number'
          ? cursorItem.rawItem.rawFlags
          : 0
  const decodedFlags = cursorItem.rawItem?.flags as { broken?: boolean } | undefined
  const isBroken = (rawFlags & 0x100) !== 0 || decodedFlags?.broken === true
  if (isUiItemUnidentified(cursorItem) || isBroken) {
    return { allowed: false, reason: 'unidentified_or_broken', speechId: 0x56 }
  }
  const typeCodes: string[] = []
  const rawType = (cursorItem.rawItem as { itemType?: string } | undefined)?.itemType
  if (rawType) typeCodes.push(rawType)
  const itemType = (cursorItem as { type?: string }).type
  if (itemType && !typeCodes.includes(itemType)) typeCodes.push(itemType)
  let twoHanded = Boolean((cursorItem as { twoHanded?: boolean }).twoHanded)
  const code = cursorItem.code?.trim().toLowerCase()
  if (code) {
    const tables = getEmbeddedDropTables()
    const base = (tables.weapons.get(code) ?? tables.armor.get(code) ?? tables.misc.get(code)) as
      | { readonly type?: string; readonly type2?: string; readonly twoHanded?: boolean }
      | undefined
    if (base?.type && !typeCodes.includes(base.type)) typeCodes.push(base.type)
    if (base?.type2 && !typeCodes.includes(base.type2)) typeCodes.push(base.type2)
    if (base?.twoHanded) twoHanded = true
  }
  const isFeedPotion = typeCodes.some(
    (t) => itemTypeIsA(t, 'hpot') || itemTypeIsA(t, 'apot') || itemTypeIsA(t, 'wpot'),
  )
  if (isFeedPotion) {
    return { allowed: true, action: 'potion', speechId: 0x54 }
  }
  const typeOk = checkItemCanEquipToHireling113c({
    expansion: options?.expansion !== false,
    identified: true,
    broken: false,
    typeCodes,
    twoHanded,
    mercClassId,
    meetsRequirements: true,
  })
  if (!typeOk) {
    return { allowed: false, reason: 'cannot_equip', speechId: 0x55 }
  }
  // D2Client.dll 0x6FB0BE7B..0x6FB0BE84: unmet requirements (D2Common.#10244) returns 0 without
  // playing speech 0x55 (`0x6FAD3F20`).
  if (options?.meetsRequirements === false) {
    return { allowed: false, reason: 'unmet_requirements' }
  }
  return { allowed: true, action: 'equip' }
}

export function triggerHudResurrect(hud: HudContext): void {
  const sink = hud.commandSink
  if (sink?.onResurrect) {
    sink.onResurrect()
  } else if (sink?.resurrect) {
    sink.resurrect()
  } else {
    hud.worldPanels.onResurrect?.()
  }
}

export const hudMouseDownShiftMap = new WeakMap<HudContext, boolean>()
