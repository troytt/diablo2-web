/**
 * D2GS S->C Mercenary & Summon Packet Decoders (1.13c).
 * Verified against D2Client.dll:
 * - 0x4E MercForHire (7B, 0x6fb5c0b0)
 * - 0x4F MercForHireListStart (1B, 0x6fb5c0e0)
 * - 0x7A SummonAction (13B, 0x6fb5c720)
 * - 0x81 AssignMerc (20B, 0x6fb5eba0)
 * - 0x9B MercReviveCost (7B, 0x6fb5e1e0)
 * - 0x9E..0xA2 MonsterStatByte/Word/Dword & MonsterStatAddByte/Word (0x6fb5ea40)
 */

import { ByteReader } from '../../core/byte-reader.ts'
import type { ServerEvent } from '../../domain/server-event.ts'
import { requirePacketLength } from './packet-length.ts'

/** 0x4E MercForHire (7B, D2Client.dll 0x6fb5c0b0 -> 0x6faf5a50, 10-slot cap) */
export function decode0x4EMercForHire(pkt: Uint8Array): ServerEvent {
  requirePacketLength(pkt, '0x4E MercForHire', 7)
  const r = new ByteReader(pkt)
  r.u8() // 0x4E
  const nameId = r.u16LE()
  const seed = r.u32LE()
  return {
    type: 'Merc',
    kind: 'hireList',
    nameId,
    value: seed,
  }
}

/** 0x4F MercForHireListStart (1B, D2Client.dll 0x6fb5c0e0) */
export function decode0x4FMercForHireListStart(_pkt: Uint8Array): ServerEvent {
  return {
    type: 'Merc',
    kind: 'hireList',
  }
}

/**
 * 0x7A SummonAction (13B, D2Client.dll 0x6fb5c720; D2Game.dll 0x6fcab290 / 0x6fcb6810):
 * - [0]     = 0x7A
 * - [1]     = u8 action (0 = remove from g_pPetList 0x6fad1840, non-zero = add 0x6fad18c0)
 * - [2]     = u8 petType (PetType.txt row index)
 * - [3..4]  = u16LE classId (MonStats.txt hcIdx)
 * - [5..8]  = u32LE ownerId
 * - [9..12] = u32LE mercId (pet unitId)
 */
export function decode0x7ASummonAction(pkt: Uint8Array): ServerEvent {
  requirePacketLength(pkt, '0x7A SummonAction', 13)
  const r = new ByteReader(pkt)
  r.u8() // 0x7A
  const action = r.u8()
  const petType = r.u8()
  const classId = r.u16LE()
  const ownerId = r.u32LE()
  const mercId = r.u32LE()
  return {
    type: 'Merc',
    kind: 'assign',
    source: 0x7a,
    ownerId,
    mercId,
    classId,
    stat: action,
    value: petType,
    isSummonAction: true,
    summonAction: action,
    petType,
  }
}

/**
 * 0x81 AssignMerc (20B, D2Client.dll 0x6fb5eba0 -> 0x6fad1d60):
 * - [0]      = 0x81
 * - [1]      = u8 kind (7 = hireling: 0x6fad1d6c / 0x6fad1db6)
 * - [2..3]   = u16LE classId
 * - [4..7]   = u32LE ownerId
 * - [8..11]  = u32LE mercId
 * - [12..15] = u32LE seed
 * - [16..19] = u32LE name dword
 * The handler copies `{u32 @0xC, u32 @0x10, 0}` into the owner's pet record (+0x24/+0x28/+0x2C, 0x6fad1dc2..
 * 0x6fad1dd0); for kind 7 it passes `{u32 @0xC, u16 (@0x10 & 0xFFFF)}` to the merc name setter 0x6fafef50
 * (0x6fad1dd5..0x6fad1e33). There is no fallback between the two fields (#1661).
 */
export function decode0x81AssignMerc(pkt: Uint8Array): ServerEvent {
  requirePacketLength(pkt, '0x81 AssignMerc', 20)
  const r = new ByteReader(pkt)
  r.u8() // 0x81
  const petType = r.u8() // @0x1: pet kind (7 = hireling; all kinds register in g_pPetList)
  const classId = r.u16LE()
  const ownerId = r.u32LE()
  const mercId = r.u32LE()
  const seed = r.u32LE() // @0xC -> pet+0x24
  const nameDword = r.u32LE() // @0x10 -> pet+0x28
  const nameId = nameDword & 0xffff
  return {
    type: 'Merc',
    kind: 'assign',
    source: 0x81,
    petType,
    ownerId,
    mercId,
    classId,
    nameId,
    nameDword,
    seed,
    value: seed,
  }
}

