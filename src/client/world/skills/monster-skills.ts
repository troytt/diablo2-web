/**
 * Monster-specific CltDo/CltSt helpers (maggot, swarm, queen death, teleport, catapult, desert turret, hell meteor).
 */
import { getSkillClientRow113c } from '../../../common/skills/skill-client-113c.ts'
import { dir64FromPoints } from '../../../common/units/direction.ts'
import { type UnitType, unitTypeFromId } from '../../../netproto/index.ts'
import type { ClientUnit } from '../client-unit.ts'
import { TRAJ_FIXED_SHIFT } from '../quest-fx-horadric-113c.ts'
import { checkStationarySpawnRange0x6FB51540, isUnitInMeleeRange0x6FD826C0 } from '../skill-targeting-113c.ts'
import type { ClientWorldInternal } from '../world-skill-state-tables.ts'
import { setUnitSeqFrame0x6FD7F0C0 } from './skill-helpers.ts'

/**
 * `SkillCltDoFunc[52]` (`0x6FB06700`, `#176 Submerge`) and `SkillCltDoFunc[47]` (`0x6FB06740`, `#162 MagottDown`):
 * Byte-for-byte identical in v1.13c. Queries `curFrame = [unit+0x44] >> 8` (`D2Common.#10569`),
 * unconditionally clears `bActionFrame` (`[unit+0x4e] = 0`), and when `curFrame <= 0` zeroes
 * `dwSeqSpeed` (`[unit+0x3c] = 0`) to halt sequence progression.
 */
export function runCltDoSubmergeOrMagottDown0x6FB06700(
  world: ClientWorldInternal,
  caster: ClientUnit,
): boolean {
  const npcUnit = caster.unitType === 'monster' ? world.npcMotion?.getUnit(caster.id) : undefined
  const curFrame = (npcUnit ? npcUnit.wFrame : (caster.castState?.dwFrame ?? 0)) >> 8
  if (npcUnit) {
    npcUnit.wActionFrame = 0
  }
  if (curFrame <= 0) {
    if (npcUnit) npcUnit.wSeqSpeed = 0
    if (caster.castState) caster.castState.dwSeqSpeed = 0
  }
  return true
}

/**
 * `SkillCltDoFunc[46]` (`0x6FB06780`, `#159 MaggotEgg`):
 * Unconditionally clears `dwSeqSpeed` (`[unit+0x3c] = 0`) without touching `bActionFrame` (`+0x4e`).
 */
export function runCltDo46MaggotEgg0x6FB06780(world: ClientWorldInternal, caster: ClientUnit): boolean {
  const npcUnit = caster.unitType === 'monster' ? world.npcMotion?.getUnit(caster.id) : undefined
  if (npcUnit) npcUnit.wSeqSpeed = 0
  if (caster.castState) caster.castState.dwSeqSpeed = 0
  return true
}

/**
 * `SkillCltDoFunc[49]` (`0x6FB06B20`, `#166 Swarm Move`: `calc1=11`, `calc2=19`):
 * When `usedSkillFlags & 0x2`, clears flags to `0` (`#10137`) and jumps sequence frame to `calc2` (`19`);
 * otherwise jumps sequence frame to `calc1` (`11`) via `D2Common.#10542`.
 */
export function runCltDo49SwarmMove0x6FB06B20(caster: ClientUnit): boolean {
  const flags = caster.usedSkillFlags ?? 0
  let targetFrame = 11
  if ((flags & 0x2) !== 0) {
    caster.usedSkillFlags = 0
    targetFrame = 19
  }
  setUnitSeqFrame0x6FD7F0C0(caster, targetFrame)
  return true
}

/**
 * `SkillCltDoFunc[50]` (`0x6FB069E0`, `#167 Nest` & `#320 EvilHutSpawner`):
 * Reads `(x, y)` from `Param2`/`Param3` (`#10649`/`#10179`); if either is `0` returns `false`.
 * Zeroes both params (`#10554`/`#10748`), resolves the target room via `0x6FAB1400` (`NULL` -> `false`),
 * and clears pattern `1` collision mask `0x100` (`D2Common.#11073`).
 */
