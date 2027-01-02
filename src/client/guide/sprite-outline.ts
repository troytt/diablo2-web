import type { AtlasFrame } from '../render/atlas.ts'
import type { AtlasHandle, DrawOptions, PagedAtlasFrame, SpriteRenderer } from '../render/renderer.ts'

export type OutlineTint = readonly [number, number, number]

const PAD = 3
const SHARED_ATLAS_SIZE = 1024

interface Outline {
  readonly handle: AtlasHandle
  readonly frame: AtlasFrame
}

interface OutlineGpuState {
  readonly program: WebGLProgram
  readonly fbo: WebGLFramebuffer
  readonly vao: WebGLVertexArrayObject
  readonly atlas: AtlasHandle
  readonly uSrc: WebGLUniformLocation | null
  readonly uFrameOrigin: WebGLUniformLocation | null
  readonly uFrameSize: WebGLUniformLocation | null
  readonly uDestOrigin: WebGLUniformLocation | null
  readonly uPad: WebGLUniformLocation | null
  readonly uIndexed: WebGLUniformLocation | null
  readonly cache: Map<string, Outline | null>
  cursorX: number
  cursorY: number
  shelfHeight: number
}

const OUTLINE_VS = `#version 300 es
precision highp float;
const vec2 POS[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
void main() {
  gl_Position = vec4(POS[gl_VertexID], 0.0, 1.0);
}
`

const OUTLINE_FS = `#version 300 es
precision highp float;
uniform sampler2D u_src;
uniform ivec2 u_frameOrigin;
uniform ivec2 u_frameSize;
uniform ivec2 u_destOrigin;
uniform int u_pad;
uniform int u_indexed;
out vec4 outColor;

bool isSolid(ivec2 p) {
  if (p.x < 0 || p.y < 0 || p.x >= u_frameSize.x || p.y >= u_frameSize.y) return false;
  vec4 t = texelFetch(u_src, u_frameOrigin + p, 0);
  return (u_indexed != 0 ? t.r : t.a) > 0.0;
}

void main() {
  ivec2 local = ivec2(gl_FragCoord.xy) - u_destOrigin;
  ivec2 s = local - ivec2(u_pad);
  if (isSolid(s)) {
    outColor = vec4(0.0);
    return;
  }
  int minD2 = 9999;
  for (int dy = -${PAD}; dy <= ${PAD}; dy++) {
    for (int dx = -${PAD}; dx <= ${PAD}; dx++) {
      int d2 = dx * dx + dy * dy;
      if (d2 < minD2 && isSolid(s + ivec2(dx, dy))) {
        minD2 = d2;
      }
    }
  }
  if (minD2 == 9999) {
    outColor = vec4(0.0);
    return;
  }
  float nearest = sqrt(float(minD2));
  float alpha = nearest <= 1.5 ? 1.0 : max(0.0, 1.0 - (nearest - 1.0) / float(u_pad)) * 0.45;
  outColor = alpha > 0.0 ? vec4(alpha, alpha, alpha, 1.0) : vec4(0.0);
}
`

const DEFERRED_LINK_POLL_FRAMES = 12

interface PendingOutlineProgram {
  readonly pending: true
  readonly program: WebGLProgram
  readonly vs: WebGLShader
  readonly fs: WebGLShader
  readonly completionStatusEnum: number | null
  deferredLinkFramesRemaining: number
  lastPollFrameMs: number
}

