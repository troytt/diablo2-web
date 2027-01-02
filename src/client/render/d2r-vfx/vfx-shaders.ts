/**
 * WebGL2 GLSL ES 3.00 Program Cache (`src/client/render/d2r-vfx/vfx-shaders.ts`).
 *
 * Defers shader `COMPILE_STATUS` queries until `LINK_STATUS` fails and supports
 * non-blocking `prewarmCorePrograms()` via `KHR_parallel_shader_compile` when available,
 * checking `LINK_STATUS` lazily on first `get*()`.
 *
 * Strictly decoupled from `d2r-ui`.
 */

import {
  BILLBOARD_INSTANCED_VS,
  BILLBOARD_VS,
  BLOOM_COMPOSITE_FS,
  BLOOM_DOWN_FS,
  BLOOM_UP_FS,
  FULLSCREEN_VS,
  MESH_INSTANCED_VS,
  MESH_VS,
  PARTICLE_FS,
  PARTICLE_INSTANCED_FS,
  RIBBON_FS,
  RIBBON_VS,
} from './vfx-shader-sources.ts'

export {
  VFX_FLAG_ALPHA_MASK,
  VFX_FLAG_ALPHA_MASK_INV,
  VFX_FLAG_ALPHA_ONLY,
  VFX_FLAG_ALPHA_REMAP,
  VFX_FLAG_ALPHA_REMAP_DISSOLVE,
  VFX_FLAG_ATLAS,
  VFX_FLAG_ATLAS_ALPHA_ONLY,
  VFX_FLAG_ATLAS_BLEND,
  VFX_FLAG_BASE_INV,
  VFX_FLAG_BLEND,
  VFX_FLAG_BLEND_MASK,
  VFX_FLAG_BLEND_MASK_INV,
  VFX_FLAG_FLIP_U,
  VFX_FLAG_FLIP_V,
  VFX_FLAG_FRESNEL,
  VFX_FLAG_FRESNEL_ALPHA,
  VFX_FLAG_FRESNEL_COLOR,
  VFX_FLAG_FRESNEL_TWOSIDED,
  VFX_FLAG_GRADIENT_REMAP,
  VFX_FLAG_HAS_EMISSIVE,
  VFX_FLAG_HAS_VERTEX_COLOR,
  VFX_FLAG_LIQUID,
  VFX_FLAG_MULTIPLICATIVE,
  VFX_FLAG_OPAQUE,
  VFX_FLAG_OUTPUT_HDR,
  VFX_FLAG_PREMUL_RGB_MASKED,
  VFX_FLAG_ROTATE_TEX,
  VFX_FLAG_SOFT_PARTICLES,
  VFX_FLAG_UBER,
  VFX_FLAG_UV_DISTORT,
  VFX_FLAG_VERTEX_DISP,
} from './vfx-shader-sources.ts'

export interface ParticleProgram {
  readonly program: WebGLProgram
  readonly uViewProj: WebGLUniformLocation | null
  readonly uModel: WebGLUniformLocation | null
  readonly uCenter: WebGLUniformLocation | null
  readonly uRight: WebGLUniformLocation | null
  readonly uUp: WebGLUniformLocation | null
  readonly uColor: WebGLUniformLocation | null
  readonly uExposure: WebGLUniformLocation | null
  readonly uCamFwd: WebGLUniformLocation | null
  readonly uDispDist: WebGLUniformLocation | null
  readonly uDispUvSO: WebGLUniformLocation | null
  readonly uFlags: WebGLUniformLocation | null
  readonly uOps: WebGLUniformLocation | null
  readonly uTransparentType: WebGLUniformLocation | null
  readonly uSoftnessInv: WebGLUniformLocation | null
  readonly uOpaqueThreshold: WebGLUniformLocation | null
  readonly uLiquidThreshold: WebGLUniformLocation | null
  readonly uBaseContrib: WebGLUniformLocation | null
  readonly uBlendContrib: WebGLUniformLocation | null
  readonly uBaseUvSO: WebGLUniformLocation | null
  readonly uBlendUvSO: WebGLUniformLocation | null
  readonly uBlendMaskUvSO: WebGLUniformLocation | null
  readonly uAlphaMaskUvSO: WebGLUniformLocation | null
  readonly uDistortStrength: WebGLUniformLocation | null
  readonly uBlendDistortUvSO: WebGLUniformLocation | null
  readonly uMaskDistortUvSO: WebGLUniformLocation | null
  readonly uAlphaCursor: WebGLUniformLocation | null
  readonly uDissolveUvSO: WebGLUniformLocation | null
  readonly uGradCursor: WebGLUniformLocation | null
  readonly uFresnelCursor: WebGLUniformLocation | null
  readonly uAtlas: WebGLUniformLocation | null
}

