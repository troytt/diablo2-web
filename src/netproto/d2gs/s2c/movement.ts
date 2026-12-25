/**
 * D2GS S->C Player and NPC Movement / Reassignment Packet Decoders (1.13c).
 * Verified against D2Client.dll 0x6fb5f590 (0x0D), 0x6fb5f510 (0x0F), 0x6fb5f4c0 (0x10),
 * 0x6fb5f640 (0x15), 0x6fb5f460 (0x67), 0x6fb5f3f0 (0x68), 0x6fb5f2b0 (0x6D), 0x6fb5d950 (0x96).
 */

import { BitReader } from '../../core/bit-reader.ts'
import { ByteReader } from '../../core/byte-reader.ts'
import { wireUnitTypeId } from '../../domain/ids.ts'
import type { ServerEvent } from '../../domain/server-event.ts'
import { requirePacketLength, unitLookupMiss } from './packet-length.ts'
import { toSignedVelocity } from './stats.ts'
import { MONSTER_CMD_TO_MODE, resolveMonsterCmdMode } from './units.ts'

/**
 * Coarse locomotion bucket for a 1.13c unit message command byte (`D2Client.dll 0x6fac9830` player
 * jump table `0x6fac9d18` and `0x6fb82e68` monster cmd table).
 * Only `0x17` (run to location) / `0x18` (run to target) are `'run'`; only `0x14` is `'knockback'`
 * (`0x13` is non-FHR damage, `0x09` is dead, `0x0e`/`0x0f` are monster S2, and `0x02`/`0x06`/`0x12`/`0x16`
 * are not run commands). The raw wire `moveType` is always preserved alongside this bucket on `0x0F`.
 */
export function resolveMoveMode(rawMoveType: number): 'walk' | 'run' | 'knockback' | 'stop' {
  if (rawMoveType === 0x14) {
    return 'knockback'
  }
  if (rawMoveType === 0x17 || rawMoveType === 0x18) {
    return 'run'
  }
  if (rawMoveType === 0x07) {
    return 'stop'
  }
  return 'walk'
}

/**
 * Map a player network message command code (`pkt[6]`) to 1.13c `PlrMode` (`0..19`), or `undefined`
 * when the command does not directly invoke `SetAnimMode` (0x6fada6c0).
 *
 * Verified against `D2Client.dll 0x6fac9830` (jump table `0x6fac9d18` / index table `0x6fac9d58`;
 * `0x6fac98ab..0x6fac98bc` sets `edi = inTown ? 5 : 1` (TN/NU) and `ebp = inTown ? 6 : 2` (TW/WL)):
 * - `0x00`: Walk to target unit (`0x6fac9963` -> `0x6fada070` -> `SetAnimMode(ebp = 6/2)`; L3 falls back to `5/1` if target unit missing).
 * - `0x01`: Walk to location (`0x6fac9939` -> `0x6fada040` -> `SetAnimMode(ebp = 6/2)`; L3 falls back to `5/1` if already at coord).
 * - `0x02`: Interact/special (`0x6fac9caa` -> `0x6fadac10`; no direct mode override -> `undefined`).
 * - `0x06`: `PLRMODE_GETHIT` (`4`, GH, `0x6fac99d1`, drift flag 1).
 * - `0x07`: `PLRMODE_NEUTRAL` / `PLRMODE_TNEUTRAL` (`5`/`1`, `0x6fac9c39`).
 * - `0x08`: `PLRMODE_DEATH` (`0`, DT, `0x6fac9b8d`, drift flag 0).
 * - `0x09`: `PLRMODE_DEAD` (`17`, DD, `0x6fac9c1b`).
 * - `0x12`: `PLRMODE_BLOCK` (`9`, BL, `0x6fac9b26`, drift flag 1).
 * - `0x13`: Non-FHR damage notification (`0x6fac984f` skips cancel, `0x6fac9a0d..0x6fac9ad1` attaches
 *   elemental hit overlay + sound + drift flag 1 without calling `0x6fada6c0` -> `undefined`).
 * - `0x14`: `PLRMODE_KNOCKBACK` (`19`, KB, `0x6fac9ad4` — the ONLY command entering mode 19).
 * - `0x15` / `0x16`: Skill-on-location / skill-on-target (`0x6fac990f` / `0x6fac98dc` -> `undefined`).
 * - `0x17` / `0x18`: `PLRMODE_RUN` (`3`, RN, `0x6fac9973` / `0x6fac99a2`).
 * - `0x19`: `PLRMODE_SKILL1` (`13`, S1, `0x6fac9cc6`, drift flag 0).
 * - All other codes (`0x03..0x05`, `0x0a..0x11`, `> 0x19`): invalid/fatal (`0x6fac9cf8` -> `undefined`).
 */
