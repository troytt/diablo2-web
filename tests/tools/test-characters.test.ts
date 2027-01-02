import { describe, expect, it } from 'vitest'
import { SKILLS_GetSkillById113c, SKILLS_GetSkillLevel113c } from '../../src/server/common/skills.ts'
import { STATLIST_GetUnitStat113c } from '../../src/server/common/statlist.ts'
import { CLASS_SKILL_BASE_113C, LocalKernelD2gsAdapter113c, LocalLobbyProvider, readD2s } from '../../src/server-host/index.ts'
import { characterBuild, describeBuild } from '../../src/common/items/character-build.ts'
import { CHARACTER_CLASS_NAMES } from '../../src/common/units/classes.ts'
import {
  QUEST_FLAG_REWARD_PENDING_113C,
  TEST_CHARACTERS,
  questWordIndex113c,
  testCharacterSaves,
} from '../../tools/test-characters.ts'

const saves = testCharacterSaves()
const itemCount = (name: string) => {
  const spec = TEST_CHARACTERS[name]!
  return Object.keys(spec.equipped).length + spec.belt.length + spec.inventory.length + spec.stash.length
}

async function enter(name: string): Promise<LocalKernelD2gsAdapter113c> {
  const lobby = new LocalLobbyProvider({ seed: 555 })
  await lobby.importCharacterD2s(saves.get(name)!)
  const adapter = await lobby.enterGame({ charName: name, difficulty: 0 })
  if (!(adapter instanceof LocalKernelD2gsAdapter113c)) {
    throw new Error('Expected in-thread LocalKernelD2gsAdapter113c')
  }
  return adapter
}

describe('test characters', () => {
  it.each([...saves.keys()])('%s round-trips through the save format', (name) => {
    const spec = TEST_CHARACTERS[name]!
    const save = readD2s(saves.get(name)!)
    expect(save).toMatchObject({ name, classId: CHARACTER_CLASS_NAMES.indexOf(spec.class as never), level: spec.level })
    expect(save.attributes).toMatchObject({ gold: spec.gold, goldBank: spec.stashGold })
    expect(save.items).toHaveLength(itemCount(name))
    expect(save.quests[0][questWordIndex113c('a1q5')!]! & QUEST_FLAG_REWARD_PENDING_113C).toBeTruthy()
    expect(save.items.filter((item) => item.quality === 7 && item.identified).every((item) => item.stats.length > 0)).toBe(true)
  })

  it.each([
    ['TestFireSorc', 'fire caster Sorceress'],
    ['TestHammerdin', 'magic caster Paladin'],
    ['TestBowazon', 'ranged Amazon'],
    ['TestFreshBarb', 'melee Barbarian'],
    ['TestWowMage', 'fire caster Sorceress'],
  ])('%s loads in Single Player as a %s with all its gear', async (name, build) => {
    const adapter = await enter(name)
    try {
      const spec = TEST_CHARACTERS[name]!
      const classIndex = CHARACTER_CLASS_NAMES.indexOf(spec.class as never)
      const m = adapter.bridge.m
      const pPlayer = adapter.handle.getPlayerPtr()
      const level = STATLIST_GetUnitStat113c(m, pPlayer, 12, 0)
      const gold = STATLIST_GetUnitStat113c(m, pPlayer, 14, 0)
      const goldBank = STATLIST_GetUnitStat113c(m, pPlayer, 15, 0)
      const baseSkill = CLASS_SKILL_BASE_113C[classIndex]!
      const skillPoints = new Map<number, number>()
      for (let i = 0; i < 30; i++) {
        const id = baseSkill + i
        const pSkill = SKILLS_GetSkillById113c(m, pPlayer, id, -1)
        const pts = pSkill !== 0 ? SKILLS_GetSkillLevel113c(m, pPlayer, pSkill, 0) : 0
        if (pts > 0) skillPoints.set(id, pts)
      }
      const hydrated = readD2s(adapter.exportD2s())
      expect(hydrated.items).toHaveLength(itemCount(name))
      expect(hydrated.items.filter((item) => item.location === 1)).toHaveLength(Object.keys(spec.equipped).length)
      expect(hydrated.items.filter((item) => item.location === 0 && item.storePage === 5)).toHaveLength(spec.stash.length)
      expect([gold, goldBank]).toEqual([spec.gold, spec.stashGold])
      expect(describeBuild(characterBuild({ classIndex, level, strength: spec.attributes.strength, dexterity: spec.attributes.dexterity, skillPoints }))).toBe(build)
    } finally {
      adapter.close()
    }
  })
})
