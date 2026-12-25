#!/usr/bin/env python3
"""
Clean, fast, 64-bit-native Diablo II: Resurrected Granny2 (`.model`, `.skeleton`, `.animations`)
binary reader (`tools/d2r-baker/d2r_gr2_native.py`).

Uses native `bitknit2_dec` (`.tmp/d2r-native/bin/bitknit2_dec` or `$D2R_BITKNIT2_DEC`) to
decompress BitKnit2 sections and compressed fixup tables, applies pointer fixups with vectorized
NumPy indexing, and extracts:
  - Full 64-bit skeletons (`Gr2Skeleton`) with exact affine `InverseWorldTransform` matrices.
  - Quantized D2R meshes (`MT_BINORMAL_INT16 * VertexScale`, `MT_BINORMAL_INT8` normal/tangent,
    `MT_REAL16` UV, 4/8-bone weights remapped via `BoneBindings`, split by `PrimaryTopology.Groups`).
  - Material PBR texture map paths (`albedo`, `normal`, `orm`, `mask`, `emissive`).
  - Complete `combined.animations` bundles decoding all Granny2 B-spline curve codecs.
  - Proper cyclic basis rotation `R` (`det = +1`, `(x, y, z) -> (z, x, y)`) mapping D2R Maya Y-up
    (`+Z` forward, `+X` left, `+Y` up) to `diablo2-web` isometric Z-up (`+X` forward, `+Y` left,
    `+Z` up) while preserving exact `W * IBM == I` and winding/handedness invariants.
"""
from __future__ import annotations

import math
import os
import struct
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np

from d2r_gr2 import Gr2Animation, Gr2Bone, Gr2Model, Gr2Skeleton, Gr2Submesh, Gr2Track

_REPO_ROOT = Path(__file__).resolve().parents[2]
_DEFAULT_BITKNIT2_BIN = _REPO_ROOT / ".tmp" / "d2r-native" / "bin" / "bitknit2_dec"

# Granny2 16-byte magic signatures (32-bit LE & 64-bit LE v6/v7)
GR2_MAGIC_WORDS_32LE = {
    (0xB867B0CA, 0xF867B10F, 0x84728C7E, 0x5E19001E),  # legacy 32LE
    (0xC06CDE29, 0x7E8C7284, 0x1E00195E, 0x0FB167F8),  # alt 32LE
    (0x29DE6C3E, 0x141F636F, 0xA9EB131E, 0xC4EDBE90),  # 32LE v7
}
GR2_MAGIC_WORDS_64LE = {
    (0x5E499BE5, 0x141F636F, 0xA9EB131E, 0xC4EDBE90),  # 64LE v7 (D2R 3.3)
    (0xE59B495E, 0x6F631F14, 0x1E13EBA9, 0x90BEEDC4),  # swapped sentinel
    (0x29DE6C3E, 0x00000000, 0x00000000, 0x00000000),
}
GR2_FIRST_U32_VALID = {0xB867B0CA, 0x29DE6C3E, 0x5E499BE5, 0xC06CDE29}

# Member types in Granny2 TypeDefinition
MT_END = 0
MT_INLINE = 1
MT_REFERENCE = 2
MT_REFERENCE_TO_ARRAY = 3
MT_ARRAY_OF_REFERENCES = 4
MT_VARIANT_REFERENCE = 5
MT_UNSUPPORTED = 6
MT_REFERENCE_TO_VARIANT_ARRAY = 7
MT_STRING = 8
MT_TRANSFORM = 9
MT_REAL32 = 10
MT_INT8 = 11
MT_UINT8 = 12
MT_BINORMAL_INT8 = 13
MT_NORMAL_UINT8 = 14
MT_INT16 = 15
MT_UINT16 = 16
MT_BINORMAL_INT16 = 17
MT_NORMAL_UINT16 = 18
MT_INT32 = 19
MT_UINT32 = 20
MT_REAL16 = 21
MT_EMPTY_REFERENCE = 22

_SCALAR_SIZES: dict[int, int] = {
    MT_REAL32: 4,
    MT_INT8: 1,
    MT_UINT8: 1,
    MT_BINORMAL_INT8: 1,
    MT_NORMAL_UINT8: 1,
    MT_INT16: 2,
    MT_UINT16: 2,
    MT_BINORMAL_INT16: 2,
    MT_NORMAL_UINT16: 2,
    MT_INT32: 4,
    MT_UINT32: 4,
    MT_REAL16: 2,
}

# 64-bit fake-pointer address space: 256 MB per section, starting at 4 GB (zero overflow).
_FAKE_PTR_BASE = 0x100000000
_FAKE_SEC_STRIDE = 0x10000000

# Proper cyclic rotation R (det = +1): D2R (+Z fwd, +X left, +Y up) -> diablo2-web (+X fwd, +Y left, +Z up)
# p' = R @ p = (z, x, y); unit quaternion q_R = (0.5, 0.5, 0.5, 0.5)
_R_D2R_TO_WEB = np.array(
    [
        [0.0, 0.0, 1.0],
        [1.0, 0.0, 0.0],
        [0.0, 1.0, 0.0],
    ],
    dtype=np.float64,
)
_R4_D2R_TO_WEB = np.eye(4, dtype=np.float64)
_R4_D2R_TO_WEB[:3, :3] = _R_D2R_TO_WEB
_Q_D2R_TO_WEB = (0.5, 0.5, 0.5, 0.5)


def _quat_mul(
    a: tuple[float, float, float, float], b: tuple[float, float, float, float]
) -> tuple[float, float, float, float]:
    ax, ay, az, aw = a
    bx, by, bz, bw = b
    x = aw * bx + ax * bw + ay * bz - az * by
    y = aw * by - ax * bz + ay * bw + az * bx
    z = aw * bz + ax * by - ay * bx + az * bw
    w = aw * bw - ax * bx - ay * by - az * bz
    n = math.sqrt(x * x + y * y + z * z + w * w)
    if n <= 1e-8:
        return (0.0, 0.0, 0.0, 1.0)
    return (x / n, y / n, z / n, w / n)


def _quat_mul_array(q_left: tuple[float, float, float, float], qs: np.ndarray) -> np.ndarray:
    ax, ay, az, aw = q_left
    bx, by, bz, bw = qs[:, 0], qs[:, 1], qs[:, 2], qs[:, 3]
    out = np.empty_like(qs, dtype=np.float32)
    out[:, 0] = aw * bx + ax * bw + ay * bz - az * by
    out[:, 1] = aw * by - ax * bz + ay * bw + az * bx
    out[:, 2] = aw * bz + ax * by - ay * bx + az * bw
    out[:, 3] = aw * bw - ax * bx - ay * by - az * bz
    norms = np.linalg.norm(out, axis=1, keepdims=True)
    valid = norms[:, 0] > 1e-8
    out[valid] /= norms[valid]
    out[~valid] = np.array([0.0, 0.0, 0.0, 1.0], dtype=np.float32)
    return out


def _resolve_bitknit2_bin(explicit: Path | str | None = None) -> Path:
    if explicit is not None and str(explicit).strip():
        p = Path(explicit).expanduser().resolve()
        if p.is_file():
            return p
    env_bin = os.environ.get("D2R_BITKNIT2_DEC", "").strip()
    if env_bin:
        p = Path(env_bin).expanduser().resolve()
        if p.is_file():
            return p
    if _DEFAULT_BITKNIT2_BIN.is_file():
        return _DEFAULT_BITKNIT2_BIN
    raise FileNotFoundError(
        f"Native BitKnit2 decompressor not found at '{_DEFAULT_BITKNIT2_BIN}'. "
        "Run `bash tools/d2r-baker/bootstrap_native.sh` first."
    )


