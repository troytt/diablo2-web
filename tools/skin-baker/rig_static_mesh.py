#!/usr/bin/env python3
"""
Static T-pose mesh -> body rigged to a World of Warcraft character skeleton
(`tools/skin-baker/rig_static_mesh.py`).

Takes a single un-rigged, textured humanoid mesh standing in a T-pose (a `.glb` with one mesh and a
base colour texture) and produces what `convert_wow_m2_to_glb.py` needs to animate it with the
animations of a World of Warcraft character model:

    <out-dir>/body.npz      positions / normals / uvs / joints / weights / triangles in the
                            skeleton's bind pose, plus the relocated bone pivots
    <out-dir>/texture.png   the base colour texture, downscaled

How it works (all lengths in the skeleton's model units: x forward, y left, z up):

  1. The mesh is decimated (texture-aware quadric edge collapse) and scaled to the reference
     model's height.
  2. Skin weights are computed analytically from the landmarks of the config file. A T-pose makes
     the segmentation trivial: the arm chain is a function of |y|, the leg and torso chains of z.
  3. The arms are bent down from the T-pose into the direction the reference skeleton's arms have
     in its bind pose, so the reference animations (rotations relative to that bind pose) apply.
  4. The reference bone pivots are moved onto the mesh's own joints; bones without a landmark keep
     their offset from the nearest ancestor that has one. Proportions of the mesh are kept.

The landmarks are per model and live in a JSON file next to this script (`static/<skin>.json`);
`--preview` writes an image of the bind pose and of the weights to tune them by eye.

Decimation needs the `pymeshlab` package (`pip install pymeshlab`); nothing else in the skin
pipeline does. The source mesh and the game archives are not part of this repository.
"""

from __future__ import annotations

import argparse
import io
import json
import os
import struct
import sys
from typing import Dict, Tuple

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

Image.MAX_IMAGE_PIXELS = None


# ============================================================================
# Source mesh
# ============================================================================

def read_base_colour(glb_path: str, size: int) -> np.ndarray:
    """Base colour texture of the first material as an opaque RGBA array of `size` x `size`."""
    with open(glb_path, "rb") as f:
        blob = f.read()
    if blob[:4] != b"glTF":
        raise SystemExit(f"{glb_path}: not a binary glTF file")
    json_len = struct.unpack_from("<I", blob, 12)[0]
    gltf = json.loads(blob[20:20 + json_len])
    bin_start = 20 + json_len + 8
    material = gltf["materials"][gltf["meshes"][0]["primitives"][0].get("material", 0)]
    tex_index = material["pbrMetallicRoughness"]["baseColorTexture"]["index"]
    view = gltf["bufferViews"][gltf["images"][gltf["textures"][tex_index]["source"]]["bufferView"]]
    start = bin_start + view.get("byteOffset", 0)
    img = Image.open(io.BytesIO(blob[start:start + view["byteLength"]]))
    img.draft("RGB", (size, size))
    return np.asarray(img.convert("RGBA").resize((size, size), Image.LANCZOS))


def decimate(glb_path: str, faces: int) -> Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """
    Texture-aware decimation.

    @returns (positions, uvs, triangles, weld) with one vertex per (position, uv) pair; `weld[i]` is
             the index of the geometric vertex behind vertex i (uv seams share it).
    """
    try:
        import pymeshlab
    except ImportError:
        raise SystemExit("rig_static_mesh.py needs the pymeshlab package for decimation: pip install pymeshlab")
    ms = pymeshlab.MeshSet()
    ms.load_new_mesh(glb_path)
    if not ms.current_mesh().has_wedge_tex_coord():
        ms.compute_texcoord_transfer_vertex_to_wedge()
    ms.meshing_remove_duplicate_vertices()
    ms.meshing_decimation_quadric_edge_collapse_with_texture(
        targetfacenum=faces, qualitythr=0.5, extratcoordw=2.0, preserveboundary=True, boundaryweight=1.0,
        optimalplacement=True, preservenormal=True, planarquadric=True)
    mesh = ms.current_mesh()
    verts = np.asarray(mesh.vertex_matrix(), dtype=np.float64)
    tris = np.asarray(mesh.face_matrix(), dtype=np.int64)
    wedge = np.asarray(mesh.wedge_tex_coord_matrix(), dtype=np.float64).reshape(-1, 2)
    # The importer flips v; undo it so uvs address the image top-down like glTF does.
    wedge = np.stack([wedge[:, 0], 1.0 - wedge[:, 1]], axis=1)
    corner = np.concatenate([tris.reshape(-1, 1).astype(np.float64), np.round(wedge, 6)], axis=1)
    pairs, inverse = np.unique(corner, axis=0, return_inverse=True)
    weld = pairs[:, 0].astype(np.int64)
    return verts[weld], pairs[:, 1:3], inverse.reshape(-1, 3), weld


