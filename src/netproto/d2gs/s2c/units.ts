/**
 * D2GS S->C Unit Assign, Remove, and Mode Decoders (1.13c).
 * Verified against D2Client.dll 0x6fb5df70 (0x09), 0x6fb5ca40 (0x0A), 0x6fb5f5f0 (0x0C),
 * 0x6fb5f560 (0x0E), 0x6fb5daa0 (0x11), 0x6fb5df40 (0x51), 0x6fb5df20 (0x59),
 * 0x6fb5f390 (0x69), and 0x6fb5e420 (0xAC).
 */

import { BitReader } from '../../core/bit-reader.ts'
import { BitWriter } from '../../core/bit-writer.ts'
import { ByteReader } from '../../core/byte-reader.ts'
import { ByteWriter } from '../../core/byte-writer.ts'
import { resolveTextCodec, type TextEncoding } from '../../core/text-codec.ts'
import { wireUnitTypeId, type ItemDataTables, type ItemStat } from '../../domain/ids.ts'
import type { ServerEvent } from '../../domain/server-event.ts'
import { lookupMonsterAnimCompBitWidths } from './monstats2-comp-bits.ts'
import { requirePacketLength, unitLookupMiss } from './packet-length.ts'
import { readStateStats } from './states.ts'

/** 0x09 AssignWarp (11B, D2Client.dll 0x6fb5df70) */
export function decode0x09AssignWarp(pkt: Uint8Array): ServerEvent {
  const r = new ByteReader(pkt)
  r.u8() // 0x09
  const unitTypeRaw = r.u8()
  const unitType = wireUnitTypeId(unitTypeRaw)
  if (unitType === undefined) return unitLookupMiss(pkt) // #1656: D2Client unit lookup fails
  const id = r.u32LE()
  const warpId = r.u8()
  const x = r.u16LE()
  const y = r.u16LE()
  return {
    type: 'UnitAssign',
    classId: warpId,
    unit: {
      unitType,
      id,
      classId: warpId,
      warpId,
      x,
      y,
    },
  }
}

/** 0x0A RemoveUnit (6B, D2Client.dll 0x6fb5ca40): removes any unit type 0..5 except own roster merc. */
export function decode0x0ARemoveUnit(pkt: Uint8Array): ServerEvent {
  requirePacketLength(pkt, '0x0A RemoveUnit', 6)
  const r = new ByteReader(pkt)
  r.u8() // 0x0A
  const unitTypeRaw = r.u8()
  const unitType = wireUnitTypeId(unitTypeRaw)
  if (unitType === undefined) return unitLookupMiss(pkt) // #1656: D2Client unit lookup fails
  const id = r.u32LE()
  return {
    type: 'UnitRemove',
    unitType,
    id,
  }
}

/**
 * 0x0C NPCGetHit (9B, D2Client.dll 0x6fb5f5f0 -> 0x6fada750):
 * `[1]` unitType, `[2..5]` u32 id, `[6]` u8 nMessageType (typically `0x13`), `[7]` u8 msg[0] (hitClass),
 * `[8]` u8 msg[1] (rawLife: bit 7 `0x80` -> `0x6facfca0` sets `pMonsterData+0x17` bit 0; low 7 bits
 * `& 0x7f` update stat 6 only when non-zero, never killing on 0). Does NOT update party roster HP.
 */
export function decode0x0CNpcGetHit(pkt: Uint8Array): ServerEvent {
  requirePacketLength(pkt, '0x0C NPCGetHit', 9)
  const r = new ByteReader(pkt)
  r.u8() // 0x0C
  const unitTypeRaw = r.u8()
  const unitType = wireUnitTypeId(unitTypeRaw)
  if (unitType === undefined) return unitLookupMiss(pkt) // #1656: D2Client unit lookup fails
  const id = r.u32LE()
  const rawCmd = r.u8()
  const hitClass = r.u8()
  const rawLife = r.u8()
  const lifePct = rawLife & 0x7f
  return {
    type: 'UnitMode',
    source: 0x0c,
    unitType,
    id,
    rawCmd,
    hitClass,
    rawLife,
    lifePct,
  }
}

