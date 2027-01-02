/**
 * Offscreen HDR Additive Buffer & 3-Level Dual-Kawase Bloom + Max-RGB Reinhard Tonemap
 * (`src/client/render/d2r-vfx/vfx-bloom.ts`).
 *
 * Matches D2R `ps_additive_tonemap.bin` (exact max-RGB Reinhard `c / (1 + max(c.r, max(c.g, c.b)))`,
 * NOT ACES). Automatically falls back from `RGBA16F` to `RGBA8` when `EXT_color_buffer_float`
 * is unavailable (e.g. restricted software WebGL contexts).
 *
 * Strictly decoupled from `d2r-ui`.
 */

import type { VfxShaderCache } from './vfx-shaders.ts'

interface RenderTarget {
  fbo: WebGLFramebuffer
  tex: WebGLTexture
  width: number
  height: number
}

const BLOOM_LEVELS = 3

export class VfxBloomPass {
  private readonly gl: WebGL2RenderingContext
  private readonly shaders: VfxShaderCache
  private supportsFloatFbo: boolean
  private readonly emptyVao: WebGLVertexArrayObject | null
  private hdr: RenderTarget | null = null
  private readonly mips: (RenderTarget | null)[] = [null, null, null]
  private width = 0
  private height = 0
  private hasHdrContent = false
  private disposed = false

  constructor(gl: WebGL2RenderingContext, shaders: VfxShaderCache) {
    this.gl = gl
    this.shaders = shaders
    let hasFloat = false
    if (typeof gl.getExtension === 'function') {
      const ext = gl.getExtension('EXT_color_buffer_float')
      hasFloat = ext !== null && ext !== undefined
    }
    this.supportsFloatFbo = hasFloat
    this.emptyVao = typeof gl.createVertexArray === 'function' ? gl.createVertexArray() : null
  }

  get isAvailable(): boolean {
    return !this.disposed && typeof this.gl.createFramebuffer === 'function' && this.emptyVao !== null
  }

  get hasContent(): boolean {
    return this.hasHdrContent
  }

  get isFloat(): boolean {
    return this.supportsFloatFbo
  }

  beginFrame(): void {
    this.hasHdrContent = false
  }

