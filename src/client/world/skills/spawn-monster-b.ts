/**
 * Monster and sub-skill spawn handlers (part B, including CltDo 73-74 teleport and CltSt 47 catapult).
 */
import { SEED_RollLimitedRandomNumber } from '../../../common/rng/d2-rng.ts'
import { CANONICAL_113C_MISSILES, getMissileTxtData } from '../../../common/skills/missiles-data.ts'
import { getSkillClientRow113c } from '../../../common/skills/skill-client-113c.ts'
import { getMonsterMountOffsetS70x6FB1A6B0 } from '../../../common/units/mon-skill-client-data-113c.ts'
import { catapultBallTraj3d, getMonsterChainDirection0x6FD6A330 } from '../boss-death-cltdo-113c.ts'
import type { ClientUnit } from '../client-unit.ts'
import { createZeroTraj3d113c, setTraj3dPosition113c, stepTraj3dZ } from '../quest-fx-horadric-113c.ts'
import { d2OctagonalDistance0x6FDCF5E0 } from '../skill-active-states-113c.ts'
import {
  checkStationarySpawnRange0x6FB51540,
  resolveExplicitTargetUnit0x6FB55F70,
  resolveSkillTargetCoordinates0x6FB51340,
} from '../skill-targeting-113c.ts'
import type { ClientWorldInternal } from '../world-skill-state-tables.ts'
import {
  spawnCltDo71ImpInfernoTick113c,
  spawnCltDo77MonInfernoSentryTick0x6FB75BA0,
} from './channeled-skills.ts'
import {
  CLT_DO73_74_TELEPORT_113C,
  CLT_ST47_CATAPULT_BALL_113C,
  CLT_ST49_VINE_OCTANT_OFFSETS_113C,
  runCltDo46MaggotEgg0x6FB06780,
  runCltDo49SwarmMove0x6FB06B20,
  runCltDo50NestClear0x6FB069E0,
  runCltDo62Mosquito0x6FB06C40,
  runCltDoSubmergeOrMagottDown0x6FB06700,
  spawnMagottUpPile0x6FB0724C,
  stepCltDo59DiabRun0x6FB06790,
  stepCltDo64QueenDeath0x6FB07860,
} from './monster-skills.ts'
import {
  hasUdeadState113c,
  readSkillParams12_113c,
  setUnitPathTargetPos0x6FD849D0,
  setUnitSkSrvDoFuncFlag0x40_113c,
} from './skill-helpers.ts'
import { registerSkillIds, type SkillSpawnHandler } from './skill-spawn-shared.ts'

function spawnSkill282(
  this: ClientWorldInternal,
  caster: ClientUnit,
  _skillId: number,
  targetX: number,
  targetY: number,
  skillLevel: number,
): boolean | void {
  // 1.13c Skills.txt #282 'Imp Inferno' (SrvStFunc=59 @ 0x6FC2BEE0, SrvDoFunc=126 @ 0x6FC2DE70, CltDoFunc=71 @ 0x6FB757D0, Issue #1186):
  // Spawns dual-layer 'impinfernoflame1' (#398) and 'impinfernoflame2' (#399) with zOffset=8 and rangeFrames=16+slvl-1.
  spawnCltDo71ImpInfernoTick113c(this, caster, targetX, targetY, skillLevel)
  return
}