export interface BloomDownProgram {
  readonly program: WebGLProgram
  readonly uTex: WebGLUniformLocation | null
  readonly uHalfPixel: WebGLUniformLocation | null
  readonly uThreshold: WebGLUniformLocation | null
}

export interface BloomUpProgram {
  readonly program: WebGLProgram
  readonly uTex: WebGLUniformLocation | null
  readonly uHalfPixel: WebGLUniformLocation | null
}

export interface BloomCompositeProgram {
  readonly program: WebGLProgram
  readonly uHdrTex: WebGLUniformLocation | null
  readonly uBloomTex: WebGLUniformLocation | null
  readonly uBloomStrength: WebGLUniformLocation | null
}

interface KhrParallelShaderCompileExt {
  readonly COMPLETION_STATUS_KHR?: number
}

interface PendingProgram {
  program: WebGLProgram | null
  vs: WebGLShader | null
  fs: WebGLShader | null
  readonly label: string
}

function deletePendingShaders(gl: WebGL2RenderingContext, pending: PendingProgram): void {
  if (pending.vs !== null) {
    gl.deleteShader(pending.vs)
    pending.vs = null
  }
  if (pending.fs !== null) {
    gl.deleteShader(pending.fs)
    pending.fs = null
  }
}

/** Kick shader compile + program link without querying `COMPILE_STATUS` or `LINK_STATUS` synchronously. */
function kickProgram(
  gl: WebGL2RenderingContext,
  vsSrc: string,
  fsSrc: string,
  label: string,
): PendingProgram | null {
  const vs = gl.createShader(gl.VERTEX_SHADER)
  const fs = gl.createShader(gl.FRAGMENT_SHADER)
  const prog = gl.createProgram()
  if (!vs || !fs || !prog) {
    if (vs) gl.deleteShader(vs)
    if (fs) gl.deleteShader(fs)
    if (prog) gl.deleteProgram(prog)
    return null
  }
  gl.shaderSource(vs, vsSrc)
  gl.compileShader(vs)
  gl.shaderSource(fs, fsSrc)
  gl.compileShader(fs)
  gl.attachShader(prog, vs)
  gl.attachShader(prog, fs)
  gl.linkProgram(prog)
  return { program: prog, vs, fs, label }
}

