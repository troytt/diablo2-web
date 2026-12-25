/**
 * Chat/Overhead Bubble Expiration and Player Squelch/Ignore Management (`src/client/world/world-chat-social.ts`).
 */

import {
  CHAT_LINE_TTL_MS,
  MESSAGE_LOG_MAX_ENTRIES,
  bncsUserCharacterName113c,
  extractBncsReplyTarget113c,
} from '../../common/chat/chat-113c.ts'
import type { ChatLogEntry, ClientWorldInternal } from './world-skill-state-tables.ts'

export function expireChatAndOverheadImpl(this: ClientWorldInternal, nowMs?: number): void {
  if (nowMs !== undefined && Number.isFinite(nowMs)) {
    this._clockMs = nowMs
    this._clockExplicit = true
  }
  const effNow =
    nowMs !== undefined && Number.isFinite(nowMs)
      ? nowMs
      : this._clockExplicit
        ? this._clockMs
        : typeof performance !== 'undefined'
          ? performance.now()
          : Date.now()
  for (let i = this._activeChatStream.length - 1; i >= 0; i--) {
    const entry = this._activeChatStream[i]!
    const expiredByElapsed = (entry.elapsedMs ?? 0) >= CHAT_LINE_TTL_MS
    const expiredByClock =
      effNow !== null &&
      entry.expireAtMs !== undefined &&
      entry.createdAtMs !== undefined &&
      effNow >= entry.expireAtMs &&
      effNow >= entry.createdAtMs
    if (expiredByElapsed || expiredByClock) {
      this._activeChatStream.splice(i, 1)
    }
  }
  for (const unit of this._units.values()) {
    if (unit.overheadText !== undefined && unit.overheadExpireMs !== undefined) {
      const prevElapsed = (unit as { _overheadElapsedMs?: number | undefined })._overheadElapsedMs ?? 0
      const ttlMs = (unit as { _overheadTtlMs?: number | undefined })._overheadTtlMs
      const expiredByElapsed = ttlMs !== undefined && prevElapsed >= ttlMs
      const expiredByClock = effNow !== null && effNow >= unit.overheadExpireMs
      if (expiredByElapsed || expiredByClock) {
        unit.overheadText = undefined
        unit.overheadExpireMs = undefined
        unit.overheadColor = undefined
        ;(unit as { _overheadElapsedMs?: number | undefined })._overheadElapsedMs = undefined
        ;(unit as { _overheadTtlMs?: number | undefined })._overheadTtlMs = undefined
      }
    }
  }
}

export function addLocalSystemMessageImpl(
  this: ClientWorldInternal,
  text: string,
  color = 4,
  nowMs?: number,
  silent = false,
): ChatLogEntry {
  const tNow = this.resolveEventNowMs(nowMs)
  const entry: ChatLogEntry = {
    id: this._nextChatEntryId++,
    kind: 'system',
    text,
    rawText: text,
    formattedEn: text,
    formattedZh: text,
    color,
    createdAtMs: tNow,
    expireAtMs: tNow + CHAT_LINE_TTL_MS,
    elapsedMs: 0,
  }
  this._chatLog.push(entry)
  while (this._chatLog.length > MESSAGE_LOG_MAX_ENTRIES) {
    this._chatLog.shift()
  }
  this._activeChatStream.push({ ...entry })
  while (this._activeChatStream.length > MESSAGE_LOG_MAX_ENTRIES) {
    this._activeChatStream.shift()
  }
  // D2Client.dll 0x6FB2D9EA..0x6FB2DA1A: play sound ID 6 (cursor_switch) when adding a screen message, deduped per frame.
  if (!silent) {
    const worldAny = this as unknown as {
      _lastChatNotifyFrame?: number
      frameCount?: number
      pushSoundRequest?: (req: { kind: string; soundId: number }) => void
    }
    const curFrame = worldAny.frameCount ?? 0
    if (worldAny._lastChatNotifyFrame !== curFrame) {
      worldAny._lastChatNotifyFrame = curFrame
      worldAny.pushSoundRequest?.({ kind: 'sound', soundId: 6 })
    }
  }
  return entry
}

export function setPlayerSquelchedImpl(this: ClientWorldInternal, unitId: number, squelched: boolean): void {
  const member = this._party.get(unitId)
  if (squelched) {
    this._squelchedPlayerIds.add(unitId)
    if (member?.charName) {
      this._squelchedPlayerNames.add(member.charName.toLowerCase())
    }
  } else {
    this._squelchedPlayerIds.delete(unitId)
    if (member?.charName) {
      this._squelchedPlayerNames.delete(member.charName.toLowerCase())
    }
  }
  if (member) {
    member.squelched = squelched
  }
}

export function setPlayerIgnoredImpl(this: ClientWorldInternal, unitId: number, ignored: boolean): void {
  const member = this._party.get(unitId)
  if (ignored) {
    this._ignoredPlayerIds.add(unitId)
    if (member?.charName) {
      this._ignoredPlayerNames.add(member.charName.toLowerCase())
    }
  } else {
    this._ignoredPlayerIds.delete(unitId)
    if (member?.charName) {
      this._ignoredPlayerNames.delete(member.charName.toLowerCase())
    }
  }
  if (member) {
    member.ignored = ignored
  }
}

function matchesNamedSocialSet(
  nameArg: string,
  names: ReadonlySet<string>,
  party: ClientWorldInternal['_party'],
  flag: 'squelched' | 'ignored',
): boolean {
  const trimmed = nameArg.trim()
  if (!trimmed) return false
  const candidates = new Set<string>([trimmed.toLowerCase()])
  const charPart = bncsUserCharacterName113c(trimmed)
  if (charPart) candidates.add(charPart.toLowerCase())
  const replyPart = extractBncsReplyTarget113c(trimmed)
  if (replyPart) candidates.add(replyPart.toLowerCase())
  for (const candidate of candidates) {
    if (names.has(candidate)) return true
  }
  for (const m of party.values()) {
    if (m[flag] && m.charName && candidates.has(m.charName.toLowerCase())) {
      return true
    }
  }
  return false
}

export function isPlayerSquelchedImpl(this: ClientWorldInternal, unitIdOrName?: number | string, charName?: string): boolean {
  const unitId = typeof unitIdOrName === 'number' ? unitIdOrName : undefined
  const nameArg = typeof unitIdOrName === 'string' ? unitIdOrName : charName
  if (unitId !== undefined && unitId !== 0) {
    if (this._squelchedPlayerIds.has(unitId)) return true
    if (this._party.get(unitId)?.squelched === true) return true
  }
  if (nameArg) {
    return matchesNamedSocialSet(nameArg, this._squelchedPlayerNames, this._party, 'squelched')
  }
  return false
}

export function isPlayerIgnoredImpl(this: ClientWorldInternal, unitIdOrName?: number | string, charName?: string): boolean {
  const unitId = typeof unitIdOrName === 'number' ? unitIdOrName : undefined
  const nameArg = typeof unitIdOrName === 'string' ? unitIdOrName : charName
  if (unitId !== undefined && unitId !== 0) {
    if (this._ignoredPlayerIds.has(unitId)) return true
    if (this._party.get(unitId)?.ignored === true) return true
  }
  if (nameArg) {
    return matchesNamedSocialSet(nameArg, this._ignoredPlayerNames, this._party, 'ignored')
  }
  return false
}