export function runCltDo50NestClear0x6FB069E0(
  world: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
): boolean {
  const cs = caster.castState?.skillId === skillId ? caster.castState : undefined
  const used = caster.usedSkillParams?.skillId === skillId ? caster.usedSkillParams : undefined
  const nx = cs?.skillParam2 ?? used?.param2 ?? caster.nestCollisionX ?? 0
  const ny = cs?.skillParam3 ?? used?.param3 ?? caster.nestCollisionY ?? 0
  if (nx === 0 || ny === 0) return false
  if (cs) {
    cs.skillParam2 = 0
    cs.skillParam3 = 0
  }
  if (used) {
    caster.usedSkillParams = { skillId, param1: used.param1, param2: 0, param3: 0 }
  }
  caster.nestCollisionX = 0
  caster.nestCollisionY = 0
  return world.clearSubTileCollisionPattern113c(nx, ny, 1, 0x100, caster.x, caster.y) === true
}

/**
 * `SkillCltDoFunc[62]` (`0x6FB06C40`, `#206 Mosquito`: `Skills.txt Param1 = 12`):
 * Reads `targetId = Param2` (`#10649`) and `targetType = Param3` (`#10179`).
 * - If target unit is absent: sets `Param1 = 0` (`#10243`) and returns `false`.
 * - If `D2Common.#11138(caster, target, 0)` is false: returns `false` without clearing `Param1`.
 * - Decrements `Param1` (`rem = Param1 - 1`); if `rem <= 0` returns `false` without writing `Param1`.
 * - Otherwise writes `Param1 = rem`, rewinds `dwSeqFrame` to `Skills.txt Param1` (`12`, `#10542`),
 *   and aligns `[caster+0x48] = ([caster+0x48] & ~0xff) + 0x100`.
 */
export function runCltDo62Mosquito0x6FB06C40(
  world: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
): boolean {
  const row = getSkillClientRow113c(skillId)
  if (!row) return false
  const cs = caster.castState?.skillId === skillId ? caster.castState : undefined
  const used = caster.usedSkillParams?.skillId === skillId ? caster.usedSkillParams : undefined
  const param1 = cs?.skillParam1 ?? used?.param1 ?? 0
  const targetId = cs?.skillParam2 ?? used?.param2 ?? 0
  const targetType = cs?.skillParam3 ?? used?.param3 ?? -1
  const target =
    targetType >= 0 && targetType <= 5 ? world.getUnit(unitTypeFromId(targetType as UnitType), targetId) : undefined
  const writeParam1 = (val: number): void => {
    if (cs) cs.skillParam1 = val
    if (used) {
      caster.usedSkillParams = {
        skillId,
        param1: val,
        param2: used.param2,
        ...(used.param3 !== undefined ? { param3: used.param3 } : {}),
      }
    }
  }
  if (!target) {
    writeParam1(0)
    return false
  }
  if (!isUnitInMeleeRange0x6FD826C0(world, caster, target, 0)) {
    return false
  }
  const rem = (param1 | 0) - 1
  if (rem <= 0) {
    return false
  }
  writeParam1(rem)
  const rewindFrame = row.params[0] ?? 12
  setUnitSeqFrame0x6FD7F0C0(caster, rewindFrame)
  const npcUnit = caster.unitType === 'monster' ? world.npcMotion?.getUnit(caster.id) : undefined
  if (npcUnit) {
    const nextRemain = ((npcUnit.wFrameCount & ~0xff) + 0x100) | 0
    npcUnit.wFrameCount = nextRemain
    if (cs) cs.dwFrameRemain = nextRemain
  } else if (cs) {
    cs.dwFrameRemain = (((cs.dwFrameRemain ?? 0) & ~0xff) + 0x100) | 0
  }
  return true
}

/**
 * Spawns `#161 MagottUp` debris (`CltSt[32]` `0x6FB0724C..0x6FB072B8`):
 * `'sand pile'` (`#76`, `cltmissileb`) when the caster's room is in Act 2 (`areaId 40..74`,
 * `D2Common.#10331 -> #10826 -> #10459 == 1`), otherwise `'dirt pile'` (`#322`, `cltmissilea`).
 */
