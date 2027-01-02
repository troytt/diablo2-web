/**
 * Binary `.pvfx` v1 Pack Loader (`src/common/d2r-vfx/pkfx-loader.ts`).
 *
 * Parses the compact container produced by `tools/d2r-baker/pkfx_compiler.py`,
 * slices 4-byte-aligned bytecode, constant pools, and curve tables, restores
 * default renderer properties, and pre-resolves every VM stream & intrinsic ID
 * so simulation executes with zero string hashing.
 *
 * Pure deterministic module (zero DOM/WebGL/Node imports).
 */

import {
  PKFX_PVFX_MAGIC,
  PKFX_PVFX_VERSION,
  PkfxStreamKind,
  pkfxDataTypeLanes,
  type PkfxAttributeDecl,
  type PkfxCompiledBlob,
  type PkfxEffectDef,
  type PkfxEntrySlot,
  type PkfxEventDecl,
  type PkfxEventPayloadDecl,
  type PkfxEventSlot,
  type PkfxFieldDecl,
  type PkfxLayerDecl,
  type PkfxRendererDecl,
  type PkfxRendererInput,
  type PkfxRendererProps,
  type PkfxSampler,
  type PkfxStreamBinding,
} from './pkfx-types.ts'
import { resolvePkfxIntrinsicId } from './pkfx-vm.ts'

export const DEFAULT_RENDERER_PROPS: PkfxRendererProps = Object.freeze({
  billboardingMode: 0,
  enableSize2D: false,
  transparentType: 0,
  multiplicative: false,
  opaque: false,
  opaqueMaskThreshold: 0.5,
  backfaceCulling: false,
  cameraSortOffset: 0.0,
  globalSortOverride: 0,
  physicalExposure: false,
  softParticles: false,
  softnessDistance: 1.0,
  atlas: false,
  atlasSubDiv: [1, 1] as readonly [number, number],
  atlasBlending: 0,
  atlasAlphaOnly: false,
  flipU: false,
  flipV: false,
  rotateTex: false,
  flipUVs: false,
  enableRendering: true,
  hasBlend: false,
  blendOp: 0,
  baseClamp: false,
  blendClamp: false,
  baseInvert: false,
  hasBlendMask: false,
  blendMaskOp: 0,
  blendMaskInvert: false,
  blendMaskClamp: false,
  hasAlphaMask: false,
  alphaMaskOp: 0,
  alphaMaskInvert: false,
  alphaOnly: false,
  alphaMaskClamp: true,
  hasUvDistortion: false,
  hasAlphaRemap: false,
  alphaRemapDissolve: false,
  alphaRemapClamp: true,
  hasGradientRemap: false,
  gradientClamp: true,
  hasFresnel: false,
  fresnelBlendOp: 0,
  fresnelApplyColor: false,
  fresnelApplyAlpha: false,
  fresnelDoubleSided: false,
  hasVertexDisplacement: false,
  dispClamp: false,
  hasCustomTextureU: false,
  hasMonsterFade: false,
  attenuationSteepness: 0.3,
  baseTex: null,
  blendTex: null,
  blendMaskTex: null,
  alphaMaskTex: null,
  blendDistortTex: null,
  maskDistortTex: null,
  alphaRemapTex: null,
  gradientRemapTex: null,
  fresnelTex: null,
  dispTex: null,
  diffuseTex: null,
  emissiveTex: null,
  meshKey: null,
})

interface RawBlobRef {
  readonly 0: number
  readonly 1: number
}

interface RawPackMeta {
  readonly schema: number
  readonly group: string
  readonly effects: readonly Record<string, unknown>[]
}

function decodeUtf8(bytes: Uint8Array): string {
  if (typeof TextDecoder === 'function') {
    return new TextDecoder('utf-8').decode(bytes)
  }
  let out = ''
  for (let i = 0; i < bytes.byteLength; i += 1) {
    out += String.fromCharCode(bytes[i]!)
  }
  return out
}

function isFloatDataType(dt: number): boolean {
  return dt === 31 || dt === 32 || dt === 33 || dt === 34 || dt === 36
}