/**
 * 0x0E SetObjectState (12B, D2Client.dll 0x6fb5f560): `[1]` unit type, `[2..5]` id, `[6]` event code, `[7]` flag,
 * `[8..11]` u32 mode.
 *
 * D2Client 0x6fb5f560 passes `pkt[6]` as the event and `{pkt[7], mode}` to 0x6fada750, which sends objects to
 * ObjectEvent 0x6fad5ce0: event 3 = set mode (0x6fad59f0, the only path that also sets the object light),
 * event 0x15 = operate fx (0x6fad4b90, `pkt[7]` = player id; mode untouched), any other event is fatal (0x6fad5ced).
 * The flag is the door path argument of DoorSetMode 0x6fad5040 for doors.
 */
export function decode0x0ESetObjectState(pkt: Uint8Array): ServerEvent {
  requirePacketLength(pkt, '0x0E SetObjectState', 12)
  const r = new ByteReader(pkt)
  r.u8() // 0x0E
  const unitTypeRaw = r.u8()
  const unitType = wireUnitTypeId(unitTypeRaw)
  if (unitType === undefined) return unitLookupMiss(pkt) // #1656: D2Client unit lookup fails
  const id = r.u32LE()
  const eventCode = r.u8()
  const eventFlag = r.u8()
  const mode = r.u32LE()
  return {
    type: 'UnitMode',
    source: 0x0e,
    unitType,
    id,
    mode,
    eventCode,
    eventFlag,
  }
}

/**
 * 0x11 UnitOverlay (8B, D2Client.dll 0x6fb5daa0; generic handler, table entry 0x6FB8DF2C, not queued per unit).
 *
 * Server side: D2MOO `STAT_UNIT_DOOVERLAY` (`SUnitMsg.cpp:396-411`), sent whenever an Overlay.txt overlay is
 * put on a unit (e.g. every successful hit of a skill with `SrvOverlay`, `Skills.cpp:2118`).
 * Client side: find the unit by (type, id) (`0x6fb5dab8`), bounds-check the u16 against the Overlay.txt record
 * count (`0x6fb5dad9`) and create the overlay (`0x6fb5daed` → `0x6fb1b300`). It never changes mode, HP,
 * ISDEAD or position. The raw unit type is kept (the server uses type 6 / id 0xFFFFFFFF when it has no unit,
 * which makes the client's lookup fail).
 */
export function decode0x11UnitOverlay(pkt: Uint8Array): ServerEvent {
  requirePacketLength(pkt, '0x11 UnitOverlay', 8)
  const r = new ByteReader(pkt)
  r.u8() // 0x11
  const rawUnitType = r.u8()
  const id = r.u32LE()
  const overlayIndex = r.u16LE()
  return {
    type: 'UnitOverlay',
    rawUnitType,
    id,
    overlayIndex,
  }
}

/**
 * Encode S2C 0x11 UnitOverlay (8B, D2Game `STAT_UNIT_DOOVERLAY` / `D2GAME_STATES_SendEventS2C_6FC91B20`).
 * Layout:
 * - [0] u8 = 0x11
 * - [1] u8 = rawUnitType (0=player, 1=monster, etc.)
 * - [2..5] u32LE = unit GUID (`id`)
 * - [6..7] u16LE = `Overlay.txt` row index (`overlayIndex`)
 */
export function encode0x11UnitOverlay(params: {
  readonly rawUnitType: number
  readonly id: number
  readonly overlayIndex: number
}): Uint8Array {
  const w = new ByteWriter(8)
  w.u8(0x11)
  w.u8(params.rawUnitType & 0xff)
  w.u32LE(params.id >>> 0)
  w.u16LE(params.overlayIndex & 0xffff)
  return w.toUint8Array()
}

/** 0x51 AssignObject (14B, D2Client.dll 0x6fb5df40 -> 0x6fb575c0 -> 0x6fb57400) */
export function decode0x51AssignObject(pkt: Uint8Array): ServerEvent {
  requirePacketLength(pkt, '0x51 AssignObject', 14)
  const r = new ByteReader(pkt)
  r.u8() // 0x51
  const unitTypeRaw = r.u8()
  const unitType = wireUnitTypeId(unitTypeRaw)
  if (unitType === undefined) return unitLookupMiss(pkt) // #1656: D2Client unit lookup fails
  const id = r.u32LE()
  const classId = r.u16LE()
  const x = r.u16LE()
  const y = r.u16LE()
  const mode = r.u8()
  const interactType = r.u8()
  return {
    type: 'UnitAssign',
    source: 0x51,
    classId,
    unit: {
      unitType,
      id,
      classId,
      x,
      y,
      mode,
      flags: interactType,
      interactType,
    },
  }
}

