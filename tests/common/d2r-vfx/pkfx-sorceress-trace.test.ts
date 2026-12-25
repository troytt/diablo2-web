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

const SOR_PVFX_PATH = resolve(process.cwd(), 'public/d2r-vfx/packs/sor.pvfx')
const COMMON_PVFX_PATH = resolve(process.cwd(), 'public/d2r-vfx/packs/common.pvfx')
const HAS_SOR_PVFX = existsSync(SOR_PVFX_PATH)

function findByPrefix(effects: ReadonlyMap<string, PkfxEffectDef>, prefix: string): PkfxEffectDef | undefined {
  const exactHashRe = new RegExp(`^${prefix}_[0-9a-f]{6}$`)
  for (const [id, def] of effects.entries()) {
    if (id === prefix || exactHashRe.test(id)) return def
  }
  for (const [id, def] of effects.entries()) {
    if (id.startsWith(`${prefix}_`)) return def
  }
  return undefined
}

describe.skipIf(!HAS_SOR_PVFX)('PopcornFX Sorceress real .pvfx simulation trace', () => {
  const sorEffects = HAS_SOR_PVFX
    ? parsePvfxPack(new Uint8Array(readFileSync(SOR_PVFX_PATH)))
    : new Map<string, PkfxEffectDef>()
  const effects = new Map<string, PkfxEffectDef>(sorEffects)
  if (HAS_SOR_PVFX && existsSync(COMMON_PVFX_PATH)) {
    const commonEffects = parsePvfxPack(new Uint8Array(readFileSync(COMMON_PVFX_PATH)))
    for (const [id, def] of commonEffects.entries()) {
      if (!effects.has(id)) effects.set(id, def)
    }
  }

  it('loads all Sorceress + shared common effects with zero unknown intrinsics', () => {
    expect(sorEffects.size).toBeGreaterThanOrEqual(60)
    expect(effects.size).toBeGreaterThanOrEqual(70)
    const unknown: string[] = []
    for (const def of effects.values()) {
      for (const layer of def.layers) {
        for (const blob of [layer.spawn, layer.evolve]) {
          if (blob === null) continue
          for (let i = 0; i < blob.intrinsicIds.length; i += 1) {
            if (blob.intrinsicIds[i] === PkfxIntr.Unknown) {
              unknown.push(`${def.id}:${layer.name}:${blob.intrinsics[i] ?? ''}`)
            }
          }
        }
      }
    }
    expect(unknown).toEqual([])
  })

  it('simulates fx_ice_frost_nova across MissileIndex gating and spawns all 4 layers with finite output', () => {
    const def = findByPrefix(effects, 'fx_ice_frost_nova')
    expect(def).toBeDefined()
    const world = new PkfxWorld(PKFX_BUDGET_2X)
    const spawnedRenderers = new Set<string>()
    for (let idx = 0; idx < 4; idx += 1) {
      const angle = (idx / 4) * Math.PI * 2
      const inst = world.spawnEffect(
        `fn:${String(idx)}`,
        def!,
        {
          px: Math.cos(angle) * 2,
          py: 1,
          pz: Math.sin(angle) * 2,
          qx: 0,
          qy: 0,
          qz: 0,
          qw: 1,
          sx: 1,
          sy: 1,
          sz: 1,
        },
        false,
        100 + idx,
      )!
      inst.setAttrInt('MissileIndex', idx)
      inst.setAttrFloat('MissileFrames', 18)
      inst.setAttrFloat('MissileCurrentFrame', 0)
      inst.setAttrFloat('MissileSlowFactor', 1)
    }

    const parts: PkfxRenderParticle[] = []
    const lights: PkfxLightOutput[] = []
    let peak = 0
    for (let f = 0; f < 120; f += 1) {
      for (let idx = 0; idx < 4; idx += 1) {
        const inst = world.getInstance(`fn:${String(idx)}`)
        if (!inst) continue
        const angle = (idx / 4) * Math.PI * 2
        const dist = 2 + f * 0.4
        inst.curTransform = {
          ...IDENTITY_TRANSFORM,
          px: Math.cos(angle) * dist,
          py: 1,
          pz: Math.sin(angle) * dist,
        }
        inst.setAttrFloat('MissileCurrentFrame', Math.min(18, f * 0.4))
      }
      if (f === 45) {
        for (let idx = 0; idx < 4; idx += 1) world.stopEffect(`fn:${String(idx)}`)
      }
      world.step(1 / 60)
      world.collectRenderables(parts, lights)
      if (parts.length > peak) peak = parts.length
      for (let i = 0; i < parts.length; i += 1) {
        const p = parts[i]!
        expect(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)).toBe(true)
        expect(Number.isFinite(p.size) && Number.isFinite(p.a)).toBe(true)
        spawnedRenderers.add(`${String(p.renderer.type)}:${p.renderer.props.baseTex ?? p.renderer.props.alphaMaskTex ?? ''}`)
      }
    }
    expect(peak).toBeGreaterThan(8)
    expect(spawnedRenderers.size).toBeGreaterThanOrEqual(2)
  })

  it('simulates all 14 headline Sorceress effects for 0..3s with spawning, zero NaN, and clean shutdown', () => {
    const targets = [
      'fx_ice_frozen_orb',
      'fx_ice_blizzard_missile',
      'fx_ice_icestormfallvar01',
      'fx_ice_glacial_spike',
      'vfx_fireball_trail',
      'vfx_meteor',
      'vfx_ground_fire_firewall',
      'lightning',
      'lightning_lightningstrike',
      'electric_nova_missile',
      'teleportoverlay',
      'energyshield_overlay',
      'fx_ice_shivern_armor',
      'chragedbolt',
    ]
    const parts: PkfxRenderParticle[] = []
    const lights: PkfxLightOutput[] = []

    for (const prefix of targets) {
      const def = findByPrefix(effects, prefix)
      expect(def, `missing effect ${prefix}`).toBeDefined()
      const world = new PkfxWorld(PKFX_BUDGET_2X)
      const inst = world.spawnEffect(prefix, def!, { ...IDENTITY_TRANSFORM, py: 4 }, false, 42)!
      inst.setAttrInt('MissileIndex', 0)
      inst.setAttrFloat('MissileFrames', 25)
      inst.setAttrFloat('MissileSlowFactor', 1)

      let peakVisual = 0
      let peakLights = 0
      for (let f = 0; f < 180; f += 1) {
        if (f < 40) {
          inst.curTransform = { ...IDENTITY_TRANSFORM, px: f * 0.3, py: 4, pz: 0 }
          inst.setAttrFloat('MissileCurrentFrame', f * 0.6)
        } else if (f === 40) {
          world.stopEffect(prefix)
        }
        world.step(1 / 60)
        world.collectRenderables(parts, lights)
        if (parts.length > peakVisual) peakVisual = parts.length
        if (lights.length > peakLights) peakLights = lights.length
        for (let i = 0; i < parts.length; i += 1) {
          const p = parts[i]!
          if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z) || !Number.isFinite(p.exposure)) {
            throw new Error(`Non-finite particle in ${prefix} frame ${String(f)}`)
          }
        }
      }
      expect(peakVisual + peakLights, `${prefix} spawned zero particles/lights`).toBeGreaterThan(0)
      expect(peakVisual, `${prefix} runaway particle blowup`).toBeLessThan(2000)

      // Advance up to 8.5s total after stop to verify graceful expiry
      for (let f = 0; f < 220 && world.instanceCount > 0; f += 1) {
        world.step(0.04)
      }
      expect(world.instanceCount, `${prefix} failed to clean up after stopEffect`).toBe(0)
      expect(world.particleCount, `${prefix} leaked particle counter`).toBe(0)
    }
  })

  it('smoke-tests every single effect in sor.pvfx without throwing or leaking counters', () => {
    const parts: PkfxRenderParticle[] = []
    const lights: PkfxLightOutput[] = []
    const zeroEffects: string[] = []
    for (const def of sorEffects.values()) {
      const world = new PkfxWorld(PKFX_BUDGET_2X)
      const inst = world.spawnEffect(def.id, def, { ...IDENTITY_TRANSFORM, py: 4 }, false, 7)!
      inst.setAttrInt('MissileIndex', 0)
      inst.setAttrFloat('MissileFrames', 20)
      inst.setAttrFloat('MissileSlowFactor', 1)
      let peak = 0
      for (let f = 0; f < 30; f += 1) {
        inst.curTransform = { ...IDENTITY_TRANSFORM, px: f * 0.2, py: 4, pz: 0 }
        inst.setAttrFloat('MissileCurrentFrame', f * 0.5)
        world.step(1 / 30)
        world.collectRenderables(parts, lights)
        if (parts.length + lights.length > peak) peak = parts.length + lights.length
      }
      if (peak === 0) zeroEffects.push(def.id)
      world.killEffect(def.id)
      expect(world.particleCount).toBe(0)
      expect(world.allParticleCount).toBe(0)
    }
    // At least 90% of effects should actively produce renderables with default attributes
    expect(zeroEffects.length, `zero-output effects: ${zeroEffects.join(', ')}`).toBeLessThanOrEqual(7)
  })

  it('emits Lightning and Chain Lightning bolt ribbons when missile advances (XformW2WF)', () => {
    const parts: PkfxRenderParticle[] = []
    const lights: PkfxLightOutput[] = []
    for (const prefix of ['lightning', 'lightning_lightningstrike']) {
      const def = findByPrefix(effects, prefix)
      expect(def, `missing ${prefix}`).toBeDefined()
      const world = new PkfxWorld(PKFX_BUDGET_2X)
      const inst = world.spawnEffect(prefix, def!, { ...IDENTITY_TRANSFORM, py: 2 }, false, 42)!
      for (let f = 0; f < 10; f += 1) {
        inst.curTransform = { ...IDENTITY_TRANSFORM, py: 2, pz: f * 2.5 }
        world.step(1 / 30)
      }
      world.collectRenderables(parts, lights)
      const ribbons = parts.filter((p) => p.renderer.type === 1)
      expect(ribbons.length, `${prefix} must emit ribbon bolt vertices`).toBeGreaterThan(30)
      let minZ = Number.POSITIVE_INFINITY
      let maxZ = Number.NEGATIVE_INFINITY
      for (let i = 0; i < ribbons.length; i += 1) {
        minZ = Math.min(minZ, ribbons[i]!.z)
        maxZ = Math.max(maxZ, ribbons[i]!.z)
      }
      expect(maxZ - minZ, `${prefix} bolt span`).toBeGreaterThan(10)
    }
  })

  it('inherits incoming event Position in XformL2WF so Cold Armors orbit around the caster', () => {
    const def = findByPrefix(effects, 'fx_ice_shivern_armor')
    expect(def).toBeDefined()
    const world = new PkfxWorld(PKFX_BUDGET_2X)
    world.spawnEffect('armor', def!, { ...IDENTITY_TRANSFORM, px: 10, pz: 20 }, false, 77)
    for (let f = 0; f < 30; f += 1) world.step(1 / 30)
    const parts: PkfxRenderParticle[] = []
    const lights: PkfxLightOutput[] = []
    world.collectRenderables(parts, lights)
    const ribbons = parts.filter((p) => p.renderer.type === 1)
    expect(ribbons.length).toBeGreaterThan(10)
    let maxRadius = 0
    for (let i = 0; i < ribbons.length; i += 1) {
      const p = ribbons[i]!
      maxRadius = Math.max(maxRadius, Math.hypot(p.x - 10, p.z - 20))
    }
    expect(maxRadius).toBeGreaterThan(1.5)
  })

  it('emits Hydra ambient fire and fiery ground decal when MonsterState=1', () => {
    const parts: PkfxRenderParticle[] = []
    const lights: PkfxLightOutput[] = []
    for (const prefix of ['vfx_hydra1_ambientfire', 'vfx_hydra1_decal']) {
      const def = findByPrefix(effects, prefix)
      expect(def, `missing ${prefix}`).toBeDefined()
      const world = new PkfxWorld(PKFX_BUDGET_2X)
      const inst = world.spawnEffect(prefix, def!, { ...IDENTITY_TRANSFORM, py: 4 }, true, 99)!
      inst.setAttrInt('MonsterState', 1)
      for (let f = 0; f < 25; f += 1) world.step(1 / 30)
      world.collectRenderables(parts, lights)
      expect(parts.length, `${prefix} must emit particles when MonsterState=1`).toBeGreaterThan(0)
    }
  })

  it('primes displaced radial Nova missiles at spawn origin without velocity spikes or coordinate drift', () => {
    const def = findByPrefix(effects, 'electric_nova_missile')
    expect(def).toBeDefined()
    const world = new PkfxWorld(PKFX_BUDGET_2X)
    const origin = { ...IDENTITY_TRANSFORM, px: 1062.5, py: 1, pz: 205 }
    const midFlight = { ...IDENTITY_TRANSFORM, px: 1062.5, py: 1, pz: 219 }
    const inst = world.spawnEffect('nova', def!, origin, false, 100)!
    inst.setAttrFloat('Fade', 1)
    inst.setAttrInt('MissileIndex', 0)
    inst.setAttrFloat('MissileFrames', 13)
    inst.setAttrFloat('MissileCurrentFrame', 5)
    world.primeInstanceAtOrigin(inst, midFlight)
    expect(inst.prevTransform).toBe(midFlight)
    world.step(1 / 30)
    expect(inst.velX).toBe(0)
    expect(inst.velZ).toBe(0)
    const parts: PkfxRenderParticle[] = []
    const lights: PkfxLightOutput[] = []
    world.collectRenderables(parts, lights)
    const ribbons = parts.filter((p) => p.renderer.type === 1)
    expect(ribbons.length).toBeGreaterThan(8)
    let minX = Number.POSITIVE_INFINITY
    let maxX = Number.NEGATIVE_INFINITY
    for (let i = 0; i < ribbons.length; i += 1) {
      minX = Math.min(minX, ribbons[i]!.x)
      maxX = Math.max(maxX, ribbons[i]!.x)
    }
    expect(maxX - minX).toBeGreaterThan(1.5)
    expect(maxX - minX).toBeLessThan(8.0)
  })
})