export function map0x0DCodeToPlrMode(rawCode: number, inTown = false): number | undefined {
  switch (rawCode) {
    case 0x00:
    case 0x01:
      return inTown ? 6 : 2 // TW / WL (0x6fac9963 / 0x6fac9939 -> SetAnimMode(ebp))
    case 0x07:
      return inTown ? 5 : 1 // TN / NU (0x6fac9c39 -> SetAnimMode(edi))
    case 0x06:
      return 4 // GH (Get Hit)
    case 0x08:
      return 0 // DT (Death)
    case 0x09:
      return 17 // DD (Dead)
    case 0x12:
      return 9 // BL (Block)
    case 0x13:
      return undefined // Non-FHR hit: 0x6fac9a0d never calls SetAnimMode (0x6fada6c0)
    case 0x14:
      return 19 // KB (Knockback)
    case 0x17:
    case 0x18:
      return 3 // RN (Run)
    case 0x19:
      return 13 // S1 (Skill 1)
    case 0x02:
    case 0x15:
    case 0x16:
    default:
      return undefined
  }
}

/**
 * 0x0D PlayerStop (13B, D2Client.dll 0x6fb5f590):
 * passes `cmd = u8@6` and `msg = {u16@7, u16@9, u8@11}` to `0x6fada750` (unit-type dispatch),
 * then for `unitType === 0` writes `u8@12` to party roster HP (`0x6fb5f5c4..0x6fb5f5da`).
 * Always preserves `rawCmd` and only applies player mode mapping when `unitType === 0`.
 */
export function decode0x0DPlayerStop(pkt: Uint8Array): ServerEvent {
  requirePacketLength(pkt, '0x0D PlayerStop', 13)
  const r = new ByteReader(pkt)
  r.u8() // 0x0D
  const unitTypeRaw = r.u8()
  const unitType = wireUnitTypeId(unitTypeRaw)
  if (unitType === undefined) return unitLookupMiss(pkt) // #1656: D2Client unit lookup fails
  const id = r.u32LE()
  const rawCode = r.u8()
  const x = r.u16LE()
  const y = r.u16LE()
  const hitClass = r.u8()
  const lifePct = r.u8()
  let mode: number | undefined
  if (unitType === 0) {
    mode = map0x0DCodeToPlrMode(rawCode)
  } else if (unitType === 1 && rawCode < MONSTER_CMD_TO_MODE.length) {
    const monMode = resolveMonsterCmdMode(rawCode)
    if (monMode !== 16) mode = monMode
  }
  return {
    type: 'UnitMode',
    source: 0x0d,
    unitType,
    id,
    rawCmd: rawCode,
    ...(mode !== undefined ? { mode } : {}),
    at: { x, y },
    ...(hitClass > 0 ? { hitClass } : {}),
    lifePct,
  }
}

/**
 * 0x0F PlayerMove (16B, D2Client.dll 0x6fb5f510):
 * builds `msg = {u16@7 (targetX), u16@9 (targetY), u8@11 (hitClass)}`, runs drift check
 * `0x6fada1b0(unit, u16@12, u16@14, 0, 0, 0)`, then dispatches `0x6fada750(u8@6, unit, msg, 1)`.
 */
