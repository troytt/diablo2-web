#!/usr/bin/env python3
"""
Diablo II: Resurrected Granny3D (`.model`, `.skeleton`, `.animation` / `.gr2`) parser
(`tools/d2r-baker/d2r_gr2.py`).

Supports:
  - Direct JSON intermediate payloads (starting with `{`, used by unit tests and pre-dumped workflows).
  - Native GR2 binary files validated against 32-bit (`0xB867B0CA`) / 64-bit (`0x29DE6C3E`) Granny3D
    file magic signatures and decoded via `gr2_dump` (`D2R_GR2_DUMP` or `.tmp/d2r-native/bin/gr2_dump`).

Enforces strict structural & numeric invariants:
  - Rejects truncated headers, bad GR2 magic, and malformed JSON.
  - Validates bone hierarchies (parent bounds, acyclicity) and topologically sorts parent-before-child
    while remapping vertex skinning joint indices to match.
  - Validates finite (`!NaN`, `!Inf`) geometry, matrices, weights, and animation curves.
  - Supports 4- and 8-influence skinning and normalizes vertex weight sums to `1.0` while rejecting
    all-zero or negative weights on skinned meshes.
"""
from __future__ import annotations

import json
import math
import os
import struct
import subprocess
import tempfile
from collections import deque
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np

GR2_MAGIC_32 = 0xB867B0CA
GR2_MAGIC_64 = 0x29DE6C3E
GR2_MAGIC_64_V7 = 0x5E499BE5
GR2_MAGIC_32_ALT = 0xC06CDE29
_VALID_GR2_MAGICS = (GR2_MAGIC_32, GR2_MAGIC_64, GR2_MAGIC_64_V7, GR2_MAGIC_32_ALT)
GR2_MIN_HEADER_SIZE = 32

_REPO_ROOT = Path(__file__).resolve().parents[2]
_DEFAULT_GR2_DUMP_BIN = _REPO_ROOT / ".tmp" / "d2r-native" / "bin" / "gr2_dump"

_IDENTITY_MAT4 = [
    1.0, 0.0, 0.0, 0.0,
    0.0, 1.0, 0.0, 0.0,
    0.0, 0.0, 1.0, 0.0,
    0.0, 0.0, 0.0, 1.0,
]


@dataclass(frozen=True)
class Gr2Bone:
    name: str
    parent_index: int
    rest_translation: tuple[float, float, float]
    rest_rotation: tuple[float, float, float, float]
    rest_scale: tuple[float, float, float]
    inverse_bind_matrix: list[float]


@dataclass(frozen=True)
class Gr2Skeleton:
    bones: list[Gr2Bone]

    def toposort_skeleton(self) -> Gr2Skeleton:
        return toposort_skeleton(self)


@dataclass(frozen=True)
class Gr2Submesh:
    name: str
    material_name: str
    positions: np.ndarray
    normals: np.ndarray
    uvs: np.ndarray
    tangents: np.ndarray | None
    joints: np.ndarray
    weights: np.ndarray
    indices: np.ndarray


@dataclass(frozen=True)
class Gr2Model:
    submeshes: list[Gr2Submesh]
    skeleton: Gr2Skeleton | None


@dataclass(frozen=True)
class Gr2Track:
    bone_name: str
    times_sec: np.ndarray
    translations: np.ndarray | None
    rotations: np.ndarray | None
    scales: np.ndarray | None


@dataclass(frozen=True)
class Gr2Animation:
    name: str
    duration_sec: float
    tracks: list[Gr2Track]


def _pick(mapping: dict[str, Any], *keys: str, default: Any = None) -> Any:
    for k in keys:
        if k in mapping:
            return mapping[k]
    return default


def _as_finite_float_tuple(val: Any, length: int, label: str) -> tuple[float, ...]:
    if not isinstance(val, (list, tuple)) or len(val) != length:
        raise ValueError(f"{label} must have length {length}, got {val!r}")
    out: list[float] = []
    for item in val:
        f = float(item)
        if not math.isfinite(f):
            raise ValueError(f"Non-finite value in {label}: {item!r}")
        out.append(f)
    return tuple(out)