export function spawnMagottUpPile0x6FB0724C(
  world: ClientWorldInternal,
  caster: ClientUnit,
  x: number,
  y: number,
  skillLevel: number,
): void {
  const row = getSkillClientRow113c(161)
  if (!row || row.cltMissileA === '') return
  const roomArea =
    world._revealedRooms.size > 0
      ? world.resolveAreaFromRevealedRooms(Math.floor(x), Math.floor(y))
      : world.areaId
  const isAct2 = roomArea >= 40 && roomArea <= 74
  const pileKey = isAct2 && row.cltMissileB !== '' ? row.cltMissileB : row.cltMissileA
  const pile = world.spawnMissileByKey(pileKey, x, y, x, y, {
    ownerType: caster.unitType,
    ownerId: caster.id,
    sourceSkillId: 161,
    skillLevel: Math.max(1, skillLevel),
  })
  pile.vx = 0
  pile.vy = 0
}

/**
 * 1.13c `SkillCltDoFunc[59]` (`0x6FB06790`, `Skills.txt` #198 `DiabRun`: `calc1=20`, `Param1..6=[8,14,5,13,16,6]`):
 * - Frame 5: launches charge pathing (`vel = max(0x100, applyPct(20<<8, stat67, 100))`, `pathType = 1`, `usedSkillFlags = 1`).
 * - Frame 13: loops sequence back to `dwFrame = 6 << 8`, `dwFrameRemain = 16 << 8`.
 * - Arrival (`dist <= 1`) or `usedSkillFlags & 2`: clears flags, jumps to `dwFrame = 14 << 8`, `dwFrameRemain = 8 << 8`.
 */
export function stepCltDo59DiabRun0x6FB06790(
  world: ClientWorldInternal,
  caster: ClientUnit,
  targetX: number,
  targetY: number,
): boolean {
  const cs = caster.castState
  if (!cs || cs.skillId !== 198) return false
  const curFrame = (cs.dwFrame ?? 0) >> 8
  const dx = targetX - caster.x
  const dy = targetY - caster.y
  const dist = Math.hypot(dx, dy)

  if (cs.diabRunPhase === 1) {
    if (dist <= 1 || ((caster.usedSkillFlags ?? 0) & 2) !== 0) {
      caster.usedSkillFlags = 0
      cs.diabRunPhase = 2
      cs.dwFrame = 14 << 8
      cs.dwFrameRemain = 8 << 8
      return true
    }
    const stepSpeed = cs.chargeStepSpeed ?? (20 << 8) / 4096
    const step = Math.min(dist, stepSpeed)
    if (dist > 1e-5) {
      const nx = caster.x + (dx / dist) * step
      const ny = caster.y + (dy / dist) * step
      if (world.isSubTileBlocked(nx, ny)) {
        caster.usedSkillFlags = 0
        cs.diabRunPhase = 2
        cs.dwFrame = 14 << 8
        cs.dwFrameRemain = 8 << 8
        return true
      }
      caster.x = nx
      caster.y = ny
      caster.targetX = nx
      caster.targetY = ny
      if (caster.unitType === 'monster') {
        world.npcMotion.syncSkillDisplacement(caster.id, nx, ny, caster.direction)
      }
    }
    if (Math.hypot(targetX - caster.x, targetY - caster.y) <= 1) {
      caster.usedSkillFlags = 0
      cs.diabRunPhase = 2
      cs.dwFrame = 14 << 8
      cs.dwFrameRemain = 8 << 8
      return true
    }
  }

  if (curFrame >= 5 && (cs.diabRunPhase ?? 0) === 0) {
    const stat67 = caster.velocityPercent ?? caster.stats.get(67) ?? 0
    const rawVel = 20 << 8
    const vel = Math.max(0x100, Math.trunc((rawVel * Math.max(0, 100 + stat67)) / 100))
    cs.chargeVelocity = vel
    cs.chargeStepSpeed = vel / 4096
    cs.diabRunPhase = 1
    cs.pathType = 1
    caster.usedSkillFlags = 1
    return true
  }

  if (curFrame >= 13 && cs.diabRunPhase === 1) {
    cs.dwFrame = 6 << 8
    cs.dwFrameRemain = 16 << 8
    return true
  }
  return true
}

