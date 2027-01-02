/**
 * NPC interaction menu dispatch, trade/gamble session lifecycle, and vendor buy/sell/repair actions.
 */

import {
  isNpcIntroMessageId,
  resolveNpcIntroMsgIdByTblKey,
} from '../../../common/data/canonical-npc-dialog-table.ts'
import { doesNpcOwnIntroStringId113c } from '../../../common/audio/npc-speech-113c.ts'
import { NPC_CANONICAL_INTRO_KEYS } from '../../../common/units/npc-table.ts'
import type { TownNpcServiceDescriptor } from '../../../common/units/npc-table.ts'
import { resolveItemDropSoundId113c } from '../../../common/audio/item-drop-sound-113c.ts'
import type { ClientCommand } from '../../../netproto/index.ts'
import { requireTbl } from '../../i18n/lang.ts'
import type { UiInventoryItem } from '../../ui/inventory.ts'
import { GAMBLE_NPC_CLASS_IDS } from '../../../common/ui/npc-panel-constants.ts'
import type {
  HudItemFlagsLike,
  HudModelContext,
  HudWorldPanelsCompat,
  MutableNpcInteractionState,
} from '../hud-model-context.ts'
import { UNIT_TYPE_MONSTER } from './actions-shared.ts'

function hasLegacyEtherealFlag(item: { readonly flags?: unknown }): boolean {
  const f = item.flags
  return typeof f === 'object' && f !== null && Boolean((f as HudItemFlagsLike).ethereal)
}

const QUEST_ITEM_CODES = new Set([
  'box', 'leg', 'hfh', 'hst', 'msf', 'vip', 'j34', 'g34', 'xyz', 'g33', 'd33', 'bbb',
  'qey', 'qhr', 'qbr', 'qf1', 'qf2', 'mss', 'ice', 'tr1', 'tr2', 'bbr', 'bkd', 'bks',
  'hdm', 'ass', 'std', 'dhn', 'bey', 'mbr', 'toa', 'tes', 'ceh', 'bet', 'fed',
])

export function playNpcMessageImpl(model: HudModelContext, classId: number): void {
  if (!Number.isFinite(classId) || classId < 0) return
  const id = classId & 0xffff
  model.emitCommand({
    type: 'PlayNpcMessage',
    classId: id,
  })
}

export function questMessageImpl(model: HudModelContext, npcId: number, messageId = 0): void {
  if (!Number.isFinite(npcId) || (npcId <= 0 && (npcId >>> 0) !== 0xffffffff)) return
  model.emitCommand({ type: 'QuestMessage', npcId: npcId >>> 0, messageId: messageId >>> 0 })
}

export function npcEntityActionImpl(model: HudModelContext, action: number, npcId: number, complement = 0): void {
  if (!Number.isFinite(npcId) || npcId <= 0) return
  model.emitCommand({
    type: 'NpcEntityAction',
    action: action | 0,
    npcId: npcId >>> 0,
    complement: complement >>> 0,
  })
}

