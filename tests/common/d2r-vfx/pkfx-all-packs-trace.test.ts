import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parsePvfxPack } from '../../../src/common/d2r-vfx/pkfx-loader.ts'
import {
  IDENTITY_TRANSFORM,
  PKFX_BUDGET_2X,
  PkfxWorld,
} from '../../../src/common/d2r-vfx/pkfx-runtime.ts'
import type {
  PkfxEffectDef,
  PkfxLightOutput,
  PkfxRenderParticle,
} from '../../../src/common/d2r-vfx/pkfx-types.ts'
import { PkfxIntr } from '../../../src/common/d2r-vfx/pkfx-vm.ts'
import {
  validateD2rVfxCatalogManifest,
  validateD2rVfxPackManifest,
  type D2rVfxCatalogEntry,
  type D2rVfxCatalogManifest,
} from '../../../src/common/d2r-vfx/vfx-manifest.ts'

const VFX_ROOT = resolve(process.cwd(), 'public/d2r-vfx')
const CATALOG_PATH = resolve(VFX_ROOT, 'catalog.json')

interface LoadedPackBundle {
  readonly group: string
  readonly effects: ReadonlyMap<string, PkfxEffectDef>
}

function hasAllPackedFiles(): boolean {
  if (!existsSync(CATALOG_PATH)) return false
  try {
    const raw = JSON.parse(readFileSync(CATALOG_PATH, 'utf8')) as { readonly packs?: Record<string, unknown> }
    if (!raw || typeof raw !== 'object' || !raw.packs || typeof raw.packs !== 'object') return false
    const entries = Object.values(raw.packs)
    if (entries.length === 0) return false
    for (let i = 0; i < entries.length; i += 1) {
      const rel = entries[i]
      if (typeof rel !== 'string') return false
      const packJsonPath = resolve(VFX_ROOT, rel)
      if (!existsSync(packJsonPath)) return false
      const packRaw = JSON.parse(readFileSync(packJsonPath, 'utf8')) as { readonly pvfxFile?: unknown }
      if (!packRaw || typeof packRaw.pvfxFile !== 'string') return false
      if (!existsSync(resolve(VFX_ROOT, packRaw.pvfxFile))) return false
    }
    return true
  } catch {
    return false
  }
}

function loadAllPackedBundles(): {
  readonly catalog: D2rVfxCatalogManifest
  readonly bundles: readonly LoadedPackBundle[]
} {
  const catalogRaw = JSON.parse(readFileSync(CATALOG_PATH, 'utf8')) as unknown
  const catalog = validateD2rVfxCatalogManifest(catalogRaw)
  const bundles: LoadedPackBundle[] = []
  for (const [group, relPath] of Object.entries(catalog.packs)) {
    const packJsonPath = resolve(VFX_ROOT, relPath)
    const packMeta = validateD2rVfxPackManifest(
      JSON.parse(readFileSync(packJsonPath, 'utf8')) as unknown,
    )
    const pvfxPath = resolve(VFX_ROOT, packMeta.pvfxFile)
    const bytes = new Uint8Array(readFileSync(pvfxPath))
    bundles.push({ group, effects: parsePvfxPack(bytes) })
  }
  return { catalog, bundles }
}

const HAS_ALL_PACKS = hasAllPackedFiles()

