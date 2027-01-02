/**
 * Mercenary, resurrection, party, hostility, and trade/UI button command actions.
 */

import { isTownLevel } from '../../../common/world/scene-population.ts'
import type { TradeSessionState } from '../../world/world-skill-state-tables.ts'
import type { HudModelContext, HudWorldPanelsCompat } from '../hud-model-context.ts'

export function hireMercImpl(model: HudModelContext, npcId: number, mercId: number): void {
  if (!Number.isFinite(npcId) || npcId <= 0 || !Number.isFinite(mercId) || mercId <= 0) return
  // Issue #994: Hiring a new mercenary (C2S 0x36 MercHire) replaces any existing mercenary
  // ("This Mercenary will replace your current one.") and destroys its inventory on D2GS without
  // sending per-item 0x9D Unequip packets. Clear client-side mercenary equipment & cached HUD state.
  model.world?.containers?.clearMerc?.()
  model.cachedMercEquipped = null
  model.cachedMercEquipment = null
  if (model.world?.merc) {
    model.world.merc.exp = undefined
    model.world.merc.stats?.clear?.()
  }
  model.emitCommand({ type: 'MercHire', npcId: npcId >>> 0, mercId: mercId >>> 0 })
  if (model.hudManager) {
    if (model.hudManager.leftPanel === 'hire') {
      model.hudManager.leftPanel = 'none'
    }
    const wp = model.hudManager.worldPanels
    if (wp?.activePanel === 'hire') {
      wp.activePanel = 'none'
    }
    if (wp) {
      wp.hoveredMercItem = null
    }
  }
  // D2Client.dll 0x6faf7570 / 0x6faf90f0 -> 0x6faf7b20: send C2S 0x30 NpcCancel when closing
  // the Hire dialog so D2Game SCMD_NpcCancel (0x6fced480) clears pPlayer->bInteracting;
  // otherwise SCMD_MercItem (0x6fcf0bc0 @ 0x6fcf0bea) rejects all subsequent C2S 0x61 MercItem packets.
  model.cancelNpcSession(npcId >>> 0)
}

export function resurrectMercImpl(model: HudModelContext, npcId?: number): void {
  const resolvedNpcId =
    npcId ??
    model.world.npcInteraction.npcId ??
    model.hudManager?.worldPanels?.npcMenu?.npcUnitId ??
    model.hudManager?.worldPanels?.npcMenu?.npcId ??
    model.hudManager?.worldPanels?.activeNpcId ??
    0
  if (!Number.isFinite(resolvedNpcId) || resolvedNpcId <= 0) return
  model.emitCommand({ type: 'MercResurrect', npcId: resolvedNpcId >>> 0 })
  // D2Client.dll 0x6faf8dd0 -> 0x6faf8150 -> 0x6faf7b20: send C2S 0x30 NpcCancel after MercResurrect (0x62)
  // so D2Game SCMD_NpcCancel (0x6fced480) clears pPlayer->bInteracting.
  model.cancelNpcSession(resolvedNpcId >>> 0)
}

export function mercItemImpl(model: HudModelContext, slot: number): void {
  if (!Number.isFinite(slot) || slot < 0 || slot > 12) return
  // D2Game.dll 0x6fcf0bc0 (@ 0x6fcf0bea): SCMD_MercItem aborts with return 3 if pPlayer->bInteracting != 0.
  // Ensure any lingering NPC session is cancelled via C2S 0x30 NpcCancel before sending C2S 0x61 MercItem.
  const activeNpcId =
    model.world.npcInteraction.npcId ??
    model.hudManager?.worldPanels?.npcMenu?.npcUnitId ??
    model.hudManager?.worldPanels?.npcMenu?.npcId ??
    null
  if (activeNpcId !== null && activeNpcId > 0) {
    model.cancelNpcSession(activeNpcId >>> 0)
  }
  // D2Game.dll 0x6fcefbc0 & 0x6fceece0: mercenary weapons (1H or 2H) always equip into bodyLoc 4 (rArm),
  // while 2H weapons render a phantom in slot 5 (lArm). When unequipping with an empty cursor from slot 5
  // and slot 5 has no independent offhand item (e.g. Act 3 shield), target slot 4 where the weapon resides.
  const hasCursor = Boolean(model.world.containers.cursor ?? model.hudManager?.inventory?.cursorItem)
  let resolvedSlot = slot & 0xffff
  if (!hasCursor && resolvedSlot === 5) {
    const wp = model.hudManager?.worldPanels as HudWorldPanelsCompat | undefined
    const m = wp?.merc
    const eq = m?.equipped ?? m?.equipment ?? wp?.mercEquipped
    const hasOffhand = Boolean(
      model.world.containers.mercBySlot.get(5) ??
        m?.shieldItem ??
        m?.offhandItem ??
        eq?.leftHand ??
        eq?.weapon2,
    )
    const hasWeapon = Boolean(
      model.world.containers.mercBySlot.get(4) ??
        m?.weaponItem ??
        eq?.rightHand ??
        eq?.weapon1,
    )
    if (!hasOffhand && hasWeapon) {
      resolvedSlot = 4
    }
  }
  model.emitCommand({ type: 'MercItem', slot: resolvedSlot })
}