function spawnSkill283(
  this: ClientWorldInternal,
  caster: ClientUnit,
  _skillId: number,
  targetX: number,
  targetY: number,
  skillLevel: number,
  _isSecondHand: boolean,
  pathTargetX: number,
  pathTargetY: number,
): boolean | void {
  const ownerType = caster.unitType
  const ownerId = caster.id
  const startX = caster.x
  const startY = caster.y
  const dx = targetX - startX
  const dy = targetY - startY
  const baseAngle = dx === 0 && dy === 0 ? 0 : Math.atan2(dy, dx)
  // 1.13c Skills.txt #283 'Imp Fireball' (CltDoFunc=72 @ 0x6FB75D20 -> 0x6FB699D0):
  // 1) Sets caster.flags |= 0x40 (0x6FB75DA0).
  // 2) Spawns 'impfireball' with params.dwFlags = 0x420 (lobClampRange: true -> distance-clamped Range).
  // 3) Reads cltcalc2 (+0x118 = 0) + caster's mounted altitude (0x6FB77EC0), computes integer
  //    velZ = trunc(-posZ / remRange) (fallback -trunc(posZ / 2)), and executes initial 1-tick Z step (0x6FB77FB0).
  setUnitSkSrvDoFuncFlag0x40_113c(this, caster)
  if (pathTargetX === 0 && pathTargetY === 0) {
    return false
  }
  const tx = dx === 0 && dy === 0 ? startX + Math.cos(baseAngle) * 10 : targetX
  const ty = dx === 0 && dy === 0 ? startY + Math.sin(baseAngle) * 10 : targetY
  const posZ = Math.trunc(caster.altitude ?? 0) // cltcalc2 (= 0) + casterZ
  const m = this.spawnMissileByKey('impfireball', startX, startY, tx, ty, {
    ownerType,
    ownerId,
    sourceSkillId: 283,
    skillLevel: Math.max(1, skillLevel),
    altitude: posZ,
    lobClampRange: true,
  })
  const remRange = m.maxTicks
  const velZ =
    remRange !== undefined && remRange > 0 ? Math.trunc(-posZ / remRange) : -Math.trunc(posZ / 2)
  m.verticalDescentPerTick = velZ === 0 ? 0 : -velZ
  m.altitude = posZ + velZ
  m.alwaysExplode = true
  m.explosionMissile = 'impfireballexplode'
  return true
}

function spawnSkill308(
  this: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  targetX: number,
  targetY: number,
  skillLevel: number,
): boolean | void {
  const ownerType = caster.unitType
  const ownerId = caster.id
  const startX = caster.x
  const startY = caster.y
  const dx = targetX - startX
  const dy = targetY - startY
  // 1.13c Skills.txt #308 DeathMaul (CltDoFunc=76 @ 0x6FB74CE0):
  // - When dist <= spacing (6): spawns 0 trails (no fabricated midpoint trail).
  // - For stepDist = spacing; stepDist < dist; stepDist += spacing: spawns 'death mauler trail' (#503, Range=36)
  //   copying caster direction, with UNITFLAGEX_NODRAW (clientNoDraw=true), maxTicks = origRange + i*4,
  //   and ActivateFrame = origRange - i*4 (cltActivateTicks = 2*i*4).
  // - Terminal 'death mauler' (#502, Range=60) gated by 0x6FB51540 (distSq <= 10000), with calc1=96 -> animSpeed=6,
  //   clientNoDraw=true, maxTicks = origRange + stepCount*4, ActivateFrame = origRange - stepCount*4.
  const rawDist = Math.hypot(dx, dy)
  // 0x6FB74D61: D2Common.#10080 integer octagonal distance governs trail count (stepDist = 6, 12, ... < dist).
  const dist = d2OctagonalDistance0x6FDCF5E0(startX, startY, targetX, targetY)
  const trailRow = CANONICAL_113C_MISSILES['death mauler trail']
  const spacing = Math.max(1, trailRow?.param1 ?? 6)
  const frameStep = Math.max(1, trailRow?.param2 ?? 4)
  const trailOrigRange = getMissileTxtData('death mauler trail').range || 36
  const maulerOrigRange = getMissileTxtData('death mauler').range || 60
  const casterDir = (caster.direction ?? 0) & 63
  let stepCount = 0
  if (dist > spacing && rawDist > 1e-5) {
    for (let stepDist = spacing; stepDist < dist; stepDist += spacing) {
      const delayAcc = stepCount * frameStep
      const frac = stepDist / rawDist
      const sx = startX + dx * frac
      const sy = startY + dy * frac
      const trail = this.spawnMissileByKey('death mauler trail', sx, sy, targetX, targetY, {
        ownerType,
        ownerId,
        sourceSkillId: skillId,
        skillLevel,
        direction: casterDir,
        maxTicks: trailOrigRange + delayAcc,
        activateOverride: 2 * delayAcc,
      })
      trail.vx = 0
      trail.vy = 0
      trail.clientNoDraw = true
      trail.activateFrame = Math.max(0, trailOrigRange - delayAcc)
      stepCount++
    }
  }
  if (!checkStationarySpawnRange0x6FB51540(caster, targetX, targetY)) {
    return false
  }
  const maulerDelay = stepCount * frameStep
  const mauler = this.spawnMissileByKey('death mauler', targetX, targetY, targetX, targetY, {
    ownerType,
    ownerId,
    sourceSkillId: skillId,
    skillLevel,
    direction: casterDir,
    maxTicks: maulerOrigRange + maulerDelay,
    activateOverride: 2 * maulerDelay,
  })
  mauler.vx = 0
  mauler.vy = 0
  // 0x6FB74F53..0x6FB74F6C: calc1 = 96 -> D2Common.#10441(pMauler, 96) = TS animSpeed 6 (96 / 16).
  mauler.animSpeed = 6
  mauler.clientNoDraw = true
  mauler.activateFrame = Math.max(0, maulerOrigRange - maulerDelay)
  return true
}

