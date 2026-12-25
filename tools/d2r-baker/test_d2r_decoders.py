#!/usr/bin/env python3
"""Unit tests for D2R 3D texture (`.texture`) and Granny3D (`.gr2`) decoders."""
from __future__ import annotations

import json
import math
import os
import stat
import struct
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np
from PIL import Image

_THIS_DIR = Path(__file__).resolve().parent
if str(_THIS_DIR) not in sys.path:
    sys.path.insert(0, str(_THIS_DIR))

from d2r_gr2 import (  # noqa: E402
    Gr2Animation,
    Gr2Bone,
    Gr2Model,
    Gr2Skeleton,
    load_d2r_gr2_animation,
    load_d2r_gr2_model,
    load_d2r_gr2_skeleton,
    toposort_skeleton,
)
from d2r_sprite import (  # noqa: E402
    encode_d2r_sprite_rgba,
    encode_d2r_sprite_strip_rgba,
    slice_spa1_strip,
)
from d2r_texture import (  # noqa: E402
    DecodedD2rTexture,
    decode_d2r_texture,
    encode_bc5_block_test,
    encode_d2r_texture_rgba,
    reconstruct_normal_z,
    save_pbr_webp,
)


def _build_dds_dx10(width: int, height: int, dxgi_format: int, payload: bytes) -> bytes:
    """Build a minimal valid DDS + DX10 header (148 bytes) + mip0 payload."""
    # DDS_HEADER: 124 bytes after 'DDS ' magic
    header = bytearray(124)
    struct.pack_into("<IIIIIII", header, 0, 124, 0x1007, height, width, 0, 1, 1)
    # DDS_PIXELFORMAT at offset 72 inside header (76 in file): size=32, flags=DDPF_FOURCC(4), fourCC='DX10'
    struct.pack_into("<II4sIIIII", header, 72, 32, 0x4, b"DX10", 0, 0, 0, 0, 0)
    # caps = DDSCAPS_TEXTURE (0x1000) at offset 104 inside header
    struct.pack_into("<I", header, 104, 0x1000)
    # DDS_HEADER_DXT10: 20 bytes
    dx10 = struct.pack("<IIIII", dxgi_format, 3, 0, 1, 0)
    return b"DDS " + bytes(header) + dx10 + payload


def _build_dds_fourcc(width: int, height: int, fourcc: bytes, payload: bytes) -> bytes:
    """Build a legacy 128-byte DDS header with a 4-byte FourCC."""
    header = bytearray(124)
    struct.pack_into("<IIIIIII", header, 0, 124, 0x1007, height, width, 0, 1, 1)
    struct.pack_into("<II4sIIIII", header, 72, 32, 0x4, fourcc, 0, 0, 0, 0, 0)
    struct.pack_into("<I", header, 104, 0x1000)
    return b"DDS " + bytes(header) + payload


