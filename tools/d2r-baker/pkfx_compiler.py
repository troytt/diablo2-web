#!/usr/bin/env python3
"""
PopcornFX v2.9.5.1 PC-Graph Offline Compiler (`tools/d2r-baker/pkfx_compiler.py`).

Compiles D2R `.particles` files (parsed via `pkfx_parser.py`) into a compact,
deduplicated `.pvfx` v1 binary pack containing ONLY the `PC` compile cache graph,
verbatim validated `CPU/CPU_VM` bytecode, trimmed 16-byte/slot constant pools,
and binary `Float32Array` curve data.

Container layout (`.pvfx` v1, little-endian):
  0x00: 4B magic  = b"PVFX"
  0x04: u16 ver   = 1
  0x06: u16 flags = 0
  0x08: u32 json_len
  0x0C: u32 bin_len
  0x10: UTF-8 JSON metadata (`json_len` bytes, padded to 4B in file offset only via bin_off)
  ... : 0..3 zero pad bytes so binary chunk starts 4-byte aligned
  ... : binary chunk (`bin_len` bytes, each deduplicated slice 4-byte aligned)
"""
from __future__ import annotations

import hashlib
import json
import math
import struct
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

from pkfx_parser import (
    DATA_TYPES,
    FIXED_LEN,
    OP_TYPEDIM,
    SUBOP_70,
    SUBOP_77,
    SUBOP_78,
    SUBOP_79,
    decode_bytecode,
    decode_swizzle,
    parse_file,
    parse_vm_blob,
)

PVFX_MAGIC = b"PVFX"
PVFX_VERSION = 1

# Renderer material normalization (canonical Title_Snake_Case)
KNOWN_MATERIALS = (
    "Diablo_Uber_Ribbon",
    "Diablo_Uber_Mesh",
    "Diablo_Uber",
    "Diablo_Smoke",
    "Diablo_Liquid_Ribbon",
    "Diablo_Liquid_Mesh",
    "Diablo_Liquid",
    "Diablo_Default_Mesh",
    "Diablo_Standard_Mesh",
    "Diablo_Stencil_Mesh",
    "Diablo_Decal",
    "Diablo_Light",
    "Diablo_Sound",
    "Default_Billboard",
    "Default_Ribbon",
    "Default_Mesh",
)

# Finite clamp matching INSTANT_INV_LIFE in pkfx-runtime.ts for 0-life emitter layers.
NON_FINITE_FLOAT_CLAMP = 1e20


def _sanitize_f32(val: float) -> float:
    f = float(val)
    if math.isnan(f):
        return 0.0
    if math.isinf(f):
        return NON_FINITE_FLOAT_CLAMP if f > 0.0 else -NON_FINITE_FLOAT_CLAMP
    return f

# Built-in texture paths that represent identity 1x1 white/black fallbacks
BUILTIN_WHITE_SUFFIX = "/default/white.texture"
BUILTIN_BLACK_SUFFIX = "/default/black.texture"


def normalize_material_name(raw: str | None) -> str:
    if not raw:
        return "Default_Billboard"
    low = raw.replace("\\", "/").lower()
    for name in KNOWN_MATERIALS:
        if low.endswith(f"/{name.lower()}.pkma") or low == f"{name.lower()}.pkma":
            return name
    stem = Path(low).stem
    for name in KNOWN_MATERIALS:
        if stem == name.lower():
            return name
    return stem or "Default_Billboard"


@dataclass
class BinaryBlobPool:
    """Content-addressed, 4-byte-aligned binary chunk builder."""

    data: bytearray = field(default_factory=bytearray)
    _index: dict[str, tuple[int, int]] = field(default_factory=dict)

    def add(self, raw: bytes) -> list[int]:
        if not raw:
            return [0, 0]
        digest = hashlib.sha256(raw).digest().hex()
        hit = self._index.get(digest)
        if hit is not None:
            return [hit[0], hit[1]]
        pad = (4 - (len(self.data) % 4)) % 4
        if pad:
            self.data.extend(b"\x00" * pad)
        offset = len(self.data)
        self.data.extend(raw)
        length = len(raw)
        self._index[digest] = (offset, length)
        return [offset, length]

    def add_f32_list(self, values: list[float]) -> list[int]:
        if not values:
            return [0, 0]
        raw = struct.pack(f"<{len(values)}f", *values)
        return self.add(raw)


def _trim_simd8_const_pool(raw_cp: bytes, cp_cnt: int) -> bytes:
    """Extract the first 16 bytes (4 x 32-bit lanes) from each 32-byte SIMD8 constant slot."""
    if cp_cnt == 0:
        return b""
    out = bytearray(cp_cnt * 16)
    for i in range(cp_cnt):
        src_off = i * 32
        dst_off = i * 16
        out[dst_off : dst_off + 16] = raw_cp[src_off : src_off + 16]
    return bytes(out)