export function handleNpcMenuActionImpl(
  model: HudModelContext,
  actionId: string,
  npcId?: number,
  descriptor?: TownNpcServiceDescriptor,
): void {
  const resolvedNpcId =
    npcId ||
    model.world.npcInteraction.npcId ||
    model.hudManager?.worldPanels?.npcMenu?.npcUnitId ||
    model.hudManager?.worldPanels?.npcMenu?.npcId ||
    model.hudManager?.worldPanels?.activeNpcId ||
    0
  if (model.hudManager && resolvedNpcId > 0) {
    model.hudManager.worldPanels.activeNpcId = resolvedNpcId
  }
  const resolvedDesc: TownNpcServiceDescriptor | undefined =
    descriptor ??
    model.hudManager?.worldPanels?.npcMenu?.descriptor ??
    (resolvedNpcId > 0 ? model.tryNpcDescriptor(resolvedNpcId) : undefined)

  if (actionId === 'talk_quest' || actionId.startsWith('talk_quest:')) {
    const parsedId = actionId.startsWith('talk_quest:')
      ? Number.parseInt(actionId.slice('talk_quest:'.length), 10)
      : Number.NaN
    const npcMessages =
      (resolvedNpcId > 0 ? model.world.getNpcMessages(resolvedNpcId) : undefined) ??
      model.world.npcInteraction.messages
    const firstMsg: number | { readonly stringId?: number | undefined } | undefined = npcMessages?.[0]
    const fallbackId = typeof firstMsg === 'number' ? firstMsg : (firstMsg?.stringId ?? 0)
    const msgId = Number.isFinite(parsedId)
      ? parsedId
      : fallbackId
    model.questMessage(resolvedNpcId, msgId)
    model.requestQuestData()
    return
  }

  switch (actionId) {
    case 'talk': {
      // D2Client.dll 0x6faf9dc0: clicking Talk only builds and displays the Talk submenu
      // (Introduction, Gossip, and active Quest topics); C2S 0x31 is sent when a topic is clicked.
      break
    }
    case 'talk_intro':
    case 'introduction': {
      if (resolvedDesc) {
        model.world.markNpcIntroPlayed(model.world.act, resolvedDesc.hcIdx)
        const npcMessages =
          (resolvedNpcId > 0 ? model.world.getNpcMessages(resolvedNpcId) : undefined) ??
          model.world.npcInteraction.messages
        const introMsg = npcMessages?.find(
          (m) =>
            m.stringId > 0 &&
            isNpcIntroMessageId(m.stringId) &&
            doesNpcOwnIntroStringId113c(resolvedDesc.hcIdx, m.stringId, model.world.act),
        )
        if (introMsg && resolvedNpcId > 0) {
          model.questMessage(resolvedNpcId, introMsg.stringId)
        } else {
          // No S2C 0x27 intro slot (e.g. Warriv on a fresh character): acknowledge the
          // greeting server-side with C2S 0x31 via the canonical intro msgId so D2GS stops
          // re-asserting S2C 0x8A. C2S 0x4D PlayNpcMessage does not clear the `!` flag.
          const introMsgId = resolveNpcIntroMsgIdByTblKey(
            NPC_CANONICAL_INTRO_KEYS[resolvedDesc.npcTxtKey] ?? resolvedDesc.npcTxtKey,
          )
          if (introMsgId !== undefined && resolvedNpcId > 0) {
            model.questMessage(resolvedNpcId, introMsgId)
          } else {
            model.playNpcMessage(resolvedDesc.hcIdx)
          }
        }
      }
      break
    }
    case 'talk_gossip':
    case 'gossip': {
      if (resolvedDesc) {
        model.playNpcMessage(resolvedDesc.hcIdx)
      }
      break
    }
    case 'identify': {
      model.identifyAllAtNpc(resolvedNpcId)
      break
    }
    case 'respec': {
      model.activeMenu = {
        title: model.activeMenu?.title ?? (resolvedDesc?.displayName ?? 'Akara'),
        options: [
          {
            id: 'confirm_respec',
            label: requireTbl('ResetStatSkillPoints', 'CHI'),
            enabled: true,
          },
          {
            id: 'cancel',
            label: requireTbl('lowercasecancel', 'CHI'),
            enabled: true,
          },
        ],
      }
      if (model.hudManager?.worldPanels) {
        const wp = model.hudManager.worldPanels
        if (wp.npcMenu) {
          wp.npcMenu = {
            ...wp.npcMenu,
            submenu: 'respec',
            options: [
              {
                id: 'confirm_respec',
                strIdx: 11168,
                label: requireTbl('ResetStatSkillPoints', wp.lang ?? 'CHI'),
                labelZh: requireTbl('ResetStatSkillPoints', 'CHI'),
                labelEn: requireTbl('ResetStatSkillPoints', 'ENG'),
              },
              {
                id: 'cancel',
                strIdx: 4142,
                label: requireTbl('lowercasecancel', wp.lang ?? 'CHI'),
                labelZh: requireTbl('lowercasecancel', 'CHI'),
                labelEn: requireTbl('lowercasecancel', 'ENG'),
              },
            ],
            hoveredOptionIdx: -1,
          }
        }
      }
      break
    }
    case 'confirm_respec': {
      // D2Client.dll 0x6faf90d0: send C2S 0x30 NpcCancel (0x6faf8150) first, then C2S 0x38 action 0,
      // complement 0. D2Game 0x6fce00c0 routes non-trade/gamble/hire actions by NPC class; Akara (0x94)
      // at 0x6fce0504 checks quest 1 bit 0 and quest 41 bits 0/1 before resetting (0x6fc82340).
      model.cancelNpcSession(resolvedNpcId)
      model.npcEntityAction(0, resolvedNpcId, 0)
      model.activeMenu = null
      if (model.hudManager?.worldPanels) {
        model.hudManager.worldPanels.npcMenu = null
      }
      break
    }
    case 'hire': {
      model.npcEntityAction(3, resolvedNpcId, 0)
      ;(model.world.npcInteraction as MutableNpcInteractionState).window = 'hire'
      ;(model.world.npcInteraction as MutableNpcInteractionState).activeWindow = 'hire'
      if (model.hudManager) {
        model.hudManager.leftPanel = 'hire'
        model.hudManager.worldPanels.activePanel = 'hire'
        model.hudManager.worldPanels.npcMenu = null
      }
      break
    }
    case 'resurrect':
    case 'resurrect_merc': {
      model.resurrectMerc(resolvedNpcId)
      break
    }
    case 'travel_east': {
      const complement =
        resolvedDesc?.hcIdx === 210 || resolvedDesc?.npcTxtKey === 'meshif1' ? 75 : 40
      // D2Client.dll 0x6faf8750/0x6faf8810: send C2S 0x30 NpcCancel BEFORE C2S 0x38 EntityAction (0x6faf8150 -> 0x6faf7b20)
      // so D2Game SCMD_NpcCancel (0x6fced480) can find the NPC in the current room and clear bInteracting.
      model.cancelNpcSession(resolvedNpcId)
      model.npcEntityAction(0, resolvedNpcId, complement)
      if (model.hudManager?.worldPanels) {
        model.hudManager.worldPanels.npcMenu = null
      }
      break
    }
    case 'travel_west': {
      const complement =
        resolvedDesc?.hcIdx === 175 || resolvedDesc?.npcTxtKey === 'warriv2' ? 1 : 40
      // D2Client.dll 0x6faf87b0/0x6faf8870: send C2S 0x30 NpcCancel BEFORE C2S 0x38 EntityAction
      model.cancelNpcSession(resolvedNpcId)
      model.npcEntityAction(0, resolvedNpcId, complement)
      if (model.hudManager?.worldPanels) {
        model.hudManager.worldPanels.npcMenu = null
      }
      break
    }
    case 'travel_harrogath': {
      // D2Client.dll 0x6faf88d0: send C2S 0x30 NpcCancel BEFORE C2S 0x38 EntityAction
      model.cancelNpcSession(resolvedNpcId)
      model.npcEntityAction(0, resolvedNpcId, 109)
      if (model.hudManager?.worldPanels) {
        model.hudManager.worldPanels.npcMenu = null
      }
      break
    }
    case 'imbue':
    case 'add_sockets':
    case 'personalize': {
      model.openArtisanWindow(actionId, resolvedNpcId)
      break
    }
    case 'trade':
    case 'trade_repair': {
      if (model.priceProvider && model.repairAllProvider) {
        model.openNpcTrade(resolvedNpcId)
      } else {
        model.npcEntityAction(1, resolvedNpcId, 0)
      }
      break
    }
    case 'gamble': {
      if (model.priceProvider && model.repairAllProvider) {
        model.openNpcGamble(resolvedNpcId)
      } else {
        model.npcEntityAction(2, resolvedNpcId, 0)
      }
      break
    }
    case 'cancel': {
      if (resolvedNpcId > 0) model.closeNpc(resolvedNpcId)
      break
    }
  }
}

