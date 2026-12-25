/**
 * Pure Deterministic PopcornFX v2.9.5.1 SoA Simulation Runtime
 * (`src/common/d2r-vfx/pkfx-runtime.ts`).
 *
 * Manages Structure-of-Arrays (SoA) per-layer particle pools with aliased
 * `Float32Array`/`Int32Array` buffers (preserving SIMD-mask booleans `-1`/`0`
 * and float/mask bit-casts), multi-stage event/payload propagation, ribbon
 * chain ID linking, global particle/instance/light budgets, and snapshot
 * extraction for the WebGL2 renderer.
 *
 * Strictly decoupled from `d2r-ui`, DOM, WebGL, and Node globals.
 */

import type {
  PkfxEffectDef,
  PkfxFieldDecl,
  PkfxLayerDecl,
  PkfxLightOutput,
  PkfxRendererDecl,
  PkfxRenderParticle,
  PkfxTransform,
  PkfxViewFrame,
} from './pkfx-types.ts'
import {
  PkfxVm,
  type PkfxIncomingPayload,
  type PkfxPayloadElement,
  type PkfxSoaFieldView,
  type PkfxSpawnPacket,
  type PkfxVmExecContext,
} from './pkfx-vm.ts'

export const IDENTITY_TRANSFORM: PkfxTransform = Object.freeze({
  px: 0,
  py: 0,
  pz: 0,
  qx: 0,
  qy: 0,
  qz: 0,
  qw: 1,
  sx: 1,
  sy: 1,
  sz: 1,
})

/** Default D2 isometric camera basis in D2R Y-up feet (matches `vfx-camera.ts`). */
export const DEFAULT_VIEW_FRAME: PkfxViewFrame = Object.freeze({
  posX: -50,
  posY: 40,
  posZ: -50,
  fwdX: 0.6123724,
  fwdY: -0.5,
  fwdZ: 0.6123724,
  sideX: 0.7071068,
  sideY: 0,
  sideZ: -0.7071068,
  upX: 0.3535534,
  upY: 0.8660254,
  upZ: 0.3535534,
})

export interface PkfxWorldBudgets {
  readonly maxParticles: number
  readonly maxInstances: number
  readonly maxLights: number
}

export const PKFX_BUDGET_1X: PkfxWorldBudgets = Object.freeze({
  maxParticles: 2048,
  maxInstances: 256,
  maxLights: 8,
})

// A single level-20+ Fire Wall is ~56 live `firewall`/`firesmall`/`firemedium` missiles with 3-4 bound
// effects each, so 256 instances truncated the wall mid-way (visible gap); 768 covers two overlapping walls.
export const PKFX_BUDGET_2X: PkfxWorldBudgets = Object.freeze({
  maxParticles: 8192,
  maxInstances: 768,
  maxLights: 16,
})

const INITIAL_POOL_CAP = 16
const MAX_STEP_DT = 0.1
const MAX_SUBSTEP_DT = 1 / 30
const MAX_SPAWN_DEPTH = 10
const INSTANT_INV_LIFE = 1e20
const TELEPORT_DIST_SQ = 20 * 20 // 10 sub-tiles = 20 D2R feet
const MAX_STOPPED_GRACE_SEC = 8.0
const ZERO_BUF_4 = new ArrayBuffer(16)
const ZERO_F32_4 = new Float32Array(ZERO_BUF_4)
const ZERO_I32_4 = new Int32Array(ZERO_BUF_4)

interface PendingSpawn {
  readonly layerIdx: number
  readonly count: number
  readonly baseSeq: number
  readonly emitterUid: number
  readonly parentLifeRatio: number
  readonly parentIsInstant: boolean
  readonly tStart: number
  readonly tStep: number
  readonly elementsByName: ReadonlyMap<string, PkfxPayloadElement> | null
}

function lerpTransform(a: PkfxTransform, b: PkfxTransform, t: number): PkfxTransform {
  const mt = 1 - t
  let qx = b.qx
  let qy = b.qy
  let qz = b.qz
  let qw = b.qw
  if (a.qx * qx + a.qy * qy + a.qz * qz + a.qw * qw < 0) {
    qx = -qx
    qy = -qy
    qz = -qz
    qw = -qw
  }
  const rx = a.qx * mt + qx * t
  const ry = a.qy * mt + qy * t
  const rz = a.qz * mt + qz * t
  const rw = a.qw * mt + qw * t
  const qLen = Math.hypot(rx, ry, rz, rw)
  const invQ = qLen > 1e-6 ? 1 / qLen : 1
  return {
    px: a.px * mt + b.px * t,
    py: a.py * mt + b.py * t,
    pz: a.pz * mt + b.pz * t,
    qx: qLen > 1e-6 ? rx * invQ : 0,
    qy: qLen > 1e-6 ? ry * invQ : 0,
    qz: qLen > 1e-6 ? rz * invQ : 0,
    qw: qLen > 1e-6 ? rw * invQ : 1,
    sx: a.sx * mt + b.sx * t,
    sy: a.sy * mt + b.sy * t,
    sz: a.sz * mt + b.sz * t,
  }
}

function hashSeed(seed: number, salt: number): number {
  let h = (Math.imul(seed | 0, 0x9e3779b1) ^ Math.imul(salt | 0, 0x85ebca77)) | 0
  h ^= h >>> 15
  h = Math.imul(h, 0xc2b2ae3d) | 0
  h ^= h >>> 16
  return h === 0 ? 0x6d2b79f5 : h
}

