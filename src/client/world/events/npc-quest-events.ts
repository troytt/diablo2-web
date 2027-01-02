/**
 * NPC interaction, transaction, waypoint, quest, corpse-assign, and Charsi imbue handlers.
 */

import {
  MONSTATS_HCIDX_COUNT,
  wireUnitTypeId,
  type ItemData,
  type UnitType,
  type UnitTypeId,
} from '../../../netproto/index.ts'
import { CANONICAL_NPC_MSG_ID_TO_TBL_KEY } from '../../../common/data/canonical-npc-dialog-table.ts'
import { resolveTblKey } from '../../../common/data/canonical-tbl-strings.ts'
import { overheadSpeechTtlMs113c } from '../../../common/chat/chat-113c.ts'
import {
  imbueItemData113c,
  isEligibleForCharsiImbue113c,
  type CharsiImbueOptions,
} from '../../../common/items/item-bridge.ts'
import { MONSTATS_113C_ROWS } from '../../../common/units/monstats-113c-data.ts'
import { makeUnitKey } from '../client-unit.ts'
import { addLocalSystemMessageImpl } from '../world-chat-social.ts'
import { updateUnitDwFlags113c } from '../world-skill-missiles.ts'
import type { ChatLogEntry, ClientWorldInternal } from '../world-skill-state-tables.ts'
import type { NpcEventInput, ServerEventOf } from './event-types.ts'
import { findWorldItemById } from './shared-item-helpers.ts'
import { findRosterEntry0x6FB4D630, UNITFLAG_SELECTABLE } from './shared-unit-helpers.ts'

/** `D2Unit.dwFlags` (`+0xC4`) bit 9 set on hirelings (`0x6fafef6d: |= 0x202`) and skipped by S2C `0xAB` (`0x6fb5d0db`). */

const UNITFLAG_HIRELING_0x200 = 0x00000200

/** Resolve a `.tbl` string by 1.13c NPC/object message stringId (`0x6fb2c8f0` / `0x6fb2d200` / `0x6fb2deef`). */

function resolveNpcMsgTexts113c(
  stringId: number,
  displayLang: 'ENG' | 'CHI',
): { readonly text: string; readonly textEn: string; readonly textZh: string } {
  if (stringId <= 0) return { text: '', textEn: '', textZh: '' }
  const tblKey = CANONICAL_NPC_MSG_ID_TO_TBL_KEY[stringId]
  const idKey = `string#${stringId}`
  const textEn = (tblKey ? resolveTblKey(tblKey, 'ENG') : undefined) ?? resolveTblKey(idKey, 'ENG') ?? ''
  const textZh = (tblKey ? resolveTblKey(tblKey, 'CHI') : undefined) ?? resolveTblKey(idKey, 'CHI') ?? textEn
  const text = displayLang === 'ENG' ? textEn : textZh
  return { text, textEn, textZh }
}

/** `D2Client.dll 0x6fb2d850`: enqueue a localized system chat line from a `.tbl` string index (`S2C 0x5D` `q=3/15`). */

function pushQuestTblChatMessage0x6FB2D850(
  world: ClientWorldInternal,
  stringId: number,
  color: number,
): void {
  const key = `string#${stringId}`
  const en = resolveTblKey(key, 'ENG') ?? ''
  const zh = resolveTblKey(key, 'CHI') ?? en
  const displayText = world.lang === 'ENG' ? en : zh
  if (!displayText) return
  const entry = addLocalSystemMessageImpl.call(world, displayText, color)
  const patched: ChatLogEntry = {
    ...entry,
    source: 'd2gs',
    formattedEn: en,
    formattedZh: zh,
  }
  const logIdx = world._chatLog.lastIndexOf(entry)
  if (logIdx >= 0) world._chatLog[logIdx] = patched
  const streamLen = world._activeChatStream.length
  if (streamLen > 0 && world._activeChatStream[streamLen - 1]?.id === entry.id) {
    world._activeChatStream[streamLen - 1] = { ...patched }
  }
}

export function executeCharsiImbueImpl(
  this: ClientWorldInternal,
  itemId?: number,
  _npcId?: number,
  options?: CharsiImbueOptions & { readonly force?: boolean },
): ItemData | null {
  const q3 = this._quests[3] ?? this._gameQuestLog[3] ?? 0
  const isImbueWindowOpen =
    Boolean(options?.force) ||
    this._npcInteraction.window === 'imbue' ||
    this._npcInteraction.activeWindow === 'imbue' ||
    this._awaitingArtisanConfirmNpcId !== null
  if (!isImbueWindowOpen && (q3 & 0x0001) !== 0 && (q3 & 0x0002) === 0) {
    return null
  }
  if (this._hasQuestInfo && !isImbueWindowOpen && (q3 & 0x0002) === 0) {
    return null
  }

  const targetId =
    typeof itemId === 'number' && Number.isFinite(itemId) && itemId > 0
      ? itemId
      : this._containers.cursor?.id
  const targetItem =
    (targetId !== undefined ? this._containers.allById.get(targetId) : undefined) ??
    (this._containers.cursor && (targetId === undefined || this._containers.cursor.id === targetId)
      ? this._containers.cursor
      : undefined)
  if (!targetItem || !isEligibleForCharsiImbue113c(targetItem, options?.dropTables)) {
    return null
  }

  const rawLvl = this._self.stats.get(12) ?? this._self.level
  const playerLevel =
    typeof rawLvl === 'number' && Number.isFinite(rawLvl) && rawLvl > 0 ? Math.trunc(rawLvl) : 8

  const imbued = imbueItemData113c(targetItem, playerLevel, options)
  this._containers.removeItemById(targetItem.id)
  this._containers.applyItemEvent(0x02, imbued, 'cursor', this.selfId)
  this._lastOptimisticImbuedItem = imbued

  const nextQ3 = ((this._quests[3] ?? 0) & ~0x0002) | 0x0001
  this._quests[3] = nextQ3
  if ((this._gameQuests[3] ?? 0) !== 0 || !this._hasPlayerQuests) {
    this._gameQuests[3] = ((this._gameQuests[3] ?? 0) & ~0x0002) | 0x0001
    this._gameQuestLog[3] = this._gameQuests[3]!
  }
  this._hasQuestInfo = true

  this._npcInteraction = {
    ...this._npcInteraction,
    npcId: null,
    infoNpcId: null,
    window: 'none',
    activeWindow: 'none',
  }
  return imbued
}

