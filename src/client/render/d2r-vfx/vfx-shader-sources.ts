/**
 * Pure leaf module containing D2R PopcornFX WebGL2 feature-flag bitmasks and
 * GLSL ES 3.00 shader sources (`src/client/render/d2r-vfx/vfx-shader-sources.ts`).
 *
 * Implements D2R's exact SM5.0 DXBC shader math (`kb/mod/d2r-popcornfx-v2-format.md` §3):
 *   - `Diablo_Uber*` (Billboard, Ribbon, Mesh): reads `.r` only from Base/Blend/BlendMask/AlphaMask,
 *     `.rg` from UVDistortion (`*2-1`, clamped `[0, 0.99]`), `.r` from AlphaRemap (dissolve or LUT),
 *     `.rgb` from GradientRemap (`srgbToLinear`), `.rgba` from Fresnel (`srgbToLinear`),
 *     exact `applyOp(0=mul, 1=add, 2=min(a,max(a-b,0)), 3=a+a*b)`, exact IEC `srgbToLinear`,
 *     exact alpha discard `1/1023 = 0.000977517`, `Atlas.SubDiv` + `Atlas.Blending`,
 *     `y=0` ground-plane soft particles, `COLOR_0.a` mesh rim alpha (never `COLOR_0.rgb` albedo!).
 *   - `Default_Billboard` / `Diablo_Default_Mesh` / `Diablo_Standard_Mesh` / `Diablo_Decal`:
 *     reads full `.rgba` from DiffuseMap (+ optional EmissiveMap on Decal).
 *   - `ps_additive_tonemap`: exact **max-RGB Reinhard** `c / (1 + max(c.r, max(c.g, c.b)))` (NOT ACES).
 *
 * Zero imports; strictly decoupled from `d2r-ui`.
 */

// Feature flag bitmask packed into `u_flags` (uniform int, zero wavefront divergence per draw)
export const VFX_FLAG_UBER = 1 << 0
export const VFX_FLAG_BLEND = 1 << 1
export const VFX_FLAG_BLEND_MASK = 1 << 2
export const VFX_FLAG_BLEND_MASK_INV = 1 << 3
export const VFX_FLAG_ALPHA_MASK = 1 << 4
export const VFX_FLAG_ALPHA_MASK_INV = 1 << 5
export const VFX_FLAG_ALPHA_ONLY = 1 << 6
export const VFX_FLAG_UV_DISTORT = 1 << 7
export const VFX_FLAG_ALPHA_REMAP = 1 << 8
export const VFX_FLAG_ALPHA_REMAP_DISSOLVE = 1 << 9
export const VFX_FLAG_GRADIENT_REMAP = 1 << 10
export const VFX_FLAG_FRESNEL = 1 << 11
export const VFX_FLAG_FRESNEL_COLOR = 1 << 12
export const VFX_FLAG_FRESNEL_ALPHA = 1 << 13
export const VFX_FLAG_FRESNEL_TWOSIDED = 1 << 14
export const VFX_FLAG_SOFT_PARTICLES = 1 << 15
export const VFX_FLAG_ATLAS = 1 << 16
export const VFX_FLAG_ATLAS_BLEND = 1 << 17
export const VFX_FLAG_ATLAS_ALPHA_ONLY = 1 << 18
export const VFX_FLAG_MULTIPLICATIVE = 1 << 19
export const VFX_FLAG_OPAQUE = 1 << 20
export const VFX_FLAG_OUTPUT_HDR = 1 << 21
export const VFX_FLAG_HAS_VERTEX_COLOR = 1 << 22
export const VFX_FLAG_HAS_EMISSIVE = 1 << 23
export const VFX_FLAG_VERTEX_DISP = 1 << 24
export const VFX_FLAG_FLIP_U = 1 << 25
export const VFX_FLAG_FLIP_V = 1 << 26
export const VFX_FLAG_ROTATE_TEX = 1 << 27
export const VFX_FLAG_LIQUID = 1 << 28
export const VFX_FLAG_BASE_INV = 1 << 29
/** Premultiplied tt=2 Uber ribbon whose BlendMask already shapes RGB to 0 at all edges (e.g. Bone Spirit/Spear). */
export const VFX_FLAG_PREMUL_RGB_MASKED = 1 << 30

const COMMON_COLOR_GLSL = /* glsl */ `
vec3 srgbToLinear(vec3 c) {
  vec3 lo = c * 0.0773994;
  vec3 hi = pow(abs(c + 0.055) * 0.947867, vec3(2.4));
  return mix(hi, lo, lessThan(c, vec3(0.04045)));
}

vec3 linearToSrgb(vec3 c) {
  vec3 cl = max(c, vec3(0.0));
  vec3 lo = cl * 12.92;
  vec3 hi = 1.055 * pow(cl, vec3(1.0 / 2.4)) - 0.055;
  return mix(hi, lo, lessThanEqual(cl, vec3(0.0031308)));
}

vec3 softTonemapAlpha(vec3 c) {
  vec3 cl = max(c, vec3(0.0));
  float m = max(cl.r, max(cl.g, cl.b));
  if (m <= 0.8) return cl;
  float mapped = 0.8 + 0.2 * ((m - 0.8) / (0.2 + (m - 0.8)));
  return cl * (mapped / m);
}

// Exact D2R max-RGB Reinhard (c / (1 + max(c)), Karis luma-preserving, NOT ACES)
// with gentle incandescent white-hot core highlight at extreme radiance (m > 4.0).
vec3 tonemapAdditiveHdr(vec3 c) {
  vec3 cl = max(c, vec3(0.0));
  float m = max(cl.r, max(cl.g, cl.b));
  if (m > 4.0) {
    float luma = dot(cl, vec3(0.2126, 0.7152, 0.0722));
    float desat = smoothstep(4.0, 24.0, m) * 0.35;
    cl = mix(cl, vec3(max(luma, m * 0.6)), desat);
    m = max(cl.r, max(cl.g, cl.b));
  }
  return cl / (1.0 + m);
}

// Convert tonemapped linear radiance in [0, 1] into an sRGB additive/premultiplied delta over
// an sRGB RGBA8 target. Shifting by a fading scene reference avoids the 12.92x sRGB toe slope
// inflating faint outer halos and multi-puff stacks while keeping full [0, 1] bright-core range.
vec3 linearToSrgbBlendDelta(vec3 mapped, float bgWeight) {
  vec3 cl = clamp(mapped, vec3(0.0), vec3(1.0));
  if (cl.r + cl.g + cl.b <= 0.0001) return vec3(0.0);
  vec3 d = vec3(0.045 * bgWeight) * (vec3(1.0) - cl);
  return max(linearToSrgb(d + cl) - linearToSrgb(d), vec3(0.0));
}

float applyOp(float a, float b, int op) {
  if (op == 0) return a * b;
  if (op == 1) return a + b;
  if (op == 2) return min(a, max(a - b, 0.0));
  return a + a * b;
}

vec4 applyOpFresnel(vec4 a, vec4 b, int op) {
  if (op == 0) return a * b;
  if (op == 1) return a + b;
  if (op == 2) return a - b;
  return a + a * b;
}
`