def _validate_blob_bytecode(bc: bytes, expected_insns: int, label: str) -> None:
    ops = decode_bytecode(bc)
    if len(ops) != expected_insns:
        raise ValueError(f"{label}: insn_count mismatch ({len(ops)} != {expected_insns})")
    for op, r in ops:
        if op == 0x6E:
            dst_typ = r[7]
            dim = OP_TYPEDIM.get(dst_typ)
            if dim is None:
                raise ValueError(f"{label}: unsupported swizzle dst type 0x{dst_typ:02x}")
            decode_swizzle(r[1], r[2], r[3], dim)
        elif op == 0x70 and r[1] not in SUBOP_70:
            raise ValueError(f"{label}: unknown 0x70 subop 0x{r[1]:02x}")
        elif op == 0x77 and r[1] not in SUBOP_77:
            raise ValueError(f"{label}: unknown 0x77 subop 0x{r[1]:02x}")
        elif op == 0x78 and r[1] not in SUBOP_78:
            raise ValueError(f"{label}: unknown 0x78 subop 0x{r[1]:02x}")
        elif op == 0x79 and r[1] not in SUBOP_79:
            raise ValueError(f"{label}: unknown 0x79 subop 0x{r[1]:02x}")
        elif op not in FIXED_LEN and op not in (0x6D, 0x7B):
            raise ValueError(f"{label}: unknown opcode 0x{op:02x}")


def _decode_raw16_field_const(raw16: bytes, dtype: int) -> list[Any]:
    if dtype == 1:  # bool (SIMD mask -1 or 0)
        return [struct.unpack_from("<i", raw16, 0)[0]]
    if dtype == 5:  # u8
        return [raw16[0]]
    if dtype in (25, 26, 27, 28):  # int1..4
        n = dtype - 24
        return list(struct.unpack_from(f"<{n}i", raw16, 0))
    if dtype in (31, 32, 33, 34):  # float1..4
        n = dtype - 30
        return [_sanitize_f32(x) for x in struct.unpack_from(f"<{n}f", raw16, 0)]
    if dtype == 36:  # orientation quat xyzw
        return [_sanitize_f32(x) for x in struct.unpack_from("<4f", raw16, 0)]
    return list(struct.unpack_from("<4i", raw16, 0))


def _compile_event(objs: list[tuple[str, dict[int, Any]]], ev_ref: int) -> dict[str, Any]:
    ef = objs[ev_ref - 1][1]
    payloads: list[dict[str, Any]] = []
    for pr in ef.get(2, []):
        pf = objs[pr - 1][1]
        payloads.append({
            "name": pf.get(0) or "",
            "type": int(pf.get(1, 0)),
            "byteSize": int(pf.get(2, 0)),
            "fieldSlot": int(pf.get(5, 0)),
        })
    return {
        "name": ef.get(0) or "",
        "flags": int(ef.get(1, 0)),
        "payloads": payloads,
    }


def _compile_sampler(
    objs: list[tuple[str, dict[int, Any]]],
    sr: int,
    pool: BinaryBlobPool,
) -> dict[str, Any]:
    sf = objs[sr - 1][1]
    stype = int(sf.get(3, 0))
    name = sf.get(0) or ""
    dref = int(sf.get(1, 0))
    out: dict[str, Any] = {"name": name, "type": stype}
    if dref <= 0:
        return out
    df = objs[dref - 1][1]
    if stype == 3:  # Curve
        dim = int(df.get(0x0A, 1))
        interp = int(df.get(0x0B, 0))
        wrap = int(df.get(0x0E, 0))
        times = [float(x) for x in df.get(0x11, [])]
        values = [float(x) for x in df.get(0x12, [])]
        tangents = [float(x) for x in df.get(0x13, [])]
        out["dim"] = dim
        out["interp"] = interp
        out["wrap"] = wrap
        out["count"] = len(times)
        out["timesRef"] = pool.add_f32_list(times)
        out["valuesRef"] = pool.add_f32_list(values)
        if tangents:
            out["tangentsRef"] = pool.add_f32_list(tangents)
    elif stype == 4:  # EventStream
        out["eventTimes"] = [_sanitize_f32(x) for x in df.get(0x0B, [])]
    elif stype == 5:  # Shape
        out["shapeType"] = int(df.get(0x0A, 0))
        out["sampleMode"] = int(df.get(0x0B, 1))
        out["radius"] = _sanitize_f32(df.get(0x0D, 1.0))
        out["innerRadius"] = _sanitize_f32(df.get(0x0E, 0.0))
        out["height"] = _sanitize_f32(df.get(0x10, 0.0))
        if 0x0C in df:
            out["dimensions"] = [_sanitize_f32(x) for x in df[0x0C]]
        if 0x12 in df:
            out["scale"] = [_sanitize_f32(x) for x in df[0x12]]
        if 0x1D in df:
            out["position"] = [_sanitize_f32(x) for x in df[0x1D]]
        if 0x1E in df:
            out["rotation"] = [_sanitize_f32(x) for x in df[0x1E]]
    elif stype == 9:  # Turbulence
        out["intensity"] = _sanitize_f32(df.get(0x0A, 1.0))
        out["scale"] = _sanitize_f32(df.get(0x0B, 1.0))
        out["frequency"] = _sanitize_f32(df.get(0x13, 1.0))
        out["octaves"] = int(df.get(0x14, 1))
        out["roughness"] = _sanitize_f32(df.get(0x15, 0.5))
        out["gain"] = _sanitize_f32(df.get(0x16, 0.5))
        out["flags"] = int(df.get(0x17, 0))
        out["axisScale"] = [
            _sanitize_f32(df.get(0x18, 1.0)),
            _sanitize_f32(df.get(0x19, 1.0)),
            _sanitize_f32(df.get(0x1A, 1.0)),
        ]
        out["animSpeed"] = _sanitize_f32(df.get(0x1B, 0.0))
        out["seed"] = int(df.get(0x1D, 0))
    return out