function parseAttr(raw: Record<string, unknown>): PkfxAttributeDecl {
  const name = String(raw.name ?? '')
  const type = Number(raw.type ?? 31)
  const isFloat = isFloatDataType(type)
  const def = Array.isArray(raw.default) ? (raw.default as number[]) : [0, 0, 0, 0]
  const v0 = Number(def[0] ?? 0)
  const v1 = Number(def[1] ?? 0)
  const v2 = Number(def[2] ?? 0)
  const v3 = Number(def[3] ?? 0)
  return {
    name,
    type,
    isFloat,
    defaultF32: [v0, v1, v2, v3],
    defaultI32: [v0 | 0, v1 | 0, v2 | 0, v3 | 0],
  }
}

function parseEvent(raw: Record<string, unknown> | null | undefined): PkfxEventDecl | null {
  if (!raw) return null
  const name = String(raw.name ?? '')
  const flags = Number(raw.flags ?? 0)
  const rawPayloads = Array.isArray(raw.payloads) ? (raw.payloads as Record<string, unknown>[]) : []
  const payloads: PkfxEventPayloadDecl[] = []
  const payloadIndexByName = new Map<string, number>()
  for (let i = 0; i < rawPayloads.length; i += 1) {
    const rp = rawPayloads[i]!
    const pn = String(rp.name ?? '')
    const pt = Number(rp.type ?? 0)
    payloads.push({
      name: pn,
      type: pt,
      lanes: pkfxDataTypeLanes(pt),
      fieldSlot: Number(rp.fieldSlot ?? 0),
    })
    if (pn.length > 0 && !payloadIndexByName.has(pn)) {
      payloadIndexByName.set(pn, i)
    }
  }
  return { name, flags, payloads, payloadIndexByName }
}

function sliceF32(binBytes: Uint8Array, ref: RawBlobRef | undefined): Float32Array {
  if (!ref || ref[1] <= 0) return new Float32Array(0)
  const off = ref[0]
  const len = ref[1]
  if (off < 0 || off + len > binBytes.byteLength || (len & 3) !== 0) {
    throw new Error(`Invalid .pvfx f32 slice [${String(off)}, ${String(len)}]`)
  }
  const absOff = binBytes.byteOffset + off
  if ((absOff & 3) === 0) {
    return new Float32Array(binBytes.buffer, absOff, len >>> 2)
  }
  const copy = binBytes.slice(off, off + len)
  return new Float32Array(copy.buffer, 0, len >>> 2)
}

function sliceU8(binBytes: Uint8Array, ref: RawBlobRef | undefined): Uint8Array {
  if (!ref || ref[1] <= 0) return new Uint8Array(0)
  const off = ref[0]
  const len = ref[1]
  if (off < 0 || off + len > binBytes.byteLength) {
    throw new Error(`Invalid .pvfx u8 slice [${String(off)}, ${String(len)}]`)
  }
  return binBytes.subarray(off, off + len)
}

function parseOptionalVec3(raw: unknown): readonly [number, number, number] | null {
  if (!Array.isArray(raw) || raw.length < 3) return null
  const x = Number(raw[0] ?? 0)
  const y = Number(raw[1] ?? 0)
  const z = Number(raw[2] ?? 0)
  return [
    Number.isFinite(x) ? x : 0,
    Number.isFinite(y) ? y : 0,
    Number.isFinite(z) ? z : 0,
  ]
}