export function handleNpc(world: ClientWorldInternal, ev: NpcEventInput): void {
  const targetId = ev.npcId ?? ev.unitId ?? ev.npcUnitId
  if (ev.kind === 'heal' && targetId !== undefined) {
    // S2C 0xAB UpdateUnitLife (D2Client.dll 0x6fb5d0b0):
    // 1. Lookup unit via 0x6fb54e20; NULL -> return without mutating party/merc/pets/npcMotion (0x6fb5d0d1).
    // 2. Reject local player `[0x6fbcbbfc]` (0x6fb5d0d9).
    // 3. Reject `([unit+0xC4] >> 9) & 1 != 0` (`UNITFLAG_HIRELING_0x200`, set by 0x81 -> 0x6fafef6d; 0x6fb5d0db..0x6fb5d0eb).
    // 4. Monster (`type == 1`): `D2Common.#10887(unit, 6, life128 << 8, 0)` (0x6fb5d0f2..0x6fb5d104); never revives.
    // 5. Other types: lookup roster `0x6fb4d630(unitId)` and write `[roster+0x14] = (life128 * 100) >> 7` (0x6fb5d105..0x6fb5d128).
    const resolvedType =
      ev.unitType === undefined
        ? (1 as UnitTypeId)
        : typeof ev.unitType === 'number'
          ? wireUnitTypeId(ev.unitType)
          : (ev.unitType as UnitType)
    const unit = resolvedType !== undefined ? world.getUnit(resolvedType, targetId) : undefined
    if (!unit) return
    if (unit.unitType === 'player' && world.selfId !== 0 && unit.id === world.selfId) return
    const motionUnit = unit.unitType === 'monster' ? world.npcMotion.getUnit(targetId) : undefined
    if (
      ((unit.flags ?? 0) & UNITFLAG_HIRELING_0x200) !== 0 ||
      ((motionUnit?.dwFlags ?? 0) & UNITFLAG_HIRELING_0x200) !== 0
    ) {
      return
    }
    const life128 = (ev.result ?? ev.lifePct ?? 0) & 0xff
    if (unit.unitType === 'monster') {
      unit.stats.set(6, life128 << 8)
      unit.lifePct = life128
      if (motionUnit) {
        motionUnit.lifeByte = life128
      }
      if (world._merc && world._merc.mercId === targetId) {
        world._merc.lifePct = life128
        world._merc.lifePctScale = 128
      }
      const pet = world._pets.get(targetId)
      if (pet) {
        pet.lifePct = life128
        pet.lifePctScale = 128
      }
    } else if ((targetId >>> 0) !== 0xffffffff) {
      const member = world._party.get(targetId)
      if (member) {
        world._party.set(targetId, { ...member, lifePct: ((life128 * 100) >> 7) & 0xff })
      }
    }
  } else if (ev.kind === 'info') {
    // D2Client.dll 0x6fb5d680 -> 0x6fb2de50 (3-way dispatch on pkt[1] unitType):
    const rawUnitType = ev.unitType ?? 1
    const rawSlot0 = (ev.allMessages?.[0] ?? ev.messages?.[0]) as
      | { readonly menu?: number | undefined; readonly stringId?: number | undefined }
      | undefined
    const displayLang = world.lang

    if (rawUnitType === 2) {
      // Branch 2: UNIT_OBJECT (0x6fb2df2f..0x6fb2df91) — reads slot[0] unconditionally (no count/menu/unitId/pUnit gates).
      const obj = targetId !== undefined ? world.getUnit('object', targetId) : undefined
      const slot0Menu = (rawSlot0?.menu ?? 0) & 0xff
      const slot0StringId = (rawSlot0?.stringId ?? 0) & 0xffff
      const resolved = resolveNpcMsgTexts113c(slot0StringId, displayLang)
      if (slot0Menu === 3) {
        // 0x6fb2df47: cmp BYTE PTR [edi+0x8], 3 -> call 0x6fb2c8f0(u16@0xa) standalone banner ([0x6fbc3a60]).
        world._standaloneObjectBanner = {
          seq: ++world._standaloneObjectBannerSeq,
          stringId: slot0StringId,
          text: resolved.text,
          textEn: resolved.textEn,
          textZh: resolved.textZh,
        }
      } else {
        // 0x6fb2df5e: [0x6fbc3af4] = pUnit ? u16(classId) : 0; [0x6fbc3ac6] = unitId; call 0x6fb2d200(u16@0xa, 1).
        const objUnitId = (targetId ?? 0) >>> 0
        world._objectSpeechDialog = {
          seq: ++world._objectSpeechDialogSeq,
          unitId: objUnitId,
          objectClassId: obj ? obj.classId & 0xffff : 0,
          stringId: slot0StringId,
          menu: slot0Menu,
          text: resolved.text,
          textEn: resolved.textEn,
          textZh: resolved.textZh,
        }
        const objMessages =
          slot0StringId > 0 ? [{ menu: slot0Menu, stringId: slot0StringId }] : []
        if (objUnitId !== 0) {
          world._npcInfoByUnitId.set(objUnitId, {
            npcInfoRaw: ev.raw,
            messages: objMessages,
            allMessages: ev.allMessages,
          })
        }
        world._npcInteraction = {
          ...world._npcInteraction,
          npcId: objUnitId,
          infoNpcId: objUnitId,
          unitType: 2,
          window: 'none',
          activeWindow: 'none',
          npcInfoRaw: ev.raw,
          messages: objMessages,
          allMessages: ev.allMessages,
        }
      }
      return
    }

    if (rawUnitType !== 1) {
      // Branch 3: unitType !== 1 && unitType !== 2 (0x6fb2df92..0x6fb2dfac):
      // Free & null gpNpcMessageList ([0x6fbc3b10] = 0); do NOT write _npcInfoByUnitId or npcId/infoNpcId/unitType.
      world._npcMessageList = null
      world._npcInteraction = {
        ...world._npcInteraction,
        npcInfoRaw: undefined,
        messages: undefined,
        allMessages: undefined,
      }
      return
    }

    // Branch 1: UNIT_MONSTER (0x6fb2de59..0x6fb2df2e)
    const count =
      typeof ev.count === 'number'
        ? Math.max(0, Math.min(8, ev.count))
        : Array.isArray(ev.messages)
          ? Math.min(8, ev.messages.length)
          : 0
    const monsterUnit = targetId !== undefined ? world.getUnit('monster', targetId) : undefined
    // 0x6fb2dedb: only when monster is found AND count === 1 AND slot[0].menu === 3 -> unit overhead [esi+0xa4].
    if (monsterUnit && count === 1 && rawSlot0?.menu === 3) {
      const strId = (rawSlot0.stringId ?? 0) & 0xffff
      monsterUnit.overheadText = undefined
      monsterUnit.overheadExpireMs = undefined
      if (strId > 0) {
        const { text: overhead } = resolveNpcMsgTexts113c(strId, displayLang)
        if (overhead) {
          const tNow = world._worldClockMs !== undefined && world._worldClockMs > 0 ? world._worldClockMs : Date.now()
          // D2Client.dll 0x6FB2DEF9..0x6FB2DF23: the overhead struct is built from
          // sprintf("%d", stringId) (format at 0x6FB8057C), so #10454 measures the decimal id.
          const ttlMs = overheadSpeechTtlMs113c(String(strId).length)
          monsterUnit.overheadText = overhead
          monsterUnit.overheadExpireMs = tNow + ttlMs
          ;(monsterUnit as { _overheadTtlMs?: number | undefined })._overheadTtlMs = ttlMs
          monsterUnit.overheadColor = 0
          ;(monsterUnit as { _overheadElapsedMs?: number | undefined })._overheadElapsedMs = 0
        }
      }
      return
    }

    // 0x6fb2de84: free old gpNpcMessageList, alloc new, load `count` slots (D2Common.#10485 asserts
    // count < 8, i.e. 0..7 valid across the 8 wire slots), and sort ascending strictly by wStringId
    // (D2Common.#10151 -> comparator 0x6fd8d040: `cmp WORD PTR [ecx], WORD PTR [edx]`).
    const rawSource = Array.isArray(ev.allMessages)
      ? ev.allMessages.slice(0, count)
      : Array.isArray(ev.messages)
        ? ev.messages.slice(0, count)
        : []
    const listEntries: Array<{ readonly menu: number; readonly stringId: number }> = rawSource.map(
      (m: { readonly menu?: number | undefined; readonly stringId: number }) => ({
        menu: (m.menu ?? 0) & 0xff,
        stringId: (m.stringId ?? 0) & 0xffff,
      }),
    )
    listEntries.sort((a, b) => a.stringId - b.stringId)
    world._npcMessageList = listEntries

    const slicedMessages =
      typeof ev.count === 'number' && Array.isArray(ev.messages)
        ? ev.messages.slice(0, Math.max(0, ev.count))
        : ev.messages
    const validMessages = Array.isArray(slicedMessages)
      ? slicedMessages.filter(
          (m: { readonly menu?: number | undefined; readonly stringId: number }) =>
            m.stringId > 0 && (m.menu === undefined || m.menu <= 2),
        )
      : slicedMessages
    if (targetId !== undefined && targetId !== 0) {
      world._npcInfoByUnitId.set(targetId, {
        npcInfoRaw: ev.raw,
        messages: validMessages,
        allMessages: ev.allMessages,
      })
    }
    if (
      world._npcInteraction.npcId === null ||
      targetId === undefined ||
      targetId === 0 ||
      world._npcInteraction.npcId === targetId
    ) {
      world._npcInteraction = {
        ...world._npcInteraction,
        ...(targetId !== undefined && targetId !== 0 ? { infoNpcId: targetId } : {}),
        unitType: 1,
        npcInfoRaw: ev.raw,
        messages: validMessages,
        allMessages: ev.allMessages,
      }
    }
  } else if (ev.kind === 'wantsInteract') {
    // S2C 0x8A NPCWantsInteract (D2Client.dll 0x6fb5db30 -> 0x6faf7970):
    // 1. Validate wire unitType in 0..5 (no fold to 'object') and look up existing unit; drop on miss
    //    (never cache in _pendingWantsInteractUnitIds). Accepts targetId === 0.
    if (targetId === undefined) return
    const rawType = ev.unitType !== undefined ? ev.unitType : 1
    if (!Number.isInteger(rawType) || rawType < 0 || rawType > 5) return
    const unit = world.getUnit(rawType as UnitTypeId, targetId >>> 0)
    if (!unit) return
    // 2. act5pow (classId = 0x216 = 534, 0x6faf7996..0x6faf79d9): pure SFX branch, NO overlay 0x48 / wantsInteract!
    //    If type === 1 && pMonsterData+0x3C !== -1 -> sound 0x11FB (wussie_cheer_1), else 0x11FF (wussie_help_me).
    if (unit.classId === 0x216) {
      const hasData3C =
        unit.unitType === 'monster' &&
        unit.monsterData3C !== undefined &&
        (unit.monsterData3C | 0) !== -1
      world.pushSoundRequest({
        soundId: hasData3C ? 0x11fb : 0x11ff,
        unit: { unitType: unit.unitType, id: unit.id, x: unit.x, y: unit.y },
        x: unit.x,
        y: unit.y,
      })
      return
    }
    // 3. Skip if this unit is the currently interacting NPC (0x6faf79da..0x6faf79e1 -> 0x6faf6150).
    const curNpcId = world._npcInteraction.npcId
    if (
      curNpcId !== null &&
      curNpcId === unit.id &&
      (world._npcInteraction.unitType === undefined
        ? rawType === 1
        : world._npcInteraction.unitType === rawType)
    ) {
      return
    }
    // 4. Attach Overlay 0x48 (npcalert, mode 3) via 0x6fb1b300 and mark wantsInteract = true.
    world.attachServerOverlay(unit, 0x48)
    unit.wantsInteract = true
    // 5. act2guard2 (classId = 0x14B = 331, 0x6faf79fa..0x6faf7a5f): if no current interacting NPC,
    //    player quest 0x0C bits 8 and 1 are both clear (D2Common.#10174 on [0x6fbc973b]), and no object
    //    with classId 0x13E is in mode 2 (0x6fb55360 -> 0x6faf5e30 -> [0x6fbcc33e] == 0), play 0x0F8F (guard_halt).
    if (curNpcId === null && unit.classId === 0x14b) {
      const q12 = world._quests[0x0c] ?? 0
      if ((q12 & ((1 << 8) | (1 << 1))) === 0) {
        let guardSuppressed = false
        for (const obj of world.getUnitsByType('object')) {
          if (obj.classId === 0x13e && obj.mode === 2) {
            guardSuppressed = true
            break
          }
        }
        if (!guardSuppressed) {
          world.pushSoundRequest({
            soundId: 0x0f8f,
            unit: { unitType: unit.unitType, id: unit.id, x: unit.x, y: unit.y },
            x: unit.x,
            y: unit.y,
          })
        }
      }
    }
  } else if (ev.kind === 'assign') {
    if (targetId !== undefined) {
      const existingNpc = world.getUnit('monster', targetId)
      const unit =
        existingNpc ??
        (ev.classId !== undefined && ev.classId >= 0
          ? world.ensureUnit('monster', targetId)
          : undefined)
      if (unit) {
        if (ev.classId !== undefined && ev.classId >= 0) unit.classId = ev.classId
        if (ev.x !== undefined) unit.x = ev.x
        if (ev.y !== undefined) unit.y = ev.y
        if (world._pendingWantsInteractUnitIds.delete(targetId)) {
          unit.wantsInteract = true
        }
      }
      if (Array.isArray(ev.messages)) {
        world._npcInfoByUnitId.set(targetId, { messages: ev.messages })
      }
    }
    world._npcInteraction = {
      ...world._npcInteraction,
      ...(targetId !== undefined ? { npcId: targetId, infoNpcId: targetId } : {}),
      ...(Array.isArray(ev.messages) ? { messages: ev.messages } : {}),
    }
  } else if (ev.kind === 'menu' || ev.kind === 'setTalk') {
    const actIdx = Number(ev.act ?? ev.result ?? world.act)
    if (Array.isArray(ev.npcFlags)) {
      // D2Client.dll 0x6fb5c750 -> 0x6faf5dd0: ignores pkt[1] (nAct), scans 12 u16 NPC classIds
      // at pkt+2, skips any word >= MonStats count (734, including 0xFFFF unused slots), and
      // marks matching entries in the act-independent NPC table (0x6fba37a8, byte +0x12 = 1).
      const arr = new Uint16Array(12).fill(0xffff)
      for (let i = 0; i < Math.min(arr.length, ev.npcFlags.length); i++) {
        const w = ev.npcFlags[i]! & 0xffff
        arr[i] = w
        if (w < MONSTATS_HCIDX_COUNT) {
          // D2Client.dll 0x6FAF5DD0..0x6FAF5E19: S2C 0x91 ONLY sets one-shot bWelcomeBack (+0x12 = 1)
          // for mode-2 return greetings; it does NOT mark intro-played state.
          world._npcWelcomeBackFlags.add(w)
        }
      }
      world._npcTalkFlagsByAct.set(actIdx, arr)
    }
    world._npcInteraction = {
      ...world._npcInteraction,
      ...(world._npcInteraction.npcId === null && targetId !== undefined && targetId !== 0
        ? { npcId: targetId }
        : {}),
      npcTalkRaw: ev.raw,
    }
  }
}