export function buyFromNpcImpl(
  model: HudModelContext,
  p: { npcId: number; itemId: number; itemMode: number; gamble: boolean; shiftFill: boolean; cost: number },
): void {
  model.emitCommand({ type: 'NpcBuy', ...p })
}

export function sellToNpcImpl(
  model: HudModelContext,
  p: { npcId: number; itemId: number; itemMode: number; cost: number },
): void {
  model.emitCommand({ type: 'NpcSell', ...p })
}

export function repairItemAtNpcImpl(
  model: HudModelContext,
  p: { npcId: number; itemId: number; itemMode: number; durability: number },
): void {
  model.emitCommand({ type: 'NpcRepairItem', ...p })
}

export function repairAllAtNpcImpl(model: HudModelContext, npcId: number): void {
  model.emitCommand({ type: 'NpcRepairAll', npcId })
}

export function identifyAllAtNpcImpl(model: HudModelContext, npcId: number): void {
  model.emitCommand({ type: 'NpcIdentifyAll', npcId })
}

export function openNpcTradeImpl(model: HudModelContext, npcId: number): void {
  model.requireVendorPrice()
  model.requireVendorRepairAll()
  // D2Client.dll 0x6FAF6150 & 0x6FAF8C80 (D2CLIENT_OpenNPCStore):
  // when the world is populated and the monster NPC unit is absent (unloaded via 0x0A / 0x08 RoomHide),
  // abort store opening and cancel stale session state cleanly (#2009).
  const worldHasUnits =
    model.world.selfId !== 0 || model.world.areaId !== 0 || model.world.units.size > 0
  if (worldHasUnits && !model.world.getUnit('monster', npcId)) {
    model.cancelNpcSession(npcId)
    return
  }
  model.emitCommand({ type: 'NpcOpenTrade', npcId })
  model.syncFromWorld()
}

