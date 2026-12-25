/**
 * D2GS S->C Chat, Overhead Speech, and Event Message Packet Decoders (1.13c).
 * Verified against D2Client.dll:
 * - 0x26 ChatMessage (variable null-terminated strings, 0x6fb5f9f0)
 * - 0x5A EventMessages (40B, 0x6fb5d6b0)
 */

import { ByteReader } from '../../core/byte-reader.ts'
import type { TextEncoding } from '../../core/text-codec.ts'
import { wireUnitTypeId } from '../../domain/ids.ts'
import type { ServerEvent } from '../../domain/server-event.ts'
import { requirePacketLength } from './packet-length.ts'

/**
 * 0x26 ChatMessage (variable size, D2Client.dll 0x6fb5f9f0 -> 0x6fb2f780):
 * u8 0x26 | u8 chatType | u8 locale | u8 unitType | u32 unitId | u8 color | u8 subType | string nick\0 | string msg\0
 *
 * `0x6fb2f780` handles only `chatType` in `{1, 2, 4, 5, 6, 7}`; all other values return immediately at
 * `0x6fb2fb63` without displaying anything (`kind: 'ignored'`). Unit lookup at `0x6fb2f816` accepts `unitId === 0`.
 */
export function decode0x26ChatMessage(pkt: Uint8Array, encoding: TextEncoding = 'gbk'): ServerEvent {
  const r = new ByteReader(pkt)
  r.u8() // 0x26
  const chatType = r.u8()
  const locale = r.u8() // locale
  const rawUnitType = r.u8()
  const unitType = wireUnitTypeId(rawUnitType) // outside 0..5: no unit can be found (#1656)
  const unitId = r.u32LE()
  const color = r.u8()
  const subType = r.u8()
  // D2Client 0x6fb5f9f0 copies the name into a 16-byte buffer (`push 0x10` -> Storm #501 SStrCopy) and the
  // message, found after the name's full length, into a 256-byte buffer (`push 0x100`) (#1662).
  const from = r.cStringBounded(0x10, encoding)
  const text = r.cStringBounded(0x100, encoding)

  let kind: 'say' | 'whisper' | 'overhead' | 'system' | 'ignored'
  if (chatType === 0x01 || chatType === 0x07) kind = 'say'
  else if (chatType === 0x02 || chatType === 0x06) kind = 'whisper'
  else if (chatType === 0x04) kind = 'system'
  else if (chatType === 0x05) kind = 'overhead'
  else kind = 'ignored'

  return {
    type: 'Chat',
    kind,
    from: from.length > 0 ? from : undefined,
    unit: unitType !== undefined ? { unitType, id: unitId } : undefined,
    ...(unitType === undefined ? { rawUnitType, rawUnitId: unitId } : {}),
    text,
    color,
    locale,
    eventType: chatType,
    subType,
    name1: from,
    name2: text,
  }
}

/**
 * 0x5A EventMessages (40B, D2Client.dll 0x6fb5d6b0 -> 0x6fb2e200):
 * u8 0x5A | u8 eventType | u8 color | u32 arg | u8 unk(subType) | char[16] name1 | char[16] name2
 *
 * The packet handler 0x6fb5d6b0 only decodes these raw fields. The TBL message text and its colour are built
 * by the client message routine 0x6fb2e200, which `ClientWorld.apply('Chat')` runs for every `kind: 'event'`
 * message (`formatEventPacket0x5A` in `src/common/chat/chat-113c.ts`, ENG and CHI) — so the decoder carries
 * no free text (`text: ''`) and the raw `color`.
 */
export function decode0x5AEventMessage(pkt: Uint8Array, encoding: TextEncoding = 'gbk'): ServerEvent {
  requirePacketLength(pkt, '0x5A EventMessages', 40)
  const r = new ByteReader(pkt)
  r.u8() // 0x5A
  const eventType = r.u8()
  const color = r.u8()
  const arg = r.u32LE()
  const subType = r.u8()
  // D2Client.dll 0x6fb2e01f..0x6fb2e024 clamps pkt[0x17] = 0 when name1 has length >= 15.
  const name1 = r.fixedCString(15, encoding)
  r.u8() // byte @0x17 NUL terminator slot
  // Preserve raw u16LE @0x18 before text decode (SuperUnique ID for event 0x06 subType 1, 0x6fb2e4c1).
  const name2Word = (pkt[0x18]! | (pkt[0x19]! << 8)) >>> 0
  const name2 = r.fixedCString(16, encoding)
  return {
    type: 'Chat',
    kind: 'event',
    from: name1 || undefined,
    text: '',
    color,
    eventType,
    arg,
    subType,
    name1,
    name2,
    name2Word,
  }
}