function spawnSkill311(
  this: ClientWorldInternal,
  caster: ClientUnit,
  _skillId: number,
  targetX: number,
  targetY: number,
  skillLevel: number,
): boolean | void {
  // 1.13c Skills.txt #311 'mon inferno sentry' (CltSt[52] 0x6FB74370 + CltDo[77] 0x6FB75BA0):
  // Channels 1 random flame/tick with Z=-37, trajFlags=0x20, scaled animSpeed, reading Wake of Fire Sentry (#262) blvl.
  const spawned = spawnCltDo77MonInfernoSentryTick0x6FB75BA0(
    this,
    caster,
    targetX,
    targetY,
    skillLevel,
  )
  return spawned !== undefined
}

function spawnSkill312(
  this: ClientWorldInternal,
  caster: ClientUnit,
  _skillId: number,
  _targetX: number,
  _targetY: number,
  skillLevel: number,
): boolean | void {
  const ownerType = caster.unitType
  const ownerId = caster.id
  // 1.13c Skills.txt #312 'mon death sentry' (CltStFunc=50 @ 0x6FB74A20, CltDoFunc=78 @ 0x6FB74B00):
  // Reads locked (Param1, Param2) (#10980/#10649); returns 0 if either is 0 (0x6FB74B63..74).
  // Spawns cltmissilea ('corpseexplosion' #115) via 0x6FB5FF10 (returning 0 if NULL), plays Skills.txt
  // prgsound ([+0x10e] = 2458) bound to the spawned CE missile unit (0x6FB74BA6..BC), then spawns
  // cltmissileb ('deathsentryexplode' #519). Does NOT scan 4 subtiles, locally set STATE_CORPSE_NODRAW (104),
  // or re-attach castoverlay='death_sentry' (attached once at cast start).
  const { param1: cx, param2: cy } = readSkillParams12_113c(caster, 312)
  if (cx === 0 || cy === 0) return false
  const ce = this.spawnMissileByKey('corpseexplosion', cx, cy, cx, cy, {
    ownerType,
    ownerId,
    sourceSkillId: 312,
    skillLevel: Math.max(0, Math.trunc(skillLevel)),
  })
  if (ce.aborted) return false
  // CltDo78 0x6FB74BA6: Skills.txt #312 prgsound (necromancer_corpseexp_1) bound to the spawned cltmissilea unit.
  const sentryPrg = getSkillClientRow113c(312)?.prgSound ?? 0
  if (sentryPrg > 0) {
    this.pushSoundRequest({
      soundId: sentryPrg,
      unit: { unitType: ce.unitType, id: ce.id, x: ce.x, y: ce.y },
      x: ce.x,
      y: ce.y,
    })
  }
  ce.vx = 0
  ce.vy = 0
  const dse = this.spawnMissileByKey('deathsentryexplode', cx, cy, cx, cy, {
    ownerType,
    ownerId,
    sourceSkillId: 312,
    skillLevel: Math.max(0, Math.trunc(skillLevel)),
  })
  dse.vx = 0
  dse.vy = 0
  return true
}

