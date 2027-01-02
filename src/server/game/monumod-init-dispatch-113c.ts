/**
 * Pure 1:1 `D2Game.dll@0x6FD2E550` (`g_apfnMonUModInit`) callback VA dispatcher (`0x6FC41BE0..0x6FC469F0`).
 *
 * Kept in its own helper module so wave batch files (`k2-w3b2-113c.ts`, etc.) preserve their
 * exact 45-export manifest while every `0x6FD2E550` callsite (`0x6FC432B0`, `0x6FC41840`,
 * `k2-w4b5-113c.ts`, `k2-w10b1-113c.ts`) shares one authoritative dispatch table covering all
 * 21 non-zero real-DLL `g_apfnMonUModInit` entries.
 */

import type { Memory113c, SparseMemory113c } from '../mem/sparse-memory.ts'
import { MONUMOD_RollBossOrMinionNameSeed113c } from './k2-items-tc-w1-113c.ts'
import {
  MONUMOD_ApplyBossLevelAndExpBonus_6FC41E80_113c,
  MONUMOD_ApplyExtraFastVelocity_6FC42880_113c,
} from './k2-laneI-0x6fc3-w1-113c.ts'
import { MONUMOD_InitUMod41ScheduleEvent7_6FC469F0_113c } from './k2-laneJ-0x6fc4-w1-113c.ts'
import {
  MONUMOD_ApplyExtraHealthBonus_6FC42FA0_113c,
  MONUMOD_ApplyFanaticOrPossessedStats_6FC42DA0_113c,
  MONUMOD_ApplyGhostlyStats_6FC42D00_113c,
  MONUMOD_ApplyResistanceBonus_6FC41BE0_113c,
  MONUMOD_ApplyStrongToHitAndDamageBonus_6FC42BC0_113c,
} from './k2-w3b2-113c.ts'
import {
  MONUMOD_ApplyChampionBerserkerStats_6FC437C0_113c,
  MONUMOD_ApplyChampionFanaticStats_6FC43810_113c,
  MONUMOD_ApplyChampionGhostlyStats_6FC43850_113c,
  MONUMOD_ApplyColdDamageAndLengthStats_6FC42490_113c,
  MONUMOD_ApplyColdEnchantedStats_6FC42320_113c,
  MONUMOD_ApplyFireEnchantedStats_6FC42740_113c,
  MONUMOD_ApplyLightningEnchantedStats_6FC42600_113c,
  MONUMOD_ApplyPoisonEnchantedStats_6FC421D0_113c,
} from './k2-w4b1-113c.ts'
import {
  MONSTER_AssignAuraEnchantedSkill_6FC44CD0_113c,
  MONSTER_AssignTeleportSkill_6FC441B0_113c,
} from './k2-w10b1-113c.ts'

/**
 * Dispatches any real `D2Game.dll@0x6FD2E550` (`g_apfnMonUModInit`) callback VA
 * (`0x6FC41BE0..0x6FC469F0`) onto `pMonster` with `(nUModId, bBoss)`.
 */
export function MONUMOD_DispatchInitByVa113c(
  m: Memory113c,
  pfn: number,
  pMonster: number,
  nUModId: number,
  bBoss: number,
): void {
  if (pfn === 0) return
  switch (pfn >>> 0) {
    case 0x6fc43020:
      MONUMOD_RollBossOrMinionNameSeed113c(m, pMonster, nUModId, bBoss)
      return
    case 0x6fc42fa0:
      MONUMOD_ApplyExtraHealthBonus_6FC42FA0_113c(m, pMonster, nUModId, bBoss)
      return
    case 0x6fc41e80:
      MONUMOD_ApplyBossLevelAndExpBonus_6FC41E80_113c(m, pMonster, nUModId, bBoss)
      return
    case 0x6fc42bc0:
      MONUMOD_ApplyStrongToHitAndDamageBonus_6FC42BC0_113c(m, pMonster, nUModId, bBoss)
      return
    case 0x6fc42880:
      MONUMOD_ApplyExtraFastVelocity_6FC42880_113c(m, pMonster, nUModId, bBoss)
      return
    case 0x6fc41be0:
      MONUMOD_ApplyResistanceBonus_6FC41BE0_113c(m, pMonster, nUModId, bBoss)
      return
    case 0x6fc42740:
      MONUMOD_ApplyFireEnchantedStats_6FC42740_113c(m, pMonster, nUModId, bBoss)
      return
    case 0x6fc42da0:
      MONUMOD_ApplyFanaticOrPossessedStats_6FC42DA0_113c(m, pMonster, nUModId, bBoss)
      return
    case 0x6fc42600:
      MONUMOD_ApplyLightningEnchantedStats_6FC42600_113c(m, pMonster, nUModId, bBoss)
      return
    case 0x6fc42490:
      MONUMOD_ApplyColdDamageAndLengthStats_6FC42490_113c(m, pMonster, nUModId, bBoss)
      return
    case 0x6fc42320:
      MONUMOD_ApplyColdEnchantedStats_6FC42320_113c(m, pMonster, nUModId, bBoss)
      return
    case 0x6fc421d0:
      MONUMOD_ApplyPoisonEnchantedStats_6FC421D0_113c(m, pMonster, nUModId, bBoss)
      return
    case 0x6fc441b0:
      MONSTER_AssignTeleportSkill_6FC441B0_113c(m as unknown as SparseMemory113c, pMonster, bBoss)
      return
    case 0x6fc44cd0:
      MONSTER_AssignAuraEnchantedSkill_6FC44CD0_113c(
        m as unknown as SparseMemory113c,
        pMonster,
        bBoss,
      )
      return
    case 0x6fc43850:
      MONUMOD_ApplyChampionGhostlyStats_6FC43850_113c(m, pMonster, nUModId, bBoss)
      return
    case 0x6fc43810:
      MONUMOD_ApplyChampionFanaticStats_6FC43810_113c(m, pMonster, nUModId, bBoss)
      return
    case 0x6fc437c0:
      MONUMOD_ApplyChampionBerserkerStats_6FC437C0_113c(m, pMonster, nUModId, bBoss)
      return
    case 0x6fc42d00:
      MONUMOD_ApplyGhostlyStats_6FC42D00_113c(m, pMonster, nUModId, bBoss)
      return
    case 0x6fc469f0:
      MONUMOD_InitUMod41ScheduleEvent7_6FC469F0_113c(m, pMonster, bBoss)
      return
    default:
      return
  }
}