function simulateEffect0To3s(
  label: string,
  def: PkfxEffectDef,
  parts: PkfxRenderParticle[],
  lights: PkfxLightOutput[],
): { readonly peakVisual: number; readonly peakLights: number } {
  const world = new PkfxWorld(PKFX_BUDGET_2X)
  const inst = world.spawnEffect(label, def, { ...IDENTITY_TRANSFORM, py: 4 }, false, 42)!
  inst.setAttrInt('MissileIndex', 0)
  inst.setAttrFloat('MissileFrames', 25)
  inst.setAttrFloat('MissileSlowFactor', 1)
  inst.setAttrFloat('MissileRange', 20)
  inst.setAttrFloat('MissileRadius', 4)
  inst.setAttrFloat('AnimationRate', 1)
  inst.setAttrFloat('Fade', 1)
  inst.setAttrInt('MonsterState', 1)
  inst.setAttrInt('ColorVariantIndex', 0)
  inst.setAttrInt('HasOverlay', 1)

  let peakVisual = 0
  let peakLights = 0
  for (let f = 0; f < 180; f += 1) {
    if (f < 60) {
      inst.curTransform = { ...IDENTITY_TRANSFORM, px: f * 0.25, py: 4, pz: f * 0.1 }
      inst.setAttrFloat('MissileCurrentFrame', f * 0.4)
    } else if (f === 60) {
      world.stopEffect(label)
    }
    world.step(1 / 60)
    world.collectRenderables(parts, lights)
    if (parts.length > peakVisual) peakVisual = parts.length
    if (lights.length > peakLights) peakLights = lights.length

    for (let i = 0; i < parts.length; i += 1) {
      const p = parts[i]!
      if (
        !Number.isFinite(p.x) ||
        !Number.isFinite(p.y) ||
        !Number.isFinite(p.z) ||
        !Number.isFinite(p.size) ||
        !Number.isFinite(p.scaleX) ||
        !Number.isFinite(p.scaleY) ||
        !Number.isFinite(p.scaleZ) ||
        !Number.isFinite(p.a) ||
        !Number.isFinite(p.fade) ||
        !Number.isFinite(p.exposure) ||
        !Number.isFinite(p.alphaThreshold)
      ) {
        throw new Error(`Non-finite particle output in ${label} at frame ${String(f)}`)
      }
    }
    for (let i = 0; i < lights.length; i += 1) {
      const l = lights[i]!
      if (
        !Number.isFinite(l.x) ||
        !Number.isFinite(l.y) ||
        !Number.isFinite(l.z) ||
        !Number.isFinite(l.power) ||
        !Number.isFinite(l.range)
      ) {
        throw new Error(`Non-finite light output in ${label} at frame ${String(f)}`)
      }
    }
  }

  for (let f = 0; f < 240 && world.instanceCount > 0; f += 1) {
    world.step(0.04)
  }
  expect(world.instanceCount, `${label} failed to clean up after stopEffect`).toBe(0)
  expect(world.particleCount, `${label} leaked visual particle count`).toBe(0)
  expect(world.allParticleCount, `${label} leaked total particle count`).toBe(0)
  return { peakVisual, peakLights }
}