export function resurrectImpl(model: HudModelContext): void {
  model.emitCommand({ type: 'Resurrect' })
}

export function partyActionImpl(model: HudModelContext, action: number, targetPlayerId: number): void {
  const act = action & 0xff
  const resolvedTarget =
    act === 0x09 && (!Number.isFinite(targetPlayerId) || targetPlayerId <= 0)
      ? (model.world.selfId || 0) >>> 0
      : targetPlayerId
  if (!Number.isFinite(resolvedTarget) || (resolvedTarget <= 0 && act !== 0x09)) return
  model.emitCommand({ type: 'PartyAction', action: act, targetPlayerId: resolvedTarget >>> 0 })
}

/**
 * Wire value of C2S `0x5D` byte 1, as sent by `D2Client.dll`: 1 loot (`0x6FB4DFD0`, flag `0x01`),
 * 2 mute (`0x6FB4DF30`, flag `0x02`), 3 squelch (`0x6FB4DE90`, flag `0x04`), 4 hostile (`0x6FB4E520` ->
 * `0x6FAC4850`, flag `0x08`). `D2Game.dll` table `0x6FD1A3B0` uses the same index.
 */
export const RELATION_BUTTON_LOOT_113C = 1
export const RELATION_BUTTON_MUTE_113C = 2
export const RELATION_BUTTON_SQUELCH_113C = 3
export const RELATION_BUTTON_HOSTILE_113C = 4

export type HostileToggleRefusal113c = 'no-self-roster' | 'self-level' | 'not-in-town' | 'no-target' | 'target-level'

/**
 * Gates of the party-screen hostile button, in the order the binary applies them.
 *
 * Click handler `0x6FB27746..0x6FB2777A` (button type 1): the local roster entry must exist and its level
 * word `+0x20` must be at least 9 (`0x6FB2774B..0x6FB2775A`); the local player must have a room
 * (D2Common `#10331`) for which D2Common `#10057` is non-zero (`0x6FB27764..0x6FB2777A`).
 * Then `0x6FB4E520`: the target roster entry must exist (`0x6FB4E532`); unless the local relation towards
 * it already has bit 8 (`0x6FB4E56D..0x6FB4E573`), its level word must be at least 9
 * (`0x6FB4E575..0x6FB4E57A`).
 */
export function checkHostileToggle113c(input: {
  readonly selfLevel: number | undefined
  readonly inTown: boolean
  readonly targetLevel: number | undefined
  readonly alreadyHostile: boolean
}): HostileToggleRefusal113c | null {
  if (input.selfLevel === undefined) return 'no-self-roster'
  if (input.selfLevel < 9) return 'self-level'
  if (!input.inTown) return 'not-in-town'
  if (input.targetLevel === undefined) return 'no-target'
  if (!input.alreadyHostile && input.targetLevel < 9) return 'target-level'
  return null
}

/**
 * Party-screen relation buttons. `button` is the wire value (see the constants above).
 *
 * Hostile (4): the binary toggles; the `hostile` argument is not used. After the gates it flips relation
 * bit 8 locally (`0x6FB4E57C..0x6FB4E584` -> `0x6FB4DCC0`) and sends C2S `0x5D` `{4, new state, target}`
 * (`0x6FB4E589..0x6FB4E599`). Returns whether a packet was sent.
 *
 * When the new state is hostile and the target shares the local party id, also drops the local
 * roster entry out of the party without a packet (`0x6FB4E59E..0x6FB4E5C7 -> 0x6FB4E120`).
 */
