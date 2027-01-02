#!/usr/bin/env python3
"""
D2R HD 2D Item Icon Atlas Packer (`tools/d2r-baker/bake_d2r_icons.py`).

Reads `data/hd/global/ui/items/**/*.sprite` (and optional `data/hd/global/ui/panel/gemsocket.sprite`)
via `D2rDataSource`, decodes each `SpA1` sprite to RGBA, shelf-packs into paginated WebP sheets
(`<= page_size x page_size`) with 2px transparent gutters, and emits `items-hd.json` matching
`D2rHdItemIconsManifest` (`schema: 1`).
"""
from __future__ import annotations

import argparse
import csv
import io
import json
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from PIL import Image

_THIS_DIR = Path(__file__).resolve().parent
if str(_THIS_DIR) not in sys.path:
    sys.path.insert(0, str(_THIS_DIR))

from d2r_source import D2rDataSource, normalize_rel_path
from d2r_sprite import decode_d2r_sprite

ITEMS_PREFIX = "data/hd/global/ui/items"
GEMSOCKET_REL_PATH = "data/hd/global/ui/panel/gemsocket.sprite"
GUTTER_PX = 2


@dataclass(frozen=True)
class DecodedSpriteEntry:
    rel_path: str
    sub_key: str
    stem: str
    precolored: bool
    image: Image.Image


@dataclass(frozen=True)
class PackedRect:
    page: int
    x: int
    y: int
    w: int
    h: int
    precolored: bool


def _is_precolored_path(rel_path: str) -> bool:
    segments = set(rel_path.lower().split("/"))
    return bool(segments & {"unique", "uniques", "set", "sets"})


def _derive_sub_key(rel_path: str) -> str:
    norm = normalize_rel_path(rel_path)
    prefix = ITEMS_PREFIX + "/"
    if norm.startswith(prefix):
        sub = norm[len(prefix) :]
    else:
        sub = Path(norm).name
    if sub.endswith(".sprite"):
        sub = sub[:-7]
    return sub


def _load_map_json(
    map_json_path: Path | None,
) -> tuple[dict[str, tuple[str, bool | None]], set[str], tuple[str, ...]]:
    """
    Parse optional `--map-json`.

    Supports either:
      - Flat object: `{ "cap": "invcap", "uap_u": { "source": "unique/invuap", "precolored": true } }`
      - Structured object: `{ "aliases": {...}, "precoloredKeys": [...], "precoloredPrefixes": [...] }`
    """
    if map_json_path is None:
        return {}, set(), ()
    raw = json.loads(map_json_path.read_text(encoding="utf-8"))
    if not isinstance(raw, dict):
        raise ValueError(f"Invalid --map-json {map_json_path}: expected JSON object")

    aliases: dict[str, tuple[str, bool | None]] = {}
    precolored_keys: set[str] = set()
    precolored_prefixes: list[str] = []

    if "aliases" in raw or "precoloredKeys" in raw or "precoloredPrefixes" in raw:
        raw_aliases = raw.get("aliases", {})
        if not isinstance(raw_aliases, dict):
            raise ValueError("Invalid --map-json.aliases: expected object")
        for k in raw.get("precoloredKeys", []):
            precolored_keys.add(str(k).strip().lower())
        for p in raw.get("precoloredPrefixes", []):
            precolored_prefixes.append(normalize_rel_path(str(p)))
        alias_source = raw_aliases
    else:
        alias_source = raw

    for target_raw, spec in alias_source.items():
        target = str(target_raw).strip()
        if not target:
            continue
        if isinstance(spec, str):
            aliases[target] = (normalize_rel_path(spec), None)
        elif isinstance(spec, dict):
            src = spec.get("source")
            if not isinstance(src, str) or not src.strip():
                raise ValueError(f"Invalid --map-json entry '{target}': missing source string")
            pre = spec.get("precolored")
            if pre is not None and not isinstance(pre, bool):
                raise ValueError(f"Invalid --map-json entry '{target}': precolored must be boolean")
            aliases[target] = (normalize_rel_path(src), pre)
        else:
            raise ValueError(f"Invalid --map-json entry '{target}': expected string or object")

    return aliases, precolored_keys, tuple(precolored_prefixes)


