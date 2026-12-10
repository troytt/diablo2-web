/**
 * `#2084` (`K8b-7`, Act 5 group `A5G4`): regression tests for the kernel fix found while driving
 * `a5g4-a5q5-rite-of-passage` to zero divergence, and for the prerequisite save that cell uses.
 *
 * `0x6FD0CC90` (last step of the `.d2s` loader, `kb/save/d2game-save-load-nextexp-fixup-6fd0cc90-113c.md`):
 * a loaded player gets `nextexp` (stat `0x1e`) = `#10399(class, level)`, stamina refilled to its
 * maximum and out-of-range gold reset. The Ancients reward `0x6FC7BF70` compares its experience
 * against `nextexp - experience` (unsigned) and only levels the player up when `nextexp` is set.
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  STATLIST_GetMaxStaminaFromUnit113c,
  STATLIST_GetUnitBaseStat113c,
  STATLIST_GetUnitStat113c,
  STATLIST_SetUnitStat113c,
} from '../../../src/d2kern-113c/common/statlist.ts'
import { PLAYERSAVE_ApplyLoadedStatFixups_6FD0CC90_113c } from '../../../src/d2kern-113c/game/k2-w6b6-113c.ts'
import { QUESTS_Act5AncientsGrantExperienceReward_6FC7BF70_113c } from '../../../src/d2kern-113c/game/k2-w7b1-113c.ts'
import { DATATBLS_GetStartExpForLevel113c } from '../../../src/d2kern-113c/tables/datatbls-113c.ts'
import {
  getDefault113cItemDataTables,
  readD2sSave113c,
  verifyD2sChecksum,
} from '../../../src/netproto/index.ts'
import { D2gsKernelBridge113c } from '../../../src/server/index.ts'
import { validatePrereqSaveSpecFile } from '../../../tools/oracle/build-prereq-save.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')

const STAT_STATPTS = 0x04
const STAT_NEWSKILLS = 0x05
const STAT_STAMINA = 0x0a
const STAT_MAXSTAMINA = 0x0b
const STAT_LEVEL = 0x0c
const STAT_EXPERIENCE = 0x0d
const STAT_GOLD = 0x0e
const STAT_GOLDBANK = 0x0f
const STAT_NEXTEXP = 0x1e

const SORCERESS = 1
/** Initial experience stored in `k8b-a5-ancients-rite.d2s` (inherited from `sorceress-l40-elemental.d2s`). */
const SAVE_L40_EXPERIENCE = 18_000_000
/** Experience on frame 8883 of `a5g4-a5q5-rite-of-passage` right before the third Ancient dies (after L118 kills). */
const L40_EXPERIENCE = 18_123_754
const ANCIENTS_NORMAL_REWARD = 0x155cc0

function joinLoadedSorceress(stats: Readonly<Record<number, number>>): {
  bridge: D2gsKernelBridge113c
  pPlayer: number
} {
  const bridge = new D2gsKernelBridge113c({ areaId: 109, initSeed: 12345, initialPlayerStats: stats })
  const conn = bridge.connectD2gsAdapter({ defaultCharName: 'Oracle', defaultCharClass: SORCERESS })
  for (let i = 0; i < 4; i++) bridge.stepFrame()
  bridge.drainUncompressedS2CPackets()
  return { bridge, pPlayer: conn.handle.getPlayerPtr() >>> 0 }
}