export const BILLBOARD_VS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
layout(location = 0) in vec2 a_corner; // [-1, +1]
uniform mat4 u_viewProj;
uniform vec3 u_center;
uniform vec3 u_right;
uniform vec3 u_up;
uniform vec4 u_color; // linear/sRGB straight from PopcornFX (converted in VS like DXBC)
uniform float u_exposure;
uniform vec3 u_camFwd;
uniform vec2 u_gradCursor;
uniform vec2 u_alphaCursor;
uniform vec2 u_distortStrength;
out vec2 v_uv;
out vec4 v_color;
out vec3 v_worldPos;
out vec3 v_normal;
out vec4 v_vcolor;
out float v_exposure;
out vec2 v_gradCursor;
out vec2 v_alphaCursor;
out vec2 v_distortStrength;
${COMMON_COLOR_GLSL}
void main() {
  vec3 wp = u_center + u_right * a_corner.x + u_up * a_corner.y;
  gl_Position = u_viewProj * vec4(wp, 1.0);
  // UV origin top-left (0,0) -> bottom-right (1,1) matching D3D11/DDS/WebP
  v_uv = vec2(a_corner.x * 0.5 + 0.5, 0.5 - a_corner.y * 0.5);
  v_color = vec4(srgbToLinear(max(u_color.rgb, vec3(0.0))), u_color.a);
  v_worldPos = wp;
  v_normal = -u_camFwd;
  v_vcolor = vec4(1.0);
  v_exposure = u_exposure;
  v_gradCursor = u_gradCursor;
  v_alphaCursor = u_alphaCursor;
  v_distortStrength = u_distortStrength;
}
`

// 14 vertex attributes (0..13, strictly <= 16 WebGL2 min).
// Fresnel is never enabled on billboards/decals (`buildRendererFlags` gates it on `r.type === 2`).
export const BILLBOARD_INSTANCED_VS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
layout(location = 0) in vec2 a_corner; // [-1, +1]
layout(location = 1) in vec4 a_instCenterExp; // xyz=center, w=exposure
layout(location = 2) in vec4 a_instRightAtlas; // xyz=right, w=atlasTexId
layout(location = 3) in vec4 a_instUpBase; // xyz=up, w=baseContrib
layout(location = 4) in vec4 a_instColor;
layout(location = 5) in vec4 a_instCursors; // xy=gradCursor, zw=alphaCursor
layout(location = 6) in vec4 a_instDistortParams; // x=blendDistort, y=maskDistort, z=blendContrib, w=alphaThreshold
layout(location = 7) in vec4 a_instBaseUvSO;
layout(location = 8) in vec4 a_instBlendUvSO;
layout(location = 9) in vec4 a_instBlendMaskUvSO;
layout(location = 10) in vec4 a_instAlphaMaskUvSO;
layout(location = 11) in vec4 a_instBlendDistortUvSO;
layout(location = 12) in vec4 a_instMaskDistortUvSO;
layout(location = 13) in vec4 a_instDissolveUvSO;
uniform mat4 u_viewProj;
uniform vec3 u_camFwd;
out vec2 v_uv;
out vec4 v_color;
out vec3 v_worldPos;
out vec3 v_normal;
out vec4 v_vcolor;
out float v_exposure;
out vec2 v_gradCursor;
out vec2 v_alphaCursor;
out vec2 v_distortStrength;
flat out vec4 v_instParams; // x=atlasTexId, y=baseContrib, z=blendContrib, w=alphaThreshold
flat out vec4 v_baseUvSO;
flat out vec4 v_blendUvSO;
flat out vec4 v_blendMaskUvSO;
flat out vec4 v_alphaMaskUvSO;
flat out vec4 v_blendDistortUvSO;
flat out vec4 v_maskDistortUvSO;
flat out vec4 v_dissolveUvSO;
${COMMON_COLOR_GLSL}
void main() {
  vec3 wp = a_instCenterExp.xyz + a_instRightAtlas.xyz * a_corner.x + a_instUpBase.xyz * a_corner.y;
  gl_Position = u_viewProj * vec4(wp, 1.0);
  v_uv = vec2(a_corner.x * 0.5 + 0.5, 0.5 - a_corner.y * 0.5);
  v_color = vec4(srgbToLinear(max(a_instColor.rgb, vec3(0.0))), a_instColor.a);
  v_worldPos = wp;
  v_normal = -u_camFwd;
  v_vcolor = vec4(1.0);
  v_exposure = a_instCenterExp.w;
  v_gradCursor = a_instCursors.xy;
  v_alphaCursor = a_instCursors.zw;
  v_distortStrength = a_instDistortParams.xy;
  v_instParams = vec4(a_instRightAtlas.w, a_instUpBase.w, a_instDistortParams.z, a_instDistortParams.w);
  v_baseUvSO = a_instBaseUvSO;
  v_blendUvSO = a_instBlendUvSO;
  v_blendMaskUvSO = a_instBlendMaskUvSO;
  v_alphaMaskUvSO = a_instAlphaMaskUvSO;
  v_blendDistortUvSO = a_instBlendDistortUvSO;
  v_maskDistortUvSO = a_instMaskDistortUvSO;
  v_dissolveUvSO = a_instDissolveUvSO;
}
`