/**
 * 1.13c D2Client.dll `0x6fb82e68` (`30` entries) mapping monster state-command byte (`pkt[5]` in
 * `0x67`, `0x68`, `0x69`, `0x6A`, `0x6B`) to canonical `MonMode.txt` ID (`0..16`).
 * Inverse of D2Game.dll `0x6fd1a718` (`g_aMonModePacketTable`).
 */
export const MONSTER_CMD_TO_MODE: readonly number[] = [
  2, // 0x00: WL (0x68 walk)
  2, // 0x01: WL (0x67 walk)
  16, // 0x02: special
  16, // 0x03: special
  7, // 0x04: SC (SkillCast no target)
  7, // 0x05: SC (SkillCast with target)
  3, // 0x06: GH (Get Hit)
  1, // 0x07: NU (Neutral / 0x6D stop)
  0, // 0x08: DT (Death animation)
  12, // 0x09: DD (Dead corpse)
  4, // 0x0A: A1 (Attack 1 with target)
  4, // 0x0B: A1 (Attack 1 no target)
  8, // 0x0C: S1 (Skill 1 no target)
  8, // 0x0D: S1 (Skill 1 with target)
  9, // 0x0E: S2 (Skill 2 no target)
  9, // 0x0F: S2 (Skill 2 with target)
  5, // 0x10: A2 (Attack 2 with target)
  5, // 0x11: A2 (Attack 2 no target)
  6, // 0x12: BL (Block)
  16, // 0x13: special
  13, // 0x14: KB (Knockback)
  14, // 0x15: XX (Sequence)
  14, // 0x16: XX (Sequence)
  15, // 0x17: RN (0x67 run)
  15, // 0x18: RN (0x68 run)
  8, // 0x19: S1 (Skill 1)
  10, // 0x1A: S3 (Skill 3 no target)
  10, // 0x1B: S3 (Skill 3 with target)
  11, // 0x1C: S4 (Skill 4 no target)
  11, // 0x1D: S4 (Skill 4 with target)
]

export function resolveMonsterCmdMode(rawCmd: number): number {
  const mapped = MONSTER_CMD_TO_MODE[rawCmd]
  return mapped !== undefined ? mapped : rawCmd
}

/**
 * Resolve monster life byte from `s[2]` (`pkt[10]` on `0x69`/`0x6B`, `pkt[11]` on `0x6A`/`0x6C`)
 * per `D2Client.dll 0x6fafdc70`:
 * - `0x08` (`MONMODE_DEATH`, `0x6fafe298`) / `0x09` (`MONMODE_DEAD`, `0x6fafe79c`): `0`.
 * - `0x06` (`MONMODE_GETHIT`, `0x6fafe0b1..0x6fafe0bf`): `v = paramByte & 0x7f`; if `0` skip (`undefined`),
 *   if `v > 1` increment (`v + 1`, so `0x7f -> 128`).
 * - `0x07` (`MONMODE_NEUTRAL`, `0x6fafe8f2..0x6fafe902`): unmasked `paramByte` when non-zero (capped at `128`).
 * - All other commands (`0x00..0x05`, `0x0A..0x1D`): `s[2]` is NOT a life byte (e.g. knockback step / skill param)
 *   and MUST return `undefined` so merc/pet `lifePct` is never corrupted.
 */
export function resolveMonsterCmdLifePct(rawCmd: number, paramByte: number): number | undefined {
  if (rawCmd === 0x08 || rawCmd === 0x09) {
    return 0
  }
  if (rawCmd === 0x06) {
    let masked = paramByte & 0x7f
    if (masked === 0) return undefined
    if (masked > 1) masked = (masked + 1) | 0
    return masked
  }
  if (rawCmd === 0x07) {
    const raw = paramByte & 0xff
    return raw > 0 ? Math.min(128, raw) : undefined
  }
  return undefined
}

/**
 * 0x59 AssignPlayer (26B, D2Client.dll 0x6fb5df20 -> 0x6fb57630 -> 0x6fac91e0):
 * - Decodes fixed 16-byte character name with active `encoding` (`ctx.encoding`).
 * - Sets initial anim mode to `5` (`PLRMODE_TOWN_NEUTRAL`, `0x6fac9275: push 0x5; call D2Common.#11090`).
 */
