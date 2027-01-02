/**
 * Barbarian and Druid skill missile/effect spawn handlers.
 */
import {
  isItemTypeThrowable0x6FD74C30,
  itemIsType0x6FD74430,
  readItemStat113c,
  resolveItemMissileTypeId0x6FD72F50,
} from '../../../common/items/active-weapon-113c.ts'
import { getMissileTxtData } from '../../../common/skills/missiles-data.ts'
import { getSkillClientRow113c } from '../../../common/skills/skill-client-113c.ts'
import { resolveMissileNameById113c } from '../../../common/skills/weapon-combat-meta.ts'
import {
  canMonsterClassBeCursed113c,
  hasMonStats2Flag,
  MONSTATS2_FLAGINDEX,
} from '../../../common/units/monstats2-flags.ts'
import type { ClientUnit } from '../client-unit.ts'
import {
  checkMissileSpawnCollision0x6FB51410,
  checkStationarySpawnRange0x6FB51540,
  facingFallbackCoordinates0x6FB50B30,
  findNextTargetByGuid0x6FB51A50,
  initMultiSwingStart113c,
  resolveActivePlayerWeapon0x6FD81B90,
  resolveExplicitTargetUnit0x6FB55F70,
  resolveSkillTargetCoordinates0x6FB51340,
  resolveWeaponSwingSoundId0x6FAD2280,
  runMultiSwingDoStep113c,
} from '../skill-targeting-113c.ts'
import { playStateCastOverlay113c } from '../state-cast-overlay-113c.ts'
import { isUnitDead0x6FB55440, spawnBloodParticles0x6FAFC500 } from '../state-funcs-113c.ts'
import {
  addPredictedTimedState113c,
  DEFAULT_PREDICTED_BUFF_TICKS_113C,
  isServerAuthoritativeWorld113c,
  removeUnitStateAndStats113c,
  STUNNED_STATE_ID_113C,
  warCryStunFrames113c,
} from '../state-ids-113c.ts'
import {
  ALL_CURSE_TARGET_OVERLAY_SET,
  ALL_TYPE1_CURSE_STATES,
  type ClientWorldInternal,
} from '../world-skill-state-tables.ts'
import { spawnCltDo24InfernoTick0x6FB24930 } from './channeled-skills.ts'
import {
  runCltDo43Leap0x6FB76ED0,
  runCltDo44LeapAttack0x6FB76D00,
  runCltDo45Whirlwind0x6FB764B0,
} from './movement-skills.ts'
import {
  DOUBLE_THROW_EVENT_FRAMES_113C,
  findFreePlacementCell113c,
  hasUdeadState113c,
  setUnitSkSrvDoFuncFlag0x40_113c,
} from './skill-helpers.ts'
import { registerSkillIds, type SkillSpawnHandler } from './skill-spawn-shared.ts'
import { findHostileMeleeTargetMonster113c } from './skill-target-aura.ts'

// 140 Double Throw (Skills.txt row 140: SrvDoFunc 74 / CltDoFunc 42 @ 0x6FB771D0):
// - weapon = D2Common.#10641(unit, 1); `weapsel` 3 picks hand 5 (composit weapon) up to sequence frame 5 and
//   hand 6 (the other weapon) afterwards (0x6FD81C59..0x6FD81C9A); NULL -> return 0;
// - ORs UNITFLAG_SKSRVDOFUNC (0x40) once the sequence frame reaches 9 (0x6FB771EB..0x6FB771FA);
// - returns 0 only when the weapon is NOT type-throwable (#10711) yet carries stat 125 (`item_throwable`)
//   (0x6FB77201..0x6FB77218);
// - missile = #10321(weapon): <= 0 or >= Missiles.txt row count -> return 0 (0x6FB77229..0x6FB7723B);
// - item type `tpot` (0x26, #10744) lobs through 0x6FB69A80, anything else goes through 0x6FB515C0, both with
//   the skill level the dispatcher passed.

function spawnSkill140(
  this: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  targetX: number,
  targetY: number,
  skillLevel: number,
  isSecondHand: boolean,
): boolean | void {
  const ownerType = caster.unitType
  const ownerId = caster.id
  const startX = caster.x
  const startY = caster.y
  const dx = targetX - startX
  const dy = targetY - startY
  const baseAngle = dx === 0 && dy === 0 ? 0 : Math.atan2(dy, dx)
  const weapon = resolveActivePlayerWeapon0x6FD81B90(
    this,
    caster,
    skillId,
    true,
    isSecondHand ? DOUBLE_THROW_EVENT_FRAMES_113C[1] : DOUBLE_THROW_EVENT_FRAMES_113C[0],
  )
  if (!weapon) return false
  if (isSecondHand) {
    setUnitSkSrvDoFuncFlag0x40_113c(this, caster)
  }
  if (!isItemTypeThrowable0x6FD74C30(weapon) && readItemStat113c(weapon, 125) !== 0) return false
  const missileId = resolveItemMissileTypeId0x6FD72F50(weapon)
  const key = missileId > 0 ? resolveMissileNameById113c(missileId) : null
  if (!key) return false
  const isTpot = itemIsType0x6FD74430(weapon, 'tpot')
  this.spawnMissileByKey(
    key,
    startX,
    startY,
    dx === 0 && dy === 0 ? startX + Math.cos(baseAngle) * 30 : targetX,
    dx === 0 && dy === 0 ? startY + Math.sin(baseAngle) * 30 : targetY,
    {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel,
      ...(isTpot ? { lob: true, lobClampRange: true, lobHeight: 0x1e } : {}),
    },
  )
  return true
}