export const RIBBON_VS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
layout(location = 0) in vec3 a_pos;
layout(location = 1) in vec2 a_uv;
layout(location = 2) in vec4 a_color;
layout(location = 3) in float a_exposure;
layout(location = 4) in vec4 a_cursors; // xy=gradCursor, zw=alphaCursor
layout(location = 5) in vec2 a_distort; // x=blendDistort, y=maskDistort
layout(location = 6) in vec4 a_blendUvSO;
uniform mat4 u_viewProj;
uniform vec3 u_camFwd;
out vec2 v_uv;
out vec4 v_color;
out vec3 v_worldPos;
out vec3 v_normal;
out vec4 v_vcolor;
out float v_exposure;
out vec2 v_gradCursor;
out vec2 v_alphaCursor;
out vec2 v_distortStrength;
flat out vec4 v_blendUvSO;
${COMMON_COLOR_GLSL}
void main() {
  gl_Position = u_viewProj * vec4(a_pos, 1.0);
  v_uv = a_uv;
  v_color = vec4(srgbToLinear(max(a_color.rgb, vec3(0.0))), a_color.a);
  v_worldPos = a_pos;
  v_normal = -u_camFwd;
  v_vcolor = vec4(1.0);
  v_exposure = a_exposure;
  v_gradCursor = a_cursors.xy;
  v_alphaCursor = a_cursors.zw;
  v_distortStrength = a_distort;
  v_blendUvSO = a_blendUvSO;
}
`

export const MESH_VS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
layout(location = 0) in vec3 a_pos;
layout(location = 1) in vec3 a_normal;
layout(location = 2) in vec2 a_uv;
layout(location = 3) in vec4 a_vcolor;
uniform mat4 u_viewProj;
uniform mat4 u_model;
uniform int u_flags;
uniform vec4 u_color;
uniform float u_exposure;
uniform float u_dispDist;
uniform vec4 u_dispUvSO;
uniform sampler2D u_dispTex;
uniform vec2 u_gradCursor;
uniform vec2 u_alphaCursor;
uniform vec2 u_distortStrength;
out vec2 v_uv;
out vec4 v_color;
out vec3 v_worldPos;
out vec3 v_normal;
out vec4 v_vcolor;
out float v_exposure;
out vec2 v_gradCursor;
out vec2 v_alphaCursor;
out vec2 v_distortStrength;
${COMMON_COLOR_GLSL}
void main() {
  vec3 lp = a_pos;
  vec3 ln = dot(a_normal, a_normal) > 1e-10 ? normalize(a_normal) : vec3(0.0, 1.0, 0.0);
  if ((u_flags & ${VFX_FLAG_VERTEX_DISP}) != 0 && abs(u_dispDist) > 1e-5) {
    // D2R paints the vertex-displacement weight mask into COLOR_0.r (0.0 on solid nose/base,
    // ramping to 1.0 on wispy displaced tails such as Armageddon cap & ground fire cylinders).
    float dispMask = (u_flags & ${VFX_FLAG_HAS_VERTEX_COLOR}) != 0 ? a_vcolor.r : 1.0;
    if (dispMask > 1e-5) {
      vec2 duv = a_uv * u_dispUvSO.xy + u_dispUvSO.zw;
      float d = textureLod(u_dispTex, duv, 0.0).r * 2.0 - 1.0;
      lp += ln * (d * u_dispDist * dispMask);
    }
  }
  vec4 wp = u_model * vec4(lp, 1.0);
  gl_Position = u_viewProj * wp;
  v_uv = a_uv;
  v_color = vec4(srgbToLinear(max(u_color.rgb, vec3(0.0))), u_color.a);
  v_worldPos = wp.xyz;
  vec3 wn = mat3(u_model) * ln;
  v_normal = dot(wn, wn) > 1e-10 ? normalize(wn) : vec3(0.0, 1.0, 0.0);
  v_vcolor = (u_flags & ${VFX_FLAG_HAS_VERTEX_COLOR}) != 0 ? a_vcolor : vec4(1.0);
  v_exposure = u_exposure;
  v_gradCursor = u_gradCursor;
  v_alphaCursor = u_alphaCursor;
  v_distortStrength = u_distortStrength;
}
`

