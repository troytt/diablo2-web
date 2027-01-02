/**
 * `Chat` and `PlaySound` event handlers.
 */

import { unitTypeFromId } from '../../../netproto/index.ts'
import { resolveTblKey } from '../../../common/data/canonical-tbl-strings.ts'
import {
  CHAT_LINE_TTL_MS,
  formatChatPacket0x26,
  formatEventPacket0x5A,
  MESSAGE_LOG_MAX_ENTRIES,
  overheadSpeechByteLength113c,
  overheadSpeechTtlMs113c,
} from '../../../common/chat/chat-113c.ts'
import { resolveCjkVoiceSubtitle113c } from '../../../common/chat/cjk-voice-subtitles-113c.ts'
import {
  MONSTATS_113C_ROWS,
  SUPERUNIQUES_113C_ROWS,
} from '../../../common/units/monstats-113c-data.ts'
import { CANONICAL_113C_OBJECTS } from '../../../common/world/objects-meta.ts'
import { OBJECTS_TXT_113C } from '../../../common/world/objects-txt-113c.ts'
import {
  resolve0x2CPlaySound113c,
  rollMonsterFleeDelayTicks113c,
} from '../../audio/d2gs-play-sound-113c.ts'
import type { ClientUnit } from '../client-unit.ts'
import { addLocalSystemMessageImpl } from '../world-chat-social.ts'
import {
  QUEST_OBJECT_REJECT_WINDOW_MS,
  QUEST_QOL_HINT_COOLDOWN_MS,
  resolveServerQuestObjectRejectHint113c,
} from '../quest-item-difficulty-qol.ts'
import type { ChatLogEntry, ClientWorldInternal } from '../world-skill-state-tables.ts'
import type { ChatEventInput, ServerEventOf } from './event-types.ts'
import {
  findRosterEntry0x6FB4D630,
  getDirectedRelationFlags0x6FAFFD90,
  RED_TEXT,
} from './shared-unit-helpers.ts'

/**
 * 1.13c `D2Client.dll 0x6fb4d850` (`Roster_GetPlayerDisplayName`): returns `roster+0x66`
 * (`displayName ?? charName`) via `0x6fb4d630`, else `D2Common.#10920` (`playerUnit.name`).
 */
function getPlayerDisplayName0x6FB4D850(
  world: ClientWorldInternal,
  unitId: number,
): string | undefined {
  if (typeof world.getPlayerDisplayName === 'function') {
    return world.getPlayerDisplayName(unitId)
  }
  const entry = findRosterEntry0x6FB4D630(world, unitId)
  if (entry) {
    return entry.displayName ?? entry.charName
  }
  const unit = world.getUnit('player', unitId >>> 0)
  return unit?.name && unit.name.length > 0 ? unit.name : undefined
}

/**
 * 1.13c `D2Client.dll 0x6fb2e405..0x6fb2e509`: resolves localized killer name + infix TBL ID
 * (`0x0E3F` monster/object, `0x0E40` player/SuperUnique) for `S2C 0x5A` event `0x06`.
 */
function resolve0x5AKiller113c(
  subType: number,
  arg: number,
  name2Word: number,
  lang: 'ENG' | 'CHI',
): { readonly name?: string | undefined; readonly midTblId: 0x0e3f | 0x0e40 } {
  if (subType === 1) {
    if ((name2Word & 0xff) === 0) {
      const row = arg >= 0 && arg < MONSTATS_113C_ROWS.length ? MONSTATS_113C_ROWS[arg] : undefined
      if (!row) return { midTblId: 0x0e3f }
      return { name: resolveTblKey(row.nameStr, lang) ?? row.nameStr, midTblId: 0x0e3f }
    }
    const suIdx = name2Word & 0xffff
    const su = suIdx < SUPERUNIQUES_113C_ROWS.length ? SUPERUNIQUES_113C_ROWS[suIdx] : undefined
    if (!su) return { midTblId: 0x0e40 }
    return { name: resolveTblKey(su.name, lang) ?? su.name, midTblId: 0x0e40 }
  }
  if (subType === 2) {
    const obj = arg >= 0 && arg < OBJECTS_TXT_113C.length ? OBJECTS_TXT_113C[arg] : undefined
    if (!obj) return { midTblId: 0x0e3f }
    if (arg === 0x0b) {
      // Handled via TBL 0x0C98 ('an Exploding Barrel' / '爆炸木桶') in formatEventPacket0x5A.
      return { midTblId: 0x0e3f }
    }
    const localized =
      resolveTblKey(obj.name, lang) ??
      (lang === 'CHI' ? CANONICAL_113C_OBJECTS[arg]?.nameZh : undefined) ??
      obj.name
    return { name: localized, midTblId: 0x0e3f }
  }
  return { midTblId: 0x0e40 }
}