describe('[#2084] K8b-7 Act 5 A5G4 kernel parity regressions', () => {
  it('0x6FD0CC90: a loaded player has nextexp = threshold(class, level) after the join', () => {
    const { bridge, pPlayer } = joinLoadedSorceress({
      [STAT_LEVEL]: 40,
      [STAT_EXPERIENCE]: L40_EXPERIENCE,
    })
    const { m } = bridge
    const endOfLevel40 = DATATBLS_GetStartExpForLevel113c(m, SORCERESS, 40) >>> 0
    expect(endOfLevel40).toBeGreaterThan(L40_EXPERIENCE)
    expect(STATLIST_GetUnitBaseStat113c(m, pPlayer, STAT_NEXTEXP, 0) >>> 0).toBe(endOfLevel40)
  })

  it('0x6FD0CC90: a character without save stats gets the level 1 threshold', () => {
    const { bridge, pPlayer } = joinLoadedSorceress({})
    const { m } = bridge
    expect(STATLIST_GetUnitBaseStat113c(m, pPlayer, STAT_LEVEL, 0) | 0).toBe(1)
    expect(STATLIST_GetUnitBaseStat113c(m, pPlayer, STAT_NEXTEXP, 0) >>> 0).toBe(
      DATATBLS_GetStartExpForLevel113c(m, SORCERESS, 1) >>> 0,
    )
  })

  it('0x6FD0CC90: stamina is refilled to its maximum and out-of-range gold is reset', () => {
    const { bridge, pPlayer } = joinLoadedSorceress({
      [STAT_LEVEL]: 40,
      [STAT_EXPERIENCE]: L40_EXPERIENCE,
      [STAT_STAMINA]: 5 << 8,
      [STAT_MAXSTAMINA]: 213 << 8,
      [STAT_GOLD]: 400_001, // inventory limit is level * 10,000
      [STAT_GOLDBANK]: 2_500_001, // stash limit is 2,500,000
    })
    const { m } = bridge
    const maxStamina = STATLIST_GetMaxStaminaFromUnit113c(m, pPlayer) | 0
    expect(maxStamina).toBe(213 << 8)
    expect(STATLIST_GetUnitStat113c(m, pPlayer, STAT_STAMINA, 0) | 0).toBe(maxStamina)
    expect(STATLIST_GetUnitStat113c(m, pPlayer, STAT_GOLD, 0) | 0).toBe(0)
    expect(STATLIST_GetUnitStat113c(m, pPlayer, STAT_GOLDBANK, 0) | 0).toBe(0)
  })

  it('0x6FD0CC90: negative gold in inventory or stash is reset to 0', () => {
    const { bridge, pPlayer } = joinLoadedSorceress({
      [STAT_LEVEL]: 40,
      [STAT_EXPERIENCE]: L40_EXPERIENCE,
      [STAT_GOLD]: -1,
      [STAT_GOLDBANK]: -1,
    })
    const { m } = bridge
    expect(STATLIST_GetUnitStat113c(m, pPlayer, STAT_GOLD, 0) | 0).toBe(0)
    expect(STATLIST_GetUnitStat113c(m, pPlayer, STAT_GOLDBANK, 0) | 0).toBe(0)
  })

  it('0x6FD0CC90: gold exactly at the limits is kept', () => {
    const { bridge, pPlayer } = joinLoadedSorceress({
      [STAT_LEVEL]: 40,
      [STAT_EXPERIENCE]: L40_EXPERIENCE,
      [STAT_GOLD]: 400_000,
      [STAT_GOLDBANK]: 2_500_000,
    })
    const { m } = bridge
    expect(STATLIST_GetUnitStat113c(m, pPlayer, STAT_GOLD, 0) | 0).toBe(400_000)
    expect(STATLIST_GetUnitStat113c(m, pPlayer, STAT_GOLDBANK, 0) | 0).toBe(2_500_000)
  })

  it('0x6FC7BF70: the Ancients reward levels a loaded level 40 player up to 41', () => {
    const { bridge, pPlayer } = joinLoadedSorceress({
      [STAT_LEVEL]: 40,
      [STAT_EXPERIENCE]: L40_EXPERIENCE,
      [STAT_STATPTS]: 0,
      [STAT_NEWSKILLS]: 0,
    })
    const { m, pGame } = bridge
    const endOfLevel40 = DATATBLS_GetStartExpForLevel113c(m, SORCERESS, 40) >>> 0
    const endOfLevel41 = DATATBLS_GetStartExpForLevel113c(m, SORCERESS, 41) >>> 0
    // The reward is capped to the size of level 41 and first fills the rest of level 40.
    const reward = Math.min(ANCIENTS_NORMAL_REWARD, endOfLevel41 - endOfLevel40)
    const restOfLevel40 = endOfLevel40 - L40_EXPERIENCE
    expect(reward).toBeGreaterThanOrEqual(restOfLevel40)

    QUESTS_Act5AncientsGrantExperienceReward_6FC7BF70_113c(m, pPlayer, pGame)

    expect(STATLIST_GetUnitBaseStat113c(m, pPlayer, STAT_LEVEL, 0) | 0).toBe(41)
    expect(STATLIST_GetUnitBaseStat113c(m, pPlayer, STAT_EXPERIENCE, 0) >>> 0).toBe(
      endOfLevel40 + (reward - restOfLevel40),
    )
    expect(STATLIST_GetUnitBaseStat113c(m, pPlayer, STAT_NEXTEXP, 0) >>> 0).toBe(endOfLevel41)
    expect(STATLIST_GetUnitBaseStat113c(m, pPlayer, STAT_STATPTS, 0) | 0).toBe(5)
    expect(STATLIST_GetUnitBaseStat113c(m, pPlayer, STAT_NEWSKILLS, 0) | 0).toBe(1)
  })

  it('0x6FC7C01E: with nextexp unset the unsigned remainder swallows the reward (no level-up)', () => {
    const { bridge, pPlayer } = joinLoadedSorceress({
      [STAT_LEVEL]: 40,
      [STAT_EXPERIENCE]: L40_EXPERIENCE,
    })
    const { m, pGame } = bridge
    STATLIST_SetUnitStat113c(m, pPlayer, STAT_NEXTEXP, 0, 0)

    QUESTS_Act5AncientsGrantExperienceReward_6FC7BF70_113c(m, pPlayer, pGame)
    expect(STATLIST_GetUnitBaseStat113c(m, pPlayer, STAT_LEVEL, 0) | 0).toBe(40)

    // Re-running the loader fix-up restores the threshold.
    PLAYERSAVE_ApplyLoadedStatFixups_6FD0CC90_113c(m, pPlayer)
    expect(STATLIST_GetUnitBaseStat113c(m, pPlayer, STAT_NEXTEXP, 0) >>> 0).toBe(
      DATATBLS_GetStartExpForLevel113c(m, SORCERESS, 40) >>> 0,
    )
  })
})