// 16 vertex attributes (0..3 static mesh divisor 0; 4..15 instanced vec4s divisor 1 = 48 floats / 192 B).
// Reuses PARTICLE_INSTANCED_FS; TRS matrix construction matches `buildTrsMatrix` in `vfx-camera.ts`.
export const MESH_INSTANCED_VS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
layout(location = 0) in vec3 a_pos;
layout(location = 1) in vec3 a_normal;
layout(location = 2) in vec2 a_uv;
layout(location = 3) in vec4 a_vcolor;
layout(location = 4) in vec4 a_instPosExp; // xyz=pos, w=exposure
layout(location = 5) in vec4 a_instQuat; // xyzw=quaternion
layout(location = 6) in vec4 a_instScaleDisp; // xyz=scale, w=dispDist
layout(location = 7) in vec4 a_instColor;
layout(location = 8) in vec4 a_instCursors; // xy=gradCursor, zw=alphaCursor
layout(location = 9) in vec4 a_instDistortContrib; // x=blendDistort, y=maskDistort, z=baseContrib, w=blendContrib
layout(location = 10) in vec4 a_instBaseUvSO;
layout(location = 11) in vec4 a_instBlendUvSO;
layout(location = 12) in vec4 a_instBlendMaskUvSO;
layout(location = 13) in vec4 a_instAlphaMaskUvSO;
layout(location = 14) in vec4 a_instBlendDistortUvSO;
layout(location = 15) in vec4 a_instMaskDistortUvSO;
uniform mat4 u_viewProj;
uniform int u_flags;
uniform vec4 u_dispUvSO;
uniform sampler2D u_dispTex;
uniform vec3 u_atlas;
uniform float u_liquidThreshold;
uniform vec4 u_dissolveUvSO;
out vec2 v_uv;
out vec4 v_color;
out vec3 v_worldPos;
out vec3 v_normal;
out vec4 v_vcolor;
out float v_exposure;
out vec2 v_gradCursor;
out vec2 v_alphaCursor;
out vec2 v_distortStrength;
flat out vec4 v_instParams;
flat out vec4 v_baseUvSO;
flat out vec4 v_blendUvSO;
flat out vec4 v_blendMaskUvSO;
flat out vec4 v_alphaMaskUvSO;
flat out vec4 v_blendDistortUvSO;
flat out vec4 v_maskDistortUvSO;
flat out vec4 v_dissolveUvSO;
${COMMON_COLOR_GLSL}
void main() {
  vec3 lp = a_pos;
  vec3 ln = dot(a_normal, a_normal) > 1e-10 ? normalize(a_normal) : vec3(0.0, 1.0, 0.0);
  float dispDist = a_instScaleDisp.w;
  if ((u_flags & ${VFX_FLAG_VERTEX_DISP}) != 0 && abs(dispDist) > 1e-5) {
    float dispMask = (u_flags & ${VFX_FLAG_HAS_VERTEX_COLOR}) != 0 ? a_vcolor.r : 1.0;
    if (dispMask > 1e-5) {
      vec4 dispUvSO = (u_flags & ${VFX_FLAG_ALPHA_MASK}) == 0 ? a_instAlphaMaskUvSO : u_dispUvSO;
      vec2 duv = a_uv * dispUvSO.xy + dispUvSO.zw;
      float d = textureLod(u_dispTex, duv, 0.0).r * 2.0 - 1.0;
      lp += ln * (d * dispDist * dispMask);
    }
  }
  vec3 q = a_instQuat.xyz;
  float qw = a_instQuat.w;
  vec3 q2 = q + q;
  float xx = q.x * q2.x;
  float xy = q.x * q2.y;
  float xz = q.x * q2.z;
  float yy = q.y * q2.y;
  float yz = q.y * q2.z;
  float zz = q.z * q2.z;
  float wx = qw * q2.x;
  float wy = qw * q2.y;
  float wz = qw * q2.z;
  mat3 rs = mat3(
    vec3(1.0 - (yy + zz), xy + wz, xz - wy) * a_instScaleDisp.x,
    vec3(xy - wz, 1.0 - (xx + zz), yz + wx) * a_instScaleDisp.y,
    vec3(xz + wy, yz - wx, 1.0 - (xx + yy)) * a_instScaleDisp.z
  );
  vec3 wp = rs * lp + a_instPosExp.xyz;
  vec3 wn = rs * ln;
  gl_Position = u_viewProj * vec4(wp, 1.0);
  v_uv = a_uv;
  v_color = vec4(srgbToLinear(max(a_instColor.rgb, vec3(0.0))), a_instColor.a);
  v_worldPos = wp;
  v_normal = dot(wn, wn) > 1e-10 ? normalize(wn) : vec3(0.0, 1.0, 0.0);
  v_vcolor = (u_flags & ${VFX_FLAG_HAS_VERTEX_COLOR}) != 0 ? a_vcolor : vec4(1.0);
  v_exposure = a_instPosExp.w;
  v_gradCursor = a_instCursors.xy;
  v_alphaCursor = a_instCursors.zw;
  v_distortStrength = a_instDistortContrib.xy;
  v_instParams = vec4(u_atlas.z, a_instDistortContrib.z, a_instDistortContrib.w, u_liquidThreshold);
  v_baseUvSO = a_instBaseUvSO;
  v_blendUvSO = a_instBlendUvSO;
  v_blendMaskUvSO = a_instBlendMaskUvSO;
  v_alphaMaskUvSO = a_instAlphaMaskUvSO;
  v_blendDistortUvSO = a_instBlendDistortUvSO;
  v_maskDistortUvSO = a_instMaskDistortUvSO;
  v_dissolveUvSO = u_dissolveUvSO;
}
`

const KEY_LIGHT_GLSL = 'const vec3 KEY_LIGHT = vec3(0.44943855, 0.79900187, 0.39950094);'

function buildParticleFs(instanced: boolean, ribbonBlendUvAttr = false): string {
  const instInputs = instanced
    ? [
        'flat in vec4 v_instParams; // x=atlasTexId, y=baseContrib, z=blendContrib, w=alphaThreshold',
        'flat in vec4 v_baseUvSO;',
        'flat in vec4 v_blendUvSO;',
        'flat in vec4 v_blendMaskUvSO;',
        'flat in vec4 v_alphaMaskUvSO;',
        'flat in vec4 v_blendDistortUvSO;',
        'flat in vec4 v_maskDistortUvSO;',
        'flat in vec4 v_dissolveUvSO;',
      ].join('\n')
    : ribbonBlendUvAttr
      ? 'flat in vec4 v_blendUvSO;'
      : ''
  const atlasTidExpr = instanced ? 'v_instParams.x' : 'u_atlas.z'
  const baseContribExpr = instanced ? 'v_instParams.y' : 'u_baseContrib'
  const blendContribExpr = instanced ? 'v_instParams.z' : 'u_blendContrib'
  const liquidThresholdExpr = instanced ? 'v_instParams.w' : 'u_liquidThreshold'
  const baseUvSoExpr = instanced ? 'v_baseUvSO' : 'u_baseUvSO'
  const blendUvSoExpr = instanced || ribbonBlendUvAttr ? 'v_blendUvSO' : 'u_blendUvSO'
  const blendMaskUvSoExpr = instanced ? 'v_blendMaskUvSO' : 'u_blendMaskUvSO'
  const alphaMaskUvSoExpr = instanced ? 'v_alphaMaskUvSO' : 'u_alphaMaskUvSO'
  const blendDistortUvSoExpr = instanced ? 'v_blendDistortUvSO' : 'u_blendDistortUvSO'
  const maskDistortUvSoExpr = instanced ? 'v_maskDistortUvSO' : 'u_maskDistortUvSO'
  const dissolveUvSoExpr = instanced ? 'v_dissolveUvSO' : 'u_dissolveUvSO'

  return /* glsl */ `#version 300 es