export function handleNpcTransaction(world: ClientWorldInternal, ev: ServerEventOf<'NpcTransaction'>): void {
  // Gold and items are driven by stat 14 and 0x9C/0x9D/0x42 only (D2Client 0x6fafbc80 copies 15B to
  // 0x6fbc977f and 0x6fafb5d0 ignores [11..14]). On sell ok (result === 1, 0x6fafb602..0x6fafb693), if the
  // sold item is still present in the client item table, arm [0x6fbc978e]=1 so the subsequent 0x42
  // ClearCursor (or 0x9D remove) completes the transaction and refreshes the shop timer via 0x6faf7ab0.
  const txItemId = Number(ev.itemId ?? 0) >>> 0
  if (ev.result === 1) {
    const stillPresent =
      txItemId !== 0xffffffff &&
      (findWorldItemById(world._containers, txItemId, world) !== undefined ||
        world.getUnit('item', txItemId) !== undefined)
    world._npcShopPendingTx = stillPresent
      ? { awaitingRemoval: true, result: 1, itemId: txItemId }
      : { awaitingRemoval: false, result: 1, itemId: txItemId }
    if (!stillPresent) world.clearNpcTransactionWait113c()
  } else if (ev.result === 0) {
    // D2Client.dll 0x6FAFB694..0x6FAFB6E6 (S2C 0x2A buy ok): if the bought item is not yet in
    // local player containers, arm [0x6FBC978E]=1 (`awaitingRemoval: true`) so subsequent 0x9C/0x9D
    // delivery (`0x04`/`0x06`/`0x0E`) invokes 0x6FAF7CA0 -> 0x6FAF7AB0 to unlock & refresh UI.
    const alreadyHeldLocally =
      txItemId !== 0xffffffff && world._containers.isHeldInLocalPlayerContainer(txItemId)
    world._npcShopPendingTx =
      txItemId !== 0xffffffff && !alreadyHeldLocally
        ? { awaitingRemoval: true, result: 0, itemId: txItemId }
        : { awaitingRemoval: false, result: 0, itemId: txItemId }
    if (alreadyHeldLocally || txItemId === 0xffffffff) world.clearNpcTransactionWait113c()
  } else {
    world._npcShopPendingTx = { awaitingRemoval: false, result: Number(ev.result ?? 0) & 0xff, itemId: txItemId }
    world.clearNpcTransactionWait113c()
  }
  // A rejected buy (result other than 0 buy-ok / 1 sell-ok) never delivers the gambled item (#1006).
  if (ev.result !== 0 && ev.result !== 1 && (world._pendingGambleBuyCount ?? 0) > 0) {
    world._pendingGambleBuyCount--
  }
  world._lastNpcTransaction = {
    seq: ++world._npcTransactionSeq,
    result: ev.result,
    flag: ev.flag,
    itemId: ev.itemId,
    gold: ev.gold,
  }
}