export function openNpcGambleImpl(model: HudModelContext, npcId: number): void {
  const worldHasUnits =
    model.world.selfId !== 0 || model.world.areaId !== 0 || model.world.units.size > 0
  if (worldHasUnits && !model.world.getUnit('monster', npcId)) {
    model.cancelNpcSession(npcId)
    return
  }
  const npcClass = model.npcClassOf(npcId)
  if (!GAMBLE_NPC_CLASS_IDS.has(npcClass)) throw new Error(`HudModel.openNpcGamble: NPC class ${npcClass} does not gamble`)
  model.requireVendorPrice()
  model.requireVendorRepairAll()
  model.emitCommand({ type: 'NpcOpenGamble', npcId })
  model.syncFromWorld()
}

export function closeNpcImpl(model: HudModelContext, npcId: number): void {
  model.pendingArtisanConfirmNpcId = null
  const cmd: ClientCommand = { type: 'NpcCancel', target: { unitType: UNIT_TYPE_MONSTER, id: npcId } }
  model.world.noteOutgoingCommand(cmd)
  model.emitCommand(cmd)
  model.syncFromWorld()
}

export function cancelNpcSessionImpl(model: HudModelContext, npcId?: number): void {
  const hud = model.hudManager
  const wp = hud?.worldPanels as HudWorldPanelsCompat | undefined
  const npcInt = model.world.npcInteraction
  const targetNpcId =
    npcId ??
    (npcInt?.unitType !== 2 ? npcInt?.npcId : null) ??
    wp?.npcMenu?.npcUnitId ??
    wp?.npcMenu?.npcId ??
    (typeof wp?.npcSpeech?.npcId === 'number' && wp.npcSpeech.npcId > 0
      ? wp.npcSpeech.npcId
      : null) ??
    (hud?.leftPanel === 'vendor' ? wp?.vendorNpcId : null) ??
    wp?.activeNpcId ??
    0
  const closingPanel = hud?.leftPanel ?? 'none'
  const wasArtisanPanel =
    closingPanel === 'imbue' ||
    closingPanel === 'add_sockets' ||
    closingPanel === 'personalize'
  const hadSpeechToClose = Boolean(
    wp?.npcSpeech && (targetNpcId === 0 || wp.npcSpeech.npcId === targetNpcId),
  )
  let returnedSlotItem: UiInventoryItem | null = null
  if (hud && wasArtisanPanel && wp?.questRewardItem) {
    if (!hud.inventory.cursorItem) {
      returnedSlotItem = wp.questRewardItem
      hud.inventory.cursorItem = wp.questRewardItem
    } else {
      hud.inventory.autoPlaceInGrid(wp.questRewardItem)
    }
    wp.questRewardItem = null
    wp.hoveredQuestRewardItem = null
  }
  if (targetNpcId > 0) {
    model.closeNpc(targetNpcId)
  }
  if (
    returnedSlotItem &&
    hud &&
    !hud.inventory.cursorItem &&
    !model.world.containers?.cursor
  ) {
    hud.inventory.cursorItem = returnedSlotItem
    model.lastSyncedCursorItemRef = returnedSlotItem
  }
  if (hud) {
    if (wp?.npcMenu) {
      wp.npcMenu = null
    }
    if (
      hadSpeechToClose ||
      (wp?.npcSpeech && (targetNpcId === 0 || wp.npcSpeech.npcId === targetNpcId))
    ) {
      if (wp) wp.npcSpeech = null
      wp?.onCloseNpcSpeech?.()
    }
    if (wp && (targetNpcId === 0 || wp.activeNpcId === targetNpcId)) {
      wp.activeNpcId = null
    }
    const keepInvOpenForCursor = wasArtisanPanel && Boolean(hud.inventory?.cursorItem)
    if (hud.leftPanel === 'vendor') {
      wp?.clearVendorShop?.()
      hud.hideLeftPanelFromWorld?.('vendor')
    } else if (
      hud.leftPanel === 'hire' ||
      hud.leftPanel === 'imbue' ||
      hud.leftPanel === 'add_sockets' ||
      hud.leftPanel === 'personalize'
    ) {
      hud.leftPanel = 'none'
      if (wp) wp.activePanel = 'none'
      if (hud.rightPanel === 'inv' && !keepInvOpenForCursor) {
        hud.rightPanel = 'none'
        if (hud.inventory) hud.inventory.visible = false
      }
      hud.syncPublishedState?.()
    } else if (keepInvOpenForCursor) {
      hud.rightPanel = 'inv'
      if (hud.inventory) hud.inventory.visible = true
      hud.syncPublishedState?.()
    }
  }
}