export function handleChat(world: ClientWorldInternal, ev: ChatEventInput, nowMs?: number): void {
  const effectiveEventType = ev.eventType ?? ev.chatType
  // D2Client.dll 0x6fb2f780 -> 0x6fb2fb63: S2C 0x26 handles ONLY chatType in {1, 2, 4, 5, 6, 7};
  // any other value (0x00, 0x03, >= 0x08) returns immediately without touching world state or chatLog.
  if (
    ev.kind === 'ignored' ||
    (ev.kind !== 'event' &&
      effectiveEventType !== undefined &&
      effectiveEventType !== 1 &&
      effectiveEventType !== 2 &&
      effectiveEventType !== 4 &&
      effectiveEventType !== 5 &&
      effectiveEventType !== 6 &&
      effectiveEventType !== 7)
  ) {
    return
  }
  const hasInvalidRawUnitType = (ev as { readonly rawUnitType?: number }).rawUnitType !== undefined
  const senderUnitId = ev.unit?.id ?? ev.unitId
  const senderUnitType = ev.unit?.unitType ?? ev.unitType ?? 0
  const senderName = ev.from ?? ev.name1 ?? ev.speaker ?? ev.charName
  const effectiveKind: 'say' | 'whisper' | 'overhead' | 'system' | 'event' =
    ev.kind === 'chat'
      ? 'say'
      : (ev.kind ??
        (ev.chatType === 0x05
          ? 'overhead'
          : ev.chatType === 0x02 || ev.chatType === 0x06
            ? 'whisper'
            : ev.chatType === 0x04
              ? 'system'
              : 'say'))

  // 1.13c Party Squelch / Ignore filtering (D2Client.dll 0x6fb2f78e -> 0x6fb4dd80):
  // - Squelched players: drop normal chat (0x01), overhead speech (0x05), and incoming whispers (0x02).
  // - Ignored players: drop incoming whispers (0x02).
  // D2Client.dll 0x6FB2F78E..0x6FB2F7AB: the gate runs before the chat type is looked at, so it covers
  // every type (4 and 6 included), but only when pkt[3] == 0 and the roster entry for pkt[4] exists.
  const rawUnitType0x26 = (ev as { readonly rawUnitType?: number }).rawUnitType
  const wireUnitType0x26: number | undefined =
    rawUnitType0x26 !== undefined
      ? rawUnitType0x26
      : typeof ev.unit?.unitType === 'number'
        ? ev.unit.unitType
        : undefined
  if (wireUnitType0x26 !== undefined && effectiveKind !== 'event') {
    if (wireUnitType0x26 === 0 && world.isPlayerSquelched(senderUnitId, senderName)) {
      return
    }
    if (
      effectiveKind === 'whisper' &&
      effectiveEventType !== 0x06 &&
      wireUnitType0x26 === 0 &&
      world.isPlayerIgnored(senderUnitId, senderName)
    ) {
      return
    }
  } else if (effectiveKind === 'say' || effectiveKind === 'overhead') {
    if (world.isPlayerSquelched(senderUnitId, senderName)) {
      return
    }
  } else if (effectiveKind === 'whisper' && effectiveEventType !== 0x06) {
    if (
      world.isPlayerSquelched(senderUnitId, senderName) ||
      world.isPlayerIgnored(senderUnitId, senderName)
    ) {
      return
    }
  }

  // 1.13c Overhead Speech Bubble (`!text`, S2C 0x26 chatType == 0x05, 0x6fb2fb3a -> 0x6fb2b470):
  // Looks up existing unit via getUnit(unitType, unitId) (permitting unitId === 0 at 0x6fb2f816);
  // drops unknown units immediately (0x6fb2fb3e: test edi, edi; je ret — NEVER calls ensureUnit!).
  // Sets unit overhead text with 10,000 ms (0x2710) lifetime; does NOT push to top-left chat stream.
  if (effectiveKind === 'overhead') {
    if (hasInvalidRawUnitType) {
      return
    }
    let unit: ClientUnit | undefined
    if (senderUnitId !== undefined) {
      if (typeof senderUnitType === 'number' && (!Number.isInteger(senderUnitType) || senderUnitType < 0 || senderUnitType > 5)) {
        return
      }
      unit = world.getUnit(senderUnitType, senderUnitId)
    } else if (senderName) {
      for (const u of world._units.values()) {
        if (u.unitType === 'player' && u.name === senderName) {
          unit = u
          break
        }
      }
    }
    if (unit) {
      const cleaned = ev.text.trim()
      if (cleaned.length > 0) {
        const tNow = world.resolveEventNowMs(nowMs)
        // D2Client.dll 0x6FB2B470 -> D2Common #10454(0, text, [0x6FBC3ACE]) (0x6FB2B4B0..0x6FB2B4B9).
        const ttlMs = overheadSpeechTtlMs113c(overheadSpeechByteLength113c(cleaned))
        unit.overheadText = cleaned
        unit.overheadExpireMs = tNow + ttlMs
        ;(unit as { _overheadTtlMs?: number | undefined })._overheadTtlMs = ttlMs
        unit.overheadColor = ev.color ?? 0
        ;(unit as { _overheadElapsedMs?: number | undefined })._overheadElapsedMs = 0
      } else {
        unit.overheadText = undefined
        unit.overheadExpireMs = undefined
        unit.overheadColor = undefined
        ;(unit as { _overheadElapsedMs?: number | undefined })._overheadElapsedMs = undefined
      }
    }
    return
  }

  // S2C 0x26 chatType == 7 opens the Inifuss recipe scroll UI (0x6fb29440) rather than chat log
  if (effectiveKind !== 'event' && effectiveEventType === 7) {
    return
  }

  const tNow = world.resolveEventNowMs(nowMs)
  let formattedEn = ev.text
  let formattedZh = ev.text
  let effectiveColor = ev.color ?? 0

  if (effectiveKind === 'event' && effectiveEventType !== undefined) {
    const argVal = (ev.arg ?? 0) >>> 0
    const subTypeVal = ev.subType ?? 0
    const name2Str = ev.name2 ?? ''
    const name2Word =
      ev.name2Word !== undefined
        ? ev.name2Word & 0xffff
        : name2Str.length > 0
          ? ((name2Str.charCodeAt(0) & 0xff) |
              ((name2Str.length > 1 ? name2Str.charCodeAt(1) & 0xff : 0) << 8)) &
            0xffff
          : 0
    // D2Client.dll 0x6fb2e148 -> 0x6fb4d850: self roster+0x66 name (incl. corpse GUID & unitId 0)
    // for event 0x02 self-join suppression, with D2Common.#10920 / _self.name fallback.
    const hasLocalPlayer = world.selfId !== 0 || world._controlledUnit !== null
    const localPlayerName = hasLocalPlayer
      ? (getPlayerDisplayName0x6FB4D850(world, world.selfId) ?? (world._self.name || undefined))
      : undefined
    // D2Client.dll 0x6fb2cfc0 -> 0x6fb4d630: event 0x07 reads roster+0x66 (`displayName ?? charName`)
    // and suppresses non-hostility messages when self->sender has squelch bit 0x04 (`0x6fb2d1b6`).
    let resolvedPlayerName: string | undefined
    let senderSquelched = false
    if (effectiveEventType === 0x07) {
      const roster07 = findRosterEntry0x6FB4D630(world, argVal)
      resolvedPlayerName = roster07 ? (roster07.displayName ?? roster07.charName ?? '').slice(0, 15) : ''
      senderSquelched = Boolean(
        roster07 &&
          world.selfId !== 0 &&
          (getDirectedRelationFlags0x6FAFFD90(world, world.selfId, roster07.unitId) & 0x04) !== 0,
      )
      if (subTypeVal === 3) {
        // 0x6fb2d07c..0x6fb2d081: hostility-declared sound 0x10.
        world.pushSoundRequest({ soundId: 0x10 })
      }
    }
    const killerEn =
      effectiveEventType === 0x06
        ? resolve0x5AKiller113c(subTypeVal, argVal, name2Word, 'ENG')
        : undefined
    const killerZh =
      effectiveEventType === 0x06
        ? resolve0x5AKiller113c(subTypeVal, argVal, name2Word, 'CHI')
        : undefined
    const baseFmtInput = {
      eventType: effectiveEventType,
      color: ev.color ?? 0,
      arg: argVal,
      subType: subTypeVal,
      name1: senderName ?? '',
      name2: name2Str,
      name2Word,
      localPlayerName,
      resolvedPlayerName,
      senderSquelched,
    }
    const resEn = formatEventPacket0x5A(
      killerEn
        ? { ...baseFmtInput, resolvedKillerName: killerEn.name, killerMidTblId: killerEn.midTblId }
        : baseFmtInput,
      'ENG',
    )
    const resZh = formatEventPacket0x5A(
      killerZh
        ? { ...baseFmtInput, resolvedKillerName: killerZh.name, killerMidTblId: killerZh.midTblId }
        : baseFmtInput,
      'CHI',
    )
    formattedEn = resEn.text
    formattedZh = resZh.text
    effectiveColor = resEn.color
    if (effectiveEventType === 0x12) {
      // 1.13c D2Client.dll 0x6FB2E5E6..0x6FB2E660 (S2C 0x5A event 0x12 "Diablo Walks the Earth", Issue #1720):
      // 1. If gpAct != NULL (0x6fb2e609), calls D2Common.#10358(gpAct, pRoom, 5, 0, 1) for darkness eclipse.
      if (world._hasLoadedAct) {
        world._environmentState = { cycleIndex: 5, ticks: 0, eclipse: true }
        world._environmentOverrideSeq++
      }
      // 2. Starts screen shake (4000/10000/4000 ms, amp 6) and plays sound 0x1220 (monster_diablo_taunt_ex).
      world.startScreenShake(10000, 6, 4000, 4000)
      world.pushSoundRequest({ soundId: 0x1220 })
    }
  } else if (effectiveKind === 'whisper') {
    const chatType = effectiveEventType === 0x06 ? 0x06 : 0x02
    const sender = senderName ?? ''
    const rawMsg = ev.name2 ?? ev.text
    formattedEn = formatChatPacket0x26({ chatType, senderName: sender, message: rawMsg }, 'ENG').text
    formattedZh = formatChatPacket0x26({ chatType, senderName: sender, message: rawMsg }, 'CHI').text
    // D2Client.dll 0x6FB2F8EA (type 6) and 0x6FB2F991 / 0x6FB2F9C9 (type 2): push 2, pkt[8] unused.
    effectiveColor = 2
    if (sender) {
      if (chatType === 0x02) {
        world.recordIncomingWhisperTarget(sender)
      } else {
        world.recordOutgoingWhisperTarget(sender)
      }
    }
  } else if (effectiveKind === 'say') {
    const sender = senderName ?? ''
    const rawMsg = ev.name2 ?? ev.text
    if (wireUnitType0x26 !== undefined) {
      // D2Client.dll 0x6FB2F9ED..0x6FB2FB28: layout depends on pkt[3]; colour stays pkt[8].
      const fmtIn = {
        chatType: 0x01,
        color: ev.color ?? 0,
        senderName: sender,
        message: rawMsg,
        unitType: wireUnitType0x26,
      }
      formattedEn = formatChatPacket0x26(fmtIn, 'ENG').text
      formattedZh = formatChatPacket0x26(fmtIn, 'CHI').text
    } else if (sender && !rawMsg.startsWith(`${sender}: `) && !rawMsg.startsWith(`${sender}：`)) {
      formattedEn = formatChatPacket0x26(
        { chatType: 0x01, color: ev.color ?? 0, senderName: sender, message: rawMsg },
        'ENG',
      ).text
      formattedZh = formatChatPacket0x26(
        { chatType: 0x01, color: ev.color ?? 0, senderName: sender, message: rawMsg },
        'CHI',
      ).text
    }
  } else if (effectiveKind === 'system') {
    const rawMsg = ev.name2 ?? ev.text
    formattedEn = rawMsg
    formattedZh = rawMsg
    if (ev.color === undefined && ev.chatType === 0x04) {
      effectiveColor = 4
    }
  }

  const displayText = world.lang === 'ENG' ? formattedEn : formattedZh
  // D2Client.dll 0x6fb2e02e / 0x6fb2e53f / 0x6fb2e67c / 0x6fb2d850: silent or empty event messages
  // (0x0C, 0x0E, >0x12, self-join 0x02, invalid/squelched 0x07) must never enqueue fake chat rows.
  if (effectiveKind === 'event' && displayText.length === 0) {
    return
  }
  const entry: ChatLogEntry = {
    id: world._nextChatEntryId++,
    kind: effectiveKind,
    from: senderName,
    unit:
      ev.unit ??
      (senderUnitId !== undefined ? { unitType: senderUnitType, id: senderUnitId } : undefined),
    text: displayText,
    rawText: ev.name2 ?? ev.text,
    formattedEn,
    formattedZh,
    color: effectiveColor,
    eventType: effectiveEventType,
    subType: ev.subType,
    arg: ev.arg,
    createdAtMs: tNow,
    expireAtMs: tNow + CHAT_LINE_TTL_MS,
    elapsedMs: 0,
  }

  // Persistent Message Log (`0x6fb2db7e`: max 128 entries, unaffected by 10s overlay expiration)
  world._chatLog.push(entry)
  while (world._chatLog.length > MESSAGE_LOG_MAX_ENTRIES) {
    world._chatLog.shift()
  }

  // Active Top-Left Chat Stream (`0x6fb2b730`: expires after 10,000 ms)
  world._activeChatStream.push({ ...entry })
  while (world._activeChatStream.length > MESSAGE_LOG_MAX_ENTRIES) {
    world._activeChatStream.shift()
  }
  // D2Client.dll 0x6FB2D9EA..0x6FB2DA1A: play sound ID 6 (cursor_switch) when enqueuing screen chat message, deduped per frame.
  if (world._lastChatNotifyFrame !== world.frameCount) {
    world._lastChatNotifyFrame = world.frameCount
    world.pushSoundRequest({ kind: 'sound', soundId: 6 })
  }
}