function evalPayloadElement(
  name: string,
  elem: PkfxPayloadElement,
  u: number,
  emittedCount: number,
): readonly [number, number, number, number] {
  // Flag 0x0300 (768) marks PopcornFX auto-incrementing EmittedCount (baseSeq + k).
  if ((elem.flags & 0xff00) === 0x0300 || (name === 'EmittedCount' && elem.s0 === 0 && elem.e0 === 0)) {
    return [emittedCount, 0, 0, 0]
  }
  if (elem.isInt) {
    return [u >= 0.5 ? elem.e0 : elem.s0, 0, 0, 0]
  }
  // Flag 0x0200 (512/514) marks orientation quaternion shortest-arc nlerp.
  if ((elem.flags & 0xff00) === 0x0200 && elem.lanes === 4) {
    const dot = elem.s0 * elem.e0 + elem.s1 * elem.e1 + elem.s2 * elem.e2 + elem.s3 * elem.e3
    const sign = dot < 0 ? -1 : 1
    const qx = elem.s0 + (elem.e0 * sign - elem.s0) * u
    const qy = elem.s1 + (elem.e1 * sign - elem.s1) * u
    const qz = elem.s2 + (elem.e2 * sign - elem.s2) * u
    const qw = elem.s3 + (elem.e3 * sign - elem.s3) * u
    const inv = 1 / Math.max(1e-12, Math.hypot(qx, qy, qz, qw))
    return [qx * inv, qy * inv, qz * inv, qw * inv]
  }
  if (elem.hasDeriv === true && elem.lanes === 3) {
    const dt = elem.derivDt ?? 0
    const sd0 = elem.sd0 ?? 0
    const sd1 = elem.sd1 ?? 0
    const sd2 = elem.sd2 ?? 0
    const ed0 = elem.ed0 ?? 0
    const ed1 = elem.ed1 ?? 0
    const ed2 = elem.ed2 ?? 0
    const lx = elem.s0 + (elem.e0 - elem.s0) * u
    const ly = elem.s1 + (elem.e1 - elem.s1) * u
    const lz = elem.s2 + (elem.e2 - elem.s2) * u
    if (
      dt > 1e-6 &&
      (sd0 !== 0 || sd1 !== 0 || sd2 !== 0 || ed0 !== 0 || ed1 !== 0 || ed2 !== 0)
    ) {
      const u2 = u * u
      const u3 = u2 * u
      const h00 = 2 * u3 - 3 * u2 + 1
      const h10 = u3 - 2 * u2 + u
      const h01 = -2 * u3 + 3 * u2
      const h11 = u3 - u2
      const hx = h00 * elem.s0 + h10 * (sd0 * dt) + h01 * elem.e0 + h11 * (ed0 * dt)
      const hy = h00 * elem.s1 + h10 * (sd1 * dt) + h01 * elem.e1 + h11 * (ed1 * dt)
      const hz = h00 * elem.s2 + h10 * (sd2 * dt) + h01 * elem.e2 + h11 * (ed2 * dt)
      return [
        Number.isFinite(hx) ? hx : lx,
        Number.isFinite(hy) ? hy : ly,
        Number.isFinite(hz) ? hz : lz,
        0,
      ]
    }
    return [lx, ly, lz, 0]
  }
  return [
    elem.s0 + (elem.e0 - elem.s0) * u,
    elem.lanes > 1 ? elem.s1 + (elem.e1 - elem.s1) * u : 0,
    elem.lanes > 2 ? elem.s2 + (elem.e2 - elem.s2) * u : 0,
    elem.lanes > 3 ? elem.s3 + (elem.e3 - elem.s3) * u : 0,
  ]
}

interface MutableSoaField {
  readonly isConst: boolean
  readonly lanes: number
  f32: Float32Array
  i32: Int32Array
}

/**
 * Per-layer Structure-of-Arrays (SoA) particle storage.
 * Every non-const field is backed by a single `ArrayBuffer` aliased as
 * `Float32Array` and `Int32Array` for bit-exact mask/float sharing.
 */
export class PkfxLayerPool {
  readonly layer: PkfxLayerDecl
  readonly fields: readonly MutableSoaField[]
  readonly fieldViews: PkfxSoaFieldView[]
  particleUids: Int32Array
  rngStates: Int32Array
  capacity: number
  count = 0

  constructor(layer: PkfxLayerDecl, initialCap = INITIAL_POOL_CAP) {
    this.layer = layer
    this.capacity = Math.max(4, initialCap)
    const fields: MutableSoaField[] = []
    const views: PkfxSoaFieldView[] = []
    for (let i = 0; i < layer.fields.length; i += 1) {
      const f = layer.fields[i]!
      if (f.isConst) {
        const mf: MutableSoaField = {
          isConst: true,
          lanes: f.lanes,
          f32: f.constF32 ?? ZERO_F32_4,
          i32: f.constI32 ?? ZERO_I32_4,
        }
        fields.push(mf)
        views.push(mf)
      } else {
        const buf = new ArrayBuffer(this.capacity * f.lanes * 4)
        const mf: MutableSoaField = {
          isConst: false,
          lanes: f.lanes,
          f32: new Float32Array(buf),
          i32: new Int32Array(buf),
        }
        fields.push(mf)
        views.push(mf)
      }
    }
    this.fields = fields
    this.fieldViews = views
    this.particleUids = new Int32Array(this.capacity)
    this.rngStates = new Int32Array(this.capacity)
  }

  private grow(minCap: number): void {
    let next = this.capacity * 2
    while (next < minCap) next *= 2
    for (let i = 0; i < this.fields.length; i += 1) {
      const mf = this.fields[i]!
      if (mf.isConst) continue
      const buf = new ArrayBuffer(next * mf.lanes * 4)
      const nf = new Float32Array(buf)
      const ni = new Int32Array(buf)
      ni.set(mf.i32.subarray(0, this.count * mf.lanes))
      mf.f32 = nf
      mf.i32 = ni
    }
    const nUids = new Int32Array(next)
    nUids.set(this.particleUids.subarray(0, this.count))
    this.particleUids = nUids
    const nRng = new Int32Array(next)
    nRng.set(this.rngStates.subarray(0, this.count))
    this.rngStates = nRng
    this.capacity = next
  }

  allocate(uid: number, rngSeed: number, effectUid: number): number {
    if (this.count >= this.capacity) {
      this.grow(this.count + 1)
    }
    const idx = this.count
    this.count += 1
    this.particleUids[idx] = uid
    this.rngStates[idx] = rngSeed === 0 ? 0x6d2b79f5 : rngSeed
    for (let i = 0; i < this.fields.length; i += 1) {
      const mf = this.fields[i]!
      if (mf.isConst) continue
      const base = idx * mf.lanes
      for (let k = 0; k < mf.lanes; k += 1) {
        mf.i32[base + k] = 0
      }
    }
    if (this.layer.effectIdField >= 0) {
      const ef = this.fields[this.layer.effectIdField]!
      if (!ef.isConst) {
        ef.i32[idx * ef.lanes] = effectUid
      }
    }
    return idx
  }

