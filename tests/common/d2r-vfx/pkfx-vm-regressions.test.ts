import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parsePvfxPack } from '../../../src/common/d2r-vfx/pkfx-loader.ts'
import {
  DEFAULT_VIEW_FRAME,
  IDENTITY_TRANSFORM,
  PKFX_BUDGET_2X,
  PkfxLayerPool,
  PkfxWorld,
} from '../../../src/common/d2r-vfx/pkfx-runtime.ts'
import {
  PkfxStreamKind,
  type PkfxCompiledBlob,
  type PkfxEffectDef,
  type PkfxFieldDecl,
  type PkfxLayerDecl,
  type PkfxLightOutput,
  type PkfxRenderParticle,
  type PkfxSampler,
} from '../../../src/common/d2r-vfx/pkfx-types.ts'
import {
  PkfxVm,
  resolvePkfxIntrinsicId,
  type PkfxVmExecContext,
} from '../../../src/common/d2r-vfx/pkfx-vm.ts'

function op4(idx: number, bank: number, typ: number): number[] {
  return [idx & 0xff, (idx >> 8) & 0xff, bank & 0xff, typ & 0xff]
}

function u16(v: number): number[] {
  return [v & 0xff, (v >> 8) & 0xff]
}

const VOID4 = [0xff, 0xff, 0xff, 0xff]

function fDecl(id: number, type: number, lanes: number): PkfxFieldDecl {
  return { id, type, lanes, flags: 1, isConst: false, constI32: null, constF32: null }
}

function makeVmHarness(
  fields: PkfxFieldDecl[],
  bytecode: number[],
  cpF32Vals: readonly (readonly [number, number, number, number])[],
  streams: readonly { kind: PkfxStreamKind; index: number; lanes: number }[],
  intrinsics: readonly string[],
  outEventNames: readonly string[] = [],
  samplers: readonly PkfxSampler[] = [],
): { pool: PkfxLayerPool; vm: PkfxVm; blob: PkfxCompiledBlob; ctx: PkfxVmExecContext } {
  const outEventDefs = outEventNames.map((name) => ({
    name,
    flags: 0,
    payloads: [],
    payloadIndexByName: new Map<string, number>(),
  }))
  const layer: PkfxLayerDecl = {
    index: 0,
    name: 'RegressionTest',
    inEvents: [],
    outEvents: outEventNames.map((_, i) => i),
    stageMask: 0x21,
    isRibbon: false,
    isVisible: true,
    fields,
    attribs: [],
    inEvent: null,
    outEventDefs,
    outEventToSlot: new Int16Array(outEventNames.map((_, i) => i)),
    samplers,
    renderers: [],
    spawn: null,
    evolve: null,
    lifeRatioField: -1,
    invLifeField: -1,
    flagsField: -1,
    effectIdField: -1,
    ribbonIdField: -1,
    ribbonPrevIdField: -1,
    onDeathEventIdx: -1,
  }
  const effect: PkfxEffectDef = {
    id: 'regression_test',
    attributes: [],
    attribIndexByName: new Map(),
    entrySlots: [],
    eventSlots: outEventNames.map((name) => ({ name, emitterLayerIdx: 0, receiverLayerIndices: [] })),
    layers: [layer],
    startEventSlots: [],
  }
  const cpBuf = new ArrayBuffer(Math.max(1, cpF32Vals.length) * 16)
  const cpF32 = new Float32Array(cpBuf)
  const cpI32 = new Int32Array(cpBuf)
  for (let i = 0; i < cpF32Vals.length; i += 1) {
    const v = cpF32Vals[i]!
    cpF32[i * 4] = v[0]
    cpF32[i * 4 + 1] = v[1]
    cpF32[i * 4 + 2] = v[2]
    cpF32[i * 4 + 3] = v[3]
  }
  const blob: PkfxCompiledBlob = {
    stage: 5,
    insnCount: 0,
    regConst: 4,
    regInst: 4,
    regSimd: 16,
    cpCount: cpF32Vals.length,
    bytecode: new Uint8Array([0x7c, 0x00, ...bytecode, 0x7d]),
    cpF32,
    cpI32,
    streams: streams.map((s) => ({ ...s, isLayerAttrib: false })),
    intrinsics,
    intrinsicIds: new Uint8Array(intrinsics.map((nm) => resolvePkfxIntrinsicId(nm))),
  }
  const pool = new PkfxLayerPool(layer)
  pool.allocate(1, 12345, 1)
  const vm = new PkfxVm()
  let uid = 10
  const ctx: PkfxVmExecContext = {
    effect,
    layer,
    fieldViews: pool.fieldViews,
    particleIndex: 0,
    particleUid: 1,
    effectUid: 1,
    attrF32: new Float32Array(4),
    attrI32: new Int32Array(4),
    dt: 1 / 30,
    sceneDt: 1 / 30,
    age: 0.1,
    running: true,
    teleporting: false,
    prevTransform: IDENTITY_TRANSFORM,
    curTransform: IDENTITY_TRANSFORM,
    spawnT: 1,
    velX: 0,
    velY: 0,
    velZ: 0,
    view: DEFAULT_VIEW_FRAME,
    rngState: 12345,
    incomingPayload: null,
    killed: false,
    nextAllocUid: () => {
      uid += 1
      return uid
    },
    emittedPackets: [],
  }
  return { pool, vm, blob, ctx }
}