export function decode0x59AssignPlayer(pkt: Uint8Array, encoding?: TextEncoding): ServerEvent {
  requirePacketLength(pkt, '0x59 AssignPlayer', 26)
  const codec = resolveTextCodec(encoding)
  const r = new ByteReader(pkt)
  r.u8() // 0x59
  const id = r.u32LE()
  const classId = r.u8()
  const name = r.fixedCString(16, codec)
  const x = r.u16LE()
  const y = r.u16LE()
  return {
    type: 'UnitAssign',
    source: 0x59,
    classId,
    unit: {
      unitType: 0,
      id,
      classId,
      name,
      x,
      y,
      mode: 5,
    },
  }
}

/**
 * 0x69 SetNPCMode (12B, D2Client.dll 0x6fb5f390 -> 0x6fafdc70)
 *
 * Commands 0x08 (DT) and 0x09 (DD) never read the packet x/y on the client (`0x6FAFE298` / `0x6FAFE79C`): the
 * monster dies where the client currently has it. For DT the server fills those words with the path's last point
 * (D2MOO `MonsterMsg.cpp:206-219` `sub_6FC65C70`, `PATH_GetLastPointX/Y`) — a stale path end — so no position is
 * emitted for them.
 *
 * `npc.s = {x @06, y @08, u8 @0A, 2, 0, 4, u8 @0B}` exactly as the 0x6FB5F390 builder stacks it; no drift check.
 */
export function decode0x69SetNpcMode(pkt: Uint8Array): ServerEvent {
  requirePacketLength(pkt, '0x69 SetNPCMode', 12)
  const r = new ByteReader(pkt)
  r.u8() // 0x69
  const id = r.u32LE()
  const rawCmd = r.u8()
  const x = r.u16LE()
  const y = r.u16LE()
  const paramByte = r.u8()
  const b0B = r.u8()
  const lifePct = resolveMonsterCmdLifePct(rawCmd, paramByte)
  return {
    type: 'UnitMode',
    unitType: 1,
    id,
    mode: resolveMonsterCmdMode(rawCmd),
    ...(lifePct !== undefined ? { lifePct } : {}),
    npc: { opcode: 0x69, cmd: rawCmd, s: [x, y, paramByte, 2, 0, 4, b0B] },
  }
}

/**
 * 0x6A NPCAction (12B, D2Client.dll 0x6fb5f340 -> 0x6fafdc70).
 * `npc.s = {target type @06, target id @07, u8 @0B, 2, 0, 4, <uninitialised>}`; no drift check.
 */
export function decode0x6ANpcAction(pkt: Uint8Array): ServerEvent {
  requirePacketLength(pkt, '0x6A NPCAction', 12)
  const r = new ByteReader(pkt)
  r.u8() // 0x6A
  const id = r.u32LE()
  const rawCmd = r.u8()
  const rawTargetType = r.u8()
  const targetId = r.u32LE()
  const paramByte = r.u8()
  const lifePct = resolveMonsterCmdLifePct(rawCmd, paramByte)
  return {
    type: 'UnitMode',
    unitType: 1,
    id,
    mode: resolveMonsterCmdMode(rawCmd),
    ...(lifePct !== undefined ? { lifePct } : {}),
    npc: { opcode: 0x6a, cmd: rawCmd, s: [rawTargetType, targetId, paramByte, 2, 0, 4, null] },
  }
}

/**
 * 0x6B NPCAction2 (16B, D2Client.dll 0x6fb5f7c0 -> 0x6fb5f390 -> 0x6fafdc70): drift check at
 * (u16 @0C, u16 @0E) (0x6FB5F7D7), then the 0x69 builder over bytes @05..@0B.
 */
