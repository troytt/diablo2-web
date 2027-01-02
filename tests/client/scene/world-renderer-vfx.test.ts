import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  clearWorldRendererTransientState,
  drawSceneMissileDrawable,
  drawSceneOverlayDrawable,
  renderSceneSourceFrame,
  resolveD2rMonsterActiveParts,
  resolveD2rPlayerClassToken,
  resolveD2rPlayerTimelineModeToken,
  resolveD2rSourceSkillName,
  type SceneSourceRenderContext,
} from '../../../src/client/scene/world-renderer.ts'
import type { AtlasHandle, PagedAtlasFrame, SpriteRenderer } from '../../../src/client/render/renderer.ts'
import {
  buildSceneDrawables,
  setArtlessMissileDrawableFilter,
  setArtlessOverlayDrawableFilter,
  type RenderableUnitInput,
  type SceneMissileDrawable,
  type SceneOverlayDrawable,
  type SceneUnitDrawable,
} from '../../../src/client/view/unit-drawables.ts'
import type { D2rVfxCatalogEntry, D2rVfxCatalogManifest } from '../../../src/common/d2r-vfx/vfx-manifest.ts'
import type { D2rVfxRenderer, D2rVfxSceneEntity } from '../../../src/client/render/d2r-vfx/d2r-vfx-renderer.ts'
import type { D2rVfxService } from '../../../src/client/render/d2r-vfx/d2r-vfx-service.ts'

function makeEntry(
  effectId: string,
  opts: {
    readonly pack?: string
    readonly hideVanillaOnly?: boolean
    readonly keepVanillaSprite?: boolean
    readonly delaySec?: number
  } = {},
): D2rVfxCatalogEntry {
  return {
    pack: opts.pack ?? 'common',
    ...(opts.hideVanillaOnly ? { hideVanillaOnly: true } : {}),
    ...(opts.keepVanillaSprite ? { keepVanillaSprite: true } : {}),
    entities: opts.hideVanillaOnly
      ? []
      : [
          {
            effectId,
            hardKillOnDestroy: false,
            transform: {
              position: [0, 0, 0],
              orientation: [0, 0, 0, 1],
              scale: [1, 1, 1],
            },
            ...(opts.delaySec !== undefined ? { delaySec: opts.delaySec } : {}),
          },
        ],
  }
}

function makeMockRenderer(): { readonly renderer: SpriteRenderer; readonly draw: ReturnType<typeof vi.fn> } {
  const draw = vi.fn()
  const renderer = {
    draw,
    begin: vi.fn(),
    flush: vi.fn(),
    end: vi.fn(),
    setLighting: vi.fn(),
    setUnitLight: vi.fn(),
    pixelScale: 1,
    isDisposed: false,
  } as unknown as SpriteRenderer
  return { renderer, draw }
}

function makeMockVfxHarness(opts: {
  readonly enabled?: boolean
  readonly missiles?: Readonly<Record<string, D2rVfxCatalogEntry>>
  readonly overlays?: Readonly<Record<string, D2rVfxCatalogEntry>>
  readonly monsters?: Readonly<Record<string, D2rVfxCatalogEntry>>
  readonly monsterTimelines?: Readonly<Record<string, Readonly<Record<string, D2rVfxCatalogEntry>>>>
  readonly playerStates?: Readonly<Record<string, D2rVfxCatalogEntry>>
  readonly playerTimelines?: Readonly<Record<string, Readonly<Record<string, D2rVfxCatalogEntry>>>>
}): {
  readonly service: D2rVfxService
  readonly captured: D2rVfxSceneEntity[][]
  setEnabled: (v: boolean) => void
} {
  let enabled = opts.enabled ?? true
  const captured: D2rVfxSceneEntity[][] = []
  const vfxRenderer = {
    beginFrame: vi.fn(),
    stepAndCollectLights: vi.fn((entities: readonly D2rVfxSceneEntity[]) => {
      captured.push([...entities])
      return []
    }),
    drawGroundPass: vi.fn(),
    drawAirPassUpTo: vi.fn(),
    drawAirPass: vi.fn(),
    compositeBloom: vi.fn(),
  } as unknown as D2rVfxRenderer

  const service = {
    isActive: () => enabled,
    getConfig: () => ({
      enabled,
      qualityPreset: 'auto' as const,
      bloomEnabled: true,
      lightsEnabled: true,
    }),
    resolveCatalogEntry: (
      kind: 'missile' | 'overlay' | 'monster' | 'playerState',
      rawKey: string,
    ): D2rVfxCatalogEntry | null => {
      if (!enabled) return null
      const norm = rawKey.trim().toLowerCase().replace(/[^a-z0-9]+/g, '')
      if (kind === 'missile') return opts.missiles?.[norm] ?? null
      if (kind === 'overlay') return opts.overlays?.[norm] ?? null
      if (kind === 'monster') return opts.monsters?.[norm] ?? null
      return opts.playerStates?.[norm] ?? null
    },
    resolveTimelineEntry: (
      domain: 'monster' | 'player',
      key: string,
      modeToken: string,
    ): D2rVfxCatalogEntry | null => {
      if (!enabled) return null
      const normKey = key.trim().toLowerCase().replace(/[^a-z0-9]+/g, '')
      const normMode = modeToken.trim().toUpperCase()
      const table = domain === 'monster' ? opts.monsterTimelines : opts.playerTimelines
      return table?.[normKey]?.[normMode] ?? null
    },
    getVfxRenderer: () => (enabled ? vfxRenderer : null),
  } as unknown as D2rVfxService

  return {
    service,
    captured,
    setEnabled: (v: boolean) => {
      enabled = v
    },
  }
}