def _as_finite_mat4(val: Any, label: str) -> list[float]:
    if not isinstance(val, (list, tuple)) or len(val) != 16:
        raise ValueError(f"{label} must be a 16-float column-major MAT4, got {val!r}")
    out: list[float] = []
    for item in val:
        f = float(item)
        if not math.isfinite(f):
            raise ValueError(f"Non-finite value in {label}: {item!r}")
        out.append(f)
    return out


def _resolve_gr2_dump_bin(gr2_dump_bin: Path | str | None) -> Path | None:
    if gr2_dump_bin is not None:
        p = Path(gr2_dump_bin).expanduser().resolve()
        return p if p.is_file() else None
    env_bin = os.environ.get("D2R_GR2_DUMP", "").strip()
    if env_bin:
        p = Path(env_bin).expanduser().resolve()
        return p if p.is_file() else None
    return _DEFAULT_GR2_DUMP_BIN if _DEFAULT_GR2_DUMP_BIN.is_file() else None


def _decode_raw_to_dict(raw_bytes: bytes, gr2_dump_bin: Path | None) -> dict[str, Any]:
    if not raw_bytes:
        raise ValueError("Empty GR2 input buffer")

    stripped = raw_bytes.lstrip()
    if stripped.startswith(b"{"):
        try:
            parsed = json.loads(stripped.decode("utf-8"))
        except Exception as exc:
            raise ValueError(f"Invalid GR2 JSON intermediate payload: {exc}") from exc
        if not isinstance(parsed, dict):
            raise ValueError("GR2 JSON payload must be a JSON object")
        return parsed

    if len(raw_bytes) < GR2_MIN_HEADER_SIZE:
        raise ValueError(
            f"Truncated GR2 file: {len(raw_bytes)} bytes < {GR2_MIN_HEADER_SIZE}-byte header"
        )
    magic = struct.unpack_from("<I", raw_bytes, 0)[0]
    if magic not in _VALID_GR2_MAGICS:
        raise ValueError(
            f"Invalid GR2 magic 0x{magic:08x}; expected one of "
            + ", ".join(f"0x{m:08x}" for m in _VALID_GR2_MAGICS)
        )

    resolved = _resolve_gr2_dump_bin(gr2_dump_bin)
    if resolved is None:
        raise RuntimeError(
            "Binary GR2 decoding requires native gr2_dump helper. "
            "Run `bash tools/d2r-baker/bootstrap_native.sh` first."
        )

    with tempfile.TemporaryDirectory(prefix="d2r-gr2-") as tmp:
        in_file = Path(tmp) / "input.gr2"
        in_file.write_bytes(raw_bytes)
        proc = subprocess.run(
            [str(resolved), str(in_file)],
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode != 0:
            raise RuntimeError(
                f"gr2_dump failed (exit {proc.returncode}): {proc.stderr.strip()}"
            )
        try:
            parsed = json.loads(proc.stdout)
        except Exception as exc:
            raise RuntimeError(f"gr2_dump produced invalid JSON: {exc}") from exc
        if not isinstance(parsed, dict):
            raise RuntimeError("gr2_dump output must be a JSON object")
        return parsed


def _toposort_bones_with_remap(bones: list[Gr2Bone]) -> tuple[Gr2Skeleton, dict[int, int]]:
    n = len(bones)
    children: list[list[int]] = [[] for _ in range(n)]
    in_degree = [0] * n

    for idx, bone in enumerate(bones):
        parent = bone.parent_index
        if parent == -1:
            continue
        if parent < -1 or parent >= n:
            raise ValueError(
                f"Out-of-range parent_index {parent} on bone {idx} ({bone.name!r}); bone count={n}"
            )
        if parent == idx:
            raise ValueError(f"Self-referential bone parent on bone {idx} ({bone.name!r})")
        children[parent].append(idx)
        in_degree[idx] = 1

    queue: deque[int] = deque(i for i in range(n) if in_degree[i] == 0)
    order: list[int] = []
    while queue:
        cur = queue.popleft()
        order.append(cur)
        for ch in children[cur]:
            in_degree[ch] -= 1
            if in_degree[ch] == 0:
                queue.append(ch)

    if len(order) != n:
        raise ValueError("Cyclic parent hierarchy detected in GR2 skeleton")

    old_to_new = {old_idx: new_idx for new_idx, old_idx in enumerate(order)}
    sorted_bones: list[Gr2Bone] = []
    for new_idx, old_idx in enumerate(order):
        b = bones[old_idx]
        new_parent = -1 if b.parent_index == -1 else old_to_new[b.parent_index]
        if new_parent >= new_idx:
            raise ValueError(f"Topological sort invariant violated at bone {new_idx}")
        sorted_bones.append(
            Gr2Bone(
                name=b.name,
                parent_index=new_parent,
                rest_translation=b.rest_translation,
                rest_rotation=b.rest_rotation,
                rest_scale=b.rest_scale,
                inverse_bind_matrix=list(b.inverse_bind_matrix),
            )
        )

    return Gr2Skeleton(bones=sorted_bones), old_to_new


def toposort_skeleton(skeleton: Gr2Skeleton) -> Gr2Skeleton:
    """Validate acyclicity/bounds and return a parent-before-child topologically sorted `Gr2Skeleton`."""
    sorted_skel, _ = _toposort_bones_with_remap(skeleton.bones)
    return sorted_skel


def _parse_skeleton_dict(skel_obj: dict[str, Any]) -> tuple[Gr2Skeleton, dict[int, int]]:
    raw_bones = skel_obj.get("bones")
    if not isinstance(raw_bones, list):
        raise ValueError("Skeleton JSON must contain a 'bones' list")

    raw_ibms = _pick(skel_obj, "inverse_bind_matrices", "inverseBindMatrices")
    parsed_ibms: list[list[float]] | None = None
    if raw_ibms is not None:
        if isinstance(raw_ibms, list) and len(raw_ibms) == len(raw_bones) and (
            len(raw_ibms) == 0 or isinstance(raw_ibms[0], (list, tuple))
        ):
            parsed_ibms = [
                _as_finite_mat4(m, f"inverseBindMatrices[{i}]") for i, m in enumerate(raw_ibms)
            ]
        elif isinstance(raw_ibms, list) and len(raw_ibms) == len(raw_bones) * 16:
            parsed_ibms = [
                _as_finite_mat4(raw_ibms[i * 16 : (i + 1) * 16], f"inverseBindMatrices[{i}]")
                for i in range(len(raw_bones))
            ]
        else:
            raise ValueError(
                f"inverseBindMatrices length mismatch for {len(raw_bones)} bones"
            )

    bones: list[Gr2Bone] = []
    for idx, entry in enumerate(raw_bones):
        if not isinstance(entry, dict):
            raise ValueError(f"Bone {idx} must be an object")
        name = str(entry.get("name", f"bone_{idx}"))
        parent_raw = _pick(entry, "parent_index", "parentIndex", default=-1)
        parent_index = int(parent_raw)
        rt = _as_finite_float_tuple(
            _pick(entry, "rest_translation", "restTranslation", default=[0.0, 0.0, 0.0]),
            3,
            f"bones[{idx}].rest_translation",
        )
        rr = _as_finite_float_tuple(
            _pick(entry, "rest_rotation", "restRotation", default=[0.0, 0.0, 0.0, 1.0]),
            4,
            f"bones[{idx}].rest_rotation",
        )
        rs = _as_finite_float_tuple(
            _pick(entry, "rest_scale", "restScale", default=[1.0, 1.0, 1.0]),
            3,
            f"bones[{idx}].rest_scale",
        )
        ibm_raw = _pick(entry, "inverse_bind_matrix", "inverseBindMatrix")
        if ibm_raw is not None:
            ibm = _as_finite_mat4(ibm_raw, f"bones[{idx}].inverse_bind_matrix")
        elif parsed_ibms is not None:
            ibm = parsed_ibms[idx]
        else:
            ibm = list(_IDENTITY_MAT4)

        bones.append(
            Gr2Bone(
                name=name,
                parent_index=parent_index,
                rest_translation=(rt[0], rt[1], rt[2]),
                rest_rotation=(rr[0], rr[1], rr[2], rr[3]),
                rest_scale=(rs[0], rs[1], rs[2]),
                inverse_bind_matrix=ibm,
            )
        )

    return _toposort_bones_with_remap(bones)


def _as_finite_array(val: Any, shape_tail: tuple[int, ...], dtype: np.dtype[Any], label: str) -> np.ndarray:
    arr = np.asarray(val, dtype=dtype)
    expected_ndim = 1 + len(shape_tail)
    if arr.ndim != expected_ndim or arr.shape[1:] != shape_tail:
        raise ValueError(f"{label} must have shape (N, {', '.join(map(str, shape_tail))}), got {arr.shape}")
    if np.issubdtype(arr.dtype, np.floating) and not np.isfinite(arr).all():
        raise ValueError(f"Non-finite values in {label}")
    return arr


def _pad_influences(arr: np.ndarray, target_k: int) -> np.ndarray:
    if arr.shape[1] == target_k:
        return arr
    out = np.zeros((arr.shape[0], target_k), dtype=arr.dtype)
    out[:, : arr.shape[1]] = arr
    return out


def _parse_submesh(
    sm_obj: dict[str, Any],
    idx: int,
    bone_count: int | None,
    bone_remap: dict[int, int] | None,
) -> Gr2Submesh:
    name = str(sm_obj.get("name", f"submesh_{idx}"))
    material_name = str(_pick(sm_obj, "material_name", "materialName", default="default"))

    raw_pos = sm_obj.get("positions")
    if raw_pos is None:
        raise ValueError(f"Submesh {name!r} missing positions")
    positions = _as_finite_array(raw_pos, (3,), np.dtype(np.float32), f"{name}.positions")
    n_verts = positions.shape[0]
    if n_verts == 0:
        raise ValueError(f"Submesh {name!r} has 0 vertices")

    raw_nrm = sm_obj.get("normals")
    if raw_nrm is not None:
        normals = _as_finite_array(raw_nrm, (3,), np.dtype(np.float32), f"{name}.normals")
        if normals.shape[0] != n_verts:
            raise ValueError(f"{name}.normals vertex count {normals.shape[0]} != {n_verts}")
    else:
        normals = np.zeros((n_verts, 3), dtype=np.float32)
        normals[:, 2] = 1.0

    raw_uv = sm_obj.get("uvs")
    if raw_uv is not None:
        uvs = _as_finite_array(raw_uv, (2,), np.dtype(np.float32), f"{name}.uvs")
        if uvs.shape[0] != n_verts:
            raise ValueError(f"{name}.uvs vertex count {uvs.shape[0]} != {n_verts}")
    else:
        uvs = np.zeros((n_verts, 2), dtype=np.float32)

    raw_tan = sm_obj.get("tangents")
    tangents: np.ndarray | None = None
    if raw_tan is not None:
        tangents = _as_finite_array(raw_tan, (4,), np.dtype(np.float32), f"{name}.tangents")
        if tangents.shape[0] != n_verts:
            raise ValueError(f"{name}.tangents vertex count {tangents.shape[0]} != {n_verts}")

    raw_idx = sm_obj.get("indices")
    if raw_idx is None:
        raise ValueError(f"Submesh {name!r} missing indices")
    idx_i64 = np.asarray(raw_idx, dtype=np.int64)
    if idx_i64.ndim != 1 or idx_i64.size == 0:
        raise ValueError(f"{name}.indices must be a non-empty 1D array")
    if (idx_i64 < 0).any() or (idx_i64 >= n_verts).any():
        raise ValueError(f"{name}.indices contains out-of-range vertex index (n_verts={n_verts})")
    indices = idx_i64.astype(np.uint32)

    raw_joints = sm_obj.get("joints")
    raw_weights = sm_obj.get("weights")
    is_skinned = (bone_count is not None and bone_count > 0) or (raw_weights is not None) or (raw_joints is not None)

    if not is_skinned:
        joints = np.zeros((n_verts, 4), dtype=np.uint16)
        weights = np.zeros((n_verts, 4), dtype=np.float32)
    else:
        if raw_joints is None or raw_weights is None:
            raise ValueError(f"Skinned submesh {name!r} must provide both joints and weights")
        joints_i64 = np.asarray(raw_joints, dtype=np.int64)
        weights_f32 = np.asarray(raw_weights, dtype=np.float32)
        if joints_i64.ndim != 2 or weights_f32.ndim != 2:
            raise ValueError(f"{name}.joints and weights must be 2D arrays")
        if joints_i64.shape[0] != n_verts or weights_f32.shape[0] != n_verts:
            raise ValueError(f"{name}.joints/weights vertex count mismatch vs positions ({n_verts})")
        if joints_i64.shape[1] != weights_f32.shape[1]:
            raise ValueError(f"{name}.joints width {joints_i64.shape[1]} != weights width {weights_f32.shape[1]}")
        k = joints_i64.shape[1]
        if k == 0 or k > 8:
            raise ValueError(f"{name} unsupported influence count {k}; expected 1..8")
        if not np.isfinite(weights_f32).all():
            raise ValueError(f"Non-finite vertex skinning weights in submesh {name!r}")
        if (weights_f32 < 0.0).any():
            raise ValueError(f"Negative vertex skinning weights in submesh {name!r}")

        sums = weights_f32.sum(axis=1)
        if (sums <= 1e-8).any():
            raise ValueError(f"Skinned submesh {name!r} contains vertex with all-zero weights")
        weights_norm = (weights_f32 / sums[:, None]).astype(np.float32)

        if (joints_i64 < 0).any():
            raise ValueError(f"Negative bone joint index in submesh {name!r}")
        if bone_count is not None:
            if (joints_i64 >= bone_count).any():
                raise ValueError(
                    f"Out-of-range bone joint index in submesh {name!r} (bone_count={bone_count})"
                )
            if bone_remap is not None:
                remapped = np.empty_like(joints_i64)
                for old_idx, new_idx in bone_remap.items():
                    remapped[joints_i64 == old_idx] = new_idx
                joints_i64 = remapped

        target_k = 4 if k <= 4 else 8
        joints = _pad_influences(joints_i64.astype(np.uint16), target_k)
        weights = _pad_influences(weights_norm, target_k)

    return Gr2Submesh(
        name=name,
        material_name=material_name,
        positions=positions,
        normals=normals,
        uvs=uvs,
        tangents=tangents,
        joints=joints,
        weights=weights,
        indices=indices,
    )


def _should_use_native_gr2(raw_bytes: bytes, gr2_dump_bin: Path | None) -> bool:
    if not raw_bytes or raw_bytes.lstrip().startswith(b"{"):
        return False
    if len(raw_bytes) < GR2_MIN_HEADER_SIZE:
        return False
    magic = struct.unpack_from("<I", raw_bytes, 0)[0]
    if magic not in _VALID_GR2_MAGICS:
        return False
    # If caller explicitly passed a gr2_dump helper or configured D2R_GR2_DUMP, honour it.
    if gr2_dump_bin is not None or os.environ.get("D2R_GR2_DUMP", "").strip():
        return False
    return True


def load_d2r_gr2_skeleton(raw_bytes: bytes, gr2_dump_bin: Path | None = None) -> Gr2Skeleton:
    """Decode and validate a D2R `.skeleton` (GR2 binary or JSON intermediate) into `Gr2Skeleton`."""
    if _should_use_native_gr2(raw_bytes, gr2_dump_bin):
        from d2r_gr2_native import load_native_gr2_skeleton

        return load_native_gr2_skeleton(raw_bytes)
    obj = _decode_raw_to_dict(raw_bytes, gr2_dump_bin)
    skel_obj = obj["skeleton"] if "skeleton" in obj and isinstance(obj["skeleton"], dict) else obj
    skeleton, _ = _parse_skeleton_dict(skel_obj)
    return skeleton


def load_d2r_gr2_model(raw_bytes: bytes, gr2_dump_bin: Path | None = None) -> Gr2Model:
    """Decode and validate a D2R `.model` (GR2 binary or JSON intermediate) into `Gr2Model`."""
    if _should_use_native_gr2(raw_bytes, gr2_dump_bin):
        from d2r_gr2_native import load_native_gr2_model

        return load_native_gr2_model(raw_bytes).model
    obj = _decode_raw_to_dict(raw_bytes, gr2_dump_bin)

    skeleton: Gr2Skeleton | None = None
    bone_remap: dict[int, int] | None = None
    bone_count: int | None = None
    if obj.get("skeleton") is not None:
        if not isinstance(obj["skeleton"], dict):
            raise ValueError("Model 'skeleton' field must be an object or null")
        skeleton, bone_remap = _parse_skeleton_dict(obj["skeleton"])
        bone_count = len(skeleton.bones)

    raw_submeshes = _pick(obj, "submeshes", "meshes")
    if not isinstance(raw_submeshes, list) or len(raw_submeshes) == 0:
        raise ValueError("GR2 model must contain a non-empty 'submeshes' list")

    submeshes: list[Gr2Submesh] = []
    for idx, sm_obj in enumerate(raw_submeshes):
        if not isinstance(sm_obj, dict):
            raise ValueError(f"Submesh {idx} must be an object")
        submeshes.append(_parse_submesh(sm_obj, idx, bone_count, bone_remap))

    return Gr2Model(submeshes=submeshes, skeleton=skeleton)


def load_d2r_gr2_animation(raw_bytes: bytes, gr2_dump_bin: Path | None = None) -> Gr2Animation:
    """Decode and validate a D2R `.animation` (GR2 binary or JSON intermediate) into `Gr2Animation`."""
    if _should_use_native_gr2(raw_bytes, gr2_dump_bin):
        from d2r_gr2_native import load_native_gr2_animations

        anims = load_native_gr2_animations(raw_bytes)
        if not anims:
            raise ValueError("GR2 animation file contains 0 animations")
        return anims[0]
    obj = _decode_raw_to_dict(raw_bytes, gr2_dump_bin)
    if "animations" in obj and isinstance(obj["animations"], list):
        if not obj["animations"]:
            raise ValueError("Empty 'animations' list in GR2 animation payload")
        obj = obj["animations"][0]
        if not isinstance(obj, dict):
            raise ValueError("Animation entry must be an object")

    name = str(obj.get("name", "animation"))
    duration_sec = float(_pick(obj, "duration_sec", "durationSec", default=0.0))
    if not math.isfinite(duration_sec) or duration_sec < 0.0:
        raise ValueError(f"Invalid animation duration_sec: {duration_sec!r}")

    raw_tracks = obj.get("tracks")
    if not isinstance(raw_tracks, list):
        raise ValueError("GR2 animation must contain a 'tracks' list")

    tracks: list[Gr2Track] = []
    for idx, t_obj in enumerate(raw_tracks):
        if not isinstance(t_obj, dict):
            raise ValueError(f"Track {idx} must be an object")
        bone_name = str(_pick(t_obj, "bone_name", "boneName", default=f"bone_{idx}"))
        raw_times = _pick(t_obj, "times_sec", "timesSec")
        if raw_times is None:
            raise ValueError(f"Track {bone_name!r} missing times_sec")
        times_sec = np.asarray(raw_times, dtype=np.float32)
        if times_sec.ndim != 1 or not np.isfinite(times_sec).all():
            raise ValueError(f"Invalid times_sec in track {bone_name!r}")
        t_len = times_sec.shape[0]

        def _opt_curve(keys: tuple[str, ...], width: int, label: str) -> np.ndarray | None:
            raw_v = _pick(t_obj, *keys)
            if raw_v is None:
                return None
            arr = _as_finite_array(raw_v, (width,), np.dtype(np.float32), f"{bone_name}.{label}")
            if arr.shape[0] != t_len:
                raise ValueError(
                    f"Track {bone_name!r} {label} length {arr.shape[0]} != times_sec length {t_len}"
                )
            return arr

        translations = _opt_curve(("translations",), 3, "translations")
        rotations = _opt_curve(("rotations",), 4, "rotations")
        scales = _opt_curve(("scales",), 3, "scales")
        tracks.append(
            Gr2Track(
                bone_name=bone_name,
                times_sec=times_sec,
                translations=translations,
                rotations=rotations,
                scales=scales,
            )
        )

    return Gr2Animation(name=name, duration_sec=duration_sec, tracks=tracks)