export function handleWaypointMenu(world: ClientWorldInternal, ev: ServerEventOf<'WaypointMenu'>): void {
  // S2C 0x63 WaypointMenu (D2Client.dll 0x6fb5f8b0 -> 0x6fb5aa20 -> D2Common.#10979 0x6fdb7d60):
  // Drop invalid headers safely (only 0x0102 keep, 0x0000/0x0101 reset are valid).
  const hdr = ev.header
  const isValidHeader =
    ev.headerValid !== false &&
    (hdr === undefined || hdr === 0x0102 || hdr === 0x0000 || hdr === 0x0101)
  if (!isValidHeader) {
    return
  }
  // 0x6fb5aa70..0x6fb5aabf: close mutually-exclusive conflicting UI panels (stash, cube, trade,
  // NPC shop/interact/dialog, artisan/orifice) before opening the waypoint menu.
  world.closeCancelablePanels()
  world._waypoints.clear()
  world._waypointUnitId = ev.unitId
  world._waypointOpen = true
  world._waypointMenuSeq++
  if (hdr !== 0x0000 && hdr !== 0x0101) {
    for (const wp of ev.open) {
      world._waypoints.add(wp)
    }
  }
  // D2Common.#10979 (0x6fdb7dcb..0x6fdb7dd9): word[1] |= 0x0001 (Rogue Encampment bit 0 always unlocked).
  world._waypoints.add(0)
}