/** Exact v1.13c `MonSeq.txt` `seq_queendeath` (54 rows, indices `0x00..0x35` -> DT sprite frames). */
export const SEQ_QUEENDEATH_FRAMES_113C: readonly number[] = Object.freeze([
  // 0x00..0x16: DT 0..22 (event=1 at 0x16 -> curFrame=22)
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22,
  // 0x17..0x26: DT 21..6 (event=1 at 0x26 -> curFrame=6)
  21, 20, 19, 18, 17, 16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6,
  // 0x27..0x35: DT 23,23..29,29,30 (event=1 at 0x35 -> curFrame=30 = 0x1e)
  23, 23, 24, 24, 25, 25, 26, 26, 27, 27, 28, 28, 29, 29, 30,
])

/**
 * Advances `QueenDeath` (`#216`) along `MonSeq.txt` `seq_queendeath` (`dwSeqFrame` `+0x38` separate from
 * decoded sprite `dwFrame` `+0x44` per `D2Common:0x6FD7F100`/`0x6FD7E6E0`) and triggers `stepCltDo64QueenDeath0x6FB07860`
 * on the three `event = 1` sequence indices (`0x16`, `0x26`, `0x35`).
 */
export function advanceQueenDeathSequenceTick0x6FB07860(
  world: ClientWorldInternal,
  caster: ClientUnit,
  step256: number,
): boolean {
  const cs = caster.castState
  if (!cs || cs.skillId !== 216) return false
  const prevSeqFixed = cs.dwSeqFrame ?? cs.dwFrame ?? 0
  const prevSeq = prevSeqFixed >> 8
  const nextSeqFixed = prevSeqFixed + step256
  const nextSeq = Math.min(SEQ_QUEENDEATH_FRAMES_113C.length - 1, nextSeqFixed >> 8)
  cs.dwSeqFrame = nextSeqFixed
  cs.dwFrame = SEQ_QUEENDEATH_FRAMES_113C[nextSeq]! << 8
  for (const evIdx of [0x16, 0x26, 0x35] as const) {
    if (prevSeq < evIdx && nextSeq >= evIdx) {
      cs.dwFrame = SEQ_QUEENDEATH_FRAMES_113C[evIdx]! << 8
      stepCltDo64QueenDeath0x6FB07860(world, caster)
      break
    }
  }
  return true
}

/**
 * 1.13c `SkillCltDoFunc[64]` (`0x6FB07860`, `Skills.txt` #216 `QueenDeath`):
 * Emits ZERO missiles. 3-frame death animation state machine on decoded sprite `curFrame = dwFrame >> 8`:
 * - Frame `6` (`seqIdx 0x26`): `D2Common.#10542(unit, 7)` (`dwSeqFrame = 7 << 8`), `dwFrameRemain = 0x3200`.
 * - Frame `0x16` (22, `seqIdx 0x16`): if `conv < 4`, increments `conv` (lets `MonSeq` play `0x17..0x26` down to 6);
 *   else `D2Common.#10542(unit, 0x28)` (`dwSeqFrame = 0x28 << 8`, `dwFrameRemain = 0x1100`).
 * - Frame `0x1e` (30, `seqIdx 0x35`): transitions to `MONMODE_DEAD = 12` and sets `UNITFLAG_DEAD (0x10000)`.
 */