/**
 * 0x9B MercReviveCost (7B, D2Client.dll 0x6fb5e1e0): the handler reads only two words,
 * `mov ax, word [eax+1]` (name id) and `movzx ecx, word [eax+3]` (cost), then jumps to 0x6fafa350;
 * bytes 5..6 are never read.
 */
export function decode0x9BMercReviveCost(pkt: Uint8Array): ServerEvent {
  const r = new ByteReader(pkt)
  r.u8() // 0x9B
  const nameId = r.u16LE()
  const cost = r.u16LE()
  return {
    type: 'Merc',
    kind: 'stat',
    nameId,
    value: cost,
  }
}

/** 0x9E MonsterStatByte (7B, D2Client.dll 0x6fb5ea40 jt[0] -> 0x6fb5ea5d: SetUnitStat u8 on any monster) */
export function decode0x9EMonsterStatByte(pkt: Uint8Array): ServerEvent {
  requirePacketLength(pkt, '0x9E MonsterStatByte', 7)
  const r = new ByteReader(pkt)
  r.u8() // 0x9E
  const stat = r.u8()
  const mercId = r.u32LE()
  const value = r.u8()
  return {
    type: 'Merc',
    kind: 'stat',
    source: 0x9e,
    mercId,
    stat,
    value,
  }
}

/** Backward-compatible alias for `decode0x9EMonsterStatByte`. */
export const decode0x9EMercAttrByte = decode0x9EMonsterStatByte

/** 0x9F MonsterStatWord (8B, D2Client.dll 0x6fb5ea40 jt[1] -> 0x6fb5ea78: SetUnitStat u16 on any monster) */
export function decode0x9FMonsterStatWord(pkt: Uint8Array): ServerEvent {
  requirePacketLength(pkt, '0x9F MonsterStatWord', 8)
  const r = new ByteReader(pkt)
  r.u8() // 0x9F
  const stat = r.u8()
  const mercId = r.u32LE()
  const value = r.u16LE()
  return {
    type: 'Merc',
    kind: 'stat',
    source: 0x9f,
    mercId,
    stat,
    value,
  }
}

/** Backward-compatible alias for `decode0x9FMonsterStatWord`. */
export const decode0x9FMercAttrWord = decode0x9FMonsterStatWord

/** 0xA0 MonsterStatDword (10B, D2Client.dll 0x6fb5ea40 jt[2] -> 0x6fb5ea63: SetUnitStat i32/u32 on any monster) */
export function decode0xA0MonsterStatDword(pkt: Uint8Array): ServerEvent {
  requirePacketLength(pkt, '0xA0 MonsterStatDword', 10)
  const r = new ByteReader(pkt)
  r.u8() // 0xA0
  const stat = r.u8()
  const mercId = r.u32LE()
  const value = stat === 13 ? r.u32LE() : r.i32LE()
  return {
    type: 'Merc',
    kind: 'stat',
    source: 0xa0,
    mercId,
    stat,
    value,
  }
}

/** Backward-compatible alias for `decode0xA0MonsterStatDword`. */
export const decode0xA0MercAttrDword = decode0xA0MonsterStatDword

/** 0xA1 MonsterStatAddByte (7B, D2Client.dll 0x6fb5ea40 jt[3] -> 0x6fb5ea68: AddUnitStat u8 delta on any monster) */
export function decode0xA1MonsterStatAddByte(pkt: Uint8Array): ServerEvent {
  requirePacketLength(pkt, '0xA1 MonsterStatAddByte', 7)
  const r = new ByteReader(pkt)
  r.u8() // 0xA1
  const stat = r.u8()
  const mercId = r.u32LE()
  const value = r.u8()
  return {
    type: 'Merc',
    kind: 'exp',
    source: 0xa1,
    mercId,
    stat,
    value,
  }
}

/** Backward-compatible alias for `decode0xA1MonsterStatAddByte`. */
export const decode0xA1MercExpByte = decode0xA1MonsterStatAddByte

/** 0xA2 MonsterStatAddWord (8B, D2Client.dll 0x6fb5ea40 jt[4] -> 0x6fb5ea73: AddUnitStat u16 delta on any monster) */
export function decode0xA2MonsterStatAddWord(pkt: Uint8Array): ServerEvent {
  requirePacketLength(pkt, '0xA2 MonsterStatAddWord', 8)
  const r = new ByteReader(pkt)
  r.u8() // 0xA2
  const stat = r.u8()
  const mercId = r.u32LE()
  const value = r.u16LE()
  return {
    type: 'Merc',
    kind: 'exp',
    source: 0xa2,
    mercId,
    stat,
    value,
  }
}

/** Backward-compatible alias for `decode0xA2MonsterStatAddWord`. */
export const decode0xA2MercExpWord = decode0xA2MonsterStatAddWord
