/**
 * Facade re-exporting client-side skill missiles, overlays, cast spawners, and audio dispatchers
 * from decomposed modules under `./skills/`.
 */

export {
  CLT_DO54_INFERNO_113C,
  spawnCltDo24InfernoTick0x6FB24930,
  spawnCltDo54InfernoTick113c,
  spawnCltDo56DiabLightTick113c,
  spawnCltDo71ImpInfernoTick113c,
  spawnCltDo77MonInfernoSentryTick0x6FB75BA0,
  spawnMonsterModeMissileImpl,
  stepBladeFuryDo0x6FAF13A0,
  stepStrafeDo0x6FAC5820,
  tickSpiderLayTrail0x6FB078F0,
} from './skills/channeled-skills.ts'
export {
  MAX_CLIENT_MISSILES_SOFT_CAP,
  attachServerOverlayImpl,
  attachUnitOverlayImpl,
  isCrossbowEquippedImpl,
  resolveCastActionFrameDelayMsImpl,
  resolveRangedAttackMissileKey113c,
  spawnCltDo25Ring113c,
  spawnMissileByKeyImpl,
} from './skills/missile-factory.ts'
export {
  ANDARIAL_SPRAY_FAN_OFFSETS_113C,
  CLT_ST47_CATAPULT_BALL_113C,
  CLT_ST49_VINE_OCTANT_OFFSETS_113C,
  advanceQueenDeathSequenceTick0x6FB07860,
  computeCltDo60DesertTurretShots113c,
  spawnCltDo48AndrialSprayStep0x6FB073A0,
  spawnHellMeteorCltSt44_113c,
  stepCltDo59DiabRun0x6FB06790,
  stepCltDo64QueenDeath0x6FB07860,
} from './skills/monster-skills.ts'
export {
  LEAP_SETUP_TABLE_113C,
  computeLeapTrajectoryParams113c,
  computeWhirlwindPath0x6FB77370,
  queueMeleeAttackFallback0x6FB53040,
  resolveChargeStat67_113c,
  resolveWhirlwindStepSpeed113c,
  stepAlongSubTileSegment113c,
  syncUnitPosToPath113c,
} from './skills/movement-path-helpers.ts'
export {
  forceStopLeap0x6FB77290,
  initLeapPath0x6FB75F20,
  initLeapTrajectory0x6FB765B0,
  runCltDo43Leap0x6FB76ED0,
  runCltDo44LeapAttack0x6FB76D00,
  runCltDo45Whirlwind0x6FB764B0,
  stepAndLandLeap0x6FB76AA0,
} from './skills/movement-skills.ts'
export { applySkillCastToUnitImpl } from './skills/skill-cast-apply.ts'
export { cltStSucceeds113c } from './skills/skill-clt-st.ts'
export {
  STATE_UDEAD_113C,
  clearUnitSkSrvDoFuncFlag0x40_113c,
  computeSrvDo039ScatterPoints113c,
  hasUdeadState113c,
  hasUnitSkSrvDoFuncFlag0x40_113c,
  isValidReviveCorpse0x6FB784A0,
  refreshChannelCltSt15Or8_113c,
  setUnitSkSrvDoFuncFlag0x40_113c,
  updateUnitDwFlags113c,
} from './skills/skill-helpers.ts'
export { spawnMissilesForSkillImpl } from './skills/skill-spawn-registry.ts'
export {
  findHostileMeleeTargetMonster113c,
  removePaladinAuraStatesAndOverlaysImpl,
  resolveEnchantTargetUnit113c,
  spawnMartialArtsReleaseTierImpl,
  syncSelfRightHandAuraStateImpl,
} from './skills/skill-target-aura.ts'
export {
  advanceCltDo16JabSeqEvents0x6FAC4F40,
  emitMissileImpactSoundImpl,
  emitMissileSpawnSoundImpl,
  emitMonsterModeSoundImpl,
  emitSkillCastSoundImpl,
  emitSkillKeyframeSoundImpl,
  emitUnitDeathSoundImpl,
  pushSoundRequestImpl,
  resolveWeaponClassSwingSoundId113c,
  tickUnitFootsteps25Hz113cImpl,
  tryEmitMonsterNeutralSound113cImpl,
} from './skills/world-sound-emitter.ts'
