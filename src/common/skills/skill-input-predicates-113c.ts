/**
 * Pure 1.13c `Skills.txt` metadata predicates backed by `src/common/data/input-tables-113c.ts`.
 * Shared by `src/client/input/click-rules-113c.ts`, `src/client/world/`, and `src/client/weather/`.
 */

import {
  SKILL_CLT_PRG_FUNC1_113C,
  SKILL_FLAG_ATTACK_NO_MANA_113C,
  SKILL_FLAG_INTERRUPT_113C,
  SKILL_FLAG_PROGRESSIVE_113C,
  SKILL_FLAG_TARGET_ALLY_113C,
  SKILL_FLAG_TARGET_CORPSE_113C,
  SKILL_FLAG_TARGET_ITEM_113C,
  SKILL_FLAG_TARGET_PET_113C,
  SKILL_FLAG_WARP_113C,
  SKILL_INPUT_FLAGS_113C,
  SKILL_RANGE_113C,
  type SkillRange113c,
} from '../data/input-tables-113c.ts'

export type { SkillRange113c }

export function requireSkillId113c(skillId: number, where: string): number {
  if (!Number.isInteger(skillId) || skillId < 0 || skillId >= SKILL_INPUT_FLAGS_113C.length) {
    throw new RangeError(
      `${where}: skill id ${String(skillId)} is not a 1.13c Skills.txt row (0..${String(SKILL_INPUT_FLAGS_113C.length - 1)})`,
    )
  }
  return skillId
}

export function skillFlagWord113c(skillId: number, where: string): number {
  return SKILL_INPUT_FLAGS_113C[requireSkillId113c(skillId, where)]!
}

/** Skills.txt `interrupt` — busy gate 1.13c D2Client 0x6fad9f30 (`byte+7 & 0x80`). */
export function skillHasInterrupt113c(skillId: number): boolean {
  return (skillFlagWord113c(skillId, 'skillHasInterrupt113c') & SKILL_FLAG_INTERRUPT_113C) !== 0
}

/** Skills.txt `TargetItem` — ProcessClick 1.13c D2Client 0x6facb7f0 (`byte+7 & 0x08`). */
export function skillHasTargetItem113c(skillId: number): boolean {
  return (skillFlagWord113c(skillId, 'skillHasTargetItem113c') & SKILL_FLAG_TARGET_ITEM_113C) !== 0
}

/** Skills.txt `TargetCorpse` — ProcessClick dead-monster routing / 0x6fadaea0 (`byte+7 & 0x01`). */
export function skillHasTargetCorpse113c(skillId: number): boolean {
  return (skillFlagWord113c(skillId, 'skillHasTargetCorpse113c') & SKILL_FLAG_TARGET_CORPSE_113C) !== 0
}

/** Skills.txt `TargetPet` — ProcessClick attackable-unit path 1.13c D2Client 0x6facb9af. */
export function skillHasTargetPet113c(skillId: number): boolean {
  return (skillFlagWord113c(skillId, 'skillHasTargetPet113c') & SKILL_FLAG_TARGET_PET_113C) !== 0
}

/** Skills.txt `TargetAlly` — ProcessClick attackable-unit path 1.13c D2Client 0x6facb9af. */
export function skillHasTargetAlly113c(skillId: number): boolean {
  return (skillFlagWord113c(skillId, 'skillHasTargetAlly113c') & SKILL_FLAG_TARGET_ALLY_113C) !== 0
}

/**
 * Skills.txt `warp` — S2C 0x15 reassign 1.13c D2Client 0x6fb57e20 zeroes the weather re-select flag
 * at 0x6fb57efe when the player's used skill has it (`byte+8 & 0x40`): Teleport and Dragon Flight.
 */
export function skillHasWarp113c(skillId: number): boolean {
  return (skillFlagWord113c(skillId, 'skillHasWarp113c') & SKILL_FLAG_WARP_113C) !== 0
}

/** Skills.txt `range` (raw enum read by D2Common #10002, called from ProcessClick 0x6facb7f0). */
export function skillRange113c(skillId: number): SkillRange113c {
  return SKILL_RANGE_113C[requireSkillId113c(skillId, 'skillRange113c')]!
}

/**
 * Whether `skillId` is a Skills.txt row: the S2C 0xA3 handler's checks `skill < 0` (0x6fb5f012) and
 * `skill >= rows` (0x6fb5f01d), which return without an error for packet data.
 */
export function isSkillsTxtRow113c(skillId: number): boolean {
  return Number.isInteger(skillId) && skillId >= 0 && skillId < SKILL_INPUT_FLAGS_113C.length
}

/** Skills.txt `AttackNoMana` — 1.13c D2Client 0x6fac8f90 (`byte+7 & 0x10`, bit 0x1C). */
export function skillHasAttackNoMana113c(skillId: number): boolean {
  if (!isSkillsTxtRow113c(skillId)) return false
  return (SKILL_INPUT_FLAGS_113C[skillId]! & SKILL_FLAG_ATTACK_NO_MANA_113C) !== 0
}

/** Skills.txt `progressive` — S2C 0xA3 handler 1.13c D2Client 0x6fb5f03e (`byte+4 & 0x04`) → 0x6fb52950. */
export function skillIsProgressive113c(skillId: number): boolean {
  return (skillFlagWord113c(skillId, 'skillIsProgressive113c') & SKILL_FLAG_PROGRESSIVE_113C) !== 0
}

/**
 * Skills.txt `cltprgfunc1` (record +0xf6, blank = 0): the client function 0x6fb51b10 dispatches
 * through the table 0x6fb8ea48 for S2C 0xA3. Only Thunder Storm (57) carries fn #84 (0x6fb24350).
 */
export function skillCltPrgFunc1Of113c(skillId: number): number {
  return SKILL_CLT_PRG_FUNC1_113C[requireSkillId113c(skillId, 'skillCltPrgFunc1Of113c')]!
}