  swapRemove(idx: number): void {
    const last = this.count - 1
    if (idx < 0 || idx > last) return
    if (idx !== last) {
      this.particleUids[idx] = this.particleUids[last]!
      this.rngStates[idx] = this.rngStates[last]!
      for (let i = 0; i < this.fields.length; i += 1) {
        const mf = this.fields[i]!
        if (mf.isConst) continue
        const lanes = mf.lanes
        const d = idx * lanes
        const s = last * lanes
        for (let k = 0; k < lanes; k += 1) {
          mf.i32[d + k] = mf.i32[s + k]!
        }
      }
    }
    this.count = last
  }

  readF32(fieldIdx: number, pIdx: number, lane: number, fallback: number): number {
    if (fieldIdx < 0 || fieldIdx >= this.fields.length) return fallback
    const mf = this.fields[fieldIdx]!
    if (lane >= mf.lanes) return fallback
    return mf.isConst ? mf.f32[lane]! : mf.f32[pIdx * mf.lanes + lane]!
  }

  readI32(fieldIdx: number, pIdx: number, lane: number, fallback: number): number {
    if (fieldIdx < 0 || fieldIdx >= this.fields.length) return fallback
    const mf = this.fields[fieldIdx]!
    if (lane >= mf.lanes) return fallback
    return mf.isConst ? mf.i32[lane]! : mf.i32[pIdx * mf.lanes + lane]!
  }

  getInvLife(pIdx: number): number {
    const fi = this.layer.invLifeField
    if (fi < 0) return 0
    const mf = this.fields[fi]!
    return mf.isConst ? mf.f32[0]! : mf.f32[pIdx * mf.lanes]!
  }

  getLifeRatio(pIdx: number): number {
    const fi = this.layer.lifeRatioField
    if (fi < 0) return 0
    const mf = this.fields[fi]!
    return mf.isConst ? mf.f32[0]! : mf.f32[pIdx * mf.lanes]!
  }

  advanceLifeRatio(pIdx: number, dt: number): number {
    const inv = this.getInvLife(pIdx)
    const fi = this.layer.lifeRatioField
    if (fi < 0 || inv <= 0 || !Number.isFinite(inv)) {
      return this.getLifeRatio(pIdx)
    }
    const mf = this.fields[fi]!
    if (mf.isConst) return mf.f32[0]!
    const off = pIdx * mf.lanes
    const next = mf.f32[off]! + dt * inv
    mf.f32[off] = next
    return next
  }

  clear(): void {
    this.count = 0
  }
}

export class PkfxEffectInstance {
  readonly key: string
  readonly effect: PkfxEffectDef
  readonly effectUid: number
  readonly hardKillOnDestroy: boolean
  readonly seed: number
  readonly pools: readonly PkfxLayerPool[]
  readonly attrF32: Float32Array
  readonly attrI32: Int32Array

  age = 0
  stoppedAge = 0
  running = true
  started = false
  teleporting = false
  prevTransform: PkfxTransform
  curTransform: PkfxTransform
  velX = 0
  velY = 0
  velZ = 0
  lastTouchedTick = 0

  constructor(
    key: string,
    effect: PkfxEffectDef,
    effectUid: number,
    transform: PkfxTransform,
    hardKillOnDestroy: boolean,
    seed: number,
  ) {
    this.key = key
    this.effect = effect
    this.effectUid = effectUid
    this.hardKillOnDestroy = hardKillOnDestroy
    this.seed = seed | 0
    this.prevTransform = transform
    this.curTransform = transform

    const pools: PkfxLayerPool[] = []
    for (let i = 0; i < effect.layers.length; i += 1) {
      pools.push(new PkfxLayerPool(effect.layers[i]!))
    }
    this.pools = pools

    const attrCount = effect.attributes.length
    const buf = new ArrayBuffer(Math.max(1, attrCount) * 16)
    this.attrF32 = new Float32Array(buf)
    this.attrI32 = new Int32Array(buf)
    for (let i = 0; i < attrCount; i += 1) {
      const a = effect.attributes[i]!
      const base = i * 4
      if (a.isFloat) {
        this.attrF32[base] = a.defaultF32[0]
        this.attrF32[base + 1] = a.defaultF32[1]
        this.attrF32[base + 2] = a.defaultF32[2]
        this.attrF32[base + 3] = a.defaultF32[3]
      } else {
        this.attrI32[base] = a.type === 1 ? (a.defaultI32[0] !== 0 ? -1 : 0) : a.defaultI32[0]
        this.attrI32[base + 1] = a.defaultI32[1]
        this.attrI32[base + 2] = a.defaultI32[2]
        this.attrI32[base + 3] = a.defaultI32[3]
      }
    }
  }

  setAttrFloat(name: string, v0: number, v1 = 0, v2 = 0, v3 = 0): void {
    const idx = this.effect.attribIndexByName.get(name)
    if (idx === undefined) return
    const a = this.effect.attributes[idx]!
    const base = idx * 4
    if (a.isFloat) {
      this.attrF32[base] = Number.isFinite(v0) ? v0 : 0
      this.attrF32[base + 1] = Number.isFinite(v1) ? v1 : 0
      this.attrF32[base + 2] = Number.isFinite(v2) ? v2 : 0
      this.attrF32[base + 3] = Number.isFinite(v3) ? v3 : 0
    } else {
      this.setAttrInt(name, v0 | 0, v1 | 0, v2 | 0, v3 | 0)
    }
  }

  setAttrInt(name: string, v0: number, v1 = 0, v2 = 0, v3 = 0): void {
    const idx = this.effect.attribIndexByName.get(name)
    if (idx === undefined) return
    const a = this.effect.attributes[idx]!
    const base = idx * 4
    if (a.type === 1) {
      this.attrI32[base] = v0 !== 0 ? -1 : 0
      this.attrI32[base + 1] = 0
      this.attrI32[base + 2] = 0
      this.attrI32[base + 3] = 0
    } else if (a.isFloat) {
      this.attrF32[base] = v0
      this.attrF32[base + 1] = v1
      this.attrF32[base + 2] = v2
      this.attrF32[base + 3] = v3
    } else {
      this.attrI32[base] = v0 | 0
      this.attrI32[base + 1] = v1 | 0
      this.attrI32[base + 2] = v2 | 0
      this.attrI32[base + 3] = v3 | 0
    }
  }

  getTotalParticles(): number {
    let total = 0
    for (let i = 0; i < this.pools.length; i += 1) {
      total += this.pools[i]!.count
    }
    return total
  }
}