def _shelf_pack(
    entries: list[DecodedSpriteEntry],
    page_size: int,
    gutter: int = GUTTER_PX,
) -> tuple[list[Image.Image], dict[str, PackedRect]]:
    if page_size < 16 or page_size > 16384:
        raise ValueError(f"Invalid page_size {page_size}: expected 16..16384")

    # Sort deterministically by (-height, -width, rel_path) for compact shelf packing.
    ordered = sorted(entries, key=lambda e: (-e.image.height, -e.image.width, e.rel_path))

    pages_placements: list[list[tuple[DecodedSpriteEntry, int, int]]] = [[]]
    pages_max_bounds: list[list[int]] = [[0, 0]]  # [max_x_plus_w, max_y_plus_h]

    cur_x = 0
    cur_y = 0
    row_h = 0
    page_idx = 0

    for entry in ordered:
        w, h = entry.image.size
        if w > page_size or h > page_size:
            raise ValueError(
                f"Sprite '{entry.rel_path}' ({w}x{h}) exceeds --page-size {page_size}"
            )

        if cur_x > 0 and cur_x + w > page_size:
            cur_x = 0
            cur_y += row_h + gutter
            row_h = 0

        if cur_y + h > page_size:
            page_idx += 1
            pages_placements.append([])
            pages_max_bounds.append([0, 0])
            cur_x = 0
            cur_y = 0
            row_h = 0

        pages_placements[page_idx].append((entry, cur_x, cur_y))
        bounds = pages_max_bounds[page_idx]
        bounds[0] = max(bounds[0], cur_x + w)
        bounds[1] = max(bounds[1], cur_y + h)

        cur_x += w + gutter
        row_h = max(row_h, h)

    page_images: list[Image.Image] = []
    packed_by_rel: dict[str, PackedRect] = {}

    for pid, placements in enumerate(pages_placements):
        if not placements:
            continue
        max_w, max_h = pages_max_bounds[pid]
        sheet_w = max(1, min(page_size, max_w + gutter))
        sheet_h = max(1, min(page_size, max_h + gutter))
        canvas = Image.new("RGBA", (sheet_w, sheet_h), (0, 0, 0, 0))
        for entry, px, py in placements:
            canvas.paste(entry.image, (px, py))
            packed_by_rel[entry.rel_path] = PackedRect(
                page=pid,
                x=px,
                y=py,
                w=entry.image.width,
                h=entry.image.height,
                precolored=entry.precolored,
            )
        page_images.append(canvas)

    return page_images, packed_by_rel


def _norm_lookup_key(raw: str) -> str:
    return "".join(ch if ch.isalnum() else "_" for ch in raw.strip().lower()).strip("_")