export function handleQuestState(world: ClientWorldInternal, ev: ServerEventOf<'QuestState'>): void {
  if (ev.kind === 'history' || ev.source === 0x52) {
    const raw = ev.statusBytes ?? ev.historyBytes
    if (raw) {
      world._questHistory.set(raw.subarray(0, world._questHistory.length))
      world._questLog.apply52(raw)
    } else {
      const arr = ev.quests ?? ev.flags ?? []
      const len = Math.min(world._questHistory.length, arr.length)
      for (let i = 0; i < len; i++) {
        world._questHistory[i] = (arr[i] ?? 0) & 0xff
      }
      world._questLog.apply52(world._questHistory)
    }
    return
  }
  if (ev.kind === 'item' || ev.source === 0x50) {
    const arr = ev.quests ?? ev.flags ?? []
    const copy = new Uint16Array(7)
    for (let i = 0; i < Math.min(7, arr.length); i++) {
      copy[i] = (arr[i] ?? 0) & 0xffff
    }
    world._questItemState = copy
    // D2Client.dll 0x6faf6150 (GetCurrentInteractingNPC): [0x6fbc9721]!=0 and table[1] lookup of [0x6fbc971d].
    const hasInteractingNpc =
      world._npcInteraction.npcId !== null &&
      (world._npcInteraction.unitType ?? 1) === 1 &&
      world.getUnit('monster', world._npcInteraction.npcId) !== undefined
    const fx50 = world._questLog.apply50(copy, {
      hasInteractingNpc,
      popupHirelingDisabled: world.popupHirelingDisabled,
      expansion: world.expansion,
      playerDeadOrDying: world.isSelfDead,
    })
    world._pendingQuest50Effects = fx50
    return
  }
  if (ev.kind === 'status' || ev.source === 0x5d) {
    const arr = ev.quests ?? ev.flags ?? []
    const rawExtra = arr[2] ?? 0
    const qs = ev.questStatus ?? {
      questId: arr[0] ?? 0,
      alertFlags: (arr[1] ?? 0) & 0xff,
      filterStatus: ((arr[1] ?? 0) >>> 8) & 0xff,
      extra: (rawExtra << 16) >> 16,
    }
    world._questStatus = qs
    const openUiIds = world._pendingQuestOpenUiIds
    const uiConflictPolicy = world._pendingQuestUiConflictPolicy
    world._pendingQuestOpenUiIds = null
    world._pendingQuestUiConflictPolicy = null
    const nowMs = world._worldClockMs !== undefined && world._worldClockMs > 0 ? world._worldClockMs : Date.now()
    const fx5d = world._questLog.apply5D(qs.questId, qs.alertFlags, qs.filterStatus, qs.extra, {
      denQuestWord: world._quests[1] ?? 0,
      playerDeadOrDying: world.isSelfDead,
      expansion: world.expansion,
      difficulty: world.difficulty,
      hasLoadedAct: world._hasLoadedAct,
      nowSec: Math.max(1, Math.floor(nowMs / 1000)),
      bSpeaking: world.questLogSpeaking113c || world._questLog.speaking,
      ...(openUiIds !== null ? { openUiIds } : {}),
      ...(uiConflictPolicy !== null ? { uiConflictPolicy } : {}),
    })
    if (fx5d.chatTblId !== undefined) {
      pushQuestTblChatMessage0x6FB2D850(world, fx5d.chatTblId, 0)
    }
    if (fx5d.clearMonsterSelectableClassId !== undefined) {
      // D2Client.dll 0x6fb553a0 -> 0x6facc920 (class 0x92) / 0x6facc900 (class 0x20F):
      // walk server-only monster table 0x6fbba808 (excluding client-only dwFlags & 0x200000)
      // and clear UNITFLAG_SELECTABLE (0x02).
      const targetCls = fx5d.clearMonsterSelectableClassId
      for (const m of world.getUnitsByType('monster')) {
        if ((m.flags & 0x200000) !== 0) continue
        if (m.classId === targetCls) {
          // Preserve MONFLAG_SUPERUNIQUE (0x02) on SuperUnique monsters while keeping non-SU quest targets
          // (e.g. Cain/Baal) aligned with s2c-wave-c4 and tracking UNITFLAG_SELECTABLE clearance on selectableCleared.
          if (!m.isSuperUnique) {
            m.flags = (m.flags & ~UNITFLAG_SELECTABLE) >>> 0
          }
          m.selectableCleared = true
        }
      }
    }
    if (fx5d.triggerEclipse) {
      // D2Client.dll 0x6faf3859 -> D2Common.#10358(gpAct, pRoom, 5, 0, 1).
      world._environmentState = { cycleIndex: 5, ticks: 0, eclipse: true }
      world._environmentOverrideSeq++
    }
    for (const soundId of fx5d.soundIds) {
      world.pushSoundRequest({ soundId })
    }
    if (fx5d.uiCancelNpc && world._npcInteraction.npcId !== null) {
      world._npcInteraction = {
        ...world._npcInteraction,
        npcId: null,
        infoNpcId: null,
        window: 'none',
        activeWindow: 'none',
      }
    }
    world._pendingQuest5DEffects = fx5d
    return
  }
  if (ev.kind === 'availability' || ev.source === 0x5e) {
    const avail = new Uint8Array(37)
    if (ev.availabilityBytes) {
      avail.set(ev.availabilityBytes.subarray(0, 37))
    } else {
      for (let i = 0; i < Math.min(18, ev.quests.length); i++) {
        avail[i * 2] = (ev.quests[i] ?? 0) & 0xff
        if (i * 2 + 1 < 37) avail[i * 2 + 1] = ((ev.quests[i] ?? 0) >>> 8) & 0xff
      }
    }
    world._gameQuestAvailability = avail
    world._hasGameQuestAvailability = true
    return
  }
  if (ev.kind === 'special' || ev.source === 0x89) {
    world._specialQuestEvent = ev.specialEventId ?? ev.quests[0] ?? 0
    if (world._specialQuestEvent === 19) {
      world.armWorldstoneShake()
    }
    return
  }
  if (ev.kind === 'log' || ev.source === 0x29) {
    // S2C 0x29 GameQuestLog (D2Client.dll 0x6fb5c330 -> D2Common.#10795([0x6fbc973f], pkt+1, 0x60, 0)):
    // Writes strictly to the independent game quest buffer (`_gameQuests` / `_gameQuestLog`),
    // NEVER copying into the player personal quest buffer (`_quests` @ [0x6fbc973b]) or setting `_hasQuestInfo`.
    const incoming = ev.flags ?? ev.quests ?? []
    const gCopy = new Uint16Array(Math.max(48, world._gameQuests.length, incoming.length))
    gCopy.set(world._gameQuests)
    for (let i = 0; i < incoming.length; i++) {
      gCopy[i] = (incoming[i] ?? 0) & 0xffff
    }
    world._gameQuests = gCopy
    world._gameQuestLog = gCopy
    return
  }
  // D2Client.dll 0x6fafb8a0: updateType === 6 copies directly into the player quest record (0x6fafb8bc);
  // updateType !== 6 performs raw lookup `(updateType, unitId)` in table[updateType] (0..5; no 0->1 fallback):
  // - Miss (0x6fafb8ee..0x6fafb94b): zero local player pending interact state (pPlayerData+0x150..+0x15c),
  //   run 0x6faf6a60(unitId) cleanup, do NOT overwrite quests (L2 sends C2S 0x30(u32(pkt[6]), unitId)).
  // - Hit (0x6fafb955..0x6fafb996): walk table[1] with 0x6faf6770 (for MonStats+0x0D & 0x01 `.npc`
  //   monsters, remove overlay 0x48 npcalert), set target `flags |= UNITFLAG_SELECTABLE (0x02)`, copy 96B quests.
  if (ev.updateType !== undefined && ev.updateType !== 6) {
    const rawType = ev.updateType
    const targetId = (ev.unitId ?? 0) >>> 0
    const foundUnit =
      rawType >= 0 && rawType <= 5 && ev.unitId !== undefined
        ? world.getUnit(rawType as UnitTypeId, targetId)
        : undefined
    if (!foundUnit) {
      world._pendingQuestObjectInteract = null
      world._pendingMeleeAttack = null
      if (
        world.selfId !== 0 &&
        (world._controlledUnit === null || world._controlledUnit.unitType === 'player')
      ) {
        const selfUnit = world.getUnit('player', world.selfId)
        if (selfUnit) {
          selfUnit.targetUnit = undefined
        }
      }
      // 0x6faf6a60(targetId): look up targetId in table[1] (monsters, 0x6fbba808); when found,
      // invoke 0x6faf60a0 to clear hire list globals & that monster's shop inventory; stop speech
      // and clear NPC interaction only if matching targetId (never disturb an unrelated active NPC).
      if (world.getUnit('monster', targetId) !== undefined) {
        world._mercHireList.length = 0
        world.npcMotion.setNpcInteractionLock(targetId, false)
        if (world._npcInteraction.npcId === null || world._npcInteraction.npcId === targetId) {
          world._containers.clearShop()
          world._pendingGambleBuyCount = 0
        }
      }
      if (world._npcInteraction.npcId === targetId) {
        world.npcMotion.setNpcInteractionLock(targetId, false)
        world._containers.clearShop()
        world._pendingGambleBuyCount = 0
        world._npcInteraction = {
          ...world._npcInteraction,
          npcId: null,
          infoNpcId: null,
          window: 'none',
          activeWindow: 'none',
        }
      }
      if (world._speechPendingCount > 0) {
        world.pushSoundRequest({ kind: 'speech-stop' })
      }
      return
    }
    // 0x6fafb968 -> 0x6faf6770 (0x6faf679f..ab): MonStats+0x0D & 0x01 (bit 8 = `.npc`, incl. non-interactive
    // town NPCs such as 152 rogue1 / 270 rogue2) -> remove overlay 0x48 (npcalert / wantsInteract).
    world._pre0x28WantsInteractUnitId =
      rawType === 1 && foundUnit.wantsInteract === true ? targetId : null
    for (const m of world.getUnitsByType('monster')) {
      if (MONSTATS_113C_ROWS[m.classId]?.npc) {
        if (m.overlays.length > 0) {
          m.overlays = m.overlays.filter(
            (o: { readonly overlayId: number; readonly token: string }) =>
              o.overlayId !== 0x48 && o.token !== 'npcalert',
          )
        }
        m.wantsInteract = false
      }
    }
    // 0x6fafb985: or DWORD PTR [esi+0xc4], 0x2
    foundUnit.flags = (foundUnit.flags | UNITFLAG_SELECTABLE) >>> 0
    // 0x6FAFBA53..0x6FAFBA75: turn interacting NPC toward local player EXCEPT Frozen Anya (527 = 0x20F)
    // and the 3 Ancient Statues (537..539 = 0x219..0x21B).
    if (
      rawType === 1 &&
      foundUnit.classId !== 0x20f &&
      foundUnit.classId !== 0x219 &&
      foundUnit.classId !== 0x21a &&
      foundUnit.classId !== 0x21b
    ) {
      const selfUnit = world.selfId !== 0 ? world.getUnit('player', world.selfId) : undefined
      if (selfUnit && (selfUnit.x !== 0 || selfUnit.y !== 0)) {
        foundUnit.faceToward(selfUnit.x, selfUnit.y, false)
      }
    }
  }
  world._hasPlayerQuests = true
  const incoming = ev.flags ?? ev.quests ?? []
  const copy = new Uint16Array(Math.max(48, world._quests.length, incoming.length))
  copy.set(world._quests)
  for (let i = 0; i < incoming.length; i++) {
    copy[i] = (incoming[i] ?? 0) & 0xffff
  }
  world._quests = copy
  world._hasQuestInfo = true
}