precision highp float;
precision highp int;

in vec2 v_uv;
in vec4 v_color;
in vec3 v_worldPos;
in vec3 v_normal;
in vec4 v_vcolor;
in float v_exposure;
in vec2 v_gradCursor;
in vec2 v_alphaCursor;
in vec2 v_distortStrength;
${instInputs}

uniform int u_flags;
uniform ivec4 u_ops; // x=blendOp, y=blendMaskOp, z=alphaMaskOp, w=fresnelOp
uniform int u_transparentType; // 0=add, 1=alphaAdd, 2=premul, 3=alphaBlend, 4=opaque
uniform float u_softnessInv;
uniform float u_opaqueThreshold;
uniform float u_liquidThreshold;
uniform float u_baseContrib;
uniform float u_blendContrib;
uniform vec4 u_baseUvSO;
uniform vec4 u_blendUvSO;
uniform vec4 u_blendMaskUvSO;
uniform vec4 u_alphaMaskUvSO;
uniform vec2 u_distortStrength; // x=blendDistort, y=maskDistort
uniform vec4 u_blendDistortUvSO;
uniform vec4 u_maskDistortUvSO;
uniform vec2 u_alphaCursor;
uniform vec4 u_dissolveUvSO;
uniform vec2 u_gradCursor;
uniform float u_fresnelCursor;
uniform vec3 u_atlas; // x=cols, y=rows, z=texId
uniform vec3 u_camFwd;

uniform sampler2D u_baseTex;
uniform sampler2D u_blendTex;
uniform sampler2D u_blendMaskTex;
uniform sampler2D u_alphaMaskTex;
uniform sampler2D u_blendDistortTex;
uniform sampler2D u_maskDistortTex;
uniform sampler2D u_alphaRemapTex;
uniform sampler2D u_gradientRemapTex;
uniform sampler2D u_fresnelTex;
uniform sampler2D u_emissiveTex;

out vec4 o_color;

${COMMON_COLOR_GLSL}
${KEY_LIGHT_GLSL}

vec2 transformUv(vec2 uv) {
  vec2 r = uv;
  if ((u_flags & ${VFX_FLAG_ROTATE_TEX}) != 0) {
    r = vec2(1.0 - r.y, r.x);
  }
  if ((u_flags & ${VFX_FLAG_FLIP_U}) != 0) r.x = 1.0 - r.x;
  if ((u_flags & ${VFX_FLAG_FLIP_V}) != 0) r.y = 1.0 - r.y;
  return r;
}

vec4 sampleAtlas(sampler2D tex, vec2 uv, vec4 uvSO, bool useAtlas) {
  if (!useAtlas) {
    return texture(tex, uv * uvSO.xy + uvSO.zw);
  }
  float cols = max(1.0, u_atlas.x);
  float rows = max(1.0, u_atlas.y);
  float total = cols * rows;
  float tid = max(0.0, ${atlasTidExpr});
  float c0 = floor(mod(tid, total));
  vec2 cell0 = vec2(mod(c0, cols), floor(c0 / cols));
  vec2 rawUv = uv * uvSO.xy + uvSO.zw;
  bool isTiledOrScrolled = any(notEqual(uvSO, vec4(1.0, 1.0, 0.0, 0.0)));
  vec2 baseUv = isTiledOrScrolled
    ? clamp(fract(rawUv), vec2(0.001), vec2(0.999))
    : clamp(rawUv, vec2(0.001), vec2(0.999));
  vec4 s0 = texture(tex, (baseUv + cell0) / vec2(cols, rows));
  if ((u_flags & ${VFX_FLAG_ATLAS_BLEND}) != 0) {
    float c1 = floor(mod(c0 + 1.0, total));
    vec2 cell1 = vec2(mod(c1, cols), floor(c1 / cols));
    vec4 s1 = texture(tex, (baseUv + cell1) / vec2(cols, rows));
    return mix(s0, s1, fract(tid));
  }
  return s0;
}