class D2rTextureDecoderTests(unittest.TestCase):
    def test_rgba_roundtrip_via_d2tx(self) -> None:
        arr = np.array(
            [
                [[255, 0, 0, 255], [0, 255, 0, 200], [0, 0, 255, 128], [255, 255, 0, 255]],
                [[10, 20, 30, 40], [50, 60, 70, 80], [90, 100, 110, 120], [130, 140, 150, 255]],
                [[255, 255, 255, 255], [0, 0, 0, 0], [12, 34, 56, 78], [200, 100, 50, 255]],
                [[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12], [250, 240, 230, 255]],
            ],
            dtype=np.uint8,
        )
        img = Image.fromarray(arr, mode="RGBA")
        encoded = encode_d2r_texture_rgba(img)
        decoded = decode_d2r_texture(encoded)
        self.assertIsInstance(decoded, DecodedD2rTexture)
        self.assertEqual(decoded.width, 4)
        self.assertEqual(decoded.height, 4)
        self.assertEqual(decoded.format, "RGBA8")
        np.testing.assert_array_equal(np.asarray(decoded.image.convert("RGBA")), arr)

    def test_d2rt_header_with_mip_offset_and_bgra8(self) -> None:
        arr = np.zeros((4, 4, 4), dtype=np.uint8)
        arr[:, :, 0] = 200  # R
        arr[:, :, 1] = 100  # G
        arr[:, :, 2] = 50   # B
        arr[:, :, 3] = 255  # A
        bgra = arr[:, :, [2, 1, 0, 3]].tobytes()
        # 28-byte D2RT header + 16-byte padding to test mip0_offset = 44
        mip0_offset = 44
        hdr = struct.pack("<4sIIIIII", b"D2RT", 1, 4, 4, 87, 1, mip0_offset)
        blob = hdr + (b"\xAA" * (mip0_offset - len(hdr))) + bgra
        decoded = decode_d2r_texture(blob)
        self.assertEqual(decoded.format, "BGRA8")
        self.assertEqual((decoded.width, decoded.height), (4, 4))
        np.testing.assert_array_equal(np.asarray(decoded.image.convert("RGBA")), arr)

    def test_dds_bc5_normal_decoding_and_reconstruct_z(self) -> None:
        # Test multiple tangent-space XY pairs encoded in BC5 blocks across an 8x4 texture (2 blocks).
        # Block 0: flat normal (128, 128) -> (~0, ~0, 1)
        # Block 1: tilted normal (192, 128) -> (~0.506, ~0, ~0.863)
        b0 = encode_bc5_block_test(128, 128)
        b1 = encode_bc5_block_test(192, 128)
        dds = _build_dds_dx10(8, 4, 83, b0 + b1)  # DXGI_FORMAT_BC5_UNORM = 83
        decoded = decode_d2r_texture(dds, is_normal=True)
        self.assertEqual(decoded.format, "BC5")
        self.assertEqual((decoded.width, decoded.height), (8, 4))
        self.assertEqual(decoded.image.mode, "RGB")

        rgb = np.asarray(decoded.image, dtype=np.float32) / 255.0 * 2.0 - 1.0
        lengths = np.linalg.norm(rgb, axis=-1)
        max_err = float(np.max(np.abs(lengths - 1.0)))
        self.assertLess(max_err, 0.02)
        # Flat block should have high Z near +1
        self.assertGreater(float(rgb[0, 0, 2]), 0.98)
        # Tilted block should have X near +0.5 and Z ~0.86
        self.assertGreater(float(rgb[0, 4, 0]), 0.45)
        self.assertGreater(float(rgb[0, 4, 2]), 0.80)

    def test_reconstruct_normal_z_helper_directly(self) -> None:
        rg = np.zeros((2, 2, 3), dtype=np.uint8)
        rg[0, 0] = [128, 128, 0]
        rg[0, 1] = [64, 192, 0]
        rg[1, 0] = [200, 160, 0]
        rg[1, 1] = [128, 64, 0]
        out = reconstruct_normal_z(Image.fromarray(rg, mode="RGB"))
        self.assertEqual(out.mode, "RGB")
        nrm = np.asarray(out, dtype=np.float32) / 255.0 * 2.0 - 1.0
        lengths = np.linalg.norm(nrm, axis=-1)
        self.assertLess(float(np.max(np.abs(lengths - 1.0))), 0.02)

    def test_dds_ati2_and_bc4_decoding(self) -> None:
        # BC4 (ATI1): constant 180 block
        bc4_block = struct.pack("<BB6s", 180, 180, b"\x00" * 6)
        dds_bc4 = _build_dds_fourcc(4, 4, b"ATI1", bc4_block)
        dec4 = decode_d2r_texture(dds_bc4)
        self.assertEqual(dec4.format, "BC4")
        arr4 = np.asarray(dec4.image.convert("RGBA"))
        self.assertTrue(np.all(arr4[:, :, 0] == 180))

        # Legacy ATI2 FourCC
        dds_ati2 = _build_dds_fourcc(4, 4, b"ATI2", encode_bc5_block_test(64, 192))
        dec5 = decode_d2r_texture(dds_ati2, is_normal=False)
        self.assertEqual(dec5.format, "BC5")
        arr5 = np.asarray(dec5.image.convert("RGBA"))
        self.assertTrue(np.all(arr5[:, :, 0] == 64))
        self.assertTrue(np.all(arr5[:, :, 1] == 192))

    def test_save_pbr_webp_writes_and_returns_bytes(self) -> None:
        img = Image.new("RGBA", (4, 4), (12, 34, 56, 255))
        with tempfile.TemporaryDirectory() as tmp:
            out_path = Path(tmp) / "sub" / "albedo.webp"
            raw = save_pbr_webp(img, out_path, quality=90, lossless=True)
            self.assertEqual(raw[:4], b"RIFF")
            self.assertEqual(raw[8:12], b"WEBP")
            self.assertTrue(out_path.is_file())
            self.assertEqual(out_path.read_bytes(), raw)

    def test_corrupt_header_and_missing_bc7_fail_fast(self) -> None:
        with self.assertRaises(ValueError):
            decode_d2r_texture(b"BAD!")
        with self.assertRaises(ValueError):
            decode_d2r_texture(b"D2TX" + b"\x00" * 8)
        with self.assertRaises(ValueError):
            decode_d2r_texture(struct.pack("<4sIIII", b"D2TX", 4, 4, 28, 1) + b"\x00" * 10)

        # BC7 without bcdec_cli must raise RuntimeError mentioning bootstrap_native.sh
        dds_bc7 = _build_dds_dx10(4, 4, 98, b"\x00" * 16)
        old_env = os.environ.pop("D2R_BCDEC_BIN", None)
        try:
            with self.assertRaises(RuntimeError) as ctx:
                decode_d2r_texture(dds_bc7, bcdec_bin=Path("/nonexistent/bcdec_cli"))
            self.assertIn("bootstrap_native.sh", str(ctx.exception))
        finally:
            if old_env is not None:
                os.environ["D2R_BCDEC_BIN"] = old_env

    def test_dds_dxt1_dxt5_d2rt_miptable_and_bc7_env_override(self) -> None:
        # DXT1 solid white (c0=0xFFFF, c1=0x0000, bits=0)
        dxt1_blk = struct.pack("<HHI", 0xFFFF, 0x0000, 0)
        dec1 = decode_d2r_texture(_build_dds_fourcc(4, 4, b"DXT1", dxt1_blk))
        self.assertEqual(dec1.format, "BC1")
        arr1 = np.asarray(dec1.image.convert("RGBA"))
        self.assertTrue(np.all(arr1[:, :, :3] == 255))

        # DXT5 with alpha=128 (a0=128, a1=128, 6 zero bytes) + white color block
        dxt5_blk = struct.pack("<BB6sHHI", 128, 128, b"\x00" * 6, 0xFFFF, 0x0000, 0)
        dec3 = decode_d2r_texture(_build_dds_fourcc(4, 4, b"DXT5", dxt5_blk))
        self.assertEqual(dec3.format, "BC3")
        arr3 = np.asarray(dec3.image.convert("RGBA"))
        self.assertTrue(np.all(arr3[:, :, 3] == 128))

        # D2RT Layout 2: 24-byte header + 2 mip table entries (offset, size)
        mip_off = 24 + 2 * 8
        mip_payload = encode_bc5_block_test(128, 128)
        d2rt_table = (
            struct.pack("<4sIIIII", b"D2RT", 2, 4, 4, 83, 2)
            + struct.pack("<IIII", mip_off, len(mip_payload), mip_off + len(mip_payload), 0)
            + mip_payload
        )
        dec_t = decode_d2r_texture(d2rt_table, is_normal=True)
        self.assertEqual(dec_t.format, "BC5")

        # BC7 via D2R_BCDEC_BIN env override
        dds_bc7 = _build_dds_dx10(4, 4, 98, b"\x00" * 16)
        with tempfile.TemporaryDirectory() as tmp:
            mock_bcdec = Path(tmp) / "mock_bcdec.py"
            mock_bcdec.write_text(
                "#!/usr/bin/env python3\n"
                "import sys\n"
                "from pathlib import Path\n"
                "w, h, out_p = int(sys.argv[2]), int(sys.argv[3]), Path(sys.argv[5])\n"
                "out_p.write_bytes(bytes([10, 20, 30, 255]) * (w * h))\n",
                encoding="utf-8",
            )
            mock_bcdec.chmod(mock_bcdec.stat().st_mode | stat.S_IXUSR)
            old_env = os.environ.get("D2R_BCDEC_BIN")
            os.environ["D2R_BCDEC_BIN"] = str(mock_bcdec)
            try:
                dec7 = decode_d2r_texture(dds_bc7)
                self.assertEqual(dec7.format, "BC7")
                arr7 = np.asarray(dec7.image.convert("RGBA"))
                self.assertEqual(arr7[0, 0].tolist(), [10, 20, 30, 255])
            finally:
                if old_env is None:
                    os.environ.pop("D2R_BCDEC_BIN", None)
                else:
                    os.environ["D2R_BCDEC_BIN"] = old_env

    def test_d2r_bliz_texture_container_mip_selection_and_dxt5nm(self) -> None:
        # Build a synthetic real D2R `<DE(` (0x2845443C) container with 2 mips:
        # mip0 = 8x8 BC3 (4 blocks = 64 bytes), mip1 = 4x4 BC3 (1 block = 16 bytes)
        # Format byte 61 = BC3/DXT5. Encode DXT5nm normal: R=255, G=128 (Y=0), B=0, A=192 (X≈+0.5)
        # RGB565 for (R=255, G=128, B=0) = (31 << 11) | (32 << 5) | 0 = 0xFC00
        dxt5nm_blk = struct.pack("<BB6sHHI", 192, 192, b"\x00" * 6, 0xFC00, 0xFC00, 0)
        mip0 = dxt5nm_blk * 4
        mip1 = dxt5nm_blk
        # 36-byte header + 2 * 8-byte mip table = 52 bytes
        # For mip m, abs_offset = 40 + m*8 + rel_offset
        # mip0 abs_offset = 52 => rel0 = 52 - 40 = 12
        # mip1 abs_offset = 52 + 64 = 116 => rel1 = 116 - 48 = 68
        hdr = struct.pack("<4sIIIIIIII", b"<DE(", 61, 8, 8, 1, 0, 0, 2, 4)
        table = struct.pack("<IIII", len(mip0), 12, len(mip1), 68)
        blob = hdr + table + mip0 + mip1

        dec0 = decode_d2r_texture(blob, is_normal=True)
        self.assertEqual((dec0.width, dec0.height), (8, 8))
        self.assertEqual(dec0.format, "BC3")
        rgb = np.asarray(dec0.image, dtype=np.float32) / 255.0 * 2.0 - 1.0
        # X came from Alpha (192 -> +0.506), Y from Green (~0), Z reconstructed (~0.86)
        self.assertGreater(float(rgb[0, 0, 0]), 0.45)
        self.assertLess(abs(float(rgb[0, 0, 1])), 0.08)
        self.assertGreater(float(rgb[0, 0, 2]), 0.80)

        # max_dim=4 selects mip 1 directly without resizing mip 0
        dec1 = decode_d2r_texture(blob, is_normal=True, max_dim=4)
        self.assertEqual((dec1.width, dec1.height), (4, 4))

        # flip_normal_y=True inverts green channel
        rg_img = Image.fromarray(np.full((4, 4, 4), [255, 64, 0, 128], dtype=np.uint8), mode="RGBA")
        nrm_no_flip = np.asarray(reconstruct_normal_z(rg_img, flip_y=False))
        nrm_flipped = np.asarray(reconstruct_normal_z(rg_img, flip_y=True))
        self.assertEqual(int(nrm_no_flip[0, 0, 1]), 64)
        self.assertEqual(int(nrm_flipped[0, 0, 1]), 191)


