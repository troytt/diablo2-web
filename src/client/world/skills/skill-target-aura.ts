/**
 * Melee/Enchant target resolution, Paladin aura state sync, and Martial Arts release tier spawning.
 */
import { STATE_OVERLAYS } from '../../../common/data/overlays-meta.ts'
import {
  type D2SeedStrc,
  SEED_InitLowSeed,
  SEED_RollLimitedRandomNumber,
  SEED_RollRandomNumber,
} from '../../../common/rng/d2-rng.ts'
import { missileTxtVelocity113c } from '../../../common/skills/cltdo25-ring-113c.ts'
import { getMissileTxtData } from '../../../common/skills/missiles-data.ts'
import { getSkillClientRow113c } from '../../../common/skills/skill-client-113c.ts'
import { type ClientUnit, isUnitTargetableCleared113c } from '../client-unit.ts'
import {
  checkStationarySpawnRange0x6FB51540,
  computeCltDo09DiskScatter0x6FAF1100,
  isAlliedCombatMonster113c,
  MARTIAL_RING64_DX_113C,
  MARTIAL_RING64_DY_113C,
  resolveExplicitTargetUnit0x6FB55F70,
} from '../skill-targeting-113c.ts'
import { playStateCastOverlay113c } from '../state-cast-overlay-113c.ts'
import {
  addPredictedTimedState113c,
  DEFAULT_PREDICTED_BUFF_TICKS_113C,
  ENCHANT_STATE_ID_113C,
  isPredictedState113c,
  isServerAuthoritativeWorld113c,
  removeUnitStateAndStats113c,
} from '../state-ids-113c.ts'
import {
  ALL_PALADIN_AURA_STATES,
  type ClientWorldInternal,
  PALADIN_AURA_SKILL_STATES,
} from '../world-skill-state-tables.ts'
import { spawnCltDo25Ring113c } from './missile-factory.ts'

/**
 * 1.13c melee target resolution (`Skills.txt` `#14`, `#24`, `#139`, `#144`, Issue #1222):
 * Prefers the caster's explicit `targetUnit` if it is a living hostile monster, and otherwise searches
 * near `(targetX, targetY)` excluding the caster (`m.id === caster.id`) and all friendly/allied monsters
 * (`world.isFriendlyOrNonHostileMonster(m)`). Never measures distance from `caster.x/y` (which would pick
 * the caster itself at `d = 0` or an adjacent ally).
 */
export function findHostileMeleeTargetMonster113c(
  world: ClientWorldInternal,
  caster: ClientUnit,
  targetX: number,
  targetY: number,
  maxDist = 4,
): ClientUnit | undefined {
  if (caster.targetUnit !== undefined) {
    const explicit =
      world.getUnit(caster.targetUnit.unitType, caster.targetUnit.id) ??
      (caster.targetUnit.unitType === 'monster' || (caster.targetUnit.unitType as unknown) === 1
        ? world._monsters.get(caster.targetUnit.id)
        : undefined)
    if (
      explicit &&
      explicit.unitType === 'monster' &&
      !explicit.dead &&
      explicit.id !== caster.id &&
      !world.isFriendlyOrNonHostileMonster(explicit) &&
      !isUnitTargetableCleared113c(
        explicit,
        world.npcMotion?.getUnit(explicit.id)?.dwFlags,
      ) &&
      Math.hypot(explicit.x - targetX, explicit.y - targetY) <= Math.max(maxDist, 12)
    ) {
      return explicit
    }
  }
  let bestTarget: ClientUnit | undefined
  let bestDist = maxDist
  for (const m of world._monsters.values()) {
    if (
      m.dead ||
      m.id === caster.id ||
      world.isFriendlyOrNonHostileMonster(m) ||
      isUnitTargetableCleared113c(m, world.npcMotion?.getUnit(m.id)?.dwFlags)
    ) {
      continue
    }
    const d = Math.hypot(m.x - targetX, m.y - targetY)
    if (d <= bestDist) {
      bestDist = d
      bestTarget = m
    }
  }
  return bestTarget
}

