/**
 * Pure Deterministic PopcornFX v2.9.5.1 Runtime Data Contracts (`src/common/d2r-vfx/pkfx-types.ts`).
 *
 * Strictly decoupled from `d2r-ui`, DOM, WebGL, and Node globals.
 */

export const PKFX_PVFX_MAGIC = 0x58465650 // 'PVFX' little-endian
export const PKFX_PVFX_VERSION = 1

export type PkfxDataType =
  | 1 // bool (SIMD mask -1 / 0)
  | 3 // bool3
  | 5 // u8
  | 25 // int
  | 26 // int2
  | 27 // int3
  | 28 // int4
  | 31 // float
  | 32 // float2
  | 33 // float3
  | 34 // float4
  | 36 // orientation (quat xyzw)

export function pkfxDataTypeLanes(dt: number): number {
  switch (dt) {
    case 1:
    case 5:
    case 25:
    case 31:
      return 1
    case 26:
    case 32:
      return 2
    case 3:
    case 27:
    case 33:
      return 3
    case 28:
    case 34:
    case 36:
      return 4
    default:
      return 1
  }
}

export function pkfxOperandTypeLanes(opType: number): number {
  switch (opType) {
    case 0x00:
    case 0x02:
    case 0x06:
    case 0x1a:
    case 0x20:
      return 1
    case 0x1b:
    case 0x21:
      return 2
    case 0x04:
    case 0x1c:
    case 0x22:
      return 3
    case 0x1d:
    case 0x23:
    case 0x25:
      return 4
    default:
      return 1
  }
}

export function pkfxOperandTypeIsFloat(opType: number): boolean {
  return opType === 0x20 || opType === 0x21 || opType === 0x22 || opType === 0x23 || opType === 0x25
}

export function pkfxOperandTypeIsBool(opType: number): boolean {
  return opType === 0x02 || opType === 0x04
}

export interface PkfxAttributeDecl {
  readonly name: string
  readonly type: number
  readonly defaultF32: readonly [number, number, number, number]
  readonly defaultI32: readonly [number, number, number, number]
  readonly isFloat: boolean
}

export interface PkfxEntrySlot {
  readonly name: string
  readonly eventSlotIdx: number
}

export interface PkfxEventSlot {
  readonly name: string
  readonly emitterLayerIdx: number
  readonly receiverLayerIndices: readonly number[]
}

export interface PkfxFieldDecl {
  readonly id: number // 0..6 builtin, 7+ user hex field
  readonly type: number
  readonly lanes: number
  readonly flags: number
  readonly isConst: boolean
  /** Constant 4-lane raw int32 bit pattern (present when isConst or initialized). */
  readonly constI32: Int32Array | null
  readonly constF32: Float32Array | null
}

export interface PkfxEventPayloadDecl {
  readonly name: string
  readonly type: number
  readonly lanes: number
  readonly fieldSlot: number
}

export interface PkfxEventDecl {
  readonly name: string
  readonly flags: number
  readonly payloads: readonly PkfxEventPayloadDecl[]
  readonly payloadIndexByName: ReadonlyMap<string, number>
}

export interface PkfxCurveSampler {
  readonly kind: 3
  readonly name: string
  readonly dim: number
  readonly interp: number // 0=cubic Hermite, 1=linear
  readonly wrap: number // 2=wrap
  readonly count: number
  readonly times: Float32Array
  readonly values: Float32Array
  readonly tangents: Float32Array | null
}

export interface PkfxEventStreamSampler {
  readonly kind: 4
  readonly name: string
  readonly eventTimes: Float32Array
  readonly duration: number
}

export interface PkfxShapeSampler {
  readonly kind: 5
  readonly name: string
  readonly shapeType: number // 0=sphere, 1=box, 3=cylinder
  readonly sampleMode: number
  readonly radius: number
  readonly innerRadius: number
  readonly height: number
  readonly dimensions: readonly [number, number, number] | null
  readonly scale: readonly [number, number, number] | null
  readonly position: readonly [number, number, number] | null
  readonly rotation: readonly [number, number, number] | null
}