  private createTarget(w: number, h: number): RenderTarget | null {
    const gl = this.gl
    const width = Math.max(2, w | 0)
    const height = Math.max(2, h | 0)
    const tex = gl.createTexture()
    const fbo = gl.createFramebuffer()
    if (!tex || !fbo) {
      if (tex) gl.deleteTexture(tex)
      if (fbo) gl.deleteFramebuffer(fbo)
      return null
    }
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    const internalFormat = this.supportsFloatFbo ? gl.RGBA16F : gl.RGBA8
    const type = this.supportsFloatFbo ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE
    gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, width, height, 0, gl.RGBA, type, null)
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0)
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER)
    if (status !== gl.FRAMEBUFFER_COMPLETE && this.supportsFloatFbo) {
      // Fallback to RGBA8 if driver rejects RGBA16F completeness, and record the fallback honestly
      this.supportsFloatFbo = false
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
    }
    gl.bindTexture(gl.TEXTURE_2D, null)
    return { fbo, tex, width, height }
  }

  private deleteTargets(): void {
    const gl = this.gl
    if (this.hdr) {
      gl.deleteFramebuffer(this.hdr.fbo)
      gl.deleteTexture(this.hdr.tex)
      this.hdr = null
    }
    for (let i = 0; i < this.mips.length; i += 1) {
      const m = this.mips[i]
      if (m) {
        gl.deleteFramebuffer(m.fbo)
        gl.deleteTexture(m.tex)
        this.mips[i] = null
      }
    }
    this.width = 0
    this.height = 0
  }

  ensureSize(w: number, h: number): boolean {
    if (!this.isAvailable) return false
    const cw = Math.max(2, w | 0)
    const ch = Math.max(2, h | 0)
    if (this.hdr !== null && this.width === cw && this.height === ch) {
      return true
    }
    this.deleteTargets()
    this.hdr = this.createTarget(cw, ch)
    if (!this.hdr) return false
    let mw = Math.max(2, cw >> 1)
    let mh = Math.max(2, ch >> 1)
    for (let i = 0; i < BLOOM_LEVELS; i += 1) {
      this.mips[i] = this.createTarget(mw, mh)
      if (!this.mips[i]) {
        this.deleteTargets()
        return false
      }
      mw = Math.max(2, mw >> 1)
      mh = Math.max(2, mh >> 1)
    }
    this.width = cw
    this.height = ch
    return true
  }

  /** Bind the offscreen HDR additive buffer (clearing on first write of the frame). */
  bindHdrTarget(w: number, h: number): boolean {
    if (!this.ensureSize(w, h) || !this.hdr) return false
    const gl = this.gl
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.hdr.fbo)
    gl.viewport(0, 0, this.hdr.width, this.hdr.height)
    if (!this.hasHdrContent) {
      gl.clearColor(0, 0, 0, 0)
      gl.clear(gl.COLOR_BUFFER_BIT)
      this.hasHdrContent = true
    }
    return true
  }

  /** Run Dual-Kawase downsample/upsample and composite tonemapped HDR + bloom additively onto `targetFbo`. */
  composite(
    targetFbo: WebGLFramebuffer | null,
    targetW: number,
    targetH: number,
    bloomStrength = 0.68,
  ): boolean {
    if (!this.hasHdrContent || !this.hdr || !this.emptyVao) return false
    const gl = this.gl
    const down = this.shaders.getBloomDown()
    const up = this.shaders.getBloomUp()
    const comp = this.shaders.getBloomComposite()
    if (!down || !up || !comp) return false

    gl.bindVertexArray(this.emptyVao)
    gl.disable(gl.DEPTH_TEST)
    gl.disable(gl.CULL_FACE)
    gl.disable(gl.BLEND)

    // Downsample chain: hdr -> m0 -> m1 -> m2
    gl.useProgram(down.program)
    gl.activeTexture(gl.TEXTURE0)
    gl.uniform1i(down.uTex, 0)
    let src: RenderTarget = this.hdr
    for (let i = 0; i < BLOOM_LEVELS; i += 1) {
      const dst = this.mips[i]!
      gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo)
      gl.viewport(0, 0, dst.width, dst.height)
      gl.bindTexture(gl.TEXTURE_2D, src.tex)
      gl.uniform2f(down.uHalfPixel, 0.5 / src.width, 0.5 / src.height)
      gl.uniform1f(down.uThreshold, i === 0 ? (this.supportsFloatFbo ? 0.55 : 0.35) : 0.0)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      src = dst
    }

    // Upsample chain: m2 -> m1 -> m0 (additive accumulate onto previous mip)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE)
    gl.useProgram(up.program)
    gl.uniform1i(up.uTex, 0)
    for (let i = BLOOM_LEVELS - 1; i > 0; i -= 1) {
      const s = this.mips[i]!
      const d = this.mips[i - 1]!
      gl.bindFramebuffer(gl.FRAMEBUFFER, d.fbo)
      gl.viewport(0, 0, d.width, d.height)
      gl.bindTexture(gl.TEXTURE_2D, s.tex)
      gl.uniform2f(up.uHalfPixel, 0.5 / s.width, 0.5 / s.height)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    }

    // Final composite onto main framebuffer: exact max-RGB Reinhard + linearToSrgb
    const bloomTex = this.mips[0]!.tex
    gl.bindFramebuffer(gl.FRAMEBUFFER, targetFbo)
    gl.viewport(0, 0, targetW, targetH)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE)
    gl.useProgram(comp.program)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.hdr.tex)
    gl.uniform1i(comp.uHdrTex, 0)
    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D, bloomTex)
    gl.uniform1i(comp.uBloomTex, 1)
    gl.uniform1f(comp.uBloomStrength, bloomStrength)
    gl.drawArrays(gl.TRIANGLES, 0, 3)

    gl.bindTexture(gl.TEXTURE_2D, null)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, null)
    gl.bindVertexArray(null)
    this.hasHdrContent = false
    return true
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.deleteTargets()
    if (this.emptyVao) {
      this.gl.deleteVertexArray(this.emptyVao)
    }
  }
}