export function setHostileImpl(
  model: HudModelContext,
  targetPlayerId: number,
  _hostile: boolean | number,
  button: number = RELATION_BUTTON_HOSTILE_113C,
): boolean {
  if (!Number.isFinite(targetPlayerId) || targetPlayerId <= 0) return false
  const world = model.world
  const selfId: number = world.selfId ?? 0
  // Guard self-targeting so programmatic calls cannot flip self-to-self relation bits or emit C2S 0x5D.
  if (selfId !== 0 && targetPlayerId === selfId) return false
  if (button === RELATION_BUTTON_HOSTILE_113C) {
    const selfRoster = world.party.get(selfId)
    const targetRoster = world.party.get(targetPlayerId)
    const refusal = checkHostileToggle113c({
      selfLevel: selfRoster?.charLevel,
      inTown: isTownLevel(world.areaId),
      targetLevel: targetRoster?.charLevel,
      alreadyHostile: world.testPlayerRelationBit(selfId, targetPlayerId, 0x08),
    })
    if (refusal !== null) return false
    const nowHostile = world.toggleSelfRelationFlag113c(targetPlayerId, 0x08)
    model.emitCommand({
      type: 'Hostile',
      targetPlayerId: targetPlayerId >>> 0,
      hostile: nowHostile,
      button: RELATION_BUTTON_HOSTILE_113C,
    })
    // D2Client.dll 0x6FB4E59E..0x6FB4E5C7 -> 0x6FB4E120: declaring hostile on a teammate leaves party
    // locally (partyId = 0xFFFF, partyState = 1, resort) with no extra C2S 0x5E packet.
    if (
      nowHostile &&
      selfRoster !== undefined &&
      targetRoster !== undefined &&
      targetRoster.partyId !== undefined &&
      targetRoster.partyId !== 0xffff &&
      targetRoster.partyId === selfRoster.partyId
    ) {
      world.leaveLocalPartyOnHostile113c()
    }
    model.syncFromWorld?.()
    return true
  }
  // D2Client.dll 0x6FB4DFD0 (loot, btn 1, bit 0x01), 0x6FB4DF30 (mute, btn 2, bit 0x02),
  // 0x6FB4DE90 (squelch, btn 3, bit 0x04) -> 0x6FB4DCC0 -> 0x6FAC43E0 (C2S 0x5D).
  const relationMask =
    button === RELATION_BUTTON_LOOT_113C
      ? 0x01
      : button === RELATION_BUTTON_MUTE_113C
        ? 0x02
        : button === RELATION_BUTTON_SQUELCH_113C
          ? 0x04
          : 0
  if (relationMask === 0) return false
  // D2Client.dll 0x6FB4DFD0/DF30/DE90 require a non-null roster pointer `esi`;
  // 0x6FB273D9 restricts loot (button 1) to Hardcore (`[pGameInfo+0x1EB] & 4`).
  if (!world.party?.has(targetPlayerId)) return false
  if (button === RELATION_BUTTON_LOOT_113C && !Boolean(world.hardcore)) return false
  const nextState =
    typeof world.toggleSelfRelationFlag113c === 'function'
      ? world.toggleSelfRelationFlag113c(targetPlayerId, relationMask)
      : Boolean(_hostile)
  model.emitCommand({
    type: 'Hostile',
    targetPlayerId: targetPlayerId >>> 0,
    hostile: nextState,
    button,
  })
  model.syncFromWorld?.()
  return true
}

export function clickButtonImpl(model: HudModelContext, buttonId: number, complement = 0): void {
  const btn = buttonId & 0xffff
  const trade = model.world?.trade as TradeSessionState | undefined
  if (trade) {
    // D2Client.dll 0x6fb09600 / 0x6fb095c0 / 0x6fb09740:
    // Local trade button clicks mutate client state immediately because D2Game.dll (0x6fc90750)
    // only sends S2C 0x77 0x05 (PartnerAccepted) to the partner, not 0x77 0x04 back to self.
    if (btn === 0x02) {
      // D2Client.dll 0x6FB09650 (0x6FB0967B..0x6FB09695): when tradeState != 7, set cancel-pending
      // flag [0x6FBC77F8]=1, snapshot timestamp [0x6FBC77F4] for 30s timeout (0x6FB09830), and move
      // to state 7 awaiting server S2C 0x77 0x0C without destroying trade items/gold immediately.
      trade.pendingModal = null
      if (trade.tradeState !== 7) {
        trade.cancelPending = true
        trade.cancelStartedAtMs = Date.now()
        trade.tradeState = 7
      }
    } else if (btn === 0x03) {
      // D2Client.dll 0x6fb0999b: target accepts incoming invitation -> [0x6fbcc2cc]=3, request dialog closed.
      trade.pendingModal = null
      trade.panelOpen = true
      trade.tradeState = 3
    } else if (btn === 0x04) {
      // D2Client.dll 0x6FB09600 (0x6FB0961B / 0x6FB0963C): Accept stores tradeState = 7 unconditionally,
      // clears [0x6FBC77F4] = 0xFFFFFFFF (cancelStartedAtMs = undefined), and sends C2S 0x4F {0x04, ...}.
      if (trade.acceptDisabled || trade.tradeState === 7) {
        return
      }
      trade.selfAccepted = true
      trade.tradeState = 7
      trade.cancelPending = false
      trade.cancelStartedAtMs = undefined
    } else if (btn === 0x07) {
      // D2Client.dll 0x6FB095C0 (0x6FB095E9): unconditionally reset tradeState to 3 until S2C 0x77 confirms.
      trade.selfAccepted = false
      trade.tradeState = 3
    } else if (btn === 0x08) {
      // D2Client.dll 0x6fb096a8..0x6fb096b5: ignore local TradeGold updates while tradeState is 4, 5, or 6.
      if (trade.tradeState === 4 || trade.tradeState === 5 || trade.tradeState === 6) {
        return
      }
      trade.selfGold = complement >>> 0
      trade.selfAccepted = false
      trade.partnerAccepted = false
    }
  }
  model.emitCommand({
    type: 'ClickButton',
    button: btn,
    buttonId: btn,
    complement: complement >>> 0,
    amount: complement >>> 0,
  })
}
