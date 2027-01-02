import { describe, expect, it } from 'vitest'
import {
  normalizeD2rVfxKey,
  validateD2rVfxCatalogManifest,
  validateD2rVfxPackManifest,
} from '../../../src/common/d2r-vfx/vfx-manifest.ts'

const IDENTITY_TRANSFORM = {
  position: [0, 0, 0],
  orientation: [0, 0, 0, 1],
  scale: [1, 1, 1],
} as const

function makeBaseCatalog(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: 2,
    version: '2.0.0',
    generatedAt: '2026-12-20T00:00:00Z',
    packs: {
      common: 'packs/common.json',
      ama: 'packs/ama.json',
      pal: 'packs/pal.json',
      act4: 'packs/act4.json',
    },
    missiles: {
      firearrow: {
        pack: 'ama',
        keepVanillaSprite: true,
        entities: [
          {
            effectId: 'fx_fire_arrow',
            hardKillOnDestroy: false,
            transform: IDENTITY_TRANSFORM,
          },
        ],
      },
      blizzardcenter: {
        pack: 'common',
        hideVanillaOnly: true,
        entities: [],
      },
    },
    overlays: {
      convictionfront: {
        pack: 'pal',
        entities: [
          {
            effectId: 'fx_conviction_overlay',
            hardKillOnDestroy: false,
            transform: IDENTITY_TRANSFORM,
          },
        ],
      },
    },
    ...overrides,
  }
}

