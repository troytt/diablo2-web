/**
 * NPC interaction menu, store/stash panel, speech chaining, and vendor item price synchronization.
 */

import {
  CANONICAL_NPC_MSG_ID_TO_TBL_KEY,
  isNpcIntroMessageId,
  resolveNpcIntroMsgIdByTblKey,
  resolveQuestTitleKeyForMsgId,
} from '../../../common/data/canonical-npc-dialog-table.ts'
import {
  doesNpcOwnIntroStringId113c,
  isForeignNpcTalkStringId113c,
  resolveNpcIntroStringId113c,
  resolveNpcIntroTblKey113c,
} from '../../../common/audio/npc-speech-113c.ts'
import { resolveHirelingName } from '../../../common/units/hireling-table.ts'
import { NPC_CANONICAL_INTRO_KEYS, resolveNpcDialogueTblText } from '../../../common/units/npc-table.ts'
import type { TownNpcServiceDescriptor } from '../../../common/units/npc-table.ts'
import type { ItemData } from '../../../netproto/index.ts'
import { lookupTbl, requireTbl } from '../../i18n/lang.ts'
import { CAIN_NPC_CLASS_IDS_113C, NON_MENU_NPC_CLASS_IDS_113C } from '../../world/client-world.ts'
import type { HudManager } from '../../ui/hud-manager.ts'
import type { UiInventoryItem } from '../../ui/inventory.ts'
import { computeNpcMenuAnchor } from '../../../common/ui/npc-panel-constants.ts'
import {
  VIEWPORT_800x600,
  computePanelCameraShift,
  panelDockWidth,
  subTileToScreen,
} from '../../view/viewport-profile.ts'
import { NPC_SELL_SOUND_ID, npcTransactionMessageKey } from '../actions/actions-shared.ts'
import { BODY_LOC_TO_EQUIP_SLOT } from '../../world/hud-skill-bonuses.ts'
import type { VendorPriceContext, VendorPriceFn } from '../vendor-price.ts'
import { itemNeedsRepairFromWorld113c } from '../transaction-cost-input.ts'
import type { HudClientWorldCompat, HudModelContext, HudSelfCompat } from '../hud-model-context.ts'
import { readHudLangCompat } from './sync-shared.ts'
import type { MutableNpcMenuContext } from './sync-shared.ts'

export function resolveNpcScreenPositionImpl(
  model: HudModelContext,
  npcId: number,
  hud: HudManager | null = model.hudManager,
): { x: number; y: number } | null {
  const npcUnit = model.world.getUnit('monster', npcId)
  if (!npcUnit || (npcUnit.x === 0 && npcUnit.y === 0)) {
    return null
  }
  const npcPred = model.predictor
  const npX = npcPred ? (typeof npcPred.x === 'number' ? npcPred.x : npcPred.getSnapshot().x) : 0
  const npY = npcPred ? (typeof npcPred.x === 'number' ? npcPred.y : npcPred.getSnapshot().y) : 0
  const selfUnit =
    model.world.selfId !== 0 ? model.world.getUnit('player', model.world.selfId) : undefined
  const camSubX =
    npX !== 0 || npY !== 0
      ? npX
      : model.world.self.x !== 0 || model.world.self.y !== 0
        ? model.world.self.x
        : (selfUnit?.x ?? 0)
  const camSubY =
    npX !== 0 || npY !== 0
      ? npY
      : model.world.self.x !== 0 || model.world.self.y !== 0
        ? model.world.self.y
        : (selfUnit?.y ?? 0)
  if (camSubX === 0 && camSubY === 0) {
    return null
  }
  const profile = hud?.viewportProfile ?? VIEWPORT_800x600
  const tradeState = hud?.trade ?? hud?.worldPanels?.trade
  const isPendingTradeOnly =
    hud?.leftPanel === 'trade' &&
    !tradeState?.active &&
    (tradeState?.pendingModal === 'wait' || tradeState?.pendingModal === 'request')
  const leftOpen = hud ? hud.leftPanel !== 'none' && !isPendingTradeOnly : false
  const rightOpen = hud ? hud.rightPanel !== 'none' : false
  const panelShiftX = computePanelCameraShift(leftOpen, rightOpen, panelDockWidth(profile))
  return subTileToScreen(npcUnit.x, npcUnit.y, camSubX, camSubY, profile, panelShiftX)
}

/**
 * `D2Client.dll 0x6FAF5FF0` + `0x6FBA42F4` (count `[0x6FBA4304] = 2`):
 * 2-entry chained auto-play NPC speech follow-up table:
 * - `123` (`0x7B`, `A1Q4QuestSuccessfulCain`) -> `126` (`0x7E`, `A1Q4TragedyOfTristramCain`)
 * - `125` (`0x7D`, `A1Q4RescuedByRoguesCain`) -> `126` (`0x7E`, `A1Q4TragedyOfTristramCain`)
 */
export const CHAINED_AUTO_NPC_SPEECH_113C: Readonly<Record<number, number>> = {
  123: 126,
  125: 126,
}

export function resolveChainedNpcSpeechId113c(prevStringId: number): number | null {
  return CHAINED_AUTO_NPC_SPEECH_113C[prevStringId] ?? null
}