export interface PkfxTurbulenceSampler {
  readonly kind: 9
  readonly name: string
  readonly intensity: number
  readonly scale: number
  readonly frequency: number
  readonly octaves: number
  readonly roughness: number
  readonly gain: number
  readonly flags: number
  readonly axisScale: readonly [number, number, number]
  readonly animSpeed: number
  readonly seed: number
}

export type PkfxSampler =
  | PkfxCurveSampler
  | PkfxEventStreamSampler
  | PkfxShapeSampler
  | PkfxTurbulenceSampler

export type PkfxMaterialName =
  | 'Diablo_Uber'
  | 'Diablo_Uber_Ribbon'
  | 'Diablo_Uber_Mesh'
  | 'Diablo_Smoke'
  | 'Diablo_Liquid'
  | 'Diablo_Liquid_Ribbon'
  | 'Diablo_Liquid_Mesh'
  | 'Diablo_Default_Mesh'
  | 'Diablo_Standard_Mesh'
  | 'Diablo_Stencil_Mesh'
  | 'Diablo_Decal'
  | 'Diablo_Light'
  | 'Diablo_Sound'
  | 'Default_Billboard'
  | 'Default_Ribbon'
  | 'Default_Mesh'
  | string

export interface PkfxRendererProps {
  readonly billboardingMode: number
  readonly enableSize2D: boolean
  readonly transparentType: number // 0=add, 1=alphaAdd, 2=premul, 3=alphaBlend, 4=opaque
  readonly multiplicative: boolean
  readonly opaque: boolean
  readonly opaqueMaskThreshold: number
  readonly backfaceCulling: boolean
  readonly cameraSortOffset: number
  readonly globalSortOverride: number
  readonly physicalExposure: boolean
  readonly softParticles: boolean
  readonly softnessDistance: number
  readonly atlas: boolean
  readonly atlasSubDiv: readonly [number, number]
  readonly atlasBlending: number
  readonly atlasAlphaOnly: boolean
  readonly flipU: boolean
  readonly flipV: boolean
  readonly rotateTex: boolean
  readonly flipUVs: boolean
  readonly enableRendering: boolean
  readonly hasBlend: boolean
  readonly blendOp: number
  readonly baseClamp: boolean
  readonly blendClamp: boolean
  readonly baseInvert?: boolean | undefined
  readonly hasBlendMask: boolean
  readonly blendMaskOp: number
  readonly blendMaskInvert: boolean
  readonly blendMaskClamp: boolean
  readonly hasAlphaMask: boolean
  readonly alphaMaskOp: number
  readonly alphaMaskInvert: boolean
  readonly alphaOnly: boolean
  readonly alphaMaskClamp: boolean
  readonly hasUvDistortion: boolean
  readonly hasAlphaRemap: boolean
  readonly alphaRemapDissolve: boolean
  readonly alphaRemapClamp: boolean
  readonly hasGradientRemap: boolean
  readonly gradientClamp: boolean
  readonly hasFresnel: boolean
  readonly fresnelBlendOp: number
  readonly fresnelApplyColor: boolean
  readonly fresnelApplyAlpha: boolean
  readonly fresnelDoubleSided: boolean
  readonly hasVertexDisplacement: boolean
  readonly dispClamp: boolean
  readonly hasCustomTextureU: boolean
  readonly hasMonsterFade: boolean
  readonly attenuationSteepness: number
  readonly baseTex: string | null
  readonly blendTex: string | null
  readonly blendMaskTex: string | null
  readonly alphaMaskTex: string | null
  readonly blendDistortTex: string | null
  readonly maskDistortTex: string | null
  readonly alphaRemapTex: string | null
  readonly gradientRemapTex: string | null
  readonly fresnelTex: string | null
  readonly dispTex: string | null
  readonly diffuseTex: string | null
  readonly emissiveTex: string | null
  readonly meshKey: string | null
}

export interface PkfxRendererInput {
  readonly semantic: number
  readonly fieldIdx: number
  readonly name: string
  readonly type: number
}