function isNpcShopTxBlocked0x6FAF7AB0(model: HudModelContext): boolean {
  const pending = model.world?.npcShopPendingTx
  if (pending?.awaitingRemoval) return true
  const cooldownUntil = model.world?.npcShopCooldownUntilMs ?? 0
  if (cooldownUntil > 0) {
    const now = typeof model.now === 'function' ? model.now() : Date.now()
    if (now < cooldownUntil) return true
  }
  return false
}

export function vendorBuyImpl(model: HudModelContext, itemId: number, shiftFill: boolean): boolean
export function vendorBuyImpl(model: Partial<HudModelContext>, itemId: number, shiftFill: boolean): boolean
export function vendorBuyImpl(modelInput: Partial<HudModelContext>, itemId: number, shiftFill: boolean): boolean {
  const model = modelInput as HudModelContext
  const store = model.requireOpenStore('vendorBuy')
  // D2Client.dll 0x6FAF7AB0: enforce pending-tx lock ([0x6FBC978E]) and cooldown deadline ([0x6FBC974F]).
  if (isNpcShopTxBlocked0x6FAF7AB0(model)) return false
  const item = model.world.containers.shop.get(itemId)
  if (!item) throw new Error(`HudModel.vendorBuy: shop item #${itemId} not in the store`)
  const cost = model.requireVendorPrice()(item, store.gamble ? 2 : 0, store.ctx)
  // D2Client.dll 0x6faf6f5c..0x6faf6f6f: `g_bIsRepairAll` (`[0x6fbcbc90]`) is 0 for buy (`0x32`),
  // so `je 0x6faf6fac` bypasses the 2000 ms `[0x6fbd3484]` Repair-All throttle (#1304).
  // D2Client.dll 0x6faf709c..0x6faf70a1: the 0x32 buy request stores the store item's dropsound (0x6fb31e40)
  // in [0x6fbc9753]; the S2C 0x2A result-0 reply plays it and clears it (0x6fafb694..0x6fafb6ae) (#991).
  model.pendingVendorBuySoundId = resolveItemDropSoundId113c(item)
  model.buyFromNpc({
    npcId: store.npcId,
    itemId,
    itemMode: 0,
    gamble: store.gamble,
    shiftFill: store.gamble ? false : shiftFill,
    cost,
  })
  return true
}

