/**
 * Optimistic outgoing client command bookkeeping (`noteOutgoingCommandImpl`).
 */

import { ClickButtonId, type ClientCommand, type UnitRef } from '../../../netproto/index.ts'
import {
  overheadSpeechByteLength113c,
  overheadSpeechTtlMs113c,
} from '../../../common/chat/chat-113c.ts'
import { isSkillAllowedInTown } from '../../../common/skills/skills-meta.ts'
import { isTownLevel } from '../../../common/world/scene-population.ts'
import { OBJECT_IS_ATTACKABLE_SET_113C } from '../object-light.ts'
import { isTrackedQuestRejectObject113c } from '../quest-item-difficulty-qol.ts'
import { updateUnitDwFlags113c } from '../world-skill-missiles.ts'
import type { ClientWorldInternal } from '../world-skill-state-tables.ts'
import { findWorldItemById } from './shared-item-helpers.ts'
import { isSelfStaminaExhausted, UNITFLAG_SELECTABLE } from './shared-unit-helpers.ts'

export function noteOutgoingCommandImpl(
  this: ClientWorldInternal,
  cmd: ClientCommand,
  nowMs?: number,
  selfXOverride?: number,
  selfYOverride?: number,
): void {
  if (cmd && typeof cmd === 'object') {
    if (this._notedCommands.has(cmd)) return
    this._notedCommands.add(cmd)
  }
  const cur = this._npcInteraction
  const worldHasUnits = this.selfId !== 0 || this.areaId !== 0 || this._units.size > 0
  switch (cmd.type) {
    case 'NpcInit': {
      this._pendingMeleeAttack = null
      this._awaitingArtisanConfirmNpcId = null
      this._pendingQuestObjectInteract = null
      this._pendingQuestObjectInteract = null
      const targetUnitType = cmd.target.unitType ?? cmd.target.kind ?? 'monster'
      const resolvedUnitType: 1 | 2 =
        targetUnitType === 'object' || targetUnitType === 2 ? 2 : 1
      const targetUnit =
        resolvedUnitType === 2
          ? this.getUnit('object', cmd.target.id)
          : (this.getUnit(targetUnitType, cmd.target.id) ?? this.getUnit('monster', cmd.target.id))
      // D2Client.dll 0x6FAFBA20..0x6FAFBAC1 (D2CLIENT_InitNPCInteract): if pNpcUnit is NULL in the
      // active client unit table (unloaded via S2C 0x0A / 0x08 RoomHide), call D2CLIENT_CloseNPCInteract
      // (0x6FAF92F0) instead of arming g_bIsInteractingWithNPC (0x6FBC9721) on a missing unit (#2009).
      if (worldHasUnits && !targetUnit) {
        if (cur.npcId !== null) {
          this.npcMotion.setNpcInteractionLock(cur.npcId, false)
        }
        this._containers.clearShop()
        this._pendingWantsInteractUnitIds.delete(cmd.target.id)
        this._npcInteraction = {
          ...cur,
          npcId: null,
          infoNpcId: null,
          unitType: undefined,
          window: 'none',
          activeWindow: 'none',
          npcInfoRaw: undefined,
          npcTalkRaw: undefined,
          messages: undefined,
          allMessages: undefined,
          hadWantsInteract: undefined,
        }
        break
      }
      if (cur.npcId !== null && cur.npcId !== cmd.target.id) {
        this.npcMotion.setNpcInteractionLock(cur.npcId, false)
      }
      this.npcMotion.setNpcInteractionLock(cmd.target.id, true)
      const perNpcInfo = this._npcInfoByUnitId.get(cmd.target.id)
      const sameNpcInfo = cur.infoNpcId === cmd.target.id || cur.npcId === cmd.target.id
      const preserveArtisanWindow =
        cur.npcId === cmd.target.id &&
        (cur.unitType ?? 1) === resolvedUnitType &&
        (cur.activeWindow === 'imbue' ||
          cur.activeWindow === 'add_sockets' ||
          cur.activeWindow === 'personalize')
      this._npcInteraction = {
        ...cur,
        npcId: cmd.target.id,
        unitType: resolvedUnitType,
        infoNpcId: perNpcInfo ? cmd.target.id : sameNpcInfo ? cur.infoNpcId : undefined,
        window: preserveArtisanWindow ? cur.window : 'none',
        activeWindow: preserveArtisanWindow ? cur.activeWindow : 'none',
        npcInfoRaw: perNpcInfo?.npcInfoRaw ?? (sameNpcInfo ? cur.npcInfoRaw : undefined),
        messages: perNpcInfo?.messages ?? (sameNpcInfo ? cur.messages : undefined),
        allMessages: perNpcInfo?.allMessages ?? (sameNpcInfo ? cur.allMessages : undefined),
        hadWantsInteract:
          targetUnit?.wantsInteract === true ||
          this.getUnit('monster', cmd.target.id)?.wantsInteract === true ||
          this._pendingWantsInteractUnitIds.has(cmd.target.id) ||
          this._pre0x28WantsInteractUnitId === cmd.target.id
            ? true
            : undefined,
      }
      if (this._pre0x28WantsInteractUnitId === cmd.target.id) {
        this._pre0x28WantsInteractUnitId = null
      }
      this._pendingWantsInteractUnitIds.delete(cmd.target.id)
      if (targetUnit) {
        targetUnit.wantsInteract = false
      }
      const resolvedSelfId = this.selfId || (this.getUnit('player', 1) ? 1 : 0)
      if (resolvedSelfId !== 0) {
        if (targetUnit) {
          const selfUnit = this.ensureUnit('player', resolvedSelfId)
          selfUnit.targetUnit = cmd.target
          selfUnit.faceToward(targetUnit.x, targetUnit.y, false)
        }
      }
      break
    }
    case 'Interact': {
      this._pendingMeleeAttack = null
      const targetUnit = this.getUnit(cmd.target.unitType, cmd.target.id)
      if (
        targetUnit?.unitType === 'object' &&
        isTrackedQuestRejectObject113c(targetUnit.classId, targetUnit.mode ?? 0)
      ) {
        this._pendingQuestObjectInteract = {
          objectId: targetUnit.id,
          classId: targetUnit.classId,
          mode: targetUnit.mode ?? 0,
          sentAtMs: this.resolveEventNowMs(nowMs),
        }
      } else {
        this._pendingQuestObjectInteract = null
      }
      const isMonsterTarget =
        cmd.target.unitType === 1 ||
        cmd.target.unitType === 'monster' ||
        targetUnit?.unitType === 'monster'
      if (!isMonsterTarget) {
        this._pendingWantsInteractUnitIds.delete(cmd.target.id)
        if (targetUnit) {
          targetUnit.wantsInteract = false
        }
      }
      const resolvedSelfId = this.selfId || (this.getUnit('player', 1) ? 1 : 0)
      if (resolvedSelfId !== 0) {
        if (targetUnit) {
          const selfUnit = this.ensureUnit('player', resolvedSelfId)
          selfUnit.targetUnit = cmd.target
          selfUnit.faceToward(targetUnit.x, targetUnit.y, false)
          // D2Client.dll 0x6FADACBA..0x6FADAD83: for attackable objects (dwFlags & 0x04 or
          // Objects.txt IsAttackable0=1), predict client Skill 1 (Kick) — or Skill 0 (Attack) for
          // Compelling Orb (404 mode 0) / Hellforge (376 mode 2) — right before transmitting C2S 0x13.
          // Exception (0x6FADAD07..0x6FADAD2A): Hellforge (376) mode 0 (placing Soulstone) sends
          // C2S 0x13 and returns immediately without calling 0x6FB530C0 (no Kick or Attack).
          const targetObjMode = targetUnit.mode ?? 0
          if (
            targetUnit.unitType === 'object' &&
            !(targetUnit.classId === 376 && targetObjMode === 0) &&
            ((targetUnit.flags & 0x04) !== 0 || OBJECT_IS_ATTACKABLE_SET_113C.has(targetUnit.classId))
          ) {
            const predictedSkill =
              (targetUnit.classId === 404 && targetObjMode === 0) ||
              (targetUnit.classId === 376 && targetObjMode === 2)
                ? 0
                : 1
            this.applySkillCastToUnit(selfUnit, predictedSkill, targetUnit.x, targetUnit.y, 1, true, nowMs, false)
          }
        }
      }
      break
    }
    case 'OperateObject': {
      this._pendingMeleeAttack = null
      const opTarget = this.getUnit('object', cmd.objectId)
      if (opTarget && isTrackedQuestRejectObject113c(opTarget.classId, opTarget.mode ?? 0)) {
        this._pendingQuestObjectInteract = {
          objectId: opTarget.id,
          classId: opTarget.classId,
          mode: opTarget.mode ?? 0,
          sentAtMs: this.resolveEventNowMs(nowMs),
        }
      } else {
        this._pendingQuestObjectInteract = null
      }
      const resolvedSelfId = this.selfId || (this.getUnit('player', 1) ? 1 : 0)
      if (resolvedSelfId !== 0) {
        if (opTarget) {
          const selfUnit = this.ensureUnit('player', resolvedSelfId)
          selfUnit.faceToward(opTarget.x, opTarget.y, false)
          const opObjMode = opTarget.mode ?? 0
          if (
            !(opTarget.classId === 376 && opObjMode === 0) &&
            ((opTarget.flags & 0x04) !== 0 || OBJECT_IS_ATTACKABLE_SET_113C.has(opTarget.classId))
          ) {
            const predictedSkill =
              (opTarget.classId === 404 && opObjMode === 0) ||
              (opTarget.classId === 376 && opObjMode === 2)
                ? 0
                : 1
            this.applySkillCastToUnit(selfUnit, predictedSkill, opTarget.x, opTarget.y, 1, true, nowMs, false)
          }
        }
      }
      break
    }
    case 'TakeWarp':
    case 'WarpTo': {
      this._pendingMeleeAttack = null
      this._pendingQuestObjectInteract = null
      break
    }
    case 'NpcOpenTrade':
    case 'NpcOpenGamble': {
      const win = cmd.type === 'NpcOpenTrade' ? 'trade' : 'gamble'
      this._containers.clearShop()
      this._pendingGambleBuyCount = 0
      // D2Client.dll 0x6FAF8C80 (D2CLIENT_OpenNPCStore -> 0x6FAF6150 D2CLIENT_GetCurrentInteractingNPC):
      // when the NPC monster unit is absent from the active client unit table, abort opening the store (#2009).
      if (worldHasUnits && !this.getUnit('monster', cmd.npcId)) {
        if (cur.npcId !== null) {
          this.npcMotion.setNpcInteractionLock(cur.npcId, false)
        }
        this._npcInteraction = {
          ...cur,
          npcId: null,
          infoNpcId: null,
          unitType: undefined,
          window: 'none',
          activeWindow: 'none',
          npcInfoRaw: undefined,
          npcTalkRaw: undefined,
          messages: undefined,
          allMessages: undefined,
          hadWantsInteract: undefined,
        }
        break
      }
      this._inventoryMode = win === 'trade' ? 0x06 : 0x07
      this._npcInteraction = {
        ...cur,
        npcId: cmd.npcId,
        window: win,
        activeWindow: win,
      }
      break
    }
    case 'NpcEntityAction':
    case 'NpcAction':
      if (cmd.action === 0) {
        const curWin = cur.activeWindow ?? cur.window
        const npcUnit = cmd.npcId
          ? this.getUnit('monster', cmd.npcId)
          : cur.npcId
            ? this.getUnit('monster', cur.npcId)
            : undefined
        const isArtisanNpc =
          npcUnit?.classId === 154 || npcUnit?.classId === 511 || npcUnit?.classId === 512
        const isTravelComplement =
          !isArtisanNpc &&
          curWin !== 'imbue' &&
          curWin !== 'add_sockets' &&
          curWin !== 'personalize' &&
          (cmd.complement === 1 || cmd.complement === 40 || cmd.complement === 75 || cmd.complement === 109)
        const isCharsi =
          curWin === 'imbue' ||
          (npcUnit?.classId === 154 &&
            curWin !== 'trade' &&
            curWin !== 'gamble' &&
            !isTravelComplement) ||
          (curWin === 'none' &&
            !isTravelComplement &&
            (this._quests[3]! & 0x0002) !== 0 &&
            (npcUnit === undefined || npcUnit.classId === 154))
        if (curWin === 'imbue' || curWin === 'add_sockets' || curWin === 'personalize') {
          // D2Client.dll 0x6FB4F830 mode 1 (0x6FB4F926 -> 0x6FAF5FB0, C2S 0x38): the confirm sets
          // [0x6FBBB214] = 3 (0x6FB4F8CF..0x6FB4F8D4) and leaves the window open; only S2C 0x58
          // action 4 (back to state 2) or 6 / 7 (close) moves it on.
          this._awaitingArtisanConfirmNpcId = (cmd.npcId || cur.npcId) ?? null
          this._itemAcceptState = 3
        } else {
          if (isCharsi) {
            this._awaitingArtisanConfirmNpcId = (cmd.npcId || cur.npcId) ?? null
          }
          if (isCharsi || curWin === 'orifice') {
            this._npcInteraction = { ...cur, window: 'none', activeWindow: 'none' }
          }
        }
      } else if (cmd.action === 1 || cmd.action === 2 || cmd.action === 3) {
        if (worldHasUnits && !this.getUnit('monster', cmd.npcId)) {
          if (cur.npcId !== null) {
            this.npcMotion.setNpcInteractionLock(cur.npcId, false)
          }
          this._containers.clearShop()
          this._pendingGambleBuyCount = 0
          this._npcInteraction = {
            ...cur,
            npcId: null,
            infoNpcId: null,
            unitType: undefined,
            window: 'none',
            activeWindow: 'none',
            npcInfoRaw: undefined,
            npcTalkRaw: undefined,
            messages: undefined,
            allMessages: undefined,
            hadWantsInteract: undefined,
          }
          break
        }
        if (cmd.action === 1) {
          this._containers.clearShop()
          this._npcInteraction = { ...cur, npcId: cmd.npcId, window: 'trade', activeWindow: 'trade' }
        } else if (cmd.action === 2) {
          this._containers.clearShop()
          this._pendingGambleBuyCount = 0
          this._npcInteraction = { ...cur, npcId: cmd.npcId, window: 'gamble', activeWindow: 'gamble' }
        } else {
          this._npcInteraction = { ...cur, npcId: cmd.npcId, window: 'none', activeWindow: 'hire' }
        }
      }
      break
    case 'PlayNpcMessage': {
      const classId = cmd.classId ?? cmd.npcClassId ?? cmd.hcIdx
      if (classId !== undefined) {
        this.markNpcIntroPlayed(this.act, classId)
      }
      break
    }
    case 'QuestMessage': {
      const npcId = cmd.npcId
      if (npcId !== undefined && npcId !== 0) {
        this._pendingWantsInteractUnitIds.delete(npcId)
        const unit = this.getUnit('monster', npcId)
        if (unit) {
          unit.wantsInteract = false
        }
      }
      break
    }
    case 'NpcCancel': {
      this._awaitingArtisanConfirmNpcId = null
      this._pendingQuestObjectInteract = null
      this._itemAcceptState = 0
      if (this._inventoryMode === 0x06 || this._inventoryMode === 0x07 || this._inventoryMode === 0x13) {
        this._inventoryMode = 0
      }
      if (cur.npcId !== null) {
        this.npcMotion.setNpcInteractionLock(cur.npcId, false)
      }
      this._s2cReplayShopOpen = false
      this._containers.clearShop()
      // D2Client.dll 0x6FAF7B20 -> 0x6FAF6A60 + 0x6FAF7BF3: clear hireling candidate list
      // and active NPC message list ([0x6FBC3B10] = 0), and clear wait/idle timers.
      this._mercHireList.length = 0
      this._npcMessageList = null
      this.clearNpcTransactionWait113c()
      this.resetNihlathakIdleTimer113c()
      const cancelNpcId = cmd.npcId ?? cur.npcId
      if (cancelNpcId !== null && cancelNpcId !== undefined && cancelNpcId !== 0) {
        this._pendingWantsInteractUnitIds.delete(cancelNpcId)
        const unit = this.getUnit('monster', cancelNpcId)
        if (unit) {
          unit.wantsInteract = false
          // D2Client.dll 0x6FAF7BAD (`or ecx, 2`), 0x6FAF7C2B (`and ebx, ~0x40`), 0x6FAF7C35..0x6FAF7C57 (MONMODE_NEUTRAL = 1).
          updateUnitDwFlags113c(this, unit, 0x40, UNITFLAG_SELECTABLE)
          if (!unit.dead && unit.mode !== 0 && unit.mode !== 12) {
            unit.mode = 1
          }
        }
      }
      this._npcInteraction = {
        ...cur,
        npcId: null,
        infoNpcId: null,
        window: 'none',
        activeWindow: 'none',
        npcInfoRaw: undefined,
        npcTalkRaw: undefined,
        messages: undefined,
        allMessages: undefined,
        hadWantsInteract: undefined,
      }
      this.pushSoundRequest({ kind: 'speech-stop' })
      break
    }
    case 'StaffInOrifice': {
      this._awaitingArtisanConfirmNpcId = null
      this._pendingQuestObjectInteract = null
      if (cmd.state === 3) {
        // D2Client.dll 0x6FB4F830 mode 0: the confirm (C2S 0x44 with state 3 at 0x6FB4F913) sets
        // [0x6FBBB214] = 3 and leaves the Orifice window open until S2C 0x58 action 4 or 5.
        this._itemAcceptState = 3
        break
      }
      // D2Client.dll 0x6FB501FC -> 0x6FB4F9E0: clear item-accept state and inventory mode 0x13
      // on non-confirm Orifice exit/auto-cancel (matching NpcCancel).
      this._itemAcceptState = 0
      if (this._inventoryMode === 0x13) {
        this._inventoryMode = 0
      }
      this._npcInteraction = {
        ...cur,
        npcId: null,
        window: 'none',
        activeWindow: 'none',
      }
      break
    }
    case 'ClickButton': {
      const buttonId = cmd.buttonId ?? cmd.button ?? 0
      if (buttonId === ClickButtonId.CloseStash) {
        if (this._inventoryMode === 0x0c || this._inventoryMode === 0x0d) {
          this._inventoryMode = 0
        }
        this._npcInteraction = { ...cur, stashOpen: false }
      } else if (buttonId === ClickButtonId.CloseCube) {
        if (this._inventoryMode === 0x0e) {
          this._inventoryMode = 0
        }
        this._npcInteraction = { ...cur, cubeOpen: false }
      } else if (buttonId === ClickButtonId.TradeAccept) {
        // D2Client.dll 0x6fb0999b: target accepts incoming invitation -> state=3, panel open.
        this._trade.pendingModal = null
        this._trade.panelOpen = true
        this._trade.tradeState = 3
      } else if (buttonId === ClickButtonId.TradeOk) {
        // D2Client.dll 0x6FB09600 (0x6FB0961B / 0x6FB0963C): Accept sets tradeState = 7 and
        // unconditionally clears [0x6FBC77F4] = 0xFFFFFFFF (cancelStartedAtMs = undefined).
        this._trade.cancelPending = false
        this._trade.cancelStartedAtMs = undefined
        if (!this._trade.acceptDisabled) {
          this._trade.selfAccepted = true
          this._trade.tradeState = 7
        }
      } else if (buttonId === ClickButtonId.TradeUnaccept) {
        // D2Client.dll 0x6FB095C0 (0x6FB095E9): unconditionally reset gTradeState ([0x6FBCC2CC]) to 3.
        this._trade.selfAccepted = false
        this._trade.tradeState = 3
      } else if (buttonId === ClickButtonId.TradeGold) {
        // D2Client.dll 0x6fb096a8..0x6fb096b5: ignore local TradeGold updates while tradeState is 4, 5, or 6.
        const st = this._trade.tradeState ?? 0
        if (st === 4 || st === 5 || st === 6) {
          break
        }
        const offeredGold = (cmd as typeof cmd & { readonly complement?: number }).complement ?? cmd.amount ?? 0
        this._trade.selfGold = Math.max(0, Math.floor(Number(offeredGold) || 0))
        this._trade.selfAccepted = false
      } else if (buttonId === ClickButtonId.TradeCancel) {
        // D2Client.dll 0x6FB09650 (0x6FB0967B..0x6FB09695): when gTradeState != 7, set cancel-pending
        // flag [0x6FBC77F8]=1, snapshot GetTickCount() into [0x6FBC77F4] (30s timeout in 0x6FB09830),
        // and transition tradeState=7 without destroying the trade view before S2C 0x77 0x0C arrives.
        this._trade.pendingModal = null
        if (this._trade.tradeState !== 7) {
          this._trade.cancelPending = true
          this._trade.cancelStartedAtMs = Date.now()
          this._trade.tradeState = 7
        }
      }
      break
    }
    case 'Resurrect':
      this._pendingMeleeAttack = null
      break
    case 'WaypointGo':
      this._waypointOpen = false
      this._waypointUnitId = null
      break
    case 'SelectSkill': {
      const selSkill = cmd.skill ?? 0
      if (selSkill > 0 && this._self.skillEntries.has(selSkill)) {
        const entry = this._self.skillEntries.get(selSkill)!
        const eff = (entry.baseLevel ?? entry.level ?? 0) + (entry.bonus ?? 0)
        const charges = Math.max(
          this._self.skillCharges.get(selSkill) ?? 0,
          this._self.skillQuantities.get(selSkill) ?? 0,
        )
        if (eff <= 0 && charges <= 0 && (cmd.itemId === undefined || cmd.itemId === 0xffffffff)) {
          break
        }
      }
      if (cmd.hand === 'left') {
        this._self.leftSkill = selSkill
        this._self.leftSkillItemId = cmd.itemId
      } else {
        this._self.rightSkill = selSkill
        this._self.rightSkillItemId = cmd.itemId
        this.syncSelfRightHandAuraState(selSkill)
      }
      break
    }
    case 'AssignSkillHotkey': {
      this.assignSkillHotkey(cmd.slot, cmd.hand, cmd.skill, cmd.itemId)
      break
    }
    case 'RunToggle': {
      this._self.runMode = cmd.run
      break
    }
    case 'Move':
    case 'WalkToLocation':
    case 'RunToLocation':
    case 'MoveToUnit':
    case 'WalkToTarget':
    case 'RunToTarget': {
      this._pendingMeleeAttack = null
      this._pendingQuestObjectInteract = null
      const isWalk =
        isSelfStaminaExhausted(this) ||
        cmd.type === 'WalkToLocation' ||
        cmd.type === 'WalkToTarget' ||
        (cmd.type === 'Move' && cmd.run === false) ||
        (cmd.type === 'MoveToUnit' && cmd.run === false)
      const nextMode = isWalk ? (isTownLevel(this.areaId) ? 6 : 2) : 3
      if (this.selfId !== 0) {
        const selfUnit = this.getUnit('player', this.selfId)
        if (selfUnit) {
          this.clearUnitCastState(selfUnit)
          selfUnit.moveMode = isWalk ? 'walk' : 'run'
          if (!selfUnit.dead) {
            selfUnit.mode = nextMode
          }
        }
      }
      if (!this._self.isDead) {
        this._self.mode = nextMode
        this._self.moving = true
      }
      this._self.castState = undefined
      break
    }
    case 'SkillAt':
    case 'CastLeftSkillOnLocation':
    case 'CastRightSkillOnLocation': {
      this._pendingMeleeAttack = null
      this._pendingQuestObjectInteract = null
      const isRight =
        cmd.type === 'CastRightSkillOnLocation' || (cmd.type === 'SkillAt' && cmd.hand === 'right')
      const hand: 'left' | 'right' = isRight ? 'right' : 'left'
      const fallback = this._pendingSkillFallback0x6FAC9030
      this._pendingSkillFallback0x6FAC9030 = null
      const useFallback = fallback !== null && fallback.hand === hand
      const skillId = useFallback ? fallback.skillId : isRight ? this._self.rightSkill : this._self.leftSkill
      const isFromItem = useFallback ? fallback.itemGuid !== 0xffffffff : this.isSelectedSkillFromItem(isRight)
      if (isTownLevel(this.areaId) && !isSkillAllowedInTown(skillId)) {
        break
      }
      const targetX = cmd.type === 'SkillAt' ? cmd.at.x : cmd.x
      const targetY = cmd.type === 'SkillAt' ? cmd.at.y : cmd.y
      const now = this.resolveEventNowMs(nowMs)
      if (this.selfId !== 0) {
        const selfUnit = this.ensureUnit('player', this.selfId)
        // D2Client.dll 0x6FACA13B..0x6FACA150 (SendSkillPacket): increment player base stat 0x148 (328) on every skill packet sent.
        const nextSkillSeq = ((selfUnit.stats.getBase(328) ?? 0) + 1) | 0
        selfUnit.stats.set(328, nextSkillSeq)
        this._self.stats.set(328, nextSkillSeq)
        if (selfXOverride !== undefined && selfYOverride !== undefined) {
          selfUnit.x = selfXOverride
          selfUnit.y = selfYOverride
          this._self.x = selfXOverride
          this._self.y = selfYOverride
        }
        // A location cast has no target unit (CltDo18 0x6FAC5C40 reads it via 0x6FB55F70: none → mode 2).
        selfUnit.targetUnit = undefined
        const isBusyActiveCast =
          selfUnit.castState &&
          selfUnit.castState.skillId === skillId &&
          now < selfUnit.castState.untilMs
        if (!isBusyActiveCast) {
          this._lastLocalCastSkillId = skillId
          this._lastLocalCastAtMs = now
          this.applySkillCastToUnit(selfUnit, skillId, targetX, targetY, 1, true, nowMs, isFromItem)
        } else if ((skillId === 41 || skillId === 230) && selfUnit.castState) {
          // 1.13c continuous channeling skills (#41 Inferno, #230 Arctic Blast):
          // Sustain the active channel and aim toward the cursor without restarting wind-up frames.
          this._lastLocalCastSkillId = skillId
          this._lastLocalCastAtMs = now
          selfUnit.castState.targetX = targetX
          selfUnit.castState.targetY = targetY
          selfUnit.castState.untilMs = Math.max(selfUnit.castState.untilMs, now + 240)
          selfUnit.castState.durationMs = Math.max(
            selfUnit.castState.durationMs ?? 0,
            (selfUnit.castState.elapsedMs ?? 0) + 240,
          )
          selfUnit.modeUntilMs = selfUnit.castState.untilMs
          selfUnit.modeDurationMs = selfUnit.castState.durationMs
          selfUnit.faceToward(targetX, targetY, false)
          this._self.castState = selfUnit.castState
        }
      } else {
        this._lastLocalCastSkillId = skillId
        this._lastLocalCastAtMs = now
      }
      break
    }
    case 'SkillOn':
    case 'CastLeftSkillOnTarget':
    case 'CastRightSkillOnTarget': {
      this._pendingQuestObjectInteract = null
      const isRight =
        cmd.type === 'CastRightSkillOnTarget' || (cmd.type === 'SkillOn' && cmd.hand === 'right')
      const hand: 'left' | 'right' = isRight ? 'right' : 'left'
      const fallback = this._pendingSkillFallback0x6FAC9030
      this._pendingSkillFallback0x6FAC9030 = null
      const useFallback = fallback !== null && fallback.hand === hand
      const skillId = useFallback ? fallback.skillId : isRight ? this._self.rightSkill : this._self.leftSkill
      const isFromItem = useFallback ? fallback.itemGuid !== 0xffffffff : this.isSelectedSkillFromItem(isRight)
      if (isTownLevel(this.areaId) && !isSkillAllowedInTown(skillId)) {
        break
      }
      if (this.selfId !== 0) {
        const selfUnitSeq = this.ensureUnit('player', this.selfId)
        const nextSkillSeq = ((selfUnitSeq.stats.getBase(328) ?? 0) + 1) | 0
        selfUnitSeq.stats.set(328, nextSkillSeq)
        this._self.stats.set(328, nextSkillSeq)
      }
      const isShift = cmd.type === 'SkillOn' && cmd.shift === true
      const targetRef: UnitRef =
        cmd.type === 'SkillOn' ? cmd.target : { unitType: cmd.unitKind, id: cmd.unitId }
      const targetUnit = this.getUnit(targetRef.unitType, targetRef.id)
      const targetX = targetUnit?.x ?? this._self.x
      const targetY = targetUnit?.y ?? this._self.y
      const now = this.resolveEventNowMs(nowMs)

      // 1.13c sub_6FC836D0 (D2Game/src/PLAYER/PlrMsg.cpp:1018-1033):
      // When casting an unshifted melee skill (D2Common_11016 == 1) on a target unit that is
      // outside UNITS_IsInMeleeRange, the player walks/runs toward the target first and only
      // enters the attack animation once within melee range (sub_6FC7F780).
      if (
        !isShift &&
        targetUnit !== undefined &&
        (targetUnit.x !== 0 || targetUnit.y !== 0) &&
        this.isSelfMeleeSkill(skillId) &&
        !this.isTargetInSelfMeleeRange(targetUnit, selfXOverride, selfYOverride)
      ) {
        const existingPending = this._pendingMeleeAttack
        if (
          !existingPending ||
          existingPending.skillId !== skillId ||
          existingPending.hand !== hand ||
          existingPending.target.unitType !== targetRef.unitType ||
          existingPending.target.id !== targetRef.id
        ) {
          this._pendingMeleeAttack = {
            skillId,
            hand,
            target: targetRef,
            startedAtMs: now,
          }
        }
        if (this.selfId !== 0) {
          const selfUnit = this.ensureUnit('player', this.selfId)
          this.clearUnitCastState(selfUnit)
          this._self.castState = undefined
          selfUnit.targetUnit = targetRef
          if (selfXOverride !== undefined && selfYOverride !== undefined) {
            selfUnit.x = selfXOverride
            selfUnit.y = selfYOverride
            this._self.x = selfXOverride
            this._self.y = selfYOverride
          }
          if (!this.skipSelfTurnStep) {
            selfUnit.targetX = targetUnit.x
            selfUnit.targetY = targetUnit.y
          }
          selfUnit.faceToward(targetUnit.x, targetUnit.y, false)
          const inTown = isTownLevel(this.areaId)
          const isWalk = inTown || isSelfStaminaExhausted(this) || selfUnit.moveMode === 'walk'
          selfUnit.moveMode = isWalk ? 'walk' : 'run'
          if (!selfUnit.dead) {
            selfUnit.mode = isWalk ? (inTown ? 6 : 2) : 3
          }
        }
        break
      }

      this._pendingMeleeAttack = null
      if (this.selfId !== 0) {
        const selfUnit = this.ensureUnit('player', this.selfId)
        if (selfXOverride !== undefined && selfYOverride !== undefined) {
          selfUnit.x = selfXOverride
          selfUnit.y = selfYOverride
          this._self.x = selfXOverride
          this._self.y = selfYOverride
        }
        selfUnit.targetUnit = targetRef
        const isBusyActiveCast =
          selfUnit.castState &&
          selfUnit.castState.skillId === skillId &&
          now < selfUnit.castState.untilMs
        if (!isBusyActiveCast) {
          this._lastLocalCastSkillId = skillId
          this._lastLocalCastAtMs = now
          this.applySkillCastToUnit(selfUnit, skillId, targetX, targetY, 1, true, nowMs, isFromItem)
        } else if ((skillId === 41 || skillId === 230) && selfUnit.castState) {
          this._lastLocalCastSkillId = skillId
          this._lastLocalCastAtMs = now
          selfUnit.castState.targetX = targetX
          selfUnit.castState.targetY = targetY
          selfUnit.castState.untilMs = Math.max(selfUnit.castState.untilMs, now + 240)
          selfUnit.castState.durationMs = Math.max(
            selfUnit.castState.durationMs ?? 0,
            (selfUnit.castState.elapsedMs ?? 0) + 240,
          )
          selfUnit.modeUntilMs = selfUnit.castState.untilMs
          selfUnit.modeDurationMs = selfUnit.castState.durationMs
          selfUnit.faceToward(targetX, targetY, false)
          this._self.castState = selfUnit.castState
        }
      } else {
        this._lastLocalCastSkillId = skillId
        this._lastLocalCastAtMs = now
      }
      break
    }
    case 'BeltRemove': {
      this._pendingBeltPickupItemIds.add(cmd.itemId >>> 0)
      break
    }
    case 'BeltUse': {
      this._pendingBeltPickupItemIds.delete(cmd.itemId >>> 0)
      break
    }
    case 'NpcBuy': {
      // D2Client.dll 0x6faf7039: normal NPC shop send stamps [0x6fbd2309] only (not abort globals [0x6fbd2301/05]).
      const tNow = this.resolveEventNowMs(nowMs)
      this._npcShopLastSendMs = tNow
      this.armNpcTransactionWait113c(nowMs)
      // 0x32 with the gamble bit: the next unidentified item the server places into the inventory is the
      // purchased one (D2Game `dwBoughtItemId`), which 0x37 IdentifyFromGamble then identifies (#1006).
      if (cmd.gamble) this._pendingGambleBuyCount = (this._pendingGambleBuyCount ?? 0) + 1
      break
    }
    case 'NpcSell': {
      // D2Client.dll 0x6faf7039: normal send stamps [0x6fbd2309] only.
      // Only the missing-item abort path (0x6faf6fd5 -> 0x6faf71b6..0x6faf71d6) writes [0x6fbd2301]
      // and increments [0x6fbd2305] (unexpected cursor desync 0x6faf8542 uses world.noteNpcShopTxAbort).
      const tNow = this.resolveEventNowMs(nowMs)
      this._npcShopLastSendMs = tNow
      const sellItemId = cmd.itemId >>> 0
      const hasItem =
        findWorldItemById(this._containers, sellItemId, this) !== undefined ||
        this.getUnit('item', sellItemId) !== undefined
      if (!hasItem) {
        this.noteNpcShopTxAbort(tNow)
      } else {
        this.armNpcTransactionWait113c(nowMs)
      }
      break
    }
    case 'NpcGamble':
    case 'NpcRepairItem':
    case 'NpcRepairAll':
    case 'NpcIdentifyAll':
    case 'NpcResurrectMerc':
    case 'MercResurrect':
    case 'HireMerc':
    case 'MercHire': {
      this.armNpcTransactionWait113c(nowMs)
      break
    }
    case 'OverheadChat': {
      const resolvedSelfId = this.selfId || (this.getUnit('player', 1) ? 1 : 0)
      if (resolvedSelfId !== 0) {
        const selfUnit = this.ensureUnit('player', resolvedSelfId)
        const cleaned = cmd.text.trim()
        if (cleaned.length > 0) {
          const tNow = this.resolveEventNowMs(nowMs)
          const ttlMs = overheadSpeechTtlMs113c(overheadSpeechByteLength113c(cleaned))
          selfUnit.overheadText = cleaned
          selfUnit.overheadExpireMs = tNow + ttlMs
          ;(selfUnit as { _overheadTtlMs?: number | undefined })._overheadTtlMs = ttlMs
          selfUnit.overheadColor = 0
        } else {
          selfUnit.overheadText = undefined
          selfUnit.overheadExpireMs = undefined
          selfUnit.overheadColor = undefined
        }
      }
      break
    }
    case 'Chat': {
      if (cmd.whisperTo && cmd.whisperTo.trim()) {
        this.recordOutgoingWhisperTarget(cmd.whisperTo)
      }
      break
    }
    default:
      break
  }
}