export function decode0x0FPlayerMove(pkt: Uint8Array): ServerEvent {
  requirePacketLength(pkt, '0x0F PlayerMove', 16)
  const r = new ByteReader(pkt)
  r.u8() // 0x0F
  const unitTypeRaw = r.u8()
  const unitType = wireUnitTypeId(unitTypeRaw)
  if (unitType === undefined) return unitLookupMiss(pkt) // #1656: D2Client unit lookup fails
  const id = r.u32LE()
  const moveType = r.u8()
  const targetX = r.u16LE()
  const targetY = r.u16LE()
  const hitClass = r.u8() // D2Client.dll 0x6fb5f51b: msg[2] = u8@11 (nHitClass)
  const currentX = r.u16LE()
  const currentY = r.u16LE()
  return {
    type: 'UnitMove',
    source: 0x0f,
    unitType,
    id,
    mode: resolveMoveMode(moveType),
    moveType,
    hitClass,
    from: { x: currentX, y: currentY },
    to: { x: targetX, y: targetY },
  }
}

/**
 * 0x10 PlayerMoveToTarget (16B, D2Client.dll 0x6fb5f4c0):
 * builds `msg = {u8@7 (targetType), u32@8 (targetId)}`, runs drift check `0x6fada1b0(unit, u16@12, u16@14, 0, 0, 0)`,
 * then dispatches `0x6fada750(u8@6, unit, &msg, 1)`. Preserves raw `moveType`, `rawTargetType`, and `rawTargetId`.
 */
export function decode0x10PlayerMoveToTarget(pkt: Uint8Array): ServerEvent {
  requirePacketLength(pkt, '0x10 PlayerMoveToTarget', 16)
  const r = new ByteReader(pkt)
  r.u8() // 0x10
  const unitTypeRaw = r.u8()
  const unitType = wireUnitTypeId(unitTypeRaw)
  if (unitType === undefined) return unitLookupMiss(pkt) // #1656: D2Client unit lookup fails
  const id = r.u32LE()
  const moveType = r.u8()
  // D2Client 0x6fb5f4c0 copies the target type @7 / id @8 into the unit command (0x6fada750) unchecked; a type
  // outside 0..5 can never resolve to a unit, so `target` is omitted while raw fields stay available (#1656).
  const rawTargetType = r.u8()
  const targetType = wireUnitTypeId(rawTargetType)
  const targetId = r.u32LE()
  const currentX = r.u16LE()
  const currentY = r.u16LE()
  return {
    type: 'UnitMove',
    source: 0x10,
    unitType,
    id,
    mode: resolveMoveMode(moveType),
    moveType,
    rawTargetType,
    rawTargetId: targetId,
    from: { x: currentX, y: currentY },
    to: { x: currentX, y: currentY },
    ...(targetType !== undefined ? { target: { unitType: targetType, id: targetId } } : {}),
  }
}

/** 0x15 ReassignPlayer (11B, D2Client.dll 0x6fb5f640 -> 0x6fb57e20) */
export function decode0x15ReassignPlayer(pkt: Uint8Array): ServerEvent {
  requirePacketLength(pkt, '0x15 ReassignPlayer', 11)
  const r = new ByteReader(pkt)
  r.u8() // 0x15
  const unitTypeRaw = r.u8()
  const unitType = wireUnitTypeId(unitTypeRaw)
  if (unitType === undefined) return unitLookupMiss(pkt) // #1656: D2Client unit lookup fails
  const id = r.u32LE()
  const x = r.u16LE()
  const y = r.u16LE()
  const snap = r.u8() !== 0
  return {
    type: 'UnitReassign',
    unitType,
    id,
    at: { x, y },
    snap,
  }
}

/**
 * 0x67 NPCMove (16B, D2Client.dll 0x6FB5F460 → 0x6FADA750 → monster command 0x6FAFDC70; no drift
 * check). Builds `s = {x @06, y @08, u8 @0A, path type @0C, i16 velocity % @0D, u8 @0F, u8 @0B}`
 * with the command byte @05 (0x6FB5F467..0x6FB5F4A5). @0A and @0B are two separate bytes.
 */