function spawnSkill314(
  this: ClientWorldInternal,
  caster: ClientUnit,
  _skillId: number,
  _targetX: number,
  _targetY: number,
  skillLevel: number,
): boolean | void {
  const ownerType = caster.unitType
  const ownerId = caster.id
  // 1.13c Skills.txt #314 'fenris rage' (CltStFunc=51 @ 0x6FB74990, CltDoFunc=79 @ 0x6FB742B0):
  // Reads cached corpse (Param1, Param2) (#10980/#10649); returns 0 if either is 0 (0x6FB74309..11).
  // Updates caster path target via D2Common.#10286(pPath, x, y) (0x6FB74319) and spawns
  // cltmissilea ('corpseexplosion' #115) via 0x6FB5FF10. Does NOT scan 4 subtiles or locally
  // mutate STATE_CORPSE_NODRAW (104) or STATE_FENRIS_RAGE (138) (both are server-driven).
  const { param1: cx, param2: cy } = readSkillParams12_113c(caster, 314)
  if (cx === 0 || cy === 0) return false
  setUnitPathTargetPos0x6FD849D0(this, caster, cx, cy)
  const ce = this.spawnMissileByKey('corpseexplosion', cx, cy, cx, cy, {
    ownerType,
    ownerId,
    sourceSkillId: 314,
    skillLevel: Math.max(0, Math.trunc(skillLevel)),
  })
  ce.vx = 0
  ce.vy = 0
  return true
}

function spawnSkill301(this: ClientWorldInternal, caster: ClientUnit): boolean | void {
  // 1.13c Skills.txt #301 'Siege Beast Stomp' (CltDoFunc=75 @ 0x6FB74830, castoverlay='siege_beast_dust' #245,
  // Param1=8 amplitude, Param2=5 rampUp=200ms, Param3=20 sustain=800ms, Param4=15 rampDown=600ms, Issue #1198):
  // Attaches castoverlay='siege_beast_dust' (if not already attached by applySkillCastToUnit) and triggers screen shake; 0 missiles.
  if (!caster.overlays.some((o) => o.token === 'siege_beast_dust')) {
    this.attachUnitOverlay(caster, 'siege_beast_dust', false)
  }
  this.startScreenShake(800, 8, 200, 600)
  return
}

function spawnSkill294(
  this: ClientWorldInternal,
  caster: ClientUnit,
  _skillId: number,
  targetX: number,
  targetY: number,
  skillLevel: number,
): boolean | void {
  const ownerType = caster.unitType
  const ownerId = caster.id
  const startX = caster.x
  const startY = caster.y
  // 1.13c Skills.txt #294 'Vine Attack' (CltStFunc=49 @ 0x6FB75C70 -> 0x6FB75730):
  // Spawns 'vine beast attack' (#469) at caster copying direction (0x6FB75CCA pushes bSetDeadFlag=0),
  // and spawns min(12, 2 + slvl) 'vines' (#471) AT TARGET COORDS with PATHTYPE_CHARGEDBOLT (jitterIndex = i)
  // and exact 0x6FB87078/098 offsets [(0,1),(0,-1),(1,0),(-1,0),(1,1),(-1,-1),(-1,1),(1,-1)][i & 7].
  const slvl = Math.max(1, skillLevel)
  const vba = this.spawnMissileByKey('vine beast attack', startX, startY, startX, startY, {
    ownerType,
    ownerId,
    sourceSkillId: 294,
    skillLevel: slvl,
    direction: (caster.direction ?? 0) & 63,
  })
  vba.vx = 0
  vba.vy = 0
  const count = Math.min(12, 2 + slvl)
  const tx = Math.floor(targetX)
  const ty = Math.floor(targetY)
  for (let i = 0; i < count; i++) {
    const [ox, oy] = CLT_ST49_VINE_OCTANT_OFFSETS_113C[i & 7]!
    this.spawnMissileByKey('vines', tx, ty, tx + ox, ty + oy, {
      ownerType,
      ownerId,
      sourceSkillId: 294,
      skillLevel: slvl,
      jitterIndex: i,
    })
  }
  return true
}