class D2rGr2DecoderTests(unittest.TestCase):
    def test_8_influence_model_ibm_and_toposort(self) -> None:
        # Intentionally out-of-order skeleton: child (bone 0) before root (bone 1),
        # and grandchild (bone 2) pointing to bone 0.
        ibm0 = [1.0 if i % 5 == 0 else 0.0 for i in range(16)]
        ibm0[12] = 1.5
        ibm1 = [1.0 if i % 5 == 0 else 0.0 for i in range(16)]
        ibm1[13] = -2.0
        ibm2 = [1.0 if i % 5 == 0 else 0.0 for i in range(16)]
        ibm2[14] = 3.25

        payload = {
            "skeleton": {
                "bones": [
                    {
                        "name": "Spine",
                        "parent_index": 1,
                        "rest_translation": [0.0, 1.0, 0.0],
                        "rest_rotation": [0.0, 0.0, 0.0, 1.0],
                        "rest_scale": [1.0, 1.0, 1.0],
                        "inverse_bind_matrix": ibm0,
                    },
                    {
                        "name": "Root",
                        "parent_index": -1,
                        "rest_translation": [0.0, 0.0, 0.0],
                        "rest_rotation": [0.0, 0.0, 0.0, 1.0],
                        "rest_scale": [1.0, 1.0, 1.0],
                        "inverse_bind_matrix": ibm1,
                    },
                    {
                        "name": "Head",
                        "parent_index": 0,
                        "rest_translation": [0.0, 0.5, 0.0],
                        "rest_rotation": [0.0, 0.0, 0.0, 1.0],
                        "rest_scale": [1.0, 1.0, 1.0],
                        "inverse_bind_matrix": ibm2,
                    },
                ]
            },
            "submeshes": [
                {
                    "name": "body",
                    "material_name": "hero_mat",
                    "positions": [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]],
                    "normals": [[0.0, 0.0, 1.0], [0.0, 0.0, 1.0], [0.0, 0.0, 1.0]],
                    "uvs": [[0.0, 0.0], [1.0, 0.0], [0.0, 1.0]],
                    "tangents": [[1.0, 0.0, 0.0, 1.0], [1.0, 0.0, 0.0, 1.0], [1.0, 0.0, 0.0, 1.0]],
                    "joints": [
                        [0, 1, 2, 0, 0, 0, 0, 0],
                        [2, 0, 1, 0, 0, 0, 0, 0],
                        [1, 2, 0, 0, 0, 0, 0, 0],
                    ],
                    # Non-normalized 8-influence weights -> should normalize to sum 1.0
                    "weights": [
                        [0.5, 0.25, 0.25, 0.0, 0.5, 0.25, 0.25, 0.0],
                        [2.0, 1.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0],
                        [0.4, 0.4, 0.2, 0.0, 0.0, 0.0, 0.0, 0.0],
                    ],
                    "indices": [0, 1, 2],
                }
            ],
        }
        model = load_d2r_gr2_model(json.dumps(payload).encode("utf-8"))
        self.assertIsInstance(model, Gr2Model)
        self.assertIsNotNone(model.skeleton)
        skel = model.skeleton
        assert skel is not None

        # Topological order must place Root -> Spine -> Head
        self.assertEqual([b.name for b in skel.bones], ["Root", "Spine", "Head"])
        for idx, bone in enumerate(skel.bones):
            self.assertLess(bone.parent_index, idx)
        self.assertEqual(skel.bones[0].inverse_bind_matrix, ibm1)
        self.assertEqual(skel.bones[1].inverse_bind_matrix, ibm0)
        self.assertEqual(skel.bones[2].inverse_bind_matrix, ibm2)

        sm = model.submeshes[0]
        self.assertEqual(sm.joints.shape, (3, 8))
        self.assertEqual(sm.joints.dtype, np.uint16)
        self.assertEqual(sm.weights.shape, (3, 8))
        self.assertEqual(sm.weights.dtype, np.float32)
        # Old bone 0 (Spine) -> new 1, old bone 1 (Root) -> new 0, old bone 2 (Head) -> new 2
        self.assertEqual(sm.joints[0, :3].tolist(), [1, 0, 2])
        self.assertEqual(sm.joints[1, :3].tolist(), [2, 1, 0])
        np.testing.assert_allclose(sm.weights.sum(axis=1), np.ones(3, dtype=np.float32), atol=1e-5)

    def test_skeleton_toposort_and_animation_tracks(self) -> None:
        skel_json = {
            "bones": [
                {"name": "Child", "parentIndex": 1},
                {"name": "Root", "parentIndex": -1},
            ],
            "inverseBindMatrices": [
                [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 0, 0, 1],
                [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
            ],
        }
        skel = load_d2r_gr2_skeleton(json.dumps(skel_json).encode("utf-8"))
        self.assertIsInstance(skel, Gr2Skeleton)
        self.assertEqual([b.name for b in skel.bones], ["Root", "Child"])
        self.assertEqual(skel.bones[1].parent_index, 0)
        self.assertEqual(skel.bones[1].inverse_bind_matrix[12], 2.0)

        # Calling toposort_skeleton directly on an already-sorted skeleton is idempotent
        resorted = toposort_skeleton(skel)
        self.assertEqual([b.name for b in resorted.bones], ["Root", "Child"])

        anim_json = {
            "name": "Attack1",
            "duration_sec": 1.25,
            "tracks": [
                {
                    "bone_name": "Root",
                    "times_sec": [0.0, 0.5, 1.25],
                    "translations": [[0, 0, 0], [0, 1, 0], [0, 0, 0]],
                    "rotations": [[0, 0, 0, 1], [0, 0.7071, 0, 0.7071], [0, 0, 0, 1]],
                    "scales": [[1, 1, 1], [1, 1, 1], [1, 1, 1]],
                }
            ],
        }
        anim = load_d2r_gr2_animation(json.dumps(anim_json).encode("utf-8"))
        self.assertIsInstance(anim, Gr2Animation)
        self.assertEqual(anim.name, "Attack1")
        self.assertAlmostEqual(anim.duration_sec, 1.25)
        self.assertEqual(len(anim.tracks), 1)
        self.assertEqual(anim.tracks[0].times_sec.shape, (3,))
        self.assertEqual(anim.tracks[0].rotations.shape, (3, 4))

    def test_binary_gr2_magic_and_mock_gr2_dump(self) -> None:
        # 64-bit GR2 magic 0x29de6c3e in 32-byte header
        gr2_bytes = struct.pack("<II", 0x29DE6C3E, 0) + b"\x00" * 56
        mock_json = json.dumps(
            {
                "bones": [
                    {
                        "name": "Root",
                        "parent_index": -1,
                        "rest_translation": [0, 0, 0],
                        "rest_rotation": [0, 0, 0, 1],
                        "rest_scale": [1, 1, 1],
                        "inverse_bind_matrix": [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
                    }
                ]
            }
        )
        with tempfile.TemporaryDirectory() as tmp:
            script = Path(tmp) / "mock_gr2_dump.py"
            script.write_text(f"#!/usr/bin/env python3\nprint({mock_json!r})\n", encoding="utf-8")
            script.chmod(script.stat().st_mode | stat.S_IXUSR)
            skel = load_d2r_gr2_skeleton(gr2_bytes, gr2_dump_bin=script)
            self.assertEqual(len(skel.bones), 1)
            self.assertEqual(skel.bones[0].name, "Root")

    def test_reject_truncated_bad_magic_cyclic_bones_and_nan_weights(self) -> None:
        # Truncated binary buffer
        with self.assertRaises(ValueError):
            load_d2r_gr2_model(b"\xca\xb0\x67\xb8" + b"\x00" * 8)

        # Bad binary magic
        with self.assertRaises(ValueError):
            load_d2r_gr2_model(b"NOT_GR2!" + b"\x00" * 64)

        # Cyclic bone parents: 0 -> 1 -> 0
        cyclic = {
            "bones": [
                {"name": "A", "parent_index": 1},
                {"name": "B", "parent_index": 0},
            ]
        }
        with self.assertRaises(ValueError):
            load_d2r_gr2_skeleton(json.dumps(cyclic).encode("utf-8"))

        # NaN weights
        nan_model = {
            "skeleton": {"bones": [{"name": "Root", "parent_index": -1}]},
            "submeshes": [
                {
                    "name": "m",
                    "material_name": "mat",
                    "positions": [[0.0, 0.0, 0.0]],
                    "joints": [[0, 0, 0, 0]],
                    "weights": [[float("nan"), 1.0, 0.0, 0.0]],
                    "indices": [0],
                }
            ],
        }
        with self.assertRaises(ValueError):
            load_d2r_gr2_model(json.dumps(nan_model).encode("utf-8"))

        # All-zero weights on skinned mesh
        zero_w = {
            "skeleton": {"bones": [{"name": "Root", "parent_index": -1}]},
            "submeshes": [
                {
                    "name": "m",
                    "material_name": "mat",
                    "positions": [[0.0, 0.0, 0.0]],
                    "joints": [[0, 0, 0, 0]],
                    "weights": [[0.0, 0.0, 0.0, 0.0]],
                    "indices": [0],
                }
            ],
        }
        with self.assertRaises(ValueError):
            load_d2r_gr2_model(json.dumps(zero_w).encode("utf-8"))

        # Out-of-range joint index
        bad_joint = {
            "skeleton": {"bones": [{"name": "Root", "parent_index": -1}]},
            "submeshes": [
                {
                    "name": "m",
                    "material_name": "mat",
                    "positions": [[0.0, 0.0, 0.0]],
                    "joints": [[5, 0, 0, 0]],
                    "weights": [[1.0, 0.0, 0.0, 0.0]],
                    "indices": [0],
                }
            ],
        }
        with self.assertRaises(ValueError):
            load_d2r_gr2_model(json.dumps(bad_joint).encode("utf-8"))

        # Non-finite vertex positions
        bad_pos = {
            "submeshes": [
                {
                    "name": "m",
                    "positions": [[float("inf"), 0.0, 0.0]],
                    "indices": [0],
                }
            ]
        }
        with self.assertRaises(ValueError):
            load_d2r_gr2_model(json.dumps(bad_pos).encode("utf-8"))

    def test_static_unskinned_model_and_env_override(self) -> None:
        static_model = {
            "submeshes": [
                {
                    "name": "rock",
                    "material_name": "stone",
                    "positions": [[0, 0, 0], [1, 0, 0], [0, 1, 0]],
                    "indices": [0, 1, 2],
                }
            ]
        }
        m = load_d2r_gr2_model(json.dumps(static_model).encode("utf-8"))
        self.assertIsNone(m.skeleton)
        self.assertEqual(m.submeshes[0].joints.shape, (3, 4))
        self.assertEqual(m.submeshes[0].weights.shape, (3, 4))

        # 32-bit GR2 magic 0xb867b0ca via D2R_GR2_DUMP env override
        gr2_32 = struct.pack("<II", 0xB867B0CA, 0) + b"\x00" * 56
        with tempfile.TemporaryDirectory() as tmp:
            mock_dump = Path(tmp) / "mock_gr2_dump.py"
            mock_dump.write_text(
                f"#!/usr/bin/env python3\nprint({json.dumps(static_model)!r})\n",
                encoding="utf-8",
            )
            mock_dump.chmod(mock_dump.stat().st_mode | stat.S_IXUSR)
            old_env = os.environ.get("D2R_GR2_DUMP")
            os.environ["D2R_GR2_DUMP"] = str(mock_dump)
            try:
                m2 = load_d2r_gr2_model(gr2_32)
                self.assertEqual(m2.submeshes[0].name, "rock")
            finally:
                if old_env is None:
                    os.environ.pop("D2R_GR2_DUMP", None)
                else:
                    os.environ["D2R_GR2_DUMP"] = old_env


class D2rSpriteStripTests(unittest.TestCase):
    def test_slice_horizontal_strip_with_centered_padding(self) -> None:
        frames = [
            Image.new("RGBA", (8, 6), (255, 0, 0, 255)),
            Image.new("RGBA", (8, 6), (0, 255, 0, 255)),
            Image.new("RGBA", (8, 6), (0, 0, 255, 255)),
        ]
        blob = encode_d2r_sprite_strip_rgba(frames, pad_x=1)
        sliced = slice_spa1_strip(blob)
        self.assertEqual(len(sliced), 3)
        for idx, expected_rgb in enumerate([(255, 0, 0, 255), (0, 255, 0, 255), (0, 0, 255, 255)]):
            self.assertEqual(sliced[idx].size, (8, 6))
            self.assertEqual(sliced[idx].getpixel((0, 0)), expected_rgb)
            self.assertEqual(sliced[idx].getpixel((7, 5)), expected_rgb)

    def test_slice_horizontal_strip_rejects_non_divisible_width(self) -> None:
        # 25 px wide, 3 frames, tile_w=8 -> 25 % 3 != 0
        payload = bytes(25 * 4 * 4)
        hdr = struct.pack("<4sHHIIIIIIII", b"SpA1", 31, 8, 25, 4, 0, 3, 0, len(payload), 0, 0)
        with self.assertRaises(ValueError):
            slice_spa1_strip(hdr + payload)

    def test_slice_stacked_multiframe_compatibility(self) -> None:
        f0 = Image.new("RGBA", (4, 4), (10, 20, 30, 255))
        f1 = Image.new("RGBA", (4, 4), (40, 50, 60, 255))
        payload = f0.tobytes() + f1.tobytes()
        hdr = struct.pack("<4sHHIIIIIIII", b"SpA1", 31, 4, 4, 4, 0, 2, 0, 0, 0, 0)
        sliced = slice_spa1_strip(hdr + payload)
        self.assertEqual(len(sliced), 2)
        self.assertEqual(sliced[0].getpixel((2, 2)), (10, 20, 30, 255))
        self.assertEqual(sliced[1].getpixel((2, 2)), (40, 50, 60, 255))

    def test_slice_single_frame(self) -> None:
        img = Image.new("RGBA", (6, 6), (99, 88, 77, 255))
        sliced = slice_spa1_strip(encode_d2r_sprite_rgba(img))
        self.assertEqual(len(sliced), 1)
        self.assertEqual(sliced[0].getpixel((3, 3)), (99, 88, 77, 255))


if __name__ == "__main__":
    unittest.main()