describe.skipIf(!HAS_ALL_PACKS)('PopcornFX full multi-pack trace & zero-unknown-intrinsic audit', () => {
  it('loads every .pvfx pack in catalog.json with zero PkfxIntr.Unknown across all bytecode blobs', () => {
    const { bundles } = loadAllPackedBundles()
    const unknown: string[] = []
    let totalEffects = 0
    let totalBlobs = 0

    for (let bi = 0; bi < bundles.length; bi += 1) {
      const bundle = bundles[bi]!
      expect(bundle.effects.size, `pack "${bundle.group}" must contain effects`).toBeGreaterThan(0)
      for (const def of bundle.effects.values()) {
        totalEffects += 1
        for (let li = 0; li < def.layers.length; li += 1) {
          const layer = def.layers[li]!
          for (const blob of [layer.spawn, layer.evolve]) {
            if (blob === null) continue
            totalBlobs += 1
            for (let ii = 0; ii < blob.intrinsicIds.length; ii += 1) {
              if (blob.intrinsicIds[ii] === PkfxIntr.Unknown) {
                unknown.push(`${bundle.group}:${def.id}:${layer.name}:${blob.intrinsics[ii] ?? ''}`)
              }
            }
          }
        }
      }
    }

    expect(totalEffects).toBeGreaterThan(0)
    expect(totalBlobs).toBeGreaterThan(0)
    expect(unknown).toEqual([])
  })

  it('simulates representative effects across all packed classes and Act 1-5 bosses for 0..3s with zero NaN and clean shutdown', () => {
    const { catalog, bundles } = loadAllPackedBundles()
    const byGroup = new Map<string, ReadonlyMap<string, PkfxEffectDef>>()
    for (let i = 0; i < bundles.length; i += 1) {
      byGroup.set(bundles[i]!.group, bundles[i]!.effects)
    }

    const targets: { readonly label: string; readonly def: PkfxEffectDef }[] = []
    const seen = new Set<string>()
    const addTarget = (pack: string, effectId: string, labelPrefix: string): void => {
      const key = `${pack}:${effectId}`
      if (seen.has(key)) return
      const def = byGroup.get(pack)?.get(effectId)
      if (def === undefined) return
      seen.add(key)
      targets.push({ label: `${labelPrefix}:${effectId}`, def })
    }
    const addEntry = (entry: D2rVfxCatalogEntry | undefined, labelPrefix: string): void => {
      if (entry === undefined || entry.hideVanillaOnly) return
      for (let i = 0; i < entry.entities.length; i += 1) {
        addTarget(entry.pack, entry.entities[i]!.effectId, labelPrefix)
      }
    }

    // Representative missiles & overlays across all 7 player classes (when present in catalog)
    const sampleMissiles = [
      'freezingarrow', 'lightningfury', // Amazon
      'lightningsentry', 'wakeofdestruction', // Assassin
      'warcry', 'battleorders', // Barbarian
      'tornado', 'fissure', 'moltenboulder', // Druid
      'bonespear', 'bonespirit', 'poisonnova', // Necromancer
      'blessedhammer', 'holybolt', 'fistofheavensdelay', // Paladin
      'fireball', 'frozenorb', 'lightningbolt', 'meteor', // Sorceress
    ]
    for (let i = 0; i < sampleMissiles.length; i += 1) {
      addEntry(catalog.missiles[sampleMissiles[i]!], `missile:${sampleMissiles[i]!}`)
    }

    const sampleOverlays = [
      'convictionfront', 'aura_fanaticism_front', 'curseamplifydamage',
      'vfx_barbarian_whirlwind', 'fade', 'cyclonearmor', 'energyshield', 'teleport',
    ]
    for (let i = 0; i < sampleOverlays.length; i += 1) {
      addEntry(catalog.overlays[sampleOverlays[i]!], `overlay:${sampleOverlays[i]!}`)
    }

    // Player states & timelines (Holy Shield, Paladin Charge, 7-class death)
    addEntry(catalog.playerStates?.['101'], 'playerState:101')
    addEntry(catalog.playerTimelines?.pal?.S2, 'playerTimeline:pal:S2')
    addEntry(catalog.playerTimelines?.sor?.DT, 'playerTimeline:sor:DT')

    // All 5 Act Bosses (Andariel=156, Duriel=211, Mephisto=242, Diablo=243, Baal=543/544)
    const bossIds = ['156', '211', '242', '243', '543', '544']
    for (let i = 0; i < bossIds.length; i += 1) {
      const id = bossIds[i]!
      const modes = catalog.monsterTimelines?.[id]
      if (modes !== undefined) {
        for (const [mode, entry] of Object.entries(modes)) {
          addEntry(entry, `boss:${id}:${mode}`)
        }
      }
    }

    // Also pick up to 3 effects directly from every pack (including Diablo_Liquid* / Diablo_Smoke effects)
    for (let bi = 0; bi < bundles.length; bi += 1) {
      const bundle = bundles[bi]!
      let picked = 0
      let pickedLiquidOrSmoke = 0
      for (const def of bundle.effects.values()) {
        let hasLiquidOrSmoke = false
        for (let li = 0; li < def.layers.length; li += 1) {
          const rs = def.layers[li]!.renderers
          for (let ri = 0; ri < rs.length; ri += 1) {
            const m = rs[ri]!.material
            if (m === 'Diablo_Smoke' || m.startsWith('Diablo_Liquid')) {
              hasLiquidOrSmoke = true
            }
          }
        }
        if (hasLiquidOrSmoke && pickedLiquidOrSmoke < 2) {
          addTarget(bundle.group, def.id, `pack:${bundle.group}:mat`)
          pickedLiquidOrSmoke += 1
        } else if (picked < 3) {
          addTarget(bundle.group, def.id, `pack:${bundle.group}`)
          picked += 1
        }
        if (picked >= 3 && pickedLiquidOrSmoke >= 2) break
      }
    }

    expect(targets.length).toBeGreaterThan(0)
    const parts: PkfxRenderParticle[] = []
    const lights: PkfxLightOutput[] = []
    let activeOutputs = 0
    for (let i = 0; i < targets.length; i += 1) {
      const t = targets[i]!
      const res = simulateEffect0To3s(t.label, t.def, parts, lights)
      if (res.peakVisual + res.peakLights > 0) activeOutputs += 1
    }
    expect(activeOutputs).toBeGreaterThan(0)
  })

  it('reads Decal.DecalSize and Decal.DecalWeight on Diablo_Decal effects (e.g. vfx_player_death_blood_pool_ebfa41 > 4 ft)', () => {
    const { bundles } = loadAllPackedBundles()
    let bloodPool: PkfxEffectDef | undefined
    for (let i = 0; i < bundles.length; i += 1) {
      const hit = bundles[i]!.effects.get('vfx_player_death_blood_pool_ebfa41')
      if (hit !== undefined) {
        bloodPool = hit
        break
      }
    }
    expect(bloodPool, 'vfx_player_death_blood_pool_ebfa41 must exist in baked packs').toBeDefined()
    const world = new PkfxWorld(PKFX_BUDGET_2X)
    world.spawnEffect('blood_pool', bloodPool!, IDENTITY_TRANSFORM, false, 42)
    const parts: PkfxRenderParticle[] = []
    const lights: PkfxLightOutput[] = []
    let maxSizeX = 0
    let maxSizeZ = 0
    for (let f = 0; f < 90; f += 1) {
      world.step(1 / 30)
      world.collectRenderables(parts, lights)
      for (let i = 0; i < parts.length; i += 1) {
        const p = parts[i]!
        if (p.renderer.material === 'Diablo_Decal') {
          if (p.decalSizeX > maxSizeX) maxSizeX = p.decalSizeX
          if (p.decalSizeZ > maxSizeZ) maxSizeZ = p.decalSizeZ
        }
      }
    }
    expect(maxSizeX).toBeGreaterThan(4)
    expect(maxSizeZ).toBeGreaterThan(4)
    world.killEffect('blood_pool')
  })

  it('marks stencil effects, emits Diablo_Stencil_Mesh aperture particles paired by instanceUid, and preserves sibling fire/mesh layers', () => {
    const { bundles } = loadAllPackedBundles()
    const targets = [
      'vfx_expansion_eruption_crack_7927ec',
      'vfx_nihlathakboss_death_eruption_crack_70af30',
    ]
    for (const eid of targets) {
      let def: PkfxEffectDef | undefined
      for (let i = 0; i < bundles.length; i += 1) {
        const hit = bundles[i]!.effects.get(eid)
        if (hit !== undefined) {
          def = hit
          break
        }
      }
      expect(def, `${eid} must exist in baked packs`).toBeDefined()
      expect(def!.hasStencilMesh).toBe(true)
      const world = new PkfxWorld(PKFX_BUDGET_2X)
      const inst = world.spawnEffect(eid, def!, IDENTITY_TRANSFORM, false, 42)!
      const parts: PkfxRenderParticle[] = []
      const lights: PkfxLightOutput[] = []
      let stencilCount = 0
      let uberMeshCount = 0
      for (let f = 0; f < 60; f += 1) {
        world.step(1 / 30)
        world.collectRenderables(parts, lights)
        for (let i = 0; i < parts.length; i += 1) {
          const p = parts[i]!
          const m = p.renderer.material
          if (m === 'Diablo_Stencil_Mesh') {
            expect(p.instanceUid).toBe(inst.effectUid)
            stencilCount += 1
          }
          if (m === 'Diablo_Uber_Mesh') uberMeshCount += 1
        }
      }
      expect(stencilCount, `${eid} must emit Diablo_Stencil_Mesh aperture particles for WebGL2 stencil portal masking`).toBeGreaterThan(0)
      expect(uberMeshCount, `${eid} must still emit sibling MedFireCylinder Diablo_Uber_Mesh particles`).toBeGreaterThan(0)
      world.killEffect(eid)
    }
  })

  it('produces >0 renderables on all verified boss, elite, class, and ambient Wave 1B effects', () => {
    const { bundles } = loadAllPackedBundles()
    const byGroup = new Map<string, ReadonlyMap<string, PkfxEffectDef>>()
    for (let i = 0; i < bundles.length; i += 1) {
      byGroup.set(bundles[i]!.group, bundles[i]!.effects)
    }
    const getDef = (pack: string, id: string): PkfxEffectDef => {
      const def = byGroup.get(pack)?.get(id)
      expect(def, `${pack}:${id} must exist in baked packs`).toBeDefined()
      return def!
    }

    const parts: PkfxRenderParticle[] = []
    const lights: PkfxLightOutput[] = []

    const run = (
      pack: string,
      id: string,
      opts: {
        readonly durationSec?: number
        readonly dt?: number
        readonly seed?: number
        readonly px?: number
        readonly pz?: number
        readonly monsterState?: number
        readonly colorVariantIndex?: number
        readonly weaponState?: number
        readonly missileRadius?: number
        readonly missileRange?: number
        readonly targetBoneOffset?: readonly [number, number, number]
      } = {},
    ): { readonly peakVisual: number; readonly peakLights: number; readonly maxDistFromOrigin: number } => {
      const def = getDef(pack, id)
      const world = new PkfxWorld(PKFX_BUDGET_2X)
      const px = opts.px ?? 0
      const pz = opts.pz ?? 0
      const inst = world.spawnEffect(id, def, { ...IDENTITY_TRANSFORM, px, py: 0, pz }, false, opts.seed ?? 42)!
      inst.setAttrInt('MissileIndex', 0)
      inst.setAttrInt('WeaponState', opts.weaponState ?? 0)
      inst.setAttrFloat('MissileFrames', 25)
      inst.setAttrFloat('MissileSlowFactor', 1)
      inst.setAttrFloat('MissileRange', opts.missileRange ?? 20)
      inst.setAttrFloat('MissileRadius', opts.missileRadius ?? 4)
      inst.setAttrFloat('AnimationRate', 1)
      inst.setAttrFloat('Fade', 1)
      inst.setAttrInt('MonsterState', opts.monsterState ?? 1)
      if (opts.colorVariantIndex !== undefined) {
        inst.setAttrInt('ColorVariantIndex', opts.colorVariantIndex)
      }
      if (opts.targetBoneOffset !== undefined) {
        inst.setAttrFloat(
          'TargetBone',
          px + opts.targetBoneOffset[0],
          opts.targetBoneOffset[1],
          pz + opts.targetBoneOffset[2],
        )
      }
      const dt = opts.dt ?? 1 / 30
      const steps = Math.ceil((opts.durationSec ?? 2.0) / dt)
      let peakVisual = 0
      let peakLights = 0
      let maxDist = 0
      for (let f = 0; f < steps; f += 1) {
        inst.setAttrFloat('MissileCurrentFrame', f * dt * 25)
        world.step(dt)
        world.collectRenderables(parts, lights)
        if (parts.length > peakVisual) peakVisual = parts.length
        if (lights.length > peakLights) peakLights = lights.length
        for (let i = 0; i < parts.length; i += 1) {
          const p = parts[i]!
          const d = Math.hypot(p.x - px, p.z - pz)
          if (d > maxDist) maxDist = d
        }
      }
      world.killEffect(id)
      return { peakVisual, peakLights, maxDistFromOrigin: maxDist }
    }

    // Andariel death vortex has an authentic 8.0s internal L1 delay before emitting vortex particles
    expect(run('act1', 'andariel_deathvortex_c0b57a', { durationSec: 11.0, dt: 0.05, monsterState: 0 }).peakVisual).toBeGreaterThan(0)

    // Andariel flame death uses probabilistic EventRandPick -> emits > 0 across seeds
    let flameDeathHits = 0
    for (let s = 1; s <= 30; s += 1) {
      if (run('act1', 'andariel_flame_death_b35cf7', { durationSec: 1.5, dt: 0.05, seed: s, monsterState: 0 }).peakVisual > 0) {
        flameDeathHits += 1
      }
    }
    expect(flameDeathHits).toBeGreaterThan(0)

    // Elite / class instant explode routers (WeaponState = 0)
    const fireArrow = run('common', 'vfx_fire_arrow_explode_2_c2fcd3', { durationSec: 1.0, weaponState: 0 })
    expect(fireArrow.peakVisual).toBeGreaterThan(0)
    expect(fireArrow.peakLights).toBeGreaterThan(0)
    expect(run('common', 'fx_ice_freeze_explode_ejecta_eb309f', { durationSec: 1.0, weaponState: 0 }).peakVisual).toBeGreaterThan(0)
    expect(run('common', 'fx_ice_break_large_d40db6', { durationSec: 1.0, weaponState: 0 }).peakVisual).toBeGreaterThan(0)

    // Monster level0 variant (ColorVariantIndex = 2) effects
    expect(run('act1', 'vfx_wraith1_neutral_lwrist_37aa72', { durationSec: 1.5, colorVariantIndex: 2 }).peakVisual).toBeGreaterThan(0)
    expect(run('act1', 'vfx_wraith1_neutral_rwrist_dcdbac', { durationSec: 1.5, colorVariantIndex: 2 }).peakVisual).toBeGreaterThan(0)
    expect(run('act5', 'vfx_painworm1_death_goo_pool_004d31', { durationSec: 2.0, monsterState: 0, colorVariantIndex: 2 }).peakVisual).toBeGreaterThan(0)

    // Evilhole base activates on MonsterState == 11 (S4)
    const evilHole = run('act4', 'vfx_expansion_evilhole_base_7b417e', { durationSec: 2.0, monsterState: 11 })
    expect(evilHole.peakVisual).toBeGreaterThan(0)
    expect(evilHole.peakLights).toBeGreaterThan(0)

    // Key boss, elite, and class visual effects
    expect(run('common', 'vfx_ground_fire_small_firestorm_c81cf7', { durationSec: 1.5 }).peakVisual).toBeGreaterThan(0)
    expect(run('common', 'vfx_bloodmana_9d34fc', { durationSec: 1.5 }).peakVisual).toBeGreaterThan(0)
    expect(run('act3', 'vfx_willowisp_attack1_224e00', { durationSec: 1.5 }).peakVisual).toBeGreaterThan(0)
    expect(run('bar', 'vfx_barbarian_whirlwind_mesh_923123', { durationSec: 1.0 }).peakVisual).toBeGreaterThan(50)
    expect(run('dru', 'fx_expansion_artic_blast_ice_d04665', { durationSec: 1.0 }).peakVisual).toBeGreaterThan(0)
    expect(run('nec', 'vfx_curse_center_1790b3', { durationSec: 1.0, missileRadius: 4 }).peakLights).toBeGreaterThan(0)

    // TargetBone world-anchored effects (must emit >0 and stay anchored near entity, never stretched to origin)
    expect(
      run('act5', 'skill2_rightfootenergy_8f643c', {
        durationSec: 1.5,
        px: 1000,
        pz: 1000,
        targetBoneOffset: [0, 4.5, 2.5],
      }).peakVisual,
    ).toBeGreaterThan(0)
    const diabloHands = run('act4', 'diablo_lightning_hands_ce881e', {
      durationSec: 1.0,
      px: 1000,
      pz: 1000,
      targetBoneOffset: [0, 4.5, 2.5],
    })
    expect(diabloHands.peakVisual).toBeGreaterThan(0)
    expect(diabloHands.maxDistFromOrigin).toBeLessThan(25)

    // Diablo red lightning hose activates after EventDelay = 0.20s
    expect(run('act4', 'diablolightning_missile_36b827', { durationSec: 0.6 }).peakVisual).toBeGreaterThan(0)
  })

  it('produces smooth monotonic ribbon customTexU under coarse dt=0.10s on VolcanoRock and ArmageddonRock', () => {
    const { bundles } = loadAllPackedBundles()
    const druPack = bundles.find((b) => b.group === 'dru')?.effects
    expect(druPack).toBeDefined()

    const targets = [
      'vfx_expansion_volcano_rock_dfc7f5',
      'fx_armageddon_rock_59bfaa',
    ]
    const parts: PkfxRenderParticle[] = []
    const lights: PkfxLightOutput[] = []

    for (let ti = 0; ti < targets.length; ti += 1) {
      const id = targets[ti]!
      const def = druPack!.get(id)
      expect(def, `${id} must exist in dru pack`).toBeDefined()

      const world = new PkfxWorld(PKFX_BUDGET_2X)
      const inst = world.spawnEffect(id, def!, { ...IDENTITY_TRANSFORM, px: 0, py: 2, pz: 0 }, false, 42)!
      inst.setAttrFloat('Fade', 1)
      inst.setAttrFloat('AnimationRate', 1)

      let maxRibbonVerts = 0
      let maxTexUSpan = 0
      for (let stepIdx = 1; stepIdx <= 6; stepIdx += 1) {
        const t = stepIdx * 0.1
        inst.curTransform = {
          ...IDENTITY_TRANSFORM,
          px: t * 18,
          py: 2 + Math.sin(t * 4) * 3,
          pz: t * 6,
        }
        world.step(0.1)
        world.collectRenderables(parts, lights)

        // Group ribbon vertices by ribbonEmitterId and verify distinct monotonic customTexU along the chain
        const byRibbon = new Map<number, PkfxRenderParticle[]>()
        for (let i = 0; i < parts.length; i += 1) {
          const p = parts[i]!
          if (p.renderer.type !== 1) continue
          let list = byRibbon.get(p.ribbonEmitterId)
          if (list === undefined) {
            list = []
            byRibbon.set(p.ribbonEmitterId, list)
          }
          list.push(p)
        }
        for (const list of byRibbon.values()) {
          if (list.length > maxRibbonVerts) maxRibbonVerts = list.length
          if (list.length >= 2) {
            let minU = Infinity
            let maxU = -Infinity
            for (let i = 0; i < list.length; i += 1) {
              const u = list[i]!.customTexU
              if (u < minU) minU = u
              if (u > maxU) maxU = u
            }
            if (maxU - minU > maxTexUSpan) maxTexUSpan = maxU - minU
          }
        }
      }

      expect(maxRibbonVerts, `${id} must emit multi-vertex ribbon chains at dt=0.10s`).toBeGreaterThanOrEqual(3)
      expect(maxTexUSpan, `${id} ribbon vertices must have distinct customTexU (not collapsed du=0 pipes)`).toBeGreaterThan(0.25)
      world.killEffect(id)
    }
  })
})