function spawnSkills_307_325(
  this: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  _targetX: number,
  _targetY: number,
  skillLevel: number,
): boolean | void {
  const ownerType = caster.unitType
  const ownerId = caster.id
  const startX = caster.x
  const startY = caster.y
  // 1.13c Skills.txt #307 'CorpseCycler' & #325 'VineCycler' (CltStFunc=49 @ 0x6FB75C70, cltcalc1 = 0):
  // Because cltcalc1 = 0, CltSt[49] spawns ONLY 'vine beast attack' (#469) at caster (copying caster
  // direction, bSetDeadFlag=0 per 0x6FB75CCA), spawns ZERO 'recycler delay' (strictly S2C 0xA3 -> CltPrgFunc1[93]),
  // and NEVER mutates STATE_CORPSE_NODRAW (104) locally!
  const slvl = Math.max(1, skillLevel)
  const vba = this.spawnMissileByKey('vine beast attack', startX, startY, startX, startY, {
    ownerType,
    ownerId,
    sourceSkillId: skillId,
    skillLevel: slvl,
    direction: (caster.direction ?? 0) & 63,
  })
  vba.vx = 0
  vba.vy = 0
  return true
}

function spawnSkill161(
  this: ClientWorldInternal,
  caster: ClientUnit,
  _skillId: number,
  _targetX: number,
  _targetY: number,
  skillLevel: number,
): boolean | void {
  const startX = caster.x
  const startY = caster.y
  // 1.13c Skills.txt #161 'MagottUp' (CltStFunc=32 @ 0x6FB07200): pile spawns on cast start.
  // Skip when applySkillCastToUnitImpl already spawned it; spawn directly for standalone callers.
  if (!caster.castState?.cltSt32Spawned) {
    spawnMagottUpPile0x6FB0724C(this, caster, startX, startY, skillLevel)
  }
  return
}

function spawnSkill284(
  this: ClientWorldInternal,
  caster: ClientUnit,
  _skillId: number,
  targetX: number,
  targetY: number,
  skillLevel: number,
): boolean | void {
  const ownerType = caster.unitType
  const ownerId = caster.id
  // 1.13c Skills.txt #284 'Baal Taunt' (CltStFunc=46 @ 0x6FB74FC0, cltmissilea='baal taunt control' #546, Issue #1201):
  // Spawns stationary 'baal taunt control' (#546, Range=75, pCltDoFunc=56 @ 0x6FB670A0 -> 'baal taunt lightning control' #654 / 'baal taunt poison control' #655) at target.
  const ctrl = this.spawnMissileByKey('baal taunt control', targetX, targetY, targetX, targetY, {
    ownerType,
    ownerId,
    sourceSkillId: 284,
    skillLevel: Math.max(1, skillLevel),
  })
  ctrl.vx = 0
  ctrl.vy = 0
  return
}