export function decode0x67NpcMove(pkt: Uint8Array): ServerEvent {
  requirePacketLength(pkt, '0x67 NPCMove', 16)
  const r = new ByteReader(pkt)
  r.u8() // 0x67
  const id = r.u32LE()
  const cmd = r.u8()
  const x = r.u16LE()
  const y = r.u16LE()
  const b0A = r.u8()
  const b0B = r.u8()
  const pathType = r.u8()
  const velocityPercent = r.i16LE()
  const b0F = r.u8()
  return {
    type: 'UnitMove',
    unitType: 1,
    id,
    mode: resolveMoveMode(cmd),
    to: { x, y },
    pathType,
    velocityPercent,
    npc: { opcode: 0x67, cmd, s: [x, y, b0A, pathType, velocityPercent, b0F, b0B] },
  }
}

/**
 * 0x68 NPCMoveToTarget (21B, D2Client.dll 0x6FB5F3F0). The u16 pair @06/@08 is the server's current
 * position and only feeds the drift check 0x6FADA1B0 (0x6FB5F441); the path follows the target
 * unit. `s = {target type @0A, target id @0B, u8 @0F, path type @11, i16 velocity % @12, u8 @14,
 * u8 @10}`.
 */
export function decode0x68NpcMoveToTarget(pkt: Uint8Array): ServerEvent {
  requirePacketLength(pkt, '0x68 NPCMoveToTarget', 21)
  const r = new ByteReader(pkt)
  r.u8() // 0x68
  const id = r.u32LE()
  const cmd = r.u8()
  const x = r.u16LE()
  const y = r.u16LE()
  const rawTargetType = r.u8()
  const targetId = r.u32LE()
  const b0F = r.u8()
  const b10 = r.u8()
  const pathType = r.u8()
  const velocityPercent = r.i16LE()
  const b14 = r.u8()
  return {
    type: 'UnitMove',
    unitType: 1,
    id,
    mode: resolveMoveMode(cmd),
    from: { x, y },
    to: { x, y },
    // Target type @0A is copied unchecked into the command struct; outside 0..5 it never resolves (#1656).
    ...(wireUnitTypeId(rawTargetType) !== undefined
      ? { target: { unitType: wireUnitTypeId(rawTargetType)!, id: targetId } }
      : {}),
    pathType,
    velocityPercent,
    npc: {
      opcode: 0x68,
      cmd,
      s: [rawTargetType, targetId, b0F, pathType, velocityPercent, b14, b10],
      driftCheckAt: { x, y },
    },
  }
}

/**
 * 0x6D NPCStop (10B, D2Client.dll 0x6FB5F2B0): drift check at (x, y) (0x6FB5F304), then monster
 * command 7 with `s = {x @05, y @07, life @09, 2, 0, 4, 0}` (0x6FB5F2BE..0x6FB5F32E).
 */
export function decode0x6DNpcStop(pkt: Uint8Array): ServerEvent {
  requirePacketLength(pkt, '0x6D NPCStop', 10)
  const r = new ByteReader(pkt)
  r.u8() // 0x6D
  const id = r.u32LE()
  const x = r.u16LE()
  const y = r.u16LE()
  const life = r.u8()
  return {
    type: 'UnitMove',
    unitType: 1,
    id,
    mode: 'stop',
    to: { x, y },
    npc: { opcode: 0x6d, cmd: 7, s: [x, y, life, 2, 0, 4, 0], driftCheckAt: { x, y } },
  }
}

/**
 * 0x96 WalkVerify (9B, 71 bits: 8/15/16/16/8/8; D2Client.dll 0x6fb5d950 -> 0x6fb5c140).
 * Velocity offsets use `cmp reg, 0x80; jle; sub reg, 0x100` (`0x6fb5d984..0x6fb5d9a1`), so `0x80` is `+128`.
 */
export function decode0x96WalkVerify(pkt: Uint8Array): ServerEvent {
  requirePacketLength(pkt, '0x96 WalkVerify', 9)
  const br = new BitReader(pkt)
  br.readBits(8) // 0x96
  const stamina = br.readBits(15)
  const x = br.readBits(16)
  const y = br.readBits(16)
  const vx = toSignedVelocity(br.readBits(8))
  const vy = toSignedVelocity(br.readBits(8))
  return {
    type: 'WalkVerify',
    stamina,
    x,
    y,
    vx,
    vy,
  }
}