export class PkfxWorld {
  private budgets: PkfxWorldBudgets
  private readonly instances = new Map<string, PkfxEffectInstance>()
  private readonly vm = new PkfxVm()
  private readonly emittedScratch: PkfxSpawnPacket[] = []
  private readonly spawnQueueA: PendingSpawn[] = []
  private readonly spawnQueueB: PendingSpawn[] = []
  private nextUid = 1
  private totalVisualParticles = 0
  private totalAllParticles = 0

  constructor(budgets: PkfxWorldBudgets = PKFX_BUDGET_2X) {
    this.budgets = budgets
  }

  setBudgets(budgets: PkfxWorldBudgets): void {
    this.budgets = budgets
  }

  get instanceCount(): number {
    return this.instances.size
  }

  get particleCount(): number {
    return this.totalVisualParticles
  }

  get allParticleCount(): number {
    return this.totalAllParticles
  }

  getInstance(key: string): PkfxEffectInstance | undefined {
    return this.instances.get(key)
  }

  hasInstance(key: string): boolean {
    return this.instances.has(key)
  }

  keys(): IterableIterator<string> {
    return this.instances.keys()
  }

  spawnEffect(
    key: string,
    effect: PkfxEffectDef,
    transform: PkfxTransform,
    hardKillOnDestroy: boolean,
    seed: number,
  ): PkfxEffectInstance | null {
    const existing = this.instances.get(key)
    if (existing !== undefined) {
      existing.curTransform = transform
      return existing
    }
    if (this.instances.size >= this.budgets.maxInstances) {
      // Evict oldest stopped instance first; otherwise drop spawn gracefully.
      let evicted = false
      for (const [k, inst] of this.instances.entries()) {
        if (!inst.running) {
          this.removeInstance(k, inst)
          evicted = true
          break
        }
      }
      if (!evicted) return null
    }
    const uid = this.allocUid()
    const inst = new PkfxEffectInstance(key, effect, uid, transform, hardKillOnDestroy, seed)
    this.instances.set(key, inst)
    return inst
  }

  updateEffectTransform(key: string, transform: PkfxTransform): PkfxEffectInstance | undefined {
    const inst = this.instances.get(key)
    if (inst === undefined) return undefined
    inst.curTransform = transform
    return inst
  }

  stopEffect(key: string): void {
    const inst = this.instances.get(key)
    if (inst === undefined) return
    if (inst.hardKillOnDestroy) {
      this.removeInstance(key, inst)
    } else {
      inst.running = false
    }
  }

  killEffect(key: string): void {
    const inst = this.instances.get(key)
    if (inst !== undefined) {
      this.removeInstance(key, inst)
    }
  }

  clear(): void {
    this.instances.clear()
    this.totalVisualParticles = 0
    this.totalAllParticles = 0
  }

  step(rawDt: number, view: PkfxViewFrame = DEFAULT_VIEW_FRAME): void {
    const clamped = Number.isFinite(rawDt) ? Math.min(MAX_STEP_DT, Math.max(0, rawDt)) : 0
    if (clamped > MAX_SUBSTEP_DT + 1e-5) {
      const substeps = Math.max(2, Math.ceil(clamped / MAX_SUBSTEP_DT))
      const subDt = clamped / substeps
      // Interpolate each non-teleporting instance's curTransform across substeps so
      // distance-driven trail ribbons receive smooth motion on every substep instead
      // of jumping on substep 0 and stalling on substep 1..N-1.
      const starts: { inst: PkfxEffectInstance; prev: PkfxTransform; target: PkfxTransform }[] = []
      for (const inst of this.instances.values()) {
        if (!inst.started) continue
        const p = inst.prevTransform
        const c = inst.curTransform
        const dx = c.px - p.px
        const dy = c.py - p.py
        const dz = c.pz - p.pz
        const distSq = dx * dx + dy * dy + dz * dz
        if (distSq > 1e-8 && distSq <= TELEPORT_DIST_SQ) {
          starts.push({ inst, prev: p, target: c })
        }
      }
      for (let s = 0; s < substeps; s += 1) {
        const frac = (s + 1) / substeps
        for (let i = 0; i < starts.length; i += 1) {
          const item = starts[i]!
          item.inst.curTransform = s === substeps - 1 ? item.target : lerpTransform(item.prev, item.target, frac)
        }
        this.stepSub(subDt, view)
      }
    } else {
      this.stepSub(clamped, view)
    }
  }

  /**
   * Kick an unstarted instance at its spawn origin before updating `curTransform` to its
   * current mid-flight position. Preserves true `distance(curPos, spawnOrigin)` for radial
   * bursts (e.g. `electric_nova_missile`) when simulation ticks run ahead of the first draw.
   */
  primeInstanceAtOrigin(
    inst: PkfxEffectInstance,
    targetTransform: PkfxTransform,
    view: PkfxViewFrame = DEFAULT_VIEW_FRAME,
  ): void {
    if (!inst.started) {
      this.stepSingleInstance(inst, 1 / 60, view)
    }
    inst.prevTransform = targetTransform
    inst.curTransform = targetTransform
  }

  private allocUid(): number {
    const u = this.nextUid
    this.nextUid = (u + 1) | 0
    if (this.nextUid <= 0) this.nextUid = 1
    return u
  }

  private removeInstance(key: string, inst: PkfxEffectInstance): void {
    for (let i = 0; i < inst.pools.length; i += 1) {
      const p = inst.pools[i]!
      if (p.count > 0) {
        this.totalAllParticles -= p.count
        if (p.layer.renderers.length > 0) {
          this.totalVisualParticles -= p.count
        }
        p.clear()
      }
    }
    this.instances.delete(key)
  }

  private makeExecContext(
    inst: PkfxEffectInstance,
    pool: PkfxLayerPool,
    dt: number,
    view: PkfxViewFrame,
    spawnT: number,
    incomingPayload: PkfxIncomingPayload | null,
  ): PkfxVmExecContext {
    return {
      effect: inst.effect,
      layer: pool.layer,
      fieldViews: pool.fieldViews,
      particleIndex: 0,
      particleUid: 0,
      effectUid: inst.effectUid,
      attrF32: inst.attrF32,
      attrI32: inst.attrI32,
      dt,
      sceneDt: dt,
      age: inst.age,
      running: inst.running,
      teleporting: inst.teleporting,
      prevTransform: inst.prevTransform,
      curTransform: inst.curTransform,
      spawnT,
      velX: inst.velX,
      velY: inst.velY,
      velZ: inst.velZ,
      view,
      rngState: 0,
      incomingPayload,
      killed: false,
      nextAllocUid: () => this.allocUid(),
      emittedPackets: this.emittedScratch,
    }
  }

