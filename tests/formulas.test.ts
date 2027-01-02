import { describe, it, expect } from 'vitest'
import {
  D2_EXPERIENCE_TABLE_99,
  getExperienceForLevel,
  getNextLevelExperience,
  EXPERIENCE_TABLE_BY_CLASS,
} from '../src/common/progression/experience-113c.ts'

describe('D2_EXPERIENCE_TABLE_99 and Experience.txt Parity (Issue #639)', () => {
  it('contains exact 100 elements (indices 0 to 99)', () => {
    expect(D2_EXPERIENCE_TABLE_99.length).toBe(100)
  })

  it('matches authentic 1.13c progression thresholds across all classes', () => {
    expect(D2_EXPERIENCE_TABLE_99[1]).toBe(0)
    expect(D2_EXPERIENCE_TABLE_99[2]).toBe(500)
    expect(D2_EXPERIENCE_TABLE_99[10]).toBe(57715)
    expect(D2_EXPERIENCE_TABLE_99[17]).toBe(275207)
    expect(D2_EXPERIENCE_TABLE_99[30]).toBe(4663553)
    expect(D2_EXPERIENCE_TABLE_99[90]).toBe(1618470619)
    expect(D2_EXPERIENCE_TABLE_99[99]).toBe(3520485254)
  })

  it('is strictly monotonic increasing from level 1 to 99', () => {
    for (let i = 2; i <= 99; i++) {
      expect(D2_EXPERIENCE_TABLE_99[i]!).toBeGreaterThan(D2_EXPERIENCE_TABLE_99[i - 1]!)
    }
  })

  it('provides getExperienceForLevel and getNextLevelExperience helper parity', () => {
    expect(getExperienceForLevel(1)).toBe(0)
    expect(getExperienceForLevel(2)).toBe(500)
    expect(getExperienceForLevel(17)).toBe(275207)
    expect(getExperienceForLevel(30)).toBe(4663553)
    expect(getExperienceForLevel(90)).toBe(1618470619)
    expect(getExperienceForLevel(99)).toBe(3520485254)

    expect(getNextLevelExperience(1)).toBe(500)
    expect(getNextLevelExperience(16)).toBe(275207)
    expect(getNextLevelExperience(29)).toBe(4663553)
    expect(getNextLevelExperience(89)).toBe(1618470619)
    expect(getNextLevelExperience(98)).toBe(3520485254)
    expect(getNextLevelExperience(99)).toBe(3520485254)

    // Test across specific classes
    const classes = ['amazon', 'sorceress', 'necromancer', 'paladin', 'barbarian', 'druid', 'assassin']
    for (const cls of classes) {
      expect(getExperienceForLevel(30, cls)).toBe(4663553)
      expect(getExperienceForLevel(99, cls)).toBe(3520485254)
      expect(EXPERIENCE_TABLE_BY_CLASS[cls]?.[99]).toBe(3520485254)
    }
  })
})