function parseSampler(raw: Record<string, unknown>, binBytes: Uint8Array): PkfxSampler {
  const kind = Number(raw.type ?? 0)
  const name = String(raw.name ?? '')
  if (kind === 3) {
    const tangentsRef = raw.tangentsRef as RawBlobRef | undefined
    return {
      kind: 3,
      name,
      dim: Number(raw.dim ?? 1),
      interp: Number(raw.interp ?? 0),
      wrap: Number(raw.wrap ?? 0),
      count: Number(raw.count ?? 0),
      times: sliceF32(binBytes, raw.timesRef as RawBlobRef | undefined),
      values: sliceF32(binBytes, raw.valuesRef as RawBlobRef | undefined),
      tangents: tangentsRef && tangentsRef[1] > 0 ? sliceF32(binBytes, tangentsRef) : null,
    }
  }
  if (kind === 4) {
    const arr = Array.isArray(raw.eventTimes) ? (raw.eventTimes as number[]) : []
    const times = new Float32Array(arr.length)
    let maxT = 0
    for (let i = 0; i < arr.length; i += 1) {
      const v = Number(arr[i] ?? 0)
      times[i] = v
      if (v > maxT) maxT = v
    }
    return { kind: 4, name, eventTimes: times, duration: maxT }
  }
  if (kind === 5) {
    return {
      kind: 5,
      name,
      shapeType: Number(raw.shapeType ?? 0),
      sampleMode: Number(raw.sampleMode ?? 1),
      radius: Number(raw.radius ?? 1.0),
      innerRadius: Number(raw.innerRadius ?? 0.0),
      height: Number(raw.height ?? 0.0),
      dimensions: parseOptionalVec3(raw.dimensions),
      scale: parseOptionalVec3(raw.scale),
      position: parseOptionalVec3(raw.position),
      rotation: parseOptionalVec3(raw.rotation),
    }
  }
  const ax = Array.isArray(raw.axisScale) ? (raw.axisScale as number[]) : [1, 1, 1]
  const finiteNum = (v: unknown, fallback: number): number => {
    const n = Number(v ?? fallback)
    return Number.isFinite(n) ? n : fallback
  }
  const rawOct = finiteNum(raw.octaves, 1)
  return {
    kind: 9,
    name,
    intensity: finiteNum(raw.intensity, 1.0),
    scale: finiteNum(raw.scale, 1.0),
    frequency: finiteNum(raw.frequency, 1.0),
    octaves: Math.max(1, Math.min(4, rawOct | 0)),
    roughness: finiteNum(raw.roughness, 0.5),
    gain: finiteNum(raw.gain, 0.5),
    flags: finiteNum(raw.flags, 0) | 0,
    axisScale: [finiteNum(ax[0], 1), finiteNum(ax[1], 1), finiteNum(ax[2], 1)],
    animSpeed: finiteNum(raw.animSpeed, 0),
    seed: finiteNum(raw.seed, 0) | 0,
  }
}

function parseRenderer(
  raw: Record<string, unknown>,
  inStencilEffect: boolean,
  fields: readonly PkfxFieldDecl[],
): PkfxRendererDecl {
  const type = Number(raw.type ?? 0)
  const material = String(raw.material ?? 'Default_Billboard')
  const rawProps = (raw.props as Record<string, unknown> | undefined) ?? {}
  const props: PkfxRendererProps = {
    ...DEFAULT_RENDERER_PROPS,
    ...(rawProps as Partial<PkfxRendererProps>),
  }
  const rawInputs = Array.isArray(raw.inputs) ? (raw.inputs as Record<string, unknown>[]) : []
  const inputs: PkfxRendererInput[] = []
  const semanticField = new Int16Array(32)
  semanticField.fill(-1)
  const namedField = new Map<string, number>()
  for (let i = 0; i < rawInputs.length; i += 1) {
    const ri = rawInputs[i]!
    const semantic = Number(ri.semantic ?? 0)
    const fieldIdx = Number(ri.fieldIdx ?? -1)
    const name = String(ri.name ?? '')
    const itype = Number(ri.type ?? 0)
    inputs.push({ semantic, fieldIdx, name, type: itype })
    if (semantic >= 0 && semantic < 32) {
      semanticField[semantic] = fieldIdx
    } else if (semantic >= 100 && name.length > 0) {
      namedField.set(name, fieldIdx)
    }
  }
  const blendCF = namedField.get('Blend.BlendContribution')
  let blendContribIsOne = false
  if (blendCF === undefined || blendCF < 0 || blendCF >= fields.length) {
    blendContribIsOne = true
  } else {
    const bf = fields[blendCF]!
    if (bf.isConst && bf.constF32 !== null && bf.constF32[0] === 1) {
      blendContribIsOne = true
    }
  }
  return {
    type,
    material,
    inputs,
    semanticField,
    namedField,
    props,
    ...(inStencilEffect ? { inStencilEffect: true } : {}),
    blendContribIsOne,
  }
}