def to_model_space(positions: np.ndarray, height: float) -> np.ndarray:
    """glTF axes (x left of the figure, y up, z front) -> model axes (x forward, y left, z up), feet at z = 0."""
    out = np.stack([positions[:, 2], positions[:, 0], positions[:, 1]], axis=1)
    out[:, 2] -= out[:, 2].min()
    return out * (height / out[:, 2].max())


def vertex_normals(positions: np.ndarray, tris: np.ndarray, weld: np.ndarray) -> np.ndarray:
    """Area-weighted normals, shared across uv seams."""
    face = np.cross(positions[tris[:, 1]] - positions[tris[:, 0]], positions[tris[:, 2]] - positions[tris[:, 0]])
    acc = np.zeros((int(weld.max()) + 1, 3))
    for k in range(3):
        np.add.at(acc, weld[tris[:, k]], face)
    normals = acc[weld]
    length = np.linalg.norm(normals, axis=1, keepdims=True)
    return np.where(length > 1e-12, normals / np.maximum(length, 1e-12), np.array([0.0, 0.0, 1.0]))


# ============================================================================
# Rigging
# ============================================================================

def smooth(x: np.ndarray, lo: float, hi: float) -> np.ndarray:
    t = np.clip((x - lo) / (hi - lo), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def rotation_between(a: np.ndarray, b: np.ndarray) -> Tuple[np.ndarray, float]:
    """(axis, angle) of the shortest rotation taking direction a to direction b."""
    a = a / np.linalg.norm(a)
    b = b / np.linalg.norm(b)
    axis = np.cross(a, b)
    s = float(np.linalg.norm(axis))
    if s < 1e-9:
        return np.array([1.0, 0.0, 0.0]), 0.0
    return axis / s, float(np.arctan2(s, float(a @ b)))


def rotate(v: np.ndarray, axis: np.ndarray, angle: np.ndarray) -> np.ndarray:
    """Rows of v rotated about `axis` by their own angle."""
    c, s = np.cos(angle)[:, None], np.sin(angle)[:, None]
    return v * c + np.cross(axis, v) * s + axis * (v @ axis)[:, None] * (1.0 - c)


def rotate_point(p: np.ndarray, centre: np.ndarray, axis: np.ndarray, angle: float) -> np.ndarray:
    return centre + rotate((p - centre)[None], axis, np.array([angle]))[0]


def rig(positions: np.ndarray, uvs: np.ndarray, texture: np.ndarray, ref_pivots: np.ndarray, cfg: dict
        ) -> Tuple[np.ndarray, np.ndarray, Dict[int, np.ndarray]]:
    """
    @param positions - T-pose vertices in model space.
    @returns (bind pose vertices, weights (vertices x bones), pivots of the bones that have a landmark)
    """
    bones = cfg["bones"]
    n, n_bones = len(positions), len(ref_pivots)
    y, z = positions[:, 1], positions[:, 2]
    ay = np.abs(y)
    side = (y < 0).astype(np.int64)  # 0 left, 1 right

    # Hair hangs beside the neck and shoulders but must follow the head rigidly; it is told apart by
    # the colour of the texture under each vertex.
    th, tw = texture.shape[:2]
    texel = texture[np.clip((uvs[:, 1] * th).astype(np.int64), 0, th - 1),
                    np.clip((uvs[:, 0] * tw).astype(np.int64), 0, tw - 1)].astype(np.float64)
    hair_cfg = cfg["hair"]
    ch_hi, ch_lo = hair_cfg["channel_above"]
    hair = ((texel[:, ch_hi] - texel[:, ch_lo]) > hair_cfg["margin"]) & (z > hair_cfg["min_z"]) & (ay < hair_cfg["max_y"])

    # ---- arm chain: a function of |y| in a T-pose ----
    shoulder = np.array(cfg["shoulder"], dtype=np.float64)
    near_body = smooth(z, *cfg["arm_gate_z"])
    w_arm = smooth(ay, *cfg["shoulder_ramp"]) * np.maximum(near_body, smooth(ay, *cfg["arm_clear_y"]))
    w_arm[hair] = 0.0
    w_fore = smooth(ay, cfg["elbow_y"] - cfg["elbow_ramp"], cfg["elbow_y"] + cfg["elbow_ramp"])
    w_hand = smooth(ay, cfg["wrist_y"] - cfg["wrist_ramp"], cfg["wrist_y"] + cfg["wrist_ramp"])

    # ---- leg chains: a function of z; the side is the sign of y below the crotch ----
    w_leg = 1.0 - smooth(z, *cfg["thigh_ramp_z"])
    left = np.where(z < cfg["crotch_z"], (y > 0).astype(np.float64), smooth(y, -cfg["midline_ramp"], cfg["midline_ramp"]))
    knee_z, ankle_z = cfg["knee"][2], cfg["ankle"][2]
    w_calf = 1.0 - smooth(z, knee_z - cfg["knee_ramp"], knee_z + cfg["knee_ramp"])
    w_foot = 1.0 - smooth(z, ankle_z - cfg["ankle_ramp"], ankle_z + cfg["ankle_ramp"])
    w_toe = smooth(positions[:, 0], *cfg["toe_ramp_x"]) * (1.0 - smooth(z, *cfg["toe_gate_z"]))

    # ---- torso chain: bands along z, then neck and head ----
    bands = cfg["torso_bands"]
    torso = np.zeros((n, n_bones))
    for i, (bone, centre) in enumerate(bands):
        w = np.ones(n)
        if i > 0:
            w *= smooth(z, bands[i - 1][1], centre)
        if i + 1 < len(bands):
            w *= 1.0 - smooth(z, centre, bands[i + 1][1])
        torso[:, bone] = w
    w_neck = np.where(hair, 1.0, smooth(z, *cfg["neck_ramp_z"]))
    w_head = np.where(hair, 1.0, smooth(z, *cfg["head_ramp_z"]))
    torso *= (1.0 - w_neck)[:, None]
    torso[:, bones["neck"]] += w_neck * (1.0 - w_head)
    torso[:, bones["head"]] += w_neck * w_head

    body = torso * (1.0 - w_leg)[:, None]
    for s, share in ((0, left), (1, 1.0 - left)):
        wl = w_leg * share
        body[:, bones["thigh"][s]] += wl * (1.0 - w_calf)
        body[:, bones["calf"][s]] += wl * w_calf * (1.0 - w_foot)
        body[:, bones["foot"][s]] += wl * w_calf * w_foot * (1.0 - w_toe)
        body[:, bones["toe"][s]] += wl * w_calf * w_foot * w_toe
    weights = body * (1.0 - w_arm)[:, None]
    for s in (0, 1):
        mine = (side == s) * w_arm
        weights[:, bones["upper_arm"][s]] += mine * (1.0 - w_fore)
        weights[:, bones["forearm"][s]] += mine * w_fore * (1.0 - w_hand)
        weights[:, bones["hand"][s]] += mine * w_fore * w_hand
    weights /= weights.sum(axis=1, keepdims=True)

    # ---- landmark pivots, and the T-pose -> bind pose bend of the arms ----
    pivots: Dict[int, np.ndarray] = {int(k): np.array(v, dtype=np.float64) for k, v in cfg["spine"].items()}
    bind = positions.copy()
    for s, sign in ((0, 1.0), (1, -1.0)):
        mirror = np.array([1.0, sign, 1.0])
        for bone, key in (("thigh", "hip"), ("calf", "knee"), ("foot", "ankle"), ("toe", "toe"), ("clavicle", "clavicle")):
            pivots[bones[bone][s]] = np.array(cfg[key], dtype=np.float64) * mirror
        sh = shoulder * mirror
        elbow = np.array([shoulder[0], cfg["elbow_y"], shoulder[2]]) * mirror
        wrist = np.array([shoulder[0], cfg["wrist_y"], shoulder[2]]) * mirror
        ref_sh, ref_el, ref_wr = (ref_pivots[bones[b][s]] for b in ("upper_arm", "forearm", "hand"))
        mine = side == s
        # Upper arm: each vertex turns about the shoulder by its share of the full angle (a bend,
        # which keeps the shoulder's volume better than blending the two end poses linearly).
        axis, angle = rotation_between(np.array([0.0, sign, 0.0]), ref_el - ref_sh)
        bind[mine] = sh + rotate(bind[mine] - sh, axis, angle * w_arm[mine])
        elbow, wrist = rotate_point(elbow, sh, axis, angle), rotate_point(wrist, sh, axis, angle)
        # Forearm: from the upper arm's direction to the reference forearm's direction, about the elbow.
        axis2, angle2 = rotation_between(elbow - sh, ref_wr - ref_el)
        bind[mine] = elbow + rotate(bind[mine] - elbow, axis2, angle2 * (w_arm * w_fore)[mine])
        wrist = rotate_point(wrist, elbow, axis2, angle2)
        pivots[bones["upper_arm"][s]], pivots[bones["forearm"][s]], pivots[bones["hand"][s]] = sh, elbow, wrist
    return bind, weights, pivots


def relocate_pivots(ref_pivots: np.ndarray, parents: np.ndarray, pivots: Dict[int, np.ndarray],
                    anchors: Dict[int, int]) -> np.ndarray:
    """
    Pivots of every bone: landmark bones as given; the rest keep their reference offset from their
    nearest landmark ancestor (`anchors` overrides which bone a subtree hangs from).
    """
    out = ref_pivots.astype(np.float64).copy()
    for i in range(len(out)):
        if i in pivots:
            out[i] = pivots[i]
            continue
        a = anchors.get(i, int(parents[i]))
        while a >= 0 and a not in pivots:
            a = anchors.get(a, int(parents[a]))
        if a >= 0:
            out[i] = pivots[a] + (ref_pivots[i] - ref_pivots[a])
    return out


def top_influences(weights: np.ndarray, count: int = 4) -> Tuple[np.ndarray, np.ndarray]:
    order = np.argsort(-weights, axis=1)[:, :count]
    w = np.take_along_axis(weights, order, axis=1)
    w = np.where(w < 1e-4, 0.0, w)
    w /= w.sum(axis=1, keepdims=True)
    return np.where(w > 0, order, 0).astype(np.uint16), w.astype(np.float32)


# ============================================================================
# Preview
# ============================================================================

def rasterise(positions: np.ndarray, tris: np.ndarray, yaw_deg: float, size: Tuple[int, int], height: float,
              shade_fn) -> np.ndarray:
    """Orthographic view from the front (yaw 0), turned about z; `shade_fn(tri, l0, l1, l2)` -> RGB."""
    a = np.radians(yaw_deg)
    c, s = np.cos(a), np.sin(a)
    depth_v = positions[:, 0] * c + positions[:, 1] * s
    side_v = -positions[:, 0] * s + positions[:, 1] * c
    w, h = size
    zoom = h / (height * 1.08)
    sx = w / 2 + side_v * zoom
    sy = h - (positions[:, 2] + height * 0.04) * zoom
    img = np.full((h, w, 3), 30, dtype=np.uint8)
    zbuf = np.full((h, w), -1e9)
    for ti, t in enumerate(tris):
        xs, ys, ds = sx[t], sy[t], depth_v[t]
        x0, x1 = int(max(0, np.floor(xs.min()))), int(min(w - 1, np.ceil(xs.max())))
        y0, y1 = int(max(0, np.floor(ys.min()))), int(min(h - 1, np.ceil(ys.max())))
        den = (ys[1] - ys[2]) * (xs[0] - xs[2]) + (xs[2] - xs[1]) * (ys[0] - ys[2])
        if x0 > x1 or y0 > y1 or abs(den) < 1e-12:
            continue
        gx, gy = np.meshgrid(np.arange(x0, x1 + 1) + 0.5, np.arange(y0, y1 + 1) + 0.5)
        l0 = ((ys[1] - ys[2]) * (gx - xs[2]) + (xs[2] - xs[1]) * (gy - ys[2])) / den
        l1 = ((ys[2] - ys[0]) * (gx - xs[2]) + (xs[0] - xs[2]) * (gy - ys[2])) / den
        l2 = 1.0 - l0 - l1
        dd = l0 * ds[0] + l1 * ds[1] + l2 * ds[2]
        sub = zbuf[y0:y1 + 1, x0:x1 + 1]
        ok = (l0 >= 0) & (l1 >= 0) & (l2 >= 0) & (dd > sub)
        if not ok.any():
            continue
        sub[ok] = dd[ok]
        img[y0:y1 + 1, x0:x1 + 1][ok] = np.clip(shade_fn(ti, l0, l1, l2), 0, 255)[ok]
    return img


def write_preview(path: str, bind: np.ndarray, tris: np.ndarray, uvs: np.ndarray, texture: np.ndarray,
                  weights: np.ndarray, height: float) -> None:
    th, tw = texture.shape[:2]
    palette = np.random.default_rng(3).uniform(40, 255, (weights.shape[1], 3))
    bone_colour = weights @ palette

    def textured(ti, l0, l1, l2):
        t = tris[ti]
        uv = l0[..., None] * uvs[t[0]] + l1[..., None] * uvs[t[1]] + l2[..., None] * uvs[t[2]]
        return texture[np.clip((uv[..., 1] * th).astype(np.int64), 0, th - 1),
                       np.clip((uv[..., 0] * tw).astype(np.int64), 0, tw - 1), :3].astype(np.float64)

    def by_bone(ti, l0, l1, l2):
        t = tris[ti]
        return l0[..., None] * bone_colour[t[0]] + l1[..., None] * bone_colour[t[1]] + l2[..., None] * bone_colour[t[2]]

    cells = [rasterise(bind, tris, yaw, (300, 520), height, fn) for fn in (textured, by_bone) for yaw in (0, 90, 180)]
    Image.fromarray(np.concatenate(cells, axis=1), "RGB").save(path)


# ============================================================================
# Entry point
# ============================================================================

def main() -> None:
    import wow_mpq
    import convert_wow_m2_to_glb as wow

    ap = argparse.ArgumentParser()
    ap.add_argument("--source", required=True, help="un-rigged T-pose .glb")
    ap.add_argument("--config", required=True, help="landmark file (static/<skin>.json)")
    ap.add_argument("--out-dir", required=True)
    ap.add_argument("--wow-dir", default=os.environ.get(
        "WOW_335_DIR", os.path.join(os.path.expanduser("~"), "d2-data", "wow-335")))
    ap.add_argument("--preview", help="also write a bind pose / weight image (tuning aid)")
    args = ap.parse_args()

    with open(args.config, encoding="utf-8") as f:
        cfg = json.load(f)
    ref = wow.load_model(wow_mpq.WowData(args.wow_dir), cfg["skeleton"])
    ref_pivots = np.array([b.pivot for b in ref.bones], dtype=np.float64)
    parents = np.array([b.parent for b in ref.bones], dtype=np.int64)
    height = float(ref.positions[:, 2].max()) * float(cfg.get("height", 1.0))

    texture = read_base_colour(args.source, int(cfg.get("texture_size", 512)))
    positions, uvs, tris, weld = decimate(args.source, int(cfg["faces"]))
    if len(positions) > 65535:
        raise SystemExit(f"{len(positions)} vertices after decimation; a geoset holds at most 65535")
    positions = to_model_space(positions, height)
    bind, weights, pivots = rig(positions, uvs, texture, ref_pivots, cfg)
    all_pivots = relocate_pivots(ref_pivots, parents, pivots, {int(k): int(v) for k, v in cfg.get("anchors", {}).items()})
    joints, top = top_influences(weights)

    os.makedirs(args.out_dir, exist_ok=True)
    np.savez_compressed(
        os.path.join(args.out_dir, "body.npz"),
        positions=bind.astype(np.float32), normals=vertex_normals(bind, tris, weld).astype(np.float32),
        uvs=uvs.astype(np.float32), joints=joints, weights=top, triangles=tris.astype(np.uint16),
        pivots=all_pivots.astype(np.float32), skeleton=np.array(cfg["skeleton"]))
    Image.fromarray(texture, "RGBA").save(os.path.join(args.out_dir, "texture.png"))
    print(f"[rig_static_mesh] {len(bind)} vertices, {len(tris)} triangles, {len(pivots)} landmark bones -> {args.out_dir}")
    if args.preview:
        write_preview(args.preview, bind, tris, uvs, texture, weights, height)
        print(f"[rig_static_mesh] preview -> {args.preview}")


if __name__ == "__main__":
    main()