  private enqueuePackets(
    inst: PkfxEffectInstance,
    emitterLayer: PkfxLayerDecl,
    packets: readonly PkfxSpawnPacket[],
    dest: PendingSpawn[],
    parentIsInstant: boolean,
  ): void {
    for (let i = 0; i < packets.length; i += 1) {
      const pkt = packets[i]!
      if (pkt.count <= 0) continue
      const slotIdx = emitterLayer.outEventToSlot[pkt.outEventIdx]
      if (slotIdx === undefined || slotIdx < 0) continue
      const slot = inst.effect.eventSlots[slotIdx]
      if (slot === undefined) continue
      const receivers = slot.receiverLayerIndices
      const tStart = pkt.tStart !== undefined && Number.isFinite(pkt.tStart) ? pkt.tStart : 1
      const tStep = pkt.tStep !== undefined && Number.isFinite(pkt.tStep) ? pkt.tStep : 0
      for (let r = 0; r < receivers.length; r += 1) {
        const recvLayerIdx = receivers[r]!
        if (recvLayerIdx < 0 || recvLayerIdx >= inst.pools.length) continue
        dest.push({
          layerIdx: recvLayerIdx,
          count: pkt.count,
          baseSeq: pkt.baseSeq,
          emitterUid: pkt.emitterUid,
          parentLifeRatio: pkt.parentLifeRatio,
          parentIsInstant,
          tStart,
          tStep,
          elementsByName: pkt.elementsByName.size > 0 ? pkt.elementsByName : null,
        })
      }
    }
  }

  private drainSpawns(inst: PkfxEffectInstance, view: PkfxViewFrame, sceneDt: number): void {
    let cur = this.spawnQueueA
    let next = this.spawnQueueB
    for (let depth = 0; depth < MAX_SPAWN_DEPTH && cur.length > 0; depth += 1) {
      next.length = 0
      for (let qi = 0; qi < cur.length; qi += 1) {
        const req = cur[qi]!
        const pool = inst.pools[req.layerIdx]!
        const layer = pool.layer
        const isVisual = layer.renderers.length > 0
        const spawnBlob = layer.spawn
        const evolveBlob = layer.evolve

        for (let k = 0; k < req.count; k += 1) {
          if (isVisual && this.totalVisualParticles >= this.budgets.maxParticles) {
            break
          }
          if (!isVisual && this.totalAllParticles >= this.budgets.maxParticles + 512) {
            break
          }
          const uid = this.allocUid()
          const rngSeed = hashSeed(inst.seed ^ uid, (req.layerIdx << 16) ^ (req.baseSeq + k))
          const pIdx = pool.allocate(uid, rngSeed, inst.effectUid)
          this.totalAllParticles += 1
          if (isVisual) this.totalVisualParticles += 1

          // Populate ribbon chain links whenever the layer has builtin ribbon fields (4 & 5).
          if (layer.ribbonIdField >= 0) {
            const rf = pool.fields[layer.ribbonIdField]!
            if (!rf.isConst && rf.lanes >= 2) {
              const base = pIdx * rf.lanes
              rf.i32[base] = req.emitterUid
              rf.i32[base + 1] = req.baseSeq + k
            }
          }
          if (layer.ribbonPrevIdField >= 0) {
            const pf = pool.fields[layer.ribbonPrevIdField]!
            if (!pf.isConst && pf.lanes >= 2) {
              const base = pIdx * pf.lanes
              pf.i32[base] = req.emitterUid
              pf.i32[base + 1] = req.baseSeq + k - 1
            }
          }

          // Continuous emitters (distance/time Generate) distribute spawns at exact sub-frame
          // fractions `tStart + k * tStep` within `(0, 1]` and age each particle by `(1 - u) * sceneDt`
          // so trail vertices get monotonic `lifeRatio` / `CustomTextureU` instead of duplicating flat UVs.
          // Instant EventMultiplier bursts (e.g. lightning bolts) span `[0, 1]` spatially at `subAge = 0`.
          const useSubFrameTiming = !req.parentIsInstant && (req.tStep > 0 || req.tStart < 1)
          const u = useSubFrameTiming
            ? Math.max(0, Math.min(1, req.tStart + k * req.tStep))
            : req.count > 1
              ? k / (req.count - 1)
              : 1
          const emittedCount = req.baseSeq + k
          let incoming: PkfxIncomingPayload | null = null
          if (layer.inEvent !== null && (req.elementsByName !== null || layer.inEvent.payloads.length > 0)) {
            const valuesByName = new Map<string, readonly [number, number, number, number]>()
            if (req.elementsByName !== null) {
              for (const [pname, elem] of req.elementsByName.entries()) {
                valuesByName.set(pname, evalPayloadElement(pname, elem, u, emittedCount))
              }
            }
            incoming = {
              emittedCount,
              spawnCount: req.count,
              lifeRatio: req.parentLifeRatio,
              valuesByName,
            }
          }

          let killed = false
          if (spawnBlob !== null) {
            this.emittedScratch.length = 0
            const ctx = this.makeExecContext(inst, pool, sceneDt, view, u, incoming)
            ctx.particleIndex = pIdx
            ctx.particleUid = uid
            ctx.rngState = pool.rngStates[pIdx]!
            this.vm.execute(spawnBlob, ctx)
            pool.rngStates[pIdx] = ctx.rngState
            if (this.emittedScratch.length > 0) {
              const spInv = pool.getInvLife(pIdx)
              this.enqueuePackets(
                inst,
                layer,
                this.emittedScratch,
                next,
                spInv >= INSTANT_INV_LIFE || !Number.isFinite(spInv),
              )
            }
            if (ctx.killed) killed = true
          }

          const preInvLife = pool.getInvLife(pIdx)
          const isInstantChild = preInvLife >= INSTANT_INV_LIFE || !Number.isFinite(preInvLife)
          if (useSubFrameTiming && !isInstantChild && sceneDt > 0 && u < 0.9999 && preInvLife > 0) {
            pool.advanceLifeRatio(pIdx, (1 - u) * sceneDt)
          }

          // Run initial evolve pass with dt=0 so renderer outputs, instant EventMultipliers,
          // and spawn-killed one-shot router layers (e.g. WeaponState==0) emit on frame 0
          // before being retired below.
          if (evolveBlob !== null) {
            this.emittedScratch.length = 0
            const ctx = this.makeExecContext(inst, pool, 0, view, u, incoming)
            ctx.particleIndex = pIdx
            ctx.particleUid = uid
            ctx.rngState = pool.rngStates[pIdx]!
            this.vm.execute(evolveBlob, ctx)
            pool.rngStates[pIdx] = ctx.rngState
            if (this.emittedScratch.length > 0) {
              const evInv = pool.getInvLife(pIdx)
              this.enqueuePackets(
                inst,
                layer,
                this.emittedScratch,
                next,
                evInv >= INSTANT_INV_LIFE || !Number.isFinite(evInv),
              )
            }
            if (ctx.killed) killed = true
          }

          // Instant bursts (e.g. EventMultiplier with invLife = 1e30) emit once and die immediately.
          const invLife = pool.getInvLife(pIdx)
          const lr = pool.getLifeRatio(pIdx)
          if (killed || lr >= 1.0 || invLife >= INSTANT_INV_LIFE || !Number.isFinite(invLife)) {
            pool.swapRemove(pIdx)
            this.totalAllParticles -= 1
            if (isVisual) this.totalVisualParticles -= 1
          }
        }
      }
      cur.length = 0
      const swap = cur
      cur = next
      next = swap
    }
    this.spawnQueueA.length = 0
    this.spawnQueueB.length = 0
  }