export function stepCltDo64QueenDeath0x6FB07860(
  world: ClientWorldInternal,
  caster: ClientUnit,
): boolean {
  const cs = caster.castState
  if (!cs || cs.skillId !== 216) return false
  const curFrame = (cs.dwFrame ?? 0) >> 8
  if (curFrame === 6) {
    cs.dwSeqFrame = 7 << 8
    cs.dwFrame = SEQ_QUEENDEATH_FRAMES_113C[7]! << 8
    cs.dwFrameRemain = 0x3200
    return true
  }
  if (curFrame === 0x16) {
    const conv = cs.queenDeathConvulsions ?? 0
    if (conv < 4) {
      cs.queenDeathConvulsions = conv + 1
    } else {
      cs.dwSeqFrame = 0x28 << 8
      cs.dwFrame = SEQ_QUEENDEATH_FRAMES_113C[0x28]! << 8
      cs.dwFrameRemain = 0x1100
    }
    return true
  }
  if (curFrame === 0x1e) {
    caster.mode = 12
    caster.dead = true
    caster.flags = (caster.flags | 0x10000) >>> 0
    const npcUnit = world.npcMotion.getUnit(caster.id)
    if (npcUnit) {
      world.npcMotion.changeAnimMode0x6FADA6C0(npcUnit, 12, true)
      npcUnit.dwFlags = (npcUnit.dwFlags | 0x10000) >>> 0
    }
    world.clearUnitCastState(caster)
    return true
  }
  return true
}

/**
 * 1.13c `Skills.txt` monster teleport family with `cltstfunc = 48` (`0x6FB74550`) and
 * `cltdofunc = 73` (`0x6FB744D0`) / `cltdofunc = 74` (`0x6FB75050`, Issues #1190, #1191):
 * - `#292 Teleport 2`: `cltmissilea = ''`, `cltmissileb = ''`
 * - `#329 Baal Teleport`: `cltmissilea = ''`, `cltmissileb = 'baalteleport'` (#613)
 * - `#330 Imp Teleport`: `cltmissilea = 'imp teleport'` (#451), `cltmissileb = 'imp teleport'` (#451)
 * - `#331 Baal Clone Teleport`: `cltmissilea = 'baalclonedeath'` (#614), `cltmissileb = 'baalteleport'` (#613)
 */
interface CltDo73TeleportSpec113c {
  readonly cltMissileA?: string
  readonly cltMissileB?: string
}

export const CLT_DO73_74_TELEPORT_113C: Readonly<Record<number, CltDo73TeleportSpec113c>> =
  Object.freeze({
    292: Object.freeze({}),
    329: Object.freeze({ cltMissileB: 'baalteleport' }),
    330: Object.freeze({ cltMissileA: 'imp teleport', cltMissileB: 'imp teleport' }),
    331: Object.freeze({ cltMissileA: 'baalclonedeath', cltMissileB: 'baalteleport' }),
  })

/**
 * 1.13c `SkillCltStFunc[47]` (`0x6FB752E0`, `Skills.txt` #287/#288/#303/#304/#305, Issue #1199):
 * Catapult skills lob `cltmissilea` with `Range = 25` (`cltcalc1 = 16`) and `AlwaysExplode = 1`.
 */
export const CLT_ST47_CATAPULT_BALL_113C: Readonly<Record<number, string>> = Object.freeze({
  287: 'catapultchargedball',
  288: 'catapult spike ball',
  303: 'catapult cold ball',
  304: 'catapult plague ball',
  305: 'catapult meteor ball',
})

/**
 * Exact `D2Client.dll 0x6FB87078` / `0x6FB87098` 8-entry direction offset table for
 * `SkillCltStFunc[49]` (`0x6FB75C70` -> `0x6FB75730`, `Skills.txt` #294 `Vine Attack`), indexed by `i & 7`.
 */
export const CLT_ST49_VINE_OCTANT_OFFSETS_113C: readonly (readonly [number, number])[] =
  Object.freeze([
    [0, 1],
    [0, -1],
    [1, 0],
    [-1, 0],
    [1, 1],
    [-1, -1],
    [-1, 1],
    [1, -1],
  ])