export function decode0x6BNpcAction2(pkt: Uint8Array): ServerEvent {
  requirePacketLength(pkt, '0x6B NPCAction2', 16)
  const r = new ByteReader(pkt)
  r.u8() // 0x6B
  const id = r.u32LE()
  const rawCmd = r.u8()
  const sx = r.u16LE()
  const sy = r.u16LE()
  const paramByte = r.u8()
  const b0B = r.u8()
  const x = r.u16LE()
  const y = r.u16LE()
  const lifePct = resolveMonsterCmdLifePct(rawCmd, paramByte)
  return {
    type: 'UnitMode',
    unitType: 1,
    id,
    mode: resolveMonsterCmdMode(rawCmd),
    ...(lifePct !== undefined ? { lifePct } : {}),
    npc: {
      opcode: 0x6b,
      cmd: rawCmd,
      s: [sx, sy, paramByte, 2, 0, 4, b0B],
      driftCheckAt: { x, y },
    },
  }
}

/**
 * 0x76 HoverTextClear (6B, D2Client.dll 0x6fb5d370).
 *
 * The client looks the unit up in the table of wire type `pkt[1]` (0x6fb5d39d -> 0x6FB54E20), frees its
 * overhead hover message at unit+0xA4 (0x6fb5d3b5 -> D2Common #10422 CHAT_FreeHoverMsg) and zeroes the field.
 * Nothing else: no mode, HP or ISDEAD change. The server (D2MOO `sub_6FCC5FA0`) sends it when a unit flagged
 * UNITFLAG_HASTXTMSG no longer has hover text — the text timed out or was freed at death (`sub_6FC63E80`).
 * Decoding it as a mode change revived dead units into NU (Refs #916).
 */
export function decode0x76HoverTextClear(pkt: Uint8Array): ServerEvent {
  requirePacketLength(pkt, '0x76 HoverTextClear', 6)
  const r = new ByteReader(pkt)
  r.u8() // 0x76
  const rawUnitType = r.u8()
  const id = r.u32LE()
  return {
    type: 'UnitHoverTextClear',
    rawUnitType,
    id,
  }
}

/**
 * 0xAC AssignNPC (variable pkt[12], D2Game.dll 0x6fcaca40 -> D2Client.dll 0x6fb5e420).
 *
 * Bitstream layout starting at offset 13 (`0x6fb5e462`):
 * - 4 bits: initial monster mode `nMode` (`0x6fb5e462..0x6fb5e648`, passed verbatim into `0x6fb57780`
 *   without clamping `S1(8)`/`S2(9)` or other alive modes).
 * - 1 bit: `hasAnimComp` (`0x6fb5e47f`)
 *   - If `hasAnimComp === 1`, looks up `MonStats2` via `0x6fab1260((i16)classId)`; a NULL lookup aborts
 *     the handler immediately (`0x6fb5e494: je 0x6fb5e860`). Otherwise 16 component variant values follow
 *     with bit widths from `monstats2.bin[wMonStatsEx].nComponentVariants[0..15]`.
 * - 1 bit: `hasMonsterFlags` (`0x6fb5e4fc`)
 *   - If `hasMonsterFlags === 1`:
 *     - 5 flag bits: `champion (0x04)`, `unique (0x08)`, `superunique (0x02)`, `minion (0x10)`, `ghostly (0x40)`
 *     - If `superunique`: signed 16-bit `superUniqueId` (`0x6fb5e57e`, `Fog.#10129`)
 *     - `uint8` `bossMods` read until the mandatory `0x00` terminator (`0x6fb5e5a0..0x6fb5e5c1`;
 *       `D2Game.dll 0x6fcacd1d` always emits the trailing `0x00` even after 9 non-zero mods)
 *     - 16-bit `nameSeed` truncated to its low 8 bits (`0x6fb5e5ca..0x6fb5e5cf: movzx si, al`)
 *     - 1 bit: `hasOwner` (`0x6fb5e5da`), followed by 32-bit `monsterOwnerId` (`nOwnerGUID`, `0x6fb5e5ea`) when `1`.
 *   - If `hasMonsterFlags === 0` there is NO owner bit: the client jumps straight to 0x6fb5e5f1
 *     (`je 0x6fb5e5f1` at 0x6fb5e503) and D2Game.dll writes only the single 0 bit (0x6fcacbb3 -> 0x6fcacdb8).
 * - 1 bit + 31-bit player owner GUID (`0x6fb5e717..0x6fb5e730` -> `D2Common.#10069` SetOwner(unit, 0, id)),
 *   independent of the flags-block 32-bit `nOwnerGUID`.
 * - 1 bit `hasStats` (`0x6fb5e73c`), then 9-bit stat ids until 0x1FF read with ItemStatCost
 *   `Send Param Bits` / `Send Bits` / `Signed` exactly like 0xA8 (`0x6fb5e752..0x6fb5e85a`; D2Game.dll
 *   0x6fcace0a..0x6fcacf3f only sends `Send Other` stats). A stat the table lacks ends the list.
 */