export function handlePlaySound(world: ClientWorldInternal, ev: ServerEventOf<'PlaySound'>): void {
  // S2C 0xA4 MonsterSpecialSkill (`src/netproto/d2gs/s2c/misc.ts:151`) decodes as
  // `{ type: 'PlaySound', sound: classId }` with `unit === undefined`.
  // D2Client.dll `0x6fb5d760` plays ZERO sound — guard `if (!ev.unit) break;` (D8 / D24).
  if (!ev.unit) {
    return
  }
  // S2C 0x2C PlaySound (`D2Client.dll` `0x6fb5d740` -> `0x6fad3f20`):
  // Looks up unit via `D2CLIENT_FindClientSideUnit` (`0x6fb54e20`) BEFORE switching on `nSound`.
  // If the unit is not present in ClientWorld, `0x6fad3f3b` returns immediately and plays nothing.
  const uType = unitTypeFromId(ev.unit.unitType)
  const uId = Number(ev.unit.id ?? 0)
  const isSelfPlayer = uType === 'player' && world.selfId !== 0 && uId === world.selfId
  const unit = world.getUnit(uType, uId)
  // D2Client.dll 0x6FAD3F38..0x6FAD3F41: unconditionally return on unit lookup miss!
  if (!unit) {
    return
  }
  // D2Client.dll 0x6FAD41C5..0x6FAD41F5: case 92 sets deferred Tower speech timers (+25 / +75)
  // when code 37 (0x25) previously stored a pending Tower speech sound.
  if (ev.sound === 92) {
    if (world._pendingTowerSpeechSoundId ?? 0) {
      world._towerDeferredSpeechTick1 = world.frameCount + 25
      world._towerDeferredSpeechTick2 = world.frameCount + 75
      world._towerDeferredSpeechArmed = true
    }
    return
  }
  // D2Client.dll 0x6FAD3200: 75-tick (0x4B) same-sound audio dedup for player codes 19..24 ([0x6FBCC4D0]/[0x6FBCC4CC]).
  // Dedup suppresses only the duplicate audio request, never blocking client QoL hints below.
  let dedup0x2CVoiceAudio = false
  if (uType === 'player' && ev.sound >= 19 && ev.sound <= 24) {
    const lastCode = world._last0x2CVoiceCode
    const lastTick = world._last0x2CVoiceTick ?? -100
    if (lastCode === ev.sound && world.frameCount - lastTick < 75) {
      dedup0x2CVoiceAudio = true
    } else {
      world._last0x2CVoiceCode = ev.sound
      world._last0x2CVoiceTick = world.frameCount
    }
  }
  const unitClassId = unit.classId
  const unitX = unit.x
  const unitY = unit.y
  const unitMode = unit.mode
  // 0x6FAD3FBA: Case 12 reads stat 350 from state 0x44 (68) statlist (fallback to merged unit stats).
  const state68Stats = unit.stats.getStateStats(68)
  const state68ModSkill = state68Stats?.find((s) => s.statId === 350)?.value ?? 0
  const modSkillId = state68ModSkill > 0 ? state68ModSkill : unit.stats.get(350)
  // D2Client.dll 0x6FAD2C10 (PlayMonsterFleeSound, S2C 0x2C case 17):
  // Enforce 4-tick global combat-sound cooldown ([0x6FBCC4C4]) and roll 6..8 tick delay via local player LCG.
  let fleeDelayTicks: number | undefined
  if (ev.sound === 17) {
    const lastCombatTick = world._lastCombatSoundTick
    if (((world.frameCount - lastCombatTick) >>> 0) < 4) {
      return
    }
    const selfUnitForSeed = world.selfId !== 0 ? world.getUnit('player', world.selfId) : undefined
    const seedTarget = selfUnitForSeed?.seed ?? world._questFxSeed
    fleeDelayTicks = rollMonsterFleeDelayTicks113c(seedTarget)
  }
  const resolved = resolve0x2CPlaySound113c(
    ev.sound,
    {
      unitType: uType,
      id: uId,
      classId: unitClassId,
      x: unitX,
      y: unitY,
      mode: unitMode,
      isLocalPlayer: isSelfPlayer,
      ...(modSkillId > 0 ? { modifierListSkillId: modSkillId } : {}),
      hasSkill: (skillId: number) =>
        isSelfPlayer ? (world._self.skills.get(skillId) ?? 0) > 0 : true,
      ...(unit.isUnique !== undefined ? { isUnique: unit.isUnique } : {}),
      ...(unit.isMinion !== undefined ? { isMinion: unit.isMinion } : {}),
      ...(unit.isChampion !== undefined ? { isChampion: unit.isChampion } : {}),
      ...(unit.isSuperUnique !== undefined ? { isSuperUnique: unit.isSuperUnique } : {}),
      ...(unit.superUniqueId !== undefined ? { superUniqueId: unit.superUniqueId } : {}),
      ...(unit.name !== undefined ? { name: unit.name } : {}),
    },
    {
      localPlayerId: world.selfId,
      localPlayerX: world._self.x,
      localPlayerY: world._self.y,
      ...(fleeDelayTicks !== undefined ? { fleeDelayTicks } : {}),
      greetingOptions: { mode: 0, rng: () => 0.9 },
    },
  )
  if (resolved !== null && !dedup0x2CVoiceAudio) {
    // D2Client.dll 0x6FAD2C7D / 0x6FAD4306: stamp [unit+0x7C] (lastModeSoundTick) and global [0x6FBCC4C4] on flee/speech.
    unit.lastModeSoundTick = world.frameCount
    unit._lastModeSoundTick = world.frameCount
    if (ev.sound === 17) {
      world._lastCombatSoundTick = world.frameCount
    }
    if (resolved.deferTowerSpeech && resolved.speechSoundId !== undefined) {
      // Code 37 (Forgotten Tower): store deferred speech for code 92 and mute BGM without immediate speech!
      world._pendingTowerSpeechSoundId = resolved.speechSoundId
      world.pushSoundRequest({
        ...resolved,
        speechSoundId: undefined,
      })
    } else {
      if (resolved.speechSoundId !== undefined) {
        world._speechPendingCount += 1
      }
      world.pushSoundRequest(resolved)
      // D2Client.dll 0x6FB2C270: in CJK locales (CHI/KOR/JPN), attach voice-line overhead subtitles
      // via 0x6FB2B470 for player/monster voice sounds in [0x0B76..0x1230] (only when played, never deferred).
      const playedVoiceSoundId = resolved.speechSoundId ?? resolved.soundId
      if (playedVoiceSoundId !== undefined) {
        const cjkSubtitle = resolveCjkVoiceSubtitle113c(
          uType,
          unitClassId,
          playedVoiceSoundId,
          world.lang,
        )
        if (cjkSubtitle !== null) {
          const tNow = world.resolveEventNowMs()
          const ttlMs = overheadSpeechTtlMs113c(overheadSpeechByteLength113c(cjkSubtitle))
          unit.overheadText = cjkSubtitle
          unit.overheadExpireMs = tNow + ttlMs
          ;(unit as { _overheadTtlMs?: number | undefined })._overheadTtlMs = ttlMs
          ;(unit as { _overheadElapsedMs?: number | undefined })._overheadElapsedMs = 0
          unit.overheadColor = 0
        }
      }
    }
  }
  if (isSelfPlayer && world._pendingQuestObjectInteract !== null) {
    const pending = world._pendingQuestObjectInteract
    const tNow = world.resolveEventNowMs()
    if (tNow < pending.sentAtMs || tNow - pending.sentAtMs > QUEST_OBJECT_REJECT_WINDOW_MS) {
      world._pendingQuestObjectInteract = null
    } else if (
      world._npcInteraction.activeWindow !== 'orifice' &&
      (world.getUnit('object', pending.objectId)?.mode ?? pending.mode) === pending.mode
    ) {
      const hint = resolveServerQuestObjectRejectHint113c({
        pending,
        soundId: ev.sound,
        gameDifficulty: world.difficulty,
        containers: world._containers,
        quests: world._quests,
        lang: world.lang,
      })
      if (hint !== null) {
        world._pendingQuestObjectInteract = null
        const prevHint = world._lastQuestQolHint
        if (
          !prevHint ||
          prevHint.text !== hint ||
          tNow < prevHint.atMs ||
          tNow - prevHint.atMs >= QUEST_QOL_HINT_COOLDOWN_MS
        ) {
          world._lastQuestQolHint = { text: hint, atMs: tNow }
          addLocalSystemMessageImpl.call(world, hint, RED_TEXT, tNow)
        }
      }
    }
  }
}