export const ANDARIAL_SPRAY_FAN_OFFSETS_113C: readonly (readonly (readonly [number, number])[])[] =
  Object.freeze([
    [[0, 6], [1, 5], [2, 5], [2, 4], [3, 3], [4, 2], [5, 2], [5, 1], [6, 0]],
    [[-3, 3], [-2, 3], [-2, 4], [-1, 3], [0, 3], [1, 3], [2, 4], [2, 3], [3, 3]],
    [[-6, 0], [-5, 1], [-5, 2], [-4, 2], [-3, 3], [-2, 4], [-2, 5], [-1, 5], [0, 6]],
    [[-3, -3], [-3, -2], [-4, -2], [-3, -1], [-3, 0], [-3, 1], [-4, 2], [-3, 2], [-3, 3]],
    [[0, -6], [-1, -5], [-2, -5], [-2, -4], [-3, -3], [-4, -2], [-5, -2], [-5, -1], [-6, 0]],
    [[3, -3], [2, -3], [1, -4], [1, -3], [0, -3], [-1, -3], [-1, -4], [-2, -3], [-3, -3]],
    [[6, 0], [5, -1], [5, -2], [4, -2], [3, -3], [2, -4], [2, -5], [1, -5], [0, -6]],
    [[3, 3], [3, 2], [4, 2], [3, 1], [3, 0], [3, -1], [4, -2], [3, -2], [3, -3]],
  ])

/**
 * 1.13c `SkillCltDoFunc[48]` (`0x6FB073A0`, `#164 AndrialSpray`):
 * Emits 1 `'andarielspray'` bolt at CASTER `(caster.x, caster.y)` for sequence step `0..8`
 * using rounded `dir8 = ((dir64 + 4) >> 3) & 7` (`D2Common.#10266`) and the exact composed
 * `D2Common.#10740(0x6FB85CD0[dir8]) + D2Common.#10740(0x6FB85CD8[dir8*9 + step])` target offset.
 */
export function spawnCltDo48AndrialSprayStep0x6FB073A0(
  world: ClientWorldInternal,
  caster: ClientUnit,
  targetX: number,
  targetY: number,
  skillLevel: number,
  step: number,
): ClientUnit {
  const clampedStep = Math.max(0, Math.min(8, Math.trunc(step)))
  const lockedTx = caster.castState?.andarialSprayTargetX ?? targetX
  const lockedTy = caster.castState?.andarialSprayTargetY ?? targetY
  const dir64 =
    lockedTx !== caster.x || lockedTy !== caster.y
      ? dir64FromPoints(caster.x, caster.y, lockedTx, lockedTy, caster.direction ?? 0)
      : (caster.direction ?? 0) & 63
  const dir8 = ((dir64 + 4) >> 3) & 7
  const fanRow = ANDARIAL_SPRAY_FAN_OFFSETS_113C[dir8] ?? ANDARIAL_SPRAY_FAN_OFFSETS_113C[0]!
  const [fx, fy] = fanRow[clampedStep]!
  return world.spawnMissileByKey('andarielspray', caster.x, caster.y, caster.x + fx, caster.y + fy, {
    ownerType: caster.unitType,
    ownerId: caster.id,
    sourceSkillId: 164,
    skillLevel: Math.max(1, skillLevel),
    maxTicks: 40,
    pierce: true,
  })
}

/**
 * 1.13c `SkillCltDoFunc[60]` (`0x6FB07D50`, `Skills.txt` #203 `DesertTurret`):
 * Returns `[]` when `dx === 0 && dy === 0`; uses signed truncation by `6` (`Math.trunc(relX / 6)`, `Math.trunc(relY / 6)`).
 */
export function computeCltDo60DesertTurretShots113c(
  startX: number,
  startY: number,
  targetX: number,
  targetY: number,
  count = 3,
): { sx: number; sy: number; tx: number; ty: number }[] {
  const cx = Math.floor(startX)
  const cy = Math.floor(startY)
  const dx = Math.floor(targetX) - cx
  const dy = Math.floor(targetY) - cy
  if (dx === 0 && dy === 0) {
    return []
  }
  let stepX = 0
  let stepY = 0
  if (dx < 0) {
    if (dy < 0) {
      stepX = 2
      stepY = -2
    } else if (dy > 0) {
      stepX = -2
      stepY = -2
    } else {
      stepX = 0
      stepY = -2
    }
  } else if (dx > 0) {
    if (dy < 0) {
      stepX = 2
      stepY = 2
    } else if (dy > 0) {
      stepX = -2
      stepY = 2
    } else {
      stepX = 0
      stepY = 2
    }
  } else {
    if (dy < 0) {
      stepX = 2
      stepY = 0
    } else {
      stepX = -2
      stepY = 0
    }
  }
  const half = count >> 1
  let relX = dx - half * stepX
  let relY = dy - half * stepY
  const out: { sx: number; sy: number; tx: number; ty: number }[] = []
  for (let i = 0; i < count; i++) {
    // 0x6FB07EEA..0x6FB07F16: imul 0x2aaaaaab (ceil(2^32 / 6)) -> signed truncation by 6!
    const sx = cx + Math.trunc(relX / 6)
    const sy = cy + Math.trunc(relY / 6)
    out.push({
      sx,
      sy,
      tx: sx + relX,
      ty: sy + relY,
    })
    relX += stepX
    relY += stepY
  }
  return out
}