function spawnSkill285(
  this: ClientWorldInternal,
  caster: ClientUnit,
  _skillId: number,
  _targetX: number,
  _targetY: number,
  skillLevel: number,
): boolean | void {
  const ownerType = caster.unitType
  const ownerId = caster.id
  // 1.13c Skills.txt #285 'Baal Corpse Explode' (CltDoFunc=82 @ 0x6FB745C0, missile 0x24B 'baalcorpseexplodedelay' #587):
  // Radius = slvl <= 0 ? 0 : Param5 + (slvl - 1) * Param6 (0x6FB745F9..0x6FB74614; 40 in vanilla).
  // Iterates dead monsters (D2Common #10591/#10052 flags 0x3002 -> mode === 12, integer dx^2 + dy^2 <= r^2),
  // skips already-suppressed corpses / States.txt udead=1 (13 states via hasUdeadState113c), and sets
  // totalFrames (#10558) and remainingFrames (#10970) to baseRange (#10534, 10) + RAND(20) - 10 = 0..19 (0x6FB747DD..0x6FB747F5).
  const row285 = getSkillClientRow113c(285)
  const slvl = Math.trunc(skillLevel)
  const radius =
    row285 && slvl > 0
      ? (row285.params[4] ?? 0) + (slvl - 1) * (row285.params[5] ?? 0)
      : 0
  if (radius < 0) return true
  const rSq = radius * radius
  const cx = Math.floor(caster.x)
  const cy = Math.floor(caster.y)
  for (const m of this._monsters.values()) {
    if (m.id === caster.id) continue
    if (m.mode !== 12) continue
    // Retained local dedup: throne AI purges prior-wave corpses on the server (sub_6FCC6470);
    // until the server purges them, STATE_CORPSE_NODRAW (104) + corpseSuppressed prevents restarting
    // the 443-frame 'baalcorpseexplodefade' loop on every subsequent wave cast.
    if (m.corpseSuppressed || hasUdeadState113c(m)) continue
    const mdx = Math.floor(m.x) - cx
    const mdy = Math.floor(m.y) - cy
    if (mdx * mdx + mdy * mdy > rSq) continue
    m.states.add(104)
    m.corpseSuppressed = true
    const delayM = this.spawnMissileByKey(
      'baalcorpseexplodedelay',
      m.x,
      m.y,
      m.x,
      m.y,
      {
        ownerType,
        ownerId,
        sourceSkillId: 285,
        skillLevel: slvl,
        missileCreateFlags: 1,
      },
    )
    if (!delayM.aborted) {
      const baseRange = delayM.maxTicks ?? 10
      const roll = SEED_RollLimitedRandomNumber(caster.seed, 20)
      // 0x6FB747E8..0x6FB747F5: write directly so 0-tick immediate detonation is not clamped to 1 by spawnMissileByKey.
      delayM.maxTicks = Math.max(0, baseRange + roll - 10)
    }
    delayM.vx = 0
    delayM.vy = 0
    delayM.alwaysExplode = true
  }
  return true
}

function spawnSkill216(this: ClientWorldInternal, caster: ClientUnit): boolean | void {
  // 1.13c Skills.txt #216 'QueenDeath' (CltDoFunc=64 @ 0x6FB07860, cltmissilea=empty):
  // Emits ZERO missiles ('queendeathcenter' #353 belongs strictly to mode-14 death FX 0x6FB026E0).
  // Runs the 3-frame death animation convulsion state machine.
  stepCltDo64QueenDeath0x6FB07860(this, caster)
  return true
}

function spawnSkill198(
  this: ClientWorldInternal,
  caster: ClientUnit,
  _skillId: number,
  targetX: number,
  targetY: number,
): boolean | void {
  // 1.13c Skills.txt #198 'DiabRun' (CltDoFunc=59 @ 0x6FB06790):
  // Drives Diablo's charge velocity, run-loop (frame 13 -> 6), and arrival exit (frame 14); 0 missiles.
  stepCltDo59DiabRun0x6FB06790(this, caster, targetX, targetY)
  return true
}

function spawnSkill159(this: ClientWorldInternal, caster: ClientUnit): boolean | void {
  // 1.13c SkillCltDoFunc[46] (0x6FB06780, #159 MaggotEgg): clears dwSeqSpeed (+0x3c) = 0.
  return runCltDo46MaggotEgg0x6FB06780(this, caster)
}

function spawnSkills_162_176(this: ClientWorldInternal, caster: ClientUnit): boolean | void {
  // 1.13c SkillCltDoFunc[47] (0x6FB06740, #162 MagottDown) & CltDo[52] (0x6FB06700, #176 Submerge):
  // clears bActionFrame (+0x4e) = 0; zeroes dwSeqSpeed (+0x3c) when curFrame <= 0.
  return runCltDoSubmergeOrMagottDown0x6FB06700(this, caster)
}

function spawnSkill166(caster: ClientUnit): boolean | void {
  // 1.13c SkillCltDoFunc[49] (0x6FB06B20, #166 Swarm Move): loops to calc1 (11) or exits to calc2 (19).
  return runCltDo49SwarmMove0x6FB06B20(caster)
}