export function vendorSellImpl(model: HudModelContext, itemId: number): boolean {
  const store = model.requireOpenStore('vendorSell')
  // D2Client.dll 0x6FAF7AB0: enforce pending-tx lock ([0x6FBC978E]) and cooldown deadline ([0x6FBC974F]).
  if (isNpcShopTxBlocked0x6FAF7AB0(model)) return false
  const item = model.requirePlayerItem(itemId, 'vendorSell')
  const code = (item.code ?? '').trim().toLowerCase()
  if (item.isEar || QUEST_ITEM_CODES.has(code)) return false
  const cost = model.requireVendorPrice()(item, 1, store.ctx)
  if (cost <= 0) return false
  // D2Client.dll 0x6faf6f5c..0x6faf6f6f (`[0x6fbcbc90] == 0` -> `je 0x6faf6fac`) and 0x6fb46d5f
  // (cursor sell -> `0x33` directly): sell (`0x33`) bypasses the 2000 ms Repair-All throttle (#1304).
  const itemMode = model.playerItemMode(item)
  model.sellToNpc({ npcId: store.npcId, itemId, itemMode, cost })
  return true
}

/** Sounds.txt 15 `cursor_repair_item` (cursor\repair.wav). */
export const NPC_REPAIR_SOUND_ID = 15

export function vendorRepairItemImpl(model: HudModelContext, itemId: number): boolean
export function vendorRepairItemImpl(model: Partial<HudModelContext>, itemId: number): boolean
export function vendorRepairItemImpl(modelInput: Partial<HudModelContext>, itemId: number): boolean {
  const model = modelInput as HudModelContext
  const store = model.requireOpenStore('vendorRepairItem')
  const item = model.requirePlayerItem(itemId, 'vendorRepairItem')
  const isEth =
    Boolean(item.ethereal) ||
    ((item.rawFlags ?? 0) & 0x400000) !== 0 ||
    (typeof item.flags === 'number' && (item.flags & 0x400000) !== 0) ||
    hasLegacyEtherealFlag(item)
  if (isEth) return false
  const curDur = item.curDurability ?? item.durability ?? 0
  const maxDur = item.maxDurability ?? 0
  if (maxDur <= 0 || curDur >= maxDur) return false
  // D2Client.dll 0x6faf6f36..0x6faf6f48: trade mode 3 (repair) plays cursor_repair_item (#991),
  // and at 0x6faf6f5c..0x6faf6f6f `g_bIsRepairAll` (`[0x6fbcbc90]`) is 0 for single-item repair,
  // so `je 0x6faf6fac` bypasses the 2000 ms Repair-All throttle (#1304).
  model.uiSound?.(NPC_REPAIR_SOUND_ID)
  const isCursor = model.world.containers.cursor?.id === itemId
  const itemMode = isCursor ? 4 : 0
  model.repairItemAtNpc({ npcId: store.npcId, itemId, itemMode, durability: curDur })
  return true
}

export function vendorRepairAllImpl(model: HudModelContext): boolean
export function vendorRepairAllImpl(model: Partial<HudModelContext>): boolean
export function vendorRepairAllImpl(modelInput: Partial<HudModelContext>): boolean {
  const model = modelInput as HudModelContext
  const store = model.requireOpenStore('vendorRepairAll')
  // D2Client.dll 0x6faf6f36..0x6faf6f48: trade mode 3 plays cursor_repair_item before the
  // 2000 ms Repair-All throttle (`0x6fbcbc90 != 0` -> `0x6faf6f71..0x6faf6fa5`, `0x7d0` ms on `[0x6fbd3484]`).
  model.uiSound?.(NPC_REPAIR_SOUND_ID)
  if (model.isThrottled('repair')) return false
  model.repairAllAtNpc(store.npcId)
  return true
}