describe('[#2084] K8b-7 prerequisite save k8b-a5-ancients-rite.d2s', () => {
  const specPath = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k8/k8b7-prereq-specs.json')
  const savePath = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k8/k8b-a5-ancients-rite.d2s')

  it('spec: same quest and waypoint state as k8b-a5-wp-ancients.d2s plus Static Field and rejuvenation potions', () => {
    expect(existsSync(specPath)).toBe(true)
    const specs = validatePrereqSaveSpecFile(JSON.parse(readFileSync(specPath, 'utf8')))
    expect(specs).toHaveLength(1)
    const spec = specs[0]!
    expect(spec.outPath).toBe('tests/fixtures/oracle/saves/k8/k8b-a5-ancients-rite.d2s')
    expect(spec.baseSave).toBe('tests/fixtures/oracle/saves/sorceress-l40-elemental.d2s')
    expect(spec.charClass).toBe(SORCERESS)
    expect(spec.difficulty).toBe(0)
    expect(spec.act).toBe(4)
    expect(spec.unlockWaypointAreaIds).toEqual([1, 40, 75, 103, 109, 111, 112, 113, 115, 117, 118])
    expect(spec.questWords).toEqual({ 6: 1, 7: 1, 14: 1, 15: 1, 22: 1, 23: 1, 26: 1, 28: 1, 37: 1, 39: 0 })
    expect(spec.skills).toEqual([[42, 4]])
    expect((spec.items ?? []).map((it) => it.code)).toEqual(new Array<string>(30).fill('rvl'))
  })

  it('save: game-written, level 40, Static Field level 4, no skill points left, 30 full rejuvenation potions', () => {
    expect(existsSync(savePath)).toBe(true)
    const bytes = new Uint8Array(readFileSync(savePath))
    expect(verifyD2sChecksum(bytes)).toBe(true)
    const save = readD2sSave113c(bytes, getDefault113cItemDataTables())
    expect(save.classId).toBe(SORCERESS)
    expect(save.level).toBe(40)
    expect(save.difficulty).toBe(0)
    expect(save.act).toBe(4)
    expect(save.timestamp).not.toBe(0)
    expect(save.attributes.experience).toBe(SAVE_L40_EXPERIENCE)
    expect(save.attributes.skillPts).toBe(0)
    // Sorceress skill ids start at 36, so Static Field (42) is entry 6 of the `if` section.
    expect(save.skills[42 - 36]).toBe(4)
    const rejuvs = save.items.filter((it) => it.code.trim() === 'rvl')
    expect(rejuvs).toHaveLength(30)
  })
})