// 8. Barbarian Warcries: the 64-missile shockwave ring was fired by the CltDoFunc 25 path (section 3); here only
// the cast overlays / states (skipped when server-authoritative so 0xA8/0xA9 owns all state writes).

function spawnSkills_130_138_146_149_155(this: ClientWorldInternal, caster: ClientUnit, skillId: number): boolean | void {
  if (isServerAuthoritativeWorld113c(this)) {
    return
  }
  const warcryUntilTick = this.frameCount + DEFAULT_PREDICTED_BUFF_TICKS_113C
  const isSelfWarcry = caster.unitType === 'player' && this.selfId !== 0 && caster.id === this.selfId
  const selfMirror = isSelfWarcry ? this._self : undefined
  if (skillId === 130) {
    for (const m of this._units.values()) {
      if (
        m.unitType === 'monster' &&
        !m.dead &&
        !m.states.has(57) &&
        !this.isFriendlyOrNonHostileMonster(m) &&
        canMonsterClassBeCursed113c(m.classId) &&
        Math.hypot(m.x - caster.x, m.y - caster.y) <= 12
      ) {
        const wasSet = m.states.has(56)
        for (const s of ALL_TYPE1_CURSE_STATES) {
          if (s === 56) continue
          removeUnitStateAndStats113c(m, s)
        }
        removeUnitStateAndStats113c(m, 89)
        m.overlays = m.overlays.filter((o) => !ALL_CURSE_TARGET_OVERLAY_SET.has(o.token))
        addPredictedTimedState113c(m, 56, warcryUntilTick)
        if (!wasSet) playStateCastOverlay113c(this, m, 56)
        this.attachUnitOverlay(m, 'curseterror', false)
      }
    }
  } else if (skillId === 138) {
    const wasSet = caster.states.has(26)
    addPredictedTimedState113c(caster, 26, warcryUntilTick, selfMirror)
    if (!wasSet) playStateCastOverlay113c(this, caster, 26)
  } else if (skillId === 149) {
    const wasSet = caster.states.has(32)
    addPredictedTimedState113c(caster, 32, warcryUntilTick, selfMirror)
    if (!wasSet) playStateCastOverlay113c(this, caster, 32)
  } else if (skillId === 155) {
    const wasSet = caster.states.has(51)
    addPredictedTimedState113c(caster, 51, warcryUntilTick, selfMirror)
    if (!wasSet) playStateCastOverlay113c(this, caster, 51)
  } else if (skillId === 146) {
    for (const m of this._monsters.values()) {
      if (
        !m.dead &&
        !m.states.has(57) &&
        !this.isFriendlyOrNonHostileMonster(m) &&
        canMonsterClassBeCursed113c(m.classId) &&
        Math.hypot(m.x - caster.x, m.y - caster.y) <= 8
      ) {
        const wasSet = m.states.has(89)
        for (const s of ALL_TYPE1_CURSE_STATES) {
          removeUnitStateAndStats113c(m, s)
        }
        m.overlays = m.overlays.filter((o) => !ALL_CURSE_TARGET_OVERLAY_SET.has(o.token))
        addPredictedTimedState113c(m, 89, warcryUntilTick)
        if (!wasSet) playStateCastOverlay113c(this, m, 89)
        this.attachUnitOverlay(m, 'battlecry', false)
      }
    }
  }
  return
}

function spawnSkill154(
  this: ClientWorldInternal,
  caster: ClientUnit,
  _skillId: number,
  _targetX: number,
  _targetY: number,
  skillLevel: number,
): boolean | void {
  // War Cry: the 64 'warcry' ring missiles come from CltDoFunc 25 (section 3); States.txt 'stunned' (id 21; 28 is
  // conviction). Stun length = Skills.txt Param1 + (lvl - 1) * Param2 (SrvDmg07_Warcry_ShockWave). The 'stun'
  // overlay is drawn by States.txt stunned overlay1, not attached by hand.
  for (const m of this._monsters.values()) {
    if (!m.dead && !(m as ClientUnit & { readonly isBoss?: boolean }).isBoss && Math.hypot(m.x - caster.x, m.y - caster.y) <= 8) {
      addPredictedTimedState113c(m, STUNNED_STATE_ID_113C, this.frameCount + warCryStunFrames113c(skillLevel))
    }
  }
  return
}