function startOutlineProgram(gl: WebGL2RenderingContext): PendingOutlineProgram | null {
  const vs = gl.createShader(gl.VERTEX_SHADER)
  if (!vs) return null
  const fs = gl.createShader(gl.FRAGMENT_SHADER)
  if (!fs) {
    gl.deleteShader(vs)
    return null
  }
  const program = gl.createProgram()
  if (!program) {
    gl.deleteShader(vs)
    gl.deleteShader(fs)
    return null
  }
  gl.shaderSource(vs, OUTLINE_VS)
  gl.compileShader(vs)
  gl.shaderSource(fs, OUTLINE_FS)
  gl.compileShader(fs)
  gl.attachShader(program, vs)
  gl.attachShader(program, fs)
  gl.linkProgram(program)
  const ext =
    typeof gl.getExtension === 'function'
      ? (gl.getExtension('KHR_parallel_shader_compile') as { readonly COMPLETION_STATUS_KHR?: unknown } | null)
      : null
  const completionStatusEnum =
    ext !== null && typeof ext === 'object' && typeof ext.COMPLETION_STATUS_KHR === 'number'
      ? ext.COMPLETION_STATUS_KHR
      : null
  return {
    pending: true,
    program,
    vs,
    fs,
    completionStatusEnum,
    deferredLinkFramesRemaining: completionStatusEnum === null ? DEFERRED_LINK_POLL_FRAMES : 0,
    lastPollFrameMs: Number.NaN,
  }
}

export function outlinePixels(mask: Uint8Array, width: number, height: number, pad = PAD): Uint8ClampedArray {
  const w = width + pad * 2
  const h = height + pad * 2
  const out = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++) {
    const sy = y - pad
    const rowOut = y * w * 4
    for (let x = 0; x < w; x++) {
      const sx = x - pad
      if (sx >= 0 && sy >= 0 && sx < width && sy < height && mask[sy * width + sx] !== 0) continue
      let minD2 = Infinity
      for (let dy = -pad; dy <= pad; dy++) {
        const ny = sy + dy
        if (ny < 0 || ny >= height) continue
        const nRow = ny * width
        const dy2 = dy * dy
        for (let dx = -pad; dx <= pad; dx++) {
          const nx = sx + dx
          if (nx < 0 || nx >= width || mask[nRow + nx] === 0) continue
          const d2 = dx * dx + dy2
          if (d2 < minD2) minD2 = d2
        }
      }
      if (minD2 === Infinity) continue
      const nearest = Math.sqrt(minD2)
      const alpha = nearest <= 1.5 ? 1 : Math.max(0, 1 - (nearest - 1) / pad) * 0.45
      if (alpha > 0) {
        const v = 255 * alpha
        const o = rowOut + x * 4
        out[o] = v
        out[o + 1] = v
        out[o + 2] = v
        out[o + 3] = 255
      }
    }
  }
  return out
}

export class SpriteOutlines {
  private wanted: ReadonlyMap<number, OutlineTint> = new Map()
  private readonly gpuStates = new WeakMap<SpriteRenderer, OutlineGpuState | PendingOutlineProgram | null>()
  private readonly textureIds = new WeakMap<WebGLTexture, number>()
  private readonly scratchTint: [number, number, number, number] = [1, 1, 1, 1]
  private readonly scratchDrawOpts: {
    atlas: AtlasHandle | undefined
    blendMode: 'additive'
    tint: readonly [number, number, number, number]
  } = { atlas: undefined, blendMode: 'additive', tint: this.scratchTint }
  private nextTextureId = 1

  mark(units: ReadonlyMap<number, OutlineTint>): void {
    this.wanted = units
  }

  /**
   * Kick off outline shader compilation and linking without querying `LINK_STATUS`,
   * avoiding synchronous pipeline stalls during the first in-game frame.
   */
  prewarm(renderer: SpriteRenderer): void {
    if (this.gpuStates.has(renderer)) return
    const gl = renderer.gl
    if (
      !gl ||
      typeof gl.createShader !== 'function' ||
      typeof gl.createFramebuffer !== 'function' ||
      typeof gl.createVertexArray !== 'function' ||
      typeof renderer.runExternalPass !== 'function'
    ) {
      this.gpuStates.set(renderer, null)
      return
    }
    try {
      const started = startOutlineProgram(gl)
      this.gpuStates.set(renderer, started ?? null)
    } catch {
      this.gpuStates.set(renderer, null)
    }
  }

