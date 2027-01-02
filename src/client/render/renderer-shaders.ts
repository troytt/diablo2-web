/**
 * GLSL ES 3.00 shader sources, batch constants, and WebGL2 program/blend helpers
 * for {@link SpriteRenderer}.
 */
import { PALETTE_ROW_STRIDE } from './colormap-rows.ts'
import type { DrawBlendMode } from './renderer-context.ts'

/** Vertices per quad: the four corners, reused by the index buffer. */
export const VERTICES_PER_QUAD = 4
/** Indices per quad (two triangles). */
export const INDICES_PER_QUAD = 6
/** Floats per vertex: x, y, u, v, r, g, b, a, unit, paletteRow. */
export const FLOATS_PER_VERTEX = 10
/** Initial CPU staging batch capacity in quads. */
export const INITIAL_CAPACITY = 8192
/** Initial GPU ring-buffer capacity in quads (avoids offset-0 bufferSubData sync stalls). */
export const RING_CAPACITY_QUADS = 32768
/** Byte size of one quad in the interleaved vertex buffer. */
export const BYTES_PER_QUAD = VERTICES_PER_QUAD * FLOATS_PER_VERTEX * 4
/**
 * Texture units the batcher will use at most (reserving 2 units for the hardware palette and lightmap,
 * yielding up to 30 batch slots on 32-unit GPUs and 14 on 16-unit GPUs; fits in 5-bit `a_unit & 31`).
 */
export const MAX_BATCH_TEXTURES = 32
/** Initial hardware palette rows allocated at construction time (0..4). */
export const INITIAL_PALETTE_ROWS = 5
/** Number of precomputed color-shift rows in the 256-color hardware palette texture (0 + 16 variations). */
export const PALETTE_ROWS = 17
/**
 * Added to a quad's texture-unit word when its tint already holds the flat 1.13c unit light (bit 5; units use bits
 * 0..4, and at most `MAX_BATCH_TEXTURES` = 16 are ever bound). The fragment shader then skips the grid sample.
 */
export const UNIT_LIGHT_PRELIT = 32
/**
 * Added to a quad's texture-unit word when it uses additive blending (`additive`, `highlight`, `transhighlight`)
 * inside the unified Premultiplied-Alpha (`ONE, ONE_MINUS_SRC_ALPHA`) batch (bit 6).
 */
export const UNIT_BLEND_ADDITIVE = 64
/**
 * Added to a quad's texture-unit word for solid-colour quads (`drawSolid` / `drawSolidQuad`, bit 7)
 * so the fragment shader synthesizes `vec4(1.0)` without consuming a batch texture unit or binding `whiteAtlas`.
 */
export const UNIT_SOLID_WHITE = 128

/**
 * Build the vertex shader.
 *
 * @returns GLSL ES 3.00 source.
 */
export function vertexShaderSource(): string {
  return `#version 300 es
in vec2 a_position;
in vec2 a_uv;
in vec4 a_tint;
in float a_unit;
in float a_palette;
uniform vec2 u_camera;
uniform vec2 u_viewport;
uniform float u_zoom;
uniform vec2 u_sceneOrigin;
uniform vec2 u_lightOrigin;
out vec2 v_uv;
out vec4 v_tint;
out vec2 v_lightUv;
flat out int v_unit;
flat out int v_prelit;
flat out int v_additive;
flat out int v_palette;
void main() {
  vec2 offset = (a_position - u_camera) * u_zoom;
  vec2 halfViewport = u_viewport * 0.5;
  gl_Position = vec4(offset.x / halfViewport.x, -offset.y / halfViewport.y, 0.0, 1.0);
  v_uv = a_uv;
  v_tint = a_tint;
  // Bits 0..4: batch texture unit; bit 5: prelit flat unit light; bit 6: additive blend; bit 7: solid white (no sampler).
  int unitWord = int(a_unit + 0.5);
  v_unit = (unitWord & 128) != 0 ? 32 : (unitWord & 31);
  v_prelit = (unitWord >> 5) & 1;
  v_additive = (unitWord >> 6) & 1;
  // a_palette = liftY * ${PALETTE_ROW_STRIDE} + row (rows beyond PALETTE_ROWS hold per-unit colormaps, #1516).
  float liftY = floor((a_palette + 1.5) * (1.0 / ${PALETTE_ROW_STRIDE}.0));
  float rawPalette = a_palette - liftY * ${PALETTE_ROW_STRIDE}.0;
  v_palette = int(round(rawPalette));

  // Inverse isometric projection to ground-plane sub-tiles (compensating for vertical height liftY):
  // x_scene = (subX - subY) * 16.0 + originX
  // y_scene = (subX + subY) * 8.0  + originY - liftY
  vec2 d = vec2(a_position.x, a_position.y + liftY) - u_sceneOrigin;
  float subX = (d.x * (1.0 / 16.0) + d.y * (1.0 / 8.0)) * 0.5;
  float subY = (d.y * (1.0 / 8.0)  - d.x * (1.0 / 16.0)) * 0.5;
  // 1.13c light grid (#830): texel (i, j) is the sub-tile CORNER (origin + i, origin + j), and integer (subX, subY)
  // are corners here (a floor tile's top corner projects from sub-tile (5*tx, 5*ty)), so a corner sits at its
  // texel centre. LINEAR filtering interpolates the corner lights like the 6x6 per-tile vertex mesh of the 3D path.
  v_lightUv = (vec2(subX, subY) - u_lightOrigin + 0.5) * (1.0 / 48.0);
}`
}

