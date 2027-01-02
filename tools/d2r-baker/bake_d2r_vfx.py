#!/usr/bin/env python3
"""
Diablo II: Resurrected HD Skill & Spell VFX Baker — Schema v2 (`tools/d2r-baker/bake_d2r_vfx.py`).

Strictly decoupled from `d2r-models` and `d2r-ui`. Compiles D2R PopcornFX v2.9.5.1
`.particles` (`PC` graph only) across 13 lazy-loaded packs (`common`, 7 classic player
classes `ama`/`ass`/`bar`/`dru`/`nec`/`pal`/`sor`, and Act 1–5 monster/boss packs
`act1`..`act5`) into `packs/<group>.pvfx`, bakes globally deduplicated D2R `.texture`
assets (preserving Alpha, sRGB/linear metadata, lossless gradients, flipbooks, and
embedded GR2 mesh albedos/emissives), exports static VFX `.model` meshes in exact D2R
Y-up feet/pivot (preserving `COLOR_0` vertex colors, NO unit-normalization), and writes
`catalog.json` + `packs/<group>.json` (schema 2) under `public/d2r-vfx/`.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import time
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image

_THIS_DIR = Path(__file__).resolve().parent
_REPO_ROOT = _THIS_DIR.parents[1]
if str(_THIS_DIR) not in sys.path:
    sys.path.insert(0, str(_THIS_DIR))

from d2r_gr2_native import (  # noqa: E402
    MT_NORMAL_UINT16,
    MT_NORMAL_UINT8,
    MT_REAL32,
    MT_UINT16,
    MT_UINT8,
    Gr2Document,
    extract_native_skeleton,
    load_native_gr2_model,
)
from d2r_source import D2rDataSource, resolve_d2r_root  # noqa: E402
from d2r_texture import decode_d2r_texture  # noqa: E402
from pkfx_compiler import (  # noqa: E402
    BinaryBlobPool,
    compile_particles_effect,
    write_pvfx_pack,
)
from pkfx_parser import parse_file  # noqa: E402

_NON_ALNUM_RE = re.compile(r"[^a-z0-9]+")

CATALOG_VERSION = "2.2.0-full-7class-act1to5"

CLASS_VFX_GROUPS: tuple[str, ...] = ("ama", "ass", "bar", "dru", "nec", "pal", "sor")
ACT_VFX_GROUPS: tuple[str, ...] = ("act1", "act2", "act3", "act4", "act5")
ALL_VFX_GROUPS: tuple[str, ...] = ("common",) + CLASS_VFX_GROUPS + ACT_VFX_GROUPS
_CLASS_GROUP_SET = frozenset(CLASS_VFX_GROUPS)

PLAYER_CLASS_D2R_NAMES: tuple[tuple[str, str], ...] = (
    ("ama", "amazon"),
    ("ass", "assassin"),
    ("bar", "barbarian"),
    ("dru", "druid"),
    ("nec", "necromancer"),
    ("pal", "paladin"),
    ("sor", "sorceress"),
)

# D2R's single broken CASC reference in enemy combined.timelines (explicitly allowlisted).
BROKEN_TIMELINE_VFX_ALLOWLIST: frozenset[str] = frozenset({
    "data/hd/vfx/particles/character/enemy/cantor1/cantor_attack1.particles",
})

# D2R enemy timeline name -> 1.13c monster mode token
ENEMY_TIMELINE_MODE_MAP: dict[str, str] = {
    "death": "DT",
    "neutral": "NU",
    "walk": "WL",
    "gethit": "GH",
    "knockback": "GH",
    "attack1": "A1",
    "attack2": "A2",
    "block": "BL",
    "cast": "SC",
    "cast_start": "SC",
    "cast_loop": "SC",
    "skill1": "S1",
    "skill2": "S2",
    "skill3": "S3",
    "skill4": "S4",
    "dead": "DD",
    "sequence": "SQ",
    "whirlwind": "SQ",
    "leap_windup_attack": "SQ",
    "leap_air_attack": "SQ",
    "leap_land": "SQ",
    "leap_land_attack": "SQ",
    "run": "RN",
}

# Player summons & traps -> class pack
_SUMMON_CLASS_MAP: dict[str, str] = {
    "valkyrie": "ama",
    "dopplezon": "ama",
    "chargeboltsentry": "ass",
    "lightningsentry": "ass",
    "wakeofdestruction": "ass",
    "shadowwarrior": "ass",
    "shadowmaster": "ass",
    "deathsentry": "ass",
    "raven": "dru",
    "spiritwolf": "dru",
    "fenris": "dru",
    "grizzly": "dru",
    "plaguepoppy": "dru",
    "cycleoflife": "dru",
    "vinecreature": "dru",
    "oak": "dru",
    "heartofwolverine": "dru",
    "spiritofbarbs": "dru",
    "necroskeleton": "nec",
    "necromage": "nec",
    "claygolem": "nec",
    "bloodgolem": "nec",
    "irongolem": "nec",
    "firegolem": "nec",
    "bonewall": "nec",
    "boneprison1": "nec",
    "boneprison2": "nec",
    "boneprison3": "nec",
    "boneprison4": "nec",
    "hydra1": "sor",
    "hydra2": "sor",
    "hydra3": "sor",
}

# Quest bosses, Act bosses, and Uber/Clone bosses -> canonical Act pack
_BOSS_ACT_MAP: dict[str, str] = {
    "andariel": "act1",
    "uberandariel": "act1",
    "bloodraven": "act1",
    "griswold": "act1",
    "smith": "act1",
    "cowking": "act1",
    "hellbovine": "act1",
    "duriel": "act2",
    "uberduriel": "act2",
    "radament": "act2",
    "summoner": "act2",
    "lightningspire": "act2",
    "firetower": "act2",
    "mephisto": "act3",
    "ubermephisto": "act3",
    "councilmember1": "act3",
    "councilmember2": "act3",
    "councilmember3": "act3",
    "diablo": "act4",
    "uberdiablo": "act4",
    "diabloclone": "act4",
    "izual": "act4",
    "uberizual": "act4",
    "hephasto": "act4",
    "baalthrone": "act5",
    "baalcrab": "act5",
    "baalclone": "act5",
    "uberbaal": "act5",
    "nihlathakboss": "act5",
    "ancientbarb1": "act5",
    "ancientbarb2": "act5",
    "ancientbarb3": "act5",
    "overseer1": "act5",
    "baaltentacle1": "act5",
    "baaltentacle2": "act5",
    "baaltentacle3": "act5",
    "baaltentacle4": "act5",
    "baaltentacle5": "act5",
    "baalminion1": "act5",
    "evilhole": "act5",
    "evilhut": "act5",
}

_OVERLAY_SUBDIR_GROUP: dict[str, str] = {
    "amazon": "ama",
    "assassin": "ass",
    "barbarian": "bar",
    "druid": "dru",
    "necro": "nec",
    "paladin": "pal",
    "sorceress": "sor",
    "common": "common",
    "item": "common",
    "npcs": "common",
    "object": "common",
    "objects": "common",
}

_CLASS_MISSILE_HINTS: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("ama", (
        "magicarrow", "firearrow", "coldarrow", "icearrow", "explodingarrow",
        "immolation", "freezingarrow", "guidedarrow", "poisonjav", "plaguejav",
        "lightningfury", "chargedstrike", "lightningstrike", "valkyrie", "decoy",
        "innersight", "slowmissiles", "javel",
    )),
    ("ass", (
        "fireblast", "shockfield", "shockweb", "bladesentinel", "bladefury",
        "bladeshield", "wakeoffire", "wakeofdestruction", "wakeofinferno",
        "chargedboltsentry", "lightningsentry", "deathsentry", "mindblast",
        "cloakofshadows", "psychichammer", "tigerstrike", "cobrastrike",
        "fistsoffire", "clawsofthunder", "bladesofice", "phoenixstrike",
        "royalstrike", "dragontail", "dragonflight", "sentry", "assassin",
    )),
    ("bar", (
        "howl", "taunt", "shout", "battlecry", "battleorders", "battlecommand",
        "warcry", "grimward", "findpotion", "finditem", "whirlwind",
        "leapattack", "berserk", "frenzy", "concentrate", "barbarian",
    )),
    ("dru", (
        "firestorm", "moltenboulder", "arcticblast", "fissure", "eruption",
        "volcano", "twister", "tornado", "hurricane", "armageddon",
        "cyclonearmor", "shockwave", "rabies", "feralrage", "maul",
        "fireclaws", "vine", "creeper", "plaguepoppy", "cycleoflife", "druid",
    )),
    ("nec", (
        "teeth", "bonespear", "bonespirit", "bonearmor", "bonewall",
        "boneprison", "poisonnova", "poisonexplosion", "corpseexplosion",
        "corpseexplode", "necromage", "golem", "curse", "amplify", "dimvision",
        "weaken", "ironmaiden", "terror", "confuse", "lifetap", "attract",
        "decrepify", "lowerresist", "necro",
    )),
    ("pal", (
        "holybolt", "blessedhammer", "fistoftheheavens", "fistofheavens",
        "holyfire", "holyfreeze", "holyshock", "sanctuary", "conviction",
        "fanaticism", "redemption", "salvation", "meditation", "vigor",
        "defiance", "thorns", "prayer", "might", "cleansing", "blessedaim",
        "concentration", "holyshield", "paladin",
    )),
    ("sor", (
        "firebolt", "fireball", "fireexplode", "fireexplosion", "firewall",
        "firesmall", "firemedium", "blaze", "infernoflame", "flamethrower",
        "meteor", "hydra", "chargedbolt", "nova", "chainlightning",
        "lightningbolt", "lightninghit", "thunderstorm", "icebolt", "frostnova",
        "iceblast", "sparkle", "glacialspike", "blizzard", "chillingarmor",
        "frozenorb", "sorceress",
    )),
)

_ACT_MISSILE_HINTS: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("act1", (
        "andariel", "bloodraven", "rogue", "raven", "fallen", "quill",
        "tainted", "goatman", "skeleton", "zombie", "wraith", "ghoul",
        "spider", "arach", "crow", "brraise",
    )),
    ("act2", (
        "duriel", "radament", "summoner", "maggot", "sandmaggot", "scarab",
        "mummy", "unraveler", "slinger", "viper", "clawviper", "vulture",
        "cat", "panther", "blunderbore", "batdemon", "baboon", "lightningspire",
        "firetower",
    )),
    ("act3", (
        "mephisto", "council", "fetish", "blowgun", "zakarum", "cantor",
        "frog", "thorned", "swarm", "mosquito", "willowisp", "vampire",
        "flayer", "stygian", "doll", "tentacle",
    )),
    ("act4", (
        "diab", "izual", "hephasto", "fingermage", "oblivion", "doomknight",
        "venomlord", "megademon", "regurgitator", "vilemother", "vilechild",
        "pitlord", "balrog", "abyss",
    )),
    ("act5", (
        "baal", "nihlathak", "nihlithak", "overseer", "catapult", "succubus",
        "stygianfury", "deathmauler", "imp", "siege", "putrid", "defiler",
        "painworm", "minionspawner", "frozenhorror", "bloodlord", "minotaur",
        "reanimated", "ancient", "act5", "barricade", "evilhut", "evilhole",
    )),
)

_ROLE_STRENGTH: dict[str, int] = {"linear": 0, "srgb": 1, "gradient": 2}


def normalize_vfx_key(key: str) -> str:
    return _NON_ALNUM_RE.sub("", key.strip().lower())


def _safe_slug(rel_path: str) -> str:
    stem = Path(rel_path.replace("\\", "/")).stem.lower()
    clean = re.sub(r"[^a-z0-9_]+", "_", stem).strip("_") or "asset"
    digest = hashlib.sha1(rel_path.replace("\\", "/").lower().encode("utf-8")).hexdigest()[:6]
    return f"{clean[:40]}_{digest}"


def _quat_mul_xyzw(
    a: tuple[float, float, float, float],
    b: tuple[float, float, float, float],
) -> tuple[float, float, float, float]:
    ax, ay, az, aw = a
    bx, by, bz, bw = b
    return (
        aw * bx + ax * bw + ay * bz - az * by,
        aw * by - ax * bz + ay * bw + az * bx,
        aw * bz + ax * by - ay * bx + az * bw,
        aw * bw - ax * bx - ay * by - az * bz,
    )


def _quat_rot_vec3(
    q: tuple[float, float, float, float],
    v: tuple[float, float, float],
) -> tuple[float, float, float]:
    qx, qy, qz, qw = q
    vx, vy, vz = v
    tx = 2.0 * (qy * vz - qz * vy)
    ty = 2.0 * (qz * vx - qx * vz)
    tz = 2.0 * (qx * vy - qy * vx)
    return (
        vx + qw * tx + qy * tz - qz * ty,
        vy + qw * ty + qz * tx - qx * tz,
        vz + qw * tz + qx * ty - qy * tx,
    )


def _euler_deg_xyz_to_quat(rx: float, ry: float, rz: float) -> list[float]:
    if abs(rx) <= 1e-6 and abs(ry) <= 1e-6 and abs(rz) <= 1e-6:
        return [0.0, 0.0, 0.0, 1.0]
    hx = math.radians(rx) * 0.5
    hy = math.radians(ry) * 0.5
    hz = math.radians(rz) * 0.5
    qx = (math.sin(hx), 0.0, 0.0, math.cos(hx))
    qy = (0.0, math.sin(hy), 0.0, math.cos(hy))
    qz = (0.0, 0.0, math.sin(hz), math.cos(hz))
    q = _quat_mul_xyzw(_quat_mul_xyzw(qz, qy), qx)
    ln = math.sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3])
    if ln <= 1e-8:
        return [0.0, 0.0, 0.0, 1.0]
    return [round(q[0] / ln, 6), round(q[1] / ln, 6), round(q[2] / ln, 6), round(q[3] / ln, 6)]


def _compute_skeleton_bone_positions_yup(skel_path: Path) -> dict[str, tuple[float, float, float]]:
    doc = Gr2Document(skel_path.read_bytes())
    # D2R GR2 skeletons are already in D2R Y-up feet matching PopcornFX.
    skel = extract_native_skeleton(doc, convert_axes=False)
    if skel is None:
        return {}
    world: list[tuple[tuple[float, float, float], tuple[float, float, float, float]]] = []
    by_name: dict[str, tuple[float, float, float]] = {}
    for b in skel.bones:
        p = b.parent_index
        if 0 <= p < len(world):
            pp, pq = world[p]
            rp = _quat_rot_vec3(pq, b.rest_translation)
            wp = (pp[0] + rp[0], pp[1] + rp[1], pp[2] + rp[2])
            wq = _quat_mul_xyzw(pq, b.rest_rotation)
        else:
            wp = b.rest_translation
            wq = b.rest_rotation
        world.append((wp, wq))
        by_name[b.name.lower()] = wp
    return by_name


def _resolve_d2r_extracted_root(d2r_dir: str | Path | None) -> Path:
    if d2r_dir is not None:
        base = Path(d2r_dir).expanduser().resolve()
    else:
        env_dir = os.environ.get("D2R_DATA_DIR", "").strip()
        base = Path(env_dir).expanduser().resolve() if env_dir else (Path.home() / "d2r-data").resolve()
    if (base / "data" / "hd").is_dir():
        return base
    if (base / "extracted-hd" / "data" / "hd").is_dir():
        return base / "extracted-hd"
    raise FileNotFoundError(f"D2R extracted data/hd directory not found under {base}")


def _resolve_bcdec_default() -> Path | None:
    env_bin = os.environ.get("D2R_BCDEC_BIN", "").strip()
    if env_bin and Path(env_bin).is_file():
        return Path(env_bin).resolve()
    cand = _REPO_ROOT / ".tmp" / "d2r-native" / "bin" / "bcdec_cli"
    return cand if cand.is_file() else None


class CaseInsensitiveFileIndex:
    def __init__(self, root: Path, casc_source: D2rDataSource | None = None) -> None:
        self.root = root.resolve()
        self._casc = casc_source
        self._map: dict[str, Path] = {}
        hd_dir = self.root / "data" / "hd"
        if hd_dir.is_dir():
            for p in hd_dir.rglob("*"):
                if p.is_file():
                    rel = p.relative_to(self.root).as_posix().lower()
                    self._map[rel] = p
                    if rel.startswith("data/hd/"):
                        self._map.setdefault(rel[len("data/hd/") :], p)

    def _to_casc_norm(self, key: str) -> str:
        low = key.replace("\\", "/").lstrip("/").lower()
        return low if low.startswith("data/") else f"data/hd/{low}"

    def exists(self, rel_path: str) -> bool:
        key = rel_path.replace("\\", "/").lstrip("/").lower()
        if key in self._map:
            return True
        if self._casc is None:
            return False
        return self._casc.exists(self._to_casc_norm(key))

    def prefetch(self, rel_paths: list[str] | set[str]) -> None:
        """Batch-extract uncached paths via `D2rDataSource.extract_batch`."""
        if self._casc is None or not rel_paths:
            return
        missing: list[str] = []
        for raw in rel_paths:
            key = raw.replace("\\", "/").lstrip("/").lower()
            if key in self._map:
                continue
            norm = self._to_casc_norm(key)
            if norm in self._map:
                self._map[key] = self._map[norm]
                continue
            missing.append(norm)
        if not missing:
            return
        extracted = self._casc.extract_batch(missing, ignore_missing=True)
        for norm, local_path in extracted.items():
            self._map[norm] = local_path
            if norm.startswith("data/hd/"):
                self._map.setdefault(norm[len("data/hd/") :], local_path)

    def _casc_resolve(self, key: str) -> Path | None:
        if self._casc is None:
            return None
        norm = self._to_casc_norm(key)
        if self._casc.exists(norm):
            p = self._casc.open_path(norm)
            self._map[norm] = p
            if norm.startswith("data/hd/"):
                self._map.setdefault(norm[len("data/hd/") :], p)
            return p
        return None

    def resolve(self, rel_path: str) -> Path | None:
        key = rel_path.replace("\\", "/").lstrip("/").lower()
        hit = self._map.get(key)
        if hit is not None:
            return hit
        return self._casc_resolve(key)

    def resolve_model_rel(self, rel_path: str) -> str | None:
        key = rel_path.replace("\\", "/").lstrip("/").lower()
        if key.endswith(".model"):
            base = re.sub(r"_lod[0-4]$", "", key[:-6])
            for suf in ("_lod0", "_lod1", "_lod2", ""):
                cand = f"{base}{suf}.model"
                if self.exists(cand):
                    return self._to_casc_norm(cand)
        if self.exists(key):
            return self._to_casc_norm(key)
        return None

    def resolve_model(self, rel_path: str) -> Path | None:
        resolved_rel = self.resolve_model_rel(rel_path)
        if resolved_rel is None:
            return None
        return self.resolve(resolved_rel)

    def list_prefix(self, prefix: str, suffix: str | None = None) -> list[str]:
        norm_prefix = prefix.replace("\\", "/").strip("/").lower()
        norm_suffix = suffix.lower() if suffix is not None else None
        out: set[str] = set()
        for k in self._map:
            full = k if k.startswith("data/") else f"data/hd/{k}"
            if full == norm_prefix or full.startswith(norm_prefix + "/"):
                if norm_suffix is None or full.endswith(norm_suffix):
                    out.add(full)
        if self._casc is not None:
            for p in self._casc.list_prefix(norm_prefix, norm_suffix):
                out.add(p)
        return sorted(out)


def merge_texture_request(
    requests: dict[str, dict[str, Any]],
    low_rel: str,
    local_path: Path,
    role: str,
    sub_div: tuple[int, int] | None,
    clamp: bool,
) -> str:
    """Merge a texture bake request globally across packs, keeping highest-fidelity settings."""
    req = requests.get(low_rel)
    if req is None:
        tkey = _safe_slug(low_rel)
        requests[low_rel] = {
            "key": tkey,
            "path": local_path,
            "rel": low_rel,
            "role": role,
            "sub_div": sub_div,
            "clamp": clamp,
        }
        return tkey
    if _ROLE_STRENGTH.get(role, 0) > _ROLE_STRENGTH.get(str(req["role"]), 0):
        req["role"] = role
    if sub_div is not None:
        prev_sd = req["sub_div"]
        if prev_sd is None or (
            (max(sub_div), sub_div[0] * sub_div[1], sub_div)
            > (max(prev_sd), prev_sd[0] * prev_sd[1], prev_sd)
        ):
            req["sub_div"] = sub_div
    if clamp:
        req["clamp"] = True
    return str(req["key"])


def _pad4(data: bytes, fill: bytes = b"\x00") -> bytes:
    rem = len(data) % 4
    return data if rem == 0 else data + fill * (4 - rem)


def _extract_vertex_colors_rgba_u8(raw_bytes: bytes) -> list[np.ndarray | None]:
    """Read per-group DiffuseColor0 RGBA uint8 arrays from a GR2 .model (matching load_native_gr2_model order)."""
    doc = Gr2Document(raw_bytes)
    root = doc.read_object(doc.root_object, doc.root_type)
    m_refs, m_type = root.get("Meshes", ([], None))
    if not m_refs or m_type is None:
        return []
    out: list[np.ndarray | None] = []
    for mr in m_refs:
        mo = doc.read_object(mr, m_type)
        pvd_ref, pvd_type = mo.get("PrimaryVertexData", (None, None))
        if pvd_ref is None or pvd_type is None:
            continue
        pvd = doc.read_object(pvd_ref, pvd_type)
        v_cnt, v_ref, v_type = pvd.get("Vertices", (0, None, None))
        if v_cnt <= 0 or v_ref is None or v_type is None:
            continue
        pt_ref, pt_type = mo.get("PrimaryTopology", (None, None))
        if pt_ref is None or pt_type is None:
            continue
        pt = doc.read_object(pt_ref, pt_type)
        g_cnt, g_ref, g_type = pt.get("Groups", (0, None, None))
        num_groups = max(1, int(g_cnt))

        comps = doc.parse_type(v_type)
        stride = doc.struct_size(v_type)
        col_c = next((c for c in comps if c.name.startswith("DiffuseColor")), None)
        rgba: np.ndarray | None = None
        if col_c is not None and stride > 0:
            sec, off = v_ref
            buf = np.frombuffer(doc.sections_orig[sec][off : off + v_cnt * stride], dtype=np.uint8).reshape(v_cnt, stride)
            sl = np.ascontiguousarray(
                buf[:, col_c.byte_offset : col_c.byte_offset + doc.member_size(col_c.member_type, col_c.array_width, None)]
            )
            w = col_c.array_width
            if col_c.member_type in (MT_NORMAL_UINT8, MT_UINT8):
                raw_u8 = sl.view("<u1").reshape(v_cnt, w)
                rgba = np.full((v_cnt, 4), 255, dtype=np.uint8)
                rgba[:, : min(4, w)] = raw_u8[:, : min(4, w)]
            elif col_c.member_type in (MT_NORMAL_UINT16, MT_UINT16):
                raw_u16 = sl.view("<u2").reshape(v_cnt, w)
                rgba = np.full((v_cnt, 4), 255, dtype=np.uint8)
                rgba[:, : min(4, w)] = (raw_u16[:, : min(4, w)] >> 8).astype(np.uint8)
            elif col_c.member_type == MT_REAL32:
                raw_f = np.clip(sl.view("<f4").reshape(v_cnt, w) * 255.0, 0.0, 255.0).astype(np.uint8)
                rgba = np.full((v_cnt, 4), 255, dtype=np.uint8)
                rgba[:, : min(4, w)] = raw_f[:, : min(4, w)]
        for _ in range(num_groups):
            out.append(rgba)
    return out


def _compute_normals(positions: np.ndarray, indices: np.ndarray) -> np.ndarray:
    normals = np.zeros_like(positions, dtype=np.float32)
    tris = indices.reshape(-1, 3)
    fn = np.cross(positions[tris[:, 1]] - positions[tris[:, 0]], positions[tris[:, 2]] - positions[tris[:, 0]])
    np.add.at(normals, tris[:, 0], fn)
    np.add.at(normals, tris[:, 1], fn)
    np.add.at(normals, tris[:, 2], fn)
    lens = np.linalg.norm(normals, axis=1, keepdims=True)
    lens = np.where(lens > 1e-6, lens, 1.0)
    return (normals / lens).astype(np.float32)


def extract_gr2_embedded_textures(model_path: Path) -> tuple[str | None, str | None]:
    """Extract first embedded GR2 `.albedo` and `.emissive` texture paths from a `.model` file."""
    raw_bytes = model_path.read_bytes()
    bundle = load_native_gr2_model(raw_bytes, convert_axes=False)
    albedo: str | None = None
    emissive: str | None = None
    for sm in bundle.model.submeshes:
        mat_maps = bundle.materials.get(sm.material_name)
        if mat_maps is None:
            continue
        if albedo is None and mat_maps.albedo:
            albedo = mat_maps.albedo
        if emissive is None and mat_maps.emissive:
            emissive = mat_maps.emissive
        if albedo is not None and emissive is not None:
            break
    if albedo is None or emissive is None:
        for mat_maps in bundle.materials.values():
            if albedo is None and mat_maps.albedo:
                albedo = mat_maps.albedo
            if emissive is None and mat_maps.emissive:
                emissive = mat_maps.emissive
            if albedo is not None and emissive is not None:
                break
    return (albedo, emissive)


def export_vfx_mesh_glb(model_path: Path, out_glb: Path) -> dict[str, Any]:
    """
    Export a D2R VFX `.model` to a glTF 2.0 `.glb` preserving exact D2R Y-up
    world-space units (feet), original pivot (NO centering/normalization),
    and `COLOR_0` vertex colors (`DiffuseColor0`).
    """
    raw_bytes = model_path.read_bytes()
    bundle = load_native_gr2_model(raw_bytes, convert_axes=False)
    if not bundle.model.submeshes:
        raise ValueError(f"VFX model {model_path} has 0 submeshes")

    try:
        mesh_colors = _extract_vertex_colors_rgba_u8(raw_bytes)
    except Exception:
        mesh_colors = []

    all_pos: list[np.ndarray] = []
    all_nrm: list[np.ndarray] = []
    all_uv: list[np.ndarray] = []
    all_col: list[np.ndarray | None] = []
    all_idx: list[np.ndarray] = []
    v_offset = 0
    has_any_color = False

    for si, sm in enumerate(bundle.model.submeshes):
        pos = np.asarray(sm.positions, dtype=np.float32).reshape(-1, 3)
        idx = np.asarray(sm.indices, dtype=np.uint32).reshape(-1)
        if len(pos) == 0 or len(idx) == 0 or len(idx) % 3 != 0:
            continue
        if sm.normals is not None and len(sm.normals) == len(pos):
            nrm = np.asarray(sm.normals, dtype=np.float32).reshape(-1, 3)
        else:
            nrm = _compute_normals(pos, idx)
        if sm.uvs is not None and len(sm.uvs) == len(pos):
            uv = np.asarray(sm.uvs, dtype=np.float32).reshape(-1, 2)
        else:
            uv = np.zeros((len(pos), 2), dtype=np.float32)

        col: np.ndarray | None = None
        if si < len(mesh_colors) and mesh_colors[si] is not None and len(mesh_colors[si]) == len(pos):
            c_arr = mesh_colors[si]
            if not bool(np.all(c_arr == 255)):
                col = c_arr
                has_any_color = True
        all_pos.append(np.nan_to_num(pos, nan=0.0, posinf=0.0, neginf=0.0))
        all_nrm.append(np.nan_to_num(nrm, nan=0.0, posinf=0.0, neginf=0.0))
        all_uv.append(np.nan_to_num(uv, nan=0.0, posinf=0.0, neginf=0.0))
        all_col.append(col)
        all_idx.append(idx + v_offset)
        v_offset += len(pos)

    if not all_pos:
        raise ValueError(f"VFX model {model_path} produced 0 triangles")

    positions = np.concatenate(all_pos, axis=0)
    normals = np.concatenate(all_nrm, axis=0)
    uvs = np.concatenate(all_uv, axis=0)
    indices = np.concatenate(all_idx, axis=0)

    use_u16 = len(positions) <= 65535
    idx_arr = indices.astype(np.uint16 if use_u16 else np.uint32)
    idx_comp_type = 5123 if use_u16 else 5125

    bin_chunks = bytearray()
    buffer_views: list[dict[str, Any]] = []
    accessors: list[dict[str, Any]] = []

    def append_view(arr: np.ndarray, target: int) -> int:
        raw = arr.tobytes()
        offset = len(bin_chunks)
        bin_chunks.extend(_pad4(raw))
        bv_idx = len(buffer_views)
        buffer_views.append({
            "buffer": 0,
            "byteOffset": offset,
            "byteLength": len(raw),
            "target": target,
        })
        return bv_idx

    pos_bv = append_view(positions, 34962)
    nrm_bv = append_view(normals, 34962)
    uv_bv = append_view(uvs, 34962)
    attrs: dict[str, int] = {"POSITION": 0, "NORMAL": 1, "TEXCOORD_0": 2}
    pos_min = [float(x) for x in positions.min(axis=0)]
    pos_max = [float(x) for x in positions.max(axis=0)]
    accessors.extend([
        {"bufferView": pos_bv, "componentType": 5126, "count": len(positions), "type": "VEC3", "min": pos_min, "max": pos_max},
        {"bufferView": nrm_bv, "componentType": 5126, "count": len(normals), "type": "VEC3"},
        {"bufferView": uv_bv, "componentType": 5126, "count": len(uvs), "type": "VEC2"},
    ])

    if has_any_color:
        filled_cols = [
            c if c is not None else np.full((len(all_pos[i]), 4), 255, dtype=np.uint8)
            for i, c in enumerate(all_col)
        ]
        colors = np.concatenate(filled_cols, axis=0)
        col_bv = append_view(colors, 34962)
        attrs["COLOR_0"] = len(accessors)
        accessors.append({
            "bufferView": col_bv,
            "componentType": 5121,
            "normalized": True,
            "count": len(colors),
            "type": "VEC4",
        })

    idx_bv = append_view(idx_arr, 34963)
    idx_acc = len(accessors)
    accessors.append({
        "bufferView": idx_bv,
        "componentType": idx_comp_type,
        "count": len(idx_arr),
        "type": "SCALAR",
    })

    gltf = {
        "asset": {"version": "2.0", "generator": "d2r-vfx-baker-v2"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [{"mesh": 0, "name": model_path.stem}],
        "meshes": [{
            "name": model_path.stem,
            "primitives": [{"attributes": attrs, "indices": idx_acc, "mode": 4}],
        }],
        "buffers": [{"byteLength": len(bin_chunks)}],
        "bufferViews": buffer_views,
        "accessors": accessors,
    }
    json_bytes = _pad4(json.dumps(gltf, separators=(",", ":")).encode("utf-8"), b" ")
    bin_bytes = _pad4(bytes(bin_chunks), b"\x00")
    total_len = 12 + 8 + len(json_bytes) + 8 + len(bin_bytes)
    header = struct.pack("<4sII", b"glTF", 2, total_len)
    glb = (
        header
        + struct.pack("<I4s", len(json_bytes), b"JSON")
        + json_bytes
        + struct.pack("<I4s", len(bin_bytes), b"BIN\x00")
        + bin_bytes
    )
    out_glb.parent.mkdir(parents=True, exist_ok=True)
    out_glb.write_bytes(glb)
    return {
        "vertexCount": int(len(positions)),
        "indexCount": int(len(indices)),
        "hasVertexColor": has_any_color,
    }


def _bake_vfx_texture(
    src_path: Path,
    rel_path: str,
    out_webp: Path,
    *,
    role: str,
    sub_div: tuple[int, int] | None,
    clamp: bool,
    bcdec_bin: Path | None,
) -> dict[str, Any]:
    """Decode D2R `.texture` preserving RGBA alpha and save to WebP with category-appropriate caps."""
    dec = decode_d2r_texture(src_path.read_bytes(), is_normal=False, max_dim=2048, bcdec_bin=bcdec_bin)
    img = dec.image
    if img.mode != "RGBA":
        img = img.convert("RGBA")

    # D2R packs unused alpha=0 on some opaque BC3 mesh albedos (e.g. falling_rocks_01_alb,
    # weapon_horadric_staff_alb). Promote all-zero alpha to opaque 255 BEFORE resizing so
    # PIL premultiplied resampling cannot wipe RGB to black and opaque meshes stay visible.
    if role == "srgb":
        alpha_extrema = img.getchannel("A").getextrema()
        if alpha_extrema == (0, 0):
            rgb_max = max(img.getchannel(ch).getextrema()[1] for ch in ("R", "G", "B"))
            if rgb_max > 0:
                img.putalpha(255)

    w, h = img.size
    low = rel_path.lower()
    is_gradient = role == "gradient" or ("/gradient/" in low and h <= 64)
    color_space = "srgb" if (role in ("srgb", "gradient") or is_gradient) else "linear"

    if is_gradient:
        max_w, max_h, lossless, quality = 256, min(h, 64), True, 100
    elif sub_div is not None and (sub_div[0] >= 4 or sub_div[1] >= 4):
        max_w, max_h, lossless, quality = 1024, 1024, False, 86
    elif sub_div is not None and (sub_div[0] >= 2 or sub_div[1] >= 2):
        max_w, max_h, lossless, quality = 512, 512, False, 84
    elif any(seg in low for seg in ("/mask/", "/noise/", "/distortion/", "/light/", "/common/", "/debris/")):
        max_w, max_h, lossless, quality = 256, 256, (w <= 64 and h <= 64), 84
    else:
        max_w, max_h, lossless, quality = 512, 512, (w <= 64 and h <= 64), 84

    if w > max_w or h > max_h:
        if is_gradient:
            img = img.resize((min(w, max_w), min(h, max_h)), Image.Resampling.BILINEAR)
        else:
            scale = min(max_w / w, max_h / h)
            nw = max(1, int(round(w * scale)))
            nh = max(1, int(round(h * scale)))
            img = img.resize((nw, nh), Image.Resampling.LANCZOS)

    out_webp.parent.mkdir(parents=True, exist_ok=True)
    # exact=True prevents WebP from wiping RGB under transparent pixels (critical for shaders!)
    img.save(out_webp, format="WEBP", lossless=lossless, quality=quality, method=5, exact=True)
    if not lossless and out_webp.stat().st_size > 900 * 1024:
        img.save(out_webp, format="WEBP", lossless=False, quality=72, method=5, exact=True)

    meta: dict[str, Any] = {
        "width": int(img.width),
        "height": int(img.height),
        "colorSpace": color_space,
    }
    if is_gradient:
        meta["isGradient"] = True
    if clamp or is_gradient:
        meta["clamp"] = True
    if sub_div is not None and (sub_div[0] > 1 or sub_div[1] > 1):
        meta["subDiv"] = [int(sub_div[0]), int(sub_div[1])]
    return meta


def _parse_vec3(raw: Any, default: tuple[float, float, float]) -> list[float]:
    if not isinstance(raw, dict):
        return [default[0], default[1], default[2]]
    return [float(raw.get("x", default[0])), float(raw.get("y", default[1])), float(raw.get("z", default[2]))]


def _parse_quat(raw: Any) -> list[float]:
    if not isinstance(raw, dict):
        return [0.0, 0.0, 0.0, 1.0]
    return [
        float(raw.get("x", 0.0)),
        float(raw.get("y", 0.0)),
        float(raw.get("z", 0.0)),
        float(raw.get("w", 1.0)),
    ]


def _parse_unit_vfx_json(json_path: Path) -> dict[str, Any]:
    doc = json.loads(json_path.read_text(encoding="utf-8-sig"))
    rotation_override: list[float] | None = None
    do_not_inherit_rot = False
    root_xform: dict[str, Any] | None = None
    bindings: list[dict[str, Any]] = []
    suppressed_skills: list[str] = []
    has_model = False

    for e in doc.get("entities", []):
        ename = str(e.get("name", ""))
        comps = e.get("components", [])
        xform = None
        skill_filter: str | None = None
        for c in comps:
            ct = c.get("type")
            if ct == "UnitSourceSkillFilterComponent":
                skill_filter = str(c.get("sourceSkill") or "").strip().lower()
            elif ct == "ModelDefinitionComponent":
                if str(c.get("filename") or "").strip():
                    has_model = True
        for c in comps:
            ct = c.get("type")
            if ct == "UnitRootComponent":
                do_not_inherit_rot = bool(c.get("doNotInheritRotation", False))
                ro = c.get("rotationOverride")
                if isinstance(ro, dict):
                    q = _parse_quat(ro)
                    if abs(q[0]) + abs(q[1]) + abs(q[2]) > 1e-5 or abs(q[3] - 1.0) > 1e-5:
                        rotation_override = q
            elif ct == "TransformDefinitionComponent":
                xform = {
                    "position": _parse_vec3(c.get("position"), (0.0, 0.0, 0.0)),
                    "orientation": _parse_quat(c.get("orientation")),
                    "scale": _parse_vec3(c.get("scale"), (1.0, 1.0, 1.0)),
                    "inheritOnlyPosition": bool(c.get("inheritOnlyPosition", False)),
                }
                if ename == "entity_root":
                    root_xform = xform
        for c in comps:
            if c.get("type") in ("VfxDefinitionComponent", "ParticleEffectComponent"):
                fn = str(c.get("filename") or "").strip().replace("\\", "/")
                if not fn:
                    if skill_filter and skill_filter not in suppressed_skills:
                        suppressed_skills.append(skill_filter)
                    continue
                xf = xform or root_xform or {
                    "position": [0.0, 0.0, 0.0],
                    "orientation": [0.0, 0.0, 0.0, 1.0],
                    "scale": [1.0, 1.0, 1.0],
                    "inheritOnlyPosition": False,
                }
                bindings.append({
                    "filename": fn,
                    "hardKillOnDestroy": bool(c.get("hardKillOnDestroy", False)),
                    "transform": {
                        "position": xf["position"],
                        "orientation": xf["orientation"],
                        "scale": xf["scale"],
                    },
                    **({"inheritOnlyPosition": True} if xf.get("inheritOnlyPosition") else {}),
                    **({"sourceSkill": skill_filter} if skill_filter is not None else {}),
                })

    return {
        "rotationOverride": rotation_override,
        "doNotInheritRotation": do_not_inherit_rot,
        "bindings": bindings,
        "suppressedSkills": suppressed_skills,
        "hasModel": has_model,
    }


def _extract_unit_root_info(doc: dict[str, Any]) -> tuple[tuple[float, float, float], str | None, str | None]:
    """Return `(root_scale, skeleton_filename, state_machine_dir)` from a character JSON."""
    root_scale = (1.0, 1.0, 1.0)
    skel_rel: str | None = None
    sm_dir: str | None = None
    for ent in doc.get("entities", []):
        for c in ent.get("components", []):
            ct = c.get("type")
            if ct == "UnitRootComponent" and c.get("state_machine_filename"):
                sm = str(c["state_machine_filename"]).strip().replace("\\", "/").lower()
                if sm:
                    sm_dir = str(Path(sm).parent)
            if ent.get("name") == "entity_root":
                if ct == "SkeletonDefinitionComponent" and c.get("filename"):
                    skel_rel = str(c["filename"]).strip().replace("\\", "/").lower()
                elif ct == "TransformDefinitionComponent" and isinstance(c.get("scale"), dict):
                    sc = c["scale"]
                    root_scale = (
                        float(sc.get("x", 1.0)),
                        float(sc.get("y", 1.0)),
                        float(sc.get("z", 1.0)),
                    )
    return root_scale, skel_rel, sm_dir


def _parse_character_vfx_json(
    doc: dict[str, Any],
    root_scale: tuple[float, float, float],
    bone_pos: dict[str, tuple[float, float, float]],
    *,
    include_unit_part: bool = True,
) -> list[dict[str, Any]]:
    bindings: list[dict[str, Any]] = []
    for ent in doc.get("entities", []):
        vfx_comp = None
        attach_comp = None
        xform_comp = None
        part_comp = None
        for c in ent.get("components", []):
            ct = c.get("type")
            if ct == "VfxDefinitionComponent":
                vfx_comp = c
            elif ct == "EntityAttachmentDefinitionComponent":
                attach_comp = c
            elif ct == "TransformDefinitionComponent":
                xform_comp = c
            elif ct == "UnitPartComponent":
                part_comp = c
        if vfx_comp is None:
            continue
        fn = str(vfx_comp.get("filename") or "").strip().replace("\\", "/")
        if not fn:
            continue
        px, py, pz = 0.0, 0.0, 0.0
        if attach_comp is not None and attach_comp.get("targetbone"):
            tb = str(attach_comp["targetbone"]).lower()
            bp = bone_pos.get(tb)
            if bp is not None:
                px = bp[0] * root_scale[0]
                py = bp[1] * root_scale[1]
                pz = bp[2] * root_scale[2]
        orient = [0.0, 0.0, 0.0, 1.0]
        scale = [1.0, 1.0, 1.0]
        inherit_only_pos = False
        if xform_comp is not None:
            if isinstance(xform_comp.get("position"), dict):
                tp = xform_comp["position"]
                px += float(tp.get("x", 0.0)) * root_scale[0]
                py += float(tp.get("y", 0.0)) * root_scale[1]
                pz += float(tp.get("z", 0.0)) * root_scale[2]
            if isinstance(xform_comp.get("orientation"), dict):
                orient = _parse_quat(xform_comp["orientation"])
            if isinstance(xform_comp.get("scale"), dict):
                scale = _parse_vec3(xform_comp["scale"], (1.0, 1.0, 1.0))
            inherit_only_pos = bool(xform_comp.get("inheritOnlyPosition", False))
        item: dict[str, Any] = {
            "filename": fn,
            "hardKillOnDestroy": bool(vfx_comp.get("hardKillOnDestroy", False)),
            "transform": {
                "position": [round(px, 4), round(py, 4), round(pz, 4)],
                "orientation": orient,
                "scale": scale,
            },
        }
        if inherit_only_pos:
            item["inheritOnlyPosition"] = True
        if include_unit_part and part_comp is not None:
            part = str(part_comp.get("part") or "").strip().lower()
            variant = str(part_comp.get("variant") or "").strip().lower()
            if part and variant:
                item["unitPart"] = {"part": part, "variant": variant}
        bindings.append(item)
    return bindings


def _parse_timeline_vfx_events(
    tl_doc: dict[str, Any],
    root_scale: tuple[float, float, float],
    bone_pos: dict[str, tuple[float, float, float]],
    file_idx: CaseInsensitiveFileIndex,
    *,
    is_player: bool,
    player_class: str = "",
) -> dict[str, list[dict[str, Any]]]:
    """Extract `SpawnVFX` and `SpawnVFXConnected` bindings grouped by 1.13c mode token."""
    by_mode: dict[str, list[dict[str, Any]]] = defaultdict(list)
    seen_per_mode: dict[str, set[tuple[Any, ...]]] = defaultdict(set)

    for raw_tname, tobj in sorted(tl_doc.get("timelines", {}).items()):
        tname = str(raw_tname).strip().lower()
        if is_player:
            if tname.startswith("hth_fe_"):
                continue
            if tname == "hth_death":
                mode_token = "DT"
            elif player_class == "pal" and tname.endswith("_skill2"):
                mode_token = "S2"
            else:
                mode_token = ""
        else:
            mode_token = ENEMY_TIMELINE_MODE_MAP.get(tname, "")

        for ev in tobj.get("animationEvents", []):
            ev_type = ev.get("type")
            if ev_type not in ("SpawnVFX", "SpawnVFXConnected"):
                continue
            params: dict[str, Any] = {}
            for ep in ev.get("eventParams", []):
                pname = ep.get("parameterName")
                if pname:
                    params[pname] = ep.get("value")
                if ep.get("type") == "VFXSourceAnimationEventParameter" and "filename" not in params:
                    params["filename"] = ep.get("value")
            fn = str(params.get("filename") or "").strip().replace("\\", "/")
            if not fn:
                continue
            fn_low = fn.lower()
            if "/warlock/" in fn_low:
                continue
            if fn_low in BROKEN_TIMELINE_VFX_ALLOWLIST:
                continue
            if not file_idx.exists(fn_low):
                raise FileNotFoundError(
                    f"Missing timeline .particles asset '{fn}' in timeline '{raw_tname}'"
                )
            if not mode_token:
                raise ValueError(
                    f"Unmapped timeline '{raw_tname}' with SpawnVFX '{fn}'"
                )

            bone_name = str(params.get("boneName") or params.get("sourceBoneName") or "").strip().lower()
            attach_dead_body = bool(params.get("attachToDeadBody", False))
            # Ground corpse blood/slime pools so T-pose spine heights never float decals off the floor.
            ground_pool = (
                (is_player and mode_token == "DT")
                or (attach_dead_body and (mode_token == "DD" or "_pool" in fn_low or "_decal" in fn_low))
            )
            px, py, pz = 0.0, 0.0, 0.0
            if not ground_pool and bone_name:
                bp = bone_pos.get(bone_name)
                if bp is not None:
                    px = bp[0] * root_scale[0]
                    py = bp[1] * root_scale[1]
                    pz = bp[2] * root_scale[2]
            toff = params.get("translationOffset")
            if isinstance(toff, dict):
                px += float(toff.get("x", 0.0)) * root_scale[0]
                py += float(toff.get("y", 0.0)) * root_scale[1]
                pz += float(toff.get("z", 0.0)) * root_scale[2]

            roff = params.get("rotationOffset")
            if isinstance(roff, dict):
                orient = _euler_deg_xyz_to_quat(
                    float(roff.get("x", 0.0)),
                    float(roff.get("y", 0.0)),
                    float(roff.get("z", 0.0)),
                )
            else:
                orient = [0.0, 0.0, 0.0, 1.0]

            pos_r = [round(px, 4), round(py, 4), round(pz, 4)]
            raw_ts = float(ev.get("eventTimestamp") or 0.0)
            delay_sec = round(raw_ts, 4) if raw_ts > 1e-4 else 0.0
            raw_dur = float(ev.get("duration") or 0.0)
            dur_sec = round(raw_dur, 4) if raw_dur > 1e-4 else 0.0
            hard_kill = bool(params.get("hardKillOnTimeout", False))

            dedup_key = (
                fn_low,
                tuple(pos_r),
                tuple(orient),
                delay_sec,
                dur_sec,
                hard_kill,
            )
            if dedup_key in seen_per_mode[mode_token]:
                continue
            seen_per_mode[mode_token].add(dedup_key)

            binding: dict[str, Any] = {
                "filename": fn,
                "hardKillOnDestroy": hard_kill,
                "transform": {
                    "position": pos_r,
                    "orientation": orient,
                    "scale": [1.0, 1.0, 1.0],
                },
            }
            if delay_sec > 0.0:
                binding["delaySec"] = delay_sec
            if dur_sec > 0.0:
                binding["durationSec"] = dur_sec
            by_mode[mode_token].append(binding)

    return dict(by_mode)


def _load_113c_tables(tables_json: str | Path | None = None) -> dict[str, Any]:
    """Load canonical 1.13c missile/overlay/monster/skill/level tables from `src/common/`."""
    if tables_json is not None:
        return json.loads(Path(tables_json).read_text(encoding="utf-8"))

    tsx_bin = _REPO_ROOT / "node_modules" / ".bin" / "tsx"
    cmd = [str(tsx_bin)] if tsx_bin.is_file() else ["npx", "tsx"]
    extract_js = """