def _compile_blob(
    bf: dict[int, Any],
    pool: BinaryBlobPool,
    label: str,
) -> dict[str, Any]:
    target = bf.get(0, "")
    if target != "CPU/CPU_VM":
        raise ValueError(f"{label}: unsupported VM target {target!r}")
    vm = parse_vm_blob(bf[2])
    bc = vm["bytecode"]
    _validate_blob_bytecode(bc, vm["insn_count"], label)
    cp_trimmed = _trim_simd8_const_pool(vm["const_pool"], vm["cp_cnt"])
    names = [nm if nm is not None else "" for nm in bf.get(5, [])]
    meta_flat = bf.get(4, [])
    # Pack [type, rate, scope, access] per stream (drop reserved0)
    stream_types: list[int] = []
    stream_rates: list[int] = []
    stream_scopes: list[int] = []
    stream_access: list[int] = []
    for i in range(len(names)):
        base = i * 5
        stream_types.append(int(meta_flat[base + 1]) if base + 1 < len(meta_flat) else 0)
        stream_rates.append(int(meta_flat[base + 2]) if base + 2 < len(meta_flat) else 0)
        stream_scopes.append(int(meta_flat[base + 3]) if base + 3 < len(meta_flat) else 0)
        stream_access.append(int(meta_flat[base + 4]) if base + 4 < len(meta_flat) else 0)

    return {
        "stage": int(bf.get(1, 0)),
        "insnCount": int(vm["insn_count"]),
        "regConst": int(vm["reg_const"]),
        "regInst": int(vm["reg_inst"]),
        "regSimd": int(vm["reg_simd"]),
        "cpCount": int(vm["cp_cnt"]),
        "bcRef": pool.add(bc),
        "cpRef": pool.add(cp_trimmed),
        "streamNames": names,
        "streamTypes": stream_types,
        "streamRates": stream_rates,
        "streamScopes": stream_scopes,
        "streamAccess": stream_access,
        "intrinsics": [s or "" for s in bf.get(6, [])],
    }


def _decode_prop_bool(raw16: bytes | None) -> bool:
    if raw16 is None:
        return False
    return any(b != 0 for b in raw16[:4])