export function handleCorpseAssign(world: ClientWorldInternal, ev: ServerEventOf<'CorpseAssign'>): void {
  const ownerId = Number(ev.ownerId ?? 0) >>> 0
  const corpseId = Number(ev.corpseId ?? 0) >>> 0
  const assign = Number(ev.assign ?? 1)
  if (ev.source === 0x74) {
    // S2C 0x74 PlayerCorpseAssign (D2Client.dll 0x6fb5def0 -> 0x6fac94e0):
    // Distinct from 0x8E (which manages roster+0x38 corpse list `_corpses`).
    // 1. assign == 0: return immediately without touching `_corpses` (0x6fac94e3..0x6fac94e8).
    if (assign === 0) return
    // 2. Look up owner in player hash table (0x6fbba608); return if missing.
    const owner = world.getUnit('player', ownerId)
    if (!owner) return
    const isLocalOwner =
      world.selfId !== 0 &&
      owner.id === world.selfId &&
      (world._controlledUnit === null || world._controlledUnit.unitType === 'player')
    // 3. Death sync (0x6fac9539..0x6fac9554): if not already flagged dead (0x10000) and mode not 0/17,
    //    force PLRMODE_DEATH (0) via 0x6fada6c0.
    if (!owner.dead && (owner.flags & 0x10000) === 0 && owner.mode !== 0 && owner.mode !== 17) {
      owner.mode = 0
      owner.moving = false
      owner.targetX = owner.x
      owner.targetY = owner.y
      updateUnitDwFlags113c(world, owner, 0x40, 0x10000)
      if (isLocalOwner) {
        world._isSelfDead = true
        world._self.isDead = true
        world._self.mode = 0
        world._self.moving = false
      }
    }
    // 4. Local owner corpse snap (0x6fac9559..0x6fac95fe): lookup corpse unit (returns before
    //    equipment strip if missing!), clear collision mask (#11164(0)), set pattern 5 (#10671(5)),
    //    relocate corpse to owner (x, y) (#10533), and copy direction (#10042 -> #10706).
    if (isLocalOwner) {
      const corpse = world.getUnit('player', corpseId)
      if (!corpse) return
      corpse.collisionMask = 0
      corpse.collisionPattern = 5
      corpse.moving = false
      corpse.x = owner.x
      corpse.y = owner.y
      corpse.targetX = owner.x
      corpse.targetY = owner.y
      corpse.setDirection(owner.direction)
    }
    // 5. Equipment strip for BOTH local and remote owner (0x6fac9603..0x6fac96cd):
    //    removes and frees all node-3 equipped items, keeping inventory/belt/stash/cube/cursor intact.
    if (isLocalOwner) {
      const removedIds = world._containers.clearEquipment()
      for (const itemId of removedIds) {
        if (!world._containers.ground.has(itemId) && !world._containers.allById.has(itemId)) {
          world._units.delete(makeUnitKey('item', itemId))
        }
      }
      world.recalcSelfEquipment()
    } else {
      const removedIds = world._containers.removePlayerEquipment(owner.id)
      for (const itemId of removedIds) {
        if (
          !world._containers.ground.has(itemId) &&
          !world._containers.isHeldInLocalPlayerContainer(itemId) &&
          !world._containers.allById.has(itemId)
        ) {
          world._units.delete(makeUnitKey('item', itemId))
        }
      }
      world.syncPlayerSetBonusStates(owner.id)
      world.invalidatePlayerLightCache()
      owner.equipmentRecalcSeq++
      world._remoteEquipmentRecalcSeq++
    }
    return
  }
  // S2C 0x8E CorpseAssign (D2Client.dll 0x6fb5d130 -> 0x6fb4d760 assign / 0x6fb4d700 unassign).
  // Permits corpseId === 0, links corpseId into roster+0x38 (`corpseIds`, dedup + prepend),
  // and on assign === 0 removes corpseId ONLY if owned by `ownerId`'s roster entry.
  if (assign !== 0) {
    const active = findRosterEntry0x6FB4D630(world, ownerId)
    if (!active && ownerId === 0xffffffff) return
    const targetOwnerId = active ? active.unitId : ownerId
    const prevOwner = world._corpses.get(corpseId)
    if (prevOwner !== undefined && prevOwner !== targetOwnerId) {
      const prevActive = world._party.get(prevOwner)
      if (prevActive?.corpseIds?.includes(corpseId)) {
        world._party.set(prevOwner, {
          ...prevActive,
          corpseIds: prevActive.corpseIds.filter((id: number) => id !== corpseId),
        })
      }
      const prevDet = world._detachedParty.get(prevOwner)
      if (prevDet?.corpseIds?.includes(corpseId)) {
        const nextPrev = prevDet.corpseIds.filter((id: number) => id !== corpseId)
        if (nextPrev.length === 0) world._detachedParty.delete(prevOwner)
        else world._detachedParty.set(prevOwner, { ...prevDet, corpseIds: nextPrev })
      }
    }
    if (active) {
      const curIds = active.corpseIds ?? []
      const nextIds = curIds.includes(corpseId) ? curIds : [corpseId, ...curIds]
      world._party.set(active.unitId, { ...active, corpseIds: nextIds })
      world._corpses.set(corpseId, active.unitId)
    } else {
      // 0x6fb4d773..0x6fb4d7b5: when corpse arrives before S2C 0x5B, allocate/reuse a detached roster
      // entry in [0x6fbcbc18] so subsequent S2C 0x5B recycles it with its corpseIds list intact.
      if (ownerId !== 0xffffffff) {
        const det = world._detachedParty.get(ownerId) ?? {
          unitId: ownerId,
          partyState: 0,
          hostile: false,
          lootPermit: false,
        }
        const curIds = det.corpseIds ?? []
        const nextIds = curIds.includes(corpseId) ? curIds : [corpseId, ...curIds]
        world._detachedParty.set(ownerId, { ...det, corpseIds: nextIds })
        world._corpses.set(corpseId, ownerId)
      }
    }
  } else {
    // 0x6fb4d700: look up ownerId's roster entry via 0x6fb4d630 and unlink corpseId ONLY if present there.
    const active = findRosterEntry0x6FB4D630(world, ownerId)
    if (active) {
      const curIds = active.corpseIds ?? []
      const ownedByActive = curIds.includes(corpseId) || world._corpses.get(corpseId) === active.unitId
      if (ownedByActive) {
        world._party.set(active.unitId, {
          ...active,
          corpseIds: curIds.filter((id: number) => id !== corpseId),
        })
        if (world._corpses.get(corpseId) === active.unitId) {
          world._corpses.delete(corpseId)
        }
      }
    } else {
      const det = world._detachedParty.get(ownerId)
      if (det) {
        const curIds = det.corpseIds ?? []
        const ownedByDet = curIds.includes(corpseId) || world._corpses.get(corpseId) === ownerId
        if (ownedByDet) {
          const nextIds = curIds.filter((id: number) => id !== corpseId)
          if (world._corpses.get(corpseId) === ownerId) {
            world._corpses.delete(corpseId)
          }
          if (nextIds.length === 0) {
            world._detachedParty.delete(ownerId)
          } else {
            world._detachedParty.set(ownerId, { ...det, corpseIds: nextIds })
          }
        }
      }
    }
  }
}