  draw(renderer: SpriteRenderer, unitId: number, frame: AtlasFrame, atlas: AtlasHandle | undefined, x: number, y: number, nowMs = performance.now()): void {
    const tint = this.wanted.get(unitId)
    if (!tint) return
    const page = (frame as PagedAtlasFrame).atlas ?? atlas
    if (!page) return
    const outline = this.outlineOf(renderer, page, frame, nowMs)
    if (!outline) return
    const glow = 0.8 + 0.2 * Math.sin(nowMs / 320)
    this.scratchTint[0] = tint[0] * glow
    this.scratchTint[1] = tint[1] * glow
    this.scratchTint[2] = tint[2] * glow
    this.scratchTint[3] = 1
    this.scratchDrawOpts.atlas = outline.handle
    renderer.draw(outline.frame, x - PAD, y - PAD, this.scratchDrawOpts as DrawOptions)
  }

  private ensureGpuState(renderer: SpriteRenderer, nowMs: number): OutlineGpuState | null {
    const existing = this.gpuStates.get(renderer)
    if (existing === null) return null
    if (existing !== undefined && !('pending' in existing)) return existing
    const gl = renderer.gl
    if (
      !gl ||
      typeof gl.createShader !== 'function' ||
      typeof gl.createFramebuffer !== 'function' ||
      typeof gl.createVertexArray !== 'function' ||
      typeof renderer.runExternalPass !== 'function'
    ) {
      this.gpuStates.set(renderer, null)
      return null
    }
    let pending: PendingOutlineProgram | undefined = existing
    try {
      if (pending === undefined) {
        const started = startOutlineProgram(gl)
        if (!started) {
          this.gpuStates.set(renderer, null)
          return null
        }
        if (started.deferredLinkFramesRemaining > 0) {
          started.lastPollFrameMs = nowMs
          started.deferredLinkFramesRemaining -= 1
        }
        this.gpuStates.set(renderer, started)
        return null
      }
      if (pending.completionStatusEnum !== null) {
        if (gl.getProgramParameter(pending.program, pending.completionStatusEnum) !== true) {
          return null
        }
      } else {
        if (pending.deferredLinkFramesRemaining > 0) {
          if (nowMs !== pending.lastPollFrameMs) {
            pending.lastPollFrameMs = nowMs
            pending.deferredLinkFramesRemaining -= 1
          }
          return null
        }
        if (nowMs === pending.lastPollFrameMs) {
          return null
        }
      }
      const linked = gl.getProgramParameter(pending.program, gl.LINK_STATUS) === true
      if (!linked) {
        if (typeof gl.getShaderParameter === 'function') {
          void gl.getShaderParameter(pending.vs, gl.COMPILE_STATUS)
          void gl.getShaderParameter(pending.fs, gl.COMPILE_STATUS)
        }
        gl.deleteShader(pending.vs)
        gl.deleteShader(pending.fs)
        gl.deleteProgram(pending.program)
        this.gpuStates.set(renderer, null)
        return null
      }
      gl.deleteShader(pending.vs)
      gl.deleteShader(pending.fs)
      const program = pending.program
      const fbo = gl.createFramebuffer()
      const vao = fbo ? gl.createVertexArray() : null
      if (!fbo || !vao) {
        gl.deleteProgram(program)
        if (fbo) gl.deleteFramebuffer(fbo)
        if (vao) gl.deleteVertexArray(vao)
        this.gpuStates.set(renderer, null)
        return null
      }
      const atlas = renderer.addAtlas(
        {
          pixels: new Uint8Array(SHARED_ATLAS_SIZE * SHARED_ATLAS_SIZE * 4),
          width: SHARED_ATLAS_SIZE,
          height: SHARED_ATLAS_SIZE,
        },
        SHARED_ATLAS_SIZE,
        SHARED_ATLAS_SIZE,
        { dedicated: true },
      )
      const state: OutlineGpuState = {
        program,
        fbo,
        vao,
        atlas,
        uSrc: gl.getUniformLocation(program, 'u_src'),
        uFrameOrigin: gl.getUniformLocation(program, 'u_frameOrigin'),
        uFrameSize: gl.getUniformLocation(program, 'u_frameSize'),
        uDestOrigin: gl.getUniformLocation(program, 'u_destOrigin'),
        uPad: gl.getUniformLocation(program, 'u_pad'),
        uIndexed: gl.getUniformLocation(program, 'u_indexed'),
        cache: new Map(),
        cursorX: 0,
        cursorY: 0,
        shelfHeight: 0,
      }
      this.gpuStates.set(renderer, state)
      return state
    } catch {
      if (pending !== undefined) {
        try {
          gl.deleteShader(pending.vs)
          gl.deleteShader(pending.fs)
          gl.deleteProgram(pending.program)
        } catch {
          // ignore cleanup failure
        }
      }
      this.gpuStates.set(renderer, null)
      return null
    }
  }