def _compile_renderer(
    objs: list[tuple[str, dict[int, Any]]],
    rr: int,
    register_texture: Callable[[str, str, tuple[int, int] | None, bool], str | None],
    register_mesh: Callable[[str], str | None],
    resolve_mesh_materials: Callable[[str], tuple[str | None, str | None]] | None = None,
) -> dict[str, Any]:
    rf = objs[rr - 1][1]
    rtype = int(rf.get(0, 0))
    mat = normalize_material_name(rf.get(4))

    raw_props: dict[str, tuple[int, bytes | None, str | None]] = {}
    for pr in rf.get(2, []):
        pf = objs[pr - 1][1]
        pn = pf.get(0)
        if pn:
            raw_props[pn] = (int(pf.get(1, 0)), pf.get(2), pf.get(3))

    def get_bool(name: str, default: bool = False) -> bool:
        hit = raw_props.get(name)
        if hit is None:
            return default
        return _decode_prop_bool(hit[1])

    def get_i32(name: str, default: int = 0) -> int:
        hit = raw_props.get(name)
        if hit is None or hit[1] is None:
            return default
        return int(struct.unpack_from("<i", hit[1], 0)[0])

    def get_i32x2(name: str, default: tuple[int, int] = (1, 1)) -> tuple[int, int]:
        hit = raw_props.get(name)
        if hit is None or hit[1] is None:
            return default
        a, b = struct.unpack_from("<2i", hit[1], 0)
        return (int(a), int(b))

    def get_f32(name: str, default: float = 0.0) -> float:
        hit = raw_props.get(name)
        if hit is None or hit[1] is None:
            return default
        return _sanitize_f32(struct.unpack_from("<f", hit[1], 0)[0])

    def get_str(name: str) -> str | None:
        hit = raw_props.get(name)
        if hit is None:
            return None
        return hit[2]

    atlas_enabled = get_bool("Atlas")
    sub_div = get_i32x2("Atlas.SubDiv", (1, 1)) if atlas_enabled else (1, 1)
    if sub_div[0] < 1 or sub_div[1] < 1:
        sub_div = (1, 1)
    atlas_alpha_only = get_bool("AlphaMask.AtlasAlphaOnly")

    def resolve_tex(prop_name: str, role: str, sd: tuple[int, int] | None = None, clamp: bool = False) -> str | None:
        raw_path = get_str(prop_name)
        if not raw_path:
            return None
        low = raw_path.replace("\\", "/").lower()
        if low.endswith(BUILTIN_WHITE_SUFFIX):
            return "__white__"
        if low.endswith(BUILTIN_BLACK_SUFFIX):
            return "__black__"
        return register_texture(raw_path, role, sd, clamp)

    def is_clamp(sample_prop: str, default_clamp: bool = False) -> bool:
        hit = raw_props.get(sample_prop)
        if hit is None:
            return default_clamp
        # PopcornFX omits zero-valued property bytes (hit[1] is None => 0 = Clamp; 1 = Wrap/Repeat).
        if hit[1] is None:
            return True
        return int(struct.unpack_from("<i", hit[1], 0)[0]) == 0

    fresnel_toggle_present = "Fresnel" in raw_props or "Fresnel.Enabled" in raw_props
    has_fresnel = get_bool("Fresnel") or get_bool("Fresnel.Enabled")
    if not fresnel_toggle_present and rtype == 2:
        has_fresnel = bool(
            get_str("Fresnel.Gradient")
            or get_bool("Fresnel.ApplyToColor")
            or get_bool("Fresnel.ApplyToAlpha")
        )

    props: dict[str, Any] = {
        "billboardingMode": get_i32("General.BillboardingMode", 0),
        "enableSize2D": get_bool("General.EnableSize2D"),
        "transparentType": get_i32("Transparent.Type", get_i32("Transparency.Type", 0)),
        "multiplicative": get_bool("Multiplicative"),
        "opaque": get_bool("Opaque"),
        "opaqueMaskThreshold": get_f32("Opaque.MaskThreshold", 0.5),
        "backfaceCulling": get_bool("BackfaceCulling"),
        "cameraSortOffset": get_f32("Transparent.CameraSortOffset", 0.0),
        "globalSortOverride": get_i32("Transparent.GlobalSortOverride", 0),
        "physicalExposure": get_bool("Exposure.PhysicalExposure"),
        "softParticles": get_bool("SoftParticles"),
        "softnessDistance": max(0.01, get_f32("SoftParticles.SoftnessDistance", 1.0)),
        "atlas": atlas_enabled,
        "atlasSubDiv": [sub_div[0], sub_div[1]],
        "atlasBlending": get_i32("Atlas.Blending", 0),
        "atlasAlphaOnly": atlas_alpha_only,
        "flipU": get_bool("TextureUVs.FlipU"),
        "flipV": get_bool("TextureUVs.FlipV"),
        "rotateTex": get_bool("TextureUVs.RotateTexture"),
        "flipUVs": get_bool("FlipUVs"),
        "enableRendering": False if mat == "Diablo_Stencil_Mesh" else get_bool("EnableRendering", True),
        # Uber / Smoke / Liquid blend stages
        "baseInvert": False,
        "hasBlend": get_bool("Blend"),
        "blendOp": get_i32("Blend.BlendOp", 0),
        "baseClamp": is_clamp("Blend.BaseSample", False),
        "blendClamp": is_clamp("Blend.BlendSample", False),
        "hasBlendMask": get_bool("BlendMask"),
        "blendMaskOp": get_i32("BlendMask.MaskOp", 0),
        "blendMaskInvert": get_bool("BlendMask.Invert"),
        "blendMaskClamp": is_clamp("BlendMask.Sample", False),
        "hasAlphaMask": get_bool("AlphaMask"),
        "alphaMaskOp": get_i32("AlphaMask.MaskOp", 0),
        "alphaMaskInvert": get_bool("AlphaMask.Invert"),
        "alphaOnly": get_bool("AlphaMask.AlphaOnly"),
        "alphaMaskClamp": is_clamp("AlphaMask.Sample", True),
        "hasUvDistortion": get_bool("UVDistortion"),
        "hasAlphaRemap": get_bool("AlphaRemap"),
        "alphaRemapDissolve": get_bool("AlphaRemap.Dissolve"),
        "alphaRemapClamp": is_clamp("AlphaRemap.Sample", True),
        "hasGradientRemap": get_bool("GradientRemap"),
        "gradientClamp": is_clamp("GradientRemap.Sample", True),
        "hasFresnel": has_fresnel,
        "fresnelBlendOp": get_i32("Fresnel.BlendOp", 0),
        "fresnelApplyColor": get_bool("Fresnel.ApplyToColor"),
        "fresnelApplyAlpha": get_bool("Fresnel.ApplyToAlpha"),
        "fresnelDoubleSided": get_bool("Fresnel.DoubleSided"),
        "hasVertexDisplacement": get_bool("VertexDisplacement"),
        "dispClamp": is_clamp("VertexDisplacement.Sample", False),
        "hasCustomTextureU": get_bool("CustomTextureU"),
        "hasMonsterFade": get_bool("MonsterFade"),
        "attenuationSteepness": get_f32("LightAttenuation.AttenuationSteepness", 0.3),
    }

    # Resolve texture references strictly for active slots
    base_sd = sub_div if (atlas_enabled and not atlas_alpha_only) else None
    alpha_sd = sub_div if atlas_enabled else None

    if mat.startswith("Diablo_Uber") or mat == "Diablo_Smoke":
        t_base = resolve_tex("Blend.TextureBase", "linear", base_sd, props["baseClamp"])
        if t_base:
            props["baseTex"] = t_base
        if props["hasBlend"]:
            t_blend = resolve_tex("Blend.TextureBlend", "linear", None, props["blendClamp"])
            if t_blend:
                props["blendTex"] = t_blend
        if props["hasBlendMask"]:
            t_bm = resolve_tex("BlendMask.Mask", "linear", None, props["blendMaskClamp"])
            if t_bm:
                props["blendMaskTex"] = t_bm
        if props["hasAlphaMask"] or get_str("AlphaMask.Mask"):
            t_am = resolve_tex("AlphaMask.Mask", "linear", alpha_sd, props["alphaMaskClamp"])
            if t_am:
                props["alphaMaskTex"] = t_am
        if props["hasUvDistortion"]:
            t_bd = resolve_tex("UVDistortion.BlendDistort", "linear", None, False)
            t_md = resolve_tex("UVDistortion.MaskDistort", "linear", None, False)
            if t_bd:
                props["blendDistortTex"] = t_bd
            if t_md:
                props["maskDistortTex"] = t_md
        if props["hasAlphaRemap"]:
            t_ar = resolve_tex("AlphaRemap.AlphaMap", "linear", None, props["alphaRemapClamp"])
            if t_ar:
                props["alphaRemapTex"] = t_ar
        if props["hasGradientRemap"]:
            t_gr = resolve_tex("GradientRemap.GradientMap", "gradient", None, True)
            if t_gr:
                props["gradientRemapTex"] = t_gr
        if props["hasVertexDisplacement"]:
            t_dp = resolve_tex("VertexDisplacement.DisplacementMap", "linear", None, props["dispClamp"])
            if t_dp:
                props["dispTex"] = t_dp
    elif mat.startswith("Diablo_Liquid"):
        t_base = resolve_tex("Liquid.LiquidBase", "linear", base_sd, props["baseClamp"])
        if t_base:
            props["baseTex"] = t_base
        props["baseInvert"] = get_bool("Liquid.LiquidBaseInvert")
        props["alphaMaskOp"] = get_i32("Liquid.LiquidBaseOp", 0)
        t_mask = resolve_tex("Liquid.LiquidMask", "linear", alpha_sd, props["alphaMaskClamp"])
        if t_mask:
            props["alphaMaskTex"] = t_mask
            props["hasAlphaMask"] = True
        t_cm = resolve_tex("LiquidColorMap.ColorMap", "linear", None, props["blendClamp"])
        if t_cm and t_cm != "__white__":
            props["blendTex"] = t_cm
            props["hasBlend"] = True
            props["blendOp"] = get_i32("LiquidColorMap.ColorMapOp", 0)
        if props["hasUvDistortion"]:
            t_bd = resolve_tex("UVDistortion.BlendDistort", "linear", None, False)
            t_md = resolve_tex("UVDistortion.MaskDistort", "linear", None, False)
            if t_bd:
                props["blendDistortTex"] = t_bd
            if t_md:
                props["maskDistortTex"] = t_md
        if props["hasAlphaRemap"]:
            t_ar = resolve_tex("AlphaRemap.AlphaMap", "linear", None, props["alphaRemapClamp"])
            if t_ar:
                props["alphaRemapTex"] = t_ar
        if props["hasGradientRemap"]:
            t_gr = resolve_tex("GradientRemap.GradientMap", "gradient", None, True)
            if t_gr:
                props["gradientRemapTex"] = t_gr
        if props["hasVertexDisplacement"]:
            t_dp = resolve_tex("VertexDisplacement.DisplacementMap", "linear", None, props["dispClamp"])
            if t_dp:
                props["dispTex"] = t_dp
    elif mat in ("Default_Billboard", "Default_Ribbon", "Default_Mesh", "Diablo_Default_Mesh", "Diablo_Standard_Mesh"):
        t_diff = resolve_tex("Diffuse.DiffuseMap", "srgb", base_sd, False)
        if t_diff:
            props["diffuseTex"] = t_diff
    elif mat == "Diablo_Decal":
        t_dd = resolve_tex("Decal.DiffuseMap", "srgb", None, True)
        if t_dd:
            props["diffuseTex"] = t_dd
        t_de = resolve_tex("Decal.EmissiveMap", "srgb", None, True)
        if t_de:
            props["emissiveTex"] = t_de

    # Fresnel rim gradient applies across Uber, Liquid, and Default/Standard mesh materials
    if props["hasFresnel"]:
        t_fr = resolve_tex("Fresnel.Gradient", "gradient", None, True)
        if t_fr:
            props["fresnelTex"] = t_fr

    if rtype == 2:  # Mesh
        mesh_raw = get_str("General.Mesh")
        if mesh_raw:
            mk = register_mesh(mesh_raw)
            if mk:
                props["meshKey"] = mk
            if (
                resolve_mesh_materials is not None
                and mat in ("Diablo_Standard_Mesh", "Diablo_Default_Mesh", "Default_Mesh")
                and (
                    props.get("diffuseTex") in (None, "__white__")
                    or props.get("emissiveTex") in (None, "__white__")
                )
            ):
                albedo_rel, emissive_rel = resolve_mesh_materials(mesh_raw)
                if albedo_rel and props.get("diffuseTex") in (None, "__white__"):
                    t_alb = register_texture(albedo_rel, "srgb", None, False)
                    if t_alb:
                        props["diffuseTex"] = t_alb
                if emissive_rel and props.get("emissiveTex") in (None, "__white__"):
                    t_emi = register_texture(emissive_rel, "srgb", None, False)
                    if t_emi:
                        props["emissiveTex"] = t_emi

    inputs: list[dict[str, Any]] = []
    for ir in rf.get(1, []):
        inf = objs[ir - 1][1]
        sid = int(inf.get(0, 0))
        entry: dict[str, Any] = {
            "semantic": sid,
            "fieldIdx": int(inf.get(1, 0)),
        }
        if sid >= 100:
            entry["name"] = inf.get(2) or ""
            entry["type"] = int(inf.get(3, 0))
        inputs.append(entry)

    # Omit default values so compiled .pvfx JSON stays compact (pkfx-loader.ts restores exact defaults)
    _PROP_DEFAULTS: dict[str, Any] = {
        "billboardingMode": 0,
        "enableSize2D": False,
        "transparentType": 0,
        "multiplicative": False,
        "opaque": False,
        "opaqueMaskThreshold": 0.5,
        "backfaceCulling": False,
        "cameraSortOffset": 0.0,
        "globalSortOverride": 0,
        "physicalExposure": False,
        "softParticles": False,
        "softnessDistance": 1.0,
        "atlas": False,
        "atlasSubDiv": [1, 1],
        "atlasBlending": 0,
        "atlasAlphaOnly": False,
        "flipU": False,
        "flipV": False,
        "rotateTex": False,
        "flipUVs": False,
        "enableRendering": True,
        "baseInvert": False,
        "hasBlend": False,
        "blendOp": 0,
        "baseClamp": False,
        "blendClamp": False,
        "hasBlendMask": False,
        "blendMaskOp": 0,
        "blendMaskInvert": False,
        "blendMaskClamp": False,
        "hasAlphaMask": False,
        "alphaMaskOp": 0,
        "alphaMaskInvert": False,
        "alphaOnly": False,
        "alphaMaskClamp": True,
        "hasUvDistortion": False,
        "hasAlphaRemap": False,
        "alphaRemapDissolve": False,
        "alphaRemapClamp": True,
        "hasGradientRemap": False,
        "gradientClamp": True,
        "hasFresnel": False,
        "fresnelBlendOp": 0,
        "fresnelApplyColor": False,
        "fresnelApplyAlpha": False,
        "fresnelDoubleSided": False,
        "hasVertexDisplacement": False,
        "dispClamp": False,
        "hasCustomTextureU": False,
        "hasMonsterFade": False,
        "attenuationSteepness": 0.3,
    }
    compact_props = {k: v for k, v in props.items() if k not in _PROP_DEFAULTS or v != _PROP_DEFAULTS[k]}

    return {
        "type": rtype,
        "material": mat,
        "inputs": inputs,
        "props": compact_props,
    }