/**
 * Build the fragment shader for a given texture-unit count.
 *
 * Supports both standard RGBA textures (`v_palette < 0`) and 8-bit `R8` palette-indexed
 * textures (`v_palette >= 0`), performing hardware-accelerated palette lookups via `texelFetch`.
 * When dynamic lighting is active (`u_lightMode == 1`), modulates normal non-additive fragments
 * with the bilinear-filtered 1.13c light grid (room ambient included); pre-lit unit sprites keep their tint.
 *
 * @param units - number of batch samplers to expose.
 * @param options - compilation options including alphaDiscard.
 * @returns GLSL ES 3.00 source.
 */
export function fragmentShaderSource(units: number, options: { alphaDiscard?: boolean } = {}): string {
  const alphaDiscard = options.alphaDiscard ?? true
  const cases: string[] = []
  for (let unit = 1; unit < units; unit += 1) {
    cases.push(`    case ${String(unit)}: texel = texture(u_textures[${String(unit)}], v_uv); break;`)
  }
  const paletteLookup = alphaDiscard
    ? `  if (v_palette >= 0) {
    int idx = int(texel.r * 255.0 + 0.5);
    if (idx == 0) discard;
    texel = texelFetch(u_palette, ivec2(idx, v_palette), 0);
  }`
    : `  if (v_palette >= 0) {
    int idx = int(texel.r * 255.0 + 0.5);
    texel = idx == 0 ? vec4(0.0) : texelFetch(u_palette, ivec2(idx, v_palette), 0);
  }`
  const discardAlpha = alphaDiscard ? '\n  if (texel.a == 0.0) discard;' : ''
  return `#version 300 es
precision highp float;
in vec2 v_uv;
in vec4 v_tint;
in vec2 v_lightUv;
flat in int v_unit;
flat in int v_prelit;
flat in int v_additive;
flat in int v_palette;
uniform sampler2D u_textures[${String(units)}];
uniform sampler2D u_palette;
uniform sampler2D u_lightmap;
uniform int u_lightMode;
uniform int u_blendMode;
out vec4 outColor;
void main() {
  vec4 texel;
  if (v_unit >= 32) {
    texel = vec4(1.0);
  } else {
    switch (v_unit) {
${cases.join('\n')}
      default: texel = texture(u_textures[0], v_uv); break;
    }
${paletteLookup}${discardAlpha}
  }
  if (u_lightMode == 1 && u_blendMode == 0 && v_additive == 0 && v_prelit == 0) {
    // 1.13c grid light T[I][C]/255 (room ambient included): texel x vertex colour, like D3D MODULATE / Glide.
    vec4 lightSample = texture(u_lightmap, v_lightUv);
    outColor = vec4(texel.rgb * lightSample.rgb * v_tint.rgb, texel.a * v_tint.a);
  } else if (u_blendMode == 2) {
    // eDrawMode 4 multiply (D2Direct3D 0x6F886C41 ZERO/SRCCOLOR): dst *= src. Transparent / partially transparent
    // texels resolve towards white so they leave the destination unchanged instead of multiplying it to black.
    outColor = vec4(mix(vec3(1.0), texel.rgb * v_tint.rgb, texel.a * v_tint.a), 1.0);
  } else if (u_blendMode == 1 || v_additive == 1) {
    outColor = vec4(texel.rgb * v_tint.rgb, (texel.a > 0.0 ? 1.0 : 0.0) * v_tint.a);
  } else {
    outColor = texel * v_tint;
  }
  if (u_blendMode == 0) {
    outColor = vec4(outColor.rgb * outColor.a, v_additive == 1 ? 0.0 : outColor.a);
  }
}`
}

/** Configure standard 2D texture filtering and clamping parameters. */
export function initTextureParams(gl: WebGL2RenderingContext, texture: WebGLTexture): void {
  gl.bindTexture(gl.TEXTURE_2D, texture)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
}

/**
 * Configure WebGL blend factors while preserving an opaque destination alpha channel (`dst.a = 1.0`).
 * Uses `gl.blendFuncSeparate` directly when available instead of issuing both calls, falling back to
 * `gl.blendFunc` for lightweight test stubs that only implement the 2-argument form.
 */
export function applyGlBlendFunc(
  gl: WebGL2RenderingContext,
  srcRgb: number,
  dstRgb: number,
  srcAlpha: number,
  dstAlpha: number,
): void {
  if (typeof gl.blendFuncSeparate === 'function') {
    gl.blendFuncSeparate(srcRgb, dstRgb, srcAlpha, dstAlpha)
  } else {
    gl.blendFunc(srcRgb, dstRgb)
  }
}

