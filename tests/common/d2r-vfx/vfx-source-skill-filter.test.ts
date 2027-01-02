import { describe, expect, it } from 'vitest'
import {
  isD2rVfxBindingActive,
  type D2rVfxCatalogEntry,
  type D2rVfxEntityBinding,
} from '../../../src/common/d2r-vfx/vfx-manifest.ts'

const T = { position: [0, 0, 0], orientation: [0, 0, 0, 1], scale: [1, 1, 1] } as const

function binding(effectId: string, sourceSkill?: string): D2rVfxEntityBinding {
  return { effectId, hardKillOnDestroy: false, transform: T, ...(sourceSkill !== undefined ? { sourceSkill } : {}) }
}

function active(entry: D2rVfxCatalogEntry, skill: string | undefined): string[] {
  return entry.entities.filter((b) => isD2rVfxBindingActive(entry, b, skill)).map((b) => b.effectId)
}

describe('D2R UnitSourceSkillFilterComponent binding selection', () => {
  // data/hd/missiles/ground_fire_medium.json: default + per-skill variants on the same missile.
  const groundFire: D2rVfxCatalogEntry = {
    pack: 'sor',
    entities: [
      binding('ground_fire_medium', ''),
      binding('ground_fire_firewall', 'fire wall'),
      binding('meteor_fire', 'meteor'),
      binding('ground_fire_firewall', 'blaze'),
    ],
  }

  it('spawns exactly one variant per source skill instead of stacking every variant', () => {
    expect(active(groundFire, 'fire wall')).toEqual(['ground_fire_firewall'])
    expect(active(groundFire, 'meteor')).toEqual(['meteor_fire'])
    expect(active(groundFire, 'blaze')).toEqual(['ground_fire_firewall'])
  })

  it('falls back to the default variant for unlisted or unknown source skills', () => {
    expect(active(groundFire, 'hydra')).toEqual(['ground_fire_medium'])
    expect(active(groundFire, undefined)).toEqual(['ground_fire_medium'])
  })

  // data/hd/missiles/lightning_strike.json: 'Lightning' / 'Chain Lightning' bind an empty effect.
  const lightningHit: D2rVfxCatalogEntry = {
    pack: 'sor',
    entities: [binding('lightningstrike', ''), binding('lightning_baaltaunt', 'baal taunt')],
    suppressedSkills: ['lightning', 'chain lightning'],
  }

  it('spawns nothing for source skills that D2R binds to an empty effect', () => {
    expect(active(lightningHit, 'lightning')).toEqual([])
    expect(active(lightningHit, 'chain lightning')).toEqual([])
    expect(active(lightningHit, 'baal taunt')).toEqual(['lightning_baaltaunt'])
    expect(active(lightningHit, undefined)).toEqual(['lightningstrike'])
  })

  it('always spawns unfiltered entities', () => {
    const entry: D2rVfxCatalogEntry = { pack: 'sor', entities: [binding('always'), binding('dflt', '')] }
    expect(active(entry, 'fire wall')).toEqual(['always', 'dflt'])
  })
})