function spawnSkills_131_142(
  this: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  targetX: number,
  targetY: number,
): boolean | void {
  // 1.13c Skills.txt #131 Find Potion (CltDo[38] @ 0x6FB763A0) & #142 Find Item (CltDo[40] @ 0x6FB762E0):
  // - #142 Find Item: resolves target corpse, checks D2Common.#10338 (MonStats2.SOFT bit 12) -> returns false
  //   (0 blood, no flag) if non-soft; else ORs caster.flags |= 0x40 and sprays 5 blood particles via 0x6FAFC500.
  // - #131 Find Potion: resolves target corpse, unconditionally ORs caster.flags |= 0x40 and sprays 5 blood particles
  //   via 0x6FAFC500 (no Do-time SOFT skip because CltSt[26] already enforced D2Common.#10096).
  let bestCorpse = resolveExplicitTargetUnit0x6FB55F70(this, caster)
  if (
    bestCorpse &&
    !(
      bestCorpse.unitType === 'monster' &&
      isUnitDead0x6FB55440(bestCorpse) &&
      !hasUdeadState113c(bestCorpse)
    )
  ) {
    bestCorpse = undefined
  }
  if (!bestCorpse && caster.targetUnit === undefined) {
    let bestDist = 12
    for (const m of this._monsters.values()) {
      if (!isUnitDead0x6FB55440(m) || hasUdeadState113c(m)) continue
      const d = Math.hypot(m.x - targetX, m.y - targetY)
      if (d <= bestDist) {
        bestDist = d
        bestCorpse = m
      }
    }
  }
  if (!bestCorpse) {
    return false
  }
  if (skillId === 142) {
    // 0x6FB76325 -> D2Common.#10338 (MonStats2.SOFT bit 12): non-soft corpses (e.g. skeletons) emit 0 blood!
    if (!hasMonStats2Flag(bestCorpse.classId, MONSTATS2_FLAGINDEX.SOFT)) {
      return false
    }
  }
  setUnitSkSrvDoFuncFlag0x40_113c(this, caster)
  spawnBloodParticles0x6FAFC500(this, bestCorpse, 5, false)
  return true
}

function spawnSkill137(
  this: ClientWorldInternal,
  caster: ClientUnit,
  _skillId: number,
  targetX: number,
  targetY: number,
): boolean | void {
  // Taunt: single-target hostile non-boss monster
  let bestTarget: ClientUnit | undefined
  let bestDist = 12
  for (const m of this._monsters.values()) {
    if (m.dead || m.id === caster.id || this.isFriendlyOrNonHostileMonster(m) || (m as ClientUnit & { readonly isBoss?: boolean }).isBoss) continue
    const d = Math.hypot(m.x - targetX, m.y - targetY)
    if (d <= bestDist) {
      bestDist = d
      bestTarget = m
    }
  }
  if (bestTarget) {
    bestTarget.states.add(27)
    this.attachUnitOverlay(bestTarget, 'taunt', false)
  }
  return
}

// Barbarian Combat Skills (#126 Bash, #132 Leap, #139 Stun, #143 Leap Attack, #144 Concentrate, #147 Frenzy, #151 Whirlwind, #152 Berserk)

function spawnSkill126(): boolean | void {
  // 1.13c Skills.txt #126 Bash has no srvoverlay, tgtoverlay, or cltoverlay ('bash' belongs to #143 Leap Attack srvoverlay, Issue #1079)
  return
}

function spawnSkill139(
  this: ClientWorldInternal,
  caster: ClientUnit,
  _skillId: number,
  targetX: number,
  targetY: number,
): boolean | void {
  if (caster.unitType !== 'player') return
  const bestTarget = findHostileMeleeTargetMonster113c(this, caster, targetX, targetY, 4)
  if (bestTarget) {
    // States.txt #21 stunned (overlay1='stun') renders via STATE_OVERLAYS[21]; do not duplicate in unit.overlays (#1079)
    bestTarget.states.add(21)
  }
  return
}

function spawnSkill132(this: ClientWorldInternal, caster: ClientUnit): boolean | void {
  // 1.13c SkillCltDoFunc[43] (0x6FB76ED0, Skills.txt #132 Leap): 3-phase 0x100/0x02/0x80 machine.
  return runCltDo43Leap0x6FB76ED0(this, caster, 132)
}

function spawnSkill143(this: ClientWorldInternal, caster: ClientUnit): boolean | void {
  // 1.13c SkillCltDoFunc[44] (0x6FB76D00, Skills.txt #143 Leap Attack): 3-phase machine + landing swing/0x400.
  return runCltDo44LeapAttack0x6FB76D00(this, caster, 143).ok
}

function spawnSkill144(
  this: ClientWorldInternal,
  caster: ClientUnit,
  _skillId: number,
  targetX: number,
  targetY: number,
): boolean | void {
  // 1.13c Skills.txt #144 Concentrate: aurastate=concentrate (15) on caster, srvoverlay='doubledamage1' on hit target (#1080)
  caster.states.add(15)
  if (caster.unitType === 'player' && (caster.id === this.selfId || this.selfId === 0)) {
    this._self.states.add(15)
  }
  if (caster.unitType !== 'player') return
  const bestTarget = findHostileMeleeTargetMonster113c(this, caster, targetX, targetY, 4)
  if (bestTarget) {
    this.attachUnitOverlay(bestTarget, 'doubledamage1', false)
  }
  return
}