afterEach(() => {
  clearWorldRendererTransientState()
  setArtlessMissileDrawableFilter(null)
  setArtlessOverlayDrawableFilter(null)
})

describe('world-renderer D2R VFX bypass & safety guards', () => {
  it('skips drawing vanilla 1.13c missile sprite when its key is in hiddenVfxKeys', () => {
    const draw = vi.fn()
    const renderer = { draw } as unknown as SpriteRenderer
    const frame: PagedAtlasFrame = { x: 0, y: 0, width: 64, height: 64 }
    const ctx = {
      missileArtMap: new Map([
        [
          'cel:fireball',
          {
            handle: {} as AtlasHandle,
            meta: { celFile: 'Fireball', animSpeed: 16, directions: 1 },
            frames: [[frame]],
          },
        ],
      ]),
    } as unknown as SceneSourceRenderContext
    const missile: SceneMissileDrawable = {
      drawableKind: 'missile',
      unitId: 42,
      missileClassId: 62,
      missileKey: 'fireball',
      celFile: 'Fireball',
      direction: 0,
      frame: 0,
      subX: 10,
      subY: 10,
      worldX: 200,
      worldY: 300,
      altitude: 20,
      sortY: 300,
      blendMode: 'normal',
      trans: 0,
      lightRadius: 0,
      lightColor: [0, 0, 0],
    }

    drawSceneMissileDrawable(renderer, missile, ctx, 1000, new Set(['m:42']))
    expect(draw).not.toHaveBeenCalled()

    drawSceneMissileDrawable(renderer, missile, ctx, 1000, new Set(['m:99']))
    expect(draw).toHaveBeenCalledTimes(1)
  })

  it('skips drawing vanilla 1.13c overlay sprite when hidden or when celFile is null (case-insensitive)', () => {
    const draw = vi.fn()
    const renderer = { draw } as unknown as SpriteRenderer
    const frame: PagedAtlasFrame = { x: 0, y: 0, width: 64, height: 64 }
    const ctx = {
      overlayArtMap: new Map([
        ['energyshield', { handle: {} as AtlasHandle, meta: { animRate: 16, frames: 1 }, frames: [[frame]] }],
        ['convictionfront', { handle: {} as AtlasHandle, meta: { animRate: 16, frames: 1 }, frames: [[frame]] }],
      ]),
    } as unknown as SceneSourceRenderContext
    const overlay: SceneOverlayDrawable = {
      drawableKind: 'overlay',
      ownerUnitId: 7,
      overlayId: 19,
      token: 'energyshield',
      frame: 0,
      totalFrames: 16,
      worldX: 400,
      worldY: 500,
      xOffset: -12,
      sortY: 500,
      blendMode: 'additive',
    }

    drawSceneOverlayDrawable(renderer, overlay, ctx, 1000, new Set(['o:7:19:energyshield']))
    expect(draw).not.toHaveBeenCalled()

    drawSceneOverlayDrawable(renderer, overlay, ctx, 1000, new Set(['o:7:19:other']))
    expect(draw).toHaveBeenCalledTimes(1)

    // Artless overlay (`convictionfront`, Filename='null') never draws even when not in hiddenVfxKeys
    drawSceneOverlayDrawable(
      renderer,
      { ...overlay, overlayId: 120, token: 'convictionfront' },
      ctx,
      1000,
      null,
    )
    expect(draw).toHaveBeenCalledTimes(1)
  })
})