void main() {
  if (v_color.a < 0.000977517 && (u_flags & ${VFX_FLAG_OPAQUE}) == 0) {
    discard;
  }

  vec2 uv = transformUv(v_uv);
  bool hasAtlas = (u_flags & ${VFX_FLAG_ATLAS}) != 0;
  bool atlasAlphaOnly = (u_flags & ${VFX_FLAG_ATLAS_ALPHA_ONLY}) != 0;

  vec3 rgb;
  float alpha;
  // Soft directional key light (SE-high front-three-quarter matching camera) for 3D depth on opaque/lit meshes
  vec3 nWorld = dot(v_normal, v_normal) > 1e-10 ? normalize(v_normal) : vec3(0.0, 1.0, 0.0);
  vec3 viewDir = -u_camFwd;
  vec3 keyLight = KEY_LIGHT;
  float ndotl = max(dot(nWorld, keyLight), 0.0);

  if ((u_flags & ${VFX_FLAG_UBER}) == 0) {
    // Default_Billboard / Diablo_Default_Mesh / Diablo_Standard_Mesh / Diablo_Decal: full RGBA
    vec4 diff = sampleAtlas(u_baseTex, uv, ${baseUvSoExpr}, hasAtlas);
    vec3 albedo = srgbToLinear(diff.rgb) * v_color.rgb;
    if (u_transparentType == 4) {
      vec3 halfVec = normalize(keyLight + viewDir);
      float spec = pow(max(dot(nWorld, halfVec), 0.0), 20.0);
      float broadSpec = pow(max(dot(nWorld, halfVec), 0.0), 4.0);
      float ndotv = clamp(dot(nWorld, viewDir), 0.0, 1.0);
      float rim = pow(1.0 - ndotv, 2.2);
      // Warm metallic gold/bronze (e.g. Energy Shield's fx_t_energy_shield_alb: r/b > 3.5, g/b > 2.5)
      // requires high yellow-gold chroma on both R and G relative to B so brown rocks/dirt stay matte.
      float invB = 1.0 / max(diff.b, 0.004);
      float warmMetal =
        smoothstep(2.1, 2.8, diff.r * invB) *
        smoothstep(1.7, 2.2, diff.g * invB);
      // Incandescent molten lava cracks (e.g. moltenboulder_alb, act4_lava_stone01_alb):
      // intense orange-red chroma (high R, strong R-B, R > G) glows self-lit instead of darkening.
      float lavaGlow =
        smoothstep(0.32, 0.58, diff.r) *
        smoothstep(0.22, 0.42, diff.r - diff.b) *
        smoothstep(1.12, 1.38, diff.r / max(diff.g, 0.01));
      vec3 baseLit = albedo * (0.38 + 0.85 * ndotl);
      vec3 stdSpec = mix(albedo * 1.2, vec3(0.10, 0.08, 0.06), 0.20) * (spec * 0.28 + rim * 0.05);
      vec3 lavaEmissive = albedo * (lavaGlow * 4.5);
      vec3 goldTint = vec3(1.0, 0.76, 0.24);
      vec3 metalLit =
        goldTint * (0.09 + 0.44 * ndotl + 0.38 * broadSpec) +
        albedo * (1.45 + 1.35 * ndotl) +
        vec3(1.0, 0.90, 0.58) * (spec * 0.95 + rim * 0.28);
      rgb = mix(baseLit + stdSpec + lavaEmissive, metalLit, warmMetal * (1.0 - lavaGlow)) * v_exposure;
    } else {
      rgb = albedo * v_exposure;
    }
    if ((u_flags & ${VFX_FLAG_HAS_EMISSIVE}) != 0) {
      vec3 em = srgbToLinear(texture(u_emissiveTex, uv * ${baseUvSoExpr}.xy + ${baseUvSoExpr}.zw).rgb);
      rgb += em * v_exposure;
    }
    alpha = diff.a * v_color.a;
    if ((u_flags & ${VFX_FLAG_FRESNEL}) != 0) {
      float ndotv = dot(viewDir, nWorld);
      if ((u_flags & ${VFX_FLAG_FRESNEL_TWOSIDED}) != 0) ndotv = abs(ndotv);
      vec4 fr = texture(u_fresnelTex, vec2(clamp(1.0 - ndotv, 0.0, 1.0), clamp(u_fresnelCursor, 0.0, 1.0)));
      fr.rgb = srgbToLinear(fr.rgb);
      vec4 combined = max(applyOpFresnel(vec4(rgb, alpha), fr, u_ops.w), vec4(0.0));
      if ((u_flags & ${VFX_FLAG_FRESNEL_COLOR}) != 0) rgb = combined.rgb;
      if ((u_flags & ${VFX_FLAG_FRESNEL_ALPHA}) != 0) alpha = combined.a;
    }
  } else {
    // Diablo_Uber*: single-channel .r masks + GradientRemap RGB
    vec2 uvBlendSrc = uv;
    vec2 uvMaskSrc = uv;
    if ((u_flags & ${VFX_FLAG_UV_DISTORT}) != 0) {
      if (abs(v_distortStrength.x) > 1e-5) {
        vec4 bdSO = ${blendDistortUvSoExpr};
        vec2 d0 = texture(u_blendDistortTex, uv * bdSO.xy + bdSO.zw).rg * 2.0 - 1.0;
        uvBlendSrc = clamp(uv + d0 * v_distortStrength.x, vec2(0.0), vec2(0.99));
      }
      if (abs(v_distortStrength.y) > 1e-5) {
        vec4 mdSO = ${maskDistortUvSoExpr};
        vec2 d1 = texture(u_maskDistortTex, uv * mdSO.xy + mdSO.zw).rg * 2.0 - 1.0;
        uvMaskSrc = clamp(uv + d1 * v_distortStrength.y, vec2(0.0), vec2(0.99));
      }
    }

    float baseVal = sampleAtlas(u_baseTex, uv, ${baseUvSoExpr}, hasAtlas && !atlasAlphaOnly).r * ${baseContribExpr};
    if ((u_flags & ${VFX_FLAG_LIQUID}) != 0 && (u_flags & ${VFX_FLAG_BASE_INV}) != 0) {
      baseVal = 1.0 - baseVal;
    }

    if ((u_flags & ${VFX_FLAG_BLEND}) != 0) {
      vec4 blSO = ${blendUvSoExpr};
      float bl = texture(u_blendTex, uvBlendSrc * blSO.xy + blSO.zw).r * ${blendContribExpr};
      baseVal = applyOp(baseVal, bl, u_ops.x);
    }

    // DXBC ps_popcorn_uber_billboard_p (BLEND=1+MASK=1): BlendMask applies to combined baseVal, not blend alone.
    if ((u_flags & ${VFX_FLAG_BLEND_MASK}) != 0) {
      vec4 bmSO = ${blendMaskUvSoExpr};
      float bm = texture(u_blendMaskTex, uv * bmSO.xy + bmSO.zw).r;
      if ((u_flags & ${VFX_FLAG_BLEND_MASK_INV}) != 0) bm = 1.0 - bm;
      baseVal = applyOp(baseVal, bm, u_ops.y);
    }

    if ((u_flags & ${VFX_FLAG_ALPHA_MASK}) != 0) {
      float am = sampleAtlas(u_alphaMaskTex, uvMaskSrc, ${alphaMaskUvSoExpr}, hasAtlas).r;
      if ((u_flags & ${VFX_FLAG_ALPHA_MASK_INV}) != 0) am = 1.0 - am;
      if ((u_flags & ${VFX_FLAG_ALPHA_ONLY}) != 0) {
        alpha = am;
      } else {
        alpha = applyOp(baseVal, am, u_ops.z);
      }
    } else {
      alpha = baseVal;
    }

    if ((u_flags & ${VFX_FLAG_ALPHA_REMAP}) != 0) {
      if ((u_flags & ${VFX_FLAG_ALPHA_REMAP_DISSOLVE}) != 0) {
        vec4 disSO = ${dissolveUvSoExpr};
        float m = clamp(texture(u_alphaRemapTex, uv * disSO.xy + disSO.zw).r - v_alphaCursor.x, 0.0, 1.0);
        baseVal = clamp(baseVal * m, 0.0, 1.0);
        alpha = clamp(alpha * m, 0.0, 1.0);
      } else {
        alpha = texture(u_alphaRemapTex, vec2(clamp(alpha + v_alphaCursor.x, 0.0, 1.0), clamp(v_alphaCursor.y, 0.0, 1.0))).r;
      }
    }

    // DXBC ps_popcorn_uber_mesh_p (perms 8 & 12): Fresnel modulates scalar (baseVal, alpha)
    // BEFORE GradientRemap so Fresnel subtract fades toward the gradient's dark end instead of crushing RGB to black.
    vec4 colStage = vec4(baseVal, baseVal, baseVal, alpha);
    if ((u_flags & ${VFX_FLAG_FRESNEL}) != 0) {
      float ndotv = dot(viewDir, nWorld);
      if ((u_flags & ${VFX_FLAG_FRESNEL_TWOSIDED}) != 0) ndotv = abs(ndotv);
      vec4 fr = texture(u_fresnelTex, vec2(clamp(1.0 - ndotv, 0.0, 1.0), clamp(u_fresnelCursor, 0.0, 1.0)));
      fr.rgb = srgbToLinear(fr.rgb);
      vec4 combined = max(applyOpFresnel(colStage, fr, u_ops.w), vec4(0.0));
      if ((u_flags & ${VFX_FLAG_FRESNEL_COLOR}) != 0) colStage.rgb = combined.rgb;
      if ((u_flags & ${VFX_FLAG_FRESNEL_ALPHA}) != 0) colStage.a = combined.a;
    }

    if ((u_flags & ${VFX_FLAG_GRADIENT_REMAP}) != 0) {
      vec2 guv = vec2(clamp(colStage.r + v_gradCursor.x, 0.0, 1.0), clamp(v_gradCursor.y, 0.0, 1.0));
      colStage.rgb = srgbToLinear(texture(u_gradientRemapTex, guv).rgb);
    }

    if ((u_flags & ${VFX_FLAG_LIQUID}) != 0) {
      float liqThresh = ${liquidThresholdExpr};
      if (liqThresh >= 1.0) {
        colStage.a = 0.0;
      } else if (liqThresh > 0.0) {
        float hiEdge = min(1.0, liqThresh + 0.15);
        colStage.a = smoothstep(liqThresh, max(liqThresh + 0.001, hiEdge), colStage.a);
      }
    }

    float meshShade = (u_transparentType == 2 && (u_flags & ${VFX_FLAG_ALPHA_ONLY}) != 0)
      ? (0.42 + 0.58 * ndotl)
      : 1.0;
    rgb = max(colStage.rgb, vec3(0.0)) * v_color.rgb * v_exposure * meshShade;
    alpha = clamp(colStage.a, 0.0, 1.0) * v_color.a;
  }

  // Vertex color alpha rim only (never multiply COLOR_0.rgb into albedo; polar disks are RGB=0).
  if ((u_flags & ${VFX_FLAG_HAS_VERTEX_COLOR}) != 0) {
    alpha *= v_vcolor.a;
  }

  // Ground-plane soft particles (y = 0 floor): view-ray depth at 30 deg pitch is y / sin(30 deg) = 2 * y.
  // Use the authored softDist without forcing an oversized floor span or squared attenuation so low
  // floor-hugging effects retain visibility while fragments dipping below y = 0 dissolve smoothly.
  if ((u_flags & ${VFX_FLAG_SOFT_PARTICLES}) != 0) {
    float viewDepth = v_worldPos.y * 2.0;
    float softDist = 1.0 / max(u_softnessInv, 1e-4);
    if (viewDepth < softDist) {
      float t = clamp((viewDepth + softDist) / (2.0 * softDist), 0.0, 1.0);
      alpha *= t * t * (3.0 - 2.0 * t);
    }
  }

  if (u_transparentType == 4) {
    // Non-Uber PBR _alb textures (e.g. volcano_alb, act4_lava_stone01_alb) pack smoothness/specular
    // in .a rather than cutout alpha; D2R DXBC case 4 only discards < 0.001 unless Uber ALPHA_ONLY.
    bool useOpaqueCut = (u_flags & ${VFX_FLAG_UBER}) != 0 && (u_flags & ${VFX_FLAG_ALPHA_ONLY}) != 0;
    float cut = useOpaqueCut ? max(0.000977517, u_opaqueThreshold) : 0.000977517;
    if (alpha < cut) discard;
    alpha = 1.0;
  } else if (alpha < 0.000977517 && u_transparentType != 0) {
    discard;
  }

  bool isMultiplicative = (u_flags & ${VFX_FLAG_MULTIPLICATIVE}) != 0;
  bool isHdr = (u_flags & ${VFX_FLAG_OUTPUT_HDR}) != 0;

  if (isMultiplicative) {
    vec3 mapped = linearToSrgb(softTonemapAlpha(rgb));
    o_color = vec4(mix(vec3(1.0), mapped, clamp(alpha, 0.0, 1.0)), 1.0);
    return;
  }

  if (u_transparentType == 0 || u_transparentType == 1) {
    vec3 outRgb = rgb * clamp(alpha, 0.0, 1.0);
    if (isHdr) {
      o_color = vec4(outRgb, 0.0);
    } else {
      o_color = vec4(linearToSrgbBlendDelta(tonemapAdditiveHdr(outRgb), 1.0), 0.0);
    }
    return;
  }

  if (u_transparentType == 2) {
    // Premultiplied alpha (ONE, ONE_MINUS_SRC_ALPHA):
    // - Standard stacked smoke/auras (e.g. Meditation L8) premultiply linear HDR radiance by alpha
    //   so multi-puff stacks stay soft and fade cleanly at alphaMask borders.
    // - Ribbons flagged VFX_FLAG_PREMUL_RGB_MASKED (e.g. Bone Spirit/Spear/Armor/Teeth L8/L9)
    //   already mask RGB to 0 at all 4 edges via a non-white BlendMask, matching D2R DXBC case 2
    //   (o0.rgb = rgb * w without squaring by colStage.a) while fading smoothly with v_color.a.
    float a = clamp(alpha, 0.0, 1.0);
    float premulScale =
      (u_flags & ${VFX_FLAG_PREMUL_RGB_MASKED}) != 0
        ? smoothstep(0.0, 0.18, clamp(v_color.a, 0.0, 1.0))
        : a;
    o_color = vec4(linearToSrgbBlendDelta(softTonemapAlpha(rgb * premulScale), 1.0 - a), a);
  } else {
    // Straight alpha (SRC_ALPHA, ONE_MINUS_SRC_ALPHA) or opaque
    vec3 srgbOut = linearToSrgb(softTonemapAlpha(rgb));
    o_color = vec4(srgbOut, clamp(alpha, 0.0, 1.0));
  }
}
`
}

export const PARTICLE_FS = buildParticleFs(false)
export const PARTICLE_INSTANCED_FS = buildParticleFs(true)
export const RIBBON_FS = buildParticleFs(false, true)

export const FULLSCREEN_VS = /* glsl */ `#version 300 es
precision highp float;
out vec2 v_uv;
void main() {
  vec2 p = vec2((gl_VertexID & 1) << 2, (gl_VertexID & 2) << 1) - 1.0;
  v_uv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}