  private stepSingleInstance(inst: PkfxEffectInstance, dt: number, view: PkfxViewFrame): void {
    this.spawnQueueA.length = 0
    this.spawnQueueB.length = 0

    if (!inst.started) {
      inst.started = true
      inst.prevTransform = inst.curTransform
      inst.velX = 0
      inst.velY = 0
      inst.velZ = 0
      inst.teleporting = false
      for (let i = 0; i < inst.effect.startEventSlots.length; i += 1) {
        const slotIdx = inst.effect.startEventSlots[i]!
        const slot = inst.effect.eventSlots[slotIdx]
        if (slot === undefined) continue
        for (let r = 0; r < slot.receiverLayerIndices.length; r += 1) {
          const rl = slot.receiverLayerIndices[r]!
          if (rl >= 0 && rl < inst.pools.length) {
            this.spawnQueueA.push({
              layerIdx: rl,
              count: 1,
              baseSeq: 0,
              emitterUid: inst.effectUid,
              parentLifeRatio: 0,
              parentIsInstant: true,
              tStart: 1,
              tStep: 0,
              elementsByName: null,
            })
          }
        }
      }
      this.drainSpawns(inst, view, dt)
      if (!inst.running) {
        inst.stoppedAge += dt
      }
    } else {
      const dx = inst.curTransform.px - inst.prevTransform.px
      const dy = inst.curTransform.py - inst.prevTransform.py
      const dz = inst.curTransform.pz - inst.prevTransform.pz
      inst.teleporting = dx * dx + dy * dy + dz * dz > TELEPORT_DIST_SQ
      if (dt > 1e-6 && !inst.teleporting) {
        const invDt = 1 / dt
        inst.velX = dx * invDt
        inst.velY = dy * invDt
        inst.velZ = dz * invDt
      } else {
        inst.velX = 0
        inst.velY = 0
        inst.velZ = 0
      }
      inst.age += dt
      if (!inst.running) {
        inst.stoppedAge += dt
      }

      // Evolve existing particles across all layers
      for (let li = 0; li < inst.pools.length; li += 1) {
        const pool = inst.pools[li]!
        if (pool.count === 0) continue
        const layer = pool.layer
        const isVisual = layer.renderers.length > 0
        const evolveBlob = layer.evolve
        const ctx = evolveBlob !== null ? this.makeExecContext(inst, pool, dt, view, 1, null) : null
        let i = 0
        while (i < pool.count) {
          const lr = pool.advanceLifeRatio(i, dt)
          let killed = false
          if (ctx !== null && evolveBlob !== null) {
            this.emittedScratch.length = 0
            ctx.particleIndex = i
            ctx.particleUid = pool.particleUids[i]!
            ctx.rngState = pool.rngStates[i]!
            ctx.killed = false
            this.vm.execute(evolveBlob, ctx)
            pool.rngStates[i] = ctx.rngState
            if (this.emittedScratch.length > 0) {
              const pInv = pool.getInvLife(i)
              this.enqueuePackets(
                inst,
                layer,
                this.emittedScratch,
                this.spawnQueueA,
                pInv >= INSTANT_INV_LIFE || !Number.isFinite(pInv),
              )
            }
            if (ctx.killed) killed = true
          }
          const postLr = pool.getLifeRatio(i)
          if (killed || lr >= 1.0 || postLr >= 1.0 || !Number.isFinite(postLr)) {
            pool.swapRemove(i)
            this.totalAllParticles -= 1
            if (isVisual) this.totalVisualParticles -= 1
          } else {
            i += 1
          }
        }
      }

      if (this.spawnQueueA.length > 0) {
        this.drainSpawns(inst, view, dt)
      }
      inst.prevTransform = inst.curTransform
    }
  }

  private stepSub(dt: number, view: PkfxViewFrame): void {
    const toRemove: string[] = []
    for (const [key, inst] of this.instances.entries()) {
      this.stepSingleInstance(inst, dt, view)

      if (!inst.running && (inst.getTotalParticles() === 0 || inst.stoppedAge >= MAX_STOPPED_GRACE_SEC)) {
        toRemove.push(key)
      }
    }

    for (let i = 0; i < toRemove.length; i += 1) {
      const k = toRemove[i]!
      const inst = this.instances.get(k)
      if (inst !== undefined) {
        this.removeInstance(k, inst)
      }
    }
  }

  collectRenderables(outParticles: PkfxRenderParticle[], outLights: PkfxLightOutput[]): void {
    outParticles.length = 0
    outLights.length = 0
    const maxLights = this.budgets.maxLights

    for (const inst of this.instances.values()) {
      for (let li = 0; li < inst.pools.length; li += 1) {
        const pool = inst.pools[li]!
        const count = pool.count
        if (count === 0) continue
        const layer = pool.layer
        if (!layer.isVisible || layer.renderers.length === 0) continue

        for (let ri = 0; ri < layer.renderers.length; ri += 1) {
          const r = layer.renderers[ri]!
          if (
            !r.props.enableRendering ||
            r.material === 'Diablo_Sound' ||
            r.material === 'Diablo_Stencil_Mesh'
          ) {
            continue
          }
          if (r.type === 5 && r.material === 'Diablo_Light') {
            this.collectLights(pool, r, count, maxLights, outLights)
          } else {
            this.collectParticles(pool, r, count, outParticles)
          }
        }
      }
    }
  }

