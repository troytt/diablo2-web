import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parsePvfxPack } from '../../../../src/common/d2r-vfx/pkfx-loader.ts'
import { PKFX_BUDGET_2X, PkfxWorld } from '../../../../src/common/d2r-vfx/pkfx-runtime.ts'
import type {
  PkfxEffectDef,
  PkfxLightOutput,
  PkfxRenderParticle,
} from '../../../../src/common/d2r-vfx/pkfx-types.ts'
import {
  validateD2rVfxCatalogManifest,
  type D2rVfxCatalogEntry,
} from '../../../../src/common/d2r-vfx/vfx-manifest.ts'
import {
  D2rVfxBridge,
  MAX_DETACHED_TIMELINE_SEC,
  type D2rVfxBridgeEntity,
} from '../../../../src/client/render/d2r-vfx/d2r-vfx-bridge.ts'
import { worldPxToPkfx } from '../../../../src/client/render/d2r-vfx/vfx-camera.ts'

const ID_TRANSFORM = {
  position: [0, 0, 0] as const,
  orientation: [0, 0, 0, 1] as const,
  scale: [1, 1, 1] as const,
}

describe('D2rVfxBridge attribute preservation regressions', () => {
  it('preserves baked ColorVariantIndex default when entity omits colorVariantIndex', () => {
    const world = new PkfxWorld(PKFX_BUDGET_2X)
    const bridge = new D2rVfxBridge()
    const def: PkfxEffectDef = {
      id: 'spirit_glow',
      attributes: [
        {
          name: 'ColorVariantIndex',
          type: 25,
          defaultF32: [0, 0, 0, 0],
          defaultI32: [4, 0, 0, 0],
          isFloat: false,
        },
      ],
      attribIndexByName: new Map([['ColorVariantIndex', 0]]),
      entrySlots: [],
      eventSlots: [],
      layers: [],
      startEventSlots: [],
    }
    const entry: D2rVfxCatalogEntry = {
      pack: 'dru',
      entities: [{ effectId: 'spirit_glow', hardKillOnDestroy: false, transform: ID_TRANSFORM }],
    }
    const entDefault: D2rVfxBridgeEntity = {
      entityKey: 'u:10:422',
      kind: 'monster',
      key: '422',
      unitId: 10,
      subX: 10,
      subY: 10,
      worldX: 0,
      worldY: 160,
      altitude: 0,
      direction: 0,
      vx: 0,
      vy: 0,
      frame: 0,
      totalFrames: 25,
      entry,
    }
    bridge.syncEntities(world, [entDefault], 1000, () => def)
    const instDefault = world.getInstance('u:10:422#0:spirit_glow')!
    expect(instDefault.attrI32[0]).toBe(4)

    // Explicit colorVariantIndex still overrides the baked default
    const entExplicit: D2rVfxBridgeEntity = {
      ...entDefault,
      entityKey: 'u:11:422',
      unitId: 11,
      colorVariantIndex: 2,
    }
    bridge.syncEntities(world, [entDefault, entExplicit], 1016, () => def)
    const instExplicit = world.getInstance('u:11:422#0:spirit_glow')!
    expect(instExplicit.attrI32[0]).toBe(2)
  })

  it('passes MonsterState=0 on detached DT death timelines instead of clobbering with alive MonsterState=1', () => {
    const world = new PkfxWorld(PKFX_BUDGET_2X)
    const bridge = new D2rVfxBridge()
    const def: PkfxEffectDef = {
      id: 'death_pool',
      attributes: [
        {
          name: 'MonsterState',
          type: 25,
          defaultF32: [0, 0, 0, 0],
          defaultI32: [0, 0, 0, 0],
          isFloat: false,
        },
      ],
      attribIndexByName: new Map([['MonsterState', 0]]),
      entrySlots: [],
      eventSlots: [],
      layers: [],
      startEventSlots: [],
    }
    const dtEntry: D2rVfxCatalogEntry = {
      pack: 'act1',
      entities: [{ effectId: 'death_pool', hardKillOnDestroy: false, transform: ID_TRANSFORM }],
    }
    const dtEnt: D2rVfxBridgeEntity = {
      entityKey: 'tl:m:122:DT:1',
      kind: 'monster',
      key: '122',
      unitId: 122,
      subX: 20,
      subY: 20,
      worldX: 0,
      worldY: 320,
      altitude: 0,
      direction: 0,
      vx: 0,
      vy: 0,
      frame: 0,
      totalFrames: 25,
      detachedOnVanish: true,
      entry: dtEntry,
    }
    const aliveEnt: D2rVfxBridgeEntity = {
      ...dtEnt,
      entityKey: 'u:200:351',
      key: '351',
      unitId: 200,
      detachedOnVanish: undefined,
    }
    bridge.syncEntities(world, [dtEnt, aliveEnt], 1000, () => def)
    const dtInst = world.getInstance('tl:m:122:DT:1#0:death_pool')!
    const aliveInst = world.getInstance('u:200:351#0:death_pool')!
    expect(dtInst.attrI32[0]).toBe(0)
    expect(aliveInst.attrI32[0]).toBe(1)
  })

  it('defaults ColorVariantIndex=2 (level0) for monsters with baked default 0, anchors TargetBone near entity, forwards monsterMode, and keeps MAX_DETACHED_TIMELINE_SEC >= 18', () => {
    expect(MAX_DETACHED_TIMELINE_SEC).toBeGreaterThanOrEqual(18)

    const world = new PkfxWorld(PKFX_BUDGET_2X)
    const bridge = new D2rVfxBridge()
    const def: PkfxEffectDef = {
      id: 'wraith_and_target',
      attributes: [
        { name: 'ColorVariantIndex', type: 25, defaultF32: [0, 0, 0, 0], defaultI32: [0, 0, 0, 0], isFloat: false },
        { name: 'MonsterState', type: 25, defaultF32: [0, 0, 0, 0], defaultI32: [0, 0, 0, 0], isFloat: false },
        { name: 'TargetBone', type: 33, defaultF32: [0, 0, 0, 0], defaultI32: [0, 0, 0, 0], isFloat: true },
      ],
      attribIndexByName: new Map([
        ['ColorVariantIndex', 0],
        ['MonsterState', 1],
        ['TargetBone', 2],
      ]),
      entrySlots: [],
      eventSlots: [],
      layers: [],
      startEventSlots: [],
    }
    const entry: D2rVfxCatalogEntry = {
      pack: 'act4',
      entities: [{ effectId: 'wraith_and_target', hardKillOnDestroy: false, transform: ID_TRANSFORM }],
    }
    const worldX = 16000
    const worldY = 16000
    const [basePx, , basePz] = worldPxToPkfx(worldX, worldY, 0)
    const entDefault: D2rVfxBridgeEntity = {
      entityKey: 'u:300:243',
      kind: 'monster',
      key: '243',
      unitId: 300,
      subX: 500,
      subY: 500,
      worldX,
      worldY,
      altitude: 0,
      direction: 8,
      vx: 0,
      vy: 0,
      frame: 0,
      totalFrames: 25,
      monsterMode: 11,
      entry,
    }
    const entExplicitTarget: D2rVfxBridgeEntity = {
      ...entDefault,
      entityKey: 'u:301:243',
      unitId: 301,
      targetBoneWorldX: worldX + 32,
      targetBoneWorldY: worldY + 16,
      targetBoneAltitude: 24,
    }
    bridge.syncEntities(world, [entDefault, entExplicitTarget], 1000, () => def)

    const instDefault = world.getInstance('u:300:243#0:wraith_and_target')!
    expect(instDefault.attrI32[0]).toBe(2) // ColorVariantIndex 0 -> 2 (level0) on monsters
    expect(instDefault.attrI32[4]).toBe(11) // MonsterState from explicit monsterMode
    // Default TargetBone is anchored near entity in world space (never at origin (0,0,0)!)
    const tbX = instDefault.attrF32[8]!
    const tbY = instDefault.attrF32[9]!
    const tbZ = instDefault.attrF32[10]!
    expect(Math.hypot(tbX - basePx, tbZ - basePz)).toBeLessThan(10)
    expect(tbY).toBeCloseTo(4.5, 4)

    // Explicit TargetBone world coords map accurately into Pkfx feet
    const instExp = world.getInstance('u:301:243#0:wraith_and_target')!
    const [expTbX, expTbY, expTbZ] = worldPxToPkfx(worldX + 32, worldY + 16, 24)
    expect(instExp.attrF32[8]).toBeCloseTo(expTbX, 4)
    expect(instExp.attrF32[9]).toBeCloseTo(expTbY, 4)
    expect(instExp.attrF32[10]).toBeCloseTo(expTbZ, 4)
  })
})