/**
 * `D2Client.dll 0x6FB2D389..0x6FB2D3B1`: exact 5 standalone object scroll stringIds that set
 * `[0x6FBC3AF0] = 1` so closing sends 9-byte `C2S 0x31 [0x31, 0xFFFFFFFF, stringId]` (`0x6FB2CF6B`).
 */
export const STANDALONE_SPEECH_CLOSE_ACK_IDS_113C: ReadonlySet<number> = new Set([
  0x7f, // 127 A1Q5InitQuestTome (Moldy Tome)
  0x18c, // 396 A2Q4SuccessfulNarrator (Horazon's Journal)
  0x4e22, // 20002 AncientsAct5IntroGossip1
  0x4ea3, // 20131 A5Q3FoundAnyaAnya
  0x4ec9, // 20169 A5Q6InitAncients
])

function isAutoQuestMessage(
  act: number,
  m: { readonly menu: number; readonly stringId: number },
  desc?: TownNpcServiceDescriptor,
): boolean {
  return (
    m.menu === 0 &&
    m.stringId > 0 &&
    (desc === undefined || !isForeignNpcTalkStringId113c(desc.hcIdx, m.stringId, act)) &&
    !isNpcIntroMessageId(m.stringId) &&
    resolveQuestTitleKeyForMsgId(m.stringId) !== undefined
  )
}

function isAutoIntroMessage(
  act: number,
  m: { readonly menu: number; readonly stringId: number },
  desc?: TownNpcServiceDescriptor,
): boolean {
  return (
    m.menu === 0 &&
    m.stringId > 0 &&
    isNpcIntroMessageId(m.stringId) &&
    (desc === undefined || doesNpcOwnIntroStringId113c(desc.hcIdx, m.stringId, act))
  )
}

function hasMenu01SpeechMessage(
  msgs: readonly { readonly menu: number; readonly stringId: number }[] | undefined,
): boolean {
  if (!msgs) return false
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i]
    if (m && (m.menu === 0 || m.menu === 1) && m.stringId > 0) return true
  }
  return false
}

function makeChainSpeechClose(
  model: HudModelContext,
  wp: HudManager['worldPanels'],
  npcUnitId: number,
  desc: TownNpcServiceDescriptor,
  finishedStringId: number,
): () => void {
  return () => {
    if (model.world.npcInteraction.npcId === npcUnitId) {
      playNextAutoNpcSpeech(model, wp, npcUnitId, desc, finishedStringId)
    }
  }
}

function playNextAutoNpcSpeech(
  model: HudModelContext,
  wp: HudManager['worldPanels'],
  npcUnitId: number,
  desc: TownNpcServiceDescriptor,
  prevStringId?: number,
): void {
  // D2Client.dll 0x6FAF5FF0 -> 0x6FBA42F4: check 2-entry chained follow-up table
  // (`123 -> 126`, `125 -> 126`) BEFORE scanning S2C 0x27 menu===0 entries.
  if (prevStringId !== undefined) {
    const chainedId = resolveChainedNpcSpeechId113c(prevStringId)
    if (chainedId !== null && !model.playedAutoQuestStringIds.has(chainedId)) {
      wp.activeNpcId = npcUnitId
      model.playedAutoQuestStringIds.add(chainedId)
      model.questMessage(npcUnitId, chainedId)
      model.requestQuestData()
      wp.openNpcSpeech(desc, undefined, 'quest', chainedId, makeChainSpeechClose(model, wp, npcUnitId, desc, chainedId))
      return
    }
  }
  const act = model.world.act
  const currentMsgs = model.world.getNpcMessages(npcUnitId) ?? model.world.npcInteraction.messages
  const introPlayed = model.world.hasNpcIntroPlayed(act, desc.hcIdx)
  let nextMsg: { readonly menu: number; readonly stringId: number } | undefined
  let nextQuestMsg: { readonly menu: number; readonly stringId: number } | undefined
  if (currentMsgs) {
    for (let i = 0; i < currentMsgs.length; i++) {
      const m = currentMsgs[i]!
      if (model.playedAutoQuestStringIds.has(m.stringId)) continue
      if (!introPlayed && nextMsg === undefined && isAutoIntroMessage(act, m, desc)) {
        nextMsg = m
        break
      }
      if (nextQuestMsg === undefined && isAutoQuestMessage(act, m, desc)) {
        nextQuestMsg = m
        if (introPlayed) break
      }
    }
  }
  if (nextMsg) {
    wp.activeNpcId = npcUnitId
    const stringId = nextMsg.stringId
    model.playedAutoQuestStringIds.add(stringId)
    model.world.markNpcIntroPlayed(act, desc.hcIdx)
    model.questMessage(npcUnitId, stringId)
    const introText = resolveNpcDialogueTblText(desc, {
      topic: 'quest',
      questStringId: stringId,
      lang: wp.lang,
    })
    wp.openNpcSpeech(desc, introText, 'intro', stringId, makeChainSpeechClose(model, wp, npcUnitId, desc, stringId))
    return
  }
  if (nextQuestMsg) {
    wp.activeNpcId = npcUnitId
    const stringId = nextQuestMsg.stringId
    model.playedAutoQuestStringIds.add(stringId)
    model.questMessage(npcUnitId, stringId)
    model.requestQuestData()
    wp.openNpcSpeech(desc, undefined, 'quest', stringId, makeChainSpeechClose(model, wp, npcUnitId, desc, stringId))
  }
}

