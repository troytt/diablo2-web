import { describe, expect, it } from 'vitest'
import { D2rVfxService } from '../../../../src/client/render/d2r-vfx/d2r-vfx-service.ts'
import { validateD2rVfxCatalogManifest } from '../../../../src/common/d2r-vfx/vfx-manifest.ts'

const IDENTITY_TRANSFORM = {
  position: [0, 0, 0] as const,
  orientation: [0, 0, 0, 1] as const,
  scale: [1, 1, 1] as const,
}

function makeCatalog(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: 2,
    version: '2.0.0',
    generatedAt: '2026-12-20T00:00:00Z',
    packs: {
      common: 'packs/common.json',
      sor: 'packs/sor.json',
      pal: 'packs/pal.json',
      act1: 'packs/act1.json',
    },
    missiles: {
      fireball: {
        pack: 'sor',
        entities: [
          {
            effectId: 'fx_fireball',
            hardKillOnDestroy: false,
            transform: IDENTITY_TRANSFORM,
          },
        ],
      },
    },
    overlays: {
      auramightfront: {
        pack: 'pal',
        hideVanillaOnly: true,
        entities: [],
      },
      auramightback: {
        pack: 'pal',
        entities: [
          {
            effectId: 'fx_might',
            hardKillOnDestroy: false,
            transform: IDENTITY_TRANSFORM,
          },
        ],
      },
    },
    monsterTimelines: {
      '156': {
        DT: {
          pack: 'act1',
          entities: [
            {
              effectId: 'andariel_death',
              hardKillOnDestroy: false,
              transform: IDENTITY_TRANSFORM,
              delaySec: 0.2,
            },
          ],
        },
      },
    },
    ...overrides,
  }
}

describe('D2R VFX catalog validation & failed-pack classic 2D fallback regressions', () => {
  it('rejects Object.prototype property names as pack references in validateD2rVfxCatalogManifest', () => {
    for (const protoPack of ['toString', 'constructor', 'valueOf', 'hasOwnProperty']) {
      expect(
        () =>
          validateD2rVfxCatalogManifest(
            makeCatalog({
              missiles: {
                fireball: {
                  pack: protoPack,
                  entities: [
                    {
                      effectId: 'fx_fireball',
                      hardKillOnDestroy: false,
                      transform: IDENTITY_TRANSFORM,
                    },
                  ],
                },
              },
            }),
          ),
        `pack="${protoPack}" must be rejected as an unknown pack`,
      ).toThrow(/unknown pack/i)
    }
  })

  it('returns null from resolveCatalogEntry and resolveTimelineEntry when the owning pack failed to load so vanilla 2D sprites are never silently hidden', async () => {
    const catalog = makeCatalog()
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input)
      if (url.endsWith('/catalog.json')) {
        return new Response(JSON.stringify(catalog), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response('Pack unavailable', { status: 500 })
    }

    const svc = new D2rVfxService({ fetchImpl: mockFetch })
    svc.setConfig({ enabled: true, assetBaseUrl: '/d2r-vfx' })
    await svc.ensureCatalogLoaded()

    // While 'sor' / 'act1' packs are unloaded, resolution triggers background load and falls back to classic 2D (null).
    expect(svc.resolveCatalogEntry('missile', 'fireball')).toBeNull()
    expect(svc.resolveCatalogEntry('overlay', 'auramightback')).toBeNull()
    expect(svc.resolveTimelineEntry('monster', '156', 'DT')).toBeNull()

    // Wait for the simulated HTTP 500 pack load failures to record into failedPacks.
    await new Promise((resolve) => setTimeout(resolve, 40))

    // After pack load failure, resolution MUST still return null so world-renderer keeps classic 2D sprites visible.
    expect(svc.getEffectDef('sor', 'fx_fireball')).toBeNull()
    expect(svc.resolveCatalogEntry('missile', 'fireball')).toBeNull()
    expect(svc.resolveCatalogEntry('overlay', 'auramightback')).toBeNull()
    expect(svc.resolveTimelineEntry('monster', '156', 'DT')).toBeNull()
  })

  it('does not suppress vanilla sprites for hideVanillaOnly companion entries before their owning pack loads or after it fails', async () => {
    const catalog = makeCatalog()
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input)
      if (url.endsWith('/catalog.json')) {
        return new Response(JSON.stringify(catalog), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response('Pack unavailable', { status: 500 })
    }

    const svc = new D2rVfxService({ fetchImpl: mockFetch })
    svc.setConfig({ enabled: true, assetBaseUrl: '/d2r-vfx' })
    await svc.ensureCatalogLoaded()

    expect(svc.resolveCatalogEntry('overlay', 'auramightfront')).toBeNull()
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(svc.resolveCatalogEntry('overlay', 'auramightfront')).toBeNull()
  })
})