function spawnSkills_133_147(
  this: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  targetX: number,
  targetY: number,
  _skillLevel: number,
  isSecondHand: boolean,
): boolean | void {
  // 1.13c SkillCltDoFunc[39] (0x6FB76940, Skills.txt #133 Double Swing & #147 Frenzy):
  // - Swing 1 (!isSecondHand, seqFrame < 0x600): plays weapon hit-class swing sound via 0x6FAD2280
  //   with a 4-frame delay (delayTicks: 4) and faces current target; NEVER attaches 'frenzy' overlay or state 94.
  // - Swing 2 (isSecondHand, seqFrame >= 0x600): searches radius 3 via 0x6FB51860 (filter 0xA783, cb 0x6FB509F0,
  //   GUID wrap-around excluding current target) and re-faces caster toward the next target.
  const isSelfCaster =
    caster.unitType === 'player' && (caster.id === this.selfId || this.selfId === 0)
  const curTarget = resolveExplicitTargetUnit0x6FB55F70(this, caster)
  if (!isSecondHand) {
    const swingSnd = resolveWeaponSwingSoundId0x6FAD2280(this, caster)
    if (swingSnd > 0) {
      this.pushSoundRequest({
        kind: 'skill-keyframe',
        soundId: swingSnd,
        skillId,
        unitId: caster.id,
        unit: {
          unitType: caster.unitType,
          id: caster.id,
          x: caster.x,
          y: caster.y,
          ...(isSelfCaster ? { isLocalPlayer: true } : {}),
        },
        x: caster.x,
        y: caster.y,
        local: isSelfCaster,
        delayTicks: 4,
      })
    }
    if (curTarget) {
      caster.faceToward(curTarget.x, curTarget.y, true)
    } else if (targetX !== caster.x || targetY !== caster.y) {
      caster.faceToward(targetX, targetY, true)
    }
  } else {
    const excludedGuid = curTarget ? curTarget.id : -1
    // Filter 0x0503 ORed with 0xA280 by findNextTargetByGuid0x6FB51A50 -> exact 0xA783
    const nextRes = findNextTargetByGuid0x6FB51A50(
      this,
      caster,
      caster.x,
      caster.y,
      3,
      0x0503,
      excludedGuid,
    )
    if (nextRes.target) {
      caster.faceToward(nextRes.target.x, nextRes.target.y, true)
      caster.targetUnit = { unitType: nextRes.target.unitType, id: nextRes.target.id }
    }
  }
  return true
}

function spawnSkill151(this: ClientWorldInternal, caster: ClientUnit): boolean | void {
  // 1.13c SkillCltDoFunc[45] (0x6FB764B0, Skills.txt #151 Whirlwind): never attaches 'whirlwind' overlay
  // or mutates state 174 (overlay renders solely from server aurastate 174).
  return runCltDo45Whirlwind0x6FB764B0(this, caster, 151)
}

function spawnSkill152(this: ClientWorldInternal, caster: ClientUnit): boolean | void {
  caster.states.add(95)
  if (caster.unitType === 'player' && (caster.id === this.selfId || this.selfId === 0)) {
    this._self.states.add(95)
  }
  this.attachUnitOverlay(caster, 'berserkfront', false)
  this.attachUnitOverlay(caster, 'berserkback', false)
  return
}

