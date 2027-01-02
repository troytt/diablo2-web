#!/usr/bin/env python3
"""Unit tests for the PopcornFX v2.9.5.1 parser, `.pvfx` compiler, and VFX baker pipeline."""
from __future__ import annotations

import json
import math
import os
import struct
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any
from unittest.mock import patch

import numpy as np
from PIL import Image

_THIS_DIR = Path(__file__).resolve().parent
if str(_THIS_DIR) not in sys.path:
    sys.path.insert(0, str(_THIS_DIR))

from bake_d2r_vfx import (  # noqa: E402
    _bake_vfx_texture,
    _merge_sibling_pack_textures,
    _sync_upgraded_sibling_manifests,
    extract_gr2_embedded_textures,
    merge_texture_request,
)
from d2r_texture import DecodedD2rTexture  # noqa: E402
from d2r_source import D2rDataSource  # noqa: E402
from pkfx_compiler import (  # noqa: E402
    NON_FINITE_FLOAT_CLAMP,
    BinaryBlobPool,
    _compile_renderer,
    _compile_sampler,
    _decode_raw16_field_const,
    _validate_blob_bytecode,
    compile_particles_effect,
    normalize_material_name,
    read_pvfx_pack,
    write_pvfx_pack,
)
from pkfx_parser import (  # noqa: E402
    SCHEMA,
    SUBOP_77,
    decode_bytecode,
    decode_swizzle,
    parse_file,
    read_uleb128,
    read_val,
)


def _pack_prop_obj(name: str, ptype: int, raw16: bytes | None = None, s: str | None = None) -> tuple[str, dict[int, Any]]:
    fields: dict[int, Any] = {0: name, 1: ptype}
    if raw16 is not None:
        fields[2] = raw16
    if s is not None:
        fields[3] = s
    return ("CLayerCompileCacheRendererProperty", fields)


def _bool_raw16(flag: bool) -> bytes:
    return struct.pack("<4I", 0xFFFFFFFF, 0xFFFFFFFF, 0xFFFFFFFF, 0xFFFFFFFF) if flag else b"\x00" * 16


def _i32_raw16(val: int) -> bytes:
    return struct.pack("<4i", val, val, val, val)