def _decompress_bitknit2(comp_bytes: bytes, expanded_size: int, bitknit_bin: Path) -> bytes:
    if expanded_size == 0:
        return b""
    with tempfile.TemporaryDirectory(prefix="d2r-bk2-") as td:
        in_p = Path(td) / "in.bk2"
        out_p = Path(td) / "out.raw"
        in_p.write_bytes(comp_bytes)
        proc = subprocess.run(
            [str(bitknit_bin), str(in_p), str(expanded_size), str(out_p)],
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode != 0 or not out_p.is_file():
            raise RuntimeError(
                f"bitknit2_dec failed (exit {proc.returncode}, exp={expanded_size}): {proc.stderr.strip()}"
            )
        return out_p.read_bytes()


@dataclass(frozen=True)
class _SectionInfo:
    index: int
    compression: int
    data_offset: int
    data_size: int
    expanded_size: int
    pointer_fixup_offset: int
    pointer_fixup_count: int
    mixed_marshalling_offset: int
    mixed_marshalling_count: int


@dataclass(frozen=True)
class _TypeMember:
    member_type: int
    name: str
    ref_type: tuple[int, int] | None
    array_width: int
    byte_offset: int


@dataclass(frozen=True)
class Gr2MaterialMaps:
    name: str
    albedo: str | None = None
    normal: str | None = None
    orm: str | None = None
    mask: str | None = None
    emissive: str | None = None


@dataclass(frozen=True)
class NativeGr2ModelBundle:
    model: Gr2Model
    materials: dict[str, Gr2MaterialMaps]
    raw_mesh_names: list[str]


class Gr2Document:
    """Loaded 32-bit/64-bit Granny2 document with decompressed sections & vectorized fixups."""

    def __init__(self, raw_bytes: bytes, bitknit_bin: Path | None = None) -> None:
        if len(raw_bytes) < 72:
            raise ValueError(f"Truncated GR2 file: {len(raw_bytes)} bytes")
        magic = struct.unpack_from("<4I", raw_bytes, 0)
        if magic[0] not in GR2_FIRST_U32_VALID:
            raise ValueError(f"Invalid GR2 magic 0x{magic[0]:08x}")
        self.ptr_size = 8 if (magic in GR2_MAGIC_WORDS_64LE or magic[0] == 0x5E499BE5) else 4

        hdr_off = 32
        (
            self.version,
            self.total_size,
            _crc,
            sec_arr_off,
            sec_count,
            rt_sec,
            rt_off,
            ro_sec,
            ro_off,
        ) = struct.unpack_from("<9I", raw_bytes, hdr_off)
        self.root_type = (rt_sec, rt_off)
        self.root_object = (ro_sec, ro_off)

        sec_base = 32 + sec_arr_off
        sections: list[_SectionInfo] = []
        for i in range(sec_count):
            off = sec_base + i * 44
            (
                comp,
                d_off,
                d_sz,
                exp_sz,
                _align,
                _f16,
                _f8,
                pf_off,
                pf_cnt,
                mm_off,
                mm_cnt,
            ) = struct.unpack_from("<11I", raw_bytes, off)
            sections.append(_SectionInfo(i, comp, d_off, d_sz, exp_sz, pf_off, pf_cnt, mm_off, mm_cnt))
        self.sections = tuple(sections)

        resolved_bk2: Path | None = None
        if any(s.compression == 4 and s.expanded_size > 0 for s in sections):
            resolved_bk2 = _resolve_bitknit2_bin(bitknit_bin)

        # Decompress section payloads
        orig_list: list[bytes] = []
        for s in sections:
            if s.expanded_size == 0:
                orig_list.append(b"")
            elif s.compression == 0:
                orig_list.append(raw_bytes[s.data_offset : s.data_offset + s.expanded_size])
            elif s.compression == 4:
                assert resolved_bk2 is not None
                orig_list.append(
                    _decompress_bitknit2(
                        raw_bytes[s.data_offset : s.data_offset + s.data_size],
                        s.expanded_size,
                        resolved_bk2,
                    )
                )
            else:
                raise RuntimeError(f"Unsupported GR2 section compression {s.compression} on section {s.index}")
        self.sections_orig = tuple(orig_list)

        # Collect metadata offsets to bound compressed fixup blobs accurately
        boundaries = sorted(
            {
                len(raw_bytes),
                *[s.data_offset for s in sections if s.data_offset > 0],
                *[s.pointer_fixup_offset for s in sections if s.pointer_fixup_offset > 0],
                *[s.mixed_marshalling_offset for s in sections if s.mixed_marshalling_offset > 0],
            }
        )

        def _next_boundary(off: int) -> int:
            for b in boundaries:
                if b > off:
                    return b
            return len(raw_bytes)

        # Apply pointer fixups with vectorized NumPy array indexing (fast even for 400K fixups!)
        fixed_bufs = [bytearray(b) for b in orig_list]
        for s in sections:
            if s.pointer_fixup_count == 0 or s.pointer_fixup_offset == 0:
                continue
            buf = fixed_bufs[s.index]
            if not buf:
                continue
            expected_bytes = s.pointer_fixup_count * 12
            span = _next_boundary(s.pointer_fixup_offset) - s.pointer_fixup_offset
            blob = raw_bytes[s.pointer_fixup_offset : s.pointer_fixup_offset + span]
            if len(blob) >= 6:
                payload_sz = struct.unpack_from("<I", blob, 0)[0]
                if 2 <= payload_sz <= len(blob) - 4 and struct.unpack_from("<H", blob, 4)[0] == 0x75B1:
                    if resolved_bk2 is None:
                        resolved_bk2 = _resolve_bitknit2_bin(bitknit_bin)
                    blob = _decompress_bitknit2(blob[4 : 4 + payload_sz], expected_bytes, resolved_bk2)

            usable = min(s.pointer_fixup_count, len(blob) // 12)
            if usable <= 0:
                continue
            fix_arr = np.frombuffer(blob, dtype="<u4", count=usable * 3).reshape(usable, 3)
            src_offs = fix_arr[:, 0].astype(np.int64)
            dst_secs = fix_arr[:, 1].astype(np.uint64)
            dst_offs = fix_arr[:, 2].astype(np.uint64)
            valid = (src_offs >= 0) & (src_offs + self.ptr_size <= len(buf))
            src_offs = src_offs[valid]
            fake_ptrs = _FAKE_PTR_BASE + dst_secs[valid] * _FAKE_SEC_STRIDE + dst_offs[valid]

            if self.ptr_size == 8:
                # Write 8-byte fake pointers in bulk via NumPy view (unaligned-safe via u8 bytes)
                # Fast path: aligned 4-byte offsets (GR2 pointers are always 4-byte aligned)
                if len(src_offs) > 0:
                    if np.all((src_offs & 3) == 0):
                        u32_view = np.frombuffer(buf, dtype="<u4")
                        idx32 = (src_offs >> 2).astype(np.int64)
                        u32_view[idx32] = (fake_ptrs & 0xFFFFFFFF).astype(np.uint32)
                        u32_view[idx32 + 1] = (fake_ptrs >> 32).astype(np.uint32)
                    else:
                        for so, fp in zip(src_offs.tolist(), fake_ptrs.tolist()):
                            struct.pack_into("<Q", buf, so, fp)
            else:
                if len(src_offs) > 0:
                    if np.all((src_offs & 3) == 0):
                        u32_view = np.frombuffer(buf, dtype="<u4")
                        u32_view[(src_offs >> 2).astype(np.int64)] = fake_ptrs.astype(np.uint32)
                    else:
                        for so, fp in zip(src_offs.tolist(), fake_ptrs.tolist()):
                            struct.pack_into("<I", buf, so, fp)

        self.sections_fixed = tuple(bytes(b) for b in fixed_bufs)
        self._type_cache: dict[tuple[int, int], tuple[_TypeMember, ...]] = {}
        self._struct_size_cache: dict[tuple[int, int], int] = {}

    def resolve_ptr(self, ptr: int) -> tuple[int, int] | None:
        if ptr < _FAKE_PTR_BASE:
            return None
        val = ptr - _FAKE_PTR_BASE
        sec = int(val // _FAKE_SEC_STRIDE)
        off = int(val - sec * _FAKE_SEC_STRIDE)
        if 0 <= sec < len(self.sections_fixed) and 0 <= off <= len(self.sections_fixed[sec]):
            return (sec, off)
        return None

    def read_ptr(self, sec: int, off: int) -> tuple[int, int] | None:
        buf = self.sections_fixed[sec]
        if off < 0 or off + self.ptr_size > len(buf):
            return None
        val = struct.unpack_from("<Q" if self.ptr_size == 8 else "<I", buf, off)[0]
        return self.resolve_ptr(val)

    def read_string(self, ref: tuple[int, int] | None, max_len: int = 1024) -> str:
        if ref is None:
            return ""
        sec, off = ref
        if sec >= len(self.sections_orig):
            return ""
        buf = self.sections_orig[sec]
        if off < 0 or off >= len(buf):
            return ""
        end = buf.find(b"\x00", off, min(len(buf), off + max_len))
        if end < 0:
            end = min(len(buf), off + max_len)
        return buf[off:end].decode("utf-8", "replace")

    def read_string_ptr(self, sec: int, off: int) -> str:
        return self.read_string(self.read_ptr(sec, off))

    def member_size(self, mt: int, width: int, ref_type: tuple[int, int] | None) -> int:
        w = max(1, width)
        if mt in _SCALAR_SIZES:
            return _SCALAR_SIZES[mt] * w
        if mt in (MT_REFERENCE, MT_EMPTY_REFERENCE, MT_STRING):
            return self.ptr_size
        if mt in (MT_REFERENCE_TO_ARRAY, MT_ARRAY_OF_REFERENCES):
            return 4 + self.ptr_size
        if mt == MT_VARIANT_REFERENCE:
            return self.ptr_size * 2
        if mt == MT_REFERENCE_TO_VARIANT_ARRAY:
            return self.ptr_size + 4 + self.ptr_size
        if mt == MT_TRANSFORM:
            return 68
        if mt == MT_INLINE and ref_type is not None:
            return self.struct_size(ref_type) * w
        return self.ptr_size

    def parse_type(self, type_ref: tuple[int, int]) -> tuple[_TypeMember, ...]:
        cached = self._type_cache.get(type_ref)
        if cached is not None:
            return cached
        sec, off = type_ref
        if sec >= len(self.sections_fixed):
            return ()
        buf = self.sections_fixed[sec]
        stride, fmt = (44, "<IQQIIIIQ") if self.ptr_size == 8 else (32, "<8I")
        members: list[_TypeMember] = []
        byte_off = 0
        # Guard recursion before recursing into MT_INLINE
        self._type_cache[type_ref] = ()
        for _ in range(512):
            if off + stride > len(buf):
                break
            mt, name_ptr, ref_ptr, aw, _e0, _e1, _e2, _u = struct.unpack_from(fmt, buf, off)
            if mt == MT_END:
                break
            name = self.read_string(self.resolve_ptr(name_ptr)) or f"m_{len(members)}"
            rt = self.resolve_ptr(ref_ptr)
            width = aw if aw > 0 else 1
            members.append(_TypeMember(mt, name, rt, width, byte_off))
            byte_off += self.member_size(mt, width, rt)
            off += stride
        res = tuple(members)
        self._type_cache[type_ref] = res
        self._struct_size_cache[type_ref] = byte_off
        return res

    def struct_size(self, type_ref: tuple[int, int]) -> int:
        if type_ref not in self._struct_size_cache:
            self.parse_type(type_ref)
        return self._struct_size_cache.get(type_ref, 0)

    def read_object(self, obj_ref: tuple[int, int], type_ref: tuple[int, int]) -> dict[str, Any]:
        """Read immediate fields of a Granny2 struct object into a clean Python dictionary."""
        sec, base = obj_ref
        buf_f = self.sections_fixed[sec]
        buf_o = self.sections_orig[sec]
        out: dict[str, Any] = {"__ref__": obj_ref, "__type__": type_ref}
        for m in self.parse_type(type_ref):
            pos = base + m.byte_offset
            if m.member_type == MT_STRING:
                out[m.name] = self.read_string_ptr(sec, pos)
            elif m.member_type == MT_REFERENCE:
                out[m.name] = (self.read_ptr(sec, pos), m.ref_type)
            elif m.member_type == MT_REFERENCE_TO_ARRAY:
                cnt = struct.unpack_from("<I", buf_f, pos)[0] if pos + 4 <= len(buf_f) else 0
                arr_ref = self.read_ptr(sec, pos + 4)
                out[m.name] = (cnt, arr_ref, m.ref_type)
            elif m.member_type == MT_ARRAY_OF_REFERENCES:
                cnt = struct.unpack_from("<I", buf_f, pos)[0] if pos + 4 <= len(buf_f) else 0
                arr_ref = self.read_ptr(sec, pos + 4)
                refs: list[tuple[int, int]] = []
                if cnt > 0 and arr_ref is not None:
                    asec, aoff = arr_ref
                    for i in range(cnt):
                        r = self.read_ptr(asec, aoff + i * self.ptr_size)
                        if r is not None:
                            refs.append(r)
                out[m.name] = (refs, m.ref_type)
            elif m.member_type == MT_VARIANT_REFERENCE:
                vtype = self.read_ptr(sec, pos)
                vobj = self.read_ptr(sec, pos + self.ptr_size)
                out[m.name] = (vobj, vtype)
            elif m.member_type == MT_REFERENCE_TO_VARIANT_ARRAY:
                vtype = self.read_ptr(sec, pos)
                cnt = struct.unpack_from("<I", buf_f, pos + self.ptr_size)[0]
                vref = self.read_ptr(sec, pos + self.ptr_size + 4)
                out[m.name] = (cnt, vref, vtype)
            elif m.member_type == MT_INLINE:
                out[m.name] = ((sec, pos), m.ref_type)
            elif m.member_type == MT_TRANSFORM:
                fl = struct.unpack_from("<I", buf_o, pos)[0]
                vals = struct.unpack_from("<16f", buf_o, pos + 4)
                out[m.name] = (fl, vals[0:3], vals[3:7], vals[7:16])
            elif m.member_type == MT_REAL32:
                vals = struct.unpack_from(f"<{m.array_width}f", buf_o, pos)
                out[m.name] = vals[0] if m.array_width == 1 else vals
            elif m.member_type == MT_INT32:
                vals = struct.unpack_from(f"<{m.array_width}i", buf_o, pos)
                out[m.name] = vals[0] if m.array_width == 1 else vals
            elif m.member_type == MT_UINT32:
                vals = struct.unpack_from(f"<{m.array_width}I", buf_o, pos)
                out[m.name] = vals[0] if m.array_width == 1 else vals
            elif m.member_type == MT_INT16:
                vals = struct.unpack_from(f"<{m.array_width}h", buf_o, pos)
                out[m.name] = vals[0] if m.array_width == 1 else vals
            elif m.member_type == MT_UINT16:
                vals = struct.unpack_from(f"<{m.array_width}H", buf_o, pos)
                out[m.name] = vals[0] if m.array_width == 1 else vals
            elif m.member_type in (MT_UINT8, MT_NORMAL_UINT8):
                vals = struct.unpack_from(f"<{m.array_width}B", buf_o, pos)
                out[m.name] = vals[0] if m.array_width == 1 else vals
            elif m.member_type in (MT_INT8, MT_BINORMAL_INT8):
                vals = struct.unpack_from(f"<{m.array_width}b", buf_o, pos)
                out[m.name] = vals[0] if m.array_width == 1 else vals
        return out

    def iter_struct_array(
        self, count: int, arr_ref: tuple[int, int] | None, elem_type: tuple[int, int] | None
    ) -> list[dict[str, Any]]:
        if count <= 0 or arr_ref is None or elem_type is None:
            return []
        stride = self.struct_size(elem_type)
        if stride <= 0:
            return []
        sec, off = arr_ref
        return [self.read_object((sec, off + i * stride), elem_type) for i in range(count)]


# ---------------------------------------------------------------------------
# Coordinate-space transformation helpers (D2R Y-up -> diablo2-web Z-up)
# ---------------------------------------------------------------------------


def _rot_vec3_d2r_to_web(v: tuple[float, float, float]) -> tuple[float, float, float]:
    return (float(v[2]), float(v[0]), float(v[1]))


def _rot_arr3_d2r_to_web(arr: np.ndarray) -> np.ndarray:
    out = np.empty_like(arr, dtype=np.float32)
    out[:, 0] = arr[:, 2]
    out[:, 1] = arr[:, 0]
    out[:, 2] = arr[:, 1]
    return out


def _transform_ibm_d2r_to_web(ibm_16: tuple[float, ...] | list[float]) -> list[float]:
    """
    Given Granny2 `InverseWorldTransform` (16 floats, directly glTF column-major `IBM_col.T.ravel()`),
    compute `IBM'_col = IBM_col @ R^T` and return its 16-float glTF column-major representation.
    """
    ibm_col = np.asarray(ibm_16, dtype=np.float64).reshape(4, 4).T
    ibm_web = ibm_col @ _R4_D2R_TO_WEB.T
    # Enforce exact affine bottom row
    ibm_web[3, :] = (0.0, 0.0, 0.0, 1.0)
    return [float(x) for x in ibm_web.T.reshape(16)]


def extract_native_skeleton(doc: Gr2Document, *, convert_axes: bool = True) -> Gr2Skeleton | None:
    root = doc.read_object(doc.root_object, doc.root_type)
    skel_refs, skel_type = root.get("Skeletons", ([], None))
    if not skel_refs or skel_type is None:
        return None
    skel_obj = doc.read_object(skel_refs[0], skel_type)
    b_cnt, b_ref, b_type = skel_obj.get("Bones", (0, None, None))
    bone_objs = doc.iter_struct_array(b_cnt, b_ref, b_type)
    if not bone_objs:
        return None

    bones: list[Gr2Bone] = []
    for idx, bo in enumerate(bone_objs):
        name = str(bo.get("Name") or f"bone_{idx}")
        parent = int(bo.get("ParentIndex", -1))
        fl, raw_p, raw_q, raw_ss = bo.get(
            "Transform",
            (0, (0.0, 0.0, 0.0), (0.0, 0.0, 0.0, 1.0), (1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0)),
        )
        pos = (float(raw_p[0]), float(raw_p[1]), float(raw_p[2])) if (fl & 1) else (0.0, 0.0, 0.0)
        if fl & 2:
            qn = math.sqrt(sum(c * c for c in raw_q))
            rot = tuple(float(c / qn) for c in raw_q) if qn > 1e-8 else (0.0, 0.0, 0.0, 1.0)
        else:
            rot = (0.0, 0.0, 0.0, 1.0)
        if fl & 4:
            # Diagonal of 3x3 ScaleShear matrix (Granny2 stores row-major 9 floats)
            sx = math.sqrt(raw_ss[0] ** 2 + raw_ss[1] ** 2 + raw_ss[2] ** 2)
            sy = math.sqrt(raw_ss[3] ** 2 + raw_ss[4] ** 2 + raw_ss[5] ** 2)
            sz = math.sqrt(raw_ss[6] ** 2 + raw_ss[7] ** 2 + raw_ss[8] ** 2)
            # Preserve sign of diagonal if uniform/simple
            if raw_ss[0] < 0 and abs(raw_ss[1]) < 1e-4 and abs(raw_ss[2]) < 1e-4:
                sx = -sx
            if raw_ss[4] < 0 and abs(raw_ss[3]) < 1e-4 and abs(raw_ss[5]) < 1e-4:
                sy = -sy
            if raw_ss[8] < 0 and abs(raw_ss[6]) < 1e-4 and abs(raw_ss[7]) < 1e-4:
                sz = -sz
            scale = (float(sx or 1.0), float(sy or 1.0), float(sz or 1.0))
        else:
            scale = (1.0, 1.0, 1.0)

        raw_ibm = bo.get("InverseWorldTransform")
        if raw_ibm is not None and len(raw_ibm) == 16:
            ibm = _transform_ibm_d2r_to_web(raw_ibm) if convert_axes else [float(x) for x in raw_ibm]
        else:
            ibm = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0]

        if convert_axes and parent == -1:
            pos = _rot_vec3_d2r_to_web(pos)
            rot = _quat_mul(_Q_D2R_TO_WEB, rot)  # type: ignore[arg-type]

        bones.append(
            Gr2Bone(
                name=name,
                parent_index=parent,
                rest_translation=pos,
                rest_rotation=(rot[0], rot[1], rot[2], rot[3]),
                rest_scale=scale,
                inverse_bind_matrix=ibm,
            )
        )
    return Gr2Skeleton(bones=bones).toposort_skeleton()


def _extract_materials(doc: Gr2Document) -> tuple[dict[tuple[int, int], Gr2MaterialMaps], dict[str, Gr2MaterialMaps]]:
    root = doc.read_object(doc.root_object, doc.root_type)
    mat_refs, mat_type = root.get("Materials", ([], None))
    if not mat_refs or mat_type is None:
        return {}, {}

    # Pass 1: resolve direct Texture.FromFileName on every Material node
    mat_objs: dict[tuple[int, int], dict[str, Any]] = {}
    tex_by_mat_ref: dict[tuple[int, int], str] = {}
    for mref in mat_refs:
        mo = doc.read_object(mref, mat_type)
        mat_objs[mref] = mo
        tref, ttype = mo.get("Texture", (None, None))
        if tref is not None and ttype is not None:
            to = doc.read_object(tref, ttype)
            fname = str(to.get("FromFileName") or "").strip().replace("\\", "/")
            if fname:
                tex_by_mat_ref[mref] = fname

    # Pass 2: resolve shader Material.Maps[] (AlbedoTexture, NormalTexture, ORMTexture, MaskTexture, EmissiveTexture)
    by_ref: dict[tuple[int, int], Gr2MaterialMaps] = {}
    by_name: dict[str, Gr2MaterialMaps] = {}
    for mref, mo in mat_objs.items():
        mname = str(mo.get("Name") or "material")
        albedo = tex_by_mat_ref.get(mref)
        normal: str | None = None
        orm: str | None = None
        mask: str | None = None
        emissive: str | None = None

        mcnt, m_arr_ref, m_arr_type = mo.get("Maps", (0, None, None))
        for map_obj in doc.iter_struct_array(mcnt, m_arr_ref, m_arr_type):
            usage = str(map_obj.get("Usage") or "").strip().lower()
            child_ref, _ = map_obj.get("Map", map_obj.get("Material", (None, None)))
            if child_ref is None:
                continue
            ctex = tex_by_mat_ref.get(child_ref)
            if not ctex:
                continue
            low_tex = ctex.lower()
            if "albedo" in usage or "diffuse" in usage or "color" in usage:
                albedo = ctex
            elif "normal" in usage or "bump" in usage:
                normal = ctex
            elif "orm" in usage or "rough" in usage or "metal" in usage:
                orm = ctex
            elif "mask" in usage or "ktint" in usage or "tint" in usage:
                mask = ctex
            elif "emissive" in usage or "glow" in usage:
                emissive = ctex
            elif albedo is None and ("_alb" in low_tex or "_albedo" in low_tex):
                albedo = ctex
            elif normal is None and ("_nrm" in low_tex or "_normal" in low_tex):
                normal = ctex
            elif orm is None and "_orm" in low_tex:
                orm = ctex

        info = Gr2MaterialMaps(
            name=mname,
            albedo=albedo,
            normal=normal,
            orm=orm,
            mask=mask,
            emissive=emissive,
        )
        by_ref[mref] = info
        if any((albedo, normal, orm, mask, emissive)):
            by_name[mname] = info
    return by_ref, by_name


def _decode_vertex_stream(
    doc: Gr2Document,
    v_count: int,
    v_ref: tuple[int, int],
    v_type: tuple[int, int],
    vertex_scale: float,
    bone_binding_names: list[str],
    skeleton_bone_map: dict[str, int] | None,
    convert_axes: bool,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray | None, np.ndarray, np.ndarray]:
    comps = doc.parse_type(v_type)
    stride = doc.struct_size(v_type)
    if stride <= 0 or v_count <= 0:
        raise ValueError(f"Invalid vertex layout: count={v_count}, stride={stride}")
    sec, off = v_ref
    raw = doc.sections_orig[sec][off : off + v_count * stride]
    if len(raw) < v_count * stride:
        raise ValueError(f"Truncated vertex buffer: {len(raw)} < {v_count * stride}")
    buf = np.frombuffer(raw, dtype=np.uint8).reshape(v_count, stride)

    def _find_comp(name: str, *, prefix: bool = False) -> _TypeMember | None:
        for c in comps:
            if (c.name.startswith(name) if prefix else c.name == name):
                return c
        return None

    # Positions
    pos_c = _find_comp("Position")
    if pos_c is None:
        raise ValueError("Mesh vertex stream missing Position component")
    pos_slice = np.ascontiguousarray(buf[:, pos_c.byte_offset : pos_c.byte_offset + doc.member_size(pos_c.member_type, pos_c.array_width, None)])
    if pos_c.member_type == MT_BINORMAL_INT16:
        p_i16 = pos_slice.view("<i2").reshape(v_count, pos_c.array_width)[:, :3].astype(np.float32)
        positions = (p_i16 / 32767.0) * float(vertex_scale)
    elif pos_c.member_type == MT_REAL32:
        positions = pos_slice.view("<f4").reshape(v_count, pos_c.array_width)[:, :3].astype(np.float32, copy=True)
    elif pos_c.member_type == MT_REAL16:
        positions = pos_slice.view("<f2").reshape(v_count, pos_c.array_width)[:, :3].astype(np.float32)
    else:
        raise ValueError(f"Unsupported Position member_type={pos_c.member_type}")

    # Normals
    nrm_c = _find_comp("Normal")
    if nrm_c is not None:
        n_slice = np.ascontiguousarray(buf[:, nrm_c.byte_offset : nrm_c.byte_offset + doc.member_size(nrm_c.member_type, nrm_c.array_width, None)])
        if nrm_c.member_type == MT_BINORMAL_INT8:
            normals = n_slice.view("<i1").reshape(v_count, nrm_c.array_width)[:, :3].astype(np.float32) / 127.0
        elif nrm_c.member_type == MT_BINORMAL_INT16:
            normals = n_slice.view("<i2").reshape(v_count, nrm_c.array_width)[:, :3].astype(np.float32) / 32767.0
        elif nrm_c.member_type == MT_REAL32:
            normals = n_slice.view("<f4").reshape(v_count, nrm_c.array_width)[:, :3].astype(np.float32, copy=True)
        else:
            normals = np.tile(np.array([[0.0, 1.0, 0.0]], dtype=np.float32), (v_count, 1))
    else:
        normals = np.tile(np.array([[0.0, 1.0, 0.0]], dtype=np.float32), (v_count, 1))
    n_len = np.linalg.norm(normals, axis=1, keepdims=True)
    ok_n = n_len[:, 0] > 1e-6
    normals[ok_n] /= n_len[ok_n]
    normals[~ok_n] = np.array([0.0, 1.0, 0.0], dtype=np.float32)

    # Tangents (VEC4: xyz + handedness w)
    tan_c = _find_comp("Tangent")
    tangents: np.ndarray | None = None
    if tan_c is not None and tan_c.array_width >= 3:
        t_slice = np.ascontiguousarray(buf[:, tan_c.byte_offset : tan_c.byte_offset + doc.member_size(tan_c.member_type, tan_c.array_width, None)])
        if tan_c.member_type == MT_BINORMAL_INT8:
            t_raw = t_slice.view("<i1").reshape(v_count, tan_c.array_width).astype(np.float32) / 127.0
        elif tan_c.member_type == MT_BINORMAL_INT16:
            t_raw = t_slice.view("<i2").reshape(v_count, tan_c.array_width).astype(np.float32) / 32767.0
        elif tan_c.member_type == MT_REAL32:
            t_raw = t_slice.view("<f4").reshape(v_count, tan_c.array_width).astype(np.float32, copy=True)
        else:
            t_raw = None
        if t_raw is not None:
            tangents = np.empty((v_count, 4), dtype=np.float32)
            tangents[:, :3] = t_raw[:, :3]
            tangents[:, 3] = np.where(t_raw[:, 3] < 0.0, -1.0, 1.0) if tan_c.array_width >= 4 else 1.0

    # UVs (TextureCoordinates0)
    uv_c = _find_comp("TextureCoordinates", prefix=True)
    if uv_c is not None:
        u_slice = np.ascontiguousarray(buf[:, uv_c.byte_offset : uv_c.byte_offset + doc.member_size(uv_c.member_type, uv_c.array_width, None)])
        if uv_c.member_type == MT_REAL16:
            uvs = u_slice.view("<f2").reshape(v_count, uv_c.array_width)[:, :2].astype(np.float32)
        elif uv_c.member_type == MT_REAL32:
            uvs = u_slice.view("<f4").reshape(v_count, uv_c.array_width)[:, :2].astype(np.float32, copy=True)
        else:
            uvs = np.zeros((v_count, 2), dtype=np.float32)
        uvs = np.nan_to_num(uvs, nan=0.0, posinf=0.0, neginf=0.0)
    else:
        uvs = np.zeros((v_count, 2), dtype=np.float32)

    # Coordinate axis rotation: D2R Y-up (+Z fwd, +X left, +Y up) -> diablo2-web Z-up (+X fwd, +Y left, +Z up)
    if convert_axes:
        positions = _rot_arr3_d2r_to_web(positions)
        normals = _rot_arr3_d2r_to_web(normals)
        if tangents is not None:
            tangents[:, :3] = _rot_arr3_d2r_to_web(tangents[:, :3])

    # Skinning joints & weights (remapped from local BoneBindings[] -> master skeleton indices!)
    bw_c = _find_comp("BoneWeights")
    bi_c = _find_comp("BoneIndices")
    if bw_c is not None and bi_c is not None and bone_binding_names:
        k_raw = min(bw_c.array_width, bi_c.array_width)
        target_k = 4 if k_raw <= 4 else 8
        bw_slice = np.ascontiguousarray(buf[:, bw_c.byte_offset : bw_c.byte_offset + doc.member_size(bw_c.member_type, bw_c.array_width, None)])
        bi_slice = np.ascontiguousarray(buf[:, bi_c.byte_offset : bi_c.byte_offset + doc.member_size(bi_c.member_type, bi_c.array_width, None)])

        if bw_c.member_type in (MT_NORMAL_UINT8, MT_UINT8):
            w_raw = bw_slice.view("<u1").reshape(v_count, bw_c.array_width)[:, :k_raw].astype(np.float32) / 255.0
        elif bw_c.member_type in (MT_NORMAL_UINT16, MT_UINT16):
            w_raw = bw_slice.view("<u2").reshape(v_count, bw_c.array_width)[:, :k_raw].astype(np.float32) / 65535.0
        else:
            w_raw = bw_slice.view("<f4").reshape(v_count, bw_c.array_width)[:, :k_raw].astype(np.float32)

        if bi_c.member_type in (MT_UINT8, MT_INT8):
            j_local = bi_slice.view("<u1").reshape(v_count, bi_c.array_width)[:, :k_raw].astype(np.int32)
        elif bi_c.member_type in (MT_UINT16, MT_INT16):
            j_local = bi_slice.view("<u2").reshape(v_count, bi_c.array_width)[:, :k_raw].astype(np.int32)
        else:
            j_local = bi_slice.view("<i4").reshape(v_count, bi_c.array_width)[:, :k_raw].astype(np.int32)

        # Build local_idx -> master skeleton index LUT
        lut = np.zeros(max(256, len(bone_binding_names) + 1), dtype=np.uint16)
        if skeleton_bone_map is not None:
            lower_map = {k.lower(): v for k, v in skeleton_bone_map.items()}
            for li, bname in enumerate(bone_binding_names):
                skel_idx = skeleton_bone_map.get(bname)
                if skel_idx is None:
                    skel_idx = lower_map.get(bname.lower(), 0)
                lut[li] = skel_idx
        else:
            for li in range(len(bone_binding_names)):
                lut[li] = li

        j_clamped = np.clip(j_local, 0, len(bone_binding_names) - 1)
        j_mapped = lut[j_clamped]
        w_raw = np.maximum(w_raw, 0.0)
        w_sums = w_raw.sum(axis=1)
        zero_m = w_sums <= 1e-6
        if np.any(zero_m):
            w_raw[zero_m] = 0.0
            w_raw[zero_m, 0] = 1.0
            w_sums = w_raw.sum(axis=1)
        w_norm = (w_raw / w_sums[:, None]).astype(np.float32)

        joints = np.zeros((v_count, target_k), dtype=np.uint16)
        weights = np.zeros((v_count, target_k), dtype=np.float32)
        joints[:, :k_raw] = j_mapped
        weights[:, :k_raw] = w_norm
    else:
        joints = np.zeros((v_count, 4), dtype=np.uint16)
        weights = np.zeros((v_count, 4), dtype=np.float32)

    return positions, normals, uvs, tangents, joints, weights


def load_native_gr2_skeleton(
    raw_bytes: bytes, *, convert_axes: bool = True, bitknit_bin: Path | None = None
) -> Gr2Skeleton:
    doc = Gr2Document(raw_bytes, bitknit_bin=bitknit_bin)
    skel = extract_native_skeleton(doc, convert_axes=convert_axes)
    if skel is None:
        raise ValueError("GR2 file contains no Skeletons")
    return skel


def load_native_gr2_model(
    raw_bytes: bytes,
    *,
    external_skeleton: Gr2Skeleton | None = None,
    convert_axes: bool = True,
    bitknit_bin: Path | None = None,
) -> NativeGr2ModelBundle:
    doc = Gr2Document(raw_bytes, bitknit_bin=bitknit_bin)
    embedded_skel = extract_native_skeleton(doc, convert_axes=convert_axes)
    skeleton = external_skeleton if external_skeleton is not None else embedded_skel
    skel_bone_map = {b.name: i for i, b in enumerate(skeleton.bones)} if skeleton is not None else None

    mats_by_ref, mats_by_name = _extract_materials(doc)
    root = doc.read_object(doc.root_object, doc.root_type)
    mesh_refs, mesh_type = root.get("Meshes", ([], None))
    if not mesh_refs or mesh_type is None:
        raise ValueError("GR2 model contains no Meshes")

    submeshes: list[Gr2Submesh] = []
    raw_names: list[str] = []
    used_materials: dict[str, Gr2MaterialMaps] = dict(mats_by_name)

    for m_idx, mref in enumerate(mesh_refs):
        mo = doc.read_object(mref, mesh_type)
        mname = str(mo.get("Name") or f"mesh_{m_idx}")
        raw_names.append(mname)

        # Read ExtendedData.VertexScale (defaults to 1.0 for unquantized MT_REAL32 meshes)
        vertex_scale = 1.0
        ed_ref, ed_type = mo.get("ExtendedData", (None, None))
        if ed_ref is not None and ed_type is not None:
            ed_obj = doc.read_object(ed_ref, ed_type)
            vs = ed_obj.get("VertexScale")
            if isinstance(vs, (int, float)) and math.isfinite(float(vs)) and float(vs) > 0.0:
                vertex_scale = float(vs)

        # Vertex data
        pvd_ref, pvd_type = mo.get("PrimaryVertexData", (None, None))
        if pvd_ref is None or pvd_type is None:
            continue
        pvd = doc.read_object(pvd_ref, pvd_type)
        v_cnt, v_ref, v_type = pvd.get("Vertices", (0, None, None))
        if v_cnt <= 0 or v_ref is None or v_type is None:
            continue

        # Bone bindings
        bb_cnt, bb_ref, bb_type = mo.get("BoneBindings", (0, None, None))
        bone_binding_names = [
            str(bb.get("BoneName") or f"bone_{bi}")
            for bi, bb in enumerate(doc.iter_struct_array(bb_cnt, bb_ref, bb_type))
        ]

        # Material bindings
        mb_cnt, mb_ref, mb_type = mo.get("MaterialBindings", (0, None, None))
        mat_slots: list[Gr2MaterialMaps] = []
        for bi, mb in enumerate(doc.iter_struct_array(mb_cnt, mb_ref, mb_type)):
            mat_ptr, _ = mb.get("Material", (None, None))
            info = mats_by_ref.get(mat_ptr) if mat_ptr is not None else None
            if info is None:
                info = Gr2MaterialMaps(name=f"mat_{m_idx}_{bi}")
            mat_slots.append(info)
            used_materials.setdefault(info.name, info)

        # Topology (Indices16 or Indices + Groups)
        pt_ref, pt_type = mo.get("PrimaryTopology", (None, None))
        if pt_ref is None or pt_type is None:
            continue
        pt = doc.read_object(pt_ref, pt_type)
        i16_cnt, i16_ref, _ = pt.get("Indices16", (0, None, None))
        i32_cnt, i32_ref, _ = pt.get("Indices", (0, None, None))
        if i16_cnt > 0 and i16_ref is not None:
            isec, ioff = i16_ref
            indices_all = np.frombuffer(
                doc.sections_orig[isec], dtype="<u2", count=i16_cnt, offset=ioff
            ).astype(np.uint32)
        elif i32_cnt > 0 and i32_ref is not None:
            isec, ioff = i32_ref
            indices_all = np.frombuffer(
                doc.sections_orig[isec], dtype="<u4", count=i32_cnt, offset=ioff
            ).astype(np.uint32, copy=True)
        else:
            continue

        positions, normals, uvs, tangents, joints, weights = _decode_vertex_stream(
            doc, v_cnt, v_ref, v_type, vertex_scale, bone_binding_names, skel_bone_map, convert_axes
        )
        is_skinned = bool(bone_binding_names) and (skeleton is not None)

        g_cnt, g_ref, g_type = pt.get("Groups", (0, None, None))
        groups = doc.iter_struct_array(g_cnt, g_ref, g_type)
        if not groups:
            mat_name = mat_slots[0].name if mat_slots else "default"
            submeshes.append(
                Gr2Submesh(
                    name=mname,
                    material_name=mat_name,
                    positions=positions,
                    normals=normals,
                    uvs=uvs,
                    tangents=tangents,
                    joints=joints,
                    weights=weights,
                    indices=indices_all,
                )
            )
            continue

        for gi, grp in enumerate(groups):
            tri_first = int(grp.get("TriFirst", 0))
            tri_count = int(grp.get("TriCount", 0))
            mat_idx = int(grp.get("MaterialIndex", 0))
            if tri_count <= 0:
                continue
            start = tri_first * 3
            end = min(indices_all.size, (tri_first + tri_count) * 3)
            grp_idx = indices_all[start:end]
            if grp_idx.size < 3:
                continue
            # Compact group vertices so each material group has its own tight vertex buffer
            used_v, inv_idx = np.unique(grp_idx, return_inverse=True)
            mat_name = (
                mat_slots[mat_idx].name
                if 0 <= mat_idx < len(mat_slots)
                else (mat_slots[0].name if mat_slots else "default")
            )
            sm_name = mname if len(groups) == 1 else f"{mname}__{mat_name}"
            submeshes.append(
                Gr2Submesh(
                    name=sm_name,
                    material_name=mat_name,
                    positions=positions[used_v].copy(),
                    normals=normals[used_v].copy(),
                    uvs=uvs[used_v].copy(),
                    tangents=tangents[used_v].copy() if tangents is not None else None,
                    joints=joints[used_v].copy() if is_skinned else np.zeros((used_v.size, 4), dtype=np.uint16),
                    weights=weights[used_v].copy() if is_skinned else np.zeros((used_v.size, 4), dtype=np.float32),
                    indices=inv_idx.astype(np.uint32),
                )
            )

    if not submeshes:
        raise ValueError("GR2 model yielded 0 valid submeshes")
    return NativeGr2ModelBundle(
        model=Gr2Model(submeshes=submeshes, skeleton=skeleton),
        materials=used_materials,
        raw_mesh_names=raw_names,
    )


# ---------------------------------------------------------------------------
# Granny2 Animation Curve Decompression & B-spline Evaluation
# ---------------------------------------------------------------------------

_INV_SQRT2 = 0.7071067811865476
_QUAT_SO_TABLE: tuple[tuple[float, float], ...] = (
    (_INV_SQRT2 * 2.0, -_INV_SQRT2),
    (_INV_SQRT2 * 1.0, -_INV_SQRT2 * 0.5),
    (_INV_SQRT2 * 0.5, -_INV_SQRT2 * 0.75),
    (_INV_SQRT2 * 0.5, -_INV_SQRT2 * 0.25),
    (_INV_SQRT2 * 0.5, _INV_SQRT2 * 0.25),
    (_INV_SQRT2 * 0.25, -_INV_SQRT2 * 0.250),
    (_INV_SQRT2 * 0.25, -_INV_SQRT2 * 0.125),
    (_INV_SQRT2 * 0.25, 0.0),
    (-_INV_SQRT2 * 2.0, _INV_SQRT2),
    (-_INV_SQRT2 * 1.0, _INV_SQRT2 * 0.5),
    (-_INV_SQRT2 * 0.5, _INV_SQRT2 * 0.75),
    (-_INV_SQRT2 * 0.5, _INV_SQRT2 * 0.25),
    (-_INV_SQRT2 * 0.5, -_INV_SQRT2 * 0.25),
    (-_INV_SQRT2 * 0.25, _INV_SQRT2 * 0.250),
    (-_INV_SQRT2 * 0.25, _INV_SQRT2 * 0.125),
    (-_INV_SQRT2 * 0.25, 0.0),
)


def _float_from_high_u16(val: int) -> float:
    return float(struct.unpack("<f", struct.pack("<I", (val & 0xFFFF) << 16))[0])


def _decode_d4n_quats(
    ctrl_vals: np.ndarray, scale_entries: int, is_16bit: bool
) -> np.ndarray:
    n = ctrl_vals.shape[0]
    qmax = 32767.0 if is_16bit else 127.0
    mask_val = 0x7FFF if is_16bit else 0x7F
    sign_bit = 0x8000 if is_16bit else 0x80
    hi_shift1 = 14 if is_16bit else 6
    hi_shift2 = 15 if is_16bit else 7

    scales = np.empty(4, dtype=np.float64)
    offsets = np.empty(4, dtype=np.float64)
    e = int(scale_entries)
    for c in range(4):
        idx = e & 0xF
        e >>= 4
        scales[c] = _QUAT_SO_TABLE[idx][0] / qmax
        offsets[c] = _QUAT_SO_TABLE[idx][1]

    out = np.empty((n, 4), dtype=np.float64)
    c0 = ctrl_vals[:, 0]
    c1 = ctrl_vals[:, 1]
    c2 = ctrl_vals[:, 2]
    miss_neg = (c0 & sign_bit) != 0
    miss_idx = (((c1 >> hi_shift1) & 0x2) | (c2 >> hi_shift2)).astype(np.int64)
    v0 = (c0 & mask_val).astype(np.float64)
    v1 = (c1 & mask_val).astype(np.float64)
    v2 = (c2 & mask_val).astype(np.float64)

    for i in range(n):
        mi = int(miss_idx[i])
        d0 = (mi + 1) & 3
        d1 = (mi + 2) & 3
        d2 = (mi + 3) & 3
        x0 = offsets[d0] + scales[d0] * v0[i]
        x1 = offsets[d1] + scales[d1] * v1[i]
        x2 = offsets[d2] + scales[d2] * v2[i]
        out[i, d0] = x0
        out[i, d1] = x1
        out[i, d2] = x2
        rem = math.sqrt(max(0.0, 1.0 - (x0 * x0 + x1 * x1 + x2 * x2)))
        out[i, mi] = -rem if miss_neg[i] else rem
    return out


def _eval_bspline_samples(
    knots: np.ndarray,
    controls: np.ndarray,
    degree: int,
    sample_times: np.ndarray,
    *,
    is_quat: bool = False,
) -> np.ndarray:
    """Evaluate a Granny2 degree 0/1/2/3 B-spline curve at `sample_times`."""
    m = knots.shape[0]
    dim = controls.shape[1]
    n_t = sample_times.shape[0]
    if m == 0:
        return np.zeros((n_t, dim), dtype=np.float32)
    if m == 1 or degree <= 0:
        idx = np.clip(np.searchsorted(knots, sample_times, side="right") - 1, 0, m - 1)
        out = controls[idx].astype(np.float32, copy=True)
        return out

    # Align adjacent quaternion control points to same hemisphere to prevent 180-deg flip spikes
    ctrls = controls.astype(np.float64, copy=True)
    if is_quat and m > 1:
        for i in range(1, m):
            if float(np.dot(ctrls[i - 1], ctrls[i])) < 0.0:
                ctrls[i] = -ctrls[i]

    out = np.empty((n_t, dim), dtype=np.float64)
    # Clamped knot indices per Granny2 convention: index = first knot > t (or m-1)
    for si in range(n_t):
        t = float(sample_times[si])
        if t <= float(knots[0]):
            out[si] = ctrls[0]
            continue
        if t >= float(knots[-1]):
            out[si] = ctrls[-1]
            continue
        ki = int(np.searchsorted(knots, t, side="right"))
        if ki >= m:
            ki = m - 1

        if degree == 1:
            k0 = max(0, ki - 1)
            k1 = ki
            denom = float(knots[k1] - knots[k0])
            u = (t - float(knots[k0])) / denom if abs(denom) > 1e-12 else 0.0
            out[si] = (1.0 - u) * ctrls[k0] + u * ctrls[k1]
        elif degree == 2:
            ti_2 = float(knots[max(0, ki - 2)])
            ti_1 = float(knots[max(0, ki - 1)])
            ti = float(knots[ki])
            ti1 = float(knots[min(m - 1, ki + 1)])
            p_2 = ctrls[max(0, ki - 2)]
            p_1 = ctrls[max(0, ki - 1)]
            p0 = ctrls[ki]
            l0 = (t - ti_1) / (ti - ti_1) if abs(ti - ti_1) > 1e-12 else 0.0
            l1_1 = (t - ti_2) / (ti - ti_2) if abs(ti - ti_2) > 1e-12 else 0.0
            l1_2 = (t - ti_1) / (ti1 - ti_1) if abs(ti1 - ti_1) > 1e-12 else 0.0
            c2_plus_c1 = (l1_1 + l0) - l0 * l1_1
            c0 = l0 * l1_2
            c1 = c2_plus_c1 - c0
            c2 = 1.0 - c2_plus_c1
            out[si] = c2 * p_2 + c1 * p_1 + c0 * p0
        else:
            # General Cox-de Boor / de Boor for degree >= 3
            p = degree
            d_pts = [ctrls[min(max(ki - p + r, 0), m - 1)].copy() for r in range(p + 1)]
            k_ext = [float(knots[min(max(ki - p + r, 0), m - 1)]) for r in range(2 * p)]
            for r in range(1, p + 1):
                for j in range(p, r - 1, -1):
                    left_k = k_ext[j - 1]
                    right_k = k_ext[j + p - r]
                    denom = right_k - left_k
                    alpha = (t - left_k) / denom if abs(denom) > 1e-12 else 0.0
                    d_pts[j] = (1.0 - alpha) * d_pts[j - 1] + alpha * d_pts[j]
            out[si] = d_pts[p]

    if is_quat:
        norms = np.linalg.norm(out, axis=1, keepdims=True)
        valid = norms[:, 0] > 1e-8
        out[valid] /= norms[valid]
        out[~valid] = np.array([0.0, 0.0, 0.0, 1.0], dtype=np.float64)
    return out.astype(np.float32)


def _decode_curve(
    doc: Gr2Document,
    curve_inline_ref: tuple[int, int] | None,
    curve_inline_type: tuple[int, int] | None,
    expected_dim: int,
    sample_times: np.ndarray,
) -> np.ndarray | None:
    """
    Decode a Granny2 `PositionCurve`/`OrientationCurve`/`ScaleShearCurve` inline struct and
    return sampled `(len(sample_times), out_dim)` float32 values, or `None` if identity.
    For `expected_dim == 9` (ScaleShear), returns 3-component `(sx, sy, sz)` diagonal scale.
    """
    if curve_inline_ref is None or curve_inline_type is None:
        return None
    curve_wrap = doc.read_object(curve_inline_ref, curve_inline_type)
    cd_ref, cd_type = curve_wrap.get("CurveData", (None, None))
    if cd_ref is None or cd_type is None:
        return None
    csec, coff = cd_ref
    if coff + 2 > len(doc.sections_orig[csec]):
        return None
    fmt = int(doc.sections_orig[csec][coff])
    degree = int(doc.sections_orig[csec][coff + 1])

    # Format 2: DaIdentity -> omit track channel so glTF keeps rest pose (or returns None)
    if fmt == 2:
        return None

    cd = doc.read_object(cd_ref, cd_type)
    n_t = sample_times.shape[0]
    is_quat = expected_dim == 4

    def _to_scale3(arr9: np.ndarray) -> np.ndarray:
        # Extract diagonal (m00, m11, m22) from 9-element ScaleShear matrix
        return np.stack([arr9[:, 0], arr9[:, 4], arr9[:, 8]], axis=-1).astype(np.float32)

    # Constant formats: 3=DaConstant32f, 4=D3Constant32f, 5=D4Constant32f
    if fmt in (4, 5):
        vals = cd.get("Controls")
        if vals is None:
            return None
        v = np.asarray(vals, dtype=np.float32).reshape(1, -1)
        if is_quat:
            n = float(np.linalg.norm(v))
            v = v / n if n > 1e-8 else np.array([[0.0, 0.0, 0.0, 1.0]], dtype=np.float32)
        return np.repeat(v, n_t, axis=0)

    if fmt == 3:  # DaConstant32f
        cnt, aref, _ = cd.get("Controls", (0, None, None))
        if cnt <= 0 or aref is None:
            return None
        vals = np.frombuffer(doc.sections_orig[aref[0]], dtype="<f4", count=cnt, offset=aref[1])
        if expected_dim == 9 and cnt >= 9:
            return np.repeat(_to_scale3(vals[:9].reshape(1, 9)), n_t, axis=0)
        if cnt >= expected_dim:
            return np.repeat(vals[:expected_dim].reshape(1, expected_dim), n_t, axis=0)
        return None

    # Format 0: DaKeyframes32f
    if fmt == 0:
        dim = int(cd.get("Dimension", expected_dim)) or expected_dim
        cnt, aref, _ = cd.get("Controls", (0, None, None))
        if cnt <= 0 or aref is None or dim <= 0:
            return None
        frames = cnt // dim
        if frames <= 0:
            return None
        ctrls = np.frombuffer(doc.sections_orig[aref[0]], dtype="<f4", count=frames * dim, offset=aref[1]).reshape(frames, dim)
        knots = np.linspace(0.0, float(sample_times[-1]), frames, dtype=np.float64)
        res = _eval_bspline_samples(knots, ctrls, degree, sample_times, is_quat=is_quat)
        return _to_scale3(res) if expected_dim == 9 and dim == 9 else res

    # Format 1: DaK32fC32f
    if fmt == 1:
        k_cnt, k_ref, _ = cd.get("Knots", (0, None, None))
        c_cnt, c_ref, _ = cd.get("Controls", (0, None, None))
        if k_cnt <= 0 or k_ref is None or c_cnt <= 0 or c_ref is None:
            return None
        dim = c_cnt // k_cnt
        if dim <= 0:
            return None
        knots = np.frombuffer(doc.sections_orig[k_ref[0]], dtype="<f4", count=k_cnt, offset=k_ref[1]).astype(np.float64)
        ctrls = np.frombuffer(doc.sections_orig[c_ref[0]], dtype="<f4", count=k_cnt * dim, offset=c_ref[1]).reshape(k_cnt, dim)
        res = _eval_bspline_samples(knots, ctrls, degree, sample_times, is_quat=is_quat)
        return _to_scale3(res) if expected_dim == 9 and dim == 9 else res

    # Formats 6, 7: DaK16uC16u / DaK8uC8u
    if fmt in (6, 7):
        dt = "<u2" if fmt == 6 else "<u1"
        oo = _float_from_high_u16(int(cd.get("OneOverKnotScaleTrunc", 0)))
        so_cnt, so_ref, _ = cd.get("ControlScaleOffsets", (0, None, None))
        kc_cnt, kc_ref, _ = cd.get("KnotsControls", (0, None, None))
        if oo == 0.0 or so_cnt < 2 or so_ref is None or kc_cnt <= 0 or kc_ref is None:
            return None
        dim = so_cnt // 2
        frames = kc_cnt // (1 + dim)
        if frames <= 0:
            return None
        so = np.frombuffer(doc.sections_orig[so_ref[0]], dtype="<f4", count=so_cnt, offset=so_ref[1])
        scales, offsets = so[:dim], so[dim : 2 * dim]
        kc = np.frombuffer(doc.sections_orig[kc_ref[0]], dtype=dt, count=kc_cnt, offset=kc_ref[1])
        knots = kc[:frames].astype(np.float64) / oo
        ctrls = kc[frames : frames + frames * dim].reshape(frames, dim).astype(np.float64) * scales + offsets
        res = _eval_bspline_samples(knots, ctrls, degree, sample_times, is_quat=is_quat)
        return _to_scale3(res) if expected_dim == 9 and dim == 9 else res

    # Formats 8, 9: D4nK16uC15u / D4nK8uC7u (quantized unit quaternions)
    if fmt in (8, 9):
        is16 = fmt == 8
        dt = "<u2" if is16 else "<u1"
        oo = float(cd.get("OneOverKnotScale", 0.0))
        so_entries = int(cd.get("ScaleOffsetTableEntries", 0))
        kc_cnt, kc_ref, _ = cd.get("KnotsControls", (0, None, None))
        frames = kc_cnt // 4
        if oo == 0.0 or frames <= 0 or kc_ref is None:
            return None
        kc = np.frombuffer(doc.sections_orig[kc_ref[0]], dtype=dt, count=frames * 4, offset=kc_ref[1])
        knots = kc[:frames].astype(np.float64) / oo
        c_raw = kc[frames : frames * 4].reshape(frames, 3)
        quats = _decode_d4n_quats(c_raw, so_entries, is16)
        return _eval_bspline_samples(knots, quats, degree, sample_times, is_quat=True)

    # Formats 10, 11: D3K16uC16u / D3K8uC8u (3D position curves)
    if fmt in (10, 11):
        dt = "<u2" if fmt == 10 else "<u1"
        oo = _float_from_high_u16(int(cd.get("OneOverKnotScaleTrunc", 0)))
        kc_cnt, kc_ref, _ = cd.get("KnotsControls", (0, None, None))
        frames = kc_cnt // 4
        if oo == 0.0 or frames <= 0 or kc_ref is None:
            return None
        cs = np.asarray(cd.get("ControlScales", (1.0, 1.0, 1.0)), dtype=np.float64)
        co = np.asarray(cd.get("ControlOffsets", (0.0, 0.0, 0.0)), dtype=np.float64)
        kc = np.frombuffer(doc.sections_orig[kc_ref[0]], dtype=dt, count=frames * 4, offset=kc_ref[1])
        knots = kc[:frames].astype(np.float64) / oo
        ctrls = kc[frames : frames * 4].reshape(frames, 3).astype(np.float64) * cs + co
        return _eval_bspline_samples(knots, ctrls, degree, sample_times, is_quat=False)

    # Formats 12, 14: D9I1K16uC16u / D9I1K8uC8u (uniform 3D scale)
    if fmt in (12, 14):
        dt = "<u2" if fmt == 12 else "<u1"
        oo = _float_from_high_u16(int(cd.get("OneOverKnotScaleTrunc", 0)))
        kc_cnt, kc_ref, _ = cd.get("KnotsControls", (0, None, None))
        frames = kc_cnt // 2
        if oo == 0.0 or frames <= 0 or kc_ref is None:
            return None
        cs = float(cd.get("ControlScale", 1.0))
        co = float(cd.get("ControlOffset", 0.0))
        kc = np.frombuffer(doc.sections_orig[kc_ref[0]], dtype=dt, count=frames * 2, offset=kc_ref[1])
        knots = kc[:frames].astype(np.float64) / oo
        s = (kc[frames : frames * 2].astype(np.float64) * cs + co)[:, None]
        ctrls = np.repeat(s, 3, axis=1)
        return _eval_bspline_samples(knots, ctrls, degree, sample_times, is_quat=False)

    # Formats 13, 15: D9I3K16uC16u / D9I3K8uC8u (diagonal 3D scale)
    if fmt in (13, 15):
        dt = "<u2" if fmt == 13 else "<u1"
        oo = _float_from_high_u16(int(cd.get("OneOverKnotScaleTrunc", 0)))
        kc_cnt, kc_ref, _ = cd.get("KnotsControls", (0, None, None))
        frames = kc_cnt // 4
        if oo == 0.0 or frames <= 0 or kc_ref is None:
            return None
        cs = np.asarray(cd.get("ControlScales", (1.0, 1.0, 1.0)), dtype=np.float64)
        co = np.asarray(cd.get("ControlOffsets", (0.0, 0.0, 0.0)), dtype=np.float64)
        kc = np.frombuffer(doc.sections_orig[kc_ref[0]], dtype=dt, count=frames * 4, offset=kc_ref[1])
        knots = kc[:frames].astype(np.float64) / oo
        ctrls = kc[frames : frames * 4].reshape(frames, 3).astype(np.float64) * cs + co
        return _eval_bspline_samples(knots, ctrls, degree, sample_times, is_quat=False)

    # Formats 16, 17, 18: D3I1K32fC32f / D3I1K16uC16u / D3I1K8uC8u (1-input 3D line curve)
    if fmt in (16, 17, 18):
        dt = "<f4" if fmt == 16 else ("<u2" if fmt == 17 else "<u1")
        oo = (
            float(cd.get("OneOverKnotScale", 1.0))
            if fmt == 16
            else _float_from_high_u16(int(cd.get("OneOverKnotScaleTrunc", 0)))
        )
        kc_cnt, kc_ref, _ = cd.get("KnotsControls", (0, None, None))
        frames = kc_cnt // 2
        if oo == 0.0 or frames <= 0 or kc_ref is None:
            return None
        cs = np.asarray(cd.get("ControlScales", cd.get("ControlScale", (1.0, 1.0, 1.0))), dtype=np.float64)
        co = np.asarray(cd.get("ControlOffsets", cd.get("ControlOffset", (0.0, 0.0, 0.0))), dtype=np.float64)
        if cs.ndim == 0:
            cs = np.repeat(cs, 3)
        if co.ndim == 0:
            co = np.repeat(co, 3)
        kc = np.frombuffer(doc.sections_orig[kc_ref[0]], dtype=dt, count=frames * 2, offset=kc_ref[1])
        knots = kc[:frames].astype(np.float64) / oo
        u = kc[frames : frames * 2].astype(np.float64)[:, None]
        ctrls = u * cs[None, :] + co[None, :]
        return _eval_bspline_samples(knots, ctrls, degree, sample_times, is_quat=False)

    return None


def load_native_gr2_animations(
    raw_bytes: bytes,
    *,
    filter_names: set[str] | None = None,
    root_bone_names: set[str] | None = None,
    sample_fps: float = 20.0,
    convert_axes: bool = True,
    bitknit_bin: Path | None = None,
) -> list[Gr2Animation]:
    """
    Decode all (or `filter_names`-matched) animations from a D2R `.animation` / `combined.animations`
    Granny2 file into `list[Gr2Animation]`.
    """
    doc = Gr2Document(raw_bytes, bitknit_bin=bitknit_bin)
    root = doc.read_object(doc.root_object, doc.root_type)
    anim_refs, anim_type = root.get("Animations", ([], None))
    if not anim_refs or anim_type is None:
        return []

    filter_lower = {n.lower() for n in filter_names} if filter_names is not None else None
    root_bones_lower = {n.lower() for n in root_bone_names} if root_bone_names is not None else {"root"}

    out_anims: list[Gr2Animation] = []
    for a_idx, aref in enumerate(anim_refs):
        ao = doc.read_object(aref, anim_type)
        aname = str(ao.get("Name") or f"anim_{a_idx}")
        if filter_lower is not None and aname.lower() not in filter_lower:
            continue
        duration = float(ao.get("Duration", 0.0))
        if not math.isfinite(duration) or duration <= 0.0:
            duration = 0.0333
        n_samples = max(2, min(120, int(round(duration * sample_fps)) + 1))
        times = np.linspace(0.0, duration, n_samples, dtype=np.float32)

        tg_refs, tg_type = ao.get("TrackGroups", ([], None))
        tracks_by_bone: dict[str, Gr2Track] = {}
        if tg_type is not None:
            for tg_ref in tg_refs:
                tgo = doc.read_object(tg_ref, tg_type)
                tt_cnt, tt_ref, tt_type = tgo.get("TransformTracks", (0, None, None))
                for tr in doc.iter_struct_array(tt_cnt, tt_ref, tt_type):
                    bname = str(tr.get("Name") or "").strip()
                    if not bname:
                        continue
                    pos_c = tr.get("PositionCurve", (None, None))
                    rot_c = tr.get("OrientationCurve", (None, None))
                    scl_c = tr.get("ScaleShearCurve", (None, None))

                    t_arr = _decode_curve(doc, pos_c[0], pos_c[1], 3, times)
                    r_arr = _decode_curve(doc, rot_c[0], rot_c[1], 4, times)
                    s_arr = _decode_curve(doc, scl_c[0], scl_c[1], 9, times)
                    if t_arr is None and r_arr is None and s_arr is None:
                        continue

                    if convert_axes and bname.lower() in root_bones_lower:
                        if t_arr is not None:
                            t_arr = _rot_arr3_d2r_to_web(t_arr)
                        if r_arr is not None:
                            r_arr = _quat_mul_array(_Q_D2R_TO_WEB, r_arr)

                    # Keep first non-empty track per bone (prefer 'root' track group if repeated)
                    if bname not in tracks_by_bone:
                        tracks_by_bone[bname] = Gr2Track(
                            bone_name=bname,
                            times_sec=times,
                            translations=t_arr,
                            rotations=r_arr,
                            scales=s_arr,
                        )

        out_anims.append(
            Gr2Animation(
                name=aname,
                duration_sec=duration,
                tracks=list(tracks_by_bone.values()),
            )
        )
    return out_anims
