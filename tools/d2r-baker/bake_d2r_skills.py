#!/usr/bin/env python3
"""
D2R HD Skill Icons & Skill Tree Panels Baker (`tools/d2r-baker/bake_d2r_skills.py`).

Extracts all 7 classic v1.13c classes' HD skill icons (`*skillicon.sprite`),
generic submenu skill icons (`submenu/skillicon.sprite`), and authentic D2R
horizontal-tab skill tree panel art (`panel_bg.sprite`, `panel_skilltreebg.sprite`,
`closebtn_4x.sprite`, `*skilltree.sprite`) + layout coordinates from
`data/global/ui/layouts/skillstreepanelhd.json`.

Outputs inside `--out-root` (e.g. `public/d2r/`):
  - `skills/skills-hd.json` + `skills/page-*.webp` (`D2rHdItemIconsManifest`, schema 1)
  - `skill-panels/manifest.json` + `skill-panels/shared/*.webp` + `skill-panels/<cls>/tab-{0,1,2}.webp`
  - Optionally patches `index.json` in-place to set `skillIconsManifest` & `skillPanelsManifest`
    while preserving all existing Phase 1/2/3 fields.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
from pathlib import Path
from typing import Any

from PIL import Image

_THIS_DIR = Path(__file__).resolve().parent
if str(_THIS_DIR) not in sys.path:
    sys.path.insert(0, str(_THIS_DIR))

from d2r_sprite import decode_d2r_sprite, slice_spa1_strip

GUTTER_PX = 2

CLASS_CODES: tuple[str, ...] = ("ama", "sor", "nec", "pal", "bar", "dru", "ass")

CLASS_ICON_SPRITES: dict[str, str] = {
    "ama": "data/hd/global/ui/spells/amazon/amskillicon.sprite",
    "sor": "data/hd/global/ui/spells/sorceress/soskillicon.sprite",
    "nec": "data/hd/global/ui/spells/necromancer/neskillicon.sprite",
    "pal": "data/hd/global/ui/spells/paladin/paskillicon.sprite",
    "bar": "data/hd/global/ui/spells/barbarian/baskillicon.sprite",
    "dru": "data/hd/global/ui/spells/druid/drskillicon.sprite",
    "ass": "data/hd/global/ui/spells/assassin/asskillicon.sprite",
}

CLASS_TREE_SPRITES: dict[str, str] = {
    "ama": "data/hd/global/ui/spells/skill_trees/amskilltree.sprite",
    "sor": "data/hd/global/ui/spells/skill_trees/soskilltree.sprite",
    "nec": "data/hd/global/ui/spells/skill_trees/neskilltree.sprite",
    "pal": "data/hd/global/ui/spells/skill_trees/paskilltree.sprite",
    "bar": "data/hd/global/ui/spells/skill_trees/baskilltree.sprite",
    "dru": "data/hd/global/ui/spells/skill_trees/drskilltree.sprite",
    "ass": "data/hd/global/ui/spells/skill_trees/asskilltree.sprite",
}

GENERIC_ICON_SPRITE = "data/hd/global/ui/spells/submenu/skillicon.sprite"
PANEL_BG_SPRITE = "data/hd/global/ui/panel/panel_bg.sprite"
PANEL_TREE_BG_SPRITE = "data/hd/global/ui/spells/skill_trees/panel_skilltreebg.sprite"
CLOSE_BTN_SPRITE = "data/hd/global/ui/panel/closebtn_4x.sprite"
LAYOUT_HD_JSON = "data/global/ui/layouts/skillstreepanelhd.json"
PROFILE_HD_JSON = "data/global/ui/layouts/_profilehd.json"

# Default generic v1.13c Skillicon.DC6 frame mapping (matches src/baker/packers/pack-skill-assets.ts)
DEFAULT_GENERIC_SKILL_FRAMES: dict[str, int] = {
    "skill_0": 2,
    "skill_0_active": 3,
    "skill_0_sword": 2,
    "skill_0_fist": 0,
    "skill_1": 0,
    "skill_1_active": 1,
    "skill_2": 6,
    "skill_2_active": 7,
    "skill_3": 4,
    "skill_3_active": 5,
    "skill_4": 12,
    "skill_4_active": 13,
    "skill_5": 10,
    "skill_5_active": 11,
    "skill_217": 14,
    "skill_217_active": 15,
    "skill_218": 14,
    "skill_218_active": 15,
    "skill_219": 18,
    "skill_219_active": 19,
    "skill_220": 18,
    "skill_220_active": 19,
    "skill_350": 2,
    "skill_350_active": 3,
}

# Verified against D2R data/local/lng/strings/skills.json (SkillCategory*) and
# diablo2-web CLASS_VERTICAL_TABS: across all 7 classes, D2R horizontal Tab0..2
# (frames 0, 1, 2 left-to-right) map symmetrically to canonical tab indices (2, 1, 0).
def d2r_frame_for_canonical_tab(tab: int) -> int:
    if tab not in (0, 1, 2):
        raise ValueError(f"Invalid canonical skill tab index {tab}; expected 0, 1, or 2")
    return 2 - tab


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
    raise FileNotFoundError(
        f"D2R extracted data/hd directory not found under {base}. "
        "Pass --d2r-dir pointing to an extracted D2R tree or set D2R_DATA_DIR."
    )


def _strip_jsonc(raw: str) -> str:
    """Strip UTF-8 BOM, // line comments (outside strings), /* */ blocks, and trailing commas."""
    text = raw.lstrip("\ufeff")
    out: list[str] = []
    i = 0
    n = len(text)
    in_str = False
    while i < n:
        ch = text[i]
        if in_str:
            out.append(ch)
            if ch == "\\" and i + 1 < n:
                out.append(text[i + 1])
                i += 2
                continue
            if ch == '"':
                in_str = False
            i += 1
            continue
        if ch == '"':
            in_str = True
            out.append(ch)
            i += 1
        elif ch == "/" and i + 1 < n and text[i + 1] == "/":
            i += 2
            while i < n and text[i] not in ("\r", "\n"):
                i += 1
        elif ch == "/" and i + 1 < n and text[i + 1] == "*":
            i += 2
            while i + 1 < n and not (text[i] == "*" and text[i + 1] == "/"):
                i += 1
            i += 2
        else:
            out.append(ch)
            i += 1
    cleaned = "".join(out)
    # Remove trailing commas before } or ]
    cleaned = re.sub(r",(\s*[}\]])", r"\1", cleaned)
    return cleaned