export function resolveEnchantTargetUnit113c(
  world: ClientWorldInternal,
  caster: ClientUnit,
  targetX: number,
  targetY: number,
): ClientUnit {
  const isAlliedEnchantCandidate = (u: ClientUnit): boolean => {
    if (u.dead) return false
    if (u.unitType === 'player') return true
    if (u.unitType === 'monster' && !u.isNpc) {
      return (
        isAlliedCombatMonster113c(world, u) ||
        (world._merc !== null && u.id === world._merc.mercId) ||
        world._pets.has(u.id) ||
        u.ownerType === 'player'
      )
    }
    return false
  }
  if (caster.targetUnit !== undefined) {
    const explicit = world.getUnit(caster.targetUnit.unitType, caster.targetUnit.id)
    if (explicit && isAlliedEnchantCandidate(explicit)) {
      return explicit
    }
  }
  let bestTarget: ClientUnit = caster
  let bestDist = 6.0
  const distToCaster = Math.hypot(caster.x - targetX, caster.y - targetY)
  for (const u of world._units.values()) {
    if (u === caster || !isAlliedEnchantCandidate(u)) continue
    const d = Math.hypot(u.x - targetX, u.y - targetY)
    if (d <= bestDist && (d < distToCaster || distToCaster > 1e-3)) {
      bestDist = d
      bestTarget = u
    }
  }
  return bestTarget
}

export function applyEnchantStateToTarget113c(
  world: ClientWorldInternal,
  targetUnit: ClientUnit,
  spawnOverlay: boolean,
): void {
  if (isServerAuthoritativeWorld113c(world)) return
  const wasAlreadySet = targetUnit.states.has(ENCHANT_STATE_ID_113C)
  const isSelf =
    targetUnit.unitType === 'player' &&
    world.selfId !== 0 &&
    targetUnit.id === world.selfId
  addPredictedTimedState113c(
    targetUnit,
    ENCHANT_STATE_ID_113C,
    world.frameCount + DEFAULT_PREDICTED_BUFF_TICKS_113C,
    isSelf ? world._self : undefined,
  )
  if (spawnOverlay && !wasAlreadySet) {
    playStateCastOverlay113c(world, targetUnit, ENCHANT_STATE_ID_113C)
  }
}

function removeSinglePaladinAuraStateAndOverlay(
  unit: ClientUnit | undefined,
  stateId: number,
  selfMirror: ClientWorldInternal['_self'] | undefined,
): void {
  removeUnitStateAndStats113c(unit, stateId, selfMirror)
  if (!unit) return
  const ovs = STATE_OVERLAYS[stateId]
  if (!ovs) return
  const arr = Array.isArray(ovs) ? ovs : [ovs]
  const auraOverlayTokens = new Set(arr.map((t) => String(t).toLowerCase()))
  if (auraOverlayTokens.size > 0) {
    unit.overlays = unit.overlays.filter((o) => !auraOverlayTokens.has(o.token.toLowerCase()))
  }
}

export function removePaladinAuraStatesAndOverlaysImpl(this: ClientWorldInternal, unit?: ClientUnit, isSelf = false): void {
  const selfMirror = isSelf ? this._self : undefined
  for (const s of ALL_PALADIN_AURA_STATES) {
    // Never wipe server-authoritative ally/merc/item aura states; only clear locally predicted aura states.
    if (unit && (!unit.states.has(s) || !isPredictedState113c(unit, s))) continue
    if (!unit && (!isSelf || this._predictedSelfAuraState !== s)) continue
    removeSinglePaladinAuraStateAndOverlay(unit, s, selfMirror)
    if (isSelf && this._predictedSelfAuraState === s) {
      this._predictedSelfAuraState = null
    }
  }
}