`

export const BLOOM_DOWN_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_tex;
uniform vec2 u_halfPixel;
uniform float u_threshold;
out vec4 o_color;
vec3 softThreshold(vec3 c, float th) {
  if (th <= 0.0) return c;
  float br = max(c.r, max(c.g, c.b));
  float knee = th * 0.5;
  float soft = clamp(br - th + knee, 0.0, 2.0 * knee);
  soft = (soft * soft) / max(4.0 * knee, 1e-5);
  float contrib = max(soft, br - th) / max(br, 1e-5);
  return c * contrib;
}
void main() {
  vec3 sum = texture(u_tex, v_uv).rgb * 4.0;
  sum += texture(u_tex, v_uv - u_halfPixel).rgb;
  sum += texture(u_tex, v_uv + u_halfPixel).rgb;
  sum += texture(u_tex, v_uv + vec2(u_halfPixel.x, -u_halfPixel.y)).rgb;
  sum += texture(u_tex, v_uv - vec2(u_halfPixel.x, -u_halfPixel.y)).rgb;
  vec3 c = sum * 0.125;
  vec3 t = softThreshold(c, u_threshold);
  if (u_threshold > 0.0) {
    // Soft-cap bloom energy on pass 0 so high-exposure lightning bolts (exp=300..400) emit
    // crisp colored electric halos instead of solid-white 30px sausages, while keeping their
    // core blinding white in u_hdrTex.
    float m = max(t.r, max(t.g, t.b));
    t = m > 1e-5 ? t * (2.4 / (2.4 + m)) : vec3(0.0);
  }
  o_color = vec4(t, 0.0);
}
`