export function decode0xACAssignNpc(pkt: Uint8Array, tables?: ItemDataTables): ServerEvent {
  const r = new ByteReader(pkt)
  r.u8() // 0xAC
  const id = r.u32LE()
  const classId = r.u16LE()
  const x = r.u16LE()
  const y = r.u16LE()
  const lifePct = r.u8()
  const packetLen = r.u8()

  let rawMode: number | undefined
  let flags = 0
  let isChampion: boolean | undefined
  let isUnique: boolean | undefined
  let isSuperUnique: boolean | undefined
  let superUniqueId: number | undefined
  let bossMods: number[] | undefined
  let nameSeed: number | undefined
  let compVariants: number[] | undefined
  let ownerId: number | undefined
  let playerOwnerId: number | undefined
  let stats: ItemStat[] | undefined

  if (packetLen > 13 && pkt.byteLength >= 13) {
    const bitReader = new BitReader(pkt.subarray(13, Math.min(pkt.byteLength, packetLen)))
    if (bitReader.remainingBits >= 4) {
      rawMode = bitReader.readBits(4) // 4-bit initial monster mode (D2Client.dll 0x6fb5e462)
      if (bitReader.remainingBits >= 1) {
        const hasAnimComp = bitReader.readBit()
        let canReadFlags = true
        if (hasAnimComp === 1) {
          // D2Client.dll 0x6fb5e488..0x6fb5e494: movsx eax, si; call 0x6fab1260; test ebx, ebx; je ret
          const widths = lookupMonsterAnimCompBitWidths(classId)
          if (widths === undefined) {
            return unitLookupMiss(pkt)
          }
          const comps: number[] = []
          for (let i = 0; i < 16; i++) {
            const w = widths[i]!
            if (bitReader.remainingBits < w) {
              canReadFlags = false
              break
            }
            comps.push(bitReader.readBits(w))
          }
          if (canReadFlags) {
            compVariants = comps
          }
        }

        if (canReadFlags && bitReader.remainingBits >= 1) {
          const hasMonsterFlags = bitReader.readBit()
          let flagsComplete = true
          if (hasMonsterFlags === 1) {
            if (bitReader.remainingBits < 5) {
              flagsComplete = false
            } else {
              if (bitReader.readBit()) {
                flags |= 0x04 // champion
                isChampion = true
              }
              if (bitReader.readBit()) {
                flags |= 0x08 // unique
                isUnique = true
              }
              if (bitReader.readBit()) {
                flags |= 0x02 // superunique
                isSuperUnique = true
              }
              if (bitReader.readBit()) flags |= 0x10 // minion
              if (bitReader.readBit()) flags |= 0x40 // ghostly
              if (isSuperUnique) {
                if (bitReader.remainingBits >= 16) {
                  // D2Client.dll 0x6fb5e57e: Fog.#10129 signed 16-bit read (e.g. 0xFFFF -> -1)
                  superUniqueId = bitReader.readSignedBits(16)
                } else {
                  flagsComplete = false
                }
              }
              if (flagsComplete) {
                // D2Client.dll 0x6fb5e5a0..0x6fb5e5c1 & D2Game.dll 0x6fcacd00..0x6fcacd26:
                // always reads u8 bytes until the 0x00 terminator (even after 9 non-zero mods).
                const mods: number[] = []
                while (true) {
                  if (bitReader.remainingBits < 8) {
                    flagsComplete = false
                    break
                  }
                  const mod = bitReader.readBits(8)
                  if (mod === 0) break
                  if (mods.length < 9) {
                    mods.push(mod)
                  }
                }
                if (mods.length > 0) {
                  bossMods = mods
                }
              }
              if (flagsComplete && bitReader.remainingBits >= 16) {
                // D2Client.dll 0x6fb5e5ca..0x6fb5e5cf: Fog.#10130(16) followed by `movzx si, al` (low 8 bits).
                nameSeed = bitReader.readBits(16) & 0xff
              } else {
                flagsComplete = false
                if ((flags & 0x08) !== 0 && nameSeed === undefined) {
                  // D2Client.dll 0x6fb5e4eb (`xor esi, esi`) + 0x6fb5e5ca (short-read returns 0):
                  // never leave unique flag 0x08 paired with an undefined nameSeed on truncated 0xAC.
                  nameSeed = 0
                }
              }
              // Owner bit exists only inside the flags block (0x6fb5e5da / 0x6fb5e5ea).
              if (flagsComplete && bitReader.remainingBits >= 1) {
                if (bitReader.readBit() === 1) {
                  if (bitReader.remainingBits >= 32) {
                    ownerId = bitReader.readBits(32) >>> 0
                  } else {
                    flagsComplete = false
                  }
                }
              } else {
                flagsComplete = false
              }
            }
          }

          // 1 bit + 31-bit player owner (0x6fb5e717 -> #10069 SetOwner(unit, UNIT_PLAYER, id)).
          if (flagsComplete && bitReader.remainingBits >= 1) {
            if (bitReader.readBit() === 1) {
              if (bitReader.remainingBits >= 31) {
                playerOwnerId = bitReader.readBits(31) >>> 0
              } else {
                flagsComplete = false
              }
            }
            // 1 bit hasStats + Send-Other stat list (0x6fb5e73c..0x6fb5e85a).
            if (flagsComplete && tables && bitReader.remainingBits >= 1 && bitReader.readBit() === 1) {
              const read = readStateStats(bitReader, tables)
              if (read.stats.length > 0) {
                stats = read.stats
              }
            }
          }
        }
      }
    }
  }

  // D2Client.dll 0x6fb5e462..0x6fb5e648: 4-bit nMode is passed straight to CreateMonster without clamping.
  const mode = rawMode !== undefined ? rawMode : lifePct <= 0 ? 12 : 1

  // D2Client.dll 0x6fafd512..0x6fafd59c (D2CLIENT_InitMonsterUnit): initial facing seeded by unit id
  const direction = Math.imul(id, 0x6ac690c5) & 0x3f

  return {
    type: 'UnitAssign',
    source: 0xac,
    classId,
    unit: {
      unitType: 1,
      id,
      classId,
      x,
      y,
      mode,
      direction,
      lifePct,
      flags,
      ...(isChampion !== undefined ? { isChampion } : {}),
      ...(isUnique !== undefined ? { isUnique } : {}),
      ...(isSuperUnique !== undefined ? { isSuperUnique } : {}),
      ...(superUniqueId !== undefined ? { superUniqueId } : {}),
      ...(bossMods !== undefined ? { bossMods } : {}),
      ...(nameSeed !== undefined ? { nameSeed } : {}),
      ...(compVariants !== undefined ? { compVariants } : {}),
      // Preserve both independent owners: 32-bit flags-block nOwnerGUID (0x6fb5e5ea) and
      // 31-bit trailing player owner (0x6fb5e727 -> D2Common.#10069 SetOwner(unit, 0, id)).
      ...(ownerId !== undefined ? { monsterOwnerId: ownerId } : {}),
      ...(playerOwnerId !== undefined
        ? { ownerType: 0 as const, ownerId: playerOwnerId, playerOwnerId }
        : ownerId !== undefined
          ? { ownerId }
          : {}),
      ...(stats !== undefined ? { stats } : {}),
    },
  }
}