  private allocateCell(state: OutlineGpuState, w: number, h: number): { readonly x: number; readonly y: number } | null {
    if (w > SHARED_ATLAS_SIZE || h > SHARED_ATLAS_SIZE) return null
    if (state.cursorX + w > SHARED_ATLAS_SIZE) {
      state.cursorX = 0
      state.cursorY += state.shelfHeight
      state.shelfHeight = 0
    }
    if (state.cursorY + h > SHARED_ATLAS_SIZE) {
      // Reset the shared shelf atlas when full; outlines are re-baked lazily on the GPU without stalls.
      state.cache.clear()
      state.cursorX = 0
      state.cursorY = 0
      state.shelfHeight = 0
    }
    const x = state.cursorX
    const y = state.cursorY
    state.cursorX += w
    if (h > state.shelfHeight) state.shelfHeight = h
    return { x, y }
  }

  private outlineOf(renderer: SpriteRenderer, page: AtlasHandle, frame: AtlasFrame, nowMs: number): Outline | null {
    const state = this.ensureGpuState(renderer, nowMs)
    if (!state) return null
    const ox = page.offsetX ?? 0
    const oy = page.offsetY ?? 0
    const key = `${this.textureId(page.texture)}:${page.allocId ?? 0}:${ox},${oy},${page.width},${page.height}:${frame.x},${frame.y},${frame.width},${frame.height}`
    const cached = state.cache.get(key)
    if (cached !== undefined) return cached
    const outline = this.buildGpu(renderer, state, page, frame)
    state.cache.set(key, outline)
    return outline
  }

  private buildGpu(renderer: SpriteRenderer, state: OutlineGpuState, page: AtlasHandle, frame: AtlasFrame): Outline | null {
    const width = frame.width + PAD * 2
    const height = frame.height + PAD * 2
    const cell = this.allocateCell(state, width, height)
    if (!cell) return null
    try {
      renderer.runExternalPass((gl) => {
        gl.bindFramebuffer(gl.FRAMEBUFFER, state.fbo)
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, state.atlas.texture, 0)
        gl.disable(gl.BLEND)
        gl.disable(gl.DEPTH_TEST)
        gl.disable(gl.CULL_FACE)
        gl.disable(gl.SCISSOR_TEST)
        if (typeof gl.disable === 'function' && gl.STENCIL_TEST !== undefined) {
          gl.disable(gl.STENCIL_TEST)
        }
        gl.viewport(cell.x, cell.y, width, height)
        gl.useProgram(state.program)
        gl.bindVertexArray(state.vao)
        gl.activeTexture(gl.TEXTURE0)
        gl.bindTexture(gl.TEXTURE_2D, page.texture)
        gl.uniform1i(state.uSrc, 0)
        gl.uniform2i(state.uFrameOrigin, (page.offsetX ?? 0) + frame.x, (page.offsetY ?? 0) + frame.y)
        gl.uniform2i(state.uFrameSize, frame.width, frame.height)
        gl.uniform2i(state.uDestOrigin, cell.x, cell.y)
        gl.uniform1i(state.uPad, PAD)
        gl.uniform1i(state.uIndexed, page.indexed ? 1 : 0)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
        gl.bindTexture(gl.TEXTURE_2D, null)
      })
      return { handle: state.atlas, frame: { x: cell.x, y: cell.y, width, height } }
    } catch {
      return null
    }
  }

  private textureId(texture: WebGLTexture): number {
    if (!this.textureIds.has(texture)) this.textureIds.set(texture, this.nextTextureId++)
    return this.textureIds.get(texture)!
  }
}

export const spriteOutlines = new SpriteOutlines()
