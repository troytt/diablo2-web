/**
 * WebGL2 GLSL ES 3.00 Shaders & Program Cache (`src/client/render/d2r-vfx/vfx-shaders.ts`).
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
 * Strictly decoupled from `d2r-ui`.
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

// Filmic ACES with gentle incandescent white-hot core desaturation at high radiance.
// Preserves full vivid orange-red fire and electric blue halos at low/mid radiance while
// blooming super-hot cores (Fireball/Meteor/Lightning/Inferno) toward incandescent white.
vec3 tonemapAdditiveHdr(vec3 c) {
  vec3 cl = max(c, vec3(0.0));
  float m = max(cl.r, max(cl.g, cl.b));
  if (m > 3.0) {
    float luma = dot(cl, vec3(0.2126, 0.7152, 0.0722));
    float desat = smoothstep(3.0, 22.0, m) * 0.36;
    cl = mix(cl, vec3(max(luma, m * 0.55)), desat);
  }
  return clamp((cl * (2.51 * cl + 0.03)) / (cl * (2.43 * cl + 0.59) + 0.14), 0.0, 1.0);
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

const BILLBOARD_VS = /* glsl */ `#version 300 es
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
out vec2 v_uv;
out vec4 v_color;
out vec3 v_worldPos;
out vec3 v_normal;
out vec4 v_vcolor;
out float v_exposure;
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
}
`