export interface PkfxRendererDecl {
  readonly type: number // 0=Billboard, 1=Ribbon, 2=Mesh, 5=Light/Decal
  readonly material: PkfxMaterialName
  readonly inputs: readonly PkfxRendererInput[]
  /** Fast lookup of builtin semantic (<100) -> fieldIdx, or -1 if absent. */
  readonly semanticField: Int16Array
  /** Fast lookup of named material input -> fieldIdx. */
  readonly namedField: ReadonlyMap<string, number>
  readonly props: PkfxRendererProps
  /** True when the owning effect includes a `Diablo_Stencil_Mesh` 3D terrain cutout layer. */
  readonly inStencilEffect?: boolean | undefined
  /** True when `Blend.BlendContribution` is absent or a constant `1.0` (enables no-op white-blend stripping). */
  readonly blendContribIsOne?: boolean | undefined
}

export const enum PkfxStreamKind {
  None = 0,
  Field = 1,
  Attrib = 2,
  Sampler = 3,
  OutEvent = 4,
  SceneDt = 5,
  EffectDt = 6,
  EffectId = 7,
  ContextI = 8,
  ContextS = 9,
  RandCtx = 10,
  SceneCtx = 11,
  Internal = 12,
}

export interface PkfxStreamBinding {
  readonly kind: PkfxStreamKind
  /** Index into layer.fields / effect.attributes / layer.samplers / layer.outEventDefs / layer.attribs. */
  readonly index: number
  /** True when Attrib falls back to layer.attribs (not declared on effect.attributes). */
  readonly isLayerAttrib: boolean
  readonly lanes: number
}

export interface PkfxCompiledBlob {
  readonly stage: number
  readonly insnCount: number
  readonly regConst: number
  readonly regInst: number
  readonly regSimd: number
  readonly cpCount: number
  readonly bytecode: Uint8Array
  readonly cpF32: Float32Array
  readonly cpI32: Int32Array
  readonly streams: readonly PkfxStreamBinding[]
  readonly intrinsics: readonly string[]
  /** Pre-resolved integer intrinsic IDs for zero-string-compare VM dispatch. */
  readonly intrinsicIds: Uint8Array
}

export interface PkfxLayerDecl {
  readonly index: number
  readonly name: string
  readonly inEvents: readonly number[]
  readonly outEvents: readonly number[]
  readonly stageMask: number
  readonly isRibbon: boolean
  readonly isVisible: boolean
  readonly fields: readonly PkfxFieldDecl[]
  readonly attribs: readonly PkfxAttributeDecl[]
  readonly inEvent: PkfxEventDecl | null
  readonly outEventDefs: readonly PkfxEventDecl[]
  /** Maps outEventDefs[i] index -> graph eventSlots index (or -1 if unmatched). */
  readonly outEventToSlot: Int16Array
  readonly samplers: readonly PkfxSampler[]
  readonly renderers: readonly PkfxRendererDecl[]
  readonly spawn: PkfxCompiledBlob | null
  readonly evolve: PkfxCompiledBlob | null
  /** Index in `fields` of builtin `0=self.lifeRatio`, `1=self.invLife`, `2=self.flags`, `3=EffectID`, `4=ribbonId`, `5=ribbonPrevId`, or -1. */
  readonly lifeRatioField: number
  readonly invLifeField: number
  readonly flagsField: number
  readonly effectIdField: number
  readonly ribbonIdField: number
  readonly ribbonPrevIdField: number
  /**
   * Index of `outEventDefs` named `__e_OnDeath` or `OnDeath`, or -1.
   * Retained for binary metadata inspection; PopcornFX v2 compiles `__e_OnDeath` kicks inline into `evolve`.
   */
  readonly onDeathEventIdx: number
}

export interface PkfxEffectDef {
  readonly id: string
  readonly attributes: readonly PkfxAttributeDecl[]
  readonly attribIndexByName: ReadonlyMap<string, number>
  readonly entrySlots: readonly PkfxEntrySlot[]
  readonly eventSlots: readonly PkfxEventSlot[]
  readonly layers: readonly PkfxLayerDecl[]
  /** Precomputed external entry event slot indices (`emitterLayerIdx === -1`). */
  readonly startEventSlots: readonly number[]
  /** True when any layer in the effect declares a `Diablo_Stencil_Mesh` cutout renderer. */
  readonly hasStencilMesh?: boolean | undefined
}