import { readFileSync, writeFileSync } from "node:fs"
import { CANONICAL_113C_MISSILES, hydrateMissilesData } from "./src/common/skills/missiles-data.ts"
hydrateMissilesData(JSON.parse(readFileSync("./src/common/skills/missiles-data.json", "utf8")))
import { OVERLAY_TXT_ROWS } from "./src/common/data/overlay-txt-rows.ts"
import { MONSTATS_113C_ROWS, hydrateMonstats113cData } from "./src/common/units/monstats-113c-data.ts"
hydrateMonstats113cData(JSON.parse(readFileSync("./src/common/units/monstats-113c-data.json", "utf8")))
import { SKILL_CLIENT_ROWS_113C } from "./src/common/skills/skill-client-113c.ts"
import { SKILLS_BY_ID, hydrateSkillsCatalog } from "./src/common/data/skills-catalog.ts"
hydrateSkillsCatalog(JSON.parse(readFileSync("./src/common/data/skills-catalog.json", "utf8")))
import { CANONICAL_LEVEL_MONSTER_PLANS } from "./tools/d2r-baker/level-monster-plans.ts"
import { CANONICAL_LEVEL_LIGHTING } from "./src/common/world/levels-meta.ts"

const missiles = Object.entries(CANONICAL_113C_MISSILES).map(([k, v]) => ({
  key: k,
  id: v.id,
  celFile: v.celFile ?? "",
  subMissiles: [
    v.explosionMissile,
    v.hitSubMissile1,
    v.cltSubMissile1,
    v.cltSubMissile2,
    v.cltSubMissile3,
    v.cltHitSubMissile1,
    v.cltHitSubMissile2,
    v.cltHitSubMissile3,
    v.cltHitSubMissile4,
  ].filter((x) => typeof x === "string" && x.length > 0),
}))
const overlays = OVERLAY_TXT_ROWS.map((r, idx) => ({ id: idx, name: r.name, filename: r.filename }))
const monsters = MONSTATS_113C_ROWS.map((r) => ({
  hcIdx: r.hcIdx,
  id: r.id,
  baseId: r.baseId,
  code: r.code,
  tc0: r.tc[0] ?? "",
  skills: r.skills.map((s) => s.skillId),
  modeMissiles: Object.values(r.modeMissiles ?? {}).filter((x) => typeof x === "string" && x.length > 0),
}))
const levelActs = Object.fromEntries(Object.values(CANONICAL_LEVEL_LIGHTING).map((l) => [l.id, l.act]))
const monActs = {}
for (const plan of Object.values(CANONICAL_LEVEL_MONSTER_PLANS)) {
  const act = levelActs[plan.id]
  if (!act) continue
  for (const mid of plan.pool) {
    const k = mid.toLowerCase()
    if (!monActs[k]) monActs[k] = []
    if (!monActs[k].includes(act)) monActs[k].push(act)
  }
}
const skills = Object.values(SKILLS_BY_ID).map((s) => ({ id: s.id, name: s.name, classCode: s.classCode }))
writeFileSync(process.argv[1], JSON.stringify({ missiles, overlays, monsters, skillClient: SKILL_CLIENT_ROWS_113C, skills, monActs }))
"""
    with tempfile.NamedTemporaryFile(suffix=".json", delete=False) as tf:
        tmp_path = Path(tf.name)
    try:
        proc = subprocess.run(
            cmd + ["-e", extract_js, str(tmp_path)],
            cwd=str(_REPO_ROOT),
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode != 0 or not tmp_path.is_file():
            raise RuntimeError(
                f"Failed extracting 1.13c tables via tsx (exit {proc.returncode}): {proc.stderr.strip()}"
            )
        return json.loads(tmp_path.read_text(encoding="utf-8"))
    finally:
        tmp_path.unlink(missing_ok=True)


def _sanitize_json_floats(obj: Any) -> Any:
    if isinstance(obj, float):
        if math.isnan(obj):
            return 0.0
        if math.isinf(obj):
            return 1e20 if obj > 0 else -1e20
        return obj
    if isinstance(obj, list):
        return [_sanitize_json_floats(x) for x in obj]
    if isinstance(obj, dict):
        return {k: _sanitize_json_floats(v) for k, v in obj.items()}
    return obj


def _prescan_particles_models(particles_paths: list[Path]) -> set[str]:
    """Quickly collect every `.model` path referenced by a list of `.particles` files."""
    models: set[str] = set()
    for pp in particles_paths:
        objs, _strs, errs = parse_file(str(pp))
        if errs:
            continue
        for cn, f in objs:
            if cn == "CLayerCompileCacheRendererProperty" and f.get(0) == "General.Mesh":
                val = f.get(3)
                if val:
                    models.add(str(val).replace("\\", "/").lstrip("/").lower())
    return models


def _build_full_vfx_plan(
    tables: dict[str, Any],
    file_idx: CaseInsensitiveFileIndex,
) -> dict[str, Any]:
    """
    Resolve 100% of 1.13c x D2R VFX bindings across missiles, overlays, ambient monsters,
    enemy timelines, player states, and player timelines, and partition cleanly into the
    13 packs (`common`, `ama..sor`, `act1..act5`).
    """
    # Step 1: Batch-extract all D2R metadata JSONs & timelines in one fast pass.
    meta_files: list[str] = (
        file_idx.list_prefix("data/hd/missiles", ".json")
        + [
            p
            for p in file_idx.list_prefix("data/hd/overlays", ".json")
            if "/warlock/" not in p and "/test/" not in p
        ]
        + ["data/hd/character/monsters.json"]
        + [p for p in file_idx.list_prefix("data/hd/character/enemy", ".json") if p.count("/") == 4]
        + [p for p in file_idx.list_prefix("data/hd/character/enemy", ".timelines") if "/warlock/" not in p]
        + [f"data/hd/character/player/{cname}.json" for _tok, cname in PLAYER_CLASS_D2R_NAMES]
        + [f"data/hd/character/player/{cname}/animation/combined.timelines" for _tok, cname in PLAYER_CLASS_D2R_NAMES]
    )
    file_idx.prefetch(meta_files)

    # Step 2: Load monsters.json and determine canonical pack per monster archetype
    monsters_json_path = file_idx.resolve("data/hd/character/monsters.json")
    if monsters_json_path is None:
        raise FileNotFoundError("Missing data/hd/character/monsters.json")
    monsters_json_raw = json.loads(monsters_json_path.read_text(encoding="utf-8-sig"))
    mon_d2r_map: dict[str, str] = {
        str(k).strip().lower(): str(v).strip().lower()
        for k, v in monsters_json_raw.items()
        if v
    }

    mon_acts: dict[str, list[int]] = tables.get("monActs") or {}
    base_acts: dict[str, set[int]] = defaultdict(set)
    for m in tables["monsters"]:
        mid = str(m["id"]).lower()
        bid = str(m.get("baseId") or mid).lower()
        acts = list(mon_acts.get(mid, []))
        tc0 = str(m.get("tc0") or "")
        if not acts and tc0.startswith("Act ") and len(tc0) >= 5 and tc0[4].isdigit():
            acts = [int(tc0[4])]
        for a in acts:
            base_acts[bid].add(a)

    mon_pref_group: dict[str, str] = {}
    for m in tables["monsters"]:
        mid = str(m["id"]).lower()
        bid = str(m.get("baseId") or mid).lower()
        if mid in _SUMMON_CLASS_MAP:
            mon_pref_group[mid] = _SUMMON_CLASS_MAP[mid]
        elif bid in _SUMMON_CLASS_MAP:
            mon_pref_group[mid] = _SUMMON_CLASS_MAP[bid]
        elif mid in _BOSS_ACT_MAP:
            mon_pref_group[mid] = _BOSS_ACT_MAP[mid]
        elif bid in _BOSS_ACT_MAP:
            mon_pref_group[mid] = _BOSS_ACT_MAP[bid]
        else:
            acts = sorted(set(mon_acts.get(mid, [])))
            if not acts:
                tc0 = str(m.get("tc0") or "")
                if tc0.startswith("Act ") and len(tc0) >= 5 and tc0[4].isdigit():
                    acts = [int(tc0[4])]
            if not acts and bid in base_acts:
                acts = sorted(base_acts[bid])
            if acts:
                mon_pref_group[mid] = f"act{acts[0]}"
            else:
                hc = int(m["hcIdx"])
                if hc < 160:
                    mon_pref_group[mid] = "act1"
                elif hc < 220:
                    mon_pref_group[mid] = "act2"
                elif hc < 280:
                    mon_pref_group[mid] = "act3"
                elif hc < 360:
                    mon_pref_group[mid] = "act4"
                else:
                    mon_pref_group[mid] = "act5"

    def _prefer_group(a: str | None, b: str) -> str:
        if a is None:
            return b
        if b in _CLASS_GROUP_SET and a not in _CLASS_GROUP_SET:
            return b
        if a in _CLASS_GROUP_SET and b not in _CLASS_GROUP_SET:
            return a
        if b.startswith("act") and a.startswith("act") and b < a:
            return b
        return a

    d2r_to_group: dict[str, str] = {}
    for m in tables["monsters"]:
        mid = str(m["id"]).lower()
        d2r = mon_d2r_map.get(mid)
        if not d2r:
            continue
        d2r_to_group[d2r] = _prefer_group(d2r_to_group.get(d2r), mon_pref_group[mid])

    # Load all unique enemy JSONs referenced by 1.13c monsters + prefetch skeletons
    enemy_docs: dict[str, dict[str, Any]] = {}
    enemy_root_info: dict[str, tuple[tuple[float, float, float], str | None, str | None]] = {}
    enemy_tl_path_by_d2r: dict[str, str] = {}
    skel_to_prefetch: set[str] = set()

    for d2r in sorted(set(d2r_to_group.keys())):
        ej_rel = f"data/hd/character/enemy/{d2r}.json"
        ej_path = file_idx.resolve(ej_rel)
        if ej_path is None:
            continue
        doc = json.loads(ej_path.read_text(encoding="utf-8-sig"))
        enemy_docs[d2r] = doc
        r_scale, skel_rel, sm_dir = _extract_unit_root_info(doc)
        enemy_root_info[d2r] = (r_scale, skel_rel, sm_dir)
        if skel_rel:
            skel_to_prefetch.add(skel_rel)
        tl_rel: str | None = None
        if sm_dir:
            cand = f"{sm_dir}/animation/combined.timelines"
            if file_idx.exists(cand):
                tl_rel = cand
        if tl_rel is None:
            cand = f"data/hd/character/enemy/{d2r}/animation/combined.timelines"
            if file_idx.exists(cand):
                tl_rel = cand
        if tl_rel is not None:
            enemy_tl_path_by_d2r[d2r] = tl_rel

    # Also load player JSONs + skeletons (for Paladin Holy Shield bone attachment)
    player_docs: dict[str, dict[str, Any]] = {}
    player_root_info: dict[str, tuple[tuple[float, float, float], str | None, str | None]] = {}
    for tok, cname in PLAYER_CLASS_D2R_NAMES:
        pj = file_idx.resolve(f"data/hd/character/player/{cname}.json")
        if pj is None:
            raise FileNotFoundError(f"Missing player JSON: data/hd/character/player/{cname}.json")
        doc = json.loads(pj.read_text(encoding="utf-8-sig"))
        player_docs[tok] = doc
        r_scale, skel_rel, sm_dir = _extract_unit_root_info(doc)
        player_root_info[tok] = (r_scale, skel_rel, sm_dir)
        if skel_rel:
            skel_to_prefetch.add(skel_rel)

    file_idx.prefetch(skel_to_prefetch)

    bone_pos_cache: dict[str, dict[str, tuple[float, float, float]]] = {}

    def get_bone_pos(skel_rel: str | None) -> dict[str, tuple[float, float, float]]:
        if not skel_rel:
            return {}
        hit = bone_pos_cache.get(skel_rel)
        if hit is not None:
            return hit
        sp = file_idx.resolve(skel_rel)
        bp = _compute_skeleton_bone_positions_yup(sp) if sp is not None else {}
        bone_pos_cache[skel_rel] = bp
        return bp

    # Unify pack per shared timeline file (e.g. lightningsentry & chargeboltsentry -> ass; baalclone & baalcrab -> act5)
    tl_to_group: dict[str, str] = {}
    for d2r, tl_rel in enemy_tl_path_by_d2r.items():
        tl_to_group[tl_rel] = _prefer_group(tl_to_group.get(tl_rel), d2r_to_group[d2r])

    # Step 3: Build missile ownership graph from 1.13c skills & monsters
    skill_class = {int(s["id"]): str(s["classCode"]) for s in tables["skills"]}
    sc_by_id = {int(r["id"]): r for r in tables["skillClient"]}
    missile_subs = {
        normalize_vfx_key(str(m["key"])): [normalize_vfx_key(str(x)) for x in m.get("subMissiles", [])]
        for m in tables["missiles"]
    }

    missile_cls_owners: dict[str, set[str]] = defaultdict(set)
    missile_act_owners: dict[str, set[str]] = defaultdict(set)
    for sc in tables["skillClient"]:
        cls = skill_class.get(int(sc["id"]))
        if not cls:
            continue
        queue = [
            normalize_vfx_key(str(sc.get(f) or ""))
            for f in ("cltMissile", "cltMissileA", "cltMissileB", "cltMissileC", "cltMissileD")
        ]
        seen: set[str] = set()
        while queue:
            cur = queue.pop()
            if not cur or cur in seen:
                continue
            seen.add(cur)
            missile_cls_owners[cur].add(cls)
            for sub in missile_subs.get(cur, []):
                queue.append(sub)

    for m in tables["monsters"]:
        mid = str(m["id"]).lower()
        d2r = mon_d2r_map.get(mid)
        g = d2r_to_group.get(d2r, mon_pref_group[mid]) if d2r else mon_pref_group[mid]
        queue = [normalize_vfx_key(str(x)) for x in m.get("modeMissiles", [])]
        for sid in m.get("skills", []):
            sc = sc_by_id.get(int(sid))
            if sc is not None:
                for fld in ("cltMissile", "cltMissileA", "cltMissileB", "cltMissileC", "cltMissileD"):
                    if sc.get(fld):
                        queue.append(normalize_vfx_key(str(sc[fld])))
        seen = set()
        while queue:
            cur = queue.pop()
            if not cur or cur in seen:
                continue
            seen.add(cur)
            if g in _CLASS_GROUP_SET:
                missile_cls_owners[cur].add(g)
            else:
                missile_act_owners[cur].add(g)
            for sub in missile_subs.get(cur, []):
                queue.append(sub)

    def assign_missile_group(mk: str, rv: str) -> str:
        nmk = normalize_vfx_key(mk)
        nrv = normalize_vfx_key(rv)
        cls_set = missile_cls_owners.get(nmk, set())
        if len(cls_set) == 1:
            return next(iter(cls_set))
        if len(cls_set) > 1:
            return "common"
        matched_cls = [
            cls for cls, kws in _CLASS_MISSILE_HINTS
            if any(kw in nmk or kw in nrv for kw in kws)
        ]
        if len(matched_cls) == 1:
            return matched_cls[0]
        act_set = sorted(missile_act_owners.get(nmk, set()))
        if act_set:
            return act_set[0]
        for act, kws in _ACT_MISSILE_HINTS:
            if any(kw in nmk or kw in nrv for kw in kws):
                return act
        return "common"

    def assign_overlay_group(oname: str, rel_json: str) -> str:
        parts = rel_json.split("/")
        subdir = parts[3] if len(parts) >= 4 else "common"
        if subdir in _OVERLAY_SUBDIR_GROUP:
            return _OVERLAY_SUBDIR_GROUP[subdir]
        if oname.startswith("hydra_"):
            return "sor"
        if any(k in oname for k in ("andariel", "brraise")):
            return "act1"
        if any(k in oname for k in ("duriel", "radament")):
            return "act2"
        if any(k in oname for k in ("mephisto", "fetish", "zakarum", "frogdemon", "thornedhulk")):
            return "act3"
        if any(k in oname for k in ("diablo", "izual", "fingermage")):
            return "act4"
        if any(k in oname for k in ("baal", "nihlathak", "overseer", "ancients", "succubus", "deathmauler", "reanimated")):
            return "act5"
        return "common"

    # Helper to turn raw bindings into catalog entries (still retaining raw particle rels for hoisting)
    def make_entry_from_bindings(
        group: str,
        bindings: list[dict[str, Any]],
        *,
        hide_vanilla_only: bool = False,
        keep_vanilla_sprite: bool = False,
        rotation_override: list[float] | None = None,
        do_not_inherit_rotation: bool = False,
        suppressed_skills: list[str] | None = None,
    ) -> dict[str, Any]:
        entities: list[dict[str, Any]] = []
        p_rels: list[str] = []
        for b in bindings:
            fn_low = str(b["filename"]).replace("\\", "/").lstrip("/").lower()
            if not file_idx.exists(fn_low):
                raise FileNotFoundError(f"Missing .particles asset: {b['filename']}")
            eid = _safe_slug(fn_low)
            p_rels.append(fn_low)
            ent: dict[str, Any] = {
                "effectId": eid,
                "hardKillOnDestroy": bool(b.get("hardKillOnDestroy", False)),
                "transform": b["transform"],
            }
            if b.get("inheritOnlyPosition"):
                ent["inheritOnlyPosition"] = True
            if "sourceSkill" in b:
                ent["sourceSkill"] = b["sourceSkill"]
            if "unitPart" in b:
                ent["unitPart"] = b["unitPart"]
            if "delaySec" in b and float(b["delaySec"]) > 0.0:
                ent["delaySec"] = float(b["delaySec"])
            if "durationSec" in b and float(b["durationSec"]) > 0.0:
                ent["durationSec"] = float(b["durationSec"])
            entities.append(ent)

        entry: dict[str, Any] = {"pack": group, "entities": entities}
        if suppressed_skills:
            entry["suppressedSkills"] = sorted(suppressed_skills)
        if hide_vanilla_only or (not entities):
            entry["hideVanillaOnly"] = True
        elif keep_vanilla_sprite:
            entry["keepVanillaSprite"] = True
        if rotation_override is not None:
            entry["rotationOverride"] = rotation_override
        if do_not_inherit_rotation:
            entry["doNotInheritRotation"] = True
        return {"entry": entry, "particles": p_rels}

    # Step 4: Resolve ALL 684 1.13c Missiles
    missiles_json_path = file_idx.resolve("data/hd/missiles/missiles.json")
    if missiles_json_path is None:
        raise FileNotFoundError("Missing data/hd/missiles/missiles.json")
    missiles_map_raw = json.loads(missiles_json_path.read_text(encoding="utf-8-sig"))
    m_by_low = {str(k).strip().lower(): v for k, v in missiles_map_raw.items()}
    m_by_norm = {normalize_vfx_key(str(k)): v for k, v in missiles_map_raw.items()}

    missile_plan: dict[str, dict[str, Any]] = {}
    for row in tables["missiles"]:
        mk = str(row["key"]).strip().lower()
        nmk = normalize_vfx_key(mk)
        if mk in m_by_low:
            rv = m_by_low[mk]
        elif nmk in m_by_norm:
            rv = m_by_norm[nmk]
        else:
            raise KeyError(f"1.13c missile '{mk}' missing from D2R missiles.json")
        if rv is None or str(rv).strip().lower() in ("", "null"):
            g = assign_missile_group(mk, "")
            missile_plan[nmk] = make_entry_from_bindings(g, [], hide_vanilla_only=True)
            continue
        rv_str = str(rv).strip()
        jp = file_idx.resolve(f"data/hd/missiles/{rv_str}.json")
        if jp is None:
            raise FileNotFoundError(f"Missing missile JSON for '{mk}' -> 'data/hd/missiles/{rv_str}.json'")
        parsed = _parse_unit_vfx_json(jp)
        if not parsed["bindings"]:
            if parsed["hasModel"]:
                # Pure physical 3D weapon missile (arrow/javelin/bolt/throwknife/glaive/pilum) -> keep classic 2D
                continue
            g = assign_missile_group(mk, rv_str)
            missile_plan[nmk] = make_entry_from_bindings(g, [], hide_vanilla_only=True)
            continue
        g = assign_missile_group(mk, rv_str)
        missile_plan[nmk] = make_entry_from_bindings(
            g,
            parsed["bindings"],
            keep_vanilla_sprite=bool(parsed["hasModel"]),
            rotation_override=parsed["rotationOverride"],
            do_not_inherit_rotation=bool(parsed["doNotInheritRotation"]),
            suppressed_skills=parsed["suppressedSkills"],
        )

    # Step 5: Resolve ALL 293 1.13c Overlays
    ov_jsons = [
        p
        for p in file_idx.list_prefix("data/hd/overlays", ".json")
        if p != "data/hd/overlays/common_dependencies.json"
        and "/warlock/" not in p
        and "/test/" not in p
    ]
    ov_by_stem = {Path(p).stem.lower(): p for p in ov_jsons}
    ov_by_norm: dict[str, str] = {}
    for p in ov_jsons:
        nk = normalize_vfx_key(Path(p).stem)
        ov_by_norm.setdefault(nk, p)

    overlay_plan: dict[str, dict[str, Any]] = {}
    for row in tables["overlays"]:
        oname = str(row["name"]).strip().lower()
        fn_113c = str(row["filename"]).strip().lower()
        noname = normalize_vfx_key(oname)
        rel_p = ov_by_stem.get(oname) or ov_by_norm.get(noname)
        if rel_p is None:
            # 0 'null' + 73/74 dev 'gleamtest3'/'gleamtest4' (in /test/) omitted
            continue
        jp = file_idx.resolve(rel_p)
        if jp is None:
            raise FileNotFoundError(f"Missing overlay JSON: {rel_p}")
        parsed = _parse_unit_vfx_json(jp)
        if not parsed["bindings"]:
            if fn_113c in ("", "null"):
                # 1.13c-null + empty D2R JSON (96, 115, 118, 143, 144, 162) omitted
                continue
            g = assign_overlay_group(oname, rel_p)
            overlay_plan[noname] = make_entry_from_bindings(g, [], hide_vanilla_only=True)
            continue
        g = assign_overlay_group(oname, rel_p)
        overlay_plan[noname] = make_entry_from_bindings(
            g,
            parsed["bindings"],
            rotation_override=parsed["rotationOverride"],
            do_not_inherit_rotation=bool(parsed["doNotInheritRotation"]),
            suppressed_skills=parsed["suppressedSkills"],
        )

    # Step 6: Resolve ALL 734 1.13c Monsters -> Ambient VFX & Enemy Timelines
    ambient_bindings_by_d2r: dict[str, list[dict[str, Any]]] = {}
    timeline_bindings_by_tl: dict[str, dict[str, list[dict[str, Any]]]] = {}

    for d2r, doc in enemy_docs.items():
        r_scale, skel_rel, _sm_dir = enemy_root_info[d2r]
        bp = get_bone_pos(skel_rel)
        amb = _parse_character_vfx_json(doc, r_scale, bp, include_unit_part=True)
        if amb:
            ambient_bindings_by_d2r[d2r] = amb
        tl_rel = enemy_tl_path_by_d2r.get(d2r)
        if tl_rel is not None and tl_rel not in timeline_bindings_by_tl:
            tl_path = file_idx.resolve(tl_rel)
            if tl_path is not None:
                tl_doc = json.loads(tl_path.read_text(encoding="utf-8-sig"))
                # Use the skeleton of the archetype owning the timeline directory if available
                tl_owner_d2r = tl_rel.split("/")[4] if len(tl_rel.split("/")) >= 5 else d2r
                if tl_owner_d2r in enemy_root_info:
                    tl_scale, tl_skel, _ = enemy_root_info[tl_owner_d2r]
                    tl_bp = get_bone_pos(tl_skel)
                else:
                    tl_scale, tl_bp = r_scale, bp
                parsed_tl = _parse_timeline_vfx_events(
                    tl_doc, tl_scale, tl_bp, file_idx, is_player=False
                )
                if parsed_tl:
                    timeline_bindings_by_tl[tl_rel] = parsed_tl

    monster_plan: dict[str, dict[str, Any]] = {}
    monster_tl_plan: dict[str, dict[str, dict[str, Any]]] = {}
    for m in tables["monsters"]:
        hc_key = str(int(m["hcIdx"]))
        mid = str(m["id"]).lower()
        d2r = mon_d2r_map.get(mid)
        if not d2r:
            continue
        amb = ambient_bindings_by_d2r.get(d2r)
        if amb:
            monster_plan[hc_key] = make_entry_from_bindings(d2r_to_group[d2r], amb)
        tl_rel = enemy_tl_path_by_d2r.get(d2r)
        if tl_rel is not None and tl_rel in timeline_bindings_by_tl:
            g_tl = tl_to_group[tl_rel]
            modes_out: dict[str, dict[str, Any]] = {}
            for mode_tok, b_list in sorted(timeline_bindings_by_tl[tl_rel].items()):
                modes_out[mode_tok] = make_entry_from_bindings(g_tl, b_list)
            monster_tl_plan[hc_key] = modes_out

    # Step 7: Player States (Paladin Holy Shield = state 101) & Player Timelines (Paladin Charge S2 + 7-class Death DT)
    player_states_plan: dict[str, dict[str, Any]] = {}
    pal_doc = player_docs["pal"]
    pal_scale, pal_skel, _ = player_root_info["pal"]
    pal_bp = get_bone_pos(pal_skel)
    pal_vfx = _parse_character_vfx_json(pal_doc, pal_scale, pal_bp, include_unit_part=False)
    hs_bindings = [b for b in pal_vfx if "holyshield" in str(b["filename"]).lower()]
    if not hs_bindings:
        raise FileNotFoundError("Missing Paladin Holy Shield VfxDefinitionComponent in paladin.json")
    player_states_plan["101"] = make_entry_from_bindings("pal", hs_bindings)

    player_tl_plan: dict[str, dict[str, dict[str, Any]]] = {}
    for tok, cname in PLAYER_CLASS_D2R_NAMES:
        tl_rel = f"data/hd/character/player/{cname}/animation/combined.timelines"
        tl_path = file_idx.resolve(tl_rel)
        if tl_path is None:
            raise FileNotFoundError(f"Missing player combined.timelines: {tl_rel}")
        tl_doc = json.loads(tl_path.read_text(encoding="utf-8-sig"))
        p_scale, p_skel, _ = player_root_info[tok]
        p_bp = get_bone_pos(p_skel)
        parsed_tl = _parse_timeline_vfx_events(
            tl_doc, p_scale, p_bp, file_idx, is_player=True, player_class=tok
        )
        modes_out = {}
        for mode_tok, b_list in sorted(parsed_tl.items()):
            # 7-class shared death blood pool lives in 'common'; Paladin Charge lives in 'pal'.
            g_ptl = "common" if mode_tok == "DT" else tok
            modes_out[mode_tok] = make_entry_from_bindings(g_ptl, b_list)
        if modes_out:
            player_tl_plan[tok] = modes_out

    # Step 8: Deduplicate cross-pack shared entries into 'common' with zero bloat to 'common'.
    # Any entry whose entire .particles set already lives in 'common' (always preloaded!) is
    # redirected to 'common' so identical bytecode is never duplicated in class/act packs.
    all_plan_items: list[dict[str, Any]] = []
    all_plan_items.extend(missile_plan.values())
    all_plan_items.extend(overlay_plan.values())
    all_plan_items.extend(monster_plan.values())
    for m_modes in monster_tl_plan.values():
        all_plan_items.extend(m_modes.values())
    all_plan_items.extend(player_states_plan.values())
    for p_modes in player_tl_plan.values():
        all_plan_items.extend(p_modes.values())

    common_particles: set[str] = set()
    particle_packs: dict[str, set[str]] = defaultdict(set)
    for item in all_plan_items:
        g = item["entry"]["pack"]
        for p in item["particles"]:
            particle_packs[p].add(g)
            if g == "common":
                common_particles.add(p)

    # Also promote particles shared by >=3 distinct packs into common_particles
    for p, gs in particle_packs.items():
        if len(gs) >= 3:
            common_particles.add(p)

    for item in all_plan_items:
        ps = item["particles"]
        if ps and item["entry"]["pack"] != "common" and all(p in common_particles for p in ps):
            item["entry"]["pack"] = "common"

    return {
        "missiles": missile_plan,
        "overlays": overlay_plan,
        "monsters": monster_plan,
        "monsterTimelines": monster_tl_plan,
        "playerStates": player_states_plan,
        "playerTimelines": player_tl_plan,
    }


def _merge_sibling_pack_textures(
    out_root: Path,
    target_groups: set[str],
    global_tex_requests: dict[str, dict[str, Any]],
) -> tuple[dict[Path, dict[str, Any]], dict[str, list[Path]]]:
    """Read existing sibling `packs/*.json` manifests and merge shared texture requests.

    Returns `(sibling_manifests_by_path, sibling_paths_by_tkey)` so any texture upgraded by
    a single-group rebake can also be synced atomically back into sibling manifests.
    """
    sibling_manifests: dict[Path, dict[str, Any]] = {}
    sibling_paths_by_tkey: dict[str, list[Path]] = defaultdict(list)
    packs_dir = out_root / "packs"
    if not packs_dir.is_dir():
        return sibling_manifests, sibling_paths_by_tkey

    rel_by_tkey = {str(req["key"]): low for low, req in global_tex_requests.items()}
    for pack_path in sorted(packs_dir.glob("*.json")):
        if pack_path.stem in target_groups:
            continue
        try:
            manifest = json.loads(pack_path.read_text(encoding="utf-8"))
        except Exception:
            continue
        if not isinstance(manifest, dict):
            continue
        textures = manifest.get("textures")
        if not isinstance(textures, dict):
            continue
        sibling_manifests[pack_path] = manifest
        for tkey, tmeta in textures.items():
            if tkey not in rel_by_tkey or not isinstance(tmeta, dict):
                continue
            sibling_paths_by_tkey[tkey].append(pack_path)
            sib_role = (
                "gradient"
                if bool(tmeta.get("isGradient"))
                else ("srgb" if tmeta.get("colorSpace") == "srgb" else "linear")
            )
            raw_sd = tmeta.get("subDiv")
            sib_sd: tuple[int, int] | None = (
                (int(raw_sd[0]), int(raw_sd[1]))
                if isinstance(raw_sd, list) and len(raw_sd) == 2
                else None
            )
            sib_clamp = bool(tmeta.get("clamp", False))
            low = rel_by_tkey[tkey]
            merge_texture_request(
                global_tex_requests,
                low,
                global_tex_requests[low]["path"],
                sib_role,
                sib_sd,
                sib_clamp,
            )
    return sibling_manifests, sibling_paths_by_tkey


def _atomic_write_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(payload, indent=2) + "\n"
    with tempfile.NamedTemporaryFile(
        mode="w",
        encoding="utf-8",
        dir=str(path.parent),
        prefix=f".{path.name}.",
        suffix=".tmp",
        delete=False,
    ) as tf:
        tf.write(text)
        tmp_path = Path(tf.name)
    try:
        os.replace(tmp_path, path)
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise


def _sync_upgraded_sibling_manifests(
    sibling_manifests: dict[Path, dict[str, Any]],
    sibling_paths_by_tkey: dict[str, list[Path]],
    baked_tex_meta_by_tkey: dict[str, dict[str, Any]],
) -> list[Path]:
    """Atomically sync any upgraded shared texture metadata back into sibling manifests."""
    dirty_paths: set[Path] = set()
    for tkey, new_meta in baked_tex_meta_by_tkey.items():
        for pack_path in sibling_paths_by_tkey.get(tkey, ()):
            manifest = sibling_manifests.get(pack_path)
            if manifest is None:
                continue
            textures = manifest.get("textures")
            if isinstance(textures, dict) and textures.get(tkey) != new_meta:
                textures[tkey] = dict(new_meta)
                dirty_paths.add(pack_path)
    updated: list[Path] = []
    for pack_path in sorted(dirty_paths):
        _atomic_write_json(pack_path, sibling_manifests[pack_path])
        updated.append(pack_path)
    return updated


def bake_d2r_vfx_groups(
    d2r_dir: str | Path | None,
    out_dir: str | Path,
    group: str = "all",
    *,
    bcdec_bin: str | Path | None = None,
    tables_json: str | Path | None = None,
    clean: bool = False,
) -> dict[str, Any]:
    if group == "all":
        target_groups = ALL_VFX_GROUPS
    elif group in ALL_VFX_GROUPS:
        target_groups = (group,)
    else:
        raise ValueError(
            f"Unsupported VFX group {group!r} (supported: 'all', {', '.join(repr(g) for g in ALL_VFX_GROUPS)})"
        )

    t0 = time.perf_counter()
    try:
        extracted = _resolve_d2r_extracted_root(d2r_dir)
    except FileNotFoundError:
        extracted = resolve_d2r_root(d2r_dir)

    casc_source: D2rDataSource | None = None
    try:
        casc_source = D2rDataSource(d2r_dir)
    except FileNotFoundError:
        casc_source = None

    out_root = Path(out_dir).expanduser().resolve()
    if clean and group == "all":
        for sub in ("packs", "textures", "meshes"):
            sub_dir = out_root / sub
            if sub_dir.is_dir():
                shutil.rmtree(sub_dir)
        cat_old = out_root / "catalog.json"
        if cat_old.is_file():
            cat_old.unlink()
    out_root.mkdir(parents=True, exist_ok=True)

    bcdec = Path(bcdec_bin).expanduser().resolve() if bcdec_bin else _resolve_bcdec_default()
    file_idx = CaseInsensitiveFileIndex(extracted, casc_source=casc_source)
    tables = _load_113c_tables(tables_json)

    plan = _build_full_vfx_plan(tables, file_idx)
    target_set = set(target_groups)

    # Gather unique .particles per target pack
    particles_per_group: dict[str, dict[str, str]] = {g: {} for g in target_groups}

    def collect_item_particles(item: dict[str, Any]) -> None:
        g = item["entry"]["pack"]
        if g not in target_set:
            return
        for fn_low in item["particles"]:
            particles_per_group[g][fn_low] = _safe_slug(fn_low)

    for item in plan["missiles"].values():
        collect_item_particles(item)
    for item in plan["overlays"].values():
        collect_item_particles(item)
    for item in plan["monsters"].values():
        collect_item_particles(item)
    for modes in plan["monsterTimelines"].values():
        for item in modes.values():
            collect_item_particles(item)
    for item in plan["playerStates"].values():
        collect_item_particles(item)
    for modes in plan["playerTimelines"].values():
        for item in modes.values():
            collect_item_particles(item)

    # Batch-extract ALL needed .particles in one CASC call
    all_needed_particles = sorted({
        fn_low for gmap in particles_per_group.values() for fn_low in gmap.keys()
    })
    file_idx.prefetch(all_needed_particles)
    resolved_particles: dict[str, Path] = {}
    for fn_low in all_needed_particles:
        pp = file_idx.resolve(fn_low)
        if pp is None:
            raise FileNotFoundError(f"Missing .particles asset: {fn_low}")
        resolved_particles[fn_low] = pp

    # Pre-scan and batch-extract ALL needed .model files before compiling so GR2 albedo lookup is instant
    raw_models = _prescan_particles_models(list(resolved_particles.values()))
    resolved_model_rels: set[str] = set()
    for rm in raw_models:
        rrel = file_idx.resolve_model_rel(rm)
        if rrel is not None:
            resolved_model_rels.add(rrel)
    file_idx.prefetch(resolved_model_rels)

    # Global cross-pack texture & mesh request tables (merged BEFORE encoding any WebP/GLB!)
    global_tex_requests: dict[str, dict[str, Any]] = {}
    global_mesh_requests: dict[str, tuple[str, Path]] = {}
    gr2_mat_cache: dict[str, tuple[str | None, str | None]] = {}

    pack_tex_rels: dict[str, set[str]] = {g: set() for g in target_groups}
    pack_mesh_rels: dict[str, set[str]] = {g: set() for g in target_groups}
    pack_effect_ids: dict[str, list[str]] = {}
    pack_pvfx_bytes: dict[str, int] = {}

    def resolve_mesh_materials(mesh_raw: str) -> tuple[str | None, str | None]:
        low = mesh_raw.replace("\\", "/").lstrip("/").lower()
        hit = gr2_mat_cache.get(low)
        if hit is not None:
            return hit
        mp = file_idx.resolve_model(low)
        if mp is None:
            gr2_mat_cache[low] = (None, None)
            return (None, None)
        alb, emi = extract_gr2_embedded_textures(mp)
        alb_ok = alb if (alb and file_idx.exists(alb)) else None
        emi_ok = emi if (emi and file_idx.exists(emi)) else None
        gr2_mat_cache[low] = (alb_ok, emi_ok)
        return (alb_ok, emi_ok)

    # Compile every target pack's .pvfx binary (recording global texture & mesh requests)
    for g in target_groups:
        pool = BinaryBlobPool()
        compiled_effects: list[dict[str, Any]] = []

        def make_reg_tex(cur_group: str):
            def _reg_tex(rel_path: str, role: str, sub_div: tuple[int, int] | None, clamp: bool) -> str:
                low = rel_path.replace("\\", "/").lstrip("/").lower()
                if not file_idx.exists(low):
                    raise FileNotFoundError(f"Missing VFX texture: {rel_path}")
                # Use placeholder Path until batch prefetch resolves all textures globally
                tkey = merge_texture_request(global_tex_requests, low, Path(), role, sub_div, clamp)
                pack_tex_rels[cur_group].add(low)
                return tkey
            return _reg_tex

        def make_reg_mesh(cur_group: str):
            def _reg_mesh(rel_path: str) -> str:
                low = rel_path.replace("\\", "/").lstrip("/").lower()
                hit = global_mesh_requests.get(low)
                if hit is not None:
                    pack_mesh_rels[cur_group].add(low)
                    return hit[0]
                mp = file_idx.resolve_model(low)
                if mp is None:
                    raise FileNotFoundError(f"Missing VFX model: {rel_path}")
                mkey = _safe_slug(low)
                global_mesh_requests[low] = (mkey, mp)
                pack_mesh_rels[cur_group].add(low)
                return mkey
            return _reg_mesh

        reg_tex_fn = make_reg_tex(g)
        reg_mesh_fn = make_reg_mesh(g)

        for fn_low, eid in sorted(particles_per_group[g].items(), key=lambda kv: kv[1]):
            eff = compile_particles_effect(
                eid,
                resolved_particles[fn_low],
                pool,
                reg_tex_fn,
                reg_mesh_fn,
                resolve_mesh_materials=resolve_mesh_materials,
            )
            compiled_effects.append(_sanitize_json_floats(eff))

        pvfx_rel = f"packs/{g}.pvfx"
        pack_pvfx_bytes[g] = write_pvfx_pack(out_root / pvfx_rel, g, compiled_effects, pool)
        pack_effect_ids[g] = [e["id"] for e in compiled_effects]

    # Preserve shared-texture fidelity across sibling manifests during single-group incremental bakes
    sibling_manifests: dict[Path, dict[str, Any]] = {}
    sibling_paths_by_tkey: dict[str, list[Path]] = {}
    if group != "all":
        sibling_manifests, sibling_paths_by_tkey = _merge_sibling_pack_textures(
            out_root, target_set, global_tex_requests
        )

    # Batch-extract ALL unique referenced textures across all target packs BEFORE encoding WebP!
    file_idx.prefetch(list(global_tex_requests.keys()))
    for low, req in global_tex_requests.items():
        tp = file_idx.resolve(low)
        if tp is None:
            raise FileNotFoundError(f"Missing VFX texture: {low}")
        req["path"] = tp

    # Bake each unique texture ONCE with the globally merged metadata
    baked_tex_meta: dict[str, dict[str, Any]] = {}
    baked_tex_meta_by_tkey: dict[str, dict[str, Any]] = {}
    tex_bytes_total = 0
    for low, req in sorted(global_tex_requests.items(), key=lambda kv: kv[1]["key"]):
        tkey = req["key"]
        rel_webp = f"textures/{tkey}.webp"
        out_webp = out_root / rel_webp
        tmeta = _bake_vfx_texture(
            req["path"],
            req["rel"],
            out_webp,
            role=req["role"],
            sub_div=req["sub_div"],
            clamp=req["clamp"],
            bcdec_bin=bcdec,
        )
        tmeta["file"] = rel_webp
        baked_tex_meta[low] = tmeta
        baked_tex_meta_by_tkey[tkey] = tmeta
        tex_bytes_total += out_webp.stat().st_size

    if group != "all" and sibling_manifests:
        _sync_upgraded_sibling_manifests(
            sibling_manifests, sibling_paths_by_tkey, baked_tex_meta_by_tkey
        )

    # Bake each unique mesh ONCE
    baked_mesh_meta: dict[str, dict[str, Any]] = {}
    mesh_bytes_total = 0
    for low, (mkey, m_path) in sorted(global_mesh_requests.items(), key=lambda kv: kv[1][0]):
        rel_glb = f"meshes/{mkey}.glb"
        out_glb = out_root / rel_glb
        mmeta = export_vfx_mesh_glb(m_path, out_glb)
        mmeta["file"] = rel_glb
        baked_mesh_meta[low] = mmeta
        mesh_bytes_total += out_glb.stat().st_size

    # Write per-pack manifests (`packs/<group>.json`) sharing identical merged texture/mesh metadata
    pack_rels: dict[str, str] = {}
    for g in target_groups:
        pack_rel = f"packs/{g}.json"
        pack_rels[g] = pack_rel
        p_tex: dict[str, dict[str, Any]] = {}
        for low in sorted(pack_tex_rels[g], key=lambda x: global_tex_requests[x]["key"]):
            p_tex[global_tex_requests[low]["key"]] = dict(baked_tex_meta[low])
        p_mesh: dict[str, dict[str, Any]] = {}
        for low in sorted(pack_mesh_rels[g], key=lambda x: global_mesh_requests[x][0]):
            p_mesh[global_mesh_requests[low][0]] = dict(baked_mesh_meta[low])
        pack_manifest = {
            "schema": 2,
            "group": g,
            "pvfxFile": f"packs/{g}.pvfx",
            "effectIds": pack_effect_ids[g],
            "textures": p_tex,
            "meshes": p_mesh,
        }
        (out_root / pack_rel).parent.mkdir(parents=True, exist_ok=True)
        (out_root / pack_rel).write_text(json.dumps(pack_manifest, indent=2) + "\n", encoding="utf-8")

    # Build catalog.json (full overwrite for --group=all, surgical merge for single --group=<name>)
    catalog_path = out_root / "catalog.json"
    existing_catalog: dict[str, Any] = {}
    if group != "all" and catalog_path.is_file():
        try:
            existing_catalog = json.loads(catalog_path.read_text(encoding="utf-8"))
        except Exception:
            existing_catalog = {}

    merged_packs = dict(existing_catalog.get("packs") or {})
    merged_packs.update(pack_rels)

    merged_missiles = dict(existing_catalog.get("missiles") or {})
    for mk, item in plan["missiles"].items():
        if item["entry"]["pack"] in target_set:
            merged_missiles[mk] = item["entry"]

    merged_overlays = dict(existing_catalog.get("overlays") or {})
    for ok, item in plan["overlays"].items():
        if item["entry"]["pack"] in target_set:
            merged_overlays[ok] = item["entry"]

    merged_monsters = dict(existing_catalog.get("monsters") or {})
    for hk, item in plan["monsters"].items():
        if item["entry"]["pack"] in target_set:
            merged_monsters[hk] = item["entry"]

    merged_monster_tl: dict[str, dict[str, Any]] = {
        k: dict(v) for k, v in (existing_catalog.get("monsterTimelines") or {}).items()
    }
    for hk, modes in plan["monsterTimelines"].items():
        for mt, item in modes.items():
            if item["entry"]["pack"] in target_set:
                merged_monster_tl.setdefault(hk, {})[mt] = item["entry"]

    merged_player_states = dict(existing_catalog.get("playerStates") or {})
    for sk, item in plan["playerStates"].items():
        if item["entry"]["pack"] in target_set:
            merged_player_states[sk] = item["entry"]

    merged_player_tl: dict[str, dict[str, Any]] = {
        k: dict(v) for k, v in (existing_catalog.get("playerTimelines") or {}).items()
    }
    for ck, modes in plan["playerTimelines"].items():
        for mt, item in modes.items():
            if item["entry"]["pack"] in target_set:
                merged_player_tl.setdefault(ck, {})[mt] = item["entry"]

    catalog: dict[str, Any] = {
        "schema": 2,
        "version": CATALOG_VERSION,
        "generatedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "packs": dict(sorted(merged_packs.items())),
        "missiles": dict(sorted(merged_missiles.items())),
        "overlays": dict(sorted(merged_overlays.items())),
        "monsters": dict(sorted(merged_monsters.items())),
        "monsterTimelines": {
            k: dict(sorted(v.items())) for k, v in sorted(merged_monster_tl.items(), key=lambda kv: int(kv[0]) if kv[0].isdigit() else 999999)
        },
        "playerStates": dict(sorted(merged_player_states.items())),
        "playerTimelines": {
            k: dict(sorted(v.items())) for k, v in sorted(merged_player_tl.items())
        },
    }
    catalog_path.write_text(json.dumps(catalog, indent=2) + "\n", encoding="utf-8")

    elapsed = round(time.perf_counter() - t0, 2)
    pvfx_total = sum(pack_pvfx_bytes.values())
    total_effects = sum(len(v) for v in pack_effect_ids.values())
    stats = {
        "group": group,
        "packs": len(target_groups),
        "effects": total_effects,
        "uniqueParticles": len(all_needed_particles),
        "missiles": len(merged_missiles),
        "overlays": len(merged_overlays),
        "monsters": len(merged_monsters),
        "monsterTimelines": len(merged_monster_tl),
        "playerStates": len(merged_player_states),
        "playerTimelines": len(merged_player_tl),
        "textures": len(baked_tex_meta),
        "meshes": len(baked_mesh_meta),
        "pvfxBytes": pvfx_total,
        "texBytes": tex_bytes_total,
        "meshBytes": mesh_bytes_total,
        "elapsedSec": elapsed,
    }
    print(
        f"[bake_d2r_vfx] group={group} packs={stats['packs']} "
        f"effects={stats['effects']} (unique={stats['uniqueParticles']}) "
        f"missiles={stats['missiles']} overlays={stats['overlays']} "
        f"monsters={stats['monsters']} monsterTimelines={stats['monsterTimelines']} "
        f"playerStates={stats['playerStates']} playerTimelines={stats['playerTimelines']} "
        f"textures={stats['textures']} ({tex_bytes_total/1024/1024:.2f} MB) "
        f"meshes={stats['meshes']} ({mesh_bytes_total/1024/1024:.2f} MB) "
        f"pvfx={pvfx_total/1024/1024:.2f} MB in {elapsed}s"
    )
    for g in target_groups:
        print(
            f"  pack={g:8s} effects={len(pack_effect_ids[g]):3d} "
            f"pvfx={pack_pvfx_bytes[g]/1024/1024:5.2f} MB "
            f"tex={len(pack_tex_rels[g]):3d} mesh={len(pack_mesh_rels[g]):3d}"
        )
    return stats


def bake_d2r_vfx_group(
    d2r_dir: str | Path | None,
    out_dir: str | Path,
    group: str = "all",
    *,
    bcdec_bin: str | Path | None = None,
    tables_json: str | Path | None = None,
    clean: bool = False,
) -> dict[str, Any]:
    """Alias for `bake_d2r_vfx_groups` preserving backward compatibility."""
    return bake_d2r_vfx_groups(
        d2r_dir,
        out_dir,
        group,
        bcdec_bin=bcdec_bin,
        tables_json=tables_json,
        clean=clean,
    )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Bake D2R PopcornFX v2 VFX packs (schema v2)")
    parser.add_argument("--d2r-dir", default=None, help="D2R data root (loose or CASC, or D2R_DATA_DIR)")
    parser.add_argument("--out", required=True, help="Output VFX pack root (e.g. public/d2r-vfx)")
    parser.add_argument(
        "--group",
        default="all",
        help=f"VFX pack group to bake (default: all; options: all, {', '.join(ALL_VFX_GROUPS)})",
    )
    parser.add_argument("--bcdec-bin", default=None, help="Optional path to bcdec_cli binary")
    parser.add_argument("--tables-json", default=None, help="Optional pre-exported 1.13c tables JSON")
    parser.add_argument(
        "--clean",
        action="store_true",
        help="Remove existing packs/textures/meshes/catalog.json before baking --group=all",
    )
    args = parser.parse_args(argv)

    try:
        bake_d2r_vfx_groups(
            args.d2r_dir,
            args.out,
            args.group,
            bcdec_bin=args.bcdec_bin,
            tables_json=args.tables_json,
            clean=bool(args.clean),
        )
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