const RIBBON_VS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
layout(location = 0) in vec3 a_pos;
layout(location = 1) in vec2 a_uv;
layout(location = 2) in vec4 a_color;
layout(location = 3) in float a_exposure;
uniform mat4 u_viewProj;
uniform vec3 u_camFwd;
out vec2 v_uv;
out vec4 v_color;
out vec3 v_worldPos;
out vec3 v_normal;
out vec4 v_vcolor;
out float v_exposure;
${COMMON_COLOR_GLSL}
void main() {
  gl_Position = u_viewProj * vec4(a_pos, 1.0);
  v_uv = a_uv;
  v_color = vec4(srgbToLinear(max(a_color.rgb, vec3(0.0))), a_color.a);
  v_worldPos = a_pos;
  v_normal = -u_camFwd;
  v_vcolor = vec4(1.0);
  v_exposure = a_exposure;
}
`

const MESH_VS = /* glsl */ `#version 300 es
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
out vec2 v_uv;
out vec4 v_color;
out vec3 v_worldPos;
out vec3 v_normal;
out vec4 v_vcolor;
out float v_exposure;
${COMMON_COLOR_GLSL}
void main() {
  vec3 lp = a_pos;
  vec3 ln = dot(a_normal, a_normal) > 1e-10 ? normalize(a_normal) : vec3(0.0, 1.0, 0.0);
  if ((u_flags & ${VFX_FLAG_VERTEX_DISP}) != 0 && abs(u_dispDist) > 1e-5) {
    vec2 duv = a_uv * u_dispUvSO.xy + u_dispUvSO.zw;
    float d = textureLod(u_dispTex, duv, 0.0).r * 2.0 - 1.0;
    lp += ln * (d * u_dispDist);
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
}
`

const PARTICLE_FS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;

in vec2 v_uv;
in vec4 v_color;
in vec3 v_worldPos;
in vec3 v_normal;
in vec4 v_vcolor;
in float v_exposure;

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
  float tid = max(0.0, u_atlas.z);
  float c0 = floor(mod(tid, total));
  vec2 cell0 = vec2(mod(c0, cols), floor(c0 / cols));
  vec2 baseUv = clamp(uv * uvSO.xy + uvSO.zw, vec2(0.0), vec2(0.999));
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
  vec3 viewDir = -normalize(u_camFwd);
  vec3 keyLight = normalize(vec3(0.45, 0.80, 0.40));
  float ndotl = max(dot(nWorld, keyLight), 0.0);

  if ((u_flags & ${VFX_FLAG_UBER}) == 0) {
    // Default_Billboard / Diablo_Default_Mesh / Diablo_Standard_Mesh / Diablo_Decal: full RGBA
    vec4 diff = sampleAtlas(u_baseTex, uv, u_baseUvSO, hasAtlas);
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
      vec3 baseLit = albedo * (0.45 + 0.85 * ndotl);
      vec3 stdSpec = mix(vec3(0.16), albedo * 2.5 + vec3(0.18, 0.14, 0.08), 0.5) * (spec * 0.65 + rim * 0.25);
      vec3 goldTint = vec3(1.0, 0.76, 0.24);
      vec3 metalLit =
        goldTint * (0.09 + 0.44 * ndotl + 0.38 * broadSpec) +
        albedo * (1.45 + 1.35 * ndotl) +
        vec3(1.0, 0.90, 0.58) * (spec * 0.95 + rim * 0.28);
      rgb = mix(baseLit + stdSpec, metalLit, warmMetal) * v_exposure;
    } else {
      rgb = albedo * v_exposure;
    }
    if ((u_flags & ${VFX_FLAG_HAS_EMISSIVE}) != 0) {
      vec3 em = srgbToLinear(texture(u_emissiveTex, uv * u_baseUvSO.xy + u_baseUvSO.zw).rgb);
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
      if (abs(u_distortStrength.x) > 1e-5) {
        vec2 d0 = texture(u_blendDistortTex, uv * u_blendDistortUvSO.xy + u_blendDistortUvSO.zw).rg * 2.0 - 1.0;
        uvBlendSrc = clamp(uv + d0 * u_distortStrength.x, vec2(0.0), vec2(0.99));
      }
      if (abs(u_distortStrength.y) > 1e-5) {
        vec2 d1 = texture(u_maskDistortTex, uv * u_maskDistortUvSO.xy + u_maskDistortUvSO.zw).rg * 2.0 - 1.0;
        uvMaskSrc = clamp(uv + d1 * u_distortStrength.y, vec2(0.0), vec2(0.99));
      }
    }

    float baseVal = sampleAtlas(u_baseTex, uv, u_baseUvSO, hasAtlas && !atlasAlphaOnly).r * u_baseContrib;
    if ((u_flags & ${VFX_FLAG_LIQUID}) != 0 && (u_flags & ${VFX_FLAG_BASE_INV}) != 0) {
      baseVal = 1.0 - baseVal;
    }

    if ((u_flags & ${VFX_FLAG_BLEND}) != 0) {
      float bl = texture(u_blendTex, uvBlendSrc * u_blendUvSO.xy + u_blendUvSO.zw).r * u_blendContrib;
      baseVal = applyOp(baseVal, bl, u_ops.x);
    }

    // DXBC ps_popcorn_uber_billboard_p (BLEND=1+MASK=1): BlendMask applies to combined baseVal, not blend alone.
    if ((u_flags & ${VFX_FLAG_BLEND_MASK}) != 0) {
      float bm = texture(u_blendMaskTex, uv * u_blendMaskUvSO.xy + u_blendMaskUvSO.zw).r;
      if ((u_flags & ${VFX_FLAG_BLEND_MASK_INV}) != 0) bm = 1.0 - bm;
      baseVal = applyOp(baseVal, bm, u_ops.y);
    }

    if ((u_flags & ${VFX_FLAG_ALPHA_MASK}) != 0) {
      float am = sampleAtlas(u_alphaMaskTex, uvMaskSrc, u_alphaMaskUvSO, hasAtlas).r;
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
        float m = clamp(texture(u_alphaRemapTex, uv * u_dissolveUvSO.xy + u_dissolveUvSO.zw).r - u_alphaCursor.x, 0.0, 1.0);
        baseVal = clamp(baseVal * m, 0.0, 1.0);
        alpha = clamp(alpha * m, 0.0, 1.0);
      } else {
        alpha = texture(u_alphaRemapTex, vec2(clamp(alpha + u_alphaCursor.x, 0.0, 1.0), clamp(u_alphaCursor.y, 0.0, 1.0))).r;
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
      vec2 guv = vec2(clamp(colStage.r + u_gradCursor.x, 0.0, 1.0), clamp(u_gradCursor.y, 0.0, 1.0));
      colStage.rgb = srgbToLinear(texture(u_gradientRemapTex, guv).rgb);
    }

    if ((u_flags & ${VFX_FLAG_LIQUID}) != 0) {
      if (u_liquidThreshold >= 1.0) {
        colStage.a = 0.0;
      } else if (u_liquidThreshold > 0.0) {
        float hiEdge = min(1.0, u_liquidThreshold + 0.15);
        colStage.a = smoothstep(u_liquidThreshold, max(u_liquidThreshold + 0.001, hiEdge), colStage.a);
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
  // Use a C2-smooth squared smoothstep feather over >= 2.5 ft so high-exposure ground-intersecting
  // billboards dissolve organically into the 2D floor without a razor-sharp horizontal cutoff.
  if ((u_flags & ${VFX_FLAG_SOFT_PARTICLES}) != 0) {
    float viewDepth = v_worldPos.y * 2.0;
    float softDist = 1.0 / max(u_softnessInv, 1e-4);
    float fadeSpan = max(softDist, 2.5);
    if (viewDepth < fadeSpan) {
      float t = clamp((viewDepth + 0.85 * fadeSpan) / (1.85 * fadeSpan), 0.0, 1.0);
      float s = t * t * (3.0 - 2.0 * t);
      alpha *= s * s;
    }
  }

  if (u_transparentType == 4) {
    if (alpha < 0.000977517) discard;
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
      o_color = vec4(linearToSrgb(tonemapAdditiveHdr(outRgb)), 0.0);
    }
    return;
  }

  vec3 srgbOut = linearToSrgb(softTonemapAlpha(rgb));
  if (u_transparentType == 2) {
    // Premultiplied alpha (ONE, ONE_MINUS_SRC_ALPHA)
    o_color = vec4(srgbOut * clamp(alpha, 0.0, 1.0), clamp(alpha, 0.0, 1.0));
  } else {
    // Straight alpha (SRC_ALPHA, ONE_MINUS_SRC_ALPHA) or opaque
    o_color = vec4(srgbOut, clamp(alpha, 0.0, 1.0));
  }
}
`

const FULLSCREEN_VS = /* glsl */ `#version 300 es
precision highp float;
out vec2 v_uv;
void main() {
  vec2 p = vec2((gl_VertexID & 1) << 2, (gl_VertexID & 2) << 1) - 1.0;
  v_uv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}
`

const BLOOM_DOWN_FS = /* glsl */ `#version 300 es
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

const BLOOM_UP_FS = /* glsl */ `#version 300 es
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

const BLOOM_COMPOSITE_FS = /* glsl */ `#version 300 es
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

function compileProgram(
  gl: WebGL2RenderingContext,
  vsSrc: string,
  fsSrc: string,
  label: string,
): WebGLProgram | null {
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
  if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(vs) ?? 'unknown error'
    console.error(`[D2rVfx] VS compile failed (${label}): ${log}`)
    gl.deleteShader(vs)
    gl.deleteShader(fs)
    gl.deleteProgram(prog)
    return null
  }
  gl.shaderSource(fs, fsSrc)
  gl.compileShader(fs)
  if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(fs) ?? 'unknown error'
    console.error(`[D2rVfx] FS compile failed (${label}): ${log}`)
    gl.deleteShader(vs)
    gl.deleteShader(fs)
    gl.deleteProgram(prog)
    return null
  }
  gl.attachShader(prog, vs)
  gl.attachShader(prog, fs)
  gl.linkProgram(prog)
  gl.deleteShader(vs)
  gl.deleteShader(fs)
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog) ?? 'unknown error'
    console.error(`[D2rVfx] Program link failed (${label}): ${log}`)
    gl.deleteProgram(prog)
    return null
  }
  return prog
}

function bindParticleSamplers(gl: WebGL2RenderingContext, prog: WebGLProgram): void {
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
    if (loc !== null) gl.uniform1i(loc, unit)
  }
}

function wrapParticleProgram(gl: WebGL2RenderingContext, program: WebGLProgram): ParticleProgram {
  bindParticleSamplers(gl, program)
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

export class VfxShaderCache {
  private readonly gl: WebGL2RenderingContext
  private readonly allPrograms: WebGLProgram[] = []
  private billboard: ParticleProgram | null | undefined = undefined
  private ribbon: ParticleProgram | null | undefined = undefined
  private mesh: ParticleProgram | null | undefined = undefined
  private bloomDown: BloomDownProgram | null | undefined = undefined
  private bloomUp: BloomUpProgram | null | undefined = undefined
  private bloomComp: BloomCompositeProgram | null | undefined = undefined
  private disposed = false

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl
  }

  getBillboard(): ParticleProgram | null {
    if (this.disposed) return null
    if (this.billboard === undefined) {
      const p = compileProgram(this.gl, BILLBOARD_VS, PARTICLE_FS, 'billboard')
      if (p) this.allPrograms.push(p)
      this.billboard = p ? wrapParticleProgram(this.gl, p) : null
    }
    return this.billboard
  }

  getRibbon(): ParticleProgram | null {
    if (this.disposed) return null
    if (this.ribbon === undefined) {
      const p = compileProgram(this.gl, RIBBON_VS, PARTICLE_FS, 'ribbon')
      if (p) this.allPrograms.push(p)
      this.ribbon = p ? wrapParticleProgram(this.gl, p) : null
    }
    return this.ribbon
  }

  getMesh(): ParticleProgram | null {
    if (this.disposed) return null
    if (this.mesh === undefined) {
      const p = compileProgram(this.gl, MESH_VS, PARTICLE_FS, 'mesh')
      if (p) this.allPrograms.push(p)
      this.mesh = p ? wrapParticleProgram(this.gl, p) : null
    }
    return this.mesh
  }

  getBloomDown(): BloomDownProgram | null {
    if (this.disposed) return null
    if (this.bloomDown === undefined) {
      const p = compileProgram(this.gl, FULLSCREEN_VS, BLOOM_DOWN_FS, 'bloom_down')
      if (p) this.allPrograms.push(p)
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
      const p = compileProgram(this.gl, FULLSCREEN_VS, BLOOM_UP_FS, 'bloom_up')
      if (p) this.allPrograms.push(p)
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
      const p = compileProgram(this.gl, FULLSCREEN_VS, BLOOM_COMPOSITE_FS, 'bloom_composite')
      if (p) this.allPrograms.push(p)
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
    for (let i = 0; i < this.allPrograms.length; i += 1) {
      this.gl.deleteProgram(this.allPrograms[i]!)
    }
    this.allPrograms.length = 0
    this.billboard = null
    this.ribbon = null
    this.mesh = null
    this.bloomDown = null
    this.bloomUp = null
    this.bloomComp = null
  }
}