class TestPkfxPipeline(unittest.TestCase):
    def test_uleb128(self) -> None:
        self.assertEqual(read_uleb128(b"\x00", 0), (0, 1))
        self.assertEqual(read_uleb128(b"\x7f", 0), (127, 1))
        self.assertEqual(read_uleb128(b"\x80\x01", 0), (128, 2))
        self.assertEqual(read_uleb128(b"\xe5\x8e\x26", 0), (624485, 3))

    def test_f32x3_wire_type_and_extended_schema_fids(self) -> None:
        raw = struct.pack("<3f", 1.5, -2.25, 3.75)
        val, next_pos = read_val(raw, 0, "f32x3", [])
        self.assertEqual(next_pos, 12)
        self.assertEqual(val, (1.5, -2.25, 3.75))

        self.assertIn("CParticleNodePinOut", SCHEMA)
        self.assertIn("CParticleNodeSamplerData_Text", SCHEMA)
        self.assertEqual(SCHEMA["CParticleNodePinIn"][0x09], ("flags_09", "u32"))
        self.assertEqual(SCHEMA["CParticleNodeSamplerData_Shape"][0x0C], ("dimensions", "f32x3"))
        self.assertEqual(SCHEMA["CParticleNodeSamplerData_Shape"][0x12], ("scale", "f32x3"))
        self.assertEqual(SCHEMA["CParticleNodeSamplerData_Shape"][0x1B], ("flag_1b", "bool"))
        self.assertEqual(SCHEMA["CParticleNodeSamplerData_Shape"][0x1C], ("flag_1c", "bool"))
        self.assertEqual(SCHEMA["CParticleNodeSamplerData_Shape"][0x1D], ("position", "f32x3"))
        self.assertEqual(SCHEMA["CParticleNodeSamplerData_Shape"][0x1E], ("rotation", "f32x3"))
        self.assertEqual(SCHEMA["CParticleNodeSamplerData_Turbulence"][0x00], ("description", "arr_locstr"))
        self.assertEqual(SCHEMA["CParticleAttributeDeclaration"][0x20], ("min_value_f4", "f32x4"))
        self.assertEqual(SCHEMA["CLayerCompileCacheAttrib"][0x08], ("min_f4", "f32x4"))
        self.assertEqual(SCHEMA["CParticleNodeSamplerData_Curve"][0x10], ("flag_10", "bool"))

    def test_swizzle_bijection(self) -> None:
        self.assertEqual(decode_swizzle(0x88, 0x88, 0xA5, 4), "xyz1")
        self.assertEqual(decode_swizzle(0x78, 0x88, 0x00, 3), "xyz")
        self.assertEqual(decode_swizzle(0x0C, 0x08, 0x00, 2), "xy")
        self.assertEqual(decode_swizzle(0x6E, 0x04, 0x32, 4), "0x0y")
        self.assertEqual(decode_swizzle(0x82, 0x20, 0x32, 4), "x00y")
        with self.assertRaises(ValueError):
            decode_swizzle(0x00, 0x88, 0xA5, 4)

    def test_bytecode_subop77_ceil_and_fast_sincos(self) -> None:
        self.assertEqual(SUBOP_77[0x14], "CEIL")
        self.assertEqual(SUBOP_77[0x26], "FAST_SINCOS")
        # ENTER 0; MATH_UNARY CEIL v0:f1, v1:f1; MATH_UNARY FAST_SINCOS v2:f2, v0:f1; RET
        dst_f1 = struct.pack("<HBB", 0, 0x60, 0x20)
        src_f1 = struct.pack("<HBB", 1, 0x60, 0x20)
        dst_f2 = struct.pack("<HBB", 2, 0x60, 0x21)
        bc = (
            b"\x7c\x00"
            + b"\x77\x14" + dst_f1 + src_f1
            + b"\x77\x26" + dst_f2 + dst_f1
            + b"\x7d"
        )
        ops = decode_bytecode(bc)
        self.assertEqual(len(ops), 4)
        _validate_blob_bytecode(bc, 4, "test_ceil_fast_sincos")

    def test_bytecode_rejects_unknown_opcode(self) -> None:
        with self.assertRaises(ValueError):
            decode_bytecode(b"\x7c\x00\x76\x7d")

    def test_material_normalization(self) -> None:
        cases = [
            ("vfx/materials/Diablo_Uber.pkma", "Diablo_Uber"),
            ("vfx/materials/Diablo_Uber_Mesh.pkma", "Diablo_Uber_Mesh"),
            ("vfx/materials/Diablo_Uber_Ribbon.pkma", "Diablo_Uber_Ribbon"),
            ("vfx/materials/diablo_smoke.pkma", "Diablo_Smoke"),
            ("vfx/materials/diablo_liquid.pkma", "Diablo_Liquid"),
            ("vfx/materials/diablo_liquid_ribbon.pkma", "Diablo_Liquid_Ribbon"),
            ("vfx/materials/diablo_liquid_mesh.pkma", "Diablo_Liquid_Mesh"),
            ("vfx/materials/diablo_stencil_mesh.pkma", "Diablo_Stencil_Mesh"),
            ("vfx/materials/default_ribbon.pkma", "Default_Ribbon"),
            ("vfx/materials/default_mesh.pkma", "Default_Mesh"),
            ("vfx/materials/diablo_standard_mesh.pkma", "Diablo_Standard_Mesh"),
            ("vfx/materials/diablo_default_mesh.pkma", "Diablo_Default_Mesh"),
            ("vfx/materials/Diablo_Light.pkma", "Diablo_Light"),
            ("vfx/materials/Diablo_Sound.pkma", "Diablo_Sound"),
            (None, "Default_Billboard"),
        ]
        for raw, expected in cases:
            self.assertEqual(normalize_material_name(raw), expected)

    def test_non_finite_const_sanitization(self) -> None:
        raw16 = struct.pack("<4f", float("inf"), float("-inf"), float("nan"), 2.5)
        vals = _decode_raw16_field_const(raw16, 34)
        self.assertEqual(vals, [NON_FINITE_FLOAT_CLAMP, -NON_FINITE_FLOAT_CLAMP, 0.0, 2.5])
        self.assertTrue(all(math.isfinite(v) for v in vals))

        # Ensure write_pvfx_pack(allow_nan=False) accepts sanitized constants
        pool = BinaryBlobPool()
        with tempfile.TemporaryDirectory() as td:
            out = Path(td) / "finite.pvfx"
            effects = [{"id": "e", "attributes": [], "entrySlots": [], "eventSlots": [], "layers": [{"fields": [{"const": vals}]}]}]
            write_pvfx_pack(out, "common", effects, pool)
            meta, _ = read_pvfx_pack(out.read_bytes())
            self.assertEqual(meta["effects"][0]["layers"][0]["fields"][0]["const"], vals)

    def test_shape_sampler_emits_extended_fields(self) -> None:
        objs: list[tuple[str, dict[int, Any]]] = [
            ("CLayerCompileCacheSampler", {0: "__shape", 1: 2, 3: 5}),
            (
                "CParticleNodeSamplerData_Shape",
                {
                    0x0A: 3,
                    0x0B: 1,
                    0x0C: (2.0, 4.0, 6.0),
                    0x0D: 1.5,
                    0x0E: 0.25,
                    0x10: 3.0,
                    0x12: (1.0, 2.0, 1.0),
                    0x1D: (0.5, 1.0, -0.5),
                    0x1E: (0.0, 45.0, 0.0),
                },
            ),
        ]
        pool = BinaryBlobPool()
        compiled = _compile_sampler(objs, 1, pool)
        self.assertEqual(compiled["dimensions"], [2.0, 4.0, 6.0])
        self.assertEqual(compiled["scale"], [1.0, 2.0, 1.0])
        self.assertEqual(compiled["position"], [0.5, 1.0, -0.5])
        self.assertEqual(compiled["rotation"], [0.0, 45.0, 0.0])

        # Omitted when absent
        objs_min: list[tuple[str, dict[int, Any]]] = [
            ("CLayerCompileCacheSampler", {0: "__shape", 1: 2, 3: 5}),
            ("CParticleNodeSamplerData_Shape", {0x0D: 1.0}),
        ]
        compiled_min = _compile_sampler(objs_min, 1, pool)
        for key in ("dimensions", "scale", "position", "rotation"):
            self.assertNotIn(key, compiled_min)

    def test_compiler_smoke_liquid_stencil_ribbon_and_gr2_albedo(self) -> None:
        reg_tex_calls: list[tuple[str, str]] = []

        def reg_tex(rel: str, role: str, _sd: tuple[int, int] | None, _clamp: bool) -> str:
            reg_tex_calls.append((rel, role))
            return f"tex:{Path(rel).stem.lower()}"

        def reg_mesh(rel: str) -> str:
            return f"mesh:{Path(rel).stem.lower()}"

        # 1. Diablo_Smoke uses Diablo_Uber branch
        objs_smoke: list[tuple[str, dict[int, Any]]] = [
            ("CLayerCompileCacheRenderer", {0: 0, 1: [], 2: [2, 3], 4: "vfx/materials/Diablo_Smoke.pkma"}),
            _pack_prop_obj("Blend.TextureBase", 12, s="data/hd/vfx/textures/smoke_base.texture"),
            _pack_prop_obj("AlphaMask.Mask", 12, s="data/hd/vfx/textures/smoke_mask.texture"),
        ]
        r_smoke = _compile_renderer(objs_smoke, 1, reg_tex, reg_mesh)
        self.assertEqual(r_smoke["material"], "Diablo_Smoke")
        self.assertEqual(r_smoke["props"]["baseTex"], "tex:smoke_base")
        self.assertEqual(r_smoke["props"]["alphaMaskTex"], "tex:smoke_mask")

        # 2. Diablo_Liquid with non-white ColorMap, BaseInvert, BaseOp, UVDistortion
        objs_liq: list[tuple[str, dict[int, Any]]] = [
            ("CLayerCompileCacheRenderer", {0: 0, 1: [], 2: [2, 3, 4, 5, 6, 7, 8, 9, 10], 4: "vfx/materials/Diablo_Liquid.pkma"}),
            _pack_prop_obj("Liquid.LiquidBase", 12, s="data/hd/vfx/textures/fluid/blood_base.texture"),
            _pack_prop_obj("Liquid.LiquidBaseInvert", 1, raw16=_bool_raw16(True)),
            _pack_prop_obj("Liquid.LiquidBaseOp", 3, raw16=_i32_raw16(2)),
            _pack_prop_obj("Liquid.LiquidMask", 12, s="data/hd/vfx/textures/fluid/blood_mask.texture"),
            _pack_prop_obj("LiquidColorMap.ColorMap", 12, s="data/hd/vfx/textures/fluid/blood_cm.texture"),
            _pack_prop_obj("LiquidColorMap.ColorMapOp", 3, raw16=_i32_raw16(1)),
            _pack_prop_obj("UVDistortion", 0, raw16=_bool_raw16(True)),
            _pack_prop_obj("UVDistortion.MaskDistort", 12, s="data/hd/vfx/textures/distortion/dist.texture"),
            _pack_prop_obj("Transparent.Type", 3, raw16=_i32_raw16(2)),
        ]
        r_liq = _compile_renderer(objs_liq, 1, reg_tex, reg_mesh)
        self.assertEqual(r_liq["material"], "Diablo_Liquid")
        self.assertEqual(r_liq["props"]["baseTex"], "tex:blood_base")
        self.assertTrue(r_liq["props"]["baseInvert"])
        self.assertEqual(r_liq["props"]["alphaMaskOp"], 2)
        self.assertEqual(r_liq["props"]["alphaMaskTex"], "tex:blood_mask")
        self.assertTrue(r_liq["props"]["hasAlphaMask"])
        self.assertEqual(r_liq["props"]["blendTex"], "tex:blood_cm")
        self.assertTrue(r_liq["props"]["hasBlend"])
        self.assertEqual(r_liq["props"]["blendOp"], 1)
        self.assertEqual(r_liq["props"]["maskDistortTex"], "tex:dist")
        self.assertEqual(r_liq["props"]["transparentType"], 2)

        # 2b. Diablo_Liquid with White.texture ColorMap omits blendTex & hasBlend
        objs_liq_white: list[tuple[str, dict[int, Any]]] = [
            ("CLayerCompileCacheRenderer", {0: 1, 1: [], 2: [2, 3], 4: "vfx/materials/Diablo_Liquid_Ribbon.pkma"}),
            _pack_prop_obj("Liquid.LiquidMask", 12, s="data/hd/vfx/textures/fluid/spray.texture"),
            _pack_prop_obj("LiquidColorMap.ColorMap", 12, s="data/hd/vfx/textures/default/White.texture"),
        ]
        r_liq_w = _compile_renderer(objs_liq_white, 1, reg_tex, reg_mesh)
        self.assertEqual(r_liq_w["material"], "Diablo_Liquid_Ribbon")
        self.assertNotIn("blendTex", r_liq_w["props"])
        self.assertNotIn("hasBlend", r_liq_w["props"])

        # 3. Default_Ribbon uses Diffuse.DiffuseMap -> diffuseTex
        objs_rib: list[tuple[str, dict[int, Any]]] = [
            ("CLayerCompileCacheRenderer", {0: 1, 1: [], 2: [2], 4: "vfx/materials/Default_Ribbon.pkma"}),
            _pack_prop_obj("Diffuse.DiffuseMap", 12, s="data/hd/vfx/textures/ribbon_diff.texture"),
        ]
        r_rib = _compile_renderer(objs_rib, 1, reg_tex, reg_mesh)
        self.assertEqual(r_rib["material"], "Default_Ribbon")
        self.assertEqual(r_rib["props"]["diffuseTex"], "tex:ribbon_diff")

        # 4. Diablo_Stencil_Mesh disables rendering
        objs_sten: list[tuple[str, dict[int, Any]]] = [
            ("CLayerCompileCacheRenderer", {0: 2, 1: [], 2: [2], 4: "vfx/materials/Diablo_Stencil_Mesh.pkma"}),
            _pack_prop_obj("EnableRendering", 0, raw16=_bool_raw16(True)),
        ]
        r_sten = _compile_renderer(objs_sten, 1, reg_tex, reg_mesh)
        self.assertEqual(r_sten["material"], "Diablo_Stencil_Mesh")
        self.assertFalse(r_sten["props"]["enableRendering"])

        # 5. Diablo_Standard_Mesh extracts embedded GR2 albedo & emissive
        objs_std: list[tuple[str, dict[int, Any]]] = [
            ("CLayerCompileCacheRenderer", {0: 2, 1: [], 2: [2], 4: "vfx/materials/Diablo_Standard_Mesh.pkma"}),
            _pack_prop_obj("General.Mesh", 14, s="data/hd/vfx/meshes/blessed_hammer.model"),
        ]
        r_std = _compile_renderer(
            objs_std,
            1,
            reg_tex,
            reg_mesh,
            resolve_mesh_materials=lambda _m: (
                "data/hd/vfx/textures/hammer_alb.texture",
                "data/hd/vfx/textures/hammer_emi.texture",
            ),
        )
        self.assertEqual(r_std["props"]["meshKey"], "mesh:blessed_hammer")
        self.assertEqual(r_std["props"]["diffuseTex"], "tex:hammer_alb")
        self.assertEqual(r_std["props"]["emissiveTex"], "tex:hammer_emi")

    def test_default_mesh_fresnel_extraction_and_texture_registration(self) -> None:
        tex_calls: list[tuple[str, str, tuple[int, int] | None, bool]] = []

        def reg_tex(rel: str, role: str, sd: tuple[int, int] | None, clamp: bool) -> str:
            tex_calls.append((rel, role, sd, clamp))
            return f"tex:{Path(rel).stem.lower()}"

        def reg_mesh(rel: str) -> str:
            return f"mesh:{Path(rel).stem.lower()}"

        # 1. Diablo_Default_Mesh with Fresnel enabled (matching D2R Blessed Hammer / Soul Forge / Baal Deathhead)
        objs_def_fresnel: list[tuple[str, dict[int, Any]]] = [
            ("CLayerCompileCacheRenderer", {0: 2, 1: [], 2: [2, 3, 4, 5, 6, 7, 8, 9], 4: "vfx/materials/Diablo_Default_Mesh.pkma"}),
            _pack_prop_obj("General.Mesh", 14, s="data/hd/vfx/meshes/missiles/blessed_hammer/vfx_mesh_blessed_hammer_lod0.model"),
            _pack_prop_obj("Diffuse.DiffuseMap", 12, s="data/hd/vfx/textures/hammer_diff.texture"),
            _pack_prop_obj("Fresnel", 0, raw16=_bool_raw16(True)),
            _pack_prop_obj("Fresnel.Gradient", 12, s="data/hd/vfx/textures/gradient/T_FX_FresnelGrad_03_Hori_Mirror.texture"),
            _pack_prop_obj("Fresnel.BlendOp", 3, raw16=_i32_raw16(1)),
            _pack_prop_obj("Fresnel.ApplyToColor", 1, raw16=_bool_raw16(True)),
            _pack_prop_obj("Fresnel.ApplyToAlpha", 1, raw16=_bool_raw16(True)),
            _pack_prop_obj("Fresnel.DoubleSided", 1, raw16=_bool_raw16(True)),
        ]
        r_def = _compile_renderer(objs_def_fresnel, 1, reg_tex, reg_mesh)
        self.assertEqual(r_def["material"], "Diablo_Default_Mesh")
        self.assertTrue(r_def["props"]["hasFresnel"])
        self.assertEqual(r_def["props"]["fresnelTex"], "tex:t_fx_fresnelgrad_03_hori_mirror")
        self.assertEqual(r_def["props"]["fresnelBlendOp"], 1)
        self.assertTrue(r_def["props"]["fresnelApplyColor"])
        self.assertTrue(r_def["props"]["fresnelApplyAlpha"])
        self.assertTrue(r_def["props"]["fresnelDoubleSided"])
        self.assertEqual(r_def["props"]["diffuseTex"], "tex:hammer_diff")
        self.assertIn(
            ("data/hd/vfx/textures/gradient/T_FX_FresnelGrad_03_Hori_Mirror.texture", "gradient", None, True),
            tex_calls,
        )

        # 2. Diablo_Default_Mesh with Fresnel explicitly disabled omits fresnelTex and skips registration
        tex_calls.clear()
        objs_def_off: list[tuple[str, dict[int, Any]]] = [
            ("CLayerCompileCacheRenderer", {0: 2, 1: [], 2: [2, 3], 4: "vfx/materials/Diablo_Default_Mesh.pkma"}),
            _pack_prop_obj("Fresnel", 0, raw16=_bool_raw16(False)),
            _pack_prop_obj("Fresnel.Gradient", 12, s="data/hd/vfx/textures/gradient/unused_fresnel.texture"),
        ]
        r_off = _compile_renderer(objs_def_off, 1, reg_tex, reg_mesh)
        self.assertNotIn("hasFresnel", r_off["props"])
        self.assertNotIn("fresnelTex", r_off["props"])
        self.assertEqual(tex_calls, [])

        # 3. Mesh renderer declaring Fresnel.Enabled or implicit Fresnel.Gradient registers gradient texture
        tex_calls.clear()
        objs_enabled: list[tuple[str, dict[int, Any]]] = [
            ("CLayerCompileCacheRenderer", {0: 2, 1: [], 2: [2, 3, 4], 4: "vfx/materials/Diablo_Standard_Mesh.pkma"}),
            _pack_prop_obj("Fresnel.Enabled", 1, raw16=_bool_raw16(True)),
            _pack_prop_obj("Fresnel.Gradient", 12, s="data/hd/vfx/textures/gradient/FX_T_AndarielMissile_FresGrad_02.texture"),
            _pack_prop_obj("Fresnel.ApplyToAlpha", 1, raw16=_bool_raw16(True)),
        ]
        r_en = _compile_renderer(objs_enabled, 1, reg_tex, reg_mesh)
        self.assertTrue(r_en["props"]["hasFresnel"])
        self.assertEqual(r_en["props"]["fresnelTex"], "tex:fx_t_andarielmissile_fresgrad_02")
        self.assertTrue(r_en["props"]["fresnelApplyAlpha"])
        self.assertEqual(
            tex_calls,
            [("data/hd/vfx/textures/gradient/FX_T_AndarielMissile_FresGrad_02.texture", "gradient", None, True)],
        )

        tex_calls.clear()
        objs_implicit: list[tuple[str, dict[int, Any]]] = [
            ("CLayerCompileCacheRenderer", {0: 2, 1: [], 2: [2, 3], 4: "vfx/materials/Default_Mesh.pkma"}),
            _pack_prop_obj("Fresnel.Gradient", 12, s="data/hd/vfx/textures/gradient/T_FX_LinearGradient_Inset_portal.texture"),
            _pack_prop_obj("Fresnel.ApplyToColor", 1, raw16=_bool_raw16(True)),
        ]
        r_imp = _compile_renderer(objs_implicit, 1, reg_tex, reg_mesh)
        self.assertTrue(r_imp["props"]["hasFresnel"])
        self.assertEqual(r_imp["props"]["fresnelTex"], "tex:t_fx_lineargradient_inset_portal")
        self.assertTrue(r_imp["props"]["fresnelApplyColor"])
        self.assertEqual(
            tex_calls,
            [("data/hd/vfx/textures/gradient/T_FX_LinearGradient_Inset_portal.texture", "gradient", None, True)],
        )

    def test_global_cross_pack_texture_request_merge(self) -> None:
        # Order A: linear (1,1) clamp=False -> srgb (2,2) -> gradient (4,4) clamp=True
        reqs_a: dict[str, dict[str, Any]] = {}
        k1 = merge_texture_request(reqs_a, "data/hd/vfx/textures/shared.texture", Path("a"), "linear", (1, 1), False)
        k2 = merge_texture_request(reqs_a, "data/hd/vfx/textures/shared.texture", Path("a"), "srgb", (2, 2), False)
        k3 = merge_texture_request(reqs_a, "data/hd/vfx/textures/shared.texture", Path("a"), "gradient", (4, 4), True)
        self.assertEqual(k1, k2)
        self.assertEqual(k2, k3)

        # Order B: reverse order must yield identical merged request
        reqs_b: dict[str, dict[str, Any]] = {}
        merge_texture_request(reqs_b, "data/hd/vfx/textures/shared.texture", Path("a"), "gradient", (4, 4), True)
        merge_texture_request(reqs_b, "data/hd/vfx/textures/shared.texture", Path("a"), "srgb", (2, 2), False)
        merge_texture_request(reqs_b, "data/hd/vfx/textures/shared.texture", Path("a"), "linear", (1, 1), False)

        for reqs in (reqs_a, reqs_b):
            merged = reqs["data/hd/vfx/textures/shared.texture"]
            self.assertEqual(merged["role"], "gradient")
            self.assertEqual(merged["sub_div"], (4, 4))
            self.assertTrue(merged["clamp"])

        # Equal-area sub_div tie-breaking must be strictly order-independent
        for sd_x, sd_y, expected in (
            ((4, 1), (2, 2), (4, 1)),
            ((1, 4), (4, 1), (4, 1)),
            ((2, 4), (4, 2), (4, 2)),
        ):
            r1: dict[str, dict[str, Any]] = {}
            merge_texture_request(r1, "t.texture", Path("t"), "linear", sd_x, False)
            merge_texture_request(r1, "t.texture", Path("t"), "linear", sd_y, False)
            r2: dict[str, dict[str, Any]] = {}
            merge_texture_request(r2, "t.texture", Path("t"), "linear", sd_y, False)
            merge_texture_request(r2, "t.texture", Path("t"), "linear", sd_x, False)
            self.assertEqual(r1["t.texture"]["sub_div"], expected)
            self.assertEqual(r2["t.texture"]["sub_div"], expected)

    def test_single_group_sibling_texture_preservation_and_upgrade_sync(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            out_root = Path(td)
            packs_dir = out_root / "packs"
            packs_dir.mkdir(parents=True, exist_ok=True)
            # Sibling pack 'common' needs gradient + clamp on tex_a, and only linear on tex_b
            common_manifest = {
                "schema": 2,
                "group": "common",
                "pvfxFile": "packs/common.pvfx",
                "effectIds": [],
                "textures": {
                    "tex_a_111111": {
                        "file": "textures/tex_a_111111.webp",
                        "width": 256,
                        "height": 16,
                        "colorSpace": "srgb",
                        "isGradient": True,
                        "clamp": True,
                    },
                    "tex_b_222222": {
                        "file": "textures/tex_b_222222.webp",
                        "width": 256,
                        "height": 256,
                        "colorSpace": "linear",
                    },
                },
                "meshes": {},
            }
            common_path = packs_dir / "common.json"
            common_path.write_text(json.dumps(common_manifest), encoding="utf-8")

            # Re-baking single group 'pal': uses tex_a as linear (must NOT downgrade!) and tex_b as srgb 4x4 (upgrades!)
            reqs: dict[str, dict[str, Any]] = {
                "data/hd/vfx/textures/tex_a.texture": {
                    "key": "tex_a_111111",
                    "path": Path("a"),
                    "rel": "data/hd/vfx/textures/tex_a.texture",
                    "role": "linear",
                    "sub_div": None,
                    "clamp": False,
                },
                "data/hd/vfx/textures/tex_b.texture": {
                    "key": "tex_b_222222",
                    "path": Path("b"),
                    "rel": "data/hd/vfx/textures/tex_b.texture",
                    "role": "srgb",
                    "sub_div": (4, 4),
                    "clamp": True,
                },
            }
            sib_manifests, sib_by_key = _merge_sibling_pack_textures(out_root, {"pal"}, reqs)
            # tex_a must be upgraded to sibling's gradient + clamp
            self.assertEqual(reqs["data/hd/vfx/textures/tex_a.texture"]["role"], "gradient")
            self.assertTrue(reqs["data/hd/vfx/textures/tex_a.texture"]["clamp"])
            # tex_b keeps pal's stronger srgb + (4, 4) + clamp
            self.assertEqual(reqs["data/hd/vfx/textures/tex_b.texture"]["role"], "srgb")
            self.assertEqual(reqs["data/hd/vfx/textures/tex_b.texture"]["sub_div"], (4, 4))

            # Sync upgraded tex_b metadata back into sibling common.json atomically
            new_b_meta = {
                "file": "textures/tex_b_222222.webp",
                "width": 1024,
                "height": 1024,
                "colorSpace": "srgb",
                "clamp": True,
                "subDiv": [4, 4],
            }
            updated = _sync_upgraded_sibling_manifests(
                sib_manifests,
                sib_by_key,
                {
                    "tex_a_111111": common_manifest["textures"]["tex_a_111111"],
                    "tex_b_222222": new_b_meta,
                },
            )
            self.assertEqual(updated, [common_path])
            reloaded = json.loads(common_path.read_text(encoding="utf-8"))
            self.assertEqual(reloaded["textures"]["tex_b_222222"], new_b_meta)

    def test_opaque_zero_alpha_albedo_promoted_before_resize(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            src_dummy = Path(td) / "dummy.texture"
            src_dummy.write_bytes(b"DUMMY")
            # 1024x1024 bright RGB with alpha=0 everywhere (like D2R weapon_horadric_staff_alb)
            arr_zero_a = np.zeros((1024, 1024, 4), dtype=np.uint8)
            arr_zero_a[:, :, 0] = 200
            arr_zero_a[:, :, 1] = 120
            arr_zero_a[:, :, 2] = 60
            img_zero_a = Image.fromarray(arr_zero_a, mode="RGBA")

            out_srgb = Path(td) / "albedo.webp"
            with patch(
                "bake_d2r_vfx.decode_d2r_texture",
                return_value=DecodedD2rTexture(1024, 1024, "BC3", img_zero_a.copy()),
            ):
                _bake_vfx_texture(
                    src_dummy,
                    "data/hd/items/weapon/staff/weapon_horadric_staff_alb.texture",
                    out_srgb,
                    role="srgb",
                    sub_div=None,
                    clamp=False,
                    bcdec_bin=None,
                )
            baked = np.asarray(Image.open(out_srgb).convert("RGBA"))
            self.assertEqual(baked.shape[:2], (512, 512))
            self.assertEqual(int(baked[:, :, 3].min()), 255)
            self.assertGreater(int(baked[:, :, 0].mean()), 180)

            # Genuinely alpha-masked sRGB texture (non-zero alpha pixels) must preserve transparency
            arr_masked = np.zeros((128, 128, 4), dtype=np.uint8)
            arr_masked[:, :, 0] = 200
            arr_masked[:64, :64, 3] = 255
            img_masked = Image.fromarray(arr_masked, mode="RGBA")
            out_masked = Path(td) / "decal.webp"
            with patch(
                "bake_d2r_vfx.decode_d2r_texture",
                return_value=DecodedD2rTexture(128, 128, "BC3", img_masked.copy()),
            ):
                _bake_vfx_texture(
                    src_dummy,
                    "data/hd/vfx/textures/decal/blood_decal_alb.texture",
                    out_masked,
                    role="srgb",
                    sub_div=None,
                    clamp=False,
                    bcdec_bin=None,
                )
            baked_m = np.asarray(Image.open(out_masked).convert("RGBA"))
            self.assertEqual(int(baked_m[:, :, 3].min()), 0)
            self.assertEqual(int(baked_m[:, :, 3].max()), 255)

    def test_d2r_source_extract_batch_loose_mode(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            f1 = root / "data" / "hd" / "global" / "a.sprite"
            f2 = root / "data" / "hd" / "global" / "b.texture"
            f1.parent.mkdir(parents=True, exist_ok=True)
            f1.write_bytes(b"SP1")
            f2.write_bytes(b"TX2")
            src = D2rDataSource(root)
            got = src.extract_batch(
                ["data/hd/global/a.sprite", "DATA\\HD\\GLOBAL\\B.TEXTURE", "data/hd/global/missing.texture"],
                ignore_missing=True,
            )
            self.assertEqual(set(got.keys()), {"data/hd/global/a.sprite", "data/hd/global/b.texture"})
            self.assertEqual(got["data/hd/global/a.sprite"].read_bytes(), b"SP1")
            with self.assertRaises(FileNotFoundError):
                src.extract_batch(["data/hd/global/missing.texture"], ignore_missing=False)

    def test_pvfx_roundtrip_and_dedup(self) -> None:
        pool = BinaryBlobPool()
        r1 = pool.add(b"\x7c\x00\x7d")
        r2 = pool.add(b"\x7c\x00\x7d")
        r3 = pool.add_f32_list([0.0, 0.5, 1.0])
        self.assertEqual(r1, r2)
        self.assertEqual(r3[0] % 4, 0)
        self.assertEqual(r3[1], 12)

        with tempfile.TemporaryDirectory() as td:
            out = Path(td) / "test.pvfx"
            effects = [{"id": "demo", "attributes": [], "entrySlots": [], "eventSlots": [], "layers": []}]
            sz = write_pvfx_pack(out, "sor", effects, pool)
            raw = out.read_bytes()
            self.assertEqual(sz, len(raw))
            meta, bin_chunk = read_pvfx_pack(raw)
            self.assertEqual(meta["group"], "sor")
            self.assertEqual(meta["effects"][0]["id"], "demo")
            self.assertEqual(bin_chunk[r1[0] : r1[0] + r1[1]], b"\x7c\x00\x7d")
            self.assertEqual(struct.unpack_from("<3f", bin_chunk, r3[0]), (0.0, 0.5, 1.0))

        with self.assertRaises(ValueError):
            read_pvfx_pack(b"BAD!" + b"\x00" * 16)

    def test_real_d2r_particles_corpus_if_present(self) -> None:
        d2r_base = Path(os.environ.get("D2R_DATA_DIR") or Path.home() / "d2r-data").expanduser()
        casc_cache = _THIS_DIR.parent.parent / ".tmp" / "d2r-casc-cache" / "data" / "hd" / "vfx" / "particles"
        p_root = d2r_base / "extracted-hd" / "data" / "hd" / "vfx" / "particles"
        scan_root = casc_cache if casc_cache.is_dir() and any(casc_cache.rglob("*.particles")) else p_root
        if not scan_root.is_dir():
            self.skipTest("D2R particles corpus not present on host")

        files = sorted(scan_root.rglob("*.particles"))
        if not files:
            self.skipTest("No .particles files found under corpus root")

        pool = BinaryBlobPool()
        seen_tex: set[str] = set()
        seen_mesh: set[str] = set()
        seen_materials: set[str] = set()
        compiled_effects: list[dict[str, Any]] = []
        for sp in files:
            objs, _, errs = parse_file(str(sp))
            self.assertEqual(errs, [], f"Parse errors in {sp}: {errs}")
            self.assertGreater(len(objs), 0)
            eff = compile_particles_effect(
                sp.stem,
                sp,
                pool,
                lambda rel, role, sd, cl: (seen_tex.add(rel.lower()) or rel.lower()),
                lambda rel: (seen_mesh.add(rel.lower()) or rel.lower()),
            )
            for ly in eff["layers"]:
                for rn in ly["renderers"]:
                    seen_materials.add(rn["material"])
                    if rn["props"].get("hasFresnel"):
                        self.assertTrue(
                            rn["props"].get("fresnelTex"),
                            f"{sp.stem} ({rn['material']}) hasFresnel=True without fresnelTex",
                        )
            compiled_effects.append(eff)

        with tempfile.TemporaryDirectory() as td:
            out = Path(td) / "corpus.pvfx"
            sz = write_pvfx_pack(out, "corpus", compiled_effects, pool)
            self.assertGreater(sz, 1024)

        self.assertGreater(len(seen_tex), 10)
        self.assertGreater(len(seen_mesh), 0)
        # Verify real GR2 embedded albedo extraction on cached Blessed Hammer / Standard Mesh if present
        hammer_model = (
            _THIS_DIR.parent.parent
            / ".tmp"
            / "d2r-casc-cache"
            / "data"
            / "hd"
            / "vfx"
            / "meshes"
            / "missiles"
            / "blessed_hammer"
            / "vfx_mesh_blessed_hammer_lod0.model"
        )
        if hammer_model.is_file():
            alb, _emi = extract_gr2_embedded_textures(hammer_model)
            self.assertIsNotNone(alb)

        # Verify empty-start-receiver effects wire root inEvents=[] layers into eventSlots[0]
        firestorm_p = scan_root / "missiles" / "ground_fire_small" / "vfx_ground_fire_small_firestorm.particles"
        if firestorm_p.is_file():
            eff_fs = compile_particles_effect(
                "vfx_ground_fire_small_firestorm",
                firestorm_p,
                BinaryBlobPool(),
                lambda rel, role, sd, cl: rel.lower(),
                lambda rel: rel.lower(),
            )
            self.assertEqual(eff_fs["eventSlots"][0]["receiverLayerIndices"], [0, 2, 4, 6, 7])
            for li in (0, 2, 4, 6, 7):
                self.assertEqual(eff_fs["layers"][li]["inEvents"], [0])


if __name__ == "__main__":
    unittest.main()