def _parse_layout_hd(
    root: Path,
    panel_bg_size: tuple[int, int],
    tree_bg_size: tuple[int, int],
    tree_frame_size: tuple[int, int],
    close_frame_size: tuple[int, int],
    icon_src_size: int,
) -> dict[str, Any]:
    layout_path = root / LAYOUT_HD_JSON
    if not layout_path.is_file():
        raise FileNotFoundError(f"Missing D2R layout file: {layout_path}")
    doc = json.loads(_strip_jsonc(layout_path.read_text(encoding="utf-8-sig")))
    fields = doc.get("fields", {})
    children = doc.get("children", [])

    def find_child(name: str) -> dict[str, Any]:
        for c in children:
            if c.get("name") == name:
                return c
        raise KeyError(f"Missing child widget '{name}' in {LAYOUT_HD_JSON}")

    title_rect = {"x": 91, "y": 64, "w": 972, "h": 71}
    profile_path = root / PROFILE_HD_JSON
    if profile_path.is_file():
        prof = json.loads(_strip_jsonc(profile_path.read_text(encoding="utf-8-sig")))
        tr = prof.get("InGamePanelTitleRect")
        if isinstance(tr, dict):
            title_rect = {
                "x": int(tr.get("x", 91)),
                "y": int(tr.get("y", 64)),
                "w": int(tr.get("width", 972)),
                "h": int(tr.get("height", 71)),
            }

    tree_bg_pos = find_child("TreeBackground").get("fields", {}).get("rect", {})
    tab_rects = []
    tab_bg_origin = {"x": 132, "y": 160}
    for i in range(3):
        tw = find_child(f"Tab{i}")
        ar = tw.get("fields", {}).get("activationRect", {})
        tab_rects.append({
            "x": int(ar["x"]),
            "y": int(ar["y"]),
            "w": int(ar["width"]),
            "h": int(ar["height"]),
        })
        if i == 0:
            for tc in tw.get("children", []):
                if tc.get("name") == "Background":
                    br = tc.get("fields", {}).get("rect", {})
                    if "x" in br and "y" in br:
                        tab_bg_origin = {"x": int(br["x"]), "y": int(br["y"])}

    tab_text_rects = []
    for i in range(3):
        tr = find_child(f"TextTab{i}").get("fields", {}).get("rect", {})
        tab_text_rects.append({
            "x": int(tr["x"]),
            "y": int(tr["y"]),
            "w": int(tr["width"]),
            "h": int(tr["height"]),
        })

    counter_r = find_child("SkillCounter").get("fields", {}).get("rect", {})
    socket_r = find_child("CounterTemplate").get("fields", {}).get("rect", {})
    cancel_r = find_child("Cancel").get("fields", {}).get("rect", {})

    skill_cols = [int(v) for v in fields["skillColumn"]]
    skill_rows = [int(v) for v in fields["skillRow"]]
    if len(skill_cols) != 3 or len(skill_rows) != 6:
        raise ValueError(f"Expected 3 skillColumn and 6 skillRow entries, got {len(skill_cols)}x{len(skill_rows)}")

    return {
        "canvasW": int(panel_bg_size[0]),
        "canvasH": int(panel_bg_size[1]),
        "treeBgRect": {
            "x": int(tree_bg_pos.get("x", 68)),
            "y": int(tree_bg_pos.get("y", 145)),
            "w": int(tree_bg_size[0]),
            "h": int(tree_bg_size[1]),
        },
        "tabBgRect": {
            "x": int(tab_bg_origin["x"]),
            "y": int(tab_bg_origin["y"]),
            "w": int(tree_frame_size[0]),
            "h": int(tree_frame_size[1]),
        },
        "tabRects": tab_rects,
        "tabTextRects": tab_text_rects,
        "skillCols": skill_cols,
        "skillRows": skill_rows,
        "iconSize": int(icon_src_size),
        "titleRect": title_rect,
        "counterRect": {
            "x": int(counter_r["x"]),
            "y": int(counter_r["y"]),
            "w": int(counter_r["width"]),
            "h": int(counter_r["height"]),
        },
        "socketRect": {
            "x": int(socket_r.get("x", 148)),
            "y": int(socket_r.get("y", 82)),
            "w": int(socket_r.get("width", 52)),
            "h": int(socket_r.get("height", 52)),
        },
        "cancelRect": {
            "x": int(cancel_r["x"]),
            "y": int(cancel_r["y"]),
            "w": int(close_frame_size[0]),
            "h": int(close_frame_size[1]),
        },
    }