function spawnSkills_167_320(this: ClientWorldInternal, caster: ClientUnit, skillId: number): boolean | void {
  // 1.13c SkillCltDoFunc[50] (0x6FB069E0, #167 Nest / #320 EvilHutSpawner):
  // zeroes Param2/Param3 and removes pattern-1 collision mask 0x100 via D2Common.#11073.
  return runCltDo50NestClear0x6FB069E0(this, caster, skillId)
}

function spawnSkill206(this: ClientWorldInternal, caster: ClientUnit, skillId: number): boolean | void {
  // 1.13c SkillCltDoFunc[62] (0x6FB06C40, #206 Mosquito): validates target + #11138 melee reach, rewinds to Param1 (12).
  return runCltDo62Mosquito0x6FB06C40(this, caster, skillId)
}

function spawnSkills_180_293_352(): boolean | void {
  // CltSt-only (#180 Emerge / #293 Self-resurrect: CltSt[38] @ 0x6FB069A0) and #352 SerpentCharge (0 missiles).
  return true
}

export function spawnCltDo73Teleport(
  this: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  pathTargetX: number,
  pathTargetY: number,
  skillLevel: number,
): boolean | void {
  const cltDo73 = CLT_DO73_74_TELEPORT_113C[skillId]
  if (cltDo73 === undefined) return undefined
  const ownerType = caster.unitType
  const ownerId = caster.id
  const startX = caster.x
  const startY = caster.y
  // 1.13c SkillCltStFunc[48] (0x6FB74550) spawns cltmissilea at caster origin on cast start (slvl);
  // keep the !cltSt48Spawned guard for standalone spawnMissilesForSkill callers (matching CltSt[32]).
  const slvl = Math.max(0, Math.trunc(skillLevel))
  const ix = Math.floor(startX)
  const iy = Math.floor(startY)
  if (
    cltDo73.cltMissileA !== undefined &&
    !(caster.castState?.skillId === skillId && caster.castState.cltSt48Spawned)
  ) {
    const originM = this.spawnMissileByKey(cltDo73.cltMissileA, ix, iy, ix, iy, {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel: slvl,
    })
    originM.vx = 0
    originM.vy = 0
  }
  if (skillId === 330) {
    // 1.13c SkillCltDoFunc[74] (0x6FB75050, #330 Imp Teleport, cltmissileb='imp teleport' #451):
    // 1) Spawns cltmissileb via 0x6FB51540 (0x6FB51340 + tx!=0 && ty!=0 && distSq<=10000) with skillLevel=1 (0x6FB7508F).
    // 2) If confirmed target unit (0x6FB55F70) exists, initializes 3D trajectory (0x6FB77B00), queries its
    //    component 0x0e (S7) mount offset via 0x6FB1A6B0, and calls 0x6FB77E30(m, offX, 0, -offY).
    const aim = resolveSkillTargetCoordinates0x6FB51340(this, caster, pathTargetX, pathTargetY)
    if (!checkStationarySpawnRange0x6FB51540(caster, aim.x, aim.y)) {
      return false
    }
    const tx = Math.floor(aim.x)
    const ty = Math.floor(aim.y)
    const destM = this.spawnMissileByKey('imp teleport', tx, ty, tx, ty, {
      ownerType,
      ownerId,
      sourceSkillId: 330,
      skillLevel: 1,
    })
    if (destM.aborted) return false
    destM.vx = 0
    destM.vy = 0
    const target = resolveExplicitTargetUnit0x6FB55F70(this, caster)
    if (target !== undefined && target.unitType === 'monster') {
      const npcUnit = this.npcMotion?.getUnit(target.id)
      const targetFrame = npcUnit ? npcUnit.wFrame >> 8 : Math.floor(target.frame ?? 0)
      const mount = getMonsterMountOffsetS70x6FB1A6B0(
        target.classId,
        target.mode ?? 1,
        target.direction ?? 0,
        targetFrame,
      )
      if (mount !== undefined) {
        const offX = mount.x | 0
        const offZ = -(mount.y | 0)
        const traj = createZeroTraj3d113c()
        setTraj3dPosition113c(traj, offX, 0, offZ)
        destM.traj3d = traj
        destM.altitude = offZ
      }
    }
    return true
  }
  // 1.13c SkillCltDoFunc[73] (0x6FB744D0, #292 Teleport 2 / #329 Baal Teleport / #331 Baal Clone Teleport):
  // Spawns cltmissileb ('baalteleport' #613) at CASTER's current (x, y) (0x6FB74516..25) with skillLevel=1 (0x6FB74513).
  if (cltDo73.cltMissileB !== undefined) {
    const destM = this.spawnMissileByKey(cltDo73.cltMissileB, ix, iy, ix, iy, {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel: 1,
    })
    if (destM.aborted) return false
    destM.vx = 0
    destM.vy = 0
    return true
  }
  return true
}