/**
 * Encode S2C `0xAC AssignNPC` (D2Game.dll `0x6fcaca40` -> D2Client.dll `0x6fb5e420`).
 * Round-trips exact monster `classId`, `(x, y)`, `lifePct`, `mode`, rank flags (`champion`,
 * `unique`, `superunique` + `superUniqueId`, `minion`), `bossMods`, `nameSeed`, and `playerOwnerId`.
 */
export function encode0xACAssignNpc(params: {
  readonly id: number
  readonly classId: number
  readonly x: number
  readonly y: number
  readonly lifePct?: number | undefined
  readonly mode?: number | undefined
  readonly flags?: number | undefined
  readonly isChampion?: boolean | undefined
  readonly isUnique?: boolean | undefined
  readonly isSuperUnique?: boolean | undefined
  readonly isMinion?: boolean | undefined
  readonly superUniqueId?: number | undefined
  readonly bossMods?: readonly number[] | undefined
  readonly nameSeed?: number | undefined
  readonly compVariants?: readonly number[] | undefined
  readonly ownerId?: number | undefined
  readonly monsterOwnerId?: number | undefined
  readonly playerOwnerId?: number | undefined
}): Uint8Array {
  const lifePct = Math.max(0, Math.min(128, Math.round(params.lifePct ?? 128)))
  const rawMode = (params.mode !== undefined ? params.mode : lifePct <= 0 ? 12 : 1) & 0x0f

  const flags = params.flags ?? 0
  const isChampion = Boolean(params.isChampion || (flags & 0x04) !== 0)
  const isUnique = Boolean(params.isUnique || (flags & 0x08) !== 0)
  const isSuperUnique = Boolean(params.isSuperUnique || (flags & 0x02) !== 0)
  const isMinion = Boolean(params.isMinion || (flags & 0x10) !== 0)
  const isGhostly = (flags & 0x40) !== 0
  // D2Game.dll 0x6fcacd00..0x6fcacd26 writes up to 9 nonzero anMonUMod[0..8] bytes, always followed by 0x00.
  const mods = (params.bossMods ?? [])
    .filter((m) => Number.isInteger(m) && m > 0 && m <= 255)
    .slice(0, 9)
  const resolvedMonsterOwnerId =
    params.monsterOwnerId !== undefined
      ? params.monsterOwnerId
      : params.ownerId !== undefined &&
          params.ownerId > 0 &&
          (params.playerOwnerId === undefined || params.playerOwnerId <= 0)
        ? params.ownerId
        : undefined
  const hasMonsterOwner = resolvedMonsterOwnerId !== undefined
  const hasMonsterFlags =
    isChampion ||
    isUnique ||
    isSuperUnique ||
    isMinion ||
    isGhostly ||
    mods.length > 0 ||
    hasMonsterOwner

  const bw = new BitWriter()
  bw.writeBits(rawMode, 4)
  if (params.compVariants && params.compVariants.length > 0) {
    const widths = lookupMonsterAnimCompBitWidths(params.classId)
    if (widths === undefined) {
      throw new RangeError(`0xAC AssignNPC: classId ${String(params.classId)} has no MonStats2 record`)
    }
    bw.writeBit(1)
    for (let i = 0; i < 16; i++) {
      const width = widths[i]!
      const mask = (1 << width) - 1
      bw.writeBits((params.compVariants[i] ?? 0) & mask, width)
    }
  } else {
    bw.writeBit(0)
  }
  if (hasMonsterFlags) {
    bw.writeBit(1)
    bw.writeBit(isChampion ? 1 : 0)
    bw.writeBit(isUnique ? 1 : 0)
    bw.writeBit(isSuperUnique ? 1 : 0)
    bw.writeBit(isMinion ? 1 : 0)
    bw.writeBit(isGhostly ? 1 : 0)
    if (isSuperUnique) {
      bw.writeBits((params.superUniqueId ?? 0) & 0xffff, 16)
    }
    for (const mod of mods) {
      bw.writeBits(mod & 0xff, 8)
    }
    // D2Game.dll 0x6fcacd1d: ALWAYS emit trailing 0x00 terminator even when mods.length === 9.
    bw.writeBits(0, 8)
    bw.writeBits((params.nameSeed ?? 0) & 0xffff, 16)
    if (hasMonsterOwner) {
      bw.writeBit(1)
      bw.writeBits(resolvedMonsterOwnerId >>> 0, 32)
    } else {
      bw.writeBit(0)
    }
  } else {
    bw.writeBit(0)
  }
  if (params.playerOwnerId !== undefined && params.playerOwnerId > 0) {
    bw.writeBit(1)
    bw.writeBits(params.playerOwnerId & 0x7fffffff, 31)
  } else {
    bw.writeBit(0)
  }
  bw.writeBit(0) // hasStats = 0
  bw.alignToByte()

  const tail = bw.toUint8Array()
  const totalLen = 13 + tail.byteLength
  const w = new ByteWriter(totalLen)
  w.u8(0xac)
  w.u32LE(params.id >>> 0)
  w.u16LE(params.classId & 0xffff)
  w.u16LE(params.x & 0xffff)
  w.u16LE(params.y & 0xffff)
  w.u8(lifePct & 0xff)
  w.u8(totalLen & 0xff)
  w.bytes(tail)
  return w.toUint8Array()
}