export function syncSelfRightHandAuraStateImpl(this: ClientWorldInternal, skillId: number): void {
  const resolvedSelfId = this.selfId || (this.getUnit('player', 1) ? 1 : 0)
  const selfUnit = resolvedSelfId !== 0 ? this.getUnit('player', resolvedSelfId) : undefined
  const prevPredicted = (this._predictedSelfAuraState as number | null | undefined) ?? null
  if (isServerAuthoritativeWorld113c(this)) {
    if (prevPredicted !== null && (!selfUnit || isPredictedState113c(selfUnit, prevPredicted))) {
      removeSinglePaladinAuraStateAndOverlay(selfUnit, prevPredicted, this._self)
    }
    this._predictedSelfAuraState = null
    return
  }
  const nextAuraState = PALADIN_AURA_SKILL_STATES[skillId]
  if (prevPredicted !== null && prevPredicted !== nextAuraState) {
    if (!selfUnit || isPredictedState113c(selfUnit, prevPredicted)) {
      removeSinglePaladinAuraStateAndOverlay(selfUnit, prevPredicted, this._self)
    }
    this._predictedSelfAuraState = null
  }
  if (nextAuraState !== undefined) {
    const untilTick = this.frameCount + DEFAULT_PREDICTED_BUFF_TICKS_113C
    if (selfUnit) {
      const wasServerOwned = selfUnit.states.has(nextAuraState) && !isPredictedState113c(selfUnit, nextAuraState)
      if (!wasServerOwned) {
        addPredictedTimedState113c(selfUnit, nextAuraState, untilTick, this._self)
        this._predictedSelfAuraState = nextAuraState
      }
      if (skillId === 100) this.attachUnitOverlay(selfUnit, 'cast_resistfire', false)
      if (skillId === 105) this.attachUnitOverlay(selfUnit, 'cast_resistcold', false)
      if (skillId === 110) this.attachUnitOverlay(selfUnit, 'cast_resistlight', false)
      if (skillId === 125) this.attachUnitOverlay(selfUnit, 'cast_resistall', false)
    } else if (!this._self.states.has(nextAuraState)) {
      this._self.states.add(nextAuraState)
      this._predictedSelfAuraState = nextAuraState
    }
  }
}