function resolveStreamBinding(
  name: string,
  dtype: number,
  fieldByName: ReadonlyMap<string, number>,
  fields: readonly PkfxFieldDecl[],
  effectAttrByName: ReadonlyMap<string, number>,
  layerAttrByName: ReadonlyMap<string, number>,
  samplerByName: ReadonlyMap<string, number>,
  outEventByName: ReadonlyMap<string, number>,
): PkfxStreamBinding {
  const lanes = pkfxDataTypeLanes(dtype)
  if (name.length === 0) {
    return { kind: PkfxStreamKind.None, index: -1, isLayerAttrib: false, lanes }
  }
  if (name === 'ParticleContextI') return { kind: PkfxStreamKind.ContextI, index: 0, isLayerAttrib: false, lanes: 1 }
  if (name === 'ParticleContextS') return { kind: PkfxStreamKind.ContextS, index: 0, isLayerAttrib: false, lanes: 1 }
  if (name === 'RandContext') return { kind: PkfxStreamKind.RandCtx, index: 0, isLayerAttrib: false, lanes: 1 }
  if (name === 'SceneContext') return { kind: PkfxStreamKind.SceneCtx, index: 0, isLayerAttrib: false, lanes: 1 }
  if (name === 'scene.dt') return { kind: PkfxStreamKind.SceneDt, index: 0, isLayerAttrib: false, lanes: 1 }
  if (name === 'effect.dt') return { kind: PkfxStreamKind.EffectDt, index: 0, isLayerAttrib: false, lanes: 1 }
  if (name === 'EffectID') return { kind: PkfxStreamKind.EffectId, index: 0, isLayerAttrib: false, lanes: 1 }
  if (name.startsWith('internal_')) return { kind: PkfxStreamKind.Internal, index: 0, isLayerAttrib: false, lanes }

  if (name.startsWith('__a_')) {
    const bare = name.slice(4)
    const ei = effectAttrByName.get(bare)
    if (ei !== undefined) {
      return { kind: PkfxStreamKind.Attrib, index: ei, isLayerAttrib: false, lanes }
    }
    const li = layerAttrByName.get(name)
    if (li !== undefined) {
      return { kind: PkfxStreamKind.Attrib, index: li, isLayerAttrib: true, lanes }
    }
    return { kind: PkfxStreamKind.None, index: -1, isLayerAttrib: false, lanes }
  }

  const si = samplerByName.get(name)
  if (si !== undefined) {
    return { kind: PkfxStreamKind.Sampler, index: si, isLayerAttrib: false, lanes: 1 }
  }

  const oi = outEventByName.get(name)
  if (oi !== undefined) {
    return { kind: PkfxStreamKind.OutEvent, index: oi, isLayerAttrib: false, lanes: 1 }
  }

  const fi = fieldByName.get(name)
  if (fi !== undefined) {
    return { kind: PkfxStreamKind.Field, index: fi, isLayerAttrib: false, lanes: fields[fi]!.lanes }
  }

  return { kind: PkfxStreamKind.None, index: -1, isLayerAttrib: false, lanes }
}

function parseBlob(
  raw: Record<string, unknown> | null | undefined,
  binBytes: Uint8Array,
  fieldByName: ReadonlyMap<string, number>,
  fields: readonly PkfxFieldDecl[],
  effectAttrByName: ReadonlyMap<string, number>,
  layerAttrByName: ReadonlyMap<string, number>,
  samplerByName: ReadonlyMap<string, number>,
  outEventByName: ReadonlyMap<string, number>,
): PkfxCompiledBlob | null {
  if (!raw) return null
  const bytecode = sliceU8(binBytes, raw.bcRef as RawBlobRef | undefined)
  const cpF32 = sliceF32(binBytes, raw.cpRef as RawBlobRef | undefined)
  const cpI32 = new Int32Array(cpF32.buffer, cpF32.byteOffset, cpF32.length)
  const streamNames = Array.isArray(raw.streamNames) ? (raw.streamNames as string[]) : []
  const streamTypes = Array.isArray(raw.streamTypes) ? (raw.streamTypes as number[]) : []
  const streams: PkfxStreamBinding[] = []
  for (let i = 0; i < streamNames.length; i += 1) {
    streams.push(
      resolveStreamBinding(
        String(streamNames[i] ?? ''),
        Number(streamTypes[i] ?? 0),
        fieldByName,
        fields,
        effectAttrByName,
        layerAttrByName,
        samplerByName,
        outEventByName,
      ),
    )
  }
  const intrinsics = Array.isArray(raw.intrinsics) ? (raw.intrinsics as string[]) : []
  const intrinsicIds = new Uint8Array(intrinsics.length)
  for (let i = 0; i < intrinsics.length; i += 1) {
    intrinsicIds[i] = resolvePkfxIntrinsicId(String(intrinsics[i] ?? ''))
  }
  return {
    stage: Number(raw.stage ?? 0),
    insnCount: Number(raw.insnCount ?? 0),
    regConst: Number(raw.regConst ?? 0),
    regInst: Number(raw.regInst ?? 0),
    regSimd: Number(raw.regSimd ?? 0),
    cpCount: Number(raw.cpCount ?? 0),
    bytecode,
    cpF32,
    cpI32,
    streams,
    intrinsics,
    intrinsicIds,
  }
}