describe('D2R VFX Schema v2 manifest contract & validator', () => {
  it('validates a full Schema v2 catalog with keepVanillaSprite, unitPart, delaySec, durationSec, monsterTimelines, playerStates, and playerTimelines', () => {
    const raw = makeBaseCatalog({
      monsters: {
        '364': {
          pack: 'common',
          entities: [
            {
              effectId: 'fx_skmage_fire',
              hardKillOnDestroy: false,
              transform: IDENTITY_TRANSFORM,
              unitPart: { part: 'Special4', variant: 'FIR' },
            },
          ],
        },
      },
      monsterTimelines: {
        '243': {
          dt: {
            pack: 'act4',
            entities: [
              {
                effectId: 'vfx_diablo_death_fx',
                hardKillOnDestroy: false,
                transform: IDENTITY_TRANSFORM,
                delaySec: 2.833,
                durationSec: 4.5,
              },
              {
                effectId: 'vfx_diablodeath_hornfx',
                hardKillOnDestroy: false,
                transform: IDENTITY_TRANSFORM,
                delaySec: 5.1,
                durationSec: 0,
              },
            ],
          },
          s2: {
            pack: 'act4',
            entities: [
              {
                effectId: 'vfx_diablo_skill2_fx',
                hardKillOnDestroy: true,
                transform: IDENTITY_TRANSFORM,
              },
            ],
          },
        },
      },
      playerStates: {
        '101': {
          pack: 'pal',
          entities: [
            {
              effectId: 'fx_holyshield',
              hardKillOnDestroy: false,
              transform: IDENTITY_TRANSFORM,
            },
          ],
        },
      },
      playerTimelines: {
        pal: {
          s2: {
            pack: 'pal',
            entities: [
              {
                effectId: 'vfx_paladin_charge_skill2',
                hardKillOnDestroy: false,
                transform: {
                  position: [0, 5, 0],
                  orientation: [0, 0, 0, 1],
                  scale: [1, 1, 1],
                },
              },
            ],
          },
          dt: {
            pack: 'common',
            entities: [
              {
                effectId: 'vfx_player_death_blood_pool',
                hardKillOnDestroy: false,
                transform: IDENTITY_TRANSFORM,
                delaySec: 1.25,
                durationSec: 6.0,
              },
            ],
          },
        },
      },
    })

    const validated = validateD2rVfxCatalogManifest(raw)
    expect(validated.schema).toBe(2)
    expect(validated.missiles.firearrow?.keepVanillaSprite).toBe(true)
    expect(validated.missiles.blizzardcenter?.hideVanillaOnly).toBe(true)
    expect(validated.monsters?.['364']?.entities[0]?.unitPart).toEqual({
      part: 'special4',
      variant: 'fir',
    })
    expect(validated.monsterTimelines?.['243']?.DT?.entities[0]?.delaySec).toBeCloseTo(2.833)
    expect(validated.monsterTimelines?.['243']?.DT?.entities[0]?.durationSec).toBeCloseTo(4.5)
    expect(validated.monsterTimelines?.['243']?.DT?.entities[1]?.durationSec).toBe(0)
    expect(validated.monsterTimelines?.['243']?.S2?.entities[0]?.effectId).toBe('vfx_diablo_skill2_fx')
    expect(validated.playerStates?.['101']?.entities[0]?.effectId).toBe('fx_holyshield')
    expect(validated.playerTimelines?.pal?.S2?.entities[0]?.effectId).toBe('vfx_paladin_charge_skill2')
    expect(validated.playerTimelines?.pal?.DT?.entities[0]?.delaySec).toBeCloseTo(1.25)
  })

  it('rejects removed legacy objects and envEffects catalog fields', () => {
    expect(() =>
      validateD2rVfxCatalogManifest(
        makeBaseCatalog({
          objects: {},
        }),
      ),
    ).toThrow(/unsupported field/i)

    expect(() =>
      validateD2rVfxCatalogManifest(
        makeBaseCatalog({
          ['env' + 'Effects']: {},
        }),
      ),
    ).toThrow(/unsupported field/i)
  })

  it('rejects contradictory keepVanillaSprite + hideVanillaOnly and non-boolean keepVanillaSprite', () => {
    expect(() =>
      validateD2rVfxCatalogManifest(
        makeBaseCatalog({
          missiles: {
            firearrow: {
              pack: 'ama',
              hideVanillaOnly: true,
              keepVanillaSprite: true,
              entities: [],
            },
          },
        }),
      ),
    ).toThrow(/cannot both be true/i)

    expect(() =>
      validateD2rVfxCatalogManifest(
        makeBaseCatalog({
          missiles: {
            firearrow: {
              pack: 'ama',
              keepVanillaSprite: 'yes',
              entities: [{ effectId: 'fx', hardKillOnDestroy: false, transform: IDENTITY_TRANSFORM }],
            },
          },
        }),
      ),
    ).toThrow(/keepVanillaSprite/i)
  })

  it('rejects malformed unitPart, negative/non-finite delaySec or durationSec, and non-string sourceSkill', () => {
    expect(() =>
      validateD2rVfxCatalogManifest(
        makeBaseCatalog({
          monsters: {
            '364': {
              pack: 'common',
              entities: [
                {
                  effectId: 'fx_skmage_fire',
                  hardKillOnDestroy: false,
                  transform: IDENTITY_TRANSFORM,
                  unitPart: { part: '', variant: 'fir' },
                },
              ],
            },
          },
        }),
      ),
    ).toThrow(/unitPart\.part/i)

    expect(() =>
      validateD2rVfxCatalogManifest(
        makeBaseCatalog({
          monsterTimelines: {
            '156': {
              DT: {
                pack: 'common',
                entities: [
                  {
                    effectId: 'andariel_death',
                    hardKillOnDestroy: false,
                    transform: IDENTITY_TRANSFORM,
                    delaySec: -0.1,
                  },
                ],
              },
            },
          },
        }),
      ),
    ).toThrow(/delaySec/i)

    expect(() =>
      validateD2rVfxCatalogManifest(
        makeBaseCatalog({
          monsterTimelines: {
            '156': {
              DT: {
                pack: 'common',
                entities: [
                  {
                    effectId: 'andariel_death',
                    hardKillOnDestroy: false,
                    transform: IDENTITY_TRANSFORM,
                    durationSec: Number.POSITIVE_INFINITY,
                  },
                ],
              },
            },
          },
        }),
      ),
    ).toThrow(/durationSec/i)

    expect(() =>
      validateD2rVfxCatalogManifest(
        makeBaseCatalog({
          missiles: {
            fireball: {
              pack: 'common',
              entities: [
                {
                  effectId: 'fx_fb',
                  hardKillOnDestroy: false,
                  transform: IDENTITY_TRANSFORM,
                  sourceSkill: 47,
                },
              ],
            },
          },
        }),
      ),
    ).toThrow(/sourceSkill/i)
  })

  it('validates playerTimelines class keys and timeline mode tokens strictly', () => {
    expect(() =>
      validateD2rVfxCatalogManifest(
        makeBaseCatalog({
          playerTimelines: {
            warlock: {
              DT: {
                pack: 'common',
                entities: [{ effectId: 'fx', hardKillOnDestroy: false, transform: IDENTITY_TRANSFORM }],
              },
            },
          },
        }),
      ),
    ).toThrow(/class key/i)

    expect(() =>
      validateD2rVfxCatalogManifest(
        makeBaseCatalog({
          monsterTimelines: {
            '156': {
              'invalid-mode': {
                pack: 'common',
                entities: [{ effectId: 'fx', hardKillOnDestroy: false, transform: IDENTITY_TRANSFORM }],
              },
            },
          },
        }),
      ),
    ).toThrow(/mode token/i)

    expect(() =>
      validateD2rVfxCatalogManifest(
        makeBaseCatalog({
          playerStates: {
            '101': {
              pack: 'nonexistent',
              entities: [{ effectId: 'fx', hardKillOnDestroy: false, transform: IDENTITY_TRANSFORM }],
            },
          },
        }),
      ),
    ).toThrow(/unknown pack/i)
  })

  it('rejects Object.prototype property names as pack references and forbidden prototype map keys', () => {
    for (const protoPack of ['toString', 'constructor', 'valueOf', 'hasOwnProperty', '__proto__']) {
      expect(
        () =>
          validateD2rVfxCatalogManifest(
            makeBaseCatalog({
              missiles: {
                fireball: {
                  pack: protoPack,
                  entities: [
                    { effectId: 'fx_fb', hardKillOnDestroy: false, transform: IDENTITY_TRANSFORM },
                  ],
                },
              },
            }),
          ),
        `pack="${protoPack}" must be rejected`,
      ).toThrow(/unknown pack/i)
    }

    const pollutedPacks = JSON.parse('{"__proto__":"packs/evil.json","common":"packs/common.json"}') as Record<
      string,
      unknown
    >
    expect(() =>
      validateD2rVfxCatalogManifest(
        makeBaseCatalog({
          packs: pollutedPacks,
          missiles: {},
          overlays: {},
        }),
      ),
    ).toThrow(/catalog\.packs key/i)

    expect(() =>
      validateD2rVfxCatalogManifest(
        makeBaseCatalog({
          missiles: {
            constructor: {
              pack: 'common',
              entities: [{ effectId: 'fx', hardKillOnDestroy: false, transform: IDENTITY_TRANSFORM }],
            },
          },
        }),
      ),
    ).toThrow(/catalog\.missiles key/i)
  })

  it('validates pack manifests and normalizes keys deterministically', () => {
    expect(normalizeD2rVfxKey('Blizzard_1')).toBe('blizzard1')
    const pack = validateD2rVfxPackManifest({
      schema: 2,
      group: 'pal',
      pvfxFile: 'packs/pal.pvfx',
      effectIds: ['fx_holyshield'],
      textures: {
        shield: {
          file: 'textures/shield.webp',
          width: 256,
          height: 256,
          colorSpace: 'srgb',
          subDiv: [4, 4],
        },
      },
      meshes: {
        hammer: {
          file: 'meshes/hammer.glb',
          vertexCount: 120,
          indexCount: 240,
          hasVertexColor: true,
        },
      },
    })
    expect(pack.group).toBe('pal')
    expect(pack.textures.shield?.subDiv).toEqual([4, 4])
    expect(pack.meshes.hammer?.hasVertexColor).toBe(true)

    expect(() =>
      validateD2rVfxPackManifest({
        schema: 2,
        group: 'pal',
        pvfxFile: '../escape.pvfx',
        effectIds: [],
        textures: {},
        meshes: {},
      }),
    ).toThrow()
  })
})