function spawnSkill150(
  this: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  targetX: number,
  targetY: number,
  skillLevel: number,
): boolean | void {
  const ownerType = caster.unitType
  const ownerId = caster.id
  // 1.13c Skills.txt #150 Grim Ward (SkillCltDoFunc[41] @ 0x6FB77000):
  // 1) Requires a valid dead corpse passing D2Common.#10338 (MonStats2.SOFT bit 12); returns false if absent or non-soft.
  // 2) Finds a free placement cell (D2Common.#10509, size=2, mask=0x1000).
  // 3) Selects grimwardlargestart (LARGE bit 11), grimwardsmallstart (SMALL bit 10), or grimwardmediumstart.
  // 4) Spawns BOTH the start missile AND a second missile 'corpseexplosion' (#115) at the same cell (0x6FB77197..0x6FB771A3).
  let bestCorpse = resolveExplicitTargetUnit0x6FB55F70(this, caster)
  if (
    bestCorpse &&
    !(
      bestCorpse.unitType === 'monster' &&
      isUnitDead0x6FB55440(bestCorpse) &&
      !hasUdeadState113c(bestCorpse)
    )
  ) {
    bestCorpse = undefined
  }
  if (!bestCorpse && caster.targetUnit === undefined) {
    let bestDist = 12
    for (const m of this._monsters.values()) {
      if (!isUnitDead0x6FB55440(m) || hasUdeadState113c(m)) continue
      const d = Math.hypot(m.x - targetX, m.y - targetY)
      if (d <= bestDist) {
        bestDist = d
        bestCorpse = m
      }
    }
  }
  if (!bestCorpse || !hasMonStats2Flag(bestCorpse.classId, MONSTATS2_FLAGINDEX.SOFT)) {
    return false
  }
  setUnitSkSrvDoFuncFlag0x40_113c(this, caster)
  bestCorpse.states.add(104)
  bestCorpse.states.add(118)
  const freePos = findFreePlacementCell113c(this, bestCorpse.x, bestCorpse.y)
  const wardX = freePos.x
  const wardY = freePos.y
  const corpseClassId = bestCorpse.classId
  const isLargeCorpse = hasMonStats2Flag(corpseClassId, MONSTATS2_FLAGINDEX.LARGE)
  const isSmallCorpse =
    !isLargeCorpse && hasMonStats2Flag(corpseClassId, MONSTATS2_FLAGINDEX.SMALL)
  const startKey = isLargeCorpse
    ? 'grimwardlargestart'
    : isSmallCorpse
      ? 'grimwardsmallstart'
      : 'grimwardmediumstart'
  const gwStart = this.spawnMissileByKey(startKey, wardX, wardY, wardX, wardY, {
    ownerType,
    ownerId,
    sourceSkillId: skillId,
    skillLevel,
    loopAnim: false,
  })
  gwStart.vx = 0
  gwStart.vy = 0
  // 0x6FB77197..0x6FB771A3: second missile 0x73 (115 = 'corpseexplosion') at the same placement cell.
  const gore = this.spawnMissileByKey('corpseexplosion', wardX, wardY, wardX, wardY, {
    ownerType,
    ownerId,
    sourceSkillId: skillId,
    skillLevel,
  })
  gore.vx = 0
  gore.vy = 0
  return true
}

// 9. Druid Elemental Missiles (1.13c Skills.txt #225-#250)
// CltDo[67] #225 Firestorm (0x6FB79E30), CltDo[68] #240 Twister (0x6FB79D80), CltDo[69] #245 Tornado (0x6FB79CD0)
// share helper 0x6FB79A50 (optional straight center via 0x6FB515C0, then PATHTYPE_CHARGEDBOLT via 0x6FB23B60,
// flags 0x21 or 0x2021 + #10520(path, 0) direction lock, and #10441 anim rate).

function spawnSkills_225_240_245(
  this: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  _targetX: number,
  _targetY: number,
  skillLevel: number,
  _isSecondHand: boolean,
  pathTargetX: number,
  pathTargetY: number,
): boolean | void {
  const ownerType = caster.unitType
  const ownerId = caster.id
  const startX = caster.x
  const startY = caster.y
  const sRow = getSkillClientRow113c(skillId)
  const missileKey = sRow?.cltMissileA || ''
  if (!sRow || missileKey === '') return false
  setUnitSkSrvDoFuncFlag0x40_113c(this, caster)
  const slvl = Math.max(1, skillLevel)
  // D2Common.#10786(calc1): #225 ln12 (Param1 + (slvl-1)*Param2 = 3), #240 par1 (Param1 = 3), #245 1.
  const count =
    skillId === 225
      ? (sRow.params[0] ?? 0) + (slvl - 1) * (sRow.params[1] ?? 0)
      : skillId === 240
        ? (sRow.params[0] ?? 0)
        : 1
  if (count <= 0) return false
  const animSpeed256 = skillId === 240 ? 0x100 : 0x200
  const bCenter = skillId === 225
  const bRandomDir = skillId !== 225
  const animSpeed16 = Math.max(0, Math.min(0x7fff, animSpeed256)) / 16
  const aim = resolveSkillTargetCoordinates0x6FB51340(this, caster, pathTargetX, pathTargetY)
  let remaining = count
  if (bCenter) {
    remaining -= 1
    if (aim.x !== 0 && aim.y !== 0) {
      const center = this.spawnMissileByKey(missileKey, startX, startY, aim.x, aim.y, {
        ownerType,
        ownerId,
        sourceSkillId: skillId,
        skillLevel,
        missileCreateFlags: 0x20,
        skipChargedBoltPath: true,
      })
      if (center.aborted !== true) {
        if (bRandomDir) {
          center.fixedDirection = true
        }
        center.animSpeed = animSpeed16
      }
    }
  }
  const createFlags = bRandomDir ? 0x2021 : 0x21
  for (let i = 0; i < remaining; i += 1) {
    const m = this.spawnMissileByKey(missileKey, startX, startY, aim.x, aim.y, {
      ownerType,
      ownerId,
      sourceSkillId: skillId,
      skillLevel,
      missileCreateFlags: createFlags,
      randomDirection: bRandomDir,
      fixedDirection: bRandomDir,
      jitterIndex: i,
    })
    if (m.aborted !== true) {
      m.animSpeed = animSpeed16
    }
  }
  return true
}