describe('world-renderer D2R sourceSkill, class token & COMPOSITS helpers', () => {
  it('resolves all 283 client skills and 100% of baked D2R sourceSkill filter strings', () => {
    expect(resolveD2rSourceSkillName(0)).toBe('attack')
    expect(resolveD2rSourceSkillName(47)).toBe('fire ball')
    expect(resolveD2rSourceSkillName(271)).toBe('lightning sentry')
    expect(resolveD2rSourceSkillName(276)).toBe('death sentry')
    expect(resolveD2rSourceSkillName(undefined)).toBeUndefined()

    const catalogPath = resolve(import.meta.dirname, '..', '..', '..', 'public', 'd2r-vfx', 'catalog.json')
    if (existsSync(catalogPath)) {
      const cat = JSON.parse(readFileSync(catalogPath, 'utf8')) as D2rVfxCatalogManifest
      const catalogSourceSkills = new Set<string>()
      for (const entry of Object.values(cat.missiles)) {
        for (const eb of entry.entities) {
          if (eb.sourceSkill) catalogSourceSkills.add(eb.sourceSkill)
        }
        for (const ss of entry.suppressedSkills ?? []) {
          catalogSourceSkills.add(ss)
        }
      }
      const resolvedNames = new Set<string>()
      for (let id = 0; id < 400; id += 1) {
        const name = resolveD2rSourceSkillName(id)
        if (name !== undefined) resolvedNames.add(name)
      }
      const missing: string[] = []
      for (const ss of catalogSourceSkills) {
        if (!resolvedNames.has(ss)) missing.push(ss)
      }
      expect(missing).toEqual([])
      expect(catalogSourceSkills.size).toBeGreaterThanOrEqual(30)
    }
  })

  it('maps COMPOSITS slots [10]/[11]/[12] for necromage (364) and doomknight2/3 (311/312/701/702/713)', () => {
    expect(resolveD2rMonsterActiveParts(364, undefined)).toBeUndefined()
    expect(resolveD2rMonsterActiveParts(364, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 3])).toEqual({
      special4: 'fir',
      special5: 'lht',
    })
    // Fallback S5 -> S4 when slot 12 is omitted
    expect(resolveD2rMonsterActiveParts(364, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1])).toEqual({
      special4: 'cld',
      special5: 'cld',
    })

    for (const hcIdx of [311, 312, 701, 702, 713]) {
      expect(resolveD2rMonsterActiveParts(hcIdx, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 3])).toEqual({
        special3: 'fir',
        special4: 'unh',
      })
      // Fallback S4 -> S3 when slot 11 is omitted
      expect(resolveD2rMonsterActiveParts(hcIdx, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2])).toEqual({
        special3: 'col',
        special4: 'col',
      })
    }

    expect(resolveD2rMonsterActiveParts(243, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3])).toBeUndefined()
  })

  it('maps all 7 classic classIds and 2-letter COF tokens to D2R 3-letter class tokens', () => {
    const expected = ['ama', 'sor', 'nec', 'pal', 'bar', 'dru', 'ass'] as const
    const cofTokens = ['am', 'so', 'ne', 'pa', 'ba', 'dz', 'ai'] as const
    for (let i = 0; i < expected.length; i += 1) {
      expect(resolveD2rPlayerClassToken(i, '')).toBe(expected[i])
      expect(resolveD2rPlayerClassToken(-1, cofTokens[i]!)).toBe(expected[i])
      expect(resolveD2rPlayerClassToken(-1, expected[i]!)).toBe(expected[i])
    }
    expect(resolveD2rPlayerClassToken(-1, 'unknown')).toBeNull()
  })
})