export interface PkfxTransform {
  readonly px: number
  readonly py: number
  readonly pz: number
  readonly qx: number
  readonly qy: number
  readonly qz: number
  readonly qw: number
  readonly sx: number
  readonly sy: number
  readonly sz: number
}

export interface PkfxViewFrame {
  readonly posX: number
  readonly posY: number
  readonly posZ: number
  readonly fwdX: number
  readonly fwdY: number
  readonly fwdZ: number
  readonly sideX: number
  readonly sideY: number
  readonly sideZ: number
  readonly upX: number
  readonly upY: number
  readonly upZ: number
}

export interface PkfxLightOutput {
  readonly x: number
  readonly y: number
  readonly z: number
  readonly r: number
  readonly g: number
  readonly b: number
  readonly power: number
  readonly range: number
  readonly steepness: number
  /** Owning scene entity key (e.g. `m:42`) for selective vanilla-light replacement. */
  readonly ownerEntityKey?: string | undefined
}

/** Compact per-particle snapshot emitted for WebGL2 rendering. */
export interface PkfxRenderParticle {
  readonly renderer: PkfxRendererDecl
  readonly x: number
  readonly y: number
  readonly z: number
  readonly size: number
  readonly scaleX: number
  readonly scaleY: number
  readonly scaleZ: number
  readonly rotation: number
  readonly axisX: number
  readonly axisY: number
  readonly axisZ: number
  readonly axis2X: number
  readonly axis2Y: number
  readonly axis2Z: number
  readonly qx: number
  readonly qy: number
  readonly qz: number
  readonly qw: number
  readonly r: number
  readonly g: number
  readonly b: number
  readonly a: number
  readonly exposure: number
  readonly physicalIntensity: number
  readonly fade: number
  readonly baseContrib: number
  readonly blendContrib: number
  readonly baseUv0: number
  readonly baseUv1: number
  readonly baseUv2: number
  readonly baseUv3: number
  readonly blendUv0: number
  readonly blendUv1: number
  readonly blendUv2: number
  readonly blendUv3: number
  readonly blendMaskUv0: number
  readonly blendMaskUv1: number
  readonly blendMaskUv2: number
  readonly blendMaskUv3: number
  readonly alphaMaskUv0: number
  readonly alphaMaskUv1: number
  readonly alphaMaskUv2: number
  readonly alphaMaskUv3: number
  readonly blendDistortIntensity: number
  readonly blendDistortUv0: number
  readonly blendDistortUv1: number
  readonly blendDistortUv2: number
  readonly blendDistortUv3: number
  readonly maskDistortIntensity: number
  readonly maskDistortUv0: number
  readonly maskDistortUv1: number
  readonly maskDistortUv2: number
  readonly maskDistortUv3: number
  readonly alphaCursorX: number
  readonly alphaCursorY: number
  readonly dissolveUv0: number
  readonly dissolveUv1: number
  readonly dissolveUv2: number
  readonly dissolveUv3: number
  readonly gradCursorX: number
  readonly gradCursorY: number
  readonly fresnelCursor: number
  readonly dispDist: number
  readonly dispUv0: number
  readonly dispUv1: number
  readonly dispUv2: number
  readonly dispUv3: number
  readonly atlasTexId: number
  readonly customTexU: number
  readonly ribbonEmitterId: number
  readonly ribbonSeq: number
  readonly ribbonPrevSeq: number
  readonly decalSizeX: number
  readonly decalSizeY: number
  readonly decalSizeZ: number
  readonly decalWeight: number
  readonly alphaThreshold: number
  /** Owning effect instance UID (pairs `Diablo_Stencil_Mesh` apertures with their pit interiors). */
  readonly instanceUid?: number | undefined
  /** Owning entity presentation metadata for ground-layer classification and occlusion sorting. */
  readonly ownerKind?: 'missile' | 'overlay' | 'monster' | 'player' | undefined
  readonly ownerPreDraw?: boolean | undefined
  readonly ownerGroundLayer?: boolean | undefined
  readonly ownerIsAura?: boolean | undefined
  readonly ownerX?: number | undefined
  readonly ownerY?: number | undefined
  readonly ownerZ?: number | undefined
}