function decorateSingleVendorItem(
  ui: UiInventoryItem,
  raw: ItemData,
  price: VendorPriceFn,
  ctx: VendorPriceContext,
  canRepair: boolean,
): UiInventoryItem {
  const sellCost = price(raw, 1, ctx)
  // D2Client.dll 0x6FAF635C..0x6FAF63EA (repair cursor mode at a repairing NPC): an unidentified
  // item gets TBL 0x0FB6 in red instead of a price (0x6FAF6365..0x6FAF6395); otherwise the repair
  // price (type 3, label 0x0D02) is shown only when 0x6FAF5B40 says the item needs repair.
  const repairUnidentified = canRepair && raw.identified === false
  const needsRepair = canRepair && !repairUnidentified && itemNeedsRepairFromWorld113c(ctx.world, raw)
  return {
    ...ui,
    sellCost,
    sellPrice: sellCost,
    ...(needsRepair ? { repairCost: price(raw, 3, ctx) } : {}),
    ...(repairUnidentified ? { repairUnidentified: true } : {}),
  }
}

export function syncNpcInteractionImpl(model: HudModelContext, hud: HudManager): void {
  // D2Client.dll 0x6FAF6E00: initialize per-game randomized gossip rotation once per game seed.
  if (model.world.mapSeed !== 0) {
    hud.worldPanels.ensureNpcGossipRotationForGame?.(model.world.mapSeed, model.world.selfId ?? 0)
  }
  const pendingGambleIds = model.world.consumePendingGambleIdentifyItems()
  for (let i = 0; i < pendingGambleIds.length; i++) {
    model.emitCommand({ type: 'NpcIdentifyGamble', itemId: pendingGambleIds[i]! >>> 0 })
  }
  const npc = model.world.npcInteraction
  const prev = model.prevNpc
  model.prevNpc = npc
  const wp = hud.worldPanels

  if (
    model.playedAutoQuestStringIds.size > 0 &&
    (npc.npcId !== prev.npcId || npc.npcId === null || (!wp.npcMenu && !wp.npcSpeech))
  ) {
    model.playedAutoQuestStringIds.clear()
  }

  // Wait popup of the item-accept window follows [0x6FBBB214] == 3 (D2Client.dll 0x6FB4F8D4; cleared by
  // S2C 0x58 actions 1 / 4 / 5 / 6 / 7 through 0x6FB5027B and 0x6FB4F9E0).
  wp.itemAcceptWaiting = model.world.itemAcceptState === 3
  const activeWin = npc.activeWindow ?? npc.window
  if (activeWin === 'none') {
    if ((hud.leftPanel as string) === 'hire') hud.leftPanel = 'none'
    if (wp.activePanel === 'hire') wp.activePanel = 'none'
  }
  const txn = model.world.lastNpcTransaction
  const shopRefreshSeq = model.world.npcShopRefreshSeq ?? 0
  if (
    npc.npcId === null &&
    prev.npcId === null &&
    !wp.npcMenu &&
    !wp.npcSpeech &&
    activeWin === 'none' &&
    npc.window === 'none' &&
    prev.window === 'none' &&
    (prev.activeWindow === undefined || prev.activeWindow === 'none') &&
    !npc.stashOpen &&
    !prev.stashOpen &&
    !npc.cubeOpen &&
    !prev.cubeOpen &&
    (!txn || txn.seq === model.handledNpcTransactionSeq) &&
    shopRefreshSeq === model.handledNpcShopRefreshSeq
  ) {
    return
  }

  const npcMessages =
    (npc.npcId !== null ? model.world.getNpcMessages(npc.npcId) : undefined) ?? npc.messages
  const isHireOpen = ((hud.leftPanel as string) === 'hire' || wp.activePanel === 'hire') && activeWin === 'hire'
  const isArtisanOpenOrPending =
    hud.leftPanel === 'imbue' ||
    hud.leftPanel === 'add_sockets' ||
    hud.leftPanel === 'personalize' ||
    hud.leftPanel === 'orifice' ||
    model.pendingArtisanConfirmNpcId !== null ||
    model.world.awaitingArtisanConfirmNpcId != null

  // a. NpcInit noted without a window: open the NPC menu for service NPCs (npc-table descriptors).
  let speechRefused = false
  if (
    npc.npcId !== null &&
    activeWin === 'none' &&
    !isHireOpen &&
    !isArtisanOpenOrPending &&
    (npc.npcId !== prev.npcId || !wp.npcMenu || wp.npcMenu.npcId === npc.npcId)
  ) {
    const desc = model.tryNpcDescriptor(npc.npcId)
    const npcScreen = model.resolveNpcScreenPosition(npc.npcId, hud)
    // D2Client.dll 0x6FAF5C50 (IsNonMenuNpc): never open a stone menu for the 13 non-menu NPCs.
    if (desc && npcScreen && !NON_MENU_NPC_CLASS_IDS_113C.has(desc.hcIdx)) {
      const anchor = computeNpcMenuAnchor(npcScreen.x, npcScreen.y)
      // D2Client.dll 0x6fafa603..0x6fafa6a2: NPC Resurrect is gated only by the 0x9B dead-hireling record.
      const hasDeadMercenary = model.world.hasDeadMercenary
      const deadMercenaryReviveCost = model.world.deadMercReviveCost
      const unidentifiedItemCount = model.getUnidentifiedItemCount()
      const deadMercLang = (hud.lang === 'ENG' || readHudLangCompat(hud).language === 'en') ? 'ENG' : 'CHI'
      const deadMercenaryName =
        deadMercLang === 'ENG'
          ? (model.world.merc?.name ??
              (model.world.merc?.nameId !== undefined
                ? resolveHirelingName(model.world.merc?.classId ?? 0, model.world.merc.nameId, 'ENG')
                : ''))
          : (model.world.merc?.nameZh ??
              (model.world.merc?.nameId !== undefined
                ? resolveHirelingName(model.world.merc?.classId ?? 0, model.world.merc.nameId, 'CHI')
                : ''))
      const playerLevel = Math.max(1, model.world.self.level ?? model.world.self.stats?.get?.(12) ?? 1)
      const hasUnid = model.hasUnidentifiedItems()
      const introPlayed = model.world.hasNpcIntroPlayed(model.world.act, desc.hcIdx)
      const hasWelcomeBackPending = Boolean(model.world._npcWelcomeBackFlags?.has?.(desc.hcIdx))
      const hasWelcomeBackThisGame =
        hasWelcomeBackPending || Boolean(model.world._npcWelcomeBackConsumedIds?.has?.(desc.hcIdx))
      const hasAutoNpcMsg =
        npcMessages?.some(
          (m) =>
            m &&
            m.menu === 0 &&
            m.stringId > 0 &&
            !isForeignNpcTalkStringId113c(desc.hcIdx, m.stringId, model.world.act) &&
            ((isNpcIntroMessageId(m.stringId) &&
              doesNpcOwnIntroStringId113c(desc.hcIdx, m.stringId, model.world.act) &&
              !introPlayed) ||
              (!isNpcIntroMessageId(m.stringId) &&
                resolveQuestTitleKeyForMsgId(m.stringId) !== undefined)) &&
            !model.playedAutoQuestStringIds.has(m.stringId),
        ) === true
      // D2Client.dll 0x6FAF5DD0 / 0x6FAFA805: when S2C 0x91 flagged welcome-back (+0x12) without a
      // menu===0 auto-speech, do NOT suppress the mode=2 ("Welcome back!") return greeting.
      const willAutoPopSpeech =
        hasAutoNpcMsg ||
        (!introPlayed && !hasWelcomeBackThisGame) ||
        Boolean((model.world as HudClientWorldCompat).npcInitWantsInteract)
      const menuCtx: MutableNpcMenuContext = {
        unidentifiedItemCount,
        hasUnidentifiedItems: hasUnid,
        hasMerc: Boolean(model.world.merc && !model.world.merc.isDead),
        hasDeadMercenary,
        deadMercenaryReviveCost,
        deadMercenaryName,
        playerLevel,
        playerClass: model.world.self.charClass ?? (model.world.self as HudSelfCompat).classId ?? undefined,
        act: model.world.act,
        suppressGreeting: willAutoPopSpeech,
        questFlags: model.world.quests,
        questMessages: npcMessages,
        introPlayed,
        canGoToAct: (act: number) => model.world.canGoToAct(act),
        expansion: model.world.expansion,
        difficulty: model.world.difficulty,
        respecAvailable:
          (model.world as HudClientWorldCompat).respecAvailable ??
          (((model.world.quests[1] ?? 0) & 1) !== 0 &&
            ((model.world.quests[41] ?? 0) & 1) === 0 &&
            (((model.world.quests[41] ?? 0) & 2) !== 0 || model.world.difficulty === 2)),
      }
      if (wp.npcMenu && wp.npcMenu.npcId === npc.npcId && npc.npcId === prev.npcId) {
        wp.npcMenu.x = anchor.x
        wp.npcMenu.y = anchor.y
        wp.npcMenu.questMessages = npcMessages ? [...npcMessages] : []
        wp.npcMenu.context = menuCtx
        if (typeof wp.buildNpcMenuOptions === 'function') {
          const nextPrimaryOptions = wp.buildNpcMenuOptions(desc, menuCtx)
          wp.npcMenu.primaryOptions = nextPrimaryOptions
          if (!wp.npcMenu.talking && wp.npcMenu.submenu !== 'respec') {
            // The Akara respec confirm submenu (D2Client.dll 0x6faf9c80) owns its options until confirm/cancel.
            const nextOptions =
              wp.npcMenu.submenu === 'talk' && typeof wp.buildNpcTalkSubmenuOptions === 'function'
                ? wp.buildNpcTalkSubmenuOptions(desc, menuCtx)
                : nextPrimaryOptions
            wp.npcMenu.options = nextOptions
            if ((wp.npcMenu.hoveredOptionIdx ?? -1) >= nextOptions.length) {
              wp.npcMenu.hoveredOptionIdx = Math.max(-1, nextOptions.length - 1)
            }
          }
        }
      } else if (wp.npcSpeech != null && !wp.npcMenu) {
        // D2Client.dll 0x6FAFA6DE -> 0x6FAFA7B2: refuse opening a new NPC menu while speech is active.
        // Emit 9-byte C2S 0x30 (NpcCancel) once (and clear pending npcInteraction via noteOutgoingCommand),
        // and never fall through to openNpcMenu on subsequent syncs while speech remains active.
        speechRefused = true
        if (npc.npcId !== prev.npcId) {
          const cancelCmd = {
            type: 'NpcCancel' as const,
            target: { unitType: 1 as const, id: npc.npcId >>> 0 },
            npcId: npc.npcId >>> 0,
          }
          model.world.noteOutgoingCommand?.(cancelCmd)
          model.emitCommand(cancelCmd)
        }
      } else {
        // D2Client.dll 0x6FAFA805..0x6FAFA872: consume welcome-back flag (+0x12, set by S2C 0x91 at
        // 0x6FAF5E10), promoting greeting mode edi = 2; then consume greeting-pending (+0x15, starts 1)
        // and emit 3-byte C2S 0x4D (PlayNpcMessage) whenever edi == 2 and +0x15 was 1.
        const hasWelcomeBack = Boolean(model.world._npcWelcomeBackFlags?.has?.(desc.hcIdx))
        if (hasWelcomeBack) {
          model.world._npcWelcomeBackFlags.delete(desc.hcIdx)
          model.world._npcWelcomeBackConsumedIds?.add?.(desc.hcIdx)
          ;(menuCtx as { returnGreeting?: boolean }).returnGreeting = true
        }
        const greetingPending = !model.world._npcGreetingConsumedIds?.has?.(desc.hcIdx)
        if (greetingPending) {
          model.world._npcGreetingConsumedIds?.add?.(desc.hcIdx)
          if (hasWelcomeBack) {
            model.emitCommand({
              type: 'PlayNpcMessage',
              classId: desc.hcIdx & 0xffff,
            })
          }
        }
        wp.openNpcMenu(desc, anchor.x, anchor.y, npc.npcId, menuCtx)
      }
    }
  }

  // D2Client.dll 0x6fafba20 -> 0x6faf5ff0 / 0x6fafb230:
  // Auto-pop speech on menu === 0 from S2C 0x27 and dispatch C2S 0x31 (+ 0x40 for quest topics).
  if (
    !speechRefused &&
    npc.npcId !== null &&
    activeWin === 'none' &&
    !isHireOpen &&
    !isArtisanOpenOrPending &&
    wp.npcSpeech === null
  ) {
    const desc = model.tryNpcDescriptor(npc.npcId)
    const act = model.world.act
    const introPlayed = desc
      ? model.world.hasNpcIntroPlayed(act, desc.hcIdx)
      : true
    let hasPendingAutoNpcMessage = false
    if (npcMessages) {
      for (let i = 0; i < npcMessages.length; i++) {
        const m = npcMessages[i]!
        if (
          ((isAutoIntroMessage(act, m, desc) && !introPlayed) || isAutoQuestMessage(act, m, desc)) &&
          !model.playedAutoQuestStringIds.has(m.stringId)
        ) {
          hasPendingAutoNpcMessage = true
          break
        }
      }
    }
    const npcUnitForNonMenu = (npc.unitType ?? 1) === 1 ? model.world.getUnit('monster', npc.npcId) : undefined
    const isNonMenuNpc = Boolean(
      npcUnitForNonMenu && NON_MENU_NPC_CLASS_IDS_113C.has(npcUnitForNonMenu.classId),
    )
    if (desc && hasPendingAutoNpcMessage) {
      playNextAutoNpcSpeech(model, wp, npc.npcId, desc)
    } else if (isNonMenuNpc) {
      // D2Client.dll 0x6FAFBBC7 -> 0x6FAF5C50 (IsNonMenuNpc) -> 0x6FAFBBEC (0x6FAF7B20):
      // Auto-cancel non-menu NPCs (13 exact IDs in 0x6FAF5C50) via C2S 0x30 when no menu 0/1 speech exists.
      if (!hasMenu01SpeechMessage(npcMessages)) {
        model.cancelNpcSession(npc.npcId)
      }
    } else if (
      desc &&
      !hasPendingAutoNpcMessage &&
      (model.world.consumeNpcInitWantsInteract() ||
        (!introPlayed &&
          !model.world._npcWelcomeBackFlags?.has?.(desc.hcIdx) &&
          !model.world._npcWelcomeBackConsumedIds?.has?.(desc.hcIdx)))
    ) {
      const playerClass = model.world.self.charClass ?? (model.world.self as HudSelfCompat).classId ?? undefined
      const classIntroStrId = resolveNpcIntroStringId113c(desc.hcIdx, model.world.act, playerClass)
      const introTblKey =
        resolveNpcIntroTblKey113c(desc.hcIdx, model.world.act, playerClass, desc.npcTxtKey) ??
        NPC_CANONICAL_INTRO_KEYS[desc.npcTxtKey] ??
        desc.npcTxtKey
      const introText =
        resolveNpcDialogueTblText(introTblKey, { lang: wp.lang }) ??
        resolveNpcDialogueTblText(desc, { topic: 'intro', lang: wp.lang })
      const c2sIntroMsgId = resolveNpcIntroMsgIdByTblKey(
        NPC_CANONICAL_INTRO_KEYS[desc.npcTxtKey] ?? desc.npcTxtKey,
      )
      const speechIntroMsgId =
        classIntroStrId !== undefined && classIntroStrId > 0 ? classIntroStrId : c2sIntroMsgId
      model.world.markNpcIntroPlayed(model.world.act, desc.hcIdx)
      if (c2sIntroMsgId !== undefined) {
        model.questMessage(npc.npcId, c2sIntroMsgId)
      }
      wp.activeNpcId = npc.npcId
      wp.openNpcSpeech(desc, introText, 'intro', speechIntroMsgId, undefined)
    }
  }

  // D2Client.dll 0x6fafba20 -> 0x6fb21460 -> 0x6fb212c0:
  // Object speech boxes (`unitType === 2`, e.g. Tower Tome `127`, Horadric Orifice `396`, Ancients Altar `20002`, etc.)
  if (
    npc.unitType === 2 &&
    npc.npcId !== null &&
    (wp.npcSpeech === null || !wp.npcMenu?.talking)
  ) {
    const objId = npc.npcId
    const nextObjMsg = npcMessages?.find((m) => m.stringId > 0 && !model.playedAutoQuestStringIds.has(m.stringId))
    if (nextObjMsg) {
      const stringId = nextObjMsg.stringId
      model.playedAutoQuestStringIds.add(stringId)
      const tblKey = CANONICAL_NPC_MSG_ID_TO_TBL_KEY[stringId]
      const text =
        (tblKey ? lookupTbl(tblKey, wp.lang) : undefined) ??
        lookupTbl(`string#${stringId}`, wp.lang) ??
        ''
      if (text) {
        wp.openStandaloneSpeech('', text, {
          stringId,
          mode: 0,
          onClose: () => {
            model.world.clearObjectNpcInteraction(objId)
            model.playedAutoQuestStringIds.delete(stringId)
            // D2Client.dll 0x6FB2D389..0x6FB2D3B1 -> 0x6FB2CF6B:
            // Only the 5 whitelisted object scroll stringIds emit C2S 0x31(0xffffffff, stringId) on close.
            if (STANDALONE_SPEECH_CLOSE_ACK_IDS_113C.has(stringId)) {
              model.questMessage(0xffffffff, stringId)
            }
          },
        })
      } else {
        model.world.clearObjectNpcInteraction(objId)
      }
    }
  }

  if ((npc.npcId === null || isHireOpen) && wp.npcMenu && wp.npcMenu.npcId !== null) {
    if (npc.npcId === null || isHireOpen) {
      wp.npcMenu = null
    }
  }
  if (npc.npcId === null && prev.npcId !== null) {
    if (wp.npcSpeech && wp.npcSpeech.npcId === prev.npcId) {
      wp.npcSpeech = null
    }
    wp.activeNpcId = null
  }

  // b. Trade / gamble window: store items come from 0x9C AddToShop (`containers.shop`).
  // D2Client.dll 0x6FAF6150 (D2CLIENT_GetCurrentInteractingNPC) & 0x6FAF8C80 (D2CLIENT_OpenNPCStore):
  // if the interacted monster NPC unit is absent from the client unit table (unloaded via 0x0A / 0x08 RoomHide),
  // GetCurrentInteractingNPC returns NULL and closes/skips the store cleanly without crashing (#2009).
  const npcWin = (npc.window !== 'none' ? npc.window : (npc.activeWindow ?? 'none')) as string
  const prevWin = (prev.window !== 'none' ? prev.window : (prev.activeWindow ?? 'none')) as string
  const hasMonsterNpcUnit =
    npc.npcId !== null && (npc.unitType ?? 1) !== 2
      ? model.world.getUnit('monster', npc.npcId) !== undefined
      : true
  if ((npcWin === 'trade' || npcWin === 'gamble') && npc.npcId !== null && hasMonsterNpcUnit) {
    const npcId = npc.npcId
    const desc = model.tryNpcDescriptor(npcId)
    if (!desc) throw new Error(`HudModel: store opened for NPC #${npcId} without a service descriptor`)
    let questHash = 0
    const qArr = model.world.quests
    if (Array.isArray(qArr)) {
      for (let i = 0; i < qArr.length; i++) {
        questHash = ((questHash * 31) + (qArr[i] ?? 0)) | 0
      }
    }
    const vendorKey = `${npcId}:${npcWin}:${model.lastSyncedContainersRev}:${model.lastSyncedContainersDigest}:${model.world.self.level}:${model.world.self.weaponSet}:${model.world.difficulty}:${model.world.self.stats.get(87)}:${questHash}`
    if (model.lastSyncedVendorKey !== vendorKey) {
      const ctx = model.priceContext(npcId)
      const price = model.requireVendorPrice()
      const gamble = npcWin === 'gamble'
      const items = [...model.world.containers.shop.values()].map((item: ItemData) => ({
        storePage: item.storePage,
        placement: {
          item: { ...model.toUiItem(item), buyCost: price(item, gamble ? 2 : 0, ctx) },
          col: item.gridX,
          row: item.gridY,
        },
      }))
      wp.setVendorShop({ npcId, descriptor: desc, mode: npcWin as 'trade' | 'gamble', items })
      const canRepair = desc.canRepair && !gamble
      wp.vendorRepairAllCost = canRepair ? model.requireVendorRepairAll()(ctx) : null
      model.decoratePlayerItemPrices(hud, price, ctx, canRepair)
      model.lastSyncedVendorKey = vendorKey
    }
    if (prevWin !== npcWin || prev.npcId !== npcId) hud.showVendorPanel()
  } else if (
    npc.npcId !== null &&
    (npcWin === 'orifice' || hasMonsterNpcUnit) &&
    (npcWin === 'hire' ||
      activeWin === 'hire' ||
      npcWin === 'imbue' ||
      npcWin === 'add_sockets' ||
      npcWin === 'personalize' ||
      npcWin === 'orifice')
  ) {
    const targetWin: 'hire' | 'imbue' | 'add_sockets' | 'personalize' | 'orifice' =
      npcWin === 'hire' || activeWin === 'hire'
        ? 'hire'
        : (npcWin as 'imbue' | 'add_sockets' | 'personalize' | 'orifice')
    hud.releaseReplacedServerPanel113c(targetWin)
    hud.leftPanel = targetWin
    wp.activePanel = targetWin
    if (targetWin === 'hire') {
      wp.npcMenu = null
    }
    if (
      targetWin === 'imbue' ||
      targetWin === 'add_sockets' ||
      targetWin === 'personalize' ||
      targetWin === 'orifice'
    ) {
      hud.rightPanel = 'inv'
      hud.inventory.visible = true
    }
  } else if (
    (npc.npcId !== null && !hasMonsterNpcUnit) ||
    prevWin !== 'none' ||
    (npc.npcId === null && prev.npcId !== null)
  ) {
    if (npc.npcId !== null && !hasMonsterNpcUnit) {
      wp.npcMenu = null
      if (wp.npcSpeech && wp.npcSpeech.npcId === npc.npcId) {
        wp.npcSpeech = null
      }
      wp.activeNpcId = null
      model.lastSyncedVendorKey = null
      if (hud.leftPanel === 'vendor') {
        wp.clearVendorShop()
        hud.hideLeftPanelFromWorld('vendor')
      } else if (
        hud.leftPanel === 'hire' ||
        hud.leftPanel === 'imbue' ||
        hud.leftPanel === 'add_sockets' ||
        hud.leftPanel === 'personalize'
      ) {
        hud.leftPanel = 'none'
        wp.activePanel = 'none'
        if (hud.rightPanel === 'inv' && hud.inventory.cursorItem === null) {
          hud.rightPanel = 'none'
          hud.inventory.visible = false
        }
        hud.syncPublishedState()
      }
    } else if (
      prevWin === 'trade' ||
      prevWin === 'gamble' ||
      (npc.npcId === null && prev.npcId !== null && hud.leftPanel === 'vendor')
    ) {
      model.lastSyncedVendorKey = null
      wp.clearVendorShop()
      hud.hideLeftPanelFromWorld('vendor')
    } else if (
      (prevWin !== 'none' && (hud.leftPanel as string) === prevWin) ||
      (npc.npcId === null &&
        prev.npcId !== null &&
        (hud.leftPanel === 'hire' ||
          hud.leftPanel === 'imbue' ||
          hud.leftPanel === 'add_sockets' ||
          hud.leftPanel === 'personalize' ||
          hud.leftPanel === 'orifice'))
    ) {
      if (wp.questRewardItem) {
        if (!hud.inventory.cursorItem) {
          hud.inventory.cursorItem = wp.questRewardItem
        } else {
          hud.inventory.autoPlaceInGrid(wp.questRewardItem)
        }
        wp.questRewardItem = null
      }
      wp.hoveredQuestRewardItem = null
      const keepInvOpenForArtisanCursor =
        (prevWin === 'imbue' || prevWin === 'add_sockets' || prevWin === 'personalize') &&
        hud.inventory.cursorItem !== null
      hud.leftPanel = 'none'
      wp.activePanel = 'none'
      if (hud.rightPanel === 'inv' && !keepInvOpenForArtisanCursor) {
        hud.rightPanel = 'none'
        hud.inventory.visible = false
      }
      hud.syncPublishedState()
    }
  }

  // c. Stash: opened by S2C 0x77 action 0x10, closed when 0x4F 0x12 is sent.
  if (npc.stashOpen && !prev.stashOpen) hud.showStashPanel()
  else if (!npc.stashOpen && prev.stashOpen) hud.hideLeftPanelFromWorld('stash')

  // c2. Horadric Cube: opened by S2C 0x77 action 0x15 (UPDATEUI_OPENCUBE), closed when 0x4F 0x17 is sent.
  // D2Client.dll 0x6FB48070..0x6FB48130: if showCubePanel() is rejected (speech, policy, or dead),
  // clear cubeOpen so world state does not claim the cube UI is open.
  if (npc.cubeOpen && !prev.cubeOpen) {
    if (!hud.showCubePanel()) {
      ;(model.world.npcInteraction as { cubeOpen: boolean }).cubeOpen = false
    }
  } else if (!npc.cubeOpen && prev.cubeOpen) {
    hud.hideLeftPanelFromWorld('cube')
  }

  // d. S2C 0x2A NPCTransaction: react once per reply (`D2Client.dll 0x6FAFB420` non-shop & `0x6FAFB5D0` shop).
  if (txn && txn.seq !== model.handledNpcTransactionSeq) {
    model.handledNpcTransactionSeq = txn.seq
    const fromShop = activeWin === 'trade' || activeWin === 'gamble' || hud.leftPanel === 'vendor'
    const msgKey = npcTransactionMessageKey(txn.result)
    if (msgKey !== null) {
      const text = requireTbl(msgKey, hud.lang)
      model.lastNpcTransactionMessage = { tblKey: msgKey, text }
      // D2Client.dll 0x6FAFB514/0x6FAFB819: red (color=1) modal popup with TBL 0x0D4B ('Continue') button.
      wp.openNpcTransactionErrorModal(text, { fromShop })
      wp.showVendorStatus(text, 'red')
    } else if (txn.result === 1) {
      model.uiSound?.(NPC_SELL_SOUND_ID)
    } else if (txn.result === 0) {
      // D2Client.dll 0x6fafb694..0x6fafb6ae: buy success plays [0x6fbc9753] (the bought item's dropsound,
      // stored by the 0x32 request) and clears it (#991).
      const buySound = model.pendingVendorBuySoundId
      model.pendingVendorBuySoundId = 0
      if (buySound > 0) model.uiSound?.(buySound)
    } else {
      // D2Client.dll 0x6FAFB43D/0x6FAFB5FB -> 0x6FB0AC00..0x6FB0AC45:
      // result === 5 (hire) unconditionally resets gPortraitDisplayMode ([0x6FBCC284] = 0), calls
      // SetUIState(0x23, 0, 0) (`portraitUiOpen113c = true`, no bExpansion check — never clobber via
      // showPartyPortraits setter in Classic), and flags gShowHirelingTip ([0x6FBCC29C] = 1).
      if (txn.result === 5) {
        wp.hirelingTipPending = true
        hud.portraitDisplayMode113c = 0
        hud.portraitUiOpen113c = true
      }
      // D2Client.dll 0x6FAFB54A..0x6FAFB597 (non-shop eNpcUiState == 0x0A, result in {3, 5, 6}):
      // If active NPC is any of the 5 Deckard Cain IDs (244, 245, 246, 265, 520), hide Identify Items
      // and reopen the NPC menu via 0x6FAF8B20 (without replaying greeting).
      if (!fromShop && (txn.result === 3 || txn.result === 5 || txn.result === 6) && npc.npcId !== null) {
        const desc = model.tryNpcDescriptor(npc.npcId)
        if (desc) {
          const isCain = CAIN_NPC_CLASS_IDS_113C.has(desc.hcIdx)
          const npcScreen = model.resolveNpcScreenPosition(npc.npcId, hud)
          const anchor = npcScreen ? computeNpcMenuAnchor(npcScreen.x, npcScreen.y) : { x: 400, y: 220 }
          const prevCtx = wp.npcMenu?.context ?? wp._hireOriginNpc?.context ?? {}
          wp.openNpcMenu(desc, anchor.x, anchor.y, npc.npcId, {
            ...prevCtx,
            suppressGreeting: true,
            ...(isCain ? { hasUnidentifiedItems: false, unidentifiedItemCount: 0 } : {}),
          })
        }
      }
    }
  }
  // d2. D2Client.dll 0x6FAF7AB0 -> 0x6FAF7920: on shop tx completion (`world.npcShopRefreshSeq`),
  // clear vendor hover/tooltip state and restore active shop trade UI state.
  if (shopRefreshSeq !== model.handledNpcShopRefreshSeq) {
    model.handledNpcShopRefreshSeq = shopRefreshSeq
    if (hud.inventory) {
      hud.inventory.hoveredItem = null
      if ('hoveredSource' in hud.inventory) {
        ;(hud.inventory as { hoveredSource?: unknown }).hoveredSource = null
      }
    }
    if (wp.hoveredVendorItem !== undefined) {
      wp.hoveredVendorItem = null
    }
  }
}