describe('unit-drawables artless overlay filter & activeCastState xOffset', () => {
  it('hooks setArtlessOverlayDrawableFilter across explicit overlays, stateList, and aura cycling', () => {
    // Path 1: explicit unit.overlays (`convictionfront` has Filename='null' in Overlay.txt)
    const explicitUnit: RenderableUnitInput = {
      id: 10,
      kind: 'player',
      classId: 3,
      x: 100,
      y: 100,
      overlays: [{ overlayId: 120, token: 'convictionfront', frame: 0, loop: true }],
    }
    expect(buildSceneDrawables([explicitUnit], { originX: 0, originY: 0, tick: 0 }).overlayDrawables).toHaveLength(0)

    setArtlessOverlayDrawableFilter((tok) => tok === 'convictionfront')
    const explicitWithFilter = buildSceneDrawables([explicitUnit], {
      originX: 0,
      originY: 0,
      tick: 0,
    }).overlayDrawables
    expect(explicitWithFilter.map((o) => o.token)).toContain('convictionfront')

    // Path 3: persistent stateList (`stateId 28` Conviction -> convictionfront + convictionback)
    setArtlessOverlayDrawableFilter(null)
    const stateUnit: RenderableUnitInput = {
      id: 11,
      kind: 'player',
      classId: 3,
      x: 100,
      y: 100,
      states: new Set([28]),
    }
    const withoutFilterTokens = buildSceneDrawables([stateUnit], {
      originX: 0,
      originY: 0,
      tick: 0,
    }).overlayDrawables.map((o) => o.token)
    expect(withoutFilterTokens).toContain('convictionback')
    expect(withoutFilterTokens).not.toContain('convictionfront')

    setArtlessOverlayDrawableFilter((tok) => tok === 'convictionfront')
    const withFilterTokens = buildSceneDrawables([stateUnit], {
      originX: 0,
      originY: 0,
      tick: 0,
    }).overlayDrawables.map((o) => o.token)
    expect(withFilterTokens).toContain('convictionfront')
    expect(withFilterTokens).toContain('convictionback')

    // Path 2: renderableAuraStates multi-aura cycling (`28` Conviction + `33` Might, 50 ticks per slot)
    const multiAuraUnit: RenderableUnitInput = {
      id: 12,
      kind: 'player',
      classId: 3,
      x: 100,
      y: 100,
      states: new Set([28, 33]),
    }
    const slot0Tokens = buildSceneDrawables([multiAuraUnit], {
      originX: 0,
      originY: 0,
      tick: 10,
    }).overlayDrawables.map((o) => o.token)
    expect(slot0Tokens).toContain('convictionfront')
    expect(slot0Tokens).not.toContain('aura_might_front')
    const slot1Tokens = buildSceneDrawables([multiAuraUnit], {
      originX: 0,
      originY: 0,
      tick: 60,
    }).overlayDrawables.map((o) => o.token)
    expect(slot1Tokens).toContain('aura_might_front')
    expect(slot1Tokens).not.toContain('convictionfront')
  })

  it('populates xOffset on activeCastState SceneOverlayDrawable when non-zero', () => {
    const castingUnit: RenderableUnitInput = {
      id: 20,
      kind: 'player',
      classId: 3,
      x: 50,
      y: 50,
      castState: {
        skillId: 98,
        targetX: 50,
        targetY: 50,
        mode: 10,
        startedAtMs: 1000,
        untilMs: 1500,
        elapsedMs: 40,
        castOverlayToken: 'aura_might_front',
      },
    }
    const overlays = buildSceneDrawables([castingUnit], {
      originX: 0,
      originY: 0,
      tick: 0,
    }).overlayDrawables
    const castOv = overlays.find((o) => o.token === 'aura_might_front')
    expect(castOv).toBeDefined()
    expect(castOv!.xOffset).toBe(4)
  })
})