function spawnSkill229(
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
  // #229 Molten Boulder (SrvDoFunc=116 / CltDoFunc=75): spawn moltenboulderemerge (Missiles.txt #514, Range=5, Vel=9),
  // which chains on hit/expiry (pCltHitFunc=53) to CltHitSubMissile1='moltenboulder' (#299, Range=100).
  const fb = dx === 0 && dy === 0 ? facingFallbackCoordinates0x6FB50B30(caster) : null
  const destX = fb ? fb.x : targetX
  const destY = fb ? fb.y : targetY
  this.spawnMissileByKey('moltenboulderemerge', caster.x, caster.y, destX, destY, {
    ownerType,
    ownerId,
    sourceSkillId: skillId,
    skillLevel,
    loopAnim: false,
  })
  return
}

function spawnSkill230(
  this: ClientWorldInternal,
  caster: ClientUnit,
  _skillId: number,
  targetX: number,
  targetY: number,
  skillLevel: number,
): boolean | void {
  // #230 Arctic Blast (SkillCltDoFunc[24] @ 0x6FB24D50 -> 0x6FB24930):
  // Shares exact CltDo[24] helper with #41 Inferno: Range = floor((35 + (slvl - 1) * 2) / 2),
  // RAND(caster.seed, 2) variant at (caster.x, caster.y), scaled animSpeed.
  if (caster.castState?.skillId !== 230) {
    spawnCltDo24InfernoTick0x6FB24930(this, caster, 230, targetX, targetY, skillLevel)
  }
  return true
}

function spawnSkill234(
  this: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  targetX: number,
  targetY: number,
  skillLevel: number,
): boolean | void {
  const ownerType = caster.unitType
  const ownerId = caster.id
  // #234 Fissure / Eruption (SkillCltDoFunc[28] 0x6FB23DF0):
  // Enforces 0x6FB51410 (mask 0x05) & 0x6FB51540 (x!=0 && y!=0 && distSq<=10000).
  const mRow = getMissileTxtData('erruption center')
  if (
    !checkMissileSpawnCollision0x6FB51410(this, targetX, targetY, mRow.size || 1) ||
    !checkStationarySpawnRange0x6FB51540(caster, targetX, targetY)
  ) {
    return false
  }
  const center = this.spawnMissileByKey('erruption center', targetX, targetY, targetX, targetY, {
    ownerType,
    ownerId,
    sourceSkillId: skillId,
    skillLevel,
  })
  center.vx = 0
  center.vy = 0
  return true
}

function spawnSkill235(this: ClientWorldInternal, caster: ClientUnit): boolean | void {
  // #235 Cyclone Armor (SrvDoFunc=18, state 151): StateSetFunc[8] 0x6FB23000 draws staged cyclonearmor1front..3front via state 151 (#1081)
  caster.states.add(151)
  if (caster.unitType === 'player' && (caster.id === this.selfId || this.selfId === 0)) {
    this._self.states.add(151)
  }
  return
}

function spawnSkill232(
  this: ClientWorldInternal,
  caster: ClientUnit,
  _skillId: number,
  _targetX: number,
  _targetY: number,
  skillLevel: number,
): boolean | void {
  // #232 Feral Rage (SrvDoFunc=56, state 120, setfunc=16 @ 0x6FB22E40): calc2 = floor(lvl/2) + 3
  if (isServerAuthoritativeWorld113c(this)) return
  const isSelfDruid = caster.unitType === 'player' && this.selfId !== 0 && caster.id === this.selfId
  addPredictedTimedState113c(
    caster,
    120,
    this.frameCount + DEFAULT_PREDICTED_BUFF_TICKS_113C,
    isSelfDruid ? this._self : undefined,
  )
  const maxCharges = Math.floor(Math.max(1, skillLevel) / 2) + 3
  const prevCharges = caster.feralRageCharges || 0
  const nextCharges = Math.min(maxCharges, prevCharges + 1)
  caster.feralRageCharges = nextCharges
  caster.feralRageMaxCharges = maxCharges
  caster.overlays = caster.overlays.filter(o => !o.token.toLowerCase().startsWith('feralrage'))
  return
}

function spawnSkill233(
  this: ClientWorldInternal,
  caster: ClientUnit,
  _skillId: number,
  targetX: number,
  targetY: number,
  skillLevel: number,
): boolean | void {
  // #233 Maul (SrvDoFunc=57, state 117, setfunc=16 @ 0x6FB22E40): calc2 = floor(lvl/2) + 3 + stun on hit
  if (isServerAuthoritativeWorld113c(this)) return
  const isSelfDruid = caster.unitType === 'player' && this.selfId !== 0 && caster.id === this.selfId
  addPredictedTimedState113c(
    caster,
    117,
    this.frameCount + DEFAULT_PREDICTED_BUFF_TICKS_113C,
    isSelfDruid ? this._self : undefined,
  )
  const maxCharges = Math.floor(Math.max(1, skillLevel) / 2) + 3
  const prevCharges = caster.maulCharges || 0
  const nextCharges = Math.min(maxCharges, prevCharges + 1)
  caster.maulCharges = nextCharges
  caster.maulMaxCharges = maxCharges
  caster.overlays = caster.overlays.filter(o => !o.token.toLowerCase().startsWith('maul'))
  for (const m of this._monsters.values()) {
    if (!m.dead && Math.hypot(m.x - targetX, m.y - targetY) <= 4 && !(m as ClientUnit & { readonly isBoss?: boolean }).isBoss && !m.isUnique && !m.isSuperUnique && !m.isChampion) {
      addPredictedTimedState113c(m, STUNNED_STATE_ID_113C, this.frameCount + 50)
      this.attachUnitOverlay(m, 'stun', false)
    }
  }
  return
}

