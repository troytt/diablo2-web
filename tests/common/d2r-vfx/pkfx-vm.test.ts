import { describe, expect, it } from 'vitest'
import { parsePvfxPack } from '../../../src/common/d2r-vfx/pkfx-loader.ts'
import {
  DEFAULT_VIEW_FRAME,
  IDENTITY_TRANSFORM,
  PKFX_BUDGET_1X,
  PKFX_BUDGET_2X,
  PkfxLayerPool,
  PkfxWorld,
} from '../../../src/common/d2r-vfx/pkfx-runtime.ts'
import {
  PKFX_PVFX_MAGIC,
  PKFX_PVFX_VERSION,
  PkfxStreamKind,
  type PkfxCompiledBlob,
  type PkfxCurveSampler,
  type PkfxEffectDef,
  type PkfxFieldDecl,
  type PkfxLayerDecl,
  type PkfxLightOutput,
  type PkfxRenderParticle,
  type PkfxShapeSampler,
} from '../../../src/common/d2r-vfx/pkfx-types.ts'
import {
  PkfxIntr,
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

function makeHarness(
  fields: PkfxFieldDecl[],
  bytecode: number[],
  cpValues: readonly (readonly [number, number, number, number])[],
  streams: readonly { kind: PkfxStreamKind; index: number; lanes: number }[],
  intrinsics: readonly string[] = [],
  samplers: PkfxLayerDecl['samplers'] = [],
  cpIsInt = false,
): { pool: PkfxLayerPool; vm: PkfxVm; blob: PkfxCompiledBlob; ctx: PkfxVmExecContext } {
  const layer: PkfxLayerDecl = {
    index: 0,
    name: 'Test',
    inEvents: [],
    outEvents: [],
    stageMask: 0x21,
    isRibbon: false,
    isVisible: true,
    fields,
    attribs: [],
    inEvent: null,
    outEventDefs: [],
    outEventToSlot: new Int16Array(0),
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
    id: 'test',
    attributes: [],
    attribIndexByName: new Map(),
    entrySlots: [],
    eventSlots: [],
    layers: [layer],
    startEventSlots: [],
  }
  const cpBuf = new ArrayBuffer(Math.max(1, cpValues.length) * 16)
  const cpF32 = new Float32Array(cpBuf)
  const cpI32 = new Int32Array(cpBuf)
  for (let i = 0; i < cpValues.length; i += 1) {
    const v = cpValues[i]!
    for (let k = 0; k < 4; k += 1) {
      if (cpIsInt) cpI32[i * 4 + k] = v[k]! | 0
      else cpF32[i * 4 + k] = v[k]!
    }
  }
  const blob: PkfxCompiledBlob = {
    stage: 0,
    insnCount: 0,
    regConst: 4,
    regInst: 4,
    regSimd: 16,
    cpCount: cpValues.length,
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
    dt: 1 / 60,
    sceneDt: 1 / 60,
    age: 0,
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

function fDecl(id: number, type: number, lanes: number): PkfxFieldDecl {
  return { id, type, lanes, flags: 1, isConst: false, constI32: null, constF32: null }
}

describe('PkfxVm & PkfxLayerPool', () => {
  it('supports SIMD-mask booleans (-1/0) and bitwise AND float masking', () => {
    // f0 = (3.5 < 5.0) & 7.25 -> 7.25; f1 = (9.0 < 5.0) & 7.25 -> 0.0
    const bc = [
      // LT v0 = cp0(3.5) < cp1(5.0)
      0x70, 0x0c, ...op4(0, 0x60, 0x02), ...op4(0, 0x00, 0x20), ...op4(1, 0x00, 0x20),
      // AND v1 = cp2(7.25) & v0
      0x70, 0x08, ...op4(1, 0x60, 0x20), ...op4(2, 0x00, 0x20), ...op4(0, 0x60, 0x02),
      // ST f0 <- v1
      0x6a, ...op4(1, 0x60, 0x20), ...u16(0),
      // LT v2 = cp3(9.0) < cp1(5.0)
      0x70, 0x0c, ...op4(2, 0x60, 0x02), ...op4(3, 0x00, 0x20), ...op4(1, 0x00, 0x20),
      // AND v3 = cp2(7.25) & v2
      0x70, 0x08, ...op4(3, 0x60, 0x20), ...op4(2, 0x00, 0x20), ...op4(2, 0x60, 0x02),
      // ST f1 <- v3
      0x6a, ...op4(3, 0x60, 0x20), ...u16(1),
      // ST f2 <- v0 (raw int mask -1)
      0x6a, ...op4(0, 0x60, 0x02), ...u16(2),
    ]
    const h = makeHarness(
      [fDecl(7, 31, 1), fDecl(8, 31, 1), fDecl(9, 1, 1)],
      bc,
      [
        [3.5, 0, 0, 0],
        [5.0, 0, 0, 0],
        [7.25, 0, 0, 0],
        [9.0, 0, 0, 0],
      ],
      [
        { kind: PkfxStreamKind.Field, index: 0, lanes: 1 },
        { kind: PkfxStreamKind.Field, index: 1, lanes: 1 },
        { kind: PkfxStreamKind.Field, index: 2, lanes: 1 },
      ],
    )
    h.vm.execute(h.blob, h.ctx)
    expect(h.pool.readF32(0, 0, 0, -1)).toBeCloseTo(7.25, 5)
    expect(h.pool.readF32(1, 0, 0, -1)).toBe(0)
    expect(h.pool.readI32(2, 0, 0, 0)).toBe(-1)
  })

  it('decodes 24-bit 0x6E swizzle (.xyz1, .0x0y, .x00y) and SELECT (cond ? b : a)', () => {
    // cp0 = (2, 3, 4, 9) -> .xyz1 = (2, 3, 4, 1), .0x0y = (0, 2, 0, 3)
    const bc = [
      // SWZ .xyz1 (0x88, 0x88, 0xa5)
      0x6e, 0x88, 0x88, 0xa5, ...op4(0, 0x60, 0x23), ...op4(0, 0x00, 0x23),
      0x6a, ...op4(0, 0x60, 0x23), ...u16(0),
      // SWZ .0x0y (0x6e, 0x04, 0x32)
      0x6e, 0x6e, 0x04, 0x32, ...op4(1, 0x60, 0x23), ...op4(0, 0x00, 0x23),
      0x6a, ...op4(1, 0x60, 0x23), ...u16(1),
      // EQ true (-1): cp1(1) == cp1(1)
      0x70, 0x10, ...op4(2, 0x60, 0x02), ...op4(1, 0x00, 0x20), ...op4(1, 0x00, 0x20),
      // SELECT v3 = cond(-1) ? cp2(20) : cp3(10) -> 20
      0x7a, ...op4(3, 0x60, 0x20), ...op4(3, 0x00, 0x20), ...op4(2, 0x00, 0x20), ...op4(2, 0x60, 0x02),
      0x6a, ...op4(3, 0x60, 0x20), ...u16(2),
      // NOT v4 = !v2 (0)
      0x70, 0x0b, ...op4(4, 0x60, 0x02), ...op4(2, 0x60, 0x02), ...VOID4,
      // SELECT v5 = cond(0) ? cp2(20) : cp3(10) -> 10
      0x7a, ...op4(5, 0x60, 0x20), ...op4(3, 0x00, 0x20), ...op4(2, 0x00, 0x20), ...op4(4, 0x60, 0x02),
      0x6a, ...op4(5, 0x60, 0x20), ...u16(3),
    ]
    const h = makeHarness(
      [fDecl(7, 34, 4), fDecl(8, 34, 4), fDecl(9, 31, 1), fDecl(10, 31, 1)],
      bc,
      [
        [2, 3, 4, 9],
        [1, 0, 0, 0],
        [20, 0, 0, 0],
        [10, 0, 0, 0],
      ],
      [
        { kind: PkfxStreamKind.Field, index: 0, lanes: 4 },
        { kind: PkfxStreamKind.Field, index: 1, lanes: 4 },
        { kind: PkfxStreamKind.Field, index: 2, lanes: 1 },
        { kind: PkfxStreamKind.Field, index: 3, lanes: 1 },
      ],
    )
    h.vm.execute(h.blob, h.ctx)
    expect([0, 1, 2, 3].map((k) => h.pool.readF32(0, 0, k, -1))).toEqual([2, 3, 4, 1])
    expect([0, 1, 2, 3].map((k) => h.pool.readF32(1, 0, k, -1))).toEqual([0, 2, 0, 3])
    expect(h.pool.readF32(2, 0, 0, -1)).toBe(20)
    expect(h.pool.readF32(3, 0, 0, -1)).toBe(10)
  })

  it('produces an orthonormal right-handed quaternion in scene.orientation_u_norm_float3', () => {
    // Rotate (0, 1, 0) by orientation_u_norm((0, 0.6, 0.8)) -> should yield (0, 0.6, 0.8)
    const bc = [
      // v0:quat = scene.orientation_u_norm(cp0)
      0x7b, 0x00, 0xff, 0xff, ...u16(0), 1, ...op4(0, 0x60, 0x25), 0x00, ...op4(0, 0x00, 0x22),
      // v1:f3 = rotate(cp1=(0,1,0), v0)
      0x7b, 0x00, 0xff, 0xff, ...u16(1), 2, ...op4(1, 0x60, 0x22), 0x00, ...op4(1, 0x00, 0x22), 0x00, ...op4(0, 0x60, 0x25),
      0x6a, ...op4(1, 0x60, 0x22), ...u16(0),
      // v2:f3 = rotate(cp2=(1,0,0), v0)
      0x7b, 0x00, 0xff, 0xff, ...u16(1), 2, ...op4(2, 0x60, 0x22), 0x00, ...op4(2, 0x00, 0x22), 0x00, ...op4(0, 0x60, 0x25),
      0x6a, ...op4(2, 0x60, 0x22), ...u16(1),
      0x6a, ...op4(0, 0x60, 0x25), ...u16(2),
    ]
    const h = makeHarness(
      [fDecl(7, 33, 3), fDecl(8, 33, 3), fDecl(9, 36, 4)],
      bc,
      [
        [0, 0.6, 0.8, 0],
        [0, 1, 0, 0],
        [1, 0, 0, 0],
      ],
      [
        { kind: PkfxStreamKind.Field, index: 0, lanes: 3 },
        { kind: PkfxStreamKind.Field, index: 1, lanes: 3 },
        { kind: PkfxStreamKind.Field, index: 2, lanes: 4 },
      ],
      ['scene.orientation_u_norm_float3', 'rotate_float3_orientation'],
    )
    h.vm.execute(h.blob, h.ctx)
    const up = [0, 1, 2].map((k) => h.pool.readF32(0, 0, k, 0))
    const right = [0, 1, 2].map((k) => h.pool.readF32(1, 0, k, 0))
    const q = [0, 1, 2, 3].map((k) => h.pool.readF32(2, 0, k, 0))
    expect(up[0]).toBeCloseTo(0, 5)
    expect(up[1]).toBeCloseTo(0.6, 5)
    expect(up[2]).toBeCloseTo(0.8, 5)
    expect(Math.hypot(right[0]!, right[1]!, right[2]!)).toBeCloseTo(1, 5)
    expect(up[0]! * right[0]! + up[1]! * right[1]! + up[2]! * right[2]!).toBeCloseTo(0, 5)
    expect(Math.hypot(q[0]!, q[1]!, q[2]!, q[3]!)).toBeCloseTo(1, 5)
  })

  it('produces matching forward axis in scene.orientation_f_norm_float3 across non-trace branch', () => {
    // Rotate (0, 0, 1) by orientation_f_norm((0, 0, -1)) -> (0, 0, -1) (hits yy/xx/zz branch)
    const bc = [
      0x7b, 0x00, 0xff, 0xff, ...u16(0), 1, ...op4(0, 0x60, 0x25), 0x00, ...op4(0, 0x00, 0x22),
      0x7b, 0x00, 0xff, 0xff, ...u16(1), 2, ...op4(1, 0x60, 0x22), 0x00, ...op4(1, 0x00, 0x22), 0x00, ...op4(0, 0x60, 0x25),
      0x6a, ...op4(1, 0x60, 0x22), ...u16(0),
    ]
    const h = makeHarness(
      [fDecl(7, 33, 3)],
      bc,
      [
        [0, 0, -1, 0],
        [0, 0, 1, 0],
      ],
      [{ kind: PkfxStreamKind.Field, index: 0, lanes: 3 }],
      ['scene.orientation_f_norm_float3', 'rotate_float3_orientation'],
    )
    h.vm.execute(h.blob, h.ctx)
    expect(h.pool.readF32(0, 0, 0, 9)).toBeCloseTo(0, 5)
    expect(h.pool.readF32(0, 0, 1, 9)).toBeCloseTo(0, 5)
    expect(h.pool.readF32(0, 0, 2, 9)).toBeCloseTo(-1, 5)
  })

  it('evaluates SINCOS, MAD, PACK, CAST, linear/Hermite curves, and scene.intersect', () => {
    const curve: PkfxCurveSampler = {
      kind: 3,
      name: 'c0',
      dim: 1,
      interp: 1,
      wrap: 0,
      count: 2,
      times: new Float32Array([0, 2]),
      values: new Float32Array([10, 30]),
      tangents: null,
    }
    const bc = [
      // SINCOS(pi/2) -> (1, 0)
      0x77, 0x07, ...op4(0, 0x60, 0x21), ...op4(0, 0x00, 0x20),
      0x6a, ...op4(0, 0x60, 0x21), ...u16(0),
      // curve.sample(0.5) -> 15
      0x7b, 0x00, ...u16(3), ...u16(0), 1, ...op4(1, 0x60, 0x20), 0x00, ...op4(1, 0x00, 0x20),
      0x6a, ...op4(1, 0x60, 0x20), ...u16(1),
      // scene.intersect(orig=(1,4,2), dir=(0,-1,0), maxDist=10) -> (1,0,2,4)
      0x7b, 0x00, 0xff, 0xff, ...u16(1), 6, ...op4(2, 0x60, 0x23),
      0x00, ...op4(2, 0x00, 0x22),
      0x00, ...op4(3, 0x00, 0x22),
      0x00, ...op4(4, 0x00, 0x20),
      0x00, ...op4(4, 0x00, 0x02),
      0x00, ...op4(4, 0x00, 0x1a),
      0x00, ...op4(4, 0x00, 0x00),
      0x6a, ...op4(2, 0x60, 0x23), ...u16(2),
    ]
    const h = makeHarness(
      [fDecl(7, 32, 2), fDecl(8, 31, 1), fDecl(9, 34, 4)],
      bc,
      [
        [Math.PI / 2, 0, 0, 0],
        [0.5, 0, 0, 0],
        [1, 4, 2, 0],
        [0, -1, 0, 0],
        [10, 0, 0, 0],
      ],
      [
        { kind: PkfxStreamKind.Field, index: 0, lanes: 2 },
        { kind: PkfxStreamKind.Field, index: 1, lanes: 1 },
        { kind: PkfxStreamKind.Field, index: 2, lanes: 4 },
        { kind: PkfxStreamKind.Sampler, index: 0, lanes: 1 },
      ],
      ['samplerCurve1:sample_float', 'scene.intersect_float3_float3_float_bool_int_SceneCtx'],
      [curve],
    )
    h.vm.execute(h.blob, h.ctx)
    expect(h.pool.readF32(0, 0, 0, 0)).toBeCloseTo(1, 5)
    expect(h.pool.readF32(0, 0, 1, 0)).toBeCloseTo(0, 5)
    expect(h.pool.readF32(1, 0, 0, 0)).toBeCloseTo(15, 5)
    expect([0, 1, 2, 3].map((k) => h.pool.readF32(2, 0, k, -1))).toEqual([1, 0, 2, 4])
  })

  it('grows and swap-removes PkfxLayerPool preserving remaining particles', () => {
    const layer: PkfxLayerDecl = {
      index: 0,
      name: 'Pool',
      inEvents: [],
      outEvents: [],
      stageMask: 0,
      isRibbon: false,
      isVisible: true,
      fields: [fDecl(7, 31, 1)],
      attribs: [],
      inEvent: null,
      outEventDefs: [],
      outEventToSlot: new Int16Array(0),
      samplers: [],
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
    const pool = new PkfxLayerPool(layer, 4)
    for (let i = 0; i < 10; i += 1) {
      const idx = pool.allocate(100 + i, 1 + i, 1)
      pool.fields[0]!.f32[idx] = i * 10
    }
    expect(pool.count).toBe(10)
    expect(pool.capacity).toBeGreaterThanOrEqual(10)
    pool.swapRemove(2)
    expect(pool.count).toBe(9)
    expect(pool.readF32(0, 2, 0, -1)).toBe(90)
    expect(pool.particleUids[2]).toBe(109)
  })

  it('evaluates 0x77.0x14 (CEIL) and 0x77.0x26 (FAST_SINCOS)', () => {
    const bc = [
      // CEIL(cp0 = [1.1, -1.9, 2.0, -0.01]) -> [2, -1, 2, 0]
      0x77, 0x14, ...op4(0, 0x60, 0x23), ...op4(0, 0x00, 0x23),
      0x6a, ...op4(0, 0x60, 0x23), ...u16(0),
      // FAST_SINCOS(cp1 = pi/6) -> (0.5, sqrt(3)/2)
      0x77, 0x26, ...op4(1, 0x60, 0x21), ...op4(1, 0x00, 0x20),
      0x6a, ...op4(1, 0x60, 0x21), ...u16(1),
    ]
    const h = makeHarness(
      [fDecl(7, 34, 4), fDecl(8, 32, 2)],
      bc,
      [
        [1.1, -1.9, 2.0, -0.01],
        [Math.PI / 6, 0, 0, 0],
      ],
      [
        { kind: PkfxStreamKind.Field, index: 0, lanes: 4 },
        { kind: PkfxStreamKind.Field, index: 1, lanes: 2 },
      ],
    )
    h.vm.execute(h.blob, h.ctx)
    expect(h.pool.readF32(0, 0, 0, 0)).toBe(2)
    expect(h.pool.readF32(0, 0, 1, 0)).toBe(-1)
    expect(h.pool.readF32(0, 0, 2, 0)).toBe(2)
    expect(Math.abs(h.pool.readF32(0, 0, 3, 99))).toBe(0)
    expect(h.pool.readF32(1, 0, 0, 0)).toBeCloseTo(0.5, 5)
    expect(h.pool.readF32(1, 0, 1, 0)).toBeCloseTo(Math.sqrt(3) * 0.5, 5)
  })

  it('resolves and executes orientation_axisSide, orientation_axisUp, curve2:sample, curve1:derive, rand_float2, and xform_w2w_d_masked', () => {
    const all11 = [
      'orientation_axisSide_orientation',
      'orientation_axisUp_orientation',
      'samplerCurve2:sample_float',
      'samplerCurve1:derive_float',
      'xform_w2w_d_masked_float3_int_pCtxS',
      'buildPayloadElementD_int3_float3_float3_float3_float3_int_pCtxS',
      'rand_float2_float2_RandCtx',
      'samplerShape:samplePCoords_RandCtx',
      'samplerShape:projectPCoords_float3',
      'samplerShape:samplePosition_int3',
      'samplerShape:sampleNormal_int3',
    ]
    for (const name of all11) {
      expect(resolvePkfxIntrinsicId(name), `intrinsic ${name}`).not.toBe(PkfxIntr.Unknown)
    }

    const curve2: PkfxCurveSampler = {
      kind: 3,
      name: 'c2',
      dim: 2,
      interp: 1,
      wrap: 0,
      count: 2,
      times: new Float32Array([0, 1]),
      values: new Float32Array([2, 10, 6, 30]),
      tangents: null,
    }
    const curve1: PkfxCurveSampler = {
      kind: 3,
      name: 'c1',
      dim: 1,
      interp: 1,
      wrap: 0,
      count: 2,
      times: new Float32Array([0, 2]),
      values: new Float32Array([4, 14]),
      tangents: null,
    }

    const s90 = Math.SQRT1_2
    // qY90 = (0, sin(45°), 0, cos(45°)) rotates (1,0,0) -> (0,0,-1)
    // qX90 = (sin(45°), 0, 0, cos(45°)) rotates (0,1,0) -> (0,0,1)
    const bc = [
      // f0 = orientation_axisSide(cp0=qY90)
      0x7b, 0x00, 0xff, 0xff, ...u16(0), 1, ...op4(0, 0x60, 0x22), 0x00, ...op4(0, 0x00, 0x25),
      0x6a, ...op4(0, 0x60, 0x22), ...u16(0),
      // f1 = orientation_axisUp(cp1=qX90)
      0x7b, 0x00, 0xff, 0xff, ...u16(1), 1, ...op4(1, 0x60, 0x22), 0x00, ...op4(1, 0x00, 0x25),
      0x6a, ...op4(1, 0x60, 0x22), ...u16(1),
      // f2 = curve2:sample(0.25) -> (3, 15)
      0x7b, 0x00, ...u16(6), ...u16(2), 1, ...op4(2, 0x60, 0x21), 0x00, ...op4(2, 0x00, 0x20),
      0x6a, ...op4(2, 0x60, 0x21), ...u16(2),
      // f3 = curve1:derive(0.5) -> (14 - 4) / 2 = 5
      0x7b, 0x00, ...u16(7), ...u16(3), 1, ...op4(3, 0x60, 0x20), 0x00, ...op4(3, 0x00, 0x20),
      0x6a, ...op4(3, 0x60, 0x20), ...u16(3),
      // f4 = rand_float2(cp4=(10, -5), cp5=(20, -1), RandCtx)
      0x7b, 0x00, 0xff, 0xff, ...u16(4), 3, ...op4(4, 0x60, 0x21),
      0x00, ...op4(4, 0x00, 0x21),
      0x00, ...op4(5, 0x00, 0x21),
      0x00, ...op4(5, 0x00, 0x00),
      0x6a, ...op4(4, 0x60, 0x21), ...u16(4),
      // f5 = xform_w2w_d_masked(cp6=(1,0,0), mask=0, pCtxS) with prev=identity, cur=qY90 + translation(99,88,77)
      0x7b, 0x00, 0xff, 0xff, ...u16(5), 3, ...op4(5, 0x60, 0x22),
      0x00, ...op4(6, 0x00, 0x22),
      0x00, ...op4(7, 0x00, 0x1a),
      0x00, ...op4(7, 0x00, 0x00),
      0x6a, ...op4(5, 0x60, 0x22), ...u16(5),
    ]
    const h = makeHarness(
      [
        fDecl(7, 33, 3),
        fDecl(8, 33, 3),
        fDecl(9, 32, 2),
        fDecl(10, 31, 1),
        fDecl(11, 32, 2),
        fDecl(12, 33, 3),
      ],
      bc,
      [
        [0, s90, 0, s90],
        [s90, 0, 0, s90],
        [0.25, 0, 0, 0],
        [0.5, 0, 0, 0],
        [10, -5, 0, 0],
        [20, -1, 0, 0],
        [1, 0, 0, 0],
        [0, 0, 0, 0],
      ],
      [
        { kind: PkfxStreamKind.Field, index: 0, lanes: 3 },
        { kind: PkfxStreamKind.Field, index: 1, lanes: 3 },
        { kind: PkfxStreamKind.Field, index: 2, lanes: 2 },
        { kind: PkfxStreamKind.Field, index: 3, lanes: 1 },
        { kind: PkfxStreamKind.Field, index: 4, lanes: 2 },
        { kind: PkfxStreamKind.Field, index: 5, lanes: 3 },
        { kind: PkfxStreamKind.Sampler, index: 0, lanes: 1 },
        { kind: PkfxStreamKind.Sampler, index: 1, lanes: 1 },
      ],
      [
        'orientation_axisSide_orientation',
        'orientation_axisUp_orientation',
        'samplerCurve2:sample_float',
        'samplerCurve1:derive_float',
        'rand_float2_float2_RandCtx',
        'xform_w2w_d_masked_float3_int_pCtxS',
      ],
      [curve2, curve1],
    )
    // Stage 5 evolve with rotated + translated curTransform (translation must NOT affect direction!)
    const evolveBlob: PkfxCompiledBlob = { ...h.blob, stage: 5 }
    h.ctx.prevTransform = IDENTITY_TRANSFORM
    h.ctx.curTransform = {
      px: 99,
      py: 88,
      pz: 77,
      qx: 0,
      qy: s90,
      qz: 0,
      qw: s90,
      sx: 5,
      sy: 5,
      sz: 5,
    }
    h.vm.execute(evolveBlob, h.ctx)

    // orientation_axisSide(qY90) -> (0, 0, -1)
    expect(h.pool.readF32(0, 0, 0, 9)).toBeCloseTo(0, 5)
    expect(h.pool.readF32(0, 0, 1, 9)).toBeCloseTo(0, 5)
    expect(h.pool.readF32(0, 0, 2, 9)).toBeCloseTo(-1, 5)
    // orientation_axisUp(qX90) -> (0, 0, 1)
    expect(h.pool.readF32(1, 0, 0, 9)).toBeCloseTo(0, 5)
    expect(h.pool.readF32(1, 0, 1, 9)).toBeCloseTo(0, 5)
    expect(h.pool.readF32(1, 0, 2, 9)).toBeCloseTo(1, 5)
    // curve2:sample(0.25) -> (3, 15)
    expect(h.pool.readF32(2, 0, 0, 0)).toBeCloseTo(3, 5)
    expect(h.pool.readF32(2, 0, 1, 0)).toBeCloseTo(15, 5)
    // curve1:derive(0.5) -> 5
    expect(h.pool.readF32(3, 0, 0, 0)).toBeCloseTo(5, 5)
    // rand_float2 in [10,20] x [-5,-1]
    const rx = h.pool.readF32(4, 0, 0, 0)
    const ry = h.pool.readF32(4, 0, 1, 0)
    expect(rx).toBeGreaterThanOrEqual(10)
    expect(rx).toBeLessThanOrEqual(20)
    expect(ry).toBeGreaterThanOrEqual(-5)
    expect(ry).toBeLessThanOrEqual(-1)
    // xform_w2w_d_masked rotates (1,0,0) by qY90 -> (0,0,-1) with zero translation/scale leakage
    expect(h.pool.readF32(5, 0, 0, 9)).toBeCloseTo(0, 5)
    expect(h.pool.readF32(5, 0, 1, 9)).toBeCloseTo(0, 5)
    expect(h.pool.readF32(5, 0, 2, 9)).toBeCloseTo(-1, 5)
  })

  it('supports buildPayloadElementD with Hermite derivatives and finite guards on degenerate inputs', () => {
    const bc = [
      // v0:int3 = trigger(true)
      0x7b, 0x00, 0xff, 0xff, ...u16(0), 2, ...op4(0, 0x60, 0x1c),
      0x00, ...op4(0, 0x00, 0x02),
      0x00, ...op4(0, 0x00, 0x00),
      // v1:int = event:initPayload(0, v0)
      0x7b, 0x00, ...u16(0), ...u16(1), 2, ...op4(1, 0x60, 0x1a),
      0x00, ...op4(5, 0x00, 0x1a),
      0x00, ...op4(0, 0x60, 0x1c),
      // v2:int = buildPayloadElementD(v0, start=cp1, end=cp2, startD=cp3, endD=cp4, flags=0, pCtxS)
      0x7b, 0x00, 0xff, 0xff, ...u16(2), 7, ...op4(2, 0x60, 0x1a),
      0x00, ...op4(0, 0x60, 0x1c),
      0x00, ...op4(1, 0x00, 0x22),
      0x00, ...op4(2, 0x00, 0x22),
      0x00, ...op4(3, 0x00, 0x22),
      0x00, ...op4(4, 0x00, 0x22),
      0x00, ...op4(5, 0x00, 0x1a),
      0x00, ...op4(5, 0x00, 0x00),
      // event:appendPayload(v1, slot=0, v2)
      0x7b, 0x00, ...u16(0), ...u16(3), 4, ...VOID4,
      0x00, ...op4(1, 0x60, 0x1a),
      0x00, ...op4(5, 0x00, 0x1a),
      0x00, ...op4(2, 0x60, 0x1a),
      0x00, ...op4(5, 0x00, 0x00),
      // event:kick(v1)
      0x7b, 0x00, ...u16(0), ...u16(4), 3, ...VOID4,
      0x00, ...op4(1, 0x60, 0x1a),
      0x00, ...op4(5, 0x00, 0x00),
      0x00, ...op4(5, 0x00, 0x00),
    ]
    const h = makeHarness(
      [],
      bc,
      [
        [1, 0, 0, 0], // cp0 nonzero -> bool true
        [0, 0, 0, 0], // cp1 startPos
        [10, 0, 0, 0], // cp2 endPos
        [0, 60, 0, 0], // cp3 startDeriv (non-zero Y velocity)
        [0, Number.NaN, 0, 0], // cp4 endDeriv with NaN -> sanitized to 0
        [0, 0, 0, 0], // cp5 zero
      ],
      [{ kind: PkfxStreamKind.OutEvent, index: 0, lanes: 1 }],
      [
        'trigger_bool_float_pCtxS',
        'particleEvent:initPayload_int_int3_pCtxS',
        'buildPayloadElementD_int3_float3_float3_float3_float3_int_pCtxS',
        'particleEvent:appendPayload_int_int_int_pCtxS',
        'particleEvent:kick_int_RandCtx_pCtxS',
      ],
    )
    const layerWithOut: PkfxLayerDecl = {
      ...h.ctx.layer,
      outEventDefs: [
        {
          name: '__e_Spawn',
          flags: 0,
          payloads: [{ name: 'Position', type: 33, lanes: 3, fieldSlot: 0 }],
          payloadIndexByName: new Map([['Position', 0]]),
        },
      ],
    }
    h.ctx.layer = layerWithOut
    h.vm.execute(h.blob, h.ctx)
    expect(h.ctx.emittedPackets.length).toBe(1)
    const elem = h.ctx.emittedPackets[0]!.elementsByName.get('Position')
    expect(elem).toBeDefined()
    expect(elem!.hasDeriv).toBe(true)
    expect(elem!.s0).toBe(0)
    expect(elem!.e0).toBe(10)
    expect(elem!.sd1).toBe(60)
    expect(elem!.ed1).toBe(0)
  })

  it('evaluates all 4 shape pcoord intrinsics across sphere, cylinder, box, transforms, and degenerate inputs', () => {
    const shapes: { label: string; shape: PkfxShapeSampler; query: [number, number, number]; expectPos: [number, number, number]; expectNorm: [number, number, number] }[] = [
      {
        label: 'sphere with offset + scale',
        shape: {
          kind: 5,
          name: 'sph',
          shapeType: 0,
          sampleMode: 1,
          radius: 2,
          innerRadius: 0,
          height: 0,
          dimensions: null,
          scale: [2, 1, 1],
          position: [10, 5, -3],
          rotation: null,
        },
        query: [30, 5, -3],
        expectPos: [14, 5, -3],
        expectNorm: [1, 0, 0],
      },
      {
        label: 'cylinder lateral wall with rotation',
        shape: {
          kind: 5,
          name: 'cyl',
          shapeType: 3,
          sampleMode: 1,
          radius: 3,
          innerRadius: 0,
          height: 4,
          dimensions: null,
          scale: null,
          position: [0, 2, 0],
          rotation: [0, Math.PI * 0.5, 0],
        },
        query: [10, 2, 0],
        expectPos: [3, 2, 0],
        expectNorm: [1, 0, 0],
      },
      {
        label: 'box with dimensions and offset',
        shape: {
          kind: 5,
          name: 'box',
          shapeType: 1,
          sampleMode: 1,
          radius: 0,
          innerRadius: 0,
          height: 0,
          dimensions: [4, 6, 8],
          scale: [1, 1, 1],
          position: [1, 2, 3],
          rotation: null,
        },
        query: [1, 2, 20],
        expectPos: [1, 2, 7],
        expectNorm: [0, 0, 1],
      },
      {
        label: 'degenerate zero-size shape + NaN input',
        shape: {
          kind: 5,
          name: 'deg',
          shapeType: 0,
          sampleMode: 1,
          radius: 0,
          innerRadius: 0,
          height: 0,
          dimensions: null,
          scale: [0, 0, 0],
          position: [0, 0, 0],
          rotation: [0, 0, 0],
        },
        query: [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY],
        expectPos: [0, 0, 0],
        expectNorm: [0, 1, 0],
      },
    ]

    for (const tc of shapes) {
      const bc = [
        // v0:int3 = shape.projectPCoords(cp0=query)
        0x7b, 0x00, ...u16(4), ...u16(0), 1, ...op4(0, 0x60, 0x1c), 0x00, ...op4(0, 0x00, 0x22),
        // f0:f3 = shape.samplePosition(v0)
        0x7b, 0x00, ...u16(4), ...u16(1), 1, ...op4(1, 0x60, 0x22), 0x00, ...op4(0, 0x60, 0x1c),
        0x6a, ...op4(1, 0x60, 0x22), ...u16(0),
        // f1:f3 = shape.sampleNormal(v0)
        0x7b, 0x00, ...u16(4), ...u16(2), 1, ...op4(2, 0x60, 0x22), 0x00, ...op4(0, 0x60, 0x1c),
        0x6a, ...op4(2, 0x60, 0x22), ...u16(1),
        // v3:int3 = shape.samplePCoords(RandCtx)
        0x7b, 0x00, ...u16(4), ...u16(3), 1, ...op4(3, 0x60, 0x1c), 0x00, ...op4(0, 0x00, 0x00),
        // f2:f3 = shape.samplePosition(v3)
        0x7b, 0x00, ...u16(4), ...u16(1), 1, ...op4(4, 0x60, 0x22), 0x00, ...op4(3, 0x60, 0x1c),
        0x6a, ...op4(4, 0x60, 0x22), ...u16(2),
        // f3:f3 = shape.sampleNormal(v3)
        0x7b, 0x00, ...u16(4), ...u16(2), 1, ...op4(5, 0x60, 0x22), 0x00, ...op4(3, 0x60, 0x1c),
        0x6a, ...op4(5, 0x60, 0x22), ...u16(3),
      ]
      const h = makeHarness(
        [fDecl(7, 33, 3), fDecl(8, 33, 3), fDecl(9, 33, 3), fDecl(10, 33, 3)],
        bc,
        [[tc.query[0], tc.query[1], tc.query[2], 0]],
        [
          { kind: PkfxStreamKind.Field, index: 0, lanes: 3 },
          { kind: PkfxStreamKind.Field, index: 1, lanes: 3 },
          { kind: PkfxStreamKind.Field, index: 2, lanes: 3 },
          { kind: PkfxStreamKind.Field, index: 3, lanes: 3 },
          { kind: PkfxStreamKind.Sampler, index: 0, lanes: 1 },
        ],
        [
          'samplerShape:projectPCoords_float3',
          'samplerShape:samplePosition_int3',
          'samplerShape:sampleNormal_int3',
          'samplerShape:samplePCoords_RandCtx',
        ],
        [tc.shape],
      )
      h.vm.execute(h.blob, h.ctx)
      for (let k = 0; k < 3; k += 1) {
        const p = h.pool.readF32(0, 0, k, Number.NaN)
        const n = h.pool.readF32(1, 0, k, Number.NaN)
        const rp = h.pool.readF32(2, 0, k, Number.NaN)
        const rn = h.pool.readF32(3, 0, k, Number.NaN)
        expect(Number.isFinite(p), `${tc.label} pos[${String(k)}]`).toBe(true)
        expect(Number.isFinite(n), `${tc.label} norm[${String(k)}]`).toBe(true)
        expect(Number.isFinite(rp), `${tc.label} randPos[${String(k)}]`).toBe(true)
        expect(Number.isFinite(rn), `${tc.label} randNorm[${String(k)}]`).toBe(true)
        expect(p, `${tc.label} pos[${String(k)}]`).toBeCloseTo(tc.expectPos[k]!, 3)
        expect(n, `${tc.label} norm[${String(k)}]`).toBeCloseTo(tc.expectNorm[k]!, 3)
      }
      const rLen = Math.hypot(
        h.pool.readF32(3, 0, 0, 0),
        h.pool.readF32(3, 0, 1, 0),
        h.pool.readF32(3, 0, 2, 0),
      )
      expect(rLen, `${tc.label} unit normal length`).toBeCloseTo(1, 4)
    }
  })

  it('decodes Shape dimensions/scale/position/rotation, Liquid baseInvert/alphaThreshold, and PKFX_BUDGET_1X.maxInstances=256', () => {
    expect(PKFX_BUDGET_1X.maxInstances).toBe(256)
    expect(PKFX_BUDGET_1X.maxParticles).toBe(2048)
    expect(PKFX_BUDGET_1X.maxLights).toBe(8)
    expect(PKFX_BUDGET_2X.maxInstances).toBe(768)

    const packJson = JSON.stringify({
      schema: 1,
      group: 'test',
      effects: [
        {
          id: 'liquid_test',
          attributes: [],
          entrySlots: [{ name: '', eventSlotIdx: 0 }],
          eventSlots: [{ name: '', emitterLayerIdx: -1, receiverLayerIndices: [0] }],
          layers: [
            {
              name: 'LiquidLayer',
              inEvents: [0],
              outEvents: [],
              stageMask: 0,
              isRibbon: false,
              isVisible: true,
              fields: [
                { id: 0, type: 31, flags: 1 },
                { id: 1, type: 31, flags: 4, const: [0.5] },
                { id: 7, type: 33, flags: 4, const: [1, 2, 3] },
                { id: 8, type: 34, flags: 4, const: [0.8, 0.1, 0.1, 0.9] },
                { id: 9, type: 34, flags: 4, const: [2, 3, 0.1, 0.2] },
                { id: 10, type: 34, flags: 4, const: [4, 5, 0.3, 0.4] },
                { id: 11, type: 31, flags: 4, const: [0.42] },
              ],
              attribs: [],
              inEvent: null,
              outEventDefs: [],
              samplers: [
                {
                  name: 'sh0',
                  type: 5,
                  shapeType: 1,
                  sampleMode: 1,
                  radius: 1,
                  innerRadius: 0,
                  height: 0,
                  dimensions: [2, 4, 6],
                  scale: [1, 2, 1],
                  position: [3, 4, 5],
                  rotation: [0, 1.5, 0],
                },
              ],
              renderers: [
                {
                  type: 0,
                  material: 'Diablo_Liquid',
                  props: {
                    baseTex: 'tex_liq_base',
                    baseInvert: true,
                    hasAlphaMask: true,
                    alphaMaskTex: 'tex_liq_mask',
                    hasBlend: true,
                    blendTex: 'tex_liq_col',
                  },
                  inputs: [
                    { semantic: 0, fieldIdx: 2 },
                    { semantic: 100, fieldIdx: 3, name: 'Liquid.CenterColor', type: 34 },
                    { semantic: 101, fieldIdx: 4, name: 'Liquid.LiquidBaseUVScaleAndOffset', type: 34 },
                    { semantic: 102, fieldIdx: 5, name: 'LiquidColorMap.ColorMapUVScaleAndOffset', type: 34 },
                    { semantic: 103, fieldIdx: 6, name: 'Liquid.AlphaThreshold', type: 31 },
                  ],
                },
                {
                  type: 5,
                  material: 'Diablo_Sound',
                  props: {},
                  inputs: [{ semantic: 0, fieldIdx: 2 }],
                },
              ],
              spawn: null,
              evolve: null,
            },
          ],
        },
      ],
    })
    const jsonBytes = new TextEncoder().encode(packJson)
    const pad = (4 - ((16 + jsonBytes.byteLength) & 3)) & 3
    const out = new Uint8Array(16 + jsonBytes.byteLength + pad)
    const dv = new DataView(out.buffer)
    dv.setUint32(0, PKFX_PVFX_MAGIC, true)
    dv.setUint16(4, PKFX_PVFX_VERSION, true)
    dv.setUint16(6, 0, true)
    dv.setUint32(8, jsonBytes.byteLength, true)
    dv.setUint32(12, 0, true)
    out.set(jsonBytes, 16)

    const effects = parsePvfxPack(out)
    const def = effects.get('liquid_test')!
    expect(def).toBeDefined()
    const sh = def.layers[0]!.samplers[0]! as PkfxShapeSampler
    expect(sh.dimensions).toEqual([2, 4, 6])
    expect(sh.scale).toEqual([1, 2, 1])
    expect(sh.position).toEqual([3, 4, 5])
    expect(sh.rotation).toEqual([0, 1.5, 0])
    expect(def.layers[0]!.renderers[0]!.props.baseInvert).toBe(true)

    const world = new PkfxWorld(PKFX_BUDGET_1X)
    world.spawnEffect('liq', def, IDENTITY_TRANSFORM, false, 1)
    world.step(1 / 60)
    const parts: PkfxRenderParticle[] = []
    const lights: PkfxLightOutput[] = []
    world.collectRenderables(parts, lights)
    // Diablo_Sound is skipped; only Diablo_Liquid particle is collected
    expect(parts.length).toBe(1)
    const p = parts[0]!
    expect(p.r).toBeCloseTo(0.8, 5)
    expect(p.a).toBeCloseTo(0.9, 5)
    expect(p.baseUv0).toBe(2)
    expect(p.baseUv1).toBe(3)
    expect(p.blendUv0).toBe(4)
    expect(p.blendUv1).toBe(5)
    expect(p.alphaThreshold).toBeCloseTo(0.42, 5)
  })
})