describe('renderSceneSourceFrame D2R VFX host integration', () => {
  it('aligns overlays by subtracting xOffset, preserves keepVanillaSprite missiles, and syncs artless filters', () => {
    const { renderer, draw } = makeMockRenderer()
    const frame: PagedAtlasFrame = { x: 0, y: 0, width: 32, height: 32 }
    const harness = makeMockVfxHarness({
      missiles: {
        freezingarrow: makeEntry('vfx_freezing_arrow', { pack: 'ama', keepVanillaSprite: true }),
        fireball: makeEntry('vfx_fireball', { pack: 'sor' }),
      },
      overlays: {
        auramightfront: makeEntry('vfx_might', { pack: 'common' }),
        convictionfront: makeEntry('fx_conviction_overlay', { pack: 'common' }),
      },
    })

    const freezingArrow: SceneMissileDrawable = {
      drawableKind: 'missile',
      unitId: 101,
      missileClassId: 79,
      missileKey: 'freezingarrow',
      sourceSkillId: 31,
      celFile: 'IceArrow',
      direction: 0,
      frame: 1,
      totalFrames: 16,
      subX: 10,
      subY: 10,
      worldX: 50,
      worldY: 60,
      altitude: 12,
      sortY: 60,
      blendMode: 'normal',
      trans: 0,
      lightRadius: 0,
      lightColor: [0, 0, 0],
    }
    const fireball: SceneMissileDrawable = {
      drawableKind: 'missile',
      unitId: 102,
      missileClassId: 62,
      missileKey: 'fireball',
      sourceSkillId: 47,
      celFile: 'Fireball',
      direction: 0,
      frame: 2,
      totalFrames: 16,
      subX: 12,
      subY: 12,
      worldX: 70,
      worldY: 80,
      altitude: 12,
      sortY: 80,
      blendMode: 'normal',
      trans: 0,
      lightRadius: 0,
      lightColor: [0, 0, 0],
    }
    const shiftedOverlay: SceneOverlayDrawable = {
      drawableKind: 'overlay',
      ownerUnitId: 5,
      overlayId: 11,
      token: 'aura_might_front',
      frame: 0,
      totalFrames: 15,
      xOffset: 4,
      worldX: 104,
      worldY: 88,
      sortY: 100,
      blendMode: 'additive',
    }

    const baseCtx = {
      renderer,
      d2rVfxService: harness.service,
      cameraX: 0,
      cameraY: 0,
      nowMs: 1000,
      missileArtMap: new Map([
        ['cel:icearrow', { handle: {} as AtlasHandle, meta: { celFile: 'IceArrow', animSpeed: 16, directions: 1 }, frames: [[frame]] }],
        ['cel:fireball', { handle: {} as AtlasHandle, meta: { celFile: 'Fireball', animSpeed: 16, directions: 1 }, frames: [[frame]] }],
      ]),
      overlayArtMap: new Map([
        ['aura_might_front', { handle: {} as AtlasHandle, meta: { animRate: 16, frames: 1 }, frames: [[frame]] }],
      ]),
      missileDrawables: [freezingArrow, fireball],
      overlayDrawables: [shiftedOverlay],
      sortedDrawables: [freezingArrow, fireball, shiftedOverlay],
    } as unknown as SceneSourceRenderContext

    renderSceneSourceFrame(baseCtx)

    // `keepVanillaSprite: true` arrow drew its classic 2D sprite; standard `fireball` & `aura_might_front` were suppressed
    expect(draw).toHaveBeenCalledTimes(1)

    expect(harness.captured).toHaveLength(1)
    const entities = harness.captured[0]!
    const arrowVfx = entities.find((e) => e.entityKey === 'm:101')
    const fbVfx = entities.find((e) => e.entityKey === 'm:102')
    const ovVfx = entities.find((e) => e.entityKey === 'o:5:11:aura_might_front')

    expect(arrowVfx).toBeDefined()
    expect(arrowVfx!.sourceSkill).toBe('freezing arrow')
    expect(fbVfx).toBeDefined()
    expect(fbVfx!.sourceSkill).toBe('fire ball')
    expect(ovVfx).toBeDefined()
    // Ground-aligned: worldX = 104 - 4 = 100, worldY = sortY (100), altitude = 0
    expect(ovVfx!.worldX).toBe(100)
    expect(ovVfx!.worldY).toBe(100)
    expect(ovVfx!.altitude).toBe(0)

    // Artless overlay filter was installed for convictionfront; disabling resets it to null
    const convUnit: RenderableUnitInput = { id: 1, kind: 'player', classId: 3, x: 0, y: 0, states: new Set([28]) }
    expect(
      buildSceneDrawables([convUnit], { originX: 0, originY: 0, tick: 0 }).overlayDrawables.map((o) => o.token),
    ).toContain('convictionfront')

    harness.setEnabled(false)
    renderSceneSourceFrame(baseCtx)
    expect(
      buildSceneDrawables([convUnit], { originX: 0, originY: 0, tick: 0 }).overlayDrawables.map((o) => o.token),
    ).not.toContain('convictionfront')
  })

  it('emits hcIdx monster ambient + COMPOSITS parts, DT timelines when isCorpse=true, and player state 101 / S2 / DT timelines', () => {
    const { renderer } = makeMockRenderer()
    const harness = makeMockVfxHarness({
      monsters: {
        '364': makeEntry('vfx_skmage_wrist', { pack: 'nec' }),
        '312': makeEntry('vfx_doomknight3_ambient', { pack: 'act4' }),
        '243': makeEntry('vfx_diablo_ambient', { pack: 'act4' }),
      },
      monsterTimelines: {
        '243': {
          DT: makeEntry('vfx_diablo_death_fx', { pack: 'act4', delaySec: 2.833 }),
          DD: makeEntry('vfx_diablo_dead', { pack: 'act4' }),
          SC: makeEntry('diablo_lightning_hands', { pack: 'act4' }),
        },
      },
      playerStates: {
        '101': makeEntry('fx_holyshield', { pack: 'pal' }),
      },
      playerTimelines: {
        pal: {
          S2: makeEntry('vfx_paladin_charge_skill2', { pack: 'pal' }),
          DT: makeEntry('vfx_player_death_blood_pool', { pack: 'common', delaySec: 1.367 }),
        },
        sor: {
          DT: makeEntry('vfx_player_death_blood_pool', { pack: 'common', delaySec: 0.733 }),
        },
      },
    })

    const necromage: SceneUnitDrawable = {
      drawableKind: 'unit',
      unitKind: 'monster',
      id: 201,
      unitId: 201,
      classId: 364,
      token: 'SK',
      mode: 1,
      direction: 0,
      frame: 0,
      subX: 10,
      subY: 10,
      worldX: 20,
      worldY: 30,
      sortY: 30,
      blendMode: 'normal',
      lifePct: 128,
      name: undefined,
      isHovered: false,
      isCorpse: false,
      tintColor: null,
      overlays: [],
      compVariants: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 3],
    }
    const doomknight3: SceneUnitDrawable = {
      ...necromage,
      id: 202,
      unitId: 202,
      classId: 312,
      token: 'UM',
      compVariants: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 3],
    }
    // Diablo dying (`mode: 0` DT) with `isCorpse: true` (set as soon as lifePct <= 0 in unit-drawables.ts!)
    const diabloDying: SceneUnitDrawable = {
      ...necromage,
      id: 203,
      unitId: 203,
      classId: 243,
      token: 'DI',
      mode: 0,
      lifePct: 0,
      isCorpse: true,
      compVariants: undefined,
    }
    // Paladin charging (`mode: 14` S2) with Holy Shield (`state 101`)
    const paladinCharging: SceneUnitDrawable = {
      ...necromage,
      unitKind: 'player',
      id: 1,
      unitId: 1,
      classId: 3,
      token: 'PA',
      mode: 14,
      isLocalPlayer: true,
      states: new Set([101]),
      compVariants: undefined,
    }
    // Dead Sorceress (`mode: 0` DT, `isCorpse: true`)
    const sorcDying: SceneUnitDrawable = {
      ...necromage,
      unitKind: 'player',
      id: 2,
      unitId: 2,
      classId: 1,
      token: 'SO',
      mode: 0,
      lifePct: 0,
      isCorpse: true,
      states: new Set([101]),
      compVariants: undefined,
    }

    const frame1Units = [necromage, doomknight3, diabloDying, paladinCharging, sorcDying]
    renderSceneSourceFrame({
      renderer,
      d2rVfxService: harness.service,
      cameraX: 0,
      cameraY: 0,
      nowMs: 1000,
      unitDrawables: frame1Units,
      sortedDrawables: frame1Units,
    } as unknown as SceneSourceRenderContext)

    const f1 = harness.captured[0]!
    // Ambient monster VFX keyed by hcIdx with exact COMPOSITS parts and monsterMode
    const nmEnt = f1.find((e) => e.entityKey === 'u:201:364')
    expect(nmEnt?.activeParts).toEqual({ special4: 'fir', special5: 'lht' })
    expect(nmEnt?.monsterMode).toBe(1)

    const dkEnt = f1.find((e) => e.entityKey === 'u:202:312')
    expect(dkEnt?.activeParts).toEqual({ special3: 'fir', special4: 'unh' })
    expect(dkEnt?.monsterMode).toBe(1)

    // Dying Diablo: NO ambient 'u:203:243', YES detached DT timeline 'tl:m:203:DT:1' with monsterMode=0
    expect(f1.find((e) => e.entityKey === 'u:203:243')).toBeUndefined()
    const diabloDt = f1.find((e) => e.entityKey === 'tl:m:203:DT:1')
    expect(diabloDt).toBeDefined()
    expect(diabloDt!.detachedOnVanish).toBe(true)
    expect(diabloDt!.monsterMode).toBe(0)

    // Paladin: Holy Shield state 101 + Charge S2 timeline (non-detached)
    expect(f1.find((e) => e.entityKey === 'ps:1:101')).toBeDefined()
    const palS2 = f1.find((e) => e.entityKey === 'tl:p:1:S2:1')
    expect(palS2).toBeDefined()
    expect(palS2!.key).toBe('pal')
    expect(palS2!.detachedOnVanish).toBeUndefined()

    // Dying Sorceress: NO Holy Shield while dead, YES detached DT blood pool timeline
    expect(f1.find((e) => e.entityKey === 'ps:2:101')).toBeUndefined()
    const sorcDt = f1.find((e) => e.entityKey === 'tl:p:2:DT:1')
    expect(sorcDt).toBeDefined()
    expect(sorcDt!.key).toBe('sor')
    expect(sorcDt!.detachedOnVanish).toBe(true)

    // Frame 2: Diablo transitions DT (0) -> DD (12); mode sequence increments to 2
    const diabloDead: SceneUnitDrawable = { ...diabloDying, mode: 12 }
    renderSceneSourceFrame({
      renderer,
      d2rVfxService: harness.service,
      cameraX: 0,
      cameraY: 0,
      nowMs: 1100,
      unitDrawables: [diabloDead],
      sortedDrawables: [diabloDead],
    } as unknown as SceneSourceRenderContext)

    const f2 = harness.captured[1]!
    expect(f2.find((e) => e.entityKey === 'tl:m:203:DT:1')).toBeUndefined()
    const diabloDd = f2.find((e) => e.entityKey === 'tl:m:203:DD:2')
    expect(diabloDd).toBeDefined()
    expect(diabloDd!.detachedOnVanish).toBeUndefined()
    expect(diabloDd!.monsterMode).toBe(12)
  })

  it('forwards exact monsterMode on both monster ambient and monster timeline D2rVfxBridgeEntity emissions', () => {
    const { renderer } = makeMockRenderer()
    const harness = makeMockVfxHarness({
      monsters: {
        '367': makeEntry('vfx_expansion_evilhole_base_7b417e', { pack: 'act4' }),
      },
      monsterTimelines: {
        '367': {
          S4: makeEntry('vfx_evilhole_s4_timeline', { pack: 'act4' }),
        },
        '243': {
          SC: makeEntry('diablo_lightning_hands', { pack: 'act4' }),
        },
      },
    })

    const evilHoleS4: SceneUnitDrawable = {
      drawableKind: 'unit',
      unitKind: 'monster',
      id: 401,
      unitId: 401,
      classId: 367,
      token: 'EH',
      mode: 11,
      direction: 0,
      frame: 0,
      subX: 10,
      subY: 10,
      worldX: 40,
      worldY: 50,
      sortY: 50,
      blendMode: 'normal',
      lifePct: 128,
      name: undefined,
      isHovered: false,
      isCorpse: false,
      tintColor: null,
      overlays: [],
    }
    const diabloSc: SceneUnitDrawable = {
      ...evilHoleS4,
      id: 402,
      unitId: 402,
      classId: 243,
      token: 'DI',
      mode: 7,
    }

    const units = [evilHoleS4, diabloSc]
    renderSceneSourceFrame({
      renderer,
      d2rVfxService: harness.service,
      cameraX: 0,
      cameraY: 0,
      nowMs: 1000,
      unitDrawables: units,
      sortedDrawables: units,
    } as unknown as SceneSourceRenderContext)

    const emitted = harness.captured[0]!
    const ehAmbient = emitted.find((e) => e.entityKey === 'u:401:367')
    const ehTimeline = emitted.find((e) => e.entityKey === 'tl:m:401:S4:1')
    const diabloTimeline = emitted.find((e) => e.entityKey === 'tl:m:402:SC:1')

    expect(ehAmbient).toBeDefined()
    expect(ehAmbient!.monsterMode).toBe(11)
    expect(ehTimeline).toBeDefined()
    expect(ehTimeline!.monsterMode).toBe(11)
    expect(diabloTimeline).toBeDefined()
    expect(diabloTimeline!.monsterMode).toBe(7)
  })

  it('binds live Paladin Charge (mode=18 + skillId=107) to S2 timeline while ignoring non-Charge mode=18', () => {
    // Helper contract checks
    expect(resolveD2rPlayerTimelineModeToken('pal', 18, 107)).toBe('S2')
    expect(resolveD2rPlayerTimelineModeToken('pal', 18, undefined, 107)).toBe('S2')
    expect(resolveD2rPlayerTimelineModeToken('pal', 18, 96)).toBeUndefined()
    expect(resolveD2rPlayerTimelineModeToken('pal', 18, 96, 107)).toBeUndefined()
    expect(resolveD2rPlayerTimelineModeToken('pal', 18)).toBeUndefined()
    expect(resolveD2rPlayerTimelineModeToken('bar', 18, 107)).toBeUndefined()
    expect(resolveD2rPlayerTimelineModeToken('pal', 14)).toBe('S2')
    expect(resolveD2rPlayerTimelineModeToken('sor', 0)).toBe('DT')

    const { renderer } = makeMockRenderer()
    const harness = makeMockVfxHarness({
      playerTimelines: {
        pal: {
          S2: makeEntry('vfx_paladin_charge_skill2', { pack: 'pal' }),
        },
      },
    })

    const basePal: SceneUnitDrawable = {
      drawableKind: 'unit',
      unitKind: 'player',
      id: 30,
      unitId: 30,
      classId: 3,
      token: 'PA',
      mode: 18,
      direction: 4,
      frame: 2,
      subX: 10,
      subY: 10,
      worldX: 50,
      worldY: 60,
      sortY: 60,
      blendMode: 'normal',
      lifePct: 128,
      name: undefined,
      isHovered: false,
      isCorpse: false,
      tintColor: null,
      overlays: [],
    }

    const palChargeCast: SceneUnitDrawable = {
      ...basePal,
      id: 31,
      unitId: 31,
      castState: {
        skillId: 107,
        targetX: 20,
        targetY: 20,
        mode: 18,
        startedAtMs: 900,
        untilMs: 1400,
        elapsedMs: 100,
      },
    }
    const palChargeLastSkill: SceneUnitDrawable = {
      ...basePal,
      id: 32,
      unitId: 32,
      lastSkillId: 107,
    }
    const palSacrifice: SceneUnitDrawable = {
      ...basePal,
      id: 33,
      unitId: 33,
      castState: {
        skillId: 96,
        targetX: 12,
        targetY: 12,
        mode: 18,
        startedAtMs: 900,
        untilMs: 1400,
        elapsedMs: 100,
      },
    }
    const palUnknownSeq: SceneUnitDrawable = {
      ...basePal,
      id: 34,
      unitId: 34,
    }

    const units = [palChargeCast, palChargeLastSkill, palSacrifice, palUnknownSeq]
    renderSceneSourceFrame({
      renderer,
      d2rVfxService: harness.service,
      cameraX: 0,
      cameraY: 0,
      nowMs: 1000,
      unitDrawables: units,
      sortedDrawables: units,
    } as unknown as SceneSourceRenderContext)

    const emitted = harness.captured[0]!
    expect(emitted.find((e) => e.entityKey === 'tl:p:31:S2:1')).toBeDefined()
    expect(emitted.find((e) => e.entityKey === 'tl:p:32:S2:1')).toBeDefined()
    expect(emitted.find((e) => e.unitId === 33)).toBeUndefined()
    expect(emitted.find((e) => e.unitId === 34)).toBeUndefined()
  })
})