def _pack_uniform_icons(
    items: list[tuple[str, Image.Image]],
    out_dir: Path,
    page_size: int = 2048,
    quality: int = 90,
) -> dict[str, Any]:
    out_dir.mkdir(parents=True, exist_ok=True)
    # Remove stale page-*.webp so output is deterministic
    for old in out_dir.glob("page-*.webp"):
        old.unlink()

    pages: list[Image.Image] = []
    rects: dict[str, dict[str, int]] = {}
    cur_x = 0
    cur_y = 0
    shelf_h = 0
    page_idx = -1

    def new_page() -> None:
        nonlocal cur_x, cur_y, shelf_h, page_idx
        pages.append(Image.new("RGBA", (page_size, page_size), (0, 0, 0, 0)))
        page_idx += 1
        cur_x = 0
        cur_y = 0
        shelf_h = 0

    new_page()
    for key, img in items:
        w, h = img.size
        if w > page_size or h > page_size:
            raise ValueError(f"Skill icon '{key}' size {w}x{h} exceeds page_size={page_size}")
        if cur_x + w > page_size:
            cur_x = 0
            cur_y += shelf_h + GUTTER_PX
            shelf_h = 0
        if cur_y + h > page_size:
            new_page()
        pages[page_idx].paste(img, (cur_x, cur_y))
        rects[key] = {"page": page_idx, "x": cur_x, "y": cur_y, "w": w, "h": h}
        cur_x += w + GUTTER_PX
        shelf_h = max(shelf_h, h)

    pages_meta: list[dict[str, Any]] = []
    for idx, page_img in enumerate(pages):
        # Trim unused bottom/right margin on the last (or any) page to shrink WebP + VRAM
        bbox = page_img.getbbox()
        if bbox is not None:
            trim_w = min(page_size, ((bbox[2] + 3) // 4) * 4)
            trim_h = min(page_size, ((bbox[3] + 3) // 4) * 4)
            page_img = page_img.crop((0, 0, trim_w, trim_h))
        fname = f"page-{idx}.webp"
        page_img.save(out_dir / fname, format="WEBP", quality=quality, method=5)
        pages_meta.append({"file": fname, "width": page_img.width, "height": page_img.height})

    manifest = {"schema": 1, "pages": pages_meta, "rects": rects}
    (out_dir / "skills-hd.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    return manifest


def _save_scaled_webp(
    img: Image.Image,
    dest: Path,
    scale: float,
    quality: int,
) -> tuple[int, int]:
    dest.parent.mkdir(parents=True, exist_ok=True)
    if scale < 0.999:
        tw = max(4, round(img.width * scale))
        th = max(4, round(img.height * scale))
        img = img.resize((tw, th), Image.Resampling.LANCZOS)
    img.save(dest, format="WEBP", quality=quality, method=5)
    return img.size


def bake_d2r_skills(
    d2r_dir: str | Path | None,
    out_root: str | Path,
    skill_map_json: str | Path,
    *,
    icon_size: int = 128,
    icon_quality: int = 90,
    panel_scale: float = 0.65,
    panel_quality: int = 86,
    update_index: bool = True,
    bcdec_bin: str | Path | None = None,
) -> dict[str, Any]:
    root = _resolve_d2r_extracted_root(d2r_dir)
    out_path = Path(out_root).expanduser().resolve()
    out_path.mkdir(parents=True, exist_ok=True)
    bcdec = Path(bcdec_bin).expanduser().resolve() if bcdec_bin else None

    smap = json.loads(Path(skill_map_json).read_text(encoding="utf-8"))
    class_skills: list[dict[str, Any]] = smap.get("classSkills", [])
    generic_frames: dict[str, int] = dict(DEFAULT_GENERIC_SKILL_FRAMES)
    if isinstance(smap.get("genericSkills"), dict):
        generic_frames.update({str(k): int(v) for k, v in smap["genericSkills"].items()})

    # 1. Decode all 7 class skill icon strips + generic submenu strip
    class_strips: dict[str, list[Image.Image]] = {}
    icon_src_size = 130
    for cls in CLASS_CODES:
        sp = root / CLASS_ICON_SPRITES[cls]
        if not sp.is_file():
            raise FileNotFoundError(f"Missing D2R skill icon sprite: {sp}")
        frames = slice_spa1_strip(sp.read_bytes(), bcdec_bin=bcdec)
        if not frames:
            raise ValueError(f"Decoded 0 frames from {sp}")
        icon_src_size = frames[0].width
        class_strips[cls] = frames

    gen_path = root / GENERIC_ICON_SPRITE
    if not gen_path.is_file():
        raise FileNotFoundError(f"Missing D2R generic skill icon sprite: {gen_path}")
    gen_frames = slice_spa1_strip(gen_path.read_bytes(), bcdec_bin=bcdec)

    def resize_icon(img: Image.Image) -> Image.Image:
        if img.size == (icon_size, icon_size):
            return img
        return img.resize((icon_size, icon_size), Image.Resampling.LANCZOS)

    packed_items: list[tuple[str, Image.Image]] = []
    seen_keys: set[str] = set()
    # Deduplicate identical generic source frames via alias mapping after packing
    for entry in sorted(class_skills, key=lambda r: int(r["id"])):
        sid = int(entry["id"])
        cls = str(entry["classCode"]).lower()
        icon_cel = int(entry["iconCel"])
        frames = class_strips.get(cls)
        if frames is None:
            raise KeyError(f"Unknown classCode '{cls}' for skillId={sid}")
        if icon_cel < 0 or icon_cel >= len(frames):
            raise IndexError(
                f"Skill {sid} ({cls}) iconCel={icon_cel} out of bounds for {len(frames)} frames"
            )
        k_norm = f"skill_{sid}"
        if k_norm not in seen_keys:
            packed_items.append((k_norm, resize_icon(frames[icon_cel])))
            seen_keys.add(k_norm)
        if icon_cel + 1 < len(frames):
            k_act = f"skill_{sid}_active"
            if k_act not in seen_keys:
                packed_items.append((k_act, resize_icon(frames[icon_cel + 1])))
                seen_keys.add(k_act)

    generic_frame_to_key: dict[int, str] = {}
    generic_aliases: dict[str, str] = {}
    for gkey, fidx in sorted(generic_frames.items()):
        if fidx < 0 or fidx >= len(gen_frames):
            raise IndexError(
                f"Generic skill '{gkey}' frameIndex={fidx} out of bounds for {len(gen_frames)} frames"
            )
        if fidx in generic_frame_to_key:
            generic_aliases[gkey] = generic_frame_to_key[fidx]
        else:
            generic_frame_to_key[fidx] = gkey
            packed_items.append((gkey, resize_icon(gen_frames[fidx])))
            seen_keys.add(gkey)

    skills_dir = out_path / "skills"
    skills_manifest = _pack_uniform_icons(packed_items, skills_dir, quality=icon_quality)
    for alias_key, target_key in generic_aliases.items():
        skills_manifest["rects"][alias_key] = dict(skills_manifest["rects"][target_key])
    (skills_dir / "skills-hd.json").write_text(
        json.dumps(skills_manifest, indent=2) + "\n", encoding="utf-8"
    )

    # 2. Decode and bake shared D2R skill tree panel chrome + 7x3 class tree backgrounds
    panels_dir = out_path / "skill-panels"
    panel_bg_img = decode_d2r_sprite((root / PANEL_BG_SPRITE).read_bytes(), bcdec_bin=bcdec)
    tree_bg_img = decode_d2r_sprite((root / PANEL_TREE_BG_SPRITE).read_bytes(), bcdec_bin=bcdec)
    close_frames = slice_spa1_strip((root / CLOSE_BTN_SPRITE).read_bytes(), bcdec_bin=bcdec)
    if len(close_frames) < 4:
        raise ValueError(f"Expected 4 frames in {CLOSE_BTN_SPRITE}, got {len(close_frames)}")
    cw, ch = close_frames[0].size
    close_strip = Image.new("RGBA", (cw * len(close_frames), ch), (0, 0, 0, 0))
    for i, cf in enumerate(close_frames):
        close_strip.paste(cf, (i * cw, 0))

    pbg_w, pbg_h = _save_scaled_webp(
        panel_bg_img, panels_dir / "shared" / "panel_bg.webp", panel_scale, panel_quality
    )
    tbg_w, tbg_h = _save_scaled_webp(
        tree_bg_img, panels_dir / "shared" / "panel_skilltreebg.webp", panel_scale, panel_quality
    )
    # Keep closebtn crisp at native 332x84 (~6 KB WebP)
    cbtn_w, cbtn_h = _save_scaled_webp(
        close_strip, panels_dir / "shared" / "closebtn.webp", 1.0, max(panel_quality, 90)
    )

    classes_meta: dict[str, Any] = {}
    sample_tree_frame_size = (895, 1169)
    for cls in CLASS_CODES:
        tp = root / CLASS_TREE_SPRITES[cls]
        if not tp.is_file():
            raise FileNotFoundError(f"Missing D2R skill tree sprite: {tp}")
        tframes = slice_spa1_strip(tp.read_bytes(), bcdec_bin=bcdec)
        if len(tframes) != 3:
            raise ValueError(f"Expected 3 frames in {tp}, got {len(tframes)}")
        sample_tree_frame_size = tframes[0].size
        tab_files: list[str] = []
        for canonical_tab in (0, 1, 2):
            d2r_idx = d2r_frame_for_canonical_tab(canonical_tab)
            rel = f"{cls}/tab-{canonical_tab}.webp"
            _save_scaled_webp(tframes[d2r_idx], panels_dir / rel, panel_scale, panel_quality)
            tab_files.append(rel)
        classes_meta[cls] = {"tabs": tab_files}

    layout = _parse_layout_hd(
        root,
        panel_bg_size=panel_bg_img.size,
        tree_bg_size=tree_bg_img.size,
        tree_frame_size=sample_tree_frame_size,
        close_frame_size=(cw, ch),
        icon_src_size=icon_src_size,
    )

    panels_manifest: dict[str, Any] = {
        "schema": 1,
        "shared": {
            "panelBg": {"file": "shared/panel_bg.webp", "width": pbg_w, "height": pbg_h},
            "treeBg": {"file": "shared/panel_skilltreebg.webp", "width": tbg_w, "height": tbg_h},
            "closeBtn": {
                "file": "shared/closebtn.webp",
                "width": cbtn_w,
                "height": cbtn_h,
                "frames": len(close_frames),
            },
        },
        "layout": layout,
        "classes": classes_meta,
    }
    (panels_dir / "manifest.json").write_text(
        json.dumps(panels_manifest, indent=2) + "\n", encoding="utf-8"
    )

    # 3. Optionally patch index.json preserving all existing Phase 1/2/3 entries
    index_path = out_path / "index.json"
    if update_index and index_path.is_file():
        cat = json.loads(index_path.read_text(encoding="utf-8"))
        cat["skillIconsManifest"] = "skills/skills-hd.json"
        cat["skillPanelsManifest"] = "skill-panels/manifest.json"
        index_path.write_text(json.dumps(cat, indent=2) + "\n", encoding="utf-8")

    return {
        "skillIconCount": len(skills_manifest["rects"]),
        "skillIconPages": len(skills_manifest["pages"]),
        "skillPanelClasses": len(classes_meta),
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Bake D2R HD skill icons and skill tree panels into public/d2r/"
    )
    parser.add_argument("--d2r-dir", default=None, help="Path to extracted D2R data root (or D2R_DATA_DIR)")
    parser.add_argument("--out-root", required=True, help="D2R pack root (e.g. public/d2r)")
    parser.add_argument("--skill-map-json", required=True, help="JSON mapping 1.13c skillId -> classCode/iconCel")
    parser.add_argument("--icon-size", type=int, default=128, help="Output skill icon width/height (default: 128)")
    parser.add_argument("--icon-quality", type=int, default=90, help="WebP quality for skill icon atlases")
    parser.add_argument("--panel-scale", type=float, default=0.65, help="Downscale factor for panel/tree WebPs")
    parser.add_argument("--panel-quality", type=int, default=86, help="WebP quality for panel/tree WebPs")
    parser.add_argument("--no-update-index", action="store_true", help="Do not update index.json")
    parser.add_argument("--bcdec-bin", default=None, help="Optional path to native bcdec_cli binary")
    args = parser.parse_args(argv)

    try:
        stats = bake_d2r_skills(
            args.d2r_dir,
            args.out_root,
            args.skill_map_json,
            icon_size=args.icon_size,
            icon_quality=args.icon_quality,
            panel_scale=args.panel_scale,
            panel_quality=args.panel_quality,
            update_index=not args.no_update_index,
            bcdec_bin=args.bcdec_bin,
        )
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1

    print(
        f"Baked {stats['skillIconCount']} D2R skill icon rects across {stats['skillIconPages']} page(s) "
        f"and {stats['skillPanelClasses']} class skill tree panels -> {args.out_root}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