def compile_particles_effect(
    effect_id: str,
    particles_path: Path,
    pool: BinaryBlobPool,
    register_texture: Callable[[str, str, tuple[int, int] | None, bool], str | None],
    register_mesh: Callable[[str], str | None],
    resolve_mesh_materials: Callable[[str], tuple[str | None, str | None]] | None = None,
) -> dict[str, Any]:
    objs, _strings, errs = parse_file(str(particles_path))
    if errs:
        raise ValueError(f"Failed parsing {particles_path}: {errs[:3]}")
    eff_cls, eff = objs[0]
    if eff_cls != "CParticleEffect":
        raise ValueError(f"{particles_path}: root object is {eff_cls}, expected CParticleEffect")

    attributes: list[dict[str, Any]] = []
    alist_ref = int(eff.get(3, 0))
    if alist_ref > 0:
        alist = objs[alist_ref - 1][1]
        for ar in alist.get(0, []):
            af = objs[ar - 1][1]
            dt = int(af.get(1, 31))
            dv = (
                [_sanitize_f32(x) for x in af.get(0x0E, (0.0, 0.0, 0.0, 0.0))]
                if dt in (31, 32, 33, 34, 36)
                else [int(x) for x in af.get(0x15, (0, 0, 0, 0))]
            )
            attributes.append({
                "name": af.get(0) or "",
                "type": dt,
                "default": dv,
            })

    pc_graph = None
    for gr in eff.get(1, []):
        gf = objs[gr - 1][1]
        if gf.get(0) == "PC":
            pc_graph = gf
            break
    if pc_graph is None:
        raise ValueError(f"{particles_path}: missing PC layer graph")

    entry_slots: list[dict[str, Any]] = []
    for er in pc_graph.get(2, []):
        ef = objs[er - 1][1]
        entry_slots.append({
            "name": ef.get(0) or "",
            "eventSlotIdx": int(ef.get(1, 0)),
        })

    event_slots: list[dict[str, Any]] = []
    for er in pc_graph.get(4, []):
        ef = objs[er - 1][1]
        event_slots.append({
            "name": ef.get(0) or "",
            "emitterLayerIdx": int(ef.get(1, 0)),
            "receiverLayerIndices": [int(x) for x in ef.get(2, [])],
        })

    layers: list[dict[str, Any]] = []
    for li, lsr in enumerate(pc_graph.get(3, [])):
        ls = objs[lsr - 1][1]
        ly_ref = int(ls[0])
        ly = objs[ly_ref - 1][1]
        cp_v4 = ly.get(0, [])

        fields: list[dict[str, Any]] = []
        for fr in ly.get(2, []):
            ff = objs[fr - 1][1]
            fid = int(ff[0]) & 0x7FFFFFFF
            dt = int(ff.get(1, 31))
            flags = int(ff.get(3, 0))
            ci = int(ff.get(4, 0)) if (flags & 0x04) else -1
            f_entry: dict[str, Any] = {
                "id": fid,
                "type": dt,
                "flags": flags,
            }
            if (flags & 0x04) and 0 <= 2 * ci < len(cp_v4):
                f_entry["const"] = _decode_raw16_field_const(cp_v4[2 * ci], dt)
            fields.append(f_entry)

        attribs: list[dict[str, Any]] = []
        for ar in ly.get(3, []):
            af = objs[ar - 1][1]
            dt = int(af.get(2, 31))
            dv = (
                [_sanitize_f32(x) for x in af.get(0x0A, (0.0, 0.0, 0.0, 0.0))]
                if dt in (31, 32, 33, 34, 36)
                else [int(x) for x in af.get(0x07, (0, 0, 0, 0))]
            )
            attribs.append({"name": af.get(0) or "", "type": dt, "default": dv})

        out_events = [_compile_event(objs, er) for er in ly.get(5, [])]
        in_event = _compile_event(objs, ly[0x0B]) if ly.get(0x0B) else None
        samplers = [_compile_sampler(objs, sr, pool) for sr in ly.get(7, [])]
        renderers = [
            _compile_renderer(objs, rr, register_texture, register_mesh, resolve_mesh_materials)
            for rr in ly.get(8, [])
        ]

        blobs_by_stage: dict[int, dict[int, Any]] = {}
        for br in ly.get(9, []):
            bf = objs[br - 1][1]
            blobs_by_stage[int(bf.get(1, 0))] = bf

        layer_label = f"{effect_id}:L{li}"
        spawn_blob = (
            _compile_blob(blobs_by_stage[0], pool, f"{layer_label}:s0")
            if 0 in blobs_by_stage
            else None
        )
        evolve_stage = 5 if 5 in blobs_by_stage else (4 if 4 in blobs_by_stage else None)
        evolve_blob = (
            _compile_blob(blobs_by_stage[evolve_stage], pool, f"{layer_label}:s{evolve_stage}")
            if evolve_stage is not None
            else None
        )

        layers.append({
            "name": ly.get(0x14) or f"L{li}",
            "inEvents": [int(x) for x in ls.get(1, [])],
            "outEvents": [int(x) for x in ls.get(2, [])],
            "stageMask": int(ly.get(0x10, 0)),
            "isRibbon": int(ly.get(0x15, 0)) == 1,
            "isVisible": int(ly.get(0x19, 1)) != 0,
            "fields": fields,
            "attribs": attribs,
            "inEvent": in_event,
            "outEventDefs": out_events,
            "samplers": samplers,
            "renderers": renderers,
            "spawn": spawn_blob,
            "evolve": evolve_blob,
        })

    # Some D2R .particles (e.g. vfx_ground_fire_small_firestorm, queen_death_puddle,
    # fx_tentacle_waterdrips) omit an EventStream Root layer and serialize
    # event_slots[0] with empty receiver_layer_indices while top-level active layers
    # carry empty in_event_indices. Wire those root layers to the implicit start slot
    # ONLY when no start slot has any receivers (leaving 0-layer dummy effects empty
    # and leaving artist-disconnected WIP layers alongside a connected Root untouched).
    start_slot_indices = [
        es["eventSlotIdx"]
        for es in entry_slots
        if 0 <= es["eventSlotIdx"] < len(event_slots)
        and event_slots[es["eventSlotIdx"]]["emitterLayerIdx"] == -1
    ]
    if not start_slot_indices and event_slots and event_slots[0]["emitterLayerIdx"] == -1:
        start_slot_indices = [0]
    if (
        layers
        and start_slot_indices
        and all(not event_slots[si]["receiverLayerIndices"] for si in start_slot_indices)
    ):
        root_layer_indices = [li for li, ly in enumerate(layers) if not ly["inEvents"]]
        if root_layer_indices:
            target_slot = start_slot_indices[0]
            event_slots[target_slot]["receiverLayerIndices"] = root_layer_indices
            for li in root_layer_indices:
                layers[li]["inEvents"] = [target_slot]

    return {
        "id": effect_id,
        "attributes": attributes,
        "entrySlots": entry_slots,
        "eventSlots": event_slots,
        "layers": layers,
    }