const VFX_ROOT = resolve(process.cwd(), 'public/d2r-vfx')
const HAS_BAKED_PACKS =
  existsSync(resolve(VFX_ROOT, 'catalog.json')) &&
  existsSync(resolve(VFX_ROOT, 'packs/dru.pvfx')) &&
  existsSync(resolve(VFX_ROOT, 'packs/act1.pvfx')) &&
  existsSync(resolve(VFX_ROOT, 'packs/act4.pvfx'))

describe.skipIf(!HAS_BAKED_PACKS)('Baked-pack bridge regressions (Spirit of Barbs, Arach DT, Wraith wrists, Diablo hands)', () => {
  it('renders Spirit of Barbs (monsters[422]) and Arach DT slime pool (monsterTimelines[122].DT) with >0 particles through D2rVfxBridge', () => {
    const catalog = validateD2rVfxCatalogManifest(
      JSON.parse(readFileSync(resolve(VFX_ROOT, 'catalog.json'), 'utf8')) as unknown,
    )
    const druPack = parsePvfxPack(new Uint8Array(readFileSync(resolve(VFX_ROOT, 'packs/dru.pvfx'))))
    const act1Pack = parsePvfxPack(new Uint8Array(readFileSync(resolve(VFX_ROOT, 'packs/act1.pvfx'))))
    const resolveDef = (pack: string, effectId: string): PkfxEffectDef | null => {
      if (pack === 'dru') return druPack.get(effectId) ?? null
      if (pack === 'act1') return act1Pack.get(effectId) ?? null
      return null
    }

    const parts: PkfxRenderParticle[] = []
    const lights: PkfxLightOutput[] = []

    // 1. Druid Spirit of Barbs ambient glow (ColorVariantIndex default = 4)
    const sobEntry = catalog.monsters?.['422']
    expect(sobEntry).toBeDefined()
    const wSob = new PkfxWorld(PKFX_BUDGET_2X)
    const bSob = new D2rVfxBridge()
    const sobEnt: D2rVfxBridgeEntity = {
      entityKey: 'u:422:422',
      kind: 'monster',
      key: '422',
      unitId: 422,
      subX: 20,
      subY: 20,
      worldX: 0,
      worldY: 320,
      altitude: 0,
      direction: 0,
      vx: 0,
      vy: 0,
      frame: 0,
      totalFrames: 25,
      entry: sobEntry!,
    }
    let peakSob = 0
    for (let f = 0; f < 45; f += 1) {
      bSob.syncEntities(wSob, [sobEnt], 1000 + f * 33, resolveDef)
      wSob.step(1 / 30)
      wSob.collectRenderables(parts, lights)
      if (parts.length > peakSob) peakSob = parts.length
    }
    expect(peakSob, 'Spirit of Barbs (monsters[422]) must emit > 0 particles through D2rVfxBridge').toBeGreaterThan(0)

    // 2. Arach DT death slime pool (MonsterState = 0 on detached DT timeline)
    const arachDtEntry = catalog.monsterTimelines?.['122']?.DT
    expect(arachDtEntry).toBeDefined()
    const wArach = new PkfxWorld(PKFX_BUDGET_2X)
    const bArach = new D2rVfxBridge()
    const arachEnt: D2rVfxBridgeEntity = {
      entityKey: 'tl:m:122:DT:1',
      kind: 'monster',
      key: '122',
      unitId: 122,
      subX: 20,
      subY: 20,
      worldX: 0,
      worldY: 320,
      altitude: 0,
      direction: 0,
      vx: 0,
      vy: 0,
      frame: 0,
      totalFrames: 25,
      detachedOnVanish: true,
      entry: arachDtEntry!,
    }
    let peakArach = 0
    for (let f = 0; f < 60; f += 1) {
      bArach.syncEntities(wArach, f === 0 ? [arachEnt] : [], 1000 + f * 33, resolveDef)
      wArach.step(1 / 30)
      wArach.collectRenderables(parts, lights)
      if (parts.length > peakArach) peakArach = parts.length
    }
    expect(peakArach, 'Arach DT slime pool (monsterTimelines[122].DT) must emit > 0 particles through D2rVfxBridge').toBeGreaterThan(0)
  })

  it('activates Wraith wrists via ColorVariantIndex=2 and anchors Diablo lightning hands near entity through D2rVfxBridge', () => {
    const act1Pack = parsePvfxPack(new Uint8Array(readFileSync(resolve(VFX_ROOT, 'packs/act1.pvfx'))))
    const act4Pack = parsePvfxPack(new Uint8Array(readFileSync(resolve(VFX_ROOT, 'packs/act4.pvfx'))))
    const resolveDef = (pack: string, effectId: string): PkfxEffectDef | null => {
      if (pack === 'act1') return act1Pack.get(effectId) ?? null
      if (pack === 'act4') return act4Pack.get(effectId) ?? null
      return null
    }

    const parts: PkfxRenderParticle[] = []
    const lights: PkfxLightOutput[] = []

    // 1. Wraith wrist glow emits > 0 without explicit colorVariantIndex
    const wraithEntry: D2rVfxCatalogEntry = {
      pack: 'act1',
      entities: [
        { effectId: 'vfx_wraith1_neutral_lwrist_37aa72', hardKillOnDestroy: false, transform: ID_TRANSFORM },
        { effectId: 'vfx_wraith1_neutral_rwrist_dcdbac', hardKillOnDestroy: false, transform: ID_TRANSFORM },
      ],
    }
    const wWraith = new PkfxWorld(PKFX_BUDGET_2X)
    const bWraith = new D2rVfxBridge()
    const wraithEnt: D2rVfxBridgeEntity = {
      entityKey: 'u:38:38',
      kind: 'monster',
      key: '38',
      unitId: 38,
      subX: 100,
      subY: 100,
      worldX: 0,
      worldY: 1600,
      altitude: 0,
      direction: 0,
      vx: 0,
      vy: 0,
      frame: 0,
      totalFrames: 25,
      entry: wraithEntry,
    }
    let peakWraith = 0
    for (let f = 0; f < 45; f += 1) {
      bWraith.syncEntities(wWraith, [wraithEnt], 1000 + f * 33, resolveDef)
      wWraith.step(1 / 30)
      wWraith.collectRenderables(parts, lights)
      if (parts.length > peakWraith) peakWraith = parts.length
    }
    expect(peakWraith, 'Wraith wrist ambient must emit > 0 via default ColorVariantIndex=2').toBeGreaterThan(0)

    // 2. Diablo lightning hands far from origin must stay anchored near Diablo (never stretch to (0,0,0)!)
    const diabloWorldX = 16000
    const diabloWorldY = 16000
    const [basePx, , basePz] = worldPxToPkfx(diabloWorldX, diabloWorldY, 0)
    const handsEntry: D2rVfxCatalogEntry = {
      pack: 'act4',
      entities: [{ effectId: 'diablo_lightning_hands_ce881e', hardKillOnDestroy: false, transform: ID_TRANSFORM }],
    }
    const wHands = new PkfxWorld(PKFX_BUDGET_2X)
    const bHands = new D2rVfxBridge()
    const diabloEnt: D2rVfxBridgeEntity = {
      entityKey: 'tl:m:243:S1:1',
      kind: 'monster',
      key: '243',
      unitId: 243,
      subX: 500,
      subY: 500,
      worldX: diabloWorldX,
      worldY: diabloWorldY,
      altitude: 0,
      direction: 8,
      vx: 0,
      vy: 0,
      frame: 0,
      totalFrames: 25,
      entry: handsEntry,
    }
    let peakHands = 0
    let maxDist = 0
    for (let f = 0; f < 30; f += 1) {
      bHands.syncEntities(wHands, [diabloEnt], 1000 + f * 33, resolveDef)
      wHands.step(1 / 30)
      wHands.collectRenderables(parts, lights)
      if (parts.length > peakHands) peakHands = parts.length
      for (let i = 0; i < parts.length; i += 1) {
        const d = Math.hypot(parts[i]!.x - basePx, parts[i]!.z - basePz)
        if (d > maxDist) maxDist = d
      }
    }
    expect(peakHands, 'diablo_lightning_hands must emit > 0 particles through D2rVfxBridge').toBeGreaterThan(0)
    expect(maxDist, 'diablo_lightning_hands particles must stay anchored near Diablo, not stretch to origin').toBeLessThan(30)
  })
})