/** Apply the WebGL blend factors for a grouped {@link DrawBlendMode} bucket. */
export function applyGpuBlendGroup(gl: WebGL2RenderingContext, group: 0 | 1 | 2 | 3): void {
  const one = gl.ONE ?? 1
  const zero = gl.ZERO ?? 0
  switch (group) {
    case 1:
      applyGlBlendFunc(gl, gl.SRC_ALPHA, one, zero, one)
      break
    case 2:
      applyGlBlendFunc(gl, gl.DST_COLOR, zero, zero, one)
      break
    case 3:
      applyGlBlendFunc(gl, zero, gl.SRC_COLOR, zero, one)
      break
    case 0:
    default:
      applyGlBlendFunc(gl, one, gl.ONE_MINUS_SRC_ALPHA, one, gl.ONE_MINUS_SRC_ALPHA)
      break
  }
}

/** Raised when the context or program cannot be created. */
export class RendererError extends Error {}

export function isAdditiveBlendMode(mode: DrawBlendMode): boolean {
  return mode === 'additive' || mode === 'highlight' || mode === 'transhighlight'
}

/**
 * Group `DrawBlendMode` values by their underlying GPU blend state (`gl.blendFunc` + `u_blendMode`).
 * Normal (`normal`/`trans25`/`trans50`/`trans75`) and additive (`additive`/`highlight`/`transhighlight`)
 * modes share Premultiplied-Alpha hardware state `(ONE, ONE_MINUS_SRC_ALPHA)` in group 0 via the
 * per-vertex `UNIT_BLEND_ADDITIVE` flag, so they batch together in a single draw call without flushing.
 */
export function getGpuBlendGroup(mode: DrawBlendMode): 0 | 1 | 2 | 3 {
  switch (mode) {
    case 'modulate':
      return 2
    case 'burn':
      return 3
    case 'additive':
    case 'highlight':
    case 'transhighlight':
    case 'trans25':
    case 'trans50':
    case 'trans75':
    case 'normal':
    default:
      return 0
  }
}

/**
 * Build the static index buffer contents for a quad capacity.
 *
 * Every quad is two triangles over its four corners: top-left, top-right,
 * bottom-left and bottom-right, wound the same way the old six-vertex layout
 * was so nothing about the rasterised result changes.
 *
 * @param quads - number of quads to cover.
 * @returns indices, `6 * quads` long.
 */
export function buildQuadIndices(quads: number): Uint32Array {
  const indices = new Uint32Array(quads * INDICES_PER_QUAD)
  for (let quad = 0; quad < quads; quad += 1) {
    const vertex = quad * VERTICES_PER_QUAD
    const at = quad * INDICES_PER_QUAD
    indices[at] = vertex
    indices[at + 1] = vertex + 1
    indices[at + 2] = vertex + 2
    indices[at + 3] = vertex + 1
    indices[at + 4] = vertex + 3
    indices[at + 5] = vertex + 2
  }
  return indices
}

/**
 * Compile and link a program, reporting shader logs on failure.
 *
 * Shaders are detached and flagged for deletion immediately after linking to
 * prevent driver-level memory leaks.
 *
 * @param gl - the context.
 * @param vertexSource - vertex shader source.
 * @param fragmentSource - fragment shader source.
 * @returns the linked program.
 */
export function createProgram(gl: WebGL2RenderingContext, vertexSource: string, fragmentSource: string): WebGLProgram {
  const compile = (type: number, source: string): WebGLShader => {
    const shader = gl.createShader(type)
    if (shader === null) throw new RendererError('could not create shader')
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    if (gl.getShaderParameter(shader, gl.COMPILE_STATUS) !== true) {
      const log = gl.getShaderInfoLog(shader) ?? 'unknown'
      gl.deleteShader(shader)
      throw new RendererError(`shader compile failed: ${log}`)
    }
    return shader
  }
  const program = gl.createProgram()
  if (program === null) throw new RendererError('could not create program')
  const vs = compile(gl.VERTEX_SHADER, vertexSource)
  const fs = compile(gl.FRAGMENT_SHADER, fragmentSource)
  gl.attachShader(program, vs)
  gl.attachShader(program, fs)
  gl.linkProgram(program)
  const linked = gl.getProgramParameter(program, gl.LINK_STATUS) === true
  const log = linked ? '' : (gl.getProgramInfoLog(program) ?? 'unknown')
  if (typeof gl.detachShader === 'function') {
    gl.detachShader(program, vs)
  }
  gl.deleteShader(vs)
  if (typeof gl.detachShader === 'function') {
    gl.detachShader(program, fs)
  }
  gl.deleteShader(fs)
  if (!linked) {
    gl.deleteProgram(program)
    throw new RendererError(`program link failed: ${log}`)
  }
  return program
}

/**
 * Fetch a uniform location or fail loudly.
 *
 * @param gl - the context.
 * @param program - the linked program.
 * @param name - uniform name.
 * @returns the location.
 */
export function requireUniform(gl: WebGL2RenderingContext, program: WebGLProgram, name: string): WebGLUniformLocation {
  const location = gl.getUniformLocation(program, name)
  if (location === null) throw new RendererError(`uniform ${name} is missing from the program`)
  return location
}