export function parsePvfxPack(bytes: Uint8Array): Map<string, PkfxEffectDef> {
  if (bytes.byteLength < 16) {
    throw new Error(`Truncated .pvfx pack (${String(bytes.byteLength)} bytes)`)
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const magic = dv.getUint32(0, true)
  if (magic !== PKFX_PVFX_MAGIC) {
    throw new Error(`Invalid .pvfx magic 0x${magic.toString(16)}`)
  }
  const ver = dv.getUint16(4, true)
  if (ver !== PKFX_PVFX_VERSION) {
    throw new Error(`Unsupported .pvfx version ${String(ver)}`)
  }
  const jsonLen = dv.getUint32(8, true)
  const binLen = dv.getUint32(12, true)
  const jsonStart = 16
  const jsonEnd = jsonStart + jsonLen
  const pad = (4 - (jsonEnd & 3)) & 3
  const binStart = jsonEnd + pad
  if (binStart + binLen !== bytes.byteLength) {
    throw new Error(
      `.pvfx size mismatch: expected ${String(binStart + binLen)}, got ${String(bytes.byteLength)}`,
    )
  }

  const meta = JSON.parse(decodeUtf8(bytes.subarray(jsonStart, jsonEnd))) as RawPackMeta
  const binBytes = bytes.subarray(binStart, binStart + binLen)
  const out = new Map<string, PkfxEffectDef>()

  for (let ei = 0; ei < meta.effects.length; ei += 1) {
    const re = meta.effects[ei]!
    const id = String(re.id ?? '')
    const rawAttrs = Array.isArray(re.attributes) ? (re.attributes as Record<string, unknown>[]) : []
    const attributes: PkfxAttributeDecl[] = []
    const attribIndexByName = new Map<string, number>()
    for (let i = 0; i < rawAttrs.length; i += 1) {
      const a = parseAttr(rawAttrs[i]!)
      attributes.push(a)
      if (a.name.length > 0 && !attribIndexByName.has(a.name)) {
        attribIndexByName.set(a.name, i)
      }
    }

    const rawEntries = Array.isArray(re.entrySlots) ? (re.entrySlots as Record<string, unknown>[]) : []
    const entrySlots: PkfxEntrySlot[] = rawEntries.map((x) => ({
      name: String(x.name ?? ''),
      eventSlotIdx: Number(x.eventSlotIdx ?? 0),
    }))

    const rawEventSlots = Array.isArray(re.eventSlots) ? (re.eventSlots as Record<string, unknown>[]) : []
    const eventSlots: PkfxEventSlot[] = rawEventSlots.map((x) => ({
      name: String(x.name ?? ''),
      emitterLayerIdx: Number(x.emitterLayerIdx ?? 0),
      receiverLayerIndices: Array.isArray(x.receiverLayerIndices)
        ? (x.receiverLayerIndices as number[]).map((n) => Number(n) | 0)
        : [],
    }))

    const startSet = new Set<number>()
    for (let i = 0; i < entrySlots.length; i += 1) {
      const es = entrySlots[i]!
      const slot = eventSlots[es.eventSlotIdx]
      if (slot && slot.emitterLayerIdx === -1) {
        startSet.add(es.eventSlotIdx)
      }
    }
    if (startSet.size === 0 && eventSlots.length > 0) {
      startSet.add(0)
    }
    const startEventSlots = [...startSet]

    const rawLayers = Array.isArray(re.layers) ? (re.layers as Record<string, unknown>[]) : []
    let hasStencilMesh = false
    for (let li = 0; li < rawLayers.length && !hasStencilMesh; li += 1) {
      const rrs = rawLayers[li]?.renderers
      if (!Array.isArray(rrs)) continue
      for (let ri = 0; ri < rrs.length; ri += 1) {
        if (String((rrs[ri] as Record<string, unknown>)?.material ?? '') === 'Diablo_Stencil_Mesh') {
          hasStencilMesh = true
          break
        }
      }
    }
    const layers: PkfxLayerDecl[] = []
    for (let li = 0; li < rawLayers.length; li += 1) {
      const rl = rawLayers[li]!
      const rawFields = Array.isArray(rl.fields) ? (rl.fields as Record<string, unknown>[]) : []
      const fields: PkfxFieldDecl[] = []
      const fieldByName = new Map<string, number>()
      let lifeRatioField = -1
      let invLifeField = -1
      let flagsField = -1
      let effectIdField = -1
      let ribbonIdField = -1
      let ribbonPrevIdField = -1

      for (let fi = 0; fi < rawFields.length; fi += 1) {
        const rf = rawFields[fi]!
        const fid = Number(rf.id ?? 0)
        const ftype = Number(rf.type ?? 31)
        const lanes = pkfxDataTypeLanes(ftype)
        const flags = Number(rf.flags ?? 0)
        const isConst = (flags & 0x04) !== 0
        let constI32: Int32Array | null = null
        let constF32: Float32Array | null = null
        if (Array.isArray(rf.const)) {
          const buf = new ArrayBuffer(16)
          constI32 = new Int32Array(buf)
          constF32 = new Float32Array(buf)
          const arr = rf.const as number[]
          if (isFloatDataType(ftype)) {
            for (let k = 0; k < Math.min(4, arr.length); k += 1) constF32[k] = Number(arr[k] ?? 0)
          } else {
            for (let k = 0; k < Math.min(4, arr.length); k += 1) constI32[k] = Number(arr[k] ?? 0) | 0
          }
        }
        fields.push({ id: fid, type: ftype, lanes, flags, isConst, constI32, constF32 })

        if (fid === 0) {
          lifeRatioField = fi
          fieldByName.set('self.lifeRatio', fi)
        } else if (fid === 1) {
          invLifeField = fi
          fieldByName.set('self.invLife', fi)
        } else if (fid === 2) {
          flagsField = fi
          fieldByName.set('self.flags', fi)
        } else if (fid === 3) {
          effectIdField = fi
        } else if (fid === 4) {
          ribbonIdField = fi
        } else if (fid === 5) {
          ribbonPrevIdField = fi
        } else if (fid >= 7) {
          fieldByName.set((fid - 7).toString(16).toUpperCase(), fi)
        }
      }

      const rawLayerAttrs = Array.isArray(rl.attribs) ? (rl.attribs as Record<string, unknown>[]) : []
      const layerAttribs: PkfxAttributeDecl[] = []
      const layerAttrByName = new Map<string, number>()
      for (let i = 0; i < rawLayerAttrs.length; i += 1) {
        const a = parseAttr(rawLayerAttrs[i]!)
        layerAttribs.push(a)
        if (a.name.length > 0 && !layerAttrByName.has(a.name)) {
          layerAttrByName.set(a.name, i)
        }
      }

      const inEvent = parseEvent(rl.inEvent as Record<string, unknown> | null)
      const rawOutDefs = Array.isArray(rl.outEventDefs)
        ? (rl.outEventDefs as Record<string, unknown>[])
        : []
      const outEventDefs: PkfxEventDecl[] = []
      const outEventByName = new Map<string, number>()
      let onDeathEventIdx = -1
      for (let i = 0; i < rawOutDefs.length; i += 1) {
        const ev = parseEvent(rawOutDefs[i]!)!
        outEventDefs.push(ev)
        if (ev.name.length > 0 && !outEventByName.has(ev.name)) {
          outEventByName.set(ev.name, i)
        }
        if (ev.name === '__e_OnDeath' || ev.name === 'OnDeath') {
          onDeathEventIdx = i
        }
      }

      const outEvents = Array.isArray(rl.outEvents)
        ? (rl.outEvents as number[]).map((n) => Number(n) | 0)
        : []
      const inEvents = Array.isArray(rl.inEvents)
        ? (rl.inEvents as number[]).map((n) => Number(n) | 0)
        : []

      // Match outEventDefs[i] -> graph eventSlots index (by name first, fallback positional)
      const outEventToSlot = new Int16Array(outEventDefs.length)
      outEventToSlot.fill(-1)
      const usedSlots = new Set<number>()
      for (let i = 0; i < outEventDefs.length; i += 1) {
        const ename = outEventDefs[i]!.name
        const bare = ename.startsWith('__e_') ? ename.slice(4) : ename
        let matched = -1
        for (let j = 0; j < outEvents.length; j += 1) {
          const slotIdx = outEvents[j]!
          if (usedSlots.has(slotIdx)) continue
          const slot = eventSlots[slotIdx]
          if (slot && (slot.name === ename || slot.name === bare)) {
            matched = slotIdx
            break
          }
        }
        if (matched >= 0) {
          outEventToSlot[i] = matched
          usedSlots.add(matched)
        }
      }
      for (let i = 0; i < outEventDefs.length; i += 1) {
        if (outEventToSlot[i] !== -1) continue
        if (i < outEvents.length && !usedSlots.has(outEvents[i]!)) {
          outEventToSlot[i] = outEvents[i]!
          usedSlots.add(outEvents[i]!)
        } else {
          for (let j = 0; j < outEvents.length; j += 1) {
            if (!usedSlots.has(outEvents[j]!)) {
              outEventToSlot[i] = outEvents[j]!
              usedSlots.add(outEvents[j]!)
              break
            }
          }
        }
      }

      const rawSamplers = Array.isArray(rl.samplers) ? (rl.samplers as Record<string, unknown>[]) : []
      const samplers: PkfxSampler[] = []
      const samplerByName = new Map<string, number>()
      for (let i = 0; i < rawSamplers.length; i += 1) {
        const s = parseSampler(rawSamplers[i]!, binBytes)
        samplers.push(s)
        if (s.name.length > 0 && !samplerByName.has(s.name)) {
          samplerByName.set(s.name, i)
        }
      }

      const rawRenderers = Array.isArray(rl.renderers) ? (rl.renderers as Record<string, unknown>[]) : []
      const renderers = rawRenderers.map((x) => parseRenderer(x, hasStencilMesh, fields))

      const spawn = parseBlob(
        rl.spawn as Record<string, unknown> | null,
        binBytes,
        fieldByName,
        fields,
        attribIndexByName,
        layerAttrByName,
        samplerByName,
        outEventByName,
      )
      const evolve = parseBlob(
        rl.evolve as Record<string, unknown> | null,
        binBytes,
        fieldByName,
        fields,
        attribIndexByName,
        layerAttrByName,
        samplerByName,
        outEventByName,
      )

      layers.push({
        index: li,
        name: String(rl.name ?? `L${String(li)}`),
        inEvents,
        outEvents,
        stageMask: Number(rl.stageMask ?? 0),
        isRibbon: rl.isRibbon === true,
        isVisible: rl.isVisible !== false,
        fields,
        attribs: layerAttribs,
        inEvent,
        outEventDefs,
        outEventToSlot,
        samplers,
        renderers,
        spawn,
        evolve,
        lifeRatioField,
        invLifeField,
        flagsField,
        effectIdField,
        ribbonIdField,
        ribbonPrevIdField,
        onDeathEventIdx,
      })
    }

    // Defensive fallback for graphs whose start event slots have empty receiver lists
    // while top-level layers have no incoming events (`inEvents.length === 0`).
    let hasStartReceivers = false
    for (let i = 0; i < startEventSlots.length; i += 1) {
      const slot = eventSlots[startEventSlots[i]!]
      if (slot !== undefined && slot.receiverLayerIndices.length > 0) {
        hasStartReceivers = true
        break
      }
    }
    if (!hasStartReceivers && layers.length > 0) {
      const rootIndices: number[] = []
      for (let li = 0; li < layers.length; li += 1) {
        if (layers[li]!.inEvents.length === 0) {
          rootIndices.push(li)
        }
      }
      if (rootIndices.length > 0) {
        if (startEventSlots.length > 0 && eventSlots[startEventSlots[0]!] !== undefined) {
          const targetSlot = eventSlots[startEventSlots[0]!]!
          eventSlots[startEventSlots[0]!] = {
            name: targetSlot.name,
            emitterLayerIdx: targetSlot.emitterLayerIdx,
            receiverLayerIndices: rootIndices,
          }
        } else {
          const newIdx = eventSlots.length
          eventSlots.push({ name: '', emitterLayerIdx: -1, receiverLayerIndices: rootIndices })
          startEventSlots.push(newIdx)
        }
      }
    }

    out.set(id, {
      id,
      attributes,
      attribIndexByName,
      entrySlots,
      eventSlots,
      layers,
      startEventSlots,
      ...(hasStencilMesh ? { hasStencilMesh: true } : {}),
    })
  }

  return out
}