function spawnSkill238(
  this: ClientWorldInternal,
  _caster: ClientUnit,
  _skillId: number,
  targetX: number,
  targetY: number,
): boolean | void {
  // #238 Rabies (SrvDoFunc=120, state 112): plague overlay on target and nearby contagion targets (7 subtiles)
  for (const m of this._monsters.values()) {
    if (!m.dead && Math.hypot(m.x - targetX, m.y - targetY) <= 7) {
      m.states.add(112)
      this.attachUnitOverlay(m, 'rabiesplague', false)
    }
  }
  return
}

function spawnSkill239(
  this: ClientWorldInternal,
  _caster: ClientUnit,
  _skillId: number,
  targetX: number,
  targetY: number,
): boolean | void {
  // Fire Claws: fire_hit overlay on target
  for (const m of this._monsters.values()) {
    if (!m.dead && Math.hypot(m.x - targetX, m.y - targetY) <= 4) {
      this.attachUnitOverlay(m, 'fire_hit', false)
    }
  }
  return
}

function spawnSkill242(): boolean | void {
  // #242 Hunger (SrvDoFunc=122): 1.13c Skills.txt has no overlay columns (#1082)
  return
}

function spawnSkill248(
  this: ClientWorldInternal,
  caster: ClientUnit,
  _skillId: number,
  targetX: number,
  targetY: number,
  skillLevel: number,
): boolean | void {
  // #248 Fury (SkillCltDoFunc[21] 0x6FAC4FD0): client multi-swing melee rollback (Param2 = 100%).
  if (!caster.castState || caster.castState.skillId !== 248) {
    const nowMs = this._clockMs ?? Date.now()
    caster.castState = {
      skillId: 248,
      targetX,
      targetY,
      mode: caster.unitType === 'player' ? 7 : 4,
      startedAtMs: nowMs,
      untilMs: nowMs + 480,
      frames: 12,
      stepSpeed256: caster.animStepSpeed256 ?? 256,
      missileSpawned: true,
    }
    initMultiSwingStart113c(this, caster, 248, skillLevel)
  }
  return runMultiSwingDoStep113c(this, caster, 248, skillLevel).ok
}

function spawnSkill244(): boolean | void {
  // #244 Volcano (Skills.txt: cltdofunc=empty, cltprgfunc1=91 via S2C 0xA3 -> 0x6FB794E0):
  // 'volcano overlay fire' then 'volcano' spawn strictly on S2C 0xA3 (carrying [caster+0x28] into TargetX);
  // Do spawns 0 missiles so S2C 0x4D + 0xA3 never double-spawn.
  return true
}

function spawnSkill249(
  this: ClientWorldInternal,
  caster: ClientUnit,
  _skillId: number,
  _targetX: number,
  _targetY: number,
  skillLevel: number,
): boolean | void {
  // #249 Armageddon (Skills.txt: cltdofunc=empty, cltprgfunc1=92 via S2C 0xA3, aurastate=145):
  // Meteors spawn strictly from S2C 0xA3 -> CltDo[92] (0x6FB795F0); Do spawns 0 missiles.
  if (isServerAuthoritativeWorld113c(this)) return true
  const isSelfCaster = caster.unitType === 'player' && this.selfId !== 0 && caster.id === this.selfId
  const syn234 = Math.max(0, isSelfCaster ? (this._self.skillEntries.get(234)?.baseLevel ?? 0) : 0)
  const untilTick = this.frameCount + 250 + syn234 * 50
  addPredictedTimedState113c(caster, 145, untilTick, isSelfCaster ? this._self : undefined)
  caster.armageddonSkillLevel = Math.max(1, skillLevel)
  caster.armageddonSkillId = 249
  caster.armageddonUntilTick = untilTick
  return true
}

function spawnSkill349(
  this: ClientWorldInternal,
  caster: ClientUnit,
  _skillId: number,
  _targetX: number,
  _targetY: number,
  skillLevel: number,
): boolean | void {
  // #349 Diablogeddon (Skills.txt: cltdofunc=empty, cltprgfunc1=92 via S2C 0xA3, aurastate=145):
  // Meteors spawn strictly from S2C 0xA3 -> CltDo[92] (0x6FB795F0); Do spawns 0 missiles.
  if (isServerAuthoritativeWorld113c(this)) return true
  const slvl = Math.max(1, skillLevel)
  const isSelfCaster = caster.unitType === 'player' && this.selfId !== 0 && caster.id === this.selfId
  const untilTick = this.frameCount + 1000 + (slvl - 1) * 50
  addPredictedTimedState113c(caster, 145, untilTick, isSelfCaster ? this._self : undefined)
  caster.armageddonSkillLevel = slvl
  caster.armageddonSkillId = 349
  caster.armageddonUntilTick = untilTick
  return true
}