/** Validate `LINK_STATUS`, querying `COMPILE_STATUS` only when linking actually fails. */
function finalizeProgram(gl: WebGL2RenderingContext, pending: PendingProgram): WebGLProgram | null {
  const prog = pending.program
  if (prog === null) {
    deletePendingShaders(gl, pending)
    return null
  }
  const linked = Boolean(gl.getProgramParameter(prog, gl.LINK_STATUS))
  if (!linked) {
    if (pending.vs !== null && !gl.getShaderParameter(pending.vs, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(pending.vs) ?? 'unknown error'
      console.error(`[D2rVfx] VS compile failed (${pending.label}): ${log}`)
    }
    if (pending.fs !== null && !gl.getShaderParameter(pending.fs, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(pending.fs) ?? 'unknown error'
      console.error(`[D2rVfx] FS compile failed (${pending.label}): ${log}`)
    }
    const log = gl.getProgramInfoLog(prog) ?? 'unknown error'
    console.error(`[D2rVfx] Program link failed (${pending.label}): ${log}`)
    deletePendingShaders(gl, pending)
    gl.deleteProgram(prog)
    pending.program = null
    return null
  }
  deletePendingShaders(gl, pending)
  pending.program = null
  return prog
}

function bindParticleSamplers(gl: WebGL2RenderingContext, prog: WebGLProgram, texUnitBase: number): void {
  gl.useProgram(prog)
  const names = [
    ['u_baseTex', 0],
    ['u_blendTex', 1],
    ['u_blendMaskTex', 2],
    ['u_alphaMaskTex', 3],
    ['u_blendDistortTex', 4],
    ['u_maskDistortTex', 5],
    ['u_alphaRemapTex', 6],
    ['u_gradientRemapTex', 7],
    ['u_fresnelTex', 8],
    ['u_dispTex', 9],
    ['u_emissiveTex', 10],
  ] as const
  for (let i = 0; i < names.length; i += 1) {
    const [nm, unit] = names[i]!
    const loc = gl.getUniformLocation(prog, nm)
    if (loc !== null) gl.uniform1i(loc, texUnitBase + unit)
  }
}

function wrapParticleProgram(
  gl: WebGL2RenderingContext,
  program: WebGLProgram,
  texUnitBase: number,
): ParticleProgram {
  bindParticleSamplers(gl, program, texUnitBase)
  const u = (name: string) => gl.getUniformLocation(program, name)
  return {
    program,
    uViewProj: u('u_viewProj'),
    uModel: u('u_model'),
    uCenter: u('u_center'),
    uRight: u('u_right'),
    uUp: u('u_up'),
    uColor: u('u_color'),
    uExposure: u('u_exposure'),
    uCamFwd: u('u_camFwd'),
    uDispDist: u('u_dispDist'),
    uDispUvSO: u('u_dispUvSO'),
    uFlags: u('u_flags'),
    uOps: u('u_ops'),
    uTransparentType: u('u_transparentType'),
    uSoftnessInv: u('u_softnessInv'),
    uOpaqueThreshold: u('u_opaqueThreshold'),
    uLiquidThreshold: u('u_liquidThreshold'),
    uBaseContrib: u('u_baseContrib'),
    uBlendContrib: u('u_blendContrib'),
    uBaseUvSO: u('u_baseUvSO'),
    uBlendUvSO: u('u_blendUvSO'),
    uBlendMaskUvSO: u('u_blendMaskUvSO'),
    uAlphaMaskUvSO: u('u_alphaMaskUvSO'),
    uDistortStrength: u('u_distortStrength'),
    uBlendDistortUvSO: u('u_blendDistortUvSO'),
    uMaskDistortUvSO: u('u_maskDistortUvSO'),
    uAlphaCursor: u('u_alphaCursor'),
    uDissolveUvSO: u('u_dissolveUvSO'),
    uGradCursor: u('u_gradCursor'),
    uFresnelCursor: u('u_fresnelCursor'),
    uAtlas: u('u_atlas'),
  }
}

type ProgramSlotKey =
  | 'billboard'
  | 'billboard_instanced'
  | 'ribbon'
  | 'mesh'
  | 'mesh_instanced'
  | 'bloom_down'
  | 'bloom_up'
  | 'bloom_composite'

export class VfxShaderCache {
  private readonly gl: WebGL2RenderingContext
  private readonly texUnitBase: number
  private readonly hasParallelCompile: boolean
  private readonly allPrograms: WebGLProgram[] = []
  private readonly pending = new Map<ProgramSlotKey, PendingProgram>()
  private billboard: ParticleProgram | null | undefined = undefined
  private billboardInstanced: ParticleProgram | null | undefined = undefined
  private ribbon: ParticleProgram | null | undefined = undefined
  private mesh: ParticleProgram | null | undefined = undefined
  private meshInstanced: ParticleProgram | null | undefined = undefined
  private bloomDown: BloomDownProgram | null | undefined = undefined
  private bloomUp: BloomUpProgram | null | undefined = undefined
  private bloomComp: BloomCompositeProgram | null | undefined = undefined
  private corePrewarmed = false
  private disposed = false

  constructor(gl: WebGL2RenderingContext, texUnitBase = 0) {
    this.gl = gl
    this.texUnitBase = texUnitBase
    const rawExt =
      typeof gl.getExtension === 'function'
        ? (gl.getExtension('KHR_parallel_shader_compile') as KhrParallelShaderCompileExt | null)
        : null
    this.hasParallelCompile =
      rawExt !== null && rawExt !== undefined && typeof rawExt.COMPLETION_STATUS_KHR === 'number'
  }

  private ensureKicked(slot: ProgramSlotKey, vsSrc: string, fsSrc: string): void {
    if (this.pending.has(slot)) return
    const p = kickProgram(this.gl, vsSrc, fsSrc, slot)
    if (p !== null) this.pending.set(slot, p)
  }

  private resolveProgram(slot: ProgramSlotKey, vsSrc: string, fsSrc: string): WebGLProgram | null {
    let pend = this.pending.get(slot)
    if (pend !== undefined) {
      this.pending.delete(slot)
    } else {
      pend = kickProgram(this.gl, vsSrc, fsSrc, slot) ?? undefined
    }
    if (pend === undefined) return null
    const prog = finalizeProgram(this.gl, pend)
    if (prog !== null) this.allPrograms.push(prog)
    return prog
  }

  /**
   * Kick off compile/link for the core particle programs without calling `getShaderParameter`
   * or `getProgramParameter`. When `KHR_parallel_shader_compile` is supported, compilation runs
   * concurrently on driver worker threads; `LINK_STATUS` is checked lazily on first `get*()`.
   */
  prewarmCorePrograms(canInstance: boolean, canInstanceMesh: boolean, onlyIfParallel = false): void {
    if (this.disposed || this.corePrewarmed) return
    if (onlyIfParallel && !this.hasParallelCompile) return
    this.corePrewarmed = true
    if (canInstance && this.billboardInstanced === undefined) {
      this.ensureKicked('billboard_instanced', BILLBOARD_INSTANCED_VS, PARTICLE_INSTANCED_FS)
    } else if (!canInstance && this.billboard === undefined) {
      this.ensureKicked('billboard', BILLBOARD_VS, PARTICLE_FS)
    }
    if (this.ribbon === undefined) {
      this.ensureKicked('ribbon', RIBBON_VS, RIBBON_FS)
    }
    if (this.mesh === undefined) {
      this.ensureKicked('mesh', MESH_VS, PARTICLE_FS)
    }
    if (canInstanceMesh && this.meshInstanced === undefined) {
      this.ensureKicked('mesh_instanced', MESH_INSTANCED_VS, PARTICLE_INSTANCED_FS)
    }
  }

  getBillboard(): ParticleProgram | null {
    if (this.disposed) return null
    if (this.billboard === undefined) {
      const p = this.resolveProgram('billboard', BILLBOARD_VS, PARTICLE_FS)
      this.billboard = p ? wrapParticleProgram(this.gl, p, this.texUnitBase) : null
    }
    return this.billboard
  }

  getBillboardInstanced(): ParticleProgram | null {
    if (this.disposed) return null
    if (this.billboardInstanced === undefined) {
      const p = this.resolveProgram('billboard_instanced', BILLBOARD_INSTANCED_VS, PARTICLE_INSTANCED_FS)
      this.billboardInstanced = p ? wrapParticleProgram(this.gl, p, this.texUnitBase) : null
    }
    return this.billboardInstanced
  }

  getRibbon(): ParticleProgram | null {
    if (this.disposed) return null
    if (this.ribbon === undefined) {
      const p = this.resolveProgram('ribbon', RIBBON_VS, RIBBON_FS)
      this.ribbon = p ? wrapParticleProgram(this.gl, p, this.texUnitBase) : null
    }
    return this.ribbon
  }

  getMesh(): ParticleProgram | null {
    if (this.disposed) return null
    if (this.mesh === undefined) {
      const p = this.resolveProgram('mesh', MESH_VS, PARTICLE_FS)
      this.mesh = p ? wrapParticleProgram(this.gl, p, this.texUnitBase) : null
    }
    return this.mesh
  }

  getMeshInstanced(): ParticleProgram | null {
    if (this.disposed) return null
    if (this.meshInstanced === undefined) {
      const p = this.resolveProgram('mesh_instanced', MESH_INSTANCED_VS, PARTICLE_INSTANCED_FS)
      this.meshInstanced = p ? wrapParticleProgram(this.gl, p, this.texUnitBase) : null
    }
    return this.meshInstanced
  }

  getBloomDown(): BloomDownProgram | null {
    if (this.disposed) return null
    if (this.bloomDown === undefined) {
      const p = this.resolveProgram('bloom_down', FULLSCREEN_VS, BLOOM_DOWN_FS)
      this.bloomDown = p
        ? {
            program: p,
            uTex: this.gl.getUniformLocation(p, 'u_tex'),
            uHalfPixel: this.gl.getUniformLocation(p, 'u_halfPixel'),
            uThreshold: this.gl.getUniformLocation(p, 'u_threshold'),
          }
        : null
    }
    return this.bloomDown
  }

  getBloomUp(): BloomUpProgram | null {
    if (this.disposed) return null
    if (this.bloomUp === undefined) {
      const p = this.resolveProgram('bloom_up', FULLSCREEN_VS, BLOOM_UP_FS)
      this.bloomUp = p
        ? {
            program: p,
            uTex: this.gl.getUniformLocation(p, 'u_tex'),
            uHalfPixel: this.gl.getUniformLocation(p, 'u_halfPixel'),
          }
        : null
    }
    return this.bloomUp
  }

  getBloomComposite(): BloomCompositeProgram | null {
    if (this.disposed) return null
    if (this.bloomComp === undefined) {
      const p = this.resolveProgram('bloom_composite', FULLSCREEN_VS, BLOOM_COMPOSITE_FS)
      this.bloomComp = p
        ? {
            program: p,
            uHdrTex: this.gl.getUniformLocation(p, 'u_hdrTex'),
            uBloomTex: this.gl.getUniformLocation(p, 'u_bloomTex'),
            uBloomStrength: this.gl.getUniformLocation(p, 'u_bloomStrength'),
          }
        : null
    }
    return this.bloomComp
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const pend of this.pending.values()) {
      deletePendingShaders(this.gl, pend)
      if (pend.program !== null) {
        this.gl.deleteProgram(pend.program)
        pend.program = null
      }
    }
    this.pending.clear()
    for (let i = 0; i < this.allPrograms.length; i += 1) {
      this.gl.deleteProgram(this.allPrograms[i]!)
    }
    this.allPrograms.length = 0
    this.billboard = null
    this.billboardInstanced = null
    this.ribbon = null
    this.mesh = null
    this.meshInstanced = null
    this.bloomDown = null
    this.bloomUp = null
    this.bloomComp = null
  }
}