  private collectLights(
    pool: PkfxLayerPool,
    r: PkfxRendererDecl,
    count: number,
    maxLights: number,
    out: PkfxLightOutput[],
  ): void {
    const posF = r.semanticField[0] ?? -1
    const enF = r.semanticField[2] ?? -1
    const colF = r.namedField.get('Light.Color') ?? -1
    const powF = r.namedField.get('Light.Power') ?? -1
    const rngF = r.namedField.get('LightAttenuation.Range') ?? -1
    const steepness = r.props.attenuationSteepness

    for (let i = 0; i < count && out.length < maxLights; i += 1) {
      if (enF >= 0 && pool.readI32(enF, i, 0, -1) === 0) continue
      const x = pool.readF32(posF, i, 0, 0)
      const y = pool.readF32(posF, i, 1, 0)
      const z = pool.readF32(posF, i, 2, 0)
      const power = pool.readF32(powF, i, 0, 0)
      const range = pool.readF32(rngF, i, 0, 0)
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue
      if (!Number.isFinite(power) || power <= 1e-4 || !Number.isFinite(range) || range <= 1e-4) continue
      const cr = pool.readF32(colF, i, 0, 1)
      const cg = pool.readF32(colF, i, 1, 1)
      const cb = pool.readF32(colF, i, 2, 1)
      if (!Number.isFinite(cr) || !Number.isFinite(cg) || !Number.isFinite(cb)) continue
      out.push({ x, y, z, r: cr, g: cg, b: cb, power, range, steepness })
    }
  }