export const BLOOM_UP_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_tex;
uniform vec2 u_halfPixel;
out vec4 o_color;
void main() {
  vec2 hp = u_halfPixel;
  vec3 sum = texture(u_tex, v_uv + vec2(-hp.x * 2.0, 0.0)).rgb;
  sum += texture(u_tex, v_uv + vec2(-hp.x, hp.y)).rgb * 2.0;
  sum += texture(u_tex, v_uv + vec2(0.0, hp.y * 2.0)).rgb;
  sum += texture(u_tex, v_uv + vec2(hp.x, hp.y)).rgb * 2.0;
  sum += texture(u_tex, v_uv + vec2(hp.x * 2.0, 0.0)).rgb;
  sum += texture(u_tex, v_uv + vec2(hp.x, -hp.y)).rgb * 2.0;
  sum += texture(u_tex, v_uv + vec2(0.0, -hp.y * 2.0)).rgb;
  sum += texture(u_tex, v_uv + vec2(-hp.x, -hp.y)).rgb * 2.0;
  o_color = vec4(sum * (1.0 / 12.0), 0.0);
}
`

export const BLOOM_COMPOSITE_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_hdrTex;
uniform sampler2D u_bloomTex;
uniform float u_bloomStrength;
out vec4 o_color;
${COMMON_COLOR_GLSL}
void main() {
  vec3 hdr = max(texture(u_hdrTex, v_uv).rgb, vec3(0.0));
  vec3 bloom = max(texture(u_bloomTex, v_uv).rgb, vec3(0.0)) * u_bloomStrength;
  vec3 mapped = tonemapAdditiveHdr(hdr + bloom);
  o_color = vec4(linearToSrgb(mapped), 1.0);
}
`