export function spawnMartialArtsReleaseTierImpl(
  this: ClientWorldInternal,
  unit: ClientUnit,
  cSkill: number,
  tier: number,
  targetX: number,
  targetY: number,
  explicitTarget?: ClientUnit | null,
  skillLevel = 1,
): boolean {
  const slvl = Math.max(0, skillLevel)
  const target =
    explicitTarget === null
      ? undefined
      : (explicitTarget ?? resolveExplicitTargetUnit0x6FB55F70(this, unit))
  const cx = target ? target.x : targetX
  const cy = target ? target.y : targetY
  const own = { ownerType: unit.unitType, ownerId: unit.id, sourceSkillId: cSkill, skillLevel: slvl }
  const ownStationary = { ...own, missileCreateFlags: 1 }

  if (cSkill === 259) {
    const row = getSkillClientRow113c(259)
    if (tier === 2 && row && row.cltMissileB !== '') {
      for (const pt of computeCltDo09DiskScatter0x6FAF1100(this, cx, cy, row.params[0] ?? 4, unit.x, unit.y)) {
        const m = this.spawnMissileByKey(row.cltMissileB, pt.x, pt.y, pt.x, pt.y, ownStationary)
        m.vx = 0
        m.vy = 0
      }
      return true
    }
    if (tier === 3 && row && row.cltMissileC !== '') {
      for (const pt of computeCltDo09DiskScatter0x6FAF1100(this, cx, cy, row.params[1] ?? 4, unit.x, unit.y)) {
        const m = this.spawnMissileByKey(row.cltMissileC, pt.x, pt.y, pt.x, pt.y, ownStationary)
        m.vx = 0
        m.vy = 0
      }
      return true
    }
    return false
  } else if (cSkill === 269) {
    if (tier === 2) {
      // CltDo10 (0x6FAF07C0): strictly requires explicit target unit (#10392, returns false if NULL).
      if (!target) return false
      const cotNova = getMissileTxtData('clawsofthundernova')
      spawnCltDo25Ring113c(this, cotNova.name, target.x, target.y, missileTxtVelocity113c(cotNova, slvl), own)
      return true
    }
    if (tier === 3) {
      // CltDo11 (0x6FAF1690 -> 0x6FAF1000): strictly requires explicit target unit (#10392, returns false if NULL),
      // seeds from unit.initSeed, loops i=0..60 step 4 on 64-entry radius-30 table, pInitFunc=0x6FAF0130, #10637(1).
      if (!target) return false
      const localSeed: D2SeedStrc = { lo: 0, hi: 666 }
      SEED_InitLowSeed(localSeed, (unit.initSeed ?? unit.seed.lo) >>> 0)
      for (let i = 0; i < 64; i += 4) {
        const tx = target.x + MARTIAL_RING64_DX_113C[i]!
        const ty = target.y + MARTIAL_RING64_DY_113C[i]!
        const boltSeed = SEED_RollRandomNumber(localSeed) >>> 0
        const bolt = this.spawnMissileByKey('clawsofthunderbolt', target.x, target.y, tx, ty, {
          ...own,
          chargedBoltSeed: boltSeed,
        })
        bolt.cltCountdown = 1
      }
      return true
    }
    return false
  } else if (cSkill === 274) {
    const row = getSkillClientRow113c(274)
    if (tier === 2 && row && row.cltMissileB !== '') {
      for (const pt of computeCltDo09DiskScatter0x6FAF1100(this, cx, cy, row.params[0] ?? 6, unit.x, unit.y)) {
        const m = this.spawnMissileByKey(row.cltMissileB, pt.x, pt.y, pt.x, pt.y, ownStationary)
        m.vx = 0
        m.vy = 0
      }
      return true
    }
    if (tier === 3 && row && row.cltMissileC !== '') {
      for (const pt of computeCltDo09DiskScatter0x6FAF1100(this, cx, cy, row.params[1] ?? 3, unit.x, unit.y)) {
        const m = this.spawnMissileByKey(row.cltMissileC, pt.x, pt.y, pt.x, pt.y, ownStationary)
        m.vx = 0
        m.vy = 0
      }
      return true
    }
    return false
  } else if (cSkill === 280) {
    const row = getSkillClientRow113c(280)
    if (tier === 1) {
      // CltDo14 (0x6FAF0880 -> 0x6FB51540): enforces x != 0 && y != 0 && distSq(caster, target) <= 10000
      // before creating stationary (dwFlags = 1) cltmissilea ('royalstrikemeteorcenter' #564) with nSkillLevel = slvl;
      // returns 1 unconditionally even when 0x6FB51540 drops the spawn (0x6FAF08F6).
      if (!row || row.cltMissileA === '') return false
      if (checkStationarySpawnRange0x6FB51540(unit, cx, cy)) {
        const m = this.spawnMissileByKey(row.cltMissileA, cx, cy, cx, cy, ownStationary)
        m.vx = 0
        m.vy = 0
      }
      return true
    } else if (tier === 2) {
      // CltDo83 (0x6FAF15A0 -> 0x6FAF0F00): strictly requires explicit target unit, seeds from unit.initSeed,
      // loops i=0..60 step 10 (7 bolts) on 64-entry radius-30 table, pInitFunc=0x6FAF0200 sinuous path, #10637(7).
      if (!target) return false
      const localSeed: D2SeedStrc = { lo: 0, hi: 666 }
      SEED_InitLowSeed(localSeed, (unit.initSeed ?? unit.seed.lo) >>> 0)
      for (let i = 0; i < 64; i += 10) {
        const tx = target.x + MARTIAL_RING64_DX_113C[i]!
        const ty = target.y + MARTIAL_RING64_DY_113C[i]!
        const sinSeed = SEED_RollRandomNumber(localSeed) >>> 0
        const bolt = this.spawnMissileByKey('royalstrikechainlightning', target.x, target.y, tx, ty, {
          ...own,
          sinuousSeed: sinSeed,
        })
        bolt.cltCountdown = 7
      }
      return true
    } else if (tier === 3) {
      // CltDo15 (0x6FAF14F0 -> 0x6FAF0DF0): seeds localSeed from targetX (#10614), 16 'royalstrikechaosice',
      // dx/dy = RAND(40)-20 (dx=20 if both 0), #10637 = RAND32(localSeed), #10019 = (u16(dy)<<16)|u16(dx).
      const localSeed: D2SeedStrc = { lo: 0, hi: 666 }
      SEED_InitLowSeed(localSeed, Math.floor(cx) >>> 0)
      for (let i = 0; i < 16; i++) {
        let bdx = SEED_RollLimitedRandomNumber(localSeed, 40) - 20
        const bdy = SEED_RollLimitedRandomNumber(localSeed, 40) - 20
        if (bdx === 0 && bdy === 0) bdx = 20
        const bolt = this.spawnMissileByKey('royalstrikechaosice', cx, cy, cx + bdx, cy + bdy, own)
        bolt.cltCountdown = SEED_RollRandomNumber(localSeed) >>> 0
        bolt.cltCountdownY = ((bdy & 0xffff) << 16) | (bdx & 0xffff)
      }
      return true
    }
    return false
  }
  return false
}