def write_pvfx_pack(out_path: Path, group: str, effects: list[dict[str, Any]], pool: BinaryBlobPool) -> int:
    meta = {
        "schema": 1,
        "group": group,
        "effects": effects,
    }
    json_bytes = json.dumps(meta, separators=(",", ":"), allow_nan=False).encode("utf-8")
    pad = (4 - ((16 + len(json_bytes)) % 4)) % 4
    bin_bytes = bytes(pool.data)
    header = struct.pack("<4sHHII", PVFX_MAGIC, PVFX_VERSION, 0, len(json_bytes), len(bin_bytes))
    out_path.parent.mkdir(parents=True, exist_ok=True)
    payload = header + json_bytes + (b"\x00" * pad) + bin_bytes
    out_path.write_bytes(payload)
    return len(payload)


def read_pvfx_pack(raw: bytes) -> tuple[dict[str, Any], bytes]:
    if len(raw) < 16:
        raise ValueError("Truncated .pvfx header")
    magic, ver, flags, json_len, bin_len = struct.unpack_from("<4sHHII", raw, 0)
    if magic != PVFX_MAGIC:
        raise ValueError(f"Bad .pvfx magic {magic!r}")
    if ver != PVFX_VERSION:
        raise ValueError(f"Unsupported .pvfx version {ver}")
    _ = flags
    json_start = 16
    json_end = json_start + json_len
    pad = (4 - (json_end % 4)) % 4
    bin_start = json_end + pad
    if bin_start + bin_len != len(raw):
        raise ValueError(f".pvfx size mismatch: expected {bin_start + bin_len}, got {len(raw)}")
    meta = json.loads(raw[json_start:json_end].decode("utf-8"))
    return meta, raw[bin_start : bin_start + bin_len]
