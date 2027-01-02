/**
 * Missile Frame Stepping, Impact Triggers, and 25Hz Discrete Simulation Ticks (`src/client/world/world-missile-stepper.ts`).
 *
 * Thin facade barrel re-exporting the decomposed simulation modules under `./sim/`.
 */

export { rollPoisonCloudPuffTargets113c } from './nec-poison-bone-113c.ts'
export { expireCastStatesImpl, stepUnitOverlays0x6FB1C130 } from './sim/expire-states.ts'
export {
  MonsterSpatialGrid,
  collectMissileStepCollisionCandidates,
  collectMissileStepCollisionCandidatesInto,
  evaluateMissileUnitHit113c,
  isFriendlyOrNonHostileMonsterImpl,
  syncPlayerTownModesImpl,
} from './sim/missile-collision.ts'
export { NEXT_DELAY_STATE_ID_113C, SANCTUARY_AURA_113C, isMonsterUndead113c } from './sim/missile-helpers.ts'
export { triggerMissileImpactImpl } from './sim/missile-impact.ts'
export {
  collectNovaRingOffsets0x6FB525C0,
  retargetHomingMissile0x6FB61270,
  scatterLobMissiles0x6FB527B0,
  spawnLobbedMissile0x6FB69A80,
} from './sim/missile-patterns.ts'
export { stepMissileUnitImpl } from './sim/missile-stepper.ts'
export { stepDiscreteSimulationTickImpl, tickWorldImpl } from './sim/world-tick.ts'
export { isAlliedCombatMonster113c } from './skill-targeting-113c.ts'