/**
 * 1.13c `SkillCltStFunc[44]` (`0x6FB07540`, `Skills.txt` #213 `HellMeteor`):
 * D2Trajectory uses 11-bit fixed-point Z (`TRAJ_FIXED_SHIFT = 11`, scale = 2048):
 * - `downPosZ = 0xafc800 >> 11 = 5625` px, `downVelZ = -51200 >> 11 = -25` px/tick (`downStep = 25`),
 * - `upVelZ = +30720 >> 11 = +15` px/tick (`upStep = -15`),
 * - `upBall` (`hellmeteorball` #337) keeps its Missiles.txt `Range = 225` (NOT 50),
 * - Descending missiles enforce `checkStationarySpawnRange0x6FB51540` (`dist^2 <= 10000`).
 */
export function spawnHellMeteorCltSt44_113c(
  world: ClientWorldInternal,
  caster: ClientUnit,
  targetX: number,
  targetY: number,
  skillLevel = 1,
): void {
  const slvl = Math.max(1, skillLevel)
  const ownerType = caster.unitType
  const ownerId = caster.id
  const downAlt = 0xafc800 >> TRAJ_FIXED_SHIFT // 5625
  const downStep = 51200 >> TRAJ_FIXED_SHIFT // 25
  const upStep = -(30720 >> TRAJ_FIXED_SHIFT) // -15 (ascends by 15 px/tick)

  if (checkStationarySpawnRange0x6FB51540(caster, targetX, targetY)) {
    const down = world.spawnMissileByKey('hellmeteordown', targetX, targetY, targetX, targetY, {
      ownerType,
      ownerId,
      sourceSkillId: 213,
      skillLevel: slvl,
      maxTicks: 225,
      altitude: downAlt,
      verticalDescentPerTick: downStep,
    })
    down.vx = 0
    down.vy = 0
    down.alwaysExplode = true

    const downBall = world.spawnMissileByKey('hellmeteorball', targetX, targetY, targetX, targetY, {
      ownerType,
      ownerId,
      sourceSkillId: 213,
      skillLevel: slvl,
      maxTicks: 225,
      altitude: downAlt,
      verticalDescentPerTick: downStep,
    })
    downBall.vx = 0
    downBall.vy = 0
  }

  const up = world.spawnMissileByKey('hellmeteorup', caster.x, caster.y, caster.x, caster.y, {
    ownerType,
    ownerId,
    sourceSkillId: 213,
    skillLevel: slvl,
    maxTicks: 50,
    altitude: 0,
    verticalDescentPerTick: upStep,
  })
  up.vx = 0
  up.vy = 0

  // 0x6FB07637: upBall ('hellmeteorball' #337) keeps Missiles.txt Range = 225 (no maxTicks override!).
  const upBall = world.spawnMissileByKey('hellmeteorball', caster.x, caster.y, caster.x, caster.y, {
    ownerType,
    ownerId,
    sourceSkillId: 213,
    skillLevel: slvl,
    altitude: 0,
    verticalDescentPerTick: upStep,
  })
  upBall.vx = 0
  upBall.vy = 0

  for (const launchKey of ['hellmeteorlaunch2', 'hellmeteorlaunch1'] as const) {
    const launch = world.spawnMissileByKey(launchKey, caster.x, caster.y, caster.x, caster.y, {
      ownerType,
      ownerId,
      sourceSkillId: 213,
      skillLevel: slvl,
      maxTicks: 22,
    })
    launch.vx = 0
    launch.vy = 0
    launch.animSpeed = 8
  }
}