def _auto_build_d2r_aliases(
    source: D2rDataSource,
    available_sub_keys: set[str],
) -> dict[str, tuple[str, bool | None]]:
    """
    Derive canonical 1.13c `invfile` / `VarInvGfx` / unique / set alias keys directly from
    D2R's own `data/hd/items/{items,uniques,sets}.json` and `data/global/excel/*.txt`.
    Returns an empty dict when those tables are absent (e.g., unit-test synthetic fixtures).
    """
    if not source.exists("data/hd/items/items.json"):
        return {}

    def _resolve_sprite_sub_key(asset: str) -> str | None:
        a = asset.strip().lower().replace("\\", "/").lstrip("/")
        if not a:
            return None
        if a in available_sub_keys:
            return a
        for pfx in ("armor", "weapon", "misc"):
            cand = f"{pfx}/{a}"
            if cand in available_sub_keys:
                return cand
        return None

    items_raw = source.read_json("data/hd/items/items.json")
    code_to_asset: dict[str, str] = {}
    if isinstance(items_raw, list):
        for elem in items_raw:
            if isinstance(elem, dict):
                for code, spec in elem.items():
                    if isinstance(spec, dict) and isinstance(spec.get("asset"), str):
                        code_to_asset[code.strip().lower()] = spec["asset"].strip().lower()

    aliases: dict[str, tuple[str, bool | None]] = {}
    code_to_base_sprite: dict[str, str] = {}
    base_invfiles: set[str] = set()

    for txt_name in ("armor.txt", "weapons.txt", "misc.txt"):
        rel = f"data/global/excel/{txt_name}"
        if not source.exists(rel):
            continue
        text = source.read_bytes(rel).decode("utf-8-sig", errors="replace")
        for row in csv.DictReader(io.StringIO(text), delimiter="\t"):
            code = (row.get("code") or "").strip().lower()
            if not code:
                continue
            sp = _resolve_sprite_sub_key(code_to_asset.get(code, ""))
            if sp is None:
                continue
            code_to_base_sprite[code] = sp
            base_inv = (row.get("invfile") or "").strip().lower()
            if base_inv:
                base_invfiles.add(base_inv)
            for col in ("invfile", "uniqueinvfile", "setinvfile"):
                inv = (row.get(col) or "").strip().lower()
                if inv:
                    aliases.setdefault(inv, (sp, None))

    # Map dedicated Unique and Set sprites via uniques.json / sets.json + excel tables.
    for json_rel, txt_rel in (
        ("data/hd/items/uniques.json", "data/global/excel/uniqueitems.txt"),
        ("data/hd/items/sets.json", "data/global/excel/setitems.txt"),
    ):
        if not (source.exists(json_rel) and source.exists(txt_rel)):
            continue
        json_raw = source.read_json(json_rel)
        name_to_asset: dict[str, str] = {}
        if isinstance(json_raw, list):
            for elem in json_raw:
                if isinstance(elem, dict):
                    for k, v in elem.items():
                        if isinstance(v, dict):
                            a = str(v.get("normal") or v.get("uber") or v.get("ultra") or "").strip().lower()
                            if a:
                                name_to_asset[k.strip().lower()] = a
        text = source.read_bytes(txt_rel).decode("utf-8-sig", errors="replace")
        for row in csv.DictReader(io.StringIO(text), delimiter="\t"):
            idx = (row.get("index") or "").strip()
            if not idx:
                continue
            asset = name_to_asset.get(_norm_lookup_key(idx.replace("'", ""))) or name_to_asset.get(
                _norm_lookup_key(idx)
            )
            sp = _resolve_sprite_sub_key(asset or "")
            if sp is None:
                continue
            inv = (row.get("invfile") or "").strip().lower()
            code = (row.get("code") or row.get("item") or "").strip().lower()
            base_sp = code_to_base_sprite.get(code)
            is_dedicated = base_sp is not None and sp != base_sp
            # Never clobber a base item's canonical `invfile` (e.g. D2R Warlock set/unique rows
            # reusing `invdgr`, `invmsk`, or `invbbb` must not hijack base Daggers or Masks).
            if inv and inv not in base_invfiles:
                aliases[inv] = (sp, True if is_dedicated else None)
            # If the unique/set has a dedicated precolored D2R sprite AND an invtransform, also bind
            # `${baseInv}_${invtransform}` so `resolveHdItemIcon` prefers the dedicated artwork directly.
            inv_tx = (row.get("invtransform") or "").strip().lower()
            if is_dedicated and inv_tx and inv and inv not in base_invfiles:
                aliases[f"{inv}_{inv_tx}"] = (sp, True)

    # Canonical 1.13c ItemTypes.txt VarInvGfx variants:
    # - ring: invrin1..5 -> ring1..5
    # - amul: invamu1..3 -> amulet1..3
    # - scha (Small Charm, 1x1):  InvGfx1..3 = invch1, invch4, invch7 -> charm_small1..3
    # - mcha (Medium Charm, 1x2): InvGfx1..3 = invch2, invch5, invch8 -> charm_medium1..3
    # - lcha (Large Charm, 1x3):  InvGfx1..3 = invch3, invch6, invch9 -> charm_large1..3
    # - jewl (Jewel, 1x1):        InvGfx1..6 = invjw1..6 -> perfect_diamond1..6
    var_gfx_map: dict[str, str] = {
        **{f"invrin{i}": f"misc/ring/ring{i}" for i in range(1, 6)},
        **{f"invamu{i}": f"misc/amulet/amulet{i}" for i in range(1, 4)},
        "invch1": "misc/charm/charm_small1",
        "invch4": "misc/charm/charm_small2",
        "invch7": "misc/charm/charm_small3",
        "invch2": "misc/charm/charm_medium1",
        "invch5": "misc/charm/charm_medium2",
        "invch8": "misc/charm/charm_medium3",
        "invch3": "misc/charm/charm_large1",
        "invch6": "misc/charm/charm_large2",
        "invch9": "misc/charm/charm_large3",
        **{f"invjw{i}": f"misc/gem/perfect_diamond{i}" for i in range(1, 7)},
    }
    for key, sub in var_gfx_map.items():
        if sub in available_sub_keys:
            aliases[key] = (sub, None)

    return aliases