export function decoratePlayerItemPricesImpl(
  model: HudModelContext,
  hud: HudManager,
  price: VendorPriceFn,
  ctx: VendorPriceContext,
  canRepair: boolean,
): void {
  hud.inventory.gridItems = hud.inventory.gridItems.map((pl) => {
    const raw = model.world.containers.inventory.get(Number(pl.item.id))
    if (!raw) throw new Error(`HudModel: inventory item ${pl.item.id} missing from ClientWorld`)
    return { ...pl, item: decorateSingleVendorItem(pl.item, raw, price, ctx, canRepair) }
  })
  for (const raw of model.world.containers.equipment.values()) {
    const bodyLoc = raw.bodyLoc || raw.equippedSlot
    if (bodyLoc === 11) {
      if (hud.inventory.swapWeapons.weapon1) {
        hud.inventory.swapWeapons.weapon1 = decorateSingleVendorItem(
          hud.inventory.swapWeapons.weapon1,
          raw,
          price,
          ctx,
          canRepair,
        )
      }
      continue
    }
    if (bodyLoc === 12) {
      if (hud.inventory.swapWeapons.weapon2) {
        hud.inventory.swapWeapons.weapon2 = decorateSingleVendorItem(
          hud.inventory.swapWeapons.weapon2,
          raw,
          price,
          ctx,
          canRepair,
        )
      }
      continue
    }
    const slot = BODY_LOC_TO_EQUIP_SLOT[bodyLoc]
    const ui = slot ? hud.inventory.equipped[slot] : undefined
    if (slot && ui) {
      hud.inventory.equipped[slot] = decorateSingleVendorItem(ui, raw, price, ctx, canRepair)
    }
  }
  if (model.world.containers.cursor && hud.inventory.cursorItem) {
    hud.inventory.cursorItem = decorateSingleVendorItem(
      hud.inventory.cursorItem,
      model.world.containers.cursor,
      price,
      ctx,
      canRepair,
    )
  }
  model.lastSyncedGridItemsRef = hud.inventory.gridItems
  model.lastSyncedCursorItemRef = hud.inventory.cursorItem
}