describe('PkfxVm adversarial regressions (Generate period & SceneIntersect ground rays)', () => {
  it('treats generate_int2 arg2 as period/spacing (delta / period), not rate (delta * period)', () => {
    // Call generate(state=[0.5f, 0], delta=0.03, period=0.01, min=0, max=1, pCtxS)
    // Expected: acc = 0.5 + 0.03 / 0.01 = 3.5 -> spawns 3 events (seq=3), remainder acc=0.5
    const fields = [fDecl(7, 26, 2)] // field 0: int2 generator state
    const streams = [
      { kind: PkfxStreamKind.Field, index: 0, lanes: 2 },
      { kind: PkfxStreamKind.ContextS, index: 0, lanes: 1 },
      { kind: PkfxStreamKind.RandCtx, index: 0, lanes: 1 },
      { kind: PkfxStreamKind.OutEvent, index: 0, lanes: 1 },
    ]
    const intrs = [
      'generate_int2_float_float_float_float_pCtxS',
      'particleEvent:initPayload_int_int3_pCtxS',
      'particleEvent:kick_int_RandCtx_pCtxS',
    ]
    // cp0: delta=0.03, cp1: period=0.01, cp2: zero=0, cp3: one=1
    const cp: (readonly [number, number, number, number])[] = [
      [0.03, 0, 0, 0],
      [0.01, 0, 0, 0],
      [0, 0, 0, 0],
      [1, 0, 0, 0],
    ]
    const bc = [
      // v0:i2 = LD s[0:state]
      0x69, ...op4(0, 0x60, 0x1b), ...u16(0),
      // v1:ptr = LD s[1:pCtxS]
      0x69, ...op4(1, 0x60, 0x00), ...u16(1),
      // v2:i3 = CALL generate(v0, cp0=0.03, cp1=0.01, cp2=0, cp3=1, v1)
      0x7b, 0x00, ...u16(0xffff), ...u16(0), 6, ...op4(2, 0x60, 0x1c),
      0x00, ...op4(0, 0x60, 0x1b),
      0x00, ...op4(0, 0x00, 0x20),
      0x00, ...op4(1, 0x00, 0x20),
      0x00, ...op4(2, 0x00, 0x20),
      0x00, ...op4(3, 0x00, 0x20),
      0x00, ...op4(1, 0x60, 0x00),
      // v3:i1 = CALL s[3:Out].initPayload(cp2=0, v2, v1)
      0x7b, 0x00, ...u16(3), ...u16(1), 3, ...op4(3, 0x60, 0x1a),
      0x00, ...op4(2, 0x00, 0x1a),
      0x00, ...op4(2, 0x60, 0x1c),
      0x00, ...op4(1, 0x60, 0x00),
      // v4:ptr = LD s[2:RandCtx]
      0x69, ...op4(4, 0x60, 0x00), ...u16(2),
      // CALL s[3:Out].kick(v3, v4, v1)
      0x7b, 0x00, ...u16(3), ...u16(2), 3, ...VOID4,
      0x00, ...op4(3, 0x60, 0x1a),
      0x00, ...op4(4, 0x60, 0x00),
      0x00, ...op4(1, 0x60, 0x00),
      // ST s[0:state] <- v2.xy
      0x6a, ...op4(2, 0x60, 0x1b), ...u16(0),
    ]

    const { pool, vm, blob, ctx } = makeVmHarness(fields, bc, cp, streams, intrs, ['__e_Signal'])
    // Seed state.x = 0.5f (0x3f000000), seq = 0
    pool.fields[0]!.f32[0] = 0.5
    pool.fields[0]!.i32[1] = 0
    vm.execute(blob, ctx)

    expect(ctx.emittedPackets.length).toBe(1)
    expect(ctx.emittedPackets[0]!.count).toBe(3)
    expect(pool.fields[0]!.i32[1]).toBe(3)

    // Large spacing (period=10.0, delta=5.0): 1st step yields 0 events (acc=0.5), 2nd step yields 1 event (acc=1.0)
    const cpLarge: (readonly [number, number, number, number])[] = [
      [5.0, 0, 0, 0],
      [10.0, 0, 0, 0],
      [0, 0, 0, 0],
      [1, 0, 0, 0],
    ]
    const h2 = makeVmHarness(fields, bc, cpLarge, streams, intrs, ['__e_Signal'])
    h2.pool.fields[0]!.f32[0] = 0
    h2.pool.fields[0]!.i32[1] = 0
    h2.vm.execute(h2.blob, h2.ctx)
    expect(h2.ctx.emittedPackets.length).toBe(0)
    expect(h2.pool.fields[0]!.i32[1]).toBe(0)

    h2.vm.execute(h2.blob, h2.ctx)
    expect(h2.ctx.emittedPackets.length).toBe(1)
    expect(h2.ctx.emittedPackets[0]!.count).toBe(1)
    expect(h2.pool.fields[0]!.i32[1]).toBe(1)
  })

  it('does not falsely collide with y=0 ground plane on zero-length or upward rays in SceneIntersect', () => {
    const fields = [fDecl(7, 34, 4)] // field 0: float4 intersect result
    const streams = [
      { kind: PkfxStreamKind.Field, index: 0, lanes: 4 },
      { kind: PkfxStreamKind.SceneCtx, index: 0, lanes: 1 },
    ]
    const intrs = ['scene.intersect_float3_float3_float_bool_int_SceneCtx']
    const runRay = (
      origin: readonly [number, number, number],
      dir: readonly [number, number, number],
      maxDist: number,
    ): readonly [number, number, number, number] => {
      const cp: (readonly [number, number, number, number])[] = [
        [origin[0], origin[1], origin[2], 0],
        [dir[0], dir[1], dir[2], 0],
        [maxDist, 0, 0, 0],
        [0, 0, 0, 0],
      ]
      const bc = [
        0x69, ...op4(0, 0x60, 0x00), ...u16(1),
        0x7b, 0x00, ...u16(0xffff), ...u16(0), 6, ...op4(1, 0x60, 0x23),
        0x00, ...op4(0, 0x00, 0x22),
        0x00, ...op4(1, 0x00, 0x22),
        0x00, ...op4(2, 0x00, 0x20),
        0x00, ...op4(3, 0x00, 0x02),
        0x00, ...op4(3, 0x00, 0x1a),
        0x00, ...op4(0, 0x60, 0x00),
        0x6a, ...op4(1, 0x60, 0x23), ...u16(0),
      ]
      const { pool, vm, blob, ctx } = makeVmHarness(fields, bc, cp, streams, intrs)
      vm.execute(blob, ctx)
      const f = pool.fields[0]!.f32
      return [f[0]!, f[1]!, f[2]!, f[3]!]
    }

    // Frame-0 zero-dt ray at ground (0,0,0) pointing up (0,1,0) with maxDist=0 must MISS (+Infinity)
    const zeroRay = runRay([0, 0, 0], [0, 1, 0], 0)
    expect(Number.isFinite(zeroRay[3])).toBe(false)

    // Upward spray from ground (0,0,0) pointing up (0,1,0) with maxDist=5 must MISS (+Infinity)
    const upRay = runRay([0, 0, 0], [0, 1, 0], 5)
    expect(Number.isFinite(upRay[3])).toBe(false)

    // Authentic downward ray from y=2 hitting y=0 within maxDist=5 must HIT at t=2
    const downRay = runRay([1, 2, 3], [0, -1, 0], 5)
    expect(downRay[0]).toBeCloseTo(1, 5)
    expect(downRay[1]).toBeCloseTo(0, 5)
    expect(downRay[2]).toBeCloseTo(3, 5)
    expect(downRay[3]).toBeCloseTo(2, 5)
  })

  it('normalizes VectorFieldSample3 Bridson curl across octaves and produces non-zero curl at integer coordinates', () => {
    const fields = [fDecl(7, 33, 3)] // field 0: float3 sampled curl output
    const streams = [
      { kind: PkfxStreamKind.Field, index: 0, lanes: 3 },
      { kind: PkfxStreamKind.Sampler, index: 0, lanes: 1 },
      { kind: PkfxStreamKind.SceneCtx, index: 0, lanes: 1 },
    ]
    const intrs = ['samplerVectorField:sample_float3_SceneCtx']
    const bc = [
      // v0 = LD s[2:SceneCtx]
      0x69, ...op4(0, 0x60, 0x00), ...u16(2),
      // v1:f3 = CALL s[1:turb].sample(cp0:pos, v0:SceneCtx)
      0x7b, 0x00, ...u16(1), ...u16(0), 2, ...op4(1, 0x60, 0x22),
      0x00, ...op4(0, 0x00, 0x22),
      0x00, ...op4(0, 0x60, 0x00),
      // ST s[0:field0] <- v1
      0x6a, ...op4(1, 0x60, 0x22), ...u16(0),
    ]

    const sampleRms = (octaves: number, intensity: number, scale: number, gain: number): { rms: number; max: number; atInt: number } => {
      const turb: PkfxSampler = {
        kind: 9,
        name: '__sampler_turb',
        intensity,
        scale,
        frequency: 4,
        octaves,
        roughness: 0.5,
        gain,
        flags: 0,
        axisScale: [1, 1, 1],
        animSpeed: 0,
        seed: 7,
      }
      let sumSq = 0
      let maxMag = 0
      const samples = 200
      for (let i = 0; i < samples; i += 1) {
        const cp: (readonly [number, number, number, number])[] = [[i * 0.37, 3.0 + (i % 7) * 0.23, (i % 5) * 0.41, 0]]
        const { pool, vm, blob, ctx } = makeVmHarness(fields, bc, cp, streams, intrs, [], [turb])
        vm.execute(blob, ctx)
        const f = pool.fields[0]!.f32
        const mag = Math.hypot(f[0]!, f[1]!, f[2]!)
        expect(Number.isFinite(mag)).toBe(true)
        sumSq += mag * mag
        if (mag > maxMag) maxMag = mag
      }
      // Exact integer coordinate (2, 3, 0) must still yield non-zero Perlin curl (unlike smoothstep value noise)
      const hInt = makeVmHarness(fields, bc, [[2, 3, 0, 0]], streams, intrs, [], [turb])
      hInt.vm.execute(hInt.blob, hInt.ctx)
      const fi = hInt.pool.fields[0]!.f32
      const atInt = Math.hypot(fi[0]!, fi[1]!, fi[2]!)
      return { rms: Math.sqrt(sumSq / samples), max: maxMag, atInt }
    }

    const oct1 = sampleRms(1, 1, 1, 0.5)
    const oct4 = sampleRms(4, 1, 1, 0.5)
    const jav = sampleRms(4, 4, 1, 0.5)

    // Octave normalization keeps 4-octave RMS consistent with 1-octave RMS (no octave-frequency explosion)
    expect(oct1.rms).toBeGreaterThan(0.35)
    expect(oct1.rms).toBeLessThan(0.9)
    expect(oct4.rms).toBeGreaterThan(0.35)
    expect(oct4.rms).toBeLessThan(0.9)
    expect(oct4.max).toBeLessThan(2.0)
    // Spatial wavelength (intensity=4) scales spatial cells rather than multiplying output amplitude by 4x
    expect(jav.rms).toBeLessThan(1.0)
    expect(oct4.atInt).toBeGreaterThan(0.05)
  })

  it('guards VectorFieldSample3 and VectorFieldSample4 against non-finite sampler fields, coordinates, and time', () => {
    const fields = [fDecl(7, 33, 3)]
    const streams = [
      { kind: PkfxStreamKind.Field, index: 0, lanes: 3 },
      { kind: PkfxStreamKind.Sampler, index: 0, lanes: 1 },
      { kind: PkfxStreamKind.SceneCtx, index: 0, lanes: 1 },
    ]
    const bc3 = [
      0x69, ...op4(0, 0x60, 0x00), ...u16(2),
      0x7b, 0x00, ...u16(1), ...u16(0), 2, ...op4(1, 0x60, 0x22),
      0x00, ...op4(0, 0x00, 0x22),
      0x00, ...op4(0, 0x60, 0x00),
      0x6a, ...op4(1, 0x60, 0x22), ...u16(0),
    ]
    const bc4 = [
      0x69, ...op4(0, 0x60, 0x00), ...u16(2),
      0x7b, 0x00, ...u16(1), ...u16(0), 3, ...op4(1, 0x60, 0x22),
      0x00, ...op4(0, 0x00, 0x22),
      0x00, ...op4(1, 0x00, 0x20),
      0x00, ...op4(0, 0x60, 0x00),
      0x6a, ...op4(1, 0x60, 0x22), ...u16(0),
    ]
    const baseTurb: Extract<PkfxSampler, { kind: 9 }> = {
      kind: 9,
      name: '__sampler_turb',
      intensity: 1,
      scale: 1,
      frequency: 2,
      octaves: 3,
      roughness: 0.5,
      gain: 0.5,
      flags: 0,
      axisScale: [1, 1, 1],
      animSpeed: 1,
      seed: 17,
    }

    const cases: readonly {
      readonly label: string
      readonly sample4: boolean
      readonly turb: Extract<PkfxSampler, { kind: 9 }>
      readonly pos: readonly [number, number, number]
      readonly time?: number
    }[] = [
      { label: 'intensity=0', sample4: false, turb: { ...baseTurb, intensity: 0 }, pos: [1.2, 3.4, 5.6] },
      { label: 'intensity=-5', sample4: false, turb: { ...baseTurb, intensity: -5 }, pos: [1.2, 3.4, 5.6] },
      { label: 'intensity=NaN', sample4: false, turb: { ...baseTurb, intensity: Number.NaN }, pos: [1.2, 3.4, 5.6] },
      { label: 'intensity=+Inf', sample4: false, turb: { ...baseTurb, intensity: Number.POSITIVE_INFINITY }, pos: [1.2, 3.4, 5.6] },
      { label: 'scale=0', sample4: false, turb: { ...baseTurb, scale: 0 }, pos: [1.2, 3.4, 5.6] },
      { label: 'scale=-2', sample4: false, turb: { ...baseTurb, scale: -2 }, pos: [1.2, 3.4, 5.6] },
      { label: 'scale=NaN', sample4: false, turb: { ...baseTurb, scale: Number.NaN }, pos: [1.2, 3.4, 5.6] },
      { label: 'scale=+Inf', sample4: false, turb: { ...baseTurb, scale: Number.POSITIVE_INFINITY }, pos: [1.2, 3.4, 5.6] },
      { label: 'scale=-Inf', sample4: false, turb: { ...baseTurb, scale: Number.NEGATIVE_INFINITY }, pos: [1.2, 3.4, 5.6] },
      { label: 'frequency=0', sample4: false, turb: { ...baseTurb, frequency: 0 }, pos: [1.2, 3.4, 5.6] },
      { label: 'frequency=-3', sample4: false, turb: { ...baseTurb, frequency: -3 }, pos: [1.2, 3.4, 5.6] },
      { label: 'frequency=+Inf', sample4: false, turb: { ...baseTurb, frequency: Number.POSITIVE_INFINITY }, pos: [1.2, 3.4, 5.6] },
      { label: 'frequency=+Inf&intensity=+Inf', sample4: false, turb: { ...baseTurb, frequency: Number.POSITIVE_INFINITY, intensity: Number.POSITIVE_INFINITY }, pos: [1.2, 3.4, 5.6] },
      { label: 'octaves=0', sample4: false, turb: { ...baseTurb, octaves: 0 }, pos: [1.2, 3.4, 5.6] },
      { label: 'octaves=12', sample4: false, turb: { ...baseTurb, octaves: 12 }, pos: [1.2, 3.4, 5.6] },
      { label: 'roughness=NaN', sample4: false, turb: { ...baseTurb, roughness: Number.NaN }, pos: [1.2, 3.4, 5.6] },
      { label: 'gain=+Inf', sample4: false, turb: { ...baseTurb, gain: Number.POSITIVE_INFINITY }, pos: [1.2, 3.4, 5.6] },
      { label: 'axisScale=NaN', sample4: false, turb: { ...baseTurb, axisScale: [Number.NaN, 1, 1] }, pos: [1.2, 3.4, 5.6] },
      { label: 'axisScale=+Inf', sample4: false, turb: { ...baseTurb, axisScale: [Number.POSITIVE_INFINITY, 1, 1] }, pos: [1.2, 3.4, 5.6] },
      { label: 'pos=+-1e6', sample4: false, turb: { ...baseTurb, octaves: 12 }, pos: [1e6, -1e6, 1e6] },
      { label: 'pos=NaN', sample4: false, turb: baseTurb, pos: [Number.NaN, 1, 2] },
      { label: 'pos=+Inf', sample4: false, turb: baseTurb, pos: [Number.POSITIVE_INFINITY, 1, 2] },
      { label: 'sample4 time=NaN', sample4: true, turb: baseTurb, pos: [1, 2, 3], time: Number.NaN },
      { label: 'sample4 time=+Inf', sample4: true, turb: baseTurb, pos: [1, 2, 3], time: Number.POSITIVE_INFINITY },
      { label: 'sample4 animSpeed=NaN', sample4: true, turb: { ...baseTurb, animSpeed: Number.NaN }, pos: [1, 2, 3], time: 1.5 },
      { label: 'sample4 animSpeed=+Inf', sample4: true, turb: { ...baseTurb, animSpeed: Number.POSITIVE_INFINITY }, pos: [1, 2, 3], time: 1.5 },
    ]

    for (let i = 0; i < cases.length; i += 1) {
      const c = cases[i]!
      const cp: (readonly [number, number, number, number])[] = [
        [c.pos[0], c.pos[1], c.pos[2], 0],
        [c.time ?? 0, 0, 0, 0],
      ]
      const intr = c.sample4
        ? 'samplerVectorField:sample_float3_float_SceneCtx'
        : 'samplerVectorField:sample_float3_SceneCtx'
      const { pool, vm, blob, ctx } = makeVmHarness(
        fields,
        c.sample4 ? bc4 : bc3,
        cp,
        streams,
        [intr],
        [],
        [c.turb],
      )
      vm.execute(blob, ctx)
      const f = pool.fields[0]!.f32
      expect(Number.isFinite(f[0]!), `${c.label}: x must be finite, got ${String(f[0])}`).toBe(true)
      expect(Number.isFinite(f[1]!), `${c.label}: y must be finite, got ${String(f[1])}`).toBe(true)
      expect(Number.isFinite(f[2]!), `${c.label}: z must be finite, got ${String(f[2])}`).toBe(true)
    }
  })
})