  private collectParticles(
    pool: PkfxLayerPool,
    r: PkfxRendererDecl,
    count: number,
    out: PkfxRenderParticle[],
  ): void {
    const sf = r.semanticField
    const nf = r.namedField
    const posF = sf[0] ?? -1
    const sizeF = sf[1] ?? -1
    const enF = sf[2] ?? -1
    const axisF = r.type === 1 ? (sf[8] ?? -1) : (sf[4] ?? -1)
    const axis2F = sf[5] ?? -1
    const rotF = sf[6] ?? -1
    const rawRibId = sf[9] ?? -1
    const rawRibPrev = sf[10] ?? -1
    const ribIdF = rawRibId >= 0 ? rawRibId : pool.layer.ribbonIdField
    const ribPrevF = rawRibPrev >= 0 ? rawRibPrev : pool.layer.ribbonPrevIdField
    const orientF = sf[14] ?? -1

    const colF =
      nf.get('Color.Color') ??
      nf.get('Diffuse.Color') ??
      nf.get('Liquid.CenterColor') ??
      nf.get('Liquid.EdgeColor') ??
      -1
    const expF = nf.get('Exposure.ExposureMultiplier') ?? -1
    const physF = nf.get('Exposure.PhysicalIntensity') ?? -1
    const fadeF = nf.get('MonsterFade.Fade') ?? -1
    const baseCF = nf.get('Blend.BaseContribution') ?? -1
    const blendCF = nf.get('Blend.BlendContribution') ?? -1
    const baseUvF =
      nf.get('Blend.BaseUVScaleAndOffset') ??
      nf.get('Diffuse.UVScaleAndOffset') ??
      nf.get('Liquid.LiquidBaseUVScaleAndOffset') ??
      -1
    const blendUvF =
      nf.get('Blend.BlendUVScaleAndOffset') ??
      nf.get('LiquidColorMap.ColorMapUVScaleAndOffset') ??
      -1
    const bmUvF = nf.get('BlendMask.BlendMaskUVScaleAndOffset') ?? -1
    const amUvF = nf.get('AlphaMask.AlphaMaskUVScaleAndOffset') ?? -1
    const bdIntF = nf.get('UVDistortion.BlendDistortIntensity') ?? -1
    const bdUvF = nf.get('UVDistortion.BlendDistortUVScaleAndOffset') ?? -1
    const mdIntF = nf.get('UVDistortion.MaskDistortIntensity') ?? -1
    const mdUvF = nf.get('UVDistortion.MaskDistortUVScaleAndOffset') ?? -1
    const aCurF = nf.get('AlphaRemap.AlphaCursor') ?? -1
    const disUvF = nf.get('AlphaRemap.DissolveUVScaleAndOffset') ?? -1
    const gCurF = nf.get('GradientRemap.GradientCursor') ?? -1
    const fCurF = nf.get('Fresnel.FresnelCursor') ?? -1
    const dispDF = nf.get('VertexDisplacement.DisplacementDistance') ?? -1
    const dispUvF = nf.get('VertexDisplacement.DisplacementUVScaleAndOffset') ?? -1
    const atlasF = nf.get('Atlas.TextureID') ?? -1
    const cTexUF = nf.get('CustomTextureU.TextureU') ?? -1
    const decalSzF = nf.get('Decal.DecalSize') ?? nf.get('Decal.Size') ?? -1
    const decalWF = nf.get('Decal.DecalWeight') ?? nf.get('Decal.Weight') ?? -1
    const alphaThreshF = nf.get('Liquid.AlphaThreshold') ?? -1

    const sizeDecl: PkfxFieldDecl | undefined = sizeF >= 0 ? pool.layer.fields[sizeF] : undefined
    const isMesh = r.type === 2
    const isSize2D = r.props.enableSize2D && sizeDecl !== undefined && sizeDecl.lanes >= 2

    for (let i = 0; i < count; i += 1) {
      if (enF >= 0 && pool.readI32(enF, i, 0, -1) === 0) continue
      const x = pool.readF32(posF, i, 0, 0)
      const y = pool.readF32(posF, i, 1, 0)
      const z = pool.readF32(posF, i, 2, 0)
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue

      let size = 1
      let scaleX = 1
      let scaleY = 1
      let scaleZ = 1
      if (isMesh) {
        scaleX = pool.readF32(sizeF, i, 0, 1)
        scaleY = pool.readF32(sizeF, i, 1, scaleX)
        scaleZ = pool.readF32(sizeF, i, 2, scaleX)
        size = Math.max(Math.abs(scaleX), Math.abs(scaleY), Math.abs(scaleZ))
      } else if (isSize2D) {
        scaleX = pool.readF32(sizeF, i, 0, 1)
        scaleY = pool.readF32(sizeF, i, 1, scaleX)
        size = Math.max(Math.abs(scaleX), Math.abs(scaleY))
      } else {
        size = pool.readF32(sizeF, i, 0, 1)
        scaleX = size
        scaleY = size
        scaleZ = size
      }
      if (!Number.isFinite(size) || (r.type !== 1 && r.type !== 5 && Math.abs(size) <= 1e-5)) continue

      const a = pool.readF32(colF, i, 3, 1)
      const fade = pool.readF32(fadeF, i, 0, 1)
      if (!Number.isFinite(a) || !Number.isFinite(fade)) continue
      if (r.type !== 1 && a * fade < 0.0009775 && r.props.transparentType !== 4) continue

      const cr = pool.readF32(colF, i, 0, 1)
      const cg = pool.readF32(colF, i, 1, 1)
      const cb = pool.readF32(colF, i, 2, 1)
      if (!Number.isFinite(cr) || !Number.isFinite(cg) || !Number.isFinite(cb)) continue
      const rawAlphaThresh = pool.readF32(alphaThreshF, i, 0, 0)
      const alphaThreshold = Number.isFinite(rawAlphaThresh) ? rawAlphaThresh : 0

      out.push({
        renderer: r,
        x,
        y,
        z,
        size,
        scaleX,
        scaleY,
        scaleZ,
        rotation: pool.readF32(rotF, i, 0, 0),
        axisX: pool.readF32(axisF, i, 0, 0),
        axisY: pool.readF32(axisF, i, 1, 1),
        axisZ: pool.readF32(axisF, i, 2, 0),
        axis2X: pool.readF32(axis2F, i, 0, 0),
        axis2Y: pool.readF32(axis2F, i, 1, 0),
        axis2Z: pool.readF32(axis2F, i, 2, 1),
        qx: pool.readF32(orientF, i, 0, 0),
        qy: pool.readF32(orientF, i, 1, 0),
        qz: pool.readF32(orientF, i, 2, 0),
        qw: pool.readF32(orientF, i, 3, 1),
        r: cr,
        g: cg,
        b: cb,
        a,
        exposure: pool.readF32(expF, i, 0, 1),
        physicalIntensity: pool.readF32(physF, i, 0, 1),
        fade,
        baseContrib: pool.readF32(baseCF, i, 0, 1),
        blendContrib: pool.readF32(blendCF, i, 0, 1),
        baseUv0: pool.readF32(baseUvF, i, 0, 1),
        baseUv1: pool.readF32(baseUvF, i, 1, 1),
        baseUv2: pool.readF32(baseUvF, i, 2, 0),
        baseUv3: pool.readF32(baseUvF, i, 3, 0),
        blendUv0: pool.readF32(blendUvF, i, 0, 1),
        blendUv1: pool.readF32(blendUvF, i, 1, 1),
        blendUv2: pool.readF32(blendUvF, i, 2, 0),
        blendUv3: pool.readF32(blendUvF, i, 3, 0),
        blendMaskUv0: pool.readF32(bmUvF, i, 0, 1),
        blendMaskUv1: pool.readF32(bmUvF, i, 1, 1),
        blendMaskUv2: pool.readF32(bmUvF, i, 2, 0),
        blendMaskUv3: pool.readF32(bmUvF, i, 3, 0),
        alphaMaskUv0: pool.readF32(amUvF, i, 0, 1),
        alphaMaskUv1: pool.readF32(amUvF, i, 1, 1),
        alphaMaskUv2: pool.readF32(amUvF, i, 2, 0),
        alphaMaskUv3: pool.readF32(amUvF, i, 3, 0),
        blendDistortIntensity: pool.readF32(bdIntF, i, 0, 0),
        blendDistortUv0: pool.readF32(bdUvF, i, 0, 1),
        blendDistortUv1: pool.readF32(bdUvF, i, 1, 1),
        blendDistortUv2: pool.readF32(bdUvF, i, 2, 0),
        blendDistortUv3: pool.readF32(bdUvF, i, 3, 0),
        maskDistortIntensity: pool.readF32(mdIntF, i, 0, 0),
        maskDistortUv0: pool.readF32(mdUvF, i, 0, 1),
        maskDistortUv1: pool.readF32(mdUvF, i, 1, 1),
        maskDistortUv2: pool.readF32(mdUvF, i, 2, 0),
        maskDistortUv3: pool.readF32(mdUvF, i, 3, 0),
        alphaCursorX: pool.readF32(aCurF, i, 0, 0),
        alphaCursorY: pool.readF32(aCurF, i, 1, 0),
        dissolveUv0: pool.readF32(disUvF, i, 0, 1),
        dissolveUv1: pool.readF32(disUvF, i, 1, 1),
        dissolveUv2: pool.readF32(disUvF, i, 2, 0),
        dissolveUv3: pool.readF32(disUvF, i, 3, 0),
        gradCursorX: pool.readF32(gCurF, i, 0, 0),
        gradCursorY: pool.readF32(gCurF, i, 1, 0),
        fresnelCursor: pool.readF32(fCurF, i, 0, 0),
        dispDist: pool.readF32(dispDF, i, 0, 0),
        dispUv0: pool.readF32(dispUvF, i, 0, 1),
        dispUv1: pool.readF32(dispUvF, i, 1, 1),
        dispUv2: pool.readF32(dispUvF, i, 2, 0),
        dispUv3: pool.readF32(dispUvF, i, 3, 0),
        atlasTexId: pool.readF32(atlasF, i, 0, 0),
        customTexU: pool.readF32(cTexUF, i, 0, 0),
        ribbonEmitterId: r.type === 1 ? pool.readI32(ribIdF, i, 0, 0) : 0,
        ribbonSeq: r.type === 1 ? pool.readI32(ribIdF, i, 1, 0) : 0,
        ribbonPrevSeq: r.type === 1 ? pool.readI32(ribPrevF, i, 1, -1) : -1,
        decalSizeX: pool.readF32(decalSzF, i, 0, 1),
        decalSizeY: pool.readF32(decalSzF, i, 1, 1),
        decalSizeZ: pool.readF32(decalSzF, i, 2, 1),
        decalWeight: pool.readF32(decalWF, i, 0, 1),
        alphaThreshold,
      })
    }
  }
}
