/**
 * `Trade` event handler.
 */

import { ClickButtonId } from '../../../netproto/index.ts'
import { resolve0x2CPlaySound113c } from '../../audio/d2gs-play-sound-113c.ts'
import type { ClientUnit } from '../client-unit.ts'
import {
  BUTTON_ACTION_CLOSE_STASH,
  BUTTON_ACTION_OPEN_CUBE,
  BUTTON_ACTION_OPEN_STASH,
  type ClientWorldInternal,
} from '../world-skill-state-tables.ts'
import type { TradeEventInput } from './event-types.ts'

export function handleTrade(world: ClientWorldInternal, ev: TradeEventInput): void {
  const gold = ev.gold ?? ev.amount
  const is0x79 =
    ev.source === 0x79 ||
    (ev.source === undefined &&
      ((ev.kind === 'gold' && ev.action === undefined) ||
        ((ev.action ?? 0) & 0xff00) === 0x7900))
  const is0x78 =
    ev.source === 0x78 ||
    (ev.source === undefined &&
      (ev.kind === 'accepted' || ev.kind === 'partnerAccept' || ev.action === 0x78))

  if (is0x79) {
    const action =
      ev.kind === 'gold' && ev.action === undefined
        ? 0x7900 | (ev.isSelf ? 1 : 0)
        : (ev.action ?? 0x7900)
    world._trade.lastAction = action
    if (gold !== undefined) {
      // 0x79 GoldInTrade: low byte is `bySelf` (D2Client.dll 0x6fb5bfb0).
      if ((action & 0xff) !== 0) {
        world._trade.selfGold = gold >>> 0
      } else {
        world._trade.partnerGold = gold >>> 0
      }
    }
    return
  }

  if (is0x78) {
    // S2C 0x78 TradePartnerInfo (21B, D2Client.dll 0x6fb5bfd0):
    // ONLY caches partner name (forced NUL at byte 15 -> max 15 chars, [0x6fbcfed8])
    // and partner GUID ([0x6fbc77e4]). Never opens the trade window or mutates tradeState/accept flags.
    if (ev.partnerName !== undefined) {
      world._trade.partnerName = ev.partnerName.slice(0, 15)
    }
    if (ev.partnerId !== undefined) {
      world._trade.partnerId = ev.partnerId >>> 0
    }
    world._trade.lastAction = 0x78
    return
  }

  // S2C 0x77 ButtonActions (2B, D2Client.dll 0x6fb5f930 -> 0x6fb09ed0, jump table 0x6fb0a520):
  // cmp eax, 0x15; ja ret — actions outside 0x00..0x15 (including wire `0x77 0x78`) are completely ignored.
  const action = ev.action ?? 0
  if (!Number.isInteger(action) || action < 0 || action > 0x15) {
    return
  }
  world._trade.lastAction = action

  // 0x6fb09650: protocol error-cancel -> emit C2S 0x4F subcmd=2, arm 30s timeout [0x6FBC77F4], and set tradeState = 7.
  const tradeErrorCancel0x6FB09650 = () => {
    if (world._trade.tradeState !== 7) {
      world._trade.cancelPending = true
      world._trade.cancelStartedAtMs = Date.now()
      world._trade.tradeState = 7
    }
    world._pendingTradeReplies.push({
      buttonId: ClickButtonId.TradeCancel,
      amount: 0,
      preserveTradeState7: true,
    })
  }

  // 0x6fb09740(bCompleted): destroy wait/request modals; if state != 7, close UI 0x17, clear
  // acceptDisabled + trade items/gold + inventoryMode, and if state != 0 send C2S 0x4F subcmd=2 & state=0.
  const closeTrade0x6FB09740 = (bCompleted: 0 | 1) => {
    world._trade.pendingModal = null
    world._trade.cancelPending = false
    world._trade.cancelStartedAtMs = undefined
    const curState = world._trade.tradeState ?? 0
    if (curState !== 7) {
      if (world._trade.panelOpen || world._trade.active) {
        world._trade.panelOpen = false
        world._trade.active = false
        world._trade.acceptDisabled = false
        world._trade.selfAccepted = false
        world._trade.partnerAccepted = false
        world._trade.partnerGold = 0
        world._trade.selfGold = 0
        world._inventoryMode = 0
        world._containers.clearTrade()
      }
      if (curState !== 0) {
        world._pendingTradeReplies.push({
          buttonId: ClickButtonId.TradeCancel,
          amount: 0,
        })
        world._trade.tradeState = 0
      }
    }
    world._trade.lastCloseResult = bCompleted
  }

  // 0x6fad3200(pPlayer, 0x17): play "cannot carry / not enough room" class voice line.
  const playTradeNoRoomSpeech0x17 = (unit: ClientUnit | undefined) => {
    if (!unit || unit.unitType !== 'player') return
    const isLocal = world.selfId !== 0 && unit.id === world.selfId
    if (isLocal && (unit.mode === 0x11 || world.isSelfDead)) return
    const resolved = resolve0x2CPlaySound113c(
      0x17,
      {
        unitType: 'player',
        id: unit.id,
        classId: unit.classId,
        x: unit.x,
        y: unit.y,
        mode: unit.mode,
        isLocalPlayer: isLocal,
      },
      {
        localPlayerId: world.selfId,
        localPlayerX: world._self.x,
        localPlayerY: world._self.y,
      },
    )
    if (resolved !== null) {
      world.pushSoundRequest(resolved)
    }
  }

  // 0x6fb41070(mode: 0 | 1): called with 0 by 0x00 (0x6fb0a092) & 0x01 (0x6fb0a2a5) -> [0x6fbcbc34]=0x0a,
  // and with 1 BEFORE switching on tradeState by 0x05 (0x6fb0a2f6) & 0x06 (0x6fb0a400) -> [0x6fbcbc34]=0x0b.
  // Plays sound 3 if either accept checkmark was set, then clears both checkmarks.
  const initTradeInv0x6FB41070 = (mode: 0 | 1) => {
    if (world._trade.selfAccepted || world._trade.partnerAccepted) {
      world.pushSoundRequest({ soundId: 3 })
    }
    world._trade.selfAccepted = false
    world._trade.partnerAccepted = false
    world._inventoryMode = mode === 1 ? 0x0b : 0x0a
  }

  // 0x6fb09f59..0x6fb09fc1 (0x00) / 0x6fb0a181..0x6fb0a1e1 (0x01): check [0x6fbc3a68] (NPC speech)
  // and walk open UIs against desc[i]+0x5C (column 0x17 trade; jmptbls 0x6fb0a578 / 0x6fb0a58c).
  // Policy 1 closes open UI, 4 cancels NPC, 2/3/>4 (or active speech) aborts to 0x6fb0a4f6 -> 0x6fb09650.
  const pendingTradeOpenUis = world._pendingTradeOpenUiIds as readonly number[] | null
  const pendingTradePolicy = world._pendingTradeUiConflictPolicy as ((openUiId: number) => number) | null
  const pendingTradeSpeechOpen = Boolean(world._pendingTradeSpeechOpen)
  world._pendingTradeOpenUiIds = null
  world._pendingTradeUiConflictPolicy = null
  world._pendingTradeSpeechOpen = false
  const defaultTradePolicy0x17 = (id: number): number => {
    if (
      id === 0x08 ||
      id === 0x0c ||
      id === 0x0e ||
      id === 0x12 ||
      id === 0x17 ||
      id === 0x19 ||
      id === 0x1a ||
      id === 0x1b ||
      id === 0x1c ||
      id === 0x1d ||
      id === 0x1e ||
      id === 0x20
    ) {
      return 3
    }
    if (
      id === 0x01 ||
      id === 0x02 ||
      id === 0x03 ||
      id === 0x04 ||
      id === 0x05 ||
      id === 0x09 ||
      id === 0x0b ||
      id === 0x0f ||
      id === 0x10 ||
      id === 0x14 ||
      id === 0x16 ||
      id === 0x18 ||
      id === 0x21 ||
      id === 0x22 ||
      id === 0x24 ||
      id === 0x25
    ) {
      return 1
    }
    return 0
  }
  const checkTradeUi0x17Conflicts = (): boolean => {
    if (pendingTradeSpeechOpen) {
      tradeErrorCancel0x6FB09650()
      return false
    }
    if (!pendingTradeOpenUis || pendingTradeOpenUis.length === 0) {
      return true
    }
    const resolvePolicy = pendingTradePolicy ?? defaultTradePolicy0x17
    const uiCloseIds: number[] = []
    let uiCancelNpc = false
    const sorted: number[] = [...new Set<number>(pendingTradeOpenUis)]
      .filter((id) => id !== 0x17)
      .sort((a, b) => a - b)
    for (const id of sorted) {
      const p = resolvePolicy(id)
      if (p === 0) {
        continue
      } else if (p === 1) {
        uiCloseIds.push(id)
      } else if (p === 4) {
        uiCancelNpc = true
      } else {
        if (uiCloseIds.length > 0 || uiCancelNpc) {
          world._pendingTradeUiEffects = { uiCloseIds, uiCancelNpc }
        }
        tradeErrorCancel0x6FB09650()
        return false
      }
    }
    if (uiCloseIds.length > 0 || uiCancelNpc) {
      world._pendingTradeUiEffects = { uiCloseIds, uiCancelNpc }
    }
    return true
  }

  switch (action) {
    case 0x00: {
      // 0x6fb09f2c: initiator waiting dialog ("asking other player to trade").
      if ((world._trade.tradeState ?? 0) !== 0) {
        tradeErrorCancel0x6FB09650()
        break
      }
      if (!world._trade.panelOpen) {
        if (!checkTradeUi0x17Conflicts()) {
          break
        }
        if (!world.isSelfDead) {
          world._trade.panelOpen = true
        }
        if (world._trade.panelOpen) {
          world._trade.partnerGold = 0
          world._trade.selfGold = 0
        }
        world._trade.acceptDisabled = false
      }
      world._trade.tradeState = 1
      world._trade.active = false
      world._trade.pendingModal = 'wait'
      initTradeInv0x6FB41070(0)
      break
    }
    case 0x01: {
      // 0x6fb0a0f9: incoming trade invitation dialog.
      if ((world._trade.tradeState ?? 0) !== 0) {
        tradeErrorCancel0x6FB09650()
        break
      }
      // 0x6fb0a108..0x6fb0a147: reject with C2S 0x4F subcmd=2 (keeping state=0) when holding a cursor
      // item (#11017), pause/esc/popup dialog ([0x6fbcbc08]), duplicate request dialog (0x6fb09ac0:
      // [0x6fbc77e8] != 0), or chat input ([0x6fbaad94]) is open.
      if (
        world._containers.cursor !== null ||
        world._tradeIncomingBlocked ||
        world._trade.pendingModal === 'request'
      ) {
        world._pendingTradeReplies.push({
          buttonId: ClickButtonId.TradeCancel,
          amount: 0,
        })
        break
      }
      if (!world._trade.panelOpen) {
        if (!checkTradeUi0x17Conflicts()) {
          break
        }
        if (!world.isSelfDead) {
          world._trade.panelOpen = true
        }
        if (world._trade.panelOpen) {
          world._trade.partnerGold = 0
          world._trade.selfGold = 0
        }
      }
      world._trade.tradeState = 2
      world._trade.active = false
      world._trade.pendingModal = 'request'
      initTradeInv0x6FB41070(0)
      break
    }
    case 0x02: {
      // 0x6fb0a2af: partner cancelled/declined trade.
      if (world._trade.selfAccepted || world._trade.partnerAccepted) {
        world.pushSoundRequest({ soundId: 3 })
      }
      world._trade.selfAccepted = false
      world._trade.partnerAccepted = false
      closeTrade0x6FB09740(0)
      break
    }
    case 0x05: {
      // 0x6fb0a2e7: partner accepted (requires UI 0x17 [0x6fbaaddc] open; NOT gated by acceptDisabled!).
      // Calls 0x6fb41070(1) BEFORE switching on tradeState (sets _inventoryMode=0x0b, clears both checkmarks
      // with sound 3 if either was set), then dispatches via sub-jump-table 0x6fb0a5a0 for states 3..7.
      if (!world._trade.panelOpen && !world._trade.active) {
        break
      }
      // D2Client.dll 0x6FB0A2F8: mov DWORD PTR ds:0x6fbc77f4, 0xffffffff
      world._trade.cancelPending = false
      world._trade.cancelStartedAtMs = undefined
      initTradeInv0x6FB41070(1)
      const st = world._trade.tradeState ?? 0
      if (st === 3 || st === 5) {
        // 0x6fb0a31f (st=3) / 0x6fb0a39d (st=5): both checkmarks cleared by 0x6fb41070(1) -> plays sound 1.
        const soundId = world._trade.selfAccepted || world._trade.partnerAccepted ? 3 : 1
        world._trade.tradeState = 5
        world.pushSoundRequest({ soundId })
        world._trade.selfAccepted = false
        world._trade.partnerAccepted = true
      } else if (st === 4) {
        // 0x6fb0a361 (st=4 -> 6): plays sound 1 (total [3, 1] since selfAccepted was cleared above).
        world._trade.tradeState = 6
        if (!(world._trade.selfAccepted && world._trade.partnerAccepted)) {
          world.pushSoundRequest({ soundId: 1 })
        }
        world._trade.selfAccepted = true
        world._trade.partnerAccepted = true
      } else if (st === 6 || st === 7) {
        // 0x6fb0a518: bare ret after 0x6fb41070(1) already cleared checkmarks & set mode 0x0b.
      } else {
        tradeErrorCancel0x6FB09650()
      }
      break
    }
    case 0x06: {
      // 0x6fb0a3d5: trade opened / unaccepted / offer updated (requires UI 0x17 [0x6fbaaddc] open).
      // Echoes C2S 0x4F subcmd=8 with selfGold ([0x6fbc77ec]), then calls 0x6fb41070(1) BEFORE switching
      // via sub-jump-table 0x6fb0a5b4 for tradeState 1..7 (state 2 or 0 -> 0x6fb09650 error-cancel).
      if (!world._trade.panelOpen && !world._trade.active) {
        break
      }
      world._pendingTradeReplies.push({
        buttonId: ClickButtonId.TradeGold,
        amount: world._trade.selfGold >>> 0,
      })
      // D2Client.dll 0x6FB0A402: mov DWORD PTR ds:0x6fbc77f4, 0xffffffff
      world._trade.cancelPending = false
      world._trade.cancelStartedAtMs = undefined
      initTradeInv0x6FB41070(1)
      const st = world._trade.tradeState ?? 0
      if (st === 1) {
        // 0x6fb0a473: wait -> open; zeroes partnerGold ([0x6fbc77fc]) & closes wait dialog.
        world._trade.partnerGold = 0
        world._trade.tradeState = 3
        world._trade.active = true
        world._trade.pendingModal = null
      } else if (st === 3 || st === 4 || st === 5 || st === 6 || st === 7) {
        // 0x6fb0a427 (st=7) / 0x6fb0a444 (st=3) / 0x6fb0a4c1 (st=4..6): checkmarks already cleared by 0x6fb41070(1).
        world._trade.tradeState = 3
        world._trade.active = true
        world._trade.pendingModal = null
      } else {
        // state 0 or state 2 -> 0x6fb0a4f6 -> 0x6fb09650 (keeps panelOpen, gold, items, mode 0x0b, state=7).
        tradeErrorCancel0x6FB09650()
      }
      break
    }
    case 0x09: {
      // 0x6fb0a09d: local player speech 0x17 ("not enough room"); does NOT clear accept checkmarks.
      const selfUnit = world.selfId !== 0 ? world.getUnit('player', world.selfId) : undefined
      playTradeNoRoomSpeech0x17(selfUnit)
      break
    }
    case 0x0a: {
      // 0x6fb0a0b0: trade partner ([0x6fbc77e4]) speech 0x17; does NOT clear accept checkmarks.
      const partnerUnit =
        world._trade.partnerId !== undefined
          ? world.getUnit('player', world._trade.partnerId)
          : undefined
      playTradeNoRoomSpeech0x17(partnerUnit)
      break
    }
    case 0x0c: {
      // 0x6fb09f03: set state=0 then closeTrade(0) (does not echo C2S 0x4F subcmd=2).
      world._trade.tradeState = 0
      closeTrade0x6FB09740(0)
      break
    }
    case 0x0d: {
      // 0x6fb09f16: set state=0 then closeTrade(1) (completed; does not echo C2S 0x4F subcmd=2).
      world._trade.tradeState = 0
      closeTrade0x6FB09740(1)
      break
    }
    case 0x0e: {
      // 0x6fb0a4ff: ONLY sets red lockout [0x6fbcbe74]=1; does NOT clear accept checkmarks.
      world._trade.acceptDisabled = true
      break
    }
    case 0x0f: {
      // 0x6fb0a50e: ONLY clears red lockout [0x6fbcbe74]=0.
      world._trade.acceptDisabled = false
      break
    }
    case BUTTON_ACTION_OPEN_STASH: {
      // 0x6fb09ef1 -> 0x6fb484a0 (stores [0x6fbcbc34]=0x0c at 0x6fb48751).
      world._inventoryMode = 0x0c
      world._npcInteraction = { ...world._npcInteraction, stashOpen: true, cubeOpen: false }
      break
    }
    case BUTTON_ACTION_CLOSE_STASH: {
      // 0x6fb09efa -> 0x6fb48320: only closes stash when [0x6fbcbc34] is 0x0C or 0x0D.
      if (world._inventoryMode === 0x0c || world._inventoryMode === 0x0d) {
        world._inventoryMode = 0
        world._npcInteraction = { ...world._npcInteraction, stashOpen: false }
      }
      break
    }
    case BUTTON_ACTION_OPEN_CUBE: {
      // 0x6fb09ee8 -> 0x6fb48070 (stores [0x6fbcbc34]=0x0e at 0x6fb482a7).
      world._inventoryMode = 0x0e
      world._npcInteraction = { ...world._npcInteraction, cubeOpen: true, stashOpen: false }
      break
    }
    case 0x03:
    case 0x04:
    case 0x07:
    case 0x08:
    case 0x0b:
    case 0x12:
    case 0x13:
    case 0x14:
    default:
      // 0x6fb0a518: bare ret no-op in D2Client jump table 0x6fb0a520.
      break
  }
}