def bake_d2r_icons(
    d2r_dir: str | Path | None,
    out_dir: str | Path,
    *,
    page_size: int = 2048,
    quality: int = 92,
    lossless: bool = False,
    map_json: str | Path | None = None,
    bcdec_bin: str | Path | None = None,
) -> dict[str, Any]:
    """Decode D2R `.sprite` icons, shelf-pack WebP sheets, and write `items-hd.json`."""
    source = D2rDataSource(d2r_dir)
    out_path = Path(out_dir).expanduser().resolve()
    out_path.mkdir(parents=True, exist_ok=True)

    aliases, precolored_keys, precolored_prefixes = _load_map_json(
        Path(map_json).expanduser().resolve() if map_json is not None else None
    )

    sprite_paths = [
        p for p in source.list_prefix(ITEMS_PREFIX, ".sprite")
        if not p.endswith(".lowend.sprite")
    ]
    if source.exists(GEMSOCKET_REL_PATH) and GEMSOCKET_REL_PATH not in sprite_paths:
        sprite_paths.append(GEMSOCKET_REL_PATH)
    sprite_paths = sorted(set(sprite_paths))

    if not sprite_paths:
        raise FileNotFoundError(
            f"No .sprite files found under '{ITEMS_PREFIX}' in D2R source '{source.root}'"
        )

    bcdec_path = Path(bcdec_bin).expanduser().resolve() if bcdec_bin is not None else None
    entries: list[DecodedSpriteEntry] = []
    for rel in sprite_paths:
        raw = source.read_bytes(rel)
        img = decode_d2r_sprite(raw, bcdec_bin=bcdec_path)
        sub_key = _derive_sub_key(rel)
        stem = Path(rel).stem.lower()
        precolored = (
            _is_precolored_path(rel)
            or stem in precolored_keys
            or sub_key in precolored_keys
            or any(rel.startswith(p) or sub_key.startswith(p) for p in precolored_prefixes)
        )
        entries.append(
            DecodedSpriteEntry(
                rel_path=rel,
                sub_key=sub_key,
                stem=stem,
                precolored=precolored,
                image=img,
            )
        )

    page_images, packed_by_rel = _shelf_pack(entries, page_size=page_size)

    use_lossless = lossless or quality >= 100
    pages_meta: list[dict[str, Any]] = []
    for idx, page_img in enumerate(page_images):
        file_name = f"page-{idx}.webp"
        target_webp = out_path / file_name
        if use_lossless:
            page_img.save(target_webp, format="WEBP", lossless=True, method=6)
        else:
            page_img.save(
                target_webp,
                format="WEBP",
                quality=max(1, min(100, quality)),
                lossless=False,
                exact=True,
                method=6,
            )
        pages_meta.append(
            {
                "file": file_name,
                "width": page_img.width,
                "height": page_img.height,
            }
        )

    # Build lookup index for resolving stem & --map-json aliases.
    by_rel: dict[str, DecodedSpriteEntry] = {e.rel_path: e for e in entries}
    by_sub_key: dict[str, DecodedSpriteEntry] = {e.sub_key: e for e in entries}
    by_stem: dict[str, DecodedSpriteEntry] = {}

    # Register base (non-precolored) stems first so unique/set variants don't clobber base icons.
    for e in sorted(entries, key=lambda item: (item.precolored, item.rel_path)):
        by_stem.setdefault(e.stem, e)

    rects: dict[str, dict[str, Any]] = {}

    def _to_rect_dict(entry: DecodedSpriteEntry, precolored_override: bool | None = None) -> dict[str, Any]:
        pr = packed_by_rel[entry.rel_path]
        is_pre = entry.precolored if precolored_override is None else precolored_override
        d: dict[str, Any] = {
            "page": pr.page,
            "x": pr.x,
            "y": pr.y,
            "w": pr.w,
            "h": pr.h,
        }
        if is_pre:
            d["precolored"] = True
        return d

    # Primary stem keys (matching BAKED_UI_MANIFEST.itemRects conventions).
    for stem, entry in sorted(by_stem.items()):
        rects[stem] = _to_rect_dict(entry)

    # Also expose sub_key if it differs from stem (e.g. `unique/invcap` when `invcap` also exists).
    for sub_key, entry in sorted(by_sub_key.items()):
        if sub_key not in rects and sub_key != entry.stem:
            rects[sub_key] = _to_rect_dict(entry)

    # Apply auto-discovered 1.13c->D2R aliases (from data/hd/items/*.json + data/global/excel/*.txt)
    auto_aliases = _auto_build_d2r_aliases(source, set(by_sub_key.keys()))
    for target_key, (src_sub, pre_override) in sorted(auto_aliases.items()):
        matched = by_sub_key.get(src_sub) or by_stem.get(src_sub)
        if matched is not None:
            rects[target_key] = _to_rect_dict(matched, precolored_override=pre_override)

    # Apply explicit --map-json aliases (taking precedence over auto-discovered aliases).
    for target_key, (src_norm, pre_override) in sorted(aliases.items()):
        src_no_ext = src_norm[:-7] if src_norm.endswith(".sprite") else src_norm
        matched = (
            by_rel.get(src_norm)
            or by_sub_key.get(src_no_ext)
            or by_stem.get(src_no_ext)
        )
        if matched is None:
            raise KeyError(
                f"--map-json alias '{target_key}' -> '{src_norm}' did not match any decoded .sprite"
            )
        rects[target_key] = _to_rect_dict(matched, precolored_override=pre_override)

    manifest: dict[str, Any] = {
        "schema": 1,
        "pages": pages_meta,
        "rects": rects,
    }
    (out_path / "items-hd.json").write_text(
        json.dumps(manifest, indent=2, sort_keys=False) + "\n",
        encoding="utf-8",
    )
    return manifest


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Bake D2R HD .sprite item icons into paginated WebP atlases and items-hd.json"
    )
    parser.add_argument("--d2r-dir", default=None, help="Path to loose or CASC D2R data root")
    parser.add_argument("--out", required=True, help="Output directory for items-hd.json and page-*.webp")
    parser.add_argument("--page-size", type=int, default=2048, help="Max atlas page width/height (default: 2048)")
    parser.add_argument("--quality", type=int, default=92, help="WebP quality 1..100 (100 = lossless, default: 92)")
    parser.add_argument("--lossless", action="store_true", help="Force lossless WebP encoding")
    parser.add_argument("--map-json", default=None, help="Optional JSON mapping D2R sprites to 1.13c item keys")
    parser.add_argument("--bcdec-bin", default=None, help="Optional path to native bcdec_cli binary")

    args = parser.parse_args(argv)
    try:
        manifest = bake_d2r_icons(
            args.d2r_dir,
            args.out,
            page_size=args.page_size,
            quality=args.quality,
            lossless=args.lossless,
            map_json=args.map_json,
            bcdec_bin=args.bcdec_bin,
        )
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1

    print(
        f"Baked {len(manifest['rects'])} D2R item icon rects across "
        f"{len(manifest['pages'])} WebP page(s) -> {args.out}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