const PACKS_DIR = resolve(process.cwd(), 'public/d2r-vfx/packs')
const HAS_PACKS =
  existsSync(resolve(PACKS_DIR, 'common.pvfx')) &&
  existsSync(resolve(PACKS_DIR, 'act1.pvfx')) &&
  existsSync(resolve(PACKS_DIR, 'act3.pvfx'))

describe.skipIf(!HAS_PACKS)('Baked-pack regressions for Generate period & SceneIntersect ground collisions', () => {
  it('emits visible ribbon/liquid particles for bloodmana, willowisp_attack1, and foulcrow_death_bloodspray_2', () => {
    const cases: readonly { readonly pack: string; readonly effectId: string; readonly py: number }[] = [
      { pack: 'common', effectId: 'vfx_bloodmana_9d34fc', py: 0 },
      { pack: 'act3', effectId: 'vfx_willowisp_attack1_224e00', py: 0 },
      { pack: 'act1', effectId: 'vfx_foulcrow_death_bloodspray_2_b3ec6c', py: 1.5 },
    ]
    const parts: PkfxRenderParticle[] = []
    const lights: PkfxLightOutput[] = []

    for (let ci = 0; ci < cases.length; ci += 1) {
      const c = cases[ci]!
      const pack = parsePvfxPack(new Uint8Array(readFileSync(resolve(PACKS_DIR, `${c.pack}.pvfx`))))
      const def = pack.get(c.effectId)
      expect(def, `${c.pack}:${c.effectId} must exist`).toBeDefined()
      const world = new PkfxWorld(PKFX_BUDGET_2X)
      world.spawnEffect(c.effectId, def!, { ...IDENTITY_TRANSFORM, py: c.py }, false, 42)
      let peakVis = 0
      for (let f = 0; f < 60; f += 1) {
        world.step(1 / 30)
        world.collectRenderables(parts, lights)
        if (parts.length > peakVis) peakVis = parts.length
      }
      expect(peakVis, `${c.pack}:${c.effectId} must emit > 0 visual particles`).toBeGreaterThan(0)
    }
  })

  it('produces bounded Bridson curl-noise amplitudes and coherent lightning ribbons on lightning_javelin, lightning_6923ac, and diablolightning_missile', () => {
    const commonPath = resolve(PACKS_DIR, 'common.pvfx')
    const act4Path = resolve(PACKS_DIR, 'act4.pvfx')
    if (!existsSync(commonPath) || !existsSync(act4Path)) return
    const commonPack = parsePvfxPack(new Uint8Array(readFileSync(commonPath)))
    const act4Pack = parsePvfxPack(new Uint8Array(readFileSync(act4Path)))

    const measureRibbon = (
      def: PkfxEffectDef,
      targetLayerIdx: number,
    ): { readonly maxDevY: number; readonly maxStep: number; readonly revX: number; readonly vertCount: number } => {
      const world = new PkfxWorld(PKFX_BUDGET_2X)
      const inst = world.spawnEffect(def.id, def, { ...IDENTITY_TRANSFORM, py: 3 }, false, 42)!
      inst.setAttrFloat('Fade', 1)
      inst.setAttrFloat('AnimationRate', 1)
      inst.setAttrFloat('MissileFrames', 25)
      for (let f = 1; f <= 12; f += 1) {
        inst.curTransform = { ...IDENTITY_TRANSFORM, px: f * 1.2, py: 3, pz: 0 }
        inst.setAttrFloat('MissileCurrentFrame', f)
        world.step(0.04)
      }
      const parts: PkfxRenderParticle[] = []
      const lights: PkfxLightOutput[] = []
      world.collectRenderables(parts, lights)
      const targetLayer = def.layers[targetLayerIdx]!
      const targetRen = targetLayer.renderers.find((r) => r.type === 1)!
      const byEmit = new Map<number, PkfxRenderParticle[]>()
      for (let i = 0; i < parts.length; i += 1) {
        const p = parts[i]!
        if (p.renderer !== targetRen) continue
        let arr = byEmit.get(p.ribbonEmitterId)
        if (arr === undefined) {
          arr = []
          byEmit.set(p.ribbonEmitterId, arr)
        }
        arr.push(p)
      }
      let maxDevY = 0
      let maxStep = 0
      let maxRevX = 0
      let vertCount = 0
      for (const arr of byEmit.values()) {
        arr.sort((a, b) => a.ribbonSeq - b.ribbonSeq)
        if (arr.length > vertCount) vertCount = arr.length
        let rev = 0
        for (let i = 0; i < arr.length; i += 1) {
          const cur = arr[i]!
          const dy = Math.abs(cur.y - 3)
          if (dy > maxDevY) maxDevY = dy
          if (i > 0) {
            const prev = arr[i - 1]!
            const step = Math.hypot(cur.x - prev.x, cur.y - prev.y, cur.z - prev.z)
            if (step > maxStep) maxStep = step
            if (cur.x - prev.x < -0.5) rev += 1
          }
        }
        if (rev > maxRevX) maxRevX = rev
      }
      world.killEffect(def.id)
      return { maxDevY, maxStep, revX: maxRevX, vertCount }
    }

    // 1. Amazon Lightning Fury (lightning_javelin_67f862 L14): coherent bolt, zero tangled wireframe scribbles
    const jav = measureRibbon(commonPack.get('lightning_javelin_67f862')!, 14)
    expect(jav.vertCount).toBeGreaterThanOrEqual(10)
    expect(jav.maxDevY).toBeGreaterThan(0.05)
    expect(jav.maxDevY).toBeLessThan(1.5)
    expect(jav.maxStep).toBeLessThan(2.0)
    expect(jav.revX).toBeLessThanOrEqual(1)

    // 2. Lightning / Sentry / Willowisp (lightning_6923ac L20): coherent outer arc, zero backward wireframe folds
    const ltng = measureRibbon(commonPack.get('lightning_6923ac')!, 20)
    expect(ltng.vertCount).toBeGreaterThanOrEqual(10)
    expect(ltng.maxDevY).toBeGreaterThan(0.1)
    expect(ltng.maxDevY).toBeLessThan(1.5)
    expect(ltng.maxStep).toBeLessThan(2.5)
    expect(ltng.revX).toBeLessThanOrEqual(1)

    // 3. Diablo Red Lightning Hose (diablolightning_missile_36b827 L18): retains vivid non-collapsed jaggedness
    const diab = measureRibbon(act4Pack.get('diablolightning_missile_36b827')!, 18)
    expect(diab.vertCount).toBeGreaterThanOrEqual(8)
    expect(diab.maxDevY).toBeGreaterThan(0.08)
    expect(diab.maxDevY).toBeLessThan(1.5)
  })
})