export function spawnCltSt47CatapultBall(
  this: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  targetX: number,
  targetY: number,
  skillLevel: number,
): boolean | void {
  const catapultBallKey = CLT_ST47_CATAPULT_BALL_113C[skillId]
  if (catapultBallKey === undefined) return undefined
  const ownerType = caster.unitType
  const ownerId = caster.id
  const startX = caster.x
  const startY = caster.y
  const dx = targetX - startX
  const dy = targetY - startY
  const baseAngle = dx === 0 && dy === 0 ? 0 : Math.atan2(dy, dx)
  // 1.13c SkillCltStFunc[47] (0x6FB752E0 -> 0x6FB51540 -> D2Common.#10065 0x6FD6A330 -> D2Common.#11087):
  // Aborts if target fails 0x6FB51540 (distSq <= 10000) or D2Common.#10065 returns (0, 0).
  // Spawns stationary AT TARGET (tx, ty) with screen-space 3D trajectory scaled by missile Range and cltcalc1 (16).
  const slvl = Math.max(1, skillLevel)
  const tx = dx === 0 && dy === 0 ? startX + Math.cos(baseAngle) * 10 : targetX
  const ty = dx === 0 && dy === 0 ? startY + Math.sin(baseAngle) * 10 : targetY
  if (!checkStationarySpawnRange0x6FB51540(caster, tx, ty)) {
    return false
  }
  const [catVx, catVy] = getMonsterChainDirection0x6FD6A330(caster.classId)
  if (catVx === 0 && catVy === 0) {
    return false
  }
  const flightTicks = getMissileTxtData(catapultBallKey).range || 25
  const cltCalc1 = 16
  const ball = this.spawnMissileByKey(catapultBallKey, tx, ty, tx, ty, {
    ownerType,
    ownerId,
    sourceSkillId: skillId,
    skillLevel: slvl,
    maxTicks: flightTicks,
  })
  ball.vx = 0
  ball.vy = 0
  ball.traj3d = catapultBallTraj3d(catVx, catVy, flightTicks, cltCalc1)
  ball.altitude = stepTraj3dZ(ball.traj3d)
  ball.alwaysExplode = true
  return true
}

export function registerMonsterBSkillSpawners(map: Map<number, SkillSpawnHandler>): void {
  map.set(282, spawnSkill282)
  map.set(283, spawnSkill283)
  map.set(308, spawnSkill308)
  map.set(311, spawnSkill311)
  map.set(312, spawnSkill312)
  map.set(314, spawnSkill314)
  map.set(301, spawnSkill301)
  map.set(294, spawnSkill294)
  registerSkillIds(map, [307, 325], spawnSkills_307_325)
  map.set(161, spawnSkill161)
  map.set(284, spawnSkill284)
  map.set(285, spawnSkill285)
  map.set(216, spawnSkill216)
  map.set(198, spawnSkill198)
  map.set(159, spawnSkill159)
  registerSkillIds(map, [162, 176], spawnSkills_162_176)
  map.set(166, spawnSkill166)
  registerSkillIds(map, [167, 320], spawnSkills_167_320)
  map.set(206, spawnSkill206)
  registerSkillIds(map, [180, 293, 352], spawnSkills_180_293_352)
}