function spawnSkill250(
  this: ClientWorldInternal,
  caster: ClientUnit,
  _skillId: number,
  _targetX: number,
  _targetY: number,
  skillLevel: number,
): boolean | void {
  // #250 Hurricane (Skills.txt: cltdofunc=empty, aurastate=144 -> States.txt cltactivefunc=90 @ 0x6FB79BE0):
  // Orbiting swoosh/rock/tree debris spawns strictly per-tick via CltDo[90] in skill-active-states-113c.ts; Do spawns 0 missiles.
  if (isServerAuthoritativeWorld113c(this)) return true
  const isSelfCaster = caster.unitType === 'player' && this.selfId !== 0 && caster.id === this.selfId
  const syn235 = Math.max(0, isSelfCaster ? (this._self.skillEntries.get(235)?.baseLevel ?? 0) : 0)
  const untilTick = this.frameCount + 250 + syn235 * 50
  addPredictedTimedState113c(caster, 144, untilTick, isSelfCaster ? this._self : undefined)
  caster.hurricaneSkillLevel = Math.max(1, skillLevel)
  caster.hurricaneUntilTick = untilTick
  return true
}

// 10. Druid Summons:
// #222 Poison Creeper ('plaguepoppy' #425), #231 Carrion Vine ('cycleoflife' #426), #241 Solar Creeper ('vinecreature' #427):
// 1.13c SkillCltDoFunc[89] (0x6FB750F0 / StateCltDoFunc[4] 0x6FACAF00, STATE_VINE_BEAST = 150, Issue #1288):
// Since token 'k9' has no DCC in data/global/monsters/k9/, vine visuals are driven by Missiles.txt
// ('vine beast walk 1' #466, 'vine beast walk 2' #467, 'vine beast neutral' #468, 'vines trail' #472).

function spawnSkills_222_231_241(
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
  const slvl = Math.max(1, skillLevel)
  const vx = dx === 0 && dy === 0 ? startX : targetX
  const vy = dx === 0 && dy === 0 ? startY : targetY
  const vNeutral = this.spawnMissileByKey('vine beast neutral', vx, vy, vx, vy, {
    ownerType,
    ownerId,
    sourceSkillId: skillId,
    skillLevel: slvl,
  })
  vNeutral.vx = 0
  vNeutral.vy = 0
  vNeutral.alwaysExplode = true
  const vWalk = this.spawnMissileByKey('vine beast walk 1', vx, vy, vx, vy, {
    ownerType,
    ownerId,
    sourceSkillId: skillId,
    skillLevel: slvl,
  })
  vWalk.vx = 0
  vWalk.vy = 0
  vWalk.alwaysExplode = true
  if (skillId === 222) {
    const vTrail = this.spawnMissileByKey('vines trail', vx, vy, vx, vy, {
      ownerType,
      ownerId,
      sourceSkillId: 222,
      skillLevel: slvl,
      maxTicks: 100 + (slvl - 1) * 25,
    })
    vTrail.vx = 0
    vTrail.vy = 0
    vTrail.alwaysExplode = true
  }
  return
}

export function registerBarDruSkillSpawners(map: Map<number, SkillSpawnHandler>): void {
  map.set(140, spawnSkill140)
  registerSkillIds(map, [130, 138, 146, 149, 155], spawnSkills_130_138_146_149_155)
  map.set(154, spawnSkill154)
  registerSkillIds(map, [131, 142], spawnSkills_131_142)
  map.set(137, spawnSkill137)
  map.set(126, spawnSkill126)
  map.set(139, spawnSkill139)
  map.set(132, spawnSkill132)
  map.set(143, spawnSkill143)
  map.set(144, spawnSkill144)
  registerSkillIds(map, [133, 147], spawnSkills_133_147)
  map.set(151, spawnSkill151)
  map.set(152, spawnSkill152)
  map.set(150, spawnSkill150)
  registerSkillIds(map, [225, 240, 245], spawnSkills_225_240_245)
  map.set(229, spawnSkill229)
  map.set(230, spawnSkill230)
  map.set(234, spawnSkill234)
  map.set(235, spawnSkill235)
  map.set(232, spawnSkill232)
  map.set(233, spawnSkill233)
  map.set(238, spawnSkill238)
  map.set(239, spawnSkill239)
  map.set(242, spawnSkill242)
  map.set(248, spawnSkill248)
  map.set(244, spawnSkill244)
  map.set(249, spawnSkill249)
  map.set(349, spawnSkill349)
  map.set(250, spawnSkill250)
  registerSkillIds(map, [222, 231, 241], spawnSkills_222_231_241)
}
